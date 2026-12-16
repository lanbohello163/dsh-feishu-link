import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StreamUpdater, type CardPatchTransport } from '../src/renderer/stream-updater.js'

class FakeCardTransport implements CardPatchTransport {
  replies: Array<{ messageId: string; card: Record<string, unknown> }> = []
  patches: Array<{ messageId: string; card: Record<string, unknown> }> = []
  failPatch = false
  patchAttempts = 0
  rateLimitFailures = 0
  async replyCard(messageId: string, card: Record<string, unknown>): Promise<string> {
    this.replies.push({ messageId, card })
    return 'om_card_1'
  }
  async patchCard(messageId: string, card: Record<string, unknown>): Promise<void> {
    this.patchAttempts++
    if (this.rateLimitFailures > 0) {
      this.rateLimitFailures--
      throw new Error('Feishu card patch failed (code 99991400): too many requests')
    }
    if (this.failPatch) throw new Error('patch failed')
    this.patches.push({ messageId, card })
  }
}

function state(overrides: Record<string, unknown> = {}) {
  return {
    chatId: 'oc_chat',
    status: 'running' as const,
    startedAt: Date.now(),
    answer: '',
    reasoning: '',
    tools: [],
    ...overrides,
  }
}

describe('StreamUpdater', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends the running card first and returns its card message id', async () => {
    const transport = new FakeCardTransport()
    const updater = new StreamUpdater({ transport, throttleMs: 400, initialState: state() })
    await expect(updater.start('om_user')).resolves.toBe('om_card_1')
    expect(transport.replies).toHaveLength(1)
    expect(transport.replies[0]!.messageId).toBe('om_user')
    expect(JSON.stringify(transport.replies[0]!.card)).toContain('运行中')
    expect(transport.patches).toHaveLength(0)
  })

  it('coalesces rapid deltas and patches at most once per throttle window', async () => {
    const transport = new FakeCardTransport()
    const updater = new StreamUpdater({ transport, throttleMs: 400, initialState: state() })
    await updater.start('om_user')
    updater.update({ answer: '第一段' })
    updater.update({ reasoning: '思考', answer: '第一段第二段' })
    await vi.advanceTimersByTimeAsync(399)
    expect(transport.patches).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(transport.patches).toHaveLength(1)
    const card = JSON.stringify(transport.patches[0]!.card)
    expect(card).toContain('第一段第二段')
    expect(card).toContain('思考')
    updater.update({ answer: '第三段' })
    await vi.advanceTimersByTimeAsync(400)
    expect(transport.patches).toHaveLength(2)
  })

  it('forces a final patch on complete even before the throttle window and stops accepting updates', async () => {
    const transport = new FakeCardTransport()
    const updater = new StreamUpdater({ transport, throttleMs: 400, initialState: state() })
    await updater.start('om_user')
    updater.update({ answer: 'partial' })
    await updater.complete({ status: 'completed', answer: 'final answer' })
    expect(transport.patches).toHaveLength(1)
    const card = JSON.stringify(transport.patches[0]!.card)
    expect(card).toContain('已完成')
    expect(card).toContain('final answer')
    updater.update({ answer: 'ignored' })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(transport.patches).toHaveLength(1)
  })

  it('contains patch failures and still resolves the terminal update', async () => {
    const transport = new FakeCardTransport()
    transport.failPatch = true
    const logger = { info() {}, warn() {}, error() {} }
    const updater = new StreamUpdater({ transport, throttleMs: 400, initialState: state(), logger })
    await updater.start('om_user')
    await expect(updater.complete({ status: 'failed', answer: 'oops' })).resolves.toBeUndefined()
  })

  it('retries rate-limited card patches with exponential backoff before giving up', async () => {
    const transport = new FakeCardTransport()
    transport.rateLimitFailures = 2
    const updater = new StreamUpdater({ transport, throttleMs: 400, initialState: state() })
    await updater.start('om_user')
    updater.update({ answer: 'rate limited text' })
    await vi.advanceTimersByTimeAsync(400)
    expect(transport.patchAttempts).toBe(1)
    expect(transport.patches).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(500)
    expect(transport.patchAttempts).toBe(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(transport.patchAttempts).toBe(3)
    expect(transport.patches).toHaveLength(1)
    expect(JSON.stringify(transport.patches[0]!.card)).toContain('rate limited text')
  })
})
