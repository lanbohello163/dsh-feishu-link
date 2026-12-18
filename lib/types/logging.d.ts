import type { LoggerLike } from './types.js';
/**
 * Remove literal configured secrets and common credential field values from a
 * single log line. The returned text is safe to hand to the Host logger.
 */
export declare function redactSecrets(message: string, secrets: readonly (string | undefined)[]): string;
export declare function createSafeLogger(logger: LoggerLike, secrets: readonly (string | undefined)[]): LoggerLike;
//# sourceMappingURL=logging.d.ts.map