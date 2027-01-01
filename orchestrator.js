/**
 * DSH-native multi-agent orchestrator, MCP Manager tool bridge, and Agent Teams
 * task-board bridge for `dsh-plugin-cli-agents`.
 *
 * Key design principles (customized for DeepSeek Harness):
 *   1. Delegated workers are spawned as REAL DSH local continuable subagent
 *      sessions (`ctx.subagents.startActivation({ provider: 'spawn', agentOptions })`),
 *      so they automatically appear in DSH's Session Island, "子智能体" panel,
 *      breadcrumb switcher, and right-hand SidebarChat with live streaming,
 *      user follow-ups (`subagents/prompt`), and independent Stop controls.
 *   2. Supports sync wait, async parallel fan-out (`hub_delegate` + `hub_wait`),
 *      follow-up messaging & interruption (`hub_message`), and isolated Git
 *      worktrees (`worktree: true`).
 *   3. Bidirectionally bridges DSH's MCP Manager (`ctx.mcpManager`) & plugin
 *      tools (`ctx.tools`) to every CLI agent via `dsh_list_tools` / `dsh_call_tool`.
 *   4. Connects every CLI agent to DSH's native Agent Teams shared task board
 *      (`ctx.agentTeams`) via `hub_team_tasks`.
 *
 * @module dsh-plugin-cli-agents/orchestrator
 */
import { runWithModelGateway } from './model-gateway.js'
import { nativeModels, parseRoute, resolveRoute } from './model-routes.js'
import { randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { DEFAULT_MODEL_ID, RUNTIME_IDS, RUNTIME_META, runCliTurn } from './drivers.js'

let cachedToolsPipelinePromise = null
let cachedProjectToolSchema = null

function loadToolsPipeline() {
  if (!cachedToolsPipelinePromise) {
    cachedToolsPipelinePromise = import('@deepseek-ai/dsh-tools/pipeline')
      .then(mod => (mod && typeof mod.executeToolBatch === 'function' && typeof mod.ToolExecutionPipeline === 'function' ? mod : null))
      .catch(() => null)
  }
  return cachedToolsPipelinePromise
}

// Opportunistically warm `projectToolSchema` without breaking older DSH versions
import('@deepseek-ai/dsh-tools')
  .then((mod) => {
    if (typeof mod?.projectToolSchema === 'function') cachedProjectToolSchema = mod.projectToolSchema
  })
  .catch(() => {})
import { collectTurnDeliverables, extractCandidatePathsFromText, extractCandidatePathsFromTool } from './deliverables.js'
import { estimateUsageUsd, resolveModelPricing } from './usage.js'
import { createWorkerWorktree, summarizeWorktreeChanges } from './worktree.js'

const RECURSIVE_HUB_TOOLS = new Set([
  'ask_user_question',
  'hub_list_agents',
  'hub_delegate',
  'hub_wait',
  'hub_message',
  'dsh_list_tools',
  'dsh_call_tool',
  'hub_team_tasks',
  'run_code',
])

const BUILTIN_LOCAL_CODING_TOOLS = new Set([
  'bash',
  'pwsh',
  'read',
  'read_file',
  'read_image',
  'write',
  'edit',
  'apply_patch',
  'str_replace_editor',
  'grep',
  'glob',
  'ls',
  'find',
  'todo_write',
  'present',
  'skill',
  'subagent',
  'subagent_fork',
  'send_message',
  'wait_agent',
  'interrupt_agent',
  'list_agents',
  'list_subagent_models',
  'team_task_create',
  'team_task_list',
  'team_task_get',
  'team_task_update',
  'create_goal',
  'get_goal',
  'update_goal',
  'terminal_send',
])

function sanitizeSubagentName(raw) {
  if (typeof raw !== 'string') return undefined
  const s = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  if (!s || !/^[a-z]/.test(s) || s === 'lead') return undefined
  return s
}

function summarizeLabel(agentDisplayName, task) {
  const firstLine = String(task || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 48)
  return firstLine ? `${agentDisplayName} · ${firstLine}` : agentDisplayName
}

function extractTextFromBlocks(blocks) {
  if (typeof blocks === 'string') return blocks.trim()
  if (!Array.isArray(blocks)) return ''
  const parts = []
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text' && typeof b.text === 'string') {
      if (b.text.trim()) parts.push(b.text)
    } else if (b.type === 'image') {
      const ref = b.attachment?.path || b.attachment?.attachmentId || b.path || ''
      parts.push(ref ? `[image attachment: ${ref}]` : '[image attachment]')
    } else if (b.type === 'file') {
      const ref = b.attachment?.path || b.attachment?.name || b.path || ''
      parts.push(ref ? `[file attachment: ${ref}]` : '[file attachment]')
    }
  }
  return parts.join('\n').trim()
}

function safeProjectParameters(def) {
  if (def && def.output && typeof cachedProjectToolSchema === 'function') {
    try {
      const projected = cachedProjectToolSchema(def, false)
      if (projected?.parameters && typeof projected.parameters === 'object') {
        const p = projected.parameters
        if (p.type === 'object' && p.properties && typeof p.properties === 'object') {
          return p
        }
      }
    } catch { /* fall back to manual conversion */ }
  }
  const raw = def?.parameters
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {} }
  }
  if (raw.type === 'object' && raw.properties && typeof raw.properties === 'object') {
    return raw
  }
  const properties = {}
  const required = []
  for (const [key, spec] of Object.entries(raw)) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) continue
    const { required: isReq, ...rest } = spec
    properties[key] = rest
    if (isReq === true) required.push(key)
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  }
}

function resolveRegisteredTool(toolsSvc, name, scope) {
  if (!toolsSvc || !name) return undefined
  try {
    if (typeof toolsSvc.getRegistration === 'function') {
      const found = toolsSvc.getRegistration(name, scope)
      if (found) return found
    }
  } catch { /* ignore */ }
  try {
    if (typeof toolsSvc.registrations?.get === 'function') {
      const found = toolsSvc.registrations.get(name, scope)
      if (found) return found
    }
  } catch { /* ignore */ }
  try {
    if (typeof toolsSvc.get === 'function') {
      const found = toolsSvc.get(name, scope)
      if (found) return found
    }
  } catch { /* ignore */ }
  if (scope !== undefined) {
    try {
      if (typeof toolsSvc.getRegistration === 'function') {
        const found = toolsSvc.getRegistration(name)
        if (found) return found
      }
    } catch { /* ignore */ }
    try {
      if (typeof toolsSvc.registrations?.get === 'function') {
        const found = toolsSvc.registrations.get(name)
        if (found) return found
      }
    } catch { /* ignore */ }
  }
  return undefined
}

async function formatBatchOutcome(cleanName, first, ctx, signal) {
  const res = first?.result ?? first?.message ?? null
  const isError = Boolean(res?.isError || first?.error)
  const contentBlocks = res?.content ?? first?.message?.content
  let text = extractTextFromBlocks(contentBlocks)
  const rawVal = res?.value
  const images = []
  if (rawVal && typeof rawVal === 'object') {
    if (rawVal._mcpImage && typeof rawVal._mcpImage.data === 'string' && rawVal._mcpImage.data) {
      images.push({
        data: rawVal._mcpImage.data,
        mimeType: rawVal._mcpImage.mimeType || 'image/jpeg',
      })
    }
    if (Array.isArray(rawVal.images)) {
      for (const img of rawVal.images) {
        if (img && typeof img.data === 'string' && img.data) {
          images.push({ data: img.data, mimeType: img.mimeType || 'image/jpeg' })
        }
      }
    }
  }
  // Native read_image and CUA return DSH image blocks. MCP expects the
  // verified bytes, not the placeholder produced by extractTextFromBlocks.
  if (!isError && !images.length && Array.isArray(contentBlocks)) {
    for (const block of contentBlocks) {
      if (block?.type !== 'image' || !block.attachment?.attachmentId || block.offloaded) continue
      try {
        const stored = await ctx?.get?.('attachments')?.readImage(block.attachment, signal)
        if (stored?.data?.byteLength) images.push({
          data: Buffer.from(stored.data).toString('base64'),
          mimeType: stored.ref?.mediaType ?? block.attachment.mediaType,
        })
      } catch { signal?.throwIfAborted() }
    }
  }
  if (!text && res && !isError && rawVal !== undefined) {
    try {
      if (rawVal && typeof rawVal === 'object' && ('_mcpImage' in rawVal || 'images' in rawVal)) {
        const { _mcpImage: _omit1, images: _omit2, ...rest } = rawVal
        text = JSON.stringify(rest)
      } else {
        text = typeof rawVal === 'string' ? rawVal : JSON.stringify(rawVal)
      }
    } catch {
      text = String(rawVal)
    }
  }
  if (Array.isArray(res?.additionalContexts) && res.additionalContexts.length > 0) {
    const ctxText = res.additionalContexts
      .map(c => extractTextFromBlocks(c?.content))
      .filter(Boolean)
      .join('\n')
    if (ctxText) text = text ? `${text}\n\n${ctxText}` : ctxText
  }
  if (isError) {
    const errText = res?.error?.message
      || res?.error?.reason
      || first?.error?.reason
      || first?.error?.message
      || first?.error?.code
      || text
      || 'Tool execution failed'
    return { tool: cleanName, isError: true, output: String(errText) }
  }
  return {
    tool: cleanName,
    isError: false,
    output: text || '(completed)',
    ...(images.length > 0 ? { images } : {}),
  }
}

function readChildSessionArtifacts(ctx, childSessionId, fallbackText = '') {
  const agent = ctx.agents?.get?.(childSessionId)
  const session = agent?.session
  let lastText = fallbackText
  const deliverables = []
  let usageSummary = null

  if (session && typeof session.snapshotEvents === 'function') {
    const events = session.snapshotEvents()
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]
      if (!lastText && ev?.type === 'assistant/message') {
        const text = extractTextFromBlocks(ev.data?.message?.content)
        if (text) lastText = text
      }
      if (ev?.type === 'deliverables/presented' && Array.isArray(ev.data?.files)) {
        for (const f of ev.data.files) {
          if (typeof f?.path === 'string' && !deliverables.some(d => d.path === f.path)) {
            deliverables.push({ path: f.path, description: f.description || '' })
          }
        }
      }
    }
    try {
      const sp = ctx.get('sessionProjections')
      const snap = sp?.getProjections?.(session)
      const u = snap && !('error' in snap) ? snap.values?.cliAgentsUsage : null
      if (u && typeof u === 'object') {
        usageSummary = {
          inputTokens: Number(u.inputTokens ?? 0),
          cacheReadTokens: Number(u.cacheReadTokens ?? 0),
          cacheWriteTokens: Number(u.cacheWriteTokens ?? 0),
          outputTokens: Number(u.outputTokens ?? 0),
          estimatedUsd: Number(u.totalUsd ?? 0),
        }
      }
    } catch { /* ignore */ }
  }

  return {
    output: lastText,
    deliverables,
    usage: usageSummary,
  }
}

/**
 * Wait for a live DSH child session to finish its current/next turn (`turn/end`)
 * or dispose. Used when sending follow-up messages (`hub_message` / resume)
 * to an existing native DSH subagent session.
 */
function waitForChildTurnEnd(ctx, childSessionId, { signal, timeoutMs = 300_000 } = {}) {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    let offEvent = null
    let offDisposed = null

    const cleanup = () => {
      if (timer) { clearTimeout(timer); timer = null }
      if (offEvent) { try { offEvent() } catch { /* ignore */ } offEvent = null }
      if (offDisposed) { try { offDisposed() } catch { /* ignore */ } offDisposed = null }
      if (signal) signal.removeEventListener('abort', onAbort)
    }

    const finish = (outcome) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(outcome)
    }

    const onAbort = () => {
      if (settled) return
      settled = true
      cleanup()
      reject(new Error('Aborted while waiting for subagent worker turn'))
    }

    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        finish({ timedOut: true, stopReason: 'timeout' })
      }, timeoutMs)
      timer.unref?.()
    }

    offEvent = ctx.on('session/event', (session, event) => {
      if (session?.id !== childSessionId) return
      if (event?.type === 'turn/end') {
        finish({ timedOut: false, stopReason: event.data?.reason?.kind ?? 'completed' })
      }
    })

    offDisposed = ctx.on('agent/disposed', ({ agent }) => {
      if (agent?.id !== childSessionId) return
      finish({ timedOut: false, stopReason: 'disposed' })
    })
  })
}

/**
 * Resolve a non-CLI DSH native `{ provider, model }` route for `agent: 'dsh'`.
 */
async function resolveNativeDshModel(ctx, requestedModel, parentAgent) {
  if (requestedModel && requestedModel.includes('/')) {
    const idx = requestedModel.indexOf('/')
    return { provider: requestedModel.slice(0, idx), model: requestedModel.slice(idx + 1) }
  }
  const parentModel = parentAgent?.model?.current?.()
  if (parentModel?.provider && !String(parentModel.provider).startsWith('cli-')) {
    return {
      provider: parentModel.provider,
      model: requestedModel || parentModel.model,
    }
  }
  try {
    const list = await nativeModels(ctx.llm)
    const nonCli = (Array.isArray(list) ? list : []).filter(m =>
      typeof m?.provider === 'string' && !m.provider.startsWith('cli-'),
    )
    if (requestedModel) {
      const exact = nonCli.find(m => m.id === requestedModel || `${m.provider}/${m.id}` === requestedModel)
      if (exact) return { provider: exact.provider, model: exact.id }
    }
    if (nonCli.length > 0) {
      return { provider: nonCli[0].provider, model: nonCli[0].id }
    }
  } catch { /* ignore */ }
  throw new Error('No native non-CLI DSH model is available in ctx.llm to run agent="dsh".')
}

function resolveTargetAgentKind(raw) {
  if (typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  if (s === 'dsh' || s === 'native') return 'dsh'
  for (const rt of RUNTIME_IDS) {
    const meta = RUNTIME_META[rt]
    if (s === rt || s === meta.providerId || s === meta.presetId) return rt
  }
  return null
}

/**
 * Create the complete orchestration + MCP tool bridge + Agent Teams controller
 * bound to the plugin's runtime context.
 */
export function createHubOrchestrator({
  ctx,
  hubMcp,
  rpcService,
  ledger,
  adapterByRuntime,
  getEnabledRuntimes,
  getRuntimeConfig,
  isRuntimeEnabled = runtime => getRuntimeConfig(runtime).enabled !== false,
  getCommand,
  getCustomPricing,
  isDshToolBridgeEnabled = () => true,
  readDshSessionPermissions,
  getToolsCtx,
}) {

  /** Pick a unique readable child name (e.g. `kimi-1`, `codex-ui`) among existing sibling names. */
  const pickUniqueSubagentName = (parentSessionId, requestedName, targetKind) => {
    const existingNames = new Set(
      hubMcp.listWorkersForParent(parentSessionId).map(w => w.name).filter(Boolean),
    )
    const cleanRequested = sanitizeSubagentName(requestedName)
    if (cleanRequested && !existingNames.has(cleanRequested)) return cleanRequested

    const prefix = sanitizeSubagentName(cleanRequested || targetKind) || 'worker'
    for (let i = 1; i <= 99; i += 1) {
      const candidate = `${prefix}-${i}`
      if (!existingNames.has(candidate)) return candidate
    }
    return undefined
  }

  /** Live catalog of enabled CLI + DSH agents, models, quotas, active workers, and Team state. */
  const listAgents = async ({ callerRuntime, parentSessionId } = {}) => {
    const enabled = getEnabledRuntimes()
    const quotaSnap = rpcService.quotaCache
    const quotaByRuntime = new Map((quotaSnap?.runtimes ?? []).map(q => [q.runtime, q]))
    const agents = await Promise.all(enabled.map(async (id) => {
      const meta = RUNTIME_META[id]
      const adapter = adapterByRuntime.get(id)
      let models = []
      try {
        const raw = adapter ? await adapter.listModels(meta.providerId) : []
        models = raw.filter(m => m.id !== DEFAULT_MODEL_ID).map(m => ({ id: m.id, name: m.name }))
      } catch { /* ignore */ }
      const q = quotaByRuntime.get(id)
      return {
        agent: id,
        name: meta.name,
        description: meta.description,
        isSelf: id === callerRuntime,
        models,
        quota: q ? {
          status: q.status,
          plan: q.plan,
          windows: (q.windows ?? []).map(w => ({ label: w.label, remainingPercent: w.remainingPercent })),
        } : null,
      }
    }))

    // Include DSH native models too so any CLI lead can delegate to DSH native!
    try {
      const allModels = await nativeModels(ctx.llm)
      const nativeEntries = (Array.isArray(allModels) ? allModels : [])
        .filter(m => typeof m?.provider === 'string' && !m.provider.startsWith('cli-'))
        .map(m => ({ id: `${m.provider}/${m.id}`, name: m.name || m.id }))
      if (nativeEntries.length > 0) {
        agents.push({
          agent: 'dsh',
          name: 'DSH 原生',
          description: 'DeepSeek Harness native agent loop (full DSH tools & MCP servers)',
          isSelf: callerRuntime === 'native',
          models: nativeEntries,
          quota: null,
        })
      }
    } catch { /* ignore */ }

    const activeWorkers = hubMcp.listWorkersForParent(parentSessionId ?? null).map(w => ({
      workerId: w.workerId,
      childSessionId: w.childSessionId ?? null,
      name: w.name ?? w.workerId,
      agent: w.runtime,
      model: w.model,
      status: w.status ?? 'unknown',
      ...(w.worktree?.worktreePath ? { worktreePath: w.worktree.worktreePath, branch: w.worktree.branch } : {}),
    }))

    let teamModeEnabled = false
    try {
      const teams = ctx.get('agentTeams')
      const callerAgent = parentSessionId ? ctx.agents?.get?.(parentSessionId) : null
      if (teams && callerAgent) teamModeEnabled = teams.isEnabled(callerAgent)
    } catch { /* ignore */ }

    return {
      agents,
      activeWorkers,
      teamModeEnabled,
      dshToolBridgeEnabled: isDshToolBridgeEnabled(),
    }
  }

  /**
   * Delegate a task to another agent as a REAL live DSH subagent session
   * (`ctx.subagents`), supporting sync wait, async parallel fan-out, worker
   * resume, and optional Git worktree isolation.
   */
  const delegateToAgent = async ({
    agent: targetRaw,
    task,
    name: requestedName,
    model,
    reasoningEffort,
    cwd: requestedCwd,
    workerId,
    async: runAsync = false,
    worktree: useWorktree = false,
    depth = 1,
    agentCtx = {},
  }) => {
    const targetKind = resolveTargetAgentKind(targetRaw)
    if (!targetKind) {
      throw new Error(`Unsupported target agent: ${String(targetRaw)}. Call hub_list_agents for available agents.`)
    }
    if (typeof task !== 'string' || !task.trim()) {
      throw new Error('hub_delegate requires a non-empty task description.')
    }

    if (targetKind !== 'dsh' && !isRuntimeEnabled(targetKind)) {
      throw new Error(`${RUNTIME_META[targetKind].name} is disabled or unavailable.`)
    }

    const parentAgent = agentCtx.agent
    const existingWorker = workerId ? hubMcp.getWorker(workerId, parentAgent?.id ?? null) : null
    if (workerId && !existingWorker) throw new Error(`Unknown worker "${workerId}" in this session.`)
    if (existingWorker && existingWorker.runtime !== targetKind) throw new Error(`Resume this worker with agent="${existingWorker.runtime}".`)
    if (existingWorker?.pendingPromise) throw new Error('Worker is already running. Use hub_message to steer it.')
    if (targetKind !== 'dsh') {
      const route = parseRoute(model, targetKind)
      if (route) await resolveRoute(ctx.llm, route, agentCtx.signal)
      if (existingWorker && model && existingWorker.model !== model
        && (route || parseRoute(existingWorker.model, targetKind))) {
        throw new Error('请为新的模型来源创建独立的工作会话。')
      }
    }
    const baseCwd = existingWorker?.worktree?.worktreePath || requestedCwd || existingWorker?.cwd || agentCtx.cwd || process.cwd()
    const subagents = ctx.get('subagents')
    const canUseNativeSubagent = Boolean(
      subagents
      && typeof subagents.startActivation === 'function'
      && parentAgent
      && ctx.agents?.get?.(parentAgent.id) === parentAgent,
    )

    // ── Path A: Native DSH Live Subagent Session (`ctx.subagents`) ─────────
    if (canUseNativeSubagent) {
      // A1. Resume an existing live/persisted DSH child session
      if (existingWorker?.kind === 'subagent' && existingWorker.childSessionId) {
        const childId = existingWorker.childSessionId
        // Subscribe before dispatch: a fast child can finish inside sendMessage.
        const watcher = new AbortController()
        const signal = runAsync || !agentCtx.signal
          ? watcher.signal : AbortSignal.any([watcher.signal, agentCtx.signal])
        signal.throwIfAborted()
        const pendingPromise = waitForChildTurnEnd(ctx, childId, {
          signal,
          timeoutMs: 600_000,
        }).then(async (turnRes) => {
          const artifacts = readChildSessionArtifacts(ctx, childId)
          const wtSummary = existingWorker.worktree?.worktreePath
            ? await summarizeWorktreeChanges(existingWorker.worktree.worktreePath, existingWorker.worktree.baseRef)
            : null
          const status = turnRes.timedOut ? 'timeout' : (turnRes.stopReason === 'completed' ? 'completed' : turnRes.stopReason)
          const finalPayload = {
            workerId: existingWorker.workerId,
            childSessionId: childId,
            parentSessionId: parentAgent.id,
            name: existingWorker.name,
            agent: existingWorker.runtime,
            model: existingWorker.model,
            status,
            output: artifacts.output || `(${existingWorker.name} finished follow-up turn)`,
            deliverables: artifacts.deliverables,
            ...(artifacts.usage ? { usage: artifacts.usage } : {}),
            ...(wtSummary ? { worktree: { ...wtSummary, branch: existingWorker.worktree.branch } } : {}),
          }
          hubMcp.saveWorker(existingWorker.workerId, { status, lastResult: finalPayload, pendingPromise: null })
          return finalPayload
        }).catch(err => {
          const status = agentCtx.signal?.aborted ? 'aborted' : 'error'
          const lastResult = {
            workerId: existingWorker.workerId, childSessionId: childId, status,
            error: String(watcher.signal.reason?.message ?? err.message ?? err),
          }
          hubMcp.saveWorker(existingWorker.workerId, { status, lastResult, pendingPromise: null })
          return lastResult
        })

        hubMcp.saveWorker(existingWorker.workerId, { status: 'running', pendingPromise })
        try {
          await subagents.sendMessage(parentAgent, childId, [{ type: 'text', text: task }], {
            signal: agentCtx.signal ?? watcher.signal,
          })
        } catch (err) {
          watcher.abort(err)
          await pendingPromise
          throw err
        }

        if (runAsync) {
          return {
            workerId: existingWorker.workerId,
            childSessionId: childId,
            parentSessionId: parentAgent.id,
            name: existingWorker.name,
            agent: existingWorker.runtime,
            model: existingWorker.model,
            status: 'running',
            resumed: true,
            ...(existingWorker.worktree?.worktreePath
              ? { worktreePath: existingWorker.worktree.worktreePath, branch: existingWorker.worktree.branch }
              : {}),
          }
        }
        const result = await pendingPromise
        if (result.status === 'aborted' || result.status === 'error') throw new Error(result.error || result.status)
        return result
      }

      // A2. Spawn a brand-new live DSH child session
      let targetProviderId
      let effectiveModel
      let agentDisplayName
      if (targetKind === 'dsh') {
        const resolved = await resolveNativeDshModel(ctx, model, parentAgent)
        targetProviderId = resolved.provider
        effectiveModel = resolved.model
        agentDisplayName = 'DSH 原生'
      } else {
        const meta = RUNTIME_META[targetKind]
        targetProviderId = meta.providerId
        effectiveModel = model || DEFAULT_MODEL_ID
        agentDisplayName = meta.name
        // Warm adapter discovery if a specific model or reasoningEffort was requested
        const adapter = adapterByRuntime.get(targetKind)
        if (adapter && effectiveModel !== DEFAULT_MODEL_ID) {
          try { await adapter.listModels(targetProviderId) } catch { /* ignore */ }
        }
      }

      const chosenName = pickUniqueSubagentName(parentAgent.id, requestedName, targetKind)
      let worktreeInfo = null
      let effectiveCwd = baseCwd
      if (useWorktree) {
        worktreeInfo = await createWorkerWorktree({
          cwd: baseCwd,
          workerName: chosenName || targetKind,
        })
        effectiveCwd = worktreeInfo.worktreePath
      }

      const startAbort = new AbortController()
      const linkParentAbort = () => startAbort.abort()
      agentCtx.signal?.addEventListener('abort', linkParentAbort, { once: true })

      let activation
      try {
        activation = await subagents.startActivation({
          provider: 'spawn',
          parent: parentAgent,
          label: summarizeLabel(agentDisplayName, task),
          ...(chosenName ? { name: chosenName } : {}),
          prompt: [{ type: 'text', text: task }],
          cwd: effectiveCwd,
          delivery: 'caller',
          signal: startAbort.signal,
          agentOptions: {
            provider: targetProviderId,
            model: effectiveModel,
            ...(reasoningEffort ? { reasoningEffort } : {}),
          },
        })
      } finally {
        agentCtx.signal?.removeEventListener('abort', linkParentAbort)
      }

      const savedWorkerId = hubMcp.saveWorker(workerId || undefined, {
        kind: 'subagent',
        childSessionId: activation.childId,
        parentSessionId: parentAgent.id,
        name: activation.name,
        runtime: targetKind,
        provider: targetProviderId,
        model: effectiveModel,
        cwd: effectiveCwd,
        worktree: worktreeInfo,
        status: 'running',
        startedAt: Date.now(),
      })

      const pendingPromise = activation.result.then(async (subResult) => {
        const rawOutput = extractTextFromBlocks(subResult?.output)
        const artifacts = readChildSessionArtifacts(ctx, activation.childId, rawOutput)
        const wtSummary = worktreeInfo?.worktreePath
          ? await summarizeWorktreeChanges(worktreeInfo.worktreePath, worktreeInfo.baseRef)
          : null
        const status = subResult?.stopReason === 'completed'
          ? 'completed'
          : (subResult?.stopReason || 'completed')
        const finalPayload = {
          workerId: savedWorkerId,
          childSessionId: activation.childId,
          parentSessionId: parentAgent.id,
          name: activation.name,
          agent: targetKind,
          model: effectiveModel,
          status,
          output: artifacts.output || rawOutput || `(${agentDisplayName} completed)`,
          deliverables: artifacts.deliverables,
          ...(artifacts.usage ? { usage: artifacts.usage } : {}),
          ...(wtSummary ? { worktree: { ...wtSummary, branch: worktreeInfo.branch } } : {}),
          ...(subResult?.diagnostic ? { diagnostic: subResult.diagnostic } : {}),
        }
        hubMcp.saveWorker(savedWorkerId, { status, lastResult: finalPayload, pendingPromise: null })
        return finalPayload
      }).catch((err) => {
        const msg = err instanceof Error ? err.message : String(err)
        const failPayload = {
          workerId: savedWorkerId,
          childSessionId: activation.childId,
          parentSessionId: parentAgent.id,
          name: activation.name,
          agent: targetKind,
          model: effectiveModel,
          status: 'error',
          error: msg,
          output: '',
          deliverables: [],
        }
        hubMcp.saveWorker(savedWorkerId, { status: 'error', lastResult: failPayload, pendingPromise: null })
        return failPayload
      })

      hubMcp.saveWorker(savedWorkerId, { pendingPromise })

      if (runAsync) {
        return {
          workerId: savedWorkerId,
          childSessionId: activation.childId,
          parentSessionId: parentAgent.id,
          name: activation.name,
          agent: targetKind,
          model: effectiveModel,
          status: 'running',
          ...(worktreeInfo ? { worktreePath: worktreeInfo.worktreePath, branch: worktreeInfo.branch } : {}),
        }
      }

      // Sync mode: if the parent cancels mid-wait, interrupt the live child cleanly
      const onSyncAbort = () => {
        try {
          subagents.interrupt(activation.childId, { kind: 'ancestor', agent: parentAgent })
        } catch { /* ignore */ }
      }
      agentCtx.signal?.addEventListener('abort', onSyncAbort, { once: true })
      try {
        const result = await pendingPromise
        if (result.status === 'error' && !result.output) {
          throw new Error(`${agentDisplayName} subagent failed: ${result.error || result.diagnostic || 'unknown error'}`)
        }
        return result
      } finally {
        agentCtx.signal?.removeEventListener('abort', onSyncAbort)
      }
    }

    // ── Path B: Headless Fallback (when `ctx.subagents` is not mounted) ────
    if (targetKind === 'dsh') {
      throw new Error('Delegating to agent="dsh" requires DSH subagent service (ctx.subagents).')
    }
    const rtCfg = getRuntimeConfig(targetKind)
    const effectiveModel = model || existingWorker?.model || DEFAULT_MODEL_ID
    let externalSessionId = existingWorker?.runtime === targetKind ? existingWorker.externalSessionId : undefined
    let worktreeInfo = existingWorker?.worktree ?? null
    let effectiveCwd = baseCwd
    if (useWorktree && !worktreeInfo) {
      worktreeInfo = await createWorkerWorktree({ cwd: baseCwd, workerName: requestedName || targetKind })
      effectiveCwd = worktreeInfo.worktreePath
    }

    const startedAt = Date.now()
    const toolPaths = []
    let outputText = ''
    let toolCallCount = 0
    let latestUsage = null
    let errorMessage = null

    let childHubScope = null
    try {
      childHubScope = await hubMcp.openTurnScope({
        agent: agentCtx.agent,
        cwd: effectiveCwd,
        runtime: targetKind,
        signal: agentCtx.signal,
        depth,
        bridgeDshTools: isDshToolBridgeEnabled(),
        onUserQuestion: agentCtx.onUserQuestion,
        listAgents,
        delegate: (subReq) => delegateToAgent({ ...subReq, agentCtx }),
        waitWorkers: (req) => waitWorkers({ ...req, agentCtx }),
        messageWorker: (req) => messageWorker({ ...req, agentCtx }),
        listDshTools: (req) => listDshTools({ ...req, agentCtx }),
        callDshTool: (req) => callDshTool({ ...req, agentCtx }),
        teamTasks: (req) => handleTeamTasks({ ...req, agentCtx }),
      })
    } catch { /* non-fatal */ }

    try {
      await runWithModelGateway(ctx, {
        runtime: targetKind,
        command: getCommand(targetKind),
        prompt: task,
        cwd: effectiveCwd,
        externalSessionId,
        model: effectiveModel,
        reasoningEffort,
        runtimeConfig: rtCfg,
        dshPermissions: agentCtx.dshPermissions ?? { preset: 'workspace-write', planActive: false },
        hubMcp: childHubScope,
        onApprovalRequest: agentCtx.onApprovalRequest,
        onUserQuestion: agentCtx.onUserQuestion,
        signal: agentCtx.signal,
        onEvent: (ev) => {
          if (!ev || typeof ev !== 'object') return
          if (ev.type === 'session' && ev.externalSessionId) {
            externalSessionId = ev.externalSessionId
          } else if (ev.type === 'text-delta' && typeof ev.text === 'string') {
            outputText += ev.text
          } else if (ev.type === 'tool-start') {
            toolCallCount += 1
            for (const p of extractCandidatePathsFromTool(ev.name, ev.argumentsJson, effectiveCwd)) {
              toolPaths.push(p)
            }
          } else if (ev.type === 'tool-end' && Array.isArray(ev.paths)) {
            for (const p of ev.paths) if (typeof p === 'string') toolPaths.push(p)
          } else if (ev.type === 'usage') {
            if (ev.cumulative === false && ev.inputTokensIncludesCache === false) {
              latestUsage ??= { inputTokensIncludesCache: false }
              for (const k of ['inputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']) {
                latestUsage[k] = (latestUsage[k] ?? 0) + (ev[k] ?? 0)
              }
            } else latestUsage = ev
          } else if (ev.type === 'error' && ev.message) {
            errorMessage = String(ev.message)
          }
        },
      }, runCliTurn, parentAgent?.id)
    } finally {
      if (childHubScope) {
        try { childHubScope.dispose() } catch { /* ignore */ }
      }
    }

    const savedWorkerId = hubMcp.saveWorker(existingWorker?.workerId, {
      kind: 'headless',
      parentSessionId: parentAgent?.id ?? null,
      runtime: targetKind,
      externalSessionId: externalSessionId ?? null,
      model: effectiveModel,
      cwd: effectiveCwd,
      worktree: worktreeInfo,
      status: errorMessage && !outputText.trim() ? 'error' : 'completed',
    })

    let usageSummary = null
    if (latestUsage) {
      const providerId = RUNTIME_META[targetKind].providerId
      const uncachedIn = Math.max(0, Number(latestUsage.inputTokens ?? 0) - (latestUsage.inputTokensIncludesCache === false ? 0 : Number(latestUsage.cacheReadTokens ?? 0)))
      const usageObj = {
        inputTokens: uncachedIn,
        cacheReadTokens: Number(latestUsage.cacheReadTokens ?? 0),
        cacheWriteTokens: Number(latestUsage.cacheWriteTokens ?? 0),
        outputTokens: Number(latestUsage.outputTokens ?? 0),
      }
      ledger.recordSessionEvent(null, {
        type: 'assistant/message',
        time: Date.now(),
        data: {
          message: { source: { provider: providerId, model: effectiveModel } },
          usage: usageObj,
        },
      })
      const pricing = resolveModelPricing(providerId, effectiveModel, getCustomPricing())
      const est = estimateUsageUsd(usageObj, pricing)
      usageSummary = { ...usageObj, estimatedUsd: est.usd }
    }

    const deliverables = collectTurnDeliverables({
      toolPaths,
      textPaths: extractCandidatePathsFromText(outputText, effectiveCwd),
      cwd: effectiveCwd,
      turnStartedAt: startedAt,
      agentName: RUNTIME_META[targetKind].name,
    })

    const wtSummary = worktreeInfo?.worktreePath
      ? await summarizeWorktreeChanges(worktreeInfo.worktreePath, worktreeInfo.baseRef)
      : null

    if (errorMessage && !outputText.trim()) {
      throw new Error(`${RUNTIME_META[targetKind].name} worker failed: ${errorMessage}`)
    }

    return {
      workerId: savedWorkerId,
      agent: targetKind,
      model: effectiveModel,
      status: 'completed',
      output: outputText.trim() || `(${RUNTIME_META[targetKind].name} completed with ${toolCallCount} tool call(s))`,
      toolCallCount,
      deliverables,
      ...(usageSummary ? { usage: usageSummary } : {}),
      ...(wtSummary ? { worktree: { ...wtSummary, branch: worktreeInfo.branch } } : {}),
    }
  }

  /** Wait for one or more async delegated workers (`hub_wait`). */
  const waitWorkers = async ({ workerIds, mode = 'all', timeoutSec = 300, agentCtx = {} }) => {
    const parentId = agentCtx.agent?.id
    const timeoutMs = Math.max(1_000, Math.min(900_000, Math.round(Number(timeoutSec || 300) * 1000)))

    let targets = []
    if (Array.isArray(workerIds) && workerIds.length > 0) {
      for (const id of workerIds) {
        const w = hubMcp.getWorker(id, parentId ?? null)
        if (w) targets.push(w)
      }
    } else {
      targets = hubMcp.listWorkersForParent(parentId ?? null).filter(w => w.status === 'running' || w.pendingPromise)
    }

    if (targets.length === 0) {
      return { completed: [], stillRunning: [], timedOut: false }
    }

    const completed = []
    const runningEntries = []
    for (const w of targets) {
      if (w.pendingPromise) {
        runningEntries.push({ worker: w, promise: w.pendingPromise })
      } else if (w.lastResult) {
        completed.push(w.lastResult)
      } else {
        completed.push({
          workerId: w.workerId,
          childSessionId: w.childSessionId ?? null,
          name: w.name ?? w.workerId,
          agent: w.runtime,
          status: w.status ?? 'completed',
        })
      }
    }

    if (runningEntries.length === 0) {
      return { completed, stillRunning: [], timedOut: false }
    }

    let timedOut = false
    let timer = null
    const timeoutPromise = new Promise((resolve) => {
      timer = setTimeout(() => {
        timedOut = true
        resolve('__timeout__')
      }, timeoutMs)
      timer.unref?.()
    })

    let onAbort
    const abortPromise = agentCtx.signal
      ? new Promise((resolve) => {
          if (agentCtx.signal.aborted) { resolve('__abort__'); return }
          onAbort = () => resolve('__abort__')
          agentCtx.signal.addEventListener('abort', onAbort, { once: true })
        })
      : new Promise(() => {})

    try {
      if (mode === 'any' && completed.length === 0) {
        const raced = await Promise.race([
          ...runningEntries.map(e => e.promise.then(res => ({ done: true, workerId: e.worker.workerId, res }))),
          timeoutPromise,
          abortPromise,
        ])
        if (raced && typeof raced === 'object' && raced.done) {
          completed.push(raced.res)
        }
      } else if (mode !== 'any') {
        const settledList = new Map()
        const allDone = Promise.all(
          runningEntries.map(e => e.promise.then((res) => { settledList.set(e.worker.workerId, res) })),
        )
        await Promise.race([allDone, timeoutPromise, abortPromise])
        for (const e of runningEntries) {
          if (settledList.has(e.worker.workerId)) {
            completed.push(settledList.get(e.worker.workerId))
          }
        }
      }
    } finally {
      if (timer) clearTimeout(timer)
      if (onAbort) agentCtx.signal.removeEventListener('abort', onAbort)
    }

    const completedIds = new Set(completed.map(c => c.workerId))
    const stillRunning = runningEntries
      .filter(e => !completedIds.has(e.worker.workerId))
      .map(e => ({
        workerId: e.worker.workerId,
        childSessionId: e.worker.childSessionId ?? null,
        name: e.worker.name ?? e.worker.workerId,
        agent: e.worker.runtime,
        status: 'running',
      }))

    return { completed, stillRunning, timedOut }
  }

  /** Send follow-up / live mid-turn steer input to, or interrupt, an existing delegated worker (`hub_message`). */
  const messageWorker = async ({ workerId, message, wait = true, interrupt = false, agentCtx = {} }) => {
    if (!workerId) throw new Error('hub_message requires workerId.')
    const parentAgent = agentCtx.agent
    const subagents = ctx.get('subagents')
    const worker = hubMcp.getWorker(workerId, parentAgent?.id ?? null)

    let childId = worker?.childSessionId ?? null
    if (!childId && subagents && parentAgent && typeof subagents.resolveName === 'function') {
      try {
        childId = await subagents.resolveName(parentAgent, String(workerId), agentCtx.signal)
      } catch { /* ignore */ }
    }

    if (interrupt) {
      if (!subagents || !parentAgent || !childId) {
        throw new Error(`Cannot interrupt worker "${workerId}": no live DSH subagent session found.`)
      }
      subagents.interrupt(childId, { kind: 'ancestor', agent: parentAgent })
      if (worker) hubMcp.saveWorker(worker.workerId, { status: 'aborted' })
      return {
        workerId: worker?.workerId ?? String(workerId),
        childSessionId: childId,
        name: worker?.name ?? String(workerId),
        interrupted: true,
      }
    }

    if (typeof message !== 'string' || !message.trim()) {
      throw new Error('hub_message requires a non-empty message when interrupt is false.')
    }

    // Real-time mid-turn steering when target agent is actively running!
    // DSH's `subagents.sendMessage` calls `target.steer(...)` directly on a running
    // target, waking either a CLI agent's `steerChannel` or native ReactLoopAgent's next step.
    const liveTargetAgent = childId ? ctx.agents?.get?.(childId) : null
    const targetRunning = liveTargetAgent?.status === 'running'
    if (targetRunning && subagents && parentAgent && childId) {
      await subagents.sendMessage(
        parentAgent,
        childId,
        [{ type: 'text', text: message }],
        { signal: agentCtx.signal ?? new AbortController().signal },
      )
      if (!wait) {
        return {
          workerId: worker?.workerId ?? String(workerId),
          childSessionId: childId,
          name: worker?.name ?? String(workerId),
          agent: worker?.runtime ?? 'dsh',
          status: 'steered',
          steeredWhileRunning: true,
        }
      }
      // Keep any existing `worker.pendingPromise` intact so `hub_wait` still collects it.
      if (worker?.pendingPromise) {
        const res = await worker.pendingPromise
        return { ...res, steeredWhileRunning: true }
      }
      const turnRes = await waitForChildTurnEnd(ctx, childId, {
        signal: agentCtx.signal,
        timeoutMs: 300_000,
      })
      const artifacts = readChildSessionArtifacts(ctx, childId)
      return {
        workerId: worker?.workerId ?? String(workerId),
        childSessionId: childId,
        name: worker?.name ?? String(workerId),
        agent: worker?.runtime ?? 'dsh',
        status: turnRes.timedOut ? 'timeout' : turnRes.stopReason,
        output: artifacts.output,
        deliverables: artifacts.deliverables,
        steeredWhileRunning: true,
        ...(artifacts.usage ? { usage: artifacts.usage } : {}),
      }
    }

    if (worker) {
      return await delegateToAgent({
        agent: worker.runtime,
        task: message,
        workerId: worker.workerId,
        async: !wait,
        agentCtx,
      })
    }

    if (!subagents || !parentAgent || !childId) {
      throw new Error(`Unknown worker "${workerId}". Call hub_list_agents to see active workers.`)
    }

    await subagents.sendMessage(
      parentAgent,
      childId,
      [{ type: 'text', text: message }],
      { signal: agentCtx.signal ?? new AbortController().signal },
    )

    if (!wait) {
      return { workerId: String(workerId), childSessionId: childId, status: 'running' }
    }

    const turnRes = await waitForChildTurnEnd(ctx, childId, {
      signal: agentCtx.signal,
      timeoutMs: 300_000,
    })
    const artifacts = readChildSessionArtifacts(ctx, childId)
    return {
      workerId: String(workerId),
      childSessionId: childId,
      status: turnRes.timedOut ? 'timeout' : turnRes.stopReason,
      output: artifacts.output,
      deliverables: artifacts.deliverables,
      ...(artifacts.usage ? { usage: artifacts.usage } : {}),
    }
  }

  /**
   * Discover DSH built-in & third-party plugin tools PLUS MCP Manager servers
   * bridged into `dsh-hub` (`dsh_list_tools` and direct `dsh__*` exposure).
   *
   * Important: under DSH's default `standard` preset (PTC root), `toolsSvc.getAll(agent)`
   * returns ONLY `[run_code]`. All plugin & MCP tools live on `toolsSvc.registrations`.
   */
  const listDshTools = async ({ query = '', includeBuiltin = false, agentCtx = {} } = {}) => {
    const mcpServers = []
    const mcpServerPrefixes = new Set()
    try {
      const mcpMgr = ctx.get('mcpManager')
      if (mcpMgr && typeof mcpMgr.list === 'function') {
        for (const item of mcpMgr.list()) {
          if (item?.name) mcpServerPrefixes.add(String(item.name).toLowerCase())
          mcpServers.push({
            name: item.name,
            configured: Boolean(item.configured),
            state: item.status?.state ?? 'unknown',
            toolCount: Number(item.status?.toolCount ?? item.status?.tools?.length ?? 0),
          })
        }
      }
    } catch { /* ignore */ }

    const probeAgent = agentCtx.agent
      ?? (typeof ctx.agents?.list === 'function' ? ctx.agents.list()[0] : undefined)
      ?? (typeof ctx.agents?.values === 'function' ? [...ctx.agents.values()][0] : undefined)

    const defsByName = new Map()
    const addDefs = (list) => {
      if (!Array.isArray(list)) return
      for (const def of list) {
        if (!def?.name || defsByName.has(def.name)) continue
        defsByName.set(def.name, def)
      }
    }

    try {
      const toolsSvc = ctx.get('tools')
      if (toolsSvc) {
        // 1. Scoped registrations (includes ALL plugin + MCP + built-in tools even under PTC root!)
        if (typeof toolsSvc.registrations?.getAll === 'function') {
          try {
            addDefs(toolsSvc.registrations.getAll(probeAgent))
          } catch { /* try unscoped */ }
          if (defsByName.size === 0 || probeAgent !== undefined) {
            try {
              addDefs(toolsSvc.registrations.getAll())
            } catch { /* ignore */ }
          }
          // Cold-boot fallback: when 0 sessions exist yet, inspect the default preset's scope
          // so the plugin settings panel displays all bridged DSH plugin tools immediately.
          if (probeAgent === undefined && defsByName.size === 0) {
            try {
              const presets = ctx.get('agentPresets')
              if (presets?.generations instanceof Map && presets.generations.size > 0) {
                let targetScopeKey
                for (const [scopeKey, gen] of presets.generations.entries()) {
                  if (targetScopeKey === undefined) targetScopeKey = scopeKey
                  if (presets.defaultId && gen?.mount?.presetId === presets.defaultId) {
                    targetScopeKey = scopeKey
                    break
                  }
                }
                if (targetScopeKey !== undefined) {
                  addDefs(toolsSvc.registrations.getAll(targetScopeKey))
                }
              }
            } catch { /* ignore */ }
          }
        }
        // 2. Merge any extra root-included standalone entries (e.g. `cua_run_code`)
        if (typeof toolsSvc.getAll === 'function') {
          try {
            addDefs(toolsSvc.getAll(probeAgent))
          } catch {
            try { addDefs(toolsSvc.getAll()) } catch { /* ignore */ }
          }
        }
      }
    } catch { /* ignore */ }

    const classifySource = (name) => {
      const lower = String(name).toLowerCase()
      if (/^mcp[_:./-]/i.test(name)) return 'mcp'
      for (const prefix of mcpServerPrefixes) {
        if (lower.startsWith(`${prefix}__`) || lower.startsWith(`${prefix}:`) || lower.startsWith(`${prefix}/`)) {
          return 'mcp'
        }
      }
      if (BUILTIN_LOCAL_CODING_TOOLS.has(name)) return 'builtin'
      return 'plugin'
    }

    const q = String(query || '').trim().toLowerCase()
    const allTools = []
    let pluginToolCount = 0
    let mcpToolCount = 0

    for (const def of defsByName.values()) {
      if (RECURSIVE_HUB_TOOLS.has(def.name)) continue
      const source = classifySource(def.name)
      if (source === 'plugin') pluginToolCount += 1
      else if (source === 'mcp') mcpToolCount += 1
      if (!includeBuiltin && source === 'builtin') continue
      const desc = typeof def.description === 'string' ? def.description : ''
      if (q && !def.name.toLowerCase().includes(q) && !desc.toLowerCase().includes(q) && !source.includes(q)) {
        continue
      }
      allTools.push({
        name: def.name,
        source,
        description: desc.slice(0, 320),
        parameters: safeProjectParameters(def),
      })
    }

    const sourceOrder = { plugin: 0, mcp: 1, builtin: 2 }
    allTools.sort((a, b) => (sourceOrder[a.source] ?? 9) - (sourceOrder[b.source] ?? 9) || a.name.localeCompare(b.name))

    return {
      bridgeEnabled: isDshToolBridgeEnabled(),
      mcpServers,
      pluginToolCount,
      mcpToolCount,
      tools: allTools.slice(0, 150),
      totalTools: allTools.length,
    }
  }

  /**
   * Invoke ANY DSH built-in, plugin, or MCP Manager tool (`dsh_call_tool` / `dsh__*`).
   * Runs through DSH's `ToolExecutionPipeline` directly so it works identically under
   * BOTH Native root and PTC root (`standard` preset), preserving guards & approvals.
   */
  const callDshTool = async ({ name: toolName, arguments: toolArgs = {}, agentCtx = {} }) => {
    if (!isDshToolBridgeEnabled()) {
      throw new Error('DSH tool bridge is disabled in dsh-agents-hub config.')
    }
    if (typeof toolName !== 'string' || !toolName.trim()) {
      throw new Error('dsh_call_tool requires a non-empty tool name.')
    }
    const cleanName = toolName.trim()
    if (RECURSIVE_HUB_TOOLS.has(cleanName)) {
      throw new Error(`Tool "${cleanName}" cannot be invoked recursively through dsh_call_tool.`)
    }

    const toolsSvc = ctx.get('tools')
    if (!toolsSvc) {
      throw new Error('DSH tools service (ctx.tools) is unavailable.')
    }

    const callId = brandString(`hub-dsh-tool:${randomUUID().slice(0, 8)}`)
    const safeArgs = toolArgs && typeof toolArgs === 'object' ? toolArgs : {}
    const argsJson = JSON.stringify(safeArgs)
    const signal = agentCtx.signal ?? new AbortController().signal
    const def = resolveRegisteredTool(toolsSvc, cleanName, agentCtx.agent)

    // Primary path: real DSH runtime pipeline (works under BOTH PTC root and Native root!)
    // Use the `tools`-injected Cordis context so `ToolExecutionPipeline` can read `ctx.tools` cleanly.
    const pipelineCtx = (typeof getToolsCtx === 'function' ? getToolsCtx() : null) ?? toolsSvc?.ctx ?? ctx
    if (pipelineCtx?.events && typeof pipelineCtx.events.dispatch === 'function' && def) {
      const pipelineMod = await loadToolsPipeline()
      if (pipelineMod) {
        const pipeline = new pipelineMod.ToolExecutionPipeline(pipelineCtx, {
          get: (n, scope) => resolveRegisteredTool(toolsSvc, n, scope),
        })
        const batch = await pipelineMod.executeToolBatch({
          calls: [{ id: callId, name: cleanName, arguments: argsJson }],
          agent: agentCtx.agent,
          signal,
        }, pipeline)
        return formatBatchOutcome(cleanName, batch?.results?.[0], ctx, signal)
      }
    }

    // Secondary path: mock/headless `toolsSvc.execute` (when not rejected as UNKNOWN_TOOL under PTC root)
    if (typeof toolsSvc.execute === 'function') {
      try {
        const batch = await toolsSvc.execute({
          calls: [{ id: callId, name: cleanName, arguments: argsJson }],
          agent: agentCtx.agent,
          signal,
        })
        const first = batch?.results?.[0]
        const errCode = first?.result?.error?.info?.code ?? first?.error?.code
        if (first && errCode !== 'UNKNOWN_TOOL') {
          return formatBatchOutcome(cleanName, first, ctx, signal)
        }
      } catch (err) {
        if (!def || typeof def.execute !== 'function') throw err
      }
    }

    // Tertiary path: direct registered definition execute (e.g. standalone unit tests or PTC-only entries)
    if (def && typeof def.execute === 'function') {
      const raw = await def.execute(safeArgs, {
        agent: agentCtx.agent,
        callId,
        signal,
        deferContext() {},
        concludeTurn() {},
      })
      let content
      try { content = def.output?.render?.(safeArgs, raw) } catch { /* fall back to the raw value */ }
      return formatBatchOutcome(cleanName, { result: { content, value: raw } }, ctx, signal)
    }

    throw new Error(`Tool "${cleanName}" is not registered in DSH (call dsh_list_tools to see available DSH plugin & MCP tools).`)
  }

  /**
   * Collaborate on DSH's native Agent Teams shared task board (`hub_team_tasks`).
   */
  const handleTeamTasks = async (args = {}) => {
    const agentCtx = args.agentCtx ?? {}
    const caller = agentCtx.agent
    const teams = ctx.get('agentTeams')
    const subagents = ctx.get('subagents')
    if (!teams || !caller) {
      throw new Error('DSH Agent Teams service (ctx.agentTeams) is unavailable in this session.')
    }

    const root = subagents?.rootOf ? subagents.rootOf(caller) : caller
    const signal = agentCtx.signal
    const formatTask = (t) => ({
      id: t.id,
      revision: t.revision,
      subject: t.subject,
      description: t.description,
      status: t.status,
      owner: t.ownerName ?? t.ownerId ?? null,
      blockedBy: t.blockedBy ?? [],
      writeScopes: t.writeScopes ?? [],
      ready: Boolean(t.ready),
      writeScopeWarnings: t.writeScopeWarnings ?? [],
    })

    const action = String(args.action || 'list')

    if (action === 'enable') {
      if (!teams.isEnabled(caller)) {
        await teams.setEnabled(root, true, signal)
      }
      return { enabled: true, tasks: teams.listTasks(caller).map(formatTask) }
    }

    if (action === 'list') {
      const enabled = teams.isEnabled(caller)
      if (!enabled) return { enabled: false, tasks: [] }
      let tasks = teams.listTasks(caller).map(formatTask)
      if (typeof args.owner === 'string' && args.owner.trim()) {
        const needle = args.owner.trim()
        tasks = tasks.filter(t => t.owner === needle)
      }
      return { enabled: true, tasks }
    }

    if (action === 'get') {
      if (!args.taskId) throw new Error('hub_team_tasks action="get" requires taskId.')
      const task = teams.getTask(caller, brandString(String(args.taskId)))
      return { task: formatTask(task) }
    }

    if (action === 'create') {
      if (!args.subject || !String(args.subject).trim()) {
        throw new Error('hub_team_tasks action="create" requires a non-empty subject.')
      }
      if (!teams.isEnabled(caller)) {
        await teams.setEnabled(root, true, signal)
      }
      const created = await teams.createTask(caller, {
        subject: String(args.subject).trim(),
        description: String(args.description || args.subject).trim(),
        ...(Array.isArray(args.blockedBy) ? { blockedBy: args.blockedBy.map(id => brandString(String(id))) } : {}),
        ...(Array.isArray(args.writeScopes) ? { writeScopes: args.writeScopes.map(String) } : {}),
      }, signal)
      return { enabled: true, task: formatTask(created) }
    }

    if (action === 'update') {
      if (!args.taskId) throw new Error('hub_team_tasks action="update" requires taskId.')
      const taskId = brandString(String(args.taskId))
      const updateAction = String(args.updateAction || 'complete')
      const current = teams.getTask(caller, taskId)
      const expectedRevision = typeof args.revision === 'number' ? args.revision : current.revision

      let ownerSessionId
      if (typeof args.owner === 'string' && args.owner.trim()) {
        const rawOwner = args.owner.trim()
        const wk = hubMcp.getWorker(rawOwner, caller.id)
        if (wk?.childSessionId) {
          ownerSessionId = wk.childSessionId
        } else if (subagents && typeof subagents.resolveName === 'function') {
          ownerSessionId = await subagents.resolveName(caller, rawOwner, signal)
        } else {
          ownerSessionId = brandString(rawOwner)
        }
      }

      const updated = await teams.updateTask(caller, {
        taskId,
        expectedRevision,
        action: updateAction,
        ...(typeof args.subject === 'string' ? { subject: args.subject } : {}),
        ...(typeof args.description === 'string' ? { description: args.description } : {}),
        ...(Array.isArray(args.blockedBy) ? { blockedBy: args.blockedBy.map(id => brandString(String(id))) } : {}),
        ...(Array.isArray(args.writeScopes) ? { writeScopes: args.writeScopes.map(String) } : {}),
        ...(ownerSessionId ? { owner: ownerSessionId } : {}),
      }, signal)
      return { task: formatTask(updated) }
    }

    throw new Error(`Unsupported hub_team_tasks action: ${action}`)
  }

  return {
    listAgents,
    delegateToAgent,
    waitWorkers,
    messageWorker,
    listDshTools,
    callDshTool,
    handleTeamTasks,
  }
}
