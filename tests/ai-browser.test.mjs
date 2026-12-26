import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AiBrowserManager,
  buildChromiumLaunchArgs,
  detectBrowserExecutable,
  detectLinuxSystemProxy,
  normalizeProxyUrl,
  parseGnomeProxySettings,
  parseKdeProxyConfig,
  resolveBrowserProxy,
  sanitizeUserAgent,
  validateNavigationUrl,
} from '../browser-engine.js'
import { HubMcpServer } from '../hub-mcp.js'

test('validateNavigationUrl blocks dangerous schemes and DSH own origin while allowing localhost dev URLs', () => {
  const blocked = ['http://127.0.0.1:18421', 'http://localhost:18421']

  assert.equal(validateNavigationUrl('file:///etc/passwd', blocked).ok, false)
  assert.equal(validateNavigationUrl('javascript:alert(1)', blocked).ok, false)
  assert.equal(validateNavigationUrl('data:text/html,<h1>x</h1>', blocked).ok, false)
  assert.equal(validateNavigationUrl('chrome://settings', blocked).ok, false)
  assert.equal(validateNavigationUrl('http://user:pass@example.com', blocked).ok, false)
  assert.equal(validateNavigationUrl('http://127.0.0.1:18421/settings', blocked).ok, false)
  assert.equal(validateNavigationUrl('http://localhost:18421/?token=abc', blocked).ok, false)

  assert.deepEqual(validateNavigationUrl('localhost:3000', blocked), { ok: true, url: 'http://localhost:3000/' })
  assert.deepEqual(validateNavigationUrl('example.com/docs', blocked), { ok: true, url: 'https://example.com/docs' })
  assert.deepEqual(validateNavigationUrl('http://127.0.0.1:5173/app', blocked), { ok: true, url: 'http://127.0.0.1:5173/app' })
})

test('buildChromiumLaunchArgs adds container/root flags on headless Linux and strips HeadlessChrome UA', () => {
  const linuxRootArgs = buildChromiumLaunchArgs({
    userDataDir: '/tmp/profile',
    platform: 'linux',
    isRoot: true,
    isContainer: true,
  })
  assert.ok(linuxRootArgs.includes('--headless=new'))
  assert.ok(linuxRootArgs.includes('--no-sandbox'))
  assert.ok(linuxRootArgs.includes('--disable-dev-shm-usage'))
  assert.ok(linuxRootArgs.includes('--disable-gpu'))
  assert.ok(linuxRootArgs.includes('--disable-blink-features=AutomationControlled'))
  assert.ok(linuxRootArgs.includes('--user-data-dir=/tmp/profile'))

  const cleanUa = sanitizeUserAgent('Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/134.0.0.0 Safari/537.36')
  assert.equal(cleanUa.includes('HeadlessChrome'), false)
  assert.ok(cleanUa.includes('Chrome/134.0.0.0'))
})

test('normalizeProxyUrl, resolveBrowserProxy, and proxy launch args handle auto/manual/direct modes', () => {
  assert.equal(normalizeProxyUrl('127.0.0.1:7890'), 'http://127.0.0.1:7890')
  assert.equal(normalizeProxyUrl('socks5h://127.0.0.1:7891'), 'socks5://127.0.0.1:7891')
  assert.equal(normalizeProxyUrl('http://proxy.local:8080'), 'http://proxy.local:8080')
  assert.equal(normalizeProxyUrl('http=127.0.0.1:7890;https=127.0.0.1:7890'), 'http=127.0.0.1:7890;https=127.0.0.1:7890')

  const autoEnv = resolveBrowserProxy(
    { proxyMode: 'auto' },
    { env: { HTTPS_PROXY: 'http://127.0.0.1:7890' }, platform: 'linux' },
  )
  assert.deepEqual(autoEnv, { mode: 'auto', server: 'http://127.0.0.1:7890', source: 'env' })

  const autoWin = resolveBrowserProxy(
    { proxyMode: 'auto' },
    { env: {}, platform: 'win32', windowsSystemProxy: '127.0.0.1:7890' },
  )
  assert.deepEqual(autoWin, { mode: 'auto', server: 'http://127.0.0.1:7890', source: 'windows-system' })

  const autoLinux = resolveBrowserProxy(
    { proxyMode: 'auto' },
    { env: {}, platform: 'linux', linuxSystemProxy: '127.0.0.1:7891' },
  )
  assert.deepEqual(autoLinux, { mode: 'auto', server: 'http://127.0.0.1:7891', source: 'linux-system' })

  const envBeatsLinuxSystem = resolveBrowserProxy(
    { proxyMode: 'auto' },
    {
      env: { ALL_PROXY: 'socks5h://127.0.0.1:1080' },
      platform: 'linux',
      linuxSystemProxy: '127.0.0.1:7891',
    },
  )
  assert.deepEqual(envBeatsLinuxSystem, { mode: 'auto', server: 'socks5://127.0.0.1:1080', source: 'env' })

  const manual = resolveBrowserProxy(
    { proxyMode: 'manual', proxyServer: 'socks5h://127.0.0.1:1080' },
    { env: { HTTP_PROXY: 'http://ignored:80' }, platform: 'linux' },
  )
  assert.deepEqual(manual, { mode: 'manual', server: 'socks5://127.0.0.1:1080', source: 'manual' })

  const direct = resolveBrowserProxy(
    { proxyMode: 'direct', proxyServer: 'http://127.0.0.1:7890' },
    { env: { HTTPS_PROXY: 'http://127.0.0.1:7890' }, platform: 'win32', windowsSystemProxy: '127.0.0.1:7890' },
  )
  assert.deepEqual(direct, { mode: 'direct', server: '', source: 'manual-direct' })

  const proxyArgs = buildChromiumLaunchArgs({
    proxy: autoWin,
    env: { NO_PROXY: 'internal.corp' },
    platform: 'win32',
  })
  assert.ok(proxyArgs.includes('--proxy-server=http://127.0.0.1:7890'))
  const bypass = proxyArgs.find(a => a.startsWith('--proxy-bypass-list='))
  assert.ok(bypass && bypass.includes('127.0.0.1') && bypass.includes('100.64.0.0/10') && bypass.includes('internal.corp'))

  const directArgs = buildChromiumLaunchArgs({ proxy: direct, platform: 'win32' })
  assert.ok(directArgs.includes('--no-proxy-server'))
  assert.equal(directArgs.some(a => a.startsWith('--proxy-server=')), false)
})

test('parseGnomeProxySettings reads manual GNOME proxies with https/http/socks fallback and IPv6 support', () => {
  const gnomeOutput = [
    "org.gnome.system.proxy mode 'manual'",
    "org.gnome.system.proxy.autoconfig-url ''",
    "org.gnome.system.proxy.http host '127.0.0.1'",
    'org.gnome.system.proxy.http port 7890',
    "org.gnome.system.proxy.https host '10.0.0.8'",
    'org.gnome.system.proxy.https port 8443',
    "org.gnome.system.proxy.socks host '::1'",
    'org.gnome.system.proxy.socks port 1080',
  ].join('\n')
  assert.equal(parseGnomeProxySettings(gnomeOutput), 'http://10.0.0.8:8443')

  assert.equal(parseGnomeProxySettings([
    "org.gnome.system.proxy mode 'manual'",
    "org.gnome.system.proxy.https host ''",
    'org.gnome.system.proxy.https port 0',
    "org.gnome.system.proxy.http host '127.0.0.1'",
    'org.gnome.system.proxy.http port 7890',
    "org.gnome.system.proxy.socks host '::1'",
    'org.gnome.system.proxy.socks port 1080',
  ].join('\n')), 'http://127.0.0.1:7890')

  assert.equal(parseGnomeProxySettings([
    "org.gnome.system.proxy mode 'manual'",
    "org.gnome.system.proxy.https host ''",
    'org.gnome.system.proxy.https port 0',
    "org.gnome.system.proxy.http host ''",
    'org.gnome.system.proxy.http port 0',
    "org.gnome.system.proxy.socks host '::1'",
    'org.gnome.system.proxy.socks port 1080',
  ].join('\n')), 'socks5://[::1]:1080')

  assert.equal(parseGnomeProxySettings(
    "org.gnome.system.proxy mode 'auto'\norg.gnome.system.proxy.https host '10.0.0.8'\norg.gnome.system.proxy.https port 8443",
  ), '')
  assert.equal(parseGnomeProxySettings(
    "org.gnome.system.proxy mode 'none'\norg.gnome.system.proxy.http host '127.0.0.1'\norg.gnome.system.proxy.http port 7890",
  ), '')
})

test('parseKdeProxyConfig reads manual KDE proxies in both spaced and URI formats', () => {
  const kdeConfig = [
    '[Proxy Settings]',
    'ProxyType=1',
    'httpProxy=http://127.0.0.1 7890',
    'httpsProxy=http://10.0.0.9 8443',
    'socksProxy=socks://127.0.0.1 1080',
    'NoProxyFor=localhost,127.0.0.1',
    '[Other]',
    'httpsProxy=http://ignored:1',
  ].join('\n')
  assert.equal(parseKdeProxyConfig(kdeConfig), 'http://10.0.0.9:8443')

  assert.equal(parseKdeProxyConfig([
    '[Proxy Settings]',
    'ProxyType=1',
    'httpsProxy=',
    'httpProxy=http://127.0.0.1 7890',
    'socksProxy=socks://127.0.0.1 1080',
  ].join('\n')), 'http://127.0.0.1:7890')

  assert.equal(parseKdeProxyConfig([
    '[Proxy Settings]',
    'ProxyType=1',
    'httpProxy=',
    'httpsProxy=',
    'socksProxy=socks://[::1] 1080',
  ].join('\n')), 'socks5://[::1]:1080')

  assert.equal(parseKdeProxyConfig([
    '[Proxy Settings]',
    'ProxyType=1',
    'socksProxy=127.0.0.1:1080',
  ].join('\n')), 'socks5://127.0.0.1:1080')

  assert.equal(parseKdeProxyConfig([
    '[Proxy Settings]',
    'ProxyType=1',
    'socksProxy=socks5h://127.0.0.1:1080',
  ].join('\n')), 'socks5://127.0.0.1:1080')

  assert.equal(parseKdeProxyConfig([
    '[Proxy Settings]',
    'ProxyType=0',
    'httpProxy=http://127.0.0.1 7890',
  ].join('\n')), '')
  assert.equal(parseKdeProxyConfig([
    '[Proxy Settings]',
    'ProxyType=2',
    'httpProxy=http://127.0.0.1 7890',
  ].join('\n')), '')
})

test('detectLinuxSystemProxy reads GNOME/KDE settings and lets the active desktop win', () => {
  const gnomeOutput = [
    "org.gnome.system.proxy mode 'manual'",
    "org.gnome.system.proxy.https host '10.0.0.8'",
    'org.gnome.system.proxy.https port 8443',
  ].join('\n')
  const calls = []
  const fromGnome = detectLinuxSystemProxy({
    force: true,
    platform: 'linux',
    env: { XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' },
    runCommand: (command, args) => {
      calls.push([command, args])
      return gnomeOutput
    },
    readTextFile: () => {
      throw new Error('ENOENT')
    },
  })
  assert.equal(fromGnome, 'http://10.0.0.8:8443')
  assert.deepEqual(calls, [['gsettings', ['list-recursively', 'org.gnome.system.proxy']]])

  const configDir = mkdtempSync(join(tmpdir(), 'hub-linux-proxy-'))
  try {
    writeFileSync(join(configDir, 'kioslaverc'), '[Proxy Settings]\nProxyType=1\nhttpProxy=http://127.0.0.1 7890\n')
    const kdeEnv = { XDG_CONFIG_HOME: configDir, XDG_CURRENT_DESKTOP: 'KDE' }
    assert.equal(detectLinuxSystemProxy({
      force: true,
      platform: 'linux',
      env: kdeEnv,
      runCommand: () => null,
    }), 'http://127.0.0.1:7890')

    writeFileSync(join(configDir, 'kioworkerrc'), '[Proxy Settings]\nProxyType=0\n')
    assert.equal(detectLinuxSystemProxy({
      force: true,
      platform: 'linux',
      env: kdeEnv,
      runCommand: () => gnomeOutput,
    }), '')

    assert.equal(detectLinuxSystemProxy({
      force: true,
      platform: 'linux',
      env: { XDG_CONFIG_HOME: join(configDir, 'missing'), XDG_CURRENT_DESKTOP: 'KDE' },
      runCommand: () => gnomeOutput,
    }), 'http://10.0.0.8:8443')
  } finally {
    rmSync(configDir, { recursive: true, force: true })
  }

  let invoked = false
  assert.equal(detectLinuxSystemProxy({
    force: true,
    platform: 'win32',
    runCommand: () => {
      invoked = true
      return gnomeOutput
    },
  }), '')
  assert.equal(invoked, false)
})

test('hub-mcp forwards browser screenshot images as native MCP image content blocks', async () => {
  const hubMcp = new HubMcpServer()
  try {
    const fakeBase64 = Buffer.from('fake-jpeg-bytes').toString('base64')
    const scope = await hubMcp.openTurnScope({
      runtime: 'codex',
      cwd: process.cwd(),
      bridgeDshTools: true,
      listDshTools: async () => ({
        tools: [{
          name: 'browser_screenshot',
          source: 'plugin',
          description: 'Capture browser screenshot',
          parameters: { type: 'object', properties: {} },
        }],
      }),
      callDshTool: async () => ({
        tool: 'browser_screenshot',
        isError: false,
        output: '已截取测试页',
        images: [{ data: fakeBase64, mimeType: 'image/jpeg' }],
      }),
    })

    const resp = await fetch(scope.mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${scope.token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'dsh__browser_screenshot', arguments: {} },
      }),
    }).then(r => r.json())

    assert.equal(resp.result.isError, false)
    assert.equal(resp.result.content.length, 2)
    assert.equal(resp.result.content[0].type, 'text')
    assert.equal(resp.result.content[0].text.includes(fakeBase64), false)
    assert.equal(resp.result.content[1].type, 'image')
    assert.equal(resp.result.content[1].data, fakeBase64)
    assert.equal(resp.result.content[1].mimeType, 'image/jpeg')
  } finally {
    hubMcp.close()
  }
})

test('AiBrowserManager drives real headless Chromium/Edge end-to-end with virtual pointer events', { timeout: 45_000 }, async (t) => {
  const detected = detectBrowserExecutable()
  if (!detected) {
    t.skip('No local Chrome / Edge / Chromium binary available on this host')
    return
  }

  const tmpRoot = mkdtempSync(join(tmpdir(), 'dsh-ai-browser-test-'))
  const html = `<!doctype html>
  <html lang="zh-CN">
  <head><meta charset="utf-8"><title>AI 浏览器测试页</title></head>
  <body style="font-family:sans-serif;padding:24px;height:1800px;">
    <h1>内置浏览器冒烟测试</h1>
    <input id="q" type="text" placeholder="请输入关键词" style="padding:8px;width:240px;" />
    <button id="btn" type="button" style="padding:8px 16px;" onclick="window.__clicks=(window.__clicks||0)+1;document.getElementById('out').textContent='已点击:'+window.__clicks+':'+document.getElementById('q').value;console.error('TEST_CONSOLE_ERR');">提交操作</button>
    <div id="out" style="margin-top:16px;">未点击</div>
  </body>
  </html>`

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(html)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const url = `http://127.0.0.1:${port}/`

  const manager = new AiBrowserManager({
    configPath: join(tmpRoot, 'config.json'),
    profileDir: join(tmpRoot, 'profile'),
    getBlockedOrigins: () => ['http://127.0.0.1:18421'],
  })

  try {
    // Use temporary incognito mode for test hygiene
    await manager.updateConfig({ persistProfile: false, animationsEnabled: true, proxyMode: 'direct' })

    const opened = await manager.open({ url, sessionId: 'test-session' })
    assert.equal(opened.title, 'AI 浏览器测试页')
    assert.ok(opened.elementCount >= 2)
    assert.ok(opened.snapshot.includes('提交操作'))

    const snap = await manager.snapshot({ includeText: true })
    const inputLine = snap.snapshot.split('\n').find(l => l.includes('请输入关键词'))
    const btnLine = snap.snapshot.split('\n').find(l => l.includes('提交操作'))
    assert.ok(inputLine, `Missing input ref in:\n${snap.snapshot}`)
    assert.ok(btnLine, `Missing button ref in:\n${snap.snapshot}`)
    const inputRef = inputLine.match(/^\[(e\d+)\]/)?.[1]
    const btnRef = btnLine.match(/^\[(e\d+)\]/)?.[1]

    // Type Unicode/Chinese text
    const typed = await manager.type({ ref: inputRef, text: '你好DSH', clear: true })
    assert.equal(typed.ok, true)

    // Click button and verify virtual pointer animation events + DOM update
    const clicked = await manager.click({ ref: btnRef })
    assert.equal(clicked.ok, true)
    const afterInspect = await manager.inspect({ evalJs: 'document.getElementById("out").textContent' })
    assert.equal(afterInspect.evalResult, '已点击:1:你好DSH')
    assert.ok(afterInspect.consoleLogs.some(l => l.text.includes('TEST_CONSOLE_ERR')))

    const eventTypes = manager.events.map(e => e.type)
    assert.ok(eventTypes.includes('highlight'), 'Expected highlight animation event')
    assert.ok(eventTypes.includes('move'), 'Expected move animation event')
    assert.ok(eventTypes.includes('click'), 'Expected click animation event')

    // Scroll
    const scrolled = await manager.scroll({ direction: 'down', amount: 400 })
    assert.equal(scrolled.ok, true)
    assert.ok(manager.events.some(e => e.type === 'scroll'))

    // Screenshot (plain + Set-of-Mark annotated)
    const shotPlain = await manager.screenshot({ annotate: false })
    assert.equal(shotPlain.mimeType, 'image/jpeg')
    assert.equal(shotPlain.buffer[0], 0xff)
    assert.equal(shotPlain.buffer[1], 0xd8)
    const shotAnnotated = await manager.screenshot({ annotate: true })
    assert.equal(shotAnnotated.buffer[0], 0xff)
    assert.equal(shotAnnotated.buffer[1], 0xd8)
    const overlayGone = await manager.inspect({ evalJs: '!document.getElementById("__dsh_som_overlay")' })
    assert.equal(overlayGone.evalResult, true)

    // Human takeover flow
    const waitPromise = manager.waitForHuman({ reason: '请完成测试确认', timeoutSec: 20, sessionId: 'test-session' })
    await new Promise(r => setTimeout(r, 30))
    assert.equal(manager.status().humanWait?.reason, '请完成测试确认')
    await assert.rejects(manager.waitForHuman({ sessionId: 'other' }), /接管/)
    await assert.rejects(manager.open({ sessionId: 'other', url }), /接管/)
    const resolved = manager.resolveHuman('continued')
    assert.equal(resolved.ok, true)
    const waitOutcome = await waitPromise
    assert.equal(waitOutcome.status, 'continued')

    // Viewer poll returns live frame + animation events
    const polled = await manager.poll({ lastFrameSeq: 0, lastEventSeq: 0, lastStateSeq: 0, waitMs: 400, includeFrame: true })
    assert.ok(polled.events.length >= 3)

    const [first, second] = await Promise.all(['test-session', 'other'].map(sessionId =>
      manager.open({ url: url + sessionId, sessionId })))
    assert.notEqual(first.tabId, second.tabId)
    assert.match(first.snapshot, /\/test-session/)
    assert.match(second.snapshot, /\/other/)
    const firstSession = { sessionId: 'test-session' }
    const otherSession = { sessionId: 'other' }
    const tabs = await manager.manageTabs(firstSession)
    assert.deepEqual(tabs.tabs.map(tab => tab.id), [first.tabId])
    for (const action of ['switch', 'close']) {
      await assert.rejects(manager.manageTabs({ ...firstSession, action, tabId: second.tabId }), /未找到/)
    }
    assert.equal((await manager.snapshot(firstSession)).tabId, first.tabId)
    assert.deepEqual(await manager.forwardHumanInput({ tabId: second.tabId, kind: 'text', text: 'stale' }), { ok: false })
    // Refs are unique per tab and snapshot and are never reused. The second
    // tab's fresh snapshot is the only valid source for its input ref.
    const otherInputLine = second.snapshot.split('\n').find(line => line.includes('textbox'))
    const otherInputRef = otherInputLine?.match(/^\[(e\d+)\]/)?.[1]
    assert.ok(otherInputRef, `Missing other-tab input ref in:\n${second.snapshot}`)
    const otherTyped = await manager.type({ ...otherSession, ref: otherInputRef, text: 'second' })
    assert.equal(otherTyped.ok, true)
    const evalJs = 'document.querySelector("input").value'
    assert.equal((await manager.inspect({ ...firstSession, evalJs })).evalResult, '')
    assert.equal((await manager.inspect({ ...otherSession, evalJs })).evalResult, 'second')
    const ctl = new AbortController()
    const pending = manager.waitForHuman({ ...firstSession, signal: ctl.signal })
    await new Promise(r => setTimeout(r, 30))
    ctl.abort()
    assert.equal((await pending).status, 'aborted')
    assert.equal(manager.status().humanWait, null)

    const changed = await manager.updateConfig({ persistProfile: true })
    assert.equal(changed.running, false)
    await manager.open({ ...firstSession, url })
    assert.ok(manager.proc.spawnargs.includes('--user-data-dir=' + manager.profileDir))
    const off = await manager.updateConfig({ persistProfile: false })
    assert.equal(off.running, false)
    await manager.open({ ...firstSession, url })
    assert.ok(manager.tempUserDataDir)
    assert.ok(manager.proc.spawnargs.includes('--user-data-dir=' + manager.tempUserDataDir))
  } finally {
    await manager.dispose()
    server.close()
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})
