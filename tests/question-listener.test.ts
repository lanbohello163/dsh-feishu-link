import { describe, expect, it, vi } from 'vitest'
import {
  createUserQuestionListener,
  dismissDesktopQuestion,
  FEISHU_ANSWERED_CODE,
  pendingQuestionEvents,
  type UserQuestionMode,
} from '../src/questions/question-listener.js'

const REQUEST = {
  questions: [{ id: 'q1', question: '继续吗？', options: [{ label: '是' }, { label: '否' }] }],
  agent: { id: 'session-1' },
}
const FEISHU_ANSWER = { answers: [{ id: 'q1', selected: ['是'] }] }
const DESKTOP_ANSWER = { answers: [{ id: 'q1', selected: ['否'] }] }
type HandleOptions = { competing?: () => Promise<unknown> }

interface FakeEntry { id: string; event: string; agentId: string }

function fakeGateway(entries: FakeEntry[] = []) {
  const pending = new Map<string, { id: string; frame: { type: string; event: string; agentId: string } }>(
    entries.map(entry => [entry.id, { id: entry.id, frame: { type: 'waterfall', event: entry.event, agentId: entry.agentId } }]),
  )
  const cancelled: Array<{ pending: unknown; reason: { code?: string } }> = []
  const add = (entry: FakeEntry): void => {
    pending.set(entry.id, { id: entry.id, frame: { type: 'waterfall', event: entry.event, agentId: entry.agentId } })
  }
  return {
    pending,
    cancelled,
    add,
    gateway: {
      pendingRemoteEvents: pending,
      cancelRemoteEvent: (p: unknown, reason: { code?: string }) => {
        cancelled.push({ pending: p, reason })
        pending.delete((p as { id: string }).id)
      },
    },
  }
}

function setup(mode: UserQuestionMode, overrides: {
  active?: () => boolean
  chatId?: string | undefined
  broker?: unknown
  next?: () => Promise<unknown>
  gateway?: unknown
  onDismiss?: (sessionId: string, dismissed: boolean) => void
} = {}) {
  const handle = vi.fn(async (_chatId: string, _request: unknown, _options?: HandleOptions): Promise<unknown> => FEISHU_ANSWER)
  const broker = overrides.broker === undefined ? { handle } : overrides.broker as { handle: typeof handle } | null
  const next = vi.fn(overrides.next ?? (async () => DESKTOP_ANSWER))
  const listener = createUserQuestionListener({
    mode,
    active: overrides.active ?? (() => true),
    broker: () => (broker ?? undefined) as never,
    chatIdForSession: () => 'chatId' in overrides ? overrides.chatId : 'oc_chat',
    ...(overrides.gateway === undefined ? {} : { gateway: () => overrides.gateway }),
    ...(overrides.onDismiss === undefined ? {} : { onDismiss: overrides.onDismiss }),
  })
  return { handle, next, listener }
}

describe('createUserQuestionListener', () => {
  it('feishu-first: answers from Feishu and never invokes the Desktop answerer', async () => {
    const { handle, next, listener } = setup('feishu-first')
    await expect(listener(REQUEST, next)).resolves.toEqual(FEISHU_ANSWER)
    expect(handle).toHaveBeenCalledTimes(1)
    expect(handle.mock.calls[0]![0]).toBe('oc_chat')
    expect(handle.mock.calls[0]![2]).toBeUndefined()
    expect(next).not.toHaveBeenCalled()
  })

  it('race: passes a competing answerer that runs the downstream waterfall (Desktop)', async () => {
    const { handle, next, listener } = setup('race')
    const nextWithAnswer = vi.fn(async () => DESKTOP_ANSWER)
    const competing: Array<() => Promise<unknown>> = []
    handle.mockImplementation(async (_chatId: string, _request: unknown, options?: unknown) => {
      competing.push((options as { competing: () => Promise<unknown> }).competing)
      return FEISHU_ANSWER
    })

    await expect(listener(REQUEST, nextWithAnswer)).resolves.toEqual(FEISHU_ANSWER)
    expect(competing).toHaveLength(1)
    await expect(competing[0]!()).resolves.toEqual(DESKTOP_ANSWER)
    expect(nextWithAnswer).toHaveBeenCalledTimes(1)
  })

  it('desktop: hands the question down without creating a Feishu card', async () => {
    const { handle, next, listener } = setup('desktop')
    await expect(listener(REQUEST, next)).resolves.toEqual(DESKTOP_ANSWER)
    expect(handle).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledTimes(1)
  })

  it('passes through to next() for unbound sessions, non-agent requests, stopped plugins and missing brokers', async () => {
    const unbound = setup('race', { chatId: undefined })
    await unbound.listener(REQUEST, unbound.next)
    expect(unbound.handle).not.toHaveBeenCalled()
    expect(unbound.next).toHaveBeenCalledTimes(1)

    const noAgent = setup('race')
    await noAgent.listener({ questions: [] }, noAgent.next)
    expect(noAgent.handle).not.toHaveBeenCalled()
    expect(noAgent.next).toHaveBeenCalledTimes(1)

    const stopped = setup('race', { active: () => false })
    await stopped.listener(REQUEST, stopped.next)
    expect(stopped.handle).not.toHaveBeenCalled()
    expect(stopped.next).toHaveBeenCalledTimes(1)

    const missingBroker = setup('race', { broker: null })
    await missingBroker.listener(REQUEST, missingBroker.next)
    expect(missingBroker.handle).not.toHaveBeenCalled()
    expect(missingBroker.next).toHaveBeenCalledTimes(1)
  })

  it('race without a downstream function still lets Feishu answer', async () => {
    const { handle, listener } = setup('race')
    await expect(listener(REQUEST, undefined as never)).resolves.toEqual(FEISHU_ANSWER)
    expect(handle).toHaveBeenCalledTimes(1)
    expect(handle.mock.calls[0]![2]).toBeUndefined()
  })

  it('race cancels the forwarded Desktop request after the Feishu answer (the one created by this next())', async () => {
    const fake = fakeGateway()
    const onDismiss = vi.fn()
    const { handle, listener } = setup('race', { gateway: fake.gateway, onDismiss })
    // next() mirrors api-remotes: forwarding registers a pending question event.
    const nextMock = vi.fn(() => {
      fake.add({ id: 'q-new', event: 'user-questions/request', agentId: 'session-1' })
      return new Promise<unknown>(() => {})
    })
    // Behave like the real broker: start the Desktop race, let Feishu answer first.
    handle.mockImplementation(async (_chatId: string, _request: unknown, options?: HandleOptions) => {
      void options?.competing?.().catch(() => {})
      return FEISHU_ANSWER
    })

    await expect(listener(REQUEST, nextMock)).resolves.toEqual(FEISHU_ANSWER)
    expect(nextMock).toHaveBeenCalledTimes(1)
    expect(fake.cancelled).toHaveLength(1)
    expect((fake.cancelled[0]!.pending as { id: string }).id).toBe('q-new')
    expect(fake.cancelled[0]!.reason.code).toBe(FEISHU_ANSWERED_CODE)
    expect(onDismiss).toHaveBeenCalledWith('session-1', true)
  })

  it('race leaves a question that was already pending for the same agent untouched', async () => {
    const fake = fakeGateway([{ id: 'q-old', event: 'user-questions/request', agentId: 'session-1' }])
    const { handle, listener } = setup('race', { gateway: fake.gateway })
    const nextMock = vi.fn(() => {
      fake.add({ id: 'q-new', event: 'user-questions/request', agentId: 'session-1' })
      return new Promise<unknown>(() => {})
    })
    handle.mockImplementation(async (_chatId: string, _request: unknown, options?: HandleOptions) => {
      void options?.competing?.().catch(() => {})
      return FEISHU_ANSWER
    })

    await listener(REQUEST, nextMock)
    expect(fake.cancelled.map(entry => (entry.pending as { id: string }).id)).toEqual(['q-new'])
    expect([...fake.pending.keys()]).toEqual(['q-old'])
  })

  it('race: Desktop answering first cancels nothing (its event settled) and does not break the answer', async () => {
    const fake = fakeGateway()
    const onDismiss = vi.fn()
    const { handle, listener } = setup('race', { gateway: fake.gateway, onDismiss })
    const nextWithAnswer = vi.fn(async () => {
      fake.add({ id: 'q-gone', event: 'user-questions/request', agentId: 'session-1' })
      // The gateway settles and forgets the event when the Desktop result arrives.
      fake.pending.delete('q-gone')
      return DESKTOP_ANSWER
    })
    handle.mockImplementation(async (_chatId: string, _request: unknown, options?: HandleOptions) => await options!.competing!())
    await expect(listener(REQUEST, nextWithAnswer)).resolves.toEqual(DESKTOP_ANSWER)
    expect(fake.cancelled).toHaveLength(0)
    expect(onDismiss).toHaveBeenCalledWith('session-1', false)
  })

  it('race: a missing gateway or unknown shape only reports dismissed=false and still answers', async () => {
    const onDismiss = vi.fn()
    const { listener } = setup('race', { gateway: undefined, onDismiss })
    await expect(listener(REQUEST, async () => new Promise<unknown>(() => {}))).resolves.toEqual(FEISHU_ANSWER)
    expect(onDismiss).toHaveBeenCalledWith('session-1', false)

    const unknown = setup('race', { gateway: { foo: 'bar' } })
    await expect(unknown.listener(REQUEST, async () => new Promise<unknown>(() => {}))).resolves.toEqual(FEISHU_ANSWER)
  })

  it('feishu-first never cancels a Desktop request', async () => {
    const fake = fakeGateway([{ id: 'q-x', event: 'user-questions/request', agentId: 'session-1' }])
    const { listener } = setup('feishu-first', { gateway: fake.gateway })
    await listener(REQUEST, async () => new Promise<unknown>(() => {}))
    expect(fake.cancelled).toHaveLength(0)
    expect(fake.pending.size).toBe(1)
  })
})

describe('dismissDesktopQuestion', () => {
  it('cancels only the pending user-questions request of the answered agent', () => {
    const fake = fakeGateway([
      { id: 'q-session1', event: 'user-questions/request', agentId: 'session-1' },
      { id: 'q-session2', event: 'user-questions/request', agentId: 'session-2' },
      { id: 'approval-session1', event: 'approval/request', agentId: 'session-1' },
    ])
    expect(dismissDesktopQuestion(fake.gateway, 'session-1')).toBe(true)
    expect(fake.cancelled).toHaveLength(1)
    expect((fake.cancelled[0]!.pending as { id: string }).id).toBe('q-session1')
    expect(fake.cancelled[0]!.reason.code).toBe(FEISHU_ANSWERED_CODE)
    expect([...fake.pending.keys()]).toEqual(['q-session2', 'approval-session1'])

    expect(dismissDesktopQuestion(fake.gateway, 'session-1')).toBe(false)
  })

  it('honours the exclude set', () => {
    const fake = fakeGateway([
      { id: 'q-old', event: 'user-questions/request', agentId: 'session-1' },
      { id: 'q-new', event: 'user-questions/request', agentId: 'session-1' },
    ])
    const before = pendingQuestionEvents(fake.gateway, 'session-1')
    expect(before.size).toBe(2)
    fake.add({ id: 'q-newer', event: 'user-questions/request', agentId: 'session-1' })
    expect(dismissDesktopQuestion(fake.gateway, 'session-1', before)).toBe(true)
    expect(fake.cancelled).toHaveLength(1)
    expect((fake.cancelled[0]!.pending as { id: string }).id).toBe('q-newer')
  })

  it('is a safe no-op for unknown gateway shapes', () => {
    expect(dismissDesktopQuestion(undefined, 'session-1')).toBe(false)
    expect(dismissDesktopQuestion(null, 'session-1')).toBe(false)
    expect(dismissDesktopQuestion({}, 'session-1')).toBe(false)
    expect(dismissDesktopQuestion({ pendingRemoteEvents: [], cancelRemoteEvent: () => {} }, 'session-1')).toBe(false)
    expect(dismissDesktopQuestion({ pendingRemoteEvents: new Map(), cancelRemoteEvent: undefined }, 'session-1')).toBe(false)
  })
})
