# Changelog

本文件记录 dsh-feishu-link 的公开变更。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [SemVer](https://semver.org/lang/zh-CN/)。每个版本在 `CHANGELOG.md` 中对应一个 `## [x.y.z]` 小节，
发布工作流会把它提取为 GitHub Release 的说明。

## [0.3.6] - 2026-12-30

### Added — DSH 0.4.1 PTC (agent mode) support
- **跟踪 `run_code` 内嵌套工具调用**：DSH 0.4.1 起 Web/桌面端新会话默认使用智能体模式（`ptc`），工具在 `run_code` 程序内调用，会话日志记录为 `tool/ptc-dispatch-start` / `tool/ptc-dispatch`（参数为对象、无 `turn` 字段），不再有 `tool/call` 记录。飞书运行卡片现在会显示 `run_code`（用模型给出的 `description` 作为摘要）及其内部 `write`/`edit`/`apply_patch`/`read`/`bash`/`pwsh` 等工具的状态（running/completed/failed）；`prompt()` 期间新增 `session/event` 监听，程序运行过程中即可更新卡片，不必等下一次助手流式输出；`observeRunning()` 跟随桌面端回合时同样支持。
- **产出文件自动回传**：`extractProducedFilePaths` 除 `tool/call` 外也识别已结算的 `tool/ptc-dispatch`（对象参数，成功写入才计入），支持 `baselineSeq`/`turn`（通过父 `run_code` 调用归因）与 `apply_patch`；PTC 会话里 `write`/`edit`/`apply_patch` 产出的文件会继续按 `autoSendFiles` 自动发回。
- **飞书 Task v2 修改类工具识别**：进展里的嵌套工具名会进入 `FeishuTaskSync`，`syncMutationTasks: true` 时 `write`/`edit`/`apply_patch`/`bash`/`pwsh` 仍能触发任务同步。
- **嵌套工具审批参数摘要**：`findToolArguments` 同时从 `tool/ptc-dispatch-start` / `tool/ptc-dispatch` 按 `subCallId` 读取参数，审批卡片可显示 `argumentsSummary`；`run_code` 的审批摘要使用 `description`。
- 旧会话（`standard`/传统模式）的 `tool/call`、`tool/result` 路径保持不变。

### Changed — DSH 0.4.1-alpha.1 compatibility
- devDependencies 升到 DSH `0.4.1-alpha.1`（`@deepseek-ai/dsh-*` 0.4.1-alpha.1、cordis `~4.3.1-alpha.1`、schemastery `~3.21.1-alpha.1`），`pnpm typecheck` 针对 0.4.1-alpha.1 类型包通过。
- `engines.dsh` 增加 `^0.4.1-alpha.1`；`dsh-*` peerDependencies 同步增加 `^0.4.1-alpha.1`，cordis/schemastery peer 范围增加 `~4.3.1-alpha.1` / `~3.21.1-alpha.1`（DSH 自身用 `includePrerelease: true` 判定，原范围在 0.4.1-alpha.1 上也能加载）。
- 验证：`pnpm typecheck` 通过、`pnpm test` 360 条通过（新增 6 条 PTC 用例）、`pnpm build` 通过；在 DSH `0.4.1-alpha.1` 上插件 loaded、工具正常；用 `muse-headless` 实测 PTC headless 的 `final` 事件仍正常（`dsh-muse-link` runner 无需改动）。

## [0.3.5] - 2026-12-27

### Changed — DSH 0.4.0-rc.1 compatibility
- **TS 类型映射声明迁移**：DSH `0.4.0-alpha.3` 起 `MessageSourceMap` 等 LLM 映射表条目要在 `@deepseek-ai/dsh-llm/types` 上声明，不再用包根入口（同一次编译里对两个模块名都有声明时 TypeScript 可能丢弃其中一组）。`src/bridge/dsh-agent-runtime.ts` 的 `declare module '@deepseek-ai/dsh-llm'` 已改为 `declare module '@deepseek-ai/dsh-llm/types'`；`createUserMessage` 等仍从 `@deepseek-ai/dsh-llm` 导入。**仅类型检查受影响，运行时/会话日志不变**。
- devDependencies 升到 DSH `0.4.0-rc.1`（`@deepseek-ai/dsh-*` 0.4.0-rc.1、cordis ~4.3.0、schemastery ~3.21.0）以对当前 DSH 类型做 typecheck；peerDependencies 增加 `~4.3.0` / `~3.21.0` 兼容范围（`engines.dsh` 无需改动：`^0.3.0-rc.2 || ^0.4.0-alpha.1` 已匹配 0.4.0-rc.1）。
- 验证：`pnpm typecheck` 通过（针对 rc.1 类型包）、`pnpm test` 354 条通过、`pnpm build` 通过；在 DSH `0.4.0-rc.1` 上插件 loaded、工具正常。

## [0.3.4] - 2026-12-25

### Fixed — `ask_user_question` no longer locks the Desktop UI
- 新增 `questionMode` 配置（`race` / `feishu-first` / `desktop`，**默认 `race`**）。旧版插件用 `prepend` 监听 `user-questions/request` 后不调用 `next()`，绑定会话的提问只出现在飞书，Desktop 的提问弹窗收不到、输入被锁——用户看到「飞书一问，桌面端就操作不了」。
- `race`：飞书卡片与 Desktop 提问 UI 并行，**先提交的有效答案生效**。Desktop 先答 → 飞书卡片改成「已在桌面端回答」并去掉按钮（`QuestionCardState.answeredOnDesktop`）；飞书先答 → agent 立即继续，Desktop 的等待不再阻塞。Desktop 答案与问题 id 不匹配或没有 Desktop 应答者时忽略，仍由飞书卡片回答；飞书卡片发不出去时回退到 Desktop 答案。
- 飞书先答时还会**主动取消 Desktop 那条已转发的提问**（`dismissDesktopQuestion`：经 `ctx.get('typertGateway')` 的内部 `pendingRemoteEvents` / `cancelRemoteEvent` 对该 agent 的 `user-questions/request` 事件发 cancel 帧），Desktop 客户端收到后中止该请求的 signal，提问卡片自动移除——不需要用户再点或刷新。Desktop 先答时该事件已 settle，这里是 no-op。若未来 DSH 改了这些内部字段名，会自动降级为不影响回答（只记一条 `desktop request dismissed=false` 日志）。
- `feishu-first`：保持旧行为（仅飞书）；`desktop`：完全不接管、只交给 Desktop。
- 新增 `src/questions/question-listener.ts`（可单测的 waterfall 监听器工厂）+ `tests/question-listener.test.ts`；扩展 `tests/question-broker.test.ts`（race 各分支）；配置页增加「提问模式」下拉；README/配置快照/诊断环境加入 `questionMode`。
- 说明：旧版固定等同于 `feishu-first`；`approvalMode` 不在此变更内（仍默认 `feishu-first`）。

## [0.3.3] - 2026-12-24

### Fixed — DSH 0.4 compatibility
- **支持 DSH `0.4.0-alpha.1`**：`engines.dsh` 由 `^0.3.0-rc.2` 放宽为 `^0.3.0-rc.2 || ^0.4.0-alpha.1`，peer 依赖范围同步放宽（0.4 起 `@deepseek-ai/dsh-*` 为 `0.4.0-alpha.1`、cordis 为 `4.2.2-alpha.3`、schemastery 为 `3.20.2-alpha.3`）。此前旧范围不匹配 0.4，DSH 升级后会跳过整个 bundle：插件页仍显示「已启用」，但飞书连接、配置和工具都没有加载。
- **适配 DSH 0.4 workspace 存储域 v3**：`Workspace.path` 已移除，工作区目录改为 `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)`。`createAgent`、`listWorkspaces`、`ensureWorkspace`、`attachSessionToWorkspace`、`listSessions` 统一通过兼容读取取得目录；0.4 优先用 `workspaceRegistry.resolveByPath(cwd)` 做目录匹配（可处理符号链接/短路径），0.3 继续读 `workspace.path`。
- 新增 DSH 0.4 形态（无 `path`、`defaultEnvironmentId` + `environments.mainDirectory`、`resolveByPath`）的单元测试；测试 333 条通过。

## [0.3.2] - 2026-12-19

### Fixed
- `extractReferencedArtifactPaths` 现在在 Linux/macOS 上也能识别 Windows 盘符与 UNC 绝对路径（`isAbsoluteLocalPath`），修复 0.3.1 的发布工作流在 Linux runner 上测试失败的问题（0.3.1 因此未生成 GitHub Release，由 0.3.2 取代）。

## [0.3.1] - 2026-12-19

### Fixed
- **本地图片引用导致回答卡片 400**：Agent 在最终回答里使用 Markdown 图片语法引用本地图片（如 `![随机图片](<C:\Users\...\Clip@1x.png>)`）时，飞书卡片会把它当作无效 `image_key` 返回 HTTP 400，回答卡片停在「运行中」且最终文字丢失。现在渲染卡片前会把 Markdown 图片转换为可读文字（`🖼 alt（path）`）。
- 终态卡片 patch 仍然失败时，自动改为发送纯文本回复，保证最终回答不再丢失。
- **「随机发一张电脑里的图片」类请求**：Agent 没有用写文件工具产出新文件，而是从电脑中选了一张已有图片并在回答里引用——现在也能自动回传。新增 `extractReferencedArtifactPaths` 解析最终回答中的本地 Markdown 图片与绝对路径文档链接（忽略 HTTP 链接、源代码与相对路径的普通链接）。

## [0.3.0] - 2026-12-19

### Added — Agent 产出文件自动回传
- 当一轮 Feishu 发起的对话里 Agent 用 `write` / `edit` / `apply_patch` 等写文件工具产出了**文档、图片或压缩包**时，回合结束后自动把这些文件发回原聊天。
- 仅自动发送可交付类型（`md` / `txt` / `pdf` / `doc(x)` / `xls(x)` / `ppt(x)` / `csv` / `html` / `svg` / 图片 / `zip`）；源代码、配置、点文件、`node_modules`、`.git`、`coverage` 等一律跳过。
- 更安全的上限：每轮最多 5 个文件、单个不超过 10 MB、总计不超过 20 MB；图片优先用飞书图片消息发送，失败或通道不支持时退回文件消息。
- 新配置项 `autoSendFiles`（默认 `true`），可在设置页关闭。

### Changed — 启动不再被凭据等待阻塞
- `apply()` 只做当前可用的异步解析并立即返回；若 `AppSecret` 仍缺失（credentials 服务尚未挂载），改由 unref 的后台定时器在 `credentialsWaitMs`（默认 10 秒）内等待并自动完成激活。取消/卸载会清理该定时器。
- 凭据晚到后照常完成 logger 脱敏（晚到的 secret 也加入脱敏列表）、存储打开、连接建立。

### Changed — 卡片动作分发重构
- 将 `cardActionHandler` 的 `if / else if` 链拆为 `src/bridge/card-actions.ts` 内的 **action → handler 映射表**（`createCardActionHandler`），每个 handler 同步返回 toast、异步执行动作；`question:*` 前缀仍走前缀分发。
- `index.ts` 只负责组装依赖，卡片动作逻辑可独立单测。

### Added — GitHub Release / 发布自动化
- 新增 `CHANGELOG.md` 与 `scripts/release-notes.mjs`、`scripts/check-release-tag.mjs`、`scripts/release.mjs`。
- 新增 `.github/workflows/release.yml`：推送 `v*` 标签时校验标签与 `package.json` 版本一致、跑 typecheck/test/build，并从 CHANGELOG 自动创建 GitHub Release。
- 新增 `pnpm release <version>`：本地执行版本写入 → 测试/构建 → 提交 → 打标签 `v<version>` → 推送，并发布 npm。
- 之前所有版本补齐 CHANGELOG 小节。

## [0.2.2] - 2026-12-19

### Fixed
- `/pair` 动态配对用户点击工具审批卡片时会被 `ApprovalHub` 的静态白名单拒绝：现在统一为 `canOperate = allowUsers || pairing.isPaired`，同时用于消息、卡片动作、诊断与审批按钮。
- 配置校验补齐：`appId` 必须是空或 `cli_`+16 位十六进制；`streamThrottleMs` 100–5000；`approvalTimeoutSec` 10–3600；`feishuTaskMaxCompleted` 0–1000（Schema、RPC、设置页三处一致）。
- `peerDependencies` 中 `@deepseek-ai/dsh-*` 从精确 `0.3.0-rc.2` 改为 `^0.3.0-rc.2`；`zod` 改为 `^4.6.6`，避免 DSH 小版本升级即报 peer 冲突。

### Added
- 卡片按钮回调同步返回飞书 `toast`（审批已提交/已过期、正在停止任务、切换项目/会话/模型等）。
- 反向索引 `createIndexedBindingStore`：sessionId → chatId 查询不再线性遍历 bindings。
- `user-questions/request` 监听器的 disposer 在 cleanup 中显式释放；`AccessControl` 实例复用。

## [0.2.1] - 2026-12-19

### Fixed
- 飞书扫码应用注册轮询在等待用户确认时返回 HTTP 400 + `authorization_pending`；之前被当作错误，现在正确视为 pending（含 `slow_down` 退避）。

## [0.2.0] - 2026-12-19

### Added
- **扫码绑定（默认）**：设置页「连接飞书」默认用飞书扫码创建/绑定应用（开放平台 PersonalAgent 应用注册 device flow），自动保存凭据并重载；保留「手动配置 AppID / AppSecret」模式。
- 持久化滚动日志 `~/.dsh/dsh-feishu-link.log`（1 MB 轮转），设置页「健康与诊断」显示插件版本、日志路径与最近告警。
- 入站去重持久化到 `deliveries` 表（重启后 10 分钟 TTL 内仍能屏蔽重复投递）。
- `/model` 无参数显示模型选择卡片（来自 DSH 可路由模型目录）。
- 每聊天最多排队 20 条普通消息；新增 `/stop all`。
- `.github/workflows/ci.yml`、`vitest` 覆盖率脚本与 `@vitest/coverage-v8`。
- README 中英文补充扫码绑定默认流程与 `/diag` 使用说明。

### Changed
- 设置页新增「健康与诊断」；`/help` 增加事件说明与上手示例。
- 流式卡片已展示最终结果时不再额外发送「任务完成」通知卡。
- 看门狗也会重启卡在 `starting` 超过 60 秒的连接。
- Feishu Task 同步遇到 400/403/404/410/422 永久错误标记结束，不再每次启动重试。

## [0.1.4] - 2026-12-19

### Added
- `/diag` 诊断指令：回复摘要并写入 `~/.dsh/dsh-feishu-link-diag.json`，供桌面端 DSH 排查。
- 报告包含版本、连接历史、配置摘要、绑定、任务、网关计数与最近脱敏日志。

## [0.1.3] - 2026-12-18

### Added
- 首次绑定引导：`/pair` 后立即发送可 Pin 的「DSH 控制台」卡片；首次成功绑定会话发送一次欢迎语（持久化去重）。
- `/help` 与 README 补充支持的飞书事件与回调。
- README 补充 Pin 所需权限（`im:message.pins:write_only`、`im:message.pins:read`）。

### Changed
- 中英文 locale、设置页标题、帮助文本与 bundle 行 id 统一为 `dsh-feishu-link`。

## [0.1.2] - 2026-12-18

### Fixed
- DSH 启动/升级后连接自愈：凭据服务晚就绪时等待并重读 AppSecret；连接进入 `failed` 终态时看门狗按退避重启 WebSocket 客户端；忽略旧客户端迟到回调。

## [0.1.1] - 2026-12-17

### Fixed
- 切换到正在运行（如桌面端发起）的会话时，流式同步进度与结果卡片。

## [0.1.0] - 2026-12-16

### Added
- 首个发布：飞书单聊 ↔ DSH 会话桥接、流式卡片、图片/文件入站、工具审批、提问选项卡、技能、任务跟踪与飞书 Task 双向同步、智能体团队、自动化通知、可视化配置页、配对绑定（`/pair`）。
