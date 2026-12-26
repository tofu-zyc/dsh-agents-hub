import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  browserAvailable,
  createTempBrowserEnv,
  createTestManager,
  htmlResponse,
} from './browser-test-helpers.mjs'

const IDB_WRITE = `(async () => {
  await new Promise((resolve, reject) => {
    const open = indexedDB.open('profile-test-db', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put('索引值-持久化', 'profile-key');
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  });
  return true;
})()`

const IDB_READ = `(async () => {
  return await new Promise((resolve, reject) => {
    const open = indexedDB.open('profile-test-db', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('kv');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get('profile-key');
      req.onsuccess = () => { db.close(); resolve(req.result ?? null); };
      req.onerror = () => reject(req.error);
    };
  });
})()`

async function startProfileServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/set-persistent') {
      res.writeHead(302, {
        location: '/app',
        'set-cookie': 'auth=persistent-cookie-value; Max-Age=3600; Path=/; HttpOnly; SameSite=Lax',
      })
      res.end()
      return
    }
    if (url.pathname === '/set-session') {
      httpResponse(res, 302, '', {
        location: '/app',
        'set-cookie': 'session_only=session-cookie-value; Path=/; SameSite=Lax',
      })
      return
    }
    if (url.pathname === '/set-other') {
      httpResponse(res, 302, '', {
        location: '/app',
        'set-cookie': 'other_site=other-cookie-value; Max-Age=3600; Path=/; SameSite=Lax',
      })
      return
    }
    if (url.pathname === '/app') {
      return htmlResponse(res, '<!doctype html><meta charset="utf-8"><title>登录状态测试站</title><h1>测试站</h1><input aria-label="搜索">')
    }
    if (url.pathname === '/cookie-status') {
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify({ cookie: req.headers.cookie || '' }))
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
  })
  await new Promise(resolve => server.listen(0, '0.0.0.0', resolve))
  const { port } = server.address()
  return {
    port,
    originA: `http://127.0.0.1:${port}`,
    originB: `http://127.0.0.2:${port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  }
}

function httpResponse(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers })
  res.end(body)
}

async function cookieStatus(manager, origin, sessionId) {
  const result = await manager.inspect({
    sessionId,
    evalJs: `fetch('/cookie-status').then(r => r.json()).then(v => v.cookie)`,
  })
  return String(result.evalResult || '')
}

test('profile persistence: cookie expiry, localStorage and IndexedDB survive a real clean restart; session cookies do not', { timeout: 120_000 }, async (t) => {
  if (!browserAvailable()) return t.skip('No local Chromium binary')
  const env = createTempBrowserEnv()
  const server = await startProfileServer()
  const manager = createTestManager(env)
  try {
    await manager.updateConfig({ persistProfile: true, proxyMode: 'direct', animationsEnabled: false, restoreTabs: false })
    await manager.open({ url: `${server.originA}/set-persistent`, sessionId: 'profile' })
    assert.match(await cookieStatus(manager, server.originA, 'profile'), /auth=persistent-cookie-value/)
    await manager.open({ url: `${server.originA}/set-session`, sessionId: 'profile' })
    assert.match(await cookieStatus(manager, server.originA, 'profile'), /session_only=session-cookie-value/)
    const localSet = await manager.inspect({
      sessionId: 'profile',
      evalJs: `(() => { localStorage.setItem('profile-local', '本地持久化😀'); sessionStorage.setItem('profile-session', 'temporary'); return localStorage.getItem('profile-local'); })()`,
    })
    assert.equal(localSet.evalResult, '本地持久化😀')
    assert.equal((await manager.inspect({ sessionId: 'profile', evalJs: IDB_WRITE })).evalResult, true)
    assert.equal((await manager.inspect({ sessionId: 'profile', evalJs: IDB_READ })).evalResult, '索引值-持久化')

    await manager.stop({ intentional: true, reason: 'persistence-test' })
    assert.equal(existsSync(env.profileDir), true)
    assert.ok(readdirSync(env.profileDir).length > 0)

    await manager.ensureRunning()
    await manager.open({ url: `${server.originA}/app`, sessionId: 'profile' })
    // 1. Expiring persistent HttpOnly cookie survives.
    assert.match(await cookieStatus(manager, server.originA, 'profile'), /auth=persistent-cookie-value/)
    // 2. Session cookie is not promised across a full browser restart.
    assert.equal((await cookieStatus(manager, server.originA, 'profile')).includes('session_only=session-cookie-value'), false)
    // 3. LocalStorage survives.
    assert.equal((await manager.inspect({ sessionId: 'profile', evalJs: `localStorage.getItem('profile-local')` })).evalResult, '本地持久化😀')
    // 4. IndexedDB survives.
    assert.equal((await manager.inspect({ sessionId: 'profile', evalJs: IDB_READ })).evalResult, '索引值-持久化')
    // 5. sessionStorage relies on live page JS memory and is not restored by URL navigation.
    assert.equal((await manager.inspect({ sessionId: 'profile', evalJs: `sessionStorage.getItem('profile-session')` })).evalResult, null)
  } finally {
    await manager.dispose()
    await server.close()
    env.cleanup()
  }
})

test('temporary profile is cleaned; disabling persistence keeps the original profile usable', { timeout: 120_000 }, async (t) => {
  if (!browserAvailable()) return t.skip('No local Chromium binary')
  const env = createTempBrowserEnv()
  const server = await startProfileServer()
  const manager = createTestManager(env)
  try {
    await manager.updateConfig({ persistProfile: true, proxyMode: 'direct', animationsEnabled: false })
    await manager.open({ url: `${server.originA}/set-persistent`, sessionId: 'profile' })
    assert.match(await cookieStatus(manager, server.originA, 'profile'), /auth=persistent-cookie-value/)
    await manager.inspect({ sessionId: 'profile', evalJs: `localStorage.setItem('profile-local', 'keep-me'); true` })
    await manager.stop({ intentional: true, reason: 'toggle-test' })
    assert.equal(existsSync(env.profileDir), true)

    // Turn persistence off: new isolated temporary directory, original untouched.
    await manager.updateConfig({ persistProfile: false })
    await manager.open({ url: `${server.originA}/app`, sessionId: 'profile' })
    const tempDir = manager.tempUserDataDir
    assert.ok(tempDir && tempDir !== env.profileDir)
    assert.equal(manager.status().temporaryProfile, true)
    assert.equal((await cookieStatus(manager, server.originA, 'profile')).includes('auth=persistent-cookie-value'), false)
    assert.equal((await manager.inspect({ sessionId: 'profile', evalJs: `localStorage.getItem('profile-local')` })).evalResult, null)
    await manager.open({ url: `${server.originA}/set-persistent`, sessionId: 'profile' })
    assert.match(await cookieStatus(manager, server.originA, 'profile'), /auth=persistent-cookie-value/)
    await manager.stop({ intentional: true, reason: 'temp-stop' })
    assert.equal(existsSync(tempDir), false, 'temporary profile must be removed after stop')
    assert.equal(existsSync(env.profileDir), true, 'disabling persistence must not delete the original profile')

    // Re-enable the original persistent profile and confirm old data is available.
    await manager.updateConfig({ persistProfile: true })
    await manager.open({ url: `${server.originA}/app`, sessionId: 'profile' })
    assert.match(await cookieStatus(manager, server.originA, 'profile'), /auth=persistent-cookie-value/)
    assert.equal((await manager.inspect({ sessionId: 'profile', evalJs: `localStorage.getItem('profile-local')` })).evalResult, 'keep-me')
  } finally {
    await manager.dispose()
    await server.close()
    env.cleanup()
  }
})

test('clearSiteData removes only one site; clearProfile requires confirmation and removes all site data', { timeout: 120_000 }, async (t) => {
  if (!browserAvailable()) return t.skip('No local Chromium binary')
  const env = createTempBrowserEnv()
  const server = await startProfileServer()
  const manager = createTestManager(env)
  try {
    await manager.updateConfig({ persistProfile: true, proxyMode: 'direct', animationsEnabled: false })
    await manager.open({ url: `${server.originA}/set-persistent`, sessionId: 'site-a' })
    await manager.inspect({ sessionId: 'site-a', evalJs: `localStorage.setItem('site-local', 'A-value'); true` })
    await manager.open({ url: `${server.originB}/set-other`, newTab: true, sessionId: 'site-b' })
    await manager.inspect({ sessionId: 'site-b', evalJs: `localStorage.setItem('site-local', 'B-value'); true` })
    assert.match(await cookieStatus(manager, server.originA, 'site-a'), /auth=persistent-cookie-value/)
    assert.match(await cookieStatus(manager, server.originB, 'site-b'), /other_site=other-cookie-value/)

    await assert.rejects(() => manager.clearSiteData({ site: server.originA, confirm: false }), (err) => err?.code === 'CONFIRMATION_REQUIRED')
    assert.match(await cookieStatus(manager, server.originA, 'site-a'), /auth=persistent-cookie-value/)
    const cleared = await manager.clearSiteData({ site: `${server.originA}/some/path`, confirm: true })
    assert.equal(cleared.ok, true)
    assert.ok(cleared.cookiesRemoved >= 1)
    assert.equal((await cookieStatus(manager, server.originA, 'site-a')).includes('auth=persistent-cookie-value'), false)
    assert.equal((await manager.inspect({ sessionId: 'site-a', evalJs: `localStorage.getItem('site-local')` })).evalResult, null)
    // Other site's cookie and origin-scoped localStorage remain intact.
    assert.match(await cookieStatus(manager, server.originB, 'site-b'), /other_site=other-cookie-value/)
    assert.equal((await manager.inspect({ sessionId: 'site-b', evalJs: `localStorage.getItem('site-local')` })).evalResult, 'B-value')

    await assert.rejects(() => manager.clearProfile(false), (err) => err?.code === 'CONFIRMATION_REQUIRED')
    assert.equal(existsSync(env.profileDir), true)
    const all = await manager.clearProfile(true)
    assert.equal(all.cleared, true)
    assert.equal(all.status.running, false)
    assert.equal(existsSync(env.profileDir), false)
    assert.equal(existsSync(env.statePath), false)

    // New clean profile has no old site data.
    await manager.ensureRunning()
    await manager.open({ url: `${server.originB}/app`, sessionId: 'site-b' })
    assert.equal((await cookieStatus(manager, server.originB, 'site-b')).includes('other_site=other-cookie-value'), false)
    assert.equal((await manager.inspect({ sessionId: 'site-b', evalJs: `localStorage.getItem('site-local')` })).evalResult, null)
  } finally {
    await manager.dispose()
    await server.close()
    env.cleanup()
  }
})
