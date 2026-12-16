# `dsh-feishu-bridge` M2 Implementation Plan

**Goal:** 在 M1 基础上完成 DESIGN.md 阶段 3–4：JSON 2.0 流式卡片、卡片按钮、图片/文件/富文本入站、图片/文件出站、长输出转文件，以及飞书交互式工具审批。

**Architecture:** 保持 `FeishuTransport` / `SessionRouter` / `DshAgentRuntime` 的隔离。新增 `renderer/card-builder.ts`（纯卡片 JSON 2.0 构造）、`renderer/stream-updater.ts`（节流 patch 与终态收束）、`renderer/media.ts`（附件路径与长文文件）、`approval/approval-hub.ts`（按会话的审批状态机与卡片回调）。AgentRuntime 通过可选的 `PromptObserver` 转发流式帧与工具事件，通过 `approvalHandler` 在本次桥接回合的 `agent.ctx` 上拦截 `approval/request` waterfall。

**Global constraints:** 卡片节流默认 400ms；审批超时默认 120s 自动 rejected；审批按钮必须验证 operator open_id 白名单；路径仍经 WorkspacePolicy；真实超长输出自动上传 `.md` 文件；保留 M1 行为与 126 个回归测试。

## Tasks

- [x] 卡片与审批卡片纯构造器、流式节流更新器测试先行并实现。
- [x] 入站消息解析扩展（image/file/post）与附件下载；卡片回调解析；传输层 `replyCard/patchCard/sendFile/download` 方法测试先行并实现。
- [x] ApprovalHub 状态机：卡片推送、白名单、允许一次/拒绝、超时、取消信号、重复点击、审计日志。
- [x] DshAgentRuntime `PromptObserver` 流式/工具/思考快照、`approval/request` waterfall 接线。
- [x] SessionRouter 卡片流式回合、停止/新会话按钮、媒体附件路径提示、长输出转文件、降级路径。
- [x] 插件配置与生命周期接线、README/locale 更新、全量测试/typecheck/build、桌面端加载与真实飞书卡片/文件联调。

## Verification record

- `pnpm test`: 20 files / 155 tests passed.
- `pnpm typecheck`: passed.
- `pnpm build`: ESM bundle + declarations built under `lib/`.
- Live Feishu OpenAPI: JSON 2.0 card create returned success; card patch returned success; Markdown file upload returned a file key; application info confirms `card.action.trigger` long-connection callback and scopes `im:message:update`, `im:resource`.
- Desktop profile: `include:feishu-bridge` reloaded with `application=applied`, `enabled=true`, `fiberPhase=active`.
- User-interactive click on a live card button and a live streaming Agent run still require a Feishu user action; the code paths are covered by fake transport/runtime and SDK-dispatcher tests.
