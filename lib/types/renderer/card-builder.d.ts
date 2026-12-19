import type { AgentSkillSummary, TaskRecord } from '../types.js';
/**
 * Feishu card markdown interprets `![alt](target)` as an image *key* and
 * rejects the whole card update (HTTP 400 / 230099) when the target is a local
 * path or URL. The bridge sends such files as real uploads separately, so in
 * the card text turn markdown images into plain readable text.
 */
export declare function sanitizeCardMarkdown(text: string): string;
export type TaskCardStatus = 'running' | 'waiting_approval' | 'completed' | 'cancelled' | 'failed';
export type ToolViewStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export interface ToolCallView {
    id: string;
    name: string;
    summary?: string;
    status: ToolViewStatus;
}
export interface TaskTodoView {
    content: string;
    status: 'pending' | 'in_progress' | 'completed';
}
export interface TaskCardState {
    chatId: string;
    sessionId?: string;
    workspaceId?: string;
    cwd?: string;
    status: TaskCardStatus;
    startedAt: number;
    finishedAt?: number;
    answer: string;
    reasoning: string;
    tools: ToolCallView[];
    todos?: readonly TaskTodoView[];
    notice?: string;
    approval?: {
        toolName: string;
        reason?: string;
    };
}
export type ApprovalCardStatus = 'pending' | 'allowed-once' | 'rejected' | 'cancelled' | 'expired' | 'desktop-allowed-once' | 'desktop-rejected';
export interface ApprovalCardState {
    approvalId: string;
    toolName: string;
    reason?: string;
    argumentsSummary?: string;
    status: ApprovalCardStatus;
    operatorOpenId?: string;
}
export interface ProjectPickerItem {
    id: string;
    title: string;
    path: string;
}
export interface ProjectListCardState {
    projects: readonly ProjectPickerItem[];
    currentWorkspaceId?: string;
}
export interface SessionPickerItem {
    sessionId: string;
    title?: string;
    workspaceTitle?: string;
    cwd?: string;
    updatedAt: number;
    running: boolean;
    archived?: boolean;
}
export interface SessionListCardState {
    scopeLabel: string;
    sessions: readonly SessionPickerItem[];
    currentSessionId?: string;
    totalCount?: number;
}
export interface TaskCardOptions {
    now?: number;
    maxAnswerChars?: number;
    maxReasoningChars?: number;
}
type CardObject = Record<string, unknown>;
export declare const MAX_CARD_ANSWER_CHARS = 6000;
export declare function truncateCardText(text: string, max: number): {
    text: string;
    truncated: boolean;
};
/** Build a Feishu JSON 2.0 task card. */
export declare function buildTaskCard(state: TaskCardState, options?: TaskCardOptions): CardObject;
/** Build a high-visibility approval card for a DSH `approval/request`. */
export declare function buildApprovalCard(state: ApprovalCardState): CardObject;
/** Plain summary card sent proactively when a long tracked task settles. */
export declare function buildTaskNotificationCard(task: TaskRecord): CardObject;
/** Project picker shown by /projects and /ws. */
export declare function buildProjectListCard(state: ProjectListCardState): CardObject;
/** Session picker shown by /sessions and "查看会话" buttons. */
export declare function buildSessionListCard(state: SessionListCardState): CardObject;
/** Command help as an interactive card, as specified for stage 2. */
export declare function buildHelpCard(): CardObject;
export interface SkillListCardState {
    skills: readonly AgentSkillSummary[];
    scopeLabel?: string;
}
export interface ModelListCardState {
    models: ReadonlyArray<{
        provider: string;
        model: string;
        name?: string;
        providerName?: string;
    }>;
    current?: {
        provider: string;
        model: string;
    };
    limit?: number;
}
/** Card with a "use this model" button per routable DSH model. */
export declare function buildModelListCard(state: ModelListCardState): CardObject;
/** Card listing the user-invocable skills visible to the current session. */
export declare function buildSkillListCard(state: SkillListCardState): CardObject;
export type ConsoleState = 'idle' | 'running' | 'waiting_approval' | 'failed' | 'disconnected';
export interface ConsoleCardState {
    chatId: string;
    workspaceId?: string;
    projectTitle?: string;
    cwd?: string;
    sessionId?: string;
    sessionTitle?: string;
    modelLabel?: string;
    state: ConsoleState;
    connectionState: string;
}
/** Compact, persistent Pin console card. One card per chat, updated in place. */
export declare function buildConsoleCard(state: ConsoleCardState): CardObject;
export type AutomationKind = 'schedule' | 'goal' | 'job';
export type AutomationOutcome = 'completed' | 'failed' | 'blocked' | 'cancelled' | 'incomplete';
export interface AutomationCardState {
    kind: AutomationKind;
    sessionId: string;
    title: string;
    outcome: AutomationOutcome;
    summary?: string;
    detail?: string;
    startedAt?: number;
    finishedAt?: number;
}
/** Compact proactive notification card for schedule/goal/background-job automation. */
export declare function buildAutomationCard(state: AutomationCardState): CardObject;
export {};
//# sourceMappingURL=card-builder.d.ts.map