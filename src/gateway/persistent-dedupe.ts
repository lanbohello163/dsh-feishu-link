import { DedupeCache } from './dedupe.js'

export interface DedupeTableRecord {
  key: string
  deliveredAt: number
}

/** Structural subset of the Storage Domain `deliveries` table. */
export interface DedupeTableLike {
  entries(): IterableIterator<[string, DedupeTableRecord]>
  put(key: string, value: DedupeTableRecord): Promise<unknown>
  delete(key: string): Promise<unknown>
}

const DEDUPE_PREFIX = 'dedupe:'

/**
 * Dedupe cache backed by the existing `deliveries` table. For these rows
 * `deliveredAt` stores the expiry timestamp (now + TTL). Persisting the keys
 * keeps duplicate Feishu deliveries suppressed across DSH restarts/reloads.
 * Cleanup of expired rows is best-effort; reads ignore them regardless.
 */
export function createPersistentDedupe(
  table: DedupeTableLike,
  now: () => number = Date.now,
): DedupeCache {
  const cache = new DedupeCache({
    now,
    onAccept: (keys, expiresAt) => {
      for (const key of keys) {
        const storageKey = `${DEDUPE_PREFIX}${key}`
        void table.put(storageKey, { key: storageKey, deliveredAt: expiresAt }).catch(() => undefined)
      }
    },
  })
  try {
    for (const [storageKey, record] of table.entries()) {
      if (!storageKey.startsWith(DEDUPE_PREFIX)) continue
      if (typeof record?.deliveredAt !== 'number' || record.deliveredAt <= now()) {
        void table.delete(storageKey).catch(() => undefined)
        continue
      }
      cache.restore(storageKey.slice(DEDUPE_PREFIX.length), record.deliveredAt)
    }
  } catch { /* an unavailable table simply degrades to in-memory dedupe */ }
  return cache
}
