/**
 * Live subscription quota & rate-limit discovery for local CLI agents
 * (`codex`, `agy`, `kimi`, `pi`).
 *
 * Security: credentials/OAuth tokens are only read in-process for authorized
 * quota requests and are NEVER logged, returned, or serialized over RPC.
 *
 * @module dsh-plugin-cli-agents/quota
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { killProcessTree, resolveSpawnTarget, runQuickCommand } from './exec.js'
import { RUNTIME_META, resolveRuntimeCommand } from './drivers.js'

/**
 * Clamp a number into [0, 100] rounded to 1 decimal (or integer when whole).
 * @param {number} value
 * @returns {number}
 */
function clampPercent(value) {
  if (!Number.isFinite(value)) return 0
  const clamped = Math.max(0, Math.min(100, value))
  return Math.round(clamped)
}

/**
 * Normalize unix seconds, unix ms, or ISO string to an ISO-8601 timestamp or null.
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeResetTime(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw < 1e12 ? raw * 1000 : raw
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return null
    if (/^\d+$/.test(trimmed)) {
      return normalizeResetTime(Number(trimmed))
    }
    const d = new Date(trimmed)
    return Number.isNaN(d.getTime()) ? null : d.toISOString()
  }
  return null
}

/**
 * Format a window duration in minutes into a concise Chinese/universal label.
 * @param {number | null | undefined} mins
 * @param {string} fallback
 */
function formatWindowLabel(mins, fallback) {
  if (typeof mins !== 'number' || !Number.isFinite(mins) || mins <= 0) return fallback
  if (mins >= 10000 && mins <= 10200) return '周额度'
  if (mins >= 1400 && mins <= 1500) return '日额度'
  if (mins % 60 === 0) return `${mins / 60}小时窗口`
  return `${mins}分钟窗口`
}

/**
 * Parse `codex app-server` `account/rateLimits/read` result into a normalized quota card.
 * @param {any} payload
 * @param {number} [now]
 */
export function parseCodexRateLimits(payload, now = Date.now()) {
  const meta = RUNTIME_META.codex
  const base = {
    runtime: 'codex',
    providerId: meta.providerId,
    name: meta.name,
    status: 'unavailable',
    plan: null,
    windows: [],
    credits: null,
    note: null,
    updatedAt: now,
  }
  if (!payload || typeof payload !== 'object') return base

  const primaryBucket = payload.rateLimits && typeof payload.rateLimits === 'object'
    ? payload.rateLimits
    : null
  const byId = payload.rateLimitsByLimitId && typeof payload.rateLimitsByLimitId === 'object'
    ? Object.values(payload.rateLimitsByLimitId).filter(Boolean)
    : []
  const entries = byId.length > 0 ? byId : (primaryBucket ? [primaryBucket] : [])

  if (entries.length === 0) {
    base.status = 'no-plan'
    base.note = '未返回 Codex 额度信息'
    return base
  }

  const rawPlan = primaryBucket?.planType ?? entries[0]?.planType ?? null
  if (typeof rawPlan === 'string' && rawPlan.trim()) {
    base.plan = rawPlan.trim().replace(/^[a-z]/, c => c.toUpperCase())
  }

  const windows = []
  for (const entry of entries) {
    const groupName = entry.limitName || (entry.limitId && entry.limitId !== 'codex' ? entry.limitId : 'Codex')
    if (entry.primary && typeof entry.primary === 'object' && typeof entry.primary.usedPercent === 'number') {
      const used = clampPercent(entry.primary.usedPercent)
      windows.push({
        id: `${entry.limitId || 'codex'}-primary`,
        group: groupName,
        label: formatWindowLabel(entry.primary.windowDurationMins, '5小时窗口'),
        shortLabel: entry.primary.windowDurationMins === 300 ? '5h' : '主窗口',
        remainingPercent: clampPercent(100 - used),
        usedPercent: used,
        resetsAt: normalizeResetTime(entry.primary.resetsAt),
        windowMinutes: entry.primary.windowDurationMins ?? null,
      })
    }
    if (entry.secondary && typeof entry.secondary === 'object' && typeof entry.secondary.usedPercent === 'number') {
      const used = clampPercent(entry.secondary.usedPercent)
      windows.push({
        id: `${entry.limitId || 'codex'}-secondary`,
        group: groupName,
        label: formatWindowLabel(entry.secondary.windowDurationMins, '周额度'),
        shortLabel: entry.secondary.windowDurationMins === 10080 ? '7d' : '周',
        remainingPercent: clampPercent(100 - used),
        usedPercent: used,
        resetsAt: normalizeResetTime(entry.secondary.resetsAt),
        windowMinutes: entry.secondary.windowDurationMins ?? null,
      })
    }
  }

  const credits = primaryBucket?.credits
  if (credits && typeof credits === 'object') {
    if (credits.unlimited) {
      base.credits = 'Unlimited'
    } else if (credits.hasCredits && credits.balance !== undefined && credits.balance !== null) {
      base.credits = String(credits.balance)
    }
  }

  base.windows = windows
  base.status = windows.length > 0 ? 'ok' : 'no-plan'
  return base
}

/**
 * Parse `agy usage --json` (or fallback tab-separated text) into a normalized quota card.
 * @param {any} payload
 * @param {number} [now]
 */
export function parseAgyUsage(payload, now = Date.now()) {
  const meta = RUNTIME_META.agy
  const base = {
    runtime: 'agy',
    providerId: meta.providerId,
    name: meta.name,
    status: 'unavailable',
    plan: 'Antigravity',
    windows: [],
    credits: null,
    note: null,
    updatedAt: now,
  }
  if (!payload) return base

  const windows = []

  // Preferred structured JSON shape: payload.command.data.groups[].buckets[]
  const groups = payload?.command?.data?.groups
  if (Array.isArray(groups) && groups.length > 0) {
    for (const group of groups) {
      const groupName = typeof group?.name === 'string' ? group.name : 'Models'
      const shortGroup = /gemini/i.test(groupName)
        ? 'Gemini'
        : /claude|gpt/i.test(groupName)
          ? 'Claude/GPT'
          : groupName
      const buckets = Array.isArray(group?.buckets) ? group.buckets : []
      // Prefer 5h before weekly for quick glance consistency
      const ordered = [...buckets].sort((a, b) => {
        const wa = a?.window === '5h' ? 0 : 1
        const wb = b?.window === '5h' ? 0 : 1
        return wa - wb
      })
      for (const bucket of ordered) {
        if (typeof bucket?.remaining_fraction !== 'number') continue
        const remaining = clampPercent(bucket.remaining_fraction * 100)
        const is5h = bucket.window === '5h' || /five hour|5-hour|5h/i.test(String(bucket.name ?? ''))
        const isWeekly = bucket.window === 'weekly' || /weekly/i.test(String(bucket.name ?? ''))
        windows.push({
          id: String(bucket.id || `${shortGroup}-${bucket.window || windows.length}`),
          group: shortGroup,
          label: is5h ? `${shortGroup} · 5小时` : isWeekly ? `${shortGroup} · 周额度` : `${shortGroup} · ${bucket.name ?? '额度'}`,
          shortLabel: is5h ? `${shortGroup} 5h` : isWeekly ? `${shortGroup} 7d` : shortGroup,
          remainingPercent: remaining,
          usedPercent: clampPercent(100 - remaining),
          resetsAt: normalizeResetTime(bucket.reset_time),
          windowMinutes: is5h ? 300 : isWeekly ? 10080 : null,
        })
      }
    }
  } else {
    // Fallback TSV text parser (`Group\tLabel\t95%\tISO`)
    const text = typeof payload === 'string'
      ? payload
      : (typeof payload?.response === 'string' ? payload.response : '')
    for (const rawLine of text.split(/\r?\n/)) {
      const parts = rawLine.split('\t').map(s => s.trim())
      if (parts.length < 3) continue
      const pctMatch = /^(\d+(?:\.\d+)?)%$/.exec(parts[2])
      if (!pctMatch) continue
      const remaining = clampPercent(Number(pctMatch[1]))
      const groupName = parts[0]
      const shortGroup = /gemini/i.test(groupName) ? 'Gemini' : /claude|gpt/i.test(groupName) ? 'Claude/GPT' : groupName
      const is5h = /five hour|5-hour|5h/i.test(parts[1])
      const isWeekly = /weekly/i.test(parts[1])
      windows.push({
        id: `${shortGroup}-${is5h ? '5h' : isWeekly ? '7d' : windows.length}`,
        group: shortGroup,
        label: is5h ? `${shortGroup} · 5小时` : isWeekly ? `${shortGroup} · 周额度` : `${shortGroup} · ${parts[1]}`,
        shortLabel: is5h ? `${shortGroup} 5h` : isWeekly ? `${shortGroup} 7d` : shortGroup,
        remainingPercent: remaining,
        usedPercent: clampPercent(100 - remaining),
        resetsAt: normalizeResetTime(parts[3]),
        windowMinutes: is5h ? 300 : isWeekly ? 10080 : null,
      })
    }
  }

  base.windows = windows
  base.status = windows.length > 0 ? 'ok' : 'no-plan'
  return base
}

/**
 * Parse Kimi Code `/coding/v1/usages` JSON payload into a normalized quota card.
 * Handles both populated plan limits (`usage`, `limits[]`) and empty `{}`.
 * @param {any} payload
 * @param {number} [now]
 */
export function parseKimiUsages(payload, now = Date.now()) {
  const meta = RUNTIME_META.kimi
  const base = {
    runtime: 'kimi',
    providerId: meta.providerId,
    name: meta.name,
    status: 'no-plan',
    plan: 'Kimi Code',
    windows: [],
    credits: null,
    note: null,
    updatedAt: now,
  }
  if (!payload || typeof payload !== 'object') {
    base.status = 'unavailable'
    return base
  }

  const membership = payload.user?.membership?.level ?? payload.membership?.level ?? payload.plan
  if (typeof membership === 'string' && membership.trim()) {
    base.plan = membership.trim().replace(/^LEVEL_/i, '')
  }

  const windows = []
  const parseBucket = (detail, id, label, shortLabel, windowMinutes = null) => {
    if (!detail || typeof detail !== 'object') return
    const limit = Number(detail.limit)
    const used = Number(detail.used)
    const remaining = detail.remaining !== undefined ? Number(detail.remaining) : (Number.isFinite(limit) && Number.isFinite(used) ? limit - used : NaN)
    if (!Number.isFinite(limit) || limit <= 0) return
    const remPct = Number.isFinite(remaining)
      ? clampPercent((remaining / limit) * 100)
      : Number.isFinite(used) ? clampPercent(((limit - used) / limit) * 100) : null
    if (remPct === null) return
    windows.push({
      id,
      group: 'Kimi Code',
      label,
      shortLabel,
      remainingPercent: remPct,
      usedPercent: clampPercent(100 - remPct),
      resetsAt: normalizeResetTime(detail.resetTime ?? detail.reset_time ?? detail.resetsAt),
      windowMinutes,
    })
  }

  if (Array.isArray(payload.limits)) {
    for (let i = 0; i < payload.limits.length; i += 1) {
      const item = payload.limits[i]
      const detail = item?.detail ?? item
      const dur = Number(item?.window?.duration ?? 0)
      const unit = String(item?.window?.timeUnit ?? '')
      let mins = null
      let label = `限额窗口 ${i + 1}`
      let shortLabel = `W${i + 1}`
      if (/MINUTE/i.test(unit) && dur > 0) {
        mins = dur
        label = formatWindowLabel(mins, label)
        shortLabel = mins % 60 === 0 ? `${mins / 60}h` : `${mins}m`
      } else if (/HOUR/i.test(unit) && dur > 0) {
        mins = dur * 60
        label = `${dur}小时窗口`
        shortLabel = `${dur}h`
      } else if (/DAY/i.test(unit) && dur > 0) {
        mins = dur * 1440
        label = dur === 7 ? '周额度' : `${dur}天额度`
        shortLabel = `${dur}d`
      }
      parseBucket(detail, `kimi-limit-${i}`, label, shortLabel, mins)
    }
  }

  if (payload.usage && typeof payload.usage === 'object') {
    parseBucket(payload.usage, 'kimi-pool', '周期总额度', '周期', null)
  }

  base.windows = windows
  if (windows.length > 0) {
    base.status = 'ok'
  } else {
    base.status = 'no-plan'
    base.note = '已登录 Kimi（当前账号未返回订阅限额，支持自配模型）'
  }
  return base
}

/**
 * Fetch live Codex rate limits via `codex app-server` `account/rateLimits/read`.
 * @param {string} [command]
 * @param {number} [timeoutMs]
 */
export async function fetchCodexQuota(command = 'codex', timeoutMs = 10_000) {
  const target = resolveSpawnTarget(command)
  if (!target) {
    return { ...parseCodexRateLimits(null), status: 'unavailable', note: '未检测到 Codex CLI' }
  }

  return new Promise((resolve) => {
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      killProcessTree(child)
      resolve(result)
    }

    const child = spawn(target.command, [...target.prefixArgs, 'app-server'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: target.shell,
    })

    const timer = setTimeout(() => {
      finish({ ...parseCodexRateLimits(null), status: 'error', note: '查询 Codex 额度超时' })
    }, timeoutMs)

    let buf = ''
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        if (msg.id === 1 && msg.result) {
          try {
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'initialized' }) + '\n')
            child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'account/rateLimits/read', params: {} }) + '\n')
          } catch {
            finish({ ...parseCodexRateLimits(null), status: 'error', note: 'Codex app-server 通道中断' })
          }
        } else if (msg.id === 2) {
          if (msg.result) {
            finish(parseCodexRateLimits(msg.result))
          } else {
            finish({
              ...parseCodexRateLimits(null),
              status: 'error',
              note: msg.error?.message || '无法读取 Codex 额度',
            })
          }
        }
      }
    })

    child.on('error', (err) => {
      finish({ ...parseCodexRateLimits(null), status: 'error', note: err.message })
    })
    child.on('close', () => {
      if (!settled) {
        finish({ ...parseCodexRateLimits(null), status: 'unavailable', note: 'Codex app-server 未返回额度' })
      }
    })

    try {
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'dsh-plugin-cli-agents', version: '0.2.0' } },
      }) + '\n')
    } catch {
      finish({ ...parseCodexRateLimits(null), status: 'error', note: 'Codex 启动失败' })
    }
  })
}

/**
 * Fetch live Antigravity quota via `agy usage --json`.
 * Retries once on transient network EOF.
 * @param {string} [command]
 * @param {number} [timeoutMs]
 */
export async function fetchAgyQuota(command = 'agy', timeoutMs = 10_000) {
  const target = resolveSpawnTarget(command)
  if (!target) {
    return { ...parseAgyUsage(null), status: 'unavailable', note: '未检测到 Antigravity CLI' }
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const out = await runQuickCommand(command, ['usage', '--json'], { timeoutMs })
    if (typeof out === 'string' && out.trim()) {
      try {
        const parsed = JSON.parse(out)
        return parseAgyUsage(parsed)
      } catch {
        const fallback = parseAgyUsage(out)
        if (fallback.windows.length > 0) return fallback
      }
    }
  }
  return { ...parseAgyUsage(null), status: 'error', note: '获取 Antigravity 额度失败（网络波动或未登录），请点击刷新重试' }
}

/**
 * Fetch live Kimi Code subscription quota using local OAuth credentials
 * (in-process only; token is never returned or logged).
 * @param {number} [timeoutMs]
 */
export async function fetchKimiQuota(timeoutMs = 8_000) {
  const baseDir = process.env.KIMI_SHARE_DIR || join(homedir(), '.kimi-code')
  const credPath = join(baseDir, 'credentials', 'kimi-code.json')
  if (!existsSync(credPath)) {
    return {
      ...parseKimiUsages(null),
      status: 'no-plan',
      note: '未检测到 Kimi Code 登录凭据（可用自定义模型）',
    }
  }

  let token = null
  try {
    const cred = JSON.parse(readFileSync(credPath, 'utf8'))
    token = cred?.access_token || cred?.token || null
  } catch {
    return { ...parseKimiUsages(null), status: 'error', note: '无法读取 Kimi 凭据文件' }
  }
  if (!token || typeof token !== 'string') {
    return { ...parseKimiUsages(null), status: 'no-plan', note: 'Kimi 未登录 OAuth 账号' }
  }

  let region = 'mainland-cn'
  try {
    const rp = join(baseDir, 'region')
    if (existsSync(rp)) region = readFileSync(rp, 'utf8').trim() || region
  } catch { /* default */ }

  let deviceId = ''
  try {
    const dp = join(baseDir, 'device_id')
    if (existsSync(dp)) deviceId = readFileSync(dp, 'utf8').trim()
  } catch { /* optional */ }

  const url = region === 'global'
    ? 'https://api.kimi.ai/coding/v1/usages'
    : 'https://api.kimi.com/coding/v1/usages'

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const headers = {
      Authorization: `Bearer ${token}`,
      'User-Agent': 'KimiCLI/2.10.1',
      'X-Msh-Platform': 'kimi_cli',
      'X-Msh-Version': '2.10.1',
      ...(deviceId ? { 'X-Msh-Device-Id': deviceId } : {}),
    }
    const resp = await fetch(url, { headers, signal: controller.signal })
    if (!resp.ok) {
      return { ...parseKimiUsages(null), status: 'error', note: `Kimi 额度接口返回 HTTP ${resp.status}` }
    }
    const data = await resp.json()
    return parseKimiUsages(data)
  } catch (err) {
    return {
      ...parseKimiUsages(null),
      status: 'error',
      note: err?.name === 'AbortError' ? '查询 Kimi 额度超时' : '查询 Kimi 额度失败',
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Inspect Pi CLI configuration (no secrets read) and return BYOK status card.
 */
export async function fetchPiQuota() {
  const meta = RUNTIME_META.pi
  const dir = process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent')
  let plan = 'BYOK'
  let note = '自配接口 / 多供应商模式（无订阅限额）'
  try {
    const settingsPath = join(dir, 'settings.json')
    if (existsSync(settingsPath)) {
      const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
      if (settings?.defaultProvider) {
        plan = String(settings.defaultProvider)
        if (settings?.defaultModel) {
          note = `默认路由：${settings.defaultProvider}/${settings.defaultModel}`
        }
      }
    }
  } catch { /* ignore */ }
  return {
    runtime: 'pi',
    providerId: meta.providerId,
    name: meta.name,
    status: 'byok',
    plan,
    windows: [],
    credits: null,
    note,
    updatedAt: Date.now(),
  }
}

export async function fetchWorkBuddyQuota(command = 'codebuddy') {
  const meta = RUNTIME_META.workbuddy
  const resolved = resolveRuntimeCommand('workbuddy', command)
  if (!resolved) {
    return {
      runtime: 'workbuddy',
      providerId: meta.providerId,
      name: meta.name,
      billingType: 'credits',
      status: 'unavailable',
      plan: '积分制',
      windows: [],
      credits: null,
      note: '未检测到 codebuddy CLI（可通过 npm i -g @tencent-ai/codebuddy-code 安装）',
      updatedAt: Date.now(),
    }
  }
  return {
    runtime: 'workbuddy',
    providerId: meta.providerId,
    name: meta.name,
    billingType: 'credits',
    status: 'credits',
    plan: '积分制',
    windows: [],
    credits: null,
    billingUrl: 'https://www.workbuddy.cn/',
    billingLabel: '前往 WorkBuddy 额度中心查询剩余积分',
    secondaryBillingUrl: 'https://www.codebuddy.cn/',
    secondaryBillingLabel: 'CodeBuddy 控制台',
    note: 'CLI 侧暂不暴露账户剩余总积分（模型列表已显示各模型积分倍率，如免费 x0 / x0.11 / x0.29），可点击下方链接直接前往官网额度中心查看剩余量。',
    updatedAt: Date.now(),
  }
}

export async function fetchMinimaxQuota(command = 'mcode', timeoutMs = 8_000) {
  const meta = RUNTIME_META.minimax
  const resolved = resolveRuntimeCommand('minimax', command)
  if (!resolved) {
    return {
      runtime: 'minimax',
      providerId: meta.providerId,
      name: meta.name,
      billingType: 'credits',
      status: 'unavailable',
      plan: '积分制',
      windows: [],
      credits: null,
      billingUrl: 'https://platform.minimax.cn/console/plan',
      billingLabel: '前往 MiniMax 额度中心',
      note: '未检测到 mcode CLI（执行 npm i -g @minimax-ai/code 后即可通过 ACP 接入）',
      updatedAt: Date.now(),
    }
  }

  // Read local mcode OAuth access token in-process (never logged or returned)
  let token = null
  let region = 'cn'
  const baseAuth = join(homedir(), '.minimax', 'auth', 'prod')
  for (const r of ['cn', 'en']) {
    const authPath = join(baseAuth, r, 'mcode-public', 'auth.json')
    if (!existsSync(authPath)) continue
    try {
      const raw = JSON.parse(readFileSync(authPath, 'utf8'))
      const rec = Object.values(raw?.records || {}).find(x => x && typeof x.accessToken === 'string' && x.accessToken.trim())
      if (rec?.accessToken) {
        token = rec.accessToken.trim()
        region = r
        break
      }
    } catch { /* ignore */ }
  }

  if (!token) {
    return {
      runtime: 'minimax',
      providerId: meta.providerId,
      name: meta.name,
      billingType: 'credits',
      status: 'no-plan',
      plan: '未登录',
      windows: [],
      credits: null,
      billingUrl: 'https://platform.minimax.cn/console/plan',
      billingLabel: '前往 MiniMax 额度中心',
      note: '未检测到 MiniMax Code 登录态（在终端运行 mcode 登录后即可实时读取积分与订阅额度）。',
      updatedAt: Date.now(),
    }
  }

  const md5 = (s) => createHash('md5').update(s).digest('hex')
  const matrixOrigin = region === 'en' ? 'https://code.minimax.io' : 'https://code.minimax.cn'
  const opOrigin = region === 'en' ? 'https://platform.minimax.io' : 'https://www.minimaxi.com'
  const lang = region === 'en' ? 'en' : 'zh'

  let tier = null
  let planLabel = null
  let expiresAt = null
  let opGroupId = null
  let creditsText = null
  let creditsRemaining = null
  let creditDetail = null
  const windows = []

  // 1. Fetch membership tier + real remaining credits (`op_credit_summary`)
  try {
    const ts = Date.now()
    const sec = Math.floor(ts / 1000)
    const u = new URL('/matrix/api/v1/commerce/get_membership_info', matrixOrigin)
    u.search = new URLSearchParams({
      device_platform: 'mcode',
      biz_id: '3',
      app_id: '3001',
      version_code: '22201',
      unix: String(ts),
      timezone_offset: String(new Date().getTimezoneOffset() * -60),
      sys_language: lang,
      lang,
      device_id: '0',
      os_name: process.platform,
      browser_name: 'mcode',
      user_id: '0',
      client: 'mcode',
    }).toString()
    const pathAndSearch = `${u.pathname}${u.search}`
    const bodyStr = '{}'
    const yy = md5(`${encodeURIComponent(pathAndSearch)}_${bodyStr}${md5(String(ts))}ooui`)
    const sig = md5(`${sec}I*7Cf%WZ#S&%1RlZJ&C2${bodyStr}`)
    const resp = await fetch(u.toString(), {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'User-Agent': 'MiniMaxCode',
        Authorization: `Bearer ${token}`,
        yy,
        'x-timestamp': String(sec),
        'x-signature': sig,
      },
      body: bodyStr,
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (resp.ok) {
      const m = await resp.json()
      const data = m?.data && typeof m.data === 'object' ? m.data : m
      if (typeof data?.op_group_id === 'string' && data.op_group_id) opGroupId = data.op_group_id
      const rawTier = typeof data?.token_plan_tier === 'string' && data.token_plan_tier.trim()
        ? data.token_plan_tier.trim()
        : (typeof data?.plan_name === 'string' && data.plan_name.trim() ? data.plan_name.trim() : null)
      if (rawTier) {
        tier = rawTier
        planLabel = data?.has_token_plan ? `Token Plan ${rawTier}` : rawTier
      } else if (data?.has_token_plan) {
        planLabel = 'Token Plan'
      }
      expiresAt = normalizeResetTime(data?.token_plan_expires_at ?? data?.expires_at)

      const summary = data?.op_credit_summary
      const totalRem = summary?.total_remaining_amount ?? data?.opcredit_balance ?? data?.total_remains_credit
      if (totalRem !== undefined && totalRem !== null && String(totalRem).trim() !== '') {
        const num = Number(totalRem)
        if (Number.isFinite(num)) creditsRemaining = num
        creditsText = Number.isFinite(num) ? `${Math.round(num).toLocaleString('en-US')} 积分` : `${String(totalRem)} 积分`
        const freeRem = Number(summary?.free_remaining_amount ?? 0)
        const paidRem = Number(summary?.purchased_remaining_amount ?? 0)
        const parts = []
        if (Number.isFinite(freeRem) && freeRem > 0) parts.push(`赠送 ${Math.round(freeRem).toLocaleString('en-US')}`)
        if (Number.isFinite(paidRem) && paidRem > 0) parts.push(`充值 ${Math.round(paidRem).toLocaleString('en-US')}`)
        if (expiresAt) parts.push(`有效期至 ${expiresAt.slice(0, 10)}`)
        if (parts.length > 0) creditDetail = parts.join(' · ')
      }
    }
  } catch { /* fallback to coding_plan/remains */ }

  // 2. Fetch live 5h & weekly Coding Plan windows
  try {
    const remainsUrl = new URL('/v1/api/openplatform/coding_plan/remains', opOrigin)
    remainsUrl.searchParams.set('business', 'Agent')
    remainsUrl.searchParams.set('device_platform', 'mcode')
    const r = await fetch(remainsUrl.toString(), {
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...(opGroupId ? { 'X-Group-Id': opGroupId } : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (r.ok) {
      const payload = await r.json()
      const first = Array.isArray(payload?.model_remains) ? payload.model_remains[0] : null
      if (first && typeof first === 'object') {
        const p5h = typeof first.current_interval_remaining_percent === 'number'
          ? clampPercent(first.current_interval_remaining_percent)
          : (first.current_interval_total_count > 0
              ? clampPercent(100 - (Number(first.current_interval_usage_count || 0) / first.current_interval_total_count) * 100)
              : null)
        if (p5h !== null) {
          windows.push({
            id: 'minimax-5h',
            group: 'Token Plan',
            label: '5小时窗口',
            shortLabel: '5h',
            remainingPercent: p5h,
            usedPercent: clampPercent(100 - p5h),
            resetsAt: normalizeResetTime(first.end_time),
            windowMinutes: 300,
          })
        }
        const p7d = typeof first.current_weekly_remaining_percent === 'number'
          ? clampPercent(first.current_weekly_remaining_percent)
          : (first.current_weekly_total_count > 0
              ? clampPercent(100 - (Number(first.current_weekly_usage_count || 0) / first.current_weekly_total_count) * 100)
              : null)
        if (p7d !== null) {
          windows.push({
            id: 'minimax-7d',
            group: 'Token Plan',
            label: '周额度',
            shortLabel: '7d',
            remainingPercent: p7d,
            usedPercent: clampPercent(100 - p7d),
            resetsAt: normalizeResetTime(first.weekly_end_time),
            windowMinutes: 10080,
          })
        }
      }
    }
  } catch { /* non-fatal */ }

  const hasLive = Boolean(creditsText || windows.length > 0)
  return {
    runtime: 'minimax',
    providerId: meta.providerId,
    name: meta.name,
    billingType: 'credits',
    status: hasLive ? 'ok' : 'credits',
    plan: planLabel || '积分制',
    tier,
    windows,
    credits: creditsText,
    creditsRemaining,
    creditDetail,
    expiresAt,
    ...(!hasLive ? {
      billingUrl: 'https://platform.minimax.cn/console/plan',
      billingLabel: '前往 MiniMax 额度中心查询剩余量',
    } : {}),
    note: hasLive ? (creditDetail || null) : '未能读取到 MiniMax 实时积分，请点击刷新或在终端重新登录 mcode。',
    updatedAt: Date.now(),
  }
}

export async function fetchQoderQuota(command = 'qoderclicn', timeoutMs = 8_000) {
  const meta = RUNTIME_META.qoder
  const resolved = resolveRuntimeCommand('qoder', command)
  if (!resolved) {
    return {
      runtime: 'qoder',
      providerId: meta.providerId,
      name: meta.name,
      billingType: 'credits',
      status: 'unavailable',
      plan: '积分制',
      windows: [],
      credits: null,
      billingUrl: 'https://qoder.cn/',
      billingLabel: '前往 Qoder 额度中心',
      note: '未检测到 Qoder CLI（请安装独立版 Qoder CLI）',
      updatedAt: Date.now(),
    }
  }
  const out = await runQuickCommand(resolved.command, [...resolved.prefixArgs, 'status'], { timeoutMs })
  const text = typeof out === 'string' ? out : ''
  const notLoggedIn = !text.trim() || /not logged in|未登录/i.test(text)
  const verMatch = text.match(/Version:\s*([^\r\n]+)/i)
  const credMatch = text.match(/Credits?:\s*([^\r\n]+)/i)
  const acctMatch = text.match(/(?:Account|Username):\s*([^\r\n]+)/i)
  if (notLoggedIn) {
    return {
      runtime: 'qoder',
      providerId: meta.providerId,
      name: meta.name,
      billingType: 'credits',
      status: 'no-plan',
      plan: verMatch ? `积分制 · v${verMatch[1].trim()}` : '积分制',
      windows: [],
      credits: null,
      billingUrl: 'https://qoder.cn/',
      billingLabel: '前往 Qoder 官网 / 额度中心',
      note: 'Qoder CLI 当前未登录（请在终端登录对应的 Qoder CLI）。',
      updatedAt: Date.now(),
    }
  }
  const hasCredits = Boolean(credMatch && credMatch[1].trim())
  const parsedCredNum = hasCredits ? Number(String(credMatch[1]).replace(/[^0-9.]/g, '')) : null
  const planParts = []
  if (acctMatch?.[1]?.trim()) planParts.push(acctMatch[1].trim())
  if (verMatch?.[1]?.trim()) planParts.push(`v${verMatch[1].trim().split('-')[0]}`)
  return {
    runtime: 'qoder',
    providerId: meta.providerId,
    name: meta.name,
    billingType: 'credits',
    status: hasCredits ? 'ok' : 'credits',
    plan: planParts.length > 0 ? planParts.join(' · ') : '积分制',
    windows: [],
    credits: hasCredits ? `${credMatch[1].trim()} 积分` : null,
    creditsRemaining: Number.isFinite(parsedCredNum) ? parsedCredNum : null,
    ...(!hasCredits ? {
      billingUrl: 'https://qoder.cn/',
      billingLabel: '前往 Qoder 额度中心查询剩余量',
    } : {}),
    note: hasCredits ? null : 'Qoder CLI 已登录（支持 Auto/Ultimate/Performance/Efficient/Lite 档位及自定义模型，每轮自动累计消耗积分）。',
    updatedAt: Date.now(),
  }
}

export async function fetchZcodeQuota(command = 'zcode') {
  const meta = RUNTIME_META.zcode
  const resolved = resolveRuntimeCommand('zcode', command)
  let providerLabel = '积分制 / Coding Plan'
  let customCount = 0
  try {
    const provCfgPath = join(homedir(), '.zcode', 'v2', 'provider_config.json')
    if (existsSync(provCfgPath)) {
      const cfg = JSON.parse(readFileSync(provCfgPath, 'utf8'))
      const rules = (cfg?.config?.providerConfigRules?.providerRules ?? []).filter(r => r && r.enabled !== false)
      customCount = rules.length
      const names = rules.map(r => r.providerName || r.providerId).filter(Boolean).slice(0, 3)
      if (names.length > 0) providerLabel = `Coding Plan · ${names.join(' / ')}`
    }
  } catch { /* ignore */ }
  return {
    runtime: 'zcode',
    providerId: meta.providerId,
    name: meta.name,
    billingType: 'credits',
    status: resolved ? 'credits' : 'unavailable',
    plan: providerLabel,
    windows: [],
    credits: null,
    billingUrl: 'https://zcode.z.ai/cn',
    billingLabel: '前往 ZCode 额度中心查询剩余量',
    note: resolved
      ? `已接入本机 ZCode app-server（检测到 ${customCount} 个自定义供应源，支持流式输出与实时模型切换）。`
      : '未检测到 ZCode CLI（可安装 ZCode 或配置 zcode 命令路径后启用）。',
    updatedAt: Date.now(),
  }
}

export async function fetchClaudeQuota(command = 'claude', timeoutMs = 6_000) {
  const meta = RUNTIME_META.claude
  const resolved = resolveRuntimeCommand('claude', command)
  if (!resolved) {
    return {
      runtime: 'claude',
      providerId: meta.providerId,
      name: meta.name,
      billingType: 'subscription',
      status: 'unavailable',
      plan: null,
      windows: [],
      credits: null,
      billingUrl: 'https://claude.ai/settings/usage',
      billingLabel: '前往 Claude 用量页',
      note: '未检测到 Claude Code CLI',
      updatedAt: Date.now(),
    }
  }
  const ver = await runQuickCommand(resolved.command, [...resolved.prefixArgs, '--version'], { timeoutMs })
  const verText = typeof ver === 'string' && ver.trim() ? ver.trim().split(/\r?\n/)[0] : ''
  return {
    runtime: 'claude',
    providerId: meta.providerId,
    name: meta.name,
    billingType: 'subscription',
    status: 'no-plan',
    plan: verText || 'Claude Code',
    windows: [],
    credits: null,
    billingUrl: 'https://claude.ai/settings/usage',
    billingLabel: '前往 Claude 用量页',
    note: 'Claude Code CLI 已安装（stream-json 驱动就绪；订阅 Claude 或配置 API Key 后可直接使用）。',
    updatedAt: Date.now(),
  }
}

export async function fetchOpenCodeQuota(command = 'opencode', timeoutMs = 6_000) {
  const meta = RUNTIME_META.opencode
  const resolved = resolveRuntimeCommand('opencode', command)
  if (!resolved) {
    return {
      runtime: 'opencode',
      providerId: meta.providerId,
      name: meta.name,
      billingType: 'byok',
      status: 'unavailable',
      plan: null,
      windows: [],
      credits: null,
      billingUrl: 'https://opencode.ai/zen',
      billingLabel: '前往 OpenCode 控制台',
      note: '未检测到 OpenCode CLI（可在上方「Agent 接入管理」填写 opencode 路径后启用）。',
      updatedAt: Date.now(),
    }
  }
  const [verOut, authOut] = await Promise.all([
    runQuickCommand(resolved.command, [...resolved.prefixArgs, '--version'], { timeoutMs }).catch(() => ''),
    runQuickCommand(resolved.command, [...resolved.prefixArgs, 'auth', 'list'], { timeoutMs }).catch(() => ''),
  ])
  const verText = typeof verOut === 'string' && verOut.trim() ? verOut.trim().split(/\r?\n/)[0] : ''
  const authProviders = typeof authOut === 'string'
    ? authOut.split(/\r?\n/).map(l => l.trim()).filter(l => l && /\bstored\b|\bactive\b|\benv\b/i.test(l)).map(l => l.split(/\s{2,}/)[0].trim()).filter(Boolean)
    : []
  const planParts = []
  if (authProviders.length > 0) planParts.push(authProviders.slice(0, 3).join(' / '))
  if (verText) planParts.push(verText.replace(/^opencode\s+/i, ''))
  return {
    runtime: 'opencode',
    providerId: meta.providerId,
    name: meta.name,
    billingType: 'byok',
    status: 'byok',
    plan: planParts.join(' · ') || 'OpenCode',
    windows: [],
    credits: null,
    billingUrl: 'https://opencode.ai/zen',
    billingLabel: '前往 OpenCode 控制台',
    note: authProviders.length > 0
      ? `OpenCode 原生 ACP 已就绪（已认证：${authProviders.join('、')}；支持实时流式思考、多模型与 HTTP MCP 工具桥接）。`
      : 'OpenCode CLI 已检测（可运行 opencode auth login 登录或配置自定义供应商）。',
    updatedAt: Date.now(),
  }
}

function maskAccountId(id) {
  if (typeof id !== 'string') return null
  const trimmed = id.trim()
  if (!trimmed) return null
  if (trimmed.length >= 8) {
    return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`
  }
  return trimmed
}

/** Parse `doubao auth status` stdout into `{ loggedIn, userId }`. */
export function parseDoubaoAuthStatus(stdout) {
  if (typeof stdout !== 'string' || !stdout.trim()) {
    return { loggedIn: false, userId: null }
  }
  const text = stdout.trim()
  if (/未登录|未通过验证|请先登录|not logged in|login required|unauthorized/i.test(text)) {
    return { loggedIn: false, userId: null }
  }
  const uidMatch = /(?:用户\s*ID|user[_\s]*id)[：:]\s*([^\s]+)/i.exec(text)
  const userId = uidMatch ? maskAccountId(uidMatch[1]) : null
  const explicitlyAuthed = /登录成功|已通过验证|已登录|logged in|authenticated|用户\s*ID|user[_\s]*id/i.test(text)
  return {
    loggedIn: explicitlyAuthed || text.length > 0,
    userId,
  }
}

export async function fetchDoubaoQuota(command = 'doubao', timeoutMs = 12_000) {
  const meta = RUNTIME_META.doubao
  const resolved = resolveRuntimeCommand('doubao', command)
  if (!resolved) {
    return {
      runtime: 'doubao',
      providerId: meta?.providerId ?? 'cli-doubao',
      name: meta?.name ?? '豆包',
      billingType: 'subscription',
      status: 'unavailable',
      plan: null,
      windows: [],
      credits: null,
      billingUrl: 'https://www.doubao.com',
      billingLabel: '前往豆包官网',
      note: '未检测到豆包 CLI（可在上方一键安装 @bytedance/doubao-cli）。',
      updatedAt: Date.now(),
    }
  }
  const out = await runQuickCommand(resolved.command, [...resolved.prefixArgs, 'auth', 'status'], { timeoutMs }).catch(() => null)
  const auth = parseDoubaoAuthStatus(out)
  if (auth.loggedIn) {
    const uidPart = auth.userId ? `（UID ${auth.userId}）` : ''
    return {
      runtime: 'doubao',
      providerId: meta?.providerId ?? 'cli-doubao',
      name: meta?.name ?? '豆包',
      billingType: 'subscription',
      status: 'ok',
      plan: '已登录',
      windows: [],
      credits: null,
      billingUrl: 'https://www.doubao.com',
      billingLabel: '前往豆包官网',
      note: `已通过豆包账号验证${uidPart}。豆包 CLI 暂未开放剩余额度 / 用量查询接口，因此仅展示登录状态。`,
      updatedAt: Date.now(),
    }
  }
  return {
    runtime: 'doubao',
    providerId: meta?.providerId ?? 'cli-doubao',
    name: meta?.name ?? '豆包',
    billingType: 'subscription',
    status: 'unavailable',
    plan: null,
    windows: [],
    credits: null,
    billingUrl: 'https://www.doubao.com',
    billingLabel: '前往豆包官网',
    note: '未确认豆包登录状态，请在终端执行 doubao login 后点击刷新。',
    updatedAt: Date.now(),
  }
}

/**
 * Fetch live quota cards for all enabled CLI runtimes in parallel.
 *
 * @param {object} options
 * @param {readonly string[]} options.enabledRuntimes
 * @param {(runtime: string) => string} options.getCommand
 */
export async function fetchAllQuotas({ enabledRuntimes, getCommand }) {
  const tasks = enabledRuntimes.map(async (runtime) => {
    try {
      if (runtime === 'codex') return await fetchCodexQuota(getCommand('codex'))
      if (runtime === 'agy') return await fetchAgyQuota(getCommand('agy'))
      if (runtime === 'kimi') return await fetchKimiQuota()
      if (runtime === 'pi') return await fetchPiQuota()
      if (runtime === 'workbuddy') return await fetchWorkBuddyQuota(getCommand('workbuddy'))
      if (runtime === 'minimax') return await fetchMinimaxQuota(getCommand('minimax'))
      if (runtime === 'qoder') return await fetchQoderQuota(getCommand('qoder'))
      if (runtime === 'zcode') return await fetchZcodeQuota(getCommand('zcode'))
      if (runtime === 'claude') return await fetchClaudeQuota(getCommand('claude'))
      if (runtime === 'doubao') return await fetchDoubaoQuota(getCommand('doubao'))
      if (runtime === 'opencode') return await fetchOpenCodeQuota(getCommand('opencode'))
      return null
    } catch (err) {
      const meta = RUNTIME_META[runtime]
      return {
        runtime,
        providerId: meta?.providerId ?? `cli-${runtime}`,
        name: meta?.name ?? runtime,
        status: 'error',
        plan: null,
        windows: [],
        credits: null,
        note: err instanceof Error ? err.message : String(err),
        updatedAt: Date.now(),
      }
    }
  })
  const results = (await Promise.all(tasks)).filter(Boolean)
  return {
    updatedAt: Date.now(),
    runtimes: results,
  }
}
