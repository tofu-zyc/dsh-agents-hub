import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import semver from 'semver'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url))).packages['']

test('Hub supports the tested DSH builds and excludes hosts outside the supported range', () => {
  assert.equal(lock.version, manifest.version)
  assert.deepEqual(lock.engines, manifest.engines)
  assert.deepEqual(lock.peerDependencies, manifest.peerDependencies)
  // DSH opts into prereleases for engines.dsh. npm matches peers with the
  // default rules, which require each prerelease tuple to be named.
  const admits = version => semver.satisfies(version, manifest.engines.dsh, { includePrerelease: true })
  for (const [host, schema] of [['0.4.0-rc.2', '3.21.0'], ['0.4.1-alpha.1', '3.21.1-alpha.2'], ['0.4.1-alpha.2', '3.21.1-alpha.3']]) {
    assert.ok(admits(host), host)
    for (const [name, range] of Object.entries(manifest.peerDependencies)) {
      if (name.startsWith('@deepseek-ai/dsh-')) assert.ok(semver.satisfies(host, range), name + ' ' + host)
    }
    assert.ok(semver.satisfies(schema, manifest.peerDependencies['@deepseek-ai/schemastery']))
  }
  for (const version of ['0.2.0-rc.2', '0.3.0-rc.5', '0.4.0-rc.1', '0.5.0-alpha.1', '0.5.0']) {
    assert.equal(admits(version), false, version)
  }
})
