import { describe, expect, it, vi } from 'vitest'
import { MemoryPairingStore, PairingService } from '../src/gateway/pairing.js'
import { MessageGateway } from '../src/gateway/gateway.js'
import { rawMessageEvent } from './helpers.js'

let sequence = 0
function rawMessage(openId: string, text: string) {
  sequence++
  return rawMessageEvent({
    openId, text, chatId: 'oc_chat', messageId: `om_pair_${sequence}`, eventId: `evt_pair_${sequence}`,
  })
}

describe('PairingService', () => {
  it('generates a six-digit code with a five-minute TTL that expires', () => {
    let now = 1_000
    const service = new PairingService({ now: () => now, generateCode: () => '482910' })
    const info = service.generate()
    expect(info.code).toBe('482910')
    expect(info.expiresAt - now).toBe(5 * 60_000)
    expect(service.describeCurrent()).toMatchObject({ code: '482910' })
    now += 5 * 60_000
    expect(service.describeCurrent()).toBeUndefined()
    expect(service.isActive()).toBe(false)
  })

  it('is single use and pairs the user persistently', async () => {
    const store = new MemoryPairingStore()
    const service = new PairingService({ store, generateCode: () => '111111' })
    service.generate()
    await expect(service.attempt('ou_new', 'oc_chat', '111111')).resolves.toEqual({ ok: true })
    expect(service.isPaired('ou_new')).toBe(true)
    await expect(service.attempt('ou_other', 'oc_other', '111111')).resolves.toEqual({ ok: false, reason: 'inactive' })
    await expect(service.listPaired()).resolves.toMatchObject([{ openId: 'ou_new', chatId: 'oc_chat' }])

    const reloaded = new PairingService({ store })
    await reloaded.initialize()
    expect(reloaded.isPaired('ou_new')).toBe(true)
    await reloaded.unpair('ou_new')
    expect(reloaded.isPaired('ou_new')).toBe(false)
    expect(store.list()).toHaveLength(0)
  })

  it('invalidates the code after five consecutive wrong attempts', async () => {
    const service = new PairingService({ generateCode: () => '222222' })
    service.generate()
    for (let i = 0; i < 4; i++) {
      await expect(service.attempt('ou_x', 'oc_chat', '000000')).resolves.toEqual({ ok: false, reason: 'invalid' })
      expect(service.isActive()).toBe(true)
    }
    await expect(service.attempt('ou_x', 'oc_chat', '000000')).resolves.toEqual({ ok: false, reason: 'locked' })
    expect(service.isActive()).toBe(false)
    await expect(service.attempt('ou_x', 'oc_chat', '222222')).resolves.toEqual({ ok: false, reason: 'inactive' })
    expect(service.isPaired('ou_x')).toBe(false)
  })

  it('replaces an older code when a new one is generated and can be cleared', () => {
    let n = 0
    const service = new PairingService({ generateCode: () => ['100001', '100002'][n++]! })
    service.generate()
    service.generate()
    expect(service.describeCurrent()?.code).toBe('100002')
    service.clear()
    expect(service.isActive()).toBe(false)
  })
})

describe('MessageGateway pairing admission', () => {
  it('lets an unknown sender reach /pair only while a code is active, then admits them after pairing', async () => {
    const pairing = new PairingService({ generateCode: () => '333333' })
    const handled: string[] = []
    const gateway = new MessageGateway({
      allowUsers: ['ou_owner'],
      isPairedUser: openId => pairing.isPaired(openId),
      isPairingActive: () => pairing.isActive(),
      logger: { info() {}, warn() {}, error() {} },
      onMessage: message => { handled.push(message.text) },
    })

    expect(gateway.handleEvent(rawMessage('ou_stranger', 'hello')).status).toBe('denied')
    expect(gateway.handleEvent(rawMessage('ou_stranger', '/pair 333333')).status).toBe('denied')
    pairing.generate()
    expect(gateway.handleEvent(rawMessage('ou_stranger', '/pair 333333')).status).toBe('accepted')
    expect(gateway.handleEvent(rawMessage('ou_stranger', '/pair 333333')).status).toBe('accepted')
    await vi.waitFor(() => { expect(handled).toContain('/pair 333333') })
    await pairing.attempt('ou_stranger', 'oc_chat', '333333')
    expect(gateway.handleEvent(rawMessage('ou_stranger', 'normal text')).status).toBe('accepted')
    await vi.waitFor(() => { expect(handled).toContain('normal text') })
    expect(pairing.isPaired('ou_stranger')).toBe(true)
  })
})
