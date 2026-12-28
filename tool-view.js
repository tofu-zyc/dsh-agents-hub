// Translate only the display copy. The CLI still owns invocation, approval,
// cancellation and the original response. Keep unrecognized tools inspectable.
import { normalizeHubToolName } from './hub-mcp.js'

const aliases = new Map([
  ['bash', 'bash'], ['shell', 'bash'], ['shellcommand', 'bash'], ['codexshell', 'bash'],
  ['runcommand', 'bash'], ['execcommand', 'bash'], ['runterminalcmd', 'bash'], ['executecommand', 'bash'],
  ['powershell', 'pwsh'], ['pwsh', 'pwsh'], ['read', 'read'], ['readfile', 'read'],
  ['viewfile', 'read'], ['readimage', 'read_image'], ['codexviewimage', 'read_image'],
  ['write', 'write'], ['writefile', 'write'], ['writetofile', 'write'], ['createfile', 'write'],
  ['edit', 'edit'], ['editfile', 'edit'], ['multiedit', 'edit'], ['strreplace', 'edit'],
  ['replacefilecontent', 'edit'], ['multireplacefilecontent', 'edit'],
  ['applypatch', 'apply_patch'], ['grep', 'grep'], ['grepsearch', 'grep'], ['searchfiles', 'grep'],
  ['glob', 'glob'], ['globfiles', 'glob'], ['findbyname', 'glob'],
  ['codexwebsearch', 'web_search'], ['websearch', 'web_search'], ['searchweb', 'web_search'],
  ['webfetch', 'web_fetch'], ['readurlcontent', 'web_fetch'],
  ['askuserquestion', 'ask_user_question'], ['requestuserinput', 'ask_user_question'],
])
const acpKinds = new Map([['read', 'read'], ['edit', 'edit'], ['execute', 'bash'], ['search', 'grep'], ['fetch', 'web_fetch']])

export function toolView(rawName, rawArgs = '{}', { kind, locations } = {}) {
  let name = normalizeHubToolName(String(rawName || 'cli_tool').replace(/^MCP Tool\s+/i, ''))
  const fallback = { name, argumentsJson: rawArgs }
  let args
  try { args = JSON.parse(rawArgs) } catch { return fallback }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return fallback
  const wrapped = name === 'dsh_call_tool' && typeof args.name === 'string'
  if (wrapped && args.arguments && typeof args.arguments === 'object' && !Array.isArray(args.arguments)) {
    name = args.name
    args = args.arguments
  }
  name = name.replace(/^dsh__/, '')
  const title = /^(Reading|Writing|Editing|Creating|Running|Executing):?\s+(.+)$/i.exec(name)
  if (title) {
    name = ({ reading: 'read', writing: 'write', editing: 'edit', creating: 'write', running: 'bash', executing: 'bash' })[title[1].toLowerCase()]
  }
  name = aliases.get(name.toLowerCase().replace(/[-_]/g, ''))
    || (name === rawName && !wrapped && acpKinds.get(kind)) || name
  const first = (...values) => values.find(v => typeof v === 'string' && v.trim())
  const single = name === 'codex_file_change' && args.changes?.length === 1 ? args.changes[0] : null
  if (single?.path && (single.kind?.type ?? single.kind) !== 'delete') {
    name = (single.kind?.type ?? single.kind) === 'add' ? 'write' : 'edit'
  }
  if (name === 'bash' || name === 'pwsh') {
    const command = first(args.command, args.cmd, args.CommandLine, args.commandLine, args.script, title?.[2])
    if (!command) return fallback
    if (/\b(?:powershell|pwsh)(?:\.exe)?["']?\s+-/i.test(command)) name = 'pwsh'
    const preview = command.replace(/^["']?(?:[^"']*[\\/])?(?:pwsh|powershell|bash|zsh|sh)(?:\.exe)?["']?\s+(?:-NoProfile\s+)?-(?:command|lc|c)\s+(.+)$/i, '$1')
    const description = first(args.description, args.Description, args.justification, preview)
    const workdir = first(args.workdir, args.cwd, args.Cwd, args.working_directory)
    args = { ...args, command, description, ...(workdir ? { workdir } : {}) }
  } else if (['read', 'read_image', 'write', 'edit'].includes(name)) {
    const file = first(args.file_path, args.path, args.filePath, args.TargetFile, args.AbsolutePath,
      args.target_file, args.filename, single?.kind?.move_path, single?.kind?.movePath, single?.path, locations?.[0]?.path, title?.[2])
    if (!file) return fallback
    args.file_path = file
  } else if (name === 'apply_patch') {
    args.input = first(args.input, args.patch)
  } else if (name === 'web_fetch') {
    args.url = first(args.url, args.Url, args.URL)
  } else if (['glob', 'grep', 'web_search'].includes(name)) {
    const query = first(args.query, args.Query, args.pattern, args.Pattern, args.SearchTerm, args.search_term)
    if (query) args[name === 'web_search' ? 'query' : 'pattern'] = query
  }
  return { name, argumentsJson: JSON.stringify(args), wrapped: wrapped || fallback.name.startsWith('dsh__') }
}

export function toolResultView(entry, event) {
  let { output, isError } = event
  if (entry.wrapped || entry.name === 'ask_user_question') {
    try {
      const data = JSON.parse(output)
      if (entry.wrapped && typeof data?.output === 'string') {
        output = data.output
        isError ||= data.isError
      }
      if (entry.name === 'ask_user_question' && data?.answers && !Array.isArray(data.answers)) {
        const answers = Object.entries(data.answers).map(([id, values]) => ({
          id, selected: Array.isArray(values) ? values.map(String) : [String(values)],
        }))
        output = JSON.stringify({ ...data, answers })
      }
    } catch { /* CLI already returned text */ }
  }
  return { callId: entry.emittedId, output, isError: Boolean(isError) }
}
