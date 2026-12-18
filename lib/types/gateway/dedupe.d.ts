export interface DedupeCacheOptions {
    ttlMs?: number;
    maxEntries?: number;
    now?: () => number;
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
    constructor(options?: DedupeCacheOptions);
    /**
     * Atomically check and record a group of identifiers.
     * Returns false when any unexpired identifier was already observed.
     */
    accept(identifiers: readonly (string | null | undefined)[]): boolean;
    get size(): number;
    clear(): void;
    private purgeExpired;
}
//# sourceMappingURL=dedupe.d.ts.map