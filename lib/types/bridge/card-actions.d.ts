import type { LoggerLike } from '../types.js';
import type { SessionRouter } from '../router/session-router.js';
import type { ApprovalHub } from '../approval/approval-hub.js';
import type { UserQuestionBroker } from '../questions/question-broker.js';
import type { ConsoleManager } from '../console/console-manager.js';
export interface CardActionToast {
    type: 'success' | 'info' | 'warning' | 'error';
    content: string;
}
/** Synchronous Feishu card callback response: an optional toast while work continues in the background. */
export interface CardActionReply {
    toast?: CardActionToast;
}
/** Dependencies of the card action dispatcher; only the surfaces used by buttons are required. */
export interface CardActionDeps {
    router: Pick<SessionRouter, 'handleCardStop' | 'handleCardNew' | 'handleWorkspaceSwitch' | 'handleWorkspaceNew' | 'handleWorkspaceView' | 'handleSessionSwitch' | 'handleProjectsView' | 'handleSessionListView' | 'handleSkillPick' | 'handleModelPick'>;
    approvalHub: Pick<ApprovalHub, 'handleButton'> | undefined;
    questionBroker: Pick<UserQuestionBroker, 'handleAction'> | undefined;
    consoleManager: Pick<ConsoleManager, 'flush'> | undefined;
    sendText(chatId: string, text: string): Promise<void>;
    sendCard(chatId: string, card: Record<string, unknown>): Promise<unknown>;
    /** Unified operator policy (static allowUsers plus dynamically paired users). */
    canOperate(openId: string): boolean;
    logger: LoggerLike;
}
/**
 * Build the Feishu card callback handler. Each `action.value.type` maps to one
 * handler in a table; every handler answers synchronously (returning a toast
 * for the callback response) and runs its async work in the background.
 */
export declare function createCardActionHandler(deps: CardActionDeps): (rawEvent: unknown) => unknown;
//# sourceMappingURL=card-actions.d.ts.map