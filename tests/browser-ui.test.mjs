import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

test('browser UI exposes resident/lifecycle/privacy settings, confirmation-only data clearing and safe tool cards', () => {
  const client = readFileSync(join(root, 'client.js'), 'utf8')
  for (const label of [
    '永不回收（常驻）',
    '自定义时间…',
    '随 DSH 启动浏览器',
    '异常退出后自动重启',
    '重启后恢复上次打开的标签页',
    '空闲自动回收策略',
    '浏览器权限模式',
    '日常使用模式',
    '开发模式',
    '下载目录',
    '额外允许访问的工作区',
    '浏览器数据管理',
    '清除指定网站数据…',
    '确认清除该网站',
    '清空全部浏览器数据…',
    '确认清空全部数据（不可恢复）',
    '取消接管',
    '停止任务',
  ]) {
    assert.ok(client.includes(label), `missing UI label: ${label}`)
  }
  for (const api of [
    'startOnDshStart',
    'autoRestartOnCrash',
    'restoreTabs',
    'permissionMode',
    'downloadDir',
    'allowedFileRoots',
    'browserClearSiteData',
    'clearProfile(true)',
    'clearSiteData(site, true)',
    'data-ai-browser-status',
    'data-ai-browser-panel-status',
  ]) {
    assert.ok(client.includes(api), `missing client integration: ${api}`)
  }
  // Tool-card subtitles must not echo typed text; the browser input itself may contain credentials.
  assert.equal(client.includes('args.text ? `「${String(args.text).slice(0, 24)}」`'), false)
  assert.match(client, /browser_type'\) subtitle = .*输入内容已隐藏/)
  // Status panel code should not reveal raw signal fields.
  assert.equal(client.includes('authorization'), false)
  assert.equal(client.includes('cookieValue'), false)
})

test('package manifest ships every new browser runtime module and declares playwright-core', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.ok(pkg.version >= '0.5.0')
  assert.equal(pkg.dependencies['playwright-core'], '^1.66.1')
  for (const file of [
    'browser-engine.js',
    'browser-core.js',
    'browser-manager.js',
    'browser-privacy.js',
    'browser-state.js',
    'browser-policy.js',
    'browser-snapshot.js',
  ]) {
    assert.ok(pkg.files.includes(file), `package files missing ${file}`)
  }
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'))
  assert.equal(lock.version, pkg.version)
  assert.equal(lock.packages[''].version, pkg.version)
  assert.ok(lock.packages['node_modules/playwright-core']?.version)
})
