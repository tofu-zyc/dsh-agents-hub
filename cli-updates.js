import semver from 'semver'
import { packages, releaseManifest } from './cli-manager.js'

const HOUR = 3600_000
const legacy = { pi: '@mariozechner/pi-coding-agent', opencode: 'opencode-ai', qoder: '@qoder-ai/qodercli' }

// Only the host's verified package record selects a public metadata endpoint.
// No npm config, authentication headers, CLI arguments or local paths go out.
function feed(id, pkg) {
  if (pkg.source === 'brew') {
    if (!/^[a-z0-9+@.-]+$/i.test(pkg.name) || pkg.name === 'kimi-cli') return
    const kind = pkg.kind === 'cask' ? 'cask' : 'formula'
    return {
      url: 'https://formulae.brew.sh/api/' + kind + '/' + encodeURIComponent(pkg.name) + '.json',
      read: data => kind === 'cask' ? data.version : data.versions?.stable,
      via: 'Homebrew',
    }
  }
  if (pkg.source !== 'npm' && pkg.source !== 'native') return
  if (pkg.source === 'native' && (id === 'agy' || pkg.command === 'qoderclicn')) {
    return { url: releaseManifest(id), read: data => data.version ?? data.latest, via: '官方独立版' }
  }
  const name = pkg.source === 'npm' ? pkg.name
    : id === 'qoder' ? legacy.qoder : packages[id]
  if (!name || (name !== packages[id] && name !== legacy[id])) return
  return {
    url: 'https://registry.npmjs.org/' + name.replace('/', '%2F') + '/latest',
    read: data => data.name === name ? data.version : null,
    via: pkg.source === 'npm' ? 'npm' : 'npm 同名发行版参考',
  }
}

function normalized(value) {
  if (typeof value !== 'string') return null
  // Homebrew may append a cask build number or a formula revision.
  return semver.valid(value.trim().split(',')[0].replace(/_\d+$/, ''))
}

export function createUpdateChecker(request = globalThis.fetch, now = Date.now) {
  const cache = new Map()
  async function latest(source, force) {
    const prior = cache.get(source.url)
    if (prior && (prior.pending || now() < (force ? prior.retryAt : prior.expires))) return prior.promise
    const entry = { pending: true }
    entry.promise = (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await request(source.url, {
            headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(5000),
          })
          if (response.ok) return normalized(source.read(await response.json()))
          if (response.status < 500) return null
        } catch { /* retry a transient network error once */ }
        if (!attempt) await new Promise(resolve => setTimeout(resolve, 300))
      }
      return null
    })().then(version => {
      entry.pending = false
      entry.retryAt = now() + 15_000
      entry.expires = now() + (version ? 6 * HOUR : 5 * 60_000)
      return version
    })
    cache.set(source.url, entry)
    return entry.promise
  }
  return async (installed, force = false) => {
    const entries = await Promise.all(Object.entries(installed).map(async ([id, pkg]) => {
      if (pkg.action !== 'uninstall' || !pkg.actions?.includes('update')) return
      const source = feed(id, pkg)
      const current = normalized(pkg.version)
      const result = { key: pkg.key, current }
      if (!source || !current) return [id, { ...result, status: 'unsupported' }]
      const version = await latest(source, force)
      const status = !version ? 'unavailable'
        : semver.gt(version, current) ? 'available' : 'current'
      return [id, { ...result, status, latest: version, via: source.via }]
    }))
    return { items: Object.fromEntries(entries.filter(Boolean)), checkedAt: now() }
  }
}
