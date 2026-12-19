const DEFAULT_TTL_MS = 10 * 60 * 1000
const DEFAULT_MAX_ENTRIES = 10_000

export interface DedupeCacheOptions {
  ttlMs?: number
  maxEntries?: number
  now?: () => number
  /** Called after a new batch is accepted (used to persist dedupe keys). */
  onAccept?: (keys: readonly string[], expiresAt: number) => void
}

/**
 * Bounded, TTL-based in-memory deduplication.
 * Insertion order is the LRU order; a rejected duplicate only refreshes its
 * position, never its original expiry.
 */
export class DedupeCache {
  private readonly entries = new Map<string, number>()
  private readonly ttlMs: number
  private readonly maxEntries: number
  private readonly now: () => number
  private readonly onAccept: DedupeCacheOptions['onAccept']

  constructor(options: DedupeCacheOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES)
    this.now = options.now ?? Date.now
    this.onAccept = options.onAccept
  }

  /**
   * Atomically check and record a group of identifiers.
   * Returns false when any unexpired identifier was already observed.
   */
  accept(identifiers: readonly (string | null | undefined)[]): boolean {
    const now = this.now()
    this.purgeExpired(now)
    const keys = [...new Set(identifiers.filter((key): key is string => typeof key === 'string' && key.length > 0))]

    for (const key of keys) {
      const expiresAt = this.entries.get(key)
      if (expiresAt !== undefined) {
        this.entries.delete(key)
        this.entries.set(key, expiresAt)
        return false
      }
    }

    const expiresAt = now + this.ttlMs
    for (const key of keys) {
      this.entries.delete(key)
      this.entries.set(key, expiresAt)
      while (this.entries.size > this.maxEntries) {
        const oldest = this.entries.keys().next().value
        if (oldest === undefined) break
        this.entries.delete(oldest)
      }
    }
    try { this.onAccept?.(keys, expiresAt) } catch { /* persistence must not break event admission */ }
    return true
  }

  /**
   * Re-insert a previously persisted key/expiry without calling onAccept.
   * Expired entries are skipped. Safe to call before event admission starts.
   */
  restore(key: string, expiresAt: number): void {
    if (key.length === 0 || expiresAt <= this.now()) return
    this.entries.set(key, expiresAt)
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  get size(): number {
    this.purgeExpired(this.now())
    return this.entries.size
  }

  clear(): void {
    this.entries.clear()
  }

  private purgeExpired(now: number): void {
    for (const [key, expiresAt] of this.entries) {
      if (expiresAt <= now) this.entries.delete(key)
    }
  }
}
