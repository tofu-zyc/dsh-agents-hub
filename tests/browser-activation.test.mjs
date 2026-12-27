import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

test('plugin activation does not resolve playwright-core before the browser starts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-agents-hub-activation-'))
  try {
    const blocker = join(dir, 'block-playwright.mjs')
    writeFileSync(blocker, [
      'export async function resolve(specifier, context, nextResolve) {',
      "  if (specifier === 'playwright-core') throw new Error('playwright-core was imported during plugin activation')",
      '  return nextResolve(specifier, context)',
      '}',
    ].join('\n'), 'utf8')
    const script = [
      "import { register } from 'node:module'",
      'register(process.env.BLOCKER_URL)',
      'const plugin = await import(process.env.TARGET_URL)',
      "if (typeof plugin.AiBrowserManager !== 'function') throw new Error('AiBrowserManager export missing')",
      "console.log('activation-ok')",
    ].join('\n')
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        BLOCKER_URL: pathToFileURL(blocker).href,
        TARGET_URL: pathToFileURL(join(root, 'browser-engine.js')).href,
      },
    })
    assert.equal(child.status, 0, child.error?.message || child.stderr || child.stdout)
    assert.match(child.stdout, /activation-ok/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
