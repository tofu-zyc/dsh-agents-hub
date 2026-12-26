import http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AiBrowserManager, detectBrowserExecutable } from '../browser-engine.js'

export function browserAvailable() {
  return Boolean(detectBrowserExecutable())
}

export function createTempBrowserEnv(prefix = 'dsh-ai-browser-test-') {
  const root = mkdtempSync(join(tmpdir(), prefix))
  const workspaceDir = join(root, 'workspace')
  const downloadDir = join(root, 'downloads')
  mkdirSync(workspaceDir, { recursive: true })
  mkdirSync(downloadDir, { recursive: true })
  return {
    root,
    workspaceDir,
    downloadDir,
    configPath: join(root, 'browser-config.json'),
    profileDir: join(root, 'profile'),
    statePath: join(root, 'tabs-state.json'),
    cleanup() {
      try { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 }) } catch { /* best effort */ }
    },
  }
}

export function createTestManager(env, options = {}) {
  return new AiBrowserManager({
    configPath: env.configPath,
    profileDir: env.profileDir,
    statePath: env.statePath,
    getBlockedOrigins: () => [],
    defaultWorkspaceDir: env.workspaceDir,
    restartBaseDelayMs: 80,
    stableResetMs: 500,
    gracefulShutdownMs: 2500,
    gracefulTerminateMs: 800,
    actionTimeoutMs: 8000,
    ...options,
  })
}

export function createFixtureServer(handler) {
  const server = http.createServer(handler)
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      resolve({
        server,
        port,
        origin: `http://127.0.0.1:${port}`,
        close: () => new Promise(done => server.close(() => done())),
      })
    })
  })
}

export async function waitUntil(predicate, { timeoutMs = 6000, intervalMs = 50, message = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const value = await predicate()
      if (value) return value
    } catch (err) {
      lastError = err
    }
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error(`Timed out waiting for ${message}${lastError ? `: ${lastError.message}` : ''}`)
}

export function refFor(snapshot, needle) {
  const line = String(snapshot || '').split('\n').find(item => item.includes(needle))
  return line?.match(/\[(e\d+)\]/)?.[1] || null
}

export function htmlResponse(res, html, status = 200) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
  res.end(html)
}
