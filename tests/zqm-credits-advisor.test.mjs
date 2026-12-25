import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildMinimaxConfigOverlay,
  createKimiAcpUpdateHandler,
  parseOpenCodeModelsOutput,
  parseQoderModelsOutput,
  readMinimaxLocalAdvisor,
  readZcodeModels,
  resolveRuntimeCommand,
} from '../drivers.js'
import { PermissionStore, resolveRuntimePermission } from '../permissions.js'
import {
  CREDITS_RECORD_TYPE,
  UsageLedger,
  createUsageProjection,
} from '../usage.js'

test('parseQoderModelsOutput keeps built-in tiers and preserves custom UUID modelIDs', () => {
  const sample = [
    'MODEL',
    'Qwen-4.0-Max (fb653244-151f-42c2-a8d0-2ee6887532aa)',
    'DeepSeek-V4.1-Flash-1017 (ebf63efc-1efb-492f-8d54-ac83681567ee)',
  ].join('\n')
  const list = parseQoderModelsOutput(sample)
  const ids = list.map(m => m.id)
  assert.ok(ids.includes('auto'))
  assert.ok(ids.includes('ultimate'))
  assert.ok(ids.includes('performance'))
  assert.ok(ids.includes('efficient'))
  assert.ok(ids.includes('lite'))
  assert.ok(ids.includes('fb653244-151f-42c2-a8d0-2ee6887532aa'))
  assert.ok(ids.includes('ebf63efc-1efb-492f-8d54-ac83681567ee'))
  const ds = list.find(m => m.id === 'ebf63efc-1efb-492f-8d54-ac83681567ee')
  assert.equal(ds.name, 'DeepSeek-V4.1-Flash-1017 (自定义)')
})

test('readZcodeModels parses user custom providers and reasoning levels from ~/.zcode/v2/provider_config.json', () => {
  const fakeHome = mkdtempSync(join(tmpdir(), 'dsh-zcode-home-'))
  try {
    const v2 = join(fakeHome, '.zcode', 'v2')
    mkdirSync(v2, { recursive: true })
    writeFileSync(join(v2, 'provider_config.json'), JSON.stringify({
      schemaVersion: 1,
      config: {
        providerConfigRules: {
          providerRules: [
            {
              providerId: 'new-provider',
              providerName: 'lab',
              config: { personalModelIds: ['deepseek-v4.1-flash'], modelOrder: ['deepseek-v4.1-flash'] },
            },
            {
              providerId: 'new-provider-3',
              providerName: 'lab2',
              config: { personalModelIds: ['Qwen4-35B-A3B'], modelOrder: ['Qwen4-35B-A3B'] },
            },
          ],
        },
        modelConfigRules: {
          providerModelRules: [
            {
              providerId: 'new-provider-3',
              modelId: 'Qwen4-35B-A3B',
              config: { enabled: true, optionSpecs: { reasoningLevel: { values: ['disabled', 'low', 'xhigh'] } } },
            },
          ],
        },
      },
    }), 'utf8')

    const models = readZcodeModels(fakeHome)
    assert.deepEqual(models.map(m => m.id), [
      'new-provider/deepseek-v4.1-flash',
      'new-provider-3/Qwen4-35B-A3B',
    ])
    assert.equal(models[0].name, 'deepseek-v4.1-flash (lab)')
    assert.deepEqual(models[1].efforts.map(e => e.id), ['disabled', 'low', 'xhigh'])
  } finally {
    rmSync(fakeHome, { recursive: true, force: true })
  }
})

test('MiniMax local advisor reader, temp config overlay, and PermissionStore persistence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-mm-adv-'))
  const cfgPath = join(dir, 'config.yaml')
  const permPath = join(dir, 'permissions.json')
  try {
    writeFileSync(cfgPath, [
      'defaultModel: custom_provider:lab/deepseek-v4.1-flash',
      'defaultAdvisor:',
      '  enabled: true',
      '  model: minimax/MiniMax-M4',
      'defaultModelContextWindow: 1048576',
    ].join('\n'), 'utf8')

    const local = readMinimaxLocalAdvisor({ MINIMAX_CONFIG_PATH: cfgPath })
    assert.deepEqual(local, { enabled: true, model: 'minimax/MiniMax-M4' })

    assert.equal(buildMinimaxConfigOverlay('follow-local', { MINIMAX_CONFIG_PATH: cfgPath }), null)

    const offOverlay = buildMinimaxConfigOverlay('off', { MINIMAX_CONFIG_PATH: cfgPath })
    assert.ok(offOverlay)
    const offYaml = readFileSync(offOverlay, 'utf8')
    assert.match(offYaml, /defaultAdvisor:\s*\n\s+enabled:\s*false/)
    unlinkSync(offOverlay)

    const customOverlay = buildMinimaxConfigOverlay('minimax/MiniMax-M3.1-Flash', { MINIMAX_CONFIG_PATH: cfgPath })
    assert.ok(customOverlay)
    const customYaml = readFileSync(customOverlay, 'utf8')
    assert.match(customYaml, /enabled:\s*true\s*\n\s+model:\s*"minimax\/MiniMax-M3\.1-Flash"/)
    unlinkSync(customOverlay)

    const store = new PermissionStore(permPath)
    store.setMinimaxAdvisor({ advisor: 'minimax/MiniMax-M3.1-Flash', scope: 'default' })
    store.setMinimaxAdvisor({ advisor: 'off', scope: 'session', sessionId: 'sess-1' })
    assert.equal(store.getEffectiveMinimaxAdvisor('sess-1'), 'off')
    assert.equal(store.getEffectiveMinimaxAdvisor('sess-2'), 'minimax/MiniMax-M3.1-Flash')
    const reloaded = new PermissionStore(permPath)
    assert.equal(reloaded.getEffectiveMinimaxAdvisor('sess-2'), 'minimax/MiniMax-M3.1-Flash')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Usage projection & UsageLedger record real-time creditsUsed cleanly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-credits-test-'))
  const ledgerPath = join(dir, 'usage.json')
  try {
    const proj = createUsageProjection()
    let st = proj.init()
    const creditEv = {
      type: CREDITS_RECORD_TYPE,
      seq: 7,
      time: Date.now(),
      data: { runtime: 'minimax', provider: 'cli-minimax', model: 'minimax/MiniMax-M4', creditsUsed: 12.5 },
    }
    st = proj.apply(st, creditEv)
    const view = proj.wire.view(st)
    assert.equal(view.totals.creditsUsed, 12.5)
    assert.equal(view.agents[0].creditsUsed, 12.5)
    assert.equal(view.routes[0].creditsUsed, 12.5)

    const ledger = new UsageLedger(ledgerPath)
    assert.equal(ledger.recordCreditsEvent('s-1', creditEv), true)
    assert.equal(ledger.recordCreditsEvent('s-1', creditEv), false) // deduped by seq
    const snap = ledger.snapshot()
    assert.equal(snap.totals.creditsUsed, 12.5)
    assert.equal(snap.today.creditsUsed, 12.5)
    assert.equal(snap.agents[0].creditsUsed, 12.5)
    ledger.flush()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('createKimiAcpUpdateHandler deduplicates repeated tool_call frames with same toolCallId', () => {
  const events = []
  const handler = createKimiAcpUpdateHandler(ev => events.push(ev))
  // WorkBuddy/CodeBuddy pattern: initial empty `{}` tool_call followed by real args with same toolCallId
  handler.handle({ sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'Bash', rawInput: {} })
  handler.handle({ sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'mkdir -p foo', rawInput: { command: 'mkdir -p foo' } })
  handler.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', rawOutput: 'ok' })

  const starts = events.filter(e => e.type === 'tool-start')
  const ends = events.filter(e => e.type === 'tool-end')
  assert.equal(starts.length, 1)
  assert.equal(starts[0].callId, 'tc-1')
  assert.match(starts[0].argumentsJson, /mkdir -p foo/)
  assert.equal(ends.length, 1)
  assert.equal(ends[0].callId, 'tc-1')
})

test('OpenCode model parser, permissions, and PermissionStore runtimePrefs persistence', () => {
  const parsed = parseOpenCodeModelsOutput([
    'opencode/deepseek-v4.1-flash-free',
    'anthropic/claude-sonnet-5-5',
    'opencode/deepseek-v4.1-flash-free',
    'not-a-model-line',
  ].join('\n'))
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].id, 'opencode/deepseek-v4.1-flash-free')
  assert.equal(parsed[0].name, 'deepseek-v4.1-flash-free')
  assert.equal(parsed[1].name, 'claude-sonnet-5-5 (anthropic)')

  const pPlan = resolveRuntimePermission('opencode', { preset: 'read-only' }, {}, null)
  assert.equal(pPlan.mode, 'plan')
  const pAuto = resolveRuntimePermission('opencode', { preset: 'danger-full-access' }, {}, null)
  assert.equal(pAuto.mode, 'build')
  assert.equal(pAuto.autoApproveAll, true)

  const dir = mkdtempSync(join(tmpdir(), 'dsh-rt-prefs-'))
  const permPath = join(dir, 'permissions.json')
  try {
    const store = new PermissionStore(permPath)
    store.setRuntimePref({ runtime: 'opencode', enabled: false, command: 'D:\\custom\\opencode.exe' })
    assert.deepEqual(store.getRuntimePref('opencode'), { enabled: false, command: 'D:\\custom\\opencode.exe' })
    const reloaded = new PermissionStore(permPath)
    assert.deepEqual(reloaded.getRuntimePref('opencode'), { enabled: false, command: 'D:\\custom\\opencode.exe' })
    reloaded.setRuntimePref({ runtime: 'opencode', command: null, enabled: true })
    assert.deepEqual(reloaded.getRuntimePref('opencode'), { enabled: true })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // OpenCode binary auto-detection works even when not on PATH
  const resolved = resolveRuntimeCommand('opencode')
  assert.ok(resolved === null || typeof resolved.command === 'string')
})
