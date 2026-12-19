import { DedupeCache } from './dedupe.js';
export interface DedupeTableRecord {
    key: string;
    deliveredAt: number;
}
/** Structural subset of the Storage Domain `deliveries` table. */
export interface DedupeTableLike {
    entries(): IterableIterator<[string, DedupeTableRecord]>;
    put(key: string, value: DedupeTableRecord): Promise<unknown>;
    delete(key: string): Promise<unknown>;
}
/**
 * Dedupe cache backed by the existing `deliveries` table. For these rows
 * `deliveredAt` stores the expiry timestamp (now + TTL). Persisting the keys
 * keeps duplicate Feishu deliveries suppressed across DSH restarts/reloads.
 * Cleanup of expired rows is best-effort; reads ignore them regardless.
 */
export declare function createPersistentDedupe(table: DedupeTableLike, now?: () => number): DedupeCache;
//# sourceMappingURL=persistent-dedupe.d.ts.map