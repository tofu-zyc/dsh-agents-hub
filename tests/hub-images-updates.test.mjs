import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import './test-runtime.mjs'
import { createUpdateChecker } from '../cli-updates.js'
import { parseCodexModelsList, imagePrompt, runCliTurn, runStreamJsonCliTurn, runKimiStreamTurn } from '../drivers.js'
import { createHubOrchestrator } from '../orchestrator.js'
const { CliVirtualLlmAdapter } = await import('../index.js')
const { buildPromptFromMessages, executeCliTurnOnAgent, bindingProjectionDefinition, readSessionBinding } = await import('../bridge.js')

const bytes = readFileSync(new URL('../assets/icons/kimi.png', import.meta.url))
const ref = { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', name: '../../fake.exe', bytes: bytes.length }
const message = (id, text = '') => ({ id, source: { kind: 'user' }, content: [
  ...(text ? [{ type: 'text', text }] : []), { type: 'image', attachment: ref },
] })
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-image-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 80 }))
  const file = join(dir, '图片 ' + ref.attachmentId.slice(7))
  writeFileSync(file, bytes)
  return { file, dir }
}

test('virtual Codex advertises screenshots and honors a discovered text-only route', async () => {
  const adapter = new CliVirtualLlmAdapter('codex', () => ({}))
  assert.deepEqual((await adapter.resolveModel('cli-codex', 'default')).inputModalities, ['text', 'image'])
  const [model] = parseCodexModelsList([{ id: 'plain', input_modalities: ['text'] }])
  adapter.discoveredById.set('plain', model)
  assert.deepEqual((await adapter.resolveModel('cli-codex', 'plain')).inputModalities, ['text'])
})

test('DSH durable image and file refs, image-only turns, old paths and unsupported routes', t => {
  const { file } = fixture(t)
  const store = { imageHostPath: r => r === ref && file, fileHostPath: () => 'doc.pdf' }
  assert.deepEqual(buildPromptFromMessages([message('a')], store), { prompt: '', imagePaths: [file] })
  const mix = message('b', '看这里')
  mix.content.push({ type: 'file', attachment: { attachmentId: 'doc' } }, { type: 'image', attachment: { path: 'old.png' } })
  const result = buildPromptFromMessages([mix], store)
  assert.deepEqual(result.imagePaths, [file, 'old.png'])
  assert.equal(result.prompt, '看这里\n\n[Attached file: doc.pdf]')
  assert.ok(buildPromptFromMessages([mix], store, 'qoder').prompt.includes(file))
  assert.match(buildPromptFromMessages([message('c')], null).prompt, /unavailable/)
  assert.deepEqual(buildPromptFromMessages([{ ...mix, source: { kind: 'time-context' } }], store).imagePaths, [])
  const blocks = imagePrompt('look', [file], true)
  assert.equal(blocks[1].mimeType, 'image/png')
  assert.deepEqual(Buffer.from(blocks[1].data, 'base64'), bytes)
  assert.ok(imagePrompt('look', [file], false)[0].text.includes(file))
  writeFileSync(file, Buffer.from([255, 216, 255, 219]))
  assert.equal(imagePrompt('', [file], true)[0].mimeType, 'image/jpeg')
})

test('non-file-backed image store creates private temporary paths and cleans up after driver failure', async t => {
  const { dir } = fixture(t)
  let generated
  const session = { id: 'image', header: { cwd: dir }, snapshotEvents: () => [], append() {} }
  const store = { readImage: async () => ({ data: bytes, ref }) }
  await assert.rejects(executeCliTurnOnAgent({
    ctx: { get: key => key === 'attachments' ? store : undefined, events: { dispatch: () => [] } },
    agent: { session, id: session.id, inbox: { nextStep: [] } },
    turn: 1, runtime: 'codex', command: 'codex', claimedMessages: [message('a')],
    signal: new AbortController().signal,
    async runTurnImpl({ imagePaths }) {
      generated = imagePaths[0]
      assert.match(generated, /1\.png$/)
      assert.deepEqual(readFileSync(generated), bytes)
      throw new Error('driver failure')
    },
  }), /driver failure/)
  assert.ok(generated && !existsSync(generated))
})

test('slow image steering cannot be overtaken by subsequent text or stale tool replies', async t => {
  const { dir } = fixture(t)
  let complete, emit
  const store = { readImage: () => new Promise(resolve => { complete = () => resolve({ data: bytes, ref }) }) }
  const messages = []
  const inbox = { nextStep: [], claim() { return inbox.nextStep.splice(0) } }
  const events = []
  const session = { id: 'ordered', header: { cwd: dir }, snapshotEvents: () => events,
    append(type, data) {
      const event = { type, data, seq: events.length, time: Date.now() }
      events.push(event)
      return event
    },
  }
  const agent = { id: session.id, session, inbox }
  const ctx = {
    get: key => key === 'attachments' ? store : undefined,
    events: { dispatch: () => [] },
    on(key, fn) { if (key === 'agent/inbox/inserted') emit = fn },
  }
  const start = { id: 'u', source: { kind: 'user' }, content: [{ type: 'text', text: 'start' }] }
  await executeCliTurnOnAgent({
    ctx, agent, turn: 1, runtime: 'codex', command: 'codex', claimedMessages: [start],
    signal: new AbortController().signal,
    async runTurnImpl({ steerChannel }) {
      const delivered = Promise.withResolvers()
      steerChannel.registerHandler(payload => {
        messages.push(payload)
        if (messages.length === 2) delivered.resolve()
        return 'native'
      })
      inbox.nextStep.push(message('s1'))
      emit({ agent })
      inbox.nextStep.push({ ...start, id: 's2', content: [{ type: 'text', text: 'second' }] })
      emit({ agent })
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(messages.length, 0)
      complete()
      await delivered.promise
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(messages.length, 2)
      assert.deepEqual(readFileSync(messages[0].imagePaths[0]), bytes)
      assert.equal(messages[1].prompt, 'second')
      assert.equal(inbox.nextStep.length, 0)
    },
  })
  assert.equal(existsSync(messages[0].imagePaths[0]), false)
})

test('native CUA/read_image content returns real MCP image bytes without a duplicate', async () => {
  let reads = 0
  const store = { async readImage() { reads++; return { ref, data: bytes } } }
  const result = { content: [{ type: 'image', attachment: ref }] }
  const tools = { execute: async () => ({ results: [{ result }] }) }
  const hub = createHubOrchestrator({ ctx: { get: k => ({ tools, attachments: store })[k] } })
  const first = await hub.callDshTool({ name: 'cua_run_code', arguments: {} })
  assert.deepEqual(first.images, [{ data: bytes.toString('base64'), mimeType: 'image/png' }])
  result.value = { _mcpImage: first.images[0] }
  assert.equal((await hub.callDshTool({ name: 'read_image' })).images.length, 1)
  assert.equal(reads, 1)
})

test('Codex image-only turn and steer during turn/start use localImage with the correct turn id, never interrupt', async t => {
  const { file, dir } = fixture(t)
  const command = join(dir, 'mock.cjs')
  writeFileSync(command, [
    "const send = obj => console.log(JSON.stringify(obj))",
    "require('readline').createInterface({input:process.stdin}).on('line', line => {",
    " const {id,method,params:p}=JSON.parse(line)",
    " if(method==='initialize')send({id,result:{}})",
    " if(method==='thread/start')send({id,result:{thread:{id:'a'}}})",
    " if(method==='turn/interrupt')process.exit(2)",
    " if(method==='turn/start'){",
    "  require('fs').writeFileSync('initial', JSON.stringify(p.input))",
    "  send({method:'item/agentMessage/delta',params:{itemId:'m',delta:'started'}})",
    "  setTimeout(()=>send({id,result:{turn:{id:'b'}}}),80)",
    " }",
    " if(method==='turn/steer'){",
    "  require('fs').writeFileSync('steered',JSON.stringify(p))",
    "  send({id,result:{}});send({method:'turn/completed',params:{turn:{id:'b',status:'completed'}}})",
    " }",
    "})",
  ].join('\n'))
  let steer, result
  await runCliTurn({
    runtime: 'codex', command, prompt: '', imagePaths: [file], cwd: dir,
    signal: AbortSignal.timeout(6000), steerChannel: { registerHandler(fn) { steer = fn } },
    onEvent(e) { if (e.type === 'text-delta') result = steer({ prompt: 'look again', imagePaths: [file] }) },
  })
  assert.equal(await result, 'native')
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'initial'))), [{ type: 'localImage', path: file }])
  const delivered = JSON.parse(readFileSync(join(dir, 'steered')))
  assert.equal(delivered.expectedTurnId, 'b')
  assert.deepEqual(delivered.input[1], { type: 'localImage', path: file })
})

test('Claude receives image bytes on stdin and queues follow-ups without killing its process', async t => {
  const { file, dir } = fixture(t)
  const mock = join(dir, 'cli.cjs')
  writeFileSync(mock, [
    "const fs=require('fs'), args=process.argv.slice(2)",
    "if(args.includes('--resume'))fs.writeFileSync('second',args.at(-1))",
    "else {",
    " fs.writeFileSync('first',fs.readFileSync(0))",
    " console.log(JSON.stringify({type:'system',subtype:'init',session_id:'cli-thread'}))",
    " setTimeout(()=>fs.writeFileSync('done','ok'),150)",
    "}",
  ].join('\n'))
  let steer
  await runStreamJsonCliTurn({
    runtime: 'claude', resolved: { command: process.execPath, prefixArgs: [mock] },
    prompt: 'inspect', imagePaths: [file], cwd: dir, signal: AbortSignal.timeout(6000),
    steerChannel: { registerHandler(fn) { steer = fn } },
    onEvent(e) { if (e.type === 'session') { void steer({ prompt: 'a' }); void steer({ prompt: 'b' }) } },
  })
  const first = JSON.parse(readFileSync(join(dir, 'first')))
  assert.equal(first.message.content[1].source.data, bytes.toString('base64'))
  assert.equal(readFileSync(join(dir, 'done'), 'utf8'), 'ok')
  assert.equal(readFileSync(join(dir, 'second'), 'utf8'), 'a\n\nb')
})

test('ACP keeps image and text together across a queued follow-up and only sends bytes on advertised support', async t => {
  const { file, dir } = fixture(t)
  const mock = join(dir, 'mock-acp.cjs')
  writeFileSync(mock, [
    "const send=obj=>console.log(JSON.stringify({ jsonrpc:'2.0', ...obj }))",
    "let pass=0",
    "require('readline').createInterface({input:process.stdin}).on('line', line=>{",
    " const {method,id,params}=JSON.parse(line)",
    " if(method==='initialize') send({id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:true}}}})",
    " else if(method==='session/new') send({id,result:{sessionId:'s',configOptions:[]}})",
    " else if(method==='session/cancel')process.exit(1)",
    " else if(method==='session/prompt'){",
    "   require('fs').writeFileSync('pass'+(++pass),JSON.stringify(params.prompt))",
    "   send({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'reply'}}}})",
    "   setTimeout(()=>send({id,result:{stopReason:'end_turn'}}),100)",
    " }",
    "})",
  ].join('\n'))
  let steer, sent = false
  await runKimiStreamTurn({
    runtime: 'agy', command: { command: process.execPath, prefixArgs: [mock], shell: false },
    cwd: dir, prompt: 'first', imagePaths: [file], signal: AbortSignal.timeout(8000),
    steerChannel: { registerHandler(fn) { steer = fn } },
    onEvent(e) {
      if (e.type !== 'text-delta' || sent) return
      sent = true
      void steer({ prompt: 'a' })
      void steer({ prompt: 'b', imagePaths: [file] })
    },
  })
  for (const [pass, text] of [[1, 'first'], [2, 'a\n\nb']]) {
    const content = JSON.parse(readFileSync(join(dir, 'pass' + pass)))
    assert.equal(content[0].text, text)
    assert.equal(content.length, 2)
    assert.equal(content[1].data, bytes.toString('base64'))
  }
})

test('forked sessions forget inherited runtime threads, ordinary resumes and child threads survive', () => {
  const record = (runtime, externalSessionId) => ({ type: 'plugin:cli-agents/binding', ignorable: true, data: { runtime, externalSessionId } })
  const events = [record('pi', 'old-pi'), record('codex', 'old-codex'), { type: 'session/end-seed', data: { inherited: true } }]
  const read = () => readSessionBinding({ snapshotEvents: () => events })
  assert.deepEqual(read().sessions, {})
  const projection = () => events.reduce(bindingProjectionDefinition.apply, bindingProjectionDefinition.init())
  assert.deepEqual(projection(), { activeRuntime: 'codex', sessions: {} })
  events.push(record('codex', 'new'), { type: 'session/end-seed', data: {} })
  assert.deepEqual(read().sessions, { codex: 'new' })
  assert.deepEqual(projection().sessions, { codex: 'new' })
})

const pkg = (name, version = '1.9.0', source = 'npm') => ({
  name, version, source, action: 'uninstall', key: 'key', actions: ['update', 'uninstall'],
})
test('version checks are read-only, pinned to known feeds, cached and deduplicated', async () => {
  let now = 1000
  let calls = 0
  const lookup = createUpdateChecker(async (url, options) => {
    calls++
    assert.equal(url, 'https://registry.npmjs.org/@openai%2Fcodex/latest')
    assert.equal(options.redirect, 'error')
    return { ok: true, json: async () => ({ name: '@openai/codex', version: '1.10.0' }) }
  }, () => now)
  const inputs = { codex: pkg('@openai/codex'), bad: pkg('untrusted'), pi: { action: 'install' } }
  const [first] = await Promise.all([lookup(inputs), lookup(inputs)])
  assert.equal(first.items.codex.status, 'available')
  assert.equal(first.items.bad.status, 'unsupported')
  assert.equal(first.items.pi, undefined)
  assert.equal(calls, 1)
  inputs.codex.version = '1.10.0'
  assert.equal((await lookup(inputs)).items.codex.status, 'current')
  now += 16_000
  await lookup(inputs, true)
  assert.equal(calls, 2)
  now += 6 * 3600_000
  await lookup(inputs)
  assert.equal(calls, 3)
})

test('Brew, vendor and failed checks remain distinct and custom paths are never queried', async () => {
  const check = createUpdateChecker(async url => {
    if (url.includes('qoder.com.cn')) return { ok: true, json: async () => ({ latest: 'v2.0.0' }) }
    if (url.includes('brew.sh')) return { ok: true, json: async () => ({ versions: { stable: '1.9.0' } }) }
    throw new Error('offline')
  })
  const { items } = await check({
    qoder: { ...pkg('Qoder CN', '1.7.1', 'native'), command: 'qoderclicn' },
    kimi: { ...pkg('kimi-code', '1.9.0_1', 'brew'), kind: 'formula' },
    codex: pkg('@openai/codex'), pi: pkg('arbitrary', '2.0.0', 'external'),
  })
  assert.equal(items.qoder.status, 'available')
  assert.equal(items.kimi.status, 'current')
  assert.equal(items.codex.status, 'unavailable')
  assert.equal(items.pi.status, 'unsupported')
})
