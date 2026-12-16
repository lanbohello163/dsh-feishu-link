import { describe, expect, it } from 'vitest'
import { DedupeCache } from '../src/gateway/dedupe.js'

describe('DedupeCache', () => {
  it('accepts a key once and rejects duplicates inside the ten-minute TTL', () => {
    let now = 1_000
    const cache = new DedupeCache({ now: () => now })

    expect(cache.accept(['event-1', 'message-1'])).toBe(true)
    expect(cache.accept(['event-1', 'message-1'])).toBe(false)
    now += 10 * 60 * 1000 - 1
    expect(cache.accept(['event-1'])).toBe(false)
  })

  it('accepts the same key again after the TTL expires', () => {
    let now = 1_000
    const cache = new DedupeCache({ now: () => now })
    expect(cache.accept(['event-1'])).toBe(true)
    now += 10 * 60 * 1000
    expect(cache.accept(['event-1'])).toBe(true)
  })

  it('rejects a retry that reuses message_id under a new event_id without recording the new event_id', () => {
    const cache = new DedupeCache()
    expect(cache.accept(['event-1', 'message-1'])).toBe(true)

    expect(cache.accept(['event-2', 'message-1'])).toBe(false)
    expect(cache.accept(['event-2'])).toBe(true)
  })

  it('evicts the least recently used entry at capacity', () => {
    const cache = new DedupeCache({ maxEntries: 2 })
    expect(cache.accept(['a'])).toBe(true)
    expect(cache.accept(['b'])).toBe(true)
    expect(cache.accept(['a'])).toBe(false)
    expect(cache.accept(['c'])).toBe(true)

    expect(cache.accept(['a'])).toBe(false)
    expect(cache.accept(['c'])).toBe(false)
    expect(cache.accept(['b'])).toBe(true)
  })

  it('ignores empty identifiers', () => {
    const cache = new DedupeCache()
    expect(cache.accept([])).toBe(true)
    expect(cache.accept(['', undefined, null])).toBe(true)
    expect(cache.accept([''])).toBe(true)
  })
})
