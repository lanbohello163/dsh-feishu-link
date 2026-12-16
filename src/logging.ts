import type { LoggerLike } from './types.js'

/**
 * Remove literal configured secrets and common credential field values from a
 * single log line. The returned text is safe to hand to the Host logger.
 */
export function redactSecrets(message: string, secrets: readonly (string | undefined)[]): string {
  let output = message
  const literals = [...new Set(
    secrets.filter((secret): secret is string => typeof secret === 'string' && secret.length > 0),
  )].sort((a, b) => b.length - a.length)

  for (const secret of literals) output = output.split(secret).join('[REDACTED]')

  return output.replace(
    /((?:"?(?:app_secret|appSecret|tenant_access_token|app_access_token)"?\s*[:=]\s*"?))([^"\s,}&]+)/gi,
    '$1[REDACTED]',
  )
}

export function createSafeLogger(
  logger: LoggerLike,
  secrets: readonly (string | undefined)[],
): LoggerLike {
  return {
    info: message => logger.info(redactSecrets(message, secrets)),
    warn: message => logger.warn(redactSecrets(message, secrets)),
    error: message => logger.error(redactSecrets(message, secrets)),
  }
}
