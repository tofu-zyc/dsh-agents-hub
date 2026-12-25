import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { unwrapWindowsCmdShim, resolveSpawnTarget } from '../exec.js'
import {
  buildCodexArgs,
  buildKimiArgs,
  buildPiArgs,
  buildAgyArgs,
  createCodexParser,
  createKimiParser,
  createKimiAcpUpdateHandler,
  createPiParser,
  createAgyParser,
  parsePiModelsOutput,
  parseAgyModelsOutput,
  parseKimiModelsOutput,
  parseKimiConfigToml,
  parseCodexModelsList,
} from '../drivers.js'

test('unwrapWindowsCmdShim handles npm-style and pi-style shims', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-shim-'))
  try {
    const jsPath = join(dir, 'launcher.js')
    writeFileSync(jsPath, '// stub')

    const piCmd = join(dir, 'pi.cmd')
    writeFileSync(piCmd, '@ECHO off\r\n"%node%" "%~dp0launcher.js" %*\r\n')
    const unwrappedPi = unwrapWindowsCmdShim(piCmd)
    assert.ok(unwrappedPi)
    assert.equal(unwrappedPi.shell, false)
    assert.deepEqual(unwrappedPi.prefixArgs, [jsPath])

    const npmCmd = join(dir, 'codex.cmd')
    writeFileSync(npmCmd, '@ECHO off\r\n"%_prog%"  "%dp0%\\launcher.js" %*\r\n')
    const unwrappedNpm = unwrapWindowsCmdShim(npmCmd)
    assert.ok(unwrappedNpm)
    assert.equal(unwrappedNpm.shell, false)
    assert.deepEqual(unwrappedNpm.prefixArgs, [jsPath])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('resolveSpawnTarget resolves node without shell on current host', () => {
  const resolved = resolveSpawnTarget('node')
  assert.ok(resolved)
  assert.equal(resolved.shell, false)
})

test('buildCodexArgs constructs fresh and resume invocations', () => {
  const fresh = buildCodexArgs({
    model: 'gpt-5.4',
    reasoningEffort: 'high',
    sandbox: 'workspace-write',
    approvalPolicy: 'never',
    imagePaths: ['C:\\img.png'],
  })
  assert.deepEqual(fresh, [
    'exec', '--json', '--skip-git-repo-check',
    '-s', 'workspace-write',
    '-c', 'approval_policy="never"',
    '-m', 'gpt-5.4',
    '-c', 'model_reasoning_effort="high"',
    '-i', 'C:\\img.png',
    '-',
  ])

  const resumed = buildCodexArgs({
    externalSessionId: '01a2a811-0dce-71f0-ba6b-4dfb0ea85312',
    model: 'default',
    sandbox: 'workspace-write',
    approvalPolicy: 'never',
  })
  assert.deepEqual(resumed, [
    'exec', 'resume', '01a2a811-0dce-71f0-ba6b-4dfb0ea85312',
    '--json', '--skip-git-repo-check',
    '-c', 'approval_policy="never"',
    '-',
  ])
})

test('buildKimiArgs, buildPiArgs, buildAgyArgs handle default model and resume ids', () => {
  assert.deepEqual(
    buildKimiArgs({ prompt: 'hi', externalSessionId: 'sess-1', model: 'default' }),
    ['-S', 'sess-1', '--output-format', 'stream-json', '-p', 'hi'],
  )
  assert.deepEqual(
    buildPiArgs({ prompt: 'hi', externalSessionId: 'pi-1', model: 'vllm/deepseek', reasoningEffort: 'high' }),
    ['--mode', 'json', '-p', '--session-id', 'pi-1', '--model', 'vllm/deepseek', '--thinking', 'high', '--', 'hi'],
  )
  assert.deepEqual(
    buildAgyArgs({ prompt: 'hi', externalSessionId: 'conv-1', model: 'gemini-4-neon-high', reasoningEffort: 'high', permissionMode: 'auto' }),
    ['--output-format', 'stream-json', '--resume', 'conv-1', '--model', 'gemini-4-neon-high', '--effort', 'high', '--mode', 'auto', '--print', 'hi'],
  )
})

test('createCodexParser parses thread, commentary, shell tool, final answer, and usage', () => {
  const events = []
  const parser = createCodexParser(ev => events.push(ev))

  parser.handle({ type: 'thread.started', thread_id: 'tid-1' })
  parser.handle({ type: 'item.completed', item: { id: 'i0', type: 'agent_message', text: 'Running command', phase: 'commentary' } })
  parser.handle({ type: 'item.started', item: { id: 'i2', type: 'command_execution', command: 'echo hello', status: 'in_progress' } })
  parser.handle({ type: 'item.completed', item: { id: 'i2', type: 'command_execution', command: 'echo hello', aggregated_output: 'hello\r\n', exit_code: 0, status: 'completed' } })
  parser.handle({ type: 'item.completed', item: { id: 'i3', type: 'agent_message', text: 'DONE', phase: 'final_answer' } })
  parser.handle({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10 } })

  assert.equal(events[0].type, 'session')
  assert.equal(events[0].externalSessionId, 'tid-1')
  assert.equal(events[1].type, 'thinking-delta')
  assert.equal(events[2].type, 'tool-start')
  assert.equal(events[2].name, 'codex_shell')
  assert.equal(events[3].type, 'tool-end')
  assert.equal(events[3].isError, false)
  assert.match(events[3].output, /hello/)
  assert.equal(events[4].type, 'text-delta')
  assert.equal(events[4].text, 'DONE')
  assert.equal(events[5].type, 'usage')
  assert.equal(events[5].inputTokens, 100)
})

test('createKimiParser parses assistant content, tool_calls, tool results, and resume_hint', () => {
  const events = []
  const parser = createKimiParser(ev => events.push(ev))

  parser.handle({
    role: 'assistant',
    content: [{ type: 'think', think: 'Let me check' }, { type: 'text', text: 'Checking...' }],
    tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'Shell', arguments: '{"cmd":"ls"}' } }],
  })
  parser.handle({ role: 'tool', tool_call_id: 'tc1', content: 'index.js' })
  parser.handle({ role: 'assistant', content: 'OK' })
  parser.handle({ role: 'meta', type: 'session.resume_hint', session_id: 'session_abc' })

  assert.deepEqual(events.map(e => e.type), ['thinking-delta', 'text-delta', 'tool-start', 'tool-end', 'text-delta', 'text-delta', 'session'])
  assert.equal(events.at(-1).externalSessionId, 'session_abc')
})

test('createKimiAcpUpdateHandler streams real-time thought chunks, text chunks, and tool lifecycle', () => {
  const events = []
  const handler = createKimiAcpUpdateHandler(ev => events.push(ev))

  handler.handle({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '17*23 = ' } })
  handler.handle({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '391' } })
  handler.handle({ sessionUpdate: 'tool_call', toolCallId: 'tc1', title: 'Bash', kind: 'execute', status: 'pending' })
  handler.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'tc1', title: 'Running: echo hi', status: 'in_progress', rawInput: { command: 'echo hi' } })
  handler.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed', rawOutput: 'hi\n' })
  handler.handle({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Answer: 391' } })

  assert.deepEqual(events.map(e => e.type), ['thinking-delta', 'thinking-delta', 'tool-start', 'tool-end', 'text-delta'])
  assert.equal(events[0].text, '17*23 = ')
  assert.equal(events[2].argumentsJson, '{"command":"echo hi"}')
  assert.equal(events[3].output, 'hi\n')
  assert.equal(events[4].text, 'Answer: 391')
})

test('createPiParser parses streaming thinking/text deltas, tools, and usage', () => {
  const events = []
  const parser = createPiParser(ev => events.push(ev))

  parser.handle({ type: 'session', id: 'pi-sess-1' })
  parser.handle({ type: 'message_start', message: { role: 'assistant' } })
  parser.handle({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'hmm' } })
  parser.handle({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'OK' } })
  parser.handle({ type: 'tool_execution_start', toolCallId: 't1', toolName: 'bash', args: { command: 'pwd' } })
  parser.handle({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'bash', result: { content: [{ type: 'text', text: '/repo' }] }, isError: false })
  parser.handle({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'OK' }], usage: { input: 50, output: 5 } } })

  assert.equal(events[0].externalSessionId, 'pi-sess-1')
  assert.equal(events.filter(e => e.type === 'text-delta').length, 1) // no duplicate text on message_end
  assert.equal(events.find(e => e.type === 'tool-end')?.output, '/repo')
  assert.equal(events.find(e => e.type === 'usage')?.outputTokens, 5)
})

test('createAgyParser parses init, step_update deltas, tool step, and result', () => {
  const events = []
  const parser = createAgyParser(ev => events.push(ev))

  parser.handle({ event: 'init', conversation_id: 'agy-conv-1' })
  parser.handle({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'run_command', tool_name: 'run_command', tool_args: { command: 'echo 1' } } })
  parser.handle({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'run_command', tool_name: 'run_command', tool_result: '1' } })
  parser.handle({ event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'OK' } })
  parser.handle({ event: 'result', result: { conversation_id: 'agy-conv-1', status: 'SUCCESS', response: 'OK', usage: { input_tokens: 20, output_tokens: 2 } } })

  assert.equal(events.find(e => e.type === 'session')?.externalSessionId, 'agy-conv-1')
  assert.equal(events.find(e => e.type === 'tool-start')?.name, 'run_command')
  assert.equal(events.find(e => e.type === 'tool-end')?.output, '1')
  assert.equal(events.filter(e => e.type === 'text-delta').length, 1)
  assert.equal(events.find(e => e.type === 'usage')?.inputTokens, 20)
})

test('model output parsers parse real pi and agy CLI outputs', () => {
  const piModels = parsePiModelsOutput([
    'provider  model                context  max-out  thinking  images',
    'deepseek  deepseek-flash       1M       384K     yes       yes   ',
    'vllm      deepseek-v4.1-flash  1.0M     131.1K   yes       yes   ',
  ].join('\n'))
  assert.equal(piModels.length, 2)
  assert.equal(piModels[0].id, 'deepseek/deepseek-flash')
  assert.equal(piModels[1].id, 'vllm/deepseek-v4.1-flash')

  const agyModels = parseAgyModelsOutput([
    'gemini-4-neon-high\tGemini Neon (High)',
    'gemini-4-neon-low\tGemini Neon (Low)',
    'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
    'gemini-pro-orchestrator\tOrchestrator (Carbon)',
    'Fetching available models...',
  ].join('\n'))
  assert.equal(agyModels.length, 3)
  assert.equal(agyModels[0].id, 'gemini-4-neon')
  assert.equal(agyModels[0].name, 'Gemini Neon')
  assert.deepEqual(agyModels[0].efforts.map(e => e.id), ['low', 'high'])
  assert.equal(agyModels[1].id, 'claude-opus-5-5')
  assert.equal(agyModels[2].id, 'gemini-pro-orchestrator')

  const kimiModels = parseKimiModelsOutput(JSON.stringify({
    models: {
      'kimi-code/k3.1-pro': {
        provider: 'managed:kimi-code',
        model: 'k3.1-pro',
        displayName: 'K3.1 Pro',
        maxContextSize: 256000,
        supportEfforts: ['low', 'high'],
        defaultEffort: 'high',
      },
      'lab/deepseek-v4.1-flash': {
        provider: 'lab',
        model: 'deepseek-v4.1-flash',
      },
    },
  }))
  assert.equal(kimiModels.length, 2)
  assert.equal(kimiModels[0].id, 'kimi-code/k3.1-pro')
  assert.equal(kimiModels[0].efforts.length, 2)
  assert.equal(kimiModels[1].id, 'lab/deepseek-v4.1-flash')

  const kimiTomlModels = parseKimiConfigToml(`
default_model = "lab/deepseek-v4.1-flash"
[models."kimi-code/k3"]
provider = "managed:kimi-code"
model = "k3"
display_name = "K3"
max_context_size = 256000
support_efforts = [ "low", "high", "max" ]
default_effort = "high"

[models."lab/deepseek-v4.1-flash"]
provider = "lab"
model = "deepseek-v4.1-flash"
support_efforts = [ "low", "high", "max" ]
default_effort = "max"

[models."qwen-token-plan/qwen4-max"]
provider = "qwen-token-plan"
model = "qwen4-max"
`)
  assert.equal(kimiTomlModels.length, 3)
  assert.deepEqual(kimiTomlModels.map(m => m.id), ['kimi-code/k3', 'lab/deepseek-v4.1-flash', 'qwen-token-plan/qwen4-max'])
  assert.deepEqual(kimiTomlModels[1].efforts.map(e => e.id), ['low', 'high', 'max'])

  const codexModels = parseCodexModelsList([
    { id: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'ultra' }], defaultReasoningEffort: 'low' },
    { id: 'gpt-reserve', visibility: 'hide' },
  ])
  assert.equal(codexModels.length, 1)
  assert.equal(codexModels[0].id, 'gpt-6.3-astra')
  assert.deepEqual(codexModels[0].efforts.map(e => e.id), ['low', 'ultra'])
})
