import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { registerHooks } from 'node:module'
import { HubMcpServer, DIRECT_DSH_TOOL_PREFIX, normalizeHubToolName } from '../hub-mcp.js'
import { createHubOrchestrator } from '../orchestrator.js'

const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
const DSH_ALPHA_NM = join(PLUGIN_DIR, '..', '.dsh-runtime', 'alpha', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules')
if (existsSync(DSH_ALPHA_NM)) {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      try {
        return nextResolve(specifier, context)
      } catch (err) {
        if (specifier.startsWith('@deepseek-ai/')) {
          const [scope, pkg, ...rest] = specifier.split('/')
          const pkgDir = join(DSH_ALPHA_NM, scope, pkg)
          const pkgJsonPath = join(pkgDir, 'package.json')
          if (existsSync(pkgJsonPath)) {
            const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))
            const sub = rest.length > 0 ? `./${rest.join('/')}` : '.'
            const exp = pkgJson.exports?.[sub]
            const target = typeof exp === 'string' ? exp : (exp?.default ?? exp?.import ?? pkgJson.main ?? 'lib/index.js')
            return { url: pathToFileURL(join(pkgDir, target)).href, shortCircuit: true }
          }
        }
        throw err
      }
    },
  })
}

const { executeCliTurnOnAgent, buildPromptFromMessages } = await import('../bridge.js')
const { Session: DshSession } = await import('@deepseek-ai/dsh-session-store')

function createMockSession(id = 'session-test-1') {
  const events = []
  return {
    id,
    header: { cwd: 'D:/program/test' },
    events,
    append(type, data, meta) {
      const ev = { type, data, ...(meta ? { meta } : {}), seq: events.length + 1, time: Date.now() }
      events.push(ev)
      return ev
    },
    snapshotEvents() {
      return [...events]
    },
  }
}

function createEventBus() {
  const listeners = new Map()
  return {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(fn)
      return () => { listeners.get(name)?.delete(fn) }
    },
    emit(name, payload) {
      for (const fn of [...(listeners.get(name) ?? [])]) {
        fn(payload)
      }
    },
  }
}

test('PTC root plugin tools discovery & execution via listDshTools and callDshTool', async () => {
  const hubMcp = new HubMcpServer()
  const pluginTool = {
    name: 'custom_plugin_tool',
    description: 'Returns a greeting from a DSH plugin',
    parameters: {
      name: { type: 'string', required: true, description: 'Who to greet' },
    },
    output: {
      schema: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'], additionalProperties: false },
      render: (_args, val) => [{ type: 'text', text: `PLUGIN_OK: ${val.msg}` }],
    },
    async execute(args) {
      return { msg: `hello ${args.name}` }
    },
  }
  const mcpTool = {
    name: 'mcp__github__list_issues',
    description: 'List GitHub issues',
    parameters: { type: 'object', properties: { repo: { type: 'string' } } },
    async execute() { return { issues: [] } },
  }
  const builtinTool = {
    name: 'bash',
    description: 'Run shell commands',
    parameters: { command: { type: 'string', required: true } },
    async execute() { return 'ok' },
  }
  const runCodeTool = {
    name: 'run_code',
    description: 'PTC entry',
    parameters: { code: { type: 'string', required: true } },
    async execute() { return 'ok' },
  }

  const allRegs = [pluginTool, mcpTool, builtinTool]
  const regMap = new Map(allRegs.map(t => [t.name, t]))

  const mockToolsSvc = {
    // Simulates DSH PTC root: getAll() returns ONLY [run_code]!
    getAll: () => [runCodeTool],
    registrations: {
      getAll: () => allRegs,
      get: (name) => regMap.get(name),
    },
    getRegistration: (name) => regMap.get(name),
    execute: async ({ calls }) => ({
      results: calls.map(c => ({
        callId: c.id,
        result: {
          isError: c.name === 'custom_plugin_tool' ? false : true,
          content: c.name === 'custom_plugin_tool'
            ? [{ type: 'text', text: 'BATCH_PLUGIN_OUTPUT' }]
            : [{ type: 'text', text: 'Unknown tool' }],
          ...(c.name !== 'custom_plugin_tool'
            ? { error: { message: 'Unknown tool', info: { name: 'ToolNotFoundError', code: 'UNKNOWN_TOOL' } } }
            : {}),
        },
      })),
    }),
  }

  const mockCtx = {
    get(service) {
      if (service === 'tools') return mockToolsSvc
      if (service === 'mcpManager') return { list: () => [{ name: 'github', configured: true, status: { state: 'connected', toolCount: 1 } }] }
      return undefined
    },
    agents: { list: () => [] },
  }

  const orchestrator = createHubOrchestrator({
    ctx: mockCtx,
    hubMcp,
    rpcService: { quotaCache: null },
    ledger: { recordSessionEvent() {} },
    adapterByRuntime: new Map(),
    getEnabledRuntimes: () => [],
    getRuntimeConfig: () => ({}),
    getCommand: () => '',
    getCustomPricing: () => [],
    isDshToolBridgeEnabled: () => true,
    readDshSessionPermissions: () => ({ preset: 'workspace-write', planActive: false }),
  })

  // Default excludes built-in `bash` and `run_code`, keeps BOTH plugin and MCP tools!
  const listed = await orchestrator.listDshTools({ includeBuiltin: false })
  assert.equal(listed.totalTools, 2)
  assert.equal(listed.pluginToolCount, 1)
  assert.equal(listed.mcpToolCount, 1)
  assert.deepEqual(listed.tools.map(t => [t.name, t.source]), [
    ['custom_plugin_tool', 'plugin'],
    ['mcp__github__list_issues', 'mcp'],
  ])
  assert.equal(listed.tools[0].parameters.type, 'object')
  assert.deepEqual(listed.tools[0].parameters.required, ['name'])

  // includeBuiltin adds `bash`
  const withBuiltin = await orchestrator.listDshTools({ includeBuiltin: true })
  assert.equal(withBuiltin.totalTools, 3)
  assert.ok(withBuiltin.tools.some(t => t.name === 'bash' && t.source === 'builtin'))

  // callDshTool reads real `first.result` (not `first.message`!)
  const called = await orchestrator.callDshTool({ name: 'custom_plugin_tool', arguments: { name: 'DSH' } })
  assert.equal(called.isError, false)
  assert.equal(called.output, 'BATCH_PLUGIN_OUTPUT')

  // Simulate PTC root returning UNKNOWN_TOOL in execute() -> falls back to direct registered def.execute!
  mockToolsSvc.execute = async ({ calls }) => ({
    results: calls.map(c => ({
      callId: c.id,
      result: {
        isError: true,
        content: [{ type: 'text', text: 'Unknown tool' }],
        error: { message: 'Unknown tool', info: { name: 'ToolNotFoundError', code: 'UNKNOWN_TOOL' } },
      },
    })),
  })
  const fallbackCalled = await orchestrator.callDshTool({ name: 'custom_plugin_tool', arguments: { name: 'PTC' } })
  assert.equal(fallbackCalled.isError, false)
  assert.equal(fallbackCalled.output, 'PLUGIN_OK: hello PTC')

  hubMcp.close()
})

test('hub-mcp exposes DSH plugin tools directly as dsh__* and propagates isError', async () => {
  const hubMcp = new HubMcpServer()
  try {
    const calls = []
    const scope = await hubMcp.openTurnScope({
      runtime: 'codex',
      cwd: 'D:/program/test',
      bridgeDshTools: true,
      listDshTools: async () => ({
        tools: [
          {
            name: 'web_search',
            source: 'plugin',
            description: 'Search the web',
            parameters: { query: { type: 'string', required: true, description: 'Search text' } },
          },
          {
            name: 'fail_tool',
            source: 'plugin',
            description: 'Always errors',
            parameters: { type: 'object', properties: {} },
          },
        ],
      }),
      callDshTool: async (req) => {
        calls.push(req)
        if (req.name === 'fail_tool') return { tool: 'fail_tool', isError: true, output: 'boom' }
        return { tool: req.name, isError: false, output: `found: ${req.arguments.query}` }
      },
    })

    // Verify normalizeHubToolName strips MCP prefixes from direct dsh__* names too
    assert.equal(normalizeHubToolName('mcp__dsh_hub__dsh__web_search'), `${DIRECT_DSH_TOOL_PREFIX}web_search`)

    const listResp = await fetch(scope.mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${scope.token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }).then(r => r.json())

    const toolNames = listResp.result.tools.map(t => t.name)
    assert.ok(toolNames.includes('dsh__web_search'))
    assert.ok(toolNames.includes('dsh__fail_tool'))

    const okResp = await fetch(scope.mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${scope.token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'dsh__web_search', arguments: { query: 'dsh' } },
      }),
    }).then(r => r.json())
    assert.equal(okResp.result.isError, false)
    assert.match(okResp.result.content[0].text, /found: dsh/)
    assert.deepEqual(calls[0], { name: 'web_search', arguments: { query: 'dsh' } })

    const errResp = await fetch(scope.mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${scope.token}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'dsh__fail_tool', arguments: {} },
      }),
    }).then(r => r.json())
    assert.equal(errResp.result.isError, true)
    assert.match(errResp.result.content[0].text, /boom/)

    // Verify getDirectPluginTools returns metadata for Pi extension
    const direct = await scope.getDirectPluginTools()
    assert.equal(direct.length, 2)
    assert.equal(direct[0].origName, 'web_search')

    scope.dispose()
  } finally {
    hubMcp.close()
  }
})

test('executeCliTurnOnAgent handles Tier-1 native steer (deferred during active tool) & Tier-2 reprompt cleanly', async () => {
  const bus = createEventBus()
  const session = createMockSession('session-steer-1')
  const nextStepQueue = []
  const agent = {
    id: session.id,
    session,
    inbox: {
      nextTurn: [],
      nextStep: nextStepQueue,
      claim(target, turn) {
        if (target !== 'next-step') return []
        const taken = nextStepQueue.splice(0)
        session.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: taken.length, inserted: [], turn })
        return taken
      },
    },
  }

  const ctx = {
    on: bus.on,
    events: {
      dispatch() {
        return []
      },
    },
    get() { return undefined },
    logger: { warn() {} },
  }

  const receivedSteers = []
  await executeCliTurnOnAgent({
    ctx,
    agent,
    turn: 1,
    claimedMessages: [{ id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'start task' }] }],
    runtime: 'pi',
    command: 'pi',
    modelSelection: { provider: 'cli-pi', model: 'default' },
    runtimeConfig: {},
    bindingProjectionHandle: null,
    signal: new AbortController().signal,
    runTurnImpl: async ({ steerChannel, onEvent }) => {
      steerChannel.registerHandler(async (payload) => {
        receivedSteers.push(payload.prompt)
        return 'native'
      })
      onEvent({ type: 'tool-start', callId: 'tc-1', name: 'bash', argumentsJson: '{"cmd":"sleep 1"}' })

      // User steers mid-tool!
      const steerMsg = { id: 'u-steer-1', source: { kind: 'user' }, content: [{ type: 'text', text: '改用方案 B' }] }
      nextStepQueue.push(steerMsg)
      bus.emit('agent/inbox/inserted', { agent, message: steerMsg })
      await new Promise(r => setImmediate(r))

      // Tool 1 MUST finish inside step 1 before step 2 opens for the steered message
      onEvent({ type: 'tool-end', callId: 'tc-1', name: 'bash', output: 'done', isError: false })
      onEvent({ type: 'text-delta', text: '好的，已切到方案 B' })
    },
  })

  assert.deepEqual(receivedSteers, ['改用方案 B'])
  assert.equal(nextStepQueue.length, 0)

  const types = session.events.map(e => `${e.type}:${e.data?.step ?? ''}`)
  const toolResultIdx = session.events.findIndex(e => e.type === 'tool/result')
  const step1EndIdx = session.events.findIndex(e => e.type === 'step/end' && e.data?.step === 1)
  const step2StartIdx = session.events.findIndex(e => e.type === 'step/start' && e.data?.step === 2)
  const steerUserIdx = session.events.findIndex(e => e.type === 'user/message' && e.data?.id === 'u-steer-1')
  assert.ok(toolResultIdx !== -1 && step1EndIdx > toolResultIdx, `expected tool/result before step/end(1), got ${types.join(', ')}`)
  assert.ok(step2StartIdx > step1EndIdx && steerUserIdx > step2StartIdx, `expected step/start(2) -> steer user/message, got ${types.join(', ')}`)

  // Tier-2 reprompt closes unresolved tool calls synthetically before opening next step
  const bus2 = createEventBus()
  const session2 = createMockSession('session-steer-2')
  const nextStepQueue2 = []
  const agent2 = {
    id: session2.id,
    session: session2,
    inbox: {
      nextTurn: [],
      nextStep: nextStepQueue2,
      claim(target, turn) {
        if (target !== 'next-step') return []
        const taken = nextStepQueue2.splice(0)
        session2.append('agent/inbox/spliced', { target: 'next-step', start: 0, removedCount: taken.length, inserted: [], turn })
        return taken
      },
    },
  }
  const ctx2 = {
    on: bus2.on,
    events: { dispatch() { return [] } },
    get() { return undefined },
    logger: { warn() {} },
  }
  await executeCliTurnOnAgent({
    ctx: ctx2,
    agent: agent2,
    turn: 1,
    claimedMessages: [{ id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'start' }] }],
    runtime: 'kimi',
    command: 'kimi',
    modelSelection: { provider: 'cli-kimi', model: 'default' },
    runtimeConfig: {},
    bindingProjectionHandle: null,
    signal: new AbortController().signal,
    runTurnImpl: async ({ steerChannel, onEvent }) => {
      steerChannel.registerHandler(async () => 'reprompt')
      onEvent({ type: 'tool-start', callId: 'tc-open', name: 'bash', argumentsJson: '{}' })
      const steerMsg = { id: 'u-steer-2', source: { kind: 'agent-message' }, content: [{ type: 'text', text: '换方向' }] }
      nextStepQueue2.push(steerMsg)
      bus2.emit('agent/inbox/inserted', { agent: agent2, message: steerMsg })
      await new Promise(r => setImmediate(r))
      // Driver cancels pass 1 and commits reprompt step before starting pass 2
      const committed = steerChannel.commitRepromptStep()
      assert.match(committed.prompt, /\[来自协同 Agent 的实时消息\]/)
      assert.match(committed.prompt, /换方向/)
      onEvent({ type: 'text-delta', text: '已按新方向继续' })
    },
  })
  const synthResult = session2.events.find(e => e.type === 'tool/result')
  assert.ok(synthResult, 'expected synthetic tool/result closing interrupted tool call')
  assert.match(synthResult.data.message.content[0].content[0].text, /插话中断/)
  assert.equal(nextStepQueue2.length, 0)
})

test('buildPromptFromMessages labels peer agent-message relays clearly', () => {
  const res = buildPromptFromMessages([
    { source: { kind: 'agent-message' }, content: [{ type: 'text', text: '请优先修测试' }] },
  ])
  assert.equal(res.prompt, '[来自协同 Agent 的实时消息]\n请优先修测试')
})

test('orchestrator.messageWorker steers actively running agent live without overwriting pendingPromise', async () => {
  const hubMcp = new HubMcpServer()
  let resolveChild = null
  const existingPromise = new Promise((res) => { resolveChild = res })
  const sent = []
  const parentAgent = { id: 'parent-1', session: { id: 'parent-1', header: { cwd: 'D:/program/test' } } }
  const childAgent = { id: 'child-1', status: 'running', session: { id: 'child-1' } }

  hubMcp.saveWorker('wk-1', {
    kind: 'subagent',
    childSessionId: 'child-1',
    parentSessionId: 'parent-1',
    name: 'kimi-1',
    runtime: 'kimi',
    status: 'running',
    pendingPromise: existingPromise,
  })

  const mockCtx = {
    get(service) {
      if (service === 'subagents') {
        return {
          sendMessage: async (_from, to, content) => { sent.push({ to, content }) },
          resolveName: async () => 'child-1',
        }
      }
      return undefined
    },
    agents: {
      get: (id) => (id === 'child-1' ? childAgent : (id === 'parent-1' ? parentAgent : undefined)),
    },
  }

  const orchestrator = createHubOrchestrator({
    ctx: mockCtx,
    hubMcp,
    rpcService: { quotaCache: null },
    ledger: { recordSessionEvent() {} },
    adapterByRuntime: new Map(),
    getEnabledRuntimes: () => ['kimi'],
    getRuntimeConfig: () => ({}),
    getCommand: () => 'kimi',
    getCustomPricing: () => [],
    isDshToolBridgeEnabled: () => true,
    readDshSessionPermissions: () => ({ preset: 'workspace-write', planActive: false }),
  })

  const steerRes = await orchestrator.messageWorker({
    workerId: 'wk-1',
    message: '顺便把类型注解补上',
    wait: false,
    agentCtx: { agent: parentAgent },
  })
  assert.equal(steerRes.status, 'steered')
  assert.equal(steerRes.steeredWhileRunning, true)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].to, 'child-1')
  assert.equal(hubMcp.getWorker('wk-1').pendingPromise, existingPromise)

  // Ensure hub_wait still collects the original pendingPromise
  setTimeout(() => resolveChild({ workerId: 'wk-1', status: 'completed', output: 'all done' }), 10)
  const waited = await orchestrator.waitWorkers({ workerIds: ['wk-1'], agentCtx: { agent: parentAgent } })
  assert.equal(waited.completed.length, 1)
  assert.equal(waited.completed[0].output, 'all done')

  hubMcp.close()
})

test('listDshTools falls back to agentPresets.generations scope key on cold boot and passes getToolsCtx', async () => {
  const hubMcp = new HubMcpServer()
  const standardScopeKey = { preset: 'standard' }
  const chatScopeKey = { preset: 'chat' }
  const pluginTool = {
    name: 'cold_boot_plugin_tool',
    description: 'Available inside default standard preset',
    parameters: { type: 'object', properties: {} },
    async execute() { return 'ok' },
  }
  const seenScopes = []
  let getToolsCtxCalled = false
  const injectedCtx = { marker: 'injected' }

  const mockCtx = {
    get(service) {
      if (service === 'tools') {
        return {
          registrations: {
            getAll(scope) {
              seenScopes.push(scope)
              return scope === standardScopeKey ? [pluginTool] : []
            },
            get(name, scope) {
              return scope === standardScopeKey && name === pluginTool.name ? pluginTool : undefined
            },
          },
          getAll() { return [] },
        }
      }
      if (service === 'agentPresets') {
        return {
          defaultId: 'standard',
          generations: new Map([
            [chatScopeKey, { mount: { presetId: 'chat' } }],
            [standardScopeKey, { mount: { presetId: 'standard' } }],
          ]),
        }
      }
      return undefined
    },
    agents: { list: () => [] },
  }

  const orchestrator = createHubOrchestrator({
    ctx: mockCtx,
    hubMcp,
    rpcService: { quotaCache: null },
    ledger: { recordSessionEvent() {} },
    adapterByRuntime: new Map(),
    getEnabledRuntimes: () => [],
    getRuntimeConfig: () => ({}),
    getCommand: () => '',
    getCustomPricing: () => [],
    isDshToolBridgeEnabled: () => true,
    readDshSessionPermissions: () => ({ preset: 'workspace-write', planActive: false }),
    getToolsCtx: () => { getToolsCtxCalled = true; return injectedCtx },
  })

  const listed = await orchestrator.listDshTools({ includeBuiltin: false })
  assert.equal(listed.totalTools, 1)
  assert.equal(listed.pluginToolCount, 1)
  assert.equal(listed.tools[0].name, 'cold_boot_plugin_tool')
  assert.ok(seenScopes.includes(standardScopeKey))

  await orchestrator.callDshTool({ name: 'cold_boot_plugin_tool', arguments: {}, agentCtx: { agent: standardScopeKey } })
  assert.equal(getToolsCtxCalled, true)

  hubMcp.close()
})

test('client.js includes mobile bottom-sheet, responsive breakpoints, hero/dock wrapping, and DSH plugin tool card strings', () => {
  const src = readFileSync(join(PLUGIN_DIR, 'client.js'), 'utf8')
  assert.ok(src.includes('.ca-bottom-sheet'))
  assert.ok(src.includes('.ca-sheet-backdrop'))
  assert.ok(src.includes('--dsh-composer-model-text-display'))
  assert.ok(src.includes('@container (max-width: 460px)'))
  assert.ok(src.includes('@media (max-width: 640px)'))
  assert.ok(src.includes('[data-slot="conversation.hero.agentPreset"]'))
  assert.ok(src.includes('[data-slot="conversation.hero.options"]'))
  assert.ok(src.includes('[data-slot="conversation.composer.dock"]'))
  assert.ok(src.includes('[data-forge-worktree]'))
  assert.ok(src.includes('[data-composer-dock]'))
  assert.ok(src.includes('[data-composer-placeholder]'))
  assert.ok(src.includes('.ca-sheet-close'))
  assert.ok(src.includes('.ca-dock-pill-main'))
  assert.ok(src.includes('.ca-rt-top'))
  assert.ok(src.includes('.ca-rt-subrow'))
  assert.ok(src.includes('DSH 工具共享桥（插件工具 + MCP → 全部 CLI）'))
})

test('executeCliTurnOnAgent preserves disjoint inputTokens, accumulates non-cumulative steps, and dedupes total credits', async () => {
  const mkAgent = (id) => {
    const log = []
    const session = DshSession.fromData({
      header: { id, cwd: 'D:/program/test', version: 4, isSeeded: false, createdAt: Date.now() },
      inheritedEventCount: 0,
      snapshotEvents: () => [...log],
      append: (evs) => { log.push(...(Array.isArray(evs) ? evs : [evs])) },
    }, { mode: 'create' })
    return {
      id,
      session,
      inbox: { nextStep: [], nextTurn: [] },
      on() { return () => {} },
      events: createEventBus(),
    }
  }
  const bus = createEventBus()
  const fakeCtx = {
    on: bus.on,
    events: { dispatch: () => [] },
    get: () => undefined,
    logger: { warn() {}, info() {} },
  }

  // Case 1: disjoint inputTokens + non-cumulative multi-step usage + total credits
  const agent1 = mkAgent('billing-disjoint')
  await executeCliTurnOnAgent({
    ctx: fakeCtx,
    agent: agent1,
    turn: 1,
    claimedMessages: [{ id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    runtime: 'claude',
    command: 'claude',
    modelSelection: { provider: 'cli-claude', model: 'sonnet' },
    runtimeConfig: {},
    bindingProjectionHandle: { stateOf: () => ({ sessions: {}, activeRuntime: null }) },
    signal: new AbortController().signal,
    runTurnImpl: async ({ onEvent }) => {
      onEvent({ type: 'text-delta', text: 'ok' })
      onEvent({ type: 'usage', inputTokens: 500, cacheReadTokens: 50000, outputTokens: 100, inputTokensIncludesCache: false, cumulative: false, creditsUsed: 0.4, creditsMode: 'total' })
      onEvent({ type: 'usage', inputTokens: 300, cacheReadTokens: 20000, outputTokens: 50, inputTokensIncludesCache: false, cumulative: false, creditsUsed: 0.9, creditsMode: 'total' })
    },
  })
  const msg1 = agent1.session.snapshotEvents().find(e => e.type === 'assistant/message')
  assert.equal(msg1.data.usage.inputTokens, 800)
  assert.equal(msg1.data.usage.cacheReadTokens, 70000)
  assert.equal(msg1.data.usage.outputTokens, 150)
  const cred1 = agent1.session.snapshotEvents().find(e => e.type === 'plugin:cli-agents/credits')
  assert.equal(cred1.data.creditsUsed, 0.9)

  // Case 2: inclusive inputTokens normalizes uncached input cleanly
  const agent2 = mkAgent('billing-inclusive')
  await executeCliTurnOnAgent({
    ctx: fakeCtx,
    agent: agent2,
    turn: 1,
    claimedMessages: [{ id: 'u2', role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    runtime: 'codex',
    command: 'codex',
    modelSelection: { provider: 'cli-codex', model: 'gpt-6.3-astra' },
    runtimeConfig: {},
    bindingProjectionHandle: { stateOf: () => ({ sessions: {}, activeRuntime: null }) },
    signal: new AbortController().signal,
    runTurnImpl: async ({ onEvent }) => {
      onEvent({ type: 'text-delta', text: 'ok' })
      onEvent({ type: 'usage', inputTokens: 50500, cacheReadTokens: 50000, outputTokens: 200, inputTokensIncludesCache: true, cumulative: true })
    },
  })
  const msg2 = agent2.session.snapshotEvents().find(e => e.type === 'assistant/message')
  assert.equal(msg2.data.usage.inputTokens, 500)
  assert.equal(msg2.data.usage.cacheReadTokens, 50000)
  assert.equal(msg2.data.usage.outputTokens, 200)
})
