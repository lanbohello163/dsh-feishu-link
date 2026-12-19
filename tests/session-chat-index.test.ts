import { describe, expect, it } from 'vitest'
import type { BindingRecord } from '../src/types.js'
import { createIndexedBindingStore } from '../src/store/session-chat-index.js'

class MemoryBindingStore {
  readonly map = new Map<string, BindingRecord>()
  get(chatId: string) { return this.map.get(chatId) }
  async put(chatId: string, binding: BindingRecord) { this.map.set(chatId, binding) }
  entries() { return this.map.entries() }
}

describe('createIndexedBindingStore', () => {
  it('builds session -> chat lookup from existing bindings and keeps it updated on put', async () => {
    const base = new MemoryBindingStore()
    base.map.set('chat-a', { cwd: 'D:/a', sessionId: 'session-1', updatedAt: 1 })
    const { store, index } = createIndexedBindingStore(base)
    expect(index.chatIdFor('session-1')).toBe('chat-a')
    expect(index.chatIdFor('missing')).toBeUndefined()

    await store.put('chat-b', { cwd: 'D:/b', sessionId: 'session-2', updatedAt: 2 })
    expect(index.chatIdFor('session-2')).toBe('chat-b')

    // Rebinding chat-a to another session removes its old reverse mapping.
    await store.put('chat-a', { cwd: 'D:/a', sessionId: 'session-3', updatedAt: 3 })
    expect(index.chatIdFor('session-3')).toBe('chat-a')
    expect(index.chatIdFor('session-1')).toBeUndefined()

    // Clearing the session (project selected, no session yet) removes the mapping.
    await store.put('chat-b', { cwd: 'D:/b', updatedAt: 4 })
    expect(index.chatIdFor('session-2')).toBeUndefined()
    expect(base.get('chat-b')?.sessionId).toBeUndefined()
  })

  it('keeps the oldest binding when two chats reference the same session and falls back after rebinding', async () => {
    const base = new MemoryBindingStore()
    const { store, index } = createIndexedBindingStore(base)
    await store.put('chat-a', { cwd: 'D:/a', sessionId: 'session-1', updatedAt: 1 })
    await store.put('chat-b', { cwd: 'D:/b', sessionId: 'session-1', updatedAt: 2 })
    expect(index.chatIdFor('session-1')).toBe('chat-a')
    await store.put('chat-a', { cwd: 'D:/a', sessionId: 'session-2', updatedAt: 3 })
    expect(index.chatIdFor('session-1')).toBe('chat-b')
  })
})
