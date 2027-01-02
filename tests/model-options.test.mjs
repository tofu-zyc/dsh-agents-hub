import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseCodexModelsList, runCliTurn } from '../drivers.js'
import { toolView, toolResultView } from '../tool-view.js'

function mockCli(t, body) {
  const cwd = mkdtempSync(join(tmpdir(), 'hub-models-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 6 }))
  const command = join(cwd, 'mock.cjs')
  writeFileSync(command, `
    const send = obj => console.log(JSON.stringify(obj))
    const log = []
    require('node:readline').createInterface({input: process.stdin}).on('line', line => {
      const {method, id, params, result} = JSON.parse(line)
      const reply = value => send({ id, result: value })
      if (method === 'initialize') return reply({})
      ${body}
    })
  `)
  const events = []
  return {
    events, calls: () => readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n').map(line => JSON.parse(line)),
    async run(opts) {
      events.length = 0
      const target = opts.runtime === 'agy' ? { command: process.execPath, prefixArgs: [command], shell: false } : command
      await runCliTurn({ command: target, cwd, prompt: 'hi', signal: AbortSignal.timeout(8000), onEvent: e => events.push(e), ...opts })
      return events.filter(e => e.type === 'text-delta').map(e => JSON.parse(e.text))
    },
  }
}

test('Codex speed from model/list or cache is independent of reasoning and thread defaults', async t => {
  const models = parseCodexModelsList([
    { id: 'a', serviceTiers: [{ id: 'priority', name: 'Fast' }], description: 'Fast model' },
    { id: 'b', service_tiers: [{ id: 'fast' }] }, { slug: 'c', additional_speed_tiers: ['fast'] },
    { id: 'd', serviceTiers: [{ id: 'flex' }] },
  ])
  assert.deepEqual(models.map(m => m.fastTier), ['priority', 'fast', 'priority', undefined])
  assert.match(models[0].description, /支持 Fast 加速/)
  const cli = mockCli(t, `
    if (method === 'thread/start' || method === 'thread/resume') {
      reply({thread:{id:'thread'}})
      send({method:'mcpServer/startupStatus/updated',params:{name:'dsh_hub',status:'ready'}})
    }
    if (method === 'turn/start') {
      reply({turn:{id:'turn'}})
      send({method:'item/completed',params:{item:{id:'report',type:'agentMessage',text:JSON.stringify({
        tier:params.serviceTierForTurn, effort:params.effort, timeout:process.argv.includes('mcp_servers.dsh_hub.tool_timeout_sec=3600')
      })}}})
      send({id:123,method:'item/tool/requestUserInput',params:{questions:[{id:'q',question:'Which?'}]}})
    }
    if (id===123 && result?.answers?.q?.answers?.[0]==='yes') {
      send({method:'turn/completed',params:{turn:{id:'turn',status:'completed'}}})
    }
  `)
  for (const tier of ['priority', 'default', undefined]) {
    const [report] = await cli.run({
      runtime: 'codex', codexTier: tier, model: 'a', reasoningEffort: 'high',
      externalSessionId: tier === 'default' ? 'thread' : undefined,
      hubMcp: { mcpUrl: 'http://127.0.0.1:1/mcp', token: 'mock' },
      onUserQuestion: async () => ({ answersById: { q: ['yes'] } }),
    })
    assert.equal(report.tier, tier)
    assert.equal(report.effort, 'high')
    assert.equal(report.timeout, true)
    assert.equal(cli.events.filter(e => e.name === 'ask_user_question').length, 2)
  }
})

test('AgY switches models after end_turn, respects Plan and checks native role support', async t => {
  const cli = mockCli(t, `
    if (method === 'session/new' || method === 'session/resume') {
      const ids = ['model','mode','thought_level']
      if(params.sessionId==='native') ids.push('executor_model','executor_effort')
      reply({sessionId:'session',configOptions:ids.map(id=>({id}))})
    }
    if (method === 'session/set_config_option') {
      log.push([params.configId,params.value])
      reply({})
    }
    if (method === 'session/prompt') {
      send({ method:'session/update', params:{update:{sessionUpdate:'agent_message_chunk',
        content:{type:'text',text:JSON.stringify(log.splice(0))}}}})
      reply({stopReason:params.sessionId==='cancel'?'cancelled':'end_turn'})
    }
  `)
  const opts = { runtime: 'agy', model: 'main', reasoningEffort: 'high', agyExecutor: { executor: 'worker', effort: 'low' } }
  const plan = [['model','main'], ['thought_level','high'], ['mode','plan']]
  assert.deepEqual(await cli.run(opts), [plan, [['model','worker'], ['thought_level','low'], ['mode','accept-edits']]])
  assert.equal(cli.events.filter(e => e.type === 'executor').length, 1)
  assert.deepEqual(await cli.run({ ...opts, dshPermissions: { preset: 'read-only' } }), [plan])
  assert.deepEqual(await cli.run({ ...opts, externalSessionId: 'cancel' }), [plan])
  const native = { ...opts, model: 'gemini-pro-orchestrator' }
  await assert.rejects(cli.run(native), /未开放原生执行者/)
  const [config] = await cli.run({ ...native, externalSessionId: 'native' })
  assert.deepEqual(config.slice(2, 4), [['executor_model', 'worker'], ['executor_effort', 'low']])
})

function agyFixture(t, scenario) {
  return mockCli(t, `
    const fs = require('node:fs')
    const scenario = ${JSON.stringify(scenario)}
    const stale = 'failed to construct executor: unknown model key MODEL_PLACEHOLDER_M532: model not found'
    const fail = message => send({id,error:{code:-32603,message}})
    const update = text => send({method:'session/update',params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
    fs.appendFileSync('calls',JSON.stringify({method,session:params.sessionId,value:params.value,model:params.modelId})+'\\n')
    if (method === 'session/new' || method === 'session/resume' || method === 'session/load') {
      if (scenario === 'resumeFailed' && method !== 'session/new') return fail('missing')
      if (scenario === 'noOption') return reply({sessionId:'same',configOptions:[]})
      if (scenario.startsWith('legacy')) return reply({sessionId:'same',models:{availableModels:[{modelId:'wanted'}]}})
      const options = [{value:'other'}]
      if (scenario !== 'missing') options.push({value:'wanted'})
      return reply({sessionId:'same',configOptions:[{id:'model',currentValue:'other',options},{id:'mode'}]})
    }
    if (method === 'session/set_model') return scenario === 'legacyMismatch' ? reply({currentModelId:'other'}) : fail('not allowed')
    if (method === 'session/set_config_option') {
      if (params.configId === 'model') {
        if (scenario === 'rejected') return fail('unknown model')
        if (scenario === 'emptySnapshot') return reply({configOptions:[]})
        if (scenario === 'mismatch') return reply({configOptions:[{id:'model',currentValue:'other'}]})
        if (scenario === 'staleConfig' && !fs.existsSync('stale')) {
          fs.writeFileSync('stale','yes')
          return fail(stale)
        }
        return reply({configOptions:[{id:'model',currentValue:params.value},{id:'mode'}]})
      }
      if (scenario === 'reset') return reply({configOptions:[{id:'model',currentValue:'other'},{id:'mode',currentValue:params.value}]})
      return reply({})
    }
    if (method === 'session/prompt') {
      if (scenario === 'partial') { update('partial'); return fail(stale) }
      if (scenario === 'tool') {
        send({method:'session/update',params:{update:{sessionUpdate:'tool_call',toolCallId:'call1',title:'read'}}})
        return fail(stale)
      }
      if (scenario === 'warning') { update('⚠ ' + stale); return reply({stopReason:'end_turn'}) }
      if (scenario === 'meta') return reply({stopReason:'end_turn',_meta:{errorMessage:stale}})
      if (scenario === 'quoted') { update(JSON.stringify('quote: ' + stale)); return reply({stopReason:'end_turn'}) }
      if (scenario === 'twice') return fail(stale)
      if (!fs.existsSync('stale')) {
        fs.writeFileSync('stale','yes')
        return fail(stale)
      }
      update(JSON.stringify(params.prompt[0].text))
      reply({stopReason:'end_turn'})
    }
  `)
}

const agyOpts = { runtime: 'agy', model: 'wanted' }
test('AgY fails closed on denied, unavailable, mismatched and silently reset models', async t => {
  for (const scenario of ['rejected', 'missing', 'mismatch', 'noOption', 'legacy', 'legacyMismatch', 'reset', 'emptySnapshot']) {
    const cli = agyFixture(t, scenario)
    await assert.rejects(cli.run({ ...agyOpts, externalSessionId: scenario === 'rejected' ? undefined : 'same' }),
      { code: 'UNKNOWN_MODEL', message: /wanted/ }, scenario)
    assert.ok(!cli.calls().some(c => c.method === 'session/prompt'), scenario)
  }
})

test('AgY restarts once on stale catalog at selection or pre-execution rejection and restores the same session and model', async t => {
  for (const scenario of ['staleConfig', 'stalePrompt']) {
    const cli = agyFixture(t, scenario)
    assert.deepEqual(await cli.run(agyOpts), ['hi'])
    const calls = cli.calls()
    assert.deepEqual(calls.filter(c => c.method === 'session/resume').map(c => c.session), ['same'])
    assert.deepEqual(calls.filter(c => c.value === 'wanted').map(c => c.session), ['same', 'same'])
    assert.equal(calls.filter(c => c.method === 'session/prompt').length, scenario === 'staleConfig' ? 1 : 2)
    assert.equal(cli.events.filter(e => e.type === 'session').length, 1)
  }
})

test('AgY stale catalog recovery is bounded and never opens a replacement thread on resume failure', async t => {
  for (const scenario of ['twice', 'resumeFailed']) {
    const cli = agyFixture(t, scenario)
    await assert.rejects(cli.run(agyOpts), scenario === 'twice' ? /MODEL_PLACEHOLDER_M532/ : /恢复原会话/)
    const calls = cli.calls()
    assert.equal(calls.filter(c => c.method === 'session/new').length, 1)
    assert.equal(calls.filter(c => c.method === 'session/resume').length, 1)
    assert.equal(calls.filter(c => c.method === 'session/prompt').length, scenario === 'twice' ? 2 : 1)
  }
})

test('AgY never replays after activity or a non-RPC warning, and ignores quoted examples', async t => {
  for (const scenario of ['partial', 'tool', 'warning', 'meta', 'steered']) {
    const cli = agyFixture(t, scenario)
    const opts = { ...agyOpts }
    if (scenario === 'steered') opts.steerChannel = { registerHandler(fn) { void fn({ prompt: 'extra' }) } }
    await assert.rejects(cli.run(opts), { code: 'UNKNOWN_MODEL', message: /MODEL_PLACEHOLDER_M532/ }, scenario)
    assert.equal(cli.calls().filter(c => c.method === 'session/prompt').length, 1, scenario)
  }
  const [text] = await agyFixture(t, 'quoted').run(agyOpts)
  assert.match(text, /^quote:/)
})

test('tool rows keep original input, expose DSH fields and unwrap tool results', () => {
  const view = (name, args) => toolView(name, JSON.stringify(args))
  const shell = view('run_command', { CommandLine: 'echo ok', Cwd: '/work' })
  assert.equal(shell.name, 'bash')
  assert.equal(JSON.parse(shell.argumentsJson).workdir, '/work')
  assert.equal(JSON.parse(shell.argumentsJson).CommandLine, 'echo ok')
  const edit = view('codex_file_change', { changes: [{ kind: { type: 'update' }, path: 'x.js' }] })
  assert.equal(edit.name, 'edit')
  assert.equal(JSON.parse(edit.argumentsJson).file_path, 'x.js')
  const call = view('mcp__dsh_hub__dsh_call_tool', { name: 'read', arguments: { path: 'a.md' } })
  assert.equal(call.name, 'read')
  assert.equal(toolResultView(call, { output: '{"output":"body"}' }).output, 'body')
  assert.equal(view('unknown_tool', { query: 'a' }).name, 'unknown_tool')
})
