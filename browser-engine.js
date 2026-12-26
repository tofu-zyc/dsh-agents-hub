/**
 * Zero-dependency Chromium CDP AI Browser Engine for `dsh-agents-hub`.
 *
 * Launches a locally installed Chrome / Edge / Chromium binary in background
 * headless mode (`--headless=new --remote-debugging-port=0`) and communicates
 * purely via Node's built-in `WebSocket` and `fetch`.
 *
 * Works identically on:
 *   - Windows / macOS desktop (zero extra disk download, never steals user focus/mouse)
 *   - Headless Linux servers & Docker containers (auto-adds `--no-sandbox` /
 *     `--disable-dev-shm-usage` / `--disable-gpu`, checks CJK fonts)
 *   - Remote Web & Mobile clients via DSH same-origin RPC (`browserPoll` / `browserInput`)
 *
 * @module dsh-agents-hub/browser-engine
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

export const DEFAULT_VIEWPORT_WIDTH = 1280
export const DEFAULT_VIEWPORT_HEIGHT = 800
export const MAX_TABS = 8
export const MAX_CONSOLE_LOGS = 120
export const MAX_NETWORK_FAILURES = 80
export const MAX_ANIM_EVENTS = 160
export const SCREENCAST_IDLE_STOP_MS = 10_000
export const DEFAULT_IDLE_TIMEOUT_MIN = 15
export const DEFAULT_PROXY_BYPASS_LIST = 'localhost;127.0.0.1;[::1];*.local;100.64.0.0/10'
const PROXY_MODES = new Set(['auto', 'manual', 'direct'])

let cachedWinProxy = { value: '', checkedAt: 0 }
let cachedLinuxProxy = { value: '', checkedAt: 0 }
const LINUX_PROXY_CACHE_MS = 10_000
const KDE_PROXY_CONFIG_NAMES = ['kioworkerrc', 'kioslaverc']

export function normalizeProxyUrl(raw) {
  const input = String(raw ?? '').trim()
  if (!input) return ''
  // Chromium protocol-scoped mapping string (e.g. "http=127.0.0.1:7890;https=127.0.0.1:7890")
  if (input.includes('=') && input.includes(';') || /^(http|https|socks4|socks5|ftp)=/i.test(input)) {
    return input
  }
  if (/^socks5h:\/\//i.test(input)) {
    return `socks5://${input.slice('socks5h://'.length)}`
  }
  if (/^(https?|socks4|socks5):\/\//i.test(input)) {
    return input
  }
  if (/^[^/\s:]+:\d{1,5}$/.test(input) || /^\[[^\]]+\]:\d{1,5}$/.test(input)) {
    return `http://${input}`
  }
  return input
}

function stripGVariantString(raw) {
  const text = String(raw ?? '').trim()
  if (text === 'nothing') return ''
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/\\(['\\])/g, '$1')
  }
  return text
}

function formatProxyHostPort(host, port, scheme = 'http') {
  const rawHost = String(host ?? '').trim()
  const portNumber = Number(port)
  if (!rawHost || /[\s/]/.test(rawHost) || !Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
    return ''
  }
  const authority = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost
  return `${scheme}://${authority}:${portNumber}`
}

/**
 * Parse `gsettings list-recursively org.gnome.system.proxy` output.
 * Only GNOME's manual proxy mode is mapped to a deterministic Chromium proxy.
 * PAC / WPAD modes intentionally return '' so Chromium keeps its system default.
 */
export function parseGnomeProxySettings(output) {
  const values = new Map()
  for (const rawLine of String(output ?? '').split(/\r?\n/)) {
    const match = rawLine.trim().match(/^(org\.gnome\.system\.proxy(?:\.(?:http|https|ftp|socks))?)\s+(\S+)\s+(.+)$/)
    if (!match) continue
    values.set(`${match[1]}|${match[2]}`, match[3].trim())
  }
  const mode = stripGVariantString(values.get('org.gnome.system.proxy|mode'))
  if (mode !== 'manual') return ''
  const read = (scope, scheme) => formatProxyHostPort(
    stripGVariantString(values.get(`org.gnome.system.proxy.${scope}|host`)),
    stripGVariantString(values.get(`org.gnome.system.proxy.${scope}|port`)),
    scheme,
  )
  return read('https', 'http') || read('http', 'http') || read('socks', 'socks5')
}

function normalizeKdeProxyEntry(raw, kind) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  // KDE commonly stores "http://127.0.0.1 7890" (host and port separated by a space).
  const withScheme = text.match(/^([a-z][a-z0-9+.-]*):\/\/(\S+)\s+(\d{1,5})$/i)
  if (withScheme) {
    const rawScheme = withScheme[1].toLowerCase()
    const scheme = rawScheme === 'socks' ? 'socks5' : rawScheme
    return formatProxyHostPort(withScheme[2], withScheme[3], scheme)
  }
  const withoutScheme = text.match(/^(\S+)\s+(\d{1,5})$/)
  if (withoutScheme) {
    return formatProxyHostPort(withoutScheme[1], withoutScheme[2], kind === 'socks' ? 'socks5' : 'http')
  }
  let normalized = normalizeProxyUrl(text)
  if (/^socks:\/\//i.test(normalized)) {
    normalized = `socks5://${normalized.slice('socks://'.length)}`
  } else if (kind === 'socks' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(text) && /^http:\/\//i.test(normalized)) {
    normalized = `socks5://${normalized.slice('http://'.length)}`
  }
  return normalized
}

/**
 * Parse KDE's `[Proxy Settings]` section (`kioworkerrc` on Plasma 6,
 * `kioslaverc` on Plasma 5 and some Plasma 6 setups).
 */
export function parseKdeProxyConfig(text) {
  let inProxySection = false
  const settings = new Map()
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    if (line.startsWith('[') && line.endsWith(']')) {
      inProxySection = line.slice(1, -1).trim().toLowerCase() === 'proxy settings'
      continue
    }
    if (!inProxySection) continue
    const separator = line.indexOf('=')
    if (separator < 1) continue
    const key = line.slice(0, separator).trim().replace(/\[[^\]]*\]$/, '').toLowerCase()
    settings.set(key, line.slice(separator + 1).trim())
  }
  if (Number(settings.get('proxytype')) !== 1) return ''
  const read = (key, kind) => normalizeKdeProxyEntry(settings.get(key), kind)
  return read('httpsproxy', 'https') || read('httpproxy', 'http') || read('socksproxy', 'socks')
}

function detectGnomeSystemProxy(runCommand) {
  try {
    const output = runCommand('gsettings', ['list-recursively', 'org.gnome.system.proxy'])
    return output == null ? null : parseGnomeProxySettings(output)
  } catch {
    return null
  }
}

function detectKdeSystemProxy(env, readTextFile) {
  const xdgConfigHome = String(env.XDG_CONFIG_HOME ?? '').trim()
  const home = String(env.HOME ?? env.USERPROFILE ?? '').trim() || homedir()
  const configHome = xdgConfigHome || join(home, '.config')
  for (const filename of KDE_PROXY_CONFIG_NAMES) {
    let text
    try {
      text = readTextFile(join(configHome, filename))
    } catch {
      continue
    }
    // An existing file without the section is not authoritative; let the other
    // Plasma config name have a chance. A present section (even ProxyType=0)
    // is authoritative and must not fall back to a stale file.
    if (!/^\s*\[Proxy Settings\]\s*$/im.test(text)) continue
    return parseKdeProxyConfig(text)
  }
  return null
}

function runTextCommand(command, args) {
  try {
    const res = spawnSync(command, args, { encoding: 'utf8', timeout: 2500, windowsHide: true })
    if (res.error || res.status !== 0) return null
    return res.stdout || ''
  } catch {
    return null
  }
}

/**
 * Detect Linux desktop system proxies. Environment variables are handled first
 * in resolveBrowserProxy; this covers manual GNOME (GSettings) and KDE configs.
 */
export function detectLinuxSystemProxy({
  force = false,
  platform = process.platform,
  env = process.env,
  runCommand = runTextCommand,
  readTextFile = (filePath) => readFileSync(filePath, 'utf8'),
} = {}) {
  if (platform !== 'linux') return ''
  const now = Date.now()
  if (!force && now - cachedLinuxProxy.checkedAt < LINUX_PROXY_CACHE_MS) {
    return cachedLinuxProxy.value
  }
  const readGnome = () => detectGnomeSystemProxy(runCommand)
  const readKde = () => detectKdeSystemProxy(env, readTextFile)
  const desktop = String(env.XDG_CURRENT_DESKTOP ?? '').toUpperCase()
  let value
  if (desktop.includes('KDE')) {
    const kdeProxy = readKde()
    value = kdeProxy !== null ? kdeProxy : (readGnome() ?? '')
  } else {
    const gnomeProxy = readGnome()
    value = gnomeProxy !== null ? gnomeProxy : (readKde() ?? '')
  }
  cachedLinuxProxy = { value, checkedAt: now }
  return value
}

export function detectWindowsSystemProxy({ force = false } = {}) {
  if (process.platform !== 'win32') return ''
  const now = Date.now()
  if (!force && now - cachedWinProxy.checkedAt < 10_000) {
    return cachedWinProxy.value
  }
  let value = ''
  try {
    const res = spawnSync(
      'reg.exe',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { encoding: 'utf8', timeout: 2500, windowsHide: true },
    )
    if (res.status === 0 && res.stdout) {
      const enabledMatch = res.stdout.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-fA-F]+)/i)
      const isEnabled = enabledMatch && parseInt(enabledMatch[1], 16) === 1
      if (isEnabled) {
        const serverMatch = res.stdout.match(/ProxyServer\s+REG_SZ\s+(.+)/i)
        if (serverMatch?.[1]) {
          value = normalizeProxyUrl(serverMatch[1].trim())
        }
      }
    }
  } catch { /* ignore */ }
  cachedWinProxy = { value, checkedAt: now }
  return value
}

export function resolveBrowserProxy(config = {}, {
  env = process.env,
  platform = process.platform,
  windowsSystemProxy = undefined,
  linuxSystemProxy = undefined,
} = {}) {
  const mode = PROXY_MODES.has(config.proxyMode) ? config.proxyMode : 'auto'
  if (mode === 'direct') {
    return { mode: 'direct', server: '', source: 'manual-direct' }
  }
  if (mode === 'manual') {
    const server = normalizeProxyUrl(config.proxyServer)
    return server
      ? { mode: 'manual', server, source: 'manual' }
      : { mode: 'manual', server: '', source: 'manual-empty' }
  }
  const envProxy = env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy || ''
  if (envProxy && String(envProxy).trim()) {
    return { mode: 'auto', server: normalizeProxyUrl(envProxy), source: 'env' }
  }
  if (platform === 'win32') {
    const sysProxy = windowsSystemProxy !== undefined ? normalizeProxyUrl(windowsSystemProxy) : detectWindowsSystemProxy()
    if (sysProxy) {
      return { mode: 'auto', server: sysProxy, source: 'windows-system' }
    }
  }
  if (platform === 'linux') {
    const sysProxy = linuxSystemProxy !== undefined
      ? normalizeProxyUrl(linuxSystemProxy)
      : detectLinuxSystemProxy({ platform, env })
    if (sysProxy) {
      return { mode: 'auto', server: sysProxy, source: 'linux-system' }
    }
  }
  return { mode: 'auto', server: '', source: 'system-default' }
}

function buildProxyBypassList(env = process.env) {
  const base = DEFAULT_PROXY_BYPASS_LIST.split(';')
  const rawNoProxy = env.NO_PROXY || env.no_proxy || ''
  if (rawNoProxy) {
    for (const part of String(rawNoProxy).split(/[;,]/)) {
      const entry = part.trim()
      if (entry && !base.includes(entry)) base.push(entry)
    }
  }
  return base.join(';')
}

const BLOCKED_SCHEMES = new Set([
  'file:',
  'javascript:',
  'data:',
  'blob:',
  'vbscript:',
  'chrome:',
  'chrome-extension:',
  'chrome-search:',
  'edge:',
  'devtools:',
  'view-source:',
])

export function defaultBrowserConfigPath() {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(dshHome, 'cli-agents-browser.json')
}

export function defaultBrowserProfileDir() {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(dshHome, 'ai-browser-profile')
}

export function normalizeBrowserConfig(raw = {}) {
  const idleRaw = Number(raw.idleTimeoutMinutes)
  const idleTimeoutMinutes = Number.isFinite(idleRaw)
    ? Math.min(240, Math.max(1, Math.round(idleRaw)))
    : DEFAULT_IDLE_TIMEOUT_MIN
  const proxyMode = PROXY_MODES.has(raw.proxyMode) ? raw.proxyMode : 'auto'
  return {
    customExecutable: typeof raw.customExecutable === 'string' ? raw.customExecutable.trim() : '',
    persistProfile: typeof raw.persistProfile === 'boolean' ? raw.persistProfile : true,
    animationsEnabled: typeof raw.animationsEnabled === 'boolean' ? raw.animationsEnabled : true,
    autoOpenSidebar: typeof raw.autoOpenSidebar === 'boolean' ? raw.autoOpenSidebar : true,
    idleTimeoutMinutes,
    proxyMode,
    proxyServer: typeof raw.proxyServer === 'string' ? raw.proxyServer.trim() : '',
  }
}

export function loadBrowserConfig(configPath = defaultBrowserConfigPath()) {
  try {
    if (!existsSync(configPath)) return normalizeBrowserConfig()
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'))
    return normalizeBrowserConfig(parsed && typeof parsed === 'object' ? parsed : {})
  } catch {
    return normalizeBrowserConfig()
  }
}

export function saveBrowserConfig(config, configPath = defaultBrowserConfigPath()) {
  const normalized = normalizeBrowserConfig(config)
  mkdirSync(dirname(configPath), { recursive: true })
  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf8')
  renameSync(tmpPath, configPath)
  return normalized
}

function findInPath(cmd) {
  try {
    const checker = process.platform === 'win32' ? 'where.exe' : 'which'
    const res = spawnSync(checker, [cmd], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    })
    if (res.status === 0 && res.stdout) {
      const first = res.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean)
      if (first && existsSync(first)) return first
    }
  } catch { /* ignore */ }
  return ''
}

function findPlaywrightChromium() {
  const roots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    process.platform === 'win32' && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'ms-playwright') : '',
    process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches', 'ms-playwright') : '',
    join(homedir(), '.cache', 'ms-playwright'),
  ].filter(Boolean)

  for (const root of roots) {
    if (!existsSync(root)) continue
    let entries = []
    try {
      entries = readdirSync(root).filter(n => n.startsWith('chromium-') || n.startsWith('chromium_headless_shell-')).sort().reverse()
    } catch {
      continue
    }
    for (const dir of entries) {
      const base = join(root, dir)
      const candidates = process.platform === 'win32'
        ? [join(base, 'chrome-win', 'chrome.exe'), join(base, 'chrome-win64', 'chrome.exe')]
        : process.platform === 'darwin'
          ? [
              join(base, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
              join(base, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
            ]
          : [
              join(base, 'chrome-linux', 'chrome'),
              join(base, 'chrome-linux64', 'chrome'),
              join(base, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
            ]
      for (const c of candidates) {
        if (existsSync(c)) return c
      }
    }
  }
  return ''
}

/**
 * Locate an installed Chrome / Edge / Chromium binary across Windows, macOS, and Linux.
 */
export function detectBrowserExecutable(customPath = '') {
  const trimmed = typeof customPath === 'string' ? customPath.trim() : ''
  if (trimmed) {
    if (existsSync(trimmed)) return { executable: trimmed, source: 'custom', name: trimmed.toLowerCase().includes('edge') ? 'Edge' : 'Chromium' }
    const fromPath = findInPath(trimmed)
    if (fromPath) return { executable: fromPath, source: 'custom', name: fromPath.toLowerCase().includes('edge') ? 'Edge' : 'Chromium' }
    return null
  }

  const fixedCandidates = []
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files'
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    const la = process.env.LOCALAPPDATA || ''
    fixedCandidates.push(
      { path: join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' },
      { path: join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' },
      ...(la ? [{ path: join(la, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'Google Chrome' }] : []),
      { path: join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' },
      { path: join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'Microsoft Edge' },
    )
  } else if (process.platform === 'darwin') {
    fixedCandidates.push(
      { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', name: 'Google Chrome' },
      { path: '/Applications/Chromium.app/Contents/MacOS/Chromium', name: 'Chromium' },
      { path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', name: 'Microsoft Edge' },
    )
  } else {
    fixedCandidates.push(
      { path: '/usr/bin/google-chrome', name: 'Google Chrome' },
      { path: '/usr/bin/google-chrome-stable', name: 'Google Chrome' },
      { path: '/usr/bin/chromium', name: 'Chromium' },
      { path: '/usr/bin/chromium-browser', name: 'Chromium' },
      { path: '/snap/bin/chromium', name: 'Chromium' },
      { path: '/usr/bin/microsoft-edge', name: 'Microsoft Edge' },
    )
  }

  for (const c of fixedCandidates) {
    if (existsSync(c.path)) return { executable: c.path, source: 'system', name: c.name }
  }

  const pathNames = process.platform === 'win32'
    ? ['chrome', 'msedge', 'chromium']
    : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge']
  for (const bin of pathNames) {
    const found = findInPath(bin)
    if (found) {
      return {
        executable: found,
        source: 'path',
        name: bin.includes('edge') ? 'Microsoft Edge' : (bin.includes('chrome') ? 'Google Chrome' : 'Chromium'),
      }
    }
  }

  const pw = findPlaywrightChromium()
  if (pw) return { executable: pw, source: 'playwright', name: 'Playwright Chromium' }

  return null
}

/**
 * Detect whether a headless Linux environment has CJK fonts installed so
 * screenshots and vision models do not render tofu boxes (`□□□`).
 */
export function checkLinuxCjkFonts(platform = process.platform) {
  if (platform !== 'linux') return { checked: false, ok: true, hint: '' }
  try {
    const res = spawnSync('fc-list', [':lang=zh', 'family'], {
      encoding: 'utf8',
      timeout: 3000,
    })
    if (res.status === 0 && res.stdout && res.stdout.trim().length > 0) {
      return { checked: true, ok: true, hint: '' }
    }
  } catch {
    // fc-list not available — check common font paths
  }
  const commonDirs = [
    '/usr/share/fonts/opentype/noto',
    '/usr/share/fonts/truetype/noto',
    '/usr/share/fonts/truetype/wqy',
    '/usr/share/fonts/noto-cjk',
    '/usr/share/fonts/wenquanyi',
  ]
  if (commonDirs.some(d => existsSync(d))) {
    return { checked: true, ok: true, hint: '' }
  }
  return {
    checked: true,
    ok: false,
    hint: '未检测到中文字体，截图中的中文可能显示为方块。建议安装：sudo apt install -y fonts-noto-cjk（Alpine: apk add font-noto-cjk）',
  }
}

export function isContainerEnvironment() {
  if (process.platform !== 'linux') return false
  if (existsSync('/.dockerenv') || existsSync('/run/.containerenv')) return true
  try {
    const cgroup = readFileSync('/proc/1/cgroup', 'utf8')
    return /docker|containerd|kubepods|podman|lxc/i.test(cgroup)
  } catch {
    return false
  }
}

export function buildChromiumLaunchArgs({
  userDataDir,
  viewportWidth = DEFAULT_VIEWPORT_WIDTH,
  viewportHeight = DEFAULT_VIEWPORT_HEIGHT,
  platform = process.platform,
  isRoot = typeof process.getuid === 'function' ? process.getuid() === 0 : false,
  isContainer = isContainerEnvironment(),
  proxy = null,
  env = process.env,
} = {}) {
  const args = [
    '--headless=new',
    '--remote-debugging-port=0',
    `--window-size=${Math.round(viewportWidth)},${Math.round(viewportHeight)}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-features=Translate,MediaRouter',
    '--disable-blink-features=AutomationControlled',
    '--mute-audio',
    '--autoplay-policy=no-user-gesture-required',
    '--hide-scrollbars',
  ]
  if (proxy && proxy.mode === 'direct') {
    args.push('--no-proxy-server')
  } else if (proxy && proxy.server) {
    args.push(`--proxy-server=${proxy.server}`)
    args.push(`--proxy-bypass-list=${buildProxyBypassList(env)}`)
  }
  if (userDataDir) {
    args.push(`--user-data-dir=${userDataDir}`)
  }
  if (platform === 'linux') {
    if (isContainer || isRoot) {
      args.push('--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu')
    } else if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
      args.push('--disable-dev-shm-usage', '--disable-gpu')
    }
  }
  args.push('about:blank')
  return args
}

export function sanitizeUserAgent(rawUa) {
  if (typeof rawUa !== 'string' || !rawUa) return ''
  return rawUa.replace(/\bHeadlessChrome\//g, 'Chrome/')
}

/**
 * Validate and normalize navigation URLs.
 * Allows `http://` and `https://` (including localhost/127.0.0.1 for dev previews).
 * Rejects dangerous schemes and the DSH host's own origin (prevents SSRF / token theft).
 */
export function validateNavigationUrl(rawUrl, blockedOrigins = []) {
  const input = String(rawUrl ?? '').trim()
  if (!input) {
    return { ok: false, error: 'URL 不能为空。' }
  }
  if (input === 'about:blank') {
    return { ok: true, url: 'about:blank' }
  }

  let candidate = input
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$|\?|#)/i.test(candidate)) {
    candidate = `http://${candidate}`
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate) || /^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:\/|$|\?|#))/.test(candidate)) {
    const scheme = candidate.slice(0, candidate.indexOf(':') + 1).toLowerCase()
    if (BLOCKED_SCHEMES.has(scheme)) {
      return { ok: false, error: `出于安全考虑，禁止访问协议 ${scheme}` }
    }
    if (scheme !== 'http:' && scheme !== 'https:') {
      return { ok: false, error: `不支持的 URL 协议：${scheme}（仅支持 http / https）` }
    }
  } else {
    candidate = `https://${candidate}`
  }

  let parsed
  try {
    parsed = new URL(candidate)
  } catch {
    return { ok: false, error: `无效的 URL：${input}` }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: `不支持的 URL 协议：${parsed.protocol}` }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '出于安全考虑，不允许在 URL 中内嵌用户名或密码。' }
  }

  const origin = parsed.origin.toLowerCase()
  for (const blocked of blockedOrigins) {
    if (!blocked) continue
    try {
      const bOrigin = new URL(String(blocked)).origin.toLowerCase()
      if (origin === bOrigin) {
        return { ok: false, error: `出于安全考虑，禁止 AI 浏览器访问 DSH 自身服务地址（${origin}）。` }
      }
    } catch {
      if (origin === String(blocked).trim().toLowerCase()) {
        return { ok: false, error: `出于安全考虑，禁止 AI 浏览器访问 DSH 自身服务地址（${origin}）。` }
      }
    }
  }

  return { ok: true, url: parsed.toString() }
}

/**
 * Pure-Node JSON-RPC multiplexer over native `globalThis.WebSocket` for CDP.
 */
export class CdpConnection {
  constructor(wsUrl, { timeoutMs = 20_000 } = {}) {
    this.wsUrl = wsUrl
    this.timeoutMs = timeoutMs
    this.ws = null
    this.nextId = 1
    this.pending = new Map()
    this.listeners = new Map()
    this.closed = false
  }

  async connect() {
    if (typeof globalThis.WebSocket !== 'function') {
      throw new Error('当前 Node 运行时不支持原生 WebSocket（需要 Node >= 22）。')
    }
    return new Promise((resolve, reject) => {
      let settled = false
      const ws = new globalThis.WebSocket(this.wsUrl)
      this.ws = ws

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          try { ws.close() } catch { /* ignore */ }
          reject(new Error('连接浏览器 CDP WebSocket 超时。'))
        }
      }, this.timeoutMs)

      ws.addEventListener('open', () => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          resolve(this)
        }
      })

      ws.addEventListener('error', (ev) => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          reject(new Error(`CDP WebSocket 连接失败：${ev?.message || 'unknown error'}`))
        }
      })

      ws.addEventListener('close', () => {
        clearTimeout(timer)
        this.closed = true
        for (const entry of this.pending.values()) {
          clearTimeout(entry.timer)
          entry.reject(new Error('CDP 连接已关闭。'))
        }
        this.pending.clear()
        this._emit('__close', {})
      })

      ws.addEventListener('message', (ev) => {
        let msg
        try {
          msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data))
        } catch {
          return
        }
        if (typeof msg.id === 'number') {
          const entry = this.pending.get(msg.id)
          if (!entry) return
          this.pending.delete(msg.id)
          clearTimeout(entry.timer)
          if (msg.error) {
            entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message || JSON.stringify(msg.error)}`))
          } else {
            entry.resolve(msg.result ?? {})
          }
          return
        }
        if (msg.method) {
          this._emit(msg.method, msg.params ?? {}, msg.sessionId)
        }
      })
    })
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
    this.listeners.get(method).add(fn)
    return () => { this.listeners.get(method)?.delete(fn) }
  }

  _emit(method, params, sessionId) {
    const set = this.listeners.get(method)
    if (!set) return
    for (const fn of [...set]) {
      try { fn(params, sessionId) } catch { /* ignore listener errors */ }
    }
  }

  send(method, params = {}, sessionId = undefined, timeoutMs = this.timeoutMs) {
    if (this.closed || !this.ws) {
      return Promise.reject(new Error(`CDP 未连接（调用 ${method}）`))
    }
    const id = this.nextId++
    const payload = { id, method, params }
    if (sessionId) payload.sessionId = sessionId

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`CDP 超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer, method })
      try {
        this.ws.send(JSON.stringify(payload))
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err)
      }
    })
  }

  close() {
    this.closed = true
    try { this.ws?.close() } catch { /* ignore */ }
    this.ws = null
  }
}

const KEY_CODE_MAP = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
}

function parseKeyCombo(rawKey) {
  const parts = String(rawKey || '').split('+').map(s => s.trim()).filter(Boolean)
  let modifiers = 0
  let keyToken = parts.pop() || 'Enter'
  for (const mod of parts) {
    const l = mod.toLowerCase()
    if (l === 'alt' || l === 'option') modifiers |= 1
    else if (l === 'ctrl' || l === 'control') modifiers |= 2
    else if (l === 'meta' || l === 'cmd' || l === 'command' || l === 'super') modifiers |= 4
    else if (l === 'shift') modifiers |= 8
  }
  const mapped = KEY_CODE_MAP[keyToken] || (keyToken.length === 1
    ? {
        key: keyToken,
        code: /[a-z]/i.test(keyToken) ? `Key${keyToken.toUpperCase()}` : (/[0-9]/.test(keyToken) ? `Digit${keyToken}` : keyToken),
        keyCode: keyToken.toUpperCase().charCodeAt(0),
        text: (modifiers & (2 | 4 | 1)) ? undefined : keyToken,
      }
    : { key: keyToken, code: keyToken, keyCode: 0 })
  return { ...mapped, modifiers }
}

const SKIP_AX_ROLES = new Set(['none', 'generic', 'InlineTextBox', 'StaticText', 'LineBreak', 'ignored'])
const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option',
  'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'slider', 'spinbutton', 'treeitem',
])

const sleep = ms => new Promise(r => setTimeout(r, ms))

/**
 * High-level AI Browser manager owning the Chromium subprocess, tabs,
 * Screencast streaming, virtual pointer animation queue, human takeover,
 * and AI tool operations.
 */
export class AiBrowserManager {
  constructor({
    configPath = defaultBrowserConfigPath(),
    profileDir = defaultBrowserProfileDir(),
    getBlockedOrigins = () => [],
    logger = null,
    viewportWidth = DEFAULT_VIEWPORT_WIDTH,
    viewportHeight = DEFAULT_VIEWPORT_HEIGHT,
  } = {}) {
    this.configPath = configPath
    this.profileDir = profileDir
    this.getBlockedOrigins = getBlockedOrigins
    this.logger = logger
    this.viewportWidth = viewportWidth
    this.viewportHeight = viewportHeight

    this.config = loadBrowserConfig(configPath)
    this.proc = null
    this.tempUserDataDir = null
    this.cdp = null
    this.launchPromise = null
    this.lastActivityAt = Date.now()
    this.idleCheckTimer = null

    this.tabs = new Map() // tabId -> tabState
    this.tabQueue = Promise.resolve()
    this.environmentInfo = null
    this.activeTabId = null
    this.tabOrder = []

    // Streaming & event coordination
    this.latestFrame = null // { seq, tabId, data, mimeType, width, height, timestamp }
    this.frameSeq = 0
    this.eventSeq = 0
    this.events = []
    this.stateSeq = 1
    this.openSeq = 0
    this.lastAutoOpen = null // { seq, sessionId, reason, url, at }
    this.pollWaiters = new Set()

    // Screencast lifecycle (starts only while a viewer is polling!)
    this.screencastSessionId = null
    this.screencastStopTimer = null
    this.fallbackShotTimer = null
    this.lastFrameReceivedAt = 0
    this.lastViewerPollAt = 0

    // Human takeover queue
    this.humanWait = null // { id, reason, url, startedAt, resolve }

    // Ensure clean shutdown on Node exit
    this._onProcessExit = () => {
      try { this.proc?.kill('SIGTERM') } catch { /* ignore */ }
    }
    process.once('exit', this._onProcessExit)
  }

  _bumpState() {
    this.stateSeq += 1
    this._wakeWaiters()
  }

  _emitAnim(type, payload = {}) {
    this.eventSeq += 1
    const ev = {
      seq: this.eventSeq,
      type,
      at: Date.now(),
      tabId: this.activeTabId,
      ...payload,
    }
    this.events.push(ev)
    if (this.events.length > MAX_ANIM_EVENTS) {
      this.events.splice(0, this.events.length - MAX_ANIM_EVENTS)
    }
    this._wakeWaiters()
    return ev
  }

  _triggerAutoOpen(sessionId, reason, url) {
    if (!this.config.autoOpenSidebar) return
    this.openSeq += 1
    this.lastAutoOpen = {
      seq: this.openSeq,
      sessionId: sessionId ? String(sessionId) : '',
      reason: String(reason || ''),
      url: String(url || ''),
      at: Date.now(),
    }
    this._bumpState()
  }

  _wakeWaiters() {
    if (this.pollWaiters.size === 0) return
    const waiters = [...this.pollWaiters]
    this.pollWaiters.clear()
    for (const wake of waiters) {
      try { wake() } catch { /* ignore */ }
    }
  }

  _touch() {
    this.lastActivityAt = Date.now()
    if (!this.idleCheckTimer && this.proc) {
      this.idleCheckTimer = setInterval(() => {
        if (!this.proc) {
          clearInterval(this.idleCheckTimer)
          this.idleCheckTimer = null
          return
        }
        const idleMs = Date.now() - this.lastActivityAt
        const viewerActive = Date.now() - this.lastViewerPollAt < SCREENCAST_IDLE_STOP_MS
        if (!viewerActive && !this.humanWait && idleMs >= this.config.idleTimeoutMinutes * 60_000) {
          this.logger?.info?.(`ai-browser: idle ${this.config.idleTimeoutMinutes}m, recycling background Chromium`)
          void this.stop()
        }
      }, 60_000)
      this.idleCheckTimer.unref?.()
    }
  }

  _getBlockedOriginsList() {
    try {
      const list = this.getBlockedOrigins?.()
      return Array.isArray(list) ? list.filter(Boolean) : []
    } catch {
      return []
    }
  }

  _publicTabs(ownerId) {
    return this.tabOrder
      .map(id => this.tabs.get(id))
      .filter(tab => tab && (!ownerId || tab.ownerId === ownerId))
      .map(t => ({
        id: t.id,
        url: t.url || 'about:blank',
        title: t.title || (t.url && t.url !== 'about:blank' ? t.url : '新标签页'),
        loading: Boolean(t.loading),
        canGoBack: Boolean(t.canGoBack),
        canGoForward: Boolean(t.canGoForward),
      }))
  }

  status() {
    // Polling frames must not spawn fc-list or probe the filesystem on every frame.
    if (!this.environmentInfo || Date.now() >= this.environmentInfo.expiresAt) {
      this.environmentInfo = {
        detected: detectBrowserExecutable(this.config.customExecutable),
        cjk: checkLinuxCjkFonts(),
        isContainer: isContainerEnvironment(),
        expiresAt: Date.now() + 60_000,
      }
    }
    const { detected, cjk, isContainer } = this.environmentInfo
    const running = Boolean(this.proc && this.cdp && !this.cdp.closed)
    return {
      running,
      installed: Boolean(detected),
      executable: detected?.executable || '',
      browserName: detected?.name || '',
      executableSource: detected?.source || '',
      platform: process.platform,
      isContainer,
      cjkFonts: cjk,
      profileDir: this.config.persistProfile ? this.profileDir : '(临时无痕目录)',
      proxy: resolveBrowserProxy(this.config),
      config: { ...this.config },
      viewport: { width: this.viewportWidth, height: this.viewportHeight },
      tabs: running ? this._publicTabs() : [],
      activeTabId: running ? this.activeTabId : null,
      humanWait: this.humanWait
        ? { id: this.humanWait.id, reason: this.humanWait.reason, url: this.humanWait.url, startedAt: this.humanWait.startedAt }
        : null,
      autoOpen: this.lastAutoOpen,
      stateSeq: this.stateSeq,
      frameSeq: this.frameSeq,
      eventSeq: this.eventSeq,
    }
  }

  async updateConfig(patch = {}) {
    const prev = this.config
    const next = normalizeBrowserConfig({ ...prev, ...patch })
    const proxyChanged = next.proxyMode !== prev.proxyMode || next.proxyServer !== prev.proxyServer
    const restartNeeded = next.customExecutable !== prev.customExecutable
      || next.persistProfile !== prev.persistProfile
      || proxyChanged
    if (restartNeeded) {
      if (this.launchPromise) await this.launchPromise.catch(() => {})
      if (this.proc || this.cdp) await this.stop()
      this.environmentInfo = null
    }
    this.config = saveBrowserConfig(next, this.configPath)
    this._bumpState()
    return { ...this.status(), restartNeeded }
  }

  async clearProfile() {
    await this.stop()
    try {
      if (existsSync(this.profileDir)) {
        rmSync(this.profileDir, { recursive: true, force: true })
      }
    } catch (err) {
      throw new Error(`清空浏览器登录数据失败：${err instanceof Error ? err.message : String(err)}`)
    }
    this._bumpState()
    return { ok: true, status: this.status() }
  }

  async ensureRunning() {
    this._touch()
    if (this.launchPromise) {
      await this.launchPromise
      return this.tabs.get(this.activeTabId)
    }
    if (this.proc && this.cdp && !this.cdp.closed && this.activeTabId && this.tabs.has(this.activeTabId)) {
      return this.tabs.get(this.activeTabId)
    }

    this.launchPromise = this._launch().finally(() => {
      this.launchPromise = null
    })
    await this.launchPromise
    return this.tabs.get(this.activeTabId)
  }

  async _launch() {
    await this.stop()

    const detected = detectBrowserExecutable(this.config.customExecutable)
    if (!detected) {
      const hint = process.platform === 'linux'
        ? '未检测到 Chrome / Chromium / Edge。请在服务器执行 `sudo apt install -y chromium`（或 `chromium-browser`），或在「设置 → Agent 管理」中手动指定可执行文件路径。'
        : '未检测到本地 Chrome / Edge / Chromium。请安装后重试，或在「设置 → Agent 管理」中指定可执行文件路径。'
      throw new Error(hint)
    }

    let userDataDir
    if (this.config.persistProfile) {
      mkdirSync(this.profileDir, { recursive: true })
      userDataDir = this.profileDir
    } else {
      userDataDir = join(tmpdir(), `dsh-ai-browser-${process.pid}-${Date.now()}`)
      mkdirSync(userDataDir, { recursive: true })
      this.tempUserDataDir = userDataDir
    }

    const resolvedProxy = resolveBrowserProxy(this.config)
    const args = buildChromiumLaunchArgs({
      userDataDir,
      viewportWidth: this.viewportWidth,
      viewportHeight: this.viewportHeight,
      proxy: resolvedProxy,
    })

    const proc = spawn(detected.executable, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    })
    this.proc = proc

    let stderrBuf = ''
    const wsUrl = await new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          reject(new Error(`启动 ${detected.name} 超时（未获取到 CDP 调试端口）。${stderrBuf.slice(-300)}`))
        }
      }, 20_000)

      proc.once('error', (err) => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          reject(new Error(`无法启动浏览器：${err.message}`))
        }
      })

      proc.once('exit', (code, signal) => {
        clearTimeout(timer)
        if (!settled) {
          settled = true
          reject(new Error(`浏览器意外退出（code=${code}, signal=${signal}）。${stderrBuf.slice(-300)}`))
        }
        if (this.proc === proc) {
          this.proc = null
          this.cdp?.close()
          this.cdp = null
          this.tabs.clear()
          this.tabOrder = []
          this.activeTabId = null
          this._stopScreencastInternal()
          this._bumpState()
        }
      })

      proc.stderr?.on('data', (chunk) => {
        const text = String(chunk)
        stderrBuf += text
        if (stderrBuf.length > 8192) stderrBuf = stderrBuf.slice(-8192)
        const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/i)
        if (match && !settled) {
          settled = true
          clearTimeout(timer)
          resolve(match[1])
        }
      })
    })

    const cdp = new CdpConnection(wsUrl)
    await cdp.connect()
    this.cdp = cdp
    this._bindGlobalEvents(cdp)

    // Pick initial page target or create one
    const targetsRes = await cdp.send('Target.getTargets')
    const pageTarget = (targetsRes.targetInfos || []).find(t => t.type === 'page')
    if (pageTarget) {
      await this._attachTab(pageTarget.targetId)
    } else {
      await this._createTab('about:blank')
    }

    this._touch()
    this._bumpState()
  }

  _bindGlobalEvents(cdp) {
    cdp.on('Page.screencastFrame', (params, sessionId) => {
      if (sessionId && params?.sessionId !== undefined) {
        void cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }, sessionId).catch(() => {})
      }
      if (!params?.data || sessionId !== this.screencastSessionId) return
      const tab = this.tabs.get(this.activeTabId)
      if (tab?.sessionId !== sessionId) return
      this.frameSeq += 1
      this.lastFrameReceivedAt = Date.now()
      this.latestFrame = {
        seq: this.frameSeq,
        tabId: tab?.id || this.activeTabId,
        data: params.data,
        mimeType: 'image/jpeg',
        width: Number(params.metadata?.deviceWidth) || this.viewportWidth,
        height: Number(params.metadata?.deviceHeight) || this.viewportHeight,
        timestamp: Date.now(),
      }
      this._wakeWaiters()
    })

    cdp.on('Page.frameNavigated', (params, sessionId) => {
      if (params?.frame?.parentId) return
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      tab.url = params.frame.url || tab.url
      tab.refMap.clear()
      this._bumpState()
    })

    cdp.on('Page.loadEventFired', (_params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      tab.loading = false
      void this._refreshTabMeta(tab)
    })

    cdp.on('Page.frameStartedLoading', (_params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      tab.loading = true
      this._bumpState()
    })

    cdp.on('Runtime.consoleAPICalled', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      const text = (params.args || []).map(a => a.value !== undefined ? String(a.value) : (a.description || a.type)).join(' ')
      tab.consoleLogs.push({ level: params.type || 'log', text: text.slice(0, 600), at: Date.now() })
      if (tab.consoleLogs.length > MAX_CONSOLE_LOGS) tab.consoleLogs.shift()
    })

    cdp.on('Runtime.exceptionThrown', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      const d = params.exceptionDetails || {}
      const text = d.exception?.description || d.text || 'Uncaught exception'
      tab.consoleLogs.push({ level: 'error', text: String(text).slice(0, 600), at: Date.now() })
      if (tab.consoleLogs.length > MAX_CONSOLE_LOGS) tab.consoleLogs.shift()
    })

    cdp.on('Network.responseReceived', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab) return
      const status = Number(params.response?.status || 0)
      if (status >= 400) {
        tab.networkFailures.push({
          url: String(params.response?.url || '').slice(0, 300),
          status,
          type: params.type || 'other',
          at: Date.now(),
        })
        if (tab.networkFailures.length > MAX_NETWORK_FAILURES) tab.networkFailures.shift()
      }
    })

    cdp.on('Network.loadingFailed', (params, sessionId) => {
      const tab = this._findTabBySession(sessionId)
      if (!tab || params.canceled) return
      tab.networkFailures.push({
        url: String(params.requestId || ''),
        status: 0,
        error: params.errorText || 'load failed',
        type: params.type || 'other',
        at: Date.now(),
      })
      if (tab.networkFailures.length > MAX_NETWORK_FAILURES) tab.networkFailures.shift()
    })

    cdp.on('Target.detachedFromTarget', (params) => {
      const tab = this._findTabBySession(params.sessionId)
      if (!tab) return
      if (this.humanWait?.tabId === tab.id) this.resolveHuman('closed')
      this.tabs.delete(tab.id)
      this.tabOrder = this.tabOrder.filter(id => id !== tab.id)
      if (this.activeTabId === tab.id) {
        this.activeTabId = this.tabOrder[this.tabOrder.length - 1] || null
        if (this.activeTabId && this._hasActiveViewer()) {
          void this._ensureScreencast()
        }
      }
      this._bumpState()
    })
  }

  _findTabBySession(sessionId) {
    if (!sessionId) return null
    for (const tab of this.tabs.values()) {
      if (tab.sessionId === sessionId) return tab
    }
    return null
  }

  async _attachTab(targetId, ownerId = '') {
    const { sessionId } = await this.cdp.send('Target.attachToTarget', { targetId, flatten: true })
    const tabId = `tab-${randomUUID().slice(0, 8)}`
    const tab = {
      id: tabId,
      ownerId,
      targetId,
      sessionId,
      url: 'about:blank',
      title: '新标签页',
      loading: false,
      canGoBack: false,
      canGoForward: false,
      refMap: new Map(), // 'e1' -> { ref, backendDOMNodeId, role, name, rect }
      consoleLogs: [],
      networkFailures: [],
      cursor: { x: Math.round(this.viewportWidth * 0.5), y: Math.round(this.viewportHeight * 0.5) },
    }
    this.tabs.set(tabId, tab)
    this.tabOrder.push(tabId)
    this.activeTabId = tabId

    await Promise.allSettled([
      this.cdp.send('Page.enable', {}, sessionId),
      this.cdp.send('Runtime.enable', {}, sessionId),
      this.cdp.send('Network.enable', {}, sessionId),
      this.cdp.send('DOM.enable', {}, sessionId),
      this.cdp.send('Accessibility.enable', {}, sessionId),
      this.cdp.send('Emulation.setDeviceMetricsOverride', {
        width: this.viewportWidth,
        height: this.viewportHeight,
        deviceScaleFactor: 1,
        mobile: false,
      }, sessionId),
    ])

    // Strip `HeadlessChrome` user agent so normal sites behave cleanly
    try {
      const ver = await this.cdp.send('Browser.getVersion')
      const cleanUa = sanitizeUserAgent(ver?.userAgent)
      if (cleanUa) {
        await this.cdp.send('Network.setUserAgentOverride', { userAgent: cleanUa }, sessionId)
      }
    } catch { /* ignore */ }

    await this._refreshTabMeta(tab)
    return tab
  }

  async _createTab(url = 'about:blank', ownerId = '') {
    if (this.tabs.size >= MAX_TABS) {
      const oldestId = this.tabOrder.find(id => this.tabs.get(id)?.ownerId === ownerId)
      if (!oldestId) throw new Error('浏览器标签页已满，请先关闭不用的标签页。')
      await this._closeTab(oldestId)
    }
    const { targetId } = await this.cdp.send('Target.createTarget', { url: 'about:blank' })
    const tab = await this._attachTab(targetId, ownerId)
    if (url && url !== 'about:blank') {
      await this.cdp.send('Page.navigate', { url }, tab.sessionId)
      tab.url = url
    }
    if (this._hasActiveViewer()) {
      void this._ensureScreencast()
    }
    this._bumpState()
    return tab
  }

  async _closeTab(tabId) {
    const tab = this.tabs.get(tabId)
    if (!tab) return
    if (this.humanWait?.tabId === tabId) this.resolveHuman('closed')
    this.tabs.delete(tabId)
    this.tabOrder = this.tabOrder.filter(id => id !== tabId)
    if (this.cdp && !this.cdp.closed) {
      try { await this.cdp.send('Target.closeTarget', { targetId: tab.targetId }) } catch { /* ignore */ }
    }
    if (this.activeTabId === tabId) {
      this.activeTabId = this.tabOrder[this.tabOrder.length - 1] || null
      if (!this.activeTabId && this.cdp && !this.cdp.closed) {
        await this._createTab('about:blank')
      } else if (this._hasActiveViewer()) {
        void this._ensureScreencast()
      }
    }
    this._bumpState()
  }

  async _refreshTabMeta(tab) {
    if (!this.cdp || this.cdp.closed || !tab) return
    try {
      const hist = await this.cdp.send('Page.getNavigationHistory', {}, tab.sessionId, 5000)
      const idx = Number(hist.currentIndex ?? 0)
      const entries = Array.isArray(hist.entries) ? hist.entries : []
      const cur = entries[idx]
      if (cur) {
        if (cur.url) tab.url = cur.url
        if (cur.title) tab.title = cur.title
      }
      tab.canGoBack = idx > 0
      tab.canGoForward = idx < entries.length - 1
    } catch { /* ignore */ }
    try {
      const evalRes = await this.cdp.send('Runtime.evaluate', {
        expression: '({ title: document.title, url: location.href })',
        returnByValue: true,
      }, tab.sessionId, 4000)
      const v = evalRes?.result?.value
      if (v) {
        if (typeof v.title === 'string' && v.title) tab.title = v.title
        if (typeof v.url === 'string' && v.url) tab.url = v.url
      }
    } catch { /* ignore */ }
    this._bumpState()
  }

  _hasActiveViewer() {
    return Date.now() - this.lastViewerPollAt < SCREENCAST_IDLE_STOP_MS
  }

  async _ensureScreencast() {
    if (!this.cdp || this.cdp.closed || !this.activeTabId) return
    const tab = this.tabs.get(this.activeTabId)
    if (!tab) return
    if (this.screencastSessionId === tab.sessionId) return

    this._stopScreencastInternal()
    this.screencastSessionId = tab.sessionId
    this.lastFrameReceivedAt = 0

    try {
      await this.cdp.send('Page.startScreencast', {
        format: 'jpeg',
        quality: 72,
        maxWidth: this.viewportWidth,
        maxHeight: this.viewportHeight,
        everyNthFrame: 1,
      }, tab.sessionId, 8000)
    } catch {
      // Fallback below will handle frame capture
    }

    // Immediate bootstrap frame so newly opened sidebar shows pixels right away
    if (this.screencastSessionId !== tab.sessionId) return
    void this._captureFallbackFrame(tab)

    // Keep-alive fallback ONLY if native screencast stops pushing frames while viewer active
    this.fallbackShotTimer = setInterval(() => {
      if (!this._hasActiveViewer() || !this.cdp || this.cdp.closed) {
        this._stopScreencastInternal()
        return
      }
      if (Date.now() - this.lastFrameReceivedAt > 900) {
        const cur = this.tabs.get(this.activeTabId)
        if (cur) void this._captureFallbackFrame(cur)
      }
    }, 900)
    this.fallbackShotTimer.unref?.()
  }

  async _captureFallbackFrame(tab) {
    if (!this.cdp || this.cdp.closed || !tab) return
    try {
      const res = await this.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }, tab.sessionId, 6000)
      if (!res?.data || tab.id !== this.activeTabId) return
      this.frameSeq += 1
      this.lastFrameReceivedAt = Date.now()
      this.latestFrame = {
        seq: this.frameSeq,
        tabId: tab.id,
        data: res.data,
        mimeType: 'image/jpeg',
        width: this.viewportWidth,
        height: this.viewportHeight,
        timestamp: Date.now(),
      }
      this._wakeWaiters()
    } catch { /* ignore */ }
  }

  _stopScreencastInternal() {
    if (this.fallbackShotTimer) {
      clearInterval(this.fallbackShotTimer)
      this.fallbackShotTimer = null
    }
    if (this.screencastSessionId && this.cdp && !this.cdp.closed) {
      const sid = this.screencastSessionId
      this.screencastSessionId = null
      void this.cdp.send('Page.stopScreencast', {}, sid, 3000).catch(() => {})
    } else {
      this.screencastSessionId = null
    }
  }

  _scheduleScreencastStop() {
    if (this.screencastStopTimer) clearTimeout(this.screencastStopTimer)
    this.screencastStopTimer = setTimeout(() => {
      if (!this._hasActiveViewer()) this._stopScreencastInternal()
    }, SCREENCAST_IDLE_STOP_MS + 500)
    this.screencastStopTimer.unref?.()
  }

  async _waitForSettle(tab, maxMs = 650) {
    const start = Date.now()
    while (tab.loading && Date.now() - start < Math.max(maxMs, 3500)) {
      await sleep(80)
    }
    await sleep(Math.min(260, Math.max(120, maxMs - (Date.now() - start))))
    await this._refreshTabMeta(tab)
  }

  async _collectInteractiveRects(tab) {
    const script = `(() => {
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const seen = new Set();
      const out = [];
      const selector = 'a[href], button, input, select, textarea, [role="button"], [role="link"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="menuitem"], [role="option"], [contenteditable="true"], [tabindex]:not([tabindex="-1"])';
      function walk(root) {
        let els = [];
        try { els = root.querySelectorAll(selector); } catch { return; }
        for (const el of els) {
          if (seen.has(el)) continue;
          seen.add(el);
          const rect = el.getBoundingClientRect();
          if (rect.width < 2 || rect.height < 2) continue;
          if (rect.bottom < -40 || rect.top > vh + 40 || rect.right < -40 || rect.left > vw + 40) continue;
          const cs = getComputedStyle(el);
          if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
          const tag = el.tagName.toLowerCase();
          const role = (el.getAttribute('role') || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'textarea' ? 'textbox' : tag === 'select' ? 'combobox' : tag === 'input' ? (el.type === 'checkbox' ? 'checkbox' : el.type === 'radio' ? 'radio' : el.type === 'submit' || el.type === 'button' ? 'button' : 'textbox') : 'element')).toLowerCase();
          const label = (
            el.getAttribute('aria-label')
            || el.getAttribute('placeholder')
            || el.getAttribute('title')
            || (el.labels && el.labels[0] ? el.labels[0].innerText : '')
            || (tag === 'input' && (el.type === 'submit' || el.type === 'button') ? el.value : '')
            || el.innerText
            || el.getAttribute('alt')
            || ''
          ).replace(/\\s+/g, ' ').trim().slice(0, 100);
          out.push({
            tag,
            type: el.type || '',
            role,
            name: label,
            href: tag === 'a' ? (el.getAttribute('href') || '').slice(0, 120) : '',
            value: (tag === 'input' || tag === 'textarea' || tag === 'select') && el.type !== 'password' ? String(el.value || '').slice(0, 60) : '',
            checked: typeof el.checked === 'boolean' && (el.type === 'checkbox' || el.type === 'radio') ? el.checked : undefined,
            disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
            rect: {
              x: Math.round(rect.left),
              y: Math.round(rect.top),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
          });
          if (out.length >= 180) return;
        }
        let all = [];
        try { all = root.querySelectorAll('*'); } catch { return; }
        for (const el of all) {
          if (el.shadowRoot) {
            walk(el.shadowRoot);
            if (out.length >= 180) return;
          }
        }
      }
      walk(document);
      const bodyText = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim().slice(0, 1800);
      return {
        title: document.title || '',
        url: location.href || '',
        scrollY: Math.round(window.scrollY || 0),
        scrollHeight: Math.round(document.documentElement.scrollHeight || 0),
        viewportWidth: vw,
        viewportHeight: vh,
        elements: out,
        bodyText,
      };
    })()`

    const res = await this.cdp.send('Runtime.evaluate', { expression: script, returnByValue: true }, tab.sessionId, 10_000)
    return res?.result?.value || { title: tab.title, url: tab.url, elements: [], bodyText: '', scrollY: 0, scrollHeight: 0 }
  }

  // ── Public AI Tool Operations ─────────────────────────────────────────────

  // Serialize allocation and selection only. Navigation and CDP calls retain
  // their own tab object so another session can work concurrently.
  _selectTab(ownerId, action = 'use', tabId = '') {
    const select = async () => {
      if (this.humanWait && ownerId) throw new Error('浏览器正在等待人工接管，请稍后重试。')
      const active = await this.ensureRunning()
      const owned = [...this.tabs.values()].filter(tab => !ownerId || tab.ownerId === ownerId)
      let tab = !ownerId ? active : owned.find(t => t.selected) ?? owned.at(-1)
      if (action === 'list') return tab
      if ((action === 'switch' || action === 'close') && tabId) {
        tab = owned.find(t => t.id === tabId)
        if (!tab) throw new Error(`未找到标签页：${tabId}`)
      }
      if (action === 'close') {
        if (tab) await this._closeTab(tab.id)
        return ownerId ? owned.find(t => t.selected && t !== tab) ?? owned.filter(t => t !== tab).at(-1)
          : this.tabs.get(this.activeTabId)
      }
      if (action === 'switch' && !tabId) throw new Error('请提供标签页 ID。')
      if (!tab && ownerId && !active?.ownerId && active?.url === 'about:blank') {
        tab = active
        tab.ownerId = ownerId
      } else if (!tab || action === 'new') {
        tab = await this._createTab('about:blank', ownerId)
      }
      for (const t of this.tabs.values()) {
        if (t.ownerId === tab.ownerId) t.selected = t === tab
      }
      if (this.activeTabId !== tab.id) {
        this.activeTabId = tab.id
        if (this._hasActiveViewer()) void this._ensureScreencast()
        this._bumpState()
      }
      return tab
    }
    const selected = this.tabQueue.then(select)
    this.tabQueue = selected.then(() => {}, () => {})
    return selected
  }

  async open({ url, newTab = false, sessionId = '' } = {}) {
    const check = validateNavigationUrl(url, this._getBlockedOriginsList())
    if (!check.ok) throw new Error(check.error)

    const targetTab = await this._selectTab(sessionId, newTab ? 'new' : 'use')
    this._triggerAutoOpen(sessionId, `正在打开 ${check.url}`, check.url)

    targetTab.loading = true
    this._bumpState()
    await this.cdp.send('Page.navigate', { url: check.url }, targetTab.sessionId, 25_000)
    targetTab.url = check.url
    await this._waitForSettle(targetTab, 1200)
    if (this._hasActiveViewer()) {
      void this._ensureScreencast()
      void this._captureFallbackFrame(targetTab)
    }

    const snap = await this.snapshot({ includeText: true, silent: true }, targetTab)
    return {
      tabId: targetTab.id,
      url: targetTab.url,
      title: targetTab.title,
      viewport: { width: this.viewportWidth, height: this.viewportHeight },
      elementCount: snap.elementCount,
      snapshot: snap.snapshot,
    }
  }

  async snapshot({ includeText = true, maxElements = 120, silent = false, sessionId = '' } = {}, pinnedTab) {
    const tab = pinnedTab ?? await this._selectTab(sessionId)
    if (!silent) {
      this._emitAnim('scan', { label: '扫描页面结构' })
    }
    await this._refreshTabMeta(tab)

    // Combine AX tree hints + shadow-DOM interactive bounding rects
    let axSummary = []
    try {
      const ax = await this.cdp.send('Accessibility.getFullAXTree', {}, tab.sessionId, 8000)
      const nodes = Array.isArray(ax?.nodes) ? ax.nodes : []
      for (const n of nodes) {
        const role = String(n?.role?.value || '')
        if (!role || SKIP_AX_ROLES.has(role) || !INTERACTIVE_ROLES.has(role.toLowerCase())) continue
        const name = String(n?.name?.value || '').trim().slice(0, 80)
        if (name) axSummary.push(`${role}:${name}`)
        if (axSummary.length >= 60) break
      }
    } catch { /* AX tree optional fallback */ }

    const dom = await this._collectInteractiveRects(tab)
    tab.refMap.clear()

    const lines = [
      `页面: ${dom.title || tab.title || '(无标题)'}`,
      `URL: ${dom.url || tab.url}`,
      `滚动: ${dom.scrollY}px / ${dom.scrollHeight}px（视口 ${dom.viewportWidth}×${dom.viewportHeight}）`,
      '',
      '可交互元素（使用 ref 如 "e1" 调用 browser_click / browser_type）：',
    ]

    const limited = (dom.elements || []).slice(0, Math.max(10, Math.min(180, Number(maxElements) || 120)))
    limited.forEach((el, idx) => {
      const ref = `e${idx + 1}`
      tab.refMap.set(ref, {
        ref,
        tag: el.tag,
        role: el.role,
        name: el.name,
        rect: el.rect,
        disabled: el.disabled,
      })
      const parts = [`[${ref}]`, el.role]
      if (el.name) parts.push(`"${el.name}"`)
      if (el.value) parts.push(`value="${el.value}"`)
      if (el.checked !== undefined) parts.push(el.checked ? '[checked]' : '[unchecked]')
      if (el.disabled) parts.push('[disabled]')
      if (el.href) parts.push(`→ ${el.href}`)
      lines.push(parts.join(' '))
    })

    if (limited.length === 0) {
      lines.push('（当前视口未检测到可交互元素）')
      if (axSummary.length > 0) {
        lines.push(`AX 提示: ${axSummary.slice(0, 12).join(', ')}`)
      }
    }

    if (includeText && dom.bodyText) {
      lines.push('', '页面正文摘录：', dom.bodyText.slice(0, 1400))
    }

    return {
      tabId: tab.id,
      url: dom.url || tab.url,
      title: dom.title || tab.title,
      elementCount: limited.length,
      snapshot: lines.join('\n'),
    }
  }

  _resolveTargetCoords(tab, { ref, x, y }) {
    if (ref) {
      const cleanRef = String(ref).trim().replace(/^@/, '')
      const entry = tab.refMap.get(cleanRef)
      if (!entry) {
        throw new Error(`未找到元素引用 "${cleanRef}"，请先调用 browser_snapshot 获取最新页面元素编号。`)
      }
      const r = entry.rect
      return {
        x: Math.round(r.x + r.width / 2),
        y: Math.round(r.y + r.height / 2),
        rect: r,
        label: entry.name ? `${entry.role}「${entry.name.slice(0, 20)}」` : entry.role,
        ref: cleanRef,
      }
    }
    const nx = Number(x)
    const ny = Number(y)
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
      throw new Error('请提供 ref（如 "e1"）或坐标 (x, y)。')
    }
    return {
      x: Math.max(0, Math.min(this.viewportWidth, Math.round(nx))),
      y: Math.max(0, Math.min(this.viewportHeight, Math.round(ny))),
      rect: null,
      label: `(${Math.round(nx)}, ${Math.round(ny)})`,
      ref: null,
    }
  }

  async _moveVirtualCursor(tab, toX, toY, label = '', rect = null) {
    const fromX = tab.cursor.x
    const fromY = tab.cursor.y
    if (rect) {
      this._emitAnim('highlight', { rect, label })
    }
    this._emitAnim('move', { fromX, fromY, x: toX, y: toY, label, rect })
    tab.cursor = { x: toX, y: toY }
    await sleep(this.config.animationsEnabled ? 220 : 20)
  }

  async click({ ref, x, y, button = 'left', clickCount = 1, sessionId = '' } = {}) {
    const tab = await this._selectTab(sessionId)
    const target = this._resolveTargetCoords(tab, { ref, x, y })
    const btn = button === 'right' || button === 'middle' ? button : 'left'
    const count = Math.max(1, Math.min(3, Number(clickCount) || 1))

    const actionWord = btn === 'right' ? '右键' : (count >= 2 ? '双击' : '点击')
    await this._moveVirtualCursor(tab, target.x, target.y, `${actionWord} · ${target.label}`, target.rect)

    this._emitAnim('click', {
      tabId: tab.id,
      x: target.x,
      y: target.y,
      rect: target.rect,
      button: btn,
      clickCount: count,
      label: `${actionWord} · ${target.label}`,
    })

    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y }, tab.sessionId)
    for (let i = 1; i <= count; i += 1) {
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: btn, clickCount: i }, tab.sessionId)
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: btn, clickCount: i }, tab.sessionId)
    }

    await this._waitForSettle(tab, 550)
    if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)

    const snap = await this.snapshot({ includeText: false, maxElements: 60, silent: true }, tab)
    return {
      ok: true,
      action: `${actionWord} ${target.label}`,
      url: tab.url,
      title: tab.title,
      snapshot: snap.snapshot,
    }
  }

  async type({ ref, text, clear = true, submit = false, sessionId = '' } = {}) {
    const tab = await this._selectTab(sessionId)
    const str = String(text ?? '')
    let target = null
    if (ref) {
      target = this._resolveTargetCoords(tab, { ref })
      await this._moveVirtualCursor(tab, target.x, target.y, `输入 · ${target.label}`, target.rect)
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: target.x, y: target.y }, tab.sessionId)
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: target.x, y: target.y, button: 'left', clickCount: 1 }, tab.sessionId)
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: target.x, y: target.y, button: 'left', clickCount: 1 }, tab.sessionId)
      await sleep(80)
    }

    this._emitAnim('type', {
      tabId: tab.id,
      x: target?.x ?? tab.cursor.x,
      y: target?.y ?? tab.cursor.y,
      rect: target?.rect ?? null,
      label: `输入「${str.slice(0, 18)}${str.length > 18 ? '…' : ''}」`,
    })

    if (clear) {
      const mod = process.platform === 'darwin' ? 4 : 2
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: mod }, tab.sessionId)
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: mod }, tab.sessionId)
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, tab.sessionId)
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 }, tab.sessionId)
    }

    if (str) {
      // `Input.insertText` works reliably for Unicode / Chinese / emoji on all OSes
      await this.cdp.send('Input.insertText', { text: str }, tab.sessionId)
    }

    if (submit) {
      await sleep(60)
      await this.press({ key: 'Enter' }, tab)
    } else {
      await sleep(160)
      if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
    }

    return {
      ok: true,
      typedLength: str.length,
      submitted: Boolean(submit),
      url: tab.url,
      title: tab.title,
    }
  }

  async press({ key = 'Enter', sessionId = '' } = {}, pinnedTab) {
    const tab = pinnedTab ?? await this._selectTab(sessionId)
    const combo = parseKeyCombo(key)
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: combo.text ? 'keyDown' : 'rawKeyDown',
      key: combo.key,
      code: combo.code,
      windowsVirtualKeyCode: combo.keyCode,
      modifiers: combo.modifiers,
      ...(combo.text ? { text: combo.text } : {}),
    }, tab.sessionId)
    await this.cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: combo.key,
      code: combo.code,
      windowsVirtualKeyCode: combo.keyCode,
      modifiers: combo.modifiers,
    }, tab.sessionId)
    await this._waitForSettle(tab, 450)
    if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
    return { ok: true, key: String(key), url: tab.url, title: tab.title }
  }

  async scroll({ direction = 'down', amount = 480, sessionId = '' } = {}) {
    const tab = await this._selectTab(sessionId)
    const dist = Math.max(80, Math.min(2400, Number(amount) || 480))
    const dir = String(direction || 'down').toLowerCase()
    const deltaX = dir === 'left' ? -dist : (dir === 'right' ? dist : 0)
    const deltaY = dir === 'up' ? -dist : (dir === 'down' ? dist : 0)
    const cx = Math.round(this.viewportWidth / 2)
    const cy = Math.round(this.viewportHeight / 2)

    this._emitAnim('scroll', { x: cx, y: cy, direction: dir, deltaY, deltaX, label: dir === 'up' ? '向上滚动' : '向下滚动' })
    await this.cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: cx,
      y: cy,
      deltaX,
      deltaY,
    }, tab.sessionId)

    await sleep(300)
    if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
    const snap = await this.snapshot({ includeText: false, maxElements: 50, silent: true }, tab)
    return { ok: true, direction: dir, amount: dist, url: tab.url, title: tab.title, snapshot: snap.snapshot }
  }

  async screenshot({ annotate = false, fullPage = false, sessionId = '' } = {}) {
    const tab = await this._selectTab(sessionId)
    let injected = false
    if (annotate) {
      if (tab.refMap.size === 0) await this.snapshot({ includeText: false, silent: true }, tab)
      const boxes = [...tab.refMap.values()].slice(0, 80).map(e => ({ ref: e.ref, rect: e.rect }))
      try {
        await this.cdp.send('Runtime.evaluate', {
          expression: `(() => {
            const old = document.getElementById('__dsh_som_overlay');
            if (old) old.remove();
            const root = document.createElement('div');
            root.id = '__dsh_som_overlay';
            root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
            const boxes = ${JSON.stringify(boxes)};
            for (const b of boxes) {
              const r = b.rect;
              const box = document.createElement('div');
              box.style.cssText = 'position:fixed;left:'+r.x+'px;top:'+r.y+'px;width:'+r.width+'px;height:'+r.height+'px;border:2px solid #2563eb;border-radius:4px;box-sizing:border-box;background:rgba(37,99,235,0.06);';
              const tag = document.createElement('span');
              tag.textContent = b.ref;
              tag.style.cssText = 'position:absolute;left:-2px;top:-16px;background:#2563eb;color:#fff;font:600 10px/14px ui-monospace,monospace;padding:0 4px;border-radius:3px;white-space:nowrap;';
              box.appendChild(tag);
              root.appendChild(box);
            }
            document.documentElement.appendChild(root);
          })()`,
        }, tab.sessionId, 5000)
        injected = true
        await sleep(60)
      } catch { /* ignore annotation overlay error */ }
    }

    try {
      const res = await this.cdp.send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 78,
        captureBeyondViewport: Boolean(fullPage),
      }, tab.sessionId, 15_000)
      const data = String(res?.data || '')
      if (!data) throw new Error('浏览器未返回截图数据。')
      const bytes = Buffer.from(data, 'base64')
      return {
        summary: `已截取「${tab.title || tab.url}」(${tab.url})，${this.viewportWidth}×${this.viewportHeight}${annotate ? '（已标注 @e 元素框）' : ''}`,
        url: tab.url,
        title: tab.title,
        width: this.viewportWidth,
        height: this.viewportHeight,
        mimeType: 'image/jpeg',
        base64: data,
        buffer: bytes,
      }
    } finally {
      if (injected) {
        await this.cdp.send('Runtime.evaluate', {
          expression: `document.getElementById('__dsh_som_overlay')?.remove()`,
        }, tab.sessionId, 3000).catch(() => {})
      }
    }
  }

  async manageTabs({ action = 'list', url = '', tabId = '', sessionId = '' } = {}) {
    const act = String(action || 'list').toLowerCase()
    const check = act === 'new' && url ? validateNavigationUrl(url, this._getBlockedOriginsList()) : null
    if (check && !check.ok) throw new Error(check.error)
    const tab = await this._selectTab(sessionId, act, tabId)
    if (check) {
      await this.cdp.send('Page.navigate', { url: check.url }, tab.sessionId)
      tab.url = check.url
      await this._waitForSettle(tab, 800)
    }
    return {
      activeTabId: tab?.id ?? null,
      tabs: this._publicTabs(sessionId),
    }
  }

  async inspect({ evalJs = '', includeConsole = true, includeNetwork = true, sessionId = '' } = {}) {
    const tab = await this._selectTab(sessionId)
    await this._refreshTabMeta(tab)
    const out = {
      tabId: tab.id,
      url: tab.url,
      title: tab.title,
    }
    if (includeConsole) {
      out.consoleLogs = tab.consoleLogs.slice(-40)
    }
    if (includeNetwork) {
      out.networkFailures = tab.networkFailures.slice(-30)
    }
    if (evalJs && String(evalJs).trim()) {
      const res = await this.cdp.send('Runtime.evaluate', {
        expression: String(evalJs),
        returnByValue: true,
        awaitPromise: true,
      }, tab.sessionId, 10_000)
      if (res?.exceptionDetails) {
        out.evalError = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Evaluation error'
      } else {
        out.evalResult = res?.result?.value
      }
    }
    return out
  }

  async waitForHuman({ reason = '请完成登录、扫码或验证码操作后点击「继续」', timeoutSec = 300, sessionId = '', signal } = {}) {
    const tab = await this._selectTab(sessionId)
    signal?.throwIfAborted()
    if (this.humanWait) throw new Error('已有人工接管请求，请稍后重试。')
    this._triggerAutoOpen(sessionId, reason, tab.url)
    this._emitAnim('human_wait', { label: String(reason).slice(0, 48) })

    const waitId = `hw-${randomUUID().slice(0, 8)}`
    const timeoutMs = Math.max(15_000, Math.min(900_000, (Number(timeoutSec) || 300) * 1000))

    return new Promise((resolve) => {
      const onAbort = () => this.resolveHuman('aborted')
      signal?.addEventListener('abort', onAbort, { once: true })
      const timer = setTimeout(() => {
        if (this.humanWait?.id === waitId) {
          signal?.removeEventListener('abort', onAbort)
          this.humanWait = null
          this._bumpState()
          resolve({ status: 'timeout', reason: '等待用户接管超时', url: tab.url, title: tab.title })
        }
      }, timeoutMs)

      this.humanWait = {
        id: waitId,
        tabId: tab.id,
        reason: String(reason),
        url: tab.url,
        startedAt: Date.now(),
        resolve: async (resolution) => {
          signal?.removeEventListener('abort', onAbort)
          clearTimeout(timer)
          await this._refreshTabMeta(tab)
          resolve({ status: resolution, url: tab.url, title: tab.title })
        },
      }
      this._bumpState()
    })
  }

  resolveHuman(resolution = 'continued') {
    if (!this.humanWait) return { ok: false, message: '当前没有等待中的接管请求。' }
    const hw = this.humanWait
    this.humanWait = null
    this._emitAnim('idle', { label: 'AI 恢复接管' })
    this._bumpState()
    void hw.resolve(String(resolution || 'continued'))
    return { ok: true, status: this.status() }
  }

  // ── Client UI Transport (Same-Origin Long-Poll & Direct Input) ────────────

  async poll({ lastFrameSeq = 0, lastEventSeq = 0, lastStateSeq = 0, waitMs = 1500, includeFrame = true } = {}) {
    if (includeFrame) {
      this.lastViewerPollAt = Date.now()
      this._scheduleScreencastStop()
      if (this.proc && this.cdp && !this.cdp.closed) {
        void this._ensureScreencast()
      }
    }

    const hasUpdates = () => (
      this.stateSeq > lastStateSeq
      || this.eventSeq > lastEventSeq
      || (includeFrame && this.frameSeq > lastFrameSeq)
    )

    if (!hasUpdates() && waitMs > 0) {
      await new Promise((resolve) => {
        const clampedWait = Math.min(2500, Math.max(50, Number(waitMs) || 1500))
        const onWake = () => {
          clearTimeout(timer)
          resolve()
        }
        const timer = setTimeout(() => {
          this.pollWaiters.delete(onWake)
          resolve()
        }, clampedWait)
        this.pollWaiters.add(onWake)
      })
    }

    const newEvents = this.events.filter(e => e.seq > lastEventSeq && e.tabId === this.activeTabId)
    const sendFrame = includeFrame && this.latestFrame && this.latestFrame.tabId === this.activeTabId && this.latestFrame.seq > lastFrameSeq
      ? {
          seq: this.latestFrame.seq,
          tabId: this.latestFrame.tabId,
          data: this.latestFrame.data,
          mimeType: this.latestFrame.mimeType,
          width: this.latestFrame.width,
          height: this.latestFrame.height,
        }
      : null

    return {
      status: this.status(),
      frame: sendFrame,
      events: newEvents,
    }
  }

  async handleAction({ action, url, tabId } = {}) {
    this._touch()
    const act = String(action || '').toLowerCase()
    if (act === 'start') {
      await this.ensureRunning()
      if (this._hasActiveViewer()) void this._ensureScreencast()
      return this.status()
    }
    if (act === 'stop') {
      await this.stop()
      return this.status()
    }
    if (act === 'navigate') {
      const check = validateNavigationUrl(url, this._getBlockedOriginsList())
      if (!check.ok) throw new Error(check.error)
      const tab = await this.ensureRunning()
      tab.loading = true
      this._bumpState()
      await this.cdp.send('Page.navigate', { url: check.url }, tab.sessionId, 20_000)
      tab.url = check.url
      await this._waitForSettle(tab, 700)
      if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
      return this.status()
    }
    if (act === 'back' || act === 'forward') {
      const tab = await this.ensureRunning()
      const hist = await this.cdp.send('Page.getNavigationHistory', {}, tab.sessionId, 5000)
      const idx = Number(hist.currentIndex ?? 0)
      const target = hist.entries?.[act === 'back' ? idx - 1 : idx + 1]
      if (target) {
        await this.cdp.send('Page.navigateToHistoryEntry', { entryId: target.id }, tab.sessionId, 8000)
        await this._waitForSettle(tab, 500)
        if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
      }
      return this.status()
    }
    if (act === 'reload') {
      const tab = await this.ensureRunning()
      await this.cdp.send('Page.reload', {}, tab.sessionId, 8000)
      await this._waitForSettle(tab, 500)
      if (this._hasActiveViewer()) void this._captureFallbackFrame(tab)
      return this.status()
    }
    if (act === 'newtab' || act === 'switchtab' || act === 'closetab') {
      const mapped = act === 'newtab' ? 'new' : (act === 'switchtab' ? 'switch' : 'close')
      await this.manageTabs({ action: mapped, url, tabId })
      return this.status()
    }
    if (act === 'continue') {
      this.resolveHuman('continued')
      return this.status()
    }
    throw new Error(`未知浏览器操作：${act}`)
  }

  async forwardHumanInput(payload = {}) {
    if (!this.proc || !this.cdp || this.cdp.closed || !this.activeTabId) return { ok: false }
    if (payload.tabId && payload.tabId !== this.activeTabId) return { ok: false }
    const tab = this.tabs.get(this.activeTabId)
    if (!tab) return { ok: false }
    this._touch()

    const kind = String(payload.kind || '')
    const x = Number.isFinite(Number(payload.x)) ? Math.max(0, Math.min(this.viewportWidth, Math.round(Number(payload.x)))) : 0
    const y = Number.isFinite(Number(payload.y)) ? Math.max(0, Math.min(this.viewportHeight, Math.round(Number(payload.y)))) : 0

    if (kind === 'click') {
      const btn = payload.button === 'right' ? 'right' : (payload.button === 'middle' ? 'middle' : 'left')
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, tab.sessionId)
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: btn, clickCount: 1 }, tab.sessionId)
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: btn, clickCount: 1 }, tab.sessionId)
      this._emitAnim('idle', { x, y })
      void this._captureFallbackFrame(tab)
      return { ok: true }
    }
    if (kind === 'mousemove') {
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, tab.sessionId)
      return { ok: true }
    }
    if (kind === 'wheel') {
      const deltaX = Number(payload.deltaX) || 0
      const deltaY = Number(payload.deltaY) || 0
      await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY }, tab.sessionId)
      void this._captureFallbackFrame(tab)
      return { ok: true }
    }
    if (kind === 'text' && typeof payload.text === 'string' && payload.text) {
      await this.cdp.send('Input.insertText', { text: payload.text }, tab.sessionId)
      void this._captureFallbackFrame(tab)
      return { ok: true }
    }
    if (kind === 'key' && typeof payload.key === 'string' && payload.key) {
      await this.press({ key: payload.key }, tab)
      return { ok: true }
    }
    return { ok: false }
  }

  async stop() {
    if (this.screencastStopTimer) {
      clearTimeout(this.screencastStopTimer)
      this.screencastStopTimer = null
    }
    if (this.idleCheckTimer) {
      clearInterval(this.idleCheckTimer)
      this.idleCheckTimer = null
    }
    this._stopScreencastInternal()

    if (this.humanWait) {
      const hw = this.humanWait
      this.humanWait = null
      void hw.resolve('stopped')
    }

    const cdp = this.cdp
    this.cdp = null
    if (cdp) {
      try { await cdp.send('Browser.close', {}, undefined, 2500) } catch { /* ignore */ }
      cdp.close()
    }

    const proc = this.proc
    this.proc = null
    if (proc && !proc.killed) {
      try { proc.kill('SIGTERM') } catch { /* ignore */ }
      await sleep(120)
      try { if (proc.exitCode === null) proc.kill('SIGKILL') } catch { /* ignore */ }
    }

    this.tabs.clear()
    this.tabOrder = []
    this.activeTabId = null
    this.latestFrame = null

    if (this.tempUserDataDir) {
      try { rmSync(this.tempUserDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
      this.tempUserDataDir = null
    }

    this._bumpState()
  }

  async dispose() {
    process.removeListener('exit', this._onProcessExit)
    await this.stop()
  }
}
