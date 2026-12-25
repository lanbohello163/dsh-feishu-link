type CardObject = Record<string, unknown>;
export interface QuestionCardOptionState {
    /** Submitted answer value (the label without the recommendation suffix). */
    label: string;
    displayLabel: string;
    description?: string;
    recommended?: boolean;
}
export interface QuestionCardQuestionState {
    id: string;
    question: string;
    detail?: string;
    header?: string;
    multiSelect: boolean;
    options: readonly QuestionCardOptionState[];
    selected: readonly string[];
    custom?: string;
    committed: boolean;
    awaitingText?: boolean;
}
export interface QuestionCardState {
    requestId: string;
    questions: readonly QuestionCardQuestionState[];
    settled: boolean;
    cancelled?: boolean;
    /** Settled because the Desktop question UI answered first (race mode). */
    answeredOnDesktop?: boolean;
}
/** Mirror DSH Web's convention: the submitted value drops the "(Recommended)" suffix. */
export declare function splitRecommendedLabel(label: string): {
    label: string;
    recommended: boolean;
};
/** Interactive Feishu card for DSH's ask_user_question requests. */
export declare function buildQuestionCard(state: QuestionCardState): CardObject;
export {};
//# sourceMappingURL=question-card.d.ts.map