import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// Isolate the installers from the developer's actual home and installed CLIs.
const win = process.platform === 'win32'
const home = mkdtempSync(join(tmpdir(), 'hub-sources-'))
const homeVar = win ? 'USERPROFILE' : 'HOME'
const previous = process.env[homeVar]
const local = process.env.LOCALAPPDATA
process.env[homeVar] = home
if (win) process.env.LOCALAPPDATA = join(home, 'AppData', 'Local')
after(() => {
  if (win && local === undefined) delete process.env.LOCALAPPDATA
  else if (win) process.env.LOCALAPPDATA = local
  if (previous === undefined) delete process.env[homeVar]
  else process.env[homeVar] = previous
  rmSync(home, { recursive: true, force: true })
})
const { actionsFor, changePackage, extractCli, packageChoices } = await import('../cli-manager.js')
const { runQuickCommand } = await import('../exec.js')

function file(path, text = '') {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, { mode: 0o755 })
  return path
}

function fixture() {
  const prefix = mkdtempSync(join(home, 'brew-'))
  const brew = join(prefix, 'bin', 'brew')
  const npm = join(prefix, 'npm')
  const scan = (id, active = '', dir = npm) => packageChoices(id, dir, active, [brew])
  function install(kind, name, command, version, tap) {
    const cask = kind === 'cask'
    const root = join(prefix, cask ? 'Caskroom' : 'Cellar', name)
    const receipt = join(root, cask ? '.metadata' : version, 'INSTALL_RECEIPT.json')
    file(receipt, JSON.stringify({ source: { version, tap } }))
    const target = file(join(root, version, 'bin', command))
    const bin = join(prefix, 'bin', command)
    // A directory junction works without Windows developer mode.
    if (win) symlinkSync(dirname(target), dirname(bin), 'junction')
    else {
      mkdirSync(dirname(bin), { recursive: true })
      symlinkSync(target, bin)
    }
    return { bin, target, receipt, root }
  }
  return { brew, npm, scan, install, prefix }
}

test('fresh macOS installs offer fixed CLI packages and preserve npm/native alternatives', () => {
  const { scan } = fixture()
  const expected = {
    codex: '--cask codex', claude: '--cask claude-code', agy: '--cask antigravity-cli',
    doubao: '--cask doubao-cli', pi: '--formula pi-coding-agent', kimi: '--formula kimi-code',
    opencode: '--formula opencode', workbuddy: '--formula tencent-codebuddy/tap/codebuddy-code',
  }
  for (const [id, arg] of Object.entries(expected)) {
    const [brew, fallback] = scan(id)
    assert.equal(brew.commands?.install, 'brew install ' + arg, id)
    assert.equal(fallback.source, id === 'agy' ? 'native' : 'npm')
    assert.notEqual(brew.key, fallback.key)
    assert.equal(scan(id)[1].key, fallback.key)
    assert.deepEqual(actionsFor(brew), ['install'])
  }
  for (const id of ['qoder', 'zcode', 'minimax']) assert.ok(scan(id).every(c => c.source !== 'brew'))
  assert.deepEqual(scan('codex', '', null).map(c => c.source), ['brew'])
  assert.deepEqual(packageChoices('codex', null, '', []).map(actionsFor), [[]])
})

test('Codex Cask without npm uses the same brew for all three actions', async () => {
  const { brew, scan, install } = fixture()
  const [before] = scan('codex', '', null)
  let files
  await changePackage('codex', 'install', before, async args => {
    assert.deepEqual(args, [brew, 'install', '--cask', 'codex'])
    files = install('cask', 'codex', 'codex', '0.180.0', 'homebrew/cask')
  })
  const [pkg] = scan('codex', files.bin, null)
  assert.equal(pkg.version, '0.180.0')
  assert.notEqual(before.key, pkg.key)
  assert.equal(pkg.updateLabel, 'brew upgrade --cask codex')
  assert.equal(scan('codex', files.target)[0].source, 'brew')
  await changePackage('codex', 'update', pkg, async args => {
    assert.deepEqual(args, [brew, 'upgrade', '--cask', 'codex'])
  })
  await assert.rejects(changePackage('codex', 'uninstall', pkg, async () => {}), /无法确认/)
  await changePackage('codex', 'uninstall', pkg, async args => {
    assert.deepEqual(args, [brew, 'uninstall', '--cask', 'codex'])
    rmSync(dirname(files.bin), { recursive: true })
    rmSync(files.root, { recursive: true })
  })
  assert.equal(scan('codex')[0].action, 'install')
})

test('formula updates follow the installed tap and reject unrelated or missing receipts', async () => {
  const { brew, scan, install } = fixture()
  const { bin, receipt } = install('formula', 'opencode-v2', 'opencode', '2.6.0_1', 'anomalyco/tap')
  const [pkg] = scan('opencode', bin)
  assert.equal(pkg.version, '2.6.0_1')
  await changePackage('opencode', 'update', pkg, async args => {
    assert.deepEqual(args, [brew, 'upgrade', '--formula', 'anomalyco/tap/opencode-v2'])
  })
  for (const text of ['{"source":{"tap":"unknown/tap"}}', '{']) {
    file(receipt, text)
    const [other] = scan('opencode', bin)
    assert.notEqual(other.key, pkg.key)
    assert.deepEqual(actionsFor(other), [])
  }
  rmSync(receipt)
  assert.deepEqual(actionsFor(scan('opencode', bin)[0]), [])
})

test('active command wins over other copies, app bundles and unknown files stay read-only', () => {
  const { scan, install, npm, prefix } = fixture()
  const { bin } = install('cask', 'codex', 'codex', '0.180.0', 'homebrew/cask')
  const [global] = packageChoices('codex', npm, '', [])
  file(join(global.path, 'package.json'), JSON.stringify({ name: global.name, version: '0.179.0' }))
  if (win) file(global.bin)
  else {
    mkdirSync(dirname(global.bin), { recursive: true })
    symlinkSync(file(join(global.path, 'bin', 'codex.js')), global.bin)
  }
  assert.deepEqual(scan('codex', global.bin).map(p => p.source), ['npm'])
  assert.deepEqual(scan('codex', bin).map(p => p.source), ['brew'])
  for (const other of ['Codex.app/Contents/Resources/codex', 'custom/codex', 'Library/pnpm/codex', '.bun/bin/codex']) {
    const [pkg] = scan('codex', file(join(prefix, other)))
    assert.equal(pkg.source, 'external')
    assert.deepEqual(actionsFor(pkg), [])
  }
})

test('a shared Homebrew and npm prefix is classified by the actual executable', { skip: win }, async () => {
  const { prefix, scan } = fixture()
  const [brew, npm] = scan('codex', '', prefix)
  assert.equal(brew.bin, npm.bin)
  file(join(npm.path, 'package.json'), JSON.stringify({ name: npm.name, version: '0.179.0' }))
  mkdirSync(dirname(npm.bin), { recursive: true })
  symlinkSync(file(join(npm.path, 'bin', 'codex.js')), npm.bin)
  const [pkg] = scan('codex', npm.bin, prefix)
  assert.equal(pkg.source, 'npm')
  if (process.platform === 'darwin') {
    await changePackage('codex', 'update', pkg, async args => {
      assert.equal(args[args.indexOf('--prefix') + 1], prefix)
      assert.equal(args.at(-1), '@openai/codex@latest')
    })
  }
  rmSync(npm.bin)
  symlinkSync(file(join(home, 'custom', 'codex')), npm.bin)
  const [other] = scan('codex', npm.bin, prefix)
  assert.notEqual(other.key, pkg.key)
  assert.deepEqual(actionsFor(other), [])
})

test('Qoder accepts the recorded version link but no other symlink', { skip: win }, () => {
  const dir = join(home, '.qoder-cn', 'bin', 'qoderclicn')
  const bin = join(dir, 'qoderclicn')
  file(join(dir, 'version.txt'), '1.2.7')
  symlinkSync(file(join(dir, 'qoderclicn-1.2.7')), bin)
  const [pkg] = packageChoices('qoder', null, bin, [])
  assert.equal(pkg.version, '1.2.7')
  assert.equal(pkg.updateLabel, 'qoderclicn update')
  rmSync(bin)
  symlinkSync(file(join(home, 'other', 'qoderclicn')), bin)
  assert.deepEqual(actionsFor(packageChoices('qoder', null, bin, [])[0]), [])
})

test('Unix standalone launchers must link to the vendor directory', { skip: win }, () => {
  for (const [id, target] of [['codex', '.codex/packages/standalone/releases/1/bin/codex'], ['claude', '.local/share/claude/versions/1.0.0']]) {
    const bin = join(home, '.local', 'bin', id)
    mkdirSync(dirname(bin), { recursive: true })
    symlinkSync(file(join(home, target)), bin)
    const [pkg] = packageChoices(id, null, bin, [])
    assert.equal(pkg.source, 'native')
    assert.equal(pkg.updateLabel, id + ' update')
    rmSync(bin)
    symlinkSync(file(join(home, 'other', id)), bin)
    assert.deepEqual(actionsFor(packageChoices(id, null, bin, [])[0]), [])
    rmSync(bin)
  }
})

test('Unix child PATH supports env node launchers without changing the parent', { skip: win }, async () => {
  const path = file(join(home, '.minimax-code', 'bin', 'mcode'), '#!/usr/bin/env node\nconsole.log("ok")\n')
  file(join(home, '.minimax-code', 'install.json'), '{"product":"minimax-code"}')
  const env = { PATH: '/usr/bin:/bin' }
  assert.equal((await runQuickCommand('mcode', [], { env }))?.trim(), 'ok')
  assert.equal(env.PATH, '/usr/bin:/bin')
  assert.equal(packageChoices('minimax', null, path, [])[0].source, 'native')
})

test('AgY installer verifies and extracts the archive instead of linking gzip bytes', async t => {
  const archive = join(home, 'release.tar.gz')
  file(join(home, 'antigravity'), 'mock executable')
  const tar = win ? join(process.env.SystemRoot, 'System32', 'tar.exe') : '/usr/bin/tar'
  execFileSync(tar, ['-czf', archive, '-C', home, 'antigravity'], { windowsHide: true })
  const payload = readFileSync(archive)
  const url = 'https://storage.googleapis.com/antigravity-public/test.tar.gz'
  const manifest = { url, sha512: 'invalid' }
  t.mock.method(globalThis, 'fetch', async input => input === url ? new Response(payload) : Response.json(manifest))
  const [info] = packageChoices('agy', null, '', [])
  assert.ok(info.bin.startsWith(home))
  await assert.rejects(changePackage('agy', 'install', info), /校验失败/)
  manifest.sha512 = createHash('sha512').update(payload).digest('hex')
  await changePackage('agy', 'install', info)
  assert.equal(readFileSync(info.bin, 'utf8'), 'mock executable')
})

test('archive extraction rejects ambiguous or unrelated members', async () => {
  for (const list of ['../antigravity', 'antigravity\n./antigravity', 'other']) {
    await assert.rejects(extractCli('archive', 'exe', 'antigravity', async () => list), /唯一/)
  }
})
