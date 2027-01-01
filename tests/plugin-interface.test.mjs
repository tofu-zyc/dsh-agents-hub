import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
const noop = () => {}
function mount() {
  let mod, css
  const calls = []
  const slots = new Map()
  const state = { running: false, inbox: { steering: [] } }
  const entries = []
  const source = {
    session: { getSnapshot: () => state, loadThrough: async seq => calls.push(['load', seq]) },
    eventSource: { getSnapshot: () => ({ entries, hasMore: state.hasMore }) },
    ctx: {},
  }
  const child = { ctx: {} }
  const scope = {
    slots: {
      inject: (_, install) => install(),
      register: (opts, component) => { slots.set(opts.id || opts.key, { opts, component }); return noop },
    },
    connection: { rpc: { call: async (_, name) => ({ ok: true, value: name === 'cliAgents/quotas'
      ? { runtimes: [{ runtime: 'codex', name: 'Codex', plan: 'Prolite', windows: [{ label: '主窗口', remainingPercent: 90 }] }] }
      : { items: { codex: { key: 'a', status: 'available', latest: '1.1.0' } } } }) } },
    inject: (_, fn) => fn(scope),
    effect: noop, on: noop,
    sessions: {
      binding: () => source,
      using: async (id, _, fn) => { assert.equal(id, 'child'); return fn({ ready: Promise.resolve(child) }) },
    },
    uiWorkspace: {
      forkSession: async (id, _, options) => { calls.push(['fork', id, options.atSeq]); return 'child' },
      startSession: (_, options) => calls.push(['start', options.prompt]),
      openSession: id => calls.push(['open', id]),
    },
    conversation: { input: {
      for: () => ({ notify: (level, msg) => calls.push([level, msg]) }),
      requestDraftInitialization: (target, o) => {
        assert.equal(target, child)
        calls.push(['draft', o.prompt, o.whenDraftExists])
        return 'applied'
      },
    } },
  }
  const window = { __ModuleLoader__: { load(def) { mod = def } },
    confirm: msg => { window.message = msg; return true } }
  vm.runInNewContext(client, {
    window, setTimeout: noop, clearTimeout: noop, setInterval: noop, clearInterval: noop,
    document: { createElement: () => ({ dataset: {} }), head: { appendChild(el) { css = el.textContent } } },
  })
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
    Fragment: Symbol(), useState: v => [v, noop], useRef: v => ({ current: v }),
    useEffect: noop, useLayoutEffect: noop, useMemo: fn => fn(), useCallback: fn => fn,
    useSyncExternalStore: (_, get) => get(),
  }
  mod.factory(id => id === 'react' ? React : { createPortal: v => v }).apply(scope)
  const render = (id, opts = {}) => {
    const { component, opts: registration } = slots.get(id)
    return component({ ...registration.inject?.('parent'), useSession: select => select(state),
      useAccess: () => true, useProjection: () => undefined, ...opts })
  }
  const add = (type, data = {}) => entries.push({ type: 'event', event: { type, data, seq: entries.length } })
  const user = (id, text) => add('user/message', { id, source: { kind: 'user' }, content: [{ type: 'text', text }] })
  const click = id => render('agents-hub-rewind', { messageId: id }).props.onClick({ stopPropagation: noop })
  return { slots, render, state, add, user, click, calls, scope, window, css }
}

test('plugin settings have an exact package key and no duplicate global entry', () => {
  const { slots } = mount()
  assert.equal(slots.get('dsh-agents-hub').opts.name, 'plugins.bundle.config')
  assert.equal([...slots.values()].some(s => s.opts.name === 'settings.section'), false)
})

test('rewind opens a branch after the preceding reply, restores only draft text and never submits', async () => {
  const { add, user, click, calls, window } = mount()
  add('turn/start')
  user('u1', 'a')
  add('turn/end')
  add('turn/start')
  add('step/start')
  add('user/message', { id: 'u2', content: [{ type: 'text', text: 'edit this' }, { type: 'image' }] })
  add('assistant/message', { text: 'omitted' })
  await click('u2')
  assert.deepEqual(calls, [['fork', 'parent', 2], ['draft', 'edit this', 'keep'], ['open', 'child']])
  assert.match(window.message, /附件/)
})

test('first prompt returns to a blank draft, busy, refused and incomplete history cannot fork', async () => {
  const { user, click, calls, state, render, window } = mount()
  user('a', 'one')
  assert.equal(render('agents-hub-rewind', { messageId: 'a', useAccess: () => false }), null)
  state.running = true
  assert.ok(render('agents-hub-rewind', { messageId: 'a' }).props.disabled)
  await click('a')
  state.running = false
  state.hasMore = true
  await click('a')
  assert.deepEqual(calls.map(c => c[0]), ['load', 'error'])
  state.hasMore = false
  await click('a')
  assert.deepEqual(calls.at(-1), ['start', 'one'])
  window.confirm = () => false
  await click('a')
  assert.equal(calls.length, 3)
})

test('pending steering notice follows DSH inbox and ignores non-Hub conversations', () => {
  const { state, render } = mount()
  const view = provider => render('agents-hub-steering', { useProjection: () => ({ next: { provider } }) })
  assert.equal(view('cli-codex'), null)
  state.inbox.steering = [{}, {}]
  assert.match(view('cli-claude').children[0], /2 条插话已排队.*结束后续答/)
  assert.equal(view('lab'), null)
})

test('quota keeps the value separate from the mini bar and shows update status', async () => {
  const { render, css } = mount()
  const { type, props } = render('cli-agents-quota', { useProjection: () => ({ provider: 'cli-codex' }) })
  await props.quotaStore.load(false)
  await props.runtimeStatusStore.checkUpdates()
  const button = type(props).children[0]
  assert.equal(button.props['aria-label'], 'Prolite · 主窗口 90% · CLI 可更新至 v1.1.0 · 插件 → dsh-agents-hub → 设置')
  assert.equal(button.props['data-cli-update'], 'available')
  const [main, space] = button.children
  assert.equal(main.children[1].children[1].children[0], '90%')
  assert.equal(space.children[0].props.className, 'ca-mini-bar')
  assert.match(css, /@container ca-mini \(width < 26px\)/)
  assert.match(css, /\.ca-dock-pill-main\{[^}]+overflow:hidden;flex:0 0 auto/)
})


test('isolated quota component keeps the full percentage and bar apart at intermediate widths', async t => {
  const { detectBrowserExecutable } = await import('../browser-core.js')
  const exe = detectBrowserExecutable()
  if (!exe) return t.skip('No Chromium binary for the isolated component')
  const { chromium } = await import('playwright-core')
  const { render, css } = mount()
  const { type, props } = render('cli-agents-quota', { useProjection: () => ({ provider: 'cli-codex' }) })
  await props.quotaStore.load(false)
  const markup = node => {
    if (!node) return ''
    if (typeof node === 'string') return node
    if (typeof node.type === 'function') return '<i style="width:13px;height:13px"></i>'
    const width = node.props.style?.width || ''
    const tag = node.type
    return '<' + tag + ' class="' + node.props.className + '" style="width:' + width + '">' +
      node.children.map(markup).join('') + '</' + tag + '>'
  }
  const browser = await chromium.launch({ executablePath: exe.executable, headless: true })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 780, height: 340 }, deviceScaleFactor: 2 })
  await page.setContent('<style>body{font:13px Arial}#dock{display:flex;gap:12px}' + css +
    '</style><div id="dock">' + markup(type(props)) + '</div>')
  for (const width of [256, 212, 166, 145, 126, 106, 84]) {
    const box = await page.evaluate(px => {
      document.querySelector('#dock').style.width = px + 'px'
      const rect = selector => document.querySelector(selector).getBoundingClientRect()
      const value = rect('.ca-quota-value')
      const text = rect('.ca-dock-text')
      const bar = rect('.ca-mini-bar')
      return {
        fits: value.width > 0 && value.right <= text.right + .1 && value.right <= rect('#dock').right + .1,
        overlap: bar.width > 0 && bar.left < value.right,
        bar: bar.width,
      }
    }, width)
    assert.ok(box.fits && !box.overlap, JSON.stringify({ width, box }))
    if (width === 256) assert.equal(box.bar, 26)
    if (width === 106) assert.equal(box.bar, 0)
  }
})
