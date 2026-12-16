import { describe, expect, it, vi } from 'vitest'
import { AutomationObserver, parseScheduleReminders } from '../src/automation/automation-observer.js'

function setup(options: { boundSessions?: Record<string, string>; running?: boolean } = {}) {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const jobListeners = new Set<(event: unknown) => void>()
  const emitted: Array<{ chatId: string; card: Record<string, unknown> }> = []
  const delivered = new Set<string>()
  const rootEvents = {
    on(name: string, listener: (...args: unknown[]) => void) {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name)!.add(listener)
      return () => { listeners.get(name)!.delete(listener) }
    },
  }
  const optionalService = (name: string) => name === 'jobs'
    ? { events: { subscribe: (_filter: unknown, cb: (event: unknown) => void) => {
      jobListeners.add(cb)
      return () => { jobListeners.delete(cb) }
    } } }
    : undefined
  const bound = options.boundSessions ?? { s1: 'oc_chat' }
  const observer = new AutomationObserver({
    rootEvents,
    optionalService,
    findChatBySession: sessionId => bound[sessionId],
    ...(options.running === undefined ? {} : { isSessionRunning: () => options.running === true }),
    sendCard: async (chatId, card) => { emitted.push({ chatId, card }) },
    hasDelivered: key => delivered.has(key),
    markDelivered: key => { delivered.add(key) },
    logger: { info() {}, warn() {}, error() {} },
  })
  const emit = (name: string, ...args: unknown[]) => {
    for (const listener of [...(listeners.get(name) ?? [])]) listener(...args)
  }
  const emitJob = (event: unknown) => { for (const listener of [...jobListeners]) listener(event) }
  return { observer, emitted, delivered, emit, emitJob }
}

const session = { id: 's1' }

function scheduleUserEvent(text: string, sourceKind = 'schedule') {
  return {
    type: 'user/message', seq: 2,
    data: { id: 'um_1', content: [{ type: 'text', text }], source: { kind: sourceKind } },
  }
}

describe('parseScheduleReminders', () => {
  it('parses single and batch reminder deliveries but rejects change notices', () => {
    expect(parseScheduleReminders('[SCHEDULE REMINDER]\nThis is a scheduled message from the user\nschedule_id_json: "sch_1"\noccurrence_at: 2026-12-15T10:00:00.000Z\nreminder_prompt_json: "run"\n')).toEqual([
      { scheduleId: 'sch_1', occurrenceAt: '2026-12-15T10:00:00.000Z' },
    ])
    expect(parseScheduleReminders('[SCHEDULE REMINDER BATCH]\nThis is a scheduled message from the user\nreminders_json: [{"schedule_id":"sch_1","occurrence_at":"2026-12-15T10:00:00.000Z","reminder_prompt":"a"},{"schedule_id":"sch_2","occurrence_at":"2026-12-15T10:01:00.000Z","reminder_prompt":"b"}]\n')).toHaveLength(2)
    expect(parseScheduleReminders('[SCHEDULE CHANGE]\nsomething changed')).toBeUndefined()
    expect(parseScheduleReminders('ordinary message')).toBeUndefined()
    expect(parseScheduleReminders('[SCHEDULE REMINDER]\nmalformed')).toBeUndefined()
  })
})

describe('AutomationObserver', () => {
  it('sends one completion card for a schedule delivery with the final summary and status', async () => {
    const { emitted, delivered, emit } = setup()
    emit('session/event', session, { type: 'turn/start', data: { turn: 3 } })
    emit('session/event', session, scheduleUserEvent('[SCHEDULE REMINDER]\nThis is a scheduled message from the user\nschedule_id_json: "sch_1"\noccurrence_at: 2026-12-15T10:00:00.000Z\nreminder_prompt_json: "check"\n'))
    emit('session/event', session, { type: 'assistant/message', data: { turn: 3, message: { content: [{ type: 'text', text: '定时检查完成，一切正常' }] } } })
    emit('session/event', session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
    await vi.waitFor(() => { expect(emitted).toHaveLength(1) })
    expect(emitted[0]!.chatId).toBe('oc_chat')
    const serialized = JSON.stringify(emitted[0]!.card)
    expect(serialized).toContain('定时任务')
    expect(serialized).toContain('sch_1')
    expect(serialized).toContain('已完成')
    expect(serialized).toContain('定时检查完成，一切正常')
    expect(delivered.size).toBe(1)
  })

  it('ignores schedule change notices and sends a failed card with the error detail', async () => {
    const { emitted, emit } = setup()
    emit('session/event', session, { type: 'turn/start', data: { turn: 4 } })
    emit('session/event', session, scheduleUserEvent('[SCHEDULE CHANGE]\nchange notice'))
    emit('session/event', session, { type: 'turn/end', data: { turn: 4, reason: { kind: 'completed' } } })
    await Promise.resolve()
    expect(emitted).toHaveLength(0)

    emit('session/event', session, { type: 'turn/start', data: { turn: 5 } })
    emit('session/event', session, scheduleUserEvent('[SCHEDULE REMINDER]\nschedule_id_json: "sch_2"\noccurrence_at: 2026-12-15T11:00:00.000Z\n'))
    emit('session/event', session, { type: 'turn/end', data: { turn: 5, reason: { kind: 'error', error: { message: 'model failed' } } } })
    await vi.waitFor(() => { expect(emitted).toHaveLength(1) })
    const serialized = JSON.stringify(emitted[0]!.card)
    expect(serialized).toContain('失败')
    expect(serialized).toContain('model failed')
  })

  it('pushes goal completion and blocking cards once per revision', async () => {
    const { emitted, emit } = setup()
    const payload = (operation: string, revision: number) => ({
      agent: { id: 's1' },
      change: {
        operation, ref: { id: 'goal_1', revision },
        goal: {
          objective: '完成迁移', phase: operation === 'complete' ? 'complete' : 'blocked',
          ...(operation === 'block' ? { blockedReason: { code: 'round-limit', message: '达到轮次上限' } } : {}),
        },
      },
    })
    emit('goal/changed', payload('complete', 3))
    emit('goal/changed', payload('complete', 3))
    await vi.waitFor(() => { expect(emitted).toHaveLength(1) })
    expect(JSON.stringify(emitted[0]!.card)).toContain('完成迁移')
    expect(JSON.stringify(emitted[0]!.card)).toContain('已完成')

    emit('goal/changed', payload('block', 4))
    await vi.waitFor(() => { expect(emitted).toHaveLength(2) })
    const blocked = JSON.stringify(emitted[1]!.card)
    expect(blocked).toContain('已阻塞')
    expect(blocked).toContain('达到轮次上限')
  })

  it('skips goal and job pushes when the active turn is already a Feishu bridge turn', async () => {
    const { emitted, emit, emitJob } = setup()
    emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
    emit('session/event', session, scheduleUserEvent('please do it', 'feishu-bridge'))
    emit('goal/changed', {
      agent: { id: 's1' },
      change: { operation: 'complete', ref: { id: 'g1', revision: 2 }, goal: { objective: 'x', phase: 'complete' } },
    })
    emitJob({ type: 'settled', cause: 'producer', job: { id: 'job_1', owner: 's1', status: 'completed', label: 'build', startedAt: 1, finishedAt: 2 } })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(emitted).toHaveLength(0)
  })

  it('pushes job settlement cards unless the settlement is a teardown or has no owner', async () => {
    const { emitted, emitJob } = setup()
    emitJob({ type: 'settled', cause: 'producer', job: { id: 'job_1', owner: 's1', status: 'completed', label: '构建', startedAt: 1_000, finishedAt: 3_500, exitCode: 0 } })
    await vi.waitFor(() => { expect(emitted).toHaveLength(1) })
    const serialized = JSON.stringify(emitted[0]!.card)
    expect(serialized).toContain('构建')
    expect(serialized).toContain('已完成')

    emitJob({ type: 'settled', cause: 'producer', job: { id: 'job_2', owner: 's1', status: 'failed', label: '坏作业', detail: 'exit 1' } })
    await vi.waitFor(() => { expect(emitted).toHaveLength(2) })
    expect(JSON.stringify(emitted[1]!.card)).toContain('坏作业')

    emitJob({ type: 'settled', cause: 'teardown', job: { id: 'job_3', owner: 's1', status: 'killed', label: 'teardown' } })
    emitJob({ type: 'settled', cause: 'producer', job: { id: 'job_4', status: 'completed', label: 'unowned' } })
    emitJob({ type: 'settled', cause: 'producer', job: { id: 'job_5', owner: 'other_session', status: 'completed', label: 'other' } })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(emitted).toHaveLength(2)
  })

  it('does not push a job that settles while a turn is open, but pushes later background settlements', async () => {
    const { emitted, emit, emitJob } = setup()
    emit('session/event', session, { type: 'turn/start', data: { turn: 1 } })
    emit('session/event', session, scheduleUserEvent('普通桌面消息', 'user'))
    emitJob({ type: 'settled', cause: 'producer', job: { id: 'job_inside', owner: 's1', status: 'completed', label: '前台命令' } })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(emitted).toHaveLength(0)
    emit('session/event', session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
    emitJob({ type: 'settled', cause: 'producer', job: { id: 'job_after', owner: 's1', status: 'completed', label: '后台命令' } })
    await vi.waitFor(() => { expect(emitted).toHaveLength(1) })
    expect(JSON.stringify(emitted[0]!.card)).toContain('后台命令')
  })

  it('suppresses job pushes while the live session is running even if the turn/start happened before reload', async () => {
    const { emitted, emitJob } = setup({ running: true })
    emitJob({ type: 'settled', cause: 'producer', job: { id: 'job_mid_turn', owner: 's1', status: 'completed', label: '前台命令' } })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(emitted).toHaveLength(0)
  })
})
