/**
 * Thin Pi CLI extension (`--extension`) bridging Pi into DeepSeek Harness's
 * unified Host MCP control plane (`dsh-hub`):
 *   - `ask_user_question` -> DSH native interactive multi-choice / free-text UI
 *   - `hub_list_agents`   -> discover local CLI agents, models, quotas, active workers
 *   - `hub_delegate`      -> spawn live DSH subagent sessions (sync/async/worktree)
 *   - `hub_wait`          -> wait for async delegated workers
 *   - `hub_message`       -> send follow-up or interrupt a live worker
 *   - `dsh_list_tools`    -> discover DSH MCP Manager servers & plugin tools
 *   - `dsh_call_tool`     -> invoke bridged DSH MCP / plugin tools
 *   - `hub_team_tasks`    -> coordinate on DSH's shared Agent Teams task board
 *
 * Activated automatically when `DSH_HUB_RPC_URL` and `DSH_HUB_TOKEN` are set.
 */
import { HUB_TOOL_DEFINITIONS } from './hub-mcp.js'

const LABELS = {
  ask_user_question: '向用户提问',
  hub_list_agents: '查看可用 Agent',
  hub_delegate: '委派子智能体',
  hub_wait: '等待子智能体',
  hub_message: '实时插话 / 联系子智能体',
  dsh_list_tools: '发现 DSH 插件与 MCP 工具',
  dsh_call_tool: '调用 DSH 插件/MCP 工具',
  hub_team_tasks: '共享任务板',
}

const SNIPPETS = {
  ask_user_question: 'Ask the user interactive multiple-choice or free-text questions in DeepSeek Harness UI.',
  hub_list_agents: 'List locally available agents (codex, kimi, pi, agy, dsh), models, quotas, and active subagent workers.',
  hub_delegate: 'Delegate a task to another agent as a live visible DSH subagent session (supports async parallel fan-out, worker resume, and Git worktree isolation).',
  hub_wait: 'Wait for one or more async delegated subagent workers to complete.',
  hub_message: 'Send a real-time mid-turn steer message to a running worker, "lead", or sibling (wait: false for non-blocking steer), or interrupt it.',
  dsh_list_tools: 'Discover DSH built-in & third-party plugin tools plus MCP Manager servers registered in DeepSeek Harness.',
  dsh_call_tool: 'Invoke any DSH built-in plugin tool, third-party plugin tool, or MCP Manager tool discovered via dsh_list_tools.',
  hub_team_tasks: 'List, create, claim, reassign, or complete tasks on DSH\'s shared Agent Teams task board.',
}

export default function dshHubExtension(pi) {
  if (process.env.DSH_MODEL_PI && process.env.DSH_MODEL_TOKEN) {
    const cfg = JSON.parse(process.env.DSH_MODEL_PI)
    pi.registerProvider(cfg.provider, {
      name: 'DSH Hub', baseUrl: cfg.baseUrl, api: 'openai-completions', apiKey: '$DSH_MODEL_TOKEN',
      models: [{
        type: 'chat', id: cfg.model, name: 'DSH Hub', reasoning: false,
        input: cfg.vision ? ['text', 'image'] : ['text'],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: cfg.contextWindow || 128000,
        maxTokens: cfg.maxTokens || 8192,
      }],
    })
  }
  const rpcUrl = process.env.DSH_HUB_RPC_URL
  const token = process.env.DSH_HUB_TOKEN
  if (!rpcUrl || !token || typeof pi?.registerTool !== 'function') return

  const callHubRpc = async (tool, args, signal) => {
    const resp = await fetch(rpcUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ tool, arguments: args ?? {} }),
      signal,
    })
    const data = await resp.json()
    if (!resp.ok || data?.ok !== true) {
      throw new Error(data?.error || `dsh-hub RPC failed (${resp.status})`)
    }
    return data.value
  }

  for (const def of HUB_TOOL_DEFINITIONS) {
    pi.registerTool({
      name: def.name,
      label: LABELS[def.name] || def.name,
      description: def.description,
      promptSnippet: SNIPPETS[def.name] || def.description,
      parameters: def.inputSchema,
      async execute(_toolCallId, params, signal) {
        const value = await callHubRpc(def.name, params, signal)
        return {
          content: [{ type: 'text', text: JSON.stringify(value) }],
          details: value,
        }
      },
    })
  }

  // Register bridged DSH plugin & MCP tools directly so Pi can call `dsh__*` without indirection
  const rawPluginTools = process.env.DSH_HUB_PLUGIN_TOOLS
  if (rawPluginTools) {
    try {
      const list = JSON.parse(rawPluginTools)
      if (Array.isArray(list)) {
        for (const entry of list) {
          if (!entry?.name || !entry?.origName) continue
          const desc = String(entry.description || entry.origName)
          pi.registerTool({
            name: entry.name,
            label: `DSH: ${entry.origName}`,
            description: desc,
            promptSnippet: desc.slice(0, 180),
            parameters: entry.inputSchema || { type: 'object', properties: {} },
            async execute(_toolCallId, params, signal) {
              const value = await callHubRpc('dsh_call_tool', {
                name: entry.origName,
                arguments: params ?? {},
              }, signal)
              const text = typeof value?.output === 'string' ? value.output : JSON.stringify(value)
              if (value?.isError) {
                throw new Error(text || `${entry.origName} failed`)
              }
              return {
                content: [{ type: 'text', text }],
                details: value,
              }
            },
          })
        }
      }
    } catch { /* ignore malformed env */ }
  }
}
