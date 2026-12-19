import { describe, expect, it } from 'vitest'
import { MessageGateway } from '../src/gateway/gateway.js'
import { rawMessageEvent } from './helpers.js'

describe('MessageGateway', () => {
  it('denies a non-whitelisted sender and logs their open_id without calling the handler', () => {
    const warnings: string[] = []
    const handled: unknown[] = []
    const gateway = new MessageGateway({
      allowUsers: ['ou_owner'],
      logger: { info() {}, warn: (message) => warnings.push(message), error() {} },
      onMessage: (message) => { handled.push(message) },
    })

    const result = gateway.handleEvent(rawMessageEvent({ openId: 'ou_intruder' }))

    expect(result.status).toBe('denied')
    expect(warnings.some(w => w.includes('ou_intruder'))).toBe(true)
    expect(handled).toHaveLength(0)
  })

  it('denies and logs the sender when the whitelist is empty', () => {
    const warnings: string[] = []
    const gateway = new MessageGateway({
      allowUsers: [],
      logger: { info() {}, warn: (message) => warnings.push(message), error() {} },
      onMessage() {},
    })

    expect(gateway.handleEvent(rawMessageEvent({ openId: 'ou_first_user' })).status).toBe('denied')
    expect(warnings.join('\n')).toContain('ou_first_user')
  })

  it('returns before a slow handler settles', async () => {
    let release!: () => void
    let called = false
    const pending = new Promise<void>((resolve) => { release = resolve })
    const gateway = new MessageGateway({
      allowUsers: ['ou_owner'],
      onMessage: () => {
        called = true
        return pending
      },
    })

    const started = performance.now()
    const result = gateway.handleEvent(rawMessageEvent())
    const elapsed = performance.now() - started

    expect(result.status).toBe('accepted')
    expect(elapsed).toBeLessThan(50)
    await Promise.resolve()
    expect(called).toBe(true)
    release()
    await pending
  })

  it('deduplicates retries by message_id and event_id', async () => {
    let calls = 0
    const gateway = new MessageGateway({
      allowUsers: ['ou_owner'],
      onMessage: () => { calls++ },
    })

    expect(gateway.handleEvent(rawMessageEvent()).status).toBe('accepted')
    expect(gateway.handleEvent(rawMessageEvent()).status).toBe('duplicate')
    expect(gateway.handleEvent(rawMessageEvent({ eventId: 'evt_2' })).status).toBe('duplicate')
    await Promise.resolve()
    expect(calls).toBe(1)
  })

  it('logs handler rejection without throwing from the event callback', async () => {
    const errors: string[] = []
    const gateway = new MessageGateway({
      allowUsers: ['ou_owner'],
      logger: { info() {}, warn() {}, error: (message) => errors.push(message) },
      onMessage: () => Promise.reject(new Error('boom')),
    })

    expect(gateway.handleEvent(rawMessageEvent()).status).toBe('accepted')
    await new Promise(resolve => setImmediate(resolve))
    expect(errors.join('\n')).toContain('boom')
  })

  it('keeps cumulative accepted/denied/duplicate/ignored counters for diagnostics', async () => {
    const gateway = new MessageGateway({
      allowUsers: ['ou_owner'],
      onMessage: () => {},
    })

    expect(gateway.handleEvent(rawMessageEvent()).status).toBe('accepted')
    expect(gateway.handleEvent(rawMessageEvent()).status).toBe('duplicate')
    expect(gateway.handleEvent(rawMessageEvent({ messageId: 'om_other', eventId: 'evt_other', openId: 'ou_intruder' })).status).toBe('denied')
    expect(gateway.statistics()).toEqual({ accepted: 1, denied: 1, duplicate: 1, ignored: 0 })
    expect(gateway.handleEvent({ not: 'a message' }).status).toBe('ignored')
    expect(gateway.statistics()).toEqual({ accepted: 1, denied: 1, duplicate: 1, ignored: 1 })
    await new Promise(resolve => setImmediate(resolve))
  })
})
