import { randomUUID } from 'node:crypto'
import { ProtocolError, rememberCalls } from './model-protocol.js'
import { MODEL_ALIAS } from './model-launch.js'

const uid = type => type + '_' + randomUUID().replaceAll('-', '')

function tokenCounts(protocol, usage) {
  const { inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0, reasoningTokens = 0 } = usage
  const input = inputTokens + cacheReadTokens + cacheWriteTokens
  const total_tokens = input + outputTokens
  if (protocol === 'messages') return {
    input_tokens: inputTokens, output_tokens: outputTokens,
    cache_read_input_tokens: cacheReadTokens, cache_creation_input_tokens: cacheWriteTokens,
  }
  if (protocol === 'responses') return {
    input_tokens: input, output_tokens: outputTokens, total_tokens,
    input_tokens_details: { cached_tokens: cacheReadTokens },
    output_tokens_details: { reasoning_tokens: reasoningTokens },
  }
  return {
    prompt_tokens: input, completion_tokens: outputTokens, total_tokens,
    prompt_tokens_details: { cached_tokens: cacheReadTokens },
    completion_tokens_details: { reasoning_tokens: reasoningTokens },
  }
}

// Emit the protocol's framing as text arrives. A tool is exposed only after DSH
// validates and commits its complete block (including any corrected arguments).
export async function writeOutput({ res, protocol, stream, chunks, scope, names, signal }) {
  const responses = protocol === 'responses'
  const anthropic = protocol === 'messages'
  const id = uid(responses ? 'resp' : anthropic ? 'msg' : 'chatcmpl')
  const created = Math.floor(Date.now() / 1000)
  const model = MODEL_ALIAS
  const out = []
  const blocks = []
  const calls = []
  let text = ''
  let reasoning = ''
  let usage = {}
  let finish
  let seq = 0
  let open
  const frame = (type, data) => {
    if (!stream) return
    if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' })
    const payload = type ? { type, ...(responses && { sequence_number: seq++ }), ...data } : data
    res.write((type ? 'event: ' + type + '\n' : '') + 'data: ' + JSON.stringify(payload) + '\n\n')
  }
  const chat = (delta, finish_reason = null, extra = {}) => frame(null, {
    id, model, created, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }], ...extra,
  })
  const start = { id, model, ...(responses
    ? { object: 'response', created_at: created, status: 'in_progress', output: [] }
    : { type: 'message', role: 'assistant', content: [], stop_reason: null, stop_sequence: null, usage: tokenCounts(protocol, {}) }) }
  let started = false
  function begin() {
    if (started) return
    started = true
    if (responses) frame('response.created', { response: start })
    else if (anthropic) frame('message_start', { message: start })
    else chat({ role: 'assistant', content: '' })
  }

  function visible(delta, thinking) {
    if (!delta) return
    begin()
    if (thinking) reasoning += delta
    else text += delta
    if (!responses && !anthropic) {
      chat(thinking ? { reasoning_content: delta } : { content: delta })
      return
    }
    if (open?.thinking !== thinking) {
      close()
      const index = out.length
      if (anthropic) {
        const item = thinking ? { type: 'thinking', thinking: '' } : { type: 'text', text: '' }
        open = { thinking, index, item }
        frame('content_block_start', { index, content_block: item })
      } else {
        const item = thinking ? { id: uid('rs'), type: 'reasoning', summary: [] }
          : { id: uid('msg'), type: 'message', role: 'assistant', content: [], status: 'in_progress' }
        const part = thinking ? { type: 'summary_text', text: '' } : { type: 'output_text', text: '', annotations: [] }
        const key = { output_index: index, item_id: item.id, ...(thinking ? { summary_index: 0 } : { content_index: 0 }) }
        open = { thinking, index, item, part, key }
        frame('response.output_item.added', { output_index: index, item })
        frame(thinking ? 'response.reasoning_summary_part.added' : 'response.content_part.added', { ...key, part })
      }
    }
    if (anthropic) {
      open.item[thinking ? 'thinking' : 'text'] += delta
      frame('content_block_delta', { index: open.index,
        delta: thinking ? { type: 'thinking_delta', thinking: delta } : { type: 'text_delta', text: delta } })
    } else {
      open.part.text += delta
      frame(thinking ? 'response.reasoning_summary_text.delta' : 'response.output_text.delta', { ...open.key, delta })
    }
  }
  function close() {
    if (!open) return
    const { thinking, index, item, part, key } = open
    if (anthropic) frame('content_block_stop', { index })
    else {
      frame(thinking ? 'response.reasoning_summary_text.done' : 'response.output_text.done', { ...key, text: part.text })
      frame(thinking ? 'response.reasoning_summary_part.done' : 'response.content_part.done', { ...key, part })
      if (thinking) item.summary.push(part)
      else { item.content.push(part); item.status = 'completed' }
      frame('response.output_item.done', { output_index: index, item })
    }
    out.push(item)
    open = undefined
  }

  function tool(block) {
    const original = names.get(block.name)
    if (!original) throw new ProtocolError('模型请求了未注册的工具')
    const { name, namespace, custom } = original
    const args = block.arguments || '{}'
    const parsed = JSON.parse(args)
    const index = out.length
    const call = { id: block.id, type: 'function', function: { name, arguments: args } }
    if (anthropic) {
      const item = { type: 'tool_use', id: block.id, name, input: {} }
      frame('content_block_start', { index, content_block: item })
      frame('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: args } })
      frame('content_block_stop', { index })
      out.push({ ...item, input: parsed })
    } else if (responses) {
      const field = custom ? 'input' : 'arguments'
      const value = custom ? parsed.input : args
      if (typeof value !== 'string') throw new ProtocolError('工具参数无效')
      const item = { type: custom ? 'custom_tool_call' : 'function_call', id: uid(custom ? 'ctc' : 'fc'),
        status: 'in_progress', call_id: block.id, name, ...(namespace && { namespace }), [field]: '' }
      frame('response.output_item.added', { output_index: index, item })
      const prefix = custom ? 'response.custom_tool_call_input' : 'response.function_call_arguments'
      const key = { output_index: index, item_id: item.id }
      frame(prefix + '.delta', { ...key, delta: value })
      frame(prefix + '.done', { ...key, name, [field]: value })
      item[field] = value
      item.status = 'completed'
      frame('response.output_item.done', { output_index: index, item })
      out.push(item)
    } else chat({ tool_calls: [{ index: calls.length, ...call }] })
    calls.push(call)
  }

  const streamed = new Set()
  for await (const c of chunks) {
    signal.throwIfAborted()
    if (c.type === 'usage') usage = c.usage
    else if (c.type === 'text-delta' || c.type === 'reasoning-delta') {
      if (c.text) streamed.add(c.index)
      visible(c.text, c.type === 'reasoning-delta')
    } else if (c.type === 'block-end') {
      const b = c.block
      blocks.push(b)
      begin()
      if (b.type === 'tool-call') { close(); tool(b) }
      else if (b.type === 'text' || b.type === 'reasoning') {
        if (!streamed.has(c.index)) visible(b.text, b.type === 'reasoning')
        close()
      }
    } else if (c.type === 'finish') {
      finish = c
      break
    }
  }
  signal.throwIfAborted()
  const kind = finish?.reason?.kind
  if (!['stop', 'tool-calls', 'max-tokens'].includes(kind)) {
    const code = finish?.reason?.failure?.code
    throw new ProtocolError('DSH 模型调用失败' + (/^[A-Z_]{2,64}$/.test(code) ? ' (' + code + ')' : ''))
  }
  if (kind === 'tool-calls' && !calls.length) throw new ProtocolError('DSH 未返回完整工具调用')
  begin()
  close()
  rememberCalls(scope, blocks, finish.replayState)
  scope.onUsage?.(usage)
  const counts = tokenCounts(protocol, usage)
  const limit = kind === 'max-tokens'
  let result
  if (responses) {
    result = { ...start, output: out, usage: counts, status: limit ? 'incomplete' : 'completed',
      ...(limit && { incomplete_details: { reason: 'max_output_tokens' } }) }
    frame('response.' + result.status, { response: result })
  } else if (anthropic) {
    const stop_reason = limit ? 'max_tokens' : calls.length ? 'tool_use' : 'end_turn'
    result = { ...start, content: out, stop_reason, usage: counts }
    frame('message_delta', { delta: { stop_reason, stop_sequence: null }, usage: counts })
    frame('message_stop', {})
  } else {
    const finish_reason = limit ? 'length' : calls.length ? 'tool_calls' : 'stop'
    const message = { role: 'assistant', content: text || null, ...(reasoning && { reasoning_content: reasoning }),
      ...(calls.length && { tool_calls: calls }) }
    result = { id, model, created, object: 'chat.completion', choices: [{ index: 0, message, finish_reason }], usage: counts }
    chat({}, finish_reason, { usage: counts })
    if (stream) res.write('data: [DONE]\n\n')
  }
  if (stream) res.end()
  else res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
}
