import type { Config } from '../config.js'
import type { BindingStore } from '../store/binding-store.js'
import type { LoggerLike } from '../types.js'
import { MessageGateway } from '../gateway/gateway.js'
import {
  SessionRouter,
  type AgentRuntime,
  type MessagingPort,
  type WelcomeStore,
} from '../router/session-router.js'
import { WorkspacePolicy } from '../router/workspace-policy.js'
import type { TaskManager } from '../tasks/task-manager.js'
import type { PairingService } from '../gateway/pairing.js'
import type { FeishuTaskSync } from '../tasks/feishu-task-sync.js'
import type { PendingQuestionPort } from '../questions/question-broker.js'
import type { DiagnosticsPort } from '../diagnostics.js'
import type { DedupeCache } from '../gateway/dedupe.js'

export interface CreateBridgeOptions {
  config: Config
  runtime: AgentRuntime
  messaging: MessagingPort
  store: BindingStore
  workspacePolicy?: WorkspacePolicy
  logger?: LoggerLike
  now?: () => number
  taskManager?: TaskManager
  notifyThresholdMs?: number
  console?: { requestUpdate(chatId: string): void }
  pairing?: PairingService
  feishuTasks?: FeishuTaskSync
  questions?: PendingQuestionPort
  welcomeStore?: WelcomeStore
  diagnostics?: DiagnosticsPort
  /** Shared in-memory dedupe cache (optionally persisted by the caller). */
  dedupe?: DedupeCache
}

export interface Bridge {
  gateway: MessageGateway
  router: SessionRouter
  workspacePolicy: WorkspacePolicy
}

/** Compose the gateway, router, runtime, store and directory policy. */
export function createBridge(options: CreateBridgeOptions): Bridge {
  const workspacePolicy = options.workspacePolicy ?? new WorkspacePolicy({
    defaultCwd: options.config.defaultCwd,
    allowedWorkspaces: options.config.allowedWorkspaces,
  })
  const router = new SessionRouter({
    runtime: options.runtime,
    messaging: options.messaging,
    store: options.store,
    workspacePolicy,
    defaultCwd: options.config.defaultCwd,
    streaming: options.config.streaming,
    streamThrottleMs: options.config.streamThrottleMs,
    ...(options.taskManager === undefined ? {} : { taskManager: options.taskManager }),
    ...(options.notifyThresholdMs === undefined ? {} : { notifyThresholdMs: options.notifyThresholdMs }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.console === undefined ? {} : { console: options.console }),
    ...(options.pairing === undefined ? {} : { pairing: options.pairing }),
    ...(options.feishuTasks === undefined ? {} : { feishuTasks: options.feishuTasks }),
    ...(options.questions === undefined ? {} : { questions: options.questions }),
    ...(options.welcomeStore === undefined ? {} : { welcomeStore: options.welcomeStore }),
    ...(options.diagnostics === undefined ? {} : { diagnostics: options.diagnostics }),
    autoSendFiles: options.config.autoSendFiles,
  })
  const gateway = new MessageGateway({
    allowUsers: options.config.allowUsers,
    ...(options.pairing === undefined ? {} : {
      isPairedUser: (openId: string) => options.pairing!.isPaired(openId),
      isPairingActive: () => options.pairing!.isActive(),
    }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
    ...(options.dedupe === undefined ? {} : { dedupe: options.dedupe }),
    onMessage: message => router.handleMessage(message),
  })
  return { gateway, router, workspacePolicy }
}
