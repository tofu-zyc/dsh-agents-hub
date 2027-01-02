import assert from 'node:assert/strict'
import test from 'node:test'
import './test-runtime.mjs'
import { modelLaunch, MODEL_ALIAS } from '../model-launch.js'
import { nativeModels, parseRoute, routeId } from '../model-routes.js'

const { openModelGateway, runWithModelGateway } = await import('../model-gateway.js')
const { CliVirtualLlmAdapter } = await import('../index.js')
const { readSessionBinding, executeCliTurnOnAgent } = await import('../bridge.js')

const route = { provider: 'lab', model: 'vendor/model+1' }
const id = routeId(route.provider, route.model)
const entry = { provider: route.provider, id: route.model, name: 'Lab model', inputModalities: ['text'] }
const tools = [{ name: 'lookup', description: 'Read', parameters: { type: 'object', properties: {} } }]
const user = { role: 'user', content: 'test' }
const usage = { inputTokens: 5, cacheReadTokens: 2, cacheWriteTokens: 3, outputTokens: 4 }
function fake(stream) {
  return {
    listProviders: () => [{ id: 'cli-codex' }, { id: 'lab' }, { id: 'broken' }],
    async listModels(p) {
      if (p === 'broken') throw Error('offline')
      assert.equal(p, 'lab')
      return [entry]
    },
    async resolveModelInfo(provider, model) {
      assert.deepEqual({ provider, model }, route)
      return { ...entry, reasoning: { efforts: [{ id: 'off', name: 'Off' }] }, context: { contextWindow: 65536 } }
    },
    stream: stream ?? (async function* () {
      yield { type: 'block-start', blockType: 'text', index: 0 }
      yield { type: 'text-delta', index: 0, text: 'ok' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
      yield { type: 'usage', usage }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }),
  }
}
async function start(t, llm, args = {}) {
  const gateway = await openModelGateway({ llm, route, sessionId: 's', ...args })
  t.after(() => gateway.dispose())
  return gateway
}
function post(g, path, body, headers = { authorization: 'Bearer ' + g.token }) {
  return fetch(g.url + '/v1/' + path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL_ALIAS, ...body }), signal: AbortSignal.timeout(4000) })
}
test('DSH route IDs are reversible, skip virtual providers and resolve only the real model metadata', async () => {
  const llm = fake()
  assert.deepEqual(parseRoute(id, 'codex'), route)
  assert.equal(parseRoute('native/models', 'codex'), null)
  for (const bad of ['dsh:', 'dsh:cli-pi/model', 'dsh:lab/', 'dsh:lab/a/b', 'dsh:%/x']) {
    assert.throws(() => parseRoute(bad, 'codex'))
  }
  assert.throws(() => parseRoute(id, 'kimi'))
  assert.deepEqual(await nativeModels(llm), [entry])
  for (const runtime of ['codex', 'pi', 'claude', 'opencode', 'kimi']) {
    const provider = 'cli-' + runtime
    const adapter = new CliVirtualLlmAdapter(runtime, () => ({}), llm)
    adapter.listCliModels = async () => [{ id: 'native', provider }]
    const list = await adapter.listModels(provider)
    assert.equal(list[0].id, 'native')
    if (runtime === 'kimi') { assert.equal(list.length, 1); continue }
    assert.equal(list[1].id, id)
    const info = await adapter.resolveModel(provider, id)
    assert.equal(info.context.contextWindow, 65536)
    assert.equal(info.reasoning.efforts[0].id, 'off')
    assert.deepEqual(info.inputModalities, ['text'])
  }
})
test('child overrides are private, never edit a global env or expose a key in arguments', () => {
  const env = Object.freeze({ PATH: 'path', LAB_API_KEY: 'lab-key', DSH_HUB_TOKEN: 'mcp', http_proxy: 'proxy', no_proxy: 'internal' })
  for (const runtime of ['codex', 'pi', 'claude', 'opencode']) {
    const gw = { token: 'fixture-only', url: 'http://127.0.0.1:1234' }
    const { env: child, args, model } = modelLaunch(runtime, gw, env)
    assert.equal(child.LAB_API_KEY, undefined)
    assert.equal(child.DSH_HUB_TOKEN, undefined)
    assert.equal(child.DSH_MODEL_TOKEN, gw.token)
    assert.ok(!args.join('').includes(gw.token))
    assert.match(child.NO_PROXY, /127\.0\.0\.1/)
    assert.ok(model.endsWith(MODEL_ALIAS))
    if (runtime === 'codex') assert.ok(args.includes('model_providers.dsh_hub.requires_openai_auth=false'))
    if (runtime === 'claude') assert.equal(child.ANTHROPIC_BASE_URL, gw.url)
    if (runtime === 'opencode') assert.equal(JSON.parse(child.OPENCODE_CONFIG_CONTENT).model, model)
    if (runtime === 'pi') assert.equal(JSON.parse(child.DSH_MODEL_PI).baseUrl, gw.url + '/v1')
    assert.equal(modelLaunch(runtime, null, env).env, env)
  }
})
test('Claude Code output limit follows the routed model and stays inside the CLI ceiling', () => {
  const base = { token: 'fixture-only', url: 'http://127.0.0.1:1234' }
  const limit = (gw, runtime = 'claude', env = {}) => modelLaunch(runtime, gw, env).env.CLAUDE_CODE_MAX_OUTPUT_TOKENS
  assert.equal(limit(base), undefined)
  assert.equal(limit({ ...base, maxTokens: 64_000 }), '64000')
  assert.equal(limit({ ...base, maxTokens: 200_000 }), '128000')
  assert.equal(limit({ ...base, maxTokens: 0 }), undefined)
  assert.equal(limit({ ...base, maxTokens: 32_000.5 }), undefined)
  assert.equal(limit({ ...base, maxTokens: 64_000 }, 'codex'), undefined)
  const env = Object.freeze({ CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000' })
  const launched = modelLaunch('claude', { ...base, maxTokens: 64_000 }, env)
  assert.equal(env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, '32000')
  assert.equal(launched.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, '32000')
  assert.equal(limit({ ...base, maxTokens: 8192 }, 'claude', env), '8192')
  const fromEnv = value => limit(base, 'claude', { CLAUDE_CODE_MAX_OUTPUT_TOKENS: value })
  assert.equal(fromEnv('64000'), '64000')
  assert.equal(fromEnv('999999'), '128000')
  for (const value of ['0', '-1', '3e4', '3000.9', '4096oops', '']) assert.equal(fromEnv(value), undefined)
  assert.equal(limit({ ...base, maxTokens: 64000 }, 'claude', { claude_code_max_output_tokens: '8192' }), '8192')
  assert.equal(modelLaunch('claude', null, env).env, env)
})
test('Claude Messages gateway applies the same user/model cap even for an oversized or absent request limit', async () => {
  const seen = []
  const llm = fake(async function* (opts) {
    seen.push(opts.maxTokens)
    yield* fake().stream()
  })
  llm.resolveModelInfo = async () => ({ ...entry, defaultMaxTokens: 64_000 })
  const env = Object.freeze({ CLAUDE_CODE_MAX_OUTPUT_TOKENS: '8192' })
  await runWithModelGateway({ llm }, { runtime: 'claude', model: id, env, onEvent() {} }, async ({ modelGateway }) => {
    assert.equal(modelLaunch('claude', modelGateway, env).env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, '8192')
    for (const max_tokens of [128_000, undefined, 1024]) {
      const r = await post(modelGateway, 'messages', { messages: [user], max_tokens })
      assert.equal((await r.json()).stop_reason, 'end_turn')
    }
  })
  assert.deepEqual(seen, [8192, 8192, 1024])
})

test('Claude output limits retain partial text as interrupted with a useful error, including on a native turn', async () => {
  const { Session } = await import('@deepseek-ai/dsh-session-store')
  for (const model of [id, 'sonnet']) {
    const events = []
    const session = Session.fromData({
      header: { id: 'limit', cwd: process.cwd() }, inheritedEventCount: 0, isEmpty: true,
      snapshotEvents: () => events.slice(), append: items => events.push(...items),
    }, { mode: 'create' })
    await assert.rejects(executeCliTurnOnAgent({
      ctx: { llm: fake(), get() {}, events: { dispatch: () => [] } },
      agent: { session, id: 'limit', inbox: { nextStep: [] } }, turn: 1, runtime: 'claude',
      signal: new AbortController().signal, modelSelection: { provider: 'cli-claude', model },
      claimedMessages: [{ id: 'u', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'test' }] }],
      async runTurnImpl({ onEvent }) {
        onEvent({ type: 'text-delta', text: 'partial' })
        onEvent({ type: 'error', message: "API Error: Claude's response exceeded the 32000 output token maximum." })
      },
    }), { code: 'INVALID_REQUEST', message: /32000.*分段.*CLAUDE_CODE_MAX_OUTPUT_TOKENS/ })
    const answer = events.find(e => e.type === 'assistant/message')
    assert.equal(answer.data.interrupted, true)
    assert.equal(answer.data.message.content[0].text, 'partial')
  }
})
test('AgY model failures reach the DSH turn with a model-specific code', async () => {
  const { Session } = await import('@deepseek-ai/dsh-session-store')
  const { AgyModelError } = await import('../drivers.js')
  const events = []
  const session = Session.fromData({
    header: { id: 'agy', cwd: process.cwd() }, inheritedEventCount: 0, isEmpty: true,
    snapshotEvents: () => events.slice(), append: items => events.push(...items),
  }, { mode: 'create' })
  await assert.rejects(executeCliTurnOnAgent({
    ctx: { llm: fake(), get() {}, events: { dispatch: () => [] } },
    agent: { session, id: 'agy', inbox: { nextStep: [] } }, turn: 1, runtime: 'agy',
    signal: new AbortController().signal, modelSelection: { provider: 'cli-agy', model: 'wanted' },
    claimedMessages: [{ id: 'u', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'test' }] }],
    async runTurnImpl() { throw new AgyModelError('Antigravity 无法应用模型「wanted」') },
  }), { code: 'UNKNOWN_MODEL', message: /wanted/ })
  assert.equal(events.some(e => e.type === 'assistant/message'), false)
})
test('tokens are per turn, routes cannot be changed or replayed after shutdown, unavailable models fail before launch', async t => {
  let called = false
  const llm = fake(() => { called = true })
  const a = await start(t, llm)
  const b = await start(t, llm)
  const path = 'chat/completions'
  assert.equal((await post(a, path, {}, { authorization: 'Bearer ' + b.token })).status, 401)
  assert.equal((await post(a, path, {}, { origin: 'https://evil.invalid', 'x-api-key': a.token })).status, 401)
  assert.equal((await post(a, path, { model: 'other', messages: [user] })).status, 400)
  assert.equal((await post(a, 'responses', { input: [user], previous_response_id: 'x' })).status, 400)
  assert.equal((await post(a, 'responses', { input: [{ role: 'user', content: [{ type: 'input_image', image_url: 'https://invalid/' }] }] })).status, 400)
  assert.equal(called, false)
  a.dispose()
  await assert.rejects(post(a, path, { messages: [user] }))
  await assert.rejects(openModelGateway({ llm, route, reasoningEffort: 'unsupported' }), /思考强度/)
  llm.listModels = () => []
  await assert.rejects(runWithModelGateway({ llm }, { model: id, runtime: 'pi' }, () => { called = true }), /已不可用/)
  assert.equal(called, false)
})
test('all three endpoints return stream frames and JSON and count cached input exactly once', async t => {
  const g = await start(t, fake())
  for (const path of ['chat/completions', 'responses', 'messages']) {
    const payload = path === 'responses' ? { input: [user] } : { messages: [user] }
    const response = await post(g, path, { ...payload, stream: true }, { 'x-api-key': g.token })
    const s = await response.text()
    assert.equal(response.status, 200)
    assert.ok(s.includes('"ok"'))
    assert.match(s, path === 'responses' ? /response\.completed/ : path === 'messages' ? /message_stop/ : /\[DONE\]/)
    const result = await (await post(g, path, payload)).json()
    if (path === 'messages') {
      assert.equal(result.usage.input_tokens, 5)
      assert.equal(result.usage.cache_creation_input_tokens, 3)
    } else assert.equal(result.usage.total_tokens, 14)
    assert.match(JSON.stringify(result), /"ok"/)
  }
  g.verify()
})
test('Responses namespaces, custom tools and replay metadata round-trip across tool calls', async t => {
  const replayState = { response: { opaque: 1 } }
  let next
  const g = await start(t, fake(async function* (o) {
    assert.equal(o.model, route.model)
    assert.equal(o.reasoningEffort, 'off')
    if (o.messages.length === 1) {
      for (const [index, schema] of o.tools.entries()) {
        const args = index ? '{"input":"patch"}' : '{}'
        yield { type: 'block-end', index, block: { type: 'tool-call', name: schema.name, arguments: args, id: 'tool' + index } }
      }
      yield { type: 'finish', reason: { kind: 'tool-calls' }, replayState }
    } else {
      next = o
      yield* fake().stream(o)
    }
  }), { reasoningEffort: 'off' })
  const decl = [{ type: 'namespace', name: 'tools', tools }, { type: 'custom', name: 'apply_patch' }]
  const result = await (await post(g, 'responses', { tools: decl, input: [user] })).json()
  assert.equal(result.output[0].namespace, 'tools')
  assert.equal(result.output[0].name, 'lookup')
  assert.equal(result.output[1].input, 'patch')
  const input = [user, ...result.output, ...result.output.map(item => ({ type: item.type + '_output', call_id: item.call_id, output: 'done' }))]
  assert.equal((await post(g, 'responses', { tools: decl, input })).status, 200)
  assert.deepEqual(next.messages.map(m => m.role), ['user', 'assistant', 'tool', 'tool'])
  assert.deepEqual(next.messages[1].source.replayState, replayState)
  assert.equal(next.messages[2].toolCallId, 'tool0')
  assert.equal(next.messages[3].toolCallId, 'tool1')
})
test('reconstruct Claude and Chat Completions tool history with correct roles and IDs', async t => {
  const seen = []
  const g = await start(t, fake(async function* (o) {
    seen.push(o)
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', name: 'lookup', id: 'b', arguments: '{"n":2}' } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }))
  const a = await (await post(g, 'messages', { system: [{ type: 'text', text: 'rules' }],
    tools: [{ name: 'lookup', input_schema: tools[0].parameters }], messages: [user,
      { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'lookup', input: { n: 1 } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: 'first' }] }] })).json()
  assert.equal(a.content[0].input.n, 2)
  assert.equal(a.stop_reason, 'tool_use')
  const b = await (await post(g, 'chat/completions', { tools: [{ type: 'function', function: tools[0] }], messages: [
    { role: 'system', content: 'rules' }, user,
    { role: 'assistant', content: null, tool_calls: [{ id: 'a', function: { name: 'lookup', arguments: '{"n":1}' } }] },
    { role: 'tool', tool_call_id: 'a', content: 'first' },
  ] })).json()
  assert.equal(b.choices[0].message.tool_calls[0].function.arguments, '{"n":2}')
  for (const o of seen) {
    assert.equal(o.system, 'rules')
    assert.equal(o.messages[1].content[0].arguments, '{"n":1}')
    assert.equal(o.messages[2].toolCallId, 'a')
  }
})
test('abort stops the active model call and hides provider diagnostics', async t => {
  const failed = await start(t, fake(async function* () { throw Error('PRIVATE_UPSTREAM_VALUE') }))
  const r = await post(failed, 'responses', { input: 'x' })
  assert.equal(r.status, 502)
  assert.doesNotMatch(await r.text(), /PRIVATE_UPSTREAM_VALUE/)
  assert.throws(() => failed.verify(), /DSH/)
  const ctrl = new AbortController()
  const ready = Promise.withResolvers()
  const g = await start(t, fake(async function* (o) {
    ready.resolve(o.signal)
    await new Promise(resolve => o.signal.addEventListener('abort', resolve, { once: true }))
  }), { signal: ctrl.signal })
  const pending = post(g, 'responses', { input: 'x' })
  const signal = await ready.promise
  ctrl.abort()
  await assert.rejects(pending)
  assert.ok(signal.aborted)
})
test('Codex can switch to a gateway and back without resuming the wrong thread or double billing', async () => {
  const events = []
  const { Session } = await import('@deepseek-ai/dsh-session-store')
  const session = Session.fromData({
    header: { id: 'test', cwd: process.cwd() }, inheritedEventCount: 0, isEmpty: true,
    snapshotEvents: () => events.slice(), append: items => events.push(...items),
  }, { mode: 'create' })
  const ctx = { llm: fake(), get() {}, events: { dispatch: () => [] } }
  const resumed = []
  for (const [i, model] of ['gpt', id, 'gpt', id].entries()) {
    await executeCliTurnOnAgent({
      ctx, agent: { session, id: 'test', inbox: { nextStep: [] } }, turn: i + 1, command: 'codex', runtime: 'codex',
      signal: new AbortController().signal, modelSelection: { provider: 'cli-codex', model },
      claimedMessages: [{ id: 'user-' + i, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'test' }] }],
      async runTurnImpl({ modelGateway, onEvent, externalSessionId }) {
        resumed.push(externalSessionId)
        assert.equal(Boolean(modelGateway), model === id)
        onEvent({ type: 'session', externalSessionId: modelGateway ? 'remote' : 'native' })
        if (modelGateway) await (await post(modelGateway, 'responses', { input: 'x' })).text()
        onEvent({ type: 'usage', inputTokens: 100, outputTokens: 110 })
        onEvent({ type: 'text-delta', text: 'ok' })
      },
    })
  }
  assert.deepEqual(resumed, [undefined, undefined, 'native', 'remote'])
  assert.equal(readSessionBinding(session).externalSessionId, 'remote')
  const answer = events.filter(e => e.type === 'assistant/message').at(-1)
  assert.equal(answer.data.usage.inputTokens, 5)
  assert.equal(answer.data.usage.outputTokens, 4)
})
