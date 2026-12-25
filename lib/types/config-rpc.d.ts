import type { Context } from '@deepseek-ai/cordis';
import type { AppRegistrationPoll, AppRegistrationStartInfo } from './connection/app-registration.js';
export declare const CONFIG_RPC_CHANNEL = "/feishu-bridge-config";
export interface ConfigRpcSnapshot {
    appId: string;
    appSecretEnv: string;
    secretConfigured: boolean;
    secretSource?: string;
    credentialsAvailable: boolean;
    defaultCwd: string;
    allowedWorkspaces: string[];
    streaming: boolean;
    approvalMode: 'feishu-first' | 'race';
    questionMode: 'feishu-first' | 'race' | 'desktop';
    approvalTimeoutSec: number;
    connectionState: string;
    configAvailable: boolean;
    pinConsole: boolean;
    autoSendFiles: boolean;
    syncMutationTasks: boolean;
    mutationToolNames: string[];
    feishuTaskListGuid: string;
    feishuTaskMaxCompleted: number;
    pairing?: {
        code: string;
        expiresAt: number;
        remainingMs: number;
    };
    pairedUsers: Array<{
        openId: string;
        chatId: string;
        pairedAt: number;
    }>;
    pluginVersion?: string;
    logFile?: string;
    recentLogs?: Array<{
        at: number;
        level: string;
        message: string;
    }>;
}
export interface ConfigRpcPatch {
    appId?: string;
    appSecretEnv?: string;
    /** Plain secret only travels over the owner-only local RPC to be stored via ctx.credentials; never returned. */
    appSecret?: string;
    defaultCwd?: string;
    allowedWorkspaces?: string[];
    streaming?: boolean;
    approvalMode?: 'feishu-first' | 'race';
    questionMode?: 'feishu-first' | 'race' | 'desktop';
    approvalTimeoutSec?: number;
    pinConsole?: boolean;
    autoSendFiles?: boolean;
    syncMutationTasks?: boolean;
    mutationToolNames?: string[];
    feishuTaskListGuid?: string;
    feishuTaskMaxCompleted?: number;
}
export interface FeishuConfigRpcDeps {
    snapshot(): Promise<ConfigRpcSnapshot> | ConfigRpcSnapshot;
    save(patch: ConfigRpcPatch): Promise<void>;
    generatePairingCode(): Promise<{
        code: string;
        expiresAt: number;
        remainingMs: number;
    }> | {
        code: string;
        expiresAt: number;
        remainingMs: number;
    };
    listPairedUsers(): Promise<Array<{
        openId: string;
        chatId: string;
        pairedAt: number;
    }>>;
    unpairUser(openId: string): Promise<void>;
    /** Start the Feishu one-click app registration QR flow (optional for bootstrapping tests). */
    registrationBegin?: () => Promise<AppRegistrationStartInfo>;
    /** Poll the registration flow; the RPC layer persists credentials on `ok`. */
    registrationPoll?: () => Promise<AppRegistrationPoll>;
    registrationCancel?: () => void;
}
export declare function validateConfigPatch(value: unknown): ConfigRpcPatch;
/**
 * Registers the owner-only local RPC used by the bundle configuration page.
 * Must be called before any early return in apply so the page can repair an
 * incomplete configuration. Uses ctx.inject so it becomes available only when
 * the Desktop web composition provides connection/webServer/configEditor.
 */
export declare function registerConfigRpc(ctx: Context, deps: FeishuConfigRpcDeps): void;
//# sourceMappingURL=config-rpc.d.ts.map