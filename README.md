# dsh-agents-hub

**DSH Agents Hub** 是 [DeepSeek Harness (DSH)](https://www.npmjs.com/package/@deepseek-ai/dsh) 的独立多 Agent 聚合与编排插件。

它可以将你本机已安装的 **10 款主流本地 CLI Agent** 无缝接入 DSH 原生界面与编排底座，让你在一个轻量的界面里按需接入、一键切换不同厂商的 Agent 与模型、实时查看订阅额度与积分消耗，并支持跨 Agent 子代理编排与 DSH MCP / 插件工具双向共享。

> 支持 **Windows**、**macOS** 与 **Linux**（Windows 已完整实测；macOS / Linux 已适配进程组管理、常见用户目录与桌面 App 内置路径探测，并支持在设置页手填任意 CLI 路径）。

---

## 支持的 CLI Agent

| Agent | 默认命令 | 驱动协议 | 模型发现 | 额度 / 计费展示 |
| :--- | :--- | :--- | :--- | :--- |
| **Codex** | `codex` | `codex app-server` | 实时 RPC + 本地缓存 | 订阅档次 + 5h / 7d 进度条 |
| **Kimi CLI** | `kimi` | `kimi acp` | `provider list` + `config.toml` 自定义模型 | 订阅额度窗口 |
| **Pi** | `pi` | `pi --mode json` | `pi --list-models` | 多供应商 BYOK |
| **Antigravity** | `agy` | `agy acp` | `agy models` | 5h / 7d 订阅额度窗口 |
| **WorkBuddy / CodeBuddy** | `codebuddy` | `codebuddy --acp` | ACP 实时模型 + 思考深度 | 积分倍率 + 实时实扣积分 |
| **MiniMax Code** | `mcode` | `mcode acp` | ACP 实时模型 + 顾问模型（Advisor） | 套餐档次 + 实时剩余积分 + 5h / 7d |
| **Qoder** | `qoderclicn` | `stream-json` | 5 档路由 + 自定义 UUID 模型 | 登录状态 + 每轮实扣积分 |
| **ZCode** | `zcode` | `zcode app-server` | 实时 `session/create` + 自定义供应源 | Coding Plan / 自定义源 |
| **Claude Code** | `claude` | `stream-json` | Sonnet / Opus / Haiku | 订阅 / API Key |
| **OpenCode** | `opencode` | `opencode acp` | ACP 实时模型 + 思考深度 | 已认证供应源 + 多模型 |

---

## 核心特性

- **按需接入与自定义路径（设置 → Agent 管理）**：默认仅自动接入本机已检测到的 CLI，不强迫安装全套工具；可在设置页随时热开关任意 Agent（免重启），或为未在 `PATH` 中的 CLI 填写可执行文件路径。
- **Agent-First 统一交互**：顶部一键切换 Agent（配官方品牌图标），底部模型选择器自动聚焦当前 Agent 的实时模型与思考深度（支持 MiniMax 顾问模型切换）。
- **原生权限策略**：输入框左下角权限菜单按当前 Agent 动态切换原生模式（Codex 沙箱×审批矩阵、ACP modes、CLI `--permission-mode` 等），支持单会话覆盖与全局默认。
- **DSH 原生活动子代理编排**：内置 `dsh-hub` 本地 HTTP MCP 服务，提供 `hub_list_agents`、`hub_delegate`（同步 / 异步并行 / Git Worktree 隔离）、`hub_wait`、`hub_message`、`hub_team_tasks`，委派出的子任务直接以 DSH 活动子会话展示。
- **MCP 与 DSH 插件工具双向共享**：所有接入的外部 CLI Agent 均可通过 `dsh_list_tools` / `dsh_call_tool` 调用 DSH MCP Manager 及其他已安装 DSH 插件的工具。
- **实时额度、实扣积分与 API 等效费用**：会话底栏展示当前会话 Token、缓存命中率、API 等效美元与实扣积分；设置页汇总今日与累计明细。
- **多轮持久续聊与交付产物**：跨轮次绑定外部会话 ID，跨 Agent 切换自动注入上下文交接，完成文件产出后自动呈递 DSH 交付产物卡片。

---

## 安装方式

### 方式一：直接从 GitHub 一键安装（推荐）

`dsh plugin` 底层通过 pnpm 安装依赖，可直接拉取 GitHub 仓库（无需手动 clone）：

```bash
dsh plugin --profile <your-profile> add github:tofu-zyc/dsh-agents-hub
```

> 例如常见 profile 名称为 `desktop`（桌面端）或 `web`（网页端）。安装完成后重启 DSH，打开 **设置 → Agent 管理** 即可看到本机自动检测到的 CLI Agent，按需启用或配置自定义命令路径即可开始使用。

更新到最新提交：

```bash
dsh plugin --profile <your-profile> add github:tofu-zyc/dsh-agents-hub
```

卸载插件：

```bash
dsh plugin --profile <your-profile> remove dsh-agents-hub
```

### 方式二：克隆源码本地链接安装（适合开发调试）

macOS / Linux：

```bash
git clone https://github.com/tofu-zyc/dsh-agents-hub.git
cd dsh-agents-hub
dsh plugin --profile <your-profile> add "link:$(pwd)"
```

Windows PowerShell：

```powershell
git clone https://github.com/tofu-zyc/dsh-agents-hub.git
dsh plugin --profile <your-profile> add "link:$((Resolve-Path .\dsh-agents-hub).Path)"
```

---

## 可选静态配置（`cordis.patch.yml`）

绝大多数配置（开关 Agent、自定义 CLI 路径、原生权限、MiniMax 顾问模型）都可以直接在网页端 **设置 → Agent 管理** 中可视化修改并即时生效，无需手改 YAML。

如需在 profile 的 `cordis.patch.yml` 中做静态覆写，可参考：

```yaml
- id: dsh-agents-hub
  config:
    bridgeDshTools: true     # 是否向外部 CLI 共享 DSH MCP / 插件工具
    registerPresets: false   # 是否同时注册传统 Agent Presets
    codex:
      enabled: true
      command: codex
    opencode:
      enabled: true
      command: opencode
```

---

## 开发与测试

```bash
# 运行全部单元测试
npm test
```

要求 Node.js >= 20 与 DeepSeek Harness `>=0.2.0-rc.2 <0.5.0-0`。

---

## 开源协议

[MIT License](./LICENSE) © 2026 [tofu-zyc](https://github.com/tofu-zyc)
