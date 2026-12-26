import test from 'node:test'
import assert from 'node:assert/strict'
import {
  browserAvailable,
  createFixtureServer,
  createTempBrowserEnv,
  createTestManager,
  htmlResponse,
  refFor,
  waitUntil,
} from './browser-test-helpers.mjs'
import {
  classifyBrowserApproval,
  isSensitiveFieldMeta,
  redactSensitiveText,
  sanitizeProxyForDisplay,
  sanitizeUrl,
} from '../browser-engine.js'

const PRIVACY_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>隐私测试页</title></head><body>
<h1>敏感数据脱敏测试</h1>
<label for="pw">密码</label><input id="pw" name="password" type="password" autocomplete="current-password">
<label for="otp">验证码</label><input id="otp" name="verification_code" autocomplete="one-time-code">
<label for="card">银行卡号</label><input id="card" name="card_number" autocomplete="cc-number">
<label for="normal">普通搜索词</label><input id="normal" name="search">
<button id="pay-button">确认支付</button>
<button id="log-button" type="button">记录日志</button>
<div id="note">页面提示 token: body-secret-123</div>
<script>
  document.getElementById('log-button').addEventListener('click', () => {
    console.error('token=console-secret-456&password=consolepass');
    console.log('Bearer bearer-secret-789');
  });
</script>
</body></html>`

test('privacy primitives redact common secrets, URLs, proxy credentials and fields', () => {
  const raw = 'Authorization: Bearer abc.def-123 token: tokensecret 密码=myPass123 验证码：654321'
  const redacted = redactSensitiveText(raw)
  for (const secret of ['abc.def-123', 'tokensecret', 'myPass123', '654321']) {
    assert.equal(redacted.includes(secret), false, `${secret} leaked in ${redacted}`)
  }
  assert.match(redacted, /\[已脱敏\]/)
  assert.equal(redactSensitiveText('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturevalue').includes('eyJhbGci'), false)
  assert.equal(redactSensitiveText('github ghp_1234567890abcdefghijklmnopqrstuvwxyz').includes('ghp_1234567890'), false)

  const safe = sanitizeUrl('https://user:pass@example.com/orders?token=secret&safe=1&sessionid=abc#access_token=fragmentsecret')
  assert.equal(safe.includes('user'), false)
  assert.equal(safe.includes('pass@'), false)
  assert.equal(safe.includes('secret'), false)
  assert.equal(safe.includes('access_token'), false)
  assert.equal(safe.includes('safe=1'), true)
  assert.equal(sanitizeUrl('https://example.com/app#/orders/42').endsWith('#/orders/42'), true)

  const proxy = sanitizeProxyForDisplay('http://proxy-user:proxy-pass@127.0.0.1:7890')
  assert.equal(proxy.includes('proxy-user'), false)
  assert.equal(proxy.includes('proxy-pass'), false)
  assert.match(proxy, /\*\*\*/)

  assert.equal(isSensitiveFieldMeta({ type: 'password' }), true)
  assert.equal(isSensitiveFieldMeta({ autocomplete: 'one-time-code' }), true)
  assert.equal(isSensitiveFieldMeta({ id: 'card_number' }), true)
  assert.equal(isSensitiveFieldMeta({ name: 'verification_code' }), true)
  assert.equal(isSensitiveFieldMeta({ name: 'search', type: 'text', placeholder: '普通搜索词' }), false)

  assert.equal(classifyBrowserApproval({ toolName: 'browser_upload', config: { permissionMode: 'daily' } }).length > 0, true)
  assert.equal(classifyBrowserApproval({ toolName: 'browser_upload', config: { permissionMode: 'developer' } }), '')
  assert.equal(classifyBrowserApproval({
    toolName: 'browser_click',
    config: { permissionMode: 'daily' },
    refEntry: { name: '确认支付' },
  }).length > 0, true)
  assert.equal(classifyBrowserApproval({
    toolName: 'browser_click',
    config: { permissionMode: 'daily' },
    refEntry: { name: '查询' },
  }), '')
})

test('real browser privacy: password/OTP/card values, animation labels, snapshots, status, logs and network never leak', { timeout: 120_000 }, async (t) => {
  if (!browserAvailable()) return t.skip('No local Chromium binary')
  const env = createTempBrowserEnv()
  const logMessages = []
  const server = await createFixtureServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/missing') {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('missing')
      return
    }
    if (url.pathname === '/privacy') return htmlResponse(res, PRIVACY_HTML)
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('not found')
  })
  const manager = createTestManager(env, {
    logger: {
      info: (...args) => logMessages.push(args.map(String).join(' ')),
      warn: (...args) => logMessages.push(args.map(String).join(' ')),
      error: (...args) => logMessages.push(args.map(String).join(' ')),
    },
  })
  const secrets = ['TopSecretPw!42', 'OneTimeCode987', '4111111111114242', 'HUMAN-SECRET-135']
  try {
    await manager.updateConfig({ persistProfile: false, proxyMode: 'direct', animationsEnabled: true, permissionMode: 'developer' })
    await manager.open({ url: `${server.origin}/privacy?token=url-secret-789&safe=1`, sessionId: 'privacy' })
    let snap = await manager.snapshot({ includeText: true, sessionId: 'privacy' })
    assert.equal(snap.url.includes('url-secret-789'), false)
    assert.equal(snap.url.includes('safe=1'), true)
    assert.equal(snap.snapshot.includes('body-secret-123'), false, 'labelled body token should be redacted')
    assert.match(snap.snapshot, /\[已脱敏\]/)
    assert.match(snap.snapshot, /密码/)

    const typed = []
    typed.push(await manager.type({ ref: refFor(snap.snapshot, '密码'), text: secrets[0], clear: true, sessionId: 'privacy' }))
    typed.push(await manager.type({ ref: refFor(snap.snapshot, '验证码'), text: secrets[1], clear: true, sessionId: 'privacy' }))
    typed.push(await manager.type({ ref: refFor(snap.snapshot, '银行卡号'), text: secrets[2], clear: true, sessionId: 'privacy' }))
    for (const result of typed) {
      assert.equal(result.ok, true, JSON.stringify(result))
      assert.equal(result.sensitive, true)
      assert.equal(result.verified, true)
      assert.equal('typedLength' in result, false)
      const serialized = JSON.stringify(result)
      for (const secret of secrets.slice(0, 3)) assert.equal(serialized.includes(secret), false, 'type result leaked secret')
    }
    const tab = manager.tabs.get(manager.activeTabId)
    assert.equal(await tab.page.evaluate(() => document.getElementById('pw').value), secrets[0])
    assert.equal(await tab.page.evaluate(() => document.getElementById('otp').value), secrets[1])
    assert.equal(await tab.page.evaluate(() => document.getElementById('card').value), secrets[2])
    const animJson = JSON.stringify(manager.events)
    for (const secret of secrets.slice(0, 3)) assert.equal(animJson.includes(secret), false, 'animation event leaked secret')
    assert.equal(animJson.includes('TopSecret'), false)

    snap = await manager.snapshot({ includeText: true, sessionId: 'privacy' })
    const snapshotJson = JSON.stringify(snap)
    for (const secret of [...secrets.slice(0, 3), 'body-secret-123', 'url-secret-789']) {
      assert.equal(snapshotJson.includes(secret), false, `snapshot leaked ${secret}`)
    }
    assert.equal(snap.snapshot.includes('TopSecretPw'), false)
    assert.match(snap.snapshot, /密码/)
    assert.match(snap.snapshot, /sensitive=true|值已隐藏|敏感字段/)

    // Console messages and failed network URLs are sanitised before storage/return.
    const logRef = refFor(snap.snapshot, '记录日志')
    const logClick = await manager.click({ ref: logRef, sessionId: 'privacy' })
    assert.equal(logClick.ok, true, JSON.stringify(logClick))
    await manager.inspect({ sessionId: 'privacy', evalJs: `fetch('/missing?token=net-secret-999&x=1').catch(()=>true)` })
    await waitUntil(() => manager.tabs.get(manager.activeTabId)?.networkFailures.some(item => item.url.includes('/missing')), { message: 'network failure recorded' })
    const diagnostics = await manager.inspect({ sessionId: 'privacy', includeConsole: true, includeNetwork: true })
    const diagJson = JSON.stringify(diagnostics)
    for (const secret of ['console-secret-456', 'consolepass', 'bearer-secret-789', 'net-secret-999']) {
      assert.equal(diagJson.includes(secret), false, `diagnostics leaked ${secret}`)
    }
    assert.match(diagJson, /\[已脱敏\]/)

    // Cookies and status RPC never include credential values.
    await manager.inspect({ sessionId: 'privacy', evalJs: `document.cookie='fake_cookie=cookie-secret-xyz; Path=/'; true` })
    assert.equal(JSON.stringify(manager.status()).includes('cookie-secret-xyz'), false)
    for (const secret of secrets) assert.equal(JSON.stringify(manager.status()).includes(secret), false)

    // Daily mode enforces no JS execution and blocks AI typing into sensitive fields.
    await manager.updateConfig({ permissionMode: 'daily' })
    snap = await manager.snapshot({ includeText: true, sessionId: 'privacy' })
    const restricted = await manager.inspect({ sessionId: 'privacy', evalJs: `document.getElementById('pw').value` })
    assert.equal(restricted.restricted, true)
    assert.equal('evalResult' in restricted, false)
    assert.equal(JSON.stringify(restricted).includes(secrets[0]), false)
    const denied = await manager.type({ ref: refFor(snap.snapshot, '密码'), text: 'AnotherSecret!', clear: true, sessionId: 'privacy' })
    assert.equal(denied.ok, false)
    assert.equal(denied.error.code, 'PERMISSION_DENIED')
    assert.equal(JSON.stringify(denied).includes('AnotherSecret!'), false)
    assert.equal(await tab.page.evaluate(() => document.getElementById('pw').value), secrets[0])

    // Host approval classifier sees sensitive targets in daily mode.
    const approvalSnap = await manager.snapshot({ includeText: false, sessionId: 'privacy' })
    const payRef = refFor(approvalSnap.snapshot, '确认支付')
    assert.ok(manager.approvalReason('browser_click', { ref: payRef }, 'privacy').length > 0)
    assert.ok(manager.approvalReason('browser_upload', {}, 'privacy').length > 0)

    // Sensitive human takeover returns no page snapshot and never the text entered.
    const human = manager.waitForHuman({ reason: '请完成登录并输入密码', sessionId: 'privacy' })
    await waitUntil(() => manager.status().humanWait?.phase === 'waiting', { message: 'sensitive human wait' })
    await manager.forwardHumanInput({ kind: 'text', text: secrets[3], tabId: manager.activeTabId })
    manager.resolveHuman('continued')
    const outcome = await human
    assert.equal(outcome.status, 'continued')
    assert.equal('snapshot' in outcome, false)
    assert.match(outcome.notice || '', /敏感|凭据/)
    assert.equal(JSON.stringify(outcome).includes(secrets[3]), false)

    // Proxy credentials in saved config/status are not exposed verbatim.
    await manager.stop({ intentional: true, reason: 'privacy-status' })
    const configured = await manager.updateConfig({
      proxyMode: 'manual',
      proxyServer: 'http://proxy-user:proxy-password@127.0.0.1:7890',
    })
    const proxyStatus = JSON.stringify(configured) + JSON.stringify(manager.status())
    for (const secret of ['proxy-user', 'proxy-password']) assert.equal(proxyStatus.includes(secret), false)
    assert.equal(logMessages.some(line => secrets.some(secret => line.includes(secret)) || line.includes('proxy-password')), false)
  } finally {
    await manager.dispose()
    await server.close()
    env.cleanup()
  }
})
