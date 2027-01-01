import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import './test-runtime.mjs'
import { HubMcpServer, DIRECT_DSH_TOOL_PREFIX, normalizeHubToolName } from '../hub-mcp.js'
import { createHubOrchestrator } from '../orchestrator.js'
import {
  createKimiAcpUpdateHandler,
  createStreamJsonEventHandler,
  runCliTurn,
  runKimiStreamTurn,
  runPiRpcTurn,
  runStreamJsonCliTurn,
  runZcodeAppServerTurn,
} from '../drivers.js'

const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')

const { executeCliTurnOnAgent, buildPromptFromMessages } = await import('../bridge.js')
const { Session: DshSession } = await import('@deepseek-ai/dsh-session-store')

test('real session accepts planner handoff, native CLI rows, split links and verified deliveries', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hub-views-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const log = []
  const id = 'display-test'
  const session = DshSession.fromData({
    header: { id, cwd, version: 4, isSeeded: false, createdAt: Date.now() },
    inheritedEventCount: 0,
    snapshotEvents: () => [...log],
    append: evs => log.push(...(Array.isArray(evs) ? evs : [evs])),
  }, { mode: 'create' })
  session.append('turn/start', { turn: 1 })
  await executeCliTurnOnAgent({
    ctx: { on: createEventBus().on, events: { dispatch: () => [] }, get() {} },
    agent: { session, id, inbox: { nextStep: [], nextTurn: [] }, events: createEventBus() },
    turn: 1, runtime: 'agy', command: 'agy',
    modelSelection: { provider: 'cli-agy', model: 'planner' },
    claimedMessages: [{ id: 'u', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] }],
    signal: new AbortController().signal,
    runTurnImpl: async ({ onEvent }) => {
      onEvent({ type: 'text-delta', text: 'Plan' })
      onEvent({ type: 'usage', inputTokens: 16, outputTokens: 4 })
      onEvent({ type: 'executor', model: 'worker' })
      const run = (name, args, output, isError = false) => {
        onEvent({ type: 'tool-start', name, callId: name, argumentsJson: JSON.stringify(args) })
        onEvent({ type: 'tool-end', name, callId: name, output, isError })
      }
      run('codex_shell', { command: 'pwsh.exe -Command Get-Date' }, 'today')
      run('view_file', { AbsolutePath: 'input.md' }, 'text')
      run('mcp__dsh_hub__dsh__web_search', { query: 'abc' }, '{"output":"matches"}')
      run('MCP Tool ask_user_question', { questions: [{ question: 'Which?' }] }, '{"answers":{"q_1":["yes"]}}')
      writeFileSync(join(cwd, 'failed.md'), 'unchanged')
      run('write_to_file', { TargetFile: 'failed.md' }, 'denied', true)
      writeFileSync(join(cwd, 'report 1.pdf'), 'test')
      onEvent({ type: 'text-delta', text: 'x'.repeat(35000) + '[report](sand' })
      onEvent({ type: 'text-delta', text: 'box:/mnt/data/report%201.pdf)' })
    },
  })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const events = type => session.snapshotEvents().filter(e => e.type === type).map(e => e.data)
  const calls = events('tool/call')
  assert.deepEqual(calls.map(c => c.name), ['pwsh', 'read', 'web_search', 'ask_user_question', 'write'])
  assert.equal(JSON.parse(calls[1].arguments).file_path, 'input.md')
  assert.deepEqual(JSON.parse(events('tool/result')[3].message.content[0].text).answers, [{ id: 'q_1', selected: ['yes'] }])
  const messages = events('assistant/message')
  assert.equal(messages[0].message.source.model, 'planner')
  assert.equal(messages[0].usage.inputTokens, 16)
  assert.equal(messages.at(-1).message.source.model, 'worker')
  assert.match(messages.at(-1).message.content.at(-1).text, /\[report\]\(\.\/report%201.pdf\)$/)
  assert.deepEqual(events('deliverables/presented')[0].files.map(f => f.path), [join(cwd, 'report 1.pdf')])
})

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
      const committed = steerChannel.commitRepromptStep({ interrupted: true })
      assert.match(committed.prompt, /\[来自协同 Agent 的实时消息\]/)
      assert.match(committed.prompt, /换方向/)
      onEvent({ type: 'text-delta', text: '已按新方向继续' })
    },
  })
  const synthResult = session2.events.find(e => e.type === 'tool/result')
  assert.ok(synthResult, 'expected synthetic tool/result closing interrupted tool call')
  assert.match(synthResult.data.message.content[0].text, /插话中断/)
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

test('ACP (agy) queues regular messages without cancelling the initial response', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-agy-steer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const mockAcp = join(dir, 'mock-agy-acp.cjs')
  writeFileSync(mockAcp, String.raw`
    const { createInterface } = require('node:readline')
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\n')
    let activePrompt = null
    let promptSeq = 0
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (msg.method === 'session/new') {
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'agy-sess-1', configOptions: [] } })
      } else if (msg.method === 'session/cancel') {
        if (activePrompt) {
          const cur = activePrompt
          activePrompt = null
          clearTimeout(cur.timer)
          // Respond quickly (~15ms), just like real agy acp (~25ms)
          setTimeout(() => {
            send({ jsonrpc: '2.0', id: cur.id, result: { stopReason: 'cancelled' } })
          }, 15)
        }
      } else if (msg.method === 'session/prompt') {
        promptSeq += 1
        const text = msg.params?.prompt?.[0]?.text || ''
        if (promptSeq === 1) {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-sess-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'thinking pass 1...' } } } })
          const timer = setTimeout(() => {
            activePrompt = null
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PASS1_FINISHED' } } } })
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          }, 90)
          activePrompt = { id: msg.id, timer }
        } else if (promptSeq === 2) {
          // Take LONGER than steerCancelTimeoutMs (120ms) — with the old uncanceled timer bug,
          // Pass 0's timer fired at 120ms and killed Pass 1 before 350ms!
          const timer = setTimeout(() => {
            activePrompt = null
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'STEER_REPLY:' + text } } } })
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          }, 350)
          activePrompt = { id: msg.id, timer }
        } else {
          // Pass 3 (second steer) also takes longer than steerCancelTimeoutMs
          const timer = setTimeout(() => {
            activePrompt = null
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-sess-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'STEER2_REPLY:' + text } } } })
            send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
          }, 300)
          activePrompt = { id: msg.id, timer }
        }
      }
    })
  `)

  const bus = createEventBus()
  const session = createMockSession('session-agy-steer-1')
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
    events: { dispatch() { return [] } },
    get() { return undefined },
    logger: { warn() {} },
  }

  let steeredOnce = false
  let steeredTwice = false
  await executeCliTurnOnAgent({
    ctx,
    agent,
    turn: 1,
    claimedMessages: [{ id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'long essay' }] }],
    runtime: 'agy',
    command: 'agy',
    modelSelection: { provider: 'cli-agy', model: 'default' },
    runtimeConfig: {},
    bindingProjectionHandle: null,
    signal: AbortSignal.timeout(10000),
    runTurnImpl: async (opts) => {
      await runKimiStreamTurn({
        runtime: 'agy',
        command: { command: process.execPath, prefixArgs: [mockAcp], shell: false },
        prompt: opts.prompt,
        cwd: dir,
        steerChannel: opts.steerChannel,
        steerCancelTimeoutMs: 120,
        signal: opts.signal,
        onEvent: (ev) => {
          opts.onEvent(ev)
          if (!steeredOnce && ev.type === 'thinking-delta') {
            steeredOnce = true
            setTimeout(() => {
              const steer1 = { id: 'u-steer-1', source: { kind: 'user' }, content: [{ type: 'text', text: '改方案一' }] }
              nextStepQueue.push(steer1)
              bus.emit('agent/inbox/inserted', { agent, message: steer1 })
            }, 20)
            // Send a second steer 180ms later (after Pass 1 has started and past the 120ms mark!)
            setTimeout(() => {
              if (!steeredTwice) {
                steeredTwice = true
                const steer2 = { id: 'u-steer-2', source: { kind: 'user' }, content: [{ type: 'text', text: '再改方案二' }] }
                nextStepQueue.push(steer2)
                bus.emit('agent/inbox/inserted', { agent, message: steer2 })
              }
            }, 180)
          }
        },
      })
    },
  })

  const assistantTexts = session.events
    .filter(e => e.type === 'assistant/message')
    .flatMap(e => e.data.message.content.filter(b => b.type === 'text').map(b => b.text))
  assert.ok(assistantTexts.some(t => t.includes('PASS1_FINISHED')))
  assert.ok(assistantTexts.some(t => t.includes('STEER_REPLY:改方案一')))
  assert.ok(assistantTexts.some(t => t.includes('STEER2_REPLY:再改方案二')), `expected final steer reply, got ${JSON.stringify(assistantTexts)}`)
  assert.equal(nextStepQueue.length, 0)

  // Verify claim (`agent/inbox/spliced`) precedes `step/start` for each admitted steer step
  const step2StartIdx = session.events.findIndex(e => e.type === 'step/start' && e.data?.step === 2)
  const claim1Idx = session.events.findIndex(e => e.type === 'agent/inbox/spliced' && e.data?.target === 'next-step')
  assert.ok(claim1Idx !== -1 && step2StartIdx > claim1Idx, 'expected inbox claim before step/start')
})

test('ACP (agy) steer retries when previous cancel is still finishing and merges boot-time steers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-agy-retry-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const mockAcp = join(dir, 'mock-agy-retry.cjs')
  writeFileSync(mockAcp, String.raw`
    const { createInterface } = require('node:readline')
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\n')
    let cancelling = false
    let pendingCancelId = null
    let promptCount = 0
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (msg.method === 'session/new') {
        setTimeout(() => {
          send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'agy-retry-1', configOptions: [] } })
        }, 120)
      } else if (msg.method === 'session/cancel') {
        // Delay cancel completion past the safety valve (80ms) to force overlap with Pass 1!
        cancelling = true
        setTimeout(() => {
          cancelling = false
          if (pendingCancelId !== null) {
            const id = pendingCancelId
            pendingCancelId = null
            send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } })
          }
        }, 180)
      } else if (msg.method === 'session/prompt') {
        const text = msg.params?.prompt?.[0]?.text || ''
        if (cancelling) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: "Can't add this prompt to session agy-retry-1: the running prompt is being cancelled; wait for it to finish, then send this prompt again" } })
          return
        }
        promptCount += 1
        if (promptCount === 1) {
          pendingCancelId = msg.id
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-retry-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'BOOT_MERGED:' + text } } } })
        } else {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-retry-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'RETRY_OK:' + text } } } })
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
        }
      }
    })
  `)

  const events = []
  let registered = null
  let committedSteps = 0
  const steerChannel = {
    registerHandler(fn) { registered = fn },
    commitRepromptStep() { committedSteps += 1; return { prompt: '' } },
  }

  let triggeredRetrySteer = false
  const turnPromise = runKimiStreamTurn({
    runtime: 'agy',
    command: { command: process.execPath, prefixArgs: [mockAcp], shell: false },
    prompt: 'initial prompt',
    cwd: dir,
    steerChannel,
    steerCancelTimeoutMs: 80,
    signal: AbortSignal.timeout(10000),
    onEvent: (ev) => {
      events.push(ev)
      if (!triggeredRetrySteer && ev.type === 'thinking-delta') {
        triggeredRetrySteer = true
        void registered?.({ prompt: 'follow-up after slow cancel', interrupt: true })
      }
    },
  })

  // Steer while session/new (120ms) is still booting!
  await new Promise(r => setTimeout(r, 40))
  await registered?.({ prompt: 'early boot steer' })

  await turnPromise

  const thought = events.find(e => e.type === 'thinking-delta')?.text ?? ''
  assert.match(thought, /BOOT_MERGED:initial prompt/)
  assert.match(thought, /early boot steer/)
  const finalText = events.filter(e => e.type === 'text-delta').map(e => e.text).join('')
  assert.equal(finalText, 'RETRY_OK:follow-up after slow cancel')
  assert.equal(committedSteps, 2)
})

test('ACP keeps approval open on regular steering, cancels on explicit interrupt and preserves late steers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-agy-perm-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const mockAcp = join(dir, 'mock-agy-perm.cjs')
  writeFileSync(mockAcp, String.raw`
    const { createInterface } = require('node:readline')
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\n')
    let activePromptId = null
    let permReply = null
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
      } else if (msg.method === 'session/new') {
        send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'agy-perm-1', configOptions: [] } })
      } else if (!msg.method && msg.id === 999) {
        permReply = msg.result
        if (activePromptId !== null) {
          const id = activePromptId
          activePromptId = null
          send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } })
        }
      } else if (msg.method === 'session/prompt') {
        const text = msg.params?.prompt?.[0]?.text || ''
        if (text === 'ask approval') {
          activePromptId = msg.id
          send({
            jsonrpc: '2.0',
            id: 999,
            method: 'session/request_permission',
            params: {
              sessionId: 'agy-perm-1',
              toolCall: { toolCallId: 'tc-perm', title: 'run_command', rawInput: { cmd: 'echo hi' } },
              options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }, { optionId: 'deny', kind: 'reject_once', name: 'Deny' }],
            },
          })
        } else {
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'agy-perm-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'PERM_CANCELLED:' + (permReply?.outcome?.outcome || 'none') + ':' + text } } } })
          send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } })
        }
      }
    })
  `)

  let approvalSignalAborted = false
  let registered = null
  const events = []
  await runKimiStreamTurn({
    runtime: 'agy',
    command: { command: process.execPath, prefixArgs: [mockAcp], shell: false },
    prompt: 'ask approval',
    cwd: dir,
    steerChannel: {
      registerHandler(fn) { registered = fn },
      commitRepromptStep() {},
    },
    onApprovalRequest: ({ signal }) => new Promise((resolve) => {
      // Simulate user steering instead of clicking Allow/Deny
      signal?.addEventListener('abort', () => {
        approvalSignalAborted = true
        resolve('cancel')
      }, { once: true })
      setTimeout(() => {
        void registered?.({ prompt: 'skip command, answer directly', interrupt: true })
      }, 30)
    }),
    signal: AbortSignal.timeout(10000),
    onEvent: ev => events.push(ev),
  })

  assert.equal(approvalSignalAborted, true)
  const text = events.filter(e => e.type === 'text-delta').map(e => e.text).join('')
  assert.equal(text, 'PERM_CANCELLED:cancelled:skip command, answer directly')

  // Ordinary steering must keep the approval open. Merge the two messages
  // only once the user has separately answered the existing approval.
  let sawAbort = false
  const softEvents = []
  await runKimiStreamTurn({
    runtime: 'agy', command: { command: process.execPath, prefixArgs: [mockAcp], shell: false },
    prompt: 'ask approval', cwd: dir, signal: AbortSignal.timeout(7000),
    steerChannel: { registerHandler(fn) { registered = fn } },
    async onApprovalRequest({ signal }) {
      await registered({ prompt: 'first' })
      await registered({ prompt: 'second' })
      await new Promise(resolve => setTimeout(resolve, 80))
      sawAbort = signal.aborted
      return 'reject'
    },
    onEvent: ev => softEvents.push(ev),
  })
  assert.equal(sawAbort, false)
  assert.match(softEvents.filter(e => e.type === 'text-delta').map(e => e.text).join(''), /selected:first\n\nsecond$/)

  // Verify bridge does NOT swallow a late `reprompt` steer that was never committed by the driver
  const bus = createEventBus()
  const session = createMockSession('session-late-reprompt')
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
    events: { dispatch() { return [] } },
    get() { return undefined },
    logger: { warn() {} },
  }
  await executeCliTurnOnAgent({
    ctx,
    agent,
    turn: 1,
    claimedMessages: [{ id: 'u1', source: { kind: 'user' }, content: [{ type: 'text', text: 'first' }] }],
    runtime: 'agy',
    command: 'agy',
    modelSelection: { provider: 'cli-agy', model: 'default' },
    runtimeConfig: {},
    bindingProjectionHandle: null,
    signal: new AbortController().signal,
    runTurnImpl: async ({ steerChannel, onEvent }) => {
      steerChannel.registerHandler(async () => 'reprompt')
      onEvent({ type: 'text-delta', text: 'first done' })
      // Steer races right as the driver exits without committing a reprompt pass
      const lateMsg = { id: 'u-late-1', source: { kind: 'user' }, content: [{ type: 'text', text: 'late steer' }] }
      nextStepQueue.push(lateMsg)
      bus.emit('agent/inbox/inserted', { agent, message: lateMsg })
      await new Promise(r => setImmediate(r))
    },
  })
  // Must remain in nextStepQueue so handleCliPreStep wakes a new turn to actually answer it!
  assert.equal(nextStepQueue.length, 1)
  assert.equal(nextStepQueue[0].id, 'u-late-1')
})

test('Pi RPC steer retries rejected steer as follow-up prompt instead of dropping and stopping', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-pi-steer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const mockPi = join(dir, 'mock-pi.cjs')
  writeFileSync(mockPi, String.raw`
    const { createInterface } = require('node:readline')
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\n')
    let prompts = 0
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.type === 'prompt') {
        prompts += 1
        send({ type: 'response', id: msg.id, command: 'prompt', success: true })
        send({ type: 'agent_start' })
        if (prompts === 1) {
          send({ type: 'message_start', message: { role: 'assistant' } })
          send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'PASS1' } })
          send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'PASS1' }], usage: { input: 500, output: 10 } } })
          // End quickly so an incoming steer races with agent_end and gets rejected
          setTimeout(() => send({ type: 'agent_end' }), 35)
        } else {
          send({ type: 'message_start', message: { role: 'assistant' } })
          send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'FALLBACK_PROMPT:' + msg.message } })
          send({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'FALLBACK_PROMPT:' + msg.message }], usage: { input: 700, output: 20 } } })
          setTimeout(() => send({ type: 'agent_end' }), 20)
        }
      } else if (msg.type === 'steer') {
        // Simulate Pi rejecting steer because agent just finished streaming
        setTimeout(() => {
          send({ type: 'response', id: msg.id, command: 'steer', success: false, error: 'agent is not streaming' })
        }, 40)
      }
    })
  `)

  // Wrap mockPi as a `.cmd` shim on Windows or execute directly via `node` shim
  const shim = process.platform === 'win32' ? join(dir, 'pi.cmd') : mockPi
  if (process.platform === 'win32') {
    writeFileSync(shim, `@ECHO off\r\n"${process.execPath}" "${mockPi}" %*\r\n`)
  }
  let registered = null
  const events = []
  let steered = false
  await runPiRpcTurn({
    command: shim,
    prompt: 'first',
    cwd: dir,
    steerChannel: {
      registerHandler(fn) { registered = fn },
      commitRepromptStep() {},
    },
    signal: AbortSignal.timeout(10000),
    onEvent: (ev) => {
      events.push(ev)
      if (!steered && ev.type === 'text-delta' && ev.text === 'PASS1') {
        steered = true
        void registered?.({ prompt: 'follow up steer' })
      }
    },
  })

  const texts = events.filter(e => e.type === 'text-delta').map(e => e.text).join('|')
  assert.match(texts, /FALLBACK_PROMPT:follow up steer/)
  // After settled, late steer returns 'ignored'
  const lateMode = await registered?.({ prompt: 'too late' })
  assert.equal(lateMode, 'ignored')
})

test('Codex app-server folds boot-time steers, merges fallback steers, and ignores cancelled turn completions', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-codex-steer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const mockCodex = join(dir, 'mock-codex-steer.cjs')
  writeFileSync(mockCodex, String.raw`
    const { createInterface } = require('node:readline')
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\n')
    let turnNum = 0
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { userAgent: 'mock/0.1' } })
      } else if (msg.method === 'thread/start') {
        // Delay thread/start so a boot-time steer arrives first
        setTimeout(() => {
          send({ id: msg.id, result: { thread: { id: 'thr-steer-1' } } })
        }, 120)
      } else if (msg.method === 'turn/start') {
        turnNum += 1
        const tid = 'turn-' + turnNum
        const text = (msg.params?.input || []).map(x => x.text || '').join(' ')
        send({ id: msg.id, result: { turn: { id: tid } } })
        if (turnNum === 1) {
          send({ method: 'item/agentMessage/delta', params: { itemId: 'm1', delta: 'BOOT:' + text } })
          setTimeout(() => send({ method: 'turn/completed', params: { turn: { id: tid, status: 'completed' } } }), 180)
          send({ method: 'thread/tokenUsage/updated', params: { tokenUsage: {
            modelContextWindow: 258400,
            total: { inputTokens: 12000, cachedInputTokens: 8000, outputTokens: 100 },
            last: { inputTokens: 12000, cachedInputTokens: 8000, outputTokens: 100 },
          } } })
        } else {
          // Simulate delayed completion from turn-1 arriving while turn-2 is running!
          setTimeout(() => {
            send({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'interrupted' } } })
          }, 20)
          setTimeout(() => {
            send({ method: 'item/agentMessage/delta', params: { itemId: 'm2', delta: 'FALLBACK:' + text } })
            send({ method: 'turn/completed', params: { turn: { id: tid, status: 'completed' } } })
          }, 80)
        }
      } else if (msg.method === 'turn/steer') {
        // A rejected native steer must queue until the current turn completes.
        send({ id: msg.id, error: { code: -32000, message: 'steer unsupported' } })
      } else if (msg.method === 'turn/interrupt') {
        process.exit(93)
      }
    })
  `)

  let registered = null
  let commits = 0
  const events = []
  let triggeredFallback = false
  const turnPromise = runCliTurn({
    runtime: 'codex',
    command: mockCodex,
    cwd: dir,
    prompt: 'initial codex prompt',
    steerChannel: {
      registerHandler(fn) { registered = fn },
      commitRepromptStep() { commits += 1; return { prompt: '' } },
    },
    signal: AbortSignal.timeout(10000),
    onEvent: (ev) => {
      events.push(ev)
      if (!triggeredFallback && ev.type === 'text-delta' && ev.text.startsWith('BOOT:')) {
        triggeredFallback = true
        // Send TWO rapid fallback steers; both must be merged rather than overwriting each other
        void registered?.({ prompt: 'steer A', imagePaths: [] })
        void registered?.({ prompt: 'steer B', imagePaths: [] })
      }
    },
  })

  await new Promise(r => setTimeout(r, 40))
  await registered?.({ prompt: 'boot codex steer', imagePaths: [] })
  await turnPromise

  const allText = events.filter(e => e.type === 'text-delta').map(e => e.text).join('|')
  assert.match(allText, /BOOT:initial codex prompt/)
  assert.match(allText, /boot codex steer/)
  assert.match(allText, /FALLBACK:steer A/)
  assert.match(allText, /steer B/)
  assert.equal(commits, 2)
  const ctxEv = events.find(e => e.type === 'context')
  assert.equal(ctxEv?.contextWindow, 258400)
  assert.equal(ctxEv?.usedTokens, 12000)
})

test('Claude/Qoder stream-json steer preserves pre-session prompt and executes non-aborted queued steers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-sj-steer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const mockCli = join(dir, 'mock-claude.cjs')
  writeFileSync(mockCli, String.raw`
    const args = process.argv.slice(2)
    const prompt = args[args.length - 1] || ''
    const hasResume = args.includes('--resume')
    if (!hasResume && prompt.includes('pre-init-cancel') && !prompt.includes('redirected task')) {
      // Emit text WITHOUT session_id and stall so steer aborts before session_id arrives
      console.log(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'STALLED' } } }))
      setTimeout(() => {}, 5000)
    } else {
      console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'cl-sess-1' }))
      console.log(JSON.stringify({
        type: 'assistant',
        message: {
          id: 'msg-1',
          content: [{ type: 'text', text: 'OK:' + prompt }],
          usage: { input_tokens: 400, cache_read_input_tokens: 9600, output_tokens: 50 },
        },
      }))
      console.log(JSON.stringify({
        type: 'result',
        usage: { input_tokens: 400, cache_read_input_tokens: 9600, output_tokens: 50 },
        modelUsage: { 'claude-sonnet': { contextWindow: 1000000 } },
      }))
    }
  `)

  let registered = null
  const events = []
  let steered = false
  await runStreamJsonCliTurn({
    runtime: 'claude',
    resolved: { command: process.execPath, prefixArgs: [mockCli], shell: false },
    prompt: 'pre-init-cancel original task',
    cwd: dir,
    steerChannel: {
      registerHandler(fn) { registered = fn },
      commitRepromptStep() {},
    },
    signal: AbortSignal.timeout(10000),
    onEvent: (ev) => {
      events.push(ev)
      if (!steered && ev.type === 'text-delta' && ev.text === 'STALLED') {
        steered = true
        void registered?.({ prompt: 'redirected task', interrupt: true })
      }
    },
  })

  const texts = events.filter(e => e.type === 'text-delta').map(e => e.text).join('|')
  assert.match(texts, /OK:pre-init-cancel original task/)
  assert.match(texts, /redirected task/)
  const ctxEvs = events.filter(e => e.type === 'context')
  assert.ok(ctxEvs.some(e => e.usedTokens === 10000))
  assert.ok(ctxEvs.some(e => e.contextWindow === 1000000))
  assert.equal(await registered?.({ prompt: 'after finish' }), 'ignored')
})

test('ZCode app-server ignores delayed Pass-0 completion after stop timeout so Pass 1 is not killed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-zcode-steer-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  const mockZcode = join(dir, 'mock-zcode-steer.cjs')
  writeFileSync(mockZcode, String.raw`
    const { createInterface } = require('node:readline')
    const send = obj => process.stdout.write(JSON.stringify(obj) + '\n')
    let sends = 0
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'session/create') {
        send({ id: msg.id, result: { session: { sessionId: 'z-steer-1' }, settings: { model: { available: [{ ref: { providerId: 'p', modelId: 'm' }, contextWindow: 128000 }] } } } })
      } else if (msg.method === 'session/subscribe') {
        send({ id: msg.id, result: { ok: true } })
      } else if (msg.method === 'session/send') {
        sends += 1
        send({ id: msg.id, result: { ok: true } })
        if (sends === 1) {
          send({ method: 'session/event', params: { type: 'model.streaming', payload: { kind: 'text_delta', delta: 'ZPASS1' } } })
        } else {
          // Delayed turn.completed from Pass 1 arrives AFTER Pass 2 starts!
          // Without pendingLateCompletionsToIgnore, this would kill Pass 2 before 220ms!
          setTimeout(() => {
            send({ method: 'session/event', params: { type: 'turn.completed', payload: { response: 'LATE_PASS1' } } })
          }, 40)
          setTimeout(() => {
            send({ method: 'session/event', params: { type: 'model.streaming', payload: { kind: 'text_delta', delta: 'ZPASS2:' + msg.params.content } } })
            send({ method: 'session/event', params: { type: 'turn.completed', payload: { response: 'ZPASS2:' + msg.params.content } } })
          }, 220)
        }
      } else if (msg.method === 'session/stop') {
        // Delay stop past steerStopTimeoutMs (80ms) to force overlap
        send({ id: msg.id, result: { ok: true } })
      }
    })
  `)

  let registered = null
  const events = []
  let steered = false
  await runZcodeAppServerTurn({
    resolved: { command: process.execPath, prefixArgs: [mockZcode], shell: false },
    prompt: 'zcode first',
    cwd: dir,
    steerStopTimeoutMs: 80,
    steerChannel: {
      registerHandler(fn) { registered = fn },
      commitRepromptStep() {},
    },
    signal: AbortSignal.timeout(10000),
    onEvent: (ev) => {
      events.push(ev)
      if (!steered && ev.type === 'text-delta' && ev.text === 'ZPASS1') {
        steered = true
        void registered?.({ prompt: 'zcode steered', interrupt: true })
      }
    },
  })

  const texts = events.filter(e => e.type === 'text-delta').map(e => e.text).join('|')
  assert.match(texts, /ZPASS2:zcode steered/)
  assert.ok(!texts.includes('LATE_PASS1'))
  assert.ok(events.some(e => e.type === 'context' && e.contextWindow === 128000))
})

test('bridge emits request/context and per-step delta usage so DSH ContextMeter & billing are both exact', async () => {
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
    get: (name) => name === 'llm'
      ? { resolveModelInfo: async () => ({ context: { contextWindow: 272_000 } }) }
      : undefined,
    logger: { warn() {}, info() {} },
  }

  // Case 1: Multi-step Codex turn with cumulative usage per step + live modelContextWindow update
  const agent1 = mkAgent('ctx-multi-step')
  agent1.session.append('turn/start', { turn: 1 })
  await executeCliTurnOnAgent({
    ctx: fakeCtx,
    agent: agent1,
    turn: 1,
    claimedMessages: [{ id: 'u1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'check repo' }] }],
    runtime: 'codex',
    command: 'codex',
    modelSelection: { provider: 'cli-codex', model: 'gpt-6.3-astra' },
    runtimeConfig: {},
    bindingProjectionHandle: { stateOf: () => ({ sessions: {}, activeRuntime: null }) },
    signal: new AbortController().signal,
    runTurnImpl: async ({ onEvent }) => {
      // Step 1: tool call + usage (total 40k prompt: 10k uncached + 30k cached, 100 out)
      onEvent({ type: 'context', contextWindow: 258_400, usedTokens: 40_000 })
      onEvent({ type: 'usage', inputTokens: 40_000, cacheReadTokens: 30_000, outputTokens: 100, inputTokensIncludesCache: true, cumulative: true })
      onEvent({ type: 'tool-start', callId: 'tc1', name: 'bash', argumentsJson: '{"cmd":"ls"}' })
      onEvent({ type: 'tool-end', callId: 'tc1', name: 'bash', output: 'ok', isError: false })
      // Step 2: final answer + cumulative usage (step 2 added 45k prompt: 5k uncached + 40k cached, 200 out)
      onEvent({ type: 'context', contextWindow: 258_400, usedTokens: 45_000 })
      onEvent({ type: 'usage', inputTokens: 85_000, cacheReadTokens: 70_000, outputTokens: 300, inputTokensIncludesCache: true, cumulative: true })
      onEvent({ type: 'text-delta', text: 'All checked.' })
    },
  })
  agent1.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

  const evs1 = agent1.session.snapshotEvents()
  const reqCtxs = evs1.filter(e => e.type === 'request/context')
  assert.equal(reqCtxs.length, 2)
  assert.equal(reqCtxs[0].data.contextWindow, 272_000)
  assert.equal(reqCtxs[1].data.contextWindow, 258_400)

  const assistantMsgs = evs1.filter(e => e.type === 'assistant/message')
  assert.equal(assistantMsgs.length, 2)
  // Step 1 committed its own 40k prompt (10k uncached + 30k cached)
  assert.equal(assistantMsgs[0].data.usage.inputTokens, 10_000)
  assert.equal(assistantMsgs[0].data.usage.cacheReadTokens, 30_000)
  assert.equal(assistantMsgs[0].data.usage.outputTokens, 100)
  // Step 2 committed ONLY Step 2's 45k prompt (5k uncached + 40k cached) -> ContextMeter sees 45k, NOT 85k!
  assert.equal(assistantMsgs[1].data.usage.inputTokens, 5_000)
  assert.equal(assistantMsgs[1].data.usage.cacheReadTokens, 40_000)
  assert.equal(assistantMsgs[1].data.usage.outputTokens, 200)
  // Total billed across the turn = 15k uncached + 70k cached + 300 output = exact 85k + 300!
  const sumPrompt = assistantMsgs.reduce((s, m) => s + m.data.usage.inputTokens + (m.data.usage.cacheReadTokens || 0), 0)
  assert.equal(sumPrompt, 85_000)

  // Case 2: ACP agent emitting ONLY `usage_update { used, size }` without usage breakdown
  const acpParsed = []
  const acpHandler = createKimiAcpUpdateHandler(e => acpParsed.push(e), { runtime: 'agy' })
  acpHandler.handle({ sessionUpdate: 'usage_update', used: 36_500, size: 1_048_576 })
  assert.deepEqual(acpParsed, [{ type: 'context', contextWindow: 1_048_576, usedTokens: 36_500 }])

  const agent2 = mkAgent('ctx-acp-used-only')
  agent2.session.append('turn/start', { turn: 1 })
  await executeCliTurnOnAgent({
    ctx: fakeCtx,
    agent: agent2,
    turn: 1,
    claimedMessages: [{ id: 'u2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'hi' }] }],
    runtime: 'agy',
    command: 'agy',
    modelSelection: { provider: 'cli-agy', model: 'default' },
    runtimeConfig: {},
    bindingProjectionHandle: { stateOf: () => ({ sessions: {}, activeRuntime: null }) },
    signal: new AbortController().signal,
    runTurnImpl: async ({ onEvent }) => {
      onEvent({ type: 'context', contextWindow: 1_048_576, usedTokens: 36_500 })
      onEvent({ type: 'text-delta', text: 'hello' })
    },
  })
  agent2.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const evs2 = agent2.session.snapshotEvents()
  const latestReqCtx2 = evs2.filter(e => e.type === 'request/context').at(-1)
  assert.equal(latestReqCtx2.data.contextWindow, 1_048_576)
  const msg2 = evs2.find(e => e.type === 'assistant/message')
  assert.equal(msg2.data.usage.inputTokens, 36_500)

  // Verify Claude/Qoder stream-json deduplicates assistant message.id usage
  const sjEvents = []
  const sj = createStreamJsonEventHandler(e => sjEvents.push(e))
  sj.handle({ type: 'assistant', message: { id: 'm-dup', content: [{ type: 'thinking', thinking: 'hmm' }], usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 10 } } })
  sj.handle({ type: 'assistant', message: { id: 'm-dup', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 20 } } })
  assert.equal(sjEvents.filter(e => e.type === 'usage').length, 1)

  // Verify client.js surfaces `contextPressure` in SessionCostPill
  const clientSrc = readFileSync(join(PLUGIN_DIR, 'client.js'), 'utf8')
  assert.ok(clientSrc.includes("useProjection('contextPressure')"))
  assert.ok(clientSrc.includes('当前上下文'))
})
