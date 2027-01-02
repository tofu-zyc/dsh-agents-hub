import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import vm from 'node:vm'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import './test-runtime.mjs'
import {
  normalizeResetTime,
  parseAgyUsage,
  parseCodexRateLimits,
  parseKimiUsages,
} from '../quota.js'
import {
  UsageLedger,
  createUsageProjection,
  estimateUsageUsd,
  resolveModelPricing,
} from '../usage.js'

const pluginDir = join(dirname(fileURLToPath(import.meta.url)), '..')

test('parseCodexRateLimits extracts plan, 5h/7d remaining percentages, and reset ISO times', () => {
  const card = parseCodexRateLimits({
    rateLimits: {
      limitId: 'codex',
      planType: 'plus',
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1798184027 },
      secondary: { usedPercent: 33, windowDurationMins: 10080, resetsAt: 1798340935 },
      credits: { hasCredits: true, unlimited: false, balance: '14.50' },
    },
  }, 1700000000000)

  assert.equal(card.runtime, 'codex')
  assert.equal(card.status, 'ok')
  assert.equal(card.plan, 'Plus')
  assert.equal(card.credits, '14.50')
  assert.equal(card.windows.length, 2)
  assert.equal(card.windows[0].shortLabel, '5h')
  assert.equal(card.windows[0].remainingPercent, 88)
  assert.equal(card.windows[0].usedPercent, 12)
  assert.ok(card.windows[0].resetsAt.startsWith('2026-'))
  assert.equal(card.windows[1].shortLabel, '7d')
  assert.equal(card.windows[1].remainingPercent, 67)
})

test('parseAgyUsage parses structured JSON groups and orders 5h before weekly', () => {
  const card = parseAgyUsage({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.9857, reset_time: '2026-12-31T07:58:04Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.9429, reset_time: '2026-12-25T07:18:33Z' },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.9713, reset_time: '2026-12-31T13:59:47Z' },
              { id: '3p-5h', window: '5h', remaining_fraction: 1 },
            ],
          },
        ],
      },
    },
  }, 1700000000000)

  assert.equal(card.runtime, 'agy')
  assert.equal(card.status, 'ok')
  assert.equal(card.windows.length, 4)
  assert.equal(card.windows[0].id, 'gemini-5h')
  assert.equal(card.windows[0].remainingPercent, 94)
  assert.equal(card.windows[1].id, 'gemini-weekly')
  assert.equal(card.windows[1].remainingPercent, 99)
  assert.equal(card.windows[2].id, '3p-5h')
  assert.equal(card.windows[2].remainingPercent, 100)
  assert.equal(card.windows[3].id, '3p-weekly')
  assert.equal(card.windows[3].remainingPercent, 97)
})

test('parseAgyUsage falls back cleanly to tab-separated text output', () => {
  const tsv = [
    'Gemini Models\tFive Hour Limit Remaining\t91%\t2026-12-25T07:18:33Z',
    'Claude and GPT models\tWeekly Limit Remaining\t80%\t2026-12-31T13:59:47Z',
  ].join('\n')
  const card = parseAgyUsage(tsv)
  assert.equal(card.status, 'ok')
  assert.equal(card.windows.length, 2)
  assert.equal(card.windows[0].remainingPercent, 91)
  assert.equal(card.windows[1].remainingPercent, 80)
})

test('parseKimiUsages parses both populated quota windows and empty {} gracefully', () => {
  const populated = parseKimiUsages({
    user: { membership: { level: 'LEVEL_PRO' } },
    limits: [
      { window: { duration: 300, timeUnit: 'TIME_UNIT_MINUTE' }, detail: { limit: 100, used: 25, remaining: 75, resetTime: '2026-12-25T10:00:00Z' } },
    ],
    usage: { limit: 1000, used: 100, remaining: 900 },
  })
  assert.equal(populated.status, 'ok')
  assert.equal(populated.plan, 'PRO')
  assert.equal(populated.windows.length, 2)
  assert.equal(populated.windows[0].shortLabel, '5h')
  assert.equal(populated.windows[0].remainingPercent, 75)
  assert.equal(populated.windows[1].remainingPercent, 90)

  const empty = parseKimiUsages({})
  assert.equal(empty.status, 'no-plan')
  assert.equal(empty.windows.length, 0)
  assert.ok(empty.note.length > 0)
})

test('normalizeResetTime handles unix seconds, ms, and ISO strings', () => {
  assert.ok(normalizeResetTime(1798184027).endsWith('Z'))
  assert.ok(normalizeResetTime(1798184027000).endsWith('Z'))
  assert.equal(normalizeResetTime('2026-12-31T07:58:04Z'), '2026-12-31T07:58:04.000Z')
  assert.equal(normalizeResetTime(''), null)
})

test('client.js registers UI slots and confirms CLI operations in settings', async () => {
  const src = readFileSync(join(pluginDir, 'client.js'), 'utf8')
  let loadedDef = null
  const styles = []
  const timers = []

  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) { loadedDef = def },
      },
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener() {},
      removeEventListener() {},
    },
    document: {
      visibilityState: 'visible',
      head: { appendChild(el) { styles.push(el) } },
      body: {},
      createElement(tag) {
        return { tag, dataset: {}, textContent: '', remove() { this.removed = true } }
      },
      addEventListener() {},
      removeEventListener() {},
    },
    setTimeout(fn) { const id = timers.length + 1; timers.push(id); return id },
    clearTimeout() {},
    setInterval() { return 99 },
    clearInterval() {},
    requestAnimationFrame(fn) { fn() },
    Date,
    Math,
    Array,
    Object,
    Set,
    String,
    Number,
    Boolean,
    Promise,
    Error,
  }

  vm.runInNewContext(src, sandbox, { filename: 'client.js' })
  assert.equal(loadedDef.id, 'dsh-agents-hub')

  const ReactMock = {
    createElement: (...args) => ({ args }),
    Fragment: Symbol('Fragment'),
    useState: (v) => [v, () => {}],
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useEffect() {},
    useLayoutEffect() {},
    useRef: (v) => ({ current: v }),
    useSyncExternalStore: (_sub, get) => get(),
  }

  const plugin = loadedDef.factory((mod) => {
    if (mod === 'react') return ReactMock
    if (mod === 'react-dom') return { createPortal: (node) => node }
    throw new Error(`unexpected require: ${mod}`)
  })

  assert.deepEqual([...plugin.inject], ['slots', 'sessions', 'connection'])

  const registered = []
  const disposers = []
  const mockCtx = {
    slots: {
      inject(_name, fn) { return fn() },
      register(opts, comp) {
        registered.push({ opts, comp })
        return () => {}
      },
    },
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} },
      subagentAddress: () => undefined,
    },
    modelDirectories: {
      directoryFor: () => ({
        store: { getSnapshot: () => ({ status: 'ready', groups: [], current: null, pending: null, error: null }), subscribe: () => () => {} },
        load: async () => {},
        select: async () => ({ ok: true }),
      }),
    },
    connection: { rpc: { call: async () => ({ ok: true, value: { runtimes: [] } }) } },
    effect(fn) { disposers.push(fn()) },
    on() { return () => {} },
    inject(_deps, fn) { fn(mockCtx) },
  }

  plugin.apply(mockCtx)

  assert.equal(styles.length, 1)
  assert.equal(styles[0].dataset.plugin, 'dsh-agents-hub')

  const names = registered.map(r => r.opts.name)
  assert.deepEqual(names, [
    'conversation.hero.agentPreset',
    'conversation.input.model',
    'conversation.input.permission',
    'conversation.session.header.actions',
    'conversation.input.left',
    'conversation.hero.options',
    'conversation.composer.dock',
    'conversation.composer.dock',
    'plugins.bundle.config',
    'sidebar.session.row.leading',
    'conversation.session.panel.activity.item.status',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    // Codex multi-file, image and collaboration rows
    ...Array(3).fill('tool.call.toolview'),
    // 10 built-in AI Browser tool cards (`browser_*`)
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    // 10 added browser tools (wait/hover/select/check/drag/navigate/dialog/upload/download/task)
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
    'tool.call.toolview',
  ])
  assert.equal(registered[0].opts.priority, -10)
  assert.equal(registered[1].opts.priority, -10)
  assert.equal(registered[2].opts.priority, -10)
  assert.equal(registered[3].opts.id, 'agent-preset')
  assert.equal(registered[3].opts.priority, -10)
  assert.equal(registered[4].opts.id, 'agent-preset')
  assert.equal(registered[4].opts.priority, -10)
  assert.equal(registered[4].comp(), null)
  assert.equal(registered[5].opts.id, 'cli-agents-quota-hero')
  assert.equal(registered[6].opts.id, 'cli-agents-quota')
  assert.equal(registered[7].opts.id, 'cli-agents-cost')
  assert.equal(registered[8].opts.key, 'dsh-agents-hub')
  assert.equal(registered[9].opts.id, 'cli-agents-row-icon')

  // Verify hero OrcaAgentSwitcher handles sessionId=undefined (directory=null) with stable getSnapshot
  const heroEntry = registered[0]
  const injectedNull = heroEntry.opts.inject(undefined)
  assert.equal(injectedNull.directory, null)
  let capturedGetSnapshot = null
  const prevUSES = ReactMock.useSyncExternalStore
  ReactMock.useSyncExternalStore = (_sub, get) => {
    if (!capturedGetSnapshot) capturedGetSnapshot = get
    return get()
  }
  try {
    const wrapper = heroEntry.comp({ ...injectedNull, sessionId: undefined, useProjection: () => undefined })
    const rendered = wrapper.args[0](wrapper.args[1])
    assert.ok(rendered)
    assert.equal(typeof capturedGetSnapshot, 'function')
    assert.equal(Object.is(capturedGetSnapshot(), capturedGetSnapshot()), true)
  } finally {
    ReactMock.useSyncExternalStore = prevUSES
  }

  // Render the real settings component with the same mock stores as the other slots.
  const settings = registered[8].comp()
  const props = settings.args[1]
  const snapshot = { packages: {
    codex: { key: 'brew', actions: ['install'], name: 'codex', source: 'brew', kind: 'cask',
      commands: { install: 'brew install --cask codex' },
      alternatives: [{ key: 'npm', actions: ['install'], name: '@openai/codex', source: 'npm' }] },
    pi: { key: 'custom', actions: [], source: 'external', name: 'pnpm' },
    doubao: { key: 'v1', actions: ['update', 'uninstall'], name: '@bytedance/doubao-cli', source: 'npm', updateLabel: 'doubao update' },
    qoder: { key: 'v2', actions: ['install'], name: 'Qoder CN', source: 'native' },
  } }
  const requests = []
  props.runtimeStatusStore.packages = async args => {
    if (!args) return snapshot
    requests.push(args)
    return { key: 'op', running: args.runtime !== 'codex', id: args.runtime, action: args.action }
  }
  const values = []
  let index
  ReactMock.useState = initial => {
    const slot = index++
    if (!(slot in values)) values[slot] = initial
    return [values[slot], value => { values[slot] = typeof value === 'function' ? value(values[slot]) : value }]
  }
  const buttons = () => {
    index = 0
    const nodes = []
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit)
      if (!node?.args) return
      if (['button', 'select', 'code'].includes(node.args[0])) nodes.push(node.args)
      node.args.slice(2).forEach(visit)
    }
    visit(settings.args[0](props))
    return nodes
  }
  const effects = []
  ReactMock.useEffect = fn => effects.push(fn)
  buttons()
  effects[0]()
  await new Promise(resolve => setImmediate(resolve))
  const find = label => buttons().find(([, opts, child]) => opts?.['aria-label'] === label || child === label)
  assert.ok(find('安装 Qoder'))
  assert.ok(find('卸载 豆包'))
  assert.equal(find('卸载 Pi'), undefined)
  assert.equal(find('安装 Pi'), undefined)
  assert.equal(find('Codex 安装来源')[1].value, 'brew')
  find('安装 Codex')[1].onClick()
  assert.ok(find('brew install --cask codex'))
  find('Codex 安装来源')[1].onChange({ target: { value: 'npm' } })
  assert.equal(find('确认安装'), undefined)
  find('安装 Codex')[1].onClick()
  assert.ok(find('npm install -g @openai/codex@latest'))
  await find('确认安装')[1].onClick()
  assert.deepEqual({ ...requests.pop() }, { runtime: 'codex', action: 'install', key: 'npm' })
  find('更新 豆包')[1].onClick()
  assert.equal(requests.length, 0)
  find('取消')[1].onClick()
  assert.equal(find('确认更新'), undefined)
  find('更新 豆包')[1].onClick()
  await find('确认更新')[1].onClick()
  assert.deepEqual({ ...requests[0] }, { runtime: 'doubao', action: 'update', key: 'v1' })
  assert.equal(find('安装 Qoder')[1].disabled, true)

  // Cleanup effects must run cleanly
  for (const d of disposers) if (typeof d === 'function') d()
  assert.equal(styles[0].removed, true)
})

test('resolveModelPricing & estimateUsageUsd compute API-equivalent USD accurately', () => {
  const codexPrice = resolveModelPricing('cli-codex', 'gpt-6.3-astra')
  assert.equal(codexPrice.inputPerM, 2.5)
  assert.equal(codexPrice.outputPerM, 10)
  const est = estimateUsageUsd({ inputTokens: 100_000, cacheReadTokens: 400_000, outputTokens: 20_000 }, codexPrice)
  assert.equal(est.priced, true)
  // 0.25 + 0.10 + 0.20 = 0.55 USD
  assert.equal(est.usd, 0.55)

  const unknown = resolveModelPricing('lab2', 'custom-local-model')
  assert.equal(unknown, null)
  const unpriced = estimateUsageUsd({ inputTokens: 1000, outputTokens: 500 }, unknown)
  assert.equal(unpriced.priced, false)
  assert.equal(unpriced.usd, 0)

  // DeepSeek aligned 1:1 with billing-core.js USD list prices
  assert.deepEqual(resolveModelPricing('cli-doubao', 'person-deepseek-v4-1-flash-261017'), {
    inputPerM: 0.15, cacheReadPerM: 0.003, cacheWritePerM: 0, outputPerM: 0.6,
  })
  assert.deepEqual(resolveModelPricing('cli-zcode', 'deepseek/deepseek-v4-pro'), {
    inputPerM: 0.66, cacheReadPerM: 0.022, cacheWritePerM: 0, outputPerM: 1.98,
  })

  assert.equal(resolveModelPricing('cli-codex', 'dsh:lab/vendor%2Fm',
    [{ model: 'lab/vendor/m', inputPerM: 7 }]).inputPerM, 7)
  assert.equal(resolveModelPricing('cli-codex', 'dsh:lab/default'), null)

  // WorkBuddy free vs paid hy4.1-flash
  assert.equal(resolveModelPricing('cli-workbuddy', 'hy4.1-flash').inputPerM, 0)
  assert.ok(resolveModelPricing('cli-workbuddy', 'hy4.1-flash-paid').inputPerM > 0)

  // Opaque Doubao numeric alias remains unpriced
  assert.equal(resolveModelPricing('cli-doubao', '9'), null)

  // UsageLedger propagates priced accurately
  const dir = mkdtempSync(join(tmpdir(), 'dsh-usage-priced-'))
  try {
    const ledger = new UsageLedger(join(dir, 'u.json'))
    ledger.recordSessionEvent('s1', {
      type: 'assistant/message',
      seq: 1,
      message: { source: { provider: 'cli-doubao', model: '9' } },
      usage: { inputTokens: 1000, outputTokens: 200 },
    })
    assert.equal(ledger.snapshot().totals.priced, false)
    assert.equal(ledger.snapshot().agents[0].priced, false)
    ledger.recordSessionEvent('s1', {
      type: 'assistant/message',
      seq: 2,
      message: { source: { provider: 'cli-codex', model: 'gpt-6.3-astra' } },
      usage: { inputTokens: 1000, outputTokens: 200 },
    })
    assert.equal(ledger.snapshot().totals.priced, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('stale ledger instances merge token and credit deltas and do not resurrect a reset', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-usage-'))
  try {
    const path = join(dir, 'usage.json')
    const a = new UsageLedger(path)
    const b = new UsageLedger(path)
    const source = { provider: 'cli-minimax', model: 'test' }
    for (const [ledger, inputTokens] of [[a, 10], [b, 20]]) {
      ledger.recordSessionEvent(null, { type: 'assistant/message', message: { source }, usage: { inputTokens } })
      ledger.recordCreditsEvent(null, { type: 'plugin:cli-agents/credits', data: { ...source, creditsUsed: 0.5 } })
      if (ledger === b) {
        mkdirSync(path + '.lock')
        ledger.flush()
        assert.equal(new UsageLedger(path).snapshot().totals.inputTokens, 10)
        rmdirSync(path + '.lock')
      }
      ledger.flush()
    }
    a.flush()
    const snap = new UsageLedger(path).snapshot()
    for (const bucket of [snap.totals, snap.today, snap.agents[0], snap.routes[0]]) {
      assert.equal(bucket.inputTokens, 30)
      assert.equal(bucket.requests, 2)
      assert.equal(bucket.creditsUsed, 1)
    }
    a.reset()
    b.flush()
    assert.equal(new UsageLedger(path).snapshot().totals.inputTokens, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('createUsageProjection and UsageLedger track per-session and persistent cross-session usage with dedupe', () => {
  const proj = createUsageProjection()
  let state = proj.init()
  const ev = {
    type: 'assistant/message',
    seq: 12,
    time: Date.now(),
    data: {
      message: { source: { provider: 'cli-agy', model: 'gemini-4-neon' } },
      usage: { inputTokens: 10_000, cacheReadTokens: 20_000, outputTokens: 1_000 },
    },
  }
  state = proj.apply(state, ev)
  const view = proj.wire.view(state)
  assert.equal(proj.wire.viewSchema.safeParse(view).success, true)
  assert.equal(view.totals.totalTokens, 31_000)
  assert.equal(view.agents.length, 1)
  assert.equal(view.agents[0].agent, 'agy')
  assert.ok(view.totals.estimatedUsd > 0)

  const dir = mkdtempSync(join(tmpdir(), 'dsh-usage-'))
  try {
    const file = join(dir, 'usage.json')
    const ledger = new UsageLedger(file)
    assert.equal(ledger.recordSessionEvent('sess-1', ev), true)
    // Duplicate seq is ignored
    assert.equal(ledger.recordSessionEvent('sess-1', ev), false)
    ledger.flush()

    const reloaded = new UsageLedger(file)
    const snap = reloaded.snapshot()
    assert.equal(snap.totals.totalTokens, 31_000)
    assert.equal(snap.agents[0].agent, 'agy')
    assert.equal(snap.today.totalTokens, 31_000)

    const cleared = reloaded.reset()
    assert.equal(cleared.totals.totalTokens, 0)
    assert.equal(cleared.agents.length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CliVirtualLlmAdapter.resolveModel always includes context.contextWindow', async () => {
  const { CliVirtualLlmAdapter } = await import('../index.js')
  const codexAdapter = new CliVirtualLlmAdapter('codex', () => ({ command: 'codex', models: [] }))
  codexAdapter.discoveredById.set('gpt-6.3-astra', { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', contextWindow: 272_000, efforts: [] })
  const codexInfo = await codexAdapter.resolveModel('cli-codex', 'gpt-6.3-astra')
  assert.equal(codexInfo.context?.contextWindow, 272_000)

  const codexDefault = await codexAdapter.resolveModel('cli-codex', 'default')
  assert.ok(Number.isInteger(codexDefault.context?.contextWindow) && codexDefault.context.contextWindow > 0)

  const doubaoAdapter = new CliVirtualLlmAdapter('doubao', () => ({ command: 'doubao', models: [] }))
  const doubaoDefault = await doubaoAdapter.resolveModel('cli-doubao', 'default')
  assert.ok(Number.isInteger(doubaoDefault.context?.contextWindow) && doubaoDefault.context.contextWindow > 0)
})

test('dsh-agents-hub keeps global outermost agent/pre-step after same-id agent disposal', async () => {
  const { apply } = await import('../index.js')
  const listeners = new Map()
  const effects = []
  const register = (event, fn, opts = {}) => {
    const arr = listeners.get(event) ?? []
    const entry = { fn, opts }
    if (opts.prepend) arr.unshift(entry)
    else arr.push(entry)
    listeners.set(event, arr)
    return () => {
      const idx = arr.indexOf(entry)
      if (idx >= 0) arr.splice(idx, 1)
    }
  }
  const fakeCtx = {
    root: { provide() {} },
    provide() {},
    on: register,
    effect(fn) { effects.push(fn()) },
    inject() {},
    get() { return undefined },
    logger: { warn() {}, info() {}, debug() {} },
    sessionProjections: { register: async () => ({ stateOf: () => ({ sessions: {}, activeRuntime: null }) }) },
    llm: { registerAdapter: () => () => {} },
    agents: { values: () => [], get: () => undefined },
  }
  fakeCtx.root.reflect = { provide() {}, get() { return undefined } }
  fakeCtx.reflect = fakeCtx.root.reflect
  // Cordis 4.3 registers services through Context.services instead of reflect.
  fakeCtx[Symbol.for('cordis.services')] = fakeCtx.reflect
  await apply(fakeCtx, { codex: { enabled: false }, doubao: { enabled: false } })

  // Simulate preset child mounting a prepended pre-step hook right before agent/created
  const presetOrder = []
  const presetHook = async (_ev, next) => { presetOrder.push('preset'); return next() }
  register('agent/pre-step', presetHook, { prepend: true })
  const agent1 = { id: 'same-session', session: { header: {}, archived: false } }
  const agent2 = { id: 'same-session', session: { header: {}, archived: false } }
  for (const l of [...(listeners.get('agent/created') ?? [])]) l.fn({ agent: agent2 })
  for (const l of [...(listeners.get('agent/disposed') ?? [])]) l.fn({ agent: agent1 })

  const preStepListeners = listeners.get('agent/pre-step') ?? []
  assert.ok(preStepListeners.length >= 2)
  assert.equal(preStepListeners[0].opts.global, true)
  assert.notEqual(preStepListeners[0].fn, presetHook)

  // Verify the outermost pre-step is our handler (intercepts before presetHook)
  const decision = await preStepListeners[0].fn(
    { agent: agent2, messages: [], turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'cli-codex', model: 'gpt-6.3-astra' } },
    () => { presetOrder.push('inner'); return { kind: 'enter', messages: [] } },
  ).catch((err) => err)
  // Either intercepted (because runtime disabled throws UNSUPPORTED_OPTION before presetHook runs)
  assert.ok(decision instanceof Error)
  assert.equal(presetOrder.length, 0)

  for (const cleanup of effects) {
    if (typeof cleanup === 'function') cleanup()
  }
})

test('client.js resolves remote:account and remote:agentPresets colon keys first with dot fallback', async () => {
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const ReactMock = {
    createElement: (...args) => ({ args }),
    Fragment: Symbol('Fragment'),
    useState: (v) => [v, () => {}],
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useEffect() {},
    useLayoutEffect() {},
    useRef: (v) => ({ current: v }),
    useSyncExternalStore: (_sub, get) => get(),
  }

  for (const mode of ['colon-only', 'dot-only']) {
    let loadedDef = null
    const sandbox = {
      window: { __ModuleLoader__: { load(def) { loadedDef = def } } },
      document: {
        visibilityState: 'hidden',
        head: { appendChild() {} },
        body: {},
        createElement: (tag) => ({ tag, dataset: {}, textContent: '', remove() {} }),
        addEventListener() {},
        removeEventListener() {},
      },
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 2,
      clearInterval() {},
      requestAnimationFrame(fn) { fn() },
      Date, Math, Array, Object, Set, String, Number, Boolean, Promise, Error,
    }
    vm.runInNewContext(src, sandbox, { filename: 'client.js' })
    const plugin = loadedDef.factory((mod) => {
      if (mod === 'react') return ReactMock
      if (mod === 'react-dom') return { createPortal: (node) => node }
      throw new Error(`unexpected require: ${mod}`)
    })

    const calls = { balance: 0, presetList: 0, presetSelect: [] }
    const sep = mode === 'colon-only' ? ':' : '.'
    const services = {
      [`remote${sep}account`]: {
        getBalance: async () => {
          calls.balance += 1
          return { ok: true, value: { wallets: [{ currency: 'CNY', available: '12.34' }] } }
        },
      },
      [`remote${sep}agentPresets`]: {
        list: async () => {
          calls.presetList += 1
          return { ok: true, value: { presets: [{ id: 'standard', isDefault: true }, { id: 'chat' }] } }
        },
        select: async (sessionId, presetId) => {
          calls.presetSelect.push([sessionId, presetId])
          return { ok: true }
        },
      },
    }

    const registered = []
    const disposers = []
    const mockCtx = {
      get: (key) => services[key],
      slots: {
        inject(_name, fn) { return fn() },
        register(opts, comp) {
          registered.push({ opts, comp })
          return () => {}
        },
      },
      sessions: {
        list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} },
        subagentAddress: () => undefined,
      },
      modelDirectories: {
        directoryFor: () => ({
          store: { getSnapshot: () => ({ status: 'ready', groups: [], current: null, pending: null, error: null }), subscribe: () => () => {} },
          load: async () => {},
          select: async () => ({ ok: true }),
        }),
      },
      connection: { rpc: { call: async () => ({ ok: true, value: {} }) } },
      effect(fn) { disposers.push(fn()) },
      on() { return () => {} },
      inject(_deps, fn) { fn(mockCtx) },
    }

    plugin.apply(mockCtx)
    const heroInjected = registered[0].opts.inject('s1')
    await heroInjected.balanceStore.load(true)
    await heroInjected.presetStore.load()
    const selectRes = await heroInjected.presetStore.selectPreset('s1', 'chat')

    assert.equal(calls.balance, 1, `${mode}: balanceStore should resolve remote${sep}account`)
    assert.equal(calls.presetList, 1, `${mode}: presetStore.load should resolve remote${sep}agentPresets`)
    assert.deepEqual(calls.presetSelect, [['s1', 'chat']], `${mode}: presetStore.selectPreset should resolve remote${sep}agentPresets`)
    assert.deepEqual(selectRes, { ok: true })
    assert.equal(heroInjected.presetStore.getSnapshot().defaultId, 'standard')

    for (const d of disposers) if (typeof d === 'function') d()
  }
})

test('AgentScopedModelPicker renders conversation.input.model.teamIcon when agentTeam is enabled', () => {
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const ReactMock = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    Fragment: Symbol('Fragment'),
    useState: (v) => [v, () => {}],
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useEffect() {},
    useLayoutEffect() {},
    useRef: (v) => ({ current: v }),
    useSyncExternalStore: (_sub, get) => get(),
  }

  let loadedDef = null
  const sandbox = {
    window: {
      __ModuleLoader__: { load(def) { loadedDef = def } },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
      removeEventListener() {},
      localStorage: { getItem: () => null, setItem() {} },
    },
    navigator: { userAgent: '', maxTouchPoints: 0 },
    document: {
      visibilityState: 'hidden',
      head: { appendChild() {} },
      body: {},
      createElement: (tag) => ({ tag, dataset: {}, textContent: '', remove() {} }),
      addEventListener() {},
      removeEventListener() {},
    },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 2,
    clearInterval() {},
    requestAnimationFrame(fn) { fn() },
    Date, Math, Array, Object, Set, String, Number, Boolean, Promise, Error,
  }
  vm.runInNewContext(src, sandbox, { filename: 'client.js' })
  const plugin = loadedDef.factory((mod) => {
    if (mod === 'react') return ReactMock
    if (mod === 'react-dom') return { createPortal: (node) => node }
    throw new Error(`unexpected require: ${mod}`)
  })

  const TeamIconStub = ({ size }) => ({ kind: 'team-icon-svg', size })
  let teamIconEntries = [{ component: TeamIconStub }]
  const registered = []
  const disposers = []
  let dirSnapshot = {
    status: 'ready',
    groups: [{
      id: 'lab',
      name: 'Lab',
      models: [{
        id: 'deepseek-v4.1-flash',
        name: 'DeepSeek-V4.1-Flash',
        reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' },
      }],
    }],
    current: { provider: 'lab', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' },
    pending: null,
    error: null,
  }

  const slotsMock = {
    inject(_name, fn) { return fn() },
    register(opts, comp) {
      registered.push({ opts, comp })
      return () => {}
    },
    subscribe: () => () => {},
    entries: (key) => (key === 'conversation.input.model.teamIcon' ? teamIconEntries : []),
    entriesOfSlot: (key) => (key === 'conversation.input.model.teamIcon' ? teamIconEntries : []),
  }

  const mockCtx = {
    get: () => undefined,
    slots: slotsMock,
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} },
      subagentAddress: () => undefined,
    },
    modelDirectories: {
      directoryFor: () => ({
        store: { getSnapshot: () => dirSnapshot, subscribe: () => () => {} },
        load: async () => {},
        select: async () => ({ ok: true }),
      }),
    },
    connection: { rpc: { call: async () => ({ ok: true, value: {} }) } },
    effect(fn) { disposers.push(fn()) },
    on() { return () => {} },
    inject(_deps, fn) { fn(mockCtx) },
  }

  plugin.apply(mockCtx)
  const modelEntry = registered.find(r => r.opts.name === 'conversation.input.model')
  assert.ok(modelEntry, 'conversation.input.model should be registered')
  assert.equal(modelEntry.opts.children, undefined, 'shadowing entry must not redeclare children owned by ui-model-selection')

  const injected = modelEntry.opts.inject('s1')
  assert.equal(injected.slots, slotsMock)

  const collectNodes = (node, out = []) => {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, out)
      return out
    }
    out.push(node)
    if (Array.isArray(node.children)) collectNodes(node.children, out)
    return out
  }

  // 1. Team enabled + slot contributor present -> renders team icon (size 14), blue accent class, and "· Team" tooltip
  const treeTeamOn = modelEntry.comp({
    ...injected,
    locked: false,
    useProjection: (key) => (key === 'agentTeam' ? { enabled: true } : null),
  })
  const nodesOn = collectNodes(treeTeamOn)
  const btnOn = nodesOn.find(n => n.type === 'button' && String(n.props.className || '').includes('ca-trigger'))
  assert.ok(btnOn, 'trigger button should render')
  assert.match(btnOn.props.className, /\bca-trigger-team\b/)
  assert.match(btnOn.props.title, / · Team$/)
  const iconWrap = nodesOn.find(n => n.props?.className === 'ca-trigger-team-icon')
  assert.ok(iconWrap, 'ca-trigger-team-icon span should render when team is enabled and slot has contributor')
  const renderedIcon = iconWrap.children.find(c => c && c.type === TeamIconStub)
  assert.equal(renderedIcon?.props?.size, 14)

  // 2. Team enabled + no contributor -> omits team icon span cleanly
  teamIconEntries = []
  const treeNoContrib = modelEntry.comp({
    ...injected,
    locked: false,
    useProjection: (key) => (key === 'agentTeam' ? { enabled: true } : null),
  })
  const nodesNoContrib = collectNodes(treeNoContrib)
  assert.equal(nodesNoContrib.find(n => n.props?.className === 'ca-trigger-team-icon'), undefined)
  const btnNoContrib = nodesNoContrib.find(n => n.type === 'button' && String(n.props.className || '').includes('ca-trigger'))
  assert.match(btnNoContrib.props.className, /\bca-trigger-team\b/)

  // 3. Team disabled -> no team class, no icon, no "· Team" suffix
  teamIconEntries = [{ component: TeamIconStub }]
  const treeTeamOff = modelEntry.comp({
    ...injected,
    locked: false,
    useProjection: (key) => (key === 'agentTeam' ? { enabled: false } : null),
  })
  const nodesOff = collectNodes(treeTeamOff)
  const btnOff = nodesOff.find(n => n.type === 'button' && String(n.props.className || '').includes('ca-trigger'))
  assert.doesNotMatch(btnOff.props.className, /\bca-trigger-team\b/)
  assert.doesNotMatch(btnOff.props.title, / · Team$/)
  assert.equal(nodesOff.find(n => n.props?.className === 'ca-trigger-team-icon'), undefined)

  // 4. Waiting (catalog loading with no resolved model) -> defers Team display
  dirSnapshot = { status: 'loading', groups: [], current: null, pending: null, error: null }
  const treeLoading = modelEntry.comp({
    ...injected,
    locked: false,
    useProjection: (key) => (key === 'agentTeam' ? { enabled: true } : null),
  })
  const nodesLoading = collectNodes(treeLoading)
  const btnLoading = nodesLoading.find(n => n.type === 'button' && String(n.props.className || '').includes('ca-trigger'))
  assert.doesNotMatch(btnLoading.props.className, /\bca-trigger-team\b/)
  assert.equal(nodesLoading.find(n => n.props?.className === 'ca-trigger-team-icon'), undefined)

  // Blank sessions have no projection. The directory already has the default.
  const hero = registered.find(r => r.opts.id === 'cli-agents-quota-hero')
  const dock = registered.find(r => r.opts.id === 'cli-agents-quota')
  for (const slot of [hero, dock]) {
    const wrapper = slot.comp({ ...slot.opts.inject('s1'), useProjection: () => undefined })
    const render = provider => {
      dirSnapshot = { ...dirSnapshot, status: 'ready', current: { provider, model: 'm' } }
      return collectNodes(wrapper.type(wrapper.props)).find(n => n.props?.className === 'ca-dock-text').children[0]
    }
    assert.match(render('cli-codex'), /Codex/)
    assert.match(render('cli-agy'), /Antigravity/)
    assert.equal(render('lab'), 'DSH 余额')
    dirSnapshot = { ...dirSnapshot, current: { provider: 'cli-codex', model: 'dsh:lab/model' } }
    const pill = collectNodes(wrapper.type(wrapper.props))
    assert.equal(pill.find(n => n.props?.className === 'ca-dock-text').children[0], 'DSH · lab')
    assert.equal(pill.some(n => n.props?.title?.includes('订阅额度')), false)
  }

  for (const d of disposers) if (typeof d === 'function') d()
})

test('AgentScopedModelPicker keeps list subscriptions primitive and skips closed popover children', () => {
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let openState = false
  let falseStateCalls = 0
  const storeValues = []
  const ReactMock = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    Fragment: Symbol('Fragment'),
    useState: (v) => {
      if (v !== false) return [v, () => {}]
      falseStateCalls += 1
      return [falseStateCalls === 1 ? openState : false, () => {}]
    },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useEffect() {},
    useLayoutEffect() {},
    useRef: (v) => ({ current: v }),
    useSyncExternalStore: (_sub, get) => {
      const value = get()
      storeValues.push(value)
      return value
    },
  }

  let loadedDef = null
  const sandbox = {
    window: {
      __ModuleLoader__: { load(def) { loadedDef = def } },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
      removeEventListener() {},
      localStorage: { getItem: () => null, setItem() {} },
    },
    navigator: { userAgent: '', maxTouchPoints: 0 },
    document: {
      visibilityState: 'hidden',
      head: { appendChild() {} },
      body: {},
      createElement: (tag) => ({ tag, dataset: {}, textContent: '', remove() {} }),
      addEventListener() {},
      removeEventListener() {},
    },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 2,
    clearInterval() {},
    requestAnimationFrame(fn) { fn() },
    Date, Math, Array, Object, Set, String, Number, Boolean, Promise, Error,
  }
  vm.runInNewContext(src, sandbox, { filename: 'client.js' })
  const plugin = loadedDef.factory((mod) => {
    if (mod === 'react') return ReactMock
    if (mod === 'react-dom') return { createPortal: (node) => node }
    throw new Error(`unexpected require: ${mod}`)
  })

  let listTicks = 0
  let listedOrigin = null
  const sessionsList = {
    subscribe: () => () => {},
    getSnapshot: () => ({
      listTick: ++listTicks,
      byId: listedOrigin ? { s1: { origin: listedOrigin } } : {},
      projectionsBySession: {},
    }),
  }
  let descriptionReads = 0
  const currentModel = {
    id: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash',
    reasoning: { efforts: [{ id: 'high', name: 'High' }], defaultEffort: 'high' },
  }
  const otherModel = {
    id: 'deepseek-v4.1-pro', name: 'DeepSeek-V4.1-Pro',
    get description() { descriptionReads += 1; return 'Another model' },
  }
  const dirSnapshot = {
    status: 'ready',
    groups: [{ id: 'lab', name: 'Lab', models: [currentModel, otherModel] }],
    current: { provider: 'lab', model: currentModel.id, reasoningEffort: 'high' },
    pending: null,
    error: null,
  }
  const registered = []
  const disposers = []
  const slotsMock = {
    inject(_name, fn) { return fn() },
    register(opts, comp) { registered.push({ opts, comp }); return () => {} },
    subscribe: () => () => {},
    entries: () => [],
    entriesOfSlot: () => [],
  }
  const mockCtx = {
    get: () => undefined,
    slots: slotsMock,
    sessions: {
      list: sessionsList,
      subagentAddress: () => undefined,
    },
    modelDirectories: {
      directoryFor: () => ({
        store: { getSnapshot: () => dirSnapshot, subscribe: () => () => {} },
        load: async () => {},
        select: async () => ({ ok: true }),
      }),
    },
    connection: { rpc: { call: async () => ({ ok: true, value: {} }) } },
    effect(fn) { disposers.push(fn()) },
    on() { return () => {} },
    inject(_deps, fn) { fn(mockCtx) },
  }

  plugin.apply(mockCtx)
  const modelEntry = registered.find(r => r.opts.name === 'conversation.input.model')
  assert.ok(modelEntry, 'conversation.input.model should be registered')
  const injected = modelEntry.opts.inject('s1')
  const renderPicker = () => {
    falseStateCalls = 0
    storeValues.length = 0
    return modelEntry.comp({
      ...injected,
      locked: false,
      useProjection: () => null,
      useMediaQuery: () => false,
      useMobile: () => false,
    })
  }
  const storeBooleans = () => storeValues.filter((value) => typeof value === 'boolean')
  const collectNodes = (node, out = []) => {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, out)
      return out
    }
    out.push(node)
    if (Array.isArray(node.children)) collectNodes(node.children, out)
    return out
  }

  listedOrigin = null
  const closedTree = renderPicker()
  assert.deepEqual(storeBooleans(), [false, false], 'model picker should only expose primitive booleans to React')
  assert.equal(storeValues.some((value) => value && typeof value === 'object' && 'projectionsBySession' in value), false)
  assert.equal(descriptionReads, 0, 'closed popover must not build model rows')
  assert.equal(collectNodes(closedTree).some((node) => node.props?.className === 'ca-picker-panel'), false)

  listedOrigin = 'subagent'
  renderPicker()
  assert.deepEqual(storeBooleans(), [false, true])

  listedOrigin = null
  const beforeTicks = listTicks
  renderPicker()
  const firstFlag = storeBooleans()[1]
  renderPicker()
  const secondFlag = storeBooleans()[1]
  assert.equal(listTicks, beforeTicks + 2, 'snapshot is rebuilt for unrelated list updates')
  assert.equal(firstFlag, false)
  assert.equal(Object.is(firstFlag, secondFlag), true, 'unrelated snapshot rebuilds must not change the selected value')

  openState = true
  const openTree = renderPicker()
  assert.ok(descriptionReads > 0, 'open popover should build model rows')
  assert.ok(collectNodes(openTree).some((node) => node.props?.className === 'ca-picker-panel'))

  for (const runtime of ['claude', 'agy', 'minimax']) {
    let reads = 0
    const prefix = runtime === 'claude' ? 'dsh:lab/' : ''
    const models = [{ id: prefix + 'current', name: 'Current' }, ...Array.from({ length: 400 }, (_, i) => ({
      name: 'Model ' + i,
      get id() { reads++; return prefix + 'other-' + i },
    }))]
    dirSnapshot.groups = [{ id: 'cli-' + runtime, name: runtime, models }]
    dirSnapshot.current = { provider: 'cli-' + runtime, model: models[0].id }
    openState = false
    assert.ok(collectNodes(renderPicker()).some(n => n.props?.className === 'ca-trigger-model' && n.children.includes('Current')))
    assert.equal(reads, 0, runtime + ' should not enumerate unselected models for a closed menu')
    openState = true
    assert.equal(collectNodes(renderPicker()).filter(n => n.props?.role === 'option').length, 401)
  }

  for (const d of disposers) if (typeof d === 'function') d()
})

test('AgentScopedModelPicker exposes Agent Teams switch in popover with native confirmation and fallback', async () => {
  const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const ReactMock = {
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    Fragment: Symbol('Fragment'),
    useState: (v) => [v === false ? true : v, () => {}],
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useEffect() {},
    useLayoutEffect() {},
    useRef: (v) => ({ current: v }),
    useSyncExternalStore: (_sub, get) => get(),
  }

  let loadedDef = null
  const sandbox = {
    window: {
      __ModuleLoader__: { load(def) { loadedDef = def } },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
      removeEventListener() {},
      localStorage: { getItem: () => null, setItem() {} },
    },
    navigator: { userAgent: '', maxTouchPoints: 0 },
    document: {
      visibilityState: 'hidden',
      head: { appendChild() {} },
      body: {},
      createElement: (tag) => ({ tag, dataset: {}, textContent: '', remove() {} }),
      addEventListener() {},
      removeEventListener() {},
    },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 2,
    clearInterval() {},
    requestAnimationFrame(fn) { fn() },
    Date, Math, Array, Object, Set, String, Number, Boolean, Promise, Error,
  }
  vm.runInNewContext(src, sandbox, { filename: 'client.js' })
  const plugin = loadedDef.factory((mod) => {
    if (mod === 'react') return ReactMock
    if (mod === 'react-dom') return { createPortal: (node) => node }
    throw new Error(`unexpected require: ${mod}`)
  })

  const selectCalls = []
  let confirmCalls = 0
  let paneEntries = [{
    options: { key: 'agent-team' },
    inject: (sid) => ({
      selectTeamMode: async (enabled) => { selectCalls.push([sid, enabled]); return null },
      requestDisableConfirmation: () => { confirmCalls += 1 },
    }),
  }]
  const remoteFallbackCalls = []
  const registered = []
  const disposers = []
  let sessionListSnap = { byId: { s1: { origin: 'user' }, sub1: { origin: 'subagent' } } }

  const slotsMock = {
    inject(_name, fn) { return fn() },
    register(opts, comp) { registered.push({ opts, comp }); return () => {} },
    subscribe: () => () => {},
    entries: (key) => (key === 'conversation.input.model.pane' ? paneEntries : []),
    entriesOfSlot: (key) => (key === 'conversation.input.model.pane' ? paneEntries : []),
  }

  const mockCtx = {
    get: (key) => {
      if (key === 'remote:agentTeams') {
        return {
          setEnabled: async (sid, enabled) => {
            remoteFallbackCalls.push([sid, enabled])
            return { ok: true }
          },
        }
      }
      return undefined
    },
    slots: slotsMock,
    sessions: {
      list: { getSnapshot: () => sessionListSnap, subscribe: () => () => {} },
      subagentAddress: () => undefined,
    },
    modelDirectories: {
      directoryFor: () => ({
        store: {
          getSnapshot: () => ({
            status: 'ready',
            groups: [{ id: 'lab', name: 'Lab', models: [{ id: 'm1', name: 'M1' }] }],
            current: { provider: 'lab', model: 'm1' },
            pending: null,
            error: null,
          }),
          subscribe: () => () => {},
        },
        load: async () => {},
        select: async () => ({ ok: true }),
      }),
    },
    connection: { rpc: { call: async () => ({ ok: true, value: {} }) } },
    effect(fn) { disposers.push(fn()) },
    on() { return () => {} },
    inject(_deps, fn) { fn(mockCtx) },
  }

  plugin.apply(mockCtx)
  const modelEntry = registered.find(r => r.opts.name === 'conversation.input.model')
  const collectNodes = (node, out = []) => {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) { for (const item of node) collectNodes(item, out); return out }
    out.push(node)
    if (Array.isArray(node.children)) collectNodes(node.children, out)
    return out
  }

  // Note: useState above returns true for boolean false (`open = true`, `teamPending = true`),
  // so provide a stateful hook sequence where only `open` is true and `teamPending` is false.
  let hookIdx = 0
  ReactMock.useState = (initial) => {
    const idx = hookIdx++
    return [idx === 0 ? true : initial, () => {}]
  }

  // 1. Blank root session: clicking switch enables via ui-agent-team pane inject
  hookIdx = 0
  const injRoot = modelEntry.opts.inject('s1')
  const tree1 = modelEntry.comp({
    ...injRoot,
    locked: false,
    useProjection: (key) => {
      if (key === 'agentTeam') return { enabled: false }
      if (key === 'modelSelection') return { current: { provider: 'lab', model: 'm1' }, lastUsed: null }
      return null
    },
  })
  const switch1 = collectNodes(tree1).find(n => n.type === 'button' && n.props?.role === 'switch')
  assert.ok(switch1, 'Team switch should render inside open model picker popover')
  assert.equal(switch1.props['aria-checked'], false)
  assert.equal(switch1.props.disabled, false)
  await switch1.props.onClick()
  assert.deepEqual(selectCalls, [['s1', true]])
  assert.equal(confirmCalls, 0)

  // 2. Active session with turns (`lastUsed !== null`): turning OFF calls native requestDisableConfirmation
  hookIdx = 0
  const tree2 = modelEntry.comp({
    ...injRoot,
    locked: false,
    useProjection: (key) => {
      if (key === 'agentTeam') return { enabled: true }
      if (key === 'modelSelection') return { current: { provider: 'lab', model: 'm1' }, lastUsed: { provider: 'lab', model: 'm1' } }
      return null
    },
  })
  const switch2 = collectNodes(tree2).find(n => n.type === 'button' && n.props?.role === 'switch')
  assert.equal(switch2.props['aria-checked'], true)
  await switch2.props.onClick()
  assert.equal(confirmCalls, 1)
  assert.equal(selectCalls.length, 1)

  // 3. Fallback when pane entry is absent: calls remote:agentTeams.setEnabled directly
  paneEntries = []
  hookIdx = 0
  const tree3 = modelEntry.comp({
    ...injRoot,
    locked: false,
    useProjection: (key) => {
      if (key === 'agentTeam') return { enabled: false }
      if (key === 'modelSelection') return { current: { provider: 'lab', model: 'm1' }, lastUsed: null }
      return null
    },
  })
  const switch3 = collectNodes(tree3).find(n => n.type === 'button' && n.props?.role === 'switch')
  await switch3.props.onClick()
  assert.deepEqual(remoteFallbackCalls, [['s1', true]])

  // 4. Listed subagent session: Team switch is hidden
  hookIdx = 0
  const injSub = modelEntry.opts.inject('sub1')
  const treeSub = modelEntry.comp({
    ...injSub,
    locked: false,
    useProjection: (key) => (key === 'agentTeam' ? { enabled: false } : { lastUsed: null }),
  })
  assert.equal(collectNodes(treeSub).find(n => n.type === 'button' && n.props?.role === 'switch'), undefined)

  const calls = []
  mockCtx.connection.rpc.call = async (_api, method, { args }) => {
    calls.push({ method, ...args })
    return { ok: true, value: { modelOptions: {} } }
  }
  const optionsFor = (provider, models) => {
    hookIdx = 0
    const state = { status: 'ready', groups: [{ id: provider, models }], current: { provider, model: models[0].id }, pending: null }
    const directory = { getSnapshot: () => state, subscribe: () => () => {} }
    const tree = modelEntry.comp({ ...injRoot, directory, locked: false, useProjection: () => null })
    return collectNodes(tree).filter(n => n.type === 'select')
  }
  const [speed] = optionsFor('cli-codex', [{ id: 'gpt', name: 'GPT', description: '支持 Fast 加速（高消耗）' }])
  assert.equal(speed.props['aria-label'], '响应速度')
  speed.props.onChange({ target: { value: 'fast' } })
  assert.deepEqual(calls[0], { method: 'cliAgents/setModelOption', sessionId: 's1', runtime: 'codex', model: 'gpt', value: 'fast', effort: '' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(optionsFor('cli-codex', [{ id: 'normal', name: 'normal' }]).length, 0)
  const [executor] = optionsFor('cli-agy', [{ id: 'p' }, { id: 'e', reasoning: { efforts: [{ id: 'high' }] } }])
  assert.equal(executor.props['aria-label'], 'Hub 执行者')
  executor.props.onChange({ target: { value: 'e' } })
  assert.deepEqual(calls[1], { method: 'cliAgents/setModelOption', sessionId: 's1', runtime: 'agy', model: 'p', value: 'e', effort: 'high' })

  // Browse providers without selecting a model until the user chooses a row.
  const local = { id: 'default', name: 'Local' }
  const remote = { id: 'dsh:lab/v4', name: 'DeepSeek V4', reasoning: { defaultEffort: 'off', efforts: [{ id: 'off' }, { id: 'max' }] } }
  const other = { id: 'dsh:other/v4', name: 'DeepSeek V4' }
  const catalog = {
    status: 'ready', pending: null, current: { provider: 'cli-codex', model: 'default' },
    groups: [
      { id: 'lab', name: 'Laboratory', models: [{ id: 'v4', name: 'V4' }] },
      { id: 'cli-codex', models: [local, remote, other] },
      { id: 'cli-pi', models: [local, remote, other] },
    ],
  }
  const directory = { getSnapshot: () => catalog, subscribe: () => () => {} }
  const picked = []
  const select = async value => { picked.push({ ...value }); catalog.current = value; return { ok: true } }
  const states = []
  ReactMock.useState = initial => {
    const i = hookIdx++
    if (!(i in states)) states[i] = initial
    return [states[i], v => { states[i] = v }]
  }
  function renderPicker() {
    hookIdx = 0
    return collectNodes(modelEntry.comp({ ...injRoot, directory, select, locked: false, useProjection: () => null }))
  }
  const click = (nodes, name) => nodes.find(n => n.type === 'button' && n.children.includes(name)).props.onClick()
  const rows = nodes => nodes.filter(n => n.props?.role === 'option')
  renderPicker().find(n => n.props?.['aria-haspopup'] === 'dialog').props.onClick()
  assert.equal(rows(renderPicker()).length, 1)
  click(renderPicker(), 'DSH 模型')
  assert.equal(rows(renderPicker()).length, 2)
  const filter = renderPicker().find(n => n.props?.['aria-label'] === 'DSH 供应商')
  filter.props.onChange({ target: { value: 'lab' } })
  assert.equal(rows(renderPicker()).length, 1)
  assert.equal(picked.length, 0)
  rows(renderPicker())[0].props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(picked[0], { provider: 'cli-codex', model: 'dsh:lab/v4', reasoningEffort: 'off' })
  assert.match(renderPicker().find(n => n.props?.['aria-haspopup'] === 'dialog').props.title, /DSH \/ lab/)
  renderPicker().find(n => n.props?.['aria-haspopup'] === 'dialog').props.onClick()
  assert.ok(rows(renderPicker())[0].props['aria-selected'])
  click(renderPicker(), 'CLI 原生')
  rows(renderPicker())[0].props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(picked[1], { provider: 'cli-codex', model: 'default' })

  // Switching CLI frameworks keeps the same explicitly selected DSH backend.
  catalog.current = picked[0]
  states.length = 0
  const hero = registered.find(r => r.opts.name === 'conversation.hero.agentPreset')
  const node = hero.comp({ ...hero.opts.inject('s1'), directory, selectModel: select, useProjection: () => null })
  const renderMenu = () => { hookIdx = 0; return collectNodes(node.type(node.props)) }
  renderMenu().find(n => n.props?.['aria-haspopup'] === 'menu').props.onClick()
  const piRow = () => renderMenu().find(n => n.props?.key === 'pi')
  piRow().props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(picked[2], { ...picked[0], provider: 'cli-pi' })
  catalog.current = picked[0]
  catalog.groups[2].models = [local]
  renderMenu().find(n => n.props?.['aria-haspopup'] === 'menu').props.onClick()
  piRow().props.onClick()
  assert.equal(picked.length, 3)
  assert.ok(renderMenu().some(n => n.props?.role === 'alert'))

  for (const d of disposers) if (typeof d === 'function') d()
})

test('client.js aligns with DSH 0.4.1-alpha.1 session-modes (ptc default, chatEnabled filtering, selectable header) and auto permission fallback', async () => {
  const clientSrc = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  const stateSlots = []
  let hookIdx = 0
  const ReactMock = {
    Fragment: Symbol.for('react.fragment'),
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: (init) => {
      const i = hookIdx++
      if (!(i in stateSlots)) stateSlots[i] = typeof init === 'function' ? init() : init
      return [stateSlots[i], (v) => { stateSlots[i] = typeof v === 'function' ? v(stateSlots[i]) : v }]
    },
    useEffect: () => {},
    useLayoutEffect: () => {},
    useRef: (init) => ({ current: init }),
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useSyncExternalStore: (_sub, get) => get(),
  }
  const collectText = (node) => {
    if (node == null || typeof node === 'boolean') return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(collectText).join(' ')
    if (node && typeof node === 'object') {
      return [collectText(node.children), collectText(node.props?.children)].filter(Boolean).join(' ')
    }
    return ''
  }

  let factory = null
  const vmCtx = {
    window: {
      __ModuleLoader__: { load: (def) => { factory = def.factory } },
      localStorage: { getItem: () => null, setItem: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
      innerWidth: 1280,
      innerHeight: 800,
    },
    document: {
      createElement: () => ({ dataset: {}, textContent: '', remove: () => {} }),
      head: { appendChild: () => {} },
      body: {},
      visibilityState: 'visible',
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 2,
    clearInterval: () => {},
    console,
  }
  vm.runInNewContext(clientSrc, vmCtx)
  const plugin = factory((id) => {
    if (id === 'react') return ReactMock
    if (id === 'react-dom') return { createPortal: (node) => node }
    throw new Error(`Unexpected require: ${id}`)
  })

  let chatFormSnap = { status: 'ready', value: {} }
  const registered = []
  const disposers = []
  const mockCtx = {
    get: (key) => {
      if (key === 'remote:agentPresets') {
        return {
          list: async () => ({
            ok: true,
            value: {
              presets: [
                { id: 'ptc', order: 1, isDefault: true },
                { id: 'chat', order: 2, isDefault: false },
              ],
              unavailable: {
                standard: { id: 'standard', order: 3 },
                cordis: { id: 'standard', order: 3 },
              },
            },
          }),
          select: async () => ({ ok: true }),
        }
      }
      if (key === 'configForms') {
        return {
          get: (ns) => (ns === 'ui-agent-preset'
            ? { getSnapshot: () => chatFormSnap, subscribe: () => () => {} }
            : undefined),
        }
      }
      return undefined
    },
    slots: {
      inject: (_name, fn) => fn(),
      register: (opts, comp) => { registered.push({ opts, comp }); return () => {} },
    },
    sessions: {
      list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} },
      subagentAddress: () => undefined,
    },
    modelDirectories: {
      directoryFor: () => ({
        store: {
          getSnapshot: () => ({
            status: 'ready',
            groups: [{ id: 'lab', models: [{ id: 'deepseek-v4.1-flash', name: 'DeepSeek' }] }],
            current: { provider: 'lab', model: 'deepseek-v4.1-flash' },
            pending: null,
            error: null,
          }),
          subscribe: () => () => {},
        },
        load: async () => {},
        select: async () => ({ ok: true }),
      }),
    },
    connection: { rpc: { call: async () => ({ ok: true, value: {} }) } },
    effect: (fn) => disposers.push(fn()),
    on: () => () => {},
    inject: (_deps, fn) => fn(mockCtx),
  }

  plugin.apply(mockCtx)

  const heroEntry = registered.find(r => r.opts.name === 'conversation.hero.agentPreset')
  const headerEntry = registered.find(r => r.opts.name === 'conversation.session.header.actions')
  const permEntry = registered.find(r => r.opts.name === 'conversation.input.permission')

  const heroInj = heroEntry.opts.inject('s1')
  await heroInj.presetStore.load()
  assert.equal(heroInj.presetStore.getSnapshot().defaultId, 'ptc')
  assert.deepEqual(heroInj.presetStore.getSnapshot().unavailable.standard, { id: 'standard', order: 3 })

  // 1. Default 0.4.1-alpha.1 (chatEnabled unset on ready ui-agent-preset form):
  //    hero label is "DSH · 智能体模式", and hidden built-in `chat` is excluded from menu.
  stateSlots.length = 0
  stateSlots[0] = true // open = true
  hookIdx = 0
  const heroWrapper = heroEntry.comp({ ...heroInj, sessionId: 's1', useProjection: () => undefined })
  const heroTree = heroWrapper.type(heroWrapper.props)
  const heroText = collectText(heroTree)
  assert.match(heroText, /DSH · 智能体模式/)
  assert.doesNotMatch(heroText, /聊天模式/)

  // 2. When chatEnabled === true, built-in `chat` appears as "聊天模式"
  chatFormSnap = { status: 'ready', value: { chatEnabled: true } }
  hookIdx = 0
  const heroTreeWithChat = heroWrapper.type(heroWrapper.props)
  assert.match(collectText(heroTreeWithChat), /聊天模式/)

  // 3. On older runtimes where `ui-agent-preset` form is absent (status !== 'ready'), `chat` stays visible
  chatFormSnap = { status: 'unavailable', value: undefined }
  hookIdx = 0
  const heroTreeLegacy = heroWrapper.type(heroWrapper.props)
  assert.match(collectText(heroTreeLegacy), /聊天模式/)

  // 4. Switchable non-blank header (`agentPresetSelectable === true`) offers preset choices in header menu
  chatFormSnap = { status: 'ready', value: { chatEnabled: true } }
  const headerInj = headerEntry.opts.inject('s2')
  stateSlots.length = 0
  stateSlots[0] = true // open = true
  hookIdx = 0
  const headerWrapper = headerEntry.comp({
    ...headerInj,
    sessionId: 's2',
    useProjection: (key) => (key === 'agentPresetSelectable' ? true : (key === 'agentPreset' ? 'ptc' : undefined)),
  })
  const headerTree = headerWrapper.type(headerWrapper.props)
  const headerMenuText = collectText(headerTree)
  assert.match(headerMenuText, /DSH 原生模式/)
  assert.match(headerMenuText, /智能体模式/)
  assert.match(headerMenuText, /聊天模式/)

  // 5. Permission picker fallback label for DSH 0.4.1 `auto` mode before catalog loads
  stateSlots.length = 0
  hookIdx = 0
  const permInj = permEntry.opts.inject('s1')
  const permWrapper = permEntry.comp({
    ...permInj,
    sessionId: 's1',
    locked: false,
    useProjection: (key) => (key === 'permissions' ? { currentValue: 'auto' } : null),
  })
  const permTree = permWrapper.type(permWrapper.props)
  assert.match(collectText(permTree), /自动审查/)

  for (const d of disposers) if (typeof d === 'function') d()
})

test('index.js ensureOutermostPreStep guards against Cordis 4.3 FiberError(NOT_LIVE) during unloading race', async () => {
  const { apply } = await import('../index.js')
  const listeners = new Map()
  const effects = []
  let throwNotLive = false
  const fakeFiber = { isLive: true }
  const fakeSession = { id: 'sess-race', header: { cwd: process.cwd() }, snapshotEvents: () => [] }
  const fakeAgent = { id: 'sess-race', session: fakeSession, model: { current: () => null, select: () => {} } }

  const reflect = { provide() {}, get() { return undefined } }
  const mockCtx = {
    fiber: fakeFiber,
    root: { provide() {}, reflect },
    reflect,
    [Symbol.for('cordis.services')]: reflect,
    provide() {},
    logger: { info() {}, warn() {}, error() {} },
    agents: { values: () => [], get: (id) => (id === 'sess-race' ? fakeAgent : undefined) },
    llm: { registerAdapter: () => () => {} },
    sessionProjections: { register: async () => ({ stateOf: () => ({ sessions: {}, activeRuntime: null }) }) },
    get: () => undefined,
    inject: () => {},
    effect: (fn) => { effects.push(fn()) },
    on: (name, fn) => {
      if (throwNotLive) {
        const err = new Error('fiber is not live')
        err.code = 'NOT_LIVE'
        throw err
      }
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(fn)
      return () => {}
    },
  }

  await apply(mockCtx, {
    codex: { enabled: false }, kimi: { enabled: false }, pi: { enabled: false }, agy: { enabled: false },
    workbuddy: { enabled: false }, minimax: { enabled: false }, qoder: { enabled: false }, zcode: { enabled: false },
    claude: { enabled: false }, doubao: { enabled: false }, opencode: { enabled: false },
  })

  // Case 1: Fiber becomes non-live before queued setImmediate fires
  const sessionEventHandlers = listeners.get('session/event') ?? []
  assert.ok(sessionEventHandlers.length > 0)
  fakeFiber.isLive = false
  assert.doesNotThrow(() => {
    for (const h of sessionEventHandlers) h(fakeSession, { type: 'agent-preset/selected' })
  })
  await new Promise(resolve => setImmediate(resolve))

  // Case 2: Fiber throws NOT_LIVE synchronously during ctx.on()
  fakeFiber.isLive = true
  throwNotLive = true
  assert.doesNotThrow(() => {
    for (const h of sessionEventHandlers) h(fakeSession, { type: 'agent-preset/selected' })
  })
  await new Promise(resolve => setImmediate(resolve))

  for (const cleanup of effects) if (typeof cleanup === 'function') cleanup()
})
