import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { findExecutable } from './exec.js'

// The first entry is offered for new installs. Other entries are only for
// matching existing installations. Never derive brew arguments from a receipt.
const catalog = {
  codex: [['cask', 'codex']],
  claude: [['cask', 'claude-code'], ['cask', 'claude-code@latest']],
  agy: [['cask', 'antigravity-cli']],
  doubao: [['cask', 'doubao-cli']],
  kimi: [['formula', 'kimi-code'], ['formula', 'kimi-cli']],
  pi: [['formula', 'pi-coding-agent']],
  workbuddy: [['formula', 'codebuddy-code', 'tencent-codebuddy/tap']],
  opencode: [
    ['formula', 'opencode'],
    ['formula', 'opencode-v2', 'anomalyco/tap'], ['formula', 'opencode', 'anomalyco/tap'],
    ['formula', 'opencode-v2', 'sst/tap'], ['formula', 'opencode', 'sst/tap'],
  ],
}

export function brewCommands() {
  if (process.platform !== 'darwin') return []
  const prefixes = [process.env.HOMEBREW_PREFIX, '/opt/homebrew', '/usr/local']
  const bins = prefixes.filter(p => p && isAbsolute(p)).map(p => findExecutable(join(p, 'bin', 'brew')))
  return [...new Set(bins.filter(Boolean))]
}

// Inspect only the relevant local receipts, without running brew or contacting
// the network on every settings refresh. A file in /opt/homebrew/bin alone may
// belong to npm, a manual install, or even a different cask.
function brewInfo(brew, binName, [kind, token, tap]) {
  const prefix = dirname(dirname(brew))
  const cask = kind === 'cask'
  const path = join(prefix, cask ? 'Caskroom' : 'Cellar', token)
  const bin = join(prefix, 'bin', binName)
  const name = tap ? tap + '/' + token : token
  const base = { source: 'brew', kind, brew, bin, name, path }
  const occupied = lstatSync(bin, { throwIfNoEntry: false })
  if (!occupied && !lstatSync(path, { throwIfNoEntry: false })) return { ...base, action: 'install' }
  if (!occupied) return null
  const target = realpathSync(bin)
  const [folder, ...rest] = relative(realpathSync(path), target).split(sep)
  if (!rest.length || !folder || folder === '..' || isAbsolute(folder)) return null
  const receipt = join(path, cask ? '.metadata' : folder, 'INSTALL_RECEIPT.json')
  const { source } = JSON.parse(readFileSync(receipt, 'utf8'))
  const expected = tap ?? (cask ? 'homebrew/cask' : 'homebrew/core')
  if (source?.tap?.toLowerCase() !== expected) return null
  const version = cask ? source.version : folder
  if (typeof version !== 'string' || !version) return null
  if (cask && folder !== version && folder !== '.homebrew-command-wrappers') return null
  return { ...base, action: 'uninstall', version, receipt,
    note: token === 'kimi-cli' ? '旧版 Python Kimi CLI 已归档。新安装使用 kimi-code。' : null }
}

export function brewTargets(id, binName, brews) {
  const results = []
  if (!Object.hasOwn(catalog, id)) return results
  for (const brew of brews) {
    for (const spec of catalog[id]) {
      try {
        const info = brewInfo(brew, binName, spec)
        if (info?.action === 'uninstall' || (info && brew === brews[0] && spec === catalog[id][0])) results.push(info)
      } catch { /* absent, inaccessible, or unrelated package */ }
    }
  }
  return results
}

export function brewArgs(info, action) {
  return [action === 'update' ? 'upgrade' : action, '--' + info.kind, info.name]
}
