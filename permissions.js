/**
 * Per-Agent Native Permission Catalog & Persistent Store for `dsh-plugin-cli-agents`.
 *
 * Bridges DSH's composer permission presets (`read-only` / `workspace-write` /
 * `danger-full-access` + Plan mode) with each CLI agent's REAL native permission
 * controls:
 *   - Codex:       `sandbox` (`read-only` | `workspace-write` | `danger-full-access`)
 *                  × `approvalPolicy` (`on-request` | `untrusted` | `on-failure` | `never`)
 *   - Kimi CLI:    ACP `mode` (`plan` | `yolo` | `auto`)
 *   - Antigravity: ACP `mode` (`plan` | `accept-edits` | `auto` | `bypass`)
 *   - Pi:          CLI toolset (`read-only` `--tools read,grep,find,ls` | `coding` | `full-auto`)
 *
 * Global per-agent defaults persist in `~/.dsh/cli-agents-permissions.json`.
 * Session-scoped overrides take effect immediately on the next turn.
 *
 * @module dsh-plugin-cli-agents/permissions
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export function defaultPermissionsPath() {
  const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(dshHome, 'cli-agents-permissions.json')
}

export const CODEX_SANDBOX_VALUES = Object.freeze(['read-only', 'workspace-write', 'danger-full-access'])
export const CODEX_APPROVAL_VALUES = Object.freeze(['on-request', 'untrusted', 'on-failure', 'never'])

/**
 * Real native permission presets for each supported CLI runtime.
 * Consumed by both Host resolution and the browser Permission Picker / Settings UI.
 */
export const AGENT_PERMISSION_CATALOG = Object.freeze({
  codex: Object.freeze({
    runtime: 'codex',
    title: 'Codex 权限策略',
    supportsCustomMatrix: true,
    sandboxOptions: Object.freeze([
      { id: 'read-only', label: '只读', desc: '仅允许读取文件，禁止写入与外部修改' },
      { id: 'workspace-write', label: '工作区写入', desc: '允许修改当前工作区内的文件' },
      { id: 'danger-full-access', label: '完全访问', desc: '关闭沙箱限制（可访问工作区外与网络）' },
    ]),
    approvalOptions: Object.freeze([
      { id: 'on-request', label: '按需审批', desc: '常规安全操作自动放行，风险操作弹窗询问' },
      { id: 'untrusted', label: '仅信任命令免审', desc: '非只读或非白名单命令均弹窗确认' },
      { id: 'on-failure', label: '失败时审批', desc: '沙箱内执行失败需提权时再询问' },
      { id: 'never', label: '永不询问', desc: '全自动执行，不弹出审批确认' },
    ]),
    presets: Object.freeze([
      {
        id: 'follow-dsh',
        label: '跟随 DSH 权限',
        shortLabel: '跟随 DSH',
        desc: '自动跟随当前会话的 DSH 权限设置',
        flagsText: '自动映射',
      },
      {
        id: 'read-only',
        label: '只读模式',
        shortLabel: '只读',
        desc: '禁止写入工作区，需提权时弹窗确认',
        sandbox: 'read-only',
        approvalPolicy: 'on-request',
        autoApproveAll: false,
        flagsText: 'read-only · on-request',
      },
      {
        id: 'workspace-ask',
        label: '工作区 · 按需审批',
        shortLabel: '工作区按需',
        desc: '允许在工作区内修改，高风险或越界命令询问',
        sandbox: 'workspace-write',
        approvalPolicy: 'on-request',
        autoApproveAll: false,
        flagsText: 'workspace-write · on-request',
      },
      {
        id: 'workspace-auto',
        label: '工作区 · 自动批准',
        shortLabel: '工作区自动',
        desc: '工作区沙箱内全自动执行，不频繁弹窗',
        sandbox: 'workspace-write',
        approvalPolicy: 'never',
        autoApproveAll: true,
        flagsText: 'workspace-write · never',
      },
      {
        id: 'full-ask',
        label: '完全访问 · 按需审批',
        shortLabel: '完全按需',
        desc: '关闭沙箱但保留命令与敏感操作审批弹窗',
        sandbox: 'danger-full-access',
        approvalPolicy: 'on-request',
        autoApproveAll: false,
        flagsText: 'danger-full-access · on-request',
      },
      {
        id: 'full-auto',
        label: '完全自动（YOLO）',
        shortLabel: '完全自动',
        desc: '跳过沙箱与全部审批，仅在信任环境下使用',
        sandbox: 'danger-full-access',
        approvalPolicy: 'never',
        autoApproveAll: true,
        danger: true,
        flagsText: 'danger-full-access · never',
      },
    ]),
  }),

  kimi: Object.freeze({
    runtime: 'kimi',
    title: 'Kimi CLI 权限策略',
    supportsCustomMatrix: false,
    presets: Object.freeze([
      {
        id: 'follow-dsh',
        label: '跟随 DSH 权限',
        shortLabel: '跟随 DSH',
        desc: '自动跟随当前会话的 DSH 权限设置',
        flagsText: '自动映射',
      },
      {
        id: 'plan',
        label: '计划 / 只读（plan）',
        shortLabel: '计划只读',
        desc: '只读分析与制定方案，不执行写入修改',
        acpMode: 'plan',
        autoApproveAll: false,
        flagsText: 'mode=plan',
      },
      {
        id: 'yolo',
        label: '按需询问（yolo）',
        shortLabel: '按需询问',
        desc: '常规工作区编辑流畅放行，敏感命令与提问弹窗',
        acpMode: 'yolo',
        autoApproveAll: false,
        flagsText: 'mode=yolo',
      },
      {
        id: 'auto',
        label: '全自动（auto）',
        shortLabel: '全自动',
        desc: '自动批准工具权限（交互式提问仍弹窗给你选择）',
        acpMode: 'auto',
        autoApproveAll: true,
        danger: true,
        flagsText: 'mode=auto',
      },
    ]),
  }),

  agy: Object.freeze({
    runtime: 'agy',
    title: 'Antigravity 权限策略',
    supportsCustomMatrix: false,
    presets: Object.freeze([
      {
        id: 'follow-dsh',
        label: '跟随 DSH 权限',
        shortLabel: '跟随 DSH',
        desc: '自动跟随当前会话的 DSH 权限设置',
        flagsText: '自动映射',
      },
      {
        id: 'plan',
        label: '计划 / 只读（plan）',
        shortLabel: '计划只读',
        desc: '仅规划与只读分析，不自动改写文件',
        acpMode: 'plan',
        autoApproveAll: false,
        flagsText: 'mode=plan',
      },
      {
        id: 'accept-edits',
        label: '自动接受编辑（accept-edits）',
        shortLabel: '自动编辑',
        desc: '自动放行文件编辑，终端等高危操作按需询问',
        acpMode: 'accept-edits',
        autoApproveAll: false,
        flagsText: 'mode=accept-edits',
      },
      {
        id: 'auto',
        label: '全自动（auto）',
        shortLabel: '全自动',
        desc: '自动审批工具与命令执行（交互式提问仍弹窗）',
        acpMode: 'auto',
        autoApproveAll: true,
        danger: true,
        flagsText: 'mode=auto',
      },
      {
        id: 'bypass',
        label: '跳过全部审批（bypass）',
        shortLabel: '跳过审批',
        desc: '最高权限：绕过全部交互审批（谨慎使用）',
        acpMode: 'bypass',
        autoApproveAll: true,
        danger: true,
        flagsText: 'mode=bypass',
      },
    ]),
  }),

  pi: Object.freeze({
    runtime: 'pi',
    title: 'Pi 权限策略',
    supportsCustomMatrix: false,
    presets: Object.freeze([
      {
        id: 'follow-dsh',
        label: '跟随 DSH 权限',
        shortLabel: '跟随 DSH',
        desc: '自动跟随当前会话的 DSH 权限设置',
        flagsText: '自动映射',
      },
      {
        id: 'read-only',
        label: '仅只读工具',
        shortLabel: '只读工具',
        desc: '限制 Pi 仅使用只读工具（read / grep / find / ls）',
        extraArgs: Object.freeze(['--tools', 'read,grep,find,ls']),
        autoApproveAll: false,
        flagsText: '--tools read,grep,find,ls',
      },
      {
        id: 'coding',
        label: '完整编码工具',
        shortLabel: '完整编码',
        desc: '开放读写与终端工具，危险操作按 DSH 策略处理',
        extraArgs: Object.freeze([]),
        autoApproveAll: false,
        flagsText: 'default tools',
      },
      {
        id: 'full-auto',
        label: '完整编码 · 全自动',
        shortLabel: '全自动',
        desc: '开放全部工具并自动放行所有非提问权限',
        extraArgs: Object.freeze([]),
        autoApproveAll: true,
        danger: true,
        flagsText: 'all tools · auto',
      },
    ]),
  }),

  workbuddy: Object.freeze({
    runtime: 'workbuddy',
    title: 'WorkBuddy / CodeBuddy 权限策略',
    supportsCustomMatrix: false,
    presets: Object.freeze([
      { id: 'follow-dsh', label: '跟随 DSH 权限', shortLabel: '跟随 DSH', desc: '自动跟随当前会话的 DSH 权限设置', flagsText: '自动映射' },
      { id: 'plan', label: '计划 / 只读（plan）', shortLabel: '计划只读', desc: '只读分析与规划，不修改文件或执行写命令', acpMode: 'plan', autoApproveAll: false, flagsText: 'mode=plan' },
      { id: 'default', label: '始终询问（default）', shortLabel: '始终询问', desc: '每次首次使用工具时弹出确认', acpMode: 'default', autoApproveAll: false, flagsText: 'mode=default' },
      { id: 'acceptEdits', label: '自动接受编辑（acceptEdits）', shortLabel: '自动编辑', desc: '自动批准文件编辑，终端等敏感操作按需询问', acpMode: 'acceptEdits', autoApproveAll: false, flagsText: 'mode=acceptEdits' },
      { id: 'auto', label: 'AI 自动审查（auto）', shortLabel: '自动审查', desc: '由 CodeBuddy 内置审查策略自动放行安全操作', acpMode: 'auto', autoApproveAll: false, flagsText: 'mode=auto' },
      { id: 'dontAsk', label: '静默安全（dontAsk）', shortLabel: '静默安全', desc: '不弹窗，仅执行预授权安全操作并拒绝高危动作', acpMode: 'dontAsk', autoApproveAll: false, flagsText: 'mode=dontAsk' },
      { id: 'bypassPermissions', label: '跳过审批（bypassPermissions）', shortLabel: '跳过审批', desc: '跳过全部常规权限弹窗（谨慎使用）', acpMode: 'bypassPermissions', autoApproveAll: true, danger: true, flagsText: 'mode=bypassPermissions' },
    ]),
  }),

  minimax: Object.freeze({
    runtime: 'minimax',
    title: 'MiniMax Code 权限策略',
    supportsCustomMatrix: false,
    presets: Object.freeze([
      { id: 'follow-dsh', label: '跟随 DSH 权限', shortLabel: '跟随 DSH', desc: '自动跟随当前会话的 DSH 权限设置', flagsText: '自动映射' },
      { id: 'plan', label: '计划 / 只读（plan）', shortLabel: '计划只读', desc: '研究代码并制定计划，不修改文件', acpMode: 'plan', autoApproveAll: false, flagsText: 'mode=plan' },
      { id: 'default', label: '默认模式（default）', shortLabel: '默认模式', desc: '按配置的工具与权限策略按需询问', acpMode: 'default', autoApproveAll: false, flagsText: 'mode=default' },
      { id: 'auto', label: '全自动（auto）', shortLabel: '全自动', desc: '自动放行常规工具权限（交互式提问仍弹窗）', acpMode: 'default', autoApproveAll: true, danger: true, flagsText: 'mode=default · auto' },
    ]),
  }),

  qoder: Object.freeze({
    runtime: 'qoder',
    title: 'Qoder 权限策略',
    supportsCustomMatrix: false,
    presets: Object.freeze([
      { id: 'follow-dsh', label: '跟随 DSH 权限', shortLabel: '跟随 DSH', desc: '自动跟随当前会话的 DSH 权限设置', flagsText: '自动映射' },
      { id: 'default', label: '默认询问（default）', shortLabel: '默认询问', desc: '敏感操作按默认策略询问', cliMode: 'default', autoApproveAll: false, flagsText: '--permission-mode default' },
      { id: 'accept_edits', label: '自动编辑（accept_edits）', shortLabel: '自动编辑', desc: '自动接受工作区文件修改', cliMode: 'accept_edits', autoApproveAll: false, flagsText: '--permission-mode accept_edits' },
      { id: 'auto', label: '自动模式（auto）', shortLabel: '自动模式', desc: '自动批准常规操作', cliMode: 'auto', autoApproveAll: true, flagsText: '--permission-mode auto' },
      { id: 'dont_ask', label: '静默安全（dont_ask）', shortLabel: '静默安全', desc: '不弹窗，拒绝需要确认的高危操作', cliMode: 'dont_ask', autoApproveAll: false, flagsText: '--permission-mode dont_ask' },
      { id: 'bypass_permissions', label: '跳过审批（bypass_permissions）', shortLabel: '跳过审批', desc: '跳过所有权限检查（谨慎使用）', cliMode: 'bypass_permissions', autoApproveAll: true, danger: true, flagsText: '--permission-mode bypass_permissions' },
    ]),
  }),

  zcode: Object.freeze({
    runtime: 'zcode',
    title: 'ZCode 权限策略',
    supportsCustomMatrix: false,
    presets: Object.freeze([
      { id: 'follow-dsh', label: '跟随 DSH 权限', shortLabel: '跟随 DSH', desc: '自动跟随当前会话的 DSH 权限设置', flagsText: '自动映射' },
      { id: 'plan', label: '计划 / 只读（plan）', shortLabel: '计划只读', desc: '只读分析与规划', cliMode: 'plan', autoApproveAll: false, flagsText: '--mode plan' },
      { id: 'guarded', label: '受控模式（guarded）', shortLabel: '受控模式', desc: '严格校验高风险工具操作', cliMode: 'guarded', autoApproveAll: false, flagsText: '--mode guarded' },
      { id: 'edit', label: '编辑模式（edit）', shortLabel: '编辑模式', desc: '允许编辑工作区文件', cliMode: 'edit', autoApproveAll: false, flagsText: '--mode edit' },
      { id: 'build', label: '构建模式（build）', shortLabel: '构建模式', desc: '允许完整代码修改与命令执行', cliMode: 'build', autoApproveAll: false, flagsText: '--mode build' },
      { id: 'yolo', label: '全自动（yolo）', shortLabel: '全自动', desc: '自动执行全部操作，不阻塞等待确认', cliMode: 'yolo', autoApproveAll: true, danger: true, flagsText: '--mode yolo' },
    ]),
  }),

  claude: Object.freeze({
    runtime: 'claude',
    title: 'Claude Code 权限策略',
    supportsCustomMatrix: false,
    presets: Object.freeze([
      { id: 'follow-dsh', label: '跟随 DSH 权限', shortLabel: '跟随 DSH', desc: '自动跟随当前会话的 DSH 权限设置', flagsText: '自动映射' },
      { id: 'plan', label: '计划 / 只读（plan）', shortLabel: '计划只读', desc: '仅规划与只读分析', cliMode: 'plan', autoApproveAll: false, flagsText: '--permission-mode plan' },
      { id: 'default', label: '默认询问（default）', shortLabel: '默认询问', desc: '修改和终端命令按需审批', cliMode: 'default', autoApproveAll: false, flagsText: '--permission-mode default' },
      { id: 'acceptEdits', label: '自动编辑（acceptEdits）', shortLabel: '自动编辑', desc: '自动接受文件修改', cliMode: 'acceptEdits', autoApproveAll: false, flagsText: '--permission-mode acceptEdits' },
      { id: 'dontAsk', label: '静默安全（dontAsk）', shortLabel: '静默安全', desc: '不弹窗，拒绝未预授权操作', cliMode: 'dontAsk', autoApproveAll: false, flagsText: '--permission-mode dontAsk' },
      { id: 'bypassPermissions', label: '跳过审批（bypassPermissions）', shortLabel: '跳过审批', desc: '跳过所有权限检查（谨慎使用）', cliMode: 'bypassPermissions', autoApproveAll: true, danger: true, flagsText: '--permission-mode bypassPermissions' },
    ]),
  }),

  doubao: Object.freeze({
    runtime: 'doubao', title: '豆包权限策略', supportsCustomMatrix: false,
    presets: Object.freeze([
      { id: 'follow-dsh', label: '跟随 DSH 权限', shortLabel: '跟随 DSH', desc: '跟随当前会话的权限', flagsText: '自动映射' },
      { id: 'default', label: '始终确认', shortLabel: '始终确认', desc: '执行有副作用的操作前询问', acpMode: 'default', flagsText: 'mode=default' },
      { id: 'auto', label: '风险操作确认', shortLabel: '风险确认', desc: '由豆包判断哪些操作需要确认', acpMode: 'auto', flagsText: 'mode=auto' },
      { id: 'plan', label: '计划模式', shortLabel: '计划模式', desc: '先生成方案', acpMode: 'plan', flagsText: 'mode=plan' },
      { id: 'bypass_permissions', label: '跳过审批', shortLabel: '跳过审批', desc: '允许豆包自动执行操作', acpMode: 'bypass_permissions', autoApproveAll: true, danger: true, flagsText: 'mode=bypass_permissions' },
    ]),
  }),
  opencode: Object.freeze({
    runtime: 'opencode',
    title: 'OpenCode 权限策略',
    supportsCustomMatrix: false,
    presets: Object.freeze([
      { id: 'follow-dsh', label: '跟随 DSH 权限', shortLabel: '跟随 DSH', desc: '自动跟随当前会话的 DSH 权限设置', flagsText: '自动映射' },
      { id: 'plan', label: '计划 / 只读（plan）', shortLabel: '计划只读', desc: '使用 OpenCode Plan 模式，只读探索与规划，不修改文件', acpMode: 'plan', autoApproveAll: false, flagsText: 'mode=plan' },
      { id: 'build', label: '构建询问（build）', shortLabel: '构建询问', desc: '使用 OpenCode Build 模式，敏感工具按需弹窗审批', acpMode: 'build', autoApproveAll: false, flagsText: 'mode=build' },
      { id: 'auto', label: '全自动（build · auto）', shortLabel: '全自动', desc: '使用 OpenCode Build 模式并自动放行所有常规工具权限', acpMode: 'build', autoApproveAll: true, danger: true, flagsText: 'mode=build · auto' },
    ]),
  }),
})

function normalizeOverride(runtime, entry) {
  const cat = AGENT_PERMISSION_CATALOG[runtime]
  if (!cat || !entry || typeof entry !== 'object') return null

  const mode = typeof entry.mode === 'string' && entry.mode.trim() ? entry.mode.trim() : 'follow-dsh'
  if (runtime === 'codex' && mode === 'custom') {
    const sandbox = CODEX_SANDBOX_VALUES.includes(entry.sandbox) ? entry.sandbox : 'workspace-write'
    const approvalPolicy = CODEX_APPROVAL_VALUES.includes(entry.approvalPolicy) ? entry.approvalPolicy : 'on-request'
    return { mode: 'custom', sandbox, approvalPolicy }
  }
  const matched = cat.presets.find(p => p.id === mode)
  if (!matched) return { mode: 'follow-dsh' }
  return { mode: matched.id }
}

/**
 * Resolve the effective CLI driver permission payload given:
 *   - `runtime`: `'codex' | 'kimi' | 'pi' | 'agy'`
 *   - `dshPermissions`: `{ preset?: string, planActive?: boolean }`
 *   - `runtimeConfig`: static plugin config for that runtime
 *   - `override`: `{ mode, sandbox?, approvalPolicy? } | null`
 */
export function resolveRuntimePermission(runtime, dshPermissions = {}, runtimeConfig = {}, override = null) {
  const cat = AGENT_PERMISSION_CATALOG[runtime]
  const preset = dshPermissions?.preset || 'workspace-write'
  const planActive = dshPermissions?.planActive === true
  const norm = override ? normalizeOverride(runtime, override) : null

  // Respect explicit DSH Plan Mode toggle unless user explicitly chose `bypass`
  if (planActive && norm?.mode !== 'bypass' && norm?.mode !== 'bypassPermissions' && norm?.mode !== 'bypass_permissions') {
    if (runtime === 'codex') {
      return {
        mode: 'read-only',
        sandbox: 'read-only',
        approvalPolicy: 'on-request',
        autoApproveAll: false,
        flagsText: 'read-only · on-request (Plan)',
      }
    }
    if (runtime === 'kimi' || runtime === 'agy' || runtime === 'workbuddy' || runtime === 'minimax' || runtime === 'zcode' || runtime === 'claude' || runtime === 'opencode' || runtime === 'doubao') {
      return { mode: 'plan', autoApproveAll: false, flagsText: 'mode=plan (Plan)' }
    }
    if (runtime === 'qoder') {
      return { mode: 'dont_ask', autoApproveAll: false, flagsText: '--permission-mode dont_ask (Plan)' }
    }
    if (runtime === 'pi') {
      return { extraArgs: ['--tools', 'read,grep,find,ls'], autoApproveAll: false, flagsText: '--tools read,grep,find,ls (Plan)' }
    }
  }

  // 1. Explicit per-session or per-Agent default override (not `follow-dsh`)
  if (norm && norm.mode !== 'follow-dsh') {
    if (runtime === 'codex') {
      if (norm.mode === 'custom') {
        return {
          mode: 'custom',
          sandbox: norm.sandbox,
          approvalPolicy: norm.approvalPolicy,
          autoApproveAll: norm.approvalPolicy === 'never',
          flagsText: `${norm.sandbox} · ${norm.approvalPolicy}`,
        }
      }
      const p = cat.presets.find(x => x.id === norm.mode)
      if (p) {
        return {
          mode: p.id,
          sandbox: p.sandbox,
          approvalPolicy: p.approvalPolicy,
          autoApproveAll: Boolean(p.autoApproveAll),
          flagsText: p.flagsText,
        }
      }
    }

    if (runtime === 'kimi' || runtime === 'agy' || runtime === 'workbuddy' || runtime === 'minimax' || runtime === 'opencode' || runtime === 'doubao') {
      const p = cat.presets.find(x => x.id === norm.mode)
      if (p) {
        return {
          mode: p.acpMode,
          autoApproveAll: Boolean(p.autoApproveAll),
          flagsText: p.flagsText,
        }
      }
    }

    if (runtime === 'qoder' || runtime === 'zcode' || runtime === 'claude') {
      const p = cat.presets.find(x => x.id === norm.mode)
      if (p) {
        return {
          mode: p.cliMode,
          autoApproveAll: Boolean(p.autoApproveAll),
          flagsText: p.flagsText,
        }
      }
    }

    if (runtime === 'pi') {
      const p = cat.presets.find(x => x.id === norm.mode)
      if (p) {
        return {
          extraArgs: [...(p.extraArgs ?? [])],
          autoApproveAll: Boolean(p.autoApproveAll),
          flagsText: p.flagsText,
        }
      }
    }
  }

  // 2. Default: smoothly follow DSH's composer permission preset
  if (runtime === 'codex') {
    if (preset === 'read-only') {
      return { sandbox: 'read-only', approvalPolicy: 'on-request', autoApproveAll: false, flagsText: 'read-only · on-request' }
    }
    if (preset === 'danger-full-access') {
      return { sandbox: 'danger-full-access', approvalPolicy: 'never', autoApproveAll: true, flagsText: 'danger-full-access · never' }
    }
    const sb = runtimeConfig?.sandbox ?? 'workspace-write'
    return { sandbox: sb, approvalPolicy: 'on-request', autoApproveAll: false, flagsText: `${sb} · on-request` }
  }

  if (runtime === 'kimi') {
    if (preset === 'read-only') return { mode: 'plan', autoApproveAll: false, flagsText: 'mode=plan' }
    if (preset === 'danger-full-access') return { mode: 'auto', autoApproveAll: true, flagsText: 'mode=auto' }
    return { mode: 'yolo', autoApproveAll: false, flagsText: 'mode=yolo' }
  }

  if (runtime === 'agy') {
    if (preset === 'read-only') return { mode: 'plan', autoApproveAll: false, flagsText: 'mode=plan' }
    if (preset === 'danger-full-access') return { mode: 'auto', autoApproveAll: true, flagsText: 'mode=auto' }
    return { mode: 'accept-edits', autoApproveAll: false, flagsText: 'mode=accept-edits' }
  }

  if (runtime === 'workbuddy') {
    if (preset === 'read-only') return { mode: 'plan', autoApproveAll: false, flagsText: 'mode=plan' }
    if (preset === 'danger-full-access') return { mode: 'bypassPermissions', autoApproveAll: true, flagsText: 'mode=bypassPermissions' }
    return { mode: 'acceptEdits', autoApproveAll: false, flagsText: 'mode=acceptEdits' }
  }

  if (runtime === 'minimax') {
    if (preset === 'read-only') return { mode: 'plan', autoApproveAll: false, flagsText: 'mode=plan' }
    if (preset === 'danger-full-access') return { mode: 'default', autoApproveAll: true, flagsText: 'mode=default · auto' }
    return { mode: 'default', autoApproveAll: false, flagsText: 'mode=default' }
  }

  if (runtime === 'qoder') {
    if (preset === 'read-only') return { mode: 'dont_ask', autoApproveAll: false, flagsText: '--permission-mode dont_ask' }
    if (preset === 'danger-full-access') return { mode: 'bypass_permissions', autoApproveAll: true, flagsText: '--permission-mode bypass_permissions' }
    return { mode: 'accept_edits', autoApproveAll: false, flagsText: '--permission-mode accept_edits' }
  }

  if (runtime === 'zcode') {
    if (preset === 'read-only') return { mode: 'plan', autoApproveAll: false, flagsText: '--mode plan' }
    if (preset === 'danger-full-access') return { mode: 'yolo', autoApproveAll: true, flagsText: '--mode yolo' }
    return { mode: 'build', autoApproveAll: false, flagsText: '--mode build' }
  }

  if (runtime === 'claude') {
    if (preset === 'read-only') return { mode: 'plan', autoApproveAll: false, flagsText: '--permission-mode plan' }
    if (preset === 'danger-full-access') return { mode: 'bypassPermissions', autoApproveAll: true, flagsText: '--permission-mode bypassPermissions' }
    return { mode: 'acceptEdits', autoApproveAll: false, flagsText: '--permission-mode acceptEdits' }
  }

  if (runtime === 'doubao') {
    const mode = preset === 'read-only' ? 'plan' : preset === 'danger-full-access' ? 'bypass_permissions' : 'default'
    return { mode, autoApproveAll: mode === 'bypass_permissions', flagsText: 'mode=' + mode }
  }

  if (runtime === 'opencode') {
    if (preset === 'read-only') return { mode: 'plan', autoApproveAll: false, flagsText: 'mode=plan' }
    if (preset === 'danger-full-access') return { mode: 'build', autoApproveAll: true, flagsText: 'mode=build · auto' }
    return { mode: 'build', autoApproveAll: false, flagsText: 'mode=build' }
  }

  if (runtime === 'pi') {
    if (preset === 'read-only') {
      return { extraArgs: ['--tools', 'read,grep,find,ls'], autoApproveAll: false, flagsText: '--tools read,grep,find,ls' }
    }
    return {
      extraArgs: [],
      autoApproveAll: preset === 'danger-full-access',
      flagsText: preset === 'danger-full-access' ? 'all tools · auto' : 'default tools',
    }
  }

  return { autoApproveAll: false, flagsText: '' }
}

/**
 * Persistent global defaults + live per-session overrides for CLI agent permissions.
 */
export class PermissionStore {
  constructor(filePath = defaultPermissionsPath()) {
    this.filePath = filePath
    this.defaults = {} // { codex?: { mode, sandbox?, approvalPolicy? }, kimi?: ... }
    this.sessionOverrides = new Map() // sessionId -> { [runtime]: { mode, ... } }
    this.minimaxAdvisorDefault = 'follow-local' // 'follow-local' | 'off' | '<provider/model>'
    this.sessionMinimaxAdvisor = new Map() // sessionId -> string
    this.sessionModelOptions = new Map() // sessionId -> runtime -> model-specific overrides
    this.runtimePrefs = {} // { [runtime]: { enabled?: boolean, command?: string } }
    this._load()
  }

  _load() {
    if (!this.filePath || !existsSync(this.filePath)) return
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8'))
      if (raw && typeof raw === 'object' && raw.defaults && typeof raw.defaults === 'object') {
        for (const [rt, entry] of Object.entries(raw.defaults)) {
          const norm = normalizeOverride(rt, entry)
          if (norm && norm.mode !== 'follow-dsh') this.defaults[rt] = norm
        }
      }
      if (typeof raw?.minimaxAdvisorDefault === 'string' && raw.minimaxAdvisorDefault.trim()) {
        this.minimaxAdvisorDefault = raw.minimaxAdvisorDefault.trim()
      }
      if (raw?.runtimePrefs && typeof raw.runtimePrefs === 'object') {
        for (const [rt, entry] of Object.entries(raw.runtimePrefs)) {
          if (!AGENT_PERMISSION_CATALOG[rt] || !entry || typeof entry !== 'object') continue
          const clean = {}
          if (typeof entry.enabled === 'boolean') clean.enabled = entry.enabled
          if (typeof entry.command === 'string' && entry.command.trim()) clean.command = entry.command.trim()
          if (Object.keys(clean).length > 0) this.runtimePrefs[rt] = clean
        }
      }
    } catch { /* ignore corrupted file */ }
  }

  _save() {
    if (!this.filePath) return
    try {
      mkdirSync(dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.tmp`
      writeFileSync(tmp, JSON.stringify({
        version: 1,
        defaults: this.defaults,
        minimaxAdvisorDefault: this.minimaxAdvisorDefault,
        runtimePrefs: this.runtimePrefs,
        updatedAt: Date.now(),
      }, null, 2), 'utf8')
      renameSync(tmp, this.filePath)
    } catch { /* ignore disk write errors */ }
  }

  getRuntimePref(runtime) {
    return this.runtimePrefs[runtime] ?? null
  }

  setRuntimePref({ runtime, enabled, command }) {
    if (!AGENT_PERMISSION_CATALOG[runtime]) {
      throw new Error(`Unsupported CLI runtime: ${String(runtime)}`)
    }
    const prev = this.runtimePrefs[runtime] ? { ...this.runtimePrefs[runtime] } : {}
    if (typeof enabled === 'boolean') {
      prev.enabled = enabled
    } else if (enabled === null) {
      delete prev.enabled
    }
    if (typeof command === 'string') {
      const trimmed = command.trim()
      if (trimmed) prev.command = trimmed
      else delete prev.command
    } else if (command === null) {
      delete prev.command
    }
    if (Object.keys(prev).length === 0) delete this.runtimePrefs[runtime]
    else this.runtimePrefs[runtime] = prev
    this._save()
    return this.snapshot()
  }

  setModelOption({ sessionId, runtime, model, value, effort }) {
    const validId = s => typeof s === 'string' && s.length > 0 && s.length <= 256 && !/[\x00-\x1f]/.test(s)
    if (!validId(sessionId) || !validId(model) || !['codex', 'agy'].includes(runtime)) {
      throw new Error('需要指定会话和模型')
    }
    const entry = { ...(this.sessionModelOptions.get(sessionId) ?? {}) }
    if (value === '') {
      delete entry[runtime]
    } else if (runtime === 'codex' && ['default', 'fast'].includes(value)) {
      entry.codex = { model, speed: value }
    } else if (runtime === 'agy' && validId(value) && value !== 'default' && !/orchestrat/i.test(value)
      && (!effort || validId(effort))) {
      entry.agy = { model, executor: value, ...(effort ? { effort } : {}) }
    } else {
      throw new Error('无效的速度或执行者模型')
    }
    this.sessionModelOptions.delete(sessionId)
    if (Object.keys(entry).length) this.sessionModelOptions.set(sessionId, entry)
    if (this.sessionModelOptions.size > 300) this.sessionModelOptions.delete(this.sessionModelOptions.keys().next().value)
  }

  getModelOption(sessionId, runtime, model) {
    const option = this.sessionModelOptions.get(String(sessionId))?.[runtime]
    return option?.model === model ? option : undefined
  }

  getEffectiveMinimaxAdvisor(sessionId) {
    if (sessionId && this.sessionMinimaxAdvisor.has(String(sessionId))) {
      return this.sessionMinimaxAdvisor.get(String(sessionId))
    }
    return this.minimaxAdvisorDefault || 'follow-local'
  }

  setMinimaxAdvisor({ advisor, scope = 'default', sessionId }) {
    const clean = typeof advisor === 'string' && advisor.trim() ? advisor.trim() : 'follow-local'
    if (scope === 'session' && sessionId) {
      this.sessionMinimaxAdvisor.set(String(sessionId), clean)
      if (this.sessionMinimaxAdvisor.size > 300) {
        const oldest = this.sessionMinimaxAdvisor.keys().next().value
        if (oldest) this.sessionMinimaxAdvisor.delete(oldest)
      }
    } else {
      this.minimaxAdvisorDefault = clean
      if (sessionId) this.sessionMinimaxAdvisor.delete(String(sessionId))
      this._save()
    }
    return this.snapshot()
  }

  /**
   * Read the effective override for `(sessionId, runtime)`:
   * session-level override takes precedence over global default.
   */
  getEffective(sessionId, runtime) {
    if (sessionId) {
      const sessMap = this.sessionOverrides.get(String(sessionId))
      if (sessMap && Object.hasOwn(sessMap, runtime)) {
        return sessMap[runtime]
      }
    }
    return this.defaults[runtime] ?? { mode: 'follow-dsh' }
  }

  /**
   * Update either a session-scoped or global default permission override for `runtime`.
   */
  set({ runtime, mode, scope = 'default', sessionId, sandbox, approvalPolicy }) {
    if (!AGENT_PERMISSION_CATALOG[runtime]) {
      throw new Error(`Unsupported CLI runtime for permission setting: ${String(runtime)}`)
    }
    const norm = normalizeOverride(runtime, { mode, sandbox, approvalPolicy })
    if (!norm) {
      throw new Error(`Invalid permission mode "${String(mode)}" for ${runtime}`)
    }

    if (scope === 'session' && sessionId) {
      const key = String(sessionId)
      const prev = this.sessionOverrides.get(key) ?? {}
      const next = { ...prev, [runtime]: norm }
      this.sessionOverrides.set(key, next)
      // Cap retained session override map
      if (this.sessionOverrides.size > 300) {
        const oldest = this.sessionOverrides.keys().next().value
        if (oldest) this.sessionOverrides.delete(oldest)
      }
    } else {
      if (norm.mode === 'follow-dsh') {
        delete this.defaults[runtime]
      } else {
        this.defaults[runtime] = norm
      }
      // Also clear conflicting session override on the active session when user sets global default
      if (sessionId) {
        const key = String(sessionId)
        const prev = this.sessionOverrides.get(key)
        if (prev && Object.hasOwn(prev, runtime)) {
          const copy = { ...prev }
          delete copy[runtime]
          if (Object.keys(copy).length === 0) this.sessionOverrides.delete(key)
          else this.sessionOverrides.set(key, copy)
        }
      }
      this._save()
    }

    return this.snapshot()
  }

  snapshot() {
    const sessions = {}
    for (const [sid, map] of this.sessionOverrides.entries()) {
      sessions[sid] = { ...map }
    }
    const advisorSessions = {}
    for (const [sid, val] of this.sessionMinimaxAdvisor.entries()) {
      advisorSessions[sid] = val
    }
    return {
      defaults: { ...this.defaults },
      sessions,
      minimaxAdvisor: {
        default: this.minimaxAdvisorDefault || 'follow-local',
        sessions: advisorSessions,
      },
      modelOptions: Object.fromEntries(this.sessionModelOptions),
      runtimePrefs: { ...this.runtimePrefs },
      catalog: AGENT_PERMISSION_CATALOG,
      updatedAt: Date.now(),
    }
  }
}
