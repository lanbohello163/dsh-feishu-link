import { type ContextFormed } from '@deepseek-ai/dsh-llm';
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval';
import type { AgentRuntime, PromptContext, PromptObserver, RoutedAgent, RoutedModelSelection, RunningWatch, ModelOffer } from '../router/session-router.js';
import type { AgentSkillSummary, PromptOutcome, SessionSummary, WorkspaceSummary } from '../types.js';
declare module '@deepseek-ai/dsh-llm/types' {
    interface MessageSourceMap {
        'feishu-bridge': {
            kind: 'feishu-bridge';
            chatId: string;
            messageId: string;
        } & ContextFormed;
    }
}
export interface DshSessionEventLike {
    readonly seq: number;
    readonly type: string;
    readonly data?: unknown;
    /** Unix epoch milliseconds at append (present on real DSH session events). */
    readonly time?: number;
}
export interface DshModelLike {
    current(): Readonly<RoutedModelSelection> | undefined;
    select(selection: Readonly<RoutedModelSelection>): void;
}
export interface DshInboxLike {
    readonly nextTurn: readonly {
        readonly id: string;
    }[];
    readonly nextStep: readonly {
        readonly id: string;
    }[];
    remove(messageId: string): boolean;
}
/** Structural subset of the installed @deepseek-ai/dsh-agent Agent. */
export interface DshAgentLike {
    readonly id: string;
    readonly status: 'idle' | 'running';
    readonly session: {
        readonly header: {
            readonly id?: string;
            readonly cwd?: string;
            readonly createdAt?: number;
        };
        snapshotEvents(): readonly DshSessionEventLike[];
    };
    readonly model: DshModelLike;
    readonly inbox?: DshInboxLike;
    readonly ctx?: {
        on(eventName: string, listener: (...args: unknown[]) => unknown): unknown;
    };
    followup(message: unknown): void;
    steer(message: unknown): void;
    cancel(cause: {
        kind: 'user';
    }, options?: {
        keepInbox?: boolean;
    }): void;
    whenIdle(): Promise<void>;
}
export interface DshAgentHandleLike {
    readonly agent: DshAgentLike;
    dispose(): Promise<void>;
}
export interface DshAgentsPort {
    get(id: string): DshAgentLike | undefined;
    list(): DshAgentLike[];
    create(options: unknown): Promise<DshAgentHandleLike>;
    resume(options: unknown): Promise<DshAgentHandleLike>;
}
export interface DshSessionSummaryLike {
    readonly sessionId: string;
    readonly cwd?: string;
    readonly updatedAt: number;
    readonly running: boolean;
    readonly title?: string;
    readonly workspaceId?: string;
    readonly blank?: boolean;
    readonly origin?: string;
}
/** Structural subset of the installed ctx.sessionController service. */
export interface DshSessionControllerPort {
    create(request: unknown): Promise<{
        sessionId: string;
    }>;
    resolveAgent(sessionId: string): Promise<{
        agent: DshAgentLike;
    } | {
        error: unknown;
    }>;
    list(request: unknown, signal: AbortSignal): Promise<{
        items: readonly DshSessionSummaryLike[];
    }>;
}
export interface DshWorkspaceLike {
    readonly id: string;
    readonly title: string;
    /** DSH <= 0.3: the workspace directory. DSH 0.4 moved it to the default environment. */
    readonly path?: string;
    /** DSH >= 0.4: environment whose main directory is this workspace's directory. */
    readonly defaultEnvironmentId?: string;
    readonly sessionIds?: readonly string[];
    attachSession?(sessionId: string): Promise<void>;
}
export interface DshWorkspaceRegistryPort {
    list(): DshWorkspaceLike[];
    create(path: string, title?: string): Promise<DshWorkspaceLike>;
    readonly archivedSessionIds?: readonly string[];
    /** DSH >= 0.4 environment store; resolves a workspace's main directory. */
    readonly environments?: {
        mainDirectory(environmentId: string): string;
    };
    /** DSH >= 0.4 canonical path lookup. */
    resolveByPath?(path: string): Promise<DshWorkspaceLike | undefined>;
}
export interface DshSessionQueryPort {
    listSessions(signal?: AbortSignal): Promise<readonly {
        readonly header: {
            readonly id: string;
            readonly cwd?: string;
            readonly createdAt?: number;
            readonly origin?: string;
        };
        readonly live?: boolean;
        readonly persisted?: boolean;
    }[]>;
    readTitleSnapshots?(sessionIds: readonly string[], signal?: AbortSignal): Promise<readonly unknown[]>;
    readTitle?(sessionId: string, signal?: AbortSignal): Promise<unknown>;
}
export interface DshAgentRuntimeOptions {
    agents: DshAgentsPort;
    sessionController?: DshSessionControllerPort;
    workspaceRegistry?: DshWorkspaceRegistryPort;
    sessionQuery?: DshSessionQueryPort;
    serviceLookup?: (serviceName: string) => unknown;
    generateSessionId?: () => string;
    validateModel?: (selection: Readonly<RoutedModelSelection>) => void | Promise<void>;
    approvalHandler?: (request: BridgeApprovalRequest) => Promise<ApprovalOutcome>;
    approvalMode?: 'feishu-first' | 'race';
    rootEvents?: {
        on: (...args: any[]) => unknown;
    };
}
export interface BridgeApprovalRequest {
    chatId: string;
    messageId?: string;
    toolName: string;
    callId?: string;
    reason?: string;
    argumentsSummary?: string;
    competingDecision?: () => Promise<ApprovalOutcome>;
    signal?: AbortSignal;
}
/**
 * Fold only this turn's durable events into a bridge reply decision.
 * A baseline of -1 includes every event in the array.
 */
export declare function promptOutcomeFromEvents(events: readonly DshSessionEventLike[], baselineSeq: number): PromptOutcome;
/**
 * Attribute a reply to the exact UserMessage the bridge submitted, so another
 * turn on the same Agent (Desktop or a later prompt) cannot steal the result.
 */
export declare function promptOutcomeForMessage(events: readonly DshSessionEventLike[], baselineSeq: number, messageId: string): PromptOutcome;
/**
 * DSH implementation of the router's AgentRuntime seam.
 * Uses ctx.sessionController when present so sessions stay interoperable with
 * Desktop history; otherwise uses ctx.agents directly.
 */
export declare class DshAgentRuntime implements AgentRuntime {
    private readonly agents;
    private sessionController;
    private workspaceRegistry;
    private sessionQuery;
    private readonly serviceLookup;
    private readonly generateSessionId;
    private readonly validateModel;
    private readonly approvalHandler;
    private readonly approvalMode;
    private readonly views;
    private readonly raws;
    private readonly activePrompts;
    private readonly approvalChatBySession;
    private readonly boundSessionByChat;
    private readonly persistentApprovalDisposers;
    private readonly persistentApprovalRaw;
    private readonly rootEventDisposers;
    constructor(options: DshAgentRuntimeOptions);
    /** Resolve optional DSH services at call time so a later provider activation cannot leave the bridge degraded. */
    private refreshOptionalServices;
    /** Wrap a live DSH Agent in the stable view the router consumes. */
    asRoutedAgent(raw: DshAgentLike): RoutedAgent;
    /** Route approvals of this chat's currently bound session to this plugin (even for Desktop-started turns). */
    setApprovalBinding(chatId: string, sessionId?: string): void;
    /** Remove all plugin-owned agent approval listeners and root event hooks. */
    dispose(): void;
    private ensurePersistentApproval;
    private removePersistentApproval;
    createAgent(cwd: string, workspaceId?: string): Promise<RoutedAgent>;
    listWorkspaces(): Promise<WorkspaceSummary[]>;
    listSkills(options?: {
        sessionId?: string;
        cwd?: string;
    }): Promise<AgentSkillSummary[]>;
    isAgentTeamEnabled(agent: RoutedAgent): boolean | undefined;
    setAgentTeamEnabled(agent: RoutedAgent, enabled: boolean): Promise<boolean>;
    ensureWorkspace(cwd: string, title?: string): Promise<WorkspaceSummary | undefined>;
    attachSessionToWorkspace(sessionId: string, cwd: string): Promise<string | undefined>;
    /** Find the workspace whose main directory is `cwd` (DSH 0.4 canonical lookup, else ordered scan). */
    private findWorkspaceByPath;
    resumeAgent(sessionId: string): Promise<RoutedAgent>;
    getLiveAgent(sessionId: string): RoutedAgent | undefined;
    /**
     * Follow the turn that is already running on a live agent (for example a
     * Desktop-started main-session task) without submitting any new prompt.
     * Returns undefined when the agent is idle, has no visible active turn, or
     * exposes no live event context.
     */
    observeRunning(agent: RoutedAgent, observer?: PromptObserver): RunningWatch | undefined;
    prompt(agent: RoutedAgent, text: string, context: PromptContext, observer?: PromptObserver): Promise<PromptOutcome>;
    steer(agent: RoutedAgent, text: string, context: PromptContext): Promise<void>;
    cancel(agent: RoutedAgent): Promise<void>;
    selectModel(agent: RoutedAgent, provider: string, model: string): Promise<void>;
    /** Routable models from DSH's modelController catalogue (provider-grouped). */
    listModels(): Promise<ModelOffer[]>;
    listSessions(): Promise<SessionSummary[]>;
    private rawOf;
}
//# sourceMappingURL=dsh-agent-runtime.d.ts.map