import { describe, expect, it } from 'vitest'
import { FEISHU_APP_REGISTRATION_ENDPOINT, FeishuAppRegistrationFlow } from '../src/connection/app-registration.js'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const beginBody = {
  device_code: 'dev_code_123',
  user_code: 'WZSD-CHQZ',
  verification_uri: 'https://open.feishu.cn/page/launcher',
  verification_uri_complete: 'https://open.feishu.cn/page/launcher?user_code=WZSD-CHQZ',
  expires_in: 3600,
  interval: 5,
}

function makeFetch(responses: Array<Response | (() => Response)>) {
  const calls: Array<{ url: string; body: string }> = []
  const fetchImpl = (async (input: any, init?: any) => {
    calls.push({ url: String(input), body: String(init?.body ?? '') })
    const next = responses.shift()
    if (next === undefined) throw new Error('unexpected fetch')
    return typeof next === 'function' ? next() : next
  }) as typeof fetch
  return { fetchImpl, calls }
}

describe('FeishuAppRegistrationFlow', () => {
  it('begins the PersonalAgent device flow and renders a QR for the verification URL', async () => {
    const { fetchImpl, calls } = makeFetch([jsonResponse(beginBody)])
    let now = 1_000
    const flow = new FeishuAppRegistrationFlow({ fetch: fetchImpl, now: () => now })

    const info = await flow.begin()

    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe(FEISHU_APP_REGISTRATION_ENDPOINT)
    const form = new URLSearchParams(calls[0]!.body)
    expect(form.get('action')).toBe('begin')
    expect(form.get('archetype')).toBe('PersonalAgent')
    expect(form.get('auth_method')).toBe('client_secret')
    expect(info.userCode).toBe('WZSD-CHQZ')
    expect(info.verificationUrl).toBe('https://open.feishu.cn/page/launcher?user_code=WZSD-CHQZ')
    expect(info.qrDataUrl.startsWith('data:image/png;base64,')).toBe(true)
    expect(info.expiresAt).toBe(now + 3_600_000)
    expect(info.intervalMs).toBe(5_000)
    expect(flow.isActive()).toBe(true)
  })

  it('polls only after the interval, and returns ok credentials when confirmed', async () => {
    const { fetchImpl, calls } = makeFetch([
      jsonResponse(beginBody),
      jsonResponse({ error: 'authorization_pending' }),
      jsonResponse({
        client_id: 'cli_new_app',
        client_secret: 'new-secret',
        user_info: { open_id: 'ou_user', tenant_brand: 'feishu' },
      }),
    ])
    let now = 1_000
    const flow = new FeishuAppRegistrationFlow({ fetch: fetchImpl, now: () => now })
    await flow.begin()

    expect(await flow.poll()).toEqual({ state: 'pending' })
    expect(calls).toHaveLength(2)
    expect(await flow.poll()).toEqual({ state: 'pending' })
    expect(calls).toHaveLength(2)

    now += 5_000
    expect(await flow.poll()).toEqual({ state: 'ok', appId: 'cli_new_app', appSecret: 'new-secret' })
    expect(calls).toHaveLength(3)
    expect(new URLSearchParams(calls[1]!.body).get('action')).toBe('poll')
    expect(new URLSearchParams(calls[1]!.body).get('device_code')).toBe('dev_code_123')
    expect(await flow.poll()).toEqual({ state: 'ok', appId: 'cli_new_app', appSecret: 'new-secret' })
    expect(calls).toHaveLength(3)
    expect(flow.isActive()).toBe(false)
  })

  it('maps access_denied and expired_token to terminal states', async () => {
    const denied = makeFetch([jsonResponse(beginBody), jsonResponse({ error: 'access_denied' })])
    const deniedFlow = new FeishuAppRegistrationFlow({ fetch: denied.fetchImpl, now: () => 0 })
    await deniedFlow.begin()
    expect(await deniedFlow.poll()).toEqual({ state: 'denied' })

    const expired = makeFetch([jsonResponse(beginBody), jsonResponse({ error: 'expired_token' })])
    const expiredFlow = new FeishuAppRegistrationFlow({ fetch: expired.fetchImpl, now: () => 0 })
    await expiredFlow.begin()
    expect(await expiredFlow.poll()).toEqual({ state: 'expired' })
  })

  it('treats HTTP 400 authorization_pending as pending, not as an error', async () => {
    const { fetchImpl } = makeFetch([
      jsonResponse(beginBody),
      jsonResponse({ error: 'authorization_pending', error_description: '' }, 400),
      jsonResponse({ error: 'slow_down' }, 400),
      jsonResponse({ error: 'authorization_pending' }, 400),
    ])
    let now = 0
    const flow = new FeishuAppRegistrationFlow({ fetch: fetchImpl, now: () => now })
    await flow.begin()
    expect(await flow.poll()).toEqual({ state: 'pending' })
    expect(flow.isActive()).toBe(true)
    now += 5_000
    expect(await flow.poll()).toEqual({ state: 'pending' })
    now += 10_000
    expect(await flow.poll()).toEqual({ state: 'pending' })
  })

  it('backs off after slow_down and reports lark tenants as unsupported', async () => {
    const { fetchImpl } = makeFetch([
      jsonResponse(beginBody),
      jsonResponse({ error: 'slow_down' }),
      jsonResponse({ error: 'authorization_pending' }),
    ])
    let now = 0
    const flow = new FeishuAppRegistrationFlow({ fetch: fetchImpl, now: () => now })
    await flow.begin()
    expect(await flow.poll()).toEqual({ state: 'pending' })
    now += 5_000
    expect(await flow.poll()).toEqual({ state: 'pending' })
    now += 5_000
    expect(await flow.poll()).toEqual({ state: 'pending' })
    now += 4_000
    expect(await flow.poll()).toEqual({ state: 'pending' })

    const lark = makeFetch([
      jsonResponse(beginBody),
      jsonResponse({ client_id: 'cli_lark', client_secret: 'x', user_info: { tenant_brand: 'lark' } }),
    ])
    const larkFlow = new FeishuAppRegistrationFlow({ fetch: lark.fetchImpl, now: () => 0 })
    await larkFlow.begin()
    expect(await larkFlow.poll()).toMatchObject({ state: 'error' })
  })

  it('keeps the flow pending across transient poll failures and can be cancelled', async () => {
    let fail = true
    const calls: string[] = []
    const fetchImpl = (async (_url: any, init?: any) => {
      calls.push(String(init?.body ?? ''))
      if (calls.length === 1) return jsonResponse(beginBody)
      if (fail) { fail = false; throw new Error('network down') }
      return jsonResponse({ error: 'authorization_pending' })
    }) as typeof fetch
    let now = 0
    const flow = new FeishuAppRegistrationFlow({ fetch: fetchImpl, now: () => now })
    await flow.begin()
    const first = await flow.poll()
    expect(first.state).toBe('error')
    expect(flow.isActive()).toBe(true)
    now += 5_000
    expect(await flow.poll()).toEqual({ state: 'pending' })

    flow.cancel()
    expect(flow.isActive()).toBe(false)
    expect(await flow.poll()).toEqual({ state: 'idle' })
  })
})
