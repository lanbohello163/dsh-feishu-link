import type { TaskRecord } from '../types.js';
import type { TaskStore } from '../store/task-store.js';
export interface TaskManagerOptions {
    store: TaskStore;
    now?: () => number;
    firstNumber?: number;
}
export interface CreateTaskInput {
    chatId: string;
    sessionId: string;
    prompt: string;
    messageId?: string;
}
/**
 * Assigns short persistent ids (T-1000, T-1001, ...) and records task status.
 * Numbering resumes from the highest existing persisted id after a restart.
 */
export declare class TaskManager {
    private readonly store;
    private readonly now;
    private readonly firstNumber;
    private nextNumber;
    private initializing;
    constructor(options: TaskManagerOptions);
    private init;
    create(input: CreateTaskInput): Promise<TaskRecord>;
    get(taskId: string): TaskRecord | undefined;
    listRecent(limit?: number, chatId?: string): TaskRecord[];
    update(taskId: string, patch: Partial<Omit<TaskRecord, 'taskId' | 'chatId' | 'createdAt'>>): Promise<TaskRecord | undefined>;
    /**
     * Reflect a pending approval on the newest active task for this chat.
     */
    setWaitingApproval(chatId: string, waiting: boolean): Promise<void>;
}
//# sourceMappingURL=task-manager.d.ts.map