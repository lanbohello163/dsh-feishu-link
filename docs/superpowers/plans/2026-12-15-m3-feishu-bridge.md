# `dsh-feishu-bridge` M3 Implementation Plan

**Goal:** 完成 DESIGN.md 阶段 5–6（暂不上架 npm / 插件市场）：任务追踪与指令、长任务主动通知、`ctx.feishuBridge.sendMessage`、卡片 429 退避、重连与优雅退出验证、文档与自动化测试。

## Tasks

- [x] 任务表 schema 与 DomainTaskStore；TaskManager 短 ID、持久化、重启用编号续接、审批等待状态。
- [x] 解析并处理 `/tasks`、`/task <taskId>`，校验聊天归属。
- [x] SessionRouter 记录任务 running/done/failed/cancelled，超长/失败在阈值后主动发送汇总卡片。
- [x] ApprovalHub 审计回调同步任务 waiting_approval/running 状态。
- [x] 扩展 `ctx.feishuBridge.sendMessage(targetChatId, content)` 并测试。
- [x] StreamUpdater 对 429/限流卡片 patch 做 500ms→1s→2s 指数退避。
- [x] 更新 README/中英文元信息并完成测试、类型检查、构建、桌面端加载与真实飞书任务验证（真实 /tasks 消息由用户触发后确认）。

## Verification record

- `pnpm test`: 21 files / 166 tests passed.
- `pnpm typecheck` / `pnpm build`: passed (`lib/index.js` M3 94.75 KB).
- Desktop profile: `include:feishu-bridge` reloaded with `application=applied`, `enabled=true`, `fiberPhase=active`; existing Storage Domain v1 data opened successfully with the new `tasks` table.
- Live Feishu: direct API text notice delivered; M2 card/file permissions remain valid. Real `/tasks` and `/task T-1000` output will be confirmed after the user sends the next task message.
