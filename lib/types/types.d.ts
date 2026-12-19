export interface IncomingMessage {
    eventId: string;
    messageId: string;
    chatId: string;
    chatType: 'p2p';
    senderOpenId: string;
    messageType: 'text' | 'image' | 'file' | 'post' | 'todo' | 'interactive';
    text: string;
    createTime?: number;
    attachments?: IncomingAttachment[];
}
export interface IncomingAttachment {
    kind: 'image' | 'file';
    fileKey: string;
    fileName?: string;
}
export interface CardActionValue {
    action: string;
    type?: string;
    chatId?: string;
    cwd?: string;
    workspaceId?: string;
    sessionId?: string;
    approvalId?: string;
    decision?: 'allow' | 'reject';
    [key: string]: unknown;
}
export interface ParsedCardAction {
    operatorOpenId: string;
    chatId: string;
    messageId: string;
    value: CardActionValue;
}
export type ConnectionState = 'stopped' | 'starting' | 'connected' | 'reconnecting' | 'failed';
export interface LoggerLike {
    info(message: string): void;
    warn(message: string): void;
    error(message: string): void;
}
export interface SessionSummary {
    sessionId: string;
    cwd?: string;
    updatedAt: number;
    running: boolean;
    title?: string;
    workspaceId?: string;
    blank?: boolean;
    archived?: boolean;
}
export interface WorkspaceSummary {
    id: string;
    title: string;
    path: string;
    /** Authoritative Workspace membership as shown in the Desktop sidebar. */
    sessionIds?: readonly string[];
}
export interface AgentSkillSummary {
    name: string;
    description: string;
    whenToUse?: string;
    path?: string;
}
export interface BindingRecord {
    sessionId?: string;
    cwd: string;
    workspaceId?: string;
    consoleMessageId?: string;
    updatedAt: number;
}
export type PromptOutcome = {
    kind: 'completed';
    text: string;
    files?: string[];
} | {
    kind: 'empty';
    files?: string[];
} | {
    kind: 'cancelled';
    reason?: string;
} | {
    kind: 'failed';
    message: string;
};
export type TaskStatus = 'queued' | 'running' | 'waiting_approval' | 'done' | 'failed' | 'cancelled';
export interface TaskRecord {
    taskId: string;
    chatId: string;
    sessionId: string;
    prompt: string;
    status: TaskStatus;
    createdAt: number;
    startedAt?: number;
    finishedAt?: number;
    messageId?: string;
    summary?: string;
    error?: string;
    mutated?: boolean;
    feishuTaskGuid?: string;
    feishuTaskClosedAt?: number;
    /** Where the Feishu Task came from: created by the bridge, or received from a user. */
    origin?: 'plugin' | 'user';
}
//# sourceMappingURL=types.d.ts.map