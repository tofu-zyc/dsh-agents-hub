/**
 * Automatic workspace deliverable detection for external CLI agents
 * (Codex / Kimi CLI / Pi / Antigravity).
 *
 * Collects files created or modified by CLI tool calls (and verified on-disk
 * files written during the turn) so `bridge.js` can emit DSH's native
 * `deliverables/presented` event — giving every CLI agent the exact same
 * clickable deliverable card (open in Chrome / IDE / Explorer) as DSH native mode.
 *
 * @module dsh-plugin-cli-agents/deliverables
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, isAbsolute, relative, resolve } from 'node:path'

const IS_WIN = process.platform === 'win32'

const IGNORED_SEGMENTS = new Set([
  '.git',
  'node_modules',
  '.next',
  '.nuxt',
  '__pycache__',
  '.pytest_cache',
  '.venv',
  'venv',
])

const IGNORED_BASENAMES = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  '.ds_store',
  'thumbs.db',
])

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp',
  '.pdf', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt',
  '.zip', '.tar', '.gz', '.7z', '.mp4', '.webm', '.mp3', '.wav',
])

const HIGH_PRIORITY_EXTS = new Set([
  '.html', '.htm', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif',
  '.pdf', '.docx', '.xlsx', '.pptx', '.md', '.csv',
])

const MUTATING_TOOL_RE = /\b(write|writing|edit|editing|create|creating|save|saving|patch|apply_patch|file_change|str_replace|replace_file|multi_replace|write_to_file|writefile|editfile)\b/i

function normalizeKey(absPath) {
  return IS_WIN ? absPath.toLowerCase() : absPath
}

function isInsideDir(parentDir, childPath) {
  const rel = relative(parentDir, childPath)
  if (!rel || rel === '.') return false
  if (rel.startsWith('..') || isAbsolute(rel)) return false
  return true
}

function isIgnoredPath(cwd, absPath) {
  const rel = relative(cwd, absPath)
  const parts = rel.split(/[\\/]+/).filter(Boolean)
  if (parts.length === 0) return true
  for (const seg of parts) {
    if (IGNORED_SEGMENTS.has(seg.toLowerCase())) return true
  }
  const base = parts[parts.length - 1].toLowerCase()
  if (IGNORED_BASENAMES.has(base)) return true
  if (base.endsWith('.tmp') || base.endsWith('.bak')) return true
  return false
}

function cleanPathToken(raw) {
  if (typeof raw !== 'string') return null
  let p = raw.trim().replace(/^[`'"]+|[`'",.;:!?)]+$/g, '')
  if (!p || p.length > 500) return null
  if (/^https?:\/\//i.test(p) || /^file:\/\//i.test(p)) return null
  // Reject bare sentences or flags
  if (p.startsWith('-')) return null
  return p
}

/**
 * Extract candidate file paths from a CLI tool invocation (`name` + `argumentsJson`).
 *
 * @param {string} name
 * @param {string} argumentsJson
 * @param {string} cwd
 * @returns {string[]}
 */
export function extractCandidatePathsFromTool(name, argumentsJson, cwd) {
  const out = []
  const push = (val) => {
    const cleaned = cleanPathToken(val)
    if (!cleaned) return
    out.push(isAbsolute(cleaned) ? resolve(cleaned) : resolve(cwd, cleaned))
  }

  // 1. Kimi ACP style titles: "Writing D:\program\test\foo\index.html" / "Editing src/app.js"
  if (typeof name === 'string') {
    const titleMatch = /^(?:Writing|Editing|Creating|Updating|Saving|Patching)\s+(.+)$/i.exec(name.trim())
    if (titleMatch) {
      push(titleMatch[1])
    }
  }

  // Only inspect JSON args for mutating / patch / file tools (skip read/ls/grep)
  const isMutating = typeof name === 'string' && MUTATING_TOOL_RE.test(name)
  let args = null
  if (typeof argumentsJson === 'string' && argumentsJson.trim().startsWith('{')) {
    try { args = JSON.parse(argumentsJson) } catch { /* ignore */ }
  }

  if (args && typeof args === 'object') {
    const directKeys = ['path', 'file_path', 'filePath', 'TargetFile', 'target_file', 'filename', 'output_path', 'outputPath']
    if (isMutating || typeof args.content === 'string' || typeof args.CodeContent === 'string' || typeof args.ReplacementContent === 'string' || typeof args.patch === 'string') {
      for (const key of directKeys) {
        if (typeof args[key] === 'string') push(args[key])
      }
    }
    if (Array.isArray(args.changes)) {
      for (const ch of args.changes) {
        if (typeof ch === 'string') push(ch)
        else if (ch && typeof ch === 'object' && typeof ch.path === 'string') push(ch.path)
      }
    }
    if (Array.isArray(args.files)) {
      for (const f of args.files) {
        if (typeof f === 'string') push(f)
        else if (f && typeof f === 'object' && typeof f.path === 'string') push(f.path)
      }
    }
    if (typeof args.patch === 'string') {
      for (const m of args.patch.matchAll(/^\*\*\*\s+(?:Add|Update)\s+File:\s+(.+)$/gm)) {
        push(m[1])
      }
    }
  }

  return out
}

/**
 * Extract explicit workspace file paths mentioned in assistant closing text
 * (e.g. `` `D:\program\test\foo\index.html` `` or `` `pelican-bike/index.html` ``).
 * Always verified against `mtime >= turnStartedAt` before presenting.
 *
 * @param {string} text
 * @param {string} cwd
 * @returns {string[]}
 */
export function extractCandidatePathsFromText(text, cwd) {
  if (typeof text !== 'string' || !text.trim()) return []
  const out = []
  const push = (val) => {
    const cleaned = cleanPathToken(val)
    if (!cleaned) return
    if (!extname(cleaned)) return
    out.push(isAbsolute(cleaned) ? resolve(cleaned) : resolve(cwd, cleaned))
  }

  // Match backtick-quoted paths (`foo/bar.html`, `D:\...\index.html`)
  for (const m of text.matchAll(/`([^`\r\n]{3,260})`/g)) {
    const token = m[1].trim()
    if (/[\\/]/.test(token) && /\.[A-Za-z0-9]{1,8}$/.test(token)) {
      push(token)
    }
  }

  // Match bare Windows drive paths (D:\program\test\...\index.html)
  for (const m of text.matchAll(/(?:^|[\s(（["'])([A-Za-z]:[\\/][^\s"'`<>()（）,，。；;]+?\.[A-Za-z0-9]{1,8})/g)) {
    push(m[1])
  }

  return out
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function describeFile(absPath, size, isNew, agentName) {
  const ext = extname(absPath).toLowerCase()
  const verb = isNew ? '新建' : '已更新'
  const by = agentName ? ` · 由 ${agentName}` : ''
  if (!BINARY_EXTS.has(ext) && size > 0 && size <= 1024 * 1024) {
    try {
      const content = readFileSync(absPath, 'utf8')
      const lines = content.length === 0 ? 0 : content.split(/\r?\n/).length
      return `${verb} · ${lines} 行${by}`
    } catch { /* fallback to bytes */ }
  }
  const sizeStr = formatBytes(size)
  return sizeStr ? `${verb} · ${sizeStr}${by}` : `${verb}${by}`
}

/**
 * Filter, verify, deduplicate, and describe deliverable files created or
 * modified during a CLI agent turn.
 *
 * @param {object} options
 * @param {readonly string[]} options.toolPaths - Paths from mutating CLI tool calls
 * @param {readonly string[]} [options.textPaths] - Paths mentioned in assistant text
 * @param {ReadonlyMap<string, boolean>} [options.existedBefore] - Whether each normalized path existed before first write
 * @param {string} options.cwd
 * @param {number} options.turnStartedAt
 * @param {string} [options.agentName]
 * @param {number} [options.maxFiles]
 * @returns {Array<{ path: string, description: string }>}
 */
export function collectTurnDeliverables({
  toolPaths = [],
  textPaths = [],
  existedBefore = new Map(),
  cwd,
  turnStartedAt,
  agentName = '',
  maxFiles = 8,
}) {
  if (!cwd) return []
  const resolvedCwd = resolve(cwd)
  const seen = new Map() // normKey -> { path, fromTool, mtimeMs, size, priority, isNew }

  const consider = (absPath, fromTool) => {
    if (!absPath || typeof absPath !== 'string') return
    const resolved = resolve(absPath)
    if (!isInsideDir(resolvedCwd, resolved)) return
    if (isIgnoredPath(resolvedCwd, resolved)) return
    const key = normalizeKey(resolved)
    if (seen.has(key)) {
      if (fromTool) seen.get(key).fromTool = true
      return
    }
    if (!existsSync(resolved)) return
    let st
    try { st = statSync(resolved) } catch { return }
    if (!st.isFile()) return

    // Text-mentioned paths MUST have been written/touched during this turn
    const touchedThisTurn = Number.isFinite(turnStartedAt) && st.mtimeMs >= (turnStartedAt - 2000)
    if (!fromTool && !touchedThisTurn) return

    const ext = extname(resolved).toLowerCase()
    const priority = HIGH_PRIORITY_EXTS.has(ext) ? 0 : 1
    const wasExisted = existedBefore.has(key)
      ? existedBefore.get(key) === true
      : (Number.isFinite(st.birthtimeMs) && Number.isFinite(turnStartedAt)
          ? st.birthtimeMs < (turnStartedAt - 2000)
          : false)

    seen.set(key, {
      path: resolved,
      fromTool,
      mtimeMs: st.mtimeMs,
      size: st.size,
      priority,
      isNew: !wasExisted,
    })
  }

  for (const p of toolPaths) consider(p, true)
  for (const p of textPaths) consider(p, false)

  const items = [...seen.values()]
    .sort((a, b) => (a.priority - b.priority) || (b.mtimeMs - a.mtimeMs))
    .slice(0, maxFiles)

  return items.map(item => ({
    path: item.path,
    description: describeFile(item.path, item.size, item.isNew, agentName),
  }))
}
