import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { MODEL_ALIAS, claudeOutputLimit } from './model-launch.js'
import { parseRoute, resolveRoute } from './model-routes.js'
import { ProtocolError, translateRequest } from './model-protocol.js'
import { writeOutput } from './model-output.js'

const endpoints = new Map([
  ['/v1/responses', 'responses'],
  ['/v1/messages', 'messages'],
  ['/v1/chat/completions', 'chat'],
])
const MAX_BYTES = 32 * 1024 * 1024

function json(res, status, data) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end(JSON.stringify(data))
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BYTES) throw new Error('模型请求超过 32 MiB')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** Bracket one complete turn, including multiple model calls and CLI tool execution. */
export async function runWithModelGateway(ctx, options, run, sessionId) {
  const { model, runtime, signal, reasoningEffort, onEvent } = options
  const route = parseRoute(model, runtime)
  if (!route) return run(options)
  const gateway = await openModelGateway({
    llm: ctx.llm, attachments: ctx.get?.('attachments'), sessionId, reasoningEffort, signal, route,
    runtime, env: options.env,
    onUsage: usage => onEvent({ ...usage, type: 'usage', cumulative: false, inputTokensIncludesCache: false }),
  })
  let failure
  try {
    await run({
      ...options, modelGateway: gateway,
      onEvent(event) {
        // Token counts already came from the provider, including auxiliary requests.
        if (event.type === 'usage') return
        if (event.type === 'error') {
          failure = new Error(String(event.message).replaceAll(gateway.token, '[redacted]'))
          return
        }
        if (event.type === 'context') event = { ...event, contextWindow: gateway.contextWindow }
        onEvent(event)
      },
    })
    if (failure) throw failure
    gateway.verify()
  } catch (err) {
    if (signal?.aborted) throw err
    throw new Error(String(err?.message || err).replaceAll(gateway.token, '[redacted]'))
  } finally {
    gateway.dispose()
  }
}

/** An independent loopback listener and capability for one CLI turn, never an MCP token. */
export async function openModelGateway({ llm, route, sessionId, reasoningEffort, attachments, signal, onUsage, runtime, env }) {
  signal?.throwIfAborted()
  const info = await resolveRoute(llm, route, signal)
  if (reasoningEffort && !info.reasoning?.efforts?.some(e => e.id === reasoningEffort)) {
    throw new Error('该思考强度已不可用，请重新选择 DSH 模型')
  }
  signal?.throwIfAborted()
  const token = randomBytes(32).toString('base64url')
  const lifetime = new AbortController()
  const scope = {
    route, sessionId, reasoningEffort, attachments, onUsage, replay: new Map(),
    vision: info.inputModalities?.includes('image') === true,
    maxTokens: runtime === 'claude' ? claudeOutputLimit(info.defaultMaxTokens, env) : info.defaultMaxTokens,
  }
  let completed = 0
  let lastError
  const server = createServer(async (req, res) => {
    const disconnect = new AbortController()
    const requestSignal = AbortSignal.any([lifetime.signal, disconnect.signal])
    res.on('close', () => { if (!res.writableEnded) disconnect.abort() })
    const path = req.url.split('?')[0]
    const protocol = endpoints.get(path)
    const fail = (status, message) => json(res, status, { type: 'error', error: { type: 'api_error', message } })
    if (req.headers.origin || (req.headers.authorization !== 'Bearer ' + token && req.headers['x-api-key'] !== token)) {
      return fail(401, 'Unauthorized')
    }
    if (req.method === 'GET' && path === '/v1/models') {
      return json(res, 200, { object: 'list', data: [{ id: MODEL_ALIAS, object: 'model', owned_by: 'dsh' }] })
    }
    if (!protocol || req.method !== 'POST') return fail(404, 'Unknown endpoint')
    if (Number(req.headers['content-length']) > MAX_BYTES) return fail(413, 'Request too large')
    let stage = 'read'
    try {
      const body = await readBody(req)
      if (body?.model !== MODEL_ALIAS) return fail(400, '当前会话未授权该模型')
      if (body.previous_response_id) return fail(400, '请发送完整模型上下文')
      stage = 'translate'
      const { options, names } = await translateRequest(body, protocol, scope, requestSignal)
      requestSignal.throwIfAborted()
      stage = 'stream'
      await writeOutput({ res, protocol, stream: body.stream === true, scope, names,
        chunks: llm.stream(options), signal: requestSignal })
      completed++
      lastError = undefined
    } catch (err) {
      if (requestSignal.aborted || res.destroyed) return
      // Arbitrary adapter exceptions can contain request payloads, URLs or provider secrets.
      const msg = stage === 'read' ? '无法读取模型请求'
        : err instanceof ProtocolError ? err.message : 'DSH 模型请求失败，请检查供应商、模型和工具支持。'
      lastError = new Error(msg)
      if (res.headersSent) res.destroy()
      else fail(stage === 'stream' ? 502 : 400, msg)
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  server.unref()
  function dispose() {
    signal?.removeEventListener('abort', dispose)
    if (lifetime.signal.aborted) return
    lifetime.abort()
    server.close()
    server.closeAllConnections()
    scope.replay.clear()
  }
  signal?.addEventListener('abort', dispose, { once: true })
  if (signal?.aborted) { dispose(); signal.throwIfAborted() }
  return {
    url: 'http://127.0.0.1:' + server.address().port, token,
    contextWindow: info.context?.contextWindow, maxTokens: scope.maxTokens, vision: scope.vision,
    verify() {
      if (lastError) throw lastError
      if (!completed) throw new Error('未收到 DSH 模型响应，请检查 CLI 版本和模型设置。')
    },
    dispose,
  }
}
