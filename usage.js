/**
 * Token usage accounting, API-equivalent USD cost estimation, DSH Session
 * projection (`cliAgentsUsage`), and persistent cross-session usage ledger.
 *
 * All costs are estimates based on reference public API list prices (USD / 1M
 * tokens) so subscription users can see both raw token consumption and
 * equivalent API value consumed per Agent, per model, and per session.
 *
 * @module dsh-plugin-cli-agents/usage
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseRoute } from './model-routes.js'

export const USAGE_PROJECTION_KEY = 'cliAgentsUsage'
export const CREDITS_RECORD_TYPE = 'plugin:cli-agents/credits'

/**
 * Reference public API pricing table (USD per 1M tokens).
 * Ordered from most specific pattern to broadest family pattern.
 * Users can override or extend via plugin config `pricing`.
 */
export const DEFAULT_PRICING_RULES = Object.freeze([
  // OpenAI / Codex flagship & reasoning models
  { match: /^gpt-6(\.\d+)?[- ]?astra/i, inputPerM: 2.5, cacheReadPerM: 0.25, cacheWritePerM: 2.5, outputPerM: 10.0 },
  { match: /^gpt-6(\.\d+)?[- ]?terra/i, inputPerM: 2.0, cacheReadPerM: 0.2, cacheWritePerM: 2.0, outputPerM: 8.0 },
  { match: /^gpt-6(\.\d+)?[- ]?sol/i, inputPerM: 0.5, cacheReadPerM: 0.05, cacheWritePerM: 0.5, outputPerM: 2.0 },
  { match: /^gpt-5(\.\d+)?[- ]?(astra|codex|pro)/i, inputPerM: 2.0, cacheReadPerM: 0.2, cacheWritePerM: 2.0, outputPerM: 8.0 },
  { match: /^gpt-5(\.\d+)?[- ]?(luna|mini|spark|nano|sol)/i, inputPerM: 0.4, cacheReadPerM: 0.04, cacheWritePerM: 0.4, outputPerM: 1.6 },
  { match: /^gpt-5/i, inputPerM: 1.5, cacheReadPerM: 0.15, cacheWritePerM: 1.5, outputPerM: 6.0 },
  { match: /^o[34](-mini)?/i, inputPerM: 2.0, cacheReadPerM: 0.5, cacheWritePerM: 2.0, outputPerM: 8.0 },

  // Anthropic Claude (via Antigravity / Pi / API)
  { match: /claude[- ]?opus/i, inputPerM: 5.0, cacheReadPerM: 0.5, cacheWritePerM: 6.25, outputPerM: 25.0 },
  { match: /claude[- ]?sonnet/i, inputPerM: 3.0, cacheReadPerM: 0.3, cacheWritePerM: 3.75, outputPerM: 15.0 },
  { match: /claude[- ]?haiku[- ]?4[.-]5/i, inputPerM: 1.0, cacheReadPerM: 0.1, cacheWritePerM: 1.25, outputPerM: 5.0 },
  { match: /claude[- ]?haiku/i, inputPerM: 0.8, cacheReadPerM: 0.08, cacheWritePerM: 1.0, outputPerM: 4.0 },

  // Google Gemini / Antigravity
  { match: /gemini[- ]?(4[- ]?neon|pro[- ]?orchestrator|2\.5[- ]?pro|3[- ]?pro)/i, inputPerM: 1.25, cacheReadPerM: 0.125, cacheWritePerM: 1.25, outputPerM: 10.0 },
  { match: /gemini[- ]?(4[- ]?carbon|helium|4[- ]?hydrogen|2\.5[- ]?flash|3[- ]?flash)/i, inputPerM: 0.3, cacheReadPerM: 0.03, cacheWritePerM: 0.3, outputPerM: 2.5 },

  // Moonshot / Kimi Code
  { match: /(?:^|\/|person-)(kimi-for-coding|k3(\.\d+)?|k2(\.\d+)?|kimi-k[23])/i, inputPerM: 0.6, cacheReadPerM: 0.15, cacheWritePerM: 0.6, outputPerM: 2.5 },

  // DeepSeek (aligned 1:1 with official dsh-plugin-billing-card/billing-core.js USD off-peak list price)
  { match: /(?:^|\/|person-)deepseek[-._ ]?v4[-._ ]?pro/i, inputPerM: 0.66, cacheReadPerM: 0.022, cacheWritePerM: 0, outputPerM: 1.98 },
  { match: /(?:^|\/|person-)deepseek/i, inputPerM: 0.15, cacheReadPerM: 0.003, cacheWritePerM: 0, outputPerM: 0.6 },

  // Qwen
  { match: /(?:^|\/|person-)qwen4[- ]?max/i, inputPerM: 0.8, cacheReadPerM: 0.08, cacheWritePerM: 0.8, outputPerM: 3.2 },
  { match: /(?:^|\/|person-)qwen/i, inputPerM: 0.35, cacheReadPerM: 0.035, cacheWritePerM: 0.35, outputPerM: 1.4 },

  // MiniMax (M4 / M3 / M2.7)
  { match: /(?:^|\/|person-)(minimax[- ]?m4|m4\b)/i, inputPerM: 0.5, cacheReadPerM: 0.05, cacheWritePerM: 0.5, outputPerM: 2.0 },
  { match: /(?:^|\/|person-)(minimax[- ]?m3|minimax[- ]?m2)/i, inputPerM: 0.25, cacheReadPerM: 0.03, cacheWritePerM: 0.25, outputPerM: 1.0 },

  // Zhipu GLM / ZCode
  { match: /(?:^|\/|person-)glm[- ]?5(\.\d+)?[- ]?flash/i, inputPerM: 0.15, cacheReadPerM: 0.02, cacheWritePerM: 0.15, outputPerM: 0.6 },
  { match: /(?:^|\/|person-)glm[- ]?5/i, inputPerM: 0.8, cacheReadPerM: 0.1, cacheWritePerM: 0.8, outputPerM: 3.2 },
  { match: /(?:^|\/|person-)glm[- ]?4/i, inputPerM: 0.3, cacheReadPerM: 0.04, cacheWritePerM: 0.3, outputPerM: 1.2 },

  // Doubao Seed models (opaque numeric aliases like "9" stay intentionally unpriced)
  { match: /(?:^|\/)seed[-._ ]?lite/i, inputPerM: 0.05, cacheReadPerM: 0.01, cacheWritePerM: 0, outputPerM: 0.2 },
  { match: /(?:^|\/)(?:seed[-._ ]?2|doubao[-._ ]?2)/i, inputPerM: 0.3, cacheReadPerM: 0.06, cacheWritePerM: 0, outputPerM: 1.2 },

  // Tencent Hunyuan / WorkBuddy
  { match: /(?:^|\/)(?:hy4free|hy4\.1-flash)(?!-paid)/i, inputPerM: 0, cacheReadPerM: 0, cacheWritePerM: 0, outputPerM: 0 },
  { match: /(?:^|\/)hy4\.1-flash-paid/i, inputPerM: 0.05, cacheReadPerM: 0.005, cacheWritePerM: 0, outputPerM: 0.2 },
  { match: /(?:^|\/)hy4/i, inputPerM: 0.6, cacheReadPerM: 0.06, cacheWritePerM: 0.6, outputPerM: 2.4 },
  { match: /(?:^|\/)hy3/i, inputPerM: 0.2, cacheReadPerM: 0.02, cacheWritePerM: 0.2, outputPerM: 0.8 },
])

/** Provider fallback pricing when CLI uses `"default"` model alias. */
const PROVIDER_DEFAULT_PRICING = Object.freeze({
  'cli-codex': { inputPerM: 2.5, cacheReadPerM: 0.25, cacheWritePerM: 2.5, outputPerM: 10.0 },
  'cli-agy': { inputPerM: 1.25, cacheReadPerM: 0.125, cacheWritePerM: 1.25, outputPerM: 10.0 },
  'cli-kimi': { inputPerM: 0.6, cacheReadPerM: 0.15, cacheWritePerM: 0.6, outputPerM: 2.5 },
  'cli-workbuddy': { inputPerM: 0.4, cacheReadPerM: 0.04, cacheWritePerM: 0.4, outputPerM: 1.6 },
  'cli-minimax': { inputPerM: 0.5, cacheReadPerM: 0.05, cacheWritePerM: 0.5, outputPerM: 2.0 },
  'cli-qoder': { inputPerM: 0.8, cacheReadPerM: 0.08, cacheWritePerM: 0.8, outputPerM: 3.2 },
  'cli-zcode': { inputPerM: 0.8, cacheReadPerM: 0.1, cacheWritePerM: 0.8, outputPerM: 3.2 },
  'cli-claude': { inputPerM: 3.0, cacheReadPerM: 0.3, cacheWritePerM: 3.75, outputPerM: 15.0 },
  'cli-opencode': { inputPerM: 1.0, cacheReadPerM: 0.1, cacheWritePerM: 1.0, outputPerM: 4.0 },
})

const PROVIDER_TO_AGENT = Object.freeze({
  'cli-codex': 'codex',
  'cli-kimi': 'kimi',
  'cli-pi': 'pi',
  'cli-agy': 'agy',
  'cli-workbuddy': 'workbuddy',
  'cli-minimax': 'minimax',
  'cli-qoder': 'qoder',
  'cli-zcode': 'zcode',
  'cli-claude': 'claude',
  'cli-opencode': 'opencode',
  'cli-doubao': 'doubao',
})

export function agentKeyFromProvider(provider) {
  if (typeof provider !== 'string') return 'native'
  return PROVIDER_TO_AGENT[provider] ?? 'native'
}

/**
 * Resolve API-equivalent USD pricing per 1M tokens for `(provider, model)`.
 * Returns `null` when model is unpriced (e.g. unknown custom local model).
 *
 * @param {string | undefined} provider
 * @param {string | undefined} model
 * @param {readonly any[]} [customPricing]
 */
export function resolveModelPricing(provider, model, customPricing = []) {
  let m = typeof model === 'string' ? model.trim() : ''
  let p = typeof provider === 'string' ? provider.trim() : ''
  if (p.startsWith('cli-') && m.startsWith('dsh:')) {
    try {
      const route = parseRoute(m, agentKeyFromProvider(p))
      m = route.model
      p = route.provider
    } catch { return null }
  }

  // 1. User-configured overrides first (exact model or `provider/model`)
  if (Array.isArray(customPricing)) {
    for (const rule of customPricing) {
      if (!rule || typeof rule !== 'object' || typeof rule.model !== 'string') continue
      const key = rule.model.trim()
      if (!key) continue
      if (key === m || key === `${p}/${m}`) {
        return {
          inputPerM: Math.max(0, Number(rule.inputPerM) || 0),
          cacheReadPerM: Math.max(0, Number(rule.cacheReadPerM ?? rule.inputPerM) || 0),
          cacheWritePerM: Math.max(0, Number(rule.cacheWritePerM ?? rule.inputPerM) || 0),
          outputPerM: Math.max(0, Number(rule.outputPerM) || 0),
        }
      }
    }
  }

  // 2. Built-in model regex rules
  if (m && m !== 'default') {
    for (const rule of DEFAULT_PRICING_RULES) {
      if (rule.match.test(m)) {
        return {
          inputPerM: rule.inputPerM,
          cacheReadPerM: rule.cacheReadPerM,
          cacheWritePerM: rule.cacheWritePerM,
          outputPerM: rule.outputPerM,
        }
      }
    }
  }

  // 3. Provider fallback when model is `default`
  if (m === 'default' && PROVIDER_DEFAULT_PRICING[p]) {
    return PROVIDER_DEFAULT_PRICING[p]
  }

  return null
}

function posInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : 0
}

/**
 * Estimate API-equivalent USD cost for a token usage object.
 * @param {{ inputTokens?: number, cacheReadTokens?: number, cacheWriteTokens?: number, outputTokens?: number }} usage
 * @param {{ inputPerM: number, cacheReadPerM: number, cacheWritePerM: number, outputPerM: number } | null} pricing
 * @returns {{ usd: number, priced: boolean }}
 */
export function estimateUsageUsd(usage, pricing) {
  if (!pricing) return { usd: 0, priced: false }
  const input = posInt(usage?.inputTokens)
  const cacheRead = posInt(usage?.cacheReadTokens)
  const cacheWrite = posInt(usage?.cacheWriteTokens)
  const output = posInt(usage?.outputTokens)
  const usd = (
    input * pricing.inputPerM
    + cacheRead * pricing.cacheReadPerM
    + cacheWrite * pricing.cacheWritePerM
    + output * pricing.outputPerM
  ) / 1_000_000
  return { usd: Number(usd.toFixed(6)), priced: true }
}

function emptyBucket() {
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estimatedUsd: 0,
    creditsUsed: 0,
    requests: 0,
  }
}

function posFloat(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Number(value.toFixed(4))
    : 0
}

function addIntoBucket(bucket, delta) {
  const input = posInt(delta.inputTokens)
  const cacheRead = posInt(delta.cacheReadTokens)
  const cacheWrite = posInt(delta.cacheWriteTokens)
  const output = posInt(delta.outputTokens)
  const total = input + cacheRead + cacheWrite + output
  const credits = posFloat(delta.creditsUsed)
  return {
    ...bucket,
    inputTokens: bucket.inputTokens + input,
    cacheReadTokens: bucket.cacheReadTokens + cacheRead,
    cacheWriteTokens: bucket.cacheWriteTokens + cacheWrite,
    outputTokens: bucket.outputTokens + output,
    totalTokens: bucket.totalTokens + total,
    estimatedUsd: Number((bucket.estimatedUsd + (Number(delta.estimatedUsd) || 0)).toFixed(6)),
    creditsUsed: Number(((bucket.creditsUsed || 0) + credits).toFixed(4)),
    requests: bucket.requests + 1,
  }
}

function addCreditsOnly(bucket, creditsUsed) {
  const credits = posFloat(creditsUsed)
  if (credits <= 0) return bucket
  return {
    ...bucket,
    creditsUsed: Number(((bucket.creditsUsed || 0) + credits).toFixed(4)),
  }
}

export function extractCreditsRecordFromEvent(event) {
  if (!event || typeof event !== 'object') return null
  let data = null
  if (event.type === CREDITS_RECORD_TYPE) {
    data = event.data && typeof event.data === 'object' ? event.data : null
  } else if (event.type === 'plugin/record') {
    const envelope = event.data && typeof event.data === 'object' ? event.data : event
    const rec = envelope.record && typeof envelope.record === 'object' ? envelope.record : envelope
    if (!rec || rec.type !== CREDITS_RECORD_TYPE) return null
    data = rec.data && typeof rec.data === 'object' ? rec.data : null
  } else {
    return null
  }
  if (!data) return null
  const creditsUsed = posFloat(Number(data.creditsUsed))
  if (creditsUsed <= 0) return null
  const provider = typeof data.provider === 'string' && data.provider ? data.provider : 'unknown'
  const model = typeof data.model === 'string' && data.model ? data.model : 'default'
  const agent = typeof data.runtime === 'string' && data.runtime ? data.runtime : agentKeyFromProvider(provider)
  return {
    provider,
    model,
    agent,
    creditsUsed,
    seq: typeof event.seq === 'number' ? event.seq : null,
    time: typeof event.time === 'number' ? event.time : Date.now(),
  }
}

/**
 * Extract normalized usage + route metadata from a DSH `assistant/message` event.
 * Supports both raw session events (`event.type === 'assistant/message'`) and
 * wrapped envelopes (`event.data`).
 */
export function extractAssistantUsageFromEvent(event) {
  if (!event || typeof event !== 'object') return null
  if (event.type !== 'assistant/message') return null
  const payload = event.data && typeof event.data === 'object' ? event.data : event
  const usage = payload.usage
  if (!usage || typeof usage !== 'object') return null

  const inputTokens = posInt(usage.inputTokens)
  const cacheReadTokens = posInt(usage.cacheReadTokens)
  const cacheWriteTokens = posInt(usage.cacheWriteTokens)
  const outputTokens = posInt(usage.outputTokens)
  const totalTokens = inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens
  if (totalTokens <= 0) return null

  const source = payload.message?.source
  const provider = typeof source?.provider === 'string' && source.provider ? source.provider : 'unknown'
  const model = typeof source?.model === 'string' && source.model ? source.model : 'unknown'
  const agent = agentKeyFromProvider(provider)

  return {
    provider,
    model,
    agent,
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    totalTokens,
    seq: typeof event.seq === 'number' ? event.seq : null,
    time: typeof event.time === 'number' ? event.time : Date.now(),
  }
}

// ---------------------------------------------------------------------------
// DSH Session Projection: `cliAgentsUsage` (per-session live cost card)
// ---------------------------------------------------------------------------

function isValidUsageObj(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v))
}

const usageStateSchema = {
  parse(v) {
    const r = this.safeParse(v)
    if (!r.success) throw r.error
    return r.data
  },
  safeParse(v) {
    if (isValidUsageObj(v) && isValidUsageObj(v.totals) && isValidUsageObj(v.byAgent) && isValidUsageObj(v.byRoute)) {
      return { success: true, data: v }
    }
    return { success: false, error: new Error('invalid cliAgentsUsage state') }
  },
}

const usageViewSchema = {
  parse(v) {
    const r = this.safeParse(v)
    if (!r.success) throw r.error
    return r.data
  },
  safeParse(v) {
    if (isValidUsageObj(v) && v.version === 1 && isValidUsageObj(v.totals) && Array.isArray(v.agents) && Array.isArray(v.routes)) {
      return { success: true, data: v }
    }
    return { success: false, error: new Error('invalid cliAgentsUsage view') }
  },
}

/**
 * Create the per-session `cliAgentsUsage` projection definition.
 * Folds every committed `assistant/message` event cleanly and exposes a
 * client-visible wire view for the in-session cost card.
 *
 * @param {() => readonly any[]} [getCustomPricing]
 */
export function createUsageProjection(getCustomPricing = () => []) {
  let cachedState
  let cachedView
  const view = (state) => {
    if (state === cachedState) return cachedView
    const agents = Object.entries(state.byAgent)
      .map(([agent, b]) => ({ agent, ...b }))
      .sort((a, b) => b.estimatedUsd - a.estimatedUsd || b.totalTokens - a.totalTokens)
    const routes = Object.entries(state.byRoute)
      .map(([key, b]) => ({ key, ...b }))
      .sort((a, b) => b.estimatedUsd - a.estimatedUsd || b.totalTokens - a.totalTokens)
    cachedView = {
      version: 1,
      totals: { ...state.totals },
      agents,
      routes,
    }
    cachedState = state
    return cachedView
  }

  return {
    key: USAGE_PROJECTION_KEY,
    stateVersion: 1,
    stateSchema: usageStateSchema,
    init: () => ({
      totals: emptyBucket(),
      byAgent: {},
      byRoute: {},
    }),
    apply: (state, event) => {
      const creditRec = extractCreditsRecordFromEvent(event)
      if (creditRec) {
        const totals = addCreditsOnly(state.totals, creditRec.creditsUsed)
        const prevAgent = state.byAgent[creditRec.agent] ?? emptyBucket()
        const nextAgent = addCreditsOnly(prevAgent, creditRec.creditsUsed)
        const routeKey = `${creditRec.provider}/${creditRec.model}`
        const prevRoute = state.byRoute[routeKey] ?? {
          ...emptyBucket(),
          provider: creditRec.provider,
          model: creditRec.model,
          agent: creditRec.agent,
          priced: false,
        }
        const nextRoute = addCreditsOnly(prevRoute, creditRec.creditsUsed)
        return {
          totals,
          byAgent: { ...state.byAgent, [creditRec.agent]: nextAgent },
          byRoute: { ...state.byRoute, [routeKey]: nextRoute },
        }
      }

      const rec = extractAssistantUsageFromEvent(event)
      if (!rec) return state
      const pricing = resolveModelPricing(rec.provider, rec.model, getCustomPricing())
      const { usd, priced } = estimateUsageUsd(rec, pricing)
      const delta = { ...rec, estimatedUsd: usd }

      const totals = addIntoBucket(state.totals, delta)
      const prevAgent = state.byAgent[rec.agent] ?? emptyBucket()
      const nextAgent = {
        ...addIntoBucket(prevAgent, delta),
        priced: (prevAgent.priced === true) || priced,
      }

      const routeKey = `${rec.provider}/${rec.model}`
      const prevRoute = state.byRoute[routeKey] ?? {
        ...emptyBucket(),
        provider: rec.provider,
        model: rec.model,
        agent: rec.agent,
        priced,
      }
      const nextRoute = {
        ...addIntoBucket(prevRoute, delta),
        provider: rec.provider,
        model: rec.model,
        agent: rec.agent,
        priced: prevRoute.priced || priced,
      }

      return {
        totals,
        byAgent: { ...state.byAgent, [rec.agent]: nextAgent },
        byRoute: { ...state.byRoute, [routeKey]: nextRoute },
      }
    },
    wire: { viewSchema: usageViewSchema, view },
  }
}

// ---------------------------------------------------------------------------
// Persistent Cross-Session Usage Ledger (`~/.dsh/cli-agents-usage.json`)
// ---------------------------------------------------------------------------

function localDateKey(ts = Date.now()) {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function defaultLedgerPath() {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(dshHome, 'cli-agents-usage.json')
}

export class UsageLedger {
  constructor(filePath = defaultLedgerPath(), getCustomPricing = () => []) {
    this.filePath = filePath
    this.getCustomPricing = getCustomPricing
    this.seen = new Set()
    this.saveTimer = null
    this.pending = []
    this.resetPending = false
    this.data = this._load()
  }

  _emptyData() {
    return {
      version: 1,
      updatedAt: Date.now(),
      totals: emptyBucket(),
      byAgent: {},
      byRoute: {},
      daily: {},
    }
  }

  _load(strict = false) {
    try {
      if (!existsSync(this.filePath)) return this._emptyData()
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'))
      if (parsed && typeof parsed === 'object' && parsed.version === 1 && parsed.totals) {
        return {
          version: 1,
          updatedAt: parsed.updatedAt || Date.now(),
          totals: { ...emptyBucket(), ...parsed.totals },
          byAgent: parsed.byAgent && typeof parsed.byAgent === 'object' ? parsed.byAgent : {},
          byRoute: parsed.byRoute && typeof parsed.byRoute === 'object' ? parsed.byRoute : {},
          daily: parsed.daily && typeof parsed.daily === 'object' ? parsed.daily : {},
        }
      }
    } catch (err) {
      if (strict && err.code !== 'ENOENT') throw err
    }
    return this._emptyData()
  }

  _scheduleSave() {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      this.flush()
    }, 400)
    this.saveTimer.unref?.()
  }

  flush() {
    clearTimeout(this.saveTimer)
    this.saveTimer = null
    if (!this.resetPending && !this.pending.length) return
    // DSH instances sharing a home can have stale snapshots. Lock only the
    // read/merge/rename, and retry later on contention without blocking DSH.
    const lock = `${this.filePath}.lock`
    let locked = false
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      try {
        mkdirSync(lock)
      } catch (err) {
        if (err.code !== 'EEXIST') throw err
        if (Date.now() - statSync(lock).mtimeMs > 60_000) rmdirSync(lock)
        this._scheduleSave()
        return
      }
      locked = true
      const next = this.resetPending ? this._emptyData() : this._load(true)
      for (const delta of this.pending) this._apply(next, delta)
      const tmp = `${this.filePath}.tmp`
      writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8')
      renameSync(tmp, this.filePath)
      this.data = next
      this.pending.length = 0
      this.resetPending = false
    } catch (err) {
      if (['EBUSY', 'EPERM', 'ENOENT'].includes(err.code)) this._scheduleSave()
    } finally {
      if (locked) {
        try { rmdirSync(lock) } catch { /* stale lock is reclaimed on retry */ }
      }
    }
  }

  /**
   * Record one committed `assistant/message` event into the persistent ledger.
   * Deduplicates within process lifetime by `sessionId:seq`.
   */
  recordSessionEvent(sessionId, event) {
    const rec = extractAssistantUsageFromEvent(event)
    if (!rec) return false
    if (sessionId && rec.seq !== null) {
      const dedupeKey = `${sessionId}:${rec.seq}`
      if (this.seen.has(dedupeKey)) return false
      this.seen.add(dedupeKey)
      if (this.seen.size > 4000) {
        const first = this.seen.values().next().value
        if (first) this.seen.delete(first)
      }
    }

    const pricing = resolveModelPricing(rec.provider, rec.model, this.getCustomPricing())
    const { usd, priced } = estimateUsageUsd(rec, pricing)
    return this._record({ ...rec, estimatedUsd: usd, priced })
  }

  /**
   * Record real-time credit consumption (e.g. MiniMax / WorkBuddy / Qoder / ZCode)
   * from a committed `plugin:cli-agents/credits` session event.
   */
  recordCreditsEvent(sessionId, event) {
    const rec = extractCreditsRecordFromEvent(event)
    if (!rec) return false
    if (sessionId && rec.seq !== null) {
      const dedupeKey = `credits:${sessionId}:${rec.seq}`
      if (this.seen.has(dedupeKey)) return false
      this.seen.add(dedupeKey)
      if (this.seen.size > 4000) this.seen.delete(this.seen.values().next().value)
    }
    return this._record({ ...rec, creditsOnly: true })
  }

  _record(delta) {
    this.pending.push(delta)
    this._apply(this.data, delta)
    this._scheduleSave()
    return true
  }

  _apply(data, delta) {
    const { time, agent, provider, model } = delta
    const add = (bucket = emptyBucket()) => delta.creditsOnly
      ? addCreditsOnly(bucket, delta.creditsUsed) : addIntoBucket(bucket, delta)
    data.updatedAt = Math.max(data.updatedAt, time)
    const totals = add(data.totals)
    data.totals = delta.creditsOnly ? totals : { ...totals, priced: Boolean(totals.priced || delta.priced) }
    const byAgent = add(data.byAgent[agent])
    byAgent.lastUsedAt = Math.max(byAgent.lastUsedAt || 0, time)
    data.byAgent[agent] = delta.creditsOnly ? byAgent : { ...byAgent, priced: Boolean(byAgent.priced || delta.priced) }
    const key = `${provider}/${model}`
    const route = add(data.byRoute[key])
    data.byRoute[key] = {
      ...route, provider, model, agent, priced: Boolean(route.priced || delta.priced),
      lastUsedAt: Math.max(route.lastUsedAt || 0, time),
    }
    const day = localDateKey(time)
    const daily = add(data.daily[day])
    data.daily[day] = delta.creditsOnly ? daily : { ...daily, priced: Boolean(daily.priced || delta.priced) }
    const days = Object.keys(data.daily).sort()
    while (days.length > 60) delete data.daily[days.shift()]
  }

  snapshot() {
    const todayKey = localDateKey(Date.now())
    const today = this.data.daily[todayKey] ?? emptyBucket()
    const agents = Object.entries(this.data.byAgent)
      .map(([agent, b]) => ({ agent, ...b }))
      .sort((a, b) => b.estimatedUsd - a.estimatedUsd || b.totalTokens - a.totalTokens)
    const routes = Object.entries(this.data.byRoute)
      .map(([key, b]) => ({ key, ...b }))
      .sort((a, b) => b.estimatedUsd - a.estimatedUsd || b.totalTokens - a.totalTokens)
    return {
      version: 1,
      updatedAt: this.data.updatedAt,
      todayKey,
      today: { ...today },
      totals: { ...this.data.totals },
      agents,
      routes,
    }
  }

  reset() {
    this.seen.clear()
    this.pending.length = 0
    this.resetPending = true
    this.data = this._emptyData()
    this.flush()
    return this.snapshot()
  }
}
