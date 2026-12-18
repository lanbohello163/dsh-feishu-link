import type { LoggerLike } from '../types.js';
export interface PairedUser {
    openId: string;
    chatId: string;
    pairedAt: number;
    name?: string;
}
export interface PairingStore {
    get(openId: string): PairedUser | undefined;
    list(): PairedUser[];
    put(user: PairedUser): Promise<void>;
    remove(openId: string): Promise<void>;
}
export type PairingOutcome = {
    ok: true;
} | {
    ok: false;
    reason: 'invalid' | 'expired' | 'locked' | 'inactive';
};
export interface PairingCodeInfo {
    code: string;
    expiresAt: number;
    remainingMs: number;
}
export interface PairingServiceOptions {
    store?: PairingStore;
    now?: () => number;
    ttlMs?: number;
    maxAttempts?: number;
    generateCode?: () => string;
    logger?: LoggerLike;
}
/**
 * Six-digit one-time pairing codes (default 5 minutes). A code is created only
 * explicitly from the configuration page; success pairs exactly one sender.
 */
export declare class PairingService {
    private readonly store;
    private readonly now;
    private readonly ttlMs;
    private readonly maxAttempts;
    private readonly generateCode;
    private readonly logger;
    private readonly paired;
    private code;
    private loaded;
    constructor(options?: PairingServiceOptions);
    /** Load persisted paired users once (Storage Domain). */
    initialize(): Promise<void>;
    isPaired(openId: string): boolean;
    /** Generate a new six-digit code, replacing any previous active code. */
    generate(): PairingCodeInfo;
    /** Describe the active code (for the config page); expired codes are purged. */
    describeCurrent(): PairingCodeInfo | undefined;
    isActive(): boolean;
    clear(): void;
    /**
     * Attempt to consume the active code. Five consecutive wrong entries
     * invalidate the code even if it has not expired.
     */
    attempt(openId: string, chatId: string, input: string): Promise<PairingOutcome>;
    /** Paired users, newest first, for the config page. */
    listPaired(): Promise<PairedUser[]>;
    /** Explicitly unbind a paired user from the configuration page. */
    unpair(openId: string): Promise<void>;
    /** Remove every temporary code (e.g. plugin unload). Paired users persist. */
    dispose(): void;
}
/** In-memory pairing store used by tests and when persistence is not available. */
export declare class MemoryPairingStore implements PairingStore {
    private readonly users;
    get(openId: string): PairedUser | undefined;
    list(): PairedUser[];
    put(user: PairedUser): Promise<void>;
    remove(openId: string): Promise<void>;
}
//# sourceMappingURL=pairing.d.ts.map