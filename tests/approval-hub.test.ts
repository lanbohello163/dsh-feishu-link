import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApprovalHub, type ApprovalCardTransport } from '../src/approval/approval-hub.js'

class FakeApprovalTransport implements ApprovalCardTransport {
  cards: Array<{ messageId: string; card: Record<string, unknown> }> = []
  patches: Array<{ messageId: string; card: Record<string, unknown> }> = []
  sendCardToChat?: (chatId: string, card: Record<string, unknown>) => Promise<string>
  pinned: string[] = []
  unpinned: string[] = []
  async pinMessage(messageId: string): Promise<void> { this.pinned.push(messageId) }
  async unpinMessage(messageId: string): Promise<void> { this.unpinned.push(messageId) }
  async replyCard(messageId: string, card: Record<string, unknown>): Promise<string> {
    this.cards.push({ messageId, card })
    return 'om_approval_card'
  }
  async patchCard(messageId: string, card: Record<string, unknown>): Promise<void> {
    this.patches.push({ messageId, card })
  }
}

function lastButtonValues(card: Record<string, unknown>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (typeof node !== 'object' || node === null) return
    const record = node as Record<string, unknown>
    if (record.tag === 'button') {
      const behavior = (record.behaviors as Array<{ value: Record<string, unknown> }>)[0]
      if (behavior) out.push(behavior.value)
    }
    Object.values(record).forEach(visit)
  }
  visit(card.body)
  return out
}

async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 50 && !predicate(); i++) await Promise.resolve()
  if (!predicate()) throw new Error('until timed out')
}

describe('ApprovalHub', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function setup(timeoutMs = 120_000) {
    const transport = new FakeApprovalTransport()
    const decisions: string[] = []
    const hub = new ApprovalHub({
      transport,
      allowUsers: ['ou_owner'],
      timeoutMs,
      generateId: () => 'ap1',
      audit: record => decisions.push(`${record.action}:${record.approvalId}:${record.outcome ?? ''}`),
      logger: { info() {}, warn() {}, error() {} },
    })
    return { transport, hub, decisions }
  }

  function requestInput(overrides: Record<string, unknown> = {}) {
    return {
      chatId: 'oc_chat',
      messageId: 'om_user',
      toolName: 'bash',
      reason: '需要执行命令',
      argumentsSummary: '{"command":"Remove-Item x"}',
      ...overrides,
    }
  }

  it('posts an approval card and resolves allowed-once for a whitelisted allow click', async () => {
    const { transport, hub, decisions } = setup()
    const promise = hub.request(requestInput())
    await until(() => transport.cards.length === 1)
    const values = lastButtonValues(transport.cards[0]!.card)
    expect(values).toEqual([
      { type: 'approval:decide', approvalId: 'ap1', decision: 'allow' },
      { type: 'approval:decide', approvalId: 'ap1', decision: 'reject' },
    ])
    expect(await hub.handleButton({
      operatorOpenId: 'ou_owner',
      value: { action: 'approval', approvalId: 'ap1', decision: 'allow' },
    })).toBe(true)
    await expect(promise).resolves.toBe('allowed-once')
    expect(transport.patches).toHaveLength(1)
    expect(JSON.stringify(transport.patches[0]!.card)).toContain('允许一次')
    expect(decisions).toContain('asked:ap1:')
    expect(decisions).toContain('decided:ap1:allowed-once')
  })

  it('rejects and ignores clicks from a non-whitelisted operator until the owner decides', async () => {
    const { transport, hub } = setup()
    const promise = hub.request(requestInput())
    await until(() => transport.cards.length === 1)
    expect(await hub.handleButton({
      operatorOpenId: 'ou_intruder',
      value: { action: 'approval', approvalId: 'ap1', decision: 'allow' },
    })).toBe(false)
    expect(transport.patches).toHaveLength(0)
    expect(await hub.handleButton({
      operatorOpenId: 'ou_owner',
      value: { action: 'approval', approvalId: 'ap1', decision: 'reject' },
    })).toBe(true)
    await expect(promise).resolves.toBe('rejected')
    expect(await hub.handleButton({
      operatorOpenId: 'ou_owner',
      value: { action: 'approval', approvalId: 'ap1', decision: 'allow' },
    })).toBe(false)
  })

  it('accepts a dynamically paired operator through the unified isAllowed policy', async () => {
    const transport = new FakeApprovalTransport()
    const paired = new Set<string>()
    const hub = new ApprovalHub({
      transport,
      allowUsers: ['ou_owner'],
      isAllowed: openId => openId === 'ou_owner' || paired.has(openId),
      timeoutMs: 120_000,
      generateId: () => 'ap1',
      logger: { info() {}, warn() {}, error() {} },
    })
    const promise = hub.request(requestInput())
    await until(() => transport.cards.length === 1)
    paired.add('ou_paired')
    expect(await hub.handleButton({
      operatorOpenId: 'ou_paired',
      value: { action: 'approval', approvalId: 'ap1', decision: 'allow' },
    })).toBe(true)
    await expect(promise).resolves.toBe('allowed-once')
  })

  it('times out as rejected and updates the card', async () => {
    const { transport, hub, decisions } = setup(1_000)
    const promise = hub.request(requestInput())
    await until(() => transport.cards.length === 1)
    await vi.advanceTimersByTimeAsync(1_000)
    await expect(promise).resolves.toBe('rejected')
    expect(transport.patches).toHaveLength(1)
    expect(JSON.stringify(transport.patches[0]!.card)).toContain('超时')
    expect(decisions).toContain('decided:ap1:rejected')
  })

  it('resolves cancelled on the request AbortSignal and updates the card', async () => {
    const { transport, hub } = setup()
    const controller = new AbortController()
    const promise = hub.request(requestInput({ signal: controller.signal }))
    await until(() => transport.cards.length === 1)
    controller.abort()
    await expect(promise).resolves.toBe('cancelled')
    expect(JSON.stringify(transport.patches[0]!.card)).toContain('已取消')
  })

  it('cancels pending approvals on dispose and returns unavailable if the card cannot be posted', async () => {
    const { hub, transport } = setup()
    const promise = hub.request(requestInput({ messageId: 'om_a' }))
    await until(() => transport.cards.length === 1)
    await hub.dispose()
    await expect(promise).resolves.toBe('cancelled')

    transport.replyCard = async () => { throw new Error('send failed') }
    await expect(hub.request(requestInput({ messageId: 'om_b' }))).resolves.toBe('unavailable')
  })

  it('race mode ignores desktop unavailable and still waits for the Feishu click', async () => {
    const { transport, hub } = setup()
    const promise = hub.request({
      ...requestInput(),
      competingDecision: async () => 'unavailable',
    })
    await until(() => transport.cards.length === 1)
    await Promise.resolve()
    expect(await hub.handleButton({
      operatorOpenId: 'ou_owner',
      value: { action: 'approval', approvalId: 'ap1', decision: 'allow' },
    })).toBe(true)
    await expect(promise).resolves.toBe('allowed-once')
  })

  it('race mode settles when Desktop decides first and updates the Feishu card without buttons', async () => {
    const { transport, hub } = setup()
    let resolveDesktop!: (value: 'allowed-once' | 'rejected' | 'unavailable') => void
    const desktop = new Promise<'allowed-once' | 'rejected' | 'unavailable'>((resolve) => { resolveDesktop = resolve })
    const promise = hub.request({
      ...requestInput(),
      competingDecision: () => desktop,
    })
    await until(() => transport.cards.length === 1)
    resolveDesktop('allowed-once')
    await expect(promise).resolves.toBe('allowed-once')
    await until(() => transport.patches.length === 1)
    const card = transport.patches[0]!.card
    const serialized = JSON.stringify(card)
    expect(serialized).toContain('已在桌面端处理')
    expect(serialized).toContain('已允许')
    expect(lastButtonValues(card)).toEqual([])
    expect(await hub.handleButton({
      operatorOpenId: 'ou_owner',
      value: { action: 'approval', approvalId: 'ap1', decision: 'allow' },
    })).toBe(false)
  })

  it('race mode returns the Feishu decision immediately when Feishu clicks before Desktop', async () => {
    const { transport, hub } = setup()
    const desktop = new Promise<'allowed-once' | 'rejected' | 'unavailable'>(() => {})
    const promise = hub.request({
      ...requestInput(),
      competingDecision: () => desktop,
    })
    await until(() => transport.cards.length === 1)
    await hub.handleButton({
      operatorOpenId: 'ou_owner',
      value: { action: 'approval', approvalId: 'ap1', decision: 'reject' },
    })
    await expect(promise).resolves.toBe('rejected')
    await until(() => transport.patches.length === 1)
    expect(JSON.stringify(transport.patches[0]!.card)).toContain('已拒绝')
  })

  it('can push an approval card directly to a chat when no reply-message id exists (Desktop-initiated turn)', async () => {
    const transport = new FakeApprovalTransport()
    const sent: Array<{ chatId: string; card: Record<string, unknown> }> = []
    transport.sendCardToChat = async (chatId: string, card: Record<string, unknown>) => {
      sent.push({ chatId, card })
      return 'om_chat_card'
    }
    const hub = new ApprovalHub({
      transport,
      allowUsers: ['ou_owner'],
      timeoutMs: 120_000,
      generateId: () => 'ap_chat',
      logger: { info() {}, warn() {}, error() {} },
    })
    const promise = hub.request({
      chatId: 'oc_chat', toolName: 'bash', reason: 'desktop turn approval',
    })
    await until(() => sent.length === 1)
    expect(sent[0]!.chatId).toBe('oc_chat')
    expect(sent[0]!.card.schema).toBe('2.0')
    await hub.handleButton({
      operatorOpenId: 'ou_owner',
      value: { action: 'approval', approvalId: 'ap_chat', decision: 'allow' },
    })
    await expect(promise).resolves.toBe('allowed-once')
    await until(() => transport.patches.length === 1)
    expect(transport.patches[0]!.messageId).toBe('om_chat_card')
  })

  it('race mode falls back to the Desktop decision when the Feishu card cannot be posted', async () => {
    const transport = new FakeApprovalTransport()
    transport.replyCard = async () => { throw new Error('card send failed') }
    const records: Array<{ action: string; outcome?: string }> = []
    const hub = new ApprovalHub({
      transport,
      allowUsers: ['ou_owner'],
      timeoutMs: 120_000,
      generateId: () => 'ap_card_fail',
      audit: record => { records.push({ action: record.action, ...(record.outcome === undefined ? {} : { outcome: record.outcome }) }) },
      logger: { info() {}, warn() {}, error() {} },
    })
    const promise = hub.request({
      ...requestInput(),
      competingDecision: async () => {
        await Promise.resolve()
        return 'allowed-once'
      },
    })
    await expect(promise).resolves.toBe('allowed-once')
    expect(records.at(-1)).toEqual({ action: 'decided', outcome: 'allowed-once' })
  })

  it('pins the approval card while pending and unpins it after the decision', async () => {
    const { transport, hub } = setup()
    const promise = hub.request(requestInput())
    await until(() => transport.cards.length === 1 && transport.pinned.length === 1)
    expect(transport.pinned).toEqual(['om_approval_card'])
    expect(transport.unpinned).toHaveLength(0)
    await hub.handleButton({
      operatorOpenId: 'ou_owner',
      value: { action: 'approval:decide', type: 'approval:decide', approvalId: 'ap1', decision: 'allow' },
    })
    await expect(promise).resolves.toBe('allowed-once')
    await until(() => transport.unpinned.length === 1)
    expect(transport.unpinned).toEqual(['om_approval_card'])
  })

  it('unpins a pending approval card when disposed', async () => {
    const { transport, hub } = setup()
    const promise = hub.request(requestInput())
    await until(() => transport.pinned.length === 1)
    await hub.dispose()
    await expect(promise).resolves.toBe('cancelled')
    await until(() => transport.unpinned.length === 1)
  })

  it('still settles if pinning fails (best effort)', async () => {
    const { transport, hub } = setup()
    transport.pinMessage = async () => { throw new Error('no pin permission') }
    const promise = hub.request(requestInput())
    await until(() => transport.cards.length === 1)
    await hub.handleButton({
      operatorOpenId: 'ou_owner',
      value: { action: 'approval:decide', type: 'approval:decide', approvalId: 'ap1', decision: 'reject' },
    })
    await expect(promise).resolves.toBe('rejected')
  })
})
