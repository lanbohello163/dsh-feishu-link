import type { ConnectionState, IncomingAttachment, IncomingMessage, LoggerLike, PromptOutcome, SessionSummary, AgentSkillSummary, WorkspaceSummary } from '../types.js';
import type { BindingStore } from '../store/binding-store.js';
import { type TaskTodoView, type ToolCallView } from '../renderer/card-builder.js';
import type { TaskManager } from '../tasks/task-manager.js';
import { WorkspacePolicy } from './workspace-policy.js';
import type { ConsoleSnapshot } from '../console/console-manager.js';
import type { PairingService } from '../gateway/pairing.js';
import type { FeishuTaskSync } from '../tasks/feishu-task-sync.js';
import type { PendingQuestionPort } from '../questions/question-broker.js';
import { type DiagnosticsPort } from '../diagnostics.js';
export interface RoutedModelSelection {
    provider: string;
    model: string;
}
/** One routable model advertised by DSH's model catalogue. */
export interface ModelOffer {
    provider: string;
    providerName?: string;
    model: string;
    name?: string;
}
/** Minimal Agent surface the router needs; the DSH adapter supplies the real Agent. */
export interface RoutedAgent {
    readonly id: string;
    readonly status: 'idle' | 'running';
    readonly cwd?: string;
    readonly model: {
        current(): RoutedModelSelection | undefined;
    };
}
export interface PromptContext {
    chatId: string;
    messageId: string;
}
export interface PromptProgress {
    answer: string;
    reasoning: string;
    tools: ToolCallView[];
    todos?: readonly TaskTodoView[];
}
export interface PromptObserver {
    onUpdate?(snapshot: PromptProgress): void;
}
/** Live view of a turn that is already running in DSH (e.g. started in Desktop). */
export interface RunningWatch {
    /** Latest accumulated view at attach time, for the first card render. */
    readonly initial: PromptProgress;
    /** Wall-clock time the observed turn started, when DSH recorded it. */
    readonly startedAt?: number;
    /** Resolves when the observed turn ends, or with cancelled after stop(). */
    readonly done: Promise<PromptOutcome>;
    /** Stop observing without cancelling the underlying turn. */
    stop(): void;
}
export interface AgentRuntime {
    createAgent(cwd: string, workspaceId?: string): Promise<RoutedAgent>;
    resumeAgent(sessionId: string): Promise<RoutedAgent>;
    getLiveAgent(sessionId: string): RoutedAgent | undefined;
    prompt(agent: RoutedAgent, text: string, context: PromptContext, observer?: PromptObserver): Promise<PromptOutcome>;
    observeRunning?(agent: RoutedAgent, observer?: PromptObserver): RunningWatch | undefined;
    steer(agent: RoutedAgent, text: string, context: PromptContext): Promise<void>;
    cancel(agent: RoutedAgent): Promise<void>;
    selectModel(agent: RoutedAgent, provider: string, model: string): Promise<void>;
    /** Routable models for the `/model` picker; absent when the host has no catalogue. */
    listModels?(): Promise<ModelOffer[]>;
    listSessions(): Promise<SessionSummary[]>;
    listWorkspaces?(): Promise<WorkspaceSummary[]>;
    ensureWorkspace?(cwd: string, title?: string): Promise<WorkspaceSummary | undefined>;
    attachSessionToWorkspace?(sessionId: string, cwd: string): Promise<string | undefined>;
    setApprovalBinding?(chatId: string, sessionId?: string): void;
    listSkills?(options: {
        sessionId?: string;
        cwd?: string;
    }): Promise<AgentSkillSummary[]>;
    isAgentTeamEnabled?(agent: RoutedAgent): boolean | undefined;
    setAgentTeamEnabled?(agent: RoutedAgent, enabled: boolean): Promise<boolean>;
}
export interface MessagingPort {
    connectionState(): ConnectionState;
    replyText(messageId: string, text: string): Promise<void>;
    reactOnIt(messageId: string): Promise<void>;
    replyCard?(messageId: string, card: Record<string, unknown>): Promise<string>;
    patchCard?(messageId: string, card: Record<string, unknown>): Promise<void>;
    sendTextToChat?(chatId: string, text: string): Promise<void>;
    sendCardToChat?(chatId: string, card: Record<string, unknown>): Promise<unknown>;
    sendFile?(messageId: string, content: Buffer, fileName: string): Promise<void>;
    sendImage?(messageId: string, content: Buffer, fileName: string): Promise<void>;
    downloadMedia?(messageId: string, attachment: IncomingAttachment, destination: string): Promise<void>;
}
export interface SessionRouterOptions {
    runtime: AgentRuntime;
    messaging: MessagingPort;
    store: BindingStore;
    workspacePolicy: WorkspacePolicy;
    defaultCwd: string;
    logger?: LoggerLike;
    now?: () => number;
    streaming?: boolean;
    streamThrottleMs?: number;
    taskManager?: TaskManager;
    notifyThresholdMs?: number;
    console?: {
        requestUpdate(chatId: string): void;
    };
    pairing?: PairingService;
    feishuTasks?: FeishuTaskSync;
    questions?: PendingQuestionPort;
    /** One-time onboarding marker per chat (e.g. backed by the deliveries store). */
    welcomeStore?: WelcomeStore;
    /** Auto-send shareable files the Agent produced during a Feishu-driven turn (default true). */
    autoSendFiles?: boolean;
    /** Environment facts and report writer for the `/diag` command. */
    diagnostics?: DiagnosticsPort;
}
export interface WelcomeStore {
    has(chatId: string): boolean;
    mark(chatId: string): Promise<void> | void;
}
/**
 * Owns chat → session bindings, per-chat FIFO work, and M1 slash commands.
 * Ordinary text and mutating commands share a chat FIFO. Read-only commands,
 * /stop, and /steer run immediately instead of waiting behind that FIFO.
 */
export declare class SessionRouter {
    private readonly runtime;
    private readonly messaging;
    private readonly store;
    private readonly workspacePolicy;
    private readonly defaultCwd;
    private readonly logger;
    private readonly now;
    private readonly streaming;
    private readonly streamThrottleMs;
    private readonly taskManager;
    private readonly notifyThresholdMs;
    private readonly console;
    private readonly pairing;
    private readonly feishuTasks;
    private readonly questions;
    private readonly welcomeStore;
    private readonly autoSendFiles;
    private readonly diagnostics;
    private readonly welcomedChats;
    private readonly waitingApprovalChats;
    private readonly states;
    private readonly pendingSkillByChat;
    private readonly sessionOwners;
    private readonly runningWatches;
    private shuttingDown;
    private shutdownPromise;
    constructor(options: SessionRouterOptions);
    private requestConsoleUpdate;
    /** Send a short hello once per chat after the first successful binding. */
    private sendWelcomeOnce;
    /** Stop the passive running-session sync for this chat without cancelling the DSH turn. */
    private stopRunningWatch;
    private watchRunningSession;
    /**
     * After a switch: if the newly bound session is already running (typically a
     * Desktop-started turn), follow that turn and stream its progress into a
     * read-only feedback card. The watch is passive and never submits a prompt.
     */
    private startRunningWatch;
    /** Called by the approval audit hook when an approval is asked/decided for a chat. */
    setWaitingApproval(chatId: string, waiting: boolean): void;
    /** Snapshot for the persistent DSH console card (read-only, never creates a session). */
    getConsoleSnapshot(chatId: string): Promise<ConsoleSnapshot | undefined>;
    /**
     * Fast entry point. Ordinary text is queued and returns immediately;
     * commands are executed in arrival order without waiting behind the queue.
     */
    handleMessage(message: IncomingMessage): Promise<void>;
    /**
     * Stop accepting input, cancel active bridge turns, discard queued text and
     * wait until every queued operation has settled. Idempotent.
     */
    shutdown(): Promise<void>;
    /** Card button: stop the bridge-owned active turn for this chat. */
    handleCardStop(chatId: string): Promise<boolean>;
    /** Card button: create a fresh default-cwd session when this chat is idle. */
    handleCardNew(chatId: string, target?: {
        workspaceId?: string;
        cwd?: string;
    }): Promise<{
        ok: boolean;
        message: string;
    }>;
    /** Resolve after all currently queued work for one chat has settled. */
    whenIdle(chatId: string): Promise<void>;
    private stateFor;
    private enqueue;
    private enqueueCommand;
    private processText;
    private registeredRoots;
    private resolveAllowedPath;
    private comparableDefaultCwd;
    private findWorkspace;
    private createBoundAgent;
    /** Candidate files to auto-send: tool-written files plus local artifacts referenced in the answer. */
    private collectProducedCandidates;
    /**
     * Auto-send shareable files the Agent produced during this turn (docs,
     * images, archives). Source-code edits are filtered out; limits keep a
     * runaway turn from flooding the chat. Never throws.
     */
    private sendProducedFiles;
    private finalizeTrackedTask;
    private handleCommand;
    private busy;
    private handleStop;
    /** `/stop all`: cancel the active/watched turn AND drop queued ordinary messages. */
    private handleStopAll;
    private handleSteer;
    private handleNew;
    private handleCwd;
    private handleUse;
    private handleModel;
    private handleModelList;
    /** Model picker card callback. Never throws. */
    handleModelPick(chatId: string, provider: string, model: string): Promise<{
        ok: boolean;
        message: string;
    }>;
    private handleStatus;
    private handleDiag;
    private visibleWorkspaces;
    private sessionInWorkspace;
    /**
     * Sessions the Desktop sidebar would offer for a project: authoritative
     * Workspace members that are neither archived nor blank placeholders.
     */
    private workspacePickerSessions;
    private allowedSessions;
    private sessionCardData;
    private sessionPickerState;
    private handleSessions;
    /** Card callback: return the default session picker card without queueing. */
    handleSessionListView(chatId: string): Promise<Record<string, unknown>>;
    private sendSessionCard;
    private handleHelp;
    private handleSkills;
    private handleTeam;
    private handleSkillInvoke;
    /**
     * Card callback `skill:use`: remember a skill choice for this chat and turn
     * the user's next text message into the explicit `/<skill> <requirement>` prompt.
     */
    handleSkillPick(chatId: string, skillName: string): Promise<{
        ok: boolean;
        message: string;
    }>;
    private handlePair;
    private handleProjects;
    /** Card callback: return the current project picker without changing the binding. */
    handleProjectsView(chatId: string): Promise<Record<string, unknown>>;
    /** Card callback: bind the chat to a workspace, auto-selecting its most recent session when present. */
    handleWorkspaceSwitch(chatId: string, workspaceId: string): Promise<{
        ok: boolean;
        message: string;
    }>;
    /** Card callback: switch this chat to a project and prepare a fresh session for its next message. */
    handleWorkspaceNew(chatId: string, workspaceId: string): Promise<{
        ok: boolean;
        message: string;
    }>;
    /** Card callback: return a project's session picker without changing the chat binding. */
    handleWorkspaceView(chatId: string, workspaceId: string): Promise<{
        ok: boolean;
        message?: string;
        card?: Record<string, unknown>;
    }>;
    /** Card callback and /use: atomically bind workspace/session/cwd after path validation. */
    handleSessionSwitch(chatId: string, sessionId: string): Promise<{
        ok: boolean;
        message: string;
    }>;
    private performSessionSwitch;
    private handleTasks;
    private handleTask;
    private reactBestEffort;
    private reply;
}
//# sourceMappingURL=session-router.d.ts.map