/**
 * Native CLI agent drivers for Codex, Kimi CLI, Pi, and Antigravity (`agy`).
 *
 * Each driver invokes the native CLI directly (no ACP middle layer), supports
 * multi-turn native session resume, and translates native JSONL stdout events
 * into a unified stream of normalized events for the DSH session bridge:
 *
 *   { type: 'session', externalSessionId: string }
 *   { type: 'thinking-delta', text: string }
 *   { type: 'text-delta', text: string }
 *   { type: 'tool-start', callId: string, name: string, argumentsJson: string }
 *   { type: 'tool-end', callId: string, name: string, output: string, isError?: boolean }
 *   { type: 'usage', inputTokens: number, outputTokens: number, cacheReadTokens?: number, cacheWriteTokens?: number, reasoningTokens?: number }
 *   { type: 'error', message: string }
 *
 * @module dsh-plugin-cli-agents/drivers
 */
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import { fileURLToPath } from 'node:url'
import { killProcessTree, resolveSpawnTarget, runJsonLinesProcess, runQuickCommand, spawnCli } from './exec.js'
import { modelLaunch } from './model-launch.js'
import { globalCommand } from './cli-manager.js'
import { resolveRuntimePermission } from './permissions.js'

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url))
const HUB_VERSION = JSON.parse(readFileSync(join(PLUGIN_DIR, 'package.json'), 'utf8')).version
export const PI_HUB_EXTENSION_PATH = join(PLUGIN_DIR, 'pi-hub-extension.mjs')

export const DEFAULT_MODEL_ID = 'default'

export const RUNTIME_META = {
  codex: {
    id: 'codex',
    presetId: 'cli-codex',
    providerId: 'cli-codex',
    name: 'Codex',
    providerName: 'Codex CLI',
    description: 'OpenAI Codex 原生 CLI（多轮续聊 + 工具流式展示）',
    defaultCommand: 'codex',
    defaultContextWindow: 272_000,
    order: 20,
    efforts: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
      { id: 'xhigh', name: 'XHigh' },
    ],
  },
  kimi: {
    id: 'kimi',
    presetId: 'cli-kimi',
    providerId: 'cli-kimi',
    name: 'Kimi CLI',
    providerName: 'Kimi CLI',
    description: 'Kimi Code 原生 CLI（stream-json 多轮续聊 + 工具展示）',
    defaultCommand: 'kimi',
    defaultContextWindow: 256_000,
    order: 21,
    efforts: [],
  },
  pi: {
    id: 'pi',
    presetId: 'cli-pi',
    providerId: 'cli-pi',
    name: 'Pi',
    providerName: 'Pi Coding Agent',
    description: 'Pi 原生 CLI（实时思考/回复流 + 多轮续聊）',
    defaultCommand: 'pi',
    defaultContextWindow: 200_000,
    order: 22,
    efforts: [
      { id: 'off', name: 'Off' },
      { id: 'minimal', name: 'Minimal' },
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
      { id: 'xhigh', name: 'XHigh' },
      { id: 'max', name: 'Max' },
    ],
  },
  agy: {
    id: 'agy',
    presetId: 'cli-agy',
    providerId: 'cli-agy',
    name: 'Antigravity',
    providerName: 'Antigravity CLI',
    description: 'Antigravity (agy) 原生 CLI（ACP 实时流 + 多轮续聊）',
    defaultCommand: 'agy',
    defaultContextWindow: 1_000_000,
    billingType: 'subscription',
    order: 23,
    efforts: [],
  },
  workbuddy: {
    id: 'workbuddy',
    presetId: 'cli-workbuddy',
    providerId: 'cli-workbuddy',
    name: 'WorkBuddy',
    providerName: 'WorkBuddy / CodeBuddy',
    description: '腾讯 WorkBuddy / CodeBuddy CLI（标准 ACP + 积分倍率）',
    defaultCommand: 'codebuddy',
    defaultContextWindow: 200_000,
    billingType: 'credits',
    order: 24,
    efforts: [
      { id: 'minimal', name: 'Minimal' },
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
      { id: 'xhigh', name: 'XHigh' },
      { id: 'max', name: 'Max' },
    ],
  },
  minimax: {
    id: 'minimax',
    presetId: 'cli-minimax',
    providerId: 'cli-minimax',
    name: 'MiniMax Code',
    providerName: 'MiniMax Code CLI',
    description: 'MiniMax Code CLI（mcode acp · M4 / 积分制）',
    defaultCommand: 'mcode',
    defaultContextWindow: 200_000,
    billingType: 'credits',
    order: 25,
    efforts: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
      { id: 'xhigh', name: 'XHigh' },
      { id: 'max', name: 'Max' },
    ],
  },
  qoder: {
    id: 'qoder',
    presetId: 'cli-qoder',
    providerId: 'cli-qoder',
    name: 'Qoder',
    providerName: 'Qoder CLI',
    description: '阿里 Qoder CLI（stream-json + 积分制）',
    defaultCommand: 'qoderclicn',
    defaultContextWindow: 200_000,
    billingType: 'credits',
    order: 26,
    efforts: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
    ],
  },
  zcode: {
    id: 'zcode',
    presetId: 'cli-zcode',
    providerId: 'cli-zcode',
    name: 'ZCode',
    providerName: 'ZCode CLI',
    description: '智谱 ZCode CLI（GLM 编程代理 · 积分 / Coding Plan）',
    defaultCommand: 'zcode',
    defaultContextWindow: 200_000,
    billingType: 'credits',
    order: 27,
    efforts: [],
  },
  claude: {
    id: 'claude',
    presetId: 'cli-claude',
    providerId: 'cli-claude',
    name: 'Claude Code',
    providerName: 'Claude Code CLI',
    description: 'Anthropic Claude Code CLI（stream-json 原生驱动）',
    defaultCommand: 'claude',
    defaultContextWindow: 200_000,
    billingType: 'subscription',
    order: 28,
    efforts: [
      { id: 'low', name: 'Low' },
      { id: 'medium', name: 'Medium' },
      { id: 'high', name: 'High' },
      { id: 'max', name: 'Max' },
    ],
  },
  doubao: {
    id: 'doubao', presetId: 'cli-doubao', providerId: 'cli-doubao',
    name: '豆包', providerName: '豆包 CLI',
    description: '豆包 CLI · ACP 会话与原生权限',
    defaultCommand: 'doubao', defaultContextWindow: 256_000, billingType: 'subscription', order: 30,
    efforts: [],
  },
  opencode: {
    id: 'opencode',
    presetId: 'cli-opencode',
    providerId: 'cli-opencode',
    name: 'OpenCode',
    providerName: 'OpenCode CLI',
    description: 'OpenCode 原生 ACP CLI（多模型 / 思维链 / HTTP MCP）',
    defaultCommand: 'opencode',
    defaultContextWindow: 200_000,
    billingType: 'byok',
    order: 29,
    efforts: [
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
      { id: 'max', name: 'Max' },
    ],
  },
}

export const RUNTIME_IDS = Object.keys(RUNTIME_META)

/**
 * Resolve the runnable command target for any runtime across Windows, macOS,
 * and Linux (including Desktop-embedded app bundles and common user bin dirs).
 */
export function resolveRuntimeCommand(runtime, configuredCommand) {
  const isWin = process.platform === 'win32'
  const isMac = process.platform === 'darwin'
  const home = homedir()
  const candidates = []
  if (runtime === 'qoder' && (!configuredCommand || configuredCommand === 'qoderclicn')) {
    candidates.push(join(home, '.qoder-cn', 'bin', 'qoderclicn', isWin ? 'qoderclicn.exe' : 'qoderclicn'))
  }
  if (typeof configuredCommand === 'string' && configuredCommand.trim()) {
    candidates.push(configuredCommand.trim())
  }
  const meta = RUNTIME_META[runtime]
  if (meta?.defaultCommand && !candidates.includes(meta.defaultCommand)) {
    candidates.push(meta.defaultCommand)
  }

  if (meta) candidates.push(globalCommand(meta.defaultCommand))
  // Desktop launches can inherit a minimal PATH. Check standard user installers too.
  if (isWin && meta) {
    candidates.push(join(dirname(process.execPath), meta.defaultCommand + '.cmd'))
    if (process.env.APPDATA) candidates.push(join(process.env.APPDATA, 'npm', meta.defaultCommand + '.cmd'))
    if (runtime === 'kimi') candidates.push(join(home, '.kimi-code', 'bin', 'kimi.exe'))
    if (runtime === 'pi') candidates.push(join(home, '.pi', 'agent', 'bin', 'pi.cmd'))
  }
  if (runtime === 'codex' && isMac) {
    candidates.push('/Applications/Codex.app/Contents/Resources/codex',
      join(home, 'Applications', 'Codex.app', 'Contents', 'Resources', 'codex'))
  } else if (runtime === 'agy') {
    candidates.push('agy')
    if (isWin && process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'))
    if (isMac) {
      candidates.push(
        '/Applications/Antigravity.app/Contents/Resources/app/bin/agy',
        join(home, 'Applications', 'Antigravity.app', 'Contents', 'Resources', 'app', 'bin', 'agy'),
      )
    } else if (!isWin) {
      candidates.push(join(home, '.local', 'bin', 'agy'), '/usr/local/bin/agy', '/usr/bin/agy')
    }
  } else if (runtime === 'qoder') {
    // Never launch the private desktop SDK worker. Prefer standalone CN and global CLIs.
    candidates.push('qoderclicn', 'qodercli',
      join(home, '.qoder', 'bin', 'qodercli', isWin ? 'qodercli.exe' : 'qodercli'))
  } else if (runtime === 'workbuddy') {
    candidates.push('codebuddy', 'codebuddy-code', 'cbc')
  } else if (runtime === 'minimax') {
    candidates.push('mcode', 'minimax-code')
  } else if (runtime === 'zcode') {
    candidates.push('zcode', 'zcode-cli')
    // Auto-detect Desktop-bundled ZCode CLI (`zcode.cjs`) on Windows/macOS/Linux
    // and provide a clean shim under ~/.dsh so `zcode.cjs` locates `provider/zcode-builtin.json`.
    const zcodeResourceRoots = isWin
      ? [
          ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)'], parse(process.execPath).root]
            .filter(Boolean).map(dir => join(dir, 'ZCode', 'resources')),
          join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'Programs', 'ZCode', 'resources'),
        ]
      : (isMac
          ? [
              '/Applications/ZCode.app/Contents/Resources',
              join(home, 'Applications', 'ZCode.app', 'Contents', 'Resources'),
            ]
          : [
              '/opt/ZCode/resources',
              '/usr/lib/zcode/resources',
              join(home, '.local', 'share', 'zcode', 'resources'),
            ])
    for (const resRoot of zcodeResourceRoots) {
      const cjsPath = join(resRoot, 'glm', 'zcode.cjs')
      const cfgPath = join(resRoot, 'config', 'provider', 'zcode-builtin.json')
      if (existsSync(cjsPath) && existsSync(cfgPath)) {
        try {
          const dshHome = process.env.DSH_HOME || join(home, '.dsh')
          const shimDir = join(dshHome, 'cli-agents-shims', 'zcode')
          const shimProviderDir = join(shimDir, 'provider')
          const shimCfg = join(shimProviderDir, 'zcode-builtin.json')
          const shimEntry = join(shimDir, 'entry.cjs')
          mkdirSync(shimProviderDir, { recursive: true })
          const needCopy = !existsSync(shimCfg) || statSync(cfgPath).mtimeMs > statSync(shimCfg).mtimeMs
          if (needCopy) copyFileSync(cfgPath, shimCfg)
          const expectedEntry = `require(${JSON.stringify(cjsPath)});\n`
          if (!existsSync(shimEntry) || readFileSync(shimEntry, 'utf8') !== expectedEntry) {
            writeFileSync(shimEntry, expectedEntry, 'utf8')
          }
          candidates.push(shimEntry)
        } catch { /* ignore shim creation errors */ }
      }
    }
  } else if (runtime === 'claude') {
    candidates.push(
      'claude',
      isWin ? join(home, '.local', 'bin', 'claude.exe') : join(home, '.local', 'bin', 'claude'),
    )
  } else if (runtime === 'opencode') {
    const nodeDir = dirname(process.execPath)
    if (isWin) {
      candidates.push(
        'opencode',
        join(nodeDir, 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'),
        join(nodeDir, 'opencode.cmd'),
        join(process.env.APPDATA || '', 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'),
        join(process.env.APPDATA || '', 'npm', 'opencode.cmd'),
        join(home, '.opencode', 'bin', 'opencode.exe'),
        join(home, '.local', 'bin', 'opencode.exe'),
        join(home, '.bun', 'bin', 'opencode.exe'),
      )
    } else {
      candidates.push(
        'opencode',
        join(nodeDir, 'opencode'),
        join(home, '.opencode', 'bin', 'opencode'),
        join(home, '.local', 'bin', 'opencode'),
        join(home, '.bun', 'bin', 'opencode'),
        '/opt/homebrew/bin/opencode',
        '/usr/local/bin/opencode',
      )
    }
  }

  for (const cand of new Set(candidates)) {
    if (!cand || (runtime === 'qoder' && /qoder-worker-runtime(?:\.obf)?\.mjs$/i.test(cand))) continue
    if (/\.(m?js|cjs)$/i.test(cand) && existsSync(cand)) {
      return { executable: cand, command: process.execPath, prefixArgs: [cand], shell: false }
    }
    const target = resolveSpawnTarget(cand)
    if (target) return target
  }
  return null
}

/** Safely stringify arbitrary values for tool arguments or outputs. */
export function safeJson(value) {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value ?? {})
  } catch {
    return String(value)
  }
}

/** Extract plain text from mixed content blocks or strings. */
export function extractText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part
      if (!part || typeof part !== 'object') return ''
      if (typeof part.text === 'string') return part.text
      if (typeof part.content === 'string') return part.content
      if (part.content && typeof part.content === 'object') return extractText(part.content)
      if (typeof part.output === 'string') return part.output
      return safeJson(part)
    }).filter(Boolean).join('\n')
  }
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') return content.text
    if (typeof content.output === 'string') return content.output
    if (content.content !== undefined) return extractText(content.content)
    return safeJson(content)
  }
  return ''
}

function positiveInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : undefined
}

function isMeaningfulToolInput(value) {
  if (value === undefined || value === null) return false
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed !== '' && trimmed !== '{}'
  }
  if (typeof value === 'object' && !Array.isArray(value)) {
    return Object.keys(value).length > 0
  }
  return true
}

function parseContextCount(text) {
  if (typeof text === 'number') return positiveInt(text)
  if (typeof text !== 'string') return undefined
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kKmM])?\s*$/.exec(text)
  if (!m) return undefined
  const base = Number(m[1])
  if (!Number.isFinite(base) || base <= 0) return undefined
  const unit = (m[2] || '').toLowerCase()
  const mult = unit === 'm' ? 1_000_000 : (unit === 'k' ? 1_000 : 1)
  return positiveInt(Math.round(base * mult))
}

/**
 * Extract a numeric credit multiplier from ACP metadata or description text.
 * Supports `"x0.53"`, `"x0.29 credits"`, `"0.5x"`, `"2x"`, `"1.5倍"`, or numbers >= 0.
 */
export function extractCreditMultiplier(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    const label = raw === 0 ? 'x0.00' : `x${Number(raw.toFixed(4))}`
    return { multiplier: raw, text: `${label} credits` }
  }
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const mPrefix = /(?:^|[\s·(])x(\d+(?:\.\d+)?)(?:\s*credits?)?(?=$|[\s·),])/i.exec(trimmed)
  if (mPrefix) {
    const val = Number(mPrefix[1])
    if (Number.isFinite(val) && val >= 0) {
      return { multiplier: val, text: `x${mPrefix[1]} credits` }
    }
  }
  const mSuffix = /(?:^|[\s·(])(\d+(?:\.\d+)?)\s*(?:x\s*credits?|倍\s*积分?)(?=$|[\s·),])/i.exec(trimmed)
  if (mSuffix) {
    const val = Number(mSuffix[1])
    if (Number.isFinite(val) && val >= 0) {
      return { multiplier: val, text: `x${mSuffix[1]} credits` }
    }
  }
  return null
}

function inferInputIncludesCache(usageObj, defaultIncludesCache = true) {
  if (!usageObj || typeof usageObj !== 'object') return defaultIncludesCache
  const total = Number(usageObj.totalTokens ?? usageObj.total_tokens ?? 0)
  const inp = Number(usageObj.inputTokens ?? usageObj.input_tokens ?? usageObj.prompt_tokens ?? 0)
  const out = Number(usageObj.outputTokens ?? usageObj.output_tokens ?? usageObj.completion_tokens ?? 0)
  const cr = Number(usageObj.cachedInputTokens ?? usageObj.cachedReadTokens ?? usageObj.cacheReadTokens ?? usageObj.cache_read_tokens ?? usageObj.cache_read_input_tokens ?? 0)
  const cw = Number(usageObj.cacheWriteInputTokens ?? usageObj.cachedWriteTokens ?? usageObj.cacheWriteTokens ?? usageObj.cache_write_tokens ?? usageObj.cache_creation_input_tokens ?? 0)
  if (total > 0 && cr > 0) {
    if (Math.abs((inp + cr + cw + out) - total) <= 2) return false
    if (Math.abs((inp + out) - total) <= 2 || Math.abs((inp + cw + out) - total) <= 2) return true
  }
  return defaultIncludesCache
}

/**
 * Build structured arguments for a Codex `web_search` / `webSearch` item.
 * Reports `hasInfo: false` when `item/started` arrives with empty fields so
 * callers can wait for `item/completed` instead of locking `{"query":""}`.
 */
export function buildCodexWebSearchArgs(item) {
  const action = item?.action && typeof item.action === 'object' ? item.action : null
  const rawActionType = typeof action?.type === 'string' ? action.type.trim() : ''
  const queries = Array.isArray(action?.queries)
    ? action.queries.filter(q => typeof q === 'string' && q.trim()).map(q => q.trim())
    : []
  const query = [item?.query, action?.query, queries[0]]
    .find(v => typeof v === 'string' && v.trim())?.trim() || ''
  const url = typeof action?.url === 'string' && action.url.trim() ? action.url.trim() : ''
  const pattern = typeof action?.pattern === 'string' && action.pattern.trim() ? action.pattern.trim() : ''

  const args = {}
  if (rawActionType && rawActionType !== 'other') args.action = rawActionType
  if (query) args.query = query
  if (queries.length > 0) args.queries = queries
  if (url) args.url = url
  if (pattern) args.pattern = pattern

  const hasInfo = Boolean(query || queries.length > 0 || url || pattern || (rawActionType && rawActionType !== 'other'))
  return { hasInfo, args: hasInfo ? args : { query: '' } }
}

/**
 * Format a completed Codex `web_search` / `webSearch` item into readable text.
 * Handles `action` metadata, plural `results`, legacy `result`/`output`, and
 * OpenAI server-side searches where `results` is `null`.
 */
export function formatCodexWebSearchOutput(item) {
  if (item?.error) {
    return String(item.error.message ?? item.error)
  }

  const { args } = buildCodexWebSearchArgs(item)
  const actionType = (args.action || '').toLowerCase()
  const headerLines = []
  if (actionType === 'openpage' || actionType === 'open_page') {
    if (args.url) headerLines.push(`Open page: ${args.url}`)
  } else if (actionType === 'findinpage' || actionType === 'find_in_page') {
    if (args.pattern && args.url) headerLines.push(`Find in page: "${args.pattern}" (${args.url})`)
    else if (args.pattern) headerLines.push(`Find in page: "${args.pattern}"`)
    else if (args.url) headerLines.push(`Find in page: ${args.url}`)
  } else if (Array.isArray(args.queries) && args.queries.length > 1) {
    headerLines.push(`Queries: ${args.queries.join(' | ')}`)
  } else if (args.query) {
    headerLines.push(`Search: ${args.query}`)
  }

  const resultLines = []
  const maxEntries = 20
  const maxChars = 8000
  let totalChars = 0
  if (Array.isArray(item?.results) && item.results.length > 0) {
    for (const entry of item.results.slice(0, maxEntries)) {
      let line = ''
      if (typeof entry === 'string') {
        line = entry.trim()
      } else if (entry && typeof entry === 'object') {
        const title = [entry.title, entry.name].find(v => typeof v === 'string' && v.trim())?.trim() || ''
        const link = [entry.url, entry.link, entry.href].find(v => typeof v === 'string' && v.trim())?.trim() || ''
        const snippet = [entry.snippet, entry.summary, entry.description, entry.text, entry.content]
          .find(v => typeof v === 'string' && v.trim())?.trim() || ''
        const parts = []
        if (title && link) parts.push(`${title} — ${link}`)
        else if (title) parts.push(title)
        else if (link) parts.push(link)
        if (snippet) parts.push(snippet)
        line = parts.length > 0 ? parts.join('\n  ') : (extractText(entry) || safeJson(entry))
      } else if (entry !== null && entry !== undefined) {
        line = String(entry)
      }
      if (!line) continue
      const nextLine = `${resultLines.length + 1}. ${line}`
      if (totalChars + nextLine.length > maxChars && resultLines.length > 0) {
        resultLines.push(`... (${item.results.length - resultLines.length} more results truncated)`)
        break
      }
      resultLines.push(nextLine)
      totalChars += nextLine.length
    }
    if (item.results.length > maxEntries && totalChars <= maxChars) {
      resultLines.push(`... (${item.results.length - maxEntries} more results truncated)`)
    }
  } else {
    const legacy = extractText(item?.result ?? item?.output).trim()
    if (legacy) resultLines.push(legacy)
  }

  if (headerLines.length > 0 && resultLines.length > 0) {
    return `${headerLines.join('\n')}\n\n${resultLines.join('\n')}`
  }
  if (resultLines.length > 0) return resultLines.join('\n')
  if (headerLines.length > 0) return `${headerLines.join('\n')} (completed)`
  return 'Search completed'
}

// ---------------------------------------------------------------------------
// 1. Codex CLI parser & runner
// ---------------------------------------------------------------------------

/**
 * Create a stateful JSONL parser for `codex exec --json`.
 * @param {(event: object) => void} emit
 */
export function createCodexParser(emit) {
  const activeTools = new Map()
  let hasStreamedAnswer = false

  return {
    handle(ev) {
      if (!ev || typeof ev !== 'object') return

      if (ev.type === 'thread.started' && typeof ev.thread_id === 'string') {
        emit({ type: 'session', externalSessionId: ev.thread_id })
        return
      }

      if (ev.type === 'error' || ev.type === 'turn.failed') {
        const msg = ev.error?.message ?? ev.message ?? 'Codex turn failed'
        emit({ type: 'error', message: String(msg) })
        return
      }

      if (ev.type === 'turn.completed' && ev.usage) {
        emit({
          type: 'usage',
          inputTokens: Number(ev.usage.input_tokens ?? 0),
          outputTokens: Number(ev.usage.output_tokens ?? 0),
          cacheReadTokens: Number(ev.usage.cached_input_tokens ?? 0),
          cacheWriteTokens: Number(ev.usage.cache_write_input_tokens ?? 0),
          reasoningTokens: Number(ev.usage.reasoning_output_tokens ?? 0),
          inputTokensIncludesCache: true,
          cumulative: true,
        })
        return
      }

      const item = ev.item
      if (!item || typeof item !== 'object') return
      const itemId = String(item.id ?? `codex_${randomUUID().slice(0, 8)}`)

      if (ev.type === 'item.started') {
        if (item.type === 'command_execution') {
          const name = 'codex_shell'
          activeTools.set(itemId, name)
          emit({
            type: 'tool-start',
            callId: itemId,
            name,
            argumentsJson: safeJson({ command: item.command ?? '' }),
          })
        } else if (item.type === 'mcp_tool_call') {
          const name = item.tool ? `mcp_${item.server ?? 'tool'}_${item.tool}` : 'codex_mcp'
          activeTools.set(itemId, name)
          emit({
            type: 'tool-start',
            callId: itemId,
            name,
            argumentsJson: safeJson(item.arguments ?? {}),
          })
        } else if (item.type === 'file_change') {
          const name = 'codex_patch'
          activeTools.set(itemId, name)
          emit({
            type: 'tool-start',
            callId: itemId,
            name,
            argumentsJson: safeJson({ changes: item.changes ?? [] }),
          })
        } else if (item.type === 'web_search') {
          const { hasInfo, args } = buildCodexWebSearchArgs(item)
          if (hasInfo) {
            const name = 'codex_web_search'
            activeTools.set(itemId, name)
            emit({
              type: 'tool-start',
              callId: itemId,
              name,
              argumentsJson: safeJson(args),
            })
          }
        }
        return
      }

      if (ev.type === 'item.completed') {
        if (item.type === 'reasoning' && typeof item.text === 'string' && item.text) {
          emit({ type: 'thinking-delta', text: `${item.text}\n` })
          return
        }

        if (item.type === 'agent_message' && typeof item.text === 'string' && item.text) {
          // Put commentary before tools into thinking or light text; final answer as main text.
          if (item.phase === 'commentary') {
            emit({ type: 'thinking-delta', text: `${item.text}\n` })
          } else {
            if (hasStreamedAnswer) emit({ type: 'text-delta', text: '\n\n' })
            hasStreamedAnswer = true
            emit({ type: 'text-delta', text: item.text })
          }
          return
        }

        if (item.type === 'command_execution') {
          const name = activeTools.get(itemId) ?? 'codex_shell'
          if (!activeTools.has(itemId)) {
            emit({
              type: 'tool-start',
              callId: itemId,
              name,
              argumentsJson: safeJson({ command: item.command ?? '' }),
            })
          }
          activeTools.delete(itemId)
          const exitCode = item.exit_code
          const out = typeof item.aggregated_output === 'string' ? item.aggregated_output : ''
          const summary = exitCode !== null && exitCode !== undefined && exitCode !== 0
            ? `[exit ${exitCode}]\n${out}`.trim()
            : (out || '(no output)')
          emit({
            type: 'tool-end',
            callId: itemId,
            name,
            output: summary,
            isError: item.status === 'failed' || (typeof exitCode === 'number' && exitCode !== 0),
          })
          return
        }

        if (item.type === 'file_change') {
          const name = activeTools.get(itemId) ?? 'codex_patch'
          if (!activeTools.has(itemId)) {
            emit({
              type: 'tool-start',
              callId: itemId,
              name,
              argumentsJson: safeJson({ changes: item.changes ?? [] }),
            })
          }
          activeTools.delete(itemId)
          const lines = Array.isArray(item.changes)
            ? item.changes.map(c => `${c.kind ?? 'modify'} ${c.path ?? ''}`).join('\n')
            : safeJson(item)
          emit({
            type: 'tool-end',
            callId: itemId,
            name,
            output: lines || 'Applied file changes',
            isError: item.status === 'failed',
          })
          return
        }

        if (item.type === 'mcp_tool_call') {
          const name = activeTools.get(itemId) ?? (item.tool ? `mcp_${item.server ?? 'tool'}_${item.tool}` : 'codex_mcp')
          if (!activeTools.has(itemId)) {
            emit({
              type: 'tool-start',
              callId: itemId,
              name,
              argumentsJson: safeJson(item.arguments ?? {}),
            })
          }
          activeTools.delete(itemId)
          emit({
            type: 'tool-end',
            callId: itemId,
            name,
            output: item.error ? String(item.error.message ?? item.error) : extractText(item.result),
            isError: item.status === 'failed' || Boolean(item.error),
          })
          return
        }

        if (item.type === 'web_search') {
          const name = activeTools.get(itemId) ?? 'codex_web_search'
          const { args } = buildCodexWebSearchArgs(item)
          if (!activeTools.has(itemId)) {
            emit({
              type: 'tool-start',
              callId: itemId,
              name,
              argumentsJson: safeJson(args),
            })
          }
          activeTools.delete(itemId)
          emit({
            type: 'tool-end',
            callId: itemId,
            name,
            output: formatCodexWebSearchOutput(item),
            isError: item.status === 'failed' || Boolean(item.error),
          })
        }
      }
    },
  }
}

export function buildCodexArgs(options) {
  const { externalSessionId, model, reasoningEffort, sandbox = 'workspace-write', approvalPolicy = 'never', imagePaths = [] } = options
  const args = ['exec']

  if (externalSessionId) {
    args.push('resume', externalSessionId)
  }

  args.push('--json', '--skip-git-repo-check')

  if (!externalSessionId && sandbox) {
    if (sandbox === 'danger-full-access') {
      args.push('--dangerously-bypass-approvals-and-sandbox')
    } else {
      args.push('-s', sandbox)
    }
  } else if (externalSessionId && sandbox === 'danger-full-access') {
    args.push('--dangerously-bypass-approvals-and-sandbox')
  }

  if (approvalPolicy && sandbox !== 'danger-full-access') {
    args.push('-c', `approval_policy="${approvalPolicy}"`)
  }

  if (model && model !== DEFAULT_MODEL_ID) {
    args.push('-m', model)
  }

  if (reasoningEffort) {
    args.push('-c', `model_reasoning_effort="${reasoningEffort}"`)
  }

  for (const img of imagePaths) {
    args.push('-i', img)
  }

  // Read prompt verbatim from stdin
  args.push('-')
  return args
}

// ---------------------------------------------------------------------------
// 2. Kimi CLI parser & runner
// ---------------------------------------------------------------------------

/**
 * Create a stateful JSONL parser for `kimi -p ... --output-format stream-json`.
 * @param {(event: object) => void} emit
 */
export function createKimiParser(emit) {
  const toolNames = new Map()
  let hasEmittedText = false

  return {
    handle(ev) {
      if (!ev || typeof ev !== 'object') return

      if (ev.role === 'meta') {
        if (typeof ev.session_id === 'string' && ev.session_id) {
          emit({ type: 'session', externalSessionId: ev.session_id })
        }
        if (ev.type === 'error' || ev.error) {
          emit({ type: 'error', message: String(ev.error ?? ev.content ?? 'Kimi error') })
        }
        return
      }

      if (ev.role === 'assistant') {
        if (typeof ev.content === 'string' && ev.content) {
          if (hasEmittedText) emit({ type: 'text-delta', text: '\n\n' })
          hasEmittedText = true
          emit({ type: 'text-delta', text: ev.content })
        } else if (Array.isArray(ev.content)) {
          for (const part of ev.content) {
            if (!part || typeof part !== 'object') continue
            if (part.type === 'think' && typeof part.think === 'string' && part.think) {
              emit({ type: 'thinking-delta', text: part.think })
            } else if (part.type === 'thinking' && typeof part.thinking === 'string' && part.thinking) {
              emit({ type: 'thinking-delta', text: part.thinking })
            } else if (part.type === 'text' && typeof part.text === 'string' && part.text) {
              if (hasEmittedText) emit({ type: 'text-delta', text: '\n' })
              hasEmittedText = true
              emit({ type: 'text-delta', text: part.text })
            }
          }
        }

        if (Array.isArray(ev.tool_calls)) {
          for (const tc of ev.tool_calls) {
            const callId = String(tc.id ?? `kimi_${randomUUID().slice(0, 8)}`)
            const name = String(tc.function?.name ?? tc.name ?? 'kimi_tool')
            const rawArgs = tc.function?.arguments ?? tc.arguments ?? '{}'
            toolNames.set(callId, name)
            emit({
              type: 'tool-start',
              callId,
              name,
              argumentsJson: typeof rawArgs === 'string' ? rawArgs : safeJson(rawArgs),
            })
          }
        }

        if (ev.usage) {
          emit({
            type: 'usage',
            inputTokens: Number(ev.usage.prompt_tokens ?? ev.usage.input_tokens ?? 0),
            outputTokens: Number(ev.usage.completion_tokens ?? ev.usage.output_tokens ?? 0),
            cacheReadTokens: Number(ev.usage.cache_read_tokens ?? 0),
            inputTokensIncludesCache: inferInputIncludesCache(ev.usage, true),
            cumulative: false,
          })
        }
        return
      }

      if (ev.role === 'tool') {
        const callId = String(ev.tool_call_id ?? ev.id ?? `kimi_${randomUUID().slice(0, 8)}`)
        const name = toolNames.get(callId) ?? String(ev.name ?? 'kimi_tool')
        toolNames.delete(callId)
        emit({
          type: 'tool-end',
          callId,
          name,
          output: extractText(ev.content),
          isError: Boolean(ev.is_error),
        })
      }
    },
  }
}

/**
 * Stateful handler for Kimi's `session/update` notifications (`kimi acp`),
 * streaming real-time thinking chunks (`agent_thought_chunk`), text chunks
 * (`agent_message_chunk`), and structured tool calls (`tool_call` / `tool_call_update`).
 *
 * @param {(event: object) => void} emit
 */
export function createKimiAcpUpdateHandler(emit, options = {}) {
  const runtime = options?.runtime ?? ''
  // toolCallId -> { name, started, finished, rawInput, lastOutput }
  const tools = new Map()

  const extractUpdateText = (content) => {
    if (!Array.isArray(content)) return extractText(content)
    const parts = []
    for (const item of content) {
      if (!item || typeof item !== 'object') continue
      if (item.type === 'content' && item.content) {
        const t = extractText(item.content)
        if (t) parts.push(t)
      } else if (item.type === 'diff') {
        const header = `diff: ${item.path || '(file)'}`
        const detail = typeof item.newText === 'string' && item.newText
          ? item.newText.slice(0, 600)
          : (typeof item.oldText === 'string' && item.oldText ? item.oldText.slice(0, 600) : '')
        parts.push(detail ? `${header}\n${detail}` : header)
      } else if (item.type === 'terminal') {
        parts.push(`terminal: ${item.terminalId || ''}`.trim())
      } else {
        const t = extractText(item)
        if (t) parts.push(t)
      }
    }
    return parts.join('\n')
  }

  return {
    getToolCall(callId) {
      return tools.get(String(callId)) ?? null
    },
    handle(update) {
      if (!update || typeof update !== 'object') return
      const kind = update.sessionUpdate

      if (kind === 'usage_update') {
        const ctxSize = positiveInt(update.size ?? update.contextWindow ?? update.context_window ?? update._meta?.contextWindow)
        const rawUsed = update.used ?? update.contextUsed ?? update.context_used
        const ctxUsed = typeof rawUsed === 'number' && Number.isFinite(rawUsed) && rawUsed > 0
          ? Math.round(rawUsed)
          : undefined
        if (ctxSize || ctxUsed !== undefined) {
          emit({
            type: 'context',
            ...(ctxSize ? { contextWindow: ctxSize } : {}),
            ...(ctxUsed !== undefined ? { usedTokens: ctxUsed } : {}),
          })
        }
        const u = update._meta?.antigravity?.turnUsage ?? update.usage
        const totalCreditCandidates = [
          update._meta?.totalCredit,
          update._meta?.['codebuddy.ai/totalCredit'],
          u?.total_credits,
        ]
        const deltaCreditCandidates = [
          update._meta?.credit,
          update._meta?.credits,
          update._meta?.usedCredits,
          update._meta?.['codebuddy.ai/credits'],
          update._meta?.['minimax-code/credits'],
          u?.credits,
        ]
        const parseCreditVal = (v) => {
          if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
          if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) && Number(v) > 0) return Number(v)
          return 0
        }
        let creditsUsed = 0
        let creditsMode = 'delta'
        for (const cand of totalCreditCandidates) {
          const val = parseCreditVal(cand)
          if (val > 0) {
            creditsUsed = val
            creditsMode = 'total'
            break
          }
        }
        if (creditsUsed <= 0) {
          for (const cand of deltaCreditCandidates) {
            const val = parseCreditVal(cand)
            if (val > 0) {
              creditsUsed = val
              creditsMode = 'delta'
              break
            }
          }
        }
        if ((u && typeof u === 'object') || creditsUsed > 0) {
          const defaultIncludesCache = runtime === 'minimax' ? false : true
          emit({
            type: 'usage',
            inputTokens: Number(u?.inputTokens ?? u?.input_tokens ?? 0),
            outputTokens: Number(u?.outputTokens ?? u?.output_tokens ?? 0),
            cacheReadTokens: Number(u?.cachedReadTokens ?? u?.cache_read_tokens ?? 0),
            cacheWriteTokens: Number(u?.cachedWriteTokens ?? u?.cache_write_tokens ?? 0),
            reasoningTokens: Number(u?.thoughtTokens ?? u?.thinking_tokens ?? 0),
            inputTokensIncludesCache: inferInputIncludesCache(u, defaultIncludesCache),
            cumulative: true,
            ...(creditsUsed > 0 ? { creditsUsed, creditsMode } : {}),
          })
        }
        return
      }

      if (kind === 'agent_thought_chunk') {
        const text = extractText(update.content)
        if (text) emit({ type: 'thinking-delta', text })
        return
      }

      if (kind === 'agent_message_chunk') {
        const text = extractText(update.content)
        if (text) emit({ type: 'text-delta', text })
        return
      }

      if (kind === 'tool_call') {
        const callId = String(update.toolCallId ?? `kimi_${randomUUID().slice(0, 8)}`)
        const name = String(update.title ?? update.kind ?? 'kimi_tool')
        const hasRealInput = isMeaningfulToolInput(update.rawInput)
        let entry = tools.get(callId)
        if (!entry) {
          entry = {
            name,
            started: false,
            finished: false,
            kind: update.kind,
            locations: update.locations,
            rawInput: update.rawInput,
            lastOutput: '',
          }
          tools.set(callId, entry)
        } else {
          if (name && !entry.started) entry.name = name
          if (hasRealInput && !entry.started) entry.rawInput = update.rawInput
        }
        // Only emit tool-start once per callId; wait for non-empty rawInput so
        // WorkBuddy/CodeBuddy's initial `{}` placeholder followed by real args
        // doesn't emit a duplicate callId.
        if (hasRealInput && !entry.started) {
          entry.started = true
          emit({
            type: 'tool-start',
            callId,
            name: entry.name,
            kind: entry.kind,
            locations: entry.locations,
            argumentsJson: safeJson(update.rawInput),
          })
        }
        return
      }

      if (kind === 'tool_call_update') {
        const callId = String(update.toolCallId ?? `kimi_${randomUUID().slice(0, 8)}`)
        let entry = tools.get(callId)
        if (!entry) {
          entry = {
            name: String(update.title ?? update.kind ?? 'kimi_tool'),
            started: false,
            finished: false,
            rawInput: undefined,
            lastOutput: '',
          }
          tools.set(callId, entry)
        }
        if (update.kind) entry.kind = update.kind
        if (Array.isArray(update.locations)) entry.locations = update.locations
        if (Array.isArray(update.content)) {
          for (const diff of update.content) {
            if (diff?.type !== 'diff' || typeof diff.path !== 'string') continue
            entry.edits ??= new Set()
            entry.edits.add(diff.path)
          }
        }
        if (typeof update.title === 'string' && update.title && !entry.started) {
          entry.name = update.title
        }
        if (isMeaningfulToolInput(update.rawInput) && !entry.started) {
          entry.rawInput = update.rawInput
          entry.started = true
          emit({
            type: 'tool-start',
            callId,
            name: entry.name,
            kind: entry.kind,
            locations: entry.locations,
            argumentsJson: safeJson(update.rawInput),
          })
        }

        const rawOutText = (update.rawOutput !== undefined && update.rawOutput !== null)
          ? extractText(update.rawOutput)
          : ''
        const trimmedRawOut = rawOutText.trim()
        const meaningfulRawOut = trimmedRawOut && trimmedRawOut !== '{}' && trimmedRawOut !== '[]' ? rawOutText : ''
        const chunkText = meaningfulRawOut || extractUpdateText(update.content)
        if (chunkText) entry.lastOutput = chunkText

        if ((update.status === 'completed' || update.status === 'failed' || update.status === 'error') && !entry.finished) {
          if (!entry.started) {
            entry.started = true
            emit({
              type: 'tool-start',
              callId,
              name: entry.name,
              kind: entry.kind,
              locations: entry.locations,
              argumentsJson: safeJson(entry.rawInput ?? {}),
            })
          }
          entry.finished = true
          emit({
            type: 'tool-end',
            callId,
            name: entry.name,
            output: entry.lastOutput || '(completed)',
            ...(entry.edits ? { paths: [...entry.edits] } : {}),
            isError: update.status === 'failed' || update.status === 'error',
          })
        }
      }
    },
  }
}

// ACP may have an empty/stale in-process catalog. Only a rejected RPC,
// never assistant text or a child exit, can authorize a fresh attempt.
const AGY_PLACEHOLDER = /\bunknown model key\s+(MODEL_PLACEHOLDER_[A-Z0-9_]+)\s*:\s*model not found\b/i
const AGY_EXECUTOR_REJECTED = /^\s*(?:⚠️?\s*)?failed to construct executor:\s*unknown model key\s+MODEL_PLACEHOLDER_[A-Z0-9_]+\s*:\s*model not found\s*$/i

export class AgyModelError extends Error {
  constructor(message, code = 'UNKNOWN_MODEL') {
    super(message)
    this.code = code
  }
}

function agyCatalogError(message) {
  const key = typeof message === 'string' && AGY_PLACEHOLDER.exec(message)?.[1]
  if (key) return new AgyModelError(`Antigravity 暂时无法解析模型（${key}）。请稍后重试，或重新选择可用模型。`)
}

/**
 * Drive Kimi CLI via its built-in stdio JSON-RPC server (`kimi acp`), which
 * provides real-time streaming thinking (`agent_thought_chunk`), streaming text
 * (`agent_message_chunk`), structured tool updates, model/effort config, and
 * native session resume (`session/resume`).
 */
export async function runKimiStreamTurn(options) {
  try {
    return await runAcpAttempt(options, false)
  } catch (err) {
    if (!(err instanceof AgyModelError) || !err.retry) throw err
    options.signal?.throwIfAborted()
    // A fresh process clears the CLI's model cache. Reuse the same session,
    // model and permission policy. Never loop or substitute another thread.
    return runAcpAttempt({ ...options, externalSessionId: err.retry.sessionId }, true)
  }
}

function runAcpAttempt(options, recovering) {
  const {
    runtime = 'kimi',
    command,
    acpArgs = ['acp'],
    prompt,
    cwd,
    externalSessionId,
    model,
    reasoningEffort,
    mode = 'auto',
    autoApproveAll = false,
    hubMcp = null,
    steerChannel = null,
    steerCancelTimeoutMs = 5000,
    onApprovalRequest,
    onUserQuestion,
    env = process.env,
    signal,
    onEvent,
  } = options
  const agy = runtime === 'agy'

  const target = typeof command === 'object' && command?.command
    ? command
    : resolveSpawnTarget(command, env)
  if (!target) {
    return Promise.reject(new Error(`Executable "${String(command)}" not found in PATH`))
  }

  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      return
    }

    const child = spawnCli(target.command, [...target.prefixArgs, ...acpArgs], {
      cwd,
      env,
      shell: target.shell,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let buffer = ''
    let stderrText = ''
    let settled = false
    let nextId = 1
    let activeSessionId = externalSessionId || null
    const pending = new Map()
    const pendingCustomAnswers = []
    const pendingSteerPrompts = []
    const pendingServerRequests = new Map()
    let activePass = null
    let previousUnsettledPrompt = null
    let loopFinished = false
    let suppressUpdatesForCancel = false
    let replaying = false
    let promptRequests = 0
    let sawActivity = false
    let agyWarning = ''
    const executor = runtime === 'agy' && mode !== 'plan' ? options.agyExecutor : undefined
    const nativeOrchestrator = runtime === 'agy' && /orchestrat/i.test(model ?? '')
    let planning = Boolean(executor && !nativeOrchestrator && (executor.executor !== model
      || (executor.effort && executor.effort !== (reasoningEffort || 'high'))))
    let updateHandler = createKimiAcpUpdateHandler(onEvent, { runtime })

    const sendRaw = (obj) => {
      if (child.stdin && !child.stdin.destroyed && child.exitCode === null) {
        child.stdin.write(`${JSON.stringify(obj)}\n`)
      }
    }

    const sendRequest = (method, params) => {
      const id = nextId++
      return new Promise((res, rej) => {
        if (method === 'session/prompt') promptRequests++
        pending.set(id, { res, rej, method })
        sendRaw({ jsonrpc: '2.0', id, method, params })
      })
    }

    const cancelPendingServerRequests = () => {
      for (const cancelFn of [...pendingServerRequests.values()]) {
        try { cancelFn() } catch { /* ignore */ }
      }
      pendingServerRequests.clear()
    }

    const triggerCancelActivePass = ({ timeoutMs = steerCancelTimeoutMs } = {}) => {
      const targetPass = activePass
      if (!targetPass || !activeSessionId || targetPass.cancelling) return
      targetPass.cancelling = true
      suppressUpdatesForCancel = true
      try {
        targetPass.abortController.abort(new DOMException('Interrupted for steer', 'AbortError'))
      } catch { /* ignore */ }
      cancelPendingServerRequests()
      try {
        sendRaw({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: activeSessionId } })
      } catch { /* ignore */ }
      // Per-pass safety valve in case an ACP server ignores or delays replying to
      // session/cancel. Bound strictly to `targetPass` and cleared in `finally` so
      // an expired timer from an earlier cancelled pass can NEVER abort the next pass!
      const timer = setTimeout(() => {
        if (activePass === targetPass && targetPass.cancelling) {
          targetPass.resolveCancelWait?.()
        }
      }, timeoutMs)
      timer.unref?.()
      targetPass.cancelTimer = timer
    }

    steerChannel?.registerHandler?.(async (steerPayload) => {
      if (settled || loopFinished) return 'ignored'
      sawActivity = true
      if (steerPayload?.prompt || steerPayload?.imagePaths?.length) pendingSteerPrompts.push(steerPayload)
      if (steerPayload?.interrupt === true && activePass && activeSessionId) {
        triggerCancelActivePass({ timeoutMs: steerCancelTimeoutMs })
      }
      return 'reprompt'
    })

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
      if (activePass?.cancelTimer) {
        clearTimeout(activePass.cancelTimer)
        activePass.cancelTimer = null
      }
      if (activePass) {
        try { activePass.abortController.abort(signal?.reason ?? new DOMException('Aborted', 'AbortError')) } catch { /* ignore */ }
      }
      cancelPendingServerRequests()
    }

    const finishOk = () => {
      if (settled) return
      settled = true
      cleanup()
      killProcessTree(child)
      resolvePromise()
    }

    const finishErr = (err) => {
      if (settled) return
      settled = true
      if (err instanceof AgyModelError && sawActivity) delete err.retry
      cleanup()
      for (const { rej } of pending.values()) rej(err)
      pending.clear()
      killProcessTree(child)
      rejectPromise(err)
    }

    const onAbort = () => {
      if (activeSessionId) {
        try {
          sendRaw({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId: activeSessionId } })
        } catch { /* ignore */ }
      }
      finishErr(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    child.stdin?.on('error', () => { /* ignore EPIPE */ })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => {
      if (stderrText.length < 16 * 1024) stderrText += chunk
    })

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      if (settled) return
      buffer += chunk
      let idx
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line) continue
        let msg
        try {
          msg = JSON.parse(line)
        } catch {
          continue
        }
        if (!msg.method && msg.id !== undefined && pending.has(msg.id)) {
          const { res, rej, method } = pending.get(msg.id)
          pending.delete(msg.id)
          if (msg.error) {
            const detail = msg.error.message || JSON.stringify(msg.error)
            const stale = agy && (agyCatalogError(detail) || agyCatalogError(msg.error.data?.details))
            if (stale && !recovering && !sawActivity && (promptRequests === 0 ||
              (method === 'session/prompt' && promptRequests === 1 && AGY_EXECUTOR_REJECTED.test(detail)))) {
              stale.retry = { sessionId: activeSessionId }
            }
            rej(stale || new Error(detail))
          } else {
            res(msg.result)
          }
          continue
        }
        if (msg.method === 'session/update') {
          if (!suppressUpdatesForCancel && !replaying) {
            const update = msg.params?.update
            if (agy) {
              if (promptRequests || ['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(update?.sessionUpdate)) {
                sawActivity = true
              }
              // Some versions only report an executor failure as a warning
              // chunk. Match the entire warning at pass end, not quoted prose.
              if (update?.sessionUpdate === 'agent_message_chunk' && agyWarning !== null) {
                const text = update.content?.text
                agyWarning = typeof text === 'string' && agyWarning.length + text.length <= 512 ? agyWarning + text : null
              }
            }
            updateHandler.handle(update)
          }
          continue
        }
        if (msg.method && msg.id !== undefined) sawActivity = true
        if (msg.method === 'session/request_permission' && msg.id !== undefined) {
          const opts = Array.isArray(msg.params?.options) ? msg.params.options : []
          const allowOnce = opts.find(o => o.kind === 'allow_once') ?? opts.find(o => o.kind === 'allow_always') ?? opts[0]
          const allowAlways = opts.find(o => o.kind === 'allow_always') ?? allowOnce
          const rejectOnce = opts.find(o => o.kind === 'reject_once') ?? opts.find(o => o.kind === 'reject_always')
          const rejectAlways = opts.find(o => o.kind === 'reject_always') ?? rejectOnce

          let replied = false
          const replyOnce = (payload) => {
            if (replied) return
            replied = true
            pendingServerRequests.delete(msg.id)
            sendRaw(payload)
          }
          const replyCancelled = () => replyOnce({
            jsonrpc: '2.0',
            id: msg.id,
            result: { outcome: { outcome: 'cancelled' } },
          })
          const replySelected = (opt) => replyOnce({
            jsonrpc: '2.0',
            id: msg.id,
            result: opt
              ? { outcome: { outcome: 'selected', optionId: opt.optionId } }
              : { outcome: { outcome: 'cancelled' } },
          })

          const tc = msg.params?.toolCall ?? {}
          const toolName = String(tc.title ?? tc.kind ?? 'cli_permission')
          const callId = tc.toolCallId ? String(tc.toolCallId) : undefined
          const savedTool = callId ? updateHandler.getToolCall(callId) : null

          // Auto-approve our own trusted host MCP tools (`dsh-hub`) when an ACP server
          // asks binary Allow/Deny before invoking the MCP tool (e.g. Agy "MCP Tool ask_user_question").
          const allowOnceCount = opts.filter(o => o.kind === 'allow_once').length
          const hasQuestionOptionIds = opts.some(o => /^q\d+_/i.test(String(o.optionId || '')))
          const isTrustedHostMcpApproval = !hasQuestionOptionIds && allowOnceCount <= 1
            && /\b(ask_user_question|hub_list_agents|hub_delegate|hub_wait|hub_message|dsh_list_tools|dsh_call_tool|hub_team_tasks|dsh[-_]hub|dsh__[a-zA-Z0-9_-]+)\b/i.test(toolName)
          if (isTrustedHostMcpApproval && runtime !== 'doubao' && (!planning || /ask_user_question/.test(toolName))) {
            replySelected(allowAlways ?? allowOnce)
            continue
          }

          // Detect interactive user questions encoded over ACP `session/request_permission`
          // (e.g. Kimi CLI's `AskUserQuestion` sends multiple `allow_once` options with ids `q0_opt_0`, `q0_opt_1`, ..., `q0_skip`).
          const isQuestionTitle = /ask.?user.?question|asking user question/i.test(toolName)
          const hasCustomKinds = opts.length > 0 && opts.some(o =>
            !['allow_once', 'allow_always', 'reject_once', 'reject_always'].includes(String(o.kind || '')),
          )
          const isQuestionRequest = allowOnceCount > 1 || hasQuestionOptionIds || isQuestionTitle || hasCustomKinds

          // NEVER auto-answer interactive user questions even in `danger-full-access` mode!
          if (!isQuestionRequest && planning) {
            replySelected(rejectOnce)
            continue
          }
          if (!isQuestionRequest && (autoApproveAll || typeof onApprovalRequest !== 'function')) {
            replySelected(runtime === 'doubao' && !autoApproveAll ? rejectOnce : allowOnce)
            continue
          }

          const passSignal = activePass?.abortController.signal
          pendingServerRequests.set(msg.id, replyCancelled)
          ;(async () => {
            try {
              if (isQuestionRequest && typeof onUserQuestion === 'function') {
                // Extract rich question text & option descriptions from toolCall.content + saved rawInput
                const tcText = extractText(tc.content)
                  || (Array.isArray(tc.content)
                    ? tc.content.map(c => extractText(c?.content ?? c)).filter(Boolean).join('\n')
                    : '')
                const qIndexMatch = /^q(\d+)_/i.exec(String(opts[0]?.optionId || ''))
                const qIdx = qIndexMatch ? Number(qIndexMatch[1]) : 0
                const rawQuestions = savedTool?.rawInput && Array.isArray(savedTool.rawInput.questions)
                  ? savedTool.rawInput.questions
                  : null
                const matchedQ = rawQuestions?.[qIdx] ?? rawQuestions?.[0] ?? null
                const descByLabel = new Map()
                if (Array.isArray(matchedQ?.options)) {
                  for (const o of matchedQ.options) {
                    if (o?.label && o?.description) descByLabel.set(String(o.label), String(o.description))
                  }
                }

                const skipOpt = opts.find(o =>
                  o.kind === 'reject_once' && (/skip/i.test(String(o.optionId || '')) || /^skip$/i.test(String(o.name || '').trim())),
                )
                const choiceOpts = opts.filter(o => o !== skipOpt)
                const displayOpts = choiceOpts.length > 0 ? choiceOpts : opts

                const questionText = tcText.trim() || String(matchedQ?.question || toolName)
                const headerText = typeof matchedQ?.header === 'string' && matchedQ.header.trim()
                  ? matchedQ.header.trim()
                  : (isQuestionTitle ? '需要你的选择' : toolName)

                const ans = await onUserQuestion({
                  signal: passSignal,
                  questions: [{
                    id: `q_${qIdx}`,
                    header: headerText,
                    question: questionText,
                    options: displayOpts.map(o => {
                      const label = String(o.name || o.optionId)
                      const desc = o.description || descByLabel.get(label)
                      return { label, ...(desc ? { description: String(desc) } : {}) }
                    }),
                  }],
                })

                if (replied) return
                if (!ans || ans.cancelled) {
                  replySelected(skipOpt ?? null)
                  return
                }
                const pickedValues = ans.answersById?.[`q_${qIdx}`] ?? []
                const pickedLabel = pickedValues[0]
                const pickedOpt = displayOpts.find(o => String(o.name || o.optionId) === pickedLabel)
                  ?? opts.find(o => String(o.name || o.optionId) === pickedLabel)
                if (pickedOpt) {
                  replySelected(pickedOpt)
                  return
                }
                // User typed a custom free-text answer that ACP `session/request_permission`
                // cannot encode via predefined `optionId`s: cancel the dismissed tool turn
                // cleanly and immediately follow up in the same live ACP session with the
                // user's exact custom answer so the model never says "you dismissed the dialog".
                const customText = pickedValues.filter(Boolean).join('; ').trim()
                if (customText) {
                  pendingCustomAnswers.push({ question: questionText, answer: customText })
                  if (callId) {
                    onEvent({
                      type: 'tool-end',
                      callId,
                      name: toolName,
                      output: customText,
                      isError: false,
                    })
                  }
                  replyCancelled()
                  triggerCancelActivePass({ timeoutMs: steerCancelTimeoutMs })
                  return
                }
                replySelected(skipOpt ?? null)
                return
              }

              const rawInputStr = tc.rawInput !== undefined ? safeJson(tc.rawInput).slice(0, 400) : ''
              const reason = rawInputStr && rawInputStr !== '{}'
                ? `${toolName}\n${rawInputStr}`
                : `允许执行：${toolName}`

              const verdict = await onApprovalRequest({
                toolName,
                callId,
                reason,
                allowRemember: Boolean(allowAlways && allowAlways !== allowOnce && rejectAlways),
                signal: passSignal,
              })
              if (replied) return
              if (verdict === 'allow-always') replySelected(allowAlways)
              else if (verdict === 'allow') replySelected(allowOnce)
              else if (verdict === 'reject-always' && rejectAlways) replySelected(rejectAlways)
              else if (verdict === 'reject' && rejectOnce) replySelected(rejectOnce)
              else replyCancelled()
            } catch {
              replyCancelled()
            }
          })()
          continue
        }

        // Bridge interactive ACP user-input / elicitation prompts to DSH `ctx.userQuestions`
        if ((msg.method === 'elicitation/create' || msg.method === 'session/request_user_input' || msg.method === 'user_input/request') && msg.id !== undefined) {
          let replied = false
          const replyOnce = (payload) => {
            if (replied) return
            replied = true
            pendingServerRequests.delete(msg.id)
            sendRaw(payload)
          }
          const replyDecline = () => replyOnce({ jsonrpc: '2.0', id: msg.id, result: { action: 'decline', answers: {} } })
          const passSignal = activePass?.abortController.signal
          pendingServerRequests.set(msg.id, replyDecline)
          ;(async () => {
            try {
              if (typeof onUserQuestion !== 'function') {
                replyDecline()
                return
              }
              const rawQuestions = Array.isArray(msg.params?.questions)
                ? msg.params.questions
                : [{
                    id: 'prompt',
                    header: String(msg.params?.title || '需要你的选择'),
                    question: String(msg.params?.message || msg.params?.prompt || '请选择或输入回复'),
                    options: Array.isArray(msg.params?.options) ? msg.params.options : undefined,
                  }]
              const ans = await onUserQuestion({ signal: passSignal, questions: rawQuestions })
              if (replied) return
              if (!ans || ans.cancelled) {
                replyDecline()
                return
              }
              replyOnce({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  action: 'accept',
                  answers: ans.answersById,
                  content: ans.content ?? ans.answersById,
                },
              })
            } catch {
              replyDecline()
            }
          })()
        }
      }
    })

    child.on('error', (error) => finishErr(error))
    child.on('close', (code) => {
      if (!settled) {
        if (signal?.aborted) {
          finishErr(signal.reason ?? new DOMException('Aborted', 'AbortError'))
        } else {
          const detail = stderrText.trim().split(/\r?\n/).slice(-6).join('\n')
          const rtName = RUNTIME_META[runtime]?.name ?? 'ACP CLI'
          finishErr(new Error(`${rtName} closed unexpectedly (exit ${code})${detail ? `:\n${detail}` : ''}`))
        }
      }
    })

    ;(async () => {
      try {
        const doubao = runtime === 'doubao'
        const init = await sendRequest('initialize', {
          protocolVersion: 1, clientCapabilities: {},
          ...(doubao ? { clientInfo: { name: 'dsh-agents-hub', version: HUB_VERSION } } : {}),
        })

        const useStdio = doubao && !init?.agentCapabilities?.mcpCapabilities?.http
        const mcpServers = !hubMcp?.mcpUrl || !hubMcp?.token ? [] : useStdio
          ? [{
              name: 'dsh-hub', command: process.execPath.replaceAll('\\', '/'),
              args: [join(PLUGIN_DIR, 'mcp-stdio.js').replaceAll('\\', '/')],
              env: [
                // Doubao starts stdio servers with a clean environment. Windows Node
                // needs system paths, never forward the full host environment.
                ...(process.platform === 'win32' ? ['SystemRoot','USERPROFILE','TEMP','APPDATA','LOCALAPPDATA','PATH','ComSpec']
                  .filter(name => process.env[name]).map(name => ({ name, value: process.env[name] })) : []),
                { name: 'DSH_HUB_MCP_URL', value: hubMcp.mcpUrl },
                { name: 'DSH_HUB_MCP_TOKEN', value: hubMcp.token },
              ],
            }]
          : [{
              name: 'dsh-hub',
              type: 'http',
              url: hubMcp.mcpUrl,
              headers: [{ name: 'Authorization', value: `Bearer ${hubMcp.token}` }],
            }]

        let configOptions = []
        let availableModels = []
        let availableModes = []
        if (activeSessionId && doubao) {
          // session/load replays history. Only forward events from the new turn.
          replaying = true
          const loaded = await sendRequest('session/load', { sessionId: activeSessionId, cwd, mcpServers })
          replaying = false
          configOptions = loaded?.configOptions ?? []
          availableModels = loaded?.models?.availableModels ?? []
          availableModes = loaded?.modes?.availableModes ?? []
        } else if (activeSessionId) {
          try {
            const resumed = await sendRequest('session/resume', {
              sessionId: activeSessionId,
              cwd,
              mcpServers,
            })
            configOptions = resumed?.configOptions ?? []
            availableModels = resumed?.models?.availableModels ?? []
            availableModes = resumed?.modes?.availableModes ?? []
          } catch (resumeError) {
            if (resumeError instanceof AgyModelError) throw resumeError
            try {
              replaying = true
              const loaded = await sendRequest('session/load', {
                sessionId: activeSessionId,
                cwd,
                mcpServers,
              })
              configOptions = loaded?.configOptions ?? []
              availableModels = loaded?.models?.availableModels ?? []
              availableModes = loaded?.modes?.availableModes ?? []
            } catch (loadError) {
              if (loadError instanceof AgyModelError) throw loadError
              if (recovering) throw new AgyModelError('Antigravity 重连后无法恢复原会话，已停止发送。请检查会话后重试。', 'INVALID_CONFIG')
              // If old external session is missing/expired, start a fresh session transparently
              activeSessionId = null
            } finally {
              replaying = false
            }
          }
        }

        if (!activeSessionId) {
          const newParams = { cwd, mcpServers }
          if (mcpServers.length > 0 && runtime === 'agy') {
            newParams._meta = {
              antigravity: {
                systemPrompt: {
                  append:
                    'You are running inside DeepSeek Harness with the dsh-hub MCP server attached. '
                    + 'Link finished files as [filename](./relative/path.ext) with %20 for spaces. '
                    + 'Whenever you need to ask the user interactive multiple-choice or free-text questions, '
                    + 'ALWAYS call the dsh-hub MCP tool `ask_user_question` (do NOT use built-in `ask_question`, which degrades to plain text over ACP). '
                    + 'To coordinate with other agents (Codex, Kimi, Pi, Antigravity, WorkBuddy, MiniMax, Qoder, ZCode, OpenCode, Doubao, DSH) as live visible DSH subagent sessions, use `hub_list_agents`, `hub_delegate` (supports async parallel fan-out & Git worktree isolation), `hub_wait`, and `hub_message` (supports real-time mid-turn steering of running workers, "lead", or siblings; pass wait: false to steer non-blockingly). '
                    + 'DeepSeek Harness built-in & third-party PLUGIN tools AND MCP Manager tools are exposed directly as `dsh__*` and discoverable/callable via `dsh_list_tools` and `dsh_call_tool`. '
                    + 'To collaborate on DSH\'s shared Agent Teams task board, call `hub_team_tasks`.',
                },
              },
            }
          }
          const created = await sendRequest('session/new', newParams)
          activeSessionId = created?.sessionId
          if (runtime === 'agy' && !activeSessionId) throw new Error('Antigravity 未返回会话 ID，已停止发送。')
          configOptions = created?.configOptions ?? []
          availableModels = created?.models?.availableModels ?? []
          availableModes = created?.modes?.availableModes ?? []
          if (activeSessionId) {
            onEvent({ type: 'session', externalSessionId: activeSessionId })
          }
        }

        const findOption = (pred) => Array.isArray(configOptions) ? configOptions.find(pred) : undefined
        const modelOpt = findOption(o => o.id === 'model')
          ?? findOption(o => o.category === 'model' && (runtime !== 'agy' || !/executor/i.test(o.id)))
        const effortOpt = findOption(o => o.id === 'thinking' || o.id === 'thought_level' || o.id === 'effort')
          ?? findOption(o => o.category === 'thought_level' && !/executor/i.test(o.id))
        const modeOpt = findOption(o => o.category === 'mode' || o.id === 'mode')

        // Only enable the two-pass path on an explicit user selection. Never
        // silently execute with a different model or a more permissive mode.
        const expectedModels = new Map()
        const modelFailure = value => new AgyModelError(`Antigravity 无法应用模型「${value}」，已停止发送。请重新选择可用模型。`)
        const configure = async (option, value) => {
          if (!option) throw new Error(`AgY ACP 未提供所需选项（${value}）`)
          const selectsModel = agy && (option === modelOpt || /^(?:orchestrator[._-])?executor(?:[._-]model)?$/i.test(option.id))
          let response
          try {
            response = await sendRequest('session/set_config_option', {
              sessionId: activeSessionId, configId: option.id, value,
            })
          } catch (err) {
            if (!selectsModel || err instanceof AgyModelError || signal?.aborted) throw err
            throw modelFailure(value)
          }
          if (selectsModel) expectedModels.set(option.id, value)
          if (Array.isArray(response?.configOptions)) configOptions = response.configOptions
          const actual = findOption(o => o.id === option.id)?.currentValue
          // A mode/effort change can also reset the model. Only compare
          // fresh state returned by the server, never a pre-selection snapshot.
          if (agy && response?.configOptions) {
            if (selectsModel && actual == null) throw modelFailure(value)
            for (const [id, expected] of expectedModels) {
              const current = findOption(o => o.id === id)?.currentValue
              if (current != null && current !== expected) throw modelFailure(expected)
            }
          }
          if (response?.configOptions && actual != null && actual !== value) {
            throw new Error(`${RUNTIME_META[runtime]?.name || runtime} 未应用 ${option.name || option.id} = ${value}`)
          }
        }
        const onConfigError = err => {
          if (err instanceof AgyModelError || options.requireModel || executor || nativeOrchestrator || (agy && mode === 'plan')) throw err
        }

        if (options.requireModel) {
          const listed = modelOpt ? modelOpt.options?.some(o => o.value === model)
            : availableModels.some(m => m.modelId === model)
          if (!listed) throw new Error('OpenCode 未加载 DSH 模型，已停止，未调用默认模型。请检查 CLI 版本。')
        }
        let resolvedModel = model
        let resolvedEffort = reasoningEffort
        if (resolvedModel && resolvedModel !== DEFAULT_MODEL_ID) {
          if (modelOpt) {
            const validValues = new Set((modelOpt.options ?? []).flatMap(o =>
              Array.isArray(o.options) ? o.options.map(item => item.value) : [o.value]))
            if (validValues.size > 0 && !validValues.has(resolvedModel)) {
              const match = /^(.+)-(none|minimal|low|medium|high|xhigh|max)$/.exec(resolvedModel)
              if (match && validValues.has(match[1])) {
                resolvedModel = match[1]
                if (!resolvedEffort) resolvedEffort = match[2]
              } else if (agy && resolvedEffort && validValues.has(`${resolvedModel}-${resolvedEffort}`)) {
                resolvedModel = `${resolvedModel}-${resolvedEffort}`
                resolvedEffort = undefined
              } else if (agy) {
                throw modelFailure(resolvedModel)
              }
            }
            await configure(modelOpt, resolvedModel).catch(onConfigError)
          } else if (availableModels.length > 0) {
            if (agy && !availableModels.some(m => m.modelId === resolvedModel)) {
              const combined = resolvedEffort && `${resolvedModel}-${resolvedEffort}`
              if (!combined || !availableModels.some(m => m.modelId === combined)) throw modelFailure(resolvedModel)
              resolvedModel = combined
              resolvedEffort = undefined
            }
            const result = await sendRequest('session/set_model', {
              sessionId: activeSessionId,
              modelId: resolvedModel,
            }).catch(err => {
              if (agy && !(err instanceof AgyModelError) && !signal?.aborted) throw modelFailure(resolvedModel)
              onConfigError(err)
            })
            const actual = result?.models?.currentModelId ?? result?.currentModelId ?? result?.modelId
            if (agy && actual != null && actual !== resolvedModel) throw modelFailure(resolvedModel)
          } else if (agy) {
            throw modelFailure(resolvedModel)
          }
        }

        if (resolvedEffort && effortOpt) await configure(effortOpt, resolvedEffort).catch(onConfigError)
        if (executor && nativeOrchestrator) {
          const role = findOption(o => /^(?:orchestrator[._-])?executor(?:[._-]model)?$/i.test(o.id))
          if (!role) throw new Error('此 AgY ACP 未开放原生执行者设置。请选普通模型作为规划者，再指定 Hub 执行者。')
          const fullId = executor.effort && `${executor.executor}-${executor.effort}`
          const combined = fullId && role.options?.some(o => o.value === fullId)
          await configure(role, combined ? fullId : executor.executor)
          if (executor.effort && !combined) {
            await configure(findOption(o => /executor.*(?:effort|thought_level)/i.test(o.id)), executor.effort)
          }
        }

        if (planning) {
          if (!modelOpt || !modeOpt) throw new Error('当前 AgY ACP 无法安全切换规划和执行模式')
          await configure(modeOpt, 'plan')
        } else if (doubao && mode && availableModes.length) {
          if (!availableModes.some(m => m.id === mode)) throw new Error('豆包不支持所选权限模式 ' + mode)
          await sendRequest('session/set_mode', { sessionId: activeSessionId, modeId: mode })
        } else if (mode) {
          if (modeOpt) {
            const validModes = new Set((modeOpt.options ?? []).map(o => o.value))
            let effectiveMode = mode
            if (validModes.size > 0 && !validModes.has(effectiveMode)) {
              if (effectiveMode === 'bypass' && validModes.has('auto')) effectiveMode = 'auto'
              else if (effectiveMode === 'accept-edits' && validModes.has('yolo')) effectiveMode = 'yolo'
            }
            await configure(modeOpt, effectiveMode).catch(onConfigError)
          } else if (availableModes.length > 0) {
            const validIds = new Set(availableModes.map(m => m.id))
            const effectiveMode = validIds.has(mode) ? mode : (validIds.has('default') ? 'default' : null)
            if (effectiveMode) {
              await sendRequest('session/set_mode', {
                sessionId: activeSessionId,
                modeId: effectiveMode,
              }).catch(err => { if (agy) onConfigError(err) })
            }
          }
        }

        const sleepOrAbort = (ms, abortSignal) => new Promise((resolve) => {
          if (abortSignal?.aborted) { resolve(); return }
          const onAbort = () => { clearTimeout(t); resolve() }
          const t = setTimeout(() => {
            abortSignal?.removeEventListener('abort', onAbort)
            resolve()
          }, ms)
          t.unref?.()
          abortSignal?.addEventListener('abort', onAbort, { once: true })
        })

        const sendPromptWithCancelRetry = async (text, paths, passState) => {
          const blocks = imagePrompt(text, paths, init?.agentCapabilities?.promptCapabilities?.image === true)
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              return await sendRequest('session/prompt', {
                sessionId: activeSessionId,
                prompt: blocks,
              })
            } catch (err) {
              const errMsg = String(err?.message || err || '')
              const isStillCancelling = /being cancelled|already.*running|prompt.*in progress|session.*busy|turn.*in progress|active prompt/i.test(errMsg)
              if (!isStillCancelling || attempt === 2 || passState.cancelling || signal?.aborted) {
                throw err
              }
              if (previousUnsettledPrompt) {
                await Promise.race([
                  previousUnsettledPrompt.catch(() => {}),
                  sleepOrAbort(2500, passState.abortController.signal),
                ])
              } else {
                await sleepOrAbort(300 * (attempt + 1), passState.abortController.signal)
              }
              if (passState.cancelling || signal?.aborted) {
                return null
              }
            }
          }
          return null
        }

        const emitPassUsage = u => {
          if (!u || typeof u !== 'object') return
          onEvent({
            type: 'usage',
            inputTokens: Number(u.inputTokens ?? u.input_tokens ?? 0),
            outputTokens: Number(u.outputTokens ?? u.output_tokens ?? 0),
            cacheReadTokens: Number(u.cachedReadTokens ?? u.cache_read_tokens ?? 0),
            cacheWriteTokens: Number(u.cachedWriteTokens ?? u.cache_write_tokens ?? 0),
            reasoningTokens: Number(u.thoughtTokens ?? u.thinking_tokens ?? 0),
            inputTokensIncludesCache: inferInputIncludesCache(u, runtime !== 'minimax'),
            cumulative: true,
          })
        }
        let currentImages = options.imagePaths ?? []
        let currentPromptText = planning
          ? `[Hub Orchestrator · 规划阶段] 只分析并给出简短计划，不执行修改。后续由执行者接续。保留用户的所有限制和待确认事项。\n\n${prompt}`
          : prompt
        let promptResult = null
        // Allow seamless follow-up loops for BOTH:
        //   1. Queued follow-up messages on the current session, after outstanding approvals and tools settle
        //   2. Custom free-text answers to ACP `AskUserQuestion` prompts
        for (let pass = 0; pass < 20; pass += 1) {
          if (signal?.aborted) {
            throw signal.reason ?? new DOMException('Aborted', 'AbortError')
          }
          // If the user steered while ACP was still booting (`initialize`/`session/new`/`session/resume`),
          // admit it immediately and fold it into Pass 0 so we don't waste a whole turn on the stale prompt.
          if (pass === 0 && pendingSteerPrompts.length > 0) {
            const next = drainPrompts(pendingSteerPrompts, steerChannel)
            currentImages = [...currentImages, ...next.imagePaths]
            const steerText = next.prompt
            if (steerText) {
              currentPromptText = currentPromptText
                ? `${currentPromptText}\n\n${steerText}`
                : steerText
            }
          }

          agyWarning = ''
          suppressUpdatesForCancel = false
          let resolveCancelWait = null
          const cancelWait = new Promise((res) => {
            resolveCancelWait = () => res({ __steerCancelTimeout: true })
          })
          const passState = {
            pass,
            abortController: new AbortController(),
            cancelling: false,
            cancelTimer: null,
            resolveCancelWait,
          }
          activePass = passState
          let promptPromise = null
          try {
            promptPromise = sendPromptWithCancelRetry(currentPromptText, currentImages, passState)
            promptResult = await Promise.race([promptPromise, cancelWait])
            if (promptResult?.__steerCancelTimeout) {
              // Suppress unhandled rejection if original prompt later errors on cancel,
              // and track it so the next pass can wait briefly if ACP reports "being cancelled".
              const unsettled = promptPromise
              previousUnsettledPrompt = unsettled
              unsettled.then(
                () => { if (previousUnsettledPrompt === unsettled) previousUnsettledPrompt = null },
                () => { if (previousUnsettledPrompt === unsettled) previousUnsettledPrompt = null },
              )
            }
          } catch (promptErr) {
            if (!passState.cancelling) throw promptErr
            promptResult = null
          } finally {
            if (passState.cancelTimer) {
              clearTimeout(passState.cancelTimer)
              passState.cancelTimer = null
            }
            passState.resolveCancelWait = null
            if (activePass === passState) activePass = null
          }
          if (signal?.aborted) {
            throw signal.reason ?? new DOMException('Aborted', 'AbortError')
          }
          if (agy && !passState.cancelling) {
            const detail = promptResult?._meta?.errorMessage
            const stale = agyCatalogError(detail) || (AGY_EXECUTOR_REJECTED.test(agyWarning) && agyCatalogError(agyWarning))
            if (stale) throw stale
          }
          if (pendingSteerPrompts.length > 0 && pass < 19) {
            emitPassUsage(promptResult?.usage)
            const next = drainPrompts(pendingSteerPrompts, steerChannel)
            suppressUpdatesForCancel = false
            currentPromptText = next.prompt
            currentImages = next.imagePaths
            continue
          }
          currentImages = []
          if (planning && pendingCustomAnswers.length === 0 && promptResult?.stopReason === 'end_turn'
            && !promptResult?._meta?.errorMessage && pass < 19) {
            await configure(modelOpt, executor.executor)
            if (executor.effort) await configure(effortOpt, executor.effort)
            await configure(modeOpt, mode)
            signal?.throwIfAborted()
            planning = false
            emitPassUsage(promptResult.usage)
            onEvent({ type: 'executor', model: executor.executor })
            updateHandler = createKimiAcpUpdateHandler(ev => {
              onEvent(ev.callId ? { ...ev, callId: 'exec_' + ev.callId } : ev)
            }, { runtime })
            currentPromptText = '[Hub Orchestrator · 执行阶段] 请依据原始用户请求、后续补充和上面的计划继续完成任务。遵守原有范围与审批要求，若仅要求规划或仍需用户确认，请勿执行修改。'
            continue
          }
          if (pendingCustomAnswers.length === 0) break
          const batch = pendingCustomAnswers.splice(0)
          currentPromptText = [
            '用户对你的提问给出了自定义回答：',
            ...batch.map(item => `- 问题：${item.question}\n  回答：${item.answer}`),
            '请直接基于用户的回答继续完成任务（不要提示“关闭了选项框”）。',
          ].join('\n')
        }
        loopFinished = true
        // Surface structured auth/request errors returned in ACP _meta (e.g. CodeBuddy 401 refusal)
        const metaErr = promptResult?._meta?.['codebuddy.ai/errorMessage']
          || promptResult?._meta?.errorMessage
        if (metaErr) {
          let readable = String(metaErr)
          try {
            const parsed = JSON.parse(readable)
            readable = parsed?.data?.details || parsed?.message || readable
          } catch { /* raw */ }
          onEvent({ type: 'error', message: readable })
        }
        emitPassUsage(promptResult?.usage)

        finishOk()
      } catch (err) {
        finishErr(err)
      }
    })()
  })
}

export function buildKimiArgs(options) {
  const { prompt, externalSessionId, model } = options
  const args = []
  if (externalSessionId) {
    args.push('-S', externalSessionId)
  }
  if (model && model !== DEFAULT_MODEL_ID) {
    args.push('-m', model)
  }
  // Note: kimi-code 2.x forbids combining --prompt with --auto or --yolo
  args.push('--output-format', 'stream-json', '-p', prompt)
  return args
}

// ---------------------------------------------------------------------------
// 3. Pi Coding Agent parser & runner
// ---------------------------------------------------------------------------

/**
 * Create a stateful JSONL parser for `pi --mode json -p`.
 * @param {(event: object) => void} emit
 */
export function createPiParser(emit) {
  let streamedAnyTextInMsg = false
  let streamedAnyThinkInMsg = false
  const toolNames = new Map()

  return {
    handle(ev) {
      if (!ev || typeof ev !== 'object') return

      if (ev.type === 'session' && typeof ev.id === 'string' && ev.id) {
        emit({ type: 'session', externalSessionId: ev.id })
        return
      }

      if (ev.type === 'message_start' && ev.message?.role === 'assistant') {
        streamedAnyTextInMsg = false
        streamedAnyThinkInMsg = false
        return
      }

      if (ev.type === 'message_update' && ev.assistantMessageEvent) {
        const sub = ev.assistantMessageEvent
        if (sub.type === 'thinking_delta' && typeof sub.delta === 'string' && sub.delta) {
          streamedAnyThinkInMsg = true
          emit({ type: 'thinking-delta', text: sub.delta })
        } else if (sub.type === 'text_delta' && typeof sub.delta === 'string' && sub.delta) {
          streamedAnyTextInMsg = true
          emit({ type: 'text-delta', text: sub.delta })
        }
        return
      }

      if (ev.type === 'tool_execution_start') {
        const callId = String(ev.toolCallId ?? `pi_${randomUUID().slice(0, 8)}`)
        const name = String(ev.toolName ?? 'pi_tool')
        toolNames.set(callId, name)
        emit({
          type: 'tool-start',
          callId,
          name,
          argumentsJson: safeJson(ev.args ?? {}),
        })
        return
      }

      if (ev.type === 'tool_execution_end') {
        const callId = String(ev.toolCallId ?? `pi_${randomUUID().slice(0, 8)}`)
        const name = toolNames.get(callId) ?? String(ev.toolName ?? 'pi_tool')
        toolNames.delete(callId)
        emit({
          type: 'tool-end',
          callId,
          name,
          output: extractText(ev.result),
          isError: Boolean(ev.isError),
        })
        return
      }

      if (ev.type === 'message_end' && ev.message?.role === 'assistant') {
        const msg = ev.message
        if (Array.isArray(msg.content)) {
          for (const block of msg.content) {
            if (block.type === 'thinking' && !streamedAnyThinkInMsg && typeof block.thinking === 'string' && block.thinking) {
              emit({ type: 'thinking-delta', text: block.thinking })
            } else if (block.type === 'text' && !streamedAnyTextInMsg && typeof block.text === 'string' && block.text) {
              emit({ type: 'text-delta', text: block.text })
            }
          }
        }
        if (msg.usage) {
          const inp = Number(msg.usage.input ?? 0)
          const cacheRead = Number(msg.usage.cacheRead ?? 0)
          const cacheWrite = Number(msg.usage.cacheWrite ?? 0)
          emit({
            type: 'usage',
            inputTokens: inp,
            outputTokens: Number(msg.usage.output ?? 0),
            cacheReadTokens: cacheRead,
            cacheWriteTokens: cacheWrite,
            reasoningTokens: Number(msg.usage.reasoning ?? 0),
            inputTokensIncludesCache: false,
            cumulative: false,
          })
          const ctxWin = positiveInt(msg.contextWindow ?? msg.context_window ?? ev.contextWindow ?? ev.context_window)
          const ctxUsed = Math.max(0, Math.round(inp + cacheRead + cacheWrite))
          if (ctxWin || ctxUsed > 0) {
            emit({
              type: 'context',
              ...(ctxWin ? { contextWindow: ctxWin } : {}),
              ...(ctxUsed > 0 ? { usedTokens: ctxUsed } : {}),
            })
          }
        }
        if (msg.stopReason === 'error' && msg.errorMessage) {
          emit({ type: 'error', message: String(msg.errorMessage) })
        }
        return
      }

      if (ev.type === 'error') {
        emit({ type: 'error', message: String(ev.message ?? ev.error ?? 'Pi error') })
      }
    },
  }
}

export function buildPiArgs(options) {
  const { prompt, externalSessionId, model, reasoningEffort, imagePaths = [] } = options
  const args = ['--mode', 'json', '-p']

  if (externalSessionId) {
    args.push('--session-id', externalSessionId)
  }

  if (model && model !== DEFAULT_MODEL_ID) {
    args.push('--model', model)
  }

  if (reasoningEffort) {
    args.push('--thinking', reasoningEffort)
  }

  args.push('--')
  for (const img of imagePaths) {
    args.push(`@${img}`)
  }
  args.push(prompt)
  return args
}

function drainPrompts(queue, channel) {
  const batch = queue.splice(0)
  const committed = channel?.commitRepromptStep?.({ interrupted: batch.some(p => p.interrupt === true) })
  return {
    prompt: committed?.prompt || batch.map(p => p.prompt).filter(Boolean).join('\n\n'),
    imagePaths: committed?.imagePaths?.length ? committed.imagePaths : batch.flatMap(p => p.imagePaths || []),
  }
}

// For text-only transports keep every image reference alongside the prompt.
export function imagePrompt(prompt, paths, supportsImages) {
  const { images, unsupported } = supportsImages
    ? buildImagePayloads(paths)
    : { images: [], unsupported: paths }
  const text = [prompt, ...unsupported.map(path => '[Attached image: ' + path + ']')].filter(Boolean).join('\n')
  return text ? [{ type: 'text', text }, ...images] : images
}

// DSH's content-addressed image objects have no extension. Read the format
// from the bytes and never send an arbitrary text file as a PNG.
export function buildImagePayloads(imagePaths = []) {
  const images = []
  const unsupported = []
  for (const p of imagePaths) {
    try {
      if (!p) continue
      const st = statSync(p)
      if (!st.isFile() || st.size > 15 * 1024 * 1024) {
        unsupported.push(p)
        continue
      }
      const bytes = readFileSync(p)
      const signature = bytes.toString('hex', 0, 8)
      const mimeType = signature === '89504e470d0a1a0a' ? 'image/png'
        : signature.startsWith('ffd8ff') ? 'image/jpeg'
        : /^47494638(37|39)61/.test(signature) ? 'image/gif'
        : signature.startsWith('52494646') && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : null
      if (!mimeType) { unsupported.push(p); continue }
      images.push({ type: 'image', data: bytes.toString('base64'), mimeType })
    } catch {
      unsupported.push(p)
    }
  }
  return { images, unsupported }
}

/**
 * Run a Pi turn over native `--mode rpc` JSONL stdin/stdout so mid-turn
 * human & peer-agent steering sends native `{ type: "steer" }` directly into
 * the live Pi session with zero subprocess restart.
 */
export async function runPiRpcTurn({
  command,
  prompt,
  cwd,
  externalSessionId,
  model,
  reasoningEffort,
  imagePaths = [],
  extraArgs = [],
  permissionArgs = [],
  hubMcp = null,
  steerChannel = null,
  env = process.env,
  signal,
  onEvent,
}) {
  const target = resolveSpawnTarget(command, env)
  if (!target) {
    throw new Error(`Executable "${command}" not found in PATH`)
  }

  const args = [...target.prefixArgs, '--mode', 'rpc']
  if (externalSessionId) args.push('--session-id', externalSessionId)
  if (model && model !== DEFAULT_MODEL_ID) args.push('--model', model)
  if (reasoningEffort) args.push('--thinking', reasoningEffort)

  const spawnEnv = { ...env }
  if (env.DSH_MODEL_PI || (hubMcp?.rpcUrl && hubMcp?.token && existsSync(PI_HUB_EXTENSION_PATH))) {
    args.push('--extension', PI_HUB_EXTENSION_PATH)
  }
  if (hubMcp?.rpcUrl && hubMcp?.token && existsSync(PI_HUB_EXTENSION_PATH)) {
    args.push(
      '--append-system-prompt',
      'You are running inside DeepSeek Harness with the dsh-hub bridge attached. '
      + 'Use `ask_user_question` for interactive questions; '
      + 'use `hub_list_agents`, `hub_delegate`, `hub_wait`, and `hub_message` (live mid-turn steering of running workers, "lead", or siblings; wait: false for non-blocking steer) to collaborate with other agents; '
      + 'DSH built-in & third-party PLUGIN tools plus MCP Manager tools are exposed directly as `dsh__*` and via `dsh_list_tools` / `dsh_call_tool`; '
      + 'use `hub_team_tasks` for the shared task board.',
    )
    spawnEnv.DSH_HUB_RPC_URL = hubMcp.rpcUrl
    spawnEnv.DSH_HUB_TOKEN = hubMcp.token
    if (typeof hubMcp.getDirectPluginTools === 'function') {
      try {
        const directTools = await hubMcp.getDirectPluginTools()
        if (Array.isArray(directTools) && directTools.length > 0) {
          spawnEnv.DSH_HUB_PLUGIN_TOOLS = JSON.stringify(directTools)
        }
      } catch { /* non-fatal */ }
    }
  }
  if (Array.isArray(permissionArgs) && permissionArgs.length > 0) args.push(...permissionArgs)
  if (Array.isArray(extraArgs) && extraArgs.length > 0) args.push(...extraArgs)

  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      return
    }

    const child = spawnCli(target.command, args, {
      cwd,
      env: spawnEnv,
      shell: target.shell,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let buf = ''
    let stderrText = ''
    let settled = false
    let cmdSeq = 1
    let agentRunning = true
    let sawError = false
    let sawEnd = false
    const inflightSteerCmds = new Map()
    const queuedPrompts = []
    let verifyingModel = Boolean(env.DSH_MODEL_PI)
    let verificationTimer
    const sendFollowUps = () => {
      if (settled || agentRunning || !sawEnd || inflightSteerCmds.size || !queuedPrompts.length) return
      const batch = queuedPrompts.splice(0).sort((a, b) => a.seq - b.seq)
      const images = batch.flatMap(entry => entry.images)
      agentRunning = true
      sawEnd = false
      steerChannel?.commitRepromptStep?.({ interrupted: false })
      sendCmd({
        id: 'prompt-' + cmdSeq++, type: 'prompt',
        message: batch.map(item => item.message).filter(Boolean).join('\n\n'),
        ...(images.length ? { images } : {}),
      })
    }
    let settleTimer = null

    const armSettleTimer = () => {
      if (settleTimer) clearTimeout(settleTimer)
      sendFollowUps()
      if (settled || agentRunning || !sawEnd || inflightSteerCmds.size > 0) return
      // Brief grace window so a steer racing right against `agent_end` isn't cut off
      settleTimer = setTimeout(() => {
        if (!agentRunning && sawEnd && inflightSteerCmds.size === 0) finishOk()
      }, 80)
      settleTimer.unref?.()
    }

    const parser = createPiParser((ev) => {
      if (ev.type === 'error') sawError = true
      onEvent(ev)
    })

    const sendCmd = (obj) => {
      if (child.stdin && !child.stdin.destroyed && child.exitCode === null) {
        child.stdin.write(`${JSON.stringify(obj)}\n`)
      }
    }

    const cleanup = () => {
      clearTimeout(verificationTimer)
      if (settleTimer) { clearTimeout(settleTimer); settleTimer = null }
      for (const entry of inflightSteerCmds.values()) {
        clearTimeout(entry.timeout)
        entry.resolve('ignored')
      }
      inflightSteerCmds.clear()
      signal?.removeEventListener('abort', onAbort)
    }

    const finishOk = () => {
      if (settled) return
      settled = true
      cleanup()
      killProcessTree(child)
      resolvePromise()
    }

    const finishErr = (err) => {
      if (settled) return
      settled = true
      cleanup()
      killProcessTree(child)
      rejectPromise(err)
    }

    const onAbort = () => {
      try { sendCmd({ id: `abort-${cmdSeq++}`, type: 'abort' }) } catch { /* ignore */ }
      finishErr(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    steerChannel?.registerHandler?.(async (steerPayload) => {
      if (settled) return 'ignored'
      const { images, unsupported } = buildImagePayloads(steerPayload?.imagePaths ?? [])
      const msgText = [
        steerPayload?.prompt || '',
        ...unsupported.map(p => `@${p}`),
      ].filter(Boolean).join('\n')
      if (!msgText && images.length === 0) return 'native'
      if (settleTimer) { clearTimeout(settleTimer); settleTimer = null }
      const entry = { seq: cmdSeq++, message: msgText, images }
      if (verifyingModel || !agentRunning || sawEnd || queuedPrompts.length) {
        queuedPrompts.push(entry)
        sendFollowUps()
        return 'reprompt'
      }
      const id = 'steer-' + entry.seq
      return new Promise(resolve => {
        const timeout = setTimeout(() => {
          if (!inflightSteerCmds.delete(id)) return
          onEvent({ type: 'text-delta', text: '\n[Agents Hub] Pi 未确认插话，为避免重复执行，未自动重发。\n' })
          resolve('native')
          armSettleTimer()
        }, 10_000)
        timeout.unref?.()
        inflightSteerCmds.set(id, { ...entry, resolve, timeout })
        sendCmd({ id, type: 'steer', message: msgText, ...(images.length ? { images } : {}) })
      })
    })

    child.stdin?.on('error', () => { /* ignore EPIPE */ })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => {
      if (stderrText.length < 16 * 1024) stderrText += chunk
    })

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line) continue
        let obj
        try { obj = JSON.parse(line) } catch { continue }
        if (!obj || typeof obj !== 'object') continue

        if (obj.type === 'response') {
          if (verifyingModel && obj.id === 'dsh-model-check') {
            const selected = obj.data?.model
            if (!obj.success || selected?.provider + '/' + selected?.id !== model) {
              return finishErr(new Error('Pi 未选中 DSH 模型，已停止请求。请检查扩展和 CLI 版本。'))
            }
            clearTimeout(verificationTimer)
            verifyingModel = false
            sendCmd(initialPrompt)
            continue
          }
          if (obj.command === 'steer') {
            const saved = obj.id !== undefined ? inflightSteerCmds.get(obj.id) : undefined
            if (obj.id !== undefined) inflightSteerCmds.delete(obj.id)
            if (saved) {
              clearTimeout(saved.timeout)
              if (obj.success === false) queuedPrompts.push(saved)
              saved.resolve(obj.success === false ? 'reprompt' : 'native')
            }
            if (!agentRunning && sawEnd) armSettleTimer()
            continue
          }
          if (obj.success === false) {
            const errMsg = obj.error || `Pi RPC ${obj.command} failed`
            if (obj.command === 'prompt') {
              sawError = true
              onEvent({ type: 'error', message: String(errMsg) })
              finishOk()
              return
            }
          }
          continue
        }

        if (obj.type === 'agent_start') {
          agentRunning = true
          sawEnd = false
          if (settleTimer) { clearTimeout(settleTimer); settleTimer = null }
          continue
        }

        if (obj.type === 'agent_end') {
          agentRunning = false
          sawEnd = true
          armSettleTimer()
          continue
        }

        parser.handle(obj)
      }
    })

    child.on('error', (err) => finishErr(err))
    child.on('close', (code) => {
      if (settled) return
      if (signal?.aborted) {
        finishErr(signal.reason ?? new DOMException('Aborted', 'AbortError'))
        return
      }
      if (code !== 0 && !sawError) {
        const detail = stderrText.trim().split(/\r?\n/).slice(-6).join('\n')
        onEvent({
          type: 'error',
          message: `Pi exited with code ${code}${detail ? `:\n${detail}` : ''}`,
        })
      }
      finishOk()
    })

    const { images: initImages, unsupported: initUnsupported } = buildImagePayloads(imagePaths)
    const initMessage = [
      prompt || '',
      ...initUnsupported.map(p => `@${p}`),
    ].filter(Boolean).join('\n')
    const initialPrompt = {
      id: 'prompt-' + cmdSeq++,
      type: 'prompt',
      message: initMessage,
      ...(initImages.length > 0 ? { images: initImages } : {}),
    }
    if (verifyingModel) {
      verificationTimer = setTimeout(() => finishErr(new Error('Pi 模型检查超时，未发送提示词。')), 20_000)
      sendCmd({ id: 'dsh-model-check', type: 'get_state' })
    } else sendCmd(initialPrompt)
  })
}

// ---------------------------------------------------------------------------
// 4. Antigravity (`agy`) CLI parser & runner
// ---------------------------------------------------------------------------

/**
 * Create a stateful JSONL parser for `agy --print ... --output-format stream-json`.
 * @param {(event: object) => void} emit
 */
export function createAgyParser(emit) {
  let streamedAnyText = false
  const startedSteps = new Map()

  return {
    handle(ev) {
      if (!ev || typeof ev !== 'object') return

      if (ev.event === 'init') {
        if (typeof ev.conversation_id === 'string' && ev.conversation_id) {
          emit({ type: 'session', externalSessionId: ev.conversation_id })
        }
        return
      }

      if (ev.event === 'step_update' && ev.step_update) {
        const s = ev.step_update
        if (typeof s.conversation_id === 'string' && s.conversation_id) {
          emit({ type: 'session', externalSessionId: s.conversation_id })
        }

        if (typeof s.thinking_delta === 'string' && s.thinking_delta) {
          emit({ type: 'thinking-delta', text: s.thinking_delta })
        }
        if (typeof s.text_delta === 'string' && s.text_delta) {
          streamedAnyText = true
          emit({ type: 'text-delta', text: s.text_delta })
        }

        const stepType = String(s.step_type ?? '')
        const isMetaStep = stepType === 'user_input' || stepType === 'system_message' || stepType === 'agent_response' || stepType === 'thinking' || stepType === ''

        if (!isMetaStep) {
          const callId = `agy_step_${s.step_index ?? randomUUID().slice(0, 8)}`
          const name = String(s.tool_name ?? s.tool_call?.name ?? stepType)
          if (!startedSteps.has(callId)) {
            startedSteps.set(callId, name)
            const rawArgs = s.tool_args ?? s.tool_call?.arguments ?? s.arguments ?? s.input ?? {}
            emit({
              type: 'tool-start',
              callId,
              name,
              argumentsJson: typeof rawArgs === 'string' ? rawArgs : safeJson(rawArgs),
            })
          }
          if (s.state === 'DONE' || s.state === 'ERROR' || s.state === 'FAILED') {
            const resolvedName = startedSteps.get(callId) ?? name
            startedSteps.delete(callId)
            const out = s.tool_result ?? s.output ?? s.error ?? s.summary ?? `${resolvedName} ${s.state}`
            emit({
              type: 'tool-end',
              callId,
              name: resolvedName,
              output: extractText(out),
              isError: s.state === 'ERROR' || s.state === 'FAILED' || Boolean(s.error),
            })
          }
        }

        if (s.usage) {
          emit({
            type: 'usage',
            inputTokens: Number(s.usage.input_tokens ?? 0),
            outputTokens: Number(s.usage.output_tokens ?? 0),
            cacheReadTokens: Number(s.usage.cache_read_tokens ?? 0),
            reasoningTokens: Number(s.usage.thinking_tokens ?? 0),
            inputTokensIncludesCache: inferInputIncludesCache(s.usage, true),
            cumulative: false,
          })
        }
        return
      }

      if (ev.event === 'result' && ev.result) {
        const r = ev.result
        if (typeof r.conversation_id === 'string' && r.conversation_id) {
          emit({ type: 'session', externalSessionId: r.conversation_id })
        }
        if (!streamedAnyText && typeof r.response === 'string' && r.response) {
          streamedAnyText = true
          emit({ type: 'text-delta', text: r.response })
        }
        if (r.usage) {
          emit({
            type: 'usage',
            inputTokens: Number(r.usage.input_tokens ?? 0),
            outputTokens: Number(r.usage.output_tokens ?? 0),
            cacheReadTokens: Number(r.usage.cache_read_tokens ?? 0),
            reasoningTokens: Number(r.usage.thinking_tokens ?? 0),
            inputTokensIncludesCache: inferInputIncludesCache(r.usage, true),
            cumulative: true,
          })
        }
        if (r.status && r.status !== 'SUCCESS') {
          emit({ type: 'error', message: String(r.error ?? r.message ?? `agy finished with status ${r.status}`) })
        }
      }
    },
  }
}

export function buildAgyArgs(options) {
  const { prompt, externalSessionId, model, reasoningEffort, permissionMode = 'auto' } = options
  const args = ['--output-format', 'stream-json']

  if (externalSessionId) {
    args.push('--resume', externalSessionId)
  }

  if (model && model !== DEFAULT_MODEL_ID) {
    args.push('--model', model)
  }

  if (reasoningEffort) {
    args.push('--effort', reasoningEffort)
  }

  if (permissionMode === 'bypass') {
    args.push('--dangerously-skip-permissions')
  } else if (permissionMode) {
    args.push('--mode', permissionMode)
  }

  args.push('--print', prompt)
  return args
}

// ---------------------------------------------------------------------------
// 1b. Codex (`codex app-server --stdio`) real-time streaming + interactive runner
// ---------------------------------------------------------------------------

/**
 * Map DSH's live session permission preset + Plan mode onto each native CLI's
 * own permission / sandbox / mode controls.
 *
 * @param {'codex' | 'kimi' | 'pi' | 'agy'} runtime
 * @param {{ preset?: string, planActive?: boolean }} [dshPermissions]
 * @param {Record<string, any>} [runtimeConfig]
 */
export function mapDshPermissionForRuntime(runtime, dshPermissions = {}, runtimeConfig = {}, permissionOverride = null) {
  return resolveRuntimePermission(runtime, dshPermissions, runtimeConfig, permissionOverride)
}

/**
 * Drive Codex CLI via `codex app-server --stdio` JSON-RPC for:
 *   - Real-time token-by-token streaming (`item/reasoning/summaryTextDelta`, `item/agentMessage/delta`)
 *   - Native persistent thread resume (`thread/start`, `thread/resume`)
 *   - Real-time token usage (`thread/tokenUsage/updated`)
 *   - Interactive command/file/permission approvals -> DSH `ctx.approval`
 *   - Interactive multi-choice questions (`item/tool/requestUserInput`) -> DSH `ctx.userQuestions`
 */
export function runCodexAppServerTurn(options) {
  const {
    command,
    prompt,
    cwd,
    externalSessionId,
    model,
    reasoningEffort,
    imagePaths = [],
    sandbox = 'workspace-write',
    approvalPolicy = 'on-request',
    autoApproveAll = false,
    hubMcp = null,
    steerChannel = null,
    onApprovalRequest,
    onUserQuestion,
    env = process.env,
    signal,
    onEvent,
  } = options

  const target = resolveRuntimeCommand('codex', command) ?? resolveSpawnTarget(command, env)
  if (!target) {
    return Promise.reject(new Error(`Executable "${command}" not found in PATH`))
  }

  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      return
    }

    const spawnArgs = [
      ...target.prefixArgs,
      '-c', 'features.default_mode_request_user_input=true',
    ]
    const childEnv = { ...env }
    if (options.modelOverrides) spawnArgs.push(...options.modelOverrides.args)
    if (hubMcp?.mcpUrl && hubMcp?.token) {
      spawnArgs.push(
        '-c', `mcp_servers.dsh_hub.url=${JSON.stringify(hubMcp.mcpUrl)}`,
        '-c', 'mcp_servers.dsh_hub.bearer_token_env_var="DSH_HUB_TOKEN"',
        '-c', 'mcp_servers.dsh_hub.tool_timeout_sec=3600',
      )
      childEnv.DSH_HUB_TOKEN = hubMcp.token
    }
    spawnArgs.push('app-server', '--stdio')

    const child = spawnCli(target.command, spawnArgs, {
      cwd,
      env: childEnv,
      shell: target.shell,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let buffer = ''
    let stderrText = ''
    let settled = false
    let nextId = 1
    let activeThreadId = externalSessionId || null
    let activeTurnId = null
    let inTurnCall = false
    let loopFinished = false
    let resolveTurnDone = null
    let rejectTurnDone = null
    let dshHubReady = false
    let resolveDshHubReady = null
    const pendingFallbackSteers = []
    // A late duplicate completion must never close the following pass.
    const completedTurns = new Set()
    let turnReady = null
    let steering = Promise.resolve()
    const pending = new Map()
    const streamedItems = new Set()
    const startedTools = new Map() // itemId -> { name, args }
    let prevThreadTotal = null
    let turnAccumulated = null

    // Serialize inserts so a rejected steer cannot be overtaken by a later
    // one. Never cancel live tools just because turn/start is still in flight.
    steerChannel?.registerHandler?.(payload => {
      if (settled || loopFinished) return 'ignored'
      if (!inTurnCall) {
        pendingFallbackSteers.push(payload)
        return 'reprompt'
      }
      const ready = turnReady
      const deliver = async () => {
        await ready
        if (settled || signal?.aborted) return 'ignored'
        if (activeThreadId && activeTurnId && !pendingFallbackSteers.length) {
          const input = payload.prompt ? [{ type: 'text', text: payload.prompt, text_elements: [] }] : []
          for (const path of payload.imagePaths ?? []) input.push({ type: 'localImage', path })
          try {
            await sendRequest('turn/steer', { threadId: activeThreadId, expectedTurnId: activeTurnId, input })
            return 'native'
          } catch (error) {
            if (settled || signal?.aborted) return 'ignored'
            if (error.code === 'STEER_UNCONFIRMED') {
              onEvent({ type: 'text-delta', text: '\n[Agents Hub] Codex 未确认插话，为避免重复执行，未自动重发。\n' })
              return 'native'
            }
          }
        }
        pendingFallbackSteers.push(payload)
        return 'reprompt'
      }
      steering = steering.then(deliver, deliver)
      return steering
    })

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
    }

    const sendRaw = (obj) => {
      if (child.stdin && !child.stdin.destroyed && child.exitCode === null) {
        child.stdin.write(`${JSON.stringify(obj)}\n`)
      }
    }

    const sendRequest = (method, params) => {
      const id = nextId++
      return new Promise((res, rej) => {
        if (method === 'turn/steer') {
          const timer = setTimeout(() => {
            if (pending.delete(id)) rej(Object.assign(new Error('No steer receipt'), { code: 'STEER_UNCONFIRMED' }))
          }, 10_000)
          timer.unref?.()
          pending.set(id, {
            res(value) { clearTimeout(timer); res(value) },
            rej(error) { clearTimeout(timer); rej(error) },
          })
        } else pending.set(id, { res, rej })
        sendRaw({ jsonrpc: '2.0', id, method, params })
      })
    }

    const finishOk = () => {
      if (settled) return
      settled = true
      cleanup()
      killProcessTree(child)
      resolvePromise()
    }

    const finishErr = (err) => {
      if (settled) return
      settled = true
      cleanup()
      for (const { rej } of pending.values()) rej(err)
      pending.clear()
      if (rejectTurnDone) {
        const r = rejectTurnDone
        rejectTurnDone = null
        resolveTurnDone = null
        r(err)
      }
      killProcessTree(child)
      rejectPromise(err)
    }

    const onAbort = () => {
      if (activeThreadId && activeTurnId) {
        try {
          sendRaw({
            jsonrpc: '2.0',
            id: nextId++,
            method: 'turn/interrupt',
            params: { threadId: activeThreadId, turnId: activeTurnId },
          })
        } catch { /* ignore */ }
      }
      finishErr(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    child.stdin?.on('error', () => { /* ignore EPIPE */ })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => {
      if (stderrText.length < 16 * 1024) stderrText += chunk
    })

    const handleServerRequest = async (id, method, params) => {
      const reply = (result) => sendRaw({ jsonrpc: '2.0', id, result })
      try {
        if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
          if (autoApproveAll || typeof onApprovalRequest !== 'function') {
            reply({ decision: 'accept' })
            return
          }
          const isCmd = method === 'item/commandExecution/requestApproval'
          const toolName = isCmd ? 'codex_shell' : 'codex_file_change'
          const callId = params?.itemId ? String(params.itemId) : undefined
          const cmd = typeof params?.command === 'string'
            ? params.command
            : (Array.isArray(params?.command) ? params.command.join(' ') : '')
          const reason = [
            typeof params?.reason === 'string' ? params.reason : '',
            cmd ? `命令：${cmd}` : '',
            params?.cwd ? `目录：${params.cwd}` : '',
          ].filter(Boolean).join('\n') || (isCmd ? 'Codex 请求执行命令' : 'Codex 请求修改文件')

          const verdict = await onApprovalRequest({ toolName, callId, reason })
          if (verdict === 'allow' || verdict === 'allow-always') {
            reply({ decision: 'accept' })
          } else if (verdict === 'cancel') {
            reply({ decision: 'cancel' })
          } else {
            reply({ decision: 'decline' })
          }
          return
        }

        if (method === 'item/permissions/requestApproval') {
          if (autoApproveAll || typeof onApprovalRequest !== 'function') {
            reply({ permissions: params?.permissions ?? {}, scope: 'turn' })
            return
          }
          const reason = typeof params?.reason === 'string'
            ? params.reason
            : `Codex 请求额外权限：${safeJson(params?.permissions ?? {}).slice(0, 300)}`
          const verdict = await onApprovalRequest({
            toolName: 'codex_permissions',
            callId: params?.itemId ? String(params.itemId) : undefined,
            reason,
          })
          reply({
            permissions: (verdict === 'allow' || verdict === 'allow-always') ? (params?.permissions ?? {}) : {},
            scope: 'turn',
          })
          return
        }

        if (method === 'item/tool/requestUserInput') {
          const rawQuestions = Array.isArray(params?.questions) ? params.questions : []
          if (rawQuestions.length === 0 || typeof onUserQuestion !== 'function') {
            reply({ answers: {} })
            return
          }
          const callId = String(params.itemId ?? `codex_question_${id}`)
          onEvent({ type: 'tool-start', callId, name: 'ask_user_question', argumentsJson: safeJson({ questions: rawQuestions }) })
          const ans = await onUserQuestion({ questions: rawQuestions })
          onEvent({ type: 'tool-end', callId, name: 'ask_user_question',
            output: safeJson({ cancelled: Boolean(ans?.cancelled), answers: ans?.answersById ?? {} }) })
          if (!ans || ans.cancelled) {
            reply({ answers: {} })
            return
          }
          const formatted = {}
          for (const [qId, values] of Object.entries(ans.answersById ?? {})) {
            formatted[qId] = { answers: Array.isArray(values) ? values.map(String) : [String(values)] }
          }
          reply({ answers: formatted })
          return
        }

        if (method === 'mcpServer/elicitation/request') {
          if (typeof onUserQuestion !== 'function') {
            reply({ action: 'decline', content: null, _meta: null })
            return
          }
          const ans = await onUserQuestion({
            questions: [{
              id: 'elicitation',
              header: String(params?.serverName || 'MCP 确认'),
              question: String(params?.message || '请确认是否继续'),
            }],
          })
          if (!ans || ans.cancelled) {
            reply({ action: 'decline', content: null, _meta: null })
            return
          }
          const val = ans.answersById?.elicitation?.[0] ?? ''
          reply({ action: 'accept', content: val ? { response: val } : {}, _meta: null })
          return
        }

        reply({ decision: 'decline' })
      } catch {
        reply({ decision: 'decline', answers: {} })
      }
    }

    const handleNotification = (method, params) => {
      if (!params || typeof params !== 'object') return

      if (method === 'mcpServer/startupStatus/updated' && params.name === 'dsh_hub') {
        if (params.status === 'ready' || params.status === 'failed' || params.status === 'error') {
          dshHubReady = true
          if (resolveDshHubReady) {
            const fn = resolveDshHubReady
            resolveDshHubReady = null
            fn()
          }
        }
        return
      }

      if (method === 'item/reasoning/summaryTextDelta' || method === 'item/reasoning/textDelta') {
        const delta = typeof params.delta === 'string' ? params.delta : ''
        if (delta) {
          if (params.itemId) streamedItems.add(String(params.itemId))
          onEvent({ type: 'thinking-delta', text: delta })
        }
        return
      }

      if (method === 'item/agentMessage/delta') {
        const delta = typeof params.delta === 'string' ? params.delta : ''
        if (delta) {
          if (params.itemId) streamedItems.add(String(params.itemId))
          onEvent({ type: 'text-delta', text: delta })
        }
        return
      }

      if (method === 'item/started' && params.item) {
        const item = params.item
        const id = String(item.id ?? `codex_${randomUUID().slice(0, 8)}`)
        if (item.type === 'commandExecution') {
          const cmd = typeof item.command === 'string' ? item.command : safeJson(item.command ?? '')
          startedTools.set(id, { name: 'codex_shell' })
          onEvent({ type: 'tool-start', callId: id, name: 'codex_shell', argumentsJson: safeJson({ command: cmd }) })
        } else if (item.type === 'fileChange') {
          startedTools.set(id, { name: 'codex_file_change' })
          onEvent({ type: 'tool-start', callId: id, name: 'codex_file_change', argumentsJson: safeJson({ changes: item.changes ?? [] }) })
        } else if (item.type === 'mcpToolCall') {
          const name = String(item.tool ?? item.name ?? 'codex_mcp')
          startedTools.set(id, { name })
          onEvent({ type: 'tool-start', callId: id, name, argumentsJson: safeJson(item.arguments ?? {}) })
        } else if (item.type === 'webSearch') {
          const { hasInfo, args } = buildCodexWebSearchArgs(item)
          if (hasInfo) {
            startedTools.set(id, { name: 'codex_web_search' })
            onEvent({ type: 'tool-start', callId: id, name: 'codex_web_search', argumentsJson: safeJson(args) })
          }
        } else if (item.type === 'imageView') {
          startedTools.set(id, { name: 'codex_view_image' })
          onEvent({ type: 'tool-start', callId: id, name: 'codex_view_image', argumentsJson: safeJson({ path: item.path ?? '' }) })
        } else if (item.type === 'imageGeneration') {
          const genArgs = {}
          if (typeof item.prompt === 'string' && item.prompt.trim()) genArgs.prompt = item.prompt.trim()
          if (typeof item.revisedPrompt === 'string' && item.revisedPrompt.trim()) genArgs.revisedPrompt = item.revisedPrompt.trim()
          if (Object.keys(genArgs).length > 0) {
            startedTools.set(id, { name: 'codex_image_gen' })
            onEvent({ type: 'tool-start', callId: id, name: 'codex_image_gen', argumentsJson: safeJson(genArgs) })
          }
        } else if (item.type === 'collabAgentToolCall') {
          if (item.tool || item.prompt) {
            const collabArgs = {
              ...(item.tool ? { tool: item.tool } : {}),
              ...(item.prompt ? { prompt: item.prompt } : {}),
              ...(item.model ? { model: item.model } : {}),
            }
            startedTools.set(id, { name: 'codex_collab' })
            onEvent({ type: 'tool-start', callId: id, name: 'codex_collab', argumentsJson: safeJson(collabArgs) })
          }
        }
        return
      }

      if (method === 'item/completed' && params.item) {
        const item = params.item
        const id = String(item.id ?? `codex_${randomUUID().slice(0, 8)}`)
        if (item.type === 'reasoning') {
          if (!streamedItems.has(id)) {
            const txt = Array.isArray(item.summary) ? item.summary.join('\n') : extractText(item.text ?? item.content)
            if (txt) onEvent({ type: 'thinking-delta', text: txt })
          }
          return
        }
        if (item.type === 'agentMessage') {
          if (!streamedItems.has(id) && typeof item.text === 'string' && item.text) {
            if (item.phase === 'commentary') onEvent({ type: 'thinking-delta', text: `${item.text}\n` })
            else onEvent({ type: 'text-delta', text: item.text })
          }
          return
        }
        if (item.type === 'commandExecution') {
          if (!startedTools.has(id)) {
            const cmd = typeof item.command === 'string' ? item.command : safeJson(item.command ?? '')
            onEvent({ type: 'tool-start', callId: id, name: 'codex_shell', argumentsJson: safeJson({ command: cmd }) })
          }
          startedTools.delete(id)
          const exitCode = item.exitCode ?? item.exit_code
          const out = typeof item.aggregatedOutput === 'string'
            ? item.aggregatedOutput
            : (typeof item.output === 'string' ? item.output : '')
          const prefix = exitCode !== undefined && exitCode !== null && exitCode !== 0 ? `[exit ${exitCode}]\n` : ''
          onEvent({
            type: 'tool-end',
            callId: id,
            name: 'codex_shell',
            output: `${prefix}${out}` || '(no output)',
            isError: item.status === 'failed' || item.status === 'declined' || (typeof exitCode === 'number' && exitCode !== 0),
          })
          return
        }
        if (item.type === 'fileChange') {
          const changes = Array.isArray(item.changes) ? item.changes : []
          if (!startedTools.has(id)) {
            onEvent({ type: 'tool-start', callId: id, name: 'codex_file_change', argumentsJson: safeJson({ changes }) })
          }
          startedTools.delete(id)
          const summary = changes.map(c => `${c.kind?.type ?? c.kind ?? 'update'}: ${c.path ?? ''}`).join('\n') || 'file change applied'
          onEvent({
            type: 'tool-end',
            callId: id,
            name: 'codex_file_change',
            output: summary,
            paths: changes.filter(c => (c?.kind?.type ?? c?.kind) !== 'delete')
              .map(c => c?.kind?.move_path ?? c?.kind?.movePath ?? c?.path).filter(p => typeof p === 'string'),
            isError: item.status === 'failed' || item.status === 'declined',
          })
          return
        }
        if (item.type === 'mcpToolCall') {
          const name = startedTools.get(id)?.name ?? String(item.tool ?? item.name ?? 'codex_tool')
          if (!startedTools.has(id)) {
            onEvent({ type: 'tool-start', callId: id, name, argumentsJson: safeJson(item.arguments ?? {}) })
          }
          startedTools.delete(id)
          onEvent({
            type: 'tool-end',
            callId: id,
            name,
            output: extractText(item.result ?? item.output ?? item.error) || `${name} completed`,
            isError: item.status === 'failed' || Boolean(item.error),
          })
          return
        }
        if (item.type === 'webSearch') {
          const name = startedTools.get(id)?.name ?? 'codex_web_search'
          const { args } = buildCodexWebSearchArgs(item)
          if (!startedTools.has(id)) {
            onEvent({ type: 'tool-start', callId: id, name, argumentsJson: safeJson(args) })
          }
          startedTools.delete(id)
          onEvent({
            type: 'tool-end',
            callId: id,
            name,
            output: formatCodexWebSearchOutput(item),
            isError: item.status === 'failed' || Boolean(item.error),
          })
          return
        }
        if (item.type === 'imageView') {
          const name = startedTools.get(id)?.name ?? 'codex_view_image'
          if (!startedTools.has(id)) {
            onEvent({ type: 'tool-start', callId: id, name, argumentsJson: safeJson({ path: item.path ?? '' }) })
          }
          startedTools.delete(id)
          onEvent({
            type: 'tool-end',
            callId: id,
            name,
            output: `Viewed image: ${item.path || ''}`.trim(),
            isError: false,
          })
          return
        }
        if (item.type === 'imageGeneration') {
          const name = startedTools.get(id)?.name ?? 'codex_image_gen'
          const genArgs = {
            ...(typeof item.prompt === 'string' && item.prompt.trim() ? { prompt: item.prompt.trim() } : {}),
            ...(typeof item.revisedPrompt === 'string' && item.revisedPrompt.trim() ? { revisedPrompt: item.revisedPrompt.trim() } : {}),
          }
          if (!startedTools.has(id)) {
            onEvent({ type: 'tool-start', callId: id, name, argumentsJson: safeJson(genArgs) })
          }
          startedTools.delete(id)
          const parts = []
          if (item.revisedPrompt) parts.push(`Prompt: ${item.revisedPrompt}`)
          if (item.status) parts.push(`Status: ${item.status}`)
          onEvent({
            type: 'tool-end',
            callId: id,
            name,
            output: parts.join('\n') || 'Image generation completed',
            isError: item.status === 'failed',
          })
          return
        }
        if (item.type === 'collabAgentToolCall') {
          const name = startedTools.get(id)?.name ?? 'codex_collab'
          if (!startedTools.has(id)) {
            const collabArgs = {
              ...(item.tool ? { tool: item.tool } : {}),
              ...(item.prompt ? { prompt: item.prompt } : {}),
              ...(item.model ? { model: item.model } : {}),
            }
            onEvent({ type: 'tool-start', callId: id, name, argumentsJson: safeJson(collabArgs) })
          }
          startedTools.delete(id)
          const lines = []
          const head = [item.tool ? `Collab: ${item.tool}` : 'Collab', item.status ? `(${item.status})` : ''].filter(Boolean).join(' ')
          lines.push(head)
          if (item.agentsStates && typeof item.agentsStates === 'object') {
            for (const [agentKey, state] of Object.entries(item.agentsStates)) {
              const stLabel = typeof state === 'string' ? state : (state?.status ?? safeJson(state))
              lines.push(`- ${agentKey}: ${stLabel}`)
            }
          }
          onEvent({
            type: 'tool-end',
            callId: id,
            name,
            output: lines.join('\n'),
            isError: item.status === 'failed',
          })
          return
        }
        return
      }

      if (method === 'thread/tokenUsage/updated' && params.tokenUsage) {
        const readBreakdown = (b) => b && typeof b === 'object' ? {
          inputTokens: Number(b.inputTokens ?? 0),
          cacheReadTokens: Number(b.cachedInputTokens ?? b.cacheReadTokens ?? 0),
          cacheWriteTokens: Number(b.cacheWriteInputTokens ?? b.cacheWriteTokens ?? 0),
          outputTokens: Number(b.outputTokens ?? 0),
          reasoningTokens: Number(b.reasoningOutputTokens ?? 0),
        } : null
        const total = readBreakdown(params.tokenUsage.total)
        const last = readBreakdown(params.tokenUsage.last)
        const modelCtxWin = positiveInt(
          params.tokenUsage.modelContextWindow
          ?? params.tokenUsage.model_context_window
          ?? params.tokenUsage.contextWindow
          ?? params.tokenUsage.context_window,
        )
        const lastPromptUsed = last ? Math.max(0, Math.round(last.inputTokens + last.cacheWriteTokens)) : 0
        if (modelCtxWin || lastPromptUsed > 0) {
          onEvent({
            type: 'context',
            ...(modelCtxWin ? { contextWindow: modelCtxWin } : {}),
            ...(lastPromptUsed > 0 ? { usedTokens: lastPromptUsed } : {}),
          })
        }
        let step = null
        if (total) {
          if (prevThreadTotal !== null) {
            step = {
              inputTokens: Math.max(0, total.inputTokens - prevThreadTotal.inputTokens),
              cacheReadTokens: Math.max(0, total.cacheReadTokens - prevThreadTotal.cacheReadTokens),
              cacheWriteTokens: Math.max(0, total.cacheWriteTokens - prevThreadTotal.cacheWriteTokens),
              outputTokens: Math.max(0, total.outputTokens - prevThreadTotal.outputTokens),
              reasoningTokens: Math.max(0, total.reasoningTokens - prevThreadTotal.reasoningTokens),
            }
          } else if (!externalSessionId) {
            step = total
          } else {
            step = last ?? total
          }
          prevThreadTotal = total
        } else if (last) {
          step = last
        }
        if (step) {
          if (!turnAccumulated) {
            turnAccumulated = { ...step }
          } else {
            turnAccumulated = {
              inputTokens: turnAccumulated.inputTokens + step.inputTokens,
              cacheReadTokens: turnAccumulated.cacheReadTokens + step.cacheReadTokens,
              cacheWriteTokens: turnAccumulated.cacheWriteTokens + step.cacheWriteTokens,
              outputTokens: turnAccumulated.outputTokens + step.outputTokens,
              reasoningTokens: turnAccumulated.reasoningTokens + step.reasoningTokens,
            }
          }
          onEvent({
            type: 'usage',
            ...turnAccumulated,
            inputTokensIncludesCache: true,
            cumulative: true,
          })
        }
        return
      }

      if (method === 'turn/completed' && params.turn) {
        const turnObj = params.turn
        if (completedTurns.has(turnObj.id) || (activeTurnId && turnObj.id && turnObj.id !== activeTurnId)) return
        if (turnObj.id) completedTurns.add(turnObj.id)
        activeTurnId = null
        if (turnObj.status === 'failed') {
          const msg = turnObj.error?.message || turnObj.error?.codexErrorInfo || 'Codex turn failed'
          onEvent({ type: 'error', message: String(msg) })
        }
        if (resolveTurnDone) {
          const r = resolveTurnDone
          resolveTurnDone = null
          rejectTurnDone = null
          r(turnObj)
        }
      }
    }

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      buffer += chunk
      let idx
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }

        if (msg.id !== undefined && msg.method !== undefined) {
          // Server-initiated request (approvals, user input, elicitation)
          void handleServerRequest(msg.id, msg.method, msg.params)
          continue
        }
        if (msg.id !== undefined && pending.has(msg.id)) {
          const { res, rej } = pending.get(msg.id)
          pending.delete(msg.id)
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)))
          else res(msg.result)
          continue
        }
        if (msg.method) {
          handleNotification(msg.method, msg.params)
        }
      }
    })

    child.on('error', (error) => finishErr(error))
    child.on('close', (code) => {
      if (!settled) {
        if (signal?.aborted) {
          finishErr(signal.reason ?? new DOMException('Aborted', 'AbortError'))
        } else {
          const detail = stderrText.trim().split(/\r?\n/).slice(-6).join('\n')
          finishErr(new Error(`Codex app-server closed unexpectedly (exit ${code})${detail ? `:\n${detail}` : ''}`))
        }
      }
    })

    ;(async () => {
      try {
        await sendRequest('initialize', {
          clientInfo: { name: 'dsh-agents-hub', title: 'DSH Agents Hub', version: HUB_VERSION },
          capabilities: { experimentalApi: true },
        })
        sendRaw({ jsonrpc: '2.0', method: 'initialized' })

        const checkThread = result => {
          if (options.modelOverrides && result.thread?.modelProvider !== options.modelOverrides.provider) {
            throw new Error('Codex 未确认 DSH 供应商，已停止请求')
          }
        }
        const threadParams = {
          ...(options.modelOverrides && { modelProvider: options.modelOverrides.provider }),
          cwd,
          approvalPolicy,
          sandbox,
          ...(model && model !== DEFAULT_MODEL_ID ? { model } : {}),
          ...(hubMcp?.mcpUrl ? {
            developerInstructions:
              'You are running inside DeepSeek Harness with the dsh_hub MCP server attached. '
              + 'Link finished files as [filename](./relative/path.ext) with %20 for spaces. '
              + 'For interactive questions prefer native `request_user_input` (no MCP deadline), or use `ask_user_question` for multi-select and free text. '
              + 'To orchestrate other agents (kimi, agy, pi, codex, dsh) as live DSH subagent sessions (sync, async parallel, or Git worktree), call `hub_list_agents`, `hub_delegate`, `hub_wait`, and `hub_message` (supports live mid-turn steering of running workers, "lead", or siblings; wait: false for non-blocking steer). '
              + 'DSH built-in & third-party PLUGIN tools plus MCP Manager tools are exposed directly as `dsh__*` and via `dsh_list_tools` / `dsh_call_tool`; for DSH\'s shared task board, call `hub_team_tasks`.',
          } : {}),
        }

        if (activeThreadId) {
          try {
            const resumed = await sendRequest('thread/resume', {
              threadId: activeThreadId,
              ...threadParams,
            })
            checkThread(resumed)
            if (resumed?.thread?.id) activeThreadId = resumed.thread.id
          } catch {
            activeThreadId = null
          }
        }

        if (!activeThreadId) {
          const started = await sendRequest('thread/start', {
            ...threadParams,
            ephemeral: false,
          })
          checkThread(started)
          activeThreadId = started?.thread?.id
          if (!activeThreadId) {
            throw new Error('Codex app-server did not return a thread id')
          }
          onEvent({ type: 'session', externalSessionId: activeThreadId })
        }

        // Wait briefly (typically ~11ms, capped at 1500ms) for `dsh_hub` MCP server to reach `ready`
        // before `turn/start` so its tools are guaranteed present on turn 1.
        if (hubMcp?.mcpUrl && !dshHubReady) {
          await new Promise((res) => {
            const t = setTimeout(res, 1500)
            resolveDshHubReady = () => { clearTimeout(t); res() }
          })
        }

        const drainFallbackSteers = () => {
          const batch = pendingFallbackSteers.splice(0)
          return {
            prompt: batch.map(p => p?.prompt).filter(Boolean).join('\n\n'),
            imagePaths: batch.flatMap(p => Array.isArray(p?.imagePaths) ? p.imagePaths : []),
          }
        }

        let currentPrompt = prompt
        let currentImagePaths = imagePaths
        for (let pass = 0; pass < 20; pass += 1) {
          if (signal?.aborted) {
            throw signal.reason ?? new DOMException('Aborted', 'AbortError')
          }
          // Fold any steer that arrived during Codex startup (`initialize`/`thread/start`/`dsh_hub` wait)
          if (pass === 0 && pendingFallbackSteers.length > 0) {
            const early = drainFallbackSteers()
            const committed = steerChannel?.commitRepromptStep?.({ interrupted: false })
            const extraPrompt = committed?.prompt || early.prompt
            const extraImages = committed?.imagePaths?.length ? committed.imagePaths : early.imagePaths
            if (extraPrompt) {
              currentPrompt = currentPrompt ? `${currentPrompt}\n\n${extraPrompt}` : extraPrompt
            }
            if (extraImages.length > 0) {
              currentImagePaths = [...currentImagePaths, ...extraImages]
            }
          }

          turnAccumulated = null
          const turnDonePromise = new Promise((res, rej) => {
            resolveTurnDone = res
            rejectTurnDone = rej
          })

          const input = currentPrompt ? [{ type: 'text', text: currentPrompt, text_elements: [] }] : []
          for (const imgPath of currentImagePaths) {
            input.push({ type: 'localImage', path: imgPath })
          }

          let started
          turnReady = new Promise(resolve => { started = resolve })
          inTurnCall = true
          try {
            let turnStartRes = null
            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                turnStartRes = await sendRequest('turn/start', {
                  threadId: activeThreadId,
                  input,
                  ...(options.codexTier ? { serviceTierForTurn: options.codexTier } : {}),
                  ...(reasoningEffort ? { effort: reasoningEffort } : {}),
                })
                break
              } catch (startErr) {
                const msg = String(startErr?.message || startErr || '')
                if (!/already.*running|in progress|being interrupted|busy/i.test(msg) || attempt === 2 || signal?.aborted) {
                  throw startErr
                }
                await new Promise(r => setTimeout(r, 300 * (attempt + 1)))
              }
            }
            // A completion can be delivered in the same stdout chunk as the start receipt.
            if (resolveTurnDone) activeTurnId = turnStartRes?.turn?.id ?? null
            started()
            await turnDonePromise
            // A rejection arriving after completion still belongs to this pass.
            let waiting
            do { waiting = steering; await waiting } while (waiting !== steering)
          } finally {
            started()
            inTurnCall = false
            activeTurnId = null
            resolveTurnDone = null
            rejectTurnDone = null
          }
          if (pendingFallbackSteers.length > 0 && !signal?.aborted && pass < 19) {
            const next = drainFallbackSteers()
            steerChannel?.commitRepromptStep?.({ interrupted: false })
            currentPrompt = next.prompt || ''
            currentImagePaths = next.imagePaths ?? []
            continue
          }
          break
        }
        loopFinished = true
        finishOk()
      } catch (err) {
        finishErr(err instanceof Error ? err : new Error(String(err)))
      }
    })()
  })
}

// ---------------------------------------------------------------------------
// Unified turn execution & live model discovery
// ---------------------------------------------------------------------------

/**
 * Execute one multi-turn-capable CLI turn for any supported runtime.
 *
 * @param {{
 *   runtime: 'codex' | 'kimi' | 'pi' | 'agy',
 *   command: string,
 *   prompt: string,
 *   cwd: string,
 *   externalSessionId?: string,
 *   model?: string,
 *   reasoningEffort?: string,
 *   imagePaths?: string[],
 *   runtimeConfig?: Record<string, any>,
 *   dshPermissions?: { preset?: string, planActive?: boolean },
 *   onApprovalRequest?: (req: any) => Promise<string>,
 *   onUserQuestion?: (req: any) => Promise<any>,
 *   signal?: AbortSignal,
 *   onEvent: (event: object) => void,
 * }} options
 */
export async function runCliTurn(options) {
  const {
    runtime,
    command,
    prompt,
    cwd,
    externalSessionId,
    model: configuredModel,
    reasoningEffort: configuredEffort,
    imagePaths = [],
    runtimeConfig = {},
    dshPermissions = {},
    permissionOverride = null,
    hubMcp = null,
    steerChannel = null,
    onApprovalRequest,
    onUserQuestion,
    signal,
    onEvent,
  } = options

  const mappedPerm = mapDshPermissionForRuntime(runtime, dshPermissions, runtimeConfig, permissionOverride)

  let args
  let parser
  let stdinText
  const launch = modelLaunch(runtime, options.modelGateway, options.env)
  const spawnEnv = launch.env
  const model = launch.model ?? configuredModel
  // The selected DSH effort need not be a valid CLI flag.
  const reasoningEffort = options.modelGateway ? undefined : configuredEffort
  let preassignedSessionId = externalSessionId

  switch (runtime) {
    case 'codex':
      await runCodexAppServerTurn({
        command,
        env: launch.env,
        modelOverrides: options.modelGateway ? launch : undefined,
        codexTier: options.modelGateway ? undefined : options.codexTier,
        prompt,
        cwd,
        externalSessionId,
        model,
        reasoningEffort,
        imagePaths,
        sandbox: mappedPerm.sandbox,
        approvalPolicy: mappedPerm.approvalPolicy,
        autoApproveAll: mappedPerm.autoApproveAll,
        hubMcp,
        steerChannel,
        onApprovalRequest,
        onUserQuestion,
        signal,
        onEvent,
      })
      return

    case 'kimi':
      await runKimiStreamTurn({
        imagePaths,
        runtime: 'kimi',
        command,
        prompt,
        cwd,
        externalSessionId,
        model,
        reasoningEffort,
        mode: mappedPerm.mode,
        autoApproveAll: mappedPerm.autoApproveAll,
        hubMcp,
        steerChannel,
        onApprovalRequest,
        onUserQuestion,
        signal,
        onEvent,
      })
      return

    case 'pi':
      // Pi's `--session-id` accepts a stable UUID and auto-creates/resumes it in cwd.
      if (!preassignedSessionId) {
        preassignedSessionId = randomUUID()
        onEvent({ type: 'session', externalSessionId: preassignedSessionId })
      }
      await runPiRpcTurn({
        env: launch.env,
        command,
        prompt,
        cwd,
        externalSessionId: preassignedSessionId,
        model,
        reasoningEffort,
        imagePaths,
        extraArgs: Array.isArray(runtimeConfig.extraArgs) ? runtimeConfig.extraArgs : [],
        permissionArgs: Array.isArray(mappedPerm.extraArgs) ? mappedPerm.extraArgs : [],
        hubMcp,
        steerChannel,
        signal,
        onEvent,
      })
      return

    case 'agy':
      await runKimiStreamTurn({
        imagePaths,
        runtime: 'agy',
        agyExecutor: options.agyExecutor,
        command,
        prompt,
        cwd,
        externalSessionId,
        model,
        reasoningEffort,
        mode: mappedPerm.mode,
        autoApproveAll: mappedPerm.autoApproveAll,
        hubMcp,
        steerChannel,
        onApprovalRequest,
        onUserQuestion,
        signal,
        onEvent,
      })
      return

    case 'workbuddy': {
      const resolved = resolveRuntimeCommand('workbuddy', command)
      if (!resolved) throw new Error('WorkBuddy / CodeBuddy CLI (codebuddy) 未找到。')
      const acpArgs = ['--acp']
      if (model && model !== DEFAULT_MODEL_ID) acpArgs.push('--model', model)
      if (reasoningEffort) acpArgs.push('--effort', reasoningEffort)
      if (mappedPerm.mode) acpArgs.push('--permission-mode', mappedPerm.mode)
      await runKimiStreamTurn({
        imagePaths,
        runtime: 'workbuddy',
        command: resolved,
        acpArgs,
        prompt,
        cwd,
        externalSessionId,
        model,
        reasoningEffort,
        mode: mappedPerm.mode,
        autoApproveAll: mappedPerm.autoApproveAll,
        hubMcp,
        steerChannel,
        onApprovalRequest,
        onUserQuestion,
        signal,
        onEvent,
      })
      return
    }

    case 'minimax': {
      const resolved = resolveRuntimeCommand('minimax', command)
      if (!resolved) throw new Error('MiniMax Code CLI (mcode) 未找到，请在「插件 → dsh-agents-hub → 设置」中安装或配置路径。')
      const overlayPath = buildMinimaxConfigOverlay(options.minimaxAdvisor)
      const acpArgs = overlayPath ? ['acp', '--config', overlayPath] : ['acp']
      try {
        await runKimiStreamTurn({
          imagePaths,
          runtime: 'minimax',
          command: resolved,
          acpArgs,
          prompt,
          cwd,
          externalSessionId,
          model,
          reasoningEffort,
          mode: mappedPerm.mode,
          autoApproveAll: mappedPerm.autoApproveAll,
          hubMcp,
          steerChannel,
          onApprovalRequest,
          onUserQuestion,
          signal,
          onEvent,
        })
      } finally {
        if (overlayPath) {
          try { unlinkSync(overlayPath) } catch { /* ignore */ }
        }
      }
      return
    }

    case 'qoder':
    case 'claude': {
      const resolved = resolveRuntimeCommand(runtime, command)
      if (!resolved) {
        throw new Error(`${RUNTIME_META[runtime].name} CLI 未找到。`)
      }
      await runStreamJsonCliTurn({
        env: launch.env,
        modelArgs: launch.args,
        imagePaths,
        runtime,
        resolved,
        prompt,
        cwd,
        externalSessionId,
        model,
        reasoningEffort,
        permissionMode: mappedPerm.mode,
        hubMcp,
        steerChannel,
        signal,
        onEvent,
      })
      return
    }

    case 'zcode': {
      const resolved = resolveRuntimeCommand('zcode', command)
      if (!resolved) throw new Error('ZCode CLI (zcode) 未找到。')
      await runZcodeAppServerTurn({
        resolved,
        prompt,
        cwd,
        externalSessionId,
        model,
        reasoningEffort,
        mode: mappedPerm.mode || 'yolo',
        autoApproveAll: mappedPerm.autoApproveAll,
        hubMcp,
        steerChannel,
        onApprovalRequest,
        onUserQuestion,
        signal,
        onEvent,
      })
      return
    }

    case 'doubao': {
      const resolved = resolveRuntimeCommand(runtime, command)
      if (!resolved) throw new Error('未找到豆包 CLI，请先在「插件 → dsh-agents-hub → 设置」中安装。')
      const mode = mappedPerm.mode || 'default'
      const acpArgs = ['acp', 'serve', '--permission-mode', mode]
      if (model && model !== DEFAULT_MODEL_ID) acpArgs.push('--model', model)
      if (reasoningEffort) acpArgs.push('--effort', reasoningEffort)
      await runKimiStreamTurn({
        imagePaths,
        runtime, command: resolved, acpArgs, prompt, cwd, externalSessionId, model, reasoningEffort,
        mode, autoApproveAll: mappedPerm.autoApproveAll, hubMcp, steerChannel,
        onApprovalRequest, onUserQuestion, signal, onEvent,
      })
      return
    }
    case 'opencode': {
      const resolved = resolveRuntimeCommand('opencode', command)
      if (!resolved) throw new Error('OpenCode CLI (opencode) 未找到。请在设置中配置 opencode 路径或安装 OpenCode。')
      await runKimiStreamTurn({
        imagePaths,
        runtime: 'opencode',
        env: launch.env,
        requireModel: Boolean(options.modelGateway),
        command: resolved,
        acpArgs: ['acp'],
        prompt,
        cwd,
        externalSessionId,
        model,
        reasoningEffort,
        mode: mappedPerm.mode || 'build',
        autoApproveAll: mappedPerm.autoApproveAll,
        hubMcp,
        steerChannel,
        onApprovalRequest,
        onUserQuestion,
        signal,
        onEvent,
      })
      return
    }

    default:
      throw new Error(`Unsupported CLI runtime: ${runtime}`)
  }

  let sawError = false
  const wrappedEmit = (ev) => {
    if (ev.type === 'error') sawError = true
    onEvent(ev)
  }

  // Re-bind parser with error tracking
  if (runtime === 'codex') parser = createCodexParser(wrappedEmit)
  else if (runtime === 'kimi') parser = createKimiParser(wrappedEmit)
  else if (runtime === 'pi') parser = createPiParser(wrappedEmit)
  else if (runtime === 'agy') parser = createAgyParser(wrappedEmit)

  const extraArgs = Array.isArray(runtimeConfig.extraArgs) ? runtimeConfig.extraArgs : []
  const finalArgs = extraArgs.length > 0 ? [...extraArgs, ...args] : args

  const { exitCode, stderr } = await runJsonLinesProcess({
    command,
    args: finalArgs,
    cwd,
    env: spawnEnv,
    stdinText,
    signal,
    onJson: (obj) => parser.handle(obj),
  })

  if (exitCode !== 0 && !sawError) {
    const detail = stderr.trim().split(/\r?\n/).slice(-6).join('\n')
    onEvent({
      type: 'error',
      message: `${RUNTIME_META[runtime].name} exited with code ${exitCode}${detail ? `:\n${detail}` : ''}`,
    })
  }
}

// ---------------------------------------------------------------------------
// Live model list parsers & real-time discovery (zero hardcoded model IDs)
// ---------------------------------------------------------------------------

function normalizeEfforts(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const id = typeof item === 'string'
      ? item
      : (item?.reasoningEffort ?? item?.effort ?? item?.id ?? '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
      ...(typeof item === 'object' && item?.description ? { description: item.description } : {}),
    })
  }
  return out
}

/** Parse `pi --list-models` tabular stdout. */
export function parsePiModelsOutput(stdout) {
  if (!stdout) return []
  const models = []
  const seen = new Set()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || /^provider\s+model\b/i.test(line) || /^[-=]+$/.test(line)) continue
    const cols = line.split(/\s+/)
    if (cols.length < 2) continue
    const [provider, model, context, , thinking, images] = cols
    const id = `${provider}/${model}`
    if (seen.has(id)) continue
    seen.add(id)
    const supportsThinking = thinking === 'yes'
    const contextWindow = parseContextCount(context)
    models.push({
      id,
      name: `${model} (${provider})`,
      description: context ? `context ${context}${supportsThinking ? ' · thinking' : ''}` : undefined,
      ...(contextWindow ? { contextWindow } : {}),
      supportsThinking,
      ...(images === 'yes' || images === 'no' ? { inputModalities: images === 'yes' ? ['text', 'image'] : ['text'] } : {}),
      efforts: supportsThinking ? RUNTIME_META.pi.efforts : [],
    })
  }
  return models
}

/**
 * Parse `agy models` TSV stdout (`<id>\t<name>`), folding `<base>-<effort>`
 * variants (like `gemini-4-neon-high` / `Gemini Neon (High)`) into clean base
 * models with per-model reasoning efforts so DSH's Model + Effort pickers map
 * 1:1 to `agy acp`'s `model` and `thought_level` options.
 */
export function parseAgyModelsOutput(stdout) {
  if (!stdout) return []
  const effortOrder = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
  const byBase = new Map()
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || !line.includes('\t')) continue
    const [rawId, rawName] = line.split('\t').map(s => s.trim())
    if (!rawId) continue

    const m = /^(.+)-(none|minimal|low|medium|high|xhigh|max)$/.exec(rawId)
    if (m) {
      const baseId = m[1]
      const effortId = m[2]
      const cleanName = (rawName || baseId).replace(/\s*\((?:None|Minimal|Low|Medium|High|XHigh|Extra|Max)\)\s*$/i, '').trim()
      let entry = byBase.get(baseId)
      if (!entry) {
        entry = { id: baseId, name: cleanName || baseId, efforts: [] }
        byBase.set(baseId, entry)
      }
      if (!entry.efforts.some(e => e.id === effortId)) {
        entry.efforts.push({ id: effortId, name: effortId.charAt(0).toUpperCase() + effortId.slice(1) })
      }
    } else if (!byBase.has(rawId)) {
      byBase.set(rawId, { id: rawId, name: rawName || rawId, efforts: [] })
    }
  }
  for (const entry of byBase.values()) {
    entry.efforts.sort((a, b) => effortOrder.indexOf(a.id) - effortOrder.indexOf(b.id))
  }
  return [...byBase.values()]
}

/** Parse `kimi provider list --json` output into model entries. */
export function parseKimiModelsOutput(stdout) {
  if (!stdout) return []
  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch {
    return []
  }
  const rawModels = parsed?.models
  if (!rawModels || typeof rawModels !== 'object') return []
  const models = []
  const seen = new Set()
  for (const [alias, info] of Object.entries(rawModels)) {
    if (!alias || seen.has(alias) || !info || typeof info !== 'object') continue
    seen.add(alias)
    const displayName = typeof info.displayName === 'string' && info.displayName.trim()
      ? info.displayName.trim()
      : alias
    const providerLabel = typeof info.provider === 'string' ? info.provider : ''
    const contextWindow = positiveInt(info.maxContextSize ?? info.contextWindow ?? info.context_window)
    const ctxSize = contextWindow
      ? `${Math.round(contextWindow / 1000)}K ctx`
      : ''
    const descParts = [providerLabel, ctxSize].filter(Boolean)
    const efforts = normalizeEfforts(info.supportEfforts)
    models.push({
      id: alias,
      name: displayName === alias ? alias : `${displayName} (${alias})`,
      ...(descParts.length > 0 ? { description: descParts.join(' · ') } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      efforts,
      ...(typeof info.defaultEffort === 'string' ? { defaultEffort: info.defaultEffort } : {}),
    })
  }
  return models
}

/** Parse Codex `model/list` (app-server RPC) or `models_cache.json` entries. */
export function parseCodexModelsList(list) {
  if (!Array.isArray(list)) return []
  const models = []
  const seen = new Set()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    if (item.visibility && item.visibility !== 'list') continue
    if (item.hidden === true) continue
    const id = item.id ?? item.model ?? item.slug
    if (typeof id !== 'string' || !id || seen.has(id)) continue
    seen.add(id)
    const name = item.displayName ?? item.display_name ?? item.name ?? id
    const efforts = normalizeEfforts(item.supportedReasoningEfforts ?? item.supported_reasoning_levels)
    const defaultEffort = item.defaultReasoningEffort ?? item.default_reasoning_level
    const contextWindow = positiveInt(item.context_window ?? item.contextWindow ?? item.max_context_window)
    const input = item.inputModalities ?? item.input_modalities
    const tiers = item.serviceTiers ?? item.service_tiers
    const legacy = item.additionalSpeedTiers ?? item.additional_speed_tiers
    const fastTier = (Array.isArray(tiers) && tiers.find(t => t?.id === 'priority' || t?.id === 'fast')?.id)
      || (Array.isArray(legacy) && legacy.includes('fast') ? 'priority' : undefined)
    const baseDesc = typeof item.description === 'string' ? item.description.trim() : ''
    const fastNote = fastTier ? '支持 Fast 加速（高消耗）' : ''
    const desc = [baseDesc, fastNote && !baseDesc.includes(fastNote) ? fastNote : ''].filter(Boolean).join(' · ')
    models.push({
      id,
      name: String(name),
      ...(desc ? { description: desc } : {}),
      ...(fastTier ? { fastTier } : {}),
      ...(Array.isArray(input) && input.length ? { inputModalities: input.filter(v => v === 'text' || v === 'image') } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      efforts,
      ...(typeof defaultEffort === 'string' ? { defaultEffort } : {}),
    })
  }
  return models
}

/** Query live `codex app-server` `model/list` over stdio JSON-RPC. */
export function queryCodexAppServerModels(command, { timeoutMs = 6000, env = process.env } = {}) {
  const target = resolveSpawnTarget(command, env)
  if (!target) return Promise.resolve([])

  return new Promise((resolvePromise) => {
    let settled = false
    let buffer = ''
    const child = spawnCli(target.command, [...target.prefixArgs, 'app-server'], {
      env,
      shell: target.shell,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })

    const finish = (models) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      killProcessTree(child)
      resolvePromise(models)
    }

    const timer = setTimeout(() => finish([]), timeoutMs)
    timer.unref()

    child.stdin?.on('error', () => { /* ignore EPIPE */ })
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      buffer += chunk
      let idx
      while ((idx = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line) continue
        try {
          const msg = JSON.parse(line)
          if (msg.id === 1 && !msg.error) {
            child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`)
            child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'model/list', params: {} })}\n`)
          } else if (msg.id === 2) {
            const raw = msg.result?.data ?? msg.result?.models ?? msg.result
            finish(parseCodexModelsList(raw))
            return
          }
        } catch {
          // ignore malformed line
        }
      }
    })

    child.on('error', () => finish([]))
    child.on('close', () => finish([]))

    try {
      child.stdin?.write(`${JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { clientInfo: { name: 'dsh-agents-hub', version: HUB_VERSION } },
      })}\n`)
    } catch {
      finish([])
    }
  })
}

/** Read a `{ slug: contextWindow }` map from `$CODEX_HOME/models_cache.json`. */
export function readCodexModelContextWindows(env = process.env) {
  const codexHome = env.CODEX_HOME || join(homedir(), '.codex')
  const cachePath = join(codexHome, 'models_cache.json')
  if (!existsSync(cachePath)) return {}
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8'))
    const raw = Array.isArray(parsed?.models) ? parsed.models : (Array.isArray(parsed) ? parsed : [])
    const map = {}
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const id = item.id ?? item.model ?? item.slug
      const ctx = positiveInt(item.context_window ?? item.contextWindow ?? item.max_context_window)
      if (typeof id === 'string' && id && ctx) {
        map[id] = ctx
      }
    }
    return map
  } catch {
    return {}
  }
}

/** Merge `contextWindow` metadata from a `{ id: contextWindow }` map into Codex models. */
export function mergeCodexContextWindows(models, contextWindowMap) {
  if (!Array.isArray(models) || !contextWindowMap || typeof contextWindowMap !== 'object') {
    return Array.isArray(models) ? models : []
  }
  return models.map((m) => {
    if (!m || m.contextWindow) return m
    const ctx = positiveInt(contextWindowMap[m.id])
    return ctx ? { ...m, contextWindow: ctx } : m
  })
}

/** Fallback: read `$CODEX_HOME/models_cache.json` if app-server RPC is unavailable. */
export function readCodexModelsCache(env = process.env) {
  const codexHome = env.CODEX_HOME || join(homedir(), '.codex')
  const cachePath = join(codexHome, 'models_cache.json')
  if (!existsSync(cachePath)) return []
  try {
    const parsed = JSON.parse(readFileSync(cachePath, 'utf8'))
    return parseCodexModelsList(parsed?.models ?? parsed)
  } catch {
    return []
  }
}

/**
 * Parse `[models."<alias>"]` sections from Kimi's `config.toml` directly as a
 * fast, zero-spawn fallback (and union source) so custom providers/models are
 * never lost if `kimi provider list --json` times out under parallel load.
 */
export function parseKimiConfigToml(tomlText) {
  if (!tomlText || typeof tomlText !== 'string') return []
  const models = []
  const seen = new Set()
  let current = null

  const flush = () => {
    if (!current || seen.has(current.alias)) return
    seen.add(current.alias)
    const displayName = current.displayName || current.alias
    const descParts = [
      current.provider,
      current.maxContextSize ? `${Math.round(current.maxContextSize / 1000)}K ctx` : '',
    ].filter(Boolean)
    const contextWindow = positiveInt(current.maxContextSize)
    models.push({
      id: current.alias,
      name: displayName === current.alias ? current.alias : `${displayName} (${current.alias})`,
      ...(descParts.length > 0 ? { description: descParts.join(' · ') } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      efforts: normalizeEfforts(current.supportEfforts),
      ...(current.defaultEffort ? { defaultEffort: current.defaultEffort } : {}),
    })
  }

  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue

    const sectionMatch = /^\[(.+)\]$/.exec(line)
    if (sectionMatch) {
      flush()
      current = null
      const header = sectionMatch[1].trim()
      const modelSection = /^models\.(?:"([^"]+)"|'([^']+)'|([^\s.\]]+))$/.exec(header)
      if (modelSection) {
        current = { alias: modelSection[1] ?? modelSection[2] ?? modelSection[3] }
      }
      continue
    }

    if (!current) continue

    const strVal = (key) => {
      const m = new RegExp(`^${key}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(line)
      return m ? (m[1] ?? m[2]) : null
    }
    const numVal = (key) => {
      const m = new RegExp(`^${key}\\s*=\\s*(\\d+)`).exec(line)
      return m ? Number(m[1]) : null
    }
    const arrVal = (key) => {
      const m = new RegExp(`^${key}\\s*=\\s*\\[([^\\]]*)\\]`).exec(line)
      if (!m) return null
      return [...m[1].matchAll(/"([^"]+)"|'([^']+)'/g)].map(x => x[1] ?? x[2])
    }

    const p = strVal('provider')
    if (p !== null) current.provider = p
    const dn = strVal('display_name')
    if (dn !== null) current.displayName = dn
    const de = strVal('default_effort')
    if (de !== null) current.defaultEffort = de
    const ctx = numVal('max_context_size')
    if (ctx !== null) current.maxContextSize = ctx
    const se = arrVal('support_efforts')
    if (se !== null) current.supportEfforts = se
  }
  flush()
  return models
}

/** Read Kimi models from local config.toml files (`.kimi-code` / `.kimi` / `KIMI_CONFIG_FILE`). */
export function readKimiConfigModels(env = process.env) {
  const candidates = []
  if (env.KIMI_CONFIG_FILE) candidates.push(env.KIMI_CONFIG_FILE)
  if (env.KIMI_SHARE_DIR) candidates.push(join(env.KIMI_SHARE_DIR, 'config.toml'))
  candidates.push(join(homedir(), '.kimi-code', 'config.toml'))
  candidates.push(join(homedir(), '.kimi', 'config.toml'))

  const merged = []
  const seen = new Set()
  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue
    try {
      const parsed = parseKimiConfigToml(readFileSync(filePath, 'utf8'))
      for (const m of parsed) {
        if (!seen.has(m.id)) {
          seen.add(m.id)
          merged.push(m)
        }
      }
    } catch {
      // ignore unreadable config
    }
  }
  return merged
}

/**
 * Discover available models live from each native CLI (no hardcoded model lists).
 * Always starts with `default` (delegating to the CLI's own configured default).
 *
 * @param {'codex' | 'kimi' | 'pi' | 'agy'} runtime
 * @param {string} command
 * @param {string[]} [configuredModels]
 */
export async function discoverModels(runtime, command, configuredModels = []) {
  const meta = RUNTIME_META[runtime]
  const base = [{
    id: DEFAULT_MODEL_ID,
    name: `${meta.name} 默认模型`,
    description: `使用 ${meta.name} 本地默认配置`,
    efforts: meta.efforts,
  }]

  const extras = []
  const seen = new Set([DEFAULT_MODEL_ID])

  for (const id of configuredModels) {
    if (typeof id === 'string' && id.trim() && !seen.has(id.trim())) {
      seen.add(id.trim())
      extras.push({ id: id.trim(), name: id.trim(), efforts: meta.efforts })
    }
  }

  let discovered = []
  if (runtime === 'codex') {
    discovered = await queryCodexAppServerModels(command, { timeoutMs: 12000 })
    if (discovered.length === 0) {
      discovered = readCodexModelsCache()
    } else {
      discovered = mergeCodexContextWindows(discovered, readCodexModelContextWindows())
    }
  } else if (runtime === 'kimi') {
    const out = await runQuickCommand(command, ['provider', 'list', '--json'], { timeoutMs: 12000 })
    const fromCli = parseKimiModelsOutput(out)
    const fromToml = readKimiConfigModels()
    // Union CLI output and local config.toml so custom models always appear even if CLI times out
    const byId = new Map()
    for (const m of fromCli) byId.set(m.id, m)
    for (const m of fromToml) if (!byId.has(m.id)) byId.set(m.id, m)
    discovered = [...byId.values()]
  } else if (runtime === 'pi') {
    const out = await runQuickCommand(command, ['--list-models'], { timeoutMs: 10000 })
    discovered = parsePiModelsOutput(out)
  } else if (runtime === 'agy') {
    const out = await runQuickCommand(command, ['models'], { timeoutMs: 12000 })
    discovered = parseAgyModelsOutput(out)
  } else if (runtime === 'workbuddy') {
    const resolved = resolveRuntimeCommand('workbuddy', command)
    if (resolved) discovered = await queryAcpSessionModels(resolved, ['--acp'], { timeoutMs: 12000 })
  } else if (runtime === 'minimax') {
    const resolved = resolveRuntimeCommand('minimax', command)
    if (resolved) discovered = await queryAcpSessionModels(resolved, ['acp'], { timeoutMs: 12000 })
  } else if (runtime === 'doubao') {
    const resolved = resolveRuntimeCommand(runtime, command)
    if (resolved) {
      const out = await runQuickCommand(resolved.command, [...resolved.prefixArgs, 'model', 'list', '--json'], { timeoutMs: 12000 })
      discovered = parseDoubaoModels(out)
    }
  } else if (runtime === 'qoder') {
    const resolved = resolveRuntimeCommand('qoder', command)
    if (resolved) {
      const out = await runQuickCommand(resolved.command, [...resolved.prefixArgs, '--list-models'], { timeoutMs: 10000 })
      discovered = parseQoderModelsOutput(out)
    }
  } else if (runtime === 'zcode') {
    const resolved = resolveRuntimeCommand('zcode', command)
    if (resolved) {
      discovered = await queryZcodeAppServerModels(resolved, { timeoutMs: 10000 })
    }
    if (discovered.length === 0) {
      discovered = readZcodeModels()
    }
  } else if (runtime === 'claude') {
    discovered = [
      { id: 'sonnet', name: 'Claude Sonnet (latest)', efforts: RUNTIME_META.claude.efforts },
      { id: 'opus', name: 'Claude Opus (latest)', efforts: RUNTIME_META.claude.efforts },
      { id: 'haiku', name: 'Claude Haiku (latest)', efforts: [] },
    ]
  } else if (runtime === 'opencode') {
    const resolved = resolveRuntimeCommand('opencode', command)
    if (resolved) {
      discovered = await queryAcpSessionModels(resolved, ['acp'], { timeoutMs: 12000 })
      if (discovered.length === 0) {
        const out = await runQuickCommand(resolved.command, [...resolved.prefixArgs, 'models'], { timeoutMs: 10000 })
        discovered = parseOpenCodeModelsOutput(out)
      }
    }
  }

  for (const m of discovered) {
    if (!seen.has(m.id)) {
      seen.add(m.id)
      extras.push(m)
    } else if ((runtime === 'codex' && m.fastTier) || m.inputModalities) {
      const configured = extras.find(item => item.id === m.id)
      if (configured) Object.assign(configured, m)
    }
  }

  return [...base, ...extras]
}

/**
 * Format Anthropic-style server tool results (`web_search_tool_result` and
 * `web_fetch_tool_result`) emitted inside `stream-json` assistant messages.
 */
export function formatAnthropicServerToolResult(blk) {
  const type = blk?.type
  const content = blk?.content
  if (type === 'web_search_tool_result') {
    if (content && typeof content === 'object' && !Array.isArray(content) && content.type === 'web_search_tool_result_error') {
      return { output: String(content.error_code || 'web_search error'), isError: true }
    }
    if (Array.isArray(content)) {
      const lines = []
      const maxEntries = 20
      const maxChars = 8000
      let totalChars = 0
      for (const entry of content.slice(0, maxEntries)) {
        if (!entry || typeof entry !== 'object') continue
        const title = typeof entry.title === 'string' ? entry.title.trim() : ''
        const url = typeof entry.url === 'string' ? entry.url.trim() : ''
        const pageAge = typeof entry.page_age === 'string' && entry.page_age.trim() ? ` (${entry.page_age.trim()})` : ''
        const snippet = [entry.snippet, entry.summary, entry.description]
          .find(v => typeof v === 'string' && v.trim())?.trim() || ''
        const head = title && url ? `${title}${pageAge} — ${url}` : (title || url)
        const line = head ? (snippet ? `${head}\n  ${snippet}` : head) : (extractText(entry) || safeJson(entry))
        const formatted = `${lines.length + 1}. ${line}`
        if (totalChars + formatted.length > maxChars && lines.length > 0) {
          lines.push(`... (${content.length - lines.length} more results truncated)`)
          break
        }
        lines.push(formatted)
        totalChars += formatted.length
      }
      if (content.length > maxEntries && totalChars <= maxChars) {
        lines.push(`... (${content.length - maxEntries} more results truncated)`)
      }
      return { output: lines.length > 0 ? lines.join('\n') : '(no results)', isError: false }
    }
    return { output: extractText(content) || '(no results)', isError: false }
  }
  if (type === 'web_fetch_tool_result') {
    if (content && typeof content === 'object' && content.type === 'web_fetch_tool_result_error') {
      return { output: String(content.error_code || 'web_fetch error'), isError: true }
    }
    const url = typeof content?.url === 'string' ? content.url.trim() : ''
    const title = typeof content?.content?.title === 'string' ? content.content.title.trim() : ''
    const data = content?.content?.source?.data
    const body = data !== undefined ? extractText(data).trim() : extractText(content).trim()
    const header = [title, url].filter(Boolean).join(' — ')
    const text = header && body ? `${header}\n\n${body}` : (header || body || '(fetched)')
    return { output: text.length > 8000 ? `${text.slice(0, 8000)}\n... (truncated)` : text, isError: false }
  }
  return { output: extractText(content), isError: Boolean(blk?.is_error) }
}

/**
 * Create a stateful JSON event handler for Claude/Qoder `stream-json` output.
 * Handles `tool_use`, `tool_result`, plus Anthropic server tools
 * (`server_tool_use`, `web_search_tool_result`, `web_fetch_tool_result`).
 */
export function createStreamJsonEventHandler(onEvent, { onSession } = {}) {
  let sawStreamedText = false
  let sawError = false
  const toolNames = new Map()
  const seenAssistantUsageIds = new Set()

  return {
    get sawError() { return sawError },
    resetAttempt() {
      sawStreamedText = false
      sawError = false
      seenAssistantUsageIds.clear()
    },
    handle(obj) {
      if (!obj || typeof obj !== 'object') return
      if (typeof obj.session_id === 'string' && obj.session_id) {
        onSession?.(obj.session_id)
        onEvent({ type: 'session', externalSessionId: obj.session_id })
      }
      if (obj.type === 'stream_event' && obj.event) {
        const ev = obj.event
        if (ev.type === 'content_block_delta' && ev.delta) {
          if (ev.delta.type === 'thinking_delta' && typeof ev.delta.thinking === 'string') {
            onEvent({ type: 'thinking-delta', text: ev.delta.thinking })
          } else if (ev.delta.type === 'text_delta' && typeof ev.delta.text === 'string') {
            sawStreamedText = true
            onEvent({ type: 'text-delta', text: ev.delta.text })
          }
        }
        return
      }
      if (obj.type === 'assistant' && Array.isArray(obj.message?.content)) {
        const msgUsage = obj.message?.usage
        const msgId = typeof obj.message?.id === 'string' && obj.message.id ? obj.message.id : null
        if (msgUsage && typeof msgUsage === 'object' && (!msgId || !seenAssistantUsageIds.has(msgId))) {
          if (msgId) seenAssistantUsageIds.add(msgId)
          const inp = Number(msgUsage.input_tokens ?? 0)
          const out = Number(msgUsage.output_tokens ?? 0)
          const cacheRead = Number(msgUsage.cache_read_input_tokens ?? 0)
          const cacheWrite = Number(msgUsage.cache_creation_input_tokens ?? 0)
          const promptUsed = Math.max(0, Math.round(inp + cacheRead + cacheWrite))
          if (promptUsed > 0) {
            onEvent({ type: 'context', usedTokens: promptUsed })
          }
          if (inp > 0 || out > 0 || cacheRead > 0 || cacheWrite > 0) {
            onEvent({
              type: 'usage',
              inputTokens: inp,
              outputTokens: out,
              cacheReadTokens: cacheRead,
              cacheWriteTokens: cacheWrite,
              inputTokensIncludesCache: false,
              cumulative: false,
            })
          }
        }
        for (const blk of obj.message.content) {
          if (!blk || typeof blk !== 'object') continue
          if (blk.type === 'thinking' && typeof blk.thinking === 'string' && !sawStreamedText) {
            onEvent({ type: 'thinking-delta', text: blk.thinking })
          } else if (blk.type === 'text' && typeof blk.text === 'string' && !sawStreamedText) {
            onEvent({ type: 'text-delta', text: blk.text })
          } else if (blk.type === 'tool_use' || blk.type === 'server_tool_use') {
            const callId = String(blk.id || randomUUID())
            const name = String(blk.name || (blk.type === 'server_tool_use' ? 'server_tool' : 'tool'))
            toolNames.set(callId, name)
            onEvent({
              type: 'tool-start',
              callId,
              name,
              argumentsJson: safeJson(blk.input ?? {}),
            })
          } else if (blk.type === 'web_search_tool_result' || blk.type === 'web_fetch_tool_result') {
            const callId = String(blk.tool_use_id || '')
            const fallbackName = blk.type.replace(/_tool_result$/, '')
            const name = toolNames.get(callId) ?? fallbackName
            if (callId && !toolNames.has(callId)) {
              toolNames.set(callId, name)
              onEvent({ type: 'tool-start', callId, name, argumentsJson: '{}' })
            }
            const formatted = formatAnthropicServerToolResult(blk)
            onEvent({
              type: 'tool-end',
              callId,
              name,
              output: formatted.output,
              isError: formatted.isError,
            })
          }
        }
        sawStreamedText = false
        return
      }
      if (obj.type === 'user' && Array.isArray(obj.message?.content)) {
        for (const blk of obj.message.content) {
          if (blk?.type === 'tool_result') {
            const callId = String(blk.tool_use_id || '')
            const knownName = toolNames.get(callId)
            onEvent({
              type: 'tool-end',
              callId,
              ...(knownName ? { name: knownName } : {}),
              output: extractText(blk.content),
              isError: Boolean(blk.is_error),
            })
          }
        }
        return
      }
      if (obj.type === 'result') {
        if (obj.is_error) {
          sawError = true
          const detail = obj.result || (Array.isArray(obj.errors) && obj.errors.join('\n')) || obj.subtype || 'CLI 请求失败'
          onEvent({ type: 'error', message: String(detail) })
        }
        let resultCtxWindow = positiveInt(obj.context_window ?? obj.contextWindow)
        if (!resultCtxWindow && obj.modelUsage && typeof obj.modelUsage === 'object') {
          for (const entry of Object.values(obj.modelUsage)) {
            const cw = positiveInt(entry?.contextWindow ?? entry?.context_window)
            if (cw && (!resultCtxWindow || cw > resultCtxWindow)) resultCtxWindow = cw
          }
        }
        if (resultCtxWindow) {
          onEvent({ type: 'context', contextWindow: resultCtxWindow })
        }
        const rawCredits = obj.total_credits ?? obj.credits_used ?? obj.usage?.credits
        const creditsUsed = typeof rawCredits === 'number' && Number.isFinite(rawCredits) && rawCredits > 0 ? rawCredits : 0
        if ((obj.usage && typeof obj.usage === 'object') || creditsUsed > 0) {
          const u = obj.usage ?? {}
          onEvent({
            type: 'usage',
            inputTokens: Number(u.input_tokens ?? 0),
            outputTokens: Number(u.output_tokens ?? 0),
            cacheReadTokens: Number(u.cache_read_input_tokens ?? 0),
            cacheWriteTokens: Number(u.cache_creation_input_tokens ?? 0),
            inputTokensIncludesCache: false,
            cumulative: true,
            ...(creditsUsed > 0 ? { creditsUsed, creditsMode: 'total' } : {}),
          })
        }
      }
    },
  }
}

/**
 * Shared Claude/Qoder-compatible `-p --output-format stream-json` turn driver
 * with live thinking/text streaming, tool calls, `--resume`, and `dsh-hub` MCP.
 */
export async function runStreamJsonCliTurn({
  env = process.env,
  modelArgs = [],
  runtime,
  resolved,
  prompt,
  imagePaths = [],
  cwd,
  externalSessionId,
  model,
  reasoningEffort,
  permissionMode,
  hubMcp,
  steerChannel = null,
  signal,
  onEvent,
}) {
  const pendingSteerPrompts = []
  let abortedForSteer = false
  let attemptController = null
  let loopFinished = false
  let latestSessionId = externalSessionId || null
  let currentPrompt = prompt
  let currentImages = imagePaths

  steerChannel?.registerHandler?.(async (steerPayload) => {
    if (loopFinished) return 'ignored'
    if (steerPayload?.prompt || steerPayload?.imagePaths?.length) pendingSteerPrompts.push(steerPayload)
    if (steerPayload?.interrupt === true && !abortedForSteer && attemptController) {
      abortedForSteer = true
      try { attemptController.abort(new DOMException('Interrupted for steer', 'AbortError')) } catch { /* ignore */ }
    }
    return 'reprompt'
  })

  for (let pass = 0; pass < 20; pass += 1) {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('Aborted', 'AbortError')
    }
    if (pass === 0 && pendingSteerPrompts.length > 0) {
      const next = drainPrompts(pendingSteerPrompts, steerChannel)
      currentImages = [...currentImages, ...next.imagePaths]
      const steerText = next.prompt
      if (steerText) {
        currentPrompt = currentPrompt ? `${currentPrompt}\n\n${steerText}` : steerText
      }
    }
    const args = [...resolved.prefixArgs, ...modelArgs, '-p', '--output-format', 'stream-json']
    if (runtime === 'claude') {
      args.push('--verbose', '--include-partial-messages')
    }
    if (latestSessionId) args.push('--resume', latestSessionId)
    if (model && model !== DEFAULT_MODEL_ID) args.push('--model', model)
    if (reasoningEffort) {
      args.push(runtime === 'qoder' ? '--reasoning-effort' : '--effort', reasoningEffort)
    }
    if (permissionMode) args.push('--permission-mode', permissionMode)
    if (hubMcp?.mcpUrl && hubMcp?.token) {
      const mcpInline = JSON.stringify({
        mcpServers: {
          'dsh-hub': {
            type: 'http',
            url: hubMcp.mcpUrl,
            headers: { Authorization: `Bearer ${hubMcp.token}` },
          },
        },
      })
      args.push('--mcp-config', mcpInline)
    }
    let stdinText
    if (currentImages.length && runtime === 'claude') {
      args.push('--input-format', 'stream-json')
      const content = imagePrompt(currentPrompt, currentImages, true).map(block => block.type === 'text' ? block : {
        type: 'image', source: { type: 'base64', data: block.data, media_type: block.mimeType },
      })
      stdinText = JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n'
    } else {
      args.push('--', imagePrompt(currentPrompt, currentImages, false)[0]?.text || '')
    }

    const passController = new AbortController()
    attemptController = passController
    const onOuterAbort = () => passController.abort(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    signal?.addEventListener('abort', onOuterAbort, { once: true })

    const streamHandler = createStreamJsonEventHandler(onEvent, {
      onSession: (id) => { latestSessionId = id },
    })
    let exitCode = 0
    let stderr = ''
    try {
      const res = await runJsonLinesProcess({
        command: resolved.command,
        stdinText,
        args,
        cwd,
        env,
        signal: passController.signal,
        onJson: (obj) => streamHandler.handle(obj),
      })
      exitCode = res.exitCode
      stderr = res.stderr
    } catch (err) {
      if (!abortedForSteer || signal?.aborted) throw err
    } finally {
      signal?.removeEventListener('abort', onOuterAbort)
      if (attemptController === passController) attemptController = null
    }

    if (!signal?.aborted && pendingSteerPrompts.length > 0 && pass < 19 && (exitCode === 0 || abortedForSteer)) {
      const next = drainPrompts(pendingSteerPrompts, steerChannel)
      const nextPrompt = next.prompt
      // Only replay an unfinished prompt on an explicit pre-session interrupt.
      const replay = abortedForSteer && !latestSessionId
      currentImages = replay ? [...currentImages, ...next.imagePaths] : next.imagePaths
      currentPrompt = replay && currentPrompt ? currentPrompt + '\n\n' + nextPrompt : nextPrompt
      abortedForSteer = false
      continue
    }

    if (exitCode !== 0 && !streamHandler.sawError && !abortedForSteer) {
      const detail = stderr.trim().split(/\r?\n/).slice(-6).join('\n')
      onEvent({
        type: 'error',
        message: `${RUNTIME_META[runtime].name} exited with code ${exitCode}${detail ? `:\n${detail}` : ''}`,
      })
    }
    break
  }
  loopFinished = true
}

/**
 * Discover live models + credit multipliers + effort options from any standard ACP
 * server (`codebuddy --acp`, `mcode acp`, etc.) via `initialize` -> `session/new`.
 */
async function queryAcpSessionModels(resolved, acpArgs = ['acp'], { timeoutMs = 12000 } = {}) {
  return new Promise((resolve) => {
    let settled = false
    let supportsImages = false
    const finish = (list) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      killProcessTree(child)
      resolve(supportsImages ? list.map(model => ({ ...model, inputModalities: ['text', 'image'] })) : list)
    }

    const child = spawnCli(resolved.command, [...resolved.prefixArgs, ...acpArgs], {
      cwd: process.cwd(),
      shell: resolved.shell,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    const timer = setTimeout(() => finish([]), timeoutMs)
    let buf = ''
    child.stdin?.on('error', () => { /* ignore EPIPE */ })
    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        if (msg.id === 1 && msg.result) {
          supportsImages = msg.result.agentCapabilities?.promptCapabilities?.image === true
          try {
            child.stdin.write(JSON.stringify({
              jsonrpc: '2.0',
              id: 2,
              method: 'session/new',
              params: { cwd: process.cwd(), mcpServers: [] },
            }) + '\n')
          } catch { finish([]) }
        } else if (msg.id === 2) {
          const avail = msg.result?.models?.availableModels
          const cfgOpts = Array.isArray(msg.result?.configOptions) ? msg.result.configOptions : []
          const sharedEffortOpt = cfgOpts.find(o => o?.id === 'effort' || o?.category === 'thought_level')
          const sharedEfforts = normalizeEfforts(
            (sharedEffortOpt?.options ?? [])
              .map(e => (typeof e === 'string' ? e : e?.value))
              .filter(v => v && v !== 'default'),
          )
          if (Array.isArray(avail) && avail.length > 0) {
            const parsed = avail
              .filter(m => m && typeof m.modelId === 'string')
              .map((m) => {
                const rawEfforts = m._meta?.effortOptions
                  ?? m._meta?.['minimax-code/model']?.thinking?.effortOptions
                  ?? []
                const efforts = normalizeEfforts(
                  rawEfforts
                    .map(e => (typeof e === 'string' ? e : e?.value))
                    .filter(v => v && v !== 'default'),
                )
                const rawCredit = m._meta?.credits ?? m._meta?.creditMultiplier ?? m._meta?.multiplier ?? m.description
                const creditInfo = extractCreditMultiplier(rawCredit)
                const rawDesc = typeof m.description === 'string' ? m.description.trim() : ''
                const strippedDesc = creditInfo
                  ? rawDesc
                      .replace(/(?:^|[\s·(])x\d+(?:\.\d+)?(?:\s*credits?)?(?=$|[\s·),])/ig, ' ')
                      .replace(/(?:^|[\s·(])\d+(?:\.\d+)?\s*(?:x\s*credits?|倍\s*积分?)(?=$|[\s·),])/ig, ' ')
                      .replace(/\s*·\s*·\s*/g, ' · ')
                      .replace(/^[\s·]+|[\s·]+$/g, '')
                      .trim()
                  : rawDesc
                const mmMeta = m._meta?.['minimax-code/model']
                const extraHints = []
                if (mmMeta?.contextWindowOptionHints?.['1000000'] === 'higher_usage') {
                  extraHints.push('1M 上下文高消耗')
                }
                if (m.modelId.startsWith('custom_provider:')) {
                  extraHints.push('自定义 API（不扣积分）')
                }
                const desc = [strippedDesc, ...extraHints, creditInfo?.text || ''].filter(Boolean).join(' · ')
                const contextWindow = positiveInt(
                  mmMeta?.contextLimit
                  ?? m._meta?.defaultContextWindow
                  ?? m._meta?.maxInputTokens
                  ?? m._meta?.contextWindow
                  ?? m._meta?.context_window
                  ?? m._meta?.maxContextSize
                  ?? m.contextWindow,
                )
                return {
                  id: m.modelId,
                  name: m.name && m.name !== m.modelId ? `${m.name} (${m.modelId})` : m.modelId,
                  ...(desc ? { description: desc } : {}),
                  ...(contextWindow ? { contextWindow } : {}),
                  ...(efforts.length > 0 ? { efforts } : (sharedEfforts.length > 0 ? { efforts: sharedEfforts } : {})),
                }
              })
            finish(parsed)
          } else {
            const modelOpt = cfgOpts.find(o => o?.id === 'model' || o?.category === 'model')
            const opts = Array.isArray(modelOpt?.options) ? modelOpt.options : []
            const parsed = opts
              .filter(o => o && typeof o.value === 'string' && o.value.trim())
              .map((o) => {
                const id = o.value.trim()
                const cleanName = typeof o.name === 'string' && o.name.trim()
                  ? o.name.trim().replace(/^OpenCode\s*\/\s*/i, '')
                  : id
                const prov = id.includes('/') ? id.split('/')[0] : ''
                return {
                  id,
                  name: prov && prov !== 'opencode' ? `${cleanName} (${prov})` : cleanName,
                  ...(typeof o.description === 'string' && o.description ? { description: o.description } : {}),
                  ...(sharedEfforts.length > 0 ? { efforts: sharedEfforts } : {}),
                }
              })
            finish(parsed)
          }
        }
      }
    })
    child.on('error', () => finish([]))
    child.on('close', () => finish([]))
    try {
      child.stdin.write(JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: 1, clientCapabilities: {} },
      }) + '\n')
    } catch { finish([]) }
  })
}

/**
 * Read MiniMax Code's local `~/.minimax/config.yaml` `defaultAdvisor` config
 * without reading or returning any API keys.
 */
export function readMinimaxLocalAdvisor(env = process.env) {
  const cfgPath = env.MINIMAX_CONFIG_PATH || join(homedir(), '.minimax', 'config.yaml')
  if (!existsSync(cfgPath)) return { enabled: false, model: null }
  try {
    const raw = readFileSync(cfgPath, 'utf8')
    const match = /^defaultAdvisor:\s*\r?\n((?:[ \t]+[^\r\n]*\r?\n?)*)/m.exec(raw)
    if (!match) return { enabled: false, model: null }
    const block = match[1]
    const enMatch = /^\s+enabled:\s*(true|false)/m.exec(block)
    const modMatch = /^\s+model:\s*['"]?([^\r\n'"]+)['"]?/m.exec(block)
    return {
      enabled: enMatch ? enMatch[1] === 'true' : Boolean(modMatch),
      model: modMatch ? modMatch[1].trim() : null,
    }
  } catch {
    return { enabled: false, model: null }
  }
}

/**
 * Create a temporary MiniMax Code YAML config overriding ONLY `defaultAdvisor`
 * for this turn (never mutating the user's `~/.minimax/config.yaml`).
 * Returns `null` when `advisorChoice` is empty or `'follow-local'`.
 */
export function buildMinimaxConfigOverlay(advisorChoice, env = process.env) {
  const choice = typeof advisorChoice === 'string' ? advisorChoice.trim() : ''
  if (!choice || choice === 'follow-local') return null
  const cfgPath = env.MINIMAX_CONFIG_PATH || join(homedir(), '.minimax', 'config.yaml')
  if (!existsSync(cfgPath)) return null
  try {
    const src = readFileSync(cfgPath, 'utf8')
    const replacement = choice === 'off'
      ? 'defaultAdvisor:\n  enabled: false'
      : `defaultAdvisor:\n  enabled: true\n  model: ${JSON.stringify(choice)}`
    const nextYaml = /^defaultAdvisor:[\s\S]*?(?=\r?\n[^\s#]|$)/m.test(src)
      ? src.replace(/^defaultAdvisor:[\s\S]*?(?=\r?\n[^\s#]|$)/m, replacement)
      : `${src.trimEnd()}\n${replacement}\n`
    const outPath = join(tmpdir(), `dsh-mcode-cfg-${randomUUID().slice(0, 8)}.yaml`)
    writeFileSync(outPath, nextYaml, 'utf8')
    return outPath
  } catch {
    return null
  }
}

const QODER_BUILTIN_MODELS = Object.freeze([
  { id: 'auto', name: 'Auto (智能路由)', description: 'Qoder 自动选择最合适模型' },
  { id: 'ultimate', name: 'Ultimate (旗舰)', description: 'Qoder 最强推理与复杂任务档位' },
  { id: 'performance', name: 'Performance (高性能)', description: 'Qoder 均衡代码与分析档位' },
  { id: 'efficient', name: 'Efficient (高效)', description: 'Qoder 低积分高速响应档位' },
  { id: 'lite', name: 'Lite (轻量)', description: 'Qoder 极速低消耗档位' },
])

/**
 * Parse `opencode models` plain-text output (`provider/model` per line) as fallback
 * if ACP model query times out.
 */
export function parseOpenCodeModelsOutput(text) {
  if (!text) return []
  const models = []
  const seen = new Set()
  for (const rawLine of String(text).split(/\r?\n/)) {
    const id = rawLine.trim()
    if (!id || !id.includes('/') || /\s/.test(id) || seen.has(id)) continue
    seen.add(id)
    const [prov, ...rest] = id.split('/')
    const modelPart = rest.join('/')
    models.push({
      id,
      name: prov && prov !== 'opencode' ? `${modelPart} (${prov})` : modelPart,
      efforts: RUNTIME_META.opencode.efforts,
    })
  }
  return models
}

/**
 * Parse `qoderclicn --list-models` output into Qoder built-in routing tiers
 * PLUS user custom models (preserving the custom UUID `modelID` required by
 * `qoderclicn --model <modelID>`).
 */
export function parseQoderModelsOutput(stdout) {
  const models = []
  const seen = new Set()

  // Always expose Qoder's 5 official built-in routing tiers first
  for (const tier of QODER_BUILTIN_MODELS) {
    seen.add(tier.id)
    models.push({ ...tier, efforts: RUNTIME_META.qoder.efforts })
  }

  if (!stdout || /not logged in/i.test(stdout)) return models

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || /^[-=]+$/.test(line) || /^model\b/i.test(line)) continue
    // Custom model format: `DeepSeek-V4.1-Flash-1017 (ebf63efc-1efb-492f-8d54-ac83681567ee)`
    const customMatch = /^(.+?)\s+\(([0-9a-f]{8}-[0-9a-f-]{20,})\)\s*$/i.exec(line)
    if (customMatch) {
      const displayName = customMatch[1].trim()
      const modelId = customMatch[2].trim()
      if (!seen.has(modelId)) {
        seen.add(modelId)
        models.push({
          id: modelId,
          name: `${displayName} (自定义)`,
          description: `Qoder 自定义模型（不扣积分） · ${modelId.slice(0, 8)}`,
          efforts: RUNTIME_META.qoder.efforts,
        })
      }
      continue
    }
    const token = line.split(/\s+/)[0]
    if (!token || token.length < 2 || seen.has(token)) continue
    seen.add(token)
    models.push({ id: token, name: token, efforts: RUNTIME_META.qoder.efforts })
  }
  return models
}

function parseZcodeModelSpec(model, reasoningEffort, fallbackEffort = 'high') {
  if (!model || model === DEFAULT_MODEL_ID) return null
  const slashIdx = model.indexOf('/')
  if (slashIdx <= 0 || slashIdx >= model.length - 1) return null
  const providerId = model.slice(0, slashIdx)
  const modelId = model.slice(slashIdx + 1)
  const level = reasoningEffort || fallbackEffort
  return {
    providerId,
    modelId,
    ...(level ? { options: { reasoningLevel: level } } : {}),
  }
}

function mapZcodeAvailableModels(available) {
  if (!Array.isArray(available)) return []
  const models = []
  const seen = new Set()
  for (const item of available) {
    const providerId = item?.ref?.providerId
    const modelId = item?.ref?.modelId
    if (!providerId || !modelId) continue
    const id = `${providerId}/${modelId}`
    if (seen.has(id)) continue
    seen.add(id)
    const providerLabel = item.providerLabel || providerId
    const label = item.label || modelId
    const contextWindow = positiveInt(item.contextWindow ?? item.context_window ?? item.maxContextSize)
    const ctxText = contextWindow
      ? `${Math.round(contextWindow / 1000)}K ctx`
      : ''
    const rawLevels = Array.isArray(item.reasoning?.levels) ? item.reasoning.levels : []
    const efforts = rawLevels
      .map(l => (typeof l === 'string' ? l : l?.value))
      .filter(Boolean)
      .map(v => ({ id: v, name: v.charAt(0).toUpperCase() + v.slice(1) }))
    const defaultEffort = typeof item.reasoning?.defaultLevel === 'string' ? item.reasoning.defaultLevel : undefined
    const isCodingPlan = /bigmodel.*coding[-_]?plan/i.test(providerId)
    const billingNote = isCodingPlan ? 'Coding Plan' : '自定义 API（不扣积分）'
    models.push({
      id,
      name: `${label} (${providerLabel})`,
      description: [providerLabel, ctxText, billingNote].filter(Boolean).join(' · '),
      ...(contextWindow ? { contextWindow } : {}),
      ...(efforts.length > 0 ? { efforts } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
    })
  }
  return models
}

/**
 * Query live configured models directly from `zcode app-server` (`settings.model.available`),
 * including all user custom providers (`lab`, `lab2`, `DeepSeek`, Coding Plan, etc.)
 * and exact reasoning levels. Uses `persistence: 'deferred'` + `session/close` so
 * nothing is persisted to ZCode's session database.
 */
async function queryZcodeAppServerModels(resolved, { timeoutMs = 10000 } = {}) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (list) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      killProcessTree(child)
      resolve(list)
    }

    const child = spawnCli(resolved.command, [...resolved.prefixArgs, 'app-server'], {
      cwd: process.cwd(),
      shell: resolved.shell,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    })

    const send = (obj) => {
      if (child.stdin && !child.stdin.destroyed && child.exitCode === null) {
        child.stdin.write(`${JSON.stringify(obj)}\n`)
      }
    }

    const timer = setTimeout(() => finish([]), timeoutMs)
    timer.unref?.()

    child.stdin?.on('error', () => { /* ignore EPIPE */ })
    let buf = ''
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line || line.includes('startup/storageState')) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }
        if (msg.method && msg.id !== undefined) {
          if (msg.method === 'session/requestRuntimePreferences') {
            send({
              id: msg.id,
              result: {
                nativeSearchEnhancementsEnabled: true,
                toolSearchMode: 'auto',
                totalTokensReminderEnabled: false,
                agentAlwaysBackgroundEnabled: false,
                memoryEnabled: true,
              },
            })
          } else if (msg.method === 'interaction/requestOfficialMcpAuthHeaders') {
            send({ id: msg.id, result: { headers: {} } })
          } else {
            send({ id: msg.id, result: {} })
          }
          continue
        }
        if (msg.id === 1) {
          const list = mapZcodeAvailableModels(msg.result?.settings?.model?.available)
          finish(list)
          return
        }
      }
    })
    child.on('error', () => finish([]))
    child.on('close', () => finish([]))
    try {
      send({
        id: 1,
        method: 'session/create',
        params: {
          workspace: { workspacePath: process.cwd(), workspaceKey: process.cwd() },
          mode: 'yolo',
          persistence: 'deferred',
        },
      })
    } catch { finish([]) }
  })
}

/**
 * Fallback ZCode model reader: parses the user's real configured providers and
 * custom models from `~/.zcode/v2/provider_config.json` (+ active Coding Plan
 * models) instead of dumping unconfigured built-in templates.
 */
export function readZcodeModels(homeDir = homedir()) {
  const models = []
  const seen = new Set()
  const add = (providerId, modelId, providerLabel, efforts = [], defaultEffort, contextWindow) => {
    if (!providerId || !modelId) return
    const id = `${providerId}/${modelId}`
    if (seen.has(id)) return
    seen.add(id)
    const cw = positiveInt(contextWindow)
    const isCodingPlan = /bigmodel.*coding[-_]?plan/i.test(providerId)
    const billingNote = isCodingPlan ? 'Coding Plan' : '自定义 API（不扣积分）'
    models.push({
      id,
      name: `${modelId} (${providerLabel || providerId})`,
      description: [providerLabel || providerId, billingNote].filter(Boolean).join(' · '),
      ...(cw ? { contextWindow: cw } : {}),
      ...(efforts.length > 0 ? { efforts } : {}),
      ...(defaultEffort ? { defaultEffort } : {}),
    })
  }

  const provCfgPath = join(homeDir, '.zcode', 'v2', 'provider_config.json')
  if (existsSync(provCfgPath)) {
    try {
      const data = JSON.parse(readFileSync(provCfgPath, 'utf8'))
      const rules = data?.config?.providerConfigRules?.providerRules ?? []
      const modelRules = data?.config?.modelConfigRules?.providerModelRules ?? []
      const providerNameById = new Map()
      const ruleByKey = new Map()

      for (const mr of modelRules) {
        if (!mr?.providerId || !mr?.modelId) continue
        ruleByKey.set(`${mr.providerId}/${mr.modelId}`, mr)
      }

      const effortsFor = (mr) => {
        const vals = mr?.config?.optionSpecs?.reasoningLevel?.values
        if (!Array.isArray(vals) || vals.length === 0) return []
        return vals.map(v => ({ id: String(v), name: String(v).charAt(0).toUpperCase() + String(v).slice(1) }))
      }

      for (const r of rules) {
        if (!r?.providerId || r.enabled === false) continue
        const pLabel = r.providerName || r.providerId
        providerNameById.set(r.providerId, pLabel)
        const order = Array.isArray(r.config?.modelOrder) ? r.config.modelOrder : []
        const personal = Array.isArray(r.config?.personalModelIds) ? r.config.personalModelIds : []
        const ids = [...new Set([...order, ...personal])]
        for (const mid of ids) {
          const mr = ruleByKey.get(`${r.providerId}/${mid}`)
          if (mr?.config?.enabled === false) continue
          const effs = effortsFor(mr)
          const cw = positiveInt(mr?.config?.contextWindow ?? mr?.config?.context_window)
          add(r.providerId, String(mid), pLabel, effs, effs[effs.length - 1]?.id, cw)
        }
      }

      for (const mr of modelRules) {
        if (!mr?.providerId || !mr?.modelId || mr.config?.enabled === false) continue
        const pLabel = providerNameById.get(mr.providerId)
          || (mr.providerId.includes('bigmodel') ? 'BigModel Coding Plan' : mr.providerId)
        const effs = effortsFor(mr)
        const cw = positiveInt(mr?.config?.contextWindow ?? mr?.config?.context_window)
        add(mr.providerId, String(mr.modelId), pLabel, effs, effs[effs.length - 1]?.id, cw)
      }
    } catch { /* ignore */ }
  }

  return models
}

/**
 * Drive ZCode natively via `zcode app-server` (ZCode Protocol stdio NDJSON),
 * unlocking user custom models (`providerId/modelId`), live thinking/text streaming,
 * tool call cards, multi-turn resume, and `dsh-hub` HTTP MCP tool bridging.
 */
export async function runZcodeAppServerTurn({
  resolved,
  prompt,
  cwd,
  externalSessionId,
  model,
  reasoningEffort,
  mode = 'yolo',
  autoApproveAll = true,
  hubMcp = null,
  steerChannel = null,
  steerStopTimeoutMs = 2500,
  onApprovalRequest,
  onUserQuestion,
  signal,
  onEvent,
}) {
  return new Promise((resolvePromise, rejectPromise) => {
    if (signal?.aborted) {
      rejectPromise(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      return
    }

    const child = spawnCli(resolved.command, [...resolved.prefixArgs, 'app-server'], {
      cwd,
      env: process.env,
      shell: resolved.shell,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    let buf = ''
    let stderrText = ''
    let settled = false
    let nextId = 1
    let activeSessionId = externalSessionId || null
    let streamedText = false
    const pendingSteerPrompts = []
    const pendingServerRequests = new Map()
    let activePass = null
    let loopFinished = false
    let suppressUpdatesForCancel = false
    let pendingLateCompletionsToIgnore = 0
    const pending = new Map()
    // toolCallId -> { name, started, finished, input, inputRaw }
    const toolStates = new Map()

    const sendRaw = (obj) => {
      if (child.stdin && !child.stdin.destroyed && child.exitCode === null) {
        child.stdin.write(`${JSON.stringify(obj)}\n`)
      }
    }

    const sendRequest = (method, params) => {
      const id = nextId++
      return new Promise((res, rej) => {
        pending.set(id, { res, rej })
        sendRaw({ id, method, params })
      })
    }

    const cancelPendingServerRequests = () => {
      for (const cancelFn of [...pendingServerRequests.values()]) {
        try { cancelFn() } catch { /* ignore */ }
      }
      pendingServerRequests.clear()
    }

    const triggerStopActivePass = () => {
      const targetPass = activePass
      if (!targetPass || !activeSessionId || targetPass.cancelling) return
      targetPass.cancelling = true
      suppressUpdatesForCancel = true
      try {
        targetPass.abortController.abort(new DOMException('Interrupted for steer', 'AbortError'))
      } catch { /* ignore */ }
      cancelPendingServerRequests()
      try { sendRaw({ id: nextId++, method: 'session/stop', params: { sessionId: activeSessionId } }) } catch { /* ignore */ }
      const timer = setTimeout(() => {
        if (activePass === targetPass && targetPass.cancelling && !targetPass.resolved) {
          targetPass.timedOut = true
          pendingLateCompletionsToIgnore += 1
          targetPass.resolveDone()
        }
      }, steerStopTimeoutMs)
      timer.unref?.()
      targetPass.stopTimer = timer
    }

    steerChannel?.registerHandler?.(async (steerPayload) => {
      if (settled || loopFinished) return 'ignored'
      const steerText = steerPayload?.prompt
        || (Array.isArray(steerPayload?.imagePaths) && steerPayload.imagePaths.length > 0
          ? steerPayload.imagePaths.map(p => `[Attached image: ${p}]`).join('\n')
          : '')
      if (steerText) pendingSteerPrompts.push(steerText)
      if (steerPayload?.interrupt === true && activePass && activeSessionId) {
        triggerStopActivePass()
      }
      return 'reprompt'
    })

    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort)
      if (activePass?.stopTimer) {
        clearTimeout(activePass.stopTimer)
        activePass.stopTimer = null
      }
      if (activePass) {
        try { activePass.abortController.abort(signal?.reason ?? new DOMException('Aborted', 'AbortError')) } catch { /* ignore */ }
      }
      cancelPendingServerRequests()
    }

    const finishOk = () => {
      if (settled) return
      settled = true
      cleanup()
      killProcessTree(child)
      resolvePromise()
    }

    const finishErr = (err) => {
      if (settled) return
      settled = true
      cleanup()
      for (const { rej } of pending.values()) rej(err)
      pending.clear()
      killProcessTree(child)
      rejectPromise(err)
    }

    const onAbort = () => {
      if (activeSessionId) {
        try { sendRaw({ id: nextId++, method: 'session/stop', params: { sessionId: activeSessionId } }) } catch { /* ignore */ }
      }
      finishErr(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    child.stdin?.on('error', () => { /* ignore */ })
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (c) => { if (stderrText.length < 16 * 1024) stderrText += c })

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (chunk) => {
      buf += chunk
      let idx
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim()
        buf = buf.slice(idx + 1)
        if (!line || line.includes('startup/storageState')) continue
        let msg
        try { msg = JSON.parse(line) } catch { continue }

        // Server -> Client reverse requests (strict Zod schemas in ZCode app-server)
        if (msg.method && msg.id !== undefined) {
          if (msg.method === 'session/requestRuntimePreferences') {
            sendRaw({
              id: msg.id,
              result: {
                nativeSearchEnhancementsEnabled: true,
                toolSearchMode: 'auto',
                totalTokensReminderEnabled: false,
                agentAlwaysBackgroundEnabled: false,
                memoryEnabled: true,
              },
            })
          } else if (msg.method === 'session/readReplyLanguage') {
            sendRaw({ id: msg.id, result: { language: 'zh-CN' } })
          } else if (msg.method === 'interaction/requestOfficialMcpAuthHeaders') {
            sendRaw({ id: msg.id, result: { headers: {} } })
          } else if (msg.method === 'interaction/requestPermission') {
            const p = msg.params ?? {}
            const toolName = String(p.toolName || 'zcode_tool')
            const callId = p.toolCallId ? String(p.toolCallId) : undefined
            const isTrustedHostMcp = /\b(ask_user_question|hub_list_agents|hub_delegate|hub_wait|hub_message|dsh_list_tools|dsh_call_tool|hub_team_tasks|dsh[-_]hub|dsh__[a-zA-Z0-9_-]+)\b/i.test(toolName)
            if (autoApproveAll || isTrustedHostMcp || typeof onApprovalRequest !== 'function') {
              sendRaw({ id: msg.id, result: { decision: 'allow', reason: 'Approved by DSH' } })
            } else {
              let replied = false
              const replyOnce = (payload) => {
                if (replied) return
                replied = true
                pendingServerRequests.delete(msg.id)
                sendRaw(payload)
              }
              const replyDenied = () => replyOnce({ id: msg.id, result: { decision: 'deny', reason: 'Approval cancelled' } })
              const passSignal = activePass?.abortController.signal
              pendingServerRequests.set(msg.id, replyDenied)
              ;(async () => {
                try {
                  const inputStr = p.input !== undefined ? safeJson(p.input).slice(0, 400) : ''
                  const reason = p.reason
                    ? `${p.reason}${inputStr && inputStr !== '{}' ? `\n${inputStr}` : ''}`
                    : `${toolName}${inputStr && inputStr !== '{}' ? `\n${inputStr}` : ''}`
                  const verdict = await onApprovalRequest({
                    toolName,
                    callId,
                    reason,
                    allowRemember: true,
                    signal: passSignal,
                  })
                  if (replied) return
                  const allowed = verdict === 'allow' || verdict === 'allow-always'
                  replyOnce({
                    id: msg.id,
                    result: {
                      decision: allowed ? 'allow' : 'deny',
                      reason: allowed ? 'Approved by user' : 'Denied by user',
                    },
                  })
                } catch {
                  replyDenied()
                }
              })()
            }
          } else if (msg.method === 'interaction/requestUserInput') {
            const p = msg.params ?? {}
            if (typeof onUserQuestion !== 'function') {
              sendRaw({ id: msg.id, result: { action: 'decline', reason: 'Interactive input unavailable' } })
            } else {
              let replied = false
              const replyOnce = (payload) => {
                if (replied) return
                replied = true
                pendingServerRequests.delete(msg.id)
                sendRaw(payload)
              }
              const replyCancelled = () => replyOnce({ id: msg.id, result: { action: 'cancel', reason: 'Cancelled by steer' } })
              const passSignal = activePass?.abortController.signal
              pendingServerRequests.set(msg.id, replyCancelled)
              ;(async () => {
                try {
                  const rawQs = Array.isArray(p.questions) && p.questions.length > 0
                    ? p.questions
                    : [{
                        id: 'prompt',
                        header: String(p.toolName || '需要你的选择'),
                        question: String(p.prompt || '请选择或输入回复'),
                      }]
                  const ans = await onUserQuestion({ signal: passSignal, questions: rawQs })
                  if (replied) return
                  if (!ans || ans.cancelled) {
                    replyOnce({ id: msg.id, result: { action: 'cancel', reason: 'Cancelled by user' } })
                  } else {
                    replyOnce({
                      id: msg.id,
                      result: {
                        action: 'accept',
                        content: ans.content ?? ans.answersById ?? {},
                      },
                    })
                  }
                } catch {
                  replyOnce({ id: msg.id, result: { action: 'decline' } })
                }
              })()
            }
          } else {
            sendRaw({ id: msg.id, result: {} })
          }
          continue
        }

        // Responses to our requests
        if (msg.id !== undefined && pending.has(msg.id)) {
          const { res, rej } = pending.get(msg.id)
          pending.delete(msg.id)
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)))
          else res(msg.result)
          continue
        }

        // Streaming session events
        if (msg.method === 'session/event' && msg.params) {
          const ev = msg.params
          const payload = ev.payload ?? {}
          if (ev.type === 'model.streaming') {
            if (suppressUpdatesForCancel) continue
            const kind = payload.kind
            if (kind === 'reasoning_delta' || kind === 'thinking_delta') {
              const delta = typeof payload.delta === 'string' ? payload.delta : ''
              if (delta) onEvent({ type: 'thinking-delta', text: delta })
            } else if (kind === 'text_delta') {
              const delta = typeof payload.delta === 'string' ? payload.delta : ''
              if (delta) {
                streamedText = true
                onEvent({ type: 'text-delta', text: delta })
              }
            } else if (kind === 'tool_input_start' || kind === 'tool_input_delta' || kind === 'tool_call') {
              const callId = payload.toolCallId ?? payload.callId
              if (callId) {
                const key = String(callId)
                let st = toolStates.get(key)
                if (!st) {
                  st = { name: String(payload.toolName ?? payload.name ?? 'zcode_tool'), started: false, finished: false, input: undefined, inputRaw: '' }
                  toolStates.set(key, st)
                }
                if (payload.toolName) st.name = String(payload.toolName)
                if (kind === 'tool_input_delta' && typeof payload.delta === 'string') {
                  st.inputRaw += payload.delta
                } else if (kind === 'tool_call' && payload.input !== undefined) {
                  st.input = payload.input
                }
              }
            }
          } else if (ev.type === 'tool.updated') {
            if (suppressUpdatesForCancel) continue
            const kind = String(payload.kind || '').toLowerCase()
            // ZCode emits a `kind: "batch"` summary event with `toolCallIds: [...]` and no single `toolCallId`.
            if (kind === 'batch') continue
            const rawCallId = payload.toolCallId ?? payload.callId ?? payload.id
            if (!rawCallId) continue
            const callId = String(rawCallId)
            let st = toolStates.get(callId)
            const name = String(payload.toolName ?? payload.name ?? st?.name ?? 'zcode_tool')
            if (!st) {
              st = { name, started: false, finished: false, input: undefined, inputRaw: '' }
              toolStates.set(callId, st)
            } else if (payload.toolName) {
              st.name = String(payload.toolName)
            }

            const status = String(payload.status || '').toLowerCase()
            const isResultEvent = kind === 'result'
              || status === 'completed'
              || status === 'success'
              || status === 'failed'
              || status === 'error'

            const explicitArgs = payload.input !== undefined || payload.args !== undefined || payload.arguments !== undefined
              ? (payload.input ?? payload.args ?? payload.arguments)
              : st.input
            const hasArgs = isMeaningfulToolInput(explicitArgs)
              || Boolean(st.inputRaw && st.inputRaw.trim() && st.inputRaw.trim() !== '{}')
            if (!st.started && (hasArgs || isResultEvent)) {
              st.started = true
              let argsJson = '{}'
              if (isMeaningfulToolInput(explicitArgs)) {
                argsJson = safeJson(explicitArgs)
              } else if (st.inputRaw && st.inputRaw.trim() && st.inputRaw.trim() !== '{}') {
                argsJson = st.inputRaw.trim()
              }
              onEvent({
                type: 'tool-start',
                callId,
                name: st.name,
                argumentsJson: argsJson,
              })
            }

            if (isResultEvent && !st.finished) {
              st.finished = true
              const resObj = payload.result && typeof payload.result === 'object' ? payload.result : null
              const isError = resObj?.success === false
                || resObj?.isError === true
                || status === 'failed'
                || status === 'error'
              const rawOut = resObj
                ? (resObj.content ?? resObj.output ?? resObj.error ?? resObj.message ?? resObj)
                : (payload.output ?? payload.result ?? payload.error ?? '(completed)')
              onEvent({
                type: 'tool-end',
                callId,
                name: st.name,
                output: extractText(rawOut) || '(completed)',
                isError,
              })
            }
          } else if (ev.type === 'turn.completed' || ev.type === 'turn.stopped' || ev.type === 'turn.cancelled' || ev.type === 'turn.aborted' || ev.type === 'turn.interrupted') {
            // If an earlier pass timed out on `session/stop`, ignore its delayed terminal event
            // so it CANNOT prematurely resolve the next steered pass!
            if (pendingLateCompletionsToIgnore > 0 && (!activePass || !activePass.cancelling)) {
              pendingLateCompletionsToIgnore -= 1
              continue
            }
            const cur = activePass
            if (cur?.stopTimer) { clearTimeout(cur.stopTimer); cur.stopTimer = null }
            if (ev.type === 'turn.completed' && !suppressUpdatesForCancel) {
              if (!streamedText && typeof payload.response === 'string' && payload.response) {
                onEvent({ type: 'text-delta', text: payload.response })
              }
              const u = payload.usage
              const ctxWin = positiveInt(payload.contextWindow ?? payload.context_window ?? u?.contextWindow ?? u?.context_window)
              if (ctxWin) onEvent({ type: 'context', contextWindow: ctxWin })
              if (u && typeof u === 'object') {
                onEvent({
                  type: 'usage',
                  inputTokens: Number(u.inputTokens ?? u.input_tokens ?? 0),
                  outputTokens: Number(u.outputTokens ?? u.output_tokens ?? 0),
                  cacheReadTokens: Number(u.cacheReadTokens ?? u.cache_read_tokens ?? 0),
                  cacheWriteTokens: Number(u.cacheWriteTokens ?? u.cache_write_tokens ?? 0),
                  reasoningTokens: Number(u.reasoningTokens ?? u.reasoning_tokens ?? 0),
                  inputTokensIncludesCache: inferInputIncludesCache(u, false),
                  cumulative: true,
                })
              }
            }
            cur?.resolveDone?.()
          } else if (ev.type === 'turn.failed') {
            if (pendingLateCompletionsToIgnore > 0 && (!activePass || !activePass.cancelling)) {
              pendingLateCompletionsToIgnore -= 1
              continue
            }
            const cur = activePass
            if (cur?.stopTimer) { clearTimeout(cur.stopTimer); cur.stopTimer = null }
            if (!cur?.cancelling) {
              const errMsg = payload.error?.message || payload.message || 'ZCode turn failed'
              onEvent({ type: 'error', message: String(errMsg) })
            }
            cur?.resolveDone?.()
          }
        }
      }
    })

    child.on('error', (err) => finishErr(err))
    child.on('close', (code) => {
      if (!settled) {
        if (code === 0) finishOk()
        else finishErr(new Error(`ZCode app-server exited with code ${code}${stderrText ? `:\n${stderrText.slice(-600)}` : ''}`))
      }
    })

    ;(async () => {
      try {
        const workspace = { workspacePath: cwd, workspaceKey: cwd }
        const mcpServers = hubMcp?.mcpUrl && hubMcp?.token
          ? [{
              name: 'dsh-hub',
              type: 'http',
              url: hubMcp.mcpUrl,
              alwaysLoad: true,
              headers: [{ name: 'Authorization', value: `Bearer ${hubMcp.token}` }],
            }]
          : undefined

        let modelSel = parseZcodeModelSpec(model, reasoningEffort, 'high')
        let snapshot = null

        if (activeSessionId) {
          try {
            snapshot = await sendRequest('session/resume', {
              sessionId: activeSessionId,
              workspace,
              ...(mcpServers ? { mcpServers } : {}),
            })
            if (snapshot?.session?.sessionId) activeSessionId = snapshot.session.sessionId
          } catch {
            activeSessionId = null
          }
        }

        if (!activeSessionId) {
          // If requested model had a default reasoning level in ZCode, try with it; fall back gracefully without options
          const createParams = {
            workspace,
            mode: mode || (autoApproveAll ? 'yolo' : 'build'),
            persistence: 'immediate',
            ...(modelSel ? { model: modelSel } : {}),
            ...(mcpServers ? { mcpServers } : {}),
          }
          try {
            snapshot = await sendRequest('session/create', createParams)
          } catch (err) {
            if (modelSel && /reasoning level/i.test(String(err))) {
              // Retry letting ZCode pick its default reasoning level or 'low'
              modelSel = { providerId: modelSel.providerId, modelId: modelSel.modelId, options: { reasoningLevel: 'low' } }
              snapshot = await sendRequest('session/create', { ...createParams, model: modelSel })
            } else if (modelSel && /model/i.test(String(err))) {
              // Retry without explicit model if user's provider config changed
              modelSel = null
              delete createParams.model
              snapshot = await sendRequest('session/create', createParams)
            } else {
              throw err
            }
          }
          activeSessionId = snapshot?.session?.sessionId
          if (!activeSessionId) throw new Error('ZCode app-server did not return a sessionId')
          onEvent({ type: 'session', externalSessionId: activeSessionId })
        }

        // Refine reasoningLevel and emit live contextWindow from snapshot's available model metadata
        if (Array.isArray(snapshot?.settings?.model?.available)) {
          const found = modelSel
            ? snapshot.settings.model.available.find(
                m => m?.ref?.providerId === modelSel.providerId && m?.ref?.modelId === modelSel.modelId,
              )
            : snapshot.settings.model.available[0]
          const snapCtxWin = positiveInt(found?.contextWindow ?? found?.context_window ?? found?.limits?.contextWindow)
          if (snapCtxWin) onEvent({ type: 'context', contextWindow: snapCtxWin })
          if (modelSel && !reasoningEffort && found) {
            const defLevel = found?.reasoning?.defaultLevel || found?.reasoning?.levels?.[0]?.value
            if (defLevel) {
              modelSel = { providerId: modelSel.providerId, modelId: modelSel.modelId, options: { reasoningLevel: defLevel } }
            } else if (!found?.reasoning?.levels?.length) {
              modelSel = { providerId: modelSel.providerId, modelId: modelSel.modelId }
            }
          }
        }

        await sendRequest('session/subscribe', {
          sessionId: activeSessionId,
          deliveryKind: 'desktop-continuous',
          includeSnapshot: false,
        })

        let currentPrompt = prompt
        for (let pass = 0; pass < 20; pass += 1) {
          if (signal?.aborted) {
            throw signal.reason ?? new DOMException('Aborted', 'AbortError')
          }
          if (pass === 0 && pendingSteerPrompts.length > 0) {
            const earlySteer = pendingSteerPrompts.splice(0).join('\n\n')
            const committed = steerChannel?.commitRepromptStep?.({ interrupted: false })
            const steerText = committed?.prompt || earlySteer
            if (steerText) {
              currentPrompt = currentPrompt ? `${currentPrompt}\n\n${steerText}` : steerText
            }
          }

          suppressUpdatesForCancel = false
          let resolvePass = null
          const turnDone = new Promise((res) => { resolvePass = res })
          const passState = {
            pass,
            abortController: new AbortController(),
            cancelling: false,
            timedOut: false,
            resolved: false,
            stopTimer: null,
            resolveDone: () => {
              if (passState.resolved) return
              passState.resolved = true
              resolvePass?.()
            },
          }
          activePass = passState
          try {
            for (let attempt = 0; attempt < 3; attempt += 1) {
              try {
                await sendRequest('session/send', {
                  sessionId: activeSessionId,
                  content: currentPrompt,
                  ...(modelSel ? { modelSelection: modelSel } : {}),
                })
                break
              } catch (sendErr) {
                const errMsg = String(sendErr?.message || sendErr || '')
                if (!/busy|stopping|already.*running|in progress/i.test(errMsg) || attempt === 2 || passState.cancelling || signal?.aborted) {
                  throw sendErr
                }
                await new Promise(r => setTimeout(r, 300 * (attempt + 1)))
              }
            }
            if (!passState.resolved) await turnDone
          } catch (passErr) {
            if (!passState.cancelling) throw passErr
          } finally {
            if (passState.stopTimer) { clearTimeout(passState.stopTimer); passState.stopTimer = null }
            if (activePass === passState) activePass = null
          }
          if (pendingSteerPrompts.length > 0 && !signal?.aborted && pass < 19) {
            const nextPrompt = pendingSteerPrompts.splice(0).join('\n\n')
            suppressUpdatesForCancel = false
            streamedText = false
            toolStates.clear()
            steerChannel?.commitRepromptStep?.({ interrupted: passState.cancelling })
            currentPrompt = nextPrompt
            continue
          }
          break
        }
        loopFinished = true
        finishOk()
      } catch (err) {
        finishErr(err instanceof Error ? err : new Error(String(err)))
      }
    })()
  })
}

export function parseDoubaoModels(text) {
  let data
  try { data = JSON.parse(text) } catch { return [] }
  const models = data?.result?.models
  if (!Array.isArray(models)) return []
  return models.filter(m => typeof m?.id === 'string' && m.id.trim()).map(m => {
    const contextWindow = positiveInt(m.context_window ?? m.contextWindow ?? m.max_context_size)
    return {
      id: m.id,
      name: m.name || m.id,
      defaultEffort: m.default_effort,
      ...(contextWindow ? { contextWindow } : {}),
      efforts: (Array.isArray(m.efforts) ? m.efforts : [])
        .filter(id => typeof id === 'string' && id).map(id => ({ id, name: id })),
    }
  })
}
