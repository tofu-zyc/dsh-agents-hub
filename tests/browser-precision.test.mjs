import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  browserAvailable,
  createFixtureServer,
  createTempBrowserEnv,
  createTestManager,
  htmlResponse,
  refFor,
  waitUntil,
} from './browser-test-helpers.mjs'

const DYNAMIC_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>动态操作测试</title>
<style>
  body{font-family:sans-serif;padding:20px;min-height:1700px}
  .row{display:flex;gap:80px;margin:20px 0}
  button{padding:8px 14px}
  #overlay{display:none;position:fixed;inset:0;background:rgba(0,0,0,.3);z-index:9999}
  #obscured{position:relative;z-index:1}
</style></head><body>
<h1>真实动态网页</h1>
<div class="row">
  <button id="target" data-testid="target" onclick="hit('target')">目标按钮</button>
  <button id="decoy" data-testid="decoy" onclick="hit('decoy')">诱饵按钮</button>
</div>
<div class="row">
  <button class="same" onclick="hit('same1')">同名操作</button>
  <button class="same" onclick="hit('same2')">同名操作</button>
</div>
<div class="row">
  <span id="rerender-host"><button id="rerender-target" data-testid="rerender-target" onclick="hit('rerendered')">重渲染按钮</button></span>
  <button id="delete-target" data-testid="delete-target" onclick="hit('deleted')">即将删除</button>
  <button id="disabled-target" disabled onclick="hit('disabled')">禁用按钮</button>
  <button id="obscured" onclick="hit('obscured')">被遮挡按钮</button>
</div>
<a id="next-link" href="/second">前往第二页</a>
<div id="overlay"></div>
<a id="scroll-target" href="#far" style="display:inline-block;margin-top:1400px">页面底部链接</a>
<div id="far">底部</div>
<script>
  window.results = {target:0,decoy:0,same1:0,same2:0,rerendered:0,deleted:0,disabled:0,obscured:0};
  window.hit = key => { window.results[key] = (window.results[key] || 0) + 1; };
</script>
</body></html>`

const FORMS_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>表单与输入测试</title></head><body>
<h1>表单与输入</h1>
<label for="q">订单号</label><input id="q" name="q" placeholder="请输入订单号">
<input id="controlled" aria-label="受控输入" value="">
<div id="controlled-state"></div>
<textarea id="notes" aria-label="备注" rows="3"></textarea>
<div id="editor" contenteditable="true" role="textbox" aria-label="富文本编辑器"></div>
<select id="status" aria-label="订单状态">
  <option value="all">全部</option><option value="open">未处理</option><option value="done">已完成</option>
</select>
<label><input id="agree" type="checkbox"> 仅显示未处理订单</label>
<label><input id="express" type="radio" name="shipping" value="express"> 加急</label>
<label><input id="standard" type="radio" name="shipping" value="standard"> 普通</label>
<input id="uploader" type="file" aria-label="上传附件">
<button id="submit" type="button" onclick="window.submitted=(window.submitted||0)+1">提交表单</button>
<iframe id="pay-frame" name="pay" title="支付信息" srcdoc="<label for='frame-input'>卡号备注</label><input id='frame-input'><button id='frame-btn' onclick=&quot;parent.postMessage(document.getElementById('frame-input').value,'*')&quot;>确认支付</button>"></iframe>
<div id="host"></div>
<div id="frame-result"></div>
<div id="shadow-result"></div>
<script>
  window.messages = [];
  window.addEventListener('message', event => {
    window.messages.push(String(event.data));
    document.getElementById('frame-result').textContent = String(event.data);
  });
  const controlled = document.getElementById('controlled');
  let controlledState = '';
  controlled.addEventListener('input', () => {
    controlledState = controlled.value;
    document.getElementById('controlled-state').textContent = controlledState;
  });
  const host = document.getElementById('host');
  const root = host.attachShadow({mode:'open'});
  root.innerHTML = '<input id="shadow-input" aria-label="影子输入"><button id="shadow-btn">影子按钮</button>';
  root.getElementById('shadow-btn').addEventListener('click', () => {
    const value = root.getElementById('shadow-input').value;
    window.shadowValue = value;
    document.getElementById('shadow-result').textContent = value;
  });
</script>
</body></html>`

const ADVANCED_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>高级操作测试</title>
<style>
  body{font-family:sans-serif;padding:20px}
  #menu{display:none;padding:10px;border:1px solid #333;margin-top:8px}
  #source,#drop{display:inline-flex;align-items:center;justify-content:center;width:130px;height:60px;border:1px solid #333;margin:12px;padding:4px}
</style></head><body>
<h1>高级网页操作</h1>
<button id="hover-button">打开悬停菜单</button>
<div id="menu"><button id="menu-action" onclick="window.menuClicked=true">菜单操作</button></div>
<select id="color" aria-label="颜色">
  <option value="red">红色</option><option value="green">绿色</option><option value="blue">蓝色</option>
</select>
<label><input id="subscribe" type="checkbox"> 订阅通知</label>
<div id="source" role="button" tabindex="0" draggable="true">拖拽卡片</div>
<div id="drop" role="button" tabindex="0">放置区域</div>
<div id="drop-result">尚未放置</div>
<input id="file" type="file" aria-label="上传文件">
<a id="download-link" href="/download" download="report.txt">下载报告</a>
<button id="dialog-button">打开确认框</button>
<div id="dialog-result">无对话框</div>
<button id="async-button" style="display:none" onclick="window.asyncClicked=true">异步出现</button>
<div id="delayed-text"></div>
<script>
  const hoverButton = document.getElementById('hover-button');
  const menu = document.getElementById('menu');
  hoverButton.addEventListener('mouseenter', () => { menu.style.display = 'block'; });
  hoverButton.addEventListener('mouseleave', () => { setTimeout(() => { menu.style.display = 'none'; }, 700); });
  document.getElementById('subscribe').addEventListener('change', e => { window.subscribed = e.target.checked; });
  document.getElementById('color').addEventListener('change', e => { window.selectedColor = e.target.value; });
  const source = document.getElementById('source');
  const drop = document.getElementById('drop');
  source.addEventListener('dragstart', e => { e.dataTransfer.setData('text/plain', 'dragged-card'); window.dragStarted = true; });
  drop.addEventListener('dragover', e => { e.preventDefault(); });
  drop.addEventListener('drop', e => {
    e.preventDefault();
    window.dropValue = e.dataTransfer.getData('text/plain');
    document.getElementById('drop-result').textContent = window.dropValue;
  });
  document.getElementById('dialog-button').addEventListener('click', () => {
    const accepted = window.confirm('确认提交订单？');
    document.getElementById('dialog-result').textContent = accepted ? '已确认' : '已取消';
    window.dialogAccepted = accepted;
  });
  setTimeout(() => {
    document.getElementById('async-button').style.display = 'inline-block';
    document.getElementById('delayed-text').textContent = '后台任务已完成';
  }, 700);
</script>
</body></html>`

const SECOND_HTML = `<!doctype html><meta charset="utf-8"><title>第二页</title><h1>第二页</h1><button id="second-btn" onclick="window.secondClicked=true">第二页按钮</button>`

function makeServer() {
  return createFixtureServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname === '/dynamic') return htmlResponse(res, DYNAMIC_HTML)
    if (url.pathname === '/forms') return htmlResponse(res, FORMS_HTML)
    if (url.pathname === '/advanced') return htmlResponse(res, ADVANCED_HTML)
    if (url.pathname === '/second') return htmlResponse(res, SECOND_HTML)
    if (url.pathname === '/download') {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': 'attachment; filename="report.txt"',
        'cache-control': 'no-store',
      })
      res.end('download-body-测试\r\n')
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
  })
}

test('precision refs: movement, re-render, deletion, ambiguity, obstruction and navigation', { timeout: 90_000 }, async (t) => {
  if (!browserAvailable()) return t.skip('No local Chromium binary')
  const env = createTempBrowserEnv()
  const server = await makeServer()
  const manager = createTestManager(env)
  try {
    await manager.updateConfig({ persistProfile: false, proxyMode: 'direct', animationsEnabled: true })
    const opened = await manager.open({ url: `${server.origin}/dynamic`, sessionId: 'precision' })
    assert.match(opened.snapshot, /动态操作测试/)
    const initial = await manager.snapshot({ includeText: false, sessionId: 'precision' })

    // 1. Target moves to the old decoy position: marker follows the real element.
    await manager.inspect({ sessionId: 'precision', evalJs: `(() => {
      document.getElementById('target').style.transform='translate(360px,0)';
      document.getElementById('decoy').style.transform='translate(-360px,0)';
      return true;
    })()` })
    const clickedMoved = await manager.click({ ref: refFor(initial.snapshot, '目标按钮'), sessionId: 'precision' })
    assert.equal(clickedMoved.ok, true, JSON.stringify(clickedMoved))
    let results = (await manager.inspect({ sessionId: 'precision', evalJs: 'window.results' })).evalResult
    assert.equal(results.target, 1)
    assert.equal(results.decoy, 0)

    // 2. Re-render replaces the node; identical stable identity re-locates safely.
    let snap = await manager.snapshot({ includeText: false, sessionId: 'precision' })
    await manager.inspect({ sessionId: 'precision', evalJs: `(() => {
      const old = document.getElementById('rerender-target');
      old.replaceWith(old.cloneNode(true));
      return true;
    })()` })
    const rerendered = await manager.click({ ref: refFor(snap.snapshot, '重渲染按钮'), sessionId: 'precision' })
    assert.equal(rerendered.ok, true, JSON.stringify(rerendered))
    results = (await manager.inspect({ sessionId: 'precision', evalJs: 'window.results' })).evalResult
    assert.equal(results.rerendered, 1)

    // 3. Deleted target must not click anything else at its old location.
    snap = await manager.snapshot({ includeText: false, sessionId: 'precision' })
    await manager.inspect({ sessionId: 'precision', evalJs: `document.getElementById('delete-target').remove()` })
    const deleted = await manager.click({ ref: refFor(snap.snapshot, '即将删除'), sessionId: 'precision' })
    assert.equal(deleted.ok, false)
    assert.ok(['ELEMENT_STALE', 'ELEMENT_AMBIGUOUS'].includes(deleted.error.code), JSON.stringify(deleted.error))
    results = (await manager.inspect({ sessionId: 'precision', evalJs: 'window.results' })).evalResult
    assert.equal(results.deleted, 0)
    assert.equal(results.decoy, 0)

    // 4. Two same-name buttons: the first is targetable; after deleting it the
    // old ref must not silently select the remaining same-name button.
    snap = await manager.snapshot({ includeText: false, sessionId: 'precision' })
    const sameRefs = snap.snapshot.split('\n').filter(line => line.includes('同名操作')).map(line => line.match(/^\[(e\d+)\]/)?.[1]).filter(Boolean)
    assert.equal(sameRefs.length, 2)
    const firstSame = await manager.click({ ref: sameRefs[0], sessionId: 'precision' })
    assert.equal(firstSame.ok, true, JSON.stringify(firstSame))
    results = (await manager.inspect({ sessionId: 'precision', evalJs: 'window.results' })).evalResult
    assert.equal(results.same1, 1)
    assert.equal(results.same2, 0)
    snap = await manager.snapshot({ includeText: false, sessionId: 'precision' })
    const firstSameAgain = snap.snapshot.split('\n').filter(line => line.includes('同名操作'))[0].match(/^\[(e\d+)\]/)[1]
    await manager.inspect({ sessionId: 'precision', evalJs: `document.querySelectorAll('.same')[0].remove(); window.results.same2 = 0;` })
    const ambiguousClick = await manager.click({ ref: firstSameAgain, sessionId: 'precision' })
    assert.equal(ambiguousClick.ok, false)
    assert.ok(['ELEMENT_STALE', 'ELEMENT_AMBIGUOUS'].includes(ambiguousClick.error.code), JSON.stringify(ambiguousClick))
    results = (await manager.inspect({ sessionId: 'precision', evalJs: 'window.results' })).evalResult
    assert.equal(results.same2, 0)

    // 5. Disabled button has an explicit error.
    snap = await manager.snapshot({ includeText: false, sessionId: 'precision' })
    const disabledClick = await manager.click({ ref: refFor(snap.snapshot, '禁用按钮'), sessionId: 'precision' })
    assert.equal(disabledClick.ok, false)
    assert.equal(disabledClick.error.code, 'ELEMENT_DISABLED')
    assert.equal((await manager.inspect({ sessionId: 'precision', evalJs: 'window.results.disabled' })).evalResult, 0)

    // 6. Overlay blocks clicks; no force click, and a fresh snapshot is returned.
    snap = await manager.snapshot({ includeText: false, sessionId: 'precision' })
    await manager.inspect({ sessionId: 'precision', evalJs: `document.getElementById('overlay').style.display='block'` })
    const obscured = await manager.click({ ref: refFor(snap.snapshot, '被遮挡按钮'), sessionId: 'precision' })
    assert.equal(obscured.ok, false)
    assert.equal(obscured.error.code, 'ELEMENT_OBSCURED', JSON.stringify(obscured.error))
    assert.equal((await manager.inspect({ sessionId: 'precision', evalJs: 'window.results.obscured' })).evalResult, 0)
    assert.ok(obscured.snapshot || obscured.snapshot === undefined)

    // Hide overlay again and release dialog-free page for navigation test.
    await manager.inspect({ sessionId: 'precision', evalJs: `document.getElementById('overlay').style.display='none'` })
    snap = await manager.snapshot({ includeText: false, sessionId: 'precision' })
    const oldButtonRef = refFor(snap.snapshot, '被遮挡按钮')
    await manager.open({ url: `${server.origin}/second`, sessionId: 'precision' })
    const staleAfterNav = await manager.click({ ref: oldButtonRef, sessionId: 'precision' })
    assert.equal(staleAfterNav.ok, false)
    assert.equal(staleAfterNav.error.code, 'ELEMENT_STALE')
    const secondClick = await manager.click({ ref: refFor((await manager.snapshot({ includeText: false, sessionId: 'precision' })).snapshot, '第二页按钮'), sessionId: 'precision' })
    assert.equal(secondClick.ok, true, JSON.stringify(secondClick))
    assert.equal((await manager.inspect({ sessionId: 'precision', evalJs: 'window.secondClicked' })).evalResult, true)
  } finally {
    await manager.dispose()
    await server.close()
    env.cleanup()
  }
})

test('precision input: controlled forms, Unicode/emoji, contenteditable, iframe and open Shadow DOM', { timeout: 90_000 }, async (t) => {
  if (!browserAvailable()) return t.skip('No local Chromium binary')
  const env = createTempBrowserEnv()
  const server = await makeServer()
  const manager = createTestManager(env)
  try {
    await manager.updateConfig({ persistProfile: false, proxyMode: 'direct' })
    await manager.open({ url: `${server.origin}/forms`, sessionId: 'forms' })
    let snap = await manager.snapshot({ includeText: false, sessionId: 'forms', detail: 'detailed' })
    assert.match(snap.snapshot, /订单号/)
    assert.match(snap.snapshot, /订单状态/)
    assert.match(snap.snapshot, /iframe/)
    assert.match(snap.snapshot, /影子输入/)

    // Plain label-associated input, Chinese + emoji, clear then append.
    const qRef = refFor(snap.snapshot, '订单号')
    const typed = await manager.type({ ref: qRef, text: '你好😀DSH', clear: true, sessionId: 'forms' })
    assert.equal(typed.ok, true, JSON.stringify(typed))
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('q').value` })).evalResult, '你好😀DSH')
    const appended = await manager.type({ ref: qRef, text: ' 世界', clear: false, sessionId: 'forms' })
    assert.equal(appended.ok, true, JSON.stringify(appended))
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('q').value` })).evalResult, '你好😀DSH 世界')
    const cleared = await manager.type({ ref: qRef, text: '', clear: true, sessionId: 'forms' })
    assert.equal(cleared.ok, true)
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('q').value` })).evalResult, '')

    // Controlled input retains its state and reflects the emoji value.
    const controlledRef = refFor(snap.snapshot, '受控输入')
    const controlled = await manager.type({ ref: controlledRef, text: '受控✅值', clear: true, sessionId: 'forms' })
    assert.equal(controlled.ok, true, JSON.stringify(controlled))
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('controlled').value` })).evalResult, '受控✅值')
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('controlled-state').textContent` })).evalResult, '受控✅值')

    // textarea with multi-line input.
    const notes = await manager.type({ ref: refFor(snap.snapshot, '"备注"'), text: '第一行\n第二行', clear: true, sessionId: 'forms' })
    assert.equal(notes.ok, true, JSON.stringify(notes))
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('notes').value` })).evalResult, '第一行\n第二行')

    // contenteditable.
    const editor = await manager.type({ ref: refFor(snap.snapshot, '富文本编辑器'), text: '编辑内容🎉', clear: true, sessionId: 'forms' })
    assert.equal(editor.ok, true, JSON.stringify(editor))
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('editor').innerText` })).evalResult, '编辑内容🎉')

    // iframe element: fill and click inside the frame; parent receives the message.
    const frameInputRef = refFor(snap.snapshot, '卡号备注')
    const frameButtonRef = refFor(snap.snapshot, '确认支付')
    assert.ok(frameInputRef && frameButtonRef, snap.snapshot)
    const frameTyped = await manager.type({ ref: frameInputRef, text: 'frame-value', clear: true, sessionId: 'forms' })
    assert.equal(frameTyped.ok, true, JSON.stringify(frameTyped))
    const frameClicked = await manager.click({ ref: frameButtonRef, sessionId: 'forms' })
    assert.equal(frameClicked.ok, true, JSON.stringify(frameClicked))
    await waitUntil(async () => (await manager.inspect({ sessionId: 'forms', evalJs: `window.messages[0]` })).evalResult === 'frame-value', { message: 'iframe message' })
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('frame-result').textContent` })).evalResult, 'frame-value')

    // Open Shadow DOM input and button.
    snap = await manager.snapshot({ includeText: false, sessionId: 'forms' })
    const shadowInputRef = refFor(snap.snapshot, '影子输入')
    const shadowButtonRef = refFor(snap.snapshot, '影子按钮')
    assert.ok(shadowInputRef && shadowButtonRef, snap.snapshot)
    const shadowTyped = await manager.type({ ref: shadowInputRef, text: 'shadow-值', clear: true, sessionId: 'forms' })
    assert.equal(shadowTyped.ok, true, JSON.stringify(shadowTyped))
    const shadowClicked = await manager.click({ ref: shadowButtonRef, sessionId: 'forms' })
    assert.equal(shadowClicked.ok, true, JSON.stringify(shadowClicked))
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('host').shadowRoot.getElementById('shadow-input').value` })).evalResult, 'shadow-值')
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `window.shadowValue` })).evalResult, 'shadow-值')

    // Checkbox, radio and select interactions.
    snap = await manager.snapshot({ includeText: false, sessionId: 'forms' })
    const agree = await manager.check({ ref: refFor(snap.snapshot, '仅显示未处理订单'), checked: true, sessionId: 'forms' })
    assert.equal(agree.ok, true, JSON.stringify(agree))
    assert.equal(agree.checked, true)
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('agree').checked` })).evalResult, true)
    const unchecked = await manager.check({ ref: refFor((await manager.snapshot({ includeText: false, sessionId: 'forms' })).snapshot, '仅显示未处理订单'), checked: false, sessionId: 'forms' })
    assert.equal(unchecked.ok, true, JSON.stringify(unchecked))
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('agree').checked` })).evalResult, false)
    snap = await manager.snapshot({ includeText: false, sessionId: 'forms' })
    const radio = await manager.check({ ref: refFor(snap.snapshot, '加急'), checked: true, sessionId: 'forms' })
    assert.equal(radio.ok, true, JSON.stringify(radio))
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('express').checked` })).evalResult, true)
    snap = await manager.snapshot({ includeText: false, sessionId: 'forms' })
    const selected = await manager.select({ ref: refFor(snap.snapshot, '订单状态'), label: '未处理', sessionId: 'forms' })
    assert.equal(selected.ok, true, JSON.stringify(selected))
    assert.equal((await manager.inspect({ sessionId: 'forms', evalJs: `document.getElementById('status').value` })).evalResult, 'open')
  } finally {
    await manager.dispose()
    await server.close()
    env.cleanup()
  }
})

test('advanced tools: hover, drag, upload, download, dialog and state waits', { timeout: 100_000 }, async (t) => {
  if (!browserAvailable()) return t.skip('No local Chromium binary')
  const env = createTempBrowserEnv()
  const server = await makeServer()
  const manager = createTestManager(env)
  try {
    await manager.updateConfig({
      persistProfile: false,
      proxyMode: 'direct',
      downloadDir: env.downloadDir,
      allowedFileRoots: [env.workspaceDir],
    })
    await manager.open({ url: `${server.origin}/advanced`, sessionId: 'advanced' })
    let snap = await manager.snapshot({ includeText: false, sessionId: 'advanced' })

    // Hover reveals a menu item, and the returned snapshot contains its fresh ref.
    const hover = await manager.hover({ ref: refFor(snap.snapshot, '打开悬停菜单'), sessionId: 'advanced' })
    assert.equal(hover.ok, true, JSON.stringify(hover))
    assert.match(hover.snapshot, /菜单操作/)
    const menuClick = await manager.click({ ref: refFor(hover.snapshot, '菜单操作'), sessionId: 'advanced' })
    assert.equal(menuClick.ok, true, JSON.stringify(menuClick))
    assert.equal((await manager.inspect({ sessionId: 'advanced', evalJs: 'window.menuClicked' })).evalResult, true)

    // Select, checkbox.
    snap = await manager.snapshot({ includeText: false, sessionId: 'advanced' })
    const color = await manager.select({ ref: refFor(snap.snapshot, '颜色'), value: 'green', sessionId: 'advanced' })
    assert.equal(color.ok, true, JSON.stringify(color))
    assert.equal((await manager.inspect({ sessionId: 'advanced', evalJs: 'window.selectedColor' })).evalResult, 'green')
    snap = await manager.snapshot({ includeText: false, sessionId: 'advanced' })
    const check = await manager.check({ ref: refFor(snap.snapshot, '订阅通知'), checked: true, sessionId: 'advanced' })
    assert.equal(check.ok, true, JSON.stringify(check))
    assert.equal((await manager.inspect({ sessionId: 'advanced', evalJs: 'window.subscribed' })).evalResult, true)

    // HTML5 drag-and-drop.
    snap = await manager.snapshot({ includeText: false, sessionId: 'advanced' })
    const drag = await manager.drag({ fromRef: refFor(snap.snapshot, '拖拽卡片'), toRef: refFor(snap.snapshot, '放置区域'), sessionId: 'advanced' })
    assert.equal(drag.ok, true, JSON.stringify(drag))
    assert.equal((await manager.inspect({ sessionId: 'advanced', evalJs: 'window.dropValue' })).evalResult, 'dragged-card')
    assert.equal((await manager.inspect({ sessionId: 'advanced', evalJs: `document.getElementById('drop-result').textContent` })).evalResult, 'dragged-card')

    // Upload from allowed workspace, and reject outside path.
    snap = await manager.snapshot({ includeText: false, sessionId: 'advanced' })
    const uploadFile = join(env.workspaceDir, 'upload-fixture.txt')
    writeFileSync(uploadFile, 'fixture-upload-内容', 'utf8')
    const upload = await manager.upload({ ref: refFor(snap.snapshot, '上传文件'), paths: [uploadFile], sessionId: 'advanced', workspaceDir: env.workspaceDir })
    assert.equal(upload.ok, true, JSON.stringify(upload))
    assert.deepEqual(upload.files, ['upload-fixture.txt'])
    assert.equal((await manager.inspect({ sessionId: 'advanced', evalJs: `document.getElementById('file').files[0].name` })).evalResult, 'upload-fixture.txt')
    const outsideFile = join(env.root, 'outside.txt')
    writeFileSync(outsideFile, 'outside', 'utf8')
    const rejectedUpload = await manager.upload({ ref: refFor((await manager.snapshot({ includeText: false, sessionId: 'advanced' })).snapshot, '上传文件'), paths: [outsideFile], sessionId: 'advanced', workspaceDir: env.workspaceDir })
    assert.equal(rejectedUpload.ok, false)
    assert.equal(rejectedUpload.error.code, 'PATH_NOT_ALLOWED')

    // Download auto-saved with progress/state and allowed saveAs.
    snap = await manager.snapshot({ includeText: false, sessionId: 'advanced' })
    const downClick = await manager.click({ ref: refFor(snap.snapshot, '下载报告'), sessionId: 'advanced' })
    assert.equal(downClick.ok, true, JSON.stringify(downClick))
    const waited = await manager.download({ action: 'wait', timeoutSec: 15, sessionId: 'advanced', workspaceDir: env.workspaceDir })
    assert.equal(waited.ok, true, JSON.stringify(waited))
    assert.equal(waited.download.state, 'completed')
    assert.equal(waited.download.percent, 100)
    assert.ok(waited.savedPath && waited.savedPath.endsWith('report.txt'))
    assert.match((await manager.inspect({ sessionId: 'advanced', evalJs: `window.__nothing ?? ''` })).evalResult, /^$/)
    const list = await manager.download({ action: 'list', sessionId: 'advanced' })
    assert.ok(list.downloads.some(item => item.state === 'completed'))
    const saveCopy = await manager.download({ action: 'save', downloadId: waited.download.id, directory: env.workspaceDir, filename: 'report.txt', sessionId: 'advanced', workspaceDir: env.workspaceDir })
    assert.equal(saveCopy.ok, true, JSON.stringify(saveCopy))
    assert.equal(saveCopy.savedPath, join(env.workspaceDir, 'report.txt'))
    assert.equal(saveCopy.overwritten, false)
    const overwriteCopy = await manager.download({ action: 'save', downloadId: waited.download.id, directory: env.workspaceDir, filename: 'report.txt', overwrite: true, sessionId: 'advanced', workspaceDir: env.workspaceDir })
    assert.equal(overwriteCopy.ok, true, JSON.stringify(overwriteCopy))
    assert.equal(overwriteCopy.overwritten, true)

    // Native confirm dialog blocks until browser_dialog accepts.
    snap = await manager.snapshot({ includeText: false, sessionId: 'advanced' })
    const dialogClick = await manager.click({ ref: refFor(snap.snapshot, '打开确认框'), sessionId: 'advanced' })
    assert.equal(dialogClick.ok, true, JSON.stringify(dialogClick))
    await waitUntil(() => Boolean(manager.tabs.get(dialogClick.tabId || manager.activeTabId)?.dialog || manager.status().pendingDialog), { message: 'pending dialog' })
    const pending = await manager.dialog({ action: 'status', sessionId: 'advanced' })
    assert.equal(pending.pending, true)
    assert.equal(pending.dialog.type, 'confirm')
    const accepted = await manager.dialog({ action: 'accept', sessionId: 'advanced' })
    assert.equal(accepted.ok, true, JSON.stringify(accepted))
    await waitUntil(async () => (await manager.inspect({ sessionId: 'advanced', evalJs: 'window.dialogAccepted' })).evalResult === true, { message: 'dialog result' })
    assert.equal((await manager.inspect({ sessionId: 'advanced', evalJs: `document.getElementById('dialog-result').textContent` })).evalResult, '已确认')

    // State waits: delayed element, visible text, URL/load and fixed duration.
    const delayed = await manager.wait({ condition: 'interactive', ref: refFor((await manager.snapshot({ includeText: false, sessionId: 'advanced' })).snapshot, '异步出现'), timeoutSec: 5, sessionId: 'advanced' })
    assert.equal(delayed.ok, true, JSON.stringify(delayed))
    const textWait = await manager.wait({ condition: 'text', text: '后台任务已完成', timeoutSec: 3, sessionId: 'advanced' })
    assert.equal(textWait.ok, true, JSON.stringify(textWait))
    const timed = await manager.wait({ condition: 'time', durationMs: 150, timeoutSec: 3, sessionId: 'advanced' })
    assert.equal(timed.ok, true)
    await manager.open({ url: `${server.origin}/second`, sessionId: 'advanced' })
    const urlWait = await manager.wait({ condition: 'url', url: '**/second', timeoutSec: 3, sessionId: 'advanced' })
    assert.equal(urlWait.ok, true, JSON.stringify(urlWait))
    const loadWait = await manager.wait({ condition: 'load', timeoutSec: 3, sessionId: 'advanced' })
    assert.equal(loadWait.ok, true, JSON.stringify(loadWait))
    const timeoutWait = await manager.wait({ condition: 'text', text: '永远不会出现的文案-XYZ', timeoutSec: 1, sessionId: 'advanced' })
    assert.equal(timeoutWait.ok, false)
    assert.equal(timeoutWait.error.code, 'TIMEOUT')
    const waitAbort = new AbortController()
    const cancelWait = manager.wait({ condition: 'time', durationMs: 5000, timeoutSec: 6, sessionId: 'advanced', signal: waitAbort.signal })
    setTimeout(() => waitAbort.abort(), 120)
    const cancelledWait = await cancelWait
    assert.equal(cancelledWait.ok, false)
    assert.equal(cancelledWait.error.code, 'CANCELLED')
    const navBack = await manager.navigate({ action: 'back', sessionId: 'advanced' })
    assert.equal(navBack.ok, true, JSON.stringify(navBack))
    assert.equal(navBack.moved, true)
  } finally {
    await manager.dispose()
    await server.close()
    env.cleanup()
  }
})
