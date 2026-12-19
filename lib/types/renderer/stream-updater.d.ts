import type { LoggerLike } from '../types.js';
import { type TaskCardState } from './card-builder.js';
export interface CardPatchTransport {
    replyCard(messageId: string, card: Record<string, unknown>): Promise<string>;
    patchCard(messageId: string, card: Record<string, unknown>): Promise<void>;
}
export interface StreamUpdaterOptions {
    transport: CardPatchTransport;
    initialState: TaskCardState;
    throttleMs?: number;
    now?: () => number;
    logger?: LoggerLike;
    maxAnswerChars?: number;
    maxReasoningChars?: number;
    retryDelaysMs?: readonly number[];
}
/**
 * Starts a running card and coalesces streaming state into throttled patches.
 * A terminal call always flushes its final state even before the next tick.
 */
export declare class StreamUpdater {
    private readonly transport;
    private readonly throttleMs;
    private readonly now;
    private readonly logger;
    private readonly maxAnswerChars;
    private readonly maxReasoningChars;
    private readonly retryDelaysMs;
    private readonly state;
    private messageId;
    private started;
    private closed;
    private dirty;
    private lastSentAt;
    private lastFlushOk;
    private timer;
    private queue;
    constructor(options: StreamUpdaterOptions);
    get cardMessageId(): string | undefined;
    /** Whether the most recent card patch (usually the terminal one) succeeded. */
    get lastFlushSucceeded(): boolean;
    start(originalMessageId: string): Promise<string>;
    update(patch: Partial<TaskCardState>): void;
    complete(patch?: Partial<TaskCardState>): Promise<void>;
    flush(): Promise<void>;
    private schedule;
    private flushInternal;
    private patchWithRetry;
}
//# sourceMappingURL=stream-updater.d.ts.map