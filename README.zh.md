# dsh-feishu-link

[English](README.md) | 中文

面向 DeepSeek Harness（DSH）的飞书桥接宿主插件。它通过飞书**国内版**的出站 WebSocket 长连接，把飞书单聊与本地 DSH Agent 连接起来，**不需要公网 IP、域名或内网穿透**。

支持飞书长连接单聊、跨项目与多轮会话、流式卡片、附件收发、交互式工具审批、DSH 自动化通知、飞书任务双向同步以及可视化配置页。

## 核心能力

- 使用官方 `@larksuiteoapi/node-sdk` 的 `WSClient` 与 `EventDispatcher` 建立长连接，域名固定为国内飞书（`Domain.Feishu`）。
- 仅接收 `p2p` 单聊中人类用户发送的消息；支持文本、图片、文件和富文本（post）。群聊与机器人消息仍被忽略。
- `open_id` 白名单；`allowUsers` 为空时**拒绝全部消息**，并在日志中打印来访者的 `open_id`，便于首次安全配置。
- 按 `event_id` 和 `message_id` 去重，10 分钟 TTL、内存有界 LRU；事件回调只做内存校验并入队，不等待 Agent。
- 普通消息轮到开始处理时，先给原消息添加 `OnIt` 表情，再创建或恢复会话，调用 `agent.followup(createUserMessage(...))` 与 `agent.whenIdle()`，按本次 `UserMessage.id` 关联对应回合并提取该回合最终文本回复，避免串到别的并发回合。
- 通过 `ctx.workspaceRegistry` 将新会话加入标准 DSH 项目/Workspace，并读取 `sessionQuery` 的全部历史/进行中会话与标题；桌面端和飞书共享同一份会话。创建时带 `workspaceId` 调用 `ctx.sessionController.create`，因此 `/new` 或首次消息产生的会话会直接出现在桌面端对应项目侧边栏。
- `/projects`（别名 `/ws`）返回项目切换卡片：每个项目提供「切换项目」「查看会话」「新建会话」三个按钮。切换项目绑定该项目最近未归档活跃会话（无会话时只保存项目绑定、不发空会话，首条真实消息再创建）；查看会话只读；新建会话一步切到该项目并清空 `sessionId`，下一条消息再创建标准会话。
- `/sessions [all]` 返回会话选择卡片：显示标题、所属项目、更新时间、运行状态（归档会话标记已归档）与「切换」按钮；默认当前项目最近 10 条，`all` 为全局最近 10 条；无绑定项目时优先 `defaultCwd` 对应的项目，没有则回退全局；超过 10 条会提示总数与 `/use <sessionId>`。
- 通过 DSH Storage Domain 持久化 `chatId → { workspaceId, sessionId?, cwd }`。`sessionId` 可空用于“已选项目但尚未建会话”。重启 DSH 后优先用 `ctx.sessionController.resolveAgent` 恢复，也可在没有该服务时回退到 `ctx.agents.resume`。
- 同一聊天内普通消息串行排队；`/stop` 和 `/steer` 不排队，任务运行期间立即生效。
- 飞书桥内同一 DSH Session 同一时刻只允许一个聊天驱动，跨聊天并发会收到忙碌提示；如果桥接消息仍在排队（例如排在桌面端回合之后），`/stop` 只撤回飞书自己的待处理消息，不打断桌面端回合。桥接自己的回合成为活动回合后，`/stop` 才取消该回合，并使用 `keepInbox` 保留 DSH 其它已排队输入。
- 支持 `/projects`（`/ws`）、`/new`、`/stop`、`/steer`、`/status`、`/diag`、`/sessions [all]`、`/use`、`/model`、`/cwd`、`/tasks`、`/task`、`/help`。
- `/new <目录>`、`/cwd <目录>`、`/projects`、`/sessions`、`/use <sessionId>` 与切换按钮使用真实路径校验，阻止 `..` 与符号链接逃逸：`allowedWorkspaces` 为空时允许 `defaultCwd` 及所有已注册项目目录；非空时只允许 `defaultCwd` 与 `allowedWorkspaces` 覆盖范围，列表也只展示允许项目。
- 任务开始后发送 JSON 2.0 运行中卡片，以默认 400ms 节流合并思考、工具调用和正文增量；卡片含“停止任务”和“新会话”按钮。
- 在飞书里 `/use`、`/sessions` 或 `/projects` 切换到一个正在 DSH 中运行的会话（例如桌面端主会话已发起回合）时，会自动发一张同步卡片，实时显示已有的回答/思考、工具调用、DSH 任务清单与后续增量，回合结束后卡片给出最终回答；只是观察，不会提交新消息。切换到别的会话时停止同步但不中断 DSH 任务；`/stop`、`/steer` 和卡片「停止任务」对正在观察的桌面端任务同样生效。
- 图片/文件/富文本附件下载到会话 cwd 的 `.dsh-feishu-inbox/<messageId>/`，以本地路径提示传给 Agent；超过 6000 字符的回答会截断卡片摘要并把完整内容作为 `dsh-reply.md` 文件回复。
- 对当前绑定会话的 live `agent.ctx` 安装持久 `approval/request` 监听（包括桌面端发起的回合，可通过 `agent/created` 钩子自动挂到后来恢复的同会话 Agent），推送带有“允许一次/拒绝”按钮的审批卡片；按钮必须来自白名单 `open_id`，默认 120s 超时自动拒绝，任务取消时返回 `cancelled` 并更新卡片。配置 `approvalMode`：默认 `feishu-first` 由飞书卡片处理；设为 `race` 时并行监听桌面端 `next()`，忽略 `'unavailable'`，任一端先决策生效；桌面端先点时飞书卡片更新为“已在桌面端处理（已允许/已拒绝）”并移除按钮。
- 在 Storage Domain 的 `tasks` 表持久化任务记录（短 ID 如 `T-1000`、状态、耗时、请求、摘要/错误），支持 `/tasks` 与 `/task <taskId>`。
- 运行达到 30 秒且最终完成/失败的任务会主动向原聊天发送汇总通知卡片，即使用户已切出聊天。
- 暴露 Cordis 服务 `ctx.feishuBridge.sendMessage(targetChatId, content)`，供其它插件或定时任务主动推送飞书文本消息。
- 卡片更新遇到飞书 429/限流时按 500ms → 1s → 2s 指数退避重试；WebSocket 重连/恢复状态继续写日志。
- 启动自愈：DSH 启动/升级时若凭据服务尚未就绪，插件会等待并重新读取 AppSecret，不再直接进入空转；连接进入失败终态（`failed`）时，看门狗按退避间隔自动重建 WebSocket 客户端（保留同一插件实例），手动重载才恢复的情况由此避免。
- 本地滚动日志：`~/.dsh/dsh-feishu-link.log`（超过 1 MB 轮转到 `.1`）；设置页「健康与诊断」展示插件版本、日志路径与最近 8 条告警。`/diag` 报告另存为 `~/.dsh/dsh-feishu-link-diag.json`。
- 入站 `event_id` / `message_id` 去重持久化到 `deliveries` 表（`dedupe:` 前缀），DSH 重启后 10 分钟 TTL 内仍会屏蔽重复投递。
- 每聊天最多排队 20 条未开始消息，超出会提示排队已满；`/stop all` 停止当前任务并丢弃尚未开始的排队消息。流式卡片已在原聊天展示最终结果时，不再额外发送一张「任务完成」通知卡。
- `/model` 不带参数显示模型选择卡片（来自 DSH `modelController` 的可路由模型目录），点按钮直接切换；带 `provider/model` 参数仍可直接切换。
- 看门狗也会重启卡在 `starting` 超过 60 秒的连接；Feishu 任务同步遇到 404/403 等永久错误会标记结束、不再每次启动重试；`/help` 增加了事件说明与上手示例。
- **扫码绑定（默认）**：设置页「连接飞书」默认用飞书扫码创建/绑定应用，凭证自动保存并重载；「手动配置 AppID / AppSecret」模式保留，供已有自建应用使用。
- **Agent 产出文件自动回传**：一轮对话中 Agent 用 `write` / `edit` / `apply_patch` 等写文件工具产出的文档、图片、压缩包会在回合结束后自动发回原聊天（每轮最多 5 个、单个 ≤10 MB、总计 ≤20 MB）。源代码/配置/点文件与 `node_modules`、`.git`、`coverage` 自动跳过。新配置项 `autoSendFiles`（默认 `true`）可在设置页关闭。仅对飞书发起的回合生效（观察桌面端已开始的回合不会回传文件）。
- **非阻塞启动**：`apply()` 不再 await 凭据等待；credentials 服务晚挂载时由后台 unref 定时器在 `credentialsWaitMs`（默认 10s）内自动完成激活，卸载会取消等待。
- **兼容 DSH 0.4.1 智能体模式（PTC）**：DSH 0.4.1 起新会话默认在 `run_code` 内调用嵌套工具（`tool/ptc-dispatch-start` / `tool/ptc-dispatch`）；运行卡片的工具轨迹、审批参数摘要、产出文件自动回传与飞书 Task v2 的修改类工具识别现在都会跟随这些嵌套调用，旧会话的 `tool/call` 路径保持兼容。
- **发布自动化**：见下方「发布与 GitHub Release」。

## 一、连接飞书

### 扫码绑定（推荐，默认体验）

DSH 设置页的 `dsh-feishu-link` 配置里，**「连接飞书」默认选中「扫码绑定（推荐）」**，不需要手动创建应用或填写 App ID / App Secret：

1. 在 DSH Desktop 打开**插件**页面 → `dsh-feishu-link` 配置 →「连接飞书」→ 点击**生成绑定二维码**。
2. 用飞书 App「扫一扫」扫描二维码（也可以复制页面上的验证链接到浏览器打开），按飞书页面提示确认创建/绑定应用。
3. 插件每 2 秒向飞书确认一次结果；成功后会自动保存 App ID 与 App Secret（密钥保存在 DSH 本地凭据存储，配置文件只保存引用名），插件自动重载并建立长连接。
4. 状态徽标变成「已连接」后，在配置页「配对绑定」生成 6 位配对码，再在飞书新机器人的单聊里发送 `/pair 六位码` 完成绑定。

> 扫码绑定调用飞书开放平台的「一键创建个人智能体应用」设备流程（与 `lark-cli config init --new` 相同）。如果创建出的应用没有自带本插件的全部权限/事件（例如卡片按钮无响应或无法置顶），请按下面手动配置中的权限与事件清单在开放平台补全，并创建版本发布。

### 手动配置模式（已有自建应用）

如果你已经有企业自建应用，或希望完全手动控制应用配置，按以下步骤操作。

全程使用 [飞书开放平台（国内版）](https://open.feishu.cn/app)，不需要购买服务器、域名或配置内网穿透。

1. 登录飞书开放平台，点击**创建企业自建应用**，填写名称与描述。
2. 进入应用，打开**添加应用能力** → 开启 **机器人**。
3. 在**权限管理**中开通以下应用身份权限：
   - `im:message`：获取与发送单聊、群组消息
   - `im:message.p2p_msg:readonly`：读取用户发给机器人的单聊消息
   - `im:message:send_as_bot`：以应用身份发消息
   - `im:message.reactions:write_only`：给消息添加表情回应
   - `im:message:update`：更新流式卡片与审批卡片
   - `im:message.pins:write_only`：置顶控制台与审批卡片（控制台面板需要）
   - `im:message.pins:read`：检查控制台卡片是否仍在置顶列表
   - `im:resource`：下载消息中的图片/文件，以及上传文件/图片
4. 进入**事件与回调 → 事件配置**，订阅方式选择**使用长连接接收事件**。如果页面暂时无法保存，请先按下面步骤完成插件配置并启动一次 DSH，让插件建立长连接后再回来保存。
5. 添加事件 **`im.message.receive_v1`**（接收消息）。
6. 进入**事件与回调 → 回调配置**，订阅方式选择**使用长连接接收回调**，添加回调 **`card.action.trigger`**（卡片按钮回调）。
   插件只使用这两个事件/回调：`im.message.receive_v1` 处理单聊文本、图片、文件与富文本消息；`card.action.trigger` 处理控制台/任务卡片按钮、工具审批、提问选项卡与技能选择。无需订阅其他事件；群聊与机器人消息不处理。
7. 进入**版本管理与发布**，创建版本并发布。个人自建企业通常可按平台流程自动审批通过。
8. 在**凭证与基础信息**复制 **App ID**（格式为 `cli_` 加 16 位十六进制字符，例如 `cli_0123456789abcdef`）与 **App Secret**。

> 本项目仅支持飞书国内版，不支持国际版 Lark。一个自建应用建议只供一台 DSH 客户端连接，避免多客户端分流事件。

## 二、安装插件

### 从插件市场 / npm 安装（推荐）

插件发布为 npm 包 `dsh-feishu-link`。在 DSH Desktop 打开**插件**页面，点击**添加插件 → 安装第三方插件**，输入 `dsh-feishu-link` 并确认安装；在插件市场（dsh-market / Discover）里搜索 `Feishu` 或 `dsh-feishu-link` 也可以直接安装。装载后在**插件**页面启用 `dsh-feishu-link` 并填写配置。

> 插件市场的收录由维护者审核；若暂时搜不到，直接按 npm 包名安装即可。

### 本地开发安装

先执行 `pnpm install && pnpm build`，再在 DSH Desktop 的**插件**页面选择**添加插件**，指向本项目目录（本地链接安装）；构建后的包入口为 `lib/index.js`。DSH Desktop 负责管理 desktop profile，本机不能直接用普通命令行修改该 profile。

## 三、配置

扫码绑定会自动写入 `appId`，并把 App Secret 存入 DSH 本地凭据存储；如果用手动配置模式，建议把 App Secret 放进环境变量，不要把明文密钥写入配置文件：

```powershell
$env:FEISHU_APP_SECRET = "你的 App Secret"
```

在插件页的 `dsh-feishu-link` 配置中设置：

| 配置项 | 必填/默认值 | 说明 |
|---|---|---|
| `appId` | 连接时必填 | 飞书应用的 App ID，格式为 `cli_` 加 16 位十六进制字符 |
| `appSecretEnv` | 默认 `FEISHU_APP_SECRET` | 保存 App Secret 的环境变量名；优先读取 |
| `appSecret` | 可选 | 环境变量缺失时的内联回退值，不推荐 |
| `allowUsers` | 默认 `[]` | 允许的飞书用户 `open_id` 列表；为空时拒绝所有消息 |
| `defaultCwd` | 默认用户主目录 | 新建会话的默认工作目录 |
| `allowedWorkspaces` | 默认 `[]` | 非空时是严格目录白名单（仅 `defaultCwd` 与列出目录）；为空时允许 `defaultCwd` 及所有已注册 DSH 项目目录 |
| `approvalMode` | 默认 `feishu-first` | `feishu-first`：审批卡片由飞书处理；`race`：桌面端与飞书并行，谁先点谁生效，落选端卡片自动收尾 |
| `questionMode` | 默认 `race` | 会话同时开在桌面端时 `ask_user_question` 由谁回答：`race`：飞书卡片与 Desktop 提问弹窗同时出现，先提交的有效答案生效（另一端自动收尾）；`feishu-first`：只由飞书卡片回答，Desktop 收不到这道题（旧版行为）；`desktop`：插件不接管，只由桌面端回答 |

`appId` 或 App Secret 缺失时，插件仍可安装和启停，但不会发起任何网络连接，只会在日志里提示需要补哪一项配置。

### 首次获取 `open_id`

更简单的方式：在配置页「配对绑定（/pair）」生成 6 位配对码，然后在飞书单聊里给机器人发送 `/pair 六位码`，配对成功后自动加入访问名单，无需手动查找 `open_id`。

也可以用下面的静态白名单方式：

1. 先保持 `allowUsers: []`，启动 DSH，确认日志出现长连接已建立。
2. 在飞书单聊里给机器人发一条消息。插件会拒绝并记录日志，例如：
   `feishu-bridge: denied sender open_id=ou_xxxxxxxx; add it to allowUsers to permit access`
3. 把该 `open_id` 填入 `allowUsers`，保存/重载插件后重新发消息。

## 四、使用

直接在机器人单聊里发送文本即可开始对话。首次消息会在 `defaultCwd` 创建会话；后续消息恢复同一个 Session，直到执行 `/new` 或 `/cwd`。重启 DSH 后仍会读取持久化的会话绑定并继续原会话。

### 指令

| 指令 | 作用 |
|---|---|
| `/new [目录]` | 新建空白会话，可选指定允许目录 |
| `/stop [all]` | 中断桥接当前活动回合；若桥接消息仍在排队，则只撤回该消息；保留 DSH 其它排队输入。加 `all` 时同时丢弃本聊天尚未开始的排队消息 |
| `/steer <内容>` | 任务运行中追加引导，下一边界生效 |
| `/status` | 查看连接状态、当前 Session、工作目录、模型、运行状态与队列深度 |
| `/diag` | 生成诊断摘要并写入 `~/.dsh/dsh-feishu-link-diag.json`，供桌面端 DSH 排查 |
| `/projects`（`/ws`） | 项目列表卡片：切换当前项目，或只读查看该项目会话 |
| `/sessions [all]` | 会话选择卡片：当前项目最近 10 条或全局最近 10 条，点「切换」直接绑定 |
| `/tasks` | 列出最近 10 个已跟踪任务及状态、耗时和摘要 |
| `/task <taskId>` | 查看指定任务的会话、请求、耗时、摘要或错误详情 |
| `/use <sessionId>` | 直接绑定已有冷/热会话及其项目；该会话工作目录必须在允许范围内 |
| `/model [provider/model]` | 不带参数显示模型选择卡片；带参数时先校验模型路由，再切换当前会话模型 |
| `/cwd <目录>` | 校验允许目录后，切换工作目录并新建会话 |
| `/help` | 显示指令帮助 |

任务运行中发送的普通消息会排队，前一轮完全结束后再执行。`/stop` 与 `/steer` 会绕过该队列立即处理。当前 `/stop` 只能停止正在执行的轮次，不会撤销已经排队的普通消息。

### 排查：`/diag`

发送 `/diag` 后，机器人会回复一段诊断摘要：插件与 DSH 版本、连接状态、流式卡片/Pin 设置、发送者授权与配对、绑定会话、队列、最近任务的耗时与状态、最近告警；同时把完整 JSON 报告写到 `~/.dsh/dsh-feishu-link-diag.json`（Windows 为 `%USERPROFILE%\.dsh\dsh-feishu-link-diag.json`）。**即使飞书没有收到回复，只要命令已到达并执行，这个文件也会写入。**

接着在桌面端 DSH 新开一个会话，对它说：`读取 <上面的路径>，帮我分析 dsh-feishu-link 的问题`。DSH 会读到报告里的版本、配置摘要、绑定、任务记录、网关计数（accepted/denied/duplicate/ignored）和脱敏后的最近日志。报告只保存在本机；不包含 App Secret 或 access token，最近日志仅保留 80 行并已脱敏。

## 五、安全与数据

- 白名单外的账号会在网关层被拒绝，不会创建 Agent，也不会调用模型。
- 日志会屏蔽配置中的 App Secret、`tenant_access_token`、`app_access_token`、`app_secret` 等敏感字段。
- App Secret 优先从环境变量读取，避免落盘到 profile 配置中。
- `/cwd`、`/new`、`/projects`、`/sessions` 和 `/use` 只允许策略范围内的真实目录：`allowedWorkspaces` 为空时允许 `defaultCwd` + 已注册项目目录，非空时严格仅 `defaultCwd` + 列出的目录。
- 同一 Session 如果桌面端正运行，飞书绑定它时仍可看到“运行中”；新消息进入 DSH Inbox 排队或 `/steer` 插入，不会覆盖桌面端回合。飞书桥内同一 Session 不能被两个聊天同时驱动。`/stop` 只针对桥接自己提交的消息：若它还在排队，只从 DSH Inbox 撤回这一条；若它已经成为当前活动回合，才取消该回合并保留其它排队输入。
- 审批卡片按钮和任务卡片按钮都校验 `operator.open_id` 必须在 `allowUsers` 中；非白名单点击不会放行，也不会关闭待审批请求。审批没有响应时默认 120 秒自动拒绝。
- 下载附件只保留安全文件名并写入会话目录的 `.dsh-feishu-inbox/`，阻止路径穿越。
- 对话正文会发送给你配置的 DSH Agent，因此也会发送给该 Agent 所使用的模型提供方；插件在 Storage Domain `feishu_bridge` 中保存聊天与会话映射（`bindings`）以及任务记录（`tasks`）。
- 其它插件或定时任务可以通过 `ctx.feishuBridge.sendMessage(targetChatId, content)` 主动向指定飞书聊天发送文本。
- 停用或卸载插件会停止接收新消息、取消桥接的活动回合、丢弃桥接队列中尚未执行的普通消息，然后关闭 WebSocket 和 Storage Domain。

## 进阶能力

- **Pin 常驻「DSH 控制台」卡片**：`pinConsole`（默认 `true`）。首次绑定或下一条消息后发送并 Pin；卡片展示当前项目、会话标题、目录、模型、运行状态与连接状态，内置「切换项目」「切换会话」「新会话」「停止任务」「刷新」按钮。仅在绑定变更、`agent/status` 状态变化、进入/离开审批、`/model`、连接状态变化时做 300ms 防抖 patch（不轮询）。手动取消 Pin 或卡片无法 patch 时会自动重建并重新 Pin；无 Pin 权限时降级为持续 patch 原卡片。`consoleMessageId` 保存在绑定记录中并跨项目/会话切换保留。
- **首次绑定引导**：`/pair` 配对成功后会立即发送一张可 Pin 的「DSH 控制台」卡片（尚未创建会话时显示“尚未创建会话”，首条消息后自动更新为新会话）；聊天首次成功绑定到会话（首条普通消息、`/new`、`/use` 或切换项目）时还会发送一次欢迎语，提示 `/help`、常用指令与支持的事件。欢迎标记持久化在 `deliveries` 表（`welcome:<chatId>`），重启/重载后不会重复。
- **名称统一**：插件显示名（中文与英文 locale）、设置页标题、帮助文本均为 `dsh-feishu-link`，bundle 行 id 也是 `dsh-feishu-link`。
- **回调协议**：卡片按钮统一使用 `action.value.type`（`project:list` / `project:switch` / `project:sessions` / `project:new` / `session:list` / `session:use` / `session:new` / `task:stop` / `approval:decide` / `console:refresh`）；解析器同时兼容旧版 `action` 字段卡片，将其规范化为同一组动作。
- **审批卡片临时 Pin**：推送审批时 Pin 卡片，无论允许、拒绝、超时、取消、桌面端先决还是插件卸载都会 unpin（Pin 失败仅告警，不影响审批）。
- **DSH 自动化联动**：通过根级 `session/event` 监听 `[SCHEDULE REMINDER]` / `[SCHEDULE REMINDER BATCH]` 投递（排除 `[SCHEDULE CHANGE]`），在对应 turn 结束时发送汇总卡片；监听 `goal/changed` 的 `complete` / `block`；通过 `ctx.jobs.events.subscribe({owners:'all'})` 的 `settled` 事件推送后台作业结果（忽略 `teardown` 与无主 job）。同一回合已由飞书卡片回传的 feishu-originated turn 不重复推送。推送去重 key 持久化在 Storage Domain `deliveries` 表（schedule: session+turn+scheduleIds；goal: session+goalId+revision+operation；job: session+jobId）。仅当该会话绑定到某个飞书聊天时才推送。
- **飞书 Task v2 同步**（默认关闭）：`syncMutationTasks: true` 时，飞书发起的任务若出现 `mutationToolNames` 精确匹配的工具（默认 `['bash','pwsh','write','edit','apply_patch']`），将任务同步为飞书 Task v2 任务，负责人为当前消息发送者，`feishuTaskListGuid` 可选挂指定清单；任务完成时写 `completed_at`，失败/取消只更新说明；保留最近 `feishuTaskMaxCompleted`（默认 20）个已完成同步任务，超出自动删除并清理本地 `feishuTaskGuid`。需要在飞书后台开通 `task:task:write` / `task:task:read`。
- **飞书 Task v2 双向联动**：同一 `syncMutationTasks` 开关同时控制两个方向（默认 `false`）。正向：只在首次出现 `mutationToolNames` 中的写工具时延迟创建任务（`origin:'plugin'`），立即写「🤖 DSH 正在处理」评论；完成时写入耗时+摘要评论并 `completed_at`，失败/取消保留未完成并写原因评论；Top N 同时覆盖插件自建与用户发给机器人的已完成任务，失败/运行中永不清理，删除 403 记录日志跳过。反向：用户向会话发送飞书任务 AppLink（`todo/detail?guid=…`，也可带附言）或任务卡片消息（`todo` / 含任务 GUID 的 `interactive`）时，机器人读取任务标题/描述、拉取全部附件并保存到当前会话的 `.dsh-feishu-inbox/<messageId>/` 交给 Agent；开始写入进度评论，成功 PATCH 完成并评论摘要，失败/中断评论原因；无权访问返回 403 时回复“请将机器人添加为该任务的负责人或关注人后重试”。此能力需要 `task:task:write` / `task:task:read`（及读取任务附件权限）。
- 配置页新增「飞书 Task v2 双向联动」区域：可勾选 `syncMutationTasks`、编辑 `mutationToolNames`、`feishuTaskListGuid`、`feishuTaskMaxCompleted` 以及 `pinConsole`。
- **技能指令**：`/skills` 通过 `ctx.sessionSkillCatalog.list({sessionId})`（无绑定会话时回退 `ctx.skills.list({cwd})`，仅保留 `invocation.userInvocable` 的技能）列出当前项目/会话可用技能卡片（名称、描述、whenToUse）。`/skill <名称> [要求]` 校验技能可用后，把请求转成 DSH 原生的 `/技能名 要求` 用户消息入队，由 `dsh-tool-skill` 注入完整技能说明并执行；未知技能给出提示不调用 Agent。**未知 `/` 指令**（如 `/goal`、`/compact`、`/plan` 或未加 `/skill` 的技能触发词）不再拦截报错，原样作为普通消息透传给当前 DSH 会话。
- **技能快捷方式**：`/skills` 卡片每个技能下有「使用此技能」按钮（`skill:use` 回调）；点击后记下该技能并提示发送要求，下一条消息自动作为 `/技能名 <要求>` 执行，发送 `/cancel` 取消待选。`/skill` 支持**唯一前缀**（如 `/s dev 要求` → `/dev-test-accept 要求`），前缀匹配多个技能时回复候选列表；`/s` 为 `/skill` 的短别名。
- **DSH 任务清单展示**：`todo_write` / `todo/write` 的最新清单随流式卡片更新，显示 `✅ 已完成 / 🔄 进行中 / ⬜ 待处理` 与完成计数（最多 40 项）。
- **`ask_user_question` 飞书或桌面端回答**：桥接在绑定会话上以 prepend 监听 `user-questions/request`，把问题选项显示为飞书卡片按钮。支持单选、多选（勾选后「提交此题」）、「其他…」自定义文字与跳过；无选项的问题自动捕获下一条普通文本作为答案（`/cancel` 跳过）。回答通过 waterfall 返回 DSH，工具继续执行；`signal` 中止或插件卸载时卡片会标记已取消并结束等待。**`questionMode`（默认 `race`）**决定谁能回答：`race` 还会调用下游 waterfall（`next()`）让 Desktop 也弹出提问——先提交的有效答案生效；Desktop 先答时飞书卡片会被改成「已在桌面端回答」并去掉按钮；飞书先答时还会主动取消那条已转发的 Desktop 提问（`typertGateway` 的 cancel 帧），Desktop 的提问卡片会自动移除。`feishu-first` 保持旧行为（Desktop 看不到这道题）；`desktop` 完全不接管。旧版本固定等同于 `feishu-first`，因此提问等待期间桌面端输入会被锁住。
- **`/team [on|off]`**：查看或切换当前会话的智能体团队协作模式（调用 `ctx.agentTeams.setEnabled`，写入本会话 `team/mode`，随会话持久化）。`/team` 无参数显示当前状态；等于桌面的「模型与推理等级 → 使用智能体团队」开关，仅影响当前根会话树。新会话默认关闭，需 `/team on` 开启。
- 任务完成回写现在先于可选的长时间任务汇总通知，避免通知失败/卡住延迟飞书任务完成；启动时会重建未写入完成标记的终态任务（重试评论与 `completed_at`），并用任务原 `finishedAt` 计算耗时。`/task <id>` 若已关联飞书任务会直接附上任务 AppLink。
- **可视化配置页**：Client 入口 `./client` 通过 `plugins.bundle.config` slot（key=`dsh-feishu-link`）渲染；支持 App ID、App Secret 密文输入并保存到 `ctx.credentials` 引用 `appSecretEnv`（默认 `FEISHU_APP_SECRET`），配置 YAML 只保存引用名；状态徽标实时显示连接状态；可编辑 `defaultCwd`、`allowedWorkspaces`、`streaming`、`approvalMode`、`questionMode`、`approvalTimeoutSec`；生成 6 位配对码并显示倒计时/复制、列出已绑定用户并一键解绑。保存经 `configEditor.edit` 触发插件重载（`configRevision` 内部字段用于确保仅密钥变更也重载）。无 credentials 服务时只允许编辑引用名。
- **`/pair` 配对**：配置页生成 6 位数字配对码（默认 5 分钟、成功一次即失效、连续输错 5 次作废）。配对码激活期间，非白名单用户只能发送 `/pair <code>`；配对成功后自动加入可访问名单并持久化到 `paired_users` 表，可在配置页解绑（解绑后回退到静态 `allowUsers`）。
- **新增 Storage Domain 表**：`paired_users`、`deliveries`；`bindings` 增加 `consoleMessageId`；`tasks` 增加 `mutated`、`feishuTaskGuid`。
- **新增配置项**：`pinConsole`、`syncMutationTasks`、`mutationToolNames`、`feishuTaskListGuid`、`feishuTaskMaxCompleted`（以及内部 `configRevision`）。

## 六、已知限制

- 只支持单聊，不支持群聊。
- 流式卡片采用 400ms 节流合并 patch，不是飞书原生逐 token 流式模式；快速增量会合并。
- Agent 产出文件自动回传只识别 `write` / `edit` / `apply_patch` 等写文件工具的参数，以及可交付扩展名（文档/图片/压缩包）；纯 shell 命令生成的文件、源代码改动和飞书未发起的桌面端回合不会自动回传（超长最终回答仍会转成 `.md` 文件发送）。
- 主动汇总通知卡片只在任务运行达到 30 秒且最终完成/失败时发送；普通任务结果在流式卡片中更新。
- 飞书长连接不补发 DSH 离线期间的消息；需要常驻运行 DSH Desktop。
- 去重记录持久化在 `deliveries` 表（10 分钟 TTL，跨重启有效）；一旦超过 TTL 后飞书再次投递，仍可能重新执行。

## 七、开发与验证

```sh
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

- 单元/集成测试位于 `tests/`，覆盖白名单、去重、事件解析、指令与路径策略、会话队列、/stop 抢占、模型切换、DSH Agent 适配、结果提取、持久化适配、SDK 传输封装与插件生命周期。
- 本地桌面端安装后可先在**插件**页确认 `dsh-feishu-link` 条目和配置表单。填入真实飞书应用凭据并重新加载后，再在飞书单聊按“首次获取 open_id”流程验证真实收发。

### 发布与 GitHub Release

- 版本发布记录在 [`CHANGELOG.md`](CHANGELOG.md)（每个版本一个 `## [x.y.z]` 小节）。
- `pnpm release <version>`：要求工作区干净，校验 CHANGELOG、写入 `package.json` 版本、跑 typecheck/test/build、提交 `chore: release v<version>`、打 `v<version>` 标签并推送，然后 `npm publish --registry=https://registry.npmjs.org`。可加 `--skip-publish` / `--skip-tests` / `--dry-run`。
- 推送 `v*` 标签后，`.github/workflows/release.yml` 会校验标签与 `package.json` 一致、跑测试构建，并用 `CHANGELOG.md` 的对应小节自动创建/更新 GitHub Release。
