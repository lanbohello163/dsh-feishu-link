# `dsh-feishu-bridge` M1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `test-driven-development` task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 交付可安装到 DSH 0.3.0-rc.2 的飞书长连接桥插件，完成阶段 0–2：白名单/去重、私聊文本收发、真实 Agent 回复、持久会话恢复和斜杠指令。

**Architecture:** `BridgeService` 管编排；`FeishuTransport` 隔离飞书 SDK；`DshAgentRuntime` 隔离 DSH Agent API；`SessionRouter` 按 `chatId` 串行执行普通消息，但立即处理 `/stop` 与 `/steer`；`DomainBindingStore` 用 `ctx.storageDomain` 持久化 `chatId → sessionId/cwd`。`apply()` 只做 Cordis 生命周期接线。

**Tech Stack:** TypeScript、tsup、Vitest、`@deepseek-ai/cordis`、`@deepseek-ai/schemastery`、`@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-storage-domain`、`@larksuiteoapi/node-sdk`、zod。

**Spec:** [DESIGN.md](D:/projects/dsh-feishu-bridge/DESIGN.md)

## Global Constraints

- 包名 `dsh-feishu-bridge`；Cordis 条目 ID `feishu-bridge`；ESM；DSH 引擎范围 `>=0.3.0-rc.2`。
- 仅支持飞书国内版（`Domain.Feishu`）与单聊文本；白名单为空时拒绝全部并记录 `open_id`。
- 去重键包含 `event_id` 与 `message_id`，TTL 10 分钟，内存 LRU。
- 事件回调必须立即返回；飞书/Agent 慢操作不得阻塞接收回调。
- 同一 `chatId` 普通消息串行；`/stop`、`/steer` 不排在长任务后面。
- 绑定必须经 Storage Domain 持久化，重启后先解析/恢复原 Session，不丢失上下文。
- `/cwd`、`/new <目录>` 必须做规范化并限制在 `defaultCwd`（或配置的 `allowedWorkspaces`）内。
- App Secret 优先从 `appSecretEnv` 指定的环境变量读取，日志不得输出密钥。
- 未提供 `appId`/Secret 时插件仍可加载、启停，但不得发起连接，并给出明确配置提示。

## Review Focus

1. 回调里 `await` 路由/Agent 导致超时 → 测试用永不结束的 handler 验证接收耗时。
2. 运行中 `/stop` 被普通消息队列挡在后面 → 测试以不放行的 prompt 验证中止立即调用。
3. `/cwd ..` 或符号链接逃出允许目录 → 测试 `..` 穿越与真实路径校验。
4. 重启后 sessionId 存在但已冷 → 测试先 `resolveAgent`/resume 再 `followup`。
5. 取消后误把上一轮助手文本当本轮结果 → 测试按本轮事件基线提取并识别 `turn/end`。

---

### Task 1: Bundle、配置与脚手架

**Files:** `package.json`, `tsconfig.json`, `tsconfig.build.json`, `tsup.config.ts`, `vitest.config.ts`, `cordis.patch.yml`, `src/config.ts`, `src/index.ts`

- [x] 写配置测试：默认值、白名单数组、环境变量名、校验。
- [x] 先跑测试确认模块缺失而失败。
- [x] 建 tsup/tsc 构建、bundle patch、ESM exports、locale/icon 导出。
- [x] 构建并确认 `lib/index.js` 可被 Node 导入。

### Task 2: 连接事件解析、白名单、去重与快速门面

**Files:** `src/connection/event-parser.ts`, `src/connection/feishu-transport.ts`, `src/gateway/dedupe.ts`, `src/gateway/access-control.ts`, `src/gateway/gateway.ts`

- [x] 写失败测试：文本私聊解析、拒非 p2p/非文本/机器人；TTL/LRU/复合键；空名单拒绝并记录 open_id；handler 挂起时 `accept()` 仍同步返回。
- [x] 实现最小纯逻辑；测试转绿。
- [x] 用实际 SDK 类型实现 `LarkFeishuTransport`，仅做薄封装。

### Task 3: 指令解析与工作目录策略

**Files:** `src/router/commands.ts`, `src/router/workspace-policy.ts`

- [x] 写失败测试：全部指令、空参数、`provider/model`、含空格 Windows 路径、未知指令。
- [x] 写失败测试：允许根目录/子目录、拒绝 `..`、拒绝不存在路径、拒绝根外绝对路径。
- [x] 实现解析器与真实路径策略，测试转绿。

### Task 4: 持久化与会话路由

**Files:** `src/store/domain.ts`, `src/store/binding-store.ts`, `src/router/session-router.ts`

- [x] 写失败测试：同一聊天第二轮用同一 Session 并先恢复；重启（新 Router 共享 Store）继续原 Session；状态写入 store。
- [x] 写失败测试：队列串行、/stop 与 /steer 立即执行、/new /cwd /use /model /status /sessions /help 行为与忙碌保护。
- [x] 实现 domain、store 适配与 Router，测试转绿。

### Task 5: DSH Agent 适配与结果提取

**Files:** `src/bridge/dsh-agent-runtime.ts`

- [x] 写失败测试：优先 `sessionController.create/resolveAgent`；无 controller 回退 `agents.create/resume`；消息 source 含 chatId/messageId；按本轮基线提取最后文本；识别 completed/cancelled/error/empty。
- [x] 实现适配与纯函数提取；测试转绿。

### Task 6: 生命周期、文档与本地加载验证

**Files:** `src/index.ts`, `src/bridge/bridge.ts`, `README.md`, `README.zh.md`, `locale/{en,zh}.json`, `icon.svg`

- [x] 写端到端测试：原始事件→白名单/去重→贴表情→创建 Agent→followup→回复；重复消息不二次执行；非白名单不执行。
- [x] 实现 Cordis 生命周期、连接启动/关闭、Secret 解析、日志脱敏；测试转绿。
- [x] 补全中英文文档与原创图标。
- [x] 运行 `pnpm test`、`pnpm typecheck`、`pnpm build`；检查打包文件清单。
- [x] 安装到 desktop profile 并用 live inspect 验证条目/配置；记录因缺少真实应用凭据而未验证的真实飞书收发。

## Verification record

- `pnpm test`: 15 files / 125 tests passed.
- `pnpm typecheck`: passed.
- `pnpm build`: ESM bundle + declarations built under `lib/`.
- Desktop profile: `include:feishu-bridge` installed, enable/disable round trip applied, restored `enabled=true` / `fiberPhase=active`, profile reload `application=applied`.
- Independent read-only review: no blocking or high-risk residual in the reviewed scope.
- Not verified on this machine: real Feishu WebSocket handshake / API permissions and a real Desktop restart resuming a persisted DSH Session, because no Feishu app credentials were supplied and no real model turn was driven.
