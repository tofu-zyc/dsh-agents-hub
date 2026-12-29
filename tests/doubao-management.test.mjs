import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { setImmediate } from 'node:timers/promises'
import { RUNTIME_IDS, parseDoubaoModels, runCliTurn, resolveRuntimeCommand } from '../drivers.js'
import { HubMcpServer } from '../hub-mcp.js'
import { resolveRuntimePermission } from '../permissions.js'
import { agentKeyFromProvider } from '../usage.js'
import { parseDoubaoAuthStatus } from '../quota.js'
import { actionsFor, changePackage, currentJob, packageInfo, startChange, updateArgs } from '../cli-manager.js'

function temp(t) {
  const path = mkdtempSync(join(tmpdir(), 'hub-cli-test-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

test('Doubao maps account model ids, reasoning efforts, and native modes', () => {
  const [m] = parseDoubaoModels(JSON.stringify({ result: { models: [
    { id: '9', name: 'Auto', efforts: ['low', 'high'], default_effort: 'high' },
    {}, null,
  ] } }))
  assert.equal(m.id, '9')
  assert.equal(m.defaultEffort, 'high')
  assert.deepEqual(m.efforts.map(e => e.id), ['low', 'high'])
  for (const input of [null, 'not JSON', '{}']) assert.deepEqual(parseDoubaoModels(input), [])
  assert.equal(agentKeyFromProvider('cli-doubao'), 'doubao')
  assert.equal(resolveRuntimePermission('doubao', {}).mode, 'default')
  assert.equal(resolveRuntimePermission('doubao', { preset: 'read-only' }).mode, 'plan')
  assert.equal(resolveRuntimePermission('doubao', {}, {}, { mode: 'auto' }).autoApproveAll, false)
  assert.equal(resolveRuntimePermission('doubao', { preset: 'danger-full-access' }).mode, 'bypass_permissions')
})

test('Doubao uses named ACP, restores without replay, and talks to a live turn through stdio MCP', async t => {
  const cwd = temp(t)
  const cli = join(cwd, 'agent.cjs')
  writeFileSync(cli, String.raw`
    const {spawn} = require('node:child_process')
    const {createInterface} = require('node:readline')
    const assert = require('node:assert/strict')
    const send = obj => console.log(JSON.stringify({jsonrpc:'2.0',...obj}))
    const delta = text => send({method:'session/update',params:{update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}})
    assert.deepEqual(process.argv.slice(2), ['acp','serve','--permission-mode','default','--model','9','--effort','low'])
    createInterface({input:process.stdin}).on('line', s=>{
      const {id,method,params} = JSON.parse(s)
      const ok=result=>send({id,result})
      if(method==='initialize'){
        assert.ok(params.clientInfo.name)
        ok({agentCapabilities:{loadSession:true,mcpCapabilities:{}}})
      }else if(method==='session/load'){
        assert.equal(params.sessionId,'abc')
        delta('old')
        const [server]=params.mcpServers
        assert.equal(server.name,'dsh-hub')
        const child=spawn(server.command,server.args,{windowsHide:true,env:{...process.env,...Object.fromEntries(server.env.map(e=>[e.name,e.value]))}})
        const input=createInterface({input:child.stdout})
        input.once('line',line=>{
          const msg=JSON.parse(line)
          assert.equal(msg.result.isError,false)
          child.stdin.end()
          ok({sessionId:'abc',modes:{availableModes:[{id:'default'}]}})
        })
        child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'hub_list_agents',arguments:{}}})+'\n')
      }else if(method==='session/set_mode'){
        assert.equal(params.modeId,'default')
        ok({})
      }else if(method==='session/prompt'){
        delta('new')
        ok({stopReason:'end_turn'})
      }else throw new Error('unexpected method: '+method)
    })
  `)
  const hub = new HubMcpServer()
  let calls = 0
  const scope = await hub.openTurnScope({ runtime: 'doubao', listAgents() { calls++; return {agents:[]} } })
  t.after(() => { scope.dispose(); hub.close() })
  const events = []
  await runCliTurn({ runtime:'doubao', command:cli, cwd, model:'9', reasoningEffort:'low',
    prompt:'hello', externalSessionId:'abc', hubMcp:scope, signal:AbortSignal.timeout(8000),
    onEvent:e=>events.push(e) })
  assert.equal(calls, 1)
  assert.deepEqual(events.filter(e=>e.type==='text-delta').map(e=>e.text), ['new'])
})

test('CLI manager restricts targets and never runs the Qoder desktop SDK', t => {
  const root = temp(t)
  const worker = join(root, 'qoder-worker-runtime.obf.mjs')
  writeFileSync(worker, '// not a CLI')
  assert.notEqual(resolveRuntimeCommand('qoder',worker)?.executable, worker)
  for (const id of ['__proto__', 'constructor', '--prefix', 'bad;id', ['pi']]) {
    assert.throws(() => packageInfo(id, root))
  }
  for (const id of RUNTIME_IDS) {
    const entry = packageInfo(id, root, worker)
    assert.notEqual(entry.path, worker)
    assert.equal(entry.source, 'external')
    assert.deepEqual(actionsFor(entry), [])
    assert.ok(actionsFor(packageInfo(id, root)).length > 0)
    if (id !== 'zcode') assert.ok(updateArgs[id].length)
  }
})

test('npm install, update and uninstall use a single fixed global target', async t => {
  const root = temp(t)
  const scan = () => packageInfo('doubao', root)
  const before = scan()
  assert.deepEqual(actionsFor(before), ['install'])
  await changePackage('doubao','install',before,async args=>{
    assert.ok(args.includes('--global'))
    assert.equal(args[args.indexOf('--prefix')+1],root)
    assert.equal(args.at(-1),'@bytedance/doubao-cli@latest')
    mkdirSync(before.path,{recursive:true})
    mkdirSync(dirname(before.bin),{recursive:true})
    writeFileSync(join(before.path,'package.json'), JSON.stringify({ name:before.name,version:'2.42.1' }))
    const script = join(before.path,'run.cjs')
    writeFileSync(script,'#!/usr/bin/env node\n// mock CLI',{mode:0o755})
    if (process.platform === 'win32') writeFileSync(before.bin, '"%_prog%" "%dp0%\\node_modules\\@bytedance\\doubao-cli\\run.cjs" %*')
    else symlinkSync(script, before.bin)
  })
  const installed=scan()
  assert.notEqual(installed.key,before.key)
  assert.deepEqual(actionsFor(installed), ['update','uninstall'])
  await assert.rejects(changePackage('doubao','other',installed))
  await changePackage('doubao','update',installed,async args=>{
    if (process.platform === 'darwin') {
      assert.equal(args[args.indexOf('--prefix')+1], root)
      assert.equal(args.at(-1), '@bytedance/doubao-cli@latest')
    } else assert.equal(args.at(-1),'update')
  })
  await changePackage('doubao','uninstall',installed,async args=>{
    assert.equal(args.at(-1),before.name)
    assert.ok(args.includes('uninstall'))
    rmSync(before.bin)
    rmSync(before.path,{recursive:true})
  })
  assert.equal(scan().action,'install')
})

test('manager serializes actions and refreshes after error', async t => {
  const info=packageInfo('doubao', temp(t))
  let refreshed=false
  startChange('doubao','install',info,()=>{refreshed=true},async()=>{throw new Error('failed')})
  assert.throws(()=>startChange('doubao','install',info,()=>{}), /正在运行/)
  await setImmediate()
  assert.equal(currentJob().error,'failed')
  assert.ok(refreshed)
  assert.equal(currentJob().running,false)
})

test('parseDoubaoAuthStatus detects verified login, masks UID, and rejects unauthenticated output', () => {
  const ok = parseDoubaoAuthStatus('登录成功，账号已通过验证\n用户 ID：3145072297390496\n设备 ID：2301702810120676\n')
  assert.equal(ok.loggedIn, true)
  assert.equal(ok.userId, '3145****0496')

  assert.deepEqual(parseDoubaoAuthStatus('未登录，请先执行 doubao login'), { loggedIn: false, userId: null })
  assert.deepEqual(parseDoubaoAuthStatus(''), { loggedIn: false, userId: null })
  assert.deepEqual(parseDoubaoAuthStatus(null), { loggedIn: false, userId: null })
})
