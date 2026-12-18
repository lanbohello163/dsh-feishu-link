import { type Domain } from '@deepseek-ai/dsh-storage-domain';
import type { BindingRecord, TaskRecord } from '../types.js';
import type { BindingStore } from './binding-store.js';
import type { TaskStore } from './task-store.js';
import type { PairingStore, PairedUser } from '../gateway/pairing.js';
export declare const feishuDomainSpec: {
    name: string;
    version: number;
    tables: {
        bindings: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<string, BindingRecord>;
        tasks: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<string, TaskRecord>;
        paired_users: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<string, PairedUser>;
        deliveries: import("@deepseek-ai/dsh-storage-domain").DomainTableSpec<string, {
            key: string;
            deliveredAt: number;
        }>;
    };
};
type BindingDomain = Pick<Domain<typeof feishuDomainSpec>, 'table'>;
/** Storage Domain adapter used by the plugin; tests can supply a structural table. */
export declare class DomainBindingStore implements BindingStore {
    private readonly domain;
    constructor(domain: BindingDomain);
    get(chatId: string): BindingRecord | undefined;
    put(chatId: string, binding: BindingRecord): Promise<void>;
    entries(): IterableIterator<[string, BindingRecord]>;
}
/** Storage Domain adapter for proactive notification dedupe keys. */
export declare class DomainDeliveryStore {
    private readonly domain;
    constructor(domain: BindingDomain);
    has(key: string): boolean;
    mark(key: string): Promise<void>;
}
/** Storage Domain adapter for users that completed /pair binding. */
export declare class DomainPairingStore implements PairingStore {
    private readonly domain;
    constructor(domain: BindingDomain);
    get(openId: string): PairedUser | undefined;
    list(): PairedUser[];
    put(user: PairedUser): Promise<void>;
    remove(openId: string): Promise<void>;
}
/** Storage Domain adapter for persisted task history. */
export declare class DomainTaskStore implements TaskStore {
    private readonly domain;
    constructor(domain: BindingDomain);
    get(taskId: string): TaskRecord | undefined;
    put(taskId: string, task: TaskRecord): Promise<void>;
    list(): TaskRecord[];
}
export {};
//# sourceMappingURL=domain.d.ts.map