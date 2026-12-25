import type { LoggerLike } from '../types.js';
export interface UserQuestionOptionLike {
    label: string;
    description?: string;
}
export interface UserQuestionItemLike {
    id: string;
    question: string;
    detail?: string;
    header?: string;
    options?: readonly UserQuestionOptionLike[];
    multiSelect?: boolean;
}
export interface UserQuestionRequestLike {
    questions: readonly UserQuestionItemLike[];
    signal?: AbortSignal;
    agent?: {
        id?: string;
    };
    wait?: {
        callId?: string;
        timed?: boolean;
    };
}
export interface UserQuestionAnswerItem {
    id: string;
    selected: string[];
    custom?: string;
}
export interface UserQuestionAnswer {
    answers: UserQuestionAnswerItem[];
}
export interface UserQuestionMessaging {
    sendCardToChat(chatId: string, card: Record<string, unknown>): Promise<string>;
    patchCard(messageId: string, card: Record<string, unknown>): Promise<void>;
}
export interface UserQuestionBrokerOptions {
    messaging: UserQuestionMessaging;
    logger?: LoggerLike;
}
export interface UserQuestionHandleOptions {
    /**
     * Race mode: a second answerer (the Desktop question UI, reached through the
     * downstream waterfall `next()`), asked in parallel with the Feishu card.
     * The first valid answer wins; a rejected or unavailable Desktop answerer
     * leaves the Feishu card in charge.
     */
    competing?: () => Promise<unknown>;
}
/** Router-facing port: while a question awaits custom text, the next plain message is its answer. */
export interface PendingQuestionPort {
    hasPendingText(chatId: string): boolean;
    answerText(chatId: string, text: string): Promise<boolean>;
}
export interface UserQuestionActionValue {
    action?: string;
    type?: string;
    requestId?: string;
    questionId?: string;
    optionIndex?: number;
}
/**
 * Bridges DSH's ask_user_question waterfall to Feishu: renders the questions
 * as a JSON 2.0 card with option buttons and resolves the originating tool
 * call with the structured answer. Bound sessions are answered from Feishu.
 */
export declare class UserQuestionBroker implements PendingQuestionPort {
    private readonly messaging;
    private readonly logger;
    private readonly runs;
    private disposed;
    constructor(options: UserQuestionBrokerOptions);
    handle(chatId: string, request: UserQuestionRequestLike, options?: UserQuestionHandleOptions): Promise<UserQuestionAnswer>;
    /** Race mode: the Desktop UI answered first. Close the Feishu card without buttons. */
    private settleFromDesktop;
    /** Apply one card callback for a question card. Returns false when it no longer applies. */
    handleAction(chatId: string, value: UserQuestionActionValue): Promise<boolean>;
    /** True when this chat's next plain message should be consumed as a custom question answer. */
    hasPendingText(chatId: string): boolean;
    /**
     * Consume a plain text message as a custom answer. Slash input other than
     * /cancel is left for the normal command/passthrough router.
     */
    answerText(chatId: string, text: string): Promise<boolean>;
    /** Unload: fail all pending questions (the tool returns an error) and close their cards. */
    dispose(): void;
    private findAwaitingRun;
    private advanceAwaiting;
    private allCommitted;
    private serialize;
    private finish;
    private cancelRun;
    private removeRun;
    private cardState;
    private render;
}
//# sourceMappingURL=question-broker.d.ts.map