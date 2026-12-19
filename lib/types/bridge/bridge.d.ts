import type { Config } from '../config.js';
import type { BindingStore } from '../store/binding-store.js';
import type { LoggerLike } from '../types.js';
import { MessageGateway } from '../gateway/gateway.js';
import { SessionRouter, type AgentRuntime, type MessagingPort, type WelcomeStore } from '../router/session-router.js';
import { WorkspacePolicy } from '../router/workspace-policy.js';
import type { TaskManager } from '../tasks/task-manager.js';
import type { PairingService } from '../gateway/pairing.js';
import type { FeishuTaskSync } from '../tasks/feishu-task-sync.js';
import type { PendingQuestionPort } from '../questions/question-broker.js';
import type { DiagnosticsPort } from '../diagnostics.js';
import type { DedupeCache } from '../gateway/dedupe.js';
export interface CreateBridgeOptions {
    config: Config;
    runtime: AgentRuntime;
    messaging: MessagingPort;
    store: BindingStore;
    workspacePolicy?: WorkspacePolicy;
    logger?: LoggerLike;
    now?: () => number;
    taskManager?: TaskManager;
    notifyThresholdMs?: number;
    console?: {
        requestUpdate(chatId: string): void;
    };
    pairing?: PairingService;
    feishuTasks?: FeishuTaskSync;
    questions?: PendingQuestionPort;
    welcomeStore?: WelcomeStore;
    diagnostics?: DiagnosticsPort;
    /** Shared in-memory dedupe cache (optionally persisted by the caller). */
    dedupe?: DedupeCache;
}
export interface Bridge {
    gateway: MessageGateway;
    router: SessionRouter;
    workspacePolicy: WorkspacePolicy;
}
/** Compose the gateway, router, runtime, store and directory policy. */
export declare function createBridge(options: CreateBridgeOptions): Bridge;
//# sourceMappingURL=bridge.d.ts.map