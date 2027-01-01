import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { chmod, link, mkdir, mkdtemp, rm, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { findExecutable, killProcessTree, resolveSpawnTarget, runQuickCommand, spawnCli } from './exec.js'
import { brewArgs, brewCommands, brewTargets } from './homebrew.js'

// Only these fixed targets can cross the RPC boundary. Never take package names,
// shell commands, paths, flags or download URLs from a settings client.
export const packages = Object.freeze({
  codex: '@openai/codex', kimi: '@moonshot-ai/kimi-code', pi: '@earendil-works/pi-coding-agent',
  workbuddy: '@tencent-ai/codebuddy-code', minimax: '@minimax-ai/code', doubao: '@bytedance/doubao-cli',
  qoder: '@qodercn-ai/qoderclicn', zcode: 'zcode-app-cli', claude: '@anthropic-ai/claude-code', opencode: '@opencode/cli',
})
export const updateArgs = Object.freeze({
  codex: ['update'], kimi: ['upgrade', '--yes'], pi: ['update', 'self', '--no-approve'],
  agy: ['update'], workbuddy: ['update'], minimax: ['update'], qoder: ['update'],
  claude: ['update'], opencode: ['upgrade'], doubao: ['update'],
})
const bins = { codex: 'codex', kimi: 'kimi', pi: 'pi', workbuddy: 'codebuddy', minimax: 'mcode',
  doubao: 'doubao', zcode: 'zcode', claude: 'claude', opencode: 'opencode', qoder: 'qoderclicn', agy: 'agy' }
const win = process.platform === 'win32'
const platform = win ? 'windows' : process.platform
const arch = process.arch === 'x64' ? 'amd64' : process.arch
const native = { agy: 'agy', qoder: 'qoderclicn' }
const home = homedir()
const standalone = {
  qoder: join(home, '.qoder-cn', 'bin', 'qoderclicn'),
  agy: win ? join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'agy', 'bin') : join(home, '.local', 'bin'),
}
const ext = win ? '.exe' : ''

export function nativeTarget(id) {
  return Object.hasOwn(native, id) ? join(standalone[id], native[id] + ext) : null
}

function installedVersion(path) {
  try { return readFileSync(path, 'utf8').trim().match(/^v?[0-9]+(?:[.][0-9]+){1,3}(?:-[a-zA-Z0-9.-]+)?$/)?.[0] }
  catch { return undefined }
}

function manifest(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return null }
}

function real(path) {
  if (!path) return null
  try { return realpathSync(path) } catch { return null }
}

function sameFile(a, b) {
  if (!a || !b) return false
  if (a === b) return true
  const target = real(a)
  return Boolean(target && target === real(b))
}

function belongsTo(file, directory) {
  const root = real(directory)
  const path = real(file)
  if (!root || !path) return false
  const rel = relative(root, path)
  return rel && !isAbsolute(rel) && rel.split(sep)[0] !== '..'
}

function npmCommand() {
  const bin = findExecutable('npm') || findExecutable(join(dirname(process.execPath), win ? 'npm.cmd' : 'npm'))
  if (!bin || !isAbsolute(bin)) return null
  if (!win) return [bin]
  const js = join(dirname(bin), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  return existsSync(js) ? [process.execPath, js] : null
}

function execute([file, ...args], timeout = 300000, output = null, prefix = null) {
  return new Promise((ok, fail) => {
    const env = { ...process.env }
    delete env.PI_SELF_UPDATE_COMMAND
    if (prefix) env.npm_config_prefix = prefix
    const child = spawnCli(file, args, {
      env,
      shell: false, windowsHide: true, cwd: homedir(), detached: !win,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const timer = setTimeout(() => killProcessTree(child), timeout)
    let stdout = '', stderr = ''
    const copy = output ? pipeline(child.stdout, createWriteStream(output, { flags: 'wx' })) : null
    copy?.catch(() => killProcessTree(child))
    if (!output) child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-8192) })
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-8192) })
    child.on('error', () => { clearTimeout(timer); fail(new Error('无法启动安装程序，请检查 ' + basename(file) + ' 是否可用。')) })
    child.on('close', async code => {
      clearTimeout(timer)
      try { await copy } catch { return fail(new Error('写入可执行文件失败。')) }
      if (code === 0) return ok(stdout.trim())
      const reason = /(?:code\s+)(E[A-Z0-9_]+)/i.exec(stderr)?.[1] || code || '超时'
      fail(new Error('安装管理命令失败（' + reason + '），请检查网络、目录权限或正在使用的 CLI。'))
    })
  })
}

let npmBinDir
export function globalCommand(name) {
  return npmBinDir ? join(npmBinDir, name + (win ? '.cmd' : '')) : null
}

export async function globalPrefix() {
  const npm = npmCommand()
  const prefix = npm ? await execute([...npm, 'prefix', '-g'], 12000).catch(() => '') : ''
  if (!isAbsolute(prefix) || /[\r\n]/.test(prefix)) {
    npmBinDir = null
    return null
  }
  npmBinDir = win ? prefix : join(prefix, 'bin')
  return prefix
}

// Detect supported standalone installers by their published layout, independently
// of the user's command override. Arbitrary paths must never become uninstall targets.
function existingStandalone(id, active) {
  const agent = join(home, '.pi', 'agent')
  const dir = join(agent, 'install')
  const minimax = join(home, '.minimax-code')
  const layouts = {
    codex: join(home, '.local', 'bin', 'codex' + ext),
    workbuddy: join(home, '.local', 'bin', 'codebuddy' + ext),
    minimax: join(minimax, 'bin', 'mcode' + ext),
    kimi: join(home, '.kimi-code', 'bin', 'kimi' + ext),
    claude: join(home, '.local', 'bin', 'claude' + ext),
    pi: join(agent, 'bin', win ? 'pi.cmd' : 'pi'),
    opencode: join(home, '.opencode', 'bin', 'opencode' + ext),
    ...Object.fromEntries(Object.keys(native).map(k => [k, nativeTarget(k)])),
  }
  const qoderGlobal = join(home, '.qoder', 'bin', 'qodercli', 'qodercli' + ext)
  const international = id === 'qoder' && sameFile(active, qoderGlobal)
  const path = international ? qoderGlobal : layouts[id]
  if (!path || !existsSync(path)) return null
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return null
  const command = international ? 'qodercli' : bins[id]
  const version = id === 'qoder' ? installedVersion(join(dirname(path), 'version.txt'))
    : id === 'pi' ? installedVersion(join(dir, 'current-version')) : undefined
  // The shared ~/.local/bin directory also contains npm, uv and Homebrew
  // symlinks. Never assume that a link named "claude" or "codex" is native.
  const links = {
    codex: join(home, '.codex', 'packages', 'standalone', 'releases'),
    claude: join(home, '.local', 'share', 'claude', 'versions'),
    workbuddy: join(home, '.local', 'share', 'codebuddy'),
  }
  if (stat.isSymbolicLink()) {
    if (id === 'qoder' && version) {
      const target = join(dirname(path), command + '-' + version + ext)
      if (!lstatSync(target, { throwIfNoEntry: false })?.isFile() || !sameFile(path, target)) return null
    } else if (!links[id] || !belongsTo(path, links[id])) return null
  } else if (!stat.isFile() || id === 'codex') return null
  if (id === 'pi' && manifest(join(dir, 'managed-install.json'))?.kind !== 'pi-managed-install') return null
  if (id === 'minimax' && manifest(join(minimax, 'install.json'))?.product !== 'minimax-code') return null
  return { source: 'native', path, bin: path, name: international ? 'Qoder 独立版' : id === 'qoder' ? 'Qoder CN 独立版' : bins[id] + ' 独立版',
    command,
    action: 'uninstall', version, note: ['pi', 'minimax', 'codex', 'workbuddy', 'claude'].includes(id)
      ? '卸载仅移除主命令，保留版本缓存及其他组件。' : null }
}

function npmInfo(id, prefix, name = packages[id]) {
  const info = { source: 'npm', name, community: id === 'zcode', action: null }
  if (!prefix) return { ...info, note: '未找到 npm 全局目录' }
  const path = join(prefix, win ? '' : 'lib', 'node_modules', name)
  const command = name === '@qoder-ai/qodercli' ? 'qodercli' : bins[id]
  const bin = join(prefix, win ? '' : 'bin', command + (win ? '.cmd' : ''))
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry) {
    if (lstatSync(bin, { throwIfNoEntry: false })) return { ...info, path, note: '命令路径已被占用，请核对安装来源。' }
    return { ...info, path, bin, prefix, action: 'install' }
  }
  const pkg = entry.isDirectory() && manifest(join(path, 'package.json'))
  if (pkg?.name !== name || !pkg.version ||
      (!win && existsSync(bin) && !belongsTo(bin, path))) {
    return { ...info, path, note: '链接或安装不完整，请用原安装方式管理' }
  }
  return { ...info, path, bin, prefix, action: 'uninstall', version: pkg.version }
}

function npmTargets(id, prefix, active) {
  if (!Object.hasOwn(packages, id)) return []
  const results = []
  const legacy = { pi: '@mariozechner/pi-coding-agent', opencode: 'opencode-ai', qoder: '@qoder-ai/qodercli' }[id]
  // A GUI host can resolve a global CLI from a different Node installation.
  // Only search known prefixes, never turn a custom command into --prefix.
  const extra = win ? [process.env.APPDATA && join(process.env.APPDATA, 'npm')]
    : [join(home, '.local'), join(home, '.npm-global'), '/usr/local', '/opt/homebrew', dirname(dirname(process.execPath))]
  const dirs = new Set([prefix])
  if (prefix && active) {
    for (const dir of extra) if (dir && dirname(active) === join(dir, win ? '' : 'bin')) dirs.add(dir)
  }
  for (const dir of dirs) {
    for (const name of [packages[id], legacy].filter(Boolean)) {
      const info = npmInfo(id, dir, name)
      // New Qoder installs always use the vendor release, even with npm available.
      if (info.action === 'uninstall' || (id !== 'qoder' && dir === prefix && name === packages[id])) results.push(info)
    }
  }
  return results
}

function externalInfo(active) {
  const paths = [active, real(active) || ''].map(p => p.replaceAll('\\', '/'))
  const known = [
    [/\.app\/Contents\/|\/cli-agents-shims\/zcode\/|\/ZCode\/resources\//i, '应用内置 CLI'],
    [/\/(?:Cellar|Caskroom)\//, 'Homebrew（未核实安装记录）'],
    [/\/(?:\.?pnpm|pnpm-global)(?:\/|$)/i, 'pnpm'],
    [/\/\.bun\//, 'Bun'],
    [/\/uv\/tools\//, 'uv tool'],
    [/\/pipx\/venvs\//, 'pipx'],
    [/\/\.volta\//, 'Volta'],
    [/\/node_modules\//, '其他 Node.js 安装'],
  ]
  const name = known.find(([pattern]) => paths.some(p => pattern.test(p)))?.[1] ?? '自定义或其他来源'
  return { source: 'external', name, action: null, bin: active, note: '请通过原安装方式更新或卸载。' }
}

function withKey(id, info, active) {
  const args = updateArgs[id]
  if (info.source === 'brew') {
    info.commands = Object.fromEntries(actionsFor(info).map(action => [action, ['brew', ...brewArgs(info, action)].join(' ')]))
    info.updateLabel = info.commands.update
  } else if (info.action === 'uninstall') {
    const useNpm = info.source === 'npm' && (platform === 'darwin' || !args || id === 'qoder' || info.name !== packages[id] || !existsSync(info.bin))
    info.update = useNpm ? null : id === 'opencode' && info.source === 'npm' ? [...args, '--method', 'npm'] : args
    info.updateLabel = info.update ? [info.command || bins[id], ...info.update].join(' ') : 'npm install -g ' + info.name + '@latest'
  }
  const stamp = info.action === 'uninstall' ? lstatSync(info.receipt || info.path, { throwIfNoEntry: false })?.mtimeMs : null
  info.key = createHash('sha256').update(JSON.stringify([id, info.source, info.name, info.kind, info.brew,
    info.path, info.action, info.version, stamp, active, real(info.bin)])).digest('hex')
  return info
}

// Only a verified owner of the active binary may manage it. Installation
// choices are offered only when the CLI is absent. A client selects by opaque
// key; the host rebuilds this same set before it accepts a change.
export function packageChoices(id, prefix, active = '', brews = brewCommands()) {
  if (typeof id !== 'string' || !Object.hasOwn(bins, id)) throw new Error('不支持的 CLI')
  const candidates = brewTargets(id, bins[id], brews)
  const standalone = existingStandalone(id, active)
  if (standalone) candidates.push(standalone)
  if (Object.hasOwn(native, id) && !standalone) {
    const path = nativeTarget(id)
    const occupied = lstatSync(path, { throwIfNoEntry: false })
    candidates.push({ source: 'native', name: id === 'agy' ? 'Google 官方独立版' : 'Qoder CN 官方独立版',
      path, bin: path, action: occupied ? null : 'install', note: occupied ? '目标位置已有文件，请核对安装来源。' : null })
  }
  candidates.push(...npmTargets(id, prefix, active))
  const installed = candidates.filter(c => c.action === 'uninstall')
  if (active) {
    const owner = installed.find(c => sameFile(active, c.bin))
    return [withKey(id, owner || externalInfo(active), active)]
  }
  if (installed.length) return [withKey(id, installed[0], active)]
  const choices = candidates.filter(c => c.action === 'install')
  return (choices.length ? choices : [candidates[0]]).map(c => withKey(id, c, active))
}

export function packageInfo(id, prefix, active) {
  return packageChoices(id, prefix, active)[0]
}

const versionCache = new Map()
export async function describePackage(info) {
  if (info.source === 'native' && info.action === 'uninstall' && !info.version) {
    const cached = versionCache.get(info.bin)
    if (cached?.key !== info.key) {
      const value = runQuickCommand(info.bin, ['--version'], { timeoutMs: 5000 })
        .then(out => out?.match(/\b\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?/)?.[0])
      versionCache.set(info.bin, { key: info.key, value })
    }
    info.version = await versionCache.get(info.bin).value
  }
  return { ...info, actions: actionsFor(info) }
}

async function digest(path, algorithm) {
  const hash = createHash(algorithm)
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  return hash.digest('hex')
}

async function download(url) {
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(240000) })
  if (!res.ok) throw new Error('下载失败，HTTP ' + res.status)
  return res
}

async function removeStandalone(id, info) {
  const path = info.path
  const dir = dirname(path)
  if (id === 'qoder' && info.version && installedVersion(join(dir, 'version.txt')) === info.version) {
    const other = join(dir, info.command + '-' + info.version + ext)
    if (existsSync(other) && lstatSync(other).isFile() &&
        await digest(other, 'sha256') === await digest(path, 'sha256')) await unlink(other)
  }
  await unlink(path)
  if (id === 'pi' && win && existsSync(join(dir, 'pi')) && lstatSync(join(dir, 'pi')).isFile() &&
      readFileSync(join(dir, 'pi'), 'utf8').includes('pi-launcher.js')) await unlink(join(dir, 'pi'))
}

// Extract just one known executable to a new file, never archive paths.
export async function extractCli(archive, exe, member, run = execute) {
  const tar = win ? join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar'
  const entries = (await run([tar, '-tf', archive])).split(/\r?\n/).filter(x => x === member || x === './' + member)
  if (entries.length !== 1) throw new Error('安装包中没有找到唯一的 ' + member + ' 命令。')
  await run([tar, '-xOf', archive, entries[0]], 60000, exe)
}

export function releaseManifest(id) {
  if (id === 'qoder') return 'https://static.qoder.com.cn/qoder-cli-cn/channels/manifest.json'
  if (id === 'agy') return 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/' + platform + '_' + arch + '.json'
}

async function installStandalone(id, info) {
  const path = info.path
  const nativeDir = dirname(path)
  const qoder = id === 'qoder'
  const data = await (await download(releaseManifest(id))).json()
  const file = qoder ? data.files.find(f => f.os === platform && f.arch === arch && !f.url.includes('-legacy.')) : data
  const algorithm = qoder ? 'sha256' : 'sha512'
  const origin = qoder ? 'https://static.qoder.com.cn' : 'https://storage.googleapis.com'
  if (!file?.[algorithm] || new URL(file.url).origin !== origin) throw new Error('未找到适用于本机的可信安装包。')
  await mkdir(nativeDir, { recursive: true })
  const temp = await mkdtemp(join(nativeDir, '.install-'))
  try {
    const archive = join(temp, 'download')
    await pipeline((await download(file.url)).body, createWriteStream(archive, { flags: 'wx' }))
    if (await digest(archive, algorithm) !== file[algorithm].toLowerCase()) throw new Error('安装包校验失败。')
    let exe = archive
    if (qoder || new URL(file.url).pathname.endsWith('.tar.gz')) {
      exe = join(temp, native[id] + ext)
      await extractCli(archive, exe, qoder ? 'qoderclicn' + ext : 'antigravity')
    }
    await chmod(exe, 0o755)
    if (existsSync(path)) throw new Error('检测到新的安装，已取消操作。')
    if (qoder) await execute([exe, 'install', '--force'])
    else await link(exe, path)
  } finally { await rm(temp, { recursive: true, force: true }) }
}

export function actionsFor(info) {
  return info.action === 'uninstall' ? ['update', 'uninstall'] : info.action ? ['install'] : []
}

export async function changePackage(id, action, info, run = execute) {
  if (!actionsFor(info).includes(action)) throw new Error('安装状态已变化，请重新扫描。')
  if (info.source === 'brew') {
    await run([info.brew, ...brewArgs(info, action)])
    const installed = brewTargets(id, bins[id], [info.brew]).some(p => p.name === info.name && p.action === 'uninstall')
    if (action === 'uninstall' ? installed || existsSync(info.receipt) : !installed) {
      throw new Error('无法确认 Homebrew 安装状态，请重新扫描。')
    }
    return
  } else if (action === 'update' && info.update) {
    const target = resolveSpawnTarget(info.bin)
    if (!target || target.shell) throw new Error('无法直接执行更新命令，请检查 CLI 路径。')
    await run([target.command, ...target.prefixArgs, ...info.update], 300000, null, info.prefix)
  } else if (info.source === 'native') {
    if (action === 'install') await installStandalone(id, info)
    else await removeStandalone(id, info)
  } else {
    const npm = npmCommand()
    if (!npm) throw new Error('未找到 npm。')
    await run([...npm, action === 'update' ? 'install' : action, '--global', '--prefix', info.prefix,
      '--no-audit', '--no-fund', ...(id === 'pi' ? ['--ignore-scripts'] : []),
      action !== 'uninstall' ? info.name + '@latest' : info.name])
  }
  versionCache.delete(info.bin)
  if (existsSync(info.path) === (action === 'uninstall') || (action === 'install' && !existsSync(info.bin))) throw new Error('无法确认安装状态，请重新扫描。')
}

let job = null
export function currentJob() { return job }
export function startChange(id, action, info, refresh, change = changePackage) {
  if (job?.running) throw new Error('已有 CLI 安装任务正在运行。')
  if (!actionsFor(info).includes(action)) throw new Error('安装状态已变化，请重新扫描。')
  job = { key: randomUUID(), id, action, running: true }
  const active = job
  Promise.resolve().then(() => change(id, action, info))
    .catch(error => { active.error = error.message })
    .finally(async () => {
      try { await refresh() } catch { active.error ||= '请重新扫描 CLI 状态。' }
      active.running = false
    })
  return { ...active }
}
