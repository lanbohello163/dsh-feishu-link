import type { LoggerLike } from '../types.js';
/**
 * Feishu Open Platform "one-click create app" device flow (the same flow
 * `lark-cli config init --new` drives). The host calls the registration
 * endpoint, shows the returned verification URL as a QR code, and polls with
 * the private device_code until the user confirms in Feishu.
 *
 * Endpoint: POST https://accounts.feishu.cn/oauth/v1/app/registration
 *   action=begin  archetype=PersonalAgent auth_method=client_secret
 *   action=poll   device_code=<opaque>
 */
export declare const FEISHU_APP_REGISTRATION_ENDPOINT = "https://accounts.feishu.cn/oauth/v1/app/registration";
export interface FeishuAppRegistrationOptions {
    endpoint?: string;
    /** Test seam; defaults to globalThis.fetch. */
    fetch?: typeof fetch;
    now?: () => number;
    logger?: LoggerLike;
}
export interface AppRegistrationStartInfo {
    userCode: string;
    verificationUrl: string;
    /** PNG data URL suitable for an <img> in the DSH settings page. */
    qrDataUrl: string;
    expiresAt: number;
    intervalMs: number;
}
export type AppRegistrationPoll = {
    state: 'idle';
} | {
    state: 'pending';
} | {
    state: 'ok';
    appId: string;
    appSecret: string;
} | {
    state: 'denied';
} | {
    state: 'expired';
} | {
    state: 'error';
    message: string;
};
export declare class FeishuAppRegistrationFlow {
    private readonly endpoint;
    private readonly fetchImpl;
    private readonly now;
    private readonly logger;
    private flow;
    constructor(options?: FeishuAppRegistrationOptions);
    /** True while a QR flow is waiting for the user to scan. */
    isActive(): boolean;
    /** Start a new registration flow, replacing any previous one. */
    begin(): Promise<AppRegistrationStartInfo>;
    /** Poll for the registration result, honoring Feishu's interval and expiry. */
    poll(): Promise<AppRegistrationPoll>;
    cancel(): void;
    private post;
}
//# sourceMappingURL=app-registration.d.ts.map