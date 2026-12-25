import type { UserQuestionBroker } from './question-broker.js';
export type UserQuestionMode = 'feishu-first' | 'race' | 'desktop';
export interface UserQuestionListenerOptions {
    mode: UserQuestionMode;
    /** false once the plugin is unloading. */
    active: () => boolean;
    broker: () => UserQuestionBroker | undefined;
    chatIdForSession: (sessionId: string) => string | undefined;
    /**
     * Race mode: DSH's host gateway (`ctx.get('typertGateway')`). After the
     * Feishu side answered, the pending forwarded Desktop request is cancelled
     * through it so the Desktop question card removes itself.
     */
    gateway?: () => unknown;
    /** Race mode diagnostics: called once after the waiter ended. */
    onDismiss?: (sessionId: string, dismissed: boolean) => void;
}
/**
 * Build the listener for DSH's `user-questions/request` waterfall.
 *
 * It is registered with `prepend: true`, so it runs before the Desktop/Web
 * answerer (which reaches the browser through `api-remotes`). Returning a
 * promise here resolves the waterfall and the Desktop never sees the request
 * — which is why `questionMode` matters:
 *
 * - `feishu-first`: the Feishu card answers alone (the old behaviour).
 * - `race`: the Feishu card is posted and `next()` runs the Desktop answerer
 *   in parallel; the first valid answer resolves the waterfall.
 * - `desktop`: do not intercept at all; just hand the request down to Desktop.
 *
 * Unbound sessions, sessions without an agent id and a stopped plugin always
 * fall through to `next()`.
 */
export declare function createUserQuestionListener(options: UserQuestionListenerOptions): (request: unknown, next: () => Promise<unknown>) => Promise<unknown>;
/** Error code used for the cancellation of a Desktop request answered from Feishu. */
export declare const FEISHU_ANSWERED_CODE = "FEISHU_ANSWERED";
/** Pending forwarded `user-questions/request` entries for one agent. */
export declare function pendingQuestionEvents(gateway: unknown, agentId: string): Set<object>;
/**
 * Withdraw the pending forwarded `user-questions/request` Remote events that
 * belong to `agentId` after Feishu answered the question first.
 *
 * DSH's `typertGateway` has no public "cancel one forwarded event" method (only
 * `getPendingRemoteEvents` to inspect). When the Feishu answer wins the race
 * the Desktop client would otherwise keep waiting on `next()` forever and its
 * question card would stay on screen. `cancelRemoteEvent` is the gateway's
 * own path for ending a forwarded event: it sends the `cancel` frame to the
 * Desktop client, which aborts that request's signal and removes the card.
 *
 * `exclude` names entries that were already pending before our `next()` call
 * (a parallel question for the same agent); they are left untouched.
 *
 * The access is defensive: if a future DSH renames the fields, this returns
 * false and the Feishu answer still resolves the question (the Desktop card
 * then only clears on its own state refresh).
 */
export declare function dismissDesktopQuestion(gateway: unknown, agentId: string, exclude?: ReadonlySet<object>): boolean;
//# sourceMappingURL=question-listener.d.ts.map