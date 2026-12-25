import { homedir } from 'node:os'
import Schema from '@deepseek-ai/schemastery'

export interface Config {
  appId: string
  appSecret?: string
  appSecretEnv: string
  allowUsers: string[]
  defaultCwd: string
  allowedWorkspaces: string[]
  streaming: boolean
  streamThrottleMs: number
  approvalMode: 'feishu-first' | 'race'
  /**
   * Where `ask_user_question` is answered: `feishu-first` (only the Feishu card
   * can answer), `race` (Feishu card and Desktop question UI in parallel, the
   * first answer wins) or `desktop` (never intercept; only Desktop answers).
   */
  questionMode: 'feishu-first' | 'race' | 'desktop'
  approvalTimeoutSec: number
  pinConsole: boolean
  /** Auto-send shareable files (docs/images/archives) the Agent produced in a turn. */
  autoSendFiles: boolean
  syncMutationTasks: boolean
  mutationToolNames: string[]
  feishuTaskListGuid: string
  feishuTaskMaxCompleted: number
  /** Incremented by the configuration page to trigger a clean plugin reload. */
  configRevision: number
}

export const Config = Schema.object({
  appId: Schema.string().pattern(/^$|^cli_[0-9a-f]{16}$/).default('').description('Feishu app ID: cli_ followed by 16 hex characters (empty until configured).'),
  appSecret: Schema.string().role('secret').description('Feishu app secret. Prefer appSecretEnv.'),
  appSecretEnv: Schema.string().default('FEISHU_APP_SECRET').description('Environment variable holding the Feishu app secret.'),
  allowUsers: Schema.array(Schema.string()).default([]).description('Allowed Feishu open_id values. Empty denies everyone.'),
  defaultCwd: Schema.string().default(homedir()).description('Default working directory for new sessions.'),
  allowedWorkspaces: Schema.array(Schema.string()).default([]).description('Additional roots allowed for /cwd and /new.'),
  streaming: Schema.boolean().default(true).description('Post answers, reasoning and tool calls as a live-updating Feishu card.'),
  streamThrottleMs: Schema.number().min(100).max(5_000).default(400).description('Minimum interval in milliseconds between streaming card updates (100-5000).'),
  approvalMode: Schema.union([
    Schema.const('feishu-first'),
    Schema.const('race'),
  ]).default('feishu-first').description('Where to handle tool approvals when the session is also open in Desktop: feishu-first asks Feishu first, race accepts whichever side answers first.'),
  questionMode: Schema.union([
    Schema.const('feishu-first'),
    Schema.const('race'),
    Schema.const('desktop'),
  ]).default('race').description('Where to handle ask_user_question prompts when the session is also open in Desktop: race shows the question on both Feishu and Desktop and accepts the first answer, feishu-first only lets the Feishu card answer, desktop passes the question through to Desktop only.'),
  approvalTimeoutSec: Schema.number().min(10).max(3_600).default(120).description('Seconds to wait for an approval before it times out (10-3600).'),
  pinConsole: Schema.boolean().default(true).description('Pin a persistent DSH console card to the top of the chat.'),
  autoSendFiles: Schema.boolean().default(true).description('Auto-send shareable files (documents, images, archives) the Agent produced during a turn.'),
  syncMutationTasks: Schema.boolean().default(false).description('Sync mutation-type tasks to Feishu Task v2.'),
  mutationToolNames: Schema.array(Schema.string())
    .default(['bash', 'pwsh', 'write', 'edit', 'apply_patch'])
    .description('Tool names (exact match) treated as mutating / side-effecting tasks.'),
  feishuTaskListGuid: Schema.string().default('').description('Optional Feishu Task v2 tasklist GUID; empty creates standalone tasks.'),
  feishuTaskMaxCompleted: Schema.number().min(0).max(1_000).default(20).description('Max completed plugin-synced Feishu tasks to retain (0-1000).'),
  configRevision: Schema.number().default(0).description('Internal revision bumped when settings are saved.'),
})
