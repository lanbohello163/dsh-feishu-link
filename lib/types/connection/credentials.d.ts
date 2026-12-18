import type { Config } from '../config.js';
/**
 * Resolve the app secret with environment variables taking precedence.
 * Blank environment values fall through to the inline value.
 */
export declare function resolveAppSecret(config: Pick<Config, 'appSecretEnv' | 'appSecret'>, env?: Readonly<Record<string, string | undefined>>): string | undefined;
//# sourceMappingURL=credentials.d.ts.map