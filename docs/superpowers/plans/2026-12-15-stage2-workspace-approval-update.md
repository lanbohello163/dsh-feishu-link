# 阶段 2 跨项目切换与审批双端策略更新

## 目标

实现 DESIGN.md 更新后的阶段 2（跨项目会话切换、Workspace 同步、卡片化 `/projects` `/sessions`）以及阶段 4 的 `approvalMode: feishu-first | race`。

## 已完成

- `BindingRecord` 支持可空 `sessionId` 与 `workspaceId`；Storage Domain schema 兼容旧记录。
- `DshAgentRuntime` 接入 `ctx.workspaceRegistry`、`ctx.sessionQuery`、`sessionController.create({ workspaceId })`；查询项目、合并冷/热会话、读取标题、将旧会话 attach 到匹配 Workspace。
- 新建会话走 `workspaceId` 绑定，因此标准 DSH 会话出现在桌面端对应项目侧边栏。
- `/projects`（`/ws`）项目卡片、`/sessions [all]` 会话卡片；按钮 `workspace.switch` / `workspace.sessions` / `session.switch` / `projects.open`。
- Q1–Q6 行为：切换项目自动选最近非空会话、空项目延迟建会话、只读查看会话、默认/全局视图、严格白名单、`/use` 原子绑定、`race` 桌面先点自动收尾。
- `approvalMode` 配置项与 AprovalHub 竞速逻辑；对绑定会话安装持久 `agent.ctx` approval 监听（包括桌面端发起的回合与 `agent/created` 恢复钩子）；无 `messageId` 时通过 chat 级卡片发送。
- README / locale 文档更新。

## 验证记录（开发中）

- 自动化测试：21 文件 / 196 测试通过。
- `pnpm typecheck`、`pnpm build` 通过。
- 桌面端插件已重新加载 active；真实飞书 `/projects` 卡片点击验证待用户操作后补充。

## 独立复核后修正

- persistent approval 监听器改为派发时读取当前 chat 归属，支持同一活会话跨聊天换绑；signal 从 `req.signal` 透传到 ApprovalHub。
- 项目卡片补「新建会话」按钮与 `workspace.new` 回调；会话卡片超过 10 条显示总数提示。
- 可选 DSH 服务改为调用时解析，避免启动顺序导致永久降级；`side` 来源会话从列表中过滤，归档会话不参与项目自动绑定。
- race 模式飞书审批卡片发送失败时不再抢先返回 `unavailable`，等待并采用 Desktop 决策或超时安全拒绝。

## v3 增量（Q7–Q13 答复后）

- 卡片回调统一为 `value.type` 协议（`project:*` / `session:*` / `task:*` / `approval:decide` / `console:refresh`），解析器兼容旧 `action` 字段。
- `ConsoleManager` + `buildConsoleCard`：单聊 Pin 常驻 DSH 控制台，300ms 防抖、按事件更新（不轮询）、取消 Pin/patch 失败自动重建重 Pin、无 Pin 权限时持续 patch。
- 审批卡片临时 Pin（完成/取消/超时/卸载自动 unpin）。
- `AutomationObserver`：schedule 投递（turn/end 收尾）、goal/changed complete/block、jobs settled 汇总卡片 + Storage Domain `deliveries` 去重；Feishu-originated turn 不重复推。
- `FeishuTaskSync`：`syncMutationTasks` 开启时把触发 `mutationToolNames` 的任务同步到飞书 Task v2（负责人=发送者、可选清单、完成标记、Top N 清理）。
- `PairingService` + `/pair`：6 位一次性配对码、5 分钟、5 次错误作废、`paired_users` 表、动态访问名单。
- `src/config-rpc.ts` + `src/client/index.tsx`：`plugins.bundle.config` 配置页。owner-only connection RPC `/feishu-bridge-config`；`get`/`save`/`pairing.generate`/`pairing.list`/`pairing.unpair`；App Secret 通过 `ctx.credentials.set(ref)`，配置只保留 `appSecretEnv` 引用；`configEditor.edit` 保存普通字段并触发重载（`configRevision` 递增保证仅密钥变化也重载）。
- 构建：新增 `lib/client.js`（DSH ModuleLoader 包装的 CJS），`pnpm build` 先清理 `lib` 再并行构建 host/client。
- 已知限制/说明：保存配置时会把当前 profile 配置中遗留的明文 `appSecret` 删除（由 `save` 路径完成）；在 apply 内嵌的异步定时器处于 HMR AsyncLocalStorage 上下文，不能嵌套调用 `configEditor.edit`，因此没有做自动启动迁移，需要经配置页「保存并连接」触发一次。

### v3 验证

- 自动化测试：**26 文件 / 235 测试通过**；`pnpm typecheck`、`pnpm build` 通过。
- 桌面端插件重载 applied/active；Storage Domain 新表 `paired_users`、`deliveries` 已存在。
- 配置页 UI 的浏览器手工验收与真实飞书配对/任务联动尚未由本会话完整点击验证（CUA 窗口枚举超时）。
- 真实运行发现：jobs settled 会对绑定会话里正在执行的每条前台工具命令发卡片。已修复为“turn 运行中 / live agent 为 running 时只跳过作业通知”，并用 `synced` 回归单测锁定；期间产生的测试卡片已通过飞书消息删除 API 清理。
- 已把 profile YAML 里的明文 `appSecret` 行删除；密钥值此前已由迁移逻辑写入 `~/.dsh/.credentials.yaml` 的 `FEISHU_APP_SECRET` 引用（确认值一致），重启后插件从 credentials 解析并保持 active。

## v4 增量（2026-12-16 Task v2 双向联动）

- 修复真实 `agent/assistant-stream` 的 `chunk` 帧不含 `turn`（只有 `start` 帧带 `turn`）导致实时更新从未进入 observer 的问题：按 `start` 帧记住 turn，chunk 用该 turn 过滤；这是之前"运行中→已完成"跳跃（无流式/工具更新）的根因，也让正向任务同步的 mutation 检测得以生效。
- 传输层新增 Task v2 get / comment.create / attachment.list，并对 Task API 错误附带 `code`（`FeishuApiError`），可识别 403。
- `FeishuTaskSync`：设置 `origin:'plugin'|'user'`；创建时写“DSH 正在处理”评论；完成写耗时+摘要评论、失败/取消写原因评论；`loadUserTask` 读取任务详情+下载附件；`attachUserTask` 绑定用户任务并写开始评论。
- 入站：`feishu-task-link` 从 AppLink / `todo` 卡片 / 含任务 GUID 的 `interactive` 卡片提取 task GUID；router 拉取任务与附件存入 `.dsh-feishu-inbox/<messageId>/`；403 友好提示；无权限不调用 Agent。`syncMutationTasks` 同时管两个方向（默认 false；测试期间 profile 里已置 true）。
- 补上遗漏的 `session:list` 卡片回调（Pin 控制台「切换会话」按钮之前无处理）。
- 配置页新增 Task v2 双向联动与 `pinConsole` 设置项；`config-rpc`/snapshot/patch 校验同步扩展。
- 真实验证：用户身份创建任务并分配 bot → 发送 AppLink 到飞书会话来带附件 → 写入进度评论、下载附件成功交给 Agent、完成后 comments 有「✅ 已完成 · 耗时 7.7s · 摘要：收到飞书任务测试」，任务 completed_at 已设置；反向真实：发 prompt 让其调用 pwsh → 首次工具出现时创建任务、写「DSH 正在处理」评论、完成后评论「✅ 已完成 · 耗时 14.5s · 摘要：forward测试4完成。」，completed_at 设置；之后清理了 3 个测试任务及测试附件、把绑定切回原会话，保留 `syncMutationTasks=true`。
- 自动化测试：**27 文件 / 247 测试通过**，typecheck/build 通过；插件重载 active。

## v5 增量（2026-12-16 技能指令 + 未知斜杠透传）

- `parseCommand` 新增 `/skills`、`/skill <名称> [要求]`；未知 `/...` 不再报错，原样返回 `kind:'text'` 透传给当前 DSH 会话（覆盖 /goal、/compact、/plan 等）。
- `AgentRuntime.listSkills?()`：`DshAgentRuntime` 优先调用 `ctx.sessionSkillCatalog.list({sessionId}, signal)`；无会话或失败时回退 `ctx.skills.list({cwd, signal})` 并按 `invocation.userInvocable !== false` 过滤。
- `buildSkillListCard`：显示技能名、描述、whenToUse、最多 30 条与 `/skill` 提示；`/help` 卡片/文本增加两个命令说明。
- Router：`/skills` 查询当前绑定 sessionId（未绑定 session 用 cwd）发送卡片；`/skill` 校验存在（大小写兜底）后把 `/<name> [request]` 通过普通文本队列交给 Agent，由 `dsh-tool-skill` 的 `/name` token 注入技能说明；未知技能/非法名称直接回复不调用 Agent。
- 真实飞书验证：`/skills` 返回「DSH 技能 · 当前会话可用技能」卡片；`/new` 后 `/skill writing-plans 只回复…` 在 session-3c8d27a2 中完成回复「技能测试完成」，session 日志出现 `<skill_content>`，任务 prompt 为 `/writing-plans …`；验证后 `/use session-e382981d…` 已恢复原绑定。
- 自动化测试：**27 文件 / 253 测试通过**，typecheck/build 通过；插件重载 active。新增测试 session `session-3c8d27a2…`（当前项目）可删除。

## v6 增量（2026-12-16 技能快捷方式）

- `buildSkillListCard` 每个技能（最多 20 条）增加「使用此技能」按钮，回调 `{type:'skill:use', skillName}`；index 分发到 `router.handleSkillPick(chatId, skillName)`。
- `handleSkillPick`：校验技能仍存在（精确名忽略大小写），记录 `pendingSkillByChat[chatId]` 并回复提示；随后第一条非命令文本由 `handleMessage` 转为 `/<skill> <要求>` 调用现有 `/skill` 流程；`/cancel` 取消；其他显式命令会清除待选；reload 后内存待选丢失。
- `/skill` 支持唯一前缀匹配（不区分大小写），歧义时回复候选列表；`/s` 作为 `/skill` 短别名。
- 真实飞书：`/skills` 卡片（含按钮）成功发送；`/s dev 只回复…` 正确把任务 prompt 解析为 `/dev-test-accept …`；`/s d 帮我看看` 返回候选列表（dev-test-accept、diagnose-windows-sandbox-acl、diagram-design、dsh-doc、dsh-upgrade-plugin）。当前会话 T-1010 的最终回复会在本对话轮结束后由排队的技能消息产生。
- 自动化测试：**27 文件 / 255 测试通过**，typecheck/build 通过；插件重载 active。

## v7 增量（2026-12-16 提问卡片 / DSH todo / /team / 任务完成回写）

- `questions/question-broker.ts` + `question-card.ts`：监听 `user-questions/request`（index 用 `{prepend:true}` 保证优先级高于 Web 远端监听；绑定的会话走飞书，未绑定走 `next()`）；问题选项卡（单选/多选/其他文字/跳过）、多题、答案 batch 按 DSH 期望格式返回；`signal` abort + dispose 取消卡片；`answerText` 捕获自定义文本；router 增加 `questions` port 在 handleMessage 最先消费待回答文本。
- TaskCard 新增 `TaskTodoView[]`：runtime 从 `session/event` 的 `todo/write` 提取最新列表，`PromptProgress.todos` → StreamUpdater 卡片显示已完成/进行中/待处理 + 计数。
- `/team [on|off]`（及帮助卡片/文本）：runtime `isAgentTeamEnabled` / `setAgentTeamEnabled` 调 `ctx.agentTeams.isEnabled/setEnabled`，仅影响根会话，持久化在 session `team/mode`；team 命令归入 mutating 队列。真实飞书在临时会话验证 `/team` 未开启→`/team on` 已开启→`/team` 已开启→`/team off` 已关闭，绑定已还原。
- 任务完成回写可靠性：`finalizeTrackedTask` 先 `feishuTasks.finalize` 再发长任务通知；FeishuTaskSync 记录 `feishuTaskClosedAt` 成功标记，新增 `reconcile()` 在插件启动重试未完成回写的终态任务；`finalize` 用 `record.finishedAt` 作为完成时间和耗时。重载后 T-1012 已由 reconcile 写上 `completed_at` 和完成评论（之后把 comment 里 10519.5s 修正为 3747.8s，completed_at API 不允许二次改非零值所以保留 reconcile 时间）。
- `/task <id>` 附飞书任务 AppLink；卡片的 `question:*` 回调经白名单/配对用户校验后由 broker 处理；card action 的 operator 校验同时接受 `/pair` 动态绑定的用户。
- 自动化测试：**28 文件 / 269 测试通过**，typecheck/build 通过。

### 关于用户 4 点反馈的处理

1. 飞书任务可见性：用用户身份 `task +get-my-tasks` 查得 T-1012 在「我负责的」里（1 条）；完成状态已通过 reconcile 补写（completed_at + 评论），并在 `/task T-1012` 附带 AppLink 方便直达。
2. ask_user_question 已桥接为飞书选项卡（见上）；由于真实点击需用户操作，暂只由单测覆盖。
3. DSH todo（已完成/进行中/待处理）显示在流式任务卡片；单测覆盖解析与卡片渲染，未在真实飞书界面截图验收。
4. 智能体团队：新会话默认关闭，飞书发送 `/team on` 可开启（或桌面端模型/推理等级菜单中的「使用智能体团队」）；`/team` 查看、`/team off` 关闭。

### 事故与修复（2026-12-16 10:55）：并发 onUpdate 造成重复飞书任务

- 现象：一次写操作任务创建了 40 条同名飞书任务（32 条 dev-test-accept 任务 + 8 条此前 forward-check4 漏网 + 之前已删除的 1 条）。
- 根本原因：`FeishuTaskSync.observe()` 在第一次 `createTask` 返回并写入 `feishuTaskGuid` 之前，被多个流式 `onUpdate` 并发调用，每次都读到 guid 缺失 → 各自调用 createTask。
- 清理：用租户 token 删除 40 条重复任务，仅保留与当前 T-1012 关联的 `033275df-75b3-4c64-8e0c-ee33cc546719`，并重新搜索确认只剩 1 条。
- 修复：`creatingTasks: Map<taskId, Promise<boolean>>` 作 in-flight 去重；同一 local task 并发 observe 返回同一 promise；完成写 `feishuTaskGuid` 后不再创建；新增并发回归测试（3 个并发 observe 仅调用 1 次 createTask）。测试 **27 文件 / 256 通过**，typecheck/build 通过。
- 注：为不打断当前 running 的 T-1012（其驱动着当前 DSH 回复），修复已 build 但未立即重载；待本轮结束后需重载一次才在运行实例生效。

### v8 调研（2026-12-16）：「飞书应用 → 设置 → 应用 → 任务」与会话任务列表

- 用户反馈：通过飞书应用下发的任务在「任务助手 / 我的任务 / 外部任务列表」可见，但在飞书应用窗口的「任务」页不可见；该页空态提示「发送到此会话的任务将展示在这里」。
- 结论：该页是**会话任务列表**（会话右上角 ··· → 任务），只显示**被分享到此会话的任务**（原生任务卡片消息 `msg_type: todo`），不是任务中心/我负责的任务的全集。插件用 Task v2 OpenAPI 创建任务（用户为 assignee，creator 为应用）不会自动出现在会话任务列表。
- 实测：
  - `POST /open-apis/im/v1/messages` 使用 `msg_type: "todo"` + `content {"task_id":"<guid>"}` → HTTP 400，`code 230001 invalid msg_type: todo`（OpenAPI 不支持该客户端专有类型）。
  - Task v2 API 无 share 接口；`origin.refer_resources` 在 create 中被忽略（只读上下文），返回的 origin 不含该字段。
  - lark-cli 亦未支持该类型（上游 issue larksuite/cli#2297、#1927）。
- 可行替代：用户在任务中心打开任务 → 分享 → 选择 dsh-feishu 会话（或应用会话 ··· → 任务 → 查看更多 → 选择任务 → 分享），之后即出现在该会话的任务列表；`/task <id>` 已附 AppLink，插件回复里的任务链接可直接打开。
- 期间创建的 3 条「可见性测试」任务已全部删除（8d1db901…、b2be250d…、82062b13…）；T-1012 及其余任务不受影响。
- 未改动插件逻辑（仅清理与调研）。

## v9 增量（2026-12-16 20:10）：切换到桌面端运行中的会话时同步反馈

- 现象：DSH 主会话已在运行（桌面端发起），在飞书 `/use` / `/sessions` / `/projects` 切到该会话只收到切换确认，收不到运行中/完成卡片。
- 根因：`performSessionSwitch` 只更新绑定并挂审批监听，没有订阅该会话已在进行中的 turn；`/stop`、`/steer` 只认 `state.active`（飞书自己发起的 prompt）。
- 实现：
  - `DshAgentRuntime.observeRunning(agent, observer?)`：从 `snapshotEvents()` 找未结束的 `turn/start`，用已有事件恢复 tools/todos/answer/reasoning；订阅 `agent/assistant-stream`（增量文本/思考/tool-call-delta）和 `session/event`（tool/call、tool/result、todo/write、turn/end），返回 `{ initial, startedAt, done, stop }`。只读观察，不调用 followup/prompt。事件源订阅均在结束/stop 时释放。
  - `RunningWatch` 类型 / `AgentRuntime.observeRunning?`；`SessionRouter.startRunningWatch` 在切换成功后对运行中的 agent 启动被动观察：用 `StreamUpdater` + `sendCardToChat` 发 running 卡片（notice「正在同步此会话在 DSH 中运行中的任务」），结束按 completed/cancelled/failed/empty 收尾；无流式时退化为完成后 `sendTextToChat`。
  - 切换/新建时会 stop 旧 watch（卡片显示「已中断 · 仅停止飞书进度同步，DSH 任务未被中断。」的提示，不取消 DSH turn）；shutdown 同样 stop。`/stop`、`/steer`、`handleCardStop` 找不到 `state.active` 时回退到 runningWatches 的 agent，所以对桌面端运行中的任务同样生效。
  - 在 `performSessionSwitch`、`handleWorkspaceSwitch`（自动绑定最新会话）、`createBoundAgent` 等绑定变更处接入 stop/start。
- 测试：新增 `observeRunning` 三条单测（初始恢复/流式/完成、stop 不取消、idle 返回 undefined）与 router 三条（切换运行中会话的卡片流、切走停止但不取消、watched session 的 /stop /steer）；全量 **28 文件 / 275 测试通过**，typecheck/build 通过。
- 实机：用飞书 `/use session-e382981d-…`（当前正在运行的主会话）触发 → 收到「✅ 已切换」+「DSH · 运行中」卡片（notice），卡片 message update_time 随后变化（说明流式 patch 正常）；再 `/use` 回原绑定 → 卡片变为「DSH · 已中断」并写停止同步提示，未取消 DSH 任务。绑定已还原为 session-7c346999-…。

### 发布 / 仓库维护（2026-12-16 晚）

- 包已改名为 `dsh-feishu-link`（用户提交 f3a22f2），补 MIT LICENSE、repository/homepage/bugs/keywords/author 元数据与安装文档（f46490e）；npm 0.1.0 已发布（`npm view dsh-feishu-link` → latest 0.1.0，license MIT；含 0.0.0-stage 占位版本）。
- desktop profile 依赖/bundles/cordis.patch 已从 `dsh-feishu-bridge` 改为 `dsh-feishu-link`，pnpm install + set_bundle 载入，entry active，`/status` 验证 connected。
- 上架 PR（awesome-dsh-plugin）待仓库满 1 天后（2026-12-17 15:27 CST 之后）提交；包名/元数据已就绪。

## v10 增量（2026-12-18 21:25）：DSH 升级后连接自愈

- 现象：DSH 于 16:30 自动更新到 0.3.0-rc.4 重启后，飞书桥插件 active 但 /status 无回复；重建并重载后 connected（诊断时保存了 apply/凭据/连接状态日志，随后已移除）。
- 修复：
  - `src/index.ts`：`waitForStoredSecret` — 当 inline/env 无 secret 时等待凭据服务（每 250ms 轮询，默认最多 10s，可用 `deps.credentialsWaitMs` 调整），避免启动时序导致永久空转。
  - `LarkFeishuTransport.restart()` — 关闭旧 SDK WSClient、新建一个并重新 start；用 `wsGeneration` 让旧客户端的迟到回调失效。`FeishuTransportAdapter.restart?` 可选。
  - `apply` 连接看门狗：`connectionWatchIntervalMs`（默认 30s）检测到 `failed` 时调用 `restart`，指数退避（30s 起，最大 5min）；connected 后重置；cleanup 清理 timer。
  - 兼容测试 seam：`ApplyDependencies.credentialsWaitMs` / `connectionWatchIntervalMs`；fake SDK 支持 `startErrors` 数组。
- 测试：新增 4 条（晚到凭据、失败后 watch 重启且卸载后停止、transport restart 新客户端、旧客户端回调忽略）；全量 **28 文件 / 279 通过**，typecheck/build 通过。构建后实机 /status 收到 connected。
- 版本 0.1.2 已准备发布 npm。

## v11 增量（2026-12-18 21:50）：名称统一、首次绑定欢迎 + 控制台、帮助补充事件

- 名称统一为 `dsh-feishu-link`：`locale/{zh,en}.json` 的 `meta.title`、配置页标题/设置 locale 标签、帮助文本首行；`export const name` 改为 `dsh-feishu-link`；`cordis.patch.yml` 的 bundle row id 从 `feishu-bridge` 改为 `dsh-feishu-link`（本机 desktop profile 的手工覆盖条目同步迁移并备份）。旧版用户升级时需把 profile 中旧 `id: feishu-bridge` 改为 `dsh-feishu-link`，README 已写升级说明。
- 帮助补全：`buildHelpCard` 新增「支持的飞书事件与回调」区块（`im.message.receive_v1` 文本/图片/文件/富文本、`card.action.trigger` 控制台/任务按钮/审批/提问/技能回调；群聊与机器人消息不处理）；无卡片时文本 HELP_TEXT 同样补充。
- 首次绑定引导：
  - `getConsoleSnapshot` 不再要求绑定存在：未绑定也可生成控制台快照（cwd=defaultCwd，项目/会话为未选择）。`/pair` 成功后调用 `requestConsoleUpdate`，首次显示“尚未创建会话”的可 Pin 控制台卡片；`setConsoleMessageId` 对未绑定会话写入占位 binding（cwd=defaultCwd）保存卡片 id，首条消息后 `createBoundAgent` 保留 consoleMessageId 复用同一卡片。
  - `sendWelcomeOnce`：首次成功绑定（`createBoundAgent`、会话切换、项目自动绑定会话）或 `/pair` 成功后发一条欢迎语（提及 /help、常用指令与事件），标记通过 DomainDeliveryStore `welcome:<chatId>` 持久化，避免重复；无 store 时进程内 Set 去重。
  - README 权限补 `im:message.pins:write_only`、`im:message.pins:read`（新用户按文档配置后 Pin 才能成功），并写明只使用两个事件/回调。
- 测试：新增欢迎一次、未绑定 console snapshot、帮助含事件、name 更新；全量 **28 文件 / 281 通过**，typecheck/build 通过。版本 0.1.3 发布 npm。

## v12 增量（2026-12-19 10:50）：`/diag` 诊断指令

- 新文件 `src/diagnostics.ts`：`RecentLogBuffer`（最近 80 条内存日志环）、`captureLogger`（包装已脱敏 logger 记录 info/warn/error）、`readPluginVersion` / `readDshVersion`（从 DSH_INSTALL_DIR 或已解析的 @deepseek-ai/dsh-storage-domain 兄弟 dsh 包读取版本）、`diagnosticReportPath`、`formatDiagnosticReport`。
- 指令：`/diag`（无参数，commands.ts + HELP_TEXT + buildHelpCard 同步），router `handleDiag` 汇总：插件/DSH/Node 版本、连接状态与最近 20 次连接状态变化、streaming/streamThrottleMs/approvalMode/pinConsole/allowUsers、发送者是否在 allowUsers/paired、欢迎标记、binding、live agent 状态/模型/会话标题、队列与等待审批、最近 8 条 task（耗时/摘要/错误）、Gateway 累计计数、最近 80 条脱敏日志。
- 报告写入 `~/.dsh/dsh-feishu-link-diag.json`（优先 DSH_HOME）；飞书回复摘要含报告路径和「把这句话发给桌面端 DSH」的可复制句子。即便飞书回复失败，报告仍会写。
- 环境注入：`DiagnosticsPort` 经 `createBridge` → `SessionRouterOptions.diagnostics`；index 里把 `safeLogger` 再包一层 `captureLogger`，连接状态变化记入 `connectionHistory`；`MessageGateway.statistics()` 新增 accepted/denied/duplicate/ignored 计数。
- 测试：commands `/diag` 及多余参数、help 卡片、gateway 计数、router /diag 摘要+报告写入（含无 writer 降级）、plugin-lifecycle 端到端（DSH_HOME 临时目录验证生成 JSON 且不泄漏 secret）。全量 **28 文件 / 287 通过**，typecheck/build 通过。
- 实机验证（0.1.3 + rc.4 重载后）：飞书 `/diag` 收到 1644 字诊断回复，报告写入 `C:\Users\zxtech\.dsh\dsh-feishu-link-diag.json`（7387 bytes，pluginVersion=0.1.3、dshVersion=0.3.0-rc.4）。
- README（中英）新增「排查：/diag」章节与指令表；版本 0.1.4 发布 npm。

## v13 增量（2026-12-19 14:30）：0.2.0 —— 扫码绑定默认 + 可观测性/可靠性/UX

- **扫码绑定（默认体验）**：新文件 `src/connection/app-registration.ts`（`FeishuAppRegistrationFlow`）实现飞书开放平台 PersonalAgent 应用注册 device flow：POST accounts.feishu.cn/oauth/v1/app/registration（action=begin / poll，archetype=PersonalAgent，auth_method=client_secret），用 `qrcode` 生成 PNG dataURL；处理 authorization_pending/slow_down/access_denied/expired_token/网络错误/Lark 租户。config-rpc 新增 `registration.begin/status/cancel`，owner-only；status 返回 ok 时由 host `saveConfig({appId, appSecret})` 写入（secret 不进 RPC 响应）并触发重载。设置页「连接飞书」分两个 tab：默认「扫码绑定（推荐）」（生成二维码/备用链接/倒计时/取消/成功等待重连）与「手动配置 AppID/AppSecret」（原字段 + 凭据引用名 + 保存并连接）。RPC 侧可回退（registration deps 可选）。
- **持久化日志**：`RotatingLogFile`（默认 `~/.dsh/dsh-feishu-link.log`，1 MiB → `.1`），`captureLogger(logger, buffer, sink)` 同步写内存环和文件；`apply` 用其包裹已脱敏 safeLogger。配置页新增「健康与诊断」：插件版本、日志路径、最近 8 条 warn/error。`ConfigRpcSnapshot` 增 pluginVersion/logFile/recentLogs。
- **看门狗**：新增 `connectionStartingTimeoutMs`（默认 60s），starting 超时也会按退避重启；状态日志区分 stuck in starting/failed。
- **Task 同步**：`taskSyncHttpStatus` / `isPermanentTaskSyncError` 识别 400/403/404/410/422 永久错误，`finalize` 更新或评论永久失败时设置 `feishuTaskClosedAt` 并 info 日志，不再每次 reconcile 重试（测试模拟 404 for update/comment 与 500 可重试）。
- **通知去重**：`finalizeTrackedTask` 新增 `notify?: boolean`；流式卡片路径传 `notify:false`，不再额外发「任务完成」通知卡（无流式仍发）。
- **持久去重**：`DedupeCache` 支持 `onAccept` 与 `restore`；新文件 `src/gateway/persistent-dedupe.ts` 用 `deliveries` 表 `dedupe:` 前缀（deliveredAt 存 expiry）加载/写回；index 在打开 domain 后建立并传给 createBridge → MessageGateway。TTL 10 分钟。
- **队列保护**：每聊天最多 20 条未开始普通消息，超过回复「排队已满」；`/stop all`：epoch++ 跳过尚未启动队列、取消活动/观察回合，并回复确认；`/stop` 解析 `all` 参数；help/README 更新。`ChatState.epoch` 初始化。
- **/model 选择卡片**：`/model` 无参数从 DSH `modelController.catalog()` 取可路由模型（DshAgentRuntime.listModels 返回 ModelOffer[]）；`buildModelListCard` 每个模型一枚 `model:select` 按钮（最多 12 个）；`handleModelPick` 切换模型并保留 session 预留/owner 检查；index 增加 `model:select` 卡片回调。`/model provider/model` 旧行为保留。
- **/help**：增加 /diag、/stop all、/model 选择、队列上限与上手示例；中英 README 更新扫码绑定默认流程 + 手动配置模式说明，删除旧 row id 升级说明。
- **测试**：新增 app-registration(5)、persistent-dedupe(2)、diagnostics(2)、plugin-lifecycle starting watchdog、task-sync 永久错误 2、通知去重、队列满、/stop all、/model 卡片、config-rpc registration 等；vitest setupFiles 把 DSH_HOME 指向 temp；覆盖率配置 + @vitest/coverage-v8；`test:coverage` 本地结果 Statements 76.48% / Branches 66.35% / Functions 74.48% / Lines 81.03%；全量 **31 文件 / 305 测试通过**，typecheck/build 通过。
- **CI**：`.github/workflows/ci.yml`（pnpm 11 + Node 24：install --frozen-lockfile、typecheck、test、build、test:coverage、pnpm pack + tarball 断言、upload lcov artifact）。
- 注意：本机加入 qrcode 依赖后 plug in manager `set_plugin` 返回 `restart-required`（package-moved），未重启当前 DSH 实例；新代码的 live 验证需重启后进行。已在单元/集成测试验证。
- 版本 0.2.0 发布 npm。

## v13.1 修正（2026-12-19 14:32）：0.2.1

- 实机探测发现飞书 app registration 的 `action=poll` 在等待用户确认时返回 **HTTP 400** 且 JSON `error:"authorization_pending"`；原 `post()` 对非 2xx 先抛错，导致扫码后首轮轮询被误判为 error。修正：post 不再因非 2xx 抛错，begin 检查 `error`，poll 继续按 error 字段分派（authorization_pending / slow_down / access_denied / expired_token）。新增 HTTP 400 的 authorization_pending/slow_down 测试。
- 真实 begin 端点 + QR 生成 + 首次 poll 已用 Node 直接调用新模块验证：begin 返回 user_code/verification URL（open.feishu.cn/page/launcher?user_code=...），QR dataURL 生成成功；首次 poll 返回 pending。
- 版本 0.2.1 覆盖 npm 上的 0.2.0。

## v14 增量（2026-12-19 16:05）：0.2.2 —— 外部评审问题修复

- **P0 鉴权统一**：`ApprovalHubOptions` 新增可选 `isAllowed(operatorOpenId)`（优先于静态 allowUsers，保留 `allowUsers` 兼容旧测试/调用）；`src/index.ts` 新增统一 `canOperate(openId) = AccessControl(config.allowUsers).isAllowed(openId) || pairing?.isPaired(openId) === true`，同时注入 ApprovalHub、cardActionHandler、diagnosticsPort。之前 `/pair` 动态配对用户点审批卡会被 ApprovalHub 的静态白名单拒绝——已修复并补 ApprovalHub 单测（paired operator 通过 `isAllowed` 审批成功）。
- **P0 依赖范围**：`peerDependencies` 中 `@deepseek-ai/dsh-*` 由精确 `0.3.0-rc.2` 放宽为 `^0.3.0-rc.2`（与 engines.dsh 一致）；`zod` 从 `4.6.6` 放宽为 `^4.6.6`；`devDependencies` 保留精确版本（pnpm-lock 更新 1 行）。
- **P0 配置校验**：`src/config.ts`：appId `Schema.string().pattern(/^$|^cli_[0-9a-f]{16}$/)`（空串表示尚未配置）；streamThrottleMs `.min(100).max(5000)`；approvalTimeoutSec `.min(10).max(3600)`；feishuTaskMaxCompleted `.min(0).max(1000)`。`validateConfigPatch` 同步校验（AppID 格式、超时范围 10–3600、保留数 0–1000）；client 表单加 min/max 属性与前端校验。测试 fixture 里的 `cli_test`/`cli_example` 换成合法 `cli_0123456789abcdef`；config/config-rpc 补越界用例。
- **P1 反馈**：cardActionHandler 现在同步返回飞书 toast（`{ toast: { type, content } }`）：approval 成功→success「已提交审批」，已处理/过期→warning；task:stop「正在停止任务…」、session:new/session:use/session:list/project:*、skill:use「已选择技能…」、model:select「正在切换模型…」、console:refresh。transport 原本已把 onCardAction 返回值回传 SDK。
- **P1 资源回收**：保存 `user-questions/request` 的 disposer（函数或 `{dispose()}`），在 cleanup 中显式调用并清空；新增 `questionEventDisposer` 变量。
- **P1 反向索引**：新文件 `src/store/session-chat-index.ts`（`createIndexedBindingStore`）：包装 BindingStore，`put` 后维护 sessionId→chatId 映射；index.ts 的 automationObserver.findChatBySession 与 user-questions 监听改用它（不再遍历 store.entries）。新增 tests/session-chat-index.test.ts（2 条）。
- **未做/保留**：apply() 里 waitForStoredSecret 仍可能 blocked 最长 10s（需较大结构调整）；cardActionHandler 仍为单个大函数（if/else 链未拆成 dispatch table）；无 GitHub Release 流程。另 0.2.0 已做持久化去重/队列上限/流式卡片完成通知去重等。
- 测试：**32 文件 / 314 通过**；覆盖率 Statements 76.83% / Branches 66.63% / Functions 74.67% / Lines 81.34%。版本 0.2.2 发布 npm。

## v15 增量（2026-12-19 16:55）：0.3.0 —— 非阻塞启动、卡片分发重构、Agent 产出文件回传、发布自动化

- **非阻塞凭据等待（index.ts 重构）**：`apply()` 拆出 `activate(appSecret)`；`apply` 仅做当前可用的 `readStoredSecret`/env 解析，`initialSecret` 存在时直接 await activate；缺失时注册一次 `ctx.effect` 后立即返回，由 `setInterval(250ms, unref)` 在 `credentialsWaitMs`（默认 10s）内后台轮询，凭据出现后 `activate` 并设置 `activated`；到期限仍无凭据则日志报错停止。`cleanup` 变外层（closed、stopCredentialWait、调用 `bridgeCleanup?.()`）；`bridgeCleanup` 在 `activate` 里 `ctx.storageDomain.open` 后立即赋值（不再调用 ctx.effect 两次）。`secretLiterals` 数组由 `createSafeLogger` 共享，晚到 secret 也加入脱敏。删除了旧的 `waitForStoredSecret` 阻塞函数。更新晚到凭据测试（现在断言 apply 返回时 starts=0 然后 waitFor starts=1）并新增「等待中 dispose 不再激活」测试。
- **卡片动作分发重构**：新文件 `src/bridge/card-actions.ts`（`createCardActionHandler`），`Record<string, ActionHandler>` 表覆盖 approval:decide/task:stop/session:new/project:switch/project:new/project:sessions/session:use/project:list/session:list/skill:use/model:select/console:refresh；`question:` 前缀路由；每个 handler 同步返回 toast，异步工作 fire-and-forget + 统一 warn 日志。index.ts 删除 90 行 if/else 链及 CARD_ACTION_TOASTS，只传依赖。新增 tests/card-actions.test.ts（3 条：路由+toast、approval/question、未知动作/非授权）。
- **Agent 产出文件自动回传**：新文件 `src/renderer/produced-files.ts`：`extractProducedFilePaths(events,{baselineSeq,turn})` 从 tool/call（write/edit/apply_patch 等写文件工具）参数解析 file_path/path 与 apply_patch 的 Add/Update/Move to 标记；`isShareableArtifact` 只保留 docx/xlsx/pptx/pdf/md/txt/csv/html/svg/图片/zip 等可交付扩展名，排除源码、配置、点文件、node_modules/.git/.svn/coverage/.venv/__pycache__；`collectDeliverableFiles` 解析相对 cwd、去重、限额（每轮 5 个、单文件 10MB、总计 20MB）并读取；`isImageArtifact` 识别图片。`PromptOutcome` 的 completed/empty 增加可选 `files?: string[]`，`promptOutcomeFromEvents` 写入。Router `sendProducedFiles` 在流式/非流式完成后调用：图片走 `sendImage?`（MessagingPort 新增可选）否则 `sendFile`，失败只 warn。新配置 `autoSendFiles`（默认 true）横跨 config.ts / config-rpc.ts / index.ts / bridge.ts / session-router.ts / client 设置页 checkbox；测试：produced-files.test.ts 6 条、session-router-m2 自动发送（流式+非流式+关闭开关）3 条。
- **发布自动化**：新 `CHANGELOG.md`（0.1.0–0.3.0 全量）；`scripts/release-notes.mjs`、`scripts/check-release-tag.mjs`、`scripts/release.mjs`；`.github/workflows/release.yml`（push tag v* → 校验 tag=package version、CHANGELOG section 存在、typecheck/test/build → gh release create/edit 用 CHANGELOG 节作为 release notes，带 compare 链接）；package.json scripts `release`/`release:notes`；files 添加 CHANGELOG.md。README 中英补充自动回传、非阻塞启动、发布流程；已知限制更新（去重已持久化、自动回传范围）。
- 测试：全量 **34 文件 / 327 条**；typecheck/build 通过。版本 0.3.0 → npm publish → git tag v0.3.0 → push → 检查 GitHub Actions Release。

## v15.1 修复（2026-12-19 17:15）：0.3.1

- 用户实测「把电脑里的图片随机给我发一张」：Agent 没有用 write/edit/apply_patch 写文件，只用 pwsh 从 `C:\Users\zxtech\Pictures` 随机选了已有图片 `Clip@1x.png` 并在最终回答写了 `![随机图片](<C:\Users\zxtech\Pictures\Clip@1x.png>)`。由于 0.3.0 的自动回传只识别写文件工具参数，没有发送图片；同时飞书卡片把 Markdown 图片本地路径当作无效 image_key，patch 返回 HTTP 400（code 230099），卡片停在「运行中」，最终回答丢失（T-1018 status 被标 done 但 card 未更新；Feishu task sync 也因 400 标不可达）。
- 修复 1（produced-files.ts）：新增 `extractReferencedArtifactPaths(text)` 解析最终回答里的 Markdown 图片（`![alt](path)`、尖括号、可选 title、file:// 前缀）与绝对路径的本地文档链接（`[label](<D:\...>)`），过滤 http/data/mailto 和源代码/相对普通链接；Router 新增 `collectProducedCandidates(outcome)` 把 `outcome.files` 与引用路径合并后交给 `sendProducedFiles`（`sendImage` 发图片，否则 `sendFile`）。
- 修复 2（card-builder.ts）：新增 `sanitizeCardMarkdown(text)` 把 Markdown 图片替换为 `🖼 alt（target）`，buildTaskCard 的 answer 与 reasoning 都经过它，避免飞书卡片 image_key 校验 400。
- 修复 3（stream-updater.ts + session-router.ts）：StreamUpdater 新增 `lastFlushSucceeded` getter（记录最近一次 patch 是否成功）；completed 后若为 false，router 用 `sanitizeCardMarkdown(answerText)` 走 `this.reply(...)` 发纯文本兜底，不再丢回答。
- 测试：新增 extractReferencedArtifactPaths（含 URL/源码/相对图片）、sanitizeCardMarkdown + buildTaskCard 不残留 `![`、router「回答引用本地图片→sendImage」「最终卡片 patch 失败→纯文本兜底」；RichMessaging 增加 sendImage/images 跟踪；原有图片文件自动发送测试改为断言 images 数组。**34 文件 / 331 测试通过**。
- 版本 0.3.1 发布 npm，tag v0.3.1 推送触发 release workflow。
