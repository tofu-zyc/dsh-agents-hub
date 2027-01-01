/**
 * Unified Host Control-Plane MCP Server (`dsh-hub`) for `dsh-plugin-cli-agents`.
 *
 * Runs one tiny localhost-only HTTP server (`127.0.0.1:0`, zero external deps)
 * speaking BOTH:
 *   - Standard Streamable HTTP MCP (`POST /mcp`, JSON-RPC 2.0) — consumed by
 *     Antigravity (`agy acp`), Kimi (`kimi acp`), Codex (`codex app-server`),
 *     and any future MCP-capable CLI (Claude Code, OpenCode, Gemini CLI).
 *   - Thin JSON RPC (`POST /rpc`) — consumed by Pi's lightweight `--extension`.
 *
 * Exposes universal DeepSeek Harness Host capabilities to EVERY connected agent:
 *   1. `ask_user_question` — DSH native multi-question / multi-select / free-text UI (`ctx.userQuestions.ask`)
 *   2. `hub_list_agents`   — live discovery of all local CLI agents, models, quotas, and active workers
 *   3. `hub_delegate`      — native DSH live subagent delegation (`ctx.subagents`), supporting sync wait,
 *                            async parallel fan-out, worker resume, and Git worktree isolation
 *   4. `hub_wait`          — wait for one or more async delegated subagent workers to finish
 *   5. `hub_message`       — send follow-up / steer input to (or interrupt) a live delegated worker
 *   6. `dsh_list_tools`    — discover tools from DSH's MCP Manager (`ctx.mcpManager`) & DSH plugins
 *   7. `dsh_call_tool`     — invoke any bridged DSH MCP / plugin tool through DSH's tool pipeline
 *   8. `hub_team_tasks`    — read/create/update tasks on DSH's native Agent Teams shared task board
 *
 * Every active turn receives a short-lived per-turn Bearer token bound to its
 * exact `{ agent, cwd, signal, depth }` scope and revoked immediately on turn end.
 *
 * @module dsh-plugin-cli-agents/hub-mcp
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'

const HUB_VERSION = createRequire(import.meta.url)('./package.json').version

export const DIRECT_DSH_TOOL_PREFIX = 'dsh__'
export const MAX_DIRECT_DSH_TOOLS = 32

export function sanitizeMcpInputSchema(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    if (raw.type === 'object' && raw.properties && typeof raw.properties === 'object') {
      return raw
    }
    const properties = {}
    const required = []
    for (const [k, spec] of Object.entries(raw)) {
      if (k === 'type' || k === 'additionalProperties' || k === 'required') continue
      if (!spec || typeof spec !== 'object' || Array.isArray(spec)) continue
      const { required: isReq, ...rest } = spec
      properties[k] = rest
      if (isReq === true) required.push(k)
    }
    if (Object.keys(properties).length > 0) {
      return {
        type: 'object',
        properties,
        ...(required.length > 0 ? { required } : {}),
      }
    }
  }
  return { type: 'object', properties: {} }
}

export function buildDirectDshToolName(origName, usedSet = new Set()) {
  const safe = String(origName || 'tool')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '') || 'tool'
  const base = `${DIRECT_DSH_TOOL_PREFIX}${safe}`.slice(0, 64)
  if (!usedSet.has(base)) {
    usedSet.add(base)
    return base
  }
  for (let i = 2; i < 100; i += 1) {
    const suffix = `_${i}`
    const candidate = `${base.slice(0, 64 - suffix.length)}${suffix}`
    if (!usedSet.has(candidate)) {
      usedSet.add(candidate)
      return candidate
    }
  }
  usedSet.add(base)
  return base
}

export const HUB_TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'ask_user_question',
    description:
      'Ask the user 1 to 4 structured multiple-choice or free-text questions in the DeepSeek Harness UI and wait for their answers. '
      + 'ALWAYS prefer this tool whenever you want to clarify requirements, offer choices, or ask the user to pick an option.',
    inputSchema: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: 4,
          description: 'Ordered list of questions to present to the user.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Short stable identifier (e.g. "q1", "target").' },
              header: { type: 'string', description: 'Short section heading (2-12 chars).' },
              question: { type: 'string', description: 'Clear question text shown to the user.' },
              multiSelect: { type: 'boolean', description: 'Allow selecting multiple options (default false).' },
              options: {
                type: 'array',
                description: 'Optional preset choices (the UI always lets the user type a custom answer too).',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', description: 'Concise option label.' },
                    description: { type: 'string', description: 'Optional explanation of this choice.' },
                  },
                  required: ['label'],
                },
              },
            },
            required: ['question'],
          },
        },
      },
      required: ['questions'],
    },
  },
  {
    name: 'hub_list_agents',
    description:
      'List all locally available CLI agents and native DSH, their live discovered models, subscription quota health, '
      + 'active subagent workers in this session, and whether DSH Agent Teams is active.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'hub_delegate',
    description:
      'Delegate a task to an agent from hub_list_agents as a live DeepSeek Harness subagent session visible in the user\'s Session Panel and right sidebar. '
      + 'Supports sync execution (default) or parallel non-blocking execution (async: true, then wait with hub_wait), resumable workers (pass workerId), '
      + 'and isolated Git worktrees (worktree: true) for safe parallel code edits.',
    inputSchema: {
      type: 'object',
      properties: {
        agent: {
          type: 'string',
          enum: ['codex', 'kimi', 'pi', 'agy', 'workbuddy', 'qoder', 'zcode', 'minimax', 'claude', 'opencode', 'doubao', 'dsh'],
          description: 'Target agent to execute the delegated task.',
        },
        task: {
          type: 'string',
          description: 'Clear, self-contained task prompt for the worker agent.',
        },
        name: {
          type: 'string',
          description: 'Optional readable subagent name (lowercase letters, digits, hyphens, e.g. "kimi-ui", "codex-api").',
        },
        model: {
          type: 'string',
          description: 'Exact model ID from hub_list_agents. A dsh: ID keeps the selected CLI and uses a DSH provider. Omit for the CLI default.',
        },
        reasoningEffort: {
          type: 'string',
          description: 'Optional reasoning effort (e.g. low, medium, high, max).',
        },
        cwd: {
          type: 'string',
          description: 'Optional working directory (defaults to the current session workspace).',
        },
        workerId: {
          type: 'string',
          description: 'Optional workerId or subagent name from a previous hub_delegate call to continue that live worker session.',
        },
        async: {
          type: 'boolean',
          description: 'When true, spawn the live subagent in parallel and return immediately with workerId/childSessionId; call hub_wait later to collect results.',
        },
        worktree: {
          type: 'boolean',
          description: 'When true, create an isolated Git worktree branch for this worker so parallel agents never clobber each other\'s edits.',
        },
      },
      required: ['agent', 'task'],
    },
  },
  {
    name: 'hub_wait',
    description:
      'Wait for one or more async delegated subagent workers (started with hub_delegate async: true) to complete and return their outputs, deliverables, and worktree diffs.',
    inputSchema: {
      type: 'object',
      properties: {
        workerIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of workerIds, childSessionIds, or subagent names to wait for (omit to wait for all running workers in this session).',
        },
        mode: {
          type: 'string',
          enum: ['all', 'any'],
          description: 'Wait for "all" listed workers (default) or return as soon as "any" one finishes.',
        },
        timeoutSec: {
          type: 'number',
          description: 'Optional timeout in seconds (default 300, max 900).',
        },
      },
    },
  },
  {
    name: 'hub_message',
    description:
      'Send a real-time mid-turn steer message to a running delegated subagent worker, "lead", or sibling agent, '
      + 'follow up on a completed worker, or interrupt a running worker with interrupt: true. '
      + 'Use wait: false for non-blocking live mid-turn steering.',
    inputSchema: {
      type: 'object',
      properties: {
        workerId: {
          type: 'string',
          description: 'Target workerId, childSessionId, "lead", or subagent name returned by hub_delegate.',
        },
        message: {
          type: 'string',
          description: 'Follow-up instruction or real-time mid-turn steer message to send to the agent (omit when interrupt: true).',
        },
        wait: {
          type: 'boolean',
          description: 'When true (default), wait for the target turn to finish and return its reply. Set false to steer live without blocking.',
        },
        interrupt: {
          type: 'boolean',
          description: 'When true, stop/interrupt the worker\'s current execution instead of sending a message.',
        },
      },
      required: ['workerId'],
    },
  },
  {
    name: 'dsh_list_tools',
    description:
      'Discover DeepSeek Harness built-in & third-party plugin tools (e.g. web_search, web_fetch, computer_*, schedule_*, office_*, custom dsh-plugin-*) '
      + 'AND external MCP servers configured in DSH\'s MCP Manager (`ctx.mcpManager`). '
      + 'Many plugin tools are also exposed directly as `dsh__<toolName>`; use dsh_call_tool to invoke any discovered tool (including built-ins with includeBuiltin: true).',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Optional keyword filter matching tool name, source ("plugin"|"mcp"|"builtin"), or description.',
        },
        includeBuiltin: {
          type: 'boolean',
          description: 'Include DSH built-in local coding tools as well (default false — returns plugin and MCP tools).',
        },
      },
    },
  },
  {
    name: 'dsh_call_tool',
    description:
      'Invoke ANY tool registered in DeepSeek Harness (discovered via dsh_list_tools: DSH built-in plugin tools, third-party plugin tools, and MCP Manager tools).',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Exact original tool name from dsh_list_tools.',
        },
        arguments: {
          type: 'object',
          description: 'JSON object arguments matching the tool\'s parameter schema.',
        },
      },
      required: ['name'],
    },
  },
  {
    name: 'hub_team_tasks',
    description:
      'Collaborate on DeepSeek Harness\'s native Agent Teams shared task board (visible in the Session Panel "共享任务" section). '
      + 'Supports listing, creating, claiming, reassigning, completing, and updating tasks across multi-agent teams.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'create', 'get', 'update', 'enable'],
          description: 'Task board operation to perform.',
        },
        taskId: {
          type: 'string',
          description: 'Task id for "get" or "update".',
        },
        updateAction: {
          type: 'string',
          enum: ['claim', 'release', 'edit', 'set_dependencies', 'complete', 'reopen', 'reassign', 'delete'],
          description: 'Mutation action when action is "update".',
        },
        revision: {
          type: 'integer',
          description: 'Optional expected task revision (auto-fetched if omitted).',
        },
        subject: {
          type: 'string',
          description: 'Concise task title (required for "create", optional for "edit").',
        },
        description: {
          type: 'string',
          description: 'Task details and acceptance criteria.',
        },
        owner: {
          type: 'string',
          description: 'Owner subagent name or session id (for "reassign" or filtering "list").',
        },
        blockedBy: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of blocking task ids.',
        },
        writeScopes: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional advisory file/directory prefixes relative to workspace root.',
        },
      },
      required: ['action'],
    },
  },
])

/**
 * Normalize MCP-prefixed wire names (e.g. `mcp__dsh_hub__hub_delegate` or
 * `dsh_hub/hub_delegate`) back to the clean canonical `dsh-hub` tool name so
 * DSH's keyed `tool.call.toolview` renders rich custom cards for every CLI.
 */
const HUB_TOOL_NAMES = new Set(HUB_TOOL_DEFINITIONS.map(t => t.name))

export function normalizeHubToolName(rawName) {
  if (typeof rawName !== 'string' || !rawName) return rawName
  if (HUB_TOOL_NAMES.has(rawName)) return rawName
  const match = rawName.match(/(?:^|__|\/|:|\.)((?:ask_user_question|hub_list_agents|hub_delegate|hub_wait|hub_message|dsh_list_tools|dsh_call_tool|hub_team_tasks))$/)
  if (match) return match[1]
  const directMatch = rawName.match(/(?:^|__|\/|:|\.)(dsh__[a-zA-Z0-9_-]+)$/)
  if (directMatch) return directMatch[1]
  return rawName
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > maxBytes) {
        reject(new Error('Request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) { resolve(null); return }
      try {
        resolve(JSON.parse(raw))
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function extractToken(req) {
  const auth = req.headers.authorization
  if (typeof auth === 'string' && /^Bearer\s+(.+)$/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim()
  }
  const alt = req.headers['x-dsh-hub-token']
  if (typeof alt === 'string' && alt.trim()) return alt.trim()
  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    const q = url.searchParams.get('token')
    if (q) return q.trim()
  } catch { /* ignore */ }
  return null
}

function sendJson(res, status, body, extraHeaders = {}) {
  if (res.destroyed || res.writableEnded) return
  const payload = JSON.stringify(body)
  if (!res.headersSent) res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(payload)
}

/**
 * Localhost MCP + JSON RPC control plane owned by `dsh-plugin-cli-agents`.
 */
export class HubMcpServer {
  constructor({ heartbeatMs = 15_000 } = {}) {
    this.heartbeatMs = heartbeatMs
    this.server = null
    this.port = null
    this.startPromise = null
    this.scopes = new Map() // token -> TurnScope
    this.workers = new Map() // workerId -> WorkerRecord
  }

  async ensureStarted() {
    if (this.port !== null) return this.port
    if (this.startPromise) return this.startPromise

    this.startPromise = new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        void this._handleHttp(req, res)
      })
      server.on('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address()
        if (!addr || typeof addr === 'string') {
          reject(new Error('Failed to bind HubMcpServer port'))
          return
        }
        this.server = server
        this.port = addr.port
        resolve(this.port)
      })
    }).finally(() => {
      this.startPromise = null
    })

    return this.startPromise
  }

  get baseUrl() {
    return this.port ? `http://127.0.0.1:${this.port}` : null
  }

  get mcpUrl() {
    return this.port ? `http://127.0.0.1:${this.port}/mcp` : null
  }

  get rpcUrl() {
    return this.port ? `http://127.0.0.1:${this.port}/rpc` : null
  }

  /**
   * Register a scoped per-turn token and return `{ token, mcpUrl, rpcUrl, getDirectPluginTools, dispose }`.
   * @param {object} scope
   */
  async openTurnScope(scope) {
    await this.ensureStarted()
    const token = randomBytes(24).toString('base64url')
    scope = { ...scope, pendingCalls: new Map() }
    this.scopes.set(token, scope)
    const dispose = () => {
      this.scopes.delete(token)
      for (const controller of scope.pendingCalls.values()) controller.abort()
    }
    return {
      token,
      mcpUrl: this.mcpUrl,
      rpcUrl: this.rpcUrl,
      getDirectPluginTools: () => this.getDirectPluginToolsForScope(token),
      dispose,
    }
  }

  async _buildDirectTools(scope) {
    if (scope.bridgeDshTools === false || typeof scope.listDshTools !== 'function') {
      scope._directToolMap = new Map()
      return []
    }
    const listed = await scope.listDshTools({ includeBuiltin: false })
    const rawTools = Array.isArray(listed?.tools) ? listed.tools.slice(0, MAX_DIRECT_DSH_TOOLS) : []
    const usedNames = new Set(HUB_TOOL_NAMES)
    const map = new Map()
    const defs = []
    for (const t of rawTools) {
      if (!t?.name) continue
      const mcpName = buildDirectDshToolName(t.name, usedNames)
      map.set(mcpName, t.name)
      const badge = t.source === 'mcp' ? 'DSH MCP' : 'DSH 插件工具'
      defs.push({
        name: mcpName,
        origName: t.name,
        source: t.source || 'plugin',
        description: `[${badge}] ${t.description || t.name}`,
        inputSchema: sanitizeMcpInputSchema(t.parameters),
      })
    }
    scope._directToolMap = map
    return defs
  }

  async getDirectPluginToolsForScope(token) {
    const scope = token ? this.scopes.get(token) : undefined
    if (!scope) return []
    try {
      return await this._buildDirectTools(scope)
    } catch {
      return []
    }
  }

  /**
   * Look up a worker by workerId, childSessionId, or readable subagent name.
   */
  getWorker(key, parentSessionId) {
    if (!key) return null
    const needle = String(key).trim()
    if (!needle) return null
    const direct = this.workers.get(needle)
    const inScope = record => parentSessionId === undefined || record.parentSessionId === parentSessionId
    if (direct && inScope(direct)) return direct
    for (const record of this.workers.values()) {
      if (inScope(record) && (record.childSessionId === needle || record.name === needle)) {
        return record
      }
    }
    return null
  }

  listWorkersForParent(parentSessionId) {
    const out = []
    for (const [workerId, record] of this.workers.entries()) {
      if (parentSessionId === undefined || record.parentSessionId === parentSessionId) {
        out.push({ workerId, ...record })
      }
    }
    return out
  }

  saveWorker(workerId, entry) {
    const id = workerId || `wk-${randomUUID().slice(0, 8)}`
    const prev = this.workers.get(id) ?? {}
    this.workers.delete(id)
    this.workers.set(id, { ...prev, ...entry, workerId: id, updatedAt: Date.now() })
    // Bound history without evicting live promises, even during large fan-outs.
    if (this.workers.size > 200) {
      for (const [key, record] of this.workers) {
        if (record.pendingPromise || record.status === 'running' || key === id) continue
        this.workers.delete(key)
        if (this.workers.size <= 200) break
      }
    }
    return id
  }

  async _serveTool(scope, res, key, name, args) {
    const controller = new AbortController()
    const signal = scope.signal ? AbortSignal.any([controller.signal, scope.signal]) : controller.signal
    scope.pendingCalls.set(key, controller)
    const disconnect = () => controller.abort()
    res.once('close', disconnect)
    // A single JSON document may have leading whitespace. Keep both headers
    // and body moving during human waits, including for non-SSE Pi/stdio clients.
    const timer = setInterval(() => {
      if (res.destroyed || res.writableEnded || res.writableNeedDrain) return
      if (!res.headersSent) res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.write(' ')
    }, this.heartbeatMs)
    timer.unref?.()
    try {
      signal.throwIfAborted()
      return await this.executeTool(scope, name, args, signal)
    } finally {
      clearInterval(timer)
      res.off('close', disconnect)
      if (scope.pendingCalls.get(key) === controller) scope.pendingCalls.delete(key)
    }
  }

  async executeTool(scope, toolName, rawArgs, signal = scope.signal) {
    const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}

    if (toolName === 'ask_user_question') {
      if (typeof scope.onUserQuestion !== 'function') {
        return { cancelled: true, answers: {}, note: 'Interactive user question UI is unavailable in this session.' }
      }
      const questions = Array.isArray(args.questions) ? args.questions : []
      if (questions.length === 0) {
        throw new Error('ask_user_question requires a non-empty questions array')
      }
      const res = await scope.onUserQuestion({ questions, signal })
      return {
        cancelled: Boolean(res?.cancelled),
        answers: res?.answersById ?? {},
      }
    }

    if (toolName === 'hub_list_agents') {
      if (typeof scope.listAgents !== 'function') {
        return { agents: [] }
      }
      return await scope.listAgents({ callerRuntime: scope.runtime, parentSessionId: scope.agent?.id })
    }

    if (toolName === 'hub_delegate') {
      if (typeof scope.delegate !== 'function') {
        throw new Error('Cross-agent delegation is unavailable in this context')
      }
      const depth = Number(scope.depth ?? 0)
      if (depth >= 2) {
        throw new Error('Maximum cross-agent delegation depth (2) reached')
      }
      return await scope.delegate({
        agent: args.agent,
        task: args.task,
        name: args.name,
        model: args.model,
        reasoningEffort: args.reasoningEffort,
        cwd: args.cwd || scope.cwd,
        workerId: args.workerId,
        async: args.async === true,
        worktree: args.worktree === true,
        depth: depth + 1,
      })
    }

    if (toolName === 'hub_wait') {
      if (typeof scope.waitWorkers !== 'function') {
        throw new Error('hub_wait is unavailable in this context')
      }
      return await scope.waitWorkers({
        workerIds: Array.isArray(args.workerIds) ? args.workerIds : undefined,
        mode: args.mode === 'any' ? 'any' : 'all',
        timeoutSec: typeof args.timeoutSec === 'number' ? args.timeoutSec : 300,
      })
    }

    if (toolName === 'hub_message') {
      if (typeof scope.messageWorker !== 'function') {
        throw new Error('hub_message is unavailable in this context')
      }
      return await scope.messageWorker({
        workerId: args.workerId,
        message: args.message,
        wait: args.wait !== false,
        interrupt: args.interrupt === true,
      })
    }

    if (toolName === 'dsh_list_tools') {
      if (typeof scope.listDshTools !== 'function') {
        return { mcpServers: [], tools: [] }
      }
      return await scope.listDshTools({
        query: typeof args.query === 'string' ? args.query : '',
        includeBuiltin: args.includeBuiltin === true,
      })
    }

    if (toolName === 'dsh_call_tool') {
      if (typeof scope.callDshTool !== 'function') {
        throw new Error('DSH tool bridge is unavailable in this context')
      }
      return await scope.callDshTool({
        name: args.name,
        arguments: args.arguments && typeof args.arguments === 'object' ? args.arguments : {},
      }, signal)
    }

    if (typeof toolName === 'string' && toolName.startsWith(DIRECT_DSH_TOOL_PREFIX)) {
      if (typeof scope.callDshTool !== 'function') {
        throw new Error('DSH tool bridge is unavailable in this context')
      }
      if (!scope._directToolMap || !scope._directToolMap.has(toolName)) {
        try { await this._buildDirectTools(scope) } catch { /* ignore */ }
      }
      const origName = scope._directToolMap?.get(toolName)
      if (!origName) {
        throw new Error(`Unknown direct DSH tool: ${toolName}`)
      }
      return await scope.callDshTool({
        name: origName,
        arguments: args,
      }, signal)
    }

    if (toolName === 'hub_team_tasks') {
      if (typeof scope.teamTasks !== 'function') {
        throw new Error('DSH Agent Teams task board is unavailable in this context')
      }
      return await scope.teamTasks(args)
    }

    throw new Error(`Unknown dsh-hub tool: ${String(toolName)}`)
  }

  async _handleHttp(req, res) {
    const token = extractToken(req)
    const scope = token ? this.scopes.get(token) : undefined
    if (!scope) {
      sendJson(res, 401, { error: 'Unauthorized dsh-hub token' })
      return
    }

    const urlPath = (req.url || '/').split('?')[0]

    // Streamable HTTP MCP transport endpoints
    if (urlPath === '/mcp') {
      if (req.method === 'DELETE') {
        res.writeHead(200)
        res.end()
        return
      }
      if (req.method === 'GET') {
        res.writeHead(405, { allow: 'POST, DELETE' })
        res.end()
        return
      }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST, DELETE' })
        res.end()
        return
      }

      let body
      try {
        body = await readJsonBody(req)
      } catch (err) {
        sendJson(res, 400, {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: err instanceof Error ? err.message : 'Parse error' },
        })
        return
      }

      if (!body || typeof body !== 'object') {
        res.writeHead(202)
        res.end()
        return
      }

      if (body.id === undefined || body.id === null) {
        if (body.method === 'notifications/cancelled') {
          scope.pendingCalls.get(JSON.stringify([req.headers['mcp-session-id'] ?? '', body.params?.requestId]))?.abort()
        }
        res.writeHead(202)
        res.end()
        return
      }

      const rpcId = body.id
      const method = body.method
      const params = body.params && typeof body.params === 'object' ? body.params : {}
      const sessionHeader = req.headers['mcp-session-id'] || token.slice(0, 16)

      try {
        if (method === 'initialize') {
          const clientProto = typeof params.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05'
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id: rpcId,
            result: {
              protocolVersion: clientProto,
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: 'dsh-hub', version: HUB_VERSION },
              instructions:
                'dsh-hub connects you to DeepSeek Harness host capabilities: '
                + 'Link local deliverables as [filename](./relative/path.ext) with forward slashes and %20 for spaces. Use actual workspace files, never sandbox: or file: URLs. '
                + 'use ask_user_question for interactive UI questions; '
                + 'use hub_list_agents, hub_delegate (sync/async/worktree live DSH subagents), hub_wait, and hub_message (real-time mid-turn steering of running workers, "lead", or siblings; wait: false for non-blocking steer) to orchestrate other agents; '
                + 'DSH built-in & third-party plugin tools plus MCP Manager tools are exposed directly as `dsh__*` and via dsh_list_tools / dsh_call_tool (including the built-in AI Browser tool set: navigation, snapshots, precise interaction, waits, dialogs, uploads/downloads and task protection); '
                + 'use hub_team_tasks to coordinate on DSH\'s shared Agent Teams task board.',
            },
          }, { 'mcp-session-id': String(sessionHeader) })
          return
        }

        if (method === 'ping') {
          sendJson(res, 200, { jsonrpc: '2.0', id: rpcId, result: {} })
          return
        }

        if (method === 'tools/list') {
          const depth = Number(scope.depth ?? 0)
          const tools = HUB_TOOL_DEFINITIONS.filter((t) => {
            if (depth >= 2 && t.name === 'hub_delegate') return false
            if (scope.bridgeDshTools === false && (t.name === 'dsh_list_tools' || t.name === 'dsh_call_tool')) return false
            return true
          })
          let directTools = []
          try {
            directTools = (await this._buildDirectTools(scope)).map(({ name, description, inputSchema }) => ({
              name,
              description,
              inputSchema,
            }))
          } catch { /* non-fatal */ }
          sendJson(res, 200, {
            jsonrpc: '2.0',
            id: rpcId,
            result: { tools: [...tools, ...directTools] },
          })
          return
        }

        if (method === 'tools/call') {
          const toolName = String(params.name || '')
          try {
            const key = JSON.stringify([req.headers['mcp-session-id'] ?? '', rpcId])
            const value = await this._serveTool(scope, res, key, toolName, params.arguments)
            const isErr = Boolean(value && typeof value === 'object' && value.isError === true)
            const images = value && typeof value === 'object' && Array.isArray(value.images) ? value.images : []
            let textPayload = value
            if (images.length > 0) {
              const { images: _omit, ...rest } = value
              textPayload = rest
            }
            const content = [{ type: 'text', text: JSON.stringify(textPayload) }]
            for (const img of images) {
              if (img && typeof img.data === 'string' && img.data) {
                content.push({
                  type: 'image',
                  data: img.data,
                  mimeType: img.mimeType || 'image/jpeg',
                })
              }
            }
            sendJson(res, 200, {
              jsonrpc: '2.0',
              id: rpcId,
              result: {
                content,
                isError: isErr,
              },
            })
          } catch (err) {
            sendJson(res, 200, {
              jsonrpc: '2.0',
              id: rpcId,
              result: {
                content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
                isError: true,
              },
            })
          }
          return
        }

        sendJson(res, 200, {
          jsonrpc: '2.0',
          id: rpcId,
          error: { code: -32601, message: `Method not found: ${String(method)}` },
        })
      } catch (err) {
        sendJson(res, 200, {
          jsonrpc: '2.0',
          id: rpcId,
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
        })
      }
      return
    }

    // Thin JSON RPC endpoint for Pi extension
    if (urlPath === '/rpc' && req.method === 'POST') {
      try {
        const body = await readJsonBody(req)
        const toolName = String(body?.tool || '')
        const value = await this._serveTool(scope, res, Symbol(), toolName, body?.arguments)
        sendJson(res, 200, { ok: true, value })
      } catch (err) {
        sendJson(res, 200, { ok: false, error: err instanceof Error ? err.message : String(err) })
      }
      return
    }

    sendJson(res, 404, { error: 'Not found' })
  }

  close() {
    for (const scope of this.scopes.values()) {
      for (const controller of scope.pendingCalls.values()) controller.abort()
    }
    this.scopes.clear()
    this.workers.clear()
    if (this.server) {
      try { this.server.close() } catch { /* ignore */ }
      this.server = null
      this.port = null
    }
  }
}
