import type { BindingStore } from './binding-store.js'

/** Reverse lookup sessionId -> chatId, derived from the current chat bindings. */
export interface SessionChatIndex {
  chatIdFor(sessionId: string): string | undefined
}

export interface IndexedBindingStore {
  /** Drop-in BindingStore that keeps the index in sync on every put. */
  store: BindingStore
  index: SessionChatIndex
}

/**
 * Wrap a BindingStore with a sessionId -> chatId reverse index so hot paths
 * (automation notifications, user-questions listener) do not iterate every
 * binding. The index is rebuilt from the store's entries on creation.
 */
export function createIndexedBindingStore(store: BindingStore): IndexedBindingStore {
  const sessionByChat = new Map<string, string>()
  const chatsBySession = new Map<string, Set<string>>()

  const unlink = (chatId: string): void => {
    const previous = sessionByChat.get(chatId)
    if (previous === undefined) return
    sessionByChat.delete(chatId)
    const chats = chatsBySession.get(previous)
    if (chats !== undefined) {
      chats.delete(chatId)
      if (chats.size === 0) chatsBySession.delete(previous)
    }
  }

  const link = (chatId: string, sessionId: string | undefined): void => {
    if (sessionId === undefined || sessionId.length === 0) {
      unlink(chatId)
      return
    }
    if (sessionByChat.get(chatId) === sessionId) return
    unlink(chatId)
    sessionByChat.set(chatId, sessionId)
    let chats = chatsBySession.get(sessionId)
    if (chats === undefined) {
      chats = new Set()
      chatsBySession.set(sessionId, chats)
    }
    chats.add(chatId)
  }

  for (const [chatId, binding] of store.entries?.() ?? []) {
    if (binding.sessionId !== undefined) link(chatId, binding.sessionId)
  }

  const indexed: BindingStore = {
    get: chatId => store.get(chatId),
    put: async (chatId, binding) => {
      await store.put(chatId, binding)
      link(chatId, binding.sessionId)
    },
    ...(store.entries === undefined ? {} : { entries: () => store.entries!() }),
  }

  return {
    store: indexed,
    index: {
      // Deterministic choice if (unexpectedly) several chats reference one session.
      chatIdFor: sessionId => chatsBySession.get(sessionId)?.values().next().value,
    },
  }
}
