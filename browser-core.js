/**
 * Chromium, CDP, proxy, path and configuration primitives shared by the
 * AI Browser lifecycle and Playwright operation layers.
 *
 * @module dsh-agents-hub/browser-core
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  existsSync,
  fsyncSync,
  openSync,
  closeSync,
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
export const MAX_IDLE_TIMEOUT_MIN = 525_600
export const DEFAULT_PROXY_BYPASS_LIST = 'localhost;127.0.0.1;[::1];*.local;100.64.0.0/10'
const PROXY_MODES = new Set(['auto', 'manual', 'direct'])
const BROWSER_PERMISSION_MODES = new Set(['developer', 'daily'])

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

export function defaultBrowserDownloadDir() {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(dshHome, 'ai-browser-downloads')
}

export function normalizeBrowserConfig(raw = {}) {
  const hasIdle = raw.idleTimeoutMinutes !== undefined && raw.idleTimeoutMinutes !== null && raw.idleTimeoutMinutes !== ''
  const idleRaw = hasIdle ? Number(raw.idleTimeoutMinutes) : Number.NaN
  const idleTimeoutMinutes = Number.isFinite(idleRaw) && idleRaw >= 0
    ? (idleRaw === 0 ? 0 : Math.min(MAX_IDLE_TIMEOUT_MIN, Math.max(1, Math.round(idleRaw))))
    : DEFAULT_IDLE_TIMEOUT_MIN
  const proxyMode = PROXY_MODES.has(raw.proxyMode) ? raw.proxyMode : 'auto'
  const permissionMode = BROWSER_PERMISSION_MODES.has(raw.permissionMode) ? raw.permissionMode : 'developer'
  const allowedFileRoots = Array.isArray(raw.allowedFileRoots)
    ? raw.allowedFileRoots.filter(item => typeof item === 'string').map(item => item.trim()).filter(Boolean).slice(0, 32)
    : []
  return {
    customExecutable: typeof raw.customExecutable === 'string' ? raw.customExecutable.trim() : '',
    persistProfile: typeof raw.persistProfile === 'boolean' ? raw.persistProfile : true,
    animationsEnabled: typeof raw.animationsEnabled === 'boolean' ? raw.animationsEnabled : true,
    autoOpenSidebar: typeof raw.autoOpenSidebar === 'boolean' ? raw.autoOpenSidebar : true,
    startOnDshStart: typeof raw.startOnDshStart === 'boolean' ? raw.startOnDshStart : false,
    autoRestartOnCrash: typeof raw.autoRestartOnCrash === 'boolean' ? raw.autoRestartOnCrash : true,
    restoreTabs: typeof raw.restoreTabs === 'boolean' ? raw.restoreTabs : true,
    idleTimeoutMinutes,
    proxyMode,
    proxyServer: typeof raw.proxyServer === 'string' ? raw.proxyServer.trim() : '',
    permissionMode,
    downloadDir: typeof raw.downloadDir === 'string' && raw.downloadDir.trim()
      ? raw.downloadDir.trim()
      : defaultBrowserDownloadDir(),
    allowedFileRoots,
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
  const fd = openSync(tmpPath, 'w')
  try {
    writeFileSync(fd, JSON.stringify(normalized, null, 2), 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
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
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error('CDP 连接已关闭。'))
    }
    this.pending.clear()
    try { this.ws?.close() } catch { /* ignore */ }
    this.ws = null
    this.listeners.clear()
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

export function parseKeyCombo(rawKey) {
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
