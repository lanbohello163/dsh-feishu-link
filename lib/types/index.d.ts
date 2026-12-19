import type { Context } from '@deepseek-ai/cordis';
import { type LarkFeishuTransportOptions } from './connection/feishu-transport.js';
import type { Config as BridgeConfig } from './config.js';
import type { MessagingPort } from './router/session-router.js';
import { type FeishuTaskAttachmentInfo, type FeishuTaskDetail } from './tasks/feishu-task-sync.js';
import type { ConnectionState, IncomingAttachment } from './types.js';
export { Config } from './config.js';
export { createBridge } from './bridge/bridge.js';
export { buildApprovalCard, buildTaskCard } from './renderer/card-builder.js';
export declare const name = "dsh-feishu-link";
export declare const inject: string[];
export interface FeishuTransportAdapter extends MessagingPort {
    start(): Promise<void>;
    close(): Promise<void>;
    /** Replace the underlying long connection after a terminal failure (optional for test seams). */
    restart?(): Promise<void>;
    replyCard(messageId: string, card: Record<string, unknown>): Promise<string>;
    patchCard(messageId: string, card: Record<string, unknown>): Promise<void>;
    sendTextToChat(chatId: string, text: string): Promise<void>;
    sendCardToChat(chatId: string, card: Record<string, unknown>): Promise<string>;
    sendFile(messageId: string, content: Buffer, fileName: string): Promise<void>;
    downloadMedia(messageId: string, attachment: IncomingAttachment, destination: string): Promise<void>;
    createFeishuTask?(input: {
        summary: string;
        description: string;
        assigneeOpenId?: string;
        tasklistGuid?: string;
    }): Promise<{
        guid: string;
    }>;
    updateFeishuTask?(guid: string, patch: {
        completedAt?: number;
        description?: string;
        summary?: string;
    }): Promise<void>;
    deleteFeishuTask?(guid: string): Promise<void>;
    getFeishuTask?(guid: string): Promise<FeishuTaskDetail | undefined>;
    addFeishuTaskComment?(guid: string, content: string): Promise<void>;
    listFeishuTaskAttachments?(guid: string): Promise<FeishuTaskAttachmentInfo[]>;
    downloadFeishuTaskAttachment?(url: string): Promise<Buffer>;
}
export interface FeishuBridgeStatus {
    connectionState: ConnectionState;
    appId: string;
    defaultCwd: string;
    allowUsersConfigured: boolean;
    allowedWorkspacesConfigured: number;
}
export interface FeishuBridgeService {
    status(): FeishuBridgeStatus;
    sendMessage(target: string, content: string): Promise<void>;
}
declare module '@deepseek-ai/cordis' {
    interface Context {
        feishuBridge: FeishuBridgeService;
    }
}
/** Test seams; DSH calls apply(ctx, config) and uses the production defaults. */
export interface ApplyDependencies {
    createTransport?: (options: LarkFeishuTransportOptions) => FeishuTransportAdapter;
    env?: Readonly<Record<string, string | undefined>>;
    now?: () => number;
    /** How long the background wait may poll for a late-mounted credentials service. Default 10s; 0 disables. apply() never blocks on it. */
    credentialsWaitMs?: number;
    /** Watchdog interval for restarting a terminally failed Feishu WebSocket. Default 30s; 0 disables. */
    connectionWatchIntervalMs?: number;
    /** How long the connection may stay `starting` before the watchdog restarts it. Default 60s. */
    connectionStartingTimeoutMs?: number;
}
/**
 * Cordis Host entry. Missing credentials keep the plugin loaded and idle so
 * the bundle remains manageable from the Plugins page.
 */
export declare function apply(ctx: Context, config: BridgeConfig, deps?: ApplyDependencies): Promise<void>;
//# sourceMappingURL=index.d.ts.map