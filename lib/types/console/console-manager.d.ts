import type { LoggerLike } from '../types.js';
import type { ConsoleState } from '../renderer/card-builder.js';
export interface ConsoleMessaging {
    sendCardToChat(chatId: string, card: Record<string, unknown>): Promise<string>;
    patchCard(messageId: string, card: Record<string, unknown>): Promise<void>;
    pinMessage?(messageId: string): Promise<void>;
    unpinMessage?(messageId: string): Promise<void>;
    listPinnedMessageIds?(chatId: string): Promise<string[]>;
}
export interface ConsoleSnapshot {
    chatId: string;
    workspaceId?: string;
    projectTitle?: string;
    cwd?: string;
    sessionId?: string;
    sessionTitle?: string;
    modelLabel?: string;
    state: ConsoleState;
    connectionState: string;
    consoleMessageId?: string;
}
export interface ConsoleManagerOptions {
    enabled: boolean;
    messaging: ConsoleMessaging;
    getSnapshot(chatId: string): Promise<ConsoleSnapshot | undefined> | ConsoleSnapshot | undefined;
    setConsoleMessageId(chatId: string, messageId: string): Promise<void> | void;
    debounceMs?: number;
    logger?: LoggerLike;
}
/**
 * One pinned "DSH console" card per chat, updated strictly on state changes
 * (300ms debounce). No timers other than the debounce; never polls.
 */
export declare class ConsoleManager {
    private readonly enabled;
    private readonly messaging;
    private readonly getSnapshot;
    private readonly setConsoleMessageId;
    private readonly debounceMs;
    private readonly logger;
    private readonly timers;
    private readonly queues;
    private readonly requestedWhileRunning;
    private pinSupported;
    private disposed;
    constructor(options: ConsoleManagerOptions);
    /** Schedule a debounced refresh for one chat. Safe to call many times. */
    requestUpdate(chatId: string): void;
    /** Pending timer exists for a chat (used by tests/diagnostics). */
    isScheduled(chatId: string): boolean;
    /** Immediately synchronize the console for a chat; serialized per chat. */
    flush(chatId: string): Promise<void>;
    /** Flush any chat that has a pending debounced update. */
    flushAll(): Promise<void>;
    dispose(): void;
    /** Refresh the console before replying to a pressed button, so the card never looks stale. */
    respondTo(chatId: string): Promise<void>;
    private sync;
    private rebuild;
}
//# sourceMappingURL=console-manager.d.ts.map