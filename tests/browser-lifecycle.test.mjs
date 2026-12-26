import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  AiBrowserManager,
  MAX_IDLE_TIMEOUT_MIN,
  loadBrowserConfig,
  loadBrowserState,
  normalizeBrowserConfig,
  normalizeBrowserState,
  saveBrowserConfig,
  saveBrowserState,
  sanitizeUrl,
} from '../browser-engine.js'
import {
  browserAvailable,
  createFixtureServer,
  createTempBrowserEnv,
  createTestManager,
  htmlResponse,
  refFor,
  waitUntil,
} from './browser-test-helpers.mjs'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

test('browser config: zero means never recycle and survives save/load with backward-compatible defaults', () => {
  const legacy = normalizeBrowserConfig({})
  assert.equal(legacy.idleTimeoutMinutes, 15)
  assert.equal(legacy.persistProfile, true)
  assert.equal(legacy.startOnDshStart, false)
  assert.equal(legacy.autoRestartOnCrash, true)
  assert.equal(legacy.restoreTabs, true)
  assert.equal(legacy.permissionMode, 'developer')
  assert.deepEqual(legacy.allowedFileRoots, [])
  assert.ok(legacy.downloadDir)

  assert.equal(normalizeBrowserConfig({ idleTimeoutMinutes: 0 }).idleTimeoutMinutes, 0)
  assert.equal(normalizeBrowserConfig({ idleTimeoutMinutes: '0' }).idleTimeoutMinutes, 0)
  assert.equal(normalizeBrowserConfig({ idleTimeoutMinutes: -5 }).idleTimeoutMinutes, 15)
  assert.equal(normalizeBrowserConfig({ idleTimeoutMinutes: 0.2 }).idleTimeoutMinutes, 1)
  assert.equal(normalizeBrowserConfig({ idleTimeoutMinutes: 10_000_000 }).idleTimeoutMinutes, MAX_IDLE_TIMEOUT_MIN)
  assert.equal(normalizeBrowserConfig({ permissionMode: 'daily' }).permissionMode, 'daily')
  assert.equal(normalizeBrowserConfig({ permissionMode: 'unknown' }).permissionMode, 'developer')
  assert.deepEqual(normalizeBrowserConfig({ allowedFileRoots: [' /a ', '', 3, '/b'] }).allowedFileRoots, ['/a', '/b'])

  const env = createTempBrowserEnv()
  try {
    const saved = saveBrowserConfig({
      customExecutable: '/custom/chrome',
      persistProfile: false,
      idleTimeoutMinutes: 0,
      proxyMode: 'direct',
      animationsEnabled: false,
      autoOpenSidebar: false,
      startOnDshStart: true,
      autoRestartOnCrash: false,
      restoreTabs: false,
      permissionMode: 'daily',
      downloadDir: env.downloadDir,
      allowedFileRoots: [env.workspaceDir],
    }, env.configPath)
    assert.equal(saved.idleTimeoutMinutes, 0)
    const loaded = loadBrowserConfig(env.configPath)
    assert.deepEqual(loaded, saved)
    assert.equal(loaded.startOnDshStart, true)
    assert.equal(loaded.autoRestartOnCrash, false)
    assert.equal(loaded.restoreTabs, false)
    assert.equal(loaded.permissionMode, 'daily')
    // Legacy config values are preserved; only missing fields receive defaults.
    writeFileSync(env.configPath, JSON.stringify({
      customExecutable: '/old/chrome',
      persistProfile: true,
      animationsEnabled: false,
      autoOpenSidebar: false,
      idleTimeoutMinutes: 30,
      proxyMode: 'manual',
      proxyServer: 'socks5://127.0.0.1:1080',
    }), 'utf8')
    const migrated = loadBrowserConfig(env.configPath)
    assert.equal(migrated.customExecutable, '/old/chrome')
    assert.equal(migrated.idleTimeoutMinutes, 30)
    assert.equal(migrated.proxyMode, 'manual')
    assert.equal(migrated.proxyServer, 'socks5://127.0.0.1:1080')
    assert.equal(migrated.animationsEnabled, false)
    assert.equal(migrated.autoOpenSidebar, false)
  } finally {
    env.cleanup()
  }
})

test('tab state persistence is atomic-friendly, migrates old arrays and survives corruption', () => {
  const env = createTempBrowserEnv()
  try {
    const missing = loadBrowserState(env.statePath)
    assert.deepEqual(missing.tabs, [])
    assert.equal(missing.recovered, false)

    const migrated = normalizeBrowserState([
      { url: 'https://example.com/a?token=secret&x=1#access_token=more', ownerId: 's1', pinned: true, selected: true },
      { id: 'tab-custom', url: 'https://example.com/b', ownerId: 's2' },
      { url: 'javascript:alert(1)' },
    ])
    assert.equal(migrated.version, 1)
    assert.equal(migrated.tabs.length, 2)
    assert.equal(migrated.tabs[0].url.includes('secret'), false)
    assert.equal(migrated.tabs[0].url.includes('access_token'), false)
    assert.equal(migrated.tabs[0].url.includes('x=1'), true)
    assert.equal(migrated.tabs[0].pinned, true)
    assert.equal(migrated.activeTabId, migrated.tabs[0].id)
    assert.equal(migrated.tabs[1].id, 'tab-custom')

    const tabs = new Map([
      ['tab-a', { id: 'tab-a', url: 'https://example.com/a?token=one', ownerId: 's1', pinned: true, selected: true }],
      ['tab-b', { id: 'tab-b', url: 'https://example.com/b', ownerId: 's2', pinned: false, selected: false }],
    ])
    const saved = saveBrowserState(env.statePath, ['tab-a', 'tab-b'], tabs, 'tab-b')
    assert.equal(saved.tabs.length, 2)
    assert.equal(saved.activeTabId, 'tab-b')
    assert.equal(readFileSync(env.statePath, 'utf8').includes('token=one'), false)
    assert.equal(loadBrowserState(env.statePath).activeTabId, 'tab-b')

    writeFileSync(env.statePath, '{broken-json', 'utf8')
    const corrupted = loadBrowserState(env.statePath)
    assert.equal(corrupted.recovered, true)
    assert.deepEqual(corrupted.tabs, [])
  } finally {
    env.cleanup()
  }
})

test('lifecycle: single-flight start, never-recycle, task/human protection and intentional stop', { timeout: 90_000 }, async (t) => {
  if (!browserAvailable()) return t.skip('No local Chromium binary')
  const env = createTempBrowserEnv()
  const server = await createFixtureServer((_req, res) => htmlResponse(res, '<!doctype html><meta charset="utf-8"><title>生命周期</title><input aria-label="测试输入">'))
  const manager = createTestManager(env, { restartBaseDelayMs: 60, stableResetMs: 300, restartMaxAttempts: 2 })
  try {
    await manager.updateConfig({
      persistProfile: true,
      proxyMode: 'direct',
      idleTimeoutMinutes: 0,
      animationsEnabled: false,
      autoRestartOnCrash: true,
      restoreTabs: true,
    })
    await Promise.all([manager.ensureRunning(), manager.ensureRunning(), manager.ensureRunning()])
    assert.equal(manager.state, 'running')
    assert.equal(manager.launchEpoch, 1)
    const firstPid = manager.proc.pid
    assert.equal(manager.tabs.size, 1)
    assert.equal(manager.status().resident, true)
    assert.equal(manager.status().stateLabel, '常驻运行')
    assert.equal(manager.status().nextIdleAt, null)

    // idleTimeoutMinutes=0: even a long-idle browser with no viewer must stay.
    manager.lastActivityAt = Date.now() - 30 * 60 * 60 * 1000
    await manager._checkIdle()
    assert.equal(manager.state, 'running')
    assert.equal(manager.proc.pid, firstPid)

    // A normal finite idle timeout still recycles the browser.
    await manager.updateConfig({ idleTimeoutMinutes: 15 })
    assert.equal(manager.status().resident, false)
    manager.lastActivityAt = Date.now() - 16 * 60 * 1000
    await manager._checkIdle()
    assert.equal(manager.proc, null)
    assert.equal(manager.state, 'stopped')
    assert.equal(manager.desiredState, 'stopped')
    assert.equal(existsSync(env.profileDir), true, 'profile directory must never be deleted by recycling')

    await manager.ensureRunning()
    assert.equal(manager.state, 'running')
    assert.equal(manager.config.idleTimeoutMinutes, 15)

    // Active AI operation prevents recycling even when the idle deadline elapsed.
    const protectedByOperation = await manager._withAiOperation(async () => {
      manager.lastActivityAt = Date.now() - 16 * 60 * 1000
      await manager._checkIdle()
      return manager.state
    })
    assert.equal(protectedByOperation, 'running')
    assert.ok(manager.activeAiOps === 0)

    // A renewable task lease protects the browser, then release allows recycle.
    const lease = await manager.task({ action: 'acquire', label: '等待后台文件生成', ttlSec: 120, sessionId: 's1' })
    assert.equal(lease.ok, true)
    manager.lastActivityAt = Date.now() - 16 * 60 * 1000
    await manager._checkIdle()
    assert.equal(manager.state, 'running')
    assert.equal(manager.status().idleProtected, true)
    await manager.task({ action: 'release', leaseId: lease.lease.id, sessionId: 's1' })
    manager.lastActivityAt = Date.now() - 16 * 60 * 1000
    await manager._checkIdle()
    assert.equal(manager.state, 'stopped')
    assert.equal(manager.tasks?.length || 0, 0)

    // Human takeover blocks idle recycling and AI operations until resolved.
    await manager.ensureRunning()
    const humanPromise = manager.waitForHuman({ reason: '请手动确认', timeoutSec: 0, sessionId: 'human-session' })
    await waitUntil(() => manager.status().humanWait?.phase === 'waiting', { message: 'human takeover start' })
    manager.lastActivityAt = Date.now() - 16 * 60 * 1000
    await manager._checkIdle()
    assert.equal(manager.state, 'running')
    await assert.rejects(() => manager.click({ ref: 'e1', sessionId: 'human-session' }), /人工接管/)
    manager.resolveHuman('continued')
    const humanOutcome = await humanPromise
    assert.equal(humanOutcome.status, 'continued')
    assert.equal(manager.status().humanWait, null)

    // A new takeover request blocks new AI work and waits for the in-flight op
    // to drain before handing control to the user.
    const inFlight = manager._withAiOperation(async () => { await sleep(260) })
    await sleep(30)
    const drainHuman = manager.waitForHuman({ reason: '等待在途操作结束', timeoutSec: 0, sessionId: 'human-session' })
    await sleep(40)
    assert.equal(manager.status().humanWait, null)
    assert.equal(manager._humanPending, true)
    await inFlight
    await waitUntil(() => manager.status().humanWait?.phase === 'waiting', { message: 'human takeover after drain' })
    manager.resolveHuman('cancelled')
    assert.equal((await drainHuman).status, 'cancelled')

    // Intentional stop must not be resurrected by auto-restart.
    await manager.stop({ intentional: true, reason: 'test-stop' })
    await sleep(350)
    assert.equal(manager.state, 'stopped')
    assert.equal(manager.proc, null)
    assert.equal(manager.desiredState, 'stopped')
    assert.equal(manager.restartTimer, null)
    assert.equal(manager.restartAttempts, 0)
  } finally {
    await manager.dispose()
    await server.close()
    env.cleanup()
  }
})

test('lifecycle: crash recovery restores owned/pinned tabs and enforces retry limit', { timeout: 120_000 }, async (t) => {
  if (!browserAvailable()) return t.skip('No local Chromium binary')
  const env = createTempBrowserEnv()
  const server = await createFixtureServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname
    htmlResponse(res, `<!doctype html><meta charset="utf-8"><title>页面${path}</title><h1>${path}</h1><input aria-label="输入${path}">`)
  })
  const manager = createTestManager(env, { restartBaseDelayMs: 80, stableResetMs: 2500, restartMaxAttempts: 3 })
  try {
    await manager.updateConfig({
      persistProfile: true,
      proxyMode: 'direct',
      idleTimeoutMinutes: 0,
      animationsEnabled: false,
      autoRestartOnCrash: true,
      restoreTabs: true,
    })
    await manager.ensureRunning()
    const pageA = await manager.open({ url: `${server.origin}/one`, sessionId: 'owner-a' })
    const pageB = await manager.open({ url: `${server.origin}/two?token=should-not-persist&x=1`, newTab: true, sessionId: 'owner-b' })
    const tabsA = await manager.manageTabs({ action: 'pin', tabId: pageA.tabId, sessionId: 'owner-a' })
    assert.equal(tabsA.tabs.find(tab => tab.id === pageA.tabId).pinned, true)
    // Explicitly close a third tab; it must never be restored.
    const pageC = await manager.open({ url: `${server.origin}/closed`, newTab: true, sessionId: 'owner-c' })
    await manager.manageTabs({ action: 'close', tabId: pageC.tabId, sessionId: 'owner-c' })

    const oldPid = manager.proc.pid
    const savedTabs = [...manager.tabs.values()].map(tab => ({ id: tab.id, ownerId: tab.ownerId, pinned: tab.pinned, url: tab.url }))
    process.kill(oldPid, 'SIGKILL')
    await waitUntil(() => manager.proc && manager.proc.pid !== oldPid && manager.state === 'running', { timeoutMs: 12_000, message: 'automatic restart' })
    assert.equal(manager.lastExit?.unexpected, true)
    assert.ok(manager.restartAttempts >= 1)
    assert.equal(manager.restoreResult?.restored, 2, JSON.stringify(manager.restoreResult))
    const restored = [...manager.tabs.values()]
    assert.equal(restored.length, 2)
    for (const expected of savedTabs) {
      const tab = restored.find(item => item.id === expected.id)
      assert.ok(tab, `missing restored tab ${expected.id}`)
      assert.equal(tab.ownerId, expected.ownerId)
      assert.equal(tab.pinned, expected.pinned)
      assert.equal(tab.url, sanitizeUrl(expected.url, { forPersistence: true }))
    }
    assert.equal(restored.some(tab => tab.url.includes('/closed')), false)
    const persisted = readFileSync(env.statePath, 'utf8')
    assert.equal(persisted.includes('should-not-persist'), false)
    assert.equal(JSON.parse(persisted).tabs.some(tab => tab.url.includes('/closed')), false)
    // Fresh snapshot and ownership isolation after recovery.
    const snapA = await manager.snapshot({ includeText: false, sessionId: 'owner-a' })
    assert.match(snapA.snapshot, /输入\/one/)
    assert.equal(refFor(snapA.snapshot, '输入/one')?.startsWith('e'), true)
    const tabsOwned = await manager.manageTabs({ action: 'list', sessionId: 'owner-a' })
    assert.deepEqual(tabsOwned.tabs.map(tab => tab.id), [pageA.tabId])

    // CDP WebSocket loss while Chromium is still alive must tear down the old
    // process and recover cleanly, not leak a half-connected browser.
    const beforeCdpDropPid = manager.proc.pid
    manager.cdp.ws.close()
    await waitUntil(() => manager.proc && manager.proc.pid !== beforeCdpDropPid && manager.state === 'running', { timeoutMs: 12_000, message: 'recovery after CDP WebSocket loss' })
    await waitUntil(() => manager.restartAttempts === 0 && manager.state === 'running', { timeoutMs: 6000, message: 'stable after CDP recovery' })

    // Retry upper bound: keep crashing before the stable reset, expect state=error.
    await manager.updateConfig({ idleTimeoutMinutes: 0 })
    await waitUntil(() => manager.restartAttempts === 0 && manager.state === 'running', { timeoutMs: 5000, message: 'stable reset before retry-limit test' })
    for (let count = 0; count < 4; count += 1) {
      await waitUntil(() => manager.proc && manager.state === 'running', { timeoutMs: 8000, message: 'pre-crash running' })
      const pid = manager.proc.pid
      process.kill(pid, 'SIGKILL')
      if (count < 3) {
        await waitUntil(() => manager.proc && manager.proc.pid !== pid && manager.state === 'running', { timeoutMs: 8000, message: 'next automatic restart' })
      }
    }
    await waitUntil(() => manager.state === 'error' && manager.proc === null, { timeoutMs: 8000, message: 'restart limit error' })
    assert.equal(manager.restartAttempts, 3)
    assert.match(manager.lastError || '', /自动恢复上限/)
  } finally {
    await manager.dispose()
    await server.close()
    env.cleanup()
  }
})

test('lifecycle: DSH restart restores owned/pinned environment; profile lock blocks concurrent managers', { timeout: 120_000 }, async (t) => {
  if (!browserAvailable()) return t.skip('No local Chromium binary')
  const env = createTempBrowserEnv()
  const server = await createFixtureServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname
    htmlResponse(res, `<!doctype html><meta charset="utf-8"><title>页面${path}</title><input aria-label="输入${path}">`)
  })
  const options = { restartBaseDelayMs: 80, stableResetMs: 400 }
  let manager = createTestManager(env, options)
  let second = null
  try {
    await manager.updateConfig({ persistProfile: true, proxyMode: 'direct', idleTimeoutMinutes: 0, animationsEnabled: false, restoreTabs: true })
    await manager.ensureRunning()
    const first = await manager.open({ url: `${server.origin}/one?token=secret-one&keep=1`, sessionId: 'persist-a' })
    const secondTab = await manager.open({ url: `${server.origin}/two`, newTab: true, sessionId: 'persist-b' })
    await manager.manageTabs({ action: 'pin', tabId: first.tabId, sessionId: 'persist-a' })
    await manager.manageTabs({ action: 'switch', tabId: secondTab.tabId, sessionId: 'persist-b' })
    const before = [...manager.tabs.values()].map(tab => ({
      id: tab.id,
      ownerId: tab.ownerId,
      pinned: tab.pinned,
      // Persisted URLs intentionally strip sensitive query parameters.
      url: sanitizeUrl(tab.url, { forPersistence: true }),
      selected: tab.selected,
    }))
    assert.equal(JSON.parse(readFileSync(env.statePath, 'utf8')).tabs.some(tab => tab.url.includes('secret-one')), false)

    // Profile lock: another manager targeting the same profile must not start.
    second = new AiBrowserManager({
      configPath: join(env.root, 'second-config.json'),
      profileDir: env.profileDir,
      statePath: join(env.root, 'second-state.json'),
      defaultWorkspaceDir: env.workspaceDir,
      gracefulShutdownMs: 2000,
      actionTimeoutMs: 2500,
    })
    await second.updateConfig({ persistProfile: true, proxyMode: 'direct', idleTimeoutMinutes: 0 })
    await assert.rejects(() => second.ensureRunning(), (err) => err?.code === 'BROWSER_PROFILE_LOCKED')
    assert.equal(second.proc, null)
    assert.equal(manager.state, 'running', 'the lock holder must remain unaffected')

    await manager.dispose()
    assert.equal(existsSync(env.profileDir), true)
    // After the original lock holder released, the other manager can start.
    await second.ensureRunning()
    assert.equal(second.state, 'running')
    assert.equal(second.tabs.size >= 1, true)
    await second.dispose()
    manager = createTestManager(env, options)
    await manager.ensureRunning()
    const restored = [...manager.tabs.values()]
    assert.equal(restored.length, 2)
    assert.equal(manager.restoreResult.restored, 2)
    for (const expected of before) {
      const tab = restored.find(item => item.id === expected.id)
      assert.ok(tab, `missing tab ${expected.id}`)
      assert.equal(tab.ownerId, expected.ownerId)
      assert.equal(tab.pinned, expected.pinned)
      assert.equal(tab.url, expected.url)
    }
    assert.equal(manager.activeTabId, secondTab.tabId)
    assert.equal(manager.status().tabs.length, 2)
    // No duplicate pages/tabs after restore.
    assert.equal(manager.playwrightContext.pages().length, 2)

  } finally {
    await second?.dispose().catch(() => {})
    await manager.dispose().catch(() => {})
    await server.close()
    env.cleanup()
  }
})
