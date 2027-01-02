/** Convert the three CLI wire formats to one DSH request. No upstream HTTP here. */
import { createHash } from 'node:crypto'
import { createAssistantMessage, createToolResultMessage } from '@deepseek-ai/dsh-llm'

/** Only these gateway-owned messages may cross the HTTP boundary. */
export class ProtocolError extends Error {}

const array = value => Array.isArray(value) ? value : []
const text = value => ({ type: 'text', text: String(value ?? '') })
const plain = value => typeof value === 'string' ? value : array(value).map(b => b.text ?? '').join('\n')
const objectSchema = { type: 'object', properties: {} }

function toolsFor(declarations) {
  const names = new Map()
  const schemas = []
  // Many providers accept only flat function names of up to 64 characters.
  function nameOf(name, namespace) {
    if (!name || typeof name !== 'string') throw new ProtocolError('缺少工具名称')
    if (!namespace && /^[\w-]{1,64}$/.test(name)) return name
    const suffix = createHash('sha256').update(JSON.stringify([namespace, name])).digest('hex').slice(0, 12)
    return (namespace ? namespace + '_' : '').concat(name).replace(/[^\w-]/g, '_').slice(0, 50) + '_' + suffix
  }
  function add(tool, namespace) {
    if (tool.type === 'namespace') {
      for (const item of array(tool.tools)) add(item, tool.name)
      return
    }
    // Hosted tools (web search, image generation etc.) can't be run locally by the CLI.
    if (tool.type && !['function', 'custom', 'custom_tool'].includes(tool.type)) return
    const fn = tool.function ?? tool
    const custom = tool.type === 'custom'
    const name = nameOf(fn.name, namespace)
    if (names.has(name)) throw new ProtocolError('工具名重复，请检查 CLI 工具配置')
    names.set(name, { name: fn.name, namespace, custom })
    const parameters = custom
      ? { type: 'object', properties: { input: { type: 'string', description: 'Raw tool input' } }, required: ['input'] }
      : fn.input_schema ?? fn.parameters ?? objectSchema
    const description = [namespace && namespace + '.' + fn.name, fn.description, custom && fn.format?.definition]
      .filter(Boolean).join('\n')
    schemas.push({ name, description, parameters })
  }
  for (const tool of array(declarations)) add(tool)
  return { names, schemas, nameOf }
}

async function contentBlocks(content, scope) {
  if (typeof content === 'string') return [text(content)]
  const blocks = []
  for (const part of array(content)) {
    if (['text', 'input_text', 'output_text'].includes(part.type)) blocks.push(text(part.text))
    else if (part.type === 'thinking') blocks.push({ type: 'reasoning', text: part.thinking })
    else if (['image', 'image_url', 'input_image'].includes(part.type)) {
      if (!scope.vision) throw new ProtocolError('所选 DSH 模型不支持图片输入')
      const value = part.source?.type === 'base64'
        ? 'data:' + part.source.media_type + ';base64,' + part.source.data
        : part.image_url?.url ?? part.image_url
      // Never fetch a URL or read a path supplied by a CLI request.
      const match = typeof value === 'string' && /^data:(image\/(?:png|jpeg|webp|gif));base64,([a-zA-Z0-9+/=]+)$/.exec(value)
      if (!match || !scope.attachments?.saveImages) throw new ProtocolError('图片必须为 DSH 可保存的内嵌图片')
      const [attachment] = await scope.attachments.saveImages([{ mediaType: match[1], data: Buffer.from(match[2], 'base64') }])
      blocks.push({ type: 'image', attachment })
    } else if (part.type === 'tool_reference') blocks.push(text(part.tool_name))
    else if (part.type === 'document' || part.type === 'input_file') throw new ProtocolError('当前模型网关不支持直接发送文档')
  }
  return blocks
}

export async function translateRequest(body, protocol, scope, signal) {
  const { route, reasoningEffort, sessionId } = scope
  const { names, schemas, nameOf } = toolsFor(body.tools)
  const messages = []
  const system = [plain(body.instructions), plain(body.system)].filter(Boolean)
  const raw = protocol === 'responses' ? body.input : body.messages
  const items = typeof raw === 'string' ? [{ role: 'user', content: raw }] : array(raw)
  let pending = []

  function call(id, name, args, namespace) {
    if (!id) throw new ProtocolError('缺少工具调用 ID')
    pending.push({ type: 'tool-call', id, name: nameOf(name, namespace),
      arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}) })
  }
  function flush() {
    if (!pending.length) return
    const calls = pending.filter(b => b.type === 'tool-call')
    const replay = scope.replay.get(calls[0]?.id)
    // The client may omit reasoning or opaque provider state when returning tool results.
    if (replay && replay.ids.length === calls.length && replay.ids.every((id, i) => id === calls[i].id)) {
      messages.push(replay.message)
    } else {
      messages.push(createAssistantMessage({ source: route, content: pending }))
    }
    pending = []
  }
  async function result(callId, output, isError = false) {
    flush()
    if (!callId) throw new ProtocolError('缺少工具结果 ID')
    const content = await contentBlocks(output, scope)
    messages.push(createToolResultMessage({ callId, content: content.length ? content : [text('')], isError }))
  }
  for (const item of items) {
    signal.throwIfAborted()
    if (item.type === 'function_call' || item.type === 'custom_tool_call') {
      call(item.call_id, item.name, item.type === 'function_call' ? item.arguments : { input: item.input }, item.namespace)
    } else if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
      await result(item.call_id, item.output)
    } else if (item.role === 'tool') {
      await result(item.tool_call_id, item.content)
    } else if (item.role === 'system' || item.role === 'developer') {
      flush()
      const value = plain(item.content)
      if (value && messages.length === 0) system.push(value)
      else if (value) messages.push({ role: 'user', content: [text('<developer>\n' + value + '\n</developer>')] })
    } else if (item.role === 'assistant') {
      if (item.reasoning_content) pending.push({ type: 'reasoning', text: item.reasoning_content })
      for (const part of Array.isArray(item.content) ? item.content : [item.content]) {
        if (part?.type === 'tool_use') call(part.id, part.name, part.input)
        else if (part != null) pending.push(...await contentBlocks(typeof part === 'string' ? part : [part], scope))
      }
      for (const tool of array(item.tool_calls)) call(tool.id, tool.function.name, tool.function.arguments)
    } else if (item.role === 'user') {
      flush()
      const parts = array(item.content)
      for (const part of parts) {
        if (part.type === 'tool_result') await result(part.tool_use_id, part.content, Boolean(part.is_error))
      }
      const content = await contentBlocks(item.content, scope)
      if (content.length) messages.push({ role: 'user', content })
    }
  }
  flush()
  if (!messages.length) throw new ProtocolError('模型请求没有可用的对话内容')
  const requested = body.max_tokens ?? body.max_output_tokens ?? body.max_completion_tokens
  const cap = Number.isSafeInteger(requested) && requested > 0
    ? Math.min(requested, scope.maxTokens || requested)
    : protocol === 'messages' ? scope.maxTokens : undefined
  return {
    names, options: {
      ...route, sessionId, messages, signal,
      ...(system.length && { system: system.join('\n\n') }),
      ...(schemas.length && { tools: schemas }),
      ...(cap && { maxTokens: cap }),
      ...(reasoningEffort && { reasoningEffort }),
    },
  }
}

/** Retain only recent tool-producing messages until this turn ends. */
export function rememberCalls(scope, blocks, replayState) {
  const ids = blocks.filter(b => b.type === 'tool-call').map(b => b.id)
  if (!ids.length) return
  const source = { ...scope.route, ...(replayState && { replayState }) }
  const message = createAssistantMessage({ source, content: blocks })
  scope.replay.set(ids[0], { ids, message })
  if (scope.replay.size > 32) scope.replay.delete(scope.replay.keys().next().value)
}
