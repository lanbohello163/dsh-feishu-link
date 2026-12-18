import type { BindingRecord } from '../types.js';
/** Persistent chat → DSH session ownership. */
export interface BindingStore {
    get(chatId: string): BindingRecord | undefined;
    put(chatId: string, binding: BindingRecord): Promise<void>;
    entries?(): IterableIterator<[string, BindingRecord]>;
}
//# sourceMappingURL=binding-store.d.ts.map