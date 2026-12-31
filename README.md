# dsh-feishu-link

English | [中文](README.zh.md)

A DeepSeek Harness (DSH) Host plugin that bridges **Feishu China one-to-one chats** and local DSH agents over Feishu's outbound WebSocket long connection. No public IP, domain, or tunnel is required.

## Features

- Feishu `im.message.receive_v1` over the official `@larksuiteoapi/node-sdk` long connection, using the Feishu China domain.
- Allowlist by `open_id`; an empty `allowUsers` denies every sender and logs the visitor's `open_id` so it can be added safely.
- In-memory TTL/LRU deduplication by `event_id` and `message_id` (10 minutes), with an immediate non-blocking event callback.
- Text-only p2p prompts: when a queued message begins processing, add an `OnIt` reaction, create or resume a DSH session, call the real Agent, and reply with its final text.
- Standard DSH Workspace-backed sessions: new sessions join a registered DSH project through `ctx.workspaceRegistry` + `sessionController.create({ workspaceId })`, so they appear in the Desktop project sidebar. `sessionQuery` + controller listings provide cold/hot history with titles, project, update time, and running state.
- `/projects` (alias `/ws`) returns a project picker card. Each project has **Switch project**, **View sessions**, and **New session** buttons. Switch binds the most recently active non-archived session (or stores only `{ workspaceId, cwd }` for an empty project and creates the standard session on the first real message); View is read-only; New switches to that project and clears `sessionId` so the next message creates a fresh standard session.
- `/sessions [all]` returns a session picker card: current project's 10 most recent, or the global 10 with `all`; rows show title, project, update time, running/archived state, and a **Switch** button. Without a bound project it prefers the project at `defaultCwd` with sessions, then falls back to global recent. More than 10 sessions shows the total and the `/use <sessionId>` hint.
- Persistent `chatId → { workspaceId, sessionId?, cwd }` bindings in the `feishu_bridge` Storage Domain, so a restart resumes the same DSH conversation. An empty `sessionId` means "project selected, session will be created lazily".
- A per-chat FIFO queue for ordinary prompts; `/stop` and `/steer` are handled immediately instead of waiting behind a long task.
- At most one chat in the bridge drives a given DSH Session at a time, and replies are attributed to the submitted `UserMessage.id` rather than whichever turn happened to finish last.
- Feishu commands: `/projects` (`/ws`), `/sessions [all]`, `/new`, `/stop`, `/steer`, `/status`, `/diag`, `/use`, `/model`, `/cwd`, `/tasks`, `/task`, `/help`. `/help` is returned as a card.
- Workspace containment for `/new <dir>` and `/cwd <dir>`, including `..` and symlink escape checks.
- JSON 2.0 running cards updated with 400ms coalescing: status + elapsed time, collapsed reasoning, tool call trace, Markdown answer, and **Stop task** / **New session** buttons.
- Switching from Feishu (`/use`, `/sessions`, `/projects`) to a session that is already running in DSH (for example a Desktop-started turn) sends a feedback card that streams existing and new answer/reasoning, tool calls and the DSH todo list, then finishes with the final answer. The watch is passive — no prompt is submitted. Switching away stops the sync without cancelling the DSH turn; `/stop`, `/steer` and the card's **Stop task** button also act on the watched Desktop-run turn.
- Inbound p2p images, files, and rich-text posts are downloaded to `.dsh-feishu-inbox/<messageId>/` inside the session cwd and passed to the Agent as local path hints.
- Answers longer than 6,000 characters are truncated in the card (with a notice) and sent as a complete `.md` attachment.
- Interactive approvals: for the currently bound session, the plugin keeps a persistent agent-scoped `approval/request` answerer on its live `agent.ctx` — including turns started from the Desktop. A root `agent/created` hook attaches the listener when the same session is later resumed. It posts an approval card and waits for a whitelisted **Allow once** / **Reject** click. Timeout (default 120s) rejects safely; cancellation updates the card. `approvalMode` defaults to `feishu-first`; `race` also listens to the Desktop `next()` answerer, ignores `'unavailable'`, and lets the first real decision win. A Desktop win updates the Feishu card to "handled on desktop" and removes its buttons.
- Audit log lines for task start, approval requests/decisions, and card actions.
- Persistent task tracking (`tasks` table in `feishu_bridge` domain) with short ids such as `T-1000`, status, duration, prompt, summary/error, and `/tasks` + `/task <taskId>` commands.
- Proactive task summary card after a bridge task runs at least 30 seconds and finishes done/failed (even if the user switched away from the chat).
- Cordis service `ctx.feishuBridge.sendMessage(targetChatId, content)` for other plugins/schedules to push a Feishu text message.
- Card patch retries on Feishu rate-limit/429 responses with 500ms → 1s → 2s exponential backoff; WebSocket reconnect states remain logged.
- Startup self-healing: during DSH startup/upgrade the plugin waits briefly for a late-mounting credentials service to resolve `AppSecret`; if the WebSocket reaches a terminal `failed` state, a watchdog recreates the SDK WS client with exponential backoff (no manual reload needed).
- Persistent rotating log at `~/.dsh/dsh-feishu-link.log` (1 MB → `.1`); the settings page's Health section shows the plugin version, log path and last 8 warnings. `/diag` still writes `~/.dsh/dsh-feishu-link-diag.json`.
- Inbound dedupe keys are persisted in the `deliveries` table (`dedupe:` prefix), so replayed events remain suppressed across DSH restarts for the 10-minute TTL.
- At most 20 unstarted messages may queue per chat; `/stop all` cancels the active turn and drops queued messages. No extra "task done" card is sent when the streaming card already shows the final answer.
- `/model` with no argument shows a model picker card from DSH's `modelController` catalogue; `/model provider/model` still switches directly.
- The watchdog now also restarts connections stuck in `starting` for 60s; permanent Feishu-task sync errors (404/403 etc.) stop retrying; `/help` has richer examples.
- **QR binding (default)**: the settings page's Connect Feishu section scans a Feishu QR to create/bind an app and saves credentials automatically; the manual AppID/AppSecret mode remains available.
- **Auto-return of Agent-produced files**: documents, images and archives written by `write` / `edit` / `apply_patch` during a Feishu-initiated turn are sent back to the chat after the turn completes (max 5 files, ≤10 MB each, ≤20 MB total). Source code/config/dotfiles and `node_modules`, `.git`, `coverage` are skipped. New setting `autoSendFiles` (default `true`) in the settings page. Only Feishu-initiated turns are covered; observed Desktop-started turns do not auto-send files.
- **Non-blocking startup**: `apply()` no longer awaits the credential wait. A late-mounting credentials service is polled by a background unref timer for `credentialsWaitMs` (default 10s) and the bridge activates when the secret appears; disposal cancels the wait.
- **DSH 0.4.1 PTC (agent mode) compatibility**: new sessions on DSH 0.4.1+ default to agent/PTC mode, where nested tools run inside `run_code` and are recorded as `tool/ptc-dispatch-start` / `tool/ptc-dispatch` instead of `tool/call`. The running card's tool trace, approval argument summaries, produced-file auto-return and Feishu Task v2 mutation detection now follow those nested dispatches; legacy `tool/call` sessions remain supported.
- **Release automation**: see "Release and GitHub Releases" below.

## Requirements

- DeepSeek Harness `0.3.x` (starting at `0.3.0-rc.2`) or `0.4.x` (starting at `0.4.0-alpha.1`; typechecked against `0.4.1-alpha.1`) — `engines.dsh: ^0.3.0-rc.2 || ^0.4.0-alpha.1 || ^0.4.1-alpha.1`.
- A **Feishu China (open.feishu.cn) enterprise self-built app** with the bot capability enabled. Lark international is not supported.
- The DSH Desktop application must stay running to receive messages. Feishu long connections do not replay messages sent while DSH was offline.

## Install

The plugin is published on npm as `dsh-feishu-link`. In DSH Desktop open **Plugins → Add plugin → Install third-party plugin**, enter `dsh-feishu-link`, and confirm. Once listed in the plugin market (dsh-market / Discover), search for `Feishu` or `dsh-feishu-link` and install from there.

For local development, run `pnpm install && pnpm build`, then use **Plugins → Add plugin** in DSH Desktop to point at this project directory (local link install). The built entry is `lib/index.js`; DSH Desktop owns its desktop profile.

> Plugin market listings are reviewed by maintainers. If the entry is not listed yet, install it directly by npm package name.

## Connect Feishu

### QR binding (recommended, default)

The `dsh-feishu-link` settings page now defaults to **QR binding**: you do not need to create an app in the Feishu console or type App ID / App Secret.

1. In DSH Desktop open **Plugins** → `dsh-feishu-link` settings → **Connect Feishu** → choose **扫码绑定（推荐）** → click **生成绑定二维码**.
2. Scan the QR code with Feishu (or open its verification link in a browser) and confirm in the Feishu page.
3. The plugin polls the result every 2 seconds. On success it saves the App ID and App Secret (the secret goes to DSH local credentials, never to YAML), reloads, and connects.
4. Once the badge says connected, generate a pairing code under **配对绑定 (pairing)** and send `/pair <code>` to the new bot in a Feishu private chat.

> QR binding uses Feishu Open Platform's one-click PersonalAgent app-registration device flow (the same flow as `lark-cli config init --new`). If the created app does not come with every permission/event this plugin uses (for example card buttons do not respond, or pinning fails), add the permissions/events listed in the manual section and publish an app version.

### Manual configuration (existing self-built app)

See the [Chinese setup guide](README.zh.md) for the complete Feishu Open Platform walkthrough and permission list. Switch **Connect Feishu** to **手动配置 AppID / AppSecret** to edit those fields.

Minimal configuration:

| Field | Requirement |
|---|---|
| `appId` | Feishu app ID in the form `cli_` plus 16 hex characters. Required to connect. |
| `appSecretEnv` | Environment variable holding the app secret. Defaults to `FEISHU_APP_SECRET`. |
| `appSecret` | Optional inline fallback. Prefer the environment variable so the secret is not stored in a profile file. |
| `allowUsers` | Allowed Feishu `open_id` values. Empty denies everyone and logs the sender's `open_id`. |
| `defaultCwd` | Default working directory for a new session. Defaults to the user home directory. |
| `allowedWorkspaces` | Non-empty is a strict allowlist: only `defaultCwd` plus these roots. Empty allows `defaultCwd` plus all registered DSH Workspace directories. |
| `approvalMode` | `'feishu-first'` (default) answers approvals through Feishu cards; `'race'` runs Desktop and Feishu in parallel and lets the first decision win. |
| `questionMode` | How `ask_user_question` is answered when the session is also open in Desktop. `'race'` (default): the Feishu card and the Desktop question UI appear in parallel and the first valid answer wins (the other side is closed/marked answered). `'feishu-first'`: only the Feishu card can answer (the Desktop never sees the question). `'desktop'`: the plugin never intercepts; only Desktop answers. |

When `appId` or the app secret is missing, the plugin still loads and remains disabled for network work; it logs a configuration hint and never starts the WebSocket.

## Commands

Send these as Feishu p2p text messages:

| Command | Behavior |
|---|---|
| `/new [dir]` | Create a fresh session, optionally in an allowed directory. |
| `/stop [all]` | Cancel the bridge's active DSH turn, or remove its still-queued prompt; other DSH-queued inbox input is preserved. With `all`, also drop this chat's not-yet-started queued messages. |
| `/steer <text>` | Add guidance to the active task at its next step boundary. |
| `/status` | Show connection, session, cwd, model, run state, and queue depth. |
| `/diag` | Produce a diagnostic summary and write `~/.dsh/dsh-feishu-link-diag.json` for desktop DSH troubleshooting. |
| `/projects` (`/ws`) | Project picker card: switch project, or read-only view its sessions. |
| `/sessions [all]` | Session picker card: latest 10 in the current project, or latest 10 globally. |
| `/tasks` | List the ten most recent tracked tasks with status and duration. |
| `/task <taskId>` | Show one tracked task's session, prompt, duration, summary or error. |
| `/use <sessionId>` | Bind an existing cold or live session and its project; its cwd must pass the workspace policy. |
| `/model [provider/model]` | Without arguments, show a model picker card; with arguments, validate and select the model for the current session. |
| `/cwd <dir>` | Validate an allowed directory, then create and bind a new session there. |
| `/help` | Show the command list. |

Ordinary messages sent while a task is running are queued and run serially for that chat. `/stop` and `/steer` bypass that queue.

### Troubleshooting: `/diag`

Sending `/diag` replies with a short diagnostic summary (plugin and DSH versions, connection state, streaming/pin settings, sender authorization and pairing, bound session, queue, recent tasks, recent warnings) and writes a complete JSON report to `~/.dsh/dsh-feishu-link-diag.json` (`%USERPROFILE%\.dsh\dsh-feishu-link-diag.json` on Windows). **Even if Feishu never shows a reply, the file is still written as long as the command reached the plugin.**

Then open a new session in DSH Desktop and say: `Read <that path> and help me diagnose the dsh-feishu-link issue.` The report contains versions, config summary, binding, task records, gateway counters (accepted/denied/duplicate/ignored) and up to 80 recent redacted log lines. It stays local; it never includes the App Secret or access tokens.

## Security and data

- App secrets are read from `appSecretEnv` first; logs redact configured secrets, access tokens, and common secret fields.
- Unauthorized senders never reach the Agent. The denial log contains their `open_id` for deliberate allowlisting.
- Approval buttons and task-card buttons require a whitelisted `operator.open_id`; non-whitelisted clicks never settle an approval.
- Approval cards show tool name, reason, and an argument summary. Approval requests time out fail-closed and are cancelled when their Agent turn is aborted.
- `/new`, `/cwd`, `/projects`, `/sessions`, `/use`, and picker buttons resolve real paths. With `allowedWorkspaces` empty the policy permits `defaultCwd` + registered project directories; when non-empty it is strict and only `defaultCwd` + listed roots are visible/selectable.
- Two bridge chats cannot drive the same Session at the same time. If a bridge prompt is still queued behind another turn (for example a Desktop turn), `/stop` removes only the bridge's pending input and lets the other turn continue. Once the bridge's own turn is active, `/stop` cancels that turn and preserves other DSH-queued inbox input.
- The plugin sends conversation text to your configured DSH Agent (and therefore to its configured model provider) and stores only the chat-to-session binding in DSH storage.
- Task records persist locally in the `feishu_bridge` `tasks` table; other plugins can push a text message through `ctx.feishuBridge.sendMessage(targetChatId, content)`.
- Disabling or unloading the plugin stops accepting messages, cancels its active turns, discards its queued text, closes the WebSocket, and closes the Storage Domain.

## Development

```sh
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

The built package entry is `lib/index.js` with declarations under `lib/types/`. The bundle patch inserts row `dsh-feishu-link` with package name `dsh-feishu-link`.

### Release and GitHub Releases

- Release notes live in [`CHANGELOG.md`](CHANGELOG.md) (one `## [x.y.z]` section per version).
- `pnpm release <version>` requires a clean worktree, checks the CHANGELOG section, writes the `package.json` version, runs typecheck/test/build, commits `chore: release v<version>`, creates and pushes tag `v<version>`, then runs `npm publish --registry=https://registry.npmjs.org`. Flags: `--skip-publish`, `--skip-tests`, `--dry-run`.
- Pushing a `v*` tag triggers `.github/workflows/release.yml`, which verifies the tag matches `package.json`, runs the tests/build, and creates or updates the GitHub Release using that CHANGELOG section.

## Additional features

- **Pinned "DSH Console" card**: `pinConsole` (default `true`). Sent and pinned after the first binding/next message; shows project, session title, cwd, model, run state, connection state, with buttons for Switch project / Switch session / New session / Stop task / Refresh. Patched with a 300ms debounce only on binding changes, `agent/status` transitions, approval enter/leave, `/model`, and connection-state changes (no polling). If the user unpins it or the card cannot be patched, it is rebuilt and re-pinned; when pinning is forbidden it degrades to patching the existing card. `consoleMessageId` is persisted in the binding and preserved across project/session switches.
- **First-bind onboarding**: after a successful `/pair` the bot immediately sends a pinnable "DSH Console" card (showing "no session yet" when unbound, then updating to the new session on the first message). The first successful session binding per chat (first message, `/new`, `/use`, or project switch) also sends a one-time welcome message pointing to `/help`, common commands, and the supported events. The welcome marker is persisted in the `deliveries` table (`welcome:<chatId>`) so reloads do not repeat it.
- **Unified name**: display metadata in both `zh` and `en` locales, the settings heading, and help text all read `dsh-feishu-link`; the bundle row id is `dsh-feishu-link` too.
- **Callback protocol**: card buttons use `action.value.type` (`project:list`, `project:switch`, `project:sessions`, `project:new`, `session:list`, `session:use`, `session:new`, `task:stop`, `approval:decide`, `console:refresh`). The parser still accepts legacy `action`-named cards and normalizes them.
- **Temporary approval pin**: approval cards are pinned while pending and unpinned on any terminal outcome (allow/reject/timeout/cancel/desktop win/dispose). Pin failures only log a warning.
- **DSH automation notifications**: root-level `session/event` recognizes `[SCHEDULE REMINDER]` / `[SCHEDULE REMINDER BATCH]` deliveries (never `[SCHEDULE CHANGE]`) and sends a summary card when the turn ends; `goal/changed` complete/block events and `ctx.jobs.events.subscribe({owners:'all'})` settled events are pushed too (ignoring teardown and unowned jobs). Feishu-originated turns already streamed to the chat are not duplicated. Delivery keys are persisted in the `deliveries` Storage Domain table. Only bound sessions notify.
- **Feishu Task v2 sync** (off by default): with `syncMutationTasks: true`, Feishu-originated tasks that use a tool listed in `mutationToolNames` (default `['bash','pwsh','write','edit','apply_patch']`) are mirrored to Feishu Tasks with the sender as assignee and optional `feishuTaskListGuid`; completion sets `completed_at`, failures/cancellations only update the description; at most `feishuTaskMaxCompleted` (default 20) completed synced tasks are kept and older ones are deleted. Requires `task:task:write` / `task:task:read`.
- **Bidirectional Feishu Task v2**: the same `syncMutationTasks` switch controls both directions (default `false`). Forward: on the first tool matching `mutationToolNames`, lazily create a task (`origin:'plugin'`) and post a “🤖 DSH 正在处理” comment; on success write duration + summary comment and `completed_at`, on failure/cancel keep it open and comment the reason; Top-N cleanup covers both plugin-created and user-origin completed tasks, never touches running/failed tasks, and logs + skips a 403 delete. Reverse: a user-sent Feishu task AppLink (`todo/detail?guid=…`) or task card message (`todo` / `interactive` carrying a task GUID) loads the title/description and all attachments into the current session's `.dsh-feishu-inbox/<messageId>/`, writes progress comments, and completes the task with a summary comment. A 403 is answered with “ask the owner/follower to add the bot” guidance. Requires `task:task:write` / `task:task:read`.
- The settings page now also exposes the Task v2 section (`syncMutationTasks`, `mutationToolNames`, `feishuTaskListGuid`, `feishuTaskMaxCompleted`) and `pinConsole`.
- **Skills commands**: `/skills` lists the current project/session's user-invocable skills as a card using `ctx.sessionSkillCatalog.list({sessionId})` (falls back to `ctx.skills.list({cwd})`, keeping only `invocation.userInvocable`) with name, description and whenToUse. `/skill <name> [request]` validates the name and then enqueues a native DSH prompt `/name request` as a normal user message, so `dsh-tool-skill` injects the skill instructions; an unknown skill is reported without calling the Agent. **Unknown slash commands** (`/goal`, `/compact`, `/plan`, custom skill tokens…) are no longer rejected: they pass through unchanged to the current DSH session as ordinary prompt text.
- **Skill shortcuts**: each skill in the `/skills` card has a **Use this skill** button (`skill:use` callback). Clicking it remembers the skill and asks for the requirement; the next message is sent as `/skill-name <requirement>`. Send `/cancel` to clear the pending skill. `/skill` also accepts a **unique prefix** (e.g. `/s dev …` → `/dev-test-accept …`); ambiguous prefixes reply with candidates. `/s` is a short alias for `/skill`.
- **DSH todo list on task cards**: the latest `todo_write` / `todo/write` snapshot is rendered on the streaming card with `✅ completed / 🔄 in_progress / ⬜ pending` and a completion count.
- **`ask_user_question` answered from Feishu or Desktop**: a prepended root listener on `user-questions/request` renders questions as Feishu card buttons (single-select, multi-select with per-question submit, custom text via “other…”, skip). Questions without options consume the next plain message as the answer (`/cancel` skips). The answer is returned through the waterfall; abort or plugin unload cancels the card and releases the wait. **`questionMode` (default `race`)** decides who may answer: `race` also calls the downstream waterfall (`next()`) so the Desktop question UI appears too — the first valid answer wins; if Desktop answers first the Feishu card is patched to “已在桌面端回答” without buttons; if the Feishu answer arrives first the pending Desktop request is cancelled (`typertGateway` cancel frame) so the Desktop question card removes itself. `feishu-first` keeps the old behaviour (Desktop never sees the question); `desktop` never intercepts. Earlier versions always behaved as `feishu-first`, which locked the Desktop UI while a question waited.
- **`/team [on|off]`**: read or toggle the current session's agent-team collaboration mode (`ctx.agentTeams.setEnabled`; persisted as `team/mode` for that session). Same switch as Desktop's “use agent teams” in the model/reasoning menu; new sessions default to off, so send `/team on` after `/new` from Feishu.
- Task completion write-back now runs before the optional long-task summary notification; on startup terminal synced tasks without a completion marker are reconciled (comment + completed_at retried) using their recorded `finishedAt`. `/task <id>` includes the Feishu Task AppLink when linked.
- **Bundle settings page**: the client entry `./client` registers `plugins.bundle.config` (key `dsh-feishu-link`). It edits App ID, writes App Secret through `ctx.credentials` reference `appSecretEnv` (default `FEISHU_APP_SECRET`) so the YAML keeps only the reference, shows live connection status, edits `defaultCwd`, `allowedWorkspaces`, `streaming`, `approvalMode`, `questionMode`, `approvalTimeoutSec`, generates a six-digit pairing code with countdown/copy, lists paired users, and unbinds them. Saves go through `configEditor.edit` (the internal `configRevision` field forces a reload even when only the secret changed). Without a credentials service only the reference name is editable.
- **`/pair` pairing**: six digits, five-minute TTL, single use, invalidated after five wrong attempts. While a code is active a non-whitelisted sender may only send `/pair <code>`; success adds the user to the dynamic allowlist and persists to `paired_users` (unbinding reverts to static `allowUsers`).
- **New Storage Domain tables**: `paired_users`, `deliveries`; `bindings.consoleMessageId`; `tasks.mutated` / `feishuTaskGuid`.
- **New config fields**: `pinConsole`, `syncMutationTasks`, `mutationToolNames`, `feishuTaskListGuid`, `feishuTaskMaxCompleted` (plus internal `configRevision`).

## Known limitations

- Group chats are not supported.
- Streaming cards are patch-throttled, not Feishu native token-by-token streaming mode; very fast deltas are coalesced by design.
- Agent-produced file auto-send only understands arguments of file-writing tools (`write` / `edit` / `apply_patch`) and shareable extensions (documents/images/archives). Files created only by shell commands, source-code edits, and Desktop-started (watched) turns are not auto-sent. Long final answers still become a `.md` attachment.
- Proactive summary cards are sent for done/failed tasks whose duration reaches 30 seconds; ordinary task results are shown in the streaming card.
- Dedupe entries are persisted in the `deliveries` table (10-minute TTL, survives restarts); a redelivery after the TTL may still run again.
