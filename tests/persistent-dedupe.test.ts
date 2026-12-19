import { describe, expect, it } from 'vitest'
import { createPersistentDedupe, type DedupeTableLike, type DedupeTableRecord } from '../src/gateway/persistent-dedupe.js'

class MemoryDedupeTable implements DedupeTableLike {
  readonly map = new Map<string, DedupeTableRecord>()
  entries(): IterableIterator<[string, DedupeTableRecord]> { return this.map.entries() }
  async put(key: string, value: DedupeTableRecord): Promise<void> { this.map.set(key, value) }
  async delete(key: string): Promise<void> { this.map.delete(key) }
}

describe('persistent dedupe', () => {
  it('suppresses a replayed event after a restart and expires after the TTL', async () => {
    const table = new MemoryDedupeTable()
    let now = 1_000
    const first = createPersistentDedupe(table, () => now)
    expect(first.accept(['evt_1', 'om_1'])).toBe(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(table.map.size).toBe(2)

    const reloaded = createPersistentDedupe(table, () => now + 1_000)
    expect(reloaded.accept(['evt_1', 'om_1'])).toBe(false)
    expect(reloaded.accept(['evt_2', 'om_2'])).toBe(true)
    await Promise.resolve()

    now += 10 * 60 * 1_000 + 1_000
    const afterTtl = createPersistentDedupe(table, () => now)
    expect(afterTtl.accept(['evt_1', 'om_1'])).toBe(true)
  })

  it('ignores non-dedupe delivery rows and tolerates a table without entries', () => {
    const rows: Array<[string, DedupeTableRecord]> = [
      ['welcome:oc_1', { key: 'welcome:oc_1', deliveredAt: 99_999 }],
      ['dedupe:evt_x', { key: 'dedupe:evt_x', deliveredAt: 50_000 }],
    ]
    const table: DedupeTableLike = {
      entries: () => rows[Symbol.iterator]() as IterableIterator<[string, DedupeTableRecord]>,
      put: async () => {},
      delete: async () => {},
    }
    const cache = createPersistentDedupe(table, () => 10_000)
    expect(cache.accept(['evt_x'])).toBe(false)
    expect(cache.accept(['welcome:oc_1'])).toBe(true)

    const broken: DedupeTableLike = {
      entries: () => { throw new Error('table unavailable') },
      put: async () => {},
      delete: async () => {},
    }
    expect(createPersistentDedupe(broken, () => 10_000).accept(['evt_y'])).toBe(true)
  })
})
