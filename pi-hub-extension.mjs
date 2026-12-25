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
  hub_message: '联系子智能体',
  dsh_list_tools: '查看 DSH MCP 工具',
  dsh_call_tool: '调用 DSH 工具',
  hub_team_tasks: '共享任务板',
}

const SNIPPETS = {
  ask_user_question: 'Ask the user interactive multiple-choice or free-text questions in DeepSeek Harness UI.',
  hub_list_agents: 'List locally available agents (codex, kimi, pi, agy, dsh), models, quotas, and active subagent workers.',
  hub_delegate: 'Delegate a task to another agent as a live visible DSH subagent session (supports async parallel fan-out, worker resume, and Git worktree isolation).',
  hub_wait: 'Wait for one or more async delegated subagent workers to complete.',
  hub_message: 'Send a follow-up / steer message to (or interrupt) a delegated subagent worker.',
  dsh_list_tools: 'Discover external MCP servers and tools registered in DeepSeek Harness\'s MCP Manager and plugins.',
  dsh_call_tool: 'Invoke a DSH MCP Manager or plugin tool discovered via dsh_list_tools.',
  hub_team_tasks: 'List, create, claim, reassign, or complete tasks on DSH\'s shared Agent Teams task board.',
}

export default function dshHubExtension(pi) {
  const rpcUrl = process.env.DSH_HUB_RPC_URL
  const token = process.env.DSH_HUB_TOKEN
  if (!rpcUrl || !token || typeof pi?.registerTool !== 'function') return

  for (const def of HUB_TOOL_DEFINITIONS) {
    pi.registerTool({
      name: def.name,
      label: LABELS[def.name] || def.name,
      description: def.description,
      promptSnippet: SNIPPETS[def.name] || def.description,
      parameters: def.inputSchema,
      async execute(_toolCallId, params, signal) {
        const resp = await fetch(rpcUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ tool: def.name, arguments: params ?? {} }),
          signal,
        })
        const data = await resp.json()
        if (!resp.ok || data?.ok !== true) {
          throw new Error(data?.error || `dsh-hub RPC failed (${resp.status})`)
        }
        return {
          content: [{ type: 'text', text: JSON.stringify(data.value) }],
          details: data.value,
        }
      },
    })
  }
}
