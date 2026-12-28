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
  mergeCodexContextWindows,
  buildCodexWebSearchArgs,
  formatCodexWebSearchOutput,
  formatAnthropicServerToolResult,
  createStreamJsonEventHandler,
  extractCreditMultiplier,
  resolveRuntimeCommand,
  runCliTurn,
  runZcodeAppServerTurn,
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
    { id: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', context_window: 272000, supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'ultra' }], defaultReasoningEffort: 'low' },
    { id: 'gpt-reserve', visibility: 'hide' },
  ])
  assert.equal(codexModels.length, 1)
  assert.equal(codexModels[0].id, 'gpt-6.3-astra')
  assert.equal(codexModels[0].contextWindow, 272000)
  assert.deepEqual(codexModels[0].efforts.map(e => e.id), ['low', 'ultra'])

  const merged = mergeCodexContextWindows(
    [{ id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra' }, { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', contextWindow: 500000 }],
    { 'gpt-6.3-astra': 272000, 'gpt-6.2-sol': 123456 },
  )
  assert.equal(merged[0].contextWindow, 272000)
  assert.equal(merged[1].contextWindow, 500000)
})

test('buildCodexWebSearchArgs and formatCodexWebSearchOutput handle actions, results, and server-side search', () => {
  assert.equal(buildCodexWebSearchArgs({ type: 'webSearch', query: '', action: null }).hasInfo, false)

  const searchArgs = buildCodexWebSearchArgs({
    type: 'webSearch',
    query: 'dsh plugins',
    action: { type: 'search', query: 'dsh plugins', queries: ['dsh plugins', 'deepseek harness'] },
  })
  assert.equal(searchArgs.hasInfo, true)
  assert.equal(searchArgs.args.action, 'search')
  assert.equal(searchArgs.args.query, 'dsh plugins')
  assert.deepEqual(searchArgs.args.queries, ['dsh plugins', 'deepseek harness'])

  const openPageOut = formatCodexWebSearchOutput({
    type: 'webSearch',
    query: '',
    action: { type: 'openPage', url: 'https://example.com/docs' },
    results: null,
  })
  assert.equal(openPageOut, 'Open page: https://example.com/docs (completed)')

  const findInPageOut = formatCodexWebSearchOutput({
    type: 'web_search',
    query: '',
    action: { type: 'find_in_page', url: 'https://example.com/docs', pattern: 'contextWindow' },
    results: null,
  })
  assert.equal(findInPageOut, 'Find in page: "contextWindow" (https://example.com/docs) (completed)')

  const resultsOut = formatCodexWebSearchOutput({
    type: 'webSearch',
    query: 'openai codex',
    action: { type: 'search', query: 'openai codex' },
    results: [
      { title: 'Codex Docs', url: 'https://example.com/codex', snippet: 'CLI agent docs' },
      { name: 'Release Notes', href: 'https://example.com/notes', summary: 'Latest changes' },
    ],
  })
  assert.match(resultsOut, /Search: openai codex/)
  assert.match(resultsOut, /1\. Codex Docs — https:\/\/example\.com\/codex/)
  assert.match(resultsOut, /CLI agent docs/)
  assert.match(resultsOut, /2\. Release Notes — https:\/\/example\.com\/notes/)
})

test('createCodexParser defers empty web_search start and emits populated query/results on completion', () => {
  const events = []
  const parser = createCodexParser(ev => events.push(ev))

  parser.handle({ type: 'item.started', item: { id: 'ws-1', type: 'web_search', query: '', action: null } })
  assert.equal(events.length, 0)

  parser.handle({
    type: 'item.completed',
    item: {
      id: 'ws-1',
      type: 'web_search',
      query: 'codex web search protocol',
      action: { type: 'search', query: 'codex web search protocol' },
      results: [{ title: 'Spec', url: 'https://example.com/spec', snippet: 'Item format' }],
    },
  })

  assert.equal(events.length, 2)
  assert.equal(events[0].type, 'tool-start')
  assert.equal(events[0].name, 'codex_web_search')
  assert.equal(JSON.parse(events[0].argumentsJson).query, 'codex web search protocol')
  assert.equal(events[1].type, 'tool-end')
  assert.equal(events[1].name, 'codex_web_search')
  assert.equal(events[1].isError, false)
  assert.match(events[1].output, /Search: codex web search protocol/)
  assert.match(events[1].output, /Spec — https:\/\/example\.com\/spec/)
})

test('codex app-server defers empty webSearch item/started and emits populated item/completed', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-codex-ws-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mockCli = join(dir, 'mock-codex.cjs')
  writeFileSync(mockCli, String.raw`
    const { createInterface } = require('node:readline')
    const send = obj => console.log(JSON.stringify(obj))
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { userAgent: 'mock/0.1' } })
      } else if (msg.method === 'thread/start') {
        send({ id: msg.id, result: { thread: { id: 'thr-ws-1' } } })
      } else if (msg.method === 'turn/start') {
        send({ id: msg.id, result: { turn: { id: 'turn-ws-1' } } })
        send({ method: 'item/started', params: { item: { id: 'ws-app-1', type: 'webSearch', query: '', action: null } } })
        send({ method: 'item/completed', params: { item: {
          id: 'ws-app-1',
          type: 'webSearch',
          query: 'codex app-server',
          action: { type: 'search', query: 'codex app-server', queries: ['codex app-server'] },
          results: [{ title: 'App Server', url: 'https://example.com/app-server', snippet: 'JSON-RPC protocol' }],
        } } })
        send({ method: 'turn/completed', params: { turn: { id: 'turn-ws-1', status: 'completed' } } })
      }
    })
  `)

  const events = []
  await runCliTurn({
    runtime: 'codex',
    command: mockCli,
    cwd: dir,
    prompt: 'search please',
    signal: AbortSignal.timeout(8000),
    onEvent: ev => events.push(ev),
  })

  const starts = events.filter(e => e.type === 'tool-start')
  const ends = events.filter(e => e.type === 'tool-end')
  assert.equal(starts.length, 1)
  assert.equal(starts[0].name, 'codex_web_search')
  assert.equal(JSON.parse(starts[0].argumentsJson).query, 'codex app-server')
  assert.equal(ends.length, 1)
  assert.equal(ends[0].name, 'codex_web_search')
  assert.equal(ends[0].isError, false)
  assert.match(ends[0].output, /App Server — https:\/\/example\.com\/app-server/)
})

test('createKimiAcpUpdateHandler ignores empty intermediate rawInput and falls back from empty rawOutput to content', () => {
  const events = []
  const handler = createKimiAcpUpdateHandler(ev => events.push(ev))

  handler.handle({ sessionUpdate: 'tool_call', toolCallId: 'acp-1', title: 'search', rawInput: {} })
  handler.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'acp-1', status: 'in_progress', rawInput: {} })
  handler.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'acp-1', status: 'in_progress', rawInput: '   ' })
  assert.equal(events.length, 0)

  handler.handle({ sessionUpdate: 'tool_call_update', toolCallId: 'acp-1', status: 'in_progress', rawInput: { query: 'hello' } })
  assert.equal(events.length, 1)
  assert.equal(events[0].type, 'tool-start')
  assert.deepEqual(JSON.parse(events[0].argumentsJson), { query: 'hello' })

  handler.handle({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'acp-1',
    status: 'completed',
    rawOutput: {},
    content: [
      { type: 'content', content: { type: 'text', text: 'real output' } },
      { type: 'diff', path: 'src/a.js', newText: 'const x = 1' },
    ],
  })
  assert.equal(events.length, 2)
  assert.equal(events[1].type, 'tool-end')
  assert.match(events[1].output, /real output/)
  assert.match(events[1].output, /diff: src\/a\.js/)
})

test('createStreamJsonEventHandler handles Anthropic server_tool_use, web_search_tool_result, and web_fetch_tool_result', () => {
  const events = []
  const handler = createStreamJsonEventHandler(ev => events.push(ev))

  handler.handle({
    type: 'assistant',
    message: {
      content: [
        { type: 'server_tool_use', id: 'srv-ws-1', name: 'web_search', input: { query: 'dsh plugin' } },
        {
          type: 'web_search_tool_result',
          tool_use_id: 'srv-ws-1',
          content: [{ title: 'DSH Docs', url: 'https://example.com/dsh', page_age: '2d ago', snippet: 'Guide' }],
        },
        { type: 'server_tool_use', id: 'srv-ws-2', name: 'web_search', input: { query: 'fail case' } },
        {
          type: 'web_search_tool_result',
          tool_use_id: 'srv-ws-2',
          content: { type: 'web_search_tool_result_error', error_code: 'too_many_requests' },
        },
        { type: 'server_tool_use', id: 'srv-wf-1', name: 'web_fetch', input: { url: 'https://example.com/page' } },
        {
          type: 'web_fetch_tool_result',
          tool_use_id: 'srv-wf-1',
          content: { url: 'https://example.com/page', content: { title: 'Page Title', source: { data: 'Page body text' } } },
        },
      ],
    },
  })

  assert.equal(events[0].type, 'tool-start')
  assert.equal(events[0].name, 'web_search')
  assert.equal(JSON.parse(events[0].argumentsJson).query, 'dsh plugin')
  assert.equal(events[1].type, 'tool-end')
  assert.equal(events[1].isError, false)
  assert.match(events[1].output, /DSH Docs \(2d ago\) — https:\/\/example\.com\/dsh/)

  assert.equal(events[3].type, 'tool-end')
  assert.equal(events[3].isError, true)
  assert.equal(events[3].output, 'too_many_requests')

  assert.equal(events[5].type, 'tool-end')
  assert.equal(events[5].isError, false)
  assert.match(events[5].output, /Page Title — https:\/\/example\.com\/page/)
  assert.match(events[5].output, /Page body text/)

  assert.equal(formatAnthropicServerToolResult({
    type: 'web_fetch_tool_result',
    content: { type: 'web_fetch_tool_result_error', error_code: 'url_not_accessible' },
  }).isError, true)
})

test('codex app-server maps imageView, imageGeneration, and collabAgentToolCall items', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-codex-items-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mockCli = join(dir, 'mock-codex-items.cjs')
  writeFileSync(mockCli, String.raw`
    const { createInterface } = require('node:readline')
    const send = obj => console.log(JSON.stringify(obj))
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { userAgent: 'mock/0.1' } })
      } else if (msg.method === 'thread/start') {
        send({ id: msg.id, result: { thread: { id: 'thr-it-1' } } })
      } else if (msg.method === 'turn/start') {
        send({ id: msg.id, result: { turn: { id: 'turn-it-1' } } })
        send({ method: 'item/completed', params: { item: { id: 'iv-1', type: 'imageView', path: 'C:/tmp/a.png' } } })
        send({ method: 'item/started', params: { item: { id: 'ig-1', type: 'imageGeneration', status: 'in_progress' } } })
        send({ method: 'item/completed', params: { item: { id: 'ig-1', type: 'imageGeneration', status: 'completed', revisedPrompt: 'a cute cat' } } })
        send({ method: 'item/started', params: { item: { id: 'co-1', type: 'collabAgentToolCall', tool: 'spawnAgent', prompt: 'run tests', model: 'gpt-6' } } })
        send({ method: 'item/completed', params: { item: { id: 'co-1', type: 'collabAgentToolCall', tool: 'spawnAgent', status: 'completed', agentsStates: { 'agent-1': { status: 'completed' } } } } })
        send({ method: 'turn/completed', params: { turn: { id: 'turn-it-1', status: 'completed' } } })
      }
    })
  `)

  const events = []
  await runCliTurn({
    runtime: 'codex',
    command: mockCli,
    cwd: dir,
    prompt: 'items',
    signal: AbortSignal.timeout(8000),
    onEvent: ev => events.push(ev),
  })

  const ends = events.filter(e => e.type === 'tool-end')
  assert.deepEqual(ends.map(e => e.name), ['codex_view_image', 'codex_image_gen', 'codex_collab'])
  assert.match(ends[0].output, /C:\/tmp\/a\.png/)
  assert.match(ends[1].output, /a cute cat/)
  assert.match(ends[2].output, /Collab: spawnAgent/)
  assert.match(ends[2].output, /agent-1: completed/)
})

test('runZcodeAppServerTurn defers empty tool.updated until real input arrives', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-zcode-tool-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  const mockCli = join(dir, 'mock-zcode.cjs')
  writeFileSync(mockCli, String.raw`
    const { createInterface } = require('node:readline')
    const send = obj => console.log(JSON.stringify(obj))
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') {
        send({ id: msg.id, result: { ok: true } })
      } else if (msg.method === 'session/create') {
        send({ id: msg.id, result: { session: { sessionId: 'z-1' } } })
      } else if (msg.method === 'session/subscribe') {
        send({ id: msg.id, result: { ok: true } })
      } else if (msg.method === 'session/send') {
        send({ id: msg.id, result: { ok: true } })
        send({ method: 'session/event', params: { type: 'tool.updated', payload: { toolCallId: 'zt-1', toolName: 'search', status: 'pending', input: {} } } })
        send({ method: 'session/event', params: { type: 'tool.updated', payload: { toolCallId: 'zt-1', toolName: 'search', status: 'running', input: { query: 'zcode docs' } } } })
        send({ method: 'session/event', params: { type: 'tool.updated', payload: { toolCallId: 'zt-1', toolName: 'search', status: 'completed', result: { output: 'found 3 results' } } } })
        send({ method: 'session/event', params: { type: 'turn.completed', payload: { response: 'done' } } })
      }
    })
  `)

  const events = []
  await runZcodeAppServerTurn({
    resolved: resolveRuntimeCommand('zcode', mockCli),
    prompt: 'hi',
    cwd: dir,
    signal: AbortSignal.timeout(8000),
    onEvent: ev => events.push(ev),
  })

  const starts = events.filter(e => e.type === 'tool-start')
  const ends = events.filter(e => e.type === 'tool-end')
  assert.equal(starts.length, 1)
  assert.deepEqual(JSON.parse(starts[0].argumentsJson), { query: 'zcode docs' })
  assert.equal(ends.length, 1)
  assert.match(ends[0].output, /found 3 results/)
})

test('extractCreditMultiplier parses varied formats and ignores non-multiplier text', () => {
  assert.deepEqual(extractCreditMultiplier('x0.53'), { multiplier: 0.53, text: 'x0.53 credits' })
  assert.deepEqual(extractCreditMultiplier('x0.00 credits'), { multiplier: 0, text: 'x0.00 credits' })
  assert.deepEqual(extractCreditMultiplier('x0.29 credits'), { multiplier: 0.29, text: 'x0.29 credits' })
  assert.deepEqual(extractCreditMultiplier('1.5倍积分'), { multiplier: 1.5, text: 'x1.5 credits' })
  assert.deepEqual(extractCreditMultiplier(0.7), { multiplier: 0.7, text: 'x0.7 credits' })
  assert.equal(extractCreditMultiplier('fast reasoning model'), null)
  assert.equal(extractCreditMultiplier(''), null)
})

test('usage events emit accurate inputTokensIncludesCache, cumulative, and creditsMode flags', async (t) => {
  // Pi: disjoint & per-step
  const piEvents = []
  const pi = createPiParser(ev => piEvents.push(ev))
  pi.handle({ type: 'message_end', message: { role: 'assistant', content: [], usage: { input: 500, output: 100, cacheRead: 10000 } } })
  assert.equal(piEvents[0].inputTokensIncludesCache, false)
  assert.equal(piEvents[0].cumulative, false)

  // Claude / Qoder stream-json: disjoint & cumulative
  const sjEvents = []
  const sj = createStreamJsonEventHandler(ev => sjEvents.push(ev))
  sj.handle({ type: 'result', usage: { input_tokens: 400, cache_read_input_tokens: 8000, output_tokens: 200 }, total_credits: 1.25 })
  assert.equal(sjEvents[0].inputTokensIncludesCache, false)
  assert.equal(sjEvents[0].cumulative, true)
  assert.equal(sjEvents[0].creditsMode, 'total')

  // ACP: totalCredit vs credit
  const acpEvents = []
  const acp = createKimiAcpUpdateHandler(ev => acpEvents.push(ev), { runtime: 'workbuddy' })
  acp.handle({ sessionUpdate: 'usage_update', _meta: { 'codebuddy.ai/totalCredit': 0.8 }, usage: { inputTokens: 1000, outputTokens: 50 } })
  acp.handle({ sessionUpdate: 'usage_update', _meta: { 'codebuddy.ai/credits': 0.3 }, usage: { inputTokens: 2000, outputTokens: 100 } })
  assert.equal(acpEvents[0].creditsMode, 'total')
  assert.equal(acpEvents[1].creditsMode, 'delta')

  // Codex app-server multi-step fresh thread sums step deltas cleanly
  const dir = mkdtempSync(join(tmpdir(), 'cli-agents-codex-usage-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mockCli = join(dir, 'mock-codex-usage.cjs')
  writeFileSync(mockCli, String.raw`
    const { createInterface } = require('node:readline')
    const send = obj => console.log(JSON.stringify(obj))
    createInterface({ input: process.stdin }).on('line', line => {
      if (!line.trim()) return
      const msg = JSON.parse(line)
      if (msg.method === 'initialize') send({ id: msg.id, result: { userAgent: 'mock/0.1' } })
      else if (msg.method === 'thread/start') send({ id: msg.id, result: { thread: { id: 'thr-u-1' } } })
      else if (msg.method === 'thread/resume') send({ id: msg.id, result: { thread: { id: msg.params.threadId } } })
      else if (msg.method === 'turn/start') {
        send({ id: msg.id, result: { turn: { id: 'turn-u-1' } } })
        if (msg.params.threadId === 'thr-resumed') {
          // Prior thread already had 10000/2000; step 1 adds 500/50; step 2 adds 700/80
          send({ method: 'thread/tokenUsage/updated', params: { tokenUsage: {
            total: { inputTokens: 10500, cachedInputTokens: 300, outputTokens: 2050 },
            last: { inputTokens: 500, cachedInputTokens: 300, outputTokens: 50 },
          } } })
          send({ method: 'thread/tokenUsage/updated', params: { tokenUsage: {
            total: { inputTokens: 11200, cachedInputTokens: 600, outputTokens: 2130 },
            last: { inputTokens: 700, cachedInputTokens: 300, outputTokens: 80 },
          } } })
        } else {
          send({ method: 'thread/tokenUsage/updated', params: { tokenUsage: {
            total: { inputTokens: 1000, cachedInputTokens: 200, outputTokens: 100 },
            last: { inputTokens: 1000, cachedInputTokens: 200, outputTokens: 100 },
          } } })
          send({ method: 'thread/tokenUsage/updated', params: { tokenUsage: {
            total: { inputTokens: 2500, cachedInputTokens: 1200, outputTokens: 300 },
            last: { inputTokens: 1500, cachedInputTokens: 1000, outputTokens: 200 },
          } } })
        }
        send({ method: 'turn/completed', params: { turn: { id: 'turn-u-1', status: 'completed' } } })
      }
    })
  `)

  const freshEv = []
  await runCliTurn({ runtime: 'codex', command: mockCli, cwd: dir, prompt: 'fresh', signal: AbortSignal.timeout(8000), onEvent: e => freshEv.push(e) })
  const freshLast = freshEv.filter(e => e.type === 'usage').at(-1)
  assert.equal(freshLast.inputTokens, 2500)
  assert.equal(freshLast.cacheReadTokens, 1200)
  assert.equal(freshLast.outputTokens, 300)
  assert.equal(freshLast.inputTokensIncludesCache, true)
  assert.equal(freshLast.cumulative, true)

  const resumedEv = []
  await runCliTurn({ runtime: 'codex', command: mockCli, cwd: dir, externalSessionId: 'thr-resumed', prompt: 'resume', signal: AbortSignal.timeout(8000), onEvent: e => resumedEv.push(e) })
  const resumedLast = resumedEv.filter(e => e.type === 'usage').at(-1)
  assert.equal(resumedLast.inputTokens, 1200)
  assert.equal(resumedLast.cacheReadTokens, 600)
  assert.equal(resumedLast.outputTokens, 130)
})
