export interface DedupeCacheOptions {
    ttlMs?: number;
    maxEntries?: number;
    now?: () => number;
    /** Called after a new batch is accepted (used to persist dedupe keys). */
    onAccept?: (keys: readonly string[], expiresAt: number) => void;
}
/**
 * Bounded, TTL-based in-memory deduplication.
 * Insertion order is the LRU order; a rejected duplicate only refreshes its
 * position, never its original expiry.
 */
export declare class DedupeCache {
    private readonly entries;
    private readonly ttlMs;
    private readonly maxEntries;
    private readonly now;
    private readonly onAccept;
    constructor(options?: DedupeCacheOptions);
    /**
     * Atomically check and record a group of identifiers.
     * Returns false when any unexpired identifier was already observed.
     */
    accept(identifiers: readonly (string | null | undefined)[]): boolean;
    /**
     * Re-insert a previously persisted key/expiry without calling onAccept.
     * Expired entries are skipped. Safe to call before event admission starts.
     */
    restore(key: string, expiresAt: number): void;
    get size(): number;
    clear(): void;
    private purgeExpired;
}
//# sourceMappingURL=dedupe.d.ts.map