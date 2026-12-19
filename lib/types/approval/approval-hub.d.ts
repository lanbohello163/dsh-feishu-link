import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval';
import type { LoggerLike } from '../types.js';
export interface ApprovalCardTransport {
    replyCard(messageId: string, card: Record<string, unknown>): Promise<string>;
    patchCard(messageId: string, card: Record<string, unknown>): Promise<void>;
    sendCardToChat?(chatId: string, card: Record<string, unknown>): Promise<string>;
    pinMessage?(messageId: string): Promise<void>;
    unpinMessage?(messageId: string): Promise<void>;
}
export interface ApprovalRequestInput {
    chatId: string;
    messageId?: string;
    toolName: string;
    reason?: string;
    callId?: string;
    argumentsSummary?: string;
    signal?: AbortSignal;
    /** Race mode only: the downstream (Desktop) answerer decision. */
    competingDecision?: () => Promise<ApprovalOutcome>;
}
export interface ApprovalAuditRecord {
    action: 'asked' | 'decided';
    approvalId: string;
    chatId: string;
    toolName: string;
    outcome?: ApprovalOutcome;
    operatorOpenId?: string;
    at: number;
}
export interface ApprovalButtonInput {
    operatorOpenId: string;
    value: {
        action?: string;
        type?: string;
        approvalId?: string;
        decision?: string;
    };
}
export interface ApprovalHubOptions {
    transport: ApprovalCardTransport;
    /** Static allowlist. Kept for compatibility with direct callers/tests. */
    allowUsers?: readonly string[];
    /** Unified operator check (static allowUsers OR dynamically paired users). Takes precedence over allowUsers. */
    isAllowed?: (operatorOpenId: string) => boolean;
    timeoutMs?: number;
    now?: () => number;
    generateId?: () => string;
    logger?: LoggerLike;
    audit?: (record: ApprovalAuditRecord) => void;
}
/**
 * One-shot interactive approval answers using Feishu cards.
 * Unauthorized clicks never settle the pending request; timeout is a safe rejection.
 */
export declare class ApprovalHub {
    private readonly transport;
    private readonly allowUsers;
    private readonly isAllowed;
    private readonly timeoutMs;
    private readonly now;
    private readonly generateId;
    private readonly logger;
    private readonly audit;
    private readonly pending;
    constructor(options: ApprovalHubOptions);
    request(input: ApprovalRequestInput): Promise<ApprovalOutcome>;
    /** Apply a whitelisted card click. Returns true only when it settled a pending approval. */
    handleButton(click: ApprovalButtonInput): boolean;
    /** Withdraw every pending approval on plugin shutdown; callers unblock as cancelled. */
    dispose(): Promise<void>;
    private settle;
    private unpin;
    private patchTerminal;
    private patchCard;
    private cleanup;
    private record;
}
//# sourceMappingURL=approval-hub.d.ts.map