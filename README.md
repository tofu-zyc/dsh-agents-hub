<div align="center">

<img src="./icon.svg" width="72" height="72" alt="">

# DSH Agents Hub

在 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 里切换 11 款本地 CLI 助手，分派任务，跟进结果。

[![npm](https://img.shields.io/npm/v/dsh-agents-hub?label=npm&color=2563eb)](https://www.npmjs.com/package/dsh-agents-hub)
[![DSH](https://img.shields.io/badge/DSH-RC%20%7C%20Alpha-15803d)](#版本与兼容性)
[![MIT](https://img.shields.io/badge/license-MIT-475569)](./LICENSE)

[快速安装](#快速安装) · [支持的助手](#支持的助手) · [会话操作](#会话操作) · [版本提醒](#版本提醒) · [AI 浏览器](#ai-浏览器) · [反馈](https://github.com/tofu-zyc/dsh-agents-hub/issues)

</div>

## 快速安装

在 DSH 的 **插件 → 添加插件** 中输入 `dsh-agents-hub`，安装后启用。需要指定版本时，在包名后附加 `@版本号`。也可以在终端把 `<your-profile>` 换成目标 profile 后安装 npm 最新公开版。

```sh
dsh plugin --profile <your-profile> add dsh-agents-hub
```

1. **选择助手**　在设置页查看已识别的 CLI、版本和路径。只启用你需要的助手。使用 CLI 原生模型时按其要求登录。
2. **开始会话**　在顶部选择助手，在输入框下方选择模型、思考深度和权限。点击额度数字可查看剩余量与重置时间。
3. **分派任务**　可以让一个助手检查实现，另一个补测试。需要并行改代码时，选择独立 Git 工作树，然后在主会话查看进度、收集改动。

## 版本与兼容性

| Agents Hub 插件 | 主要变化 | 设置入口 |
| --- | --- | --- |
| `0.9.1` | 修复 AgY 选模失败后的误投，调整 Claude Code 输出上限，减少切换会话时的菜单渲染 | 输入框下方 → 模型 |
| [`0.9.0`](https://www.npmjs.com/package/dsh-agents-hub/v/0.9.0) | Codex、Claude Code、Pi、OpenCode 可以选用 DSH 已配置的模型 | 输入框下方 → 模型 → DSH 模型 |
| [`0.8.0`](https://www.npmjs.com/package/dsh-agents-hub/v/0.8.0) | 对话回退、插话排队、图片传递修复、CLI 版本提醒 | 插件 → dsh-agents-hub → 设置 |
| `0.7.1` | 旧版，保留原设置入口 | 设置 → Agent 管理 |

**Hub 0.9.1 的 DSH 宿主实测版本**为 RC `0.4.0-rc.2` 和 Alpha `0.4.1-alpha.2`。插件以其中较早的 RC 作为支持下限，允许同一 0.4 系列的后续版本加载。其他版本尚未逐一验证。

旧版 Hub 0.7.1 的 npm 清单将 DSH 下限写得过低。Hub 依赖 `@deepseek-ai/dsh-session-store`，DSH `0.2.0-rc.2` 缺少该包。建议使用上面实测过的宿主版本。

| 使用条件 | 说明 |
| --- | --- |
| Node.js | 使用独立 DSH CLI 时，以上两个宿主版本均要求 `^24.22.3 \|\| >=26.13.1`。桌面版使用自带运行时 |
| 系统 | Windows 已实测。macOS 和 Linux 可配置 CLI 路径，部分安装渠道仅在特定系统提供 |
| 账号 | 默认沿用各个 CLI 的登录和订阅。选用 DSH 模型时，模型请求按所选供应商计费，工具和权限仍由 CLI 管理 |

## 支持的助手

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
| **豆包** | `doubao` | `doubao acp serve` | 账号模型与思考强度 | 登录状态 |
| **OpenCode** | `opencode` | `opencode acp` | ACP 实时模型 + 思考深度 | 已认证供应源 + 多模型 |

---

## 会话操作

| 我想做什么 | 操作与结果 |
| --- | --- |
| 补充要求 | 直接发送插话。Codex 和 Pi 优先实时接收，其他助手等当前回复结束后续答。连续补充会按顺序送达 |
| 立即停止 | 点击 **停止**。普通插话不会取消工具或关闭审批，紧急制止操作时请直接停止 |
| 换个问法 | 在已发送的用户消息旁点击 **回退到这里**，确认后在新会话中编辑草稿。第一条消息会回到空白对话 |
| 看图排查 | 直接发图或附图提问。Codex、Pi 和 Claude Code 可接收原生图片，ACP 按实际声明的图片能力传递。其余助手收到本机附件路径 |
| 交接任务 | 在同一会话切换助手，Hub 会提取近期对话和交付路径，供新助手接续 |
| 并行协作 | 在主会话调用 `hub_delegate` 分派任务，使用 `hub_message` 补充说明、`hub_wait` 收集结果，或通过 `hub_team_tasks` 管理任务 |

**回退的范围**　回退保留原会话和工作区文件。新分支只继承选中消息之前的历史，并建立新的 CLI 线程。Hub 会向新线程提供有长度限制的近期文字摘要。原消息的附件需要重新添加。进行中的任务请先完成或停止。

**图片的范围**　模型本身仍需支持视觉输入。对于只支持路径的 CLI，能否读取文件取决于工具和访问权限。请只发送可以交给所选助手处理的图片。

### 权限与工具

- 在输入框的权限菜单为当前会话单独选择模式，或在插件设置里修改默认值。各 CLI 可用的选项取决于其原生协议。
- 外部助手可通过 Hub 使用 DSH 插件工具和已配置的 MCP 服务。使用 `dsh_list_tools` 查询，使用 `dsh_call_tool` 调用。可通过 `bridgeDshTools` 关闭共享。
- 额度卡片展示各助手支持的订阅窗口或积分。费用按公开 API 参考价估算，实际扣费请以供应商账单为准。

## 版本提醒

Hub 启动后检查已识别的 CLI，页面可见时每六小时复查一次。发现新版本后，当前助手的额度按钮会出现小圆点，点开可看版本号。也可以在 **插件 → dsh-agents-hub → 设置 → CLI 安装与管理** 中点击 **检查更新**。

| 安装来源 | 版本信息 |
| --- | --- |
| npm | 核对实际安装包的 `latest`，区分新旧包名 |
| Homebrew | 查询官方 Formula 或 Cask。第三方 tap 请到原渠道核对 |
| 独立安装 | Antigravity 与 Qoder CN 读取厂商清单，部分其他 CLI 参考对应 npm 发行版，实际更新仍走原渠道 |
| 自定义路径或来源不明 | 保留手动管理。无法确认版本时不提示升级 |

检查只读取公开版本信息，不发送本地路径或登录凭据。网络失败时单独提示。安装、更新、卸载均需确认。

<details>
<summary><strong>各平台安装来源、路径与更新命令</strong></summary>

在 **插件 → dsh-agents-hub → 设置** 查看生效路径、安装来源和版本。操作在运行 DSH 的主机上执行。每行的开关只控制接入，安装、更新和卸载都需要单独确认。请先结束对应 CLI 的任务，再核对命令和目标路径。操作完成后列表会自动刷新。

在装有 Homebrew 的 Mac 上，尚未安装的 CLI 如果有多个可选来源，会显示安装来源下拉框，默认选中 Homebrew。已安装的 CLI 沿用当前生效的来源。例如，从 Homebrew 安装的 Codex 会显示 `brew upgrade --cask codex`，独立版 Antigravity 会显示 `agy update`。如果同一命令有多个副本，可以通过「配置路径」指定目标，再检查来源。

| Agent | macOS Homebrew 安装项 | 其他新安装来源 |
| --- | --- | --- |
| [Codex](https://developers.openai.com/codex/cli/) | [Cask · codex](https://formulae.brew.sh/cask/codex) | `@openai/codex` |
| [Kimi](https://www.kimi.com/code/docs/kimi-code-cli/guides/getting-started.html) | [Formula · kimi-code](https://formulae.brew.sh/formula/kimi-code) | `@moonshot-ai/kimi-code` |
| [Pi](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md) | [Formula · pi-coding-agent](https://formulae.brew.sh/formula/pi-coding-agent) | `@earendil-works/pi-coding-agent` |
| [Antigravity](https://antigravity.google/docs/cli/reference/) | [Cask · antigravity-cli](https://formulae.brew.sh/cask/antigravity-cli) | Google 官方独立版 |
| [WorkBuddy / CodeBuddy](https://www.codebuddy.cn/docs/cli/installation) | Formula · `tencent-codebuddy/tap/codebuddy-code` | `@tencent-ai/codebuddy-code` |
| [MiniMax Code](https://github.com/MiniMax-AI/minimax-code) | — | `@minimax-ai/code` |
| [Qoder CN](https://docs.qoder.cn/cli/installation) | — | 官方独立版 |
| [ZCode](https://github.com/kingsword09/zcode-cli) | — | **第三方** `zcode-app-cli` |
| [Claude Code](https://code.claude.com/docs/en/setup) | [Cask · claude-code](https://formulae.brew.sh/cask/claude-code) | `@anthropic-ai/claude-code` |
| [OpenCode](https://opencode.ai/docs/) | [Formula · opencode](https://formulae.brew.sh/formula/opencode) | `@opencode/cli` |
| [豆包](https://www.npmjs.com/package/@bytedance/doubao-cli) | [Cask · doubao-cli](https://formulae.brew.sh/cask/doubao-cli) | `@bytedance/doubao-cli` |

- **Homebrew** 识别时核对实际命令指向、安装记录和 tap，支持 Apple Silicon 的 `/opt/homebrew` 和 Intel 的 `/usr/local`。更新、卸载分别调用对应的 `brew upgrade` 和 `brew uninstall`，保留 Formula 或 Cask 类型。已有的 `claude-code@latest`、旧版 `kimi-cli` 和支持的 OpenCode tap 保留原包名。
- **npm** 在检测到的全局目录中安装和卸载。macOS 的 npm 版更新也固定使用原包和前缀。桌面或 SSH 启动时，Hub 会为子进程补充常用的 Node.js 和 CLI 路径，保留原有 PATH 顺序，无需修改 shell 启动脚本。
- **独立版** 按标准安装目录识别，使用各 CLI 自带的更新命令。支持检测 Codex、Kimi、Pi、Antigravity、CodeBuddy、MiniMax Code、Qoder、Claude Code 和 OpenCode 的常见独立安装。卸载保留账号、配置和会话，部分 CLI 只移除主命令，保留版本缓存、其他组件和 PATH 项。
- **其他来源** 包括应用内置 CLI、pnpm、Bun、uv、pipx 等。无法核实管理目标时只显示来源提示，仍可接入。请用原来的安装方式维护，再点击「扫描并刷新」。
- Qoder 优先使用独立中国版，也可指定国际版 `qodercli`，不调用桌面应用的私有 worker。Antigravity 和 Qoder CN 的独立版从厂商发布清单下载并校验，压缩包使用系统 tar 提取指定程序。
- 首次使用豆包请在同一主机的终端执行 `doubao login`，然后重新扫描。Hub 使用 `doubao acp serve`，通过本地 stdio 转接共享 MCP 工具。账号可用模型及推理强度来自 `doubao model list --json`。额度卡仅显示登录状态。
- 更新使用非交互方式。若厂商要求退出正在运行的实例或在终端确认，请先处理提示后重新扫描。管理入口仅接受预设目标，不允许从页面传入任意命令。

</details>

## 模型与文件交付

新建会话时，右上角额度、Agent 菜单和权限菜单共用当前会话的模型目录。即使还没有发送第一条消息，默认模型也能决定显示哪个 Agent 的额度。

### 让 CLI 使用 DSH 里的模型

1. 在 DSH 的模型设置中添加供应商和模型，确认该模型能对话，并支持工具调用。
2. 在会话顶部选择 **Codex**、**Claude Code**、**Pi** 或 **OpenCode**。打开输入框下方的模型菜单，点击 **DSH 模型**，按供应商筛选或搜索，再点具体模型。切换标签、筛选和搜索都不会发起模型请求。
3. 选择后，输入框旁显示 `DSH · 供应商`，思考强度和上下文窗口取自该模型。在这四个助手之间切换时，Hub 会尝试保留当前 DSH 模型。若已不可用，请重新选择。要沿用 CLI 自己的账号，请切回 **CLI 原生** 并点选模型。

例如，在 Codex 下选择 `lab` 的 `deepseek-v4.1-flash` 后，模型由实验室提供，文件编辑、命令审批和会话管理仍在 Codex 内完成。CLI 原生线程与各 DSH 供应商、模型组合分别保存。切换后会沿用 Hub 的近期对话摘要交接，可能将近期消息和文件路径发给新供应商。处理敏感项目时请先确认供应商可信，或新开会话。

| 助手 | 本轮启动方式 | 发送给 Hub 的协议 |
| --- | --- | --- |
| Codex | app-server 进程专用的 provider 参数 | OpenAI Responses |
| Claude Code | 子进程的 Anthropic 网关环境变量 | Anthropic Messages |
| Pi | Hub 扩展临时注册 provider | OpenAI Chat Completions |
| OpenCode | 进程内联配置，ACP 核对所选模型 | OpenAI Chat Completions |

Hub 为每轮对话在 `127.0.0.1` 开一个随机端口，独立临时令牌只对应本轮选定的模型。请求通过宿主 `ctx.llm.stream()` 送到已配置的适配器。结束或取消时关闭端口。无需额外部署网关，也不改写 CLI 的全局配置或登录文件。Claude Code 在此模式下使用空的 `--setting-sources`，常规用户、项目和本地设置中的钩子与偏好也不会加载。原生模式不受影响。

**兼容范围**　实测 CLI 为 Codex 0.180.0、Claude Code 2.1.301、Pi 1.11.0、OpenCode 2.6.7。旧版 OpenCode 的供应商配置格式可能不同。其他 7 个助手仍使用原生模型。网关支持文本流、普通函数工具、工具结果回传和用量统计。图片要求所选模型支持视觉且 CLI 提供内嵌图片。供应商托管的网页搜索、图片生成和服务端会话状态不在转换范围内。模型能力不足或供应商报错时不会改用 CLI 订阅。请在模型菜单中手动切换。

**Claude Code 输出限制**　使用 DSH 模型时，Hub 会取宿主进程环境变量 `CLAUDE_CODE_MAX_OUTPUT_TOKENS`、模型声明的单次输出上限中较小的有效正整数，最高 128,000。两者都没有有效设置时沿用 CLI 默认值。模型服务仍可能提前截断回复。遇到上限提示时，可请助手分段继续，或检查这两处配置。Hub 不会修改全局环境变量。

**任务委派**　从 `hub_list_agents` 返回的目标助手列表中复制完整模型 ID。比如 `hub_delegate` 的 `agent` 为 `codex`、`model` 为 `dsh:lab/deepseek-v4.1-flash` 时，子会话沿用 Codex 和实验室模型。省略 `model` 仍走目标 CLI 的默认模型。模型名里的斜杠会编码成 `%2F`。

### 输入框的模型菜单

- **Codex**　选中明确支持 Fast 的模型，在「响应速度」里选择「跟随 Codex」「标准」或「Fast · 更高用量」。速度和思考深度独立。Hub 使用 app-server 的 `turn/start.serviceTierForTurn`，要求 CLI 支持该字段。切回「跟随 Codex」后由 CLI 决定速度。
- **AgY**　先选一个具体的普通模型作为规划者，再用「Hub 执行者」选择第二个模型和执行深度。默认关闭。两个阶段共用一个 ACP 会话，先用 Plan 模式规划，正常结束后按原权限切换执行者。相同模型和深度只运行一次。只读或 Plan 模式下不会进入执行阶段。两阶段会多发起一轮模型请求。
- **AgY 原生 Orchestrator**　只有 CLI 列出该模型且 ACP 开放执行者配置时，才能直接指定「原生执行者」。如果 ACP 缺少所需选项，Hub 会说明原因。可以选普通模型作为规划者，使用上面的两阶段方式。
- **AgY 选模失败**　明确选定模型后，若 ACP 拒绝选择或返回其他模型，Hub 会停止发送。遇到 `MODEL_PLACEHOLDER_…` 时，仅在发送前或首条请求被明确拒绝创建执行器、且没有输出、工具活动或插话时，Hub 才会重新启动一次 ACP 并恢复原会话。已开始执行的任务不会自动重发。若仍失败，请先核对已执行的操作，再重试或重新选模。

速度和执行者设置只作用于当前会话中对应的主模型，存放在宿主内存中。重启宿主后需要重新选择。插件不会改写 CLI 的全局配置。

### 交付文件和工具

推荐用 `[报告](./output/report%201.pdf)` 引用真实文件。Hub 会把能核实的工作区内 `file:///` 链接和 `sandbox:/mnt/data/` 映射为相对链接。后者要求工作区内存在相同相对路径的文件。纯文字提到的文件需要在本轮更新才会进入交付卡。工作区外、指向外部的目录链接、失败的写入和不存在的文件都不会单凭一次工具调用生成卡片。

常用命令、文件读写、检索、网页和问答会使用 DSH 对应的工具行。展开可查看详情。无法识别的工具保留原始展示。

Hub 的 `ask_user_question` 直接等待 DSH 用户提问服务。Codex 优先使用 `request_user_input`，其 `dsh_hub` MCP 调用上限为 1 小时。Hub 每 15 秒为等待中的 HTTP 工具请求发送一次保活。取消调用、断开连接或结束会话轮次会通知等待中的提问。各 CLI、插件工具和 `hub_wait` 的独立超时仍然有效。

## 并发使用说明

- 同名子任务按父会话区分。用 `hub_wait` 等待指定任务时，`mode: "any"` 会立即返回已有的完成结果。运行中需要补充指令时请用 `hub_message`。
- 每个会话的浏览器工具只操作自己的标签页（含该会话打开的弹出页/iframe 目标）；侧栏供用户查看和切换所有标签页。等待人工接管时，Host 先停止接收新的 AI 操作并等待已在执行的操作结束，用户接管结束后重新获取页面状态、使旧 ref 全部失效；敏感接管不把页面快照返回给模型。
- 当前版本仍是单个持久化 Profile：多个会话/Agent 共享同一个 Profile 中的 Cookie 与网站登录状态，但标签页所有权、元素引用与下载归属按会话隔离。多身份/多 Profile 管理仅预留配置结构，尚未实现。
- 更改浏览器路径、代理或持久化开关会正常关闭当前浏览器，下次使用时按新配置启动。关闭持久化会改用临时 Profile（退出即删除），但不会删除原持久化目录；重新开启后继续使用原登录数据。清除数据必须经过二次确认，属于不可恢复操作。
- 工作树摘要以创建时的提交为基准，包含子任务已提交和未提交的改动。未跟踪的文件单独列在 `changedFiles` 中。

## AI 浏览器

在右侧栏打开浏览器面板，查看助手正在操作的页面。登录、验证码或支付步骤请使用人工接管。浏览器运行在 DSH 主机上，需要 Chrome、Edge 或 Chromium。默认使用独立的浏览器数据目录，同一 Hub 的多个会话可能共享网站登录状态。

### 常驻与恢复

1. 启用 Agents Hub，保留现有 `$DSH_HOME/ai-browser-profile`。无需执行 `playwright install`。
2. 打开 **插件 → dsh-agents-hub → 设置 → 内置 AI 浏览器**，保持“持久化登录态”开启，确认数据目录为原目录。
3. 将“空闲自动回收策略”设为 **永不回收（常驻）**；状态徽标显示“常驻运行”后，关闭网页/侧栏或断开远程客户端不会停止服务器上的 Chromium。
4. 按需开启“随 DSH 启动浏览器”“异常退出后自动重启”“重启后恢复上次打开的标签页”。
5. 推荐将权限模式设为“日常使用模式”，敏感登录在侧栏点触接管后继续；长任务使用 `browser_task acquire` 并在结束/取消后 `release`，下载/等待本身也受保护。
6. 用户主动点击停止/休息按钮后不会自动重启；下一次浏览器工具调用或手动“启动预热”会重新启动。只有 DSH 重启后的自动启动依赖“随 DSH 启动浏览器”。

<details>
<summary><strong>展开浏览器参考手册 · 权限、标签页、工具、配置与限制</strong></summary>

### 架构与部署

```
AiBrowserManager
├── BrowserLifecycle      进程状态机、Profile 独占锁、指数退避、优雅退出与进程树清理
├── BrowserProfile        Chromium --user-data-dir、持久/临时 Profile、站点数据清除
├── Playwright 操作层     connectOverCDP 到同一 Chromium；定位、等待、点击、输入、表单、iframe、上传下载、对话框
├── CDP 底层控制层        进程连接、screencast 投屏、虚拟鼠标事件、截图、Console/Network、下载进度
├── 页面感知与快照层      DOM/ARIA、标签关联、状态、对话框、提示、表格、iframe、开放 Shadow DOM
├── 人工接管层            暂停 AI、取出队列/在途操作、取消/继续/停止、结束刷新与旧 ref 失效
└── 持久化与隐私         原子标签页状态、URL/错误/日志脱敏、敏感字段识别、任务租约
```

- **Node.js `>=22`**；依赖 `playwright-core`（运行时连接现有 Chromium，不下载浏览器）。无需 Docker、Xvfb、VNC、虚拟机、独立远程桌面或云浏览器服务。
- **Playwright 按需加载**　启动内置 AI 浏览器时才加载 `playwright-core`。如果依赖加载失败，浏览器会报告错误并在下次启动时重试，Hub 的其他功能仍可使用。
- 自动探测 Windows / macOS / Linux 的 Chrome、Edge、Chromium；可在设置中填写完整可执行文件路径。Linux 服务器可安装 `chromium` / `chromium-browser` 或 Google Chrome；检测不到中文字体时 UI 会提示安装 `fonts-noto-cjk`（Alpine：`font-noto-cjk`）。
- 继续使用 `--headless=new --remote-debugging-port=0`。调试 WebSocket 由 Chromium 随机绑定本机回环端口，不经 DSH 公网/局域网服务暴露，也没有新增未经认证的远程控制接口。
- 保留危险协议拦截（`file:`、`javascript:`、`data:`、`blob:`、`chrome:` 等）、URL 内嵌凭据拒绝与 DSH 自身管理页面保护；localhost / 127.0.0.1 仍可用于前端开发（DSH 自身端口除外）。
- 代理保留自动（环境变量 → Windows 系统代理 / Linux GNOME、KDE 手动代理）、手动指定、强制直连，并绕过 localhost、127.0.0.1、`[::1]`、`*.local`、`100.64.0.0/10` 与 `NO_PROXY` 项。
- 标题等处的兼容旧称 “Chromium CDP” 仍成立；新增精确操作使用 Playwright，投屏/动画/截图/诊断继续直连 CDP，以避免截图覆盖层、60 FPS 事件流与 Playwright 选择器互相重复创建标签页。

### 生命周期与标签页恢复

- `idleTimeoutMinutes = 0` 表示**永不回收**：不创建空闲回收定时器，关闭 DSH 网页或侧栏、无客户端连接、长时间无操作时 Chromium 仍在服务器运行；这不是通过模拟鼠标或假操作保活。
- 有限空闲回收保留：默认 15 分钟，可选 5 / 15 / 30 分钟、1 / 4 / 12 / 24 小时、永不回收或 1–525600 分钟自定义值。人工接管、在途 AI 操作、未过期任务租约、正在进行的下载与活跃侧栏观看期间不回收。
- 状态机：`stopped`、`starting`、`running`（空闲为 0 时显示“常驻运行”）、`stopping`、`recovering`、`error`，等待人工接管时状态图像为“等待人工接管”。只读状态 RPC 不返回任何 Cookie、密码、输入值、令牌或代理凭据。
- **主动关闭**立即清除自动重启计划，退出事件不会拉起浏览器；**异常退出 / CDP 断开 / 进程仍在但 CDP 不可用**标记为异常，按 `max(1s, 基础延迟 × 2^(尝试-1))`（上限 30 秒）恢复，默认最多 5 次；达到上限停在 `error`。连续稳定运行 60 秒后重置尝试计数，避免无限重启或瞬时成功重置退避。
- 并发启动单飞（同一实例只产生一次启动），Profile 目录旁使用原子独占锁；锁中记录管理进程与 Chromium PID，其他进程不会争用同一 Profile。遗留失效锁可在 PID 均不存在时自动回收。
- **优雅退出**顺序：先持久化标签页状态 → 请求 Chromium `Browser.close` → 等待进程自然退出（`gracefulShutdownMs`，默认 8 秒）→ 不退出则尝试断开 Playwright / SIGTERM → 再等待 → 最后才按进程树强制终止（Windows `taskkill /T /F`；Unix 进程组 SIGKILL）。持久化 Profile 永远不会因停止、空闲回收、切换持久化或升级代码而被删除；仅临时 Profile 在停止后清理。
- 插件卸载、热重载、DSH 退出时移除全部事件监听、关闭 CDP/Playwright、清理定时器、轮询等待者与租约、停止进程树；`dispose()` 可重复调用。

**标签页持久化**保存在 `$DSH_HOME/ai-browser-tabs.json`（与配置文件同目录，可由构造参数覆盖）：

- 保存内容：逻辑标签页 ID、去除敏感查询/片段的 URL、顺序、当前活动标签页、所属会话/Agent、是否固定。使用“临时文件写入 + fsync + 原子 rename”；读到缺失、损坏或旧数组格式时安全降级/迁移，单个标签页恢复失败只记录失败计数，不影响其他标签页。
- 恢复只执行普通 GET 导航，不重放 POST、付款、表单提交或其他副作用请求；已明确关闭的标签页不会恢复；临时 Profile 不保存/不恢复标签页状态；恢复后保留原所有者隔离，登录页/弹窗不分配错会话；最大标签页数与固定页淘汰规则保留。
- 仅恢复**网页地址与标签页环境**，不承诺恢复页面 JavaScript 变量、内存状态、`sessionStorage`、未提交表单草稿、WebSocket 连接或动画状态；Session Cookie 的存活由网站与 Chromium 自身策略决定。恢复一个设置 Cookie 的 URL 可能再次执行该网页自身的脚本，这是网页行为，不是插件重放提交操作。

### 登录状态、隐私与人工接管

- 持久化使用 `--user-data-dir=$DSH_HOME/ai-browser-profile`（可用构造参数覆盖）。Chromium 负责 Cookie、LocalStorage、IndexedDB、Service Worker、缓存、偏好等落盘；正常 `Browser.close` 后等待进程自然退出再清理。升级不会迁移/删除既有 Profile。
- 临时 Profile 使用仅本次启动唯一的临时目录，停止后删除（Windows 会重试等待文件释放）。设置中可查看当前是否持久化、实际数据目录、是否临时、运行状态；可输入站点清除该域名及其子域 Cookies 与 http/https 源存储，或经二次确认清空整个持久化 Profile 与标签页状态文件（不会删除配置或下载文件）。
- 站点清除使用 Chromium `Storage.getCookies / Network.deleteCookies / Storage.clearDataForOrigin`，不读取或返回 Cookie 值；不影响其他域名的数据。插件**不会**通过“Cookie 存在”推断网站已登录，也不伪造登录状态或绕过网站认证；登录是否有效由网站返回决定。
- 密码、验证码、支付卡、令牌等字段通过 `type=password`、`autocomplete`、名称/标签/ARIA 等启发式识别。普通输入动画只显示“输入文本”，敏感输入只显示“输入敏感内容（已隐藏）”；**不会**把输入内容写入动画标签、日志、工具返回值、快照或错误消息。快照保留字段的安全标签（如“密码”），但值始终隐藏；控制台、网络失败 URL、错误与保存的标签页 URL 做模式脱敏。
- 不新增明文密码存储，不读取 Chromium 密码数据库，不把登录凭据作为参数回传。HTML 正文/截图仍可能包含任意用户可见敏感内容——脱敏正则不是内容 DLP；登录、验证码与支付输入请使用人工接管。
- 人工接管：`browser_wait_for_human` 默认 `timeoutSec=0` 不限时（仍响应工具调用取消信号与 DSH 取消），也支持有限超时；等待前阻止新 AI 操作并等待在途操作排空，接管中所有 AI 操作被 Host 拒绝（`HUMAN_CONTROL_ACTIVE`）。UI 支持“已完成，继续”“取消接管”“停止任务”。结束后重新读取页面、旧 ref 全部失效；登录/验证码/支付等原因推断为敏感，结果不返回页面快照。

### 权限模式

| 模式 | 边界与行为 |
| --- | --- |
| **开发模式**（默认，兼容旧配置） | 允许 `browser_inspect({evalJs})` 在页面上下文执行 JavaScript，返回脱敏后的 Console/Network 失败信息；适合本地前端调试。密码字段值仍隐藏，普通输入动画仍不显示文本。 |
| **日常使用模式** | Host 浏览器层直接拒绝 `browser_inspect` 的 JavaScript 执行并只返回页面元数据，不依赖提示词约束；禁止 AI 向密码/验证码/支付/令牌类字段输入，要求人工接管；上传、覆盖另存/自定义目录、接受原生对话框、点击名称命中支付/删除/发送/提交等风险目标的调用通过 `tools/pre-execute` 交给 DSH 审批服务（无审批通道时拒绝，不静默放行）。 |

日常模式不是完整的反数据外传沙箱：普通网页交互仍可能把用户在对话中提供的非敏感文本发送给网站，截图仍可能显示网页上的可见内容。两种模式的限制都在 Host 执行层落实，但模型仍可看到它自己已经发出的工具参数；不要向模型提供真实密码。

### 精确操作与错误模型

- `browser_snapshot` 用 Playwright 遍历各 Frame（含 iframe）与开放 Shadow DOM，结合 ARIA/原生语义、`label for` / 包裹标签、`aria-label(ledby)`、占位符、角色、按钮/链接/输入/下拉/复选/单选/对话框/提示/表格、checked/disabled/readOnly/required/expanded/selected/pressed/focused/invalid 等状态，支持 `detail: compact|detailed`、`maxElements`、`maxTextLength`，返回 `truncated` 与被截断提示。
- 每个 ref 绑定：标签页 ID、页面版本、快照代次、Frame 索引与 URL、角色、Accessible Name、标签/类型、稳定属性（id/name/data-testid 等）与唯一快照标记；**编号在每个标签页单调递增，不因新快照重新从 e1 开始复用旧编号**。导航、人工接管结束、新快照都会使旧 ref 进入 stale 集合并清除映射。
- 操作前重新解析：先验证同页同快照与目标节点身份指纹，再尝试稳定属性/唯一角色名回退；动态移动由标记跟随真实元素，重新渲染只有在稳定身份一致时才能恢复，删除或身份变化返回 `ELEMENT_STALE`，同名多候选且无法唯一定位返回 `ELEMENT_AMBIGUOUS`，绝不退回到历史坐标盲点。成功返回的最新快照使用新编号。
- `browser_click` 用 Playwright Locator 自动等待可见、启用、稳定、可接收事件并在需要时滚动入视口；`trial: true` 仅检查可操作性，不触发点击，不默认 `force: true`。元素引用失败不会退回坐标；坐标点击仅用于 Canvas/地图/图形等显式 `(x,y)` 场景。点击、勾选、拖拽等有副作用操作不做无条件自动重试；执行后结果不明确返回 `ACTION_OUTCOME_UNKNOWN` 并要求先核对页面。
- `browser_type` 支持 input/textarea/contenteditable、React/Vue 受控表单的常见实现、中文/Unicode/Emoji、多行、清空/追加、Enter 提交；使用 Playwright `fill` / 键盘插入，必要时回退到原生 setter + `InputEvent` 兼容路径；**必须验证页面实际保持的值**，不是发送事件就返回成功。失败返回 `INPUT_VERIFICATION_FAILED`；敏感字段只返回 `verified=true`，不返回值或长度。
- `browser_wait` 支持元素可见/隐藏/附加/脱离/启用/可编辑/真正可交互、可见文本、URL 变化或 `*` 通配模式、文档加载完成、下载完成与固定时间；循环轮询状态而不是等待整页 network idle，兼容 WebSocket、轮询与 SPA；支持超时、取消，不依赖固定 sleep。
- 统一错误码：`ELEMENT_NOT_FOUND`、`ELEMENT_STALE`、`ELEMENT_OBSCURED`、`ELEMENT_DISABLED`、`ELEMENT_NOT_VISIBLE`、`ELEMENT_AMBIGUOUS`、`ELEMENT_NOT_EDITABLE`、`FRAME_DETACHED`、`PAGE_CLOSED`、`NAVIGATION_TIMEOUT`、`INPUT_VERIFICATION_FAILED`、`HUMAN_CONTROL_ACTIVE`、`BROWSER_DISCONNECTED`、`BROWSER_LAUNCH_FAILED`、`BROWSER_PROFILE_LOCKED`、`PERMISSION_DENIED`、`PATH_NOT_ALLOWED`、`DOWNLOAD_TIMEOUT`、`ACTION_OUTCOME_UNKNOWN`、`TIMEOUT`、`CANCELLED` 等；失败尽量附带最新快照与 `suggestedAction`。

### 浏览器工具（全部接入原生 Agent、`dsh__*` 与 Hub MCP）

| 工具 | 说明 |
| --- | --- |
| `browser_open` / `browser_navigate` | 打开/新建标签并导航；前进、后退、刷新、当前标签 goto |
| `browser_snapshot` | 精简/详细快照、稳定 ref、对话框、提示、表格、iframe、Shadow DOM |
| `browser_click` / `browser_hover` | 精准点击/右键/双击或显式坐标；悬停并返回刷新快照 |
| `browser_type` / `browser_press` / `browser_scroll` | 表单输入与验证、按键/快捷键、滚动 |
| `browser_select` / `browser_check` / `browser_drag` | 下拉选项、复选/单选/开关、HTML5 拖拽 |
| `browser_wait` | 元素/文本/URL/加载/下载/固定时间等待，支持取消 |
| `browser_upload` / `browser_download` | 服务器本地文件上传、下载进度/完成状态/取消/另存 |
| `browser_dialog` | 原生 alert/confirm/prompt 的状态、接受、拒绝 |
| `browser_task` | 任务级租约 `acquire/renew/release/list`，30–86400 秒，自动过期，释放后可回收 |
| `browser_tabs` | 会话所有权内的 list/new/switch/close/pin/unpin |
| `browser_screenshot` | JPEG 截图与 Set-of-Mark 标注；编号与最新快照一致 |
| `browser_inspect` / `browser_wait_for_human` | 诊断（受权限模式限制）/人工接管 |

**上传/下载安全**：上传只接受当前会话工作区、设置中 `allowedFileRoots`、下载目录内的普通文件；真实路径（解析符号链接后）必须在允许根目录内。下载经 CDP `Browser.setDownloadBehavior(allowAndName)` 在 `downloadDir` 原子落盘并按 `(1)` 追加方式避免静默覆盖；`save` 只能在允许目录内复制，默认不覆盖，显式 `overwrite=true` 在日志/审批模式中受管控；绝不自动执行下载文件。下载并完成后返回实际服务器路径，返回文本中的路径可被现有 deliverables 路径收集器识别并呈递。

### 配置项（`$DSH_HOME/cli-agents-browser.json`）

所有配置由设置页写入并校验；旧配置缺少的新字段使用兼容默认值，未知/非法值安全回退。`idleTimeoutMinutes=0` 不会被 `|| 15` 之类默认化覆盖。

| 配置键 | 默认值 | 说明 |
| --- | --- | --- |
| `customExecutable` | `""` | 留空自动检测；否则为本机 Chrome/Edge/Chromium 可执行文件或 PATH 命令 |
| `persistProfile` | `true` | 持久化 Profile；关闭为临时 Profile，不删原持久化目录 |
| `startOnDshStart` | `false` | DSH 启动后自动启动浏览器（旧行为默认按需启动） |
| `autoRestartOnCrash` | `true` | 异常退出/CDP 断连时指数退避自动恢复（最多 5 次） |
| `restoreTabs` | `true` | 重启后恢复持久化标签页环境（仅 GET 地址，不恢复 JS 内存） |
| `idleTimeoutMinutes` | `15` | 0 = 永不回收；否则 1–525600 分钟；受任务、人工接管与下载保护 |
| `proxyMode` | `"auto"` | `auto` / `manual` / `direct` |
| `proxyServer` | `""` | 手动代理地址（状态 RPC 中脱敏显示凭据） |
| `animationsEnabled` | `true` | 侧栏虚拟鼠标/高亮/波纹/扫描等动效；无人观看时不等待动画，不影响真实操作 |
| `autoOpenSidebar` | `true` | AI 打开网页或请求接管时自动展开侧栏 |
| `permissionMode` | `"developer"` | `developer` 开发模式 / `daily` 日常使用模式 |
| `downloadDir` | `$DSH_HOME/ai-browser-downloads` | 下载落盘目录 |
| `allowedFileRoots` | `[]` | 额外允许上传读取/下载另存的工作区绝对目录（最多 32 项） |

### 性能与已知限制

- 无观看者时停止 screencast/fallback 截图；空闲状态不通过持续轮询或模拟输入保活；事件、Console、Network、请求 URL 映射、下载记录与快照标记均有上限或按快照清理；生命周期、重连与接管流程会释放定时器、监听器、WebSocket、Playwright 会话与等待者。
- **单一持久化 Profile**：多个 Agent/会话可能共享网站登录状态；尚未提供隔离的多身份 Profile 管理器。多个 DSH 进程指向相同 Profile 时由独占锁拒绝第二个实例。
- **元素恢复不是魔法**：没有 id/name/testid 等稳定身份、且角色名不是唯一的元素，在整棵 DOM 重新创建后可能只能返回 `ELEMENT_STALE` 并要求重新快照；这比误点风险更安全。坐标点击仍按用户指定位置点击，不做元素语义验证。
- **不恢复页面 JS 内存**：`window` 状态、未保存表单、`sessionStorage`、未完成的上传/WebSocket、被网站主动失效的登录 Cookie 均不能保证恢复；Session Cookie 在完整重启后的存活取决于 Chromium 行为，本版本不承诺。
- **无验证码/风控绕过、指纹伪装或密码数据库读取**；不承诺通过任何反自动化挑战。日常模式不阻挡网页显示的任意敏感像素进入截图，也不是通用内容防泄露系统。
- 页面原生对话框会阻塞页面 JavaScript；若网站持续弹窗，需要先 `browser_dialog` 处理。单标签页最大 8 个，自动淘汰只选同会话最旧的未固定标签页。
- Linux 无桌面/Docker 使用 headless 与必要容器参数（root/容器时 `--no-sandbox` 等，沿用旧行为）；Windows 强制终止使用 `taskkill /T /F`，如系统策略禁止 taskkill 或浏览器被外部挂起，最坏情况可能需要重启 DSH 才能回收资源，日志会记录失败。

</details>

## 安装与维护

如需跟踪 GitHub 主分支，可在插件管理器中填写 `github:tofu-zyc/dsh-agents-hub`。推荐用 npm 包名安装，便于在「已安装」页面检查 Hub 本身的更新。

### 更新与卸载

```bash
# 更新到 npm 的 latest 版本
dsh plugin --profile <your-profile> add dsh-agents-hub@latest

# 卸载插件
dsh plugin --profile <your-profile> remove dsh-agents-hub
```

### 链接本地源码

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

绝大多数配置（开关 Agent、自定义 CLI 路径、原生权限、MiniMax 顾问模型）都可以直接在网页端 **插件 → dsh-agents-hub → 设置** 中可视化修改并即时生效，无需手改 YAML。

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
# 安装依赖（会安装 playwright-core，但不会下载浏览器）
npm install

# 运行全部单元测试
npm test
```

开发环境见[版本与兼容性](#版本与兼容性)。Chromium 测试使用本地 HTTP 页面和临时隔离的浏览器配置。未检测到 Chrome、Edge 或 Chromium 时会跳过相关用例。`npm test` 无需真实登录凭据，也不会发布包或提交 Git。

---

## 开源协议

[MIT License](./LICENSE) © 2026 [tofu-zyc](https://github.com/tofu-zyc)
