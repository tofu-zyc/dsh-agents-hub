/**
 * Bridges native CLI agent turns onto DSH's native Session log and real-time
 * `agent/assistant-stream` channel so external CLIs render as first-class
 * streaming chats with collapsible thinking blocks and tool cards.
 *
 * @module dsh-plugin-cli-agents/bridge
 */
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import {
  AssistantStreamAccumulator,
  BlockAssembler,
  LlmError,
  createAssistantMessage,
  createToolResultMessage,
} from '@deepseek-ai/dsh-llm'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { AgyModelError, DEFAULT_MODEL_ID, RUNTIME_META, runCliTurn } from './drivers.js'
import {
  collectTurnDeliverables,
  createWorkspaceLinkStream,
  extractCandidatePathsFromText,
  extractCandidatePathsFromTool,
} from './deliverables.js'
import { parseRoute } from './model-routes.js'
import { runWithModelGateway } from './model-gateway.js'
import { buildCrossAgentHandoff } from './handoff.js'
import { toolView, toolResultView } from './tool-view.js'
import { CREDITS_RECORD_TYPE } from './usage.js'

export const BINDING_RECORD_TYPE = 'plugin:cli-agents/binding'

// The chat UI uses these DSH codes to select its headline. Keep diagnostics
// specific to the CLI and don't mistake an output cap for a full input window.
function cliFailure(runtime, error, routed) {
  if (error instanceof LlmError) return error
  if (error instanceof AgyModelError) return new LlmError(error.message, error.code)
  const message = String(error?.message || error || 'CLI 执行失败')
  if (runtime === 'claude') {
    const limit = /Claude['’]s response exceeded the ([\d,]+) output token maximum/i.exec(message)?.[1]
    if (limit) {
      const advice = routed
        ? '请分段继续输出，或检查 CLAUDE_CODE_MAX_OUTPUT_TOKENS 和所选 DSH 模型的输出上限。'
        : '请分段继续输出，或检查 CLAUDE_CODE_MAX_OUTPUT_TOKENS。'
      return new LlmError(`Claude Code 单次回复达到 ${limit} 个输出 token 的上限。${advice}`, 'INVALID_REQUEST')
    }
  }
  return new LlmError(message, 'UNKNOWN', { cause: error })
}

function isValidBindingState(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  if (value.activeKey !== undefined && typeof value.activeKey !== 'string') return false
  if (value.activeRuntime !== null && typeof value.activeRuntime !== 'string') return false
  if (!value.sessions || typeof value.sessions !== 'object' || Array.isArray(value.sessions)) return false
  for (const [k, v] of Object.entries(value.sessions)) {
    if (typeof k !== 'string' || typeof v !== 'string') return false
  }
  return true
}

const bindingStateSchema = {
  parse(value) {
    const res = this.safeParse(value)
    if (!res.success) throw res.error
    return res.data
  },
  safeParse(value) {
    if (isValidBindingState(value)) {
      return {
        success: true,
        data: { activeRuntime: value.activeRuntime, ...(value.activeKey && { activeKey: value.activeKey }), sessions: { ...value.sessions } },
      }
    }
    return { success: false, error: new Error('invalid cliAgentsBinding state') }
  },
}

const bindingViewSchema = {
  parse(value) {
    const res = this.safeParse(value)
    if (!res.success) throw res.error
    return res.data
  },
  safeParse(value) {
    if (value && typeof value === 'object' && value.version === 2 && isValidBindingState(value)) {
      return {
        success: true,
        data: {
          version: 2,
          activeRuntime: value.activeRuntime,
          sessions: { ...value.sessions },
        },
      }
    }
    return { success: false, error: new Error('invalid cliAgentsBinding view') }
  },
}

/**
 * Projection definition that folds `plugin:cli-agents/binding` records from
 * live or resumed sessions in O(1), storing per-runtime external session IDs
 * and exposing a client-visible wire view for badges & sidebar icons.
 */
export const bindingProjectionDefinition = {
  key: 'cliAgentsBinding',
  stateVersion: 4,
  stateSchema: bindingStateSchema,
  init: () => ({ activeRuntime: null, sessions: {} }),
  apply: (state, event) => {
    // A fork inherits the transcript, never its parent's mutable CLI threads.
    // A normal session restore also has a marker, without the inherited flag.
    if (event.type === 'session/end-seed' && event.data?.inherited === true) {
      return { activeRuntime: state.activeRuntime, sessions: {} }
    }
    const record = pluginRecordOf(event)
    if (!record || record.type !== BINDING_RECORD_TYPE) return state
    const data = record.data
    if (!data || typeof data !== 'object') return state
    const runtime = typeof data.runtime === 'string' ? data.runtime : state.activeRuntime
    const extId = typeof data.externalSessionId === 'string' && data.externalSessionId.length > 0
      ? data.externalSessionId
      : null
    const key = data.modelRoute ? runtime + '|' + data.modelRoute : runtime
    const prevExtId = key ? state.sessions[key] ?? null : null
    if (key === (state.activeKey || state.activeRuntime) && (!extId || extId === prevExtId)) return state
    const sessions = extId && key ? { ...state.sessions, [key]: extId } : state.sessions
    return { activeRuntime: runtime, ...(data.modelRoute && { activeKey: key }), sessions }
  },
  wire: {
    viewSchema: bindingViewSchema,
    view: (state) => ({
      version: 2,
      activeRuntime: state.activeRuntime,
      sessions: { ...state.sessions },
    }),
  },
}

/**
 * Read the saved external session binding for a session.
 * Returns `{ activeRuntime, sessions, runtime, externalSessionId }`.
 */
export function readSessionBinding(session, projectionHandle) {
  const format = (activeRuntime, sessions, activeKey = activeRuntime) => ({
    activeRuntime,
    activeKey,
    sessions,
    runtime: activeRuntime,
    externalSessionId: activeKey ? (sessions[activeKey] ?? null) : null,
  })
  if (projectionHandle) {
    try {
      const state = projectionHandle.stateOf(session)
      if (state && (state.activeRuntime || (state.sessions && Object.keys(state.sessions).length > 0))) {
        return format(state.activeRuntime ?? null, state.sessions ?? {}, state.activeKey)
      }
    } catch {
      // Fall through to legacy scan
    }
  }
  if (typeof session?.snapshotEvents === 'function') {
    let state = bindingProjectionDefinition.init()
    for (const ev of session.snapshotEvents()) state = bindingProjectionDefinition.apply(state, ev)
    return format(state.activeRuntime, state.sessions, state.activeKey)
  }
  return format(null, {})
}

/**
 * Persist an updated external session binding into the DSH session log.
 */
export function recordSessionBinding(session, runtime, externalSessionId, modelRoute) {
  if (!runtime) return
  const payload = externalSessionId ? { runtime, externalSessionId } : { runtime }
  if (modelRoute) payload.modelRoute = modelRoute
  appendPluginRecord(session, BINDING_RECORD_TYPE, payload)
}

const INTERNAL_DSH_NOTICE_KINDS = new Set([
  'user-approval',
  'sandbox-policy',
  'time-context',
  'runtime-context',
])

export function isSteerableMessage(msg) {
  if (!msg || typeof msg !== 'object') return false
  const kind = msg.source?.kind
  return kind === 'user' || kind === 'agent-message' || kind === 'subagent-settled'
}

// Uploaded names and IDs are not paths. Resolve them inside the host that runs
// the CLI, never relative to the user's workspace or a guessed DSH home.
function attachmentPath(store, type, ref) {
  if (!ref) return
  if (!ref.attachmentId) return typeof ref.path === 'string' ? ref.path : undefined
  try {
    return type === 'image' ? store?.imageHostPath?.(ref) : store?.fileHostPath?.(ref)
  } catch { return undefined }
}

export function buildPromptFromMessages(messages, store, runtime) {
  const parts = []
  const imagePaths = []
  for (const msg of messages) {
    if (!msg || !Array.isArray(msg.content)) continue
    // Skip internal DSH policy/context notices (e.g. approval-policy change notices)
    if (msg.source?.kind && INTERNAL_DSH_NOTICE_KINDS.has(msg.source.kind)) continue
    const text = msg.content
      .filter(b => b?.type === 'text' && typeof b.text === 'string')
      .map(b => b.text)
      .join('\n')
      .trim()
    if (text) {
      parts.push(msg.source?.kind === 'agent-message'
        ? `[来自协同 Agent 的实时消息]\n${text}`
        : text)
    }
    for (const block of msg.content) {
      if (block?.type !== 'image' && block?.type !== 'file') continue
      const path = attachmentPath(store, block.type, block.attachment)
      if (!path) {
        parts.push('[Attachment unavailable: ' + block.type + '. Tell the user it could not be read.]')
      } else if (block.type === 'image' && !block.offloaded && runtime !== 'qoder' && runtime !== 'zcode') {
        imagePaths.push(path)
      } else {
        parts.push('[Attached ' + block.type + ': ' + path + ']')
      }
    }
  }
  return { prompt: parts.join('\n\n'), imagePaths }
}

/**
 * Streaming assistant attempt helper mirroring `dsh-agent-loop`'s
 * `AssistantStreamAttempt`, publishing live `agent/assistant-stream` frames
 * and committing exact durable `assistant/message` or `assistant/attempt` events.
 */
export class LiveAssistantAttempt {
  constructor({ sessionId, attempt, nextRevision, turn, step, emitFrame, provider, model, cwd }) {
    this.cwd = cwd
    this.attemptId = brandString(`${sessionId}:cli:${attempt}`)
    this.nextRevision = nextRevision
    this.turn = turn
    this.step = step
    this.emitFrame = emitFrame
    this.provider = provider
    this.model = model
    this.accumulator = new AssistantStreamAccumulator()
    this.assembler = new BlockAssembler()
    this.index = 0
    this.nextBlockIndex = 0
    this.openBlock = null // { index, type: 'reasoning' | 'text', text }
    this.started = false
    this.ended = false
    this.pendingToolCalls = [] // [{ id, name, arguments }]
  }

  ensureStarted() {
    if (this.started) return
    this.started = true
    this.emitFrame({
      type: 'start',
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      turn: this.turn,
      step: this.step,
    })
  }

  pushChunk(chunk) {
    this.ensureStarted()
    const timed = this.accumulator.push({ time: Date.now(), chunk })
    this.assembler.push(timed.chunk)
    this.emitFrame({
      type: 'chunk',
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      index: this.index++,
      time: timed.time,
      chunk: timed.chunk,
    })
  }

  closeOpenBlock() {
    if (!this.openBlock) return
    if (this.openBlock.type === 'text') {
      const tail = this.linkStream('', true)
      if (tail) {
        this.openBlock.text += tail
        this.pushChunk({ type: 'text-delta', index: this.openBlock.index, text: tail })
      }
    }
    const { index, type, text } = this.openBlock
    this.openBlock = null
    this.pushChunk({
      type: 'block-end',
      index,
      block: { type, text },
    })
  }

  pushReasoningDelta(text) {
    if (!text) return
    if (this.openBlock && this.openBlock.type !== 'reasoning') {
      this.closeOpenBlock()
    }
    if (!this.openBlock) {
      const idx = this.nextBlockIndex++
      this.openBlock = { index: idx, type: 'reasoning', text: '' }
      this.pushChunk({ type: 'block-start', index: idx, blockType: 'reasoning' })
    }
    this.openBlock.text += text
    this.pushChunk({ type: 'reasoning-delta', index: this.openBlock.index, text })
  }

  pushTextDelta(text) {
    if (!text) return
    if (this.openBlock && this.openBlock.type !== 'text') {
      this.closeOpenBlock()
    }
    if (!this.openBlock) {
      const idx = this.nextBlockIndex++
      this.openBlock = { index: idx, type: 'text', text: '' }
      this.linkStream = createWorkspaceLinkStream(this.cwd)
      this.pushChunk({ type: 'block-start', index: idx, blockType: 'text' })
    }
    text = this.linkStream(text)
    if (!text) return
    this.openBlock.text += text
    this.pushChunk({ type: 'text-delta', index: this.openBlock.index, text })
  }

  pushToolCall(callId, name, argumentsJson) {
    this.closeOpenBlock()
    const brandedId = brandString(String(callId))
    const idx = this.nextBlockIndex++
    const argsStr = typeof argumentsJson === 'string' ? argumentsJson : '{}'
    this.pushChunk({ type: 'block-start', index: idx, blockType: 'tool-call' })
    this.pushChunk({
      type: 'tool-call-delta',
      index: idx,
      id: brandedId,
      name,
      argumentsDelta: argsStr,
    })
    this.pushChunk({
      type: 'block-end',
      index: idx,
      block: { type: 'tool-call', id: brandedId, name, arguments: argsStr },
    })
    this.pendingToolCalls.push({ id: brandedId, name, arguments: argsStr })
  }

  pushUsage(usage) {
    if (!usage) return
    const inputTokens = Math.max(0, Number(usage.inputTokens ?? 0))
    const outputTokens = Math.max(0, Number(usage.outputTokens ?? 0))
    const cacheReadTokens = Math.max(0, Number(usage.cacheReadTokens ?? 0))
    const cacheWriteTokens = Math.max(0, Number(usage.cacheWriteTokens ?? 0))
    if (inputTokens === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0) return
    // DSH TokenUsage requires disjoint inputTokens (uncached) vs cacheReadTokens
    const uncachedInput = usage.inputTokensIncludesCache === false
      ? inputTokens
      : (usage.inputTokensIncludesCache === true
          ? Math.max(0, inputTokens - cacheReadTokens)
          : (inputTokens >= cacheReadTokens ? inputTokens - cacheReadTokens : inputTokens))
    const tokenUsage = {
      inputTokens: uncachedInput,
      outputTokens,
      ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
      ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    }
    this.pushChunk({ type: 'usage', usage: tokenUsage })
  }

  commit(session, finishKind = 'stop') {
    if (this.ended) return []
    if (!this.started) {
      this.ended = true
      return []
    }
    this.closeOpenBlock()
    this.pushChunk({ type: 'finish', reason: { kind: finishKind } })
    const blocks = this.assembler.blocks()
    const message = createAssistantMessage({
      content: blocks,
      source: { provider: this.provider, model: this.model },
    })
    const stream = [...this.accumulator.snapshot()]
    const usage = this.assembler.usage
    let seq
    try {
      seq = session.append('assistant/message', {
        turn: this.turn,
        step: this.step,
        message,
        ...(usage === undefined ? {} : { usage }),
        stream,
      }, { surfaceOp: 'append' }).seq
    } catch (error) {
      this.abandon()
      throw error
    }
    this.ended = true
    this.emitFrame({
      type: 'end',
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      index: this.index,
      outcome: { kind: 'committed', eventType: 'assistant/message', seq },
    })
    return this.pendingToolCalls
  }

  commitInterrupted(session) {
    if (this.ended || !this.started) return
    const content = this.assembler.interruptedBlocks()
    const stream = [...this.accumulator.snapshot()]
    const usage = this.assembler.usage
    try {
      if (content.length > 0) {
        const message = createAssistantMessage({
          content,
          source: { provider: this.provider, model: this.model },
        })
        const seq = session.append('assistant/message', {
          turn: this.turn,
          step: this.step,
          message,
          interrupted: true,
          ...(usage === undefined ? {} : { usage }),
          stream,
        }, { surfaceOp: 'append' }).seq
        this.ended = true
        this.emitFrame({
          type: 'end',
          attemptId: this.attemptId,
          revision: this.nextRevision(),
          index: this.index,
          outcome: { kind: 'committed', eventType: 'assistant/message', seq },
        })
      } else {
        const seq = session.append('assistant/attempt', {
          turn: this.turn,
          step: this.step,
          stream,
        }).seq
        this.ended = true
        this.emitFrame({
          type: 'end',
          attemptId: this.attemptId,
          revision: this.nextRevision(),
          index: this.index,
          outcome: { kind: 'committed', eventType: 'assistant/attempt', seq },
        })
      }
    } catch {
      this.abandon()
    }
  }

  abandon() {
    if (this.ended || !this.started) return
    this.ended = true
    this.emitFrame({
      type: 'end',
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      index: this.index,
      outcome: { kind: 'abandoned' },
    })
  }
}

/**
 * Per-agent fallback stream counters used only when an agent does not expose
 * DSH's own `assistantStreamRevision` / `assistantAttemptCounter` fields.
 */
const fallbackStreamCounters = new WeakMap()

function allocateStreamCounters(agent) {
  let fallback = fallbackStreamCounters.get(agent)
  if (!fallback) {
    fallback = { revision: 0, attempt: 0 }
    fallbackStreamCounters.set(agent, fallback)
  }
  const nextRevision = () => {
    if (agent && typeof agent.assistantStreamRevision === 'number') {
      agent.assistantStreamRevision += 1
      return agent.assistantStreamRevision
    }
    fallback.revision += 1
    return fallback.revision
  }
  const nextAttempt = () => {
    if (agent && typeof agent.assistantAttemptCounter === 'number') {
      agent.assistantAttemptCounter += 1
      return agent.assistantAttemptCounter
    }
    fallback.attempt += 1
    return fallback.attempt
  }
  return { nextRevision, nextAttempt }
}

/**
 * Read DSH's live session permission preset (`read-only` / `workspace-write` /
 * `danger-full-access`) and Plan mode (`plan.active`) from `sessionProjections`.
 */
export function readDshSessionPermissions(ctx, agent) {
  let preset = 'workspace-write'
  let planActive = false
  try {
    const sp = ctx.get('sessionProjections')
    const snap = sp?.getProjections?.(agent.session)
    const values = snap && !('error' in snap) ? snap.values : null
    if (typeof values?.permissions?.currentValue === 'string' && values.permissions.currentValue) {
      preset = values.permissions.currentValue
    }
    if (values?.plan?.active === true) {
      planActive = true
    }
  } catch { /* fall back to workspace-write */ }
  return { preset, planActive }
}

/**
 * Normalize CLI question objects (Codex `item/tool/requestUserInput` or ACP
 * custom choices) into DSH `AskUserQuestionItem[]`.
 */
export function normalizeCliQuestions(rawQuestions) {
  if (!Array.isArray(rawQuestions)) return []
  return rawQuestions.map((q, index) => {
    const id = typeof q?.id === 'string' && q.id.trim() ? q.id.trim() : `q_${index + 1}`
    const question = typeof q?.question === 'string' && q.question.trim()
      ? q.question.trim()
      : (typeof q?.prompt === 'string' && q.prompt.trim() ? q.prompt.trim() : '请做出选择')
    const header = typeof q?.header === 'string' && q.header.trim() ? q.header.trim() : undefined
    const detail = typeof q?.detail === 'string' && q.detail.trim() ? q.detail.trim() : undefined
    const options = Array.isArray(q?.options) && q.options.length > 0
      ? q.options
          .filter(Boolean)
          .map(o => typeof o === 'string'
            ? { label: o }
            : {
                label: String(o.label ?? o.name ?? o.value ?? '').trim(),
                ...(typeof o.description === 'string' && o.description.trim()
                  ? { description: o.description.trim() }
                  : {}),
              })
          .filter(o => o.label.length > 0)
      : undefined
    return {
      id,
      question,
      ...(header ? { header } : {}),
      ...(detail ? { detail } : {}),
      ...(options && options.length > 0 ? { options } : {}),
      ...(q?.multiSelect === true || q?.multi_select === true ? { multiSelect: true } : {}),
    }
  })
}

/**
 * Execute one complete external CLI turn inside a DSH `agent/pre-step` hook.
 *
 * Writes valid DSH `step/start` → `user/message` → live `agent/assistant-stream`
 * → `assistant/message` / `tool/call` / `tool/result` → `step/end` events, and
 * persists the external session id for multi-turn resume.
 */
export async function executeCliTurnOnAgent(options) {
  const store = options.ctx.get('attachments')
  // A non-file-backed provider can return verified bytes only. Materialize
  // those under generated names for this turn, including live follow-ups.
  const paths = new Map()
  const extensions = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' }
  let directory
  let serial = 0
  let pending = Promise.resolve()
  const resolver = {
    imageHostPath: ref => paths.get(ref.attachmentId) || store?.imageHostPath?.(ref),
    fileHostPath: ref => store?.fileHostPath?.(ref),
  }
  function prepare(messages) {
    if (!store?.readImage) return
    const missing = []
    for (const message of messages) {
      if (INTERNAL_DSH_NOTICE_KINDS.has(message?.source?.kind) || !Array.isArray(message?.content)) continue
      for (const part of message.content) {
        const ref = part?.attachment
        if (part?.type === 'image' && !part.offloaded && ref?.attachmentId && !attachmentPath(resolver, 'image', ref)) missing.push(ref)
      }
    }
    if (!missing.length) return
    pending = pending.then(async () => {
      for (const ref of missing) {
        if (paths.has(ref.attachmentId) || options.signal?.aborted) continue
        try {
          const { data, ref: verified } = await store.readImage(ref, options.signal)
          const type = verified?.mediaType ?? ref.mediaType
          if (!Object.hasOwn(extensions, type) || !data?.byteLength) continue
          directory ??= await mkdtemp(join(tmpdir(), 'dsh-hub-image-'))
          const file = join(directory, ++serial + extensions[type])
          await writeFile(file, data, { flag: 'wx', mode: 0o600 })
          paths.set(ref.attachmentId, file)
        } catch { options.ctx.logger?.warn?.('Agents Hub: image attachment could not be loaded') }
      }
    })
    return pending
  }
  try {
    await prepare(options.claimedMessages)
    options.signal?.throwIfAborted()
    return await executePreparedTurn(options, messages => buildPromptFromMessages(messages, resolver, options.runtime), prepare)
  } finally {
    await pending
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
      options.ctx.logger?.warn?.('Agents Hub: temporary image cleanup failed')
    })
  }
}

async function executePreparedTurn({
  ctx,
  agent,
  turn,
  claimedMessages,
  runtime,
  command,
  modelSelection,
  fastTier,
  runtimeConfig,
  bindingProjectionHandle,
  hubMcp,
  orchestrator,
  permissionStore,
  rpcService,
  listAgents,
  delegateToAgent,
  bridgeDshTools = true,
  signal,
  runTurnImpl = runCliTurn,
}, build, prepare) {
  const { prompt, imagePaths } = build(claimedMessages)
  if (!prompt.trim() && imagePaths.length === 0) return

  const meta = RUNTIME_META[runtime]
  const provider = meta.providerId
  let selectedModel = modelSelection?.provider === provider
    ? (modelSelection.model || DEFAULT_MODEL_ID)
    : DEFAULT_MODEL_ID
  const reasoningEffort = modelSelection?.provider === provider
    ? modelSelection.reasoningEffort
    : undefined

  const wd = ctx.get('workingDirectory')
  const cwd = (typeof wd?.get === 'function' ? wd.get(agent.session) : undefined)
    ?? agent.session.header.cwd
    ?? process.cwd()

  const savedBinding = readSessionBinding(agent.session, bindingProjectionHandle)
  const modelRoute = parseRoute(selectedModel, runtime) ? selectedModel : undefined
  const sessionKey = modelRoute ? runtime + '|' + modelRoute : runtime
  let currentExternalSessionId = savedBinding.sessions?.[sessionKey] ?? null

  // P1-3: Cross-Agent Context Handoff — computed BEFORE appending current turn's
  // user/message so newly switched CLIs seamlessly inherit recent conversation history.
  const claimedIds = new Set(claimedMessages.map(m => m?.id).filter(Boolean))
  const handoffBlock = buildCrossAgentHandoff({
    session: agent.session,
    targetRuntime: sessionKey,
    previousRuntime: savedBinding.activeKey,
    hasExternalSession: Boolean(currentExternalSessionId),
    claimedMessageIds: claimedIds,
  })
  const effectivePrompt = handoffBlock ? `${handoffBlock}\n\n${prompt}` : prompt

  if (savedBinding.activeKey !== sessionKey) {
    try {
      recordSessionBinding(agent.session, runtime, currentExternalSessionId, modelRoute)
    } catch (err) {
      ctx.logger?.warn?.(`cli-agents: failed to record active runtime: ${String(err)}`)
    }
  }

  const dispatch = agentEvents(ctx, agent)
  const emitFrame = (frame) => dispatch.emit('agent/assistant-stream', { frame })

  const { nextRevision, nextAttempt } = allocateStreamCounters(agent)

  const turnStartedAt = Date.now()
  const toolDeliverablePaths = []
  const existedBefore = new Map()
  let assistantTextBuffer = ''

  let currentStep = 1
  let stepOpen = false
  let live = null
  let passUsageTotal = null
  let passUsageCommitted = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  let latestContextUsedTokens = null
  let turnCreditsUsed = 0
  let turnErrorMessage = null
  let emittedToolResults = false

  const normalizeUsageEvent = (ev) => {
    if (!ev || typeof ev !== 'object') return null
    const rawInput = Math.max(0, Math.round(Number(ev.inputTokens ?? 0)))
    const outputTokens = Math.max(0, Math.round(Number(ev.outputTokens ?? 0)))
    const cacheReadTokens = Math.max(0, Math.round(Number(ev.cacheReadTokens ?? 0)))
    const cacheWriteTokens = Math.max(0, Math.round(Number(ev.cacheWriteTokens ?? 0)))
    if (rawInput === 0 && outputTokens === 0 && cacheReadTokens === 0 && cacheWriteTokens === 0) return null
    const inputTokens = ev.inputTokensIncludesCache === false
      ? rawInput
      : (ev.inputTokensIncludesCache === true
          ? Math.max(0, rawInput - cacheReadTokens)
          : (rawInput >= cacheReadTokens ? rawInput - cacheReadTokens : rawInput))
    return { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens }
  }

  const takeUncommittedUsage = () => {
    if (!passUsageTotal) return null
    const delta = {
      inputTokens: Math.max(0, passUsageTotal.inputTokens - passUsageCommitted.inputTokens),
      outputTokens: Math.max(0, passUsageTotal.outputTokens - passUsageCommitted.outputTokens),
      cacheReadTokens: Math.max(0, passUsageTotal.cacheReadTokens - passUsageCommitted.cacheReadTokens),
      cacheWriteTokens: Math.max(0, passUsageTotal.cacheWriteTokens - passUsageCommitted.cacheWriteTokens),
    }
    if (delta.inputTokens === 0 && delta.outputTokens === 0 && delta.cacheReadTokens === 0 && delta.cacheWriteTokens === 0) {
      return null
    }
    passUsageCommitted = {
      inputTokens: passUsageCommitted.inputTokens + delta.inputTokens,
      outputTokens: passUsageCommitted.outputTokens + delta.outputTokens,
      cacheReadTokens: passUsageCommitted.cacheReadTokens + delta.cacheReadTokens,
      cacheWriteTokens: passUsageCommitted.cacheWriteTokens + delta.cacheWriteTokens,
    }
    return { ...delta, inputTokensIncludesCache: false }
  }

  const resetPassUsage = () => {
    passUsageTotal = null
    passUsageCommitted = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }
  }

  let lastRecordedContext = null
  try {
    if (typeof agent.session?.requestContext === 'function') {
      lastRecordedContext = agent.session.requestContext() ?? null
    }
  } catch {
    // Detached/test Session instances without SessionData attached
  }
  if (!lastRecordedContext && typeof agent.session?.snapshotEvents === 'function') {
    const evs = agent.session.snapshotEvents()
    for (let i = evs.length - 1; i >= 0; i -= 1) {
      if (evs[i]?.type === 'request/context' && evs[i].data) {
        lastRecordedContext = evs[i].data
        break
      }
    }
  }

  const recordRequestContext = (contextWindow) => {
    const cw = typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0
      ? Math.trunc(contextWindow)
      : undefined
    const nextCtx = {
      provider,
      model: selectedModel,
      ...(cw !== undefined ? { contextWindow: cw } : {}),
    }
    if (
      lastRecordedContext?.provider === nextCtx.provider
      && lastRecordedContext?.model === nextCtx.model
      && lastRecordedContext?.contextWindow === nextCtx.contextWindow
    ) {
      return
    }
    try {
      agent.session.append('request/context', nextCtx)
      lastRecordedContext = nextCtx
    } catch (err) {
      ctx.logger?.warn?.(`cli-agents: failed to record request/context: ${String(err)}`)
    }
  }

  // Snapshot pre-turn remaining credits (e.g., MiniMax live credit balance) so
  // we can measure exact real-time credit consumption right after the turn ends.
  const cachedPreCard = rpcService?.quotaCache?.runtimes?.find?.(r => r.runtime === runtime)
  const preCreditsRemaining = typeof cachedPreCard?.creditsRemaining === 'number'
    ? cachedPreCard.creditsRemaining
    : null

  // Track ALL tool calls across the entire turn (never wiped across steps!) so
  // nested tools (MiniMax PTC `run_code`) and repeated ACP `tool_call` frames
  // (WorkBuddy/CodeBuddy) NEVER emit duplicate `callId`s into DSH's session log.
  const allToolCallsInTurn = new Map() // rawCallId -> { emittedId, name, committed, finished }
  const seenCallIds = new Set()
  if (typeof agent.session?.snapshotEvents === 'function') {
    for (const prevEv of agent.session.snapshotEvents()) {
      if (prevEv?.type === 'tool/call' && prevEv.data?.callId) {
        seenCallIds.add(String(prevEv.data.callId))
      }
    }
  }
  // Track completed results that arrived before their assistant message flushed
  const bufferedResults = []

  const openStep = () => {
    if (stepOpen) return
    agent.session.append('step/start', { turn, step: currentStep })
    stepOpen = true
  }

  const closeStep = () => {
    if (!stepOpen) return
    // Ironclad DSH SessionFormatError guard: NEVER emit `step/end` while any
    // committed tool call in this step is still unresolved!
    for (const entry of allToolCallsInTurn.values()) {
      if (entry.committed && !entry.finished) {
        entry.finished = true
        appendToolResultRecord({ callId: entry.emittedId, output: '(completed)', isError: false })
      }
    }
    agent.session.append('step/end', { turn, step: currentStep })
    stepOpen = false
  }

  const allocateUniqueCallId = (rawCallId) => {
    let candidate = String(rawCallId)
    if (!seenCallIds.has(candidate)) {
      seenCallIds.add(candidate)
      return candidate
    }
    let suffix = 2
    while (seenCallIds.has(`${candidate}_t${turn}_${suffix}`)) suffix += 1
    candidate = `${candidate}_t${turn}_${suffix}`
    seenCallIds.add(candidate)
    return candidate
  }

  const ensureLive = () => {
    // If previous step already emitted tool results and new output arrives,
    // cleanly advance to a new step so every step has one assistant message.
    if (emittedToolResults && (!live || live.ended)) {
      closeStep()
      currentStep += 1
      emittedToolResults = false
      openStep()
    }
    if (!live || live.ended) {
      live = new LiveAssistantAttempt({
        sessionId: agent.id,
        attempt: nextAttempt(),
        nextRevision,
        turn,
        step: currentStep,
        emitFrame,
        cwd,
        provider,
        model: selectedModel,
      })
    }
    return live
  }

  const appendToolResultRecord = ({ callId, output, isError }) => {
    const brandedId = brandString(String(callId))
    const text = typeof output === 'string' && output.length > 0 ? output : '(completed)'
    const msg = createToolResultMessage({
      callId: brandedId,
      content: [{ type: 'text', text }],
      isError: Boolean(isError),
    })
    agent.session.append('tool/result', {
      turn,
      step: currentStep,
      message: msg,
      ...(isError ? { error: { name: 'CliToolError', code: 'CLI_TOOL_ERROR', reason: text.slice(0, 500) } } : {}),
    }, { surfaceOp: 'append' })
    emittedToolResults = true
  }

  const flushToolCallsMessage = () => {
    if (!live || live.ended || live.pendingToolCalls.length === 0) return
    const stepUsage = takeUncommittedUsage()
    if (stepUsage) live.pushUsage(stepUsage)
    const calls = live.commit(agent.session, 'tool-calls')
    for (const tc of calls) {
      agent.session.append('tool/call', {
        turn,
        step: currentStep,
        callId: tc.id,
        name: tc.name,
        arguments: tc.arguments,
      })
      for (const entry of allToolCallsInTurn.values()) {
        if (entry.emittedId === String(tc.id)) entry.committed = true
      }
    }
    while (bufferedResults.length > 0) {
      appendToolResultRecord(bufferedResults.shift())
    }
  }

  // Open step 1 and admit user messages into durable session history
  openStep()
  for (const userMsg of claimedMessages) {
    agent.session.append('user/message', userMsg, { surfaceOp: 'append' })
  }

  // Record route metadata (`request/context`) so DSH's native ContextMeter
  // (`contextPressure` projection) knows this CLI agent's contextWindow.
  let initialContextWindow = meta.defaultContextWindow ?? 200_000
  if (runtime === 'agy' && /claude/i.test(selectedModel) && !/gemini/i.test(selectedModel)) {
    initialContextWindow = 200_000
  }
  try {
    const llmSvc = ctx.get('llm')
    if (llmSvc && typeof llmSvc.resolveModelInfo === 'function') {
      const info = await llmSvc.resolveModelInfo(provider, selectedModel)
      const resolvedCw = info?.context?.contextWindow
      if (typeof resolvedCw === 'number' && Number.isFinite(resolvedCw) && resolvedCw > 0) {
        initialContextWindow = Math.trunc(resolvedCw)
      }
    }
  } catch { /* fallback to runtime default */ }
  recordRequestContext(initialContextWindow)

  const dshPermissions = readDshSessionPermissions(ctx, agent)

  const onApprovalRequest = async ({ toolName, callId, reason, allowRemember, signal: reqSignal }) => {
    const effectiveSignal = reqSignal
      ? (signal ? AbortSignal.any([signal, reqSignal]) : reqSignal)
      : signal
    // Flush any pending tool call so DSH's approval banner attaches to the visible tool card
    if (live && !live.ended && live.pendingToolCalls.length > 0) {
      flushToolCallsMessage()
    }
    const uq = ctx.get('userQuestions')
    if (allowRemember && uq && typeof uq.ask === 'function') {
      try {
        const res = await uq.ask({
          agent,
          signal: effectiveSignal,
          questions: [{
            id: 'approval',
            header: `${meta.name} 权限请求`,
            question: `允许 ${meta.name} 执行 ${toolName} 吗？`,
            detail: reason || toolName,
            options: [
              { label: '允许一次' },
              { label: '始终允许' },
              { label: '拒绝' },
              { label: '始终拒绝' },
            ],
            intent: {
              kind: 'approval',
              approve: '允许一次',
              reject: '拒绝',
              remember: { approve: '始终允许', reject: '始终拒绝' },
              subject: { name: meta.name },
            },
          }],
        })
        const picked = res?.answers?.[0]?.selected?.[0]
        if (picked === '始终允许') return 'allow-always'
        if (picked === '允许一次') return 'allow'
        if (picked === '始终拒绝') return 'reject-always'
        if (picked === '拒绝') return 'reject'
        return 'cancel'
      } catch (err) {
        if (effectiveSignal?.aborted) return 'cancel'
        ctx.logger?.warn?.(`cli-agents: userQuestions approval fallback: ${String(err)}`)
      }
    }

    const approval = ctx.get('approval')
    if (approval && typeof approval.request === 'function') {
      try {
        const outcome = await approval.request({
          agent,
          toolName: String(toolName || `${runtime}_tool`),
          ...(callId ? { callId: brandString(String(callId)) } : {}),
          ...(reason ? { reason: String(reason) } : {}),
          signal: effectiveSignal,
        })
        if (outcome === 'allowed-once') return 'allow'
        if (outcome === 'cancelled') return 'cancel'
        if (outcome === 'rejected') return 'reject'
        // `unavailable` (headless / Schedule / `/goal` with no interactive UI):
        // respect DSH permission preset cleanly instead of hanging or crashing.
        if (dshPermissions.preset === 'danger-full-access') return 'allow'
        if ((dshPermissions.preset === 'workspace-write' || dshPermissions.preset === 'auto') && !dshPermissions.planActive && runtimeConfig?.autoApprove !== false) {
          return 'allow'
        }
        return 'reject'
      } catch (err) {
        if (effectiveSignal?.aborted) return 'cancel'
        ctx.logger?.warn?.(`cli-agents: approval.request failed: ${String(err)}`)
        return 'reject'
      }
    }
    if (dshPermissions.preset === 'danger-full-access') return 'allow'
    if ((dshPermissions.preset === 'workspace-write' || dshPermissions.preset === 'auto') && !dshPermissions.planActive && runtimeConfig?.autoApprove !== false) {
      return 'allow'
    }
    return 'reject'
  }

  const onUserQuestion = async ({ questions: rawQuestions, signal: reqSignal }) => {
    const effectiveSignal = reqSignal
      ? (signal ? AbortSignal.any([signal, reqSignal]) : reqSignal)
      : signal
    if (live && !live.ended && live.pendingToolCalls.length > 0) {
      flushToolCallsMessage()
    }
    const uq = ctx.get('userQuestions')
    if (!uq || typeof uq.ask !== 'function') {
      return { cancelled: true, answersById: {}, nonInteractive: true }
    }
    const questions = normalizeCliQuestions(rawQuestions)
    if (questions.length === 0) return { cancelled: true, answersById: {} }
    try {
      const result = await uq.ask({ agent, signal: effectiveSignal, questions })
      const answersById = {}
      for (const item of result?.answers ?? []) {
        const vals = []
        if (Array.isArray(item.selected)) vals.push(...item.selected)
        if (typeof item.custom === 'string' && item.custom.trim()) vals.push(item.custom.trim())
        answersById[item.id] = vals
      }
      return { cancelled: false, answersById }
    } catch {
      return { cancelled: true, answersById: {}, nonInteractive: true }
    }
  }

  const sharedAgentCtx = { agent, cwd, dshPermissions, onApprovalRequest, onUserQuestion, signal }
  const collectWorkerDeliverables = (res) => {
    const items = Array.isArray(res?.deliverables)
      ? res.deliverables
      : (Array.isArray(res?.completed) ? res.completed.flatMap(c => c?.deliverables ?? []) : [])
    for (const f of items) {
      if (typeof f?.path === 'string') toolDeliverablePaths.push(f.path)
    }
  }

  const resolvedListAgents = orchestrator?.listAgents ?? listAgents
  const resolvedDelegate = orchestrator?.delegateToAgent ?? delegateToAgent

  let turnHubScope = null
  if (hubMcp && typeof hubMcp.openTurnScope === 'function') {
    try {
      turnHubScope = await hubMcp.openTurnScope({
        agent,
        cwd,
        runtime,
        signal,
        depth: 0,
        bridgeDshTools,
        onUserQuestion,
        listAgents: resolvedListAgents,
        delegate: async (req) => {
          const result = await resolvedDelegate({
            ...req,
            agentCtx: sharedAgentCtx,
          })
          collectWorkerDeliverables(result)
          return result
        },
        waitWorkers: orchestrator?.waitWorkers
          ? async (req) => {
              const res = await orchestrator.waitWorkers({ ...req, agentCtx: sharedAgentCtx })
              collectWorkerDeliverables(res)
              return res
            }
          : undefined,
        messageWorker: orchestrator?.messageWorker
          ? async (req) => {
              const res = await orchestrator.messageWorker({ ...req, agentCtx: sharedAgentCtx })
              collectWorkerDeliverables(res)
              return res
            }
          : undefined,
        listDshTools: orchestrator?.listDshTools
          ? (req) => orchestrator.listDshTools({ ...req, agentCtx: sharedAgentCtx })
          : undefined,
        callDshTool: orchestrator?.callDshTool
          ? (req, callSignal) => orchestrator.callDshTool({
              ...req, agentCtx: { ...sharedAgentCtx, signal: callSignal ?? signal },
            })
          : undefined,
        teamTasks: orchestrator?.handleTeamTasks
          ? (req) => orchestrator.handleTeamTasks({ ...req, agentCtx: sharedAgentCtx })
          : undefined,
      })
    } catch (err) {
      ctx.logger?.warn?.(`cli-agents: failed to open dsh-hub MCP scope: ${String(err)}`)
    }
  }

  const hasUnfinishedToolCalls = () => {
    for (const entry of allToolCallsInTurn.values()) {
      if (!entry.finished) return true
    }
    return false
  }

  /**
   * Commit pending mid-turn steered messages from `agent.inbox.nextStep` into a
   * fresh DSH step (`step/end S` -> `step/start S+1` -> `user/message`).
   * Because `agent.inbox.claim('next-step', turn)` emits `agent/inbox/spliced`
   * before `user/message`, DSH Chat automatically projects each admitted message
   * as a real `SteeringMessageNode` (`kind: 'steering'`).
   */
  const admitPendingSteerStep = ({ interruptActiveTools = false } = {}) => {
    if (!agent?.inbox || typeof agent.inbox.claim !== 'function') return []
    const pendingNextStep = Array.isArray(agent.inbox.nextStep) ? agent.inbox.nextStep : []
    if (pendingNextStep.length === 0) return []

    if (interruptActiveTools) {
      if (live && !live.ended && live.pendingToolCalls.length > 0) {
        flushToolCallsMessage()
      }
      for (const entry of allToolCallsInTurn.values()) {
        if (entry.committed && !entry.finished) {
          entry.finished = true
          appendToolResultRecord({ callId: entry.emittedId, output: '(已因插话中断)', isError: false })
        }
      }
      if (live && !live.ended) {
        if (live.started) {
          const interruptedUsage = takeUncommittedUsage()
          if (interruptedUsage) live.pushUsage(interruptedUsage)
          live.commitInterrupted(agent.session)
        } else {
          live.abandon()
        }
      }
    } else if (live && !live.ended && live.started) {
      if (live.pendingToolCalls.length > 0) {
        flushToolCallsMessage()
      } else {
        const stepUsage = takeUncommittedUsage()
        if (stepUsage) live.pushUsage(stepUsage)
        live.commit(agent.session, 'stop')
      }
    }

    closeStep()
    // Claim next-step BEFORE `step/start` so DSH's `inboxProjectionDefinition`
    // clears `claim.pending` when `step/start` is appended (matching `ReactLoopAgent`),
    // while still emitting `agent/inbox/spliced` before `user/message` for SteeringMessageNode.
    const claimed = agent.inbox.claim('next-step', turn)
    currentStep += 1
    emittedToolResults = false
    live = null
    if (interruptActiveTools) {
      // Next reprompt pass starts a fresh cumulative usage counter on the CLI side.
      resetPassUsage()
    }
    openStep()

    for (const msg of claimed) {
      if (isSteerableMessage(msg)) {
        agent.session.append('user/message', msg, { surfaceOp: 'append' })
      }
    }
    return claimed
  }

  // Real-time mid-turn steering channel bridging DSH `agent/inbox/inserted`
  // (`agent.steer()` / live `subagents.sendMessage()`) straight into the running CLI driver.
  const dispatchedSteerIds = new Set()
  const nativeDispatchedSteerIds = new Set()
  let steerHandler = null
  const queuedBeforeSteerReady = []
  let preparingSteer = null
  let pendingNativeSteerCommit = false

  // DSH claims the whole inbox at once. Do not admit queued messages on
  // the acknowledgement of an earlier native steer.
  const allSteersAcknowledged = () => (agent?.inbox?.nextStep ?? [])
    .every(m => !isSteerableMessage(m) || nativeDispatchedSteerIds.has(String(m.id)))

  const collectNewNextStepMessages = () => {
    const list = Array.isArray(agent?.inbox?.nextStep) ? agent.inbox.nextStep : []
    const fresh = []
    for (const m of list) {
      if (!isSteerableMessage(m)) continue
      const id = m?.id ? String(m.id) : null
      if (id && dispatchedSteerIds.has(id)) continue
      if (id) dispatchedSteerIds.add(id)
      fresh.push(m)
    }
    if (fresh.length === 0) return null
    const deliver = () => {
      const queued = agent.inbox?.nextStep ?? []
      const remaining = fresh.filter(m => queued.some(item => item === m || (m.id && item.id === m.id)))
      if (signal?.aborted || remaining.length === 0) return
      const built = build(remaining)
      if (!built.prompt.trim() && built.imagePaths.length === 0) return
      dispatchSteerPayload({ ...built, messages: remaining })
    }
    const wait = prepare(fresh)
    if (!wait && !preparingSteer) return deliver()
    // A subsequent text-only message must not overtake a slow image read.
    const ready = Promise.all([preparingSteer, wait]).then(deliver)
      .catch(() => ctx.logger?.warn?.('Agents Hub: image follow-up failed'))
      .finally(() => { if (preparingSteer === ready) preparingSteer = null })
    preparingSteer = ready
  }

  const dispatchSteerPayload = (payload) => {
    if (!payload) return
    if (!steerHandler) {
      queuedBeforeSteerReady.push(payload)
      return
    }
    Promise.resolve(steerHandler(payload)).then((mode) => {
      if (mode === 'native') {
        for (const m of payload.messages ?? []) {
          if (m?.id) nativeDispatchedSteerIds.add(String(m.id))
        }
        if (allSteersAcknowledged() && !hasUnfinishedToolCalls() && (!live || live.ended || live.pendingToolCalls.length === 0)) {
          admitPendingSteerStep({ interruptActiveTools: false })
        } else {
          pendingNativeSteerCommit = true
        }
      }
    }).catch((err) => {
      ctx.logger?.warn?.(`cli-agents: mid-turn steer dispatch failed: ${String(err)}`)
    })
  }

  const steerChannel = {
    registerHandler(fn) {
      steerHandler = typeof fn === 'function' ? fn : null
      if (steerHandler && queuedBeforeSteerReady.length > 0) {
        const batch = queuedBeforeSteerReady.splice(0)
        const merged = {
          prompt: batch.map(p => p.prompt).filter(Boolean).join('\n\n'),
          imagePaths: batch.flatMap(p => p.imagePaths ?? []),
          messages: batch.flatMap(p => p.messages ?? []),
        }
        dispatchSteerPayload(merged)
      }
    },
    commitRepromptStep({ interrupted = false } = {}) {
      pendingNativeSteerCommit = false
      const claimed = admitPendingSteerStep({ interruptActiveTools: interrupted })
      if (!interrupted) resetPassUsage()
      const steerable = claimed.filter(isSteerableMessage)
      const built = build(steerable)
      return { ...built, messages: steerable }
    },
  }

  let offInboxInsert = null
  if (typeof ctx?.on === 'function') {
    try {
      offInboxInsert = ctx.on('agent/inbox/inserted', (ev) => {
        if (ev?.agent !== agent) return
        collectNewNextStepMessages()
      })
    } catch { /* mock ctx without event emitter */ }
  }
  collectNewNextStepMessages()

  try {
    const permissionOverride = permissionStore?.getEffective?.(agent.id, runtime) ?? null
    const modelOption = permissionStore?.getModelOption?.(agent.id, runtime, selectedModel)
    if (runtime === 'codex' && modelOption?.speed === 'fast' && !fastTier) {
      throw new Error('当前 Codex 模型未提供 Fast，请重新加载模型列表或选择标准速度。')
    }
    const minimaxAdvisor = runtime === 'minimax'
      ? (permissionStore?.getEffectiveMinimaxAdvisor?.(agent.id) ?? 'follow-local')
      : undefined
    await runWithModelGateway(ctx, {
      runtime,
      command,
      prompt: effectivePrompt,
      cwd,
      externalSessionId: currentExternalSessionId ?? undefined,
      model: selectedModel,
      reasoningEffort,
      codexTier: modelOption?.speed === 'fast' ? fastTier : modelOption?.speed,
      agyExecutor: modelOption?.executor ? modelOption : undefined,
      imagePaths,
      runtimeConfig,
      dshPermissions,
      permissionOverride,
      minimaxAdvisor,
      hubMcp: turnHubScope,
      steerChannel,
      onApprovalRequest,
      onUserQuestion,
      signal,
      onEvent: (ev) => {
        if (!ev || typeof ev !== 'object') return

        if (ev.type === 'session' && ev.externalSessionId) {
          if (ev.externalSessionId !== currentExternalSessionId) {
            currentExternalSessionId = ev.externalSessionId
            try {
              recordSessionBinding(agent.session, runtime, currentExternalSessionId, modelRoute)
            } catch (err) {
              ctx.logger?.warn?.(`cli-agents: failed to record session binding: ${String(err)}`)
            }
          }
          return
        }

        if (ev.type === 'thinking-delta') {
          if (live && !live.ended && live.pendingToolCalls.length > 0) {
            flushToolCallsMessage()
          }
          ensureLive().pushReasoningDelta(ev.text)
          return
        }

        if (ev.type === 'executor' && runtime === 'agy') {
          // Finish the planner's step before starting a new model/usage counter.
          if (live && !live.ended && live.pendingToolCalls.length) flushToolCallsMessage()
          if (live && !live.ended && live.started) {
            const usage = takeUncommittedUsage()
            if (usage) live.pushUsage(usage)
            live.commit(agent.session, 'stop')
          }
          closeStep()
          resetPassUsage()
          latestContextUsedTokens = null
          selectedModel = ev.model
          emittedToolResults = false
          live = null
          currentStep++
          openStep()
          recordRequestContext(meta.defaultContextWindow)
          ensureLive().pushReasoningDelta(`执行者 · ${ev.model}\n`)
          return
        }

        if (ev.type === 'text-delta') {
          if (live && !live.ended && live.pendingToolCalls.length > 0) {
            flushToolCallsMessage()
          }
          if (typeof ev.text === 'string') assistantTextBuffer = (assistantTextBuffer + ev.text).slice(-32 * 1024)
          ensureLive().pushTextDelta(ev.text)
          return
        }

        if (ev.type === 'tool-start') {
          const rawCallId = String(ev.callId)
          const view = toolView(ev.name, ev.argumentsJson, ev)
          if (view.name === 'ask_user_question') {
            try {
              const args = JSON.parse(view.argumentsJson)
              if (Array.isArray(args?.questions)) {
                args.questions = normalizeCliQuestions(args.questions).map(q => ({ ...q, multi_select: !!q.multiSelect }))
                view.argumentsJson = JSON.stringify(args)
              }
            } catch { /* preserve malformed CLI arguments */ }
          }
          let entry = allToolCallsInTurn.get(rawCallId)
          if (!entry) {
            const emittedId = allocateUniqueCallId(rawCallId)
            ensureLive().pushToolCall(emittedId, view.name, view.argumentsJson)
            entry = { emittedId, name: view.name, wrapped: view.wrapped, committed: false, finished: false, paths: new Set() }
            allToolCallsInTurn.set(rawCallId, entry)
          }
          if (entry.finished) return
          for (const candidate of extractCandidatePathsFromTool(view.name, view.argumentsJson, cwd)) {
            const key = process.platform === 'win32' ? candidate.toLowerCase() : candidate
            if (!existedBefore.has(key)) existedBefore.set(key, existsSync(candidate))
            entry.paths.add(candidate)
          }
          return
        }

        if (ev.type === 'tool-end') {
          const rawCallId = String(ev.callId)
          let entry = allToolCallsInTurn.get(rawCallId)
          if (!entry) {
            const emittedId = allocateUniqueCallId(rawCallId)
            const attempt = ensureLive()
            const view = toolView(ev.name, ev.argumentsJson, ev)
            attempt.pushToolCall(emittedId, view.name, view.argumentsJson)
            entry = { emittedId, name: view.name, wrapped: view.wrapped, committed: false, finished: false }
            allToolCallsInTurn.set(rawCallId, entry)
          }
          if (entry.finished) return
          entry.finished = true
          const result = toolResultView(entry, ev)
          if (!result.isError) {
            for (const path of entry.paths ?? []) toolDeliverablePaths.push(path)
            if (Array.isArray(ev.paths)) {
              for (const p of ev.paths) if (typeof p === 'string' && p.trim()) toolDeliverablePaths.push(p)
            }
          }

          if (live && !live.ended && live.pendingToolCalls.length > 0) {
            bufferedResults.push(result)
            // Only flush the live tool-calls message once ALL pending tool calls in
            // this batch have finished (prevents nested tools like MiniMax PTC
            // `run_code` -> `glob`/`read`/`grep` from closing a step while the outer
            // tool call is still unresolved).
            const pendingIds = new Set(live.pendingToolCalls.map(tc => String(tc.id)))
            let anyStillRunning = false
            for (const item of allToolCallsInTurn.values()) {
              if (pendingIds.has(item.emittedId) && !item.finished) {
                anyStillRunning = true
                break
              }
            }
            if (!anyStillRunning) {
              flushToolCallsMessage()
            }
          } else if (entry.committed) {
            appendToolResultRecord(result)
          }
          if (pendingNativeSteerCommit && allSteersAcknowledged() && !hasUnfinishedToolCalls()) {
            pendingNativeSteerCommit = false
            admitPendingSteerStep({ interruptActiveTools: false })
          }
          return
        }

        if (ev.type === 'context') {
          if (typeof ev.contextWindow === 'number' && Number.isFinite(ev.contextWindow) && ev.contextWindow > 0) {
            recordRequestContext(ev.contextWindow)
          }
          if (typeof ev.usedTokens === 'number' && Number.isFinite(ev.usedTokens) && ev.usedTokens > 0) {
            latestContextUsedTokens = Math.round(ev.usedTokens)
          }
          return
        }

        if (ev.type === 'usage') {
          if (typeof ev.creditsUsed === 'number' && Number.isFinite(ev.creditsUsed) && ev.creditsUsed > 0) {
            if (ev.creditsMode === 'total') {
              turnCreditsUsed = Math.max(turnCreditsUsed, Number(ev.creditsUsed.toFixed(4)))
            } else {
              turnCreditsUsed = Number((turnCreditsUsed + ev.creditsUsed).toFixed(4))
            }
          }
          const norm = normalizeUsageEvent(ev)
          if (norm) {
            if (ev.cumulative === false && passUsageTotal) {
              passUsageTotal = {
                inputTokens: passUsageTotal.inputTokens + norm.inputTokens,
                outputTokens: passUsageTotal.outputTokens + norm.outputTokens,
                cacheReadTokens: passUsageTotal.cacheReadTokens + norm.cacheReadTokens,
                cacheWriteTokens: passUsageTotal.cacheWriteTokens + norm.cacheWriteTokens,
              }
            } else if (ev.cumulative === false) {
              passUsageTotal = { ...norm }
            } else if (passUsageTotal) {
              passUsageTotal = {
                inputTokens: Math.max(passUsageTotal.inputTokens, norm.inputTokens),
                outputTokens: Math.max(passUsageTotal.outputTokens, norm.outputTokens),
                cacheReadTokens: Math.max(passUsageTotal.cacheReadTokens, norm.cacheReadTokens),
                cacheWriteTokens: Math.max(passUsageTotal.cacheWriteTokens, norm.cacheWriteTokens),
              }
            } else {
              passUsageTotal = { ...norm }
            }
          }
          return
        }

        if (ev.type === 'error') {
          turnErrorMessage = ev.message || `${meta.name} failed`
        }
      },
    }, runTurnImpl, agent.id)

    // Stop forwarding late inbox inserts to a finished CLI driver immediately.
    steerHandler = null
    if (offInboxInsert) {
      try { offInboxInsert() } catch { /* ignore */ }
      offInboxInsert = null
    }

    // Flush any pending tool calls that never emitted a tool-end
    if (live && !live.ended && live.pendingToolCalls.length > 0) {
      flushToolCallsMessage()
    }
    for (const entry of allToolCallsInTurn.values()) {
      if (entry.committed && !entry.finished) {
        entry.finished = true
        appendToolResultRecord({ callId: entry.emittedId, output: '(completed)', isError: false })
      }
    }

    // Flush any dispatched NATIVE mid-turn steer whose commit was deferred until tool/turn end.
    // Never swallow unprocessed `reprompt` steers that raced with turn completion — leave them
    // in `agent.inbox.nextStep` so `handleCliPreStep` wakes a fresh turn to answer them!
    if (allSteersAcknowledged() && (
      pendingNativeSteerCommit
      || (Array.isArray(agent?.inbox?.nextStep) && agent.inbox.nextStep.some(m => nativeDispatchedSteerIds.has(String(m?.id))))
    )) {
      pendingNativeSteerCommit = false
      admitPendingSteerStep({ interruptActiveTools: false })
    }

    // Preserve partial output as interrupted when a CLI reports a terminal
    // error after streaming, rather than committing the attempt as a success.
    if (turnErrorMessage) throw new Error(turnErrorMessage)

    const finalUsageForLive = () => {
      const delta = takeUncommittedUsage()
      if (delta) return delta
      if (passUsageTotal === null && typeof latestContextUsedTokens === 'number' && latestContextUsedTokens > 0) {
        return { inputTokens: latestContextUsedTokens, outputTokens: 0, inputTokensIncludesCache: false }
      }
      return null
    }

    if (live && !live.ended) {
      const finalUsage = finalUsageForLive()
      if (finalUsage) live.pushUsage(finalUsage)
      live.commit(agent.session, 'stop')
    } else if (!emittedToolResults && (!live || !live.started)) {
      // Ensure at least a brief acknowledgement if CLI exited 0 silently
      const fallback = ensureLive()
      const finalUsage = finalUsageForLive()
      if (finalUsage) fallback.pushUsage(finalUsage)
      fallback.pushTextDelta(`(${meta.name} 已完成执行，未返回额外文本输出)`)
      fallback.commit(agent.session, 'stop')
    }

    // Emit native DSH `deliverables/presented` card for files created/modified during this turn
    try {
      const textPaths = extractCandidatePathsFromText(assistantTextBuffer, cwd)
      const presentedFiles = collectTurnDeliverables({
        toolPaths: toolDeliverablePaths,
        textPaths,
        existedBefore,
        cwd,
        turnStartedAt,
        agentName: meta.name,
      })
      if (presentedFiles.length > 0) {
        agent.session.append('deliverables/presented', {
          turn,
          callId: brandString(`cli-present:${turn}`),
          files: presentedFiles,
        })
      }
    } catch (err) {
      ctx.logger?.warn?.(`cli-agents: failed to present deliverables: ${String(err)}`)
    }

    // Real-time credit delta measurement & live quota refresh right after turn completion
    if (!modelRoute && rpcService && typeof rpcService.quotas === 'function') {
      if ((runtime === 'minimax' || runtime === 'qoder') && turnCreditsUsed <= 0 && typeof preCreditsRemaining === 'number') {
        try {
          const fresh = await Promise.race([
            rpcService.quotas(true),
            new Promise(resolve => setTimeout(() => resolve(null), 4000)),
          ])
          const postCard = fresh?.runtimes?.find?.(r => r.runtime === runtime)
          if (typeof postCard?.creditsRemaining === 'number' && postCard.creditsRemaining < preCreditsRemaining) {
            turnCreditsUsed = Number((preCreditsRemaining - postCard.creditsRemaining).toFixed(4))
          }
        } catch { /* non-fatal */ }
      } else {
        // Non-blocking refresh so quota pill & remaining credits stay fresh
        void rpcService.quotas(true).catch(() => {})
      }
    }

    if (turnCreditsUsed > 0) {
      try {
        appendPluginRecord(agent.session, CREDITS_RECORD_TYPE, {
          runtime,
          provider,
          model: selectedModel,
          creditsUsed: turnCreditsUsed,
        })
      } catch (err) {
        ctx.logger?.warn?.(`cli-agents: failed to record turn credits: ${String(err)}`)
      }
    }

    closeStep()
  } catch (error) {
    if (signal?.aborted) {
      live?.commitInterrupted(agent.session)
      closeStep()
      throw error
    }
    if (live && !live.ended) {
      if (live.started) live.commitInterrupted(agent.session)
      else live.abandon()
    }
    closeStep()
    throw cliFailure(runtime, error, modelRoute)
  } finally {
    if (offInboxInsert) {
      try { offInboxInsert() } catch { /* ignore */ }
    }
    if (turnHubScope) {
      try { turnHubScope.dispose() } catch { /* ignore */ }
    }
  }
}
