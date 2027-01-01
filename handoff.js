/**
 * Cross-Agent Context Handoff builder (`P1-3`).
 *
 * When the user switches agents mid-session (e.g., DSH native -> Kimi, Codex -> Agy,
 * or resuming on a CLI that has no external thread in this session yet), external
 * CLIs would otherwise start with zero memory of prior turns.
 *
 * This module reads DSH's durable event log (`session.snapshotEvents()`) and builds
 * a compact, bounded `<dsh-context-handoff>` summary of recent turns and produced
 * deliverables so the newly activated CLI seamlessly continues the conversation.
 *
 * @module dsh-plugin-cli-agents/handoff
 */
import { RUNTIME_META } from './drivers.js'

const MAX_TURNS_TO_INCLUDE = 8
const MAX_SINGLE_MSG_CHARS = 700
const MAX_TOTAL_HANDOFF_CHARS = 5600

function trimBlock(text, limit = MAX_SINGLE_MSG_CHARS) {
  const s = String(text ?? '').replace(/\r\n/g, '\n').trim()
  if (!s) return ''
  if (s.length <= limit) return s
  return `${s.slice(0, limit - 20).trimEnd()}\n…[truncated ${s.length - limit + 20} chars]`
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  const parts = []
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n').trim()
}

function labelForRuntime(runtimeId) {
  if (!runtimeId || runtimeId === 'native') return 'DSH 原生'
  const [runtime, model] = runtimeId.split('|')
  const label = RUNTIME_META[runtime]?.name ?? runtime
  return model ? label + ' (' + model + ')' : label
}

/**
 * Inspect prior session events and optionally build a handoff prefix for the
 * current turn prompt.
 *
 * Returns `null` when no handoff is needed (e.g., first turn in session, or
 * continuing the same runtime with an existing external session ID).
 */
export function buildCrossAgentHandoff({
  session,
  targetRuntime,
  previousRuntime,
  hasExternalSession,
  claimedMessageIds = new Set(),
  maxTurns = MAX_TURNS_TO_INCLUDE,
  maxTotalChars = MAX_TOTAL_HANDOFF_CHARS,
}) {
  if (!session || typeof session.snapshotEvents !== 'function') return null

  const switchedRuntime = Boolean(previousRuntime && previousRuntime !== targetRuntime)
  // If we already have an external thread AND did not switch runtimes since the last turn,
  // the CLI already holds full native context — no handoff needed!
  if (hasExternalSession && !switchedRuntime) return null

  const events = session.snapshotEvents()
  if (!Array.isArray(events) || events.length === 0) return null

  const entries = []
  const recentFiles = new Set()
  let lastSourceLabel = previousRuntime ? labelForRuntime(previousRuntime) : null

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue
    if (ev.type === 'user/message') {
      const msg = ev.data
      if (!msg || typeof msg !== 'object') continue
      if (msg.id && claimedMessageIds.has(msg.id)) continue
      // Skip internal DSH policy notices
      const kind = msg.source?.kind
      if (kind === 'user-approval' || kind === 'sandbox-policy' || kind === 'time-context' || kind === 'runtime-context') {
        continue
      }
      const text = extractTextFromContent(msg.content)
      if (text) entries.push({ role: 'User', text })
      continue
    }

    if (ev.type === 'assistant/message') {
      const msg = ev.data?.message
      if (!msg || typeof msg !== 'object') continue
      const provider = msg.source?.provider
      const model = msg.source?.model
      let speaker = 'Assistant'
      if (typeof provider === 'string' && provider.startsWith('cli-')) {
        const rt = provider.slice(4)
        speaker = labelForRuntime(rt)
        lastSourceLabel = speaker
      } else if (typeof provider === 'string' && provider.length > 0) {
        speaker = model ? `DSH (${model})` : 'DSH 原生'
        lastSourceLabel = 'DSH 原生'
      }
      const text = extractTextFromContent(msg.content)
      if (text) entries.push({ role: speaker, text })
      continue
    }

    if (ev.type === 'deliverables/presented' && Array.isArray(ev.data?.files)) {
      for (const f of ev.data.files) {
        if (typeof f?.path === 'string' && f.path.trim()) {
          recentFiles.add(f.path.trim())
        }
      }
    }
  }

  // Need at least one prior message before the current turn to justify handoff
  if (entries.length === 0) return null

  // Keep the most recent entries (up to maxTurns * 2 messages)
  const slice = entries.slice(-Math.max(2, maxTurns * 2))
  const lines = []
  let totalChars = 0

  for (const item of slice) {
    const trimmed = trimBlock(item.text, MAX_SINGLE_MSG_CHARS)
    if (!trimmed) continue
    const line = `[${item.role}]: ${trimmed}`
    if (totalChars + line.length > maxTotalChars) break
    lines.push(line)
    totalChars += line.length + 1
  }

  if (lines.length === 0) return null

  const fromLabel = lastSourceLabel || 'previous agent'
  const toLabel = labelForRuntime(targetRuntime)
  const headerLines = [
    `<dsh-context-handoff from="${fromLabel}" to="${toLabel}">`,
    session.inheritedEventCount > 0 && !hasExternalSession
      ? 'This is a new thread from a retained conversation prefix. Use only this history and the current request. Later parent messages are outside this thread.'
      : 'This DeepSeek Harness conversation previously ran with another agent/model. Below is the recent conversation context so you can continue seamlessly without asking the user to repeat themselves:',
    '',
    ...lines,
  ]

  if (recentFiles.size > 0) {
    headerLines.push('', 'Recently created/modified files in this session:')
    for (const f of [...recentFiles].slice(-12)) {
      headerLines.push(`- ${f}`)
    }
  }

  headerLines.push('</dsh-context-handoff>')
  return headerLines.join('\n')
}
