import Schema from '@deepseek-ai/schemastery';
export interface Config {
    appId: string;
    appSecret?: string;
    appSecretEnv: string;
    allowUsers: string[];
    defaultCwd: string;
    allowedWorkspaces: string[];
    streaming: boolean;
    streamThrottleMs: number;
    approvalMode: 'feishu-first' | 'race';
    /**
     * Where `ask_user_question` is answered: `feishu-first` (only the Feishu card
     * can answer), `race` (Feishu card and Desktop question UI in parallel, the
     * first answer wins) or `desktop` (never intercept; only Desktop answers).
     */
    questionMode: 'feishu-first' | 'race' | 'desktop';
    approvalTimeoutSec: number;
    pinConsole: boolean;
    /** Auto-send shareable files (docs/images/archives) the Agent produced in a turn. */
    autoSendFiles: boolean;
    syncMutationTasks: boolean;
    mutationToolNames: string[];
    feishuTaskListGuid: string;
    feishuTaskMaxCompleted: number;
    /** Incremented by the configuration page to trigger a clean plugin reload. */
    configRevision: number;
}
export declare const Config: Schema<Schemastery.ObjectS<NoInfer<{
    appId: Schema<string, string, "defined">;
    appSecret: Schema<string, string, "plain">;
    appSecretEnv: Schema<string, string, "defined">;
    allowUsers: Schema<string[], string[], "defined">;
    defaultCwd: Schema<string, string, "defined">;
    allowedWorkspaces: Schema<string[], string[], "defined">;
    streaming: Schema<boolean, boolean, "defined">;
    streamThrottleMs: Schema<number, number, "defined">;
    approvalMode: Schema<"feishu-first" | "race", "feishu-first" | "race", "defined">;
    questionMode: Schema<"feishu-first" | "race" | "desktop", "feishu-first" | "race" | "desktop", "defined">;
    approvalTimeoutSec: Schema<number, number, "defined">;
    pinConsole: Schema<boolean, boolean, "defined">;
    autoSendFiles: Schema<boolean, boolean, "defined">;
    syncMutationTasks: Schema<boolean, boolean, "defined">;
    mutationToolNames: Schema<string[], string[], "defined">;
    feishuTaskListGuid: Schema<string, string, "defined">;
    feishuTaskMaxCompleted: Schema<number, number, "defined">;
    configRevision: Schema<number, number, "defined">;
}>>, Schemastery.ObjectT<NoInfer<{
    appId: Schema<string, string, "defined">;
    appSecret: Schema<string, string, "plain">;
    appSecretEnv: Schema<string, string, "defined">;
    allowUsers: Schema<string[], string[], "defined">;
    defaultCwd: Schema<string, string, "defined">;
    allowedWorkspaces: Schema<string[], string[], "defined">;
    streaming: Schema<boolean, boolean, "defined">;
    streamThrottleMs: Schema<number, number, "defined">;
    approvalMode: Schema<"feishu-first" | "race", "feishu-first" | "race", "defined">;
    questionMode: Schema<"feishu-first" | "race" | "desktop", "feishu-first" | "race" | "desktop", "defined">;
    approvalTimeoutSec: Schema<number, number, "defined">;
    pinConsole: Schema<boolean, boolean, "defined">;
    autoSendFiles: Schema<boolean, boolean, "defined">;
    syncMutationTasks: Schema<boolean, boolean, "defined">;
    mutationToolNames: Schema<string[], string[], "defined">;
    feishuTaskListGuid: Schema<string, string, "defined">;
    feishuTaskMaxCompleted: Schema<number, number, "defined">;
    configRevision: Schema<number, number, "defined">;
}>>, "plain">;
//# sourceMappingURL=config.d.ts.map