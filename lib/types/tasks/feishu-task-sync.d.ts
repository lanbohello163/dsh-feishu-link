import type { LoggerLike, TaskRecord, TaskStatus } from '../types.js';
import type { TaskStore } from '../store/task-store.js';
export interface FeishuTaskCreateInput {
    summary: string;
    description: string;
    assigneeOpenId?: string;
    tasklistGuid?: string;
    completedAt?: number;
}
export interface FeishuTaskDetail {
    guid: string;
    summary?: string;
    description?: string;
    completedAt?: string;
}
export interface FeishuTaskAttachmentInfo {
    guid: string;
    name: string;
    size?: number;
    url?: string;
}
export interface FeishuTaskApi {
    createTask(input: FeishuTaskCreateInput): Promise<{
        guid: string;
    }>;
    updateTask(guid: string, patch: {
        completedAt?: number;
        description?: string;
        summary?: string;
    }): Promise<void>;
    deleteTask(guid: string): Promise<void>;
    addComment?(guid: string, content: string): Promise<void>;
    getTask?(guid: string): Promise<FeishuTaskDetail | undefined>;
    listAttachments?(guid: string): Promise<FeishuTaskAttachmentInfo[]>;
    downloadAttachment?(url: string): Promise<Buffer>;
}
export interface FeishuTaskSyncOptions {
    api: FeishuTaskApi;
    store: TaskStore;
    enabled: boolean;
    mutationToolNames: readonly string[];
    tasklistGuid?: string;
    maxCompleted?: number;
    now?: () => number;
    logger?: LoggerLike;
}
export interface FeishuTaskStartInput {
    taskId: string;
    chatId: string;
    sessionId: string;
    prompt: string;
    tools: readonly {
        name: string;
    }[];
    assigneeOpenId?: string;
}
export interface FeishuTaskLoadResult {
    ok: true;
    title: string;
    description: string;
    completed: boolean;
    attachments: Array<{
        name: string;
        buffer: Buffer;
    }>;
}
export type FeishuUserTaskLoadResult = FeishuTaskLoadResult | {
    ok: false;
    reason: 'forbidden' | 'not_found' | 'error';
    message: string;
};
export interface FeishuUserTaskAttachInput {
    taskId: string;
    guid: string;
    title: string;
    sessionId: string;
    projectTitle?: string;
}
/** Best-effort sync of DSH tasks with Feishu Task v2, in both directions. */
export declare class FeishuTaskSync {
    private readonly api;
    private readonly store;
    private readonly enabled;
    private readonly mutationToolNames;
    private readonly tasklistGuid;
    private readonly maxCompleted;
    private readonly now;
    private readonly logger;
    /** One in-flight create promise per local task, so concurrent stream updates cannot duplicate tasks. */
    private readonly creatingTasks;
    constructor(options: FeishuTaskSyncOptions);
    get isEnabled(): boolean;
    isMutationTask(tools: readonly {
        name: string;
    }[]): boolean;
    /**
     * Called while a prompt streams; creates the Feishu task on the first
     * mutating tool call and immediately writes a "processing" comment.
     */
    observe(input: FeishuTaskStartInput): Promise<boolean>;
    private createTask;
    /** Called when the tracked task reaches a terminal state. */
    finalize(taskId: string, status: TaskStatus, summary?: string, error?: string): Promise<void>;
    /**
     * Startup reconciliation: retry terminal tasks whose Feishu completion
     * update/comment failed or was interrupted (e.g. by a plugin reload).
     */
    reconcile(): Promise<void>;
    /**
     * Fetch a user-sent task's details and attachments with the bot identity.
     * Never throws: callers turn failures into a friendly reply.
     */
    loadUserTask(taskGuid: string): Promise<FeishuUserTaskLoadResult>;
    /** Link the local task to a user-origin Feishu task and write the start comment. */
    attachUserTask(input: FeishuUserTaskAttachInput): Promise<void>;
    /** Keep at most maxCompleted completed synced tasks; delete older ones from Feishu. */
    pruneCompleted(): Promise<void>;
    private giveUp;
    private comment;
}
export type { TaskRecord };
//# sourceMappingURL=feishu-task-sync.d.ts.map