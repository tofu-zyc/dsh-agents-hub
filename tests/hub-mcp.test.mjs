import test from 'node:test'
import assert from 'node:assert/strict'
import { HubMcpServer } from '../hub-mcp.js'

test('MCP / Pi stream whitespace while waiting and release pending calls on cancellation', async t => {
  const hub = new HubMcpServer({ heartbeatMs: 12 })
  t.after(() => hub.close())
  const stopped = []
  const wait = (signal, id) => new Promise(resolve => {
    signal.addEventListener('abort', () => { stopped.push(id); resolve({ cancelled: true }) }, { once: true })
  })
  const scope = await hub.openTurnScope({
    onUserQuestion: ({ signal }) => wait(signal, 'question'),
    callDshTool: (_, signal) => wait(signal, 'tool'),
  })
  const post = (url, body) => fetch(url, {
    method: 'POST', headers: { authorization: 'Bearer ' + scope.token, 'content-type': 'application/json' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(4000),
  })
  const response = await post(scope.mcpUrl, {
    jsonrpc: '2.0', id: 7, method: 'tools/call', params: {
      name: 'ask_user_question', arguments: { questions: [{ id: 'q', question: 'test' }] },
    },
  })
  const pi = await post(scope.rpcUrl, { tool: 'dsh_call_tool', arguments: { name: 'long' } })
  assert.deepEqual(stopped, [])
  const cancel = await post(scope.mcpUrl, { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } })
  assert.equal(cancel.status, 202)
  const json = await response.json()
  assert.equal(JSON.parse(json.result.content[0].text).cancelled, true)
  assert.deepEqual(stopped, ['question'])
  scope.dispose()
  assert.equal((await pi.json()).value.cancelled, true)
  assert.deepEqual(stopped, ['question', 'tool'])
})

test('HubMcpServer authenticates per-turn tokens and serves MCP + thin /rpc tools cleanly', async () => {
  const hub = new HubMcpServer()
  try {
    let delegated = null
    const scope = await hub.openTurnScope({
      runtime: 'agy',
      cwd: 'D:/program/test',
      depth: 0,
      onUserQuestion: async ({ questions }) => ({
        cancelled: false,
        answersById: { [questions[0].id || 'q1']: ['Option B', 'Custom note'] },
      }),
      listAgents: async ({ callerRuntime }) => ({
        agents: [
          { agent: 'agy', isSelf: callerRuntime === 'agy', models: [{ id: 'gemini-4-neon', name: 'Gemini Neon' }] },
          { agent: 'kimi', isSelf: false, models: [{ id: 'lab/deepseek-v4.1-flash', name: 'deepseek-v4.1-flash' }] },
        ],
      }),
      delegate: async (req) => {
        delegated = req
        return { workerId: 'wk-test1234', agent: req.agent, output: 'DELEGATED_OK', deliverables: [] }
      },
    })

    // 1. Missing/invalid token must return 401
    const unauth = await fetch(scope.mcpUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    })
    assert.equal(unauth.status, 401)

    const mcpPost = async (body) => {
      const r = await fetch(scope.mcpUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${scope.token}`,
        },
        body: JSON.stringify(body),
      })
      return { status: r.status, json: r.status === 200 ? await r.json() : null }
    }

    // 2. MCP initialize & tools/list
    const init = await mcpPost({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } })
    assert.equal(init.status, 200)
    assert.equal(init.json.result.serverInfo.name, 'dsh-hub')

    const list = await mcpPost({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    const names = list.json.result.tools.map(t => t.name)
    assert.deepEqual(names, [
      'ask_user_question',
      'hub_list_agents',
      'hub_delegate',
      'hub_wait',
      'hub_message',
      'dsh_list_tools',
      'dsh_call_tool',
      'hub_team_tasks',
    ])

    // 3. MCP tools/call: ask_user_question
    const ask = await mcpPost({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'ask_user_question',
        arguments: { questions: [{ id: 'q1', question: 'Pick one', options: [{ label: 'Option A' }, { label: 'Option B' }] }] },
      },
    })
    assert.equal(ask.json.result.isError, false)
    const askPayload = JSON.parse(ask.json.result.content[0].text)
    assert.deepEqual(askPayload.answers.q1, ['Option B', 'Custom note'])

    // 4. MCP tools/call: hub_delegate
    const del = await mcpPost({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'hub_delegate',
        arguments: { agent: 'kimi', model: 'lab/deepseek-v4.1-flash', task: 'Write helper' },
      },
    })
    assert.equal(del.json.result.isError, false)
    assert.equal(delegated.agent, 'kimi')
    assert.equal(delegated.depth, 1)
    assert.equal(JSON.parse(del.json.result.content[0].text).workerId, 'wk-test1234')

    // 5. Thin /rpc endpoint (used by Pi extension)
    const rpcRes = await fetch(scope.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${scope.token}` },
      body: JSON.stringify({ tool: 'hub_list_agents', arguments: {} }),
    })
    const rpcJson = await rpcRes.json()
    assert.equal(rpcJson.ok, true)
    assert.equal(rpcJson.value.agents.length, 2)

    // 6. Disposing scope immediately revokes token
    scope.dispose()
    const revoked = await fetch(scope.rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${scope.token}` },
      body: JSON.stringify({ tool: 'hub_list_agents', arguments: {} }),
    })
    assert.equal(revoked.status, 401)
  } finally {
    hub.close()
  }
})
