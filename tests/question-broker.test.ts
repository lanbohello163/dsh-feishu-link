import { describe, expect, it } from 'vitest'
import { UserQuestionBroker } from '../src/questions/question-broker.js'

class FakeQuestionMessaging {
  cards: Array<{ chatId: string; card: Record<string, unknown> }> = []
  patches: Array<{ messageId: string; card: Record<string, unknown> }> = []
  private counter = 0
  async sendCardToChat(chatId: string, card: Record<string, unknown>) {
    this.cards.push({ chatId, card })
    return `om_q_${++this.counter}`
  }
  async patchCard(messageId: string, card: Record<string, unknown>) {
    this.patches.push({ messageId, card })
  }
}

function setup() {
  const messaging = new FakeQuestionMessaging()
  const broker = new UserQuestionBroker({
    messaging, logger: { info() {}, warn() {}, error() {} },
  })
  return { messaging, broker }
}

function buttonValues(card: Record<string, unknown>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = []
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) { node.forEach(visit); return }
    if (typeof node !== 'object' || node === null) return
    const record = node as Record<string, unknown>
    if (record.tag === 'button') {
      const behavior = (record.behaviors as Array<{ value: Record<string, unknown> }> | undefined)?.[0]
      if (behavior !== undefined) out.push(behavior.value)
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

const QUESTIONS = [
  {
    id: 'framework', header: '选型', question: '使用哪个框架？', detail: '只影响新页面',
    options: [
      { label: 'React (Recommended)', description: '适合团队' },
      { label: 'Vue', description: '另一种选择' },
    ],
  },
]

describe('UserQuestionBroker', () => {
  it('renders options as buttons and resolves single-select with the suffix stripped', async () => {
    const { messaging, broker } = setup()
    const promise = broker.handle('chat-1', { questions: QUESTIONS })
    await until(() => messaging.cards.length === 1)
    const card = messaging.cards[0]!.card
    const serialized = JSON.stringify(card)
    expect(serialized).toContain('使用哪个框架')
    expect(serialized).toContain('React (Recommended)'.replace(' (Recommended)', '（推荐）'))
    expect(serialized).toContain('Vue')
    expect(serialized).toContain('只影响新页面')
    const values = buttonValues(card)
    const pickReact = values.find(value => value.type === 'question:pick' && value.optionIndex === 0)!
    expect(pickReact).toMatchObject({ requestId: expect.any(String), questionId: 'framework' })
    await expect(broker.handleAction('chat-1', pickReact)).resolves.toBe(true)
    await expect(promise).resolves.toEqual({
      answers: [{ id: 'framework', selected: ['React'] }],
    })
    const final = JSON.stringify(messaging.patches.at(-1)!.card)
    expect(final).toContain('已回答')
    expect(final).toContain('DSH 会继续处理')
  })

  it('rejects actions from another chat or after the question settled', async () => {
    const { messaging, broker } = setup()
    const promise = broker.handle('chat-1', { questions: QUESTIONS })
    await until(() => messaging.cards.length === 1)
    const value = buttonValues(messaging.cards[0]!.card).find(v => v.type === 'question:pick')!
    await expect(broker.handleAction('chat-2', value)).resolves.toBe(false)
    await broker.handleAction('chat-1', value)
    await promise
    await expect(broker.handleAction('chat-1', value)).resolves.toBe(false)
  })

  it('supports multi-select toggling and per-question submit', async () => {
    const { messaging, broker } = setup()
    const promise = broker.handle('chat-1', {
      questions: [{
        id: 'frameworks', question: '要启用哪些？', multiSelect: true,
        options: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
      }],
    })
    await until(() => messaging.cards.length === 1)
    const values = buttonValues(messaging.cards[0]!.card)
    const pick = (index: number) => values.find(v => v.type === 'question:pick' && v.optionIndex === index)!
    await broker.handleAction('chat-1', pick(0))
    await broker.handleAction('chat-1', pick(2))
    const submit = values.find(v => v.type === 'question:submit')!
    await expect(broker.handleAction('chat-1', submit)).resolves.toBe(true)
    await expect(promise).resolves.toEqual({ answers: [{ id: 'frameworks', selected: ['A', 'C'] }] })
  })

  it('takes custom text for the question after clicking "other"', async () => {
    const { messaging, broker } = setup()
    const promise = broker.handle('chat-1', { questions: QUESTIONS })
    await until(() => messaging.cards.length === 1)
    const textButton = buttonValues(messaging.cards[0]!.card).find(v => v.type === 'question:text')!
    await broker.handleAction('chat-1', textButton)
    expect(broker.hasPendingText('chat-1')).toBe(true)
    expect(JSON.stringify(messaging.patches.at(-1)!.card)).toContain('请直接回复一条文字')
    await expect(broker.answerText('chat-1', '/help')).resolves.toBe(false)
    await expect(broker.answerText('chat-1', 'Svelte')).resolves.toBe(true)
    expect(broker.hasPendingText('chat-1')).toBe(false)
    await expect(promise).resolves.toEqual({ answers: [{ id: 'framework', selected: [], custom: 'Svelte' }] })
  })

  it('auto-captures text for a question without options and /cancel skips it', async () => {
    const { messaging, broker } = setup()
    const promise = broker.handle('chat-1', { questions: [{ id: 'name', question: '项目叫什么？' }] })
    await until(() => messaging.cards.length === 1)
    expect(broker.hasPendingText('chat-1')).toBe(true)
    await expect(broker.answerText('chat-1', 'dsh-bridge')).resolves.toBe(true)
    await expect(promise).resolves.toEqual({ answers: [{ id: 'name', selected: [], custom: 'dsh-bridge' }] })

    const cancelled = broker.handle('chat-1', { questions: [{ id: 'free', question: '请输入' }] })
    await until(() => messaging.cards.length === 2)
    await expect(broker.answerText('chat-1', ' /cancel ')).resolves.toBe(true)
    await expect(cancelled).resolves.toEqual({ answers: [{ id: 'free', selected: [] }] })
  })

  it('skips a question from its button', async () => {
    const { messaging, broker } = setup()
    const promise = broker.handle('chat-1', { questions: QUESTIONS })
    await until(() => messaging.cards.length === 1)
    const skip = buttonValues(messaging.cards[0]!.card).find(v => v.type === 'question:skip')!
    await broker.handleAction('chat-1', skip)
    await expect(promise).resolves.toEqual({ answers: [{ id: 'framework', selected: [] }] })
  })

  it('rejects when its AbortSignal aborts and marks the card cancelled', async () => {
    const { messaging, broker } = setup()
    const controller = new AbortController()
    const promise = broker.handle('chat-1', { questions: QUESTIONS, signal: controller.signal })
    await until(() => messaging.cards.length === 1)
    controller.abort()
    await expect(promise).rejects.toThrow('aborted')
    expect(JSON.stringify(messaging.patches.at(-1)!.card)).toContain('已取消')
    expect(broker.hasPendingText('chat-1')).toBe(false)
  })

  it('does not start a card for an already-aborted signal', async () => {
    const { messaging, broker } = setup()
    const controller = new AbortController()
    controller.abort()
    await expect(broker.handle('chat-1', { questions: QUESTIONS, signal: controller.signal })).rejects.toThrow('aborted')
    expect(messaging.cards).toHaveLength(0)
  })

  it('fails pending questions on dispose so the tool is not left hanging', async () => {
    const { messaging, broker } = setup()
    const promise = broker.handle('chat-1', { questions: QUESTIONS })
    await until(() => messaging.cards.length === 1)
    broker.dispose()
    await expect(promise).rejects.toThrow('unloaded')
    expect(JSON.stringify(messaging.patches.at(-1)!.card)).toContain('已取消')
  })

  describe('race with a competing (Desktop) answerer', () => {
    function pickFirst(card: Record<string, unknown>): Record<string, unknown> {
      return buttonValues(card).find(v => v.type === 'question:pick' && v.optionIndex === 0)!
    }

    it('settles with the Desktop answer, clears the card buttons and ignores later Feishu clicks', async () => {
      const { messaging, broker } = setup()
      let answerDesktop!: (value: unknown) => void
      const desktop = new Promise<unknown>((resolve) => { answerDesktop = resolve })
      const promise = broker.handle('chat-1', { questions: QUESTIONS }, { competing: () => desktop })
      await until(() => messaging.cards.length === 1)
      const pick = pickFirst(messaging.cards[0]!.card)

      answerDesktop({ answers: [{ id: 'framework', selected: ['Vue'] }] })
      await expect(promise).resolves.toEqual({ answers: [{ id: 'framework', selected: ['Vue'] }] })

      const finalCard = messaging.patches.at(-1)!.card
      expect(JSON.stringify(finalCard)).toContain('已在桌面端回答')
      expect(buttonValues(finalCard)).toEqual([])
      await expect(broker.handleAction('chat-1', pick)).resolves.toBe(false)
      expect(broker.hasPendingText('chat-1')).toBe(false)
    })

    it('keeps waiting for the Feishu card when Desktop has no answerer', async () => {
      const { messaging, broker } = setup()
      const promise = broker.handle('chat-1', { questions: QUESTIONS }, {
        competing: async () => { throw new Error('no user-questions answerer accepted the request') },
      })
      await until(() => messaging.cards.length === 1)
      await broker.handleAction('chat-1', pickFirst(messaging.cards[0]!.card))
      await expect(promise).resolves.toEqual({ answers: [{ id: 'framework', selected: ['React'] }] })
    })

    it('ignores an invalid Desktop answer and still accepts the Feishu answer', async () => {
      const { messaging, broker } = setup()
      let answerDesktop!: (value: unknown) => void
      const desktop = new Promise<unknown>((resolve) => { answerDesktop = resolve })
      const promise = broker.handle('chat-1', { questions: QUESTIONS }, { competing: () => desktop })
      await until(() => messaging.cards.length === 1)

      answerDesktop({ answers: [{ id: 'someone-elses-question', selected: ['x'] }] })
      await Promise.resolve()
      expect(messaging.patches).toHaveLength(0)
      expect(JSON.stringify(messaging.cards[0]!.card)).toContain('等待回答')

      await broker.handleAction('chat-1', pickFirst(messaging.cards[0]!.card))
      await expect(promise).resolves.toEqual({ answers: [{ id: 'framework', selected: ['React'] }] })
    })

    it('returns the Feishu answer first and ignores a late Desktop answer', async () => {
      const { messaging, broker } = setup()
      let answerDesktop!: (value: unknown) => void
      const desktop = new Promise<unknown>((resolve) => { answerDesktop = resolve })
      const promise = broker.handle('chat-1', { questions: QUESTIONS }, { competing: () => desktop })
      await until(() => messaging.cards.length === 1)
      await broker.handleAction('chat-1', pickFirst(messaging.cards[0]!.card))
      await expect(promise).resolves.toEqual({ answers: [{ id: 'framework', selected: ['React'] }] })
      const patchesAfterAnswer = messaging.patches.length

      answerDesktop({ answers: [{ id: 'framework', selected: ['Vue'] }] })
      await Promise.resolve()
      await Promise.resolve()
      expect(messaging.patches.length).toBe(patchesAfterAnswer)
      expect(JSON.stringify(messaging.patches.at(-1)!.card)).toContain('答案已提交')
    })

    it('falls back to the Desktop answer when the Feishu card cannot be posted', async () => {
      const messaging = new FakeQuestionMessaging()
      messaging.sendCardToChat = async () => { throw new Error('card send failed') }
      const broker = new UserQuestionBroker({
        messaging, logger: { info() {}, warn() {}, error() {} },
      })
      await expect(broker.handle('chat-1', { questions: QUESTIONS }, {
        competing: async () => ({ answers: [{ id: 'framework', selected: ['Vue'] }] }),
      })).resolves.toEqual({ answers: [{ id: 'framework', selected: ['Vue'] }] })
    })

    it('still rejects when the card cannot be posted and Desktop is unavailable', async () => {
      const messaging = new FakeQuestionMessaging()
      messaging.sendCardToChat = async () => { throw new Error('card send failed') }
      const broker = new UserQuestionBroker({
        messaging, logger: { info() {}, warn() {}, error() {} },
      })
      await expect(broker.handle('chat-1', { questions: QUESTIONS }, {
        competing: async () => { throw new Error('no Desktop answerer') },
      })).rejects.toThrow('card send failed')
    })

    it('patches a clean terminal card when Desktop answers while the initial card is still being posted', async () => {
      const messaging = new FakeQuestionMessaging()
      let releaseSend!: () => void
      const sendGate = new Promise<void>((resolve) => { releaseSend = resolve })
      const originalSend = messaging.sendCardToChat.bind(messaging)
      messaging.sendCardToChat = async (chatId, card) => {
        await sendGate
        return await originalSend(chatId, card)
      }
      const broker = new UserQuestionBroker({
        messaging, logger: { info() {}, warn() {}, error() {} },
      })
      const promise = broker.handle('chat-1', { questions: QUESTIONS }, {
        competing: async () => ({ answers: [{ id: 'framework', selected: ['Vue'] }] }),
      })
      // Let the Desktop answer settle the run before sendCardToChat resolves.
      for (let i = 0; i < 5; i++) await Promise.resolve()
      releaseSend()
      await expect(promise).resolves.toEqual({ answers: [{ id: 'framework', selected: ['Vue'] }] })
      const finalCard = messaging.patches.at(-1)!.card
      expect(JSON.stringify(finalCard)).toContain('已在桌面端回答')
      expect(buttonValues(finalCard)).toEqual([])
    })
  })
})
