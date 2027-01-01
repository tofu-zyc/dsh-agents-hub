/**
 * Host entry point for `dsh-agents-hub`.
 *
 * Registers virtual `ctx.llm` provider routes (`cli-codex`, `cli-kimi`, `cli-pi`,
 * `cli-agy`), model-first turn interception (switch agent & model in one click,
 * zero preset hopping), per-runtime persistent session resume, and a live
 * subscription quota RPC service (`cliAgents`) consumed by the T3/Orca-style
 * browser UI.
 *
 * @module dsh-agents-hub
 */
import z from '@deepseek-ai/schemastery'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  DEFAULT_MODEL_ID,
  RUNTIME_IDS,
  RUNTIME_META,
  discoverModels,
  readCodexModelContextWindows,
  readMinimaxLocalAdvisor,
  resolveRuntimeCommand,
} from './drivers.js'
import {
  bindingProjectionDefinition,
  executeCliTurnOnAgent,
  readDshSessionPermissions,
  readSessionBinding,
} from './bridge.js'
import { fetchAllQuotas } from './quota.js'
import {
  CREDITS_RECORD_TYPE,
  UsageLedger,
  createUsageProjection,
  defaultLedgerPath,
} from './usage.js'
import { GATEWAY_RUNTIMES, nativeModels, parseRoute, virtualModel } from './model-routes.js'
import { HubMcpServer } from './hub-mcp.js'
import { createHubOrchestrator } from './orchestrator.js'
import { PermissionStore } from './permissions.js'
import { describePackage, currentJob, globalPrefix, packageChoices, startChange } from './cli-manager.js'
import { brewCommands } from './homebrew.js'
import { createUpdateChecker } from './cli-updates.js'
import { AiBrowserManager } from './browser-engine.js'

export const name = 'dsh-agents-hub'

export const inject = ['agents', 'llm', 'sessionProjections']

const runtimeEntrySchema = z.object({
  enabled: z.boolean().default(true),
  command: z.string(),
  models: z.array(z.string()).default([]),
  sandbox: z.union(['read-only', 'workspace-write', 'danger-full-access']).default('workspace-write'),
  approvalPolicy: z.string().default('never'),
  autoApprove: z.boolean().default(true),
  permissionMode: z.union(['auto', 'accept-edits', 'plan', 'bypass']).default('auto'),
  extraArgs: z.array(z.string()).default([]),
})

const pricingEntrySchema = z.object({
  model: z.string().required(),
  inputPerM: z.number().default(0),
  cacheReadPerM: z.number(),
  cacheWritePerM: z.number(),
  outputPerM: z.number().default(0),
})

export const Config = z.object({
  /** Opt-in: also register 4 Agent Presets in DSH's Preset Picker (default false — model-first UX replaces preset hopping). */
  registerPresets: z.boolean().default(false),
  /** Bridge DSH's MCP Manager (`ctx.mcpManager`) & plugin tools to all CLI agents via `dsh_list_tools` / `dsh_call_tool`. */
  bridgeDshTools: z.boolean().default(true),
  /** Optional custom API-equivalent pricing overrides (USD per 1M tokens). */
  pricing: z.array(pricingEntrySchema).default([]),
  codex: runtimeEntrySchema.default({}),
  kimi: runtimeEntrySchema.default({}),
  pi: runtimeEntrySchema.default({}),
  agy: runtimeEntrySchema.default({}),
  workbuddy: runtimeEntrySchema.default({}),
  minimax: runtimeEntrySchema.default({}),
  qoder: runtimeEntrySchema.default({}),
  zcode: runtimeEntrySchema.default({}),
  claude: runtimeEntrySchema.default({}),
  doubao: runtimeEntrySchema.default({}),
  opencode: runtimeEntrySchema.default({}),
})

/** Map preset id (`cli-codex`) or provider id (`cli-codex`) to runtime key (`codex`). */
export function resolveRuntimeId(id) {
  if (typeof id !== 'string') return null
  for (const runtime of RUNTIME_IDS) {
    const meta = RUNTIME_META[runtime]
    if (id === meta.presetId || id === meta.providerId || id === runtime) {
      return runtime
    }
  }
  return null
}

/**
 * Determine whether a session/turn should be routed to one of our CLI runtimes.
 *
 * Model-first priority (v0.2):
 *   1. Selected `modelSelection.provider`:
 *      - `cli-codex` / `cli-kimi` / `cli-pi` / `cli-agy` → route directly to that CLI!
 *      - Any non-CLI native provider (`lab`, `deepseek-*`, etc.) → return `null` so DSH native agent runs!
 *   2. Only when `modelSelection.provider` is absent, fall back to Agent Preset → saved binding.
 */
export function resolveSessionRuntime(ctx, agent, modelSelection, bindingProjectionHandle) {
  if (typeof modelSelection?.provider === 'string' && modelSelection.provider.length > 0) {
    return resolveRuntimeId(modelSelection.provider)
  }

  const presets = ctx.get('agentPresets')
  const presetId = presets?.presetForSession?.(agent.session) ?? agent.session.header?.agentPreset
  const fromPreset = resolveRuntimeId(presetId)
  if (fromPreset) return fromPreset

  const binding = readSessionBinding(agent.session, bindingProjectionHandle)
  return resolveRuntimeId(binding?.activeRuntime ?? binding?.runtime)
}

/**
 * Remote RPC service (`cliAgents`) exposing live subscription quotas and enabled
 * runtime metadata to the browser UI.
 */
export class CliAgentsService extends TypertRemoteService {
  constructor(ctx, getEnabledRuntimes, getCommand, ledger, getMcpToolsInfo, permissionStore, syncRuntimes, browserManager) {
    super(ctx, 'cliAgents')
    this.getEnabledRuntimes = getEnabledRuntimes
    this.getCommand = getCommand
    this.ledger = ledger
    this.getMcpToolsInfo = getMcpToolsInfo
    this.permissionStore = permissionStore
    this.syncRuntimes = syncRuntimes
    this.browserManager = browserManager
    this.checkVersions = createUpdateChecker()
    this.quotaCache = null
    this.quotaCacheTime = 0
    this.quotaInflight = null
  }

  invalidateQuotas() {
    this.quotaCache = null
    this.quotaCacheTime = 0
    this.quotaInflight = null
  }

  async quotas(force) {
    const forceRefresh = force === true
    const now = Date.now()
    if (!forceRefresh && this.quotaCache && now - this.quotaCacheTime < 90_000) {
      return this.quotaCache
    }
    if (this.quotaInflight) return this.quotaInflight

    const request = fetchAllQuotas({
      enabledRuntimes: this.getEnabledRuntimes(),
      getCommand: this.getCommand,
    }).then((result) => {
      if (this.quotaInflight === request) {
        this.quotaCache = result
        this.quotaCacheTime = Date.now()
      }
      return result
    }).finally(() => {
      if (this.quotaInflight === request) this.quotaInflight = null
    })

    this.quotaInflight = request
    return request
  }

  status() {
    const enabled = this.getEnabledRuntimes()
    return {
      runtimes: RUNTIME_IDS.map((id) => {
        const isEnabled = enabled.includes(id)
        const pref = this.permissionStore?.getRuntimePref?.(id) ?? null
        const effectiveCmd = this.getCommand(id)
        const resolved = resolveRuntimeCommand(id, effectiveCmd)
        return {
          id,
          providerId: RUNTIME_META[id].providerId,
          name: RUNTIME_META[id].name,
          description: RUNTIME_META[id].description,
          billingType: RUNTIME_META[id].billingType ?? 'subscription',
          defaultCommand: RUNTIME_META[id].defaultCommand,
          customCommand: pref?.command ?? '',
          resolvedPath: resolved?.executable ?? '',
          enabled: isEnabled,
          installed: Boolean(resolved),
          userEnabledPref: typeof pref?.enabled === 'boolean' ? pref.enabled : null,
        }
      }),
    }
  }

  async cliPackages() {
    const prefix = await (this.npmPrefix ??= globalPrefix())
    const brews = brewCommands()
    const entries = await Promise.all(this.status().runtimes.map(async item => {
      const choices = packageChoices(item.id, prefix, item.resolvedPath, brews)
      const [info, ...alternatives] = await Promise.all(choices.map(describePackage))
      return [item.id, { ...info, alternatives }]
    }))
    return { packages: Object.fromEntries(entries), job: currentJob() }
  }

  async cliUpdates(force) {
    const { packages } = await this.cliPackages()
    return this.checkVersions(packages, force === true)
  }

  async manageCli(runtime, action, key) {
    if (!RUNTIME_IDS.includes(runtime)) throw new Error('不支持的 CLI')
    const prefix = await (this.npmPrefix ??= globalPrefix())
    const active = resolveRuntimeCommand(runtime, this.getCommand(runtime))?.executable
    const info = packageChoices(runtime, prefix, active).find(option => option.key === key)
    if (!info) throw new Error('CLI 安装状态已改变，请重新扫描后确认。')
    return startChange(runtime, action, info, () => this.rescanRuntimes())
  }

  setRuntimeConfig(runtime, enabled, command) {
    if (!this.permissionStore) return this.status()
    const parsedEnabled = typeof enabled === 'boolean' ? enabled : (enabled === null ? null : undefined)
    const parsedCommand = typeof command === 'string' ? command : (command === null ? null : undefined)
    this.permissionStore.setRuntimePref({
      runtime,
      enabled: parsedEnabled,
      command: parsedCommand,
    })
    this.syncRuntimes?.()
    this.invalidateQuotas()
    return this.status()
  }

  async rescanRuntimes() {
    await (this.npmPrefix = globalPrefix())
    this.syncRuntimes?.()
    this.invalidateQuotas()
    return this.status()
  }

  usage() {
    return this.ledger.snapshot()
  }

  resetUsage() {
    return this.ledger.reset()
  }

  async mcpTools() {
    if (typeof this.getMcpToolsInfo !== 'function') {
      return { bridgeEnabled: true, mcpServers: [], tools: [], totalTools: 0 }
    }
    return await this.getMcpToolsInfo()
  }

  permissions() {
    const snap = this.permissionStore
      ? this.permissionStore.snapshot()
      : { defaults: {}, sessions: {}, minimaxAdvisor: { default: 'follow-local', sessions: {} }, catalog: {} }
    return {
      ...snap,
      localMinimaxAdvisor: readMinimaxLocalAdvisor(),
    }
  }

  setPermission(runtime, mode, scope, sessionId, sandbox, approvalPolicy) {
    if (!this.permissionStore) {
      return this.permissions()
    }
    this.permissionStore.set({
      runtime,
      mode,
      scope: scope === 'session' ? 'session' : 'default',
      sessionId,
      sandbox,
      approvalPolicy,
    })
    return this.permissions()
  }

  setModelOption(sessionId, runtime, model, value, effort) {
    this.permissionStore.setModelOption({ sessionId, runtime, model, value, effort })
    return this.permissions()
  }

  setMinimaxAdvisor(advisor, scope, sessionId) {
    if (!this.permissionStore) {
      return this.permissions()
    }
    this.permissionStore.setMinimaxAdvisor({
      advisor,
      scope: scope === 'session' ? 'session' : 'default',
      sessionId,
    })
    return this.permissions()
  }

  // ── Built-in AI Browser RPCs ──────────────────────────────────────────────

  browserStatus() {
    if (!this.browserManager) {
      return { running: false, installed: false, tabs: [], config: {}, stateSeq: 0, frameSeq: 0, eventSeq: 0 }
    }
    return this.browserManager.status()
  }

  async browserPoll(lastFrameSeq, lastEventSeq, lastStateSeq, waitMs, includeFrame) {
    if (!this.browserManager) {
      return { status: this.browserStatus(), frame: null, events: [] }
    }
    return this.browserManager.poll({
      lastFrameSeq: Number(lastFrameSeq) || 0,
      lastEventSeq: Number(lastEventSeq) || 0,
      lastStateSeq: Number(lastStateSeq) || 0,
      waitMs: waitMs === undefined ? 1200 : Number(waitMs),
      includeFrame: includeFrame !== false,
    })
  }

  async browserAction(action, url, tabId) {
    if (!this.browserManager) throw new Error('AI 浏览器引擎未初始化。')
    return this.browserManager.handleAction({ action, url, tabId })
  }

  async browserInput(kind, x, y, button, deltaX, deltaY, text, key, tabId) {
    if (!this.browserManager) return { ok: false }
    return this.browserManager.forwardHumanInput({ kind, x, y, button, deltaX, deltaY, text, key, tabId })
  }

  async browserConfig(patch) {
    if (!this.browserManager) return this.browserStatus()
    return await this.browserManager.updateConfig(patch && typeof patch === 'object' ? patch : {})
  }

  browserResolveHuman(resolution) {
    if (!this.browserManager) return { ok: false }
    return this.browserManager.resolveHuman(resolution || 'continued')
  }

  async browserClearProfile(confirm = false) {
    if (!this.browserManager) throw new Error('AI 浏览器引擎未初始化。')
    const confirmed = confirm === true || (confirm && typeof confirm === 'object' && confirm.confirm === true)
    return this.browserManager.clearProfile(confirmed)
  }

  async browserClearSiteData(site, confirm = false) {
    if (!this.browserManager) throw new Error('AI 浏览器引擎未初始化。')
    let target = site
    let confirmed = confirm
    if (site && typeof site === 'object') {
      target = site.site ?? site.origin
      confirmed = site.confirm === true
    }
    return this.browserManager.clearSiteData({ site: target, confirm: confirmed === true })
  }
}

Object.defineProperty(CliAgentsService.prototype, '@deepseek-ai/dsh-typert-protocol/remote-methods', {
  value: Object.freeze({
    version: 1,
    methods: Object.freeze([
      'quotas', 'status', 'usage', 'resetUsage', 'mcpTools', 'permissions',
      'setPermission', 'setMinimaxAdvisor', 'setModelOption', 'setRuntimeConfig', 'rescanRuntimes', 'cliPackages', 'cliUpdates', 'manageCli',
      'browserStatus', 'browserPoll', 'browserAction', 'browserInput',
      'browserConfig', 'browserResolveHuman', 'browserClearProfile', 'browserClearSiteData',
    ].map(method =>
      Object.freeze({ method, invocation: Object.freeze({ kind: 'direct' }) }))),
  }),
})

/**
 * Virtual `LlmAdapter` registered on `ctx.llm` for each enabled CLI runtime.
 * Advertises live CLI models and reasoning efforts in DSH's native Model Picker.
 * Direct `stream()` calls are rejected because turns are driven through `agent/pre-step`.
 */
export class CliVirtualLlmAdapter extends LlmAdapter {
  constructor(runtime, getRuntimeConfig, llm) {
    super()
    this.llm = llm
    this.runtime = runtime
    this.meta = RUNTIME_META[runtime]
    this.getRuntimeConfig = getRuntimeConfig
    this.discoveredById = new Map()
    this.cache = null
    this.cacheTime = 0
    this.inflight = null
    this.codexContextCache = null
    this.codexContextCacheTime = 0
  }

  providerInfo(provider) {
    return { id: provider, name: this.meta.providerName }
  }

  inputModalities(model) {
    if (model?.inputModalities?.length) return model.inputModalities
    // The Codex app-server, Pi RPC and Claude stream-json transports all
    // accept native images. Other adapters must opt in via their own catalog.
    return ['codex', 'pi', 'claude'].includes(this.runtime) ? ['text', 'image'] : undefined
  }

  async listModels(provider) {
    if (!this.llm || !GATEWAY_RUNTIMES.has(this.runtime)) return this.listCliModels()
    // Only the CLI's own discovery is cached. DSH settings can change while the host is running.
    const [native, remote] = await Promise.all([
      this.listCliModels(), nativeModels(this.llm).catch(() => []),
    ])
    return [...native, ...remote.map(entry => virtualModel(entry, provider))]
  }

  async listCliModels() {
    const now = Date.now()
    if (this.cache && now - this.cacheTime < 60_000) {
      return this.cache
    }
    if (this.inflight) return this.inflight

    this.inflight = (async () => {
      const cfg = this.getRuntimeConfig()
      const command = cfg.command || this.meta.defaultCommand
      const models = await discoverModels(this.runtime, command, cfg.models ?? [])
      this.discoveredById.clear()
      for (const m of models) this.discoveredById.set(m.id, m)
      const list = models.map(m => ({
        provider: this.meta.providerId,
        id: m.id,
        name: m.name,
        inputModalities: this.inputModalities(m),
        ...(m.description ? { description: m.description } : {}),
      }))
      // Only cache when real models beyond `default` were discovered; never poison cache on timeout
      if (list.length > 1) {
        this.cache = list
        this.cacheTime = Date.now()
      }
      return list
    })().finally(() => {
      this.inflight = null
    })

    return this.inflight
  }

  async resolveModel(provider, model, signal) {
    const route = parseRoute(model, this.runtime)
    if (route) {
      const info = await this.llm.resolveModelInfo(route.provider, route.model, signal)
      return virtualModel(info, provider)
    }
    const found = this.discoveredById.get(model)
    const efforts = found?.efforts ?? this.meta.efforts ?? []
    const defaultEffort = found?.defaultEffort
    let contextWindow = typeof found?.contextWindow === 'number' && Number.isFinite(found.contextWindow) && found.contextWindow > 0
      ? Math.trunc(found.contextWindow)
      : undefined
    if (!contextWindow && this.runtime === 'codex' && model && model !== DEFAULT_MODEL_ID) {
      const now = Date.now()
      if (!this.codexContextCache || now - this.codexContextCacheTime > 60_000) {
        this.codexContextCache = readCodexModelContextWindows()
        this.codexContextCacheTime = now
      }
      const cachedCtx = this.codexContextCache?.[model]
      if (typeof cachedCtx === 'number' && Number.isFinite(cachedCtx) && cachedCtx > 0) {
        contextWindow = Math.trunc(cachedCtx)
      }
    }
    if (!contextWindow && this.runtime === 'agy' && typeof model === 'string' && /claude/i.test(model) && !/gemini/i.test(model)) {
      contextWindow = 200_000
    }
    if (!contextWindow) {
      contextWindow = this.meta.defaultContextWindow ?? 200_000
    }
    const info = {
      provider,
      id: model,
      name: found?.name ?? (model === DEFAULT_MODEL_ID ? `${this.meta.name} 默认模型` : model),
      context: { contextWindow },
      inputModalities: this.inputModalities(found),
      ...(efforts.length > 0 ? {
        reasoning: {
          efforts,
          ...(defaultEffort && efforts.some(e => e.id === defaultEffort) ? { defaultEffort } : {}),
        },
      } : {}),
    }
    return info
  }

  async *stream(_options) {
    throw new LlmError(
      `${this.meta.name} 仅支持通过会话对话驱动（请在会话中选用 ${this.meta.name} 预设或模型）。`,
      'UNSUPPORTED_OPTION',
    )
  }
}

export async function apply(ctx, config) {
  const getRuntimeConfig = (runtime) => config?.[runtime] ?? {}
  const getCustomPricing = () => config?.pricing ?? []

  const bindingProjectionHandle = await ctx.sessionProjections.register(bindingProjectionDefinition)
  await ctx.sessionProjections.register(createUsageProjection(getCustomPricing))

  const ledger = new UsageLedger(defaultLedgerPath(), getCustomPricing)
  const permissionStore = new PermissionStore()
  ctx.effect(() => () => { ledger.flush() })

  const getCommand = (runtime) => {
    const prefCmd = permissionStore.getRuntimePref(runtime)?.command
    if (typeof prefCmd === 'string' && prefCmd.trim()) return prefCmd.trim()
    const configured = getRuntimeConfig(runtime).command || RUNTIME_META[runtime].defaultCommand
    // These drivers spawn their command directly, including on GUI hosts with a minimal PATH.
    if (['codex', 'pi', 'kimi', 'agy'].includes(runtime)) {
      return resolveRuntimeCommand(runtime, configured)?.executable || configured
    }
    return configured
  }

  const isRuntimeEnabled = (runtime) => {
    const pref = permissionStore.getRuntimePref(runtime)
    if (typeof pref?.enabled === 'boolean') return pref.enabled
    if (getRuntimeConfig(runtime).enabled === false) return false
    return Boolean(resolveRuntimeCommand(runtime, getCommand(runtime)))
  }

  const getEnabledRuntimes = () => RUNTIME_IDS.filter(r => isRuntimeEnabled(r))

  // 1. Live hot-sync virtual LLM adapters for each enabled & locally installed CLI runtime
  const adapterByRuntime = new Map()
  const adapterHandles = new Map() // runtime -> { handle, commandKey }

  const syncRuntimeAdapters = () => {
    for (const runtime of RUNTIME_IDS) {
      const meta = RUNTIME_META[runtime]
      const cmd = getCommand(runtime)
      const target = isRuntimeEnabled(runtime) && resolveRuntimeCommand(runtime, cmd)
      const shouldMount = Boolean(target)
      const commandKey = cmd + '|' + (target?.executable ?? '')
      const existing = adapterHandles.get(runtime)

      if (shouldMount) {
        if (existing && existing.commandKey === commandKey) continue
        if (existing) {
          try { existing.handle() } catch { /* ignore */ }
          adapterHandles.delete(runtime)
          adapterByRuntime.delete(runtime)
        }
        const adapter = new CliVirtualLlmAdapter(runtime, () => ({
          ...getRuntimeConfig(runtime),
          command: getCommand(runtime),
        }), ctx.llm)
        const handle = ctx.llm.registerAdapter([meta.providerId], adapter)
        adapterHandles.set(runtime, { handle, commandKey })
        adapterByRuntime.set(runtime, adapter)
        // Non-blocking pre-warm for newly enabled runtime
        setTimeout(() => {
          void adapter.listCliModels().catch(() => {})
        }, 120).unref()
      } else if (existing) {
        try { existing.handle() } catch { /* ignore */ }
        adapterHandles.delete(runtime)
        adapterByRuntime.delete(runtime)
      }
    }
  }

  ctx.effect(() => () => {
    for (const { handle } of adapterHandles.values()) {
      try { handle() } catch { /* ignore */ }
    }
    adapterHandles.clear()
    adapterByRuntime.clear()
  })

  // 0. Register Built-in AI Browser (CDP), Remote RPC service (`cliAgents`) & Unified Host MCP control plane (`dsh-hub`)
  const getBlockedBrowserOrigins = () => {
    const origins = []
    try {
      const server = ctx.get('server') ?? ctx.get('webServer')
      if (server?.origin) origins.push(server.origin)
      const port = Number(server?.port ?? ctx.get('gateway')?.port ?? process.env.DSH_PORT ?? 0)
      if (port > 0) {
        origins.push(`http://127.0.0.1:${port}`, `http://localhost:${port}`)
      }
    } catch { /* ignore */ }
    return origins
  }
  let disposed = false
  const browserManager = new AiBrowserManager({
    getBlockedOrigins: getBlockedBrowserOrigins,
    logger: ctx.logger,
  })
  ctx.effect(() => () => { void browserManager.dispose() })
  if (browserManager.config.startOnDshStart) {
    const bootTimer = setTimeout(() => {
      if (disposed) return
      void browserManager.startFromBoot().catch((error) => {
        ctx.logger?.warn?.(`ai-browser: start-on-DSH-start failed: ${String(error?.message || error)}`)
      })
    }, 100)
    bootTimer.unref?.()
  }

  let orchestrator = null
  let toolsInjectedCtx = null
  const rpcService = new CliAgentsService(
    ctx,
    getEnabledRuntimes,
    getCommand,
    ledger,
    () => orchestrator ? orchestrator.listDshTools({ includeBuiltin: false }) : { bridgeEnabled: config?.bridgeDshTools !== false, mcpServers: [], tools: [], totalTools: 0 },
    permissionStore,
    syncRuntimeAdapters,
    browserManager,
  )
  const hubMcp = new HubMcpServer()
  ctx.effect(() => () => { hubMcp.close() })

  syncRuntimeAdapters()
  // GUI launches may not inherit npm's global bin directory on PATH.
  ctx.effect(() => () => { disposed = true })
  rpcService.npmPrefix = globalPrefix()
  void rpcService.npmPrefix.then(prefix => {
    if (prefix && !disposed) syncRuntimeAdapters()
  }).catch(() => {})

  orchestrator = createHubOrchestrator({
    ctx,
    hubMcp,
    rpcService,
    ledger,
    adapterByRuntime,
    getEnabledRuntimes,
    isRuntimeEnabled,
    getRuntimeConfig,
    getCommand,
    getCustomPricing,
    isDshToolBridgeEnabled: () => config?.bridgeDshTools !== false,
    readDshSessionPermissions,
    getToolsCtx: () => toolsInjectedCtx ?? ctx.get('tools')?.ctx ?? ctx,
  })

  // Expose orchestration tools (`hub_list_agents`, `hub_delegate`, `hub_wait`, `hub_message`)
  // as native DSH tools so DSH native models can also orchestrate live CLI subagents!
  ctx.inject(['tools'], (toolCtx) => {
    toolsInjectedCtx = toolCtx
    const makeAgentCtx = (exec) => {
      const wd = ctx.get('workingDirectory')
      const sessionCwd = (exec.agent && typeof wd?.get === 'function' ? wd.get(exec.agent.session) : undefined)
        ?? exec.agent?.session?.header?.cwd
        ?? process.cwd()
      const dshPermissions = exec.agent ? readDshSessionPermissions(ctx, exec.agent) : { preset: 'workspace-write', planActive: false }
      return {
        agent: exec.agent,
        cwd: sessionCwd,
        dshPermissions,
        signal: exec.signal,
      }
    }

    const disposeList = toolCtx.tools.register(defineTool({
      name: 'hub_list_agents',
      description: 'List all enabled CLI agents and native DSH, live models, subscription quotas, and active subagent workers.',
      parameters: {},
      output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      isConcurrencySafe: () => true,
      async execute(_args, exec) {
        return orchestrator.listAgents({ callerRuntime: 'native', parentSessionId: exec.agent?.id })
      },
    }))

    const disposeDelegate = toolCtx.tools.register(defineTool({
      name: 'hub_delegate',
      description: 'Delegate a task to an agent from hub_list_agents as a live visible DSH subagent session. Supports sync wait, async parallel fan-out, worker resume, and isolated Git worktrees.',
      parameters: {
        agent: { type: 'string', required: true, description: `Target agent: ${RUNTIME_IDS.join(' | ')} | dsh` },
        task: { type: 'string', required: true, description: 'Clear task prompt for the worker agent.' },
        name: { type: 'string', description: 'Optional readable subagent name (lowercase letters/digits/hyphens, e.g. "kimi-ui").' },
        model: { type: 'string', description: 'Exact model ID from hub_list_agents. A dsh: ID keeps the selected CLI and uses a DSH provider.' },
        reasoningEffort: { type: 'string', description: 'Optional reasoning effort (low, medium, high, max).' },
        cwd: { type: 'string', description: 'Optional working directory.' },
        workerId: { type: 'string', description: 'Optional workerId or subagent name to continue an existing worker.' },
        async: { type: 'boolean', description: 'When true, launch in parallel and return immediately; call hub_wait later.' },
        worktree: { type: 'boolean', description: 'When true, create an isolated Git worktree for parallel safe edits.' },
      },
      output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      isConcurrencySafe: () => true,
      timeoutMs: 600_000,
      async execute(args, exec) {
        const agentCtx = makeAgentCtx(exec)
        return orchestrator.delegateToAgent({
          agent: args.agent,
          task: args.task,
          name: args.name,
          model: args.model,
          reasoningEffort: args.reasoningEffort,
          cwd: args.cwd || agentCtx.cwd,
          workerId: args.workerId,
          async: args.async === true,
          worktree: args.worktree === true,
          depth: 1,
          agentCtx,
        })
      },
    }))

    const disposeWait = toolCtx.tools.register(defineTool({
      name: 'hub_wait',
      description: 'Wait for one or more async delegated subagent workers to complete and collect their outputs, deliverables, and worktree diffs.',
      parameters: {
        workerIds: { type: 'array', items: { type: 'string' }, description: 'Optional workerIds or subagent names (omit to wait for all running workers).' },
        mode: { type: 'string', enum: ['all', 'any'], description: 'Wait for "all" (default) or "any".' },
        timeoutSec: { type: 'number', description: 'Optional timeout in seconds (default 300).' },
      },
      output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      isConcurrencySafe: () => true,
      timeoutMs: 900_000,
      async execute(args, exec) {
        return orchestrator.waitWorkers({
          workerIds: args.workerIds,
          mode: args.mode,
          timeoutSec: args.timeoutSec,
          agentCtx: makeAgentCtx(exec),
        })
      },
    }))

    const disposeMessage = toolCtx.tools.register(defineTool({
      name: 'hub_message',
      description: 'Send a real-time mid-turn steer message to a running delegated subagent worker (set wait: false for non-blocking live steer), follow up on a completed worker, or interrupt it with interrupt: true.',
      parameters: {
        workerId: { type: 'string', required: true, description: 'Target workerId, childSessionId, "lead", or subagent name.' },
        message: { type: 'string', description: 'Follow-up instruction or live mid-turn steer message (omit when interrupt is true).' },
        wait: { type: 'boolean', description: 'Wait for the worker reply (default true; set false to steer live without blocking).' },
        interrupt: { type: 'boolean', description: 'Stop the running worker instead of sending a message.' },
      },
      output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      isConcurrencySafe: () => true,
      timeoutMs: 600_000,
      async execute(args, exec) {
        return orchestrator.messageWorker({
          workerId: args.workerId,
          message: args.message,
          wait: args.wait !== false,
          interrupt: args.interrupt === true,
          agentCtx: makeAgentCtx(exec),
        })
      },
    }))

    // Built-in AI Browser tools (shared to DSH native AND all 10 CLI agents via `dsh__*` bridge)
    // The caller comes from DSH, never from tool arguments.
    const browserSession = exec => exec.agent?.id || 'dsh-anonymous'
    const browserDisposers = [
      toolCtx.tools.register(defineTool({
        name: 'browser_open',
        description: 'Open or navigate the built-in AI Browser (headless/background Chromium CDP, visible live in the DSH right sidebar with virtual pointer animations). Returns a compact snapshot with interactive element refs (e.g. "e1").',
        parameters: {
          url: { type: 'string', required: true, description: 'Target HTTP(S) URL (localhost/127.0.0.1 allowed for local dev previews).' },
          newTab: { type: 'boolean', description: 'Open in a new tab instead of navigating the active tab.' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 60_000,
        async execute(args, exec) {
          return browserManager.open({ url: args.url, newTab: args.newTab === true, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_snapshot',
        description: 'Capture a token-efficient interactive snapshot of the active AI Browser page with short refs ([e1], [e2], ...) and optional text excerpt.',
        parameters: {
          includeText: { type: 'boolean', description: 'Include trimmed visible body text excerpt (default true).' },
          maxElements: { type: 'number', description: 'Max interactive elements to return (default 120).' },
          detail: { type: 'string', enum: ['compact', 'detailed'], description: 'compact (default) for token-efficient refs; detailed adds element states, headings and tables.' },
          maxTextLength: { type: 'number', description: 'Max body text characters (default 1600).' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 30_000,
        async execute(args, exec) {
          return browserManager.snapshot({
            includeText: args.includeText !== false,
            maxElements: args.maxElements,
            detail: args.detail,
            maxTextLength: args.maxTextLength,
            sessionId: browserSession(exec),
          })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_click',
        description: 'Click a snapshot ref (e.g. "e1") with Playwright actionability checks, or explicit viewport coordinates (x, y) only for canvas/map/graphics. Re-resolves the target, refuses obscured/disabled/stale/ambiguous elements, never falls back to old coordinates, and returns a fresh snapshot.',
        parameters: {
          ref: { type: 'string', description: 'Element ref from browser_snapshot (e.g. "e1").' },
          x: { type: 'number', description: 'Explicit viewport X coordinate for coordinate clicks only (cannot be combined with ref).' },
          y: { type: 'number', description: 'Explicit viewport Y coordinate for coordinate clicks only.' },
          button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default left).' },
          clickCount: { type: 'number', description: '1 for single click (default), 2 for double click.' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 30_000,
        async execute(args, exec) {
          return browserManager.click({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_type',
        description: 'Fill or append text into a snapshot ref or the currently focused editable control. Supports Chinese/Unicode/emoji, textarea, contenteditable and controlled forms; verifies the actual page value. Passwords/tokens are never returned or shown in animations; daily mode requires human takeover for sensitive fields.',
        parameters: {
          ref: { type: 'string', description: 'Optional element ref to click and focus first.' },
          text: { type: 'string', required: true, description: 'Text to type.' },
          clear: { type: 'boolean', description: 'Clear existing text first (default true).' },
          submit: { type: 'boolean', description: 'Press Enter after typing (default false).' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 30_000,
        async execute(args, exec) {
          return browserManager.type({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_press',
        description: 'Press a keyboard key or shortcut (e.g. "Enter", "Escape", "Tab", "Backspace", "Ctrl+L") in the AI Browser.',
        parameters: {
          key: { type: 'string', required: true, description: 'Key name or combo.' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 20_000,
        async execute(args, exec) {
          return browserManager.press({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_scroll',
        description: 'Scroll the active AI Browser page up, down, left, or right and return the refreshed interactive elements.',
        parameters: {
          direction: { type: 'string', enum: ['down', 'up', 'left', 'right'], description: 'Scroll direction (default down).' },
          amount: { type: 'number', description: 'Scroll distance in pixels (default 480).' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 20_000,
        async execute(args, exec) {
          return browserManager.scroll({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_screenshot',
        description: 'Capture a JPEG screenshot of the active AI Browser page for visual inspection. Set annotate: true to draw numbered @e element boxes (Set-of-Mark).',
        parameters: {
          annotate: { type: 'boolean', description: 'Overlay @e element reference boxes onto the screenshot.' },
          fullPage: { type: 'boolean', description: 'Capture beyond viewport (full page).' },
        },
        output: {
          schema: { type: 'json' },
          render: (_args, value) => {
            const parts = [{ type: 'text', text: String(value?.summary || 'Browser screenshot captured.') }]
            if (value?.image) parts.push({ type: 'image', attachment: value.image })
            return parts
          },
        },
        timeoutMs: 30_000,
        async execute(args, exec) {
          const shot = await browserManager.screenshot({
            sessionId: browserSession(exec),
            annotate: args.annotate === true,
            fullPage: args.fullPage === true,
          })
          let attachmentRef = null
          try {
            const attachments = ctx.get('attachments')
            if (attachments && typeof attachments.saveImage === 'function') {
              const saved = await attachments.saveImage({
                data: shot.buffer,
                mediaType: shot.mimeType,
                name: 'ai-browser-screenshot.jpg',
              })
              attachmentRef = {
                attachmentId: saved.attachmentId,
                mediaType: saved.mediaType,
                bytes: saved.bytes,
                width: saved.width || shot.width,
                height: saved.height || shot.height,
              }
            }
          } catch { /* attachment service optional */ }
          return {
            summary: shot.summary,
            url: shot.url,
            title: shot.title,
            width: shot.width,
            height: shot.height,
            ...(attachmentRef ? { image: attachmentRef } : {}),
            _mcpImage: { data: shot.base64, mimeType: shot.mimeType },
          }
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_tabs',
        description: 'List, create, switch, close, pin, or unpin tabs owned by the caller in the built-in AI Browser. Pinned tabs are persisted and exempt from automatic tab eviction.',
        parameters: {
          action: { type: 'string', enum: ['list', 'new', 'switch', 'close', 'pin', 'unpin'], description: 'Tab operation (default list).' },
          url: { type: 'string', description: 'Optional URL when action="new".' },
          tabId: { type: 'string', description: 'Target tabId for switch or close.' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 25_000,
        async execute(args, exec) {
          return browserManager.manageTabs({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_inspect',
        description: 'Inspect sanitized recent console/network diagnostics and optionally evaluate page JS in developer mode only. Daily mode returns page metadata and refuses JS execution entirely (enforced by the Host browser layer).',
        parameters: {
          evalJs: { type: 'string', description: 'Optional JavaScript expression to evaluate in page context.' },
          includeConsole: { type: 'boolean', description: 'Include recent console logs (default true).' },
          includeNetwork: { type: 'boolean', description: 'Include recent failed HTTP requests (default true).' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 25_000,
        async execute(args, exec) {
          return browserManager.inspect({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_wait_for_human',
        description: 'Pause and ask the user to take over inside the DSH right-sidebar AI Browser (e.g. login, QR scan, CAPTCHA, or sensitive confirmation). Resumes when the user clicks "继续".',
        parameters: {
          reason: { type: 'string', required: true, description: 'Clear instruction telling the user what to complete.' },
          timeoutSec: { type: 'number', description: 'Max wait time in seconds; 0 or omitted means wait until the user continues/cancels or the tool call is aborted.' },
          sensitive: { type: 'boolean', description: 'Treat this takeover as sensitive: omit the post-takeover page snapshot from the tool result. Inferred for login/verification/payment reasons.' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        async execute(args, exec) {
          return browserManager.waitForHuman({
            reason: args.reason,
            timeoutSec: args.timeoutSec,
            sensitive: args.sensitive,
            sessionId: browserSession(exec),
            signal: exec.signal,
          })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_wait',
        description: 'Wait for a real page condition with timeout/cancellation: element visible/hidden/attached/detached/enabled/editable/interactive, visible text, URL change/match, document load, download completion, or a fixed duration. Polls state without requiring network idle, so SPAs, WebSockets and long polling are supported.',
        parameters: {
          condition: { type: 'string', enum: ['element', 'interactive', 'visible', 'hidden', 'detached', 'enabled', 'editable', 'text', 'url', 'load', 'download', 'time'], description: 'Condition to wait for (default element).' },
          state: { type: 'string', enum: ['visible', 'hidden', 'attached', 'detached', 'enabled', 'editable'], description: 'Element state when condition="element" (default visible).' },
          ref: { type: 'string', description: 'Element ref for element/interactive waits.' },
          text: { type: 'string', description: 'Visible text to wait for when condition="text".' },
          url: { type: 'string', description: 'URL substring or * wildcard pattern for condition="url"; omit to wait for any URL change.' },
          timeoutSec: { type: 'number', description: 'Maximum wait seconds (default 15, max 900). For condition="time" this is also the duration unless durationMs is set.' },
          durationMs: { type: 'number', description: 'Fixed wait duration in milliseconds for condition="time" (max 900000).' },
          downloadId: { type: 'string', description: 'Optional download id for condition="download".' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 930_000,
        async execute(args, exec) {
          return browserManager.wait({
            ...args,
            sessionId: browserSession(exec),
            workspaceDir: makeAgentCtx(exec).cwd,
            signal: exec.signal,
          })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_hover',
        description: 'Hover over a snapshot ref (or explicit viewport coordinates) and return the refreshed page snapshot, useful for menus, tooltips and hover-revealed controls.',
        parameters: {
          ref: { type: 'string', description: 'Element ref from browser_snapshot.' },
          x: { type: 'number', description: 'Explicit viewport X coordinate.' },
          y: { type: 'number', description: 'Explicit viewport Y coordinate.' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 30_000,
        async execute(args, exec) {
          return browserManager.hover({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_select',
        description: 'Select one or more options in a native/custom combobox or listbox by value, label or zero-based index, verify the selected options and return a new snapshot.',
        parameters: {
          ref: { type: 'string', required: true, description: 'Combobox/listbox ref from browser_snapshot.' },
          value: { type: 'string', description: 'Option value to select.' },
          values: { type: 'array', items: { type: 'string' }, description: 'Multiple option values for multi-select.' },
          label: { type: 'string', description: 'Visible option label to select.' },
          index: { type: 'number', description: 'Zero-based option index.' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 30_000,
        async execute(args, exec) {
          return browserManager.select({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_check',
        description: 'Check or uncheck a checkbox/switch, or select a radio button. Omit checked to toggle a checkbox. Verifies the actual checked state through the page and returns a fresh snapshot.',
        parameters: {
          ref: { type: 'string', required: true, description: 'Checkbox/radio/switch ref.' },
          checked: { type: 'boolean', description: 'Desired state; omit to toggle a checkbox or select a radio.' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 30_000,
        async execute(args, exec) {
          return browserManager.check({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_drag',
        description: 'Drag an element to another element using Playwright pointer events (HTML5 drag-and-drop supported). Both refs are re-resolved and verified before dragging.',
        parameters: {
          fromRef: { type: 'string', required: true, description: 'Drag source ref.' },
          toRef: { type: 'string', required: true, description: 'Drop target ref.' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 40_000,
        async execute(args, exec) {
          return browserManager.drag({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_navigate',
        description: 'Navigate the current caller-owned tab: go back, go forward, reload, or open a validated HTTP(S) URL in the existing tab. Returns a refreshed snapshot and reports whether navigation occurred.',
        parameters: {
          action: { type: 'string', enum: ['goto', 'back', 'forward', 'reload'], description: 'Navigation action (default reload).' },
          url: { type: 'string', description: 'Target URL when action="goto".' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 60_000,
        async execute(args, exec) {
          return browserManager.navigate({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_dialog',
        description: 'Inspect or handle a native alert/confirm/prompt dialog opened by the page. Actions: status (default), accept (with optional promptText), dismiss. A pending dialog blocks page JavaScript until handled.',
        parameters: {
          action: { type: 'string', enum: ['status', 'accept', 'dismiss'], description: 'Dialog action (default status).' },
          promptText: { type: 'string', description: 'Text to enter when accepting a prompt dialog.' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 30_000,
        async execute(args, exec) {
          return browserManager.dialog({ ...args, sessionId: browserSession(exec) })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_upload',
        description: 'Upload one or more server-local files through a file input ref or upload button (file chooser). Paths must resolve inside the current session workspace, configured allowed roots, or the browser download directory; traversal/symlink escapes are rejected. Verifies selected filenames.',
        parameters: {
          ref: { type: 'string', required: true, description: 'File input or upload button ref.' },
          paths: { type: 'array', items: { type: 'string' }, required: true, description: 'Local file paths (absolute or relative to the session workspace).' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 60_000,
        async execute(args, exec) {
          const agentCtx = makeAgentCtx(exec)
          return browserManager.upload({
            ref: args.ref,
            paths: args.paths,
            sessionId: browserSession(exec),
            workspaceDir: agentCtx.cwd,
            signal: exec.signal,
          })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_download',
        description: 'Manage browser downloads. list shows progress/status/saved paths; wait waits for a download id or the next webpage download; cancel cancels an in-progress id; save copies a completed download to an allowed workspace/directory without overwriting by default. Files are never executed automatically.',
        parameters: {
          action: { type: 'string', enum: ['list', 'wait', 'cancel', 'save'], description: 'Download action (default list).' },
          downloadId: { type: 'string', description: 'Download id for wait/cancel/save.' },
          timeoutSec: { type: 'number', description: 'Wait timeout seconds (default 30, max 900).' },
          directory: { type: 'string', description: 'Allowed destination directory for action="save"; relative paths resolve from the session workspace.' },
          filename: { type: 'string', description: 'Optional safe filename for action="save".' },
          overwrite: { type: 'boolean', description: 'Allow overwriting an existing destination for action="save" (default false; daily mode asks for approval).' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 930_000,
        async execute(args, exec) {
          const agentCtx = makeAgentCtx(exec)
          return browserManager.download({
            ...args,
            sessionId: browserSession(exec),
            workspaceDir: agentCtx.cwd,
            signal: exec.signal,
          })
        },
      })),
      toolCtx.tools.register(defineTool({
        name: 'browser_task',
        description: 'Protect the browser from idle recycling during long-running page work. acquire creates a renewable task lease (ttlSec 30..86400), renew extends it, release frees it, list shows caller leases. Leases expire automatically and never replace explicit stop by the user.',
        parameters: {
          action: { type: 'string', enum: ['acquire', 'renew', 'release', 'list'], description: 'Task lease action (default list).' },
          leaseId: { type: 'string', description: 'Lease id for renew/release.' },
          label: { type: 'string', description: 'Short task label for acquire.' },
          ttlSec: { type: 'number', description: 'Lease lifetime seconds for acquire/renew (default 1800, max 86400).' },
        },
        output: { schema: { type: 'json' }, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
        timeoutMs: 20_000,
        async execute(args, exec) {
          return browserManager.task({ ...args, sessionId: browserSession(exec) })
        },
      })),
    ]

    const disposeBrowserApproval = toolCtx.on('tools/pre-execute', async (exec, next) => {
      if (!exec || !String(exec.name || '').startsWith('browser_')) return next()
      const reason = browserManager.approvalReason(
        exec.name,
        exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {},
        exec.agent?.id || '',
      )
      if (!reason) return next()
      return {
        kind: 'ask',
        reason: `AI 浏览器敏感操作：${reason}`,
        displayReason: {
          en: `AI Browser sensitive action: ${reason}`,
          zh: `AI 浏览器敏感操作：${reason}`,
        },
      }
    })

    toolCtx.effect(() => () => {
      if (toolsInjectedCtx === toolCtx) toolsInjectedCtx = null
      try { disposeBrowserApproval?.() } catch { /* ignore */ }
      disposeList()
      disposeDelegate()
      disposeWait()
      disposeMessage()
      for (const dispose of browserDisposers) {
        try { dispose() } catch { /* ignore */ }
      }
    })
  })

  // Non-blocking background pre-warm so Quota Pill is instant on first open
  setTimeout(() => {
    if (!disposed) void rpcService.quotas(false).catch(() => {})
  }, 600).unref()

  // 2. Optional legacy Agent Presets (off by default — unified Agent+Model Picker replaces preset hopping)
  if (config?.registerPresets === true) {
    ctx.inject(['agentPresets'], async (presetCtx) => {
      for (const runtime of getEnabledRuntimes()) {
        const meta = RUNTIME_META[runtime]
        const dispose = await presetCtx.agentPresets.register({
          id: meta.presetId,
          name: meta.name,
          description: meta.description,
          order: meta.order,
          plugins: [],
        })
        presetCtx.effect(() => dispose)
      }
    })
  }

  // 3. Auto-bind matching `cli-<runtime>/default` model when a CLI preset session starts or switches
  const syncModelForCliPreset = (agent) => {
    const presets = ctx.get('agentPresets')
    const presetId = presets?.presetForSession?.(agent.session) ?? agent.session.header?.agentPreset
    const runtime = resolveRuntimeId(presetId)
    if (!runtime) return
    const targetProvider = RUNTIME_META[runtime].providerId
    const current = agent.model?.current?.()
    if (current?.provider === targetProvider) return
    try {
      agent.model.select({ provider: targetProvider, model: DEFAULT_MODEL_ID })
    } catch (error) {
      ctx.logger?.warn?.(`cli-agents: auto-select model failed for ${runtime}: ${String(error)}`)
    }
  }

  const handleCliPreStep = async ({ agent, messages, turn, signal, modelSelection }, next) => {
    const runtime = resolveSessionRuntime(ctx, agent, modelSelection, bindingProjectionHandle)
    if (!runtime) return next()

    if (agent.session?.archived === true) {
      return { kind: 'reject' }
    }

    const rtCfg = getRuntimeConfig(runtime)
    if (!isRuntimeEnabled(runtime)) {
      throw new LlmError(`${RUNTIME_META[runtime].name} 当前未启用（可在「插件 → dsh-agents-hub → 设置」中开启）。`, 'UNSUPPORTED_OPTION')
    }

    const command = getCommand(runtime)

    await executeCliTurnOnAgent({
      ctx,
      agent,
      turn,
      claimedMessages: messages,
      runtime,
      command,
      modelSelection,
      runtimeConfig: rtCfg,
      fastTier: adapterByRuntime.get(runtime)?.discoveredById.get(modelSelection?.model)?.fastTier,
      bindingProjectionHandle,
      hubMcp,
      orchestrator,
      permissionStore,
      rpcService,
      bridgeDshTools: config?.bridgeDshTools !== false,
      signal,
    })

    // If user queued another message while the CLI turn was running, wake the driver
    // right after ReactLoopAgent closes this turn cleanly.
    if (agent.inbox?.nextTurn?.length > 0 || agent.inbox?.nextStep?.length > 0) {
      setImmediate(() => {
        try { agent.wake?.() } catch { /* agent may have disposed */ }
      })
    }

    // Returning empty messages on phase.step === 0 signals ReactLoopAgent to close
    // the turn with `completed` without invoking `ctx.llm`.
    return { kind: 'enter', messages: [] }
  }

  // 4. Maintain a single global outermost `agent/pre-step` interceptor.
  //    Why global + re-prepend instead of a per-agent Map keyed by `agent.id`?
  //    - Re-prepending after `agent/created` / `agent-preset/selected` keeps us
  //      strictly outermost before preset child hooks like `time-context` and
  //      `compaction-basic`, preventing them from running on CLI-routed turns.
  //    - A single global listener avoids the same-id replacement race where an
  //      old agent's `agent/disposed` deletes the new agent's interceptor!
  let disposeGlobalPreStep = null
  const ensureOutermostPreStep = () => {
    if (disposed || ctx.fiber?.isLive === false) return
    if (disposeGlobalPreStep) {
      try { disposeGlobalPreStep() } catch { /* ignore */ }
      disposeGlobalPreStep = null
    }
    try {
      disposeGlobalPreStep = ctx.on('agent/pre-step', (ev, next) => handleCliPreStep(ev, next), {
        prepend: true,
        global: true,
      })
    } catch (err) {
      // Cordis 4.3+ (DSH 0.4.1-alpha.1+) throws FiberError('NOT_LIVE' / 'DISPOSED')
      // if a queued callback races with plugin unloading.
      if (err?.code === 'NOT_LIVE' || err?.code === 'DISPOSED') return
      throw err
    }
  }

  ctx.effect(() => () => {
    if (disposeGlobalPreStep) {
      try { disposeGlobalPreStep() } catch { /* ignore */ }
      disposeGlobalPreStep = null
    }
  })

  ensureOutermostPreStep()

  ctx.on('agent/created', ({ agent }) => {
    syncModelForCliPreset(agent)
    ensureOutermostPreStep()
  }, { global: true })

  ctx.on('session/event', (session, event) => {
    if (event.type === 'assistant/message') {
      ledger.recordSessionEvent(session.id, event)
      return
    }
    if (event.type === CREDITS_RECORD_TYPE || event.type === 'plugin/record') {
      ledger.recordCreditsEvent(session.id, event)
      return
    }
    if (event.type !== 'agent-preset/selected') return
    const agent = ctx.agents.get(session.id)
    if (agent) {
      syncModelForCliPreset(agent)
      // Re-prepend after the newly selected preset finishes mounting its child plugins
      ensureOutermostPreStep()
      setImmediate(() => {
        if (!disposed) ensureOutermostPreStep()
      })
    }
  })
}
