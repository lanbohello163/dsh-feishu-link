import { describe, expect, it } from 'vitest'
import { resolveAppSecret } from '../src/connection/credentials.js'
import { createSafeLogger, redactSecrets } from '../src/logging.js'

describe('resolveAppSecret', () => {
  it('prefers a non-empty environment value over the inline secret', () => {
    expect(resolveAppSecret(
      { appSecretEnv: 'MY_FEISHU_SECRET', appSecret: 'inline' },
      { MY_FEISHU_SECRET: 'from-env' },
    )).toBe('from-env')
  })

  it('falls back to the inline secret when the environment variable is absent or blank', () => {
    expect(resolveAppSecret(
      { appSecretEnv: 'MY_FEISHU_SECRET', appSecret: 'inline' },
      { MY_FEISHU_SECRET: '   ' },
    )).toBe('inline')
    expect(resolveAppSecret({ appSecretEnv: 'MY_FEISHU_SECRET', appSecret: 'inline' }, {})).toBe('inline')
  })

  it('returns undefined when neither source is configured', () => {
    expect(resolveAppSecret({ appSecretEnv: 'MY_FEISHU_SECRET' }, {})).toBeUndefined()
    expect(resolveAppSecret({ appSecretEnv: '', appSecret: '  ' }, {})).toBeUndefined()
  })
})

describe('redactSecrets', () => {
  it('masks literal secrets and token/secret fields', () => {
    const output = redactSecrets(
      'login failed secret=my-app-secret tenant_access_token=t-123 {"app_secret":"inline","tenant_access_token":"tv-987"}',
      ['my-app-secret', 'inline'],
    )
    expect(output).not.toContain('my-app-secret')
    expect(output).not.toContain('t-123')
    expect(output).not.toContain('inline')
    expect(output).not.toContain('tv-987')
    expect(output).toContain('[REDACTED]')
  })

  it('leaves ordinary messages untouched', () => {
    expect(redactSecrets('websocket connected', ['shh'])).toBe('websocket connected')
  })

  it('wraps a logger so every level redacts the configured secrets', () => {
    const lines: Array<[string, string]> = []
    const safe = createSafeLogger({
      info: (message) => lines.push(['info', message]),
      warn: (message) => lines.push(['warn', message]),
      error: (message) => lines.push(['error', message]),
    }, ['top-secret'])

    safe.info('info top-secret')
    safe.warn('warn app_secret=abc123')
    safe.error('error tenant_access_token=tok123')

    expect(lines.map(([level]) => level)).toEqual(['info', 'warn', 'error'])
    const joined = lines.map(([, message]) => message).join('\n')
    expect(joined).not.toContain('top-secret')
    expect(joined).not.toContain('abc123')
    expect(joined).not.toContain('tok123')
    expect(joined).toContain('[REDACTED]')
  })
})
