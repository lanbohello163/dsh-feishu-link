import type { BindingStore } from './binding-store.js';
/** Reverse lookup sessionId -> chatId, derived from the current chat bindings. */
export interface SessionChatIndex {
    chatIdFor(sessionId: string): string | undefined;
}
export interface IndexedBindingStore {
    /** Drop-in BindingStore that keeps the index in sync on every put. */
    store: BindingStore;
    index: SessionChatIndex;
}
/**
 * Wrap a BindingStore with a sessionId -> chatId reverse index so hot paths
 * (automation notifications, user-questions listener) do not iterate every
 * binding. The index is rebuilt from the store's entries on creation.
 */
export declare function createIndexedBindingStore(store: BindingStore): IndexedBindingStore;
//# sourceMappingURL=session-chat-index.d.ts.map