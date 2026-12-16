import type { Config } from '../config.js'

/**
 * Resolve the app secret with environment variables taking precedence.
 * Blank environment values fall through to the inline value.
 */
export function resolveAppSecret(
  config: Pick<Config, 'appSecretEnv' | 'appSecret'>,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  const envName = config.appSecretEnv.trim()
  if (envName.length > 0) {
    const fromEnv = env[envName]?.trim()
    if (fromEnv !== undefined && fromEnv.length > 0) return fromEnv
  }
  const inline = config.appSecret?.trim()
  return inline !== undefined && inline.length > 0 ? inline : undefined
}
