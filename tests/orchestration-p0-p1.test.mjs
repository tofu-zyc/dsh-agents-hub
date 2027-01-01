import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HubMcpServer, normalizeHubToolName } from '../hub-mcp.js'
import { buildCrossAgentHandoff } from '../handoff.js'
import { createWorkerWorktree, summarizeWorktreeChanges, removeWorkerWorktree } from '../worktree.js'
import { createHubOrchestrator } from '../orchestrator.js'

test('same worker names are local to the parent, including waits, resume and interrupt', async t => {
  const hubMcp = new HubMcpServer()
  t.after(() => hubMcp.close())
  const interrupted = []
  const agentCtx = { agent: { id: 'B' } }
  const ctx = { get: () => ({ interrupt: id => interrupted.push(id) }) }
  const hub = createHubOrchestrator({ ctx, hubMcp, getRuntimeConfig: () => ({}) })
  for (const id of ['A', 'B']) {
    hubMcp.saveWorker(id, {
      parentSessionId: id, childSessionId: id + '-child', name: 'review', runtime: 'kimi',
      status: 'completed', lastResult: { workerId: id, output: id },
    })
  }
  const result = await hub.waitWorkers({ workerIds: ['review', 'A', 'A-child'], agentCtx })
  assert.deepEqual(result.completed.map(r => r.output), ['B'])
  await hub.messageWorker({ workerId: 'review', interrupt: true, agentCtx })
  assert.deepEqual(interrupted, ['B-child'])
  await assert.rejects(hub.delegateToAgent({ workerId: 'A', task: 'resume', agent: 'kimi', agentCtx }), /Unknown worker/)
  const disabled = createHubOrchestrator({ ctx, hubMcp, isRuntimeEnabled: () => false })
  await assert.rejects(disabled.delegateToAgent({ task: 'new', agent: 'kimi', agentCtx }), /disabled/)
})

test('wait any uses an existing completion, cleans up abort listeners and retains live workers', async t => {
  const hubMcp = new HubMcpServer()
  t.after(() => hubMcp.close())
  const signal = new AbortController().signal
  const agentCtx = { agent: { id: 'parent' }, signal }
  const hub = createHubOrchestrator({ hubMcp })
  hubMcp.saveWorker('done', { parentSessionId: 'parent', lastResult: { workerId: 'done' } })
  const { promise, resolve } = Promise.withResolvers()
  hubMcp.saveWorker('live', { parentSessionId: 'parent', status: 'running', pendingPromise: promise })
  const timer = setTimeout(() => resolve({ workerId: 'live' }), 100)
  t.after(() => clearTimeout(timer))
  const result = await hub.waitWorkers({ workerIds: ['done', 'live'], mode: 'any', agentCtx })
  assert.deepEqual(result.completed, [{ workerId: 'done' }])
  assert.deepEqual(result.stillRunning.map(w => w.workerId), ['live'])
  assert.equal(result.timedOut, false)
  resolve({ workerId: 'live' })
  await hub.waitWorkers({ workerIds: ['live'], agentCtx })
  assert.equal(getEventListeners(signal, 'abort').length, 0)
  for (let i = 0; i < 205; i++) hubMcp.saveWorker(String(i), { status: 'completed' })
  assert.equal(hubMcp.getWorker('live').pendingPromise, promise)
})

test('resume handles fast completion, send failure and cancellation without a stuck worker', async t => {
  const hubMcp = new HubMcpServer()
  t.after(() => hubMcp.close())
  const agent = { id: 'parent' }
  const ctl = new AbortController()
  const listeners = new Map()
  const subagents = { startActivation() {}, async sendMessage() {} }
  const ctx = {
    agents: new Map([[agent.id, agent]]),
    get: key => key === 'subagents' ? subagents : null,
    on(key, fn) { listeners.set(key, fn); return () => listeners.delete(key) },
  }
  const hub = createHubOrchestrator({ ctx, hubMcp, getRuntimeConfig: () => ({}) })
  hubMcp.saveWorker('wk', { kind: 'subagent', runtime: 'kimi', parentSessionId: agent.id, childSessionId: 'child' })
  const resume = signal => hub.delegateToAgent({ workerId: 'wk', task: 'resume', agent: 'kimi', agentCtx: { agent, signal } })
  const pending = resume(ctl.signal)
  ctl.abort()
  await assert.rejects(pending, /Aborted/)
  const waited = await hub.waitWorkers({ workerIds: ['wk'], agentCtx: { agent } })
  assert.equal(waited.completed[0].status, 'aborted')
  assert.equal(hubMcp.getWorker('wk').pendingPromise, null)
  subagents.sendMessage = async () => { throw new Error('offline') }
  await assert.rejects(resume(), /offline/)
  assert.equal(hubMcp.getWorker('wk').status, 'error')
  subagents.sendMessage = async () => listeners.get('session/event')({ id: 'child' }, { type: 'turn/end' })
  assert.equal((await resume()).status, 'completed')
  assert.equal(listeners.size, 0)
})

test('normalizeHubToolName strips MCP server prefixes cleanly', () => {
  assert.equal(normalizeHubToolName('hub_delegate'), 'hub_delegate')
  assert.equal(normalizeHubToolName('mcp__dsh_hub__hub_delegate'), 'hub_delegate')
  assert.equal(normalizeHubToolName('dsh_hub/dsh_call_tool'), 'dsh_call_tool')
  assert.equal(normalizeHubToolName('dsh-hub:hub_team_tasks'), 'hub_team_tasks')
  assert.equal(normalizeHubToolName('bash'), 'bash')
})

test('buildCrossAgentHandoff injects prior turns only on cross-agent switch or cold thread', () => {
  const session = {
    snapshotEvents: () => [
      {
        type: 'user/message',
        data: { id: 'u1', content: [{ type: 'text', text: '帮我写一个贪吃蛇网页' }] },
      },
      {
        type: 'assistant/message',
        data: {
          message: {
            source: { provider: 'lab', model: 'deepseek-v4.1-flash' },
            content: [{ type: 'text', text: '好的，已经创建了 snake.html 基础版本。' }],
          },
        },
      },
      {
        type: 'deliverables/presented',
        data: { files: [{ path: 'D:/program/test/snake.html', description: '新建' }] },
      },
      {
        type: 'user/message',
        data: { id: 'u2', content: [{ type: 'text', text: '把配色改成深色霓虹风' }] },
      },
    ],
  }

  // Same runtime with existing external thread -> no handoff needed
  const skipped = buildCrossAgentHandoff({
    session,
    targetRuntime: 'kimi',
    previousRuntime: 'kimi',
    hasExternalSession: true,
    claimedMessageIds: new Set(['u2']),
  })
  assert.equal(skipped, null)

  // Switched from DSH native to Kimi -> generates clean handoff excluding current claimed u2
  const handoff = buildCrossAgentHandoff({
    session,
    targetRuntime: 'kimi',
    previousRuntime: null,
    hasExternalSession: false,
    claimedMessageIds: new Set(['u2']),
  })
  assert.ok(handoff)
  assert.match(handoff, /<dsh-context-handoff from="DSH 原生" to="Kimi CLI">/)
  assert.match(handoff, /帮我写一个贪吃蛇网页/)
  assert.match(handoff, /snake\.html/)
  assert.doesNotMatch(handoff, /把配色改成深色霓虹风/)
})

test('Git worktree helper creates isolated branch, hides .dsh-worktrees, summarizes diff, and cleans up', async () => {
  const repoDir = mkdtempSync(join(tmpdir(), 'dsh-wt-test-'))
  try {
    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' })
    writeFileSync(join(repoDir, 'app.txt'), 'hello\n', 'utf8')
    execFileSync('git', ['add', 'app.txt'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })

    const wt = await createWorkerWorktree({ cwd: repoDir, workerName: 'Kimi UI' })
    assert.ok(wt.branch.startsWith('dsh-worker/kimi-ui-'))
    assert.ok(wt.worktreePath.includes('.dsh-worktrees'))

    // Main repo working tree stays clean because .dsh-worktrees/ was added to .git/info/exclude
    const mainStatus = execFileSync('git', ['status', '--short'], { cwd: repoDir, encoding: 'utf8' }).trim()
    assert.equal(mainStatus, '')

    // Edit file inside isolated worktree
    writeFileSync(join(wt.worktreePath, 'app.txt'), 'hello from kimi\n', 'utf8')
    assert.equal(readFileSync(join(repoDir, 'app.txt'), 'utf8'), 'hello\n')

    const summary = await summarizeWorktreeChanges(wt.worktreePath, wt.baseRef)
    assert.ok(summary.changedFiles.some(l => l.includes('app.txt')))

    execFileSync('git', ['commit', '-am', 'worker changes'], { cwd: wt.worktreePath, stdio: 'ignore' })
    writeFileSync(join(wt.worktreePath, 'new.txt'), 'untracked')
    const committed = await summarizeWorktreeChanges(wt.worktreePath, wt.baseRef)
    assert.match(committed.diffStat, /app\.txt/)
    assert.ok(committed.changedFiles.some(line => line.includes('app.txt')))
    assert.ok(committed.changedFiles.includes('?? new.txt'))

    await removeWorkerWorktree(wt)
  } finally {
    rmSync(repoDir, { recursive: true, force: true })
  }
})

test('createHubOrchestrator spawns native DSH live subagents (sync, async, wait, message, interrupt), bridges MCP tools, and operates Agent Teams', async () => {
  const hubMcp = new HubMcpServer()
  const listeners = { 'session/event': [], 'agent/disposed': [] }
  const startedSpecs = []
  const sentMessages = []
  const interrupted = []
  let teamEnabled = false
  const teamTasks = []

  const parentAgent = {
    id: 'session-parent-1',
    session: { id: 'session-parent-1', header: { cwd: 'D:/program/test' } },
    model: { current: () => ({ provider: 'cli-agy', model: 'gemini-4-neon' }) },
  }

  let childCounter = 0
  const childResolvers = new Map()
  const mockSubagents = {
    rootOf: () => parentAgent,
    resolveName: async (_caller, name) => `resolved-${name}`,
    startActivation: async (spec) => {
      startedSpecs.push(spec)
      childCounter += 1
      const childId = `session-child-${childCounter}`
      let resolveResult
      const result = new Promise((r) => { resolveResult = r })
      childResolvers.set(childId, resolveResult)
      return {
        childId,
        name: spec.name || `agent-${childCounter}`,
        messageId: `msg-${childCounter}`,
        result,
        dispose: async () => {},
      }
    },
    sendMessage: async (_sender, targetId, content) => {
      sentMessages.push({ targetId, content })
      return 'msg-follow'
    },
    interrupt: (targetId) => {
      interrupted.push(targetId)
    },
  }

  const mockTools = {
    getAll: () => [
      { name: 'bash', description: 'Run shell', parameters: {} },
      { name: 'hub_delegate', description: 'Delegate', parameters: {} },
      { name: 'mcp_github_list_issues', description: 'List GitHub issues via MCP', parameters: { repo: { type: 'string' } } },
    ],
    execute: async ({ calls }) => ({
      results: [{
        message: { content: [{ type: 'text', text: `OK:${calls[0].name}:${calls[0].arguments}` }], isError: false },
      }],
    }),
  }

  const mockMcpManager = {
    list: () => [{ name: 'github', configured: true, status: { state: 'connected', toolCount: 3 } }],
  }

  const mockAgentTeams = {
    isEnabled: () => teamEnabled,
    setEnabled: async (_root, enabled) => { teamEnabled = enabled },
    listTasks: () => teamTasks,
    createTask: async (_caller, req) => {
      const t = { id: `task-${teamTasks.length + 1}`, revision: 1, status: 'pending', ready: true, blockedBy: [], writeScopes: [], writeScopeWarnings: [], ...req }
      teamTasks.push(t)
      return t
    },
    getTask: (_caller, id) => teamTasks.find(t => t.id === id),
    updateTask: async (_caller, req) => {
      const t = teamTasks.find(x => x.id === req.taskId)
      t.revision += 1
      if (req.action === 'complete') t.status = 'completed'
      if (req.owner) t.ownerId = req.owner
      return t
    },
  }

  const ctx = {
    config: { bridgeDshTools: true },
    agents: new Map([[parentAgent.id, parentAgent]]),
    llm: { listProviders: () => [{ id: 'lab' }], listModels: async () => [{ provider: 'lab', id: 'deepseek-v4.1-flash', name: 'DeepSeek' }] },
    get: (key) => {
      if (key === 'subagents') return mockSubagents
      if (key === 'tools') return mockTools
      if (key === 'mcpManager') return mockMcpManager
      if (key === 'agentTeams') return mockAgentTeams
      return null
    },
    on: (ev, fn) => {
      if (listeners[ev]) listeners[ev].push(fn)
      return () => {}
    },
  }

  const orchestrator = createHubOrchestrator({
    ctx,
    hubMcp,
    rpcService: { quotaCache: null },
    ledger: { recordSessionEvent: () => {} },
    adapterByRuntime: new Map(),
    getEnabledRuntimes: () => ['codex', 'kimi', 'pi', 'agy'],
    getRuntimeConfig: () => ({ enabled: true }),
    getCommand: (r) => r,
    getCustomPricing: () => [],
    isDshToolBridgeEnabled: () => true,
    readDshSessionPermissions: () => ({ preset: 'workspace-write', planActive: false }),
  })

  try {
    const agents = await orchestrator.listAgents({ callerRuntime: 'codex', parentSessionId: parentAgent.id })
    assert.equal(agents.agents.find(a => a.agent === 'dsh').models[0].id, 'lab/deepseek-v4.1-flash')

    // 1. Async live DSH subagent spawn + hub_wait
    const asyncLaunch = await orchestrator.delegateToAgent({
      agent: 'kimi',
      name: 'kimi-ui',
      model: 'lab/deepseek-v4.1-flash',
      task: 'Build UI component',
      async: true,
      agentCtx: { agent: parentAgent, cwd: 'D:/program/test' },
    })
    assert.equal(asyncLaunch.status, 'running')
    assert.equal(asyncLaunch.childSessionId, 'session-child-1')
    assert.equal(asyncLaunch.name, 'kimi-ui')
    assert.equal(startedSpecs[0].agentOptions.provider, 'cli-kimi')
    assert.equal(startedSpecs[0].agentOptions.model, 'lab/deepseek-v4.1-flash')

    // Settle child 1
    childResolvers.get('session-child-1')({
      stopReason: 'completed',
      output: [{ type: 'text', text: 'UI_COMPONENT_DONE' }],
    })
    const waited = await orchestrator.waitWorkers({
      workerIds: ['kimi-ui'],
      agentCtx: { agent: parentAgent },
    })
    assert.equal(waited.completed.length, 1)
    assert.equal(waited.completed[0].output, 'UI_COMPONENT_DONE')

    // 2. Interrupt worker via hub_message
    const stopRes = await orchestrator.messageWorker({
      workerId: 'kimi-ui',
      interrupt: true,
      agentCtx: { agent: parentAgent },
    })
    assert.equal(stopRes.interrupted, true)
    assert.deepEqual(interrupted, ['session-child-1'])

    // 3. DSH MCP Manager tool discovery & bridged invocation
    const listed = await orchestrator.listDshTools({ agentCtx: { agent: parentAgent } })
    assert.equal(listed.mcpServers.length, 1)
    assert.equal(listed.mcpServers[0].name, 'github')
    assert.deepEqual(listed.tools.map(t => t.name), ['mcp_github_list_issues'])

    const called = await orchestrator.callDshTool({
      name: 'mcp_github_list_issues',
      arguments: { repo: 'deepseek/dsh' },
      agentCtx: { agent: parentAgent },
    })
    assert.equal(called.isError, false)
    assert.match(called.output, /mcp_github_list_issues/)

    // 4. Native DSH Agent Teams shared task board
    const createdTask = await orchestrator.handleTeamTasks({
      action: 'create',
      subject: 'Design API',
      description: 'Define REST endpoints',
      agentCtx: { agent: parentAgent },
    })
    assert.equal(createdTask.enabled, true)
    assert.equal(createdTask.task.id, 'task-1')

    const updatedTask = await orchestrator.handleTeamTasks({
      action: 'update',
      taskId: 'task-1',
      updateAction: 'reassign',
      owner: 'kimi-ui',
      agentCtx: { agent: parentAgent },
    })
    assert.equal(updatedTask.task.owner, 'session-child-1')
  } finally {
    hubMcp.close()
  }
})
