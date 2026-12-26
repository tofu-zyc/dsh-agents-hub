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
| **Pi** | `pi` | `pi --mode rpc` | `pi --list-models` | 多供应商 BYOK |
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
- **实时「插话」（Mid-Turn Steering）**：支持在 Agent 执行途中直接发送消息插话（以及通过 `hub_message` 向运行中的子智能体实时插话）；Codex 与 Pi 走原生热插话通道（`turn/steer` / `pi --mode rpc`），ACP / ZCode / Claude / Qoder 走同会话热中断续发。
- **DSH 原生活动子代理编排**：内置 `dsh-hub` 本地 HTTP MCP 服务，提供 `hub_list_agents`、`hub_delegate`（同步 / 异步并行 / Git Worktree 隔离）、`hub_wait`、`hub_message`、`hub_team_tasks`，委派出的子任务直接以 DSH 活动子会话展示。
- **内置 AI 浏览器（Chromium CDP + 60 FPS 虚拟鼠标动效）**：零额外下载，直接复用本机 Chrome / Edge / Chromium（后台 `--headless=new` 运行，兼容无桌面 Linux / Docker 与远程手机端，不抢占桌面鼠标）；内置三档代理策略（自动跟随环境变量、Windows 系统代理或 Linux GNOME / KDE 手动代理 / 手动指定 / 强制直连，并自动绕过 `localhost`、`127.0.0.1` 与 Tailscale `100.64.0.0/10`）；通过 `dsh__*` 工具桥自动共享给 DSH 原生与全部 10 个 CLI Agent（`browser_open` / `browser_snapshot` / `browser_click` / `browser_type` / `browser_press` / `browser_scroll` / `browser_screenshot` / `browser_tabs` / `browser_inspect` / `browser_wait_for_human`）。右侧栏 **「AI 浏览器」** 实时投屏并叠加 60 FPS 弧线光标、目标聚焦框、点击波纹、滚动提示与扫描光束，遇到登录/验证码可直接点触接管并「已完成，继续」。
- **DSH 插件工具与 MCP 双向共享**：所有接入的外部 CLI Agent 可直接调用 DSH 内置/第三方插件工具与 MCP Manager 工具（直接暴露为 `dsh__*` 并支持 `dsh_list_tools` / `dsh_call_tool`，经 DSH `ToolExecutionPipeline` 执行）。
- **移动端与窄屏适配**：窄屏（`<= 640px`）下 Agent/模型/权限/额度/计费弹层自动切换为底部抽屉，Hero 区升级为统一上下文卡片，活动会话底栏为单行横向胶囊条。
- **实时额度、实扣积分与 API 等效费用**：会话底栏展示当前会话 Token、缓存命中率、API 等效美元与实扣积分；设置页汇总今日与累计明细。
- **多轮持久续聊与交付产物**：跨轮次绑定外部会话 ID，跨 Agent 切换自动注入上下文交接，完成文件产出后自动呈递 DSH 交付产物卡片。

---

## 并发使用说明（0.3.2）

- 同名子任务按父会话区分。用 `hub_wait` 等待指定任务时，`mode: "any"` 会立即返回已有的完成结果。运行中需要补充指令时请用 `hub_message`。
- 每个会话的浏览器工具只操作自己的标签页。侧栏供用户查看和切换所有标签页。各会话仍共用浏览器的 Cookie 和网站登录状态。等待人工接管时，其他任务需等接管结束后重试。
- 更改浏览器路径、代理或登录态持久化设置会关闭当前浏览器，下次使用时按新配置启动。关闭持久化会保留原先保存的登录数据。
- 工作树摘要以创建时的提交为基准，包含子任务已提交和未提交的改动。未跟踪的文件单独列在 `changedFiles` 中。

## 安装方式

### 方式一：在 DSH 桌面端 / Web 界面中直接安装（推荐）

无需命令行，直接在 DSH 界面内粘贴 GitHub 地址即可完成安装：

1. 打开 DeepSeek Harness，在左侧栏点击 **插件**（或进入 **设置 → 插件管理**）。
2. 点击右上角 **添加插件**（或在下拉箭头中选择 **安装第三方插件**）。
3. 在包名输入框中粘贴下面任意一种地址，点击 **安装**：
   - `github:tofu-zyc/dsh-agents-hub`
   - 或完整仓库链接：`https://github.com/tofu-zyc/dsh-agents-hub.git`
4. 等待安装完成后，点击 **立即启用**（如提示需要重启，重启一次 DSH 即可生效）。
5. 进入 **设置 → Agent 管理**，即可看到本机已自动检测到的 CLI Agent，按需开启、停用或配置自定义命令路径。

> **本地离线安装**：如果网络无法直连 GitHub，也可以先 `git clone` 或下载源码解压到本地，在 **添加插件** 输入框中直接填入**本地绝对路径**（例如 `D:\plugins\dsh-agents-hub` 或 `/Users/you/plugins/dsh-agents-hub`）安装。
>
> **升级 / 卸载**：在插件详情页卸载后重新安装即可获取最新提交；或直接点击开关停用 / 卸载。

### 方式二：通过 DSH CLI 安装

`dsh plugin` 底层通过 pnpm 管理 profile 插件，可直接拉取 GitHub 仓库：

```bash
dsh plugin --profile <your-profile> add github:tofu-zyc/dsh-agents-hub
```

> 常见 profile 名称为 `desktop`（桌面端）或 `web`（网页端）。

更新与卸载：

```bash
# 更新到最新提交
dsh plugin --profile <your-profile> add github:tofu-zyc/dsh-agents-hub

# 卸载插件
dsh plugin --profile <your-profile> remove dsh-agents-hub
```

### 方式三：克隆源码本地链接安装（适合开发调试）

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

要求 Node.js >= 22（内置 AI 浏览器使用 Node 原生 `WebSocket` 与 `fetch`）与 DeepSeek Harness `>=0.2.0-rc.2 <0.5.0-0`。

---

## 开源协议

[MIT License](./LICENSE) © 2026 [tofu-zyc](https://github.com/tofu-zyc)
