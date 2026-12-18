import type { LoggerLike } from '../types.js';
export interface AutomationObserverOptions {
    rootEvents: {
        on: (...args: any[]) => unknown;
    };
    optionalService?: (name: string) => unknown;
    /** Live agent status lookup, used to recover turns that started before this observer instance. */
    isSessionRunning?: (sessionId: string) => boolean;
    findChatBySession(sessionId: string): string | undefined;
    sendCard(chatId: string, card: Record<string, unknown>): Promise<unknown>;
    hasDelivered(key: string): Promise<boolean> | boolean;
    markDelivered(key: string): Promise<void> | void;
    now?: () => number;
    logger?: LoggerLike;
}
export interface ScheduleReminder {
    scheduleId: string;
    occurrenceAt: string;
}
/** Parse schedule delivery markers. Returns undefined for [SCHEDULE CHANGE] notices and malformed text. */
export declare function parseScheduleReminders(text: string): ScheduleReminder[] | undefined;
/**
 * Observes DSH automation activity for chats bound to a session and sends a
 * concise completion card: schedule deliveries, goal completion/blocking and
 * background-job settlements. Push dedupe keys are persisted through callbacks.
 */
export declare class AutomationObserver {
    private readonly options;
    private readonly logger;
    private readonly now;
    private readonly disposers;
    private readonly openTurn;
    private readonly turnText;
    private readonly pendingSchedule;
    private readonly jobOrigin;
    private readonly handled;
    private disposed;
    constructor(options: AutomationObserverOptions);
    dispose(): void;
    private listen;
    private subscribeJobs;
    private originOfCurrentTurn;
    private handleSessionEvent;
    private handleGoalChanged;
    private handleJobEvent;
    private deliver;
}
//# sourceMappingURL=automation-observer.d.ts.map