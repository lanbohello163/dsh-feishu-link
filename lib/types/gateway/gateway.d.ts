import type { IncomingMessage, LoggerLike } from '../types.js';
import { DedupeCache } from './dedupe.js';
export interface MessageGatewayOptions {
    allowUsers: readonly string[];
    /** Additional paired users (e.g. from /pair) checked at dispatch time. */
    isPairedUser?: (openId: string) => boolean;
    /** Whether a temporary pairing code is active, allowing a /pair message from a stranger. */
    isPairingActive?: () => boolean;
    onMessage: (message: IncomingMessage) => void | Promise<unknown>;
    dedupe?: DedupeCache;
    logger?: LoggerLike;
}
export interface GatewayResult {
    status: 'accepted' | 'denied' | 'duplicate' | 'ignored';
    openId?: string;
}
export interface GatewayStatistics {
    accepted: number;
    denied: number;
    duplicate: number;
    ignored: number;
}
/**
 * Security and fast-ACK boundary for raw Feishu message events.
 * The event callback does only in-memory checks and schedules work in a
 * microtask, so an Agent run can never delay Feishu's event acknowledgement.
 */
export declare class MessageGateway {
    private readonly access;
    private readonly dedupe;
    private readonly logger;
    private readonly onMessage;
    private readonly isPairedUser;
    private readonly isPairingActive;
    private readonly counters;
    constructor(options: MessageGatewayOptions);
    handleEvent(rawEvent: unknown): GatewayResult;
    /** Cumulative in-process counters (since plugin activation); used by `/diag`. */
    statistics(): GatewayStatistics;
    private optionsIsPairedUser;
    private optionsIsPairingActive;
}
//# sourceMappingURL=gateway.d.ts.map