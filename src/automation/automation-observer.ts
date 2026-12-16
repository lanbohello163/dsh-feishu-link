import type { LoggerLike } from '../types.js'
import {
  buildAutomationCard,
  type AutomationKind,
  type AutomationOutcome,
} from '../renderer/card-builder.js'

type RecordLike = Record<string, unknown>

export interface AutomationObserverOptions {
  rootEvents: { on: (...args: any[]) => unknown }
  optionalService?: (name: string) => unknown
  /** Live agent status lookup, used to recover turns that started before this observer instance. */
  isSessionRunning?: (sessionId: string) => boolean
  findChatBySession(sessionId: string): string | undefined
  sendCard(chatId: string, card: Record<string, unknown>): Promise<unknown>
  hasDelivered(key: string): Promise<boolean> | boolean
  markDelivered(key: string): Promise<void> | void
  now?: () => number
  logger?: LoggerLike
}

interface PendingScheduleTurn {
  sessionId: string
  chatId: string
  turn: number
  scheduleIds: string[]
  startedAt: number
}

const silentLogger: LoggerLike = { info() {}, warn() {}, error() {} }

function asRecord(value: unknown): RecordLike | undefined {
  return typeof value === 'object' && value !== null ? value as RecordLike : undefined
}

function textOfContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const block of content) {
    if (typeof block === 'string') parts.push(block)
    else {
      const record = asRecord(block)
      if (record?.type === 'text' && typeof record.text === 'string') parts.push(record.text)
    }
  }
  return parts.join('\n')
}

export interface ScheduleReminder {
  scheduleId: string
  occurrenceAt: string
}

/** Parse schedule delivery markers. Returns undefined for [SCHEDULE CHANGE] notices and malformed text. */
export function parseScheduleReminders(text: string): ScheduleReminder[] | undefined {
  const lines = text.split(/\r?\n/)
  if (lines[0] === '[SCHEDULE REMINDER]') {
    const idLine = lines.find(line => line.startsWith('schedule_id_json: '))
    const occurrenceLine = lines.find(line => line.startsWith('occurrence_at: '))
    if (idLine === undefined || occurrenceLine === undefined) return undefined
    try {
      const scheduleId = JSON.parse(idLine.slice('schedule_id_json: '.length)) as unknown
      if (typeof scheduleId !== 'string') return undefined
      return [{ scheduleId, occurrenceAt: occurrenceLine.slice('occurrence_at: '.length).trim() }]
    } catch {
      return undefined
    }
  }
  if (lines[0] === '[SCHEDULE REMINDER BATCH]') {
    const jsonLine = lines.find(line => line.startsWith('reminders_json: '))
    if (jsonLine === undefined) return undefined
    try {
      const rows = JSON.parse(jsonLine.slice('reminders_json: '.length)) as unknown
      if (!Array.isArray(rows)) return undefined
      const result: ScheduleReminder[] = []
      for (const row of rows) {
        const record = asRecord(row)
        if (record === undefined || typeof record.schedule_id !== 'string' || typeof record.occurrence_at !== 'string') continue
        result.push({ scheduleId: record.schedule_id, occurrenceAt: record.occurrence_at })
      }
      return result.length > 0 ? result : undefined
    } catch {
      return undefined
    }
  }
  return undefined
}

/**
 * Observes DSH automation activity for chats bound to a session and sends a
 * concise completion card: schedule deliveries, goal completion/blocking and
 * background-job settlements. Push dedupe keys are persisted through callbacks.
 */
export class AutomationObserver {
  private readonly options: AutomationObserverOptions
  private readonly logger: LoggerLike
  private readonly now: () => number
  private readonly disposers: Array<() => void> = []
  private readonly openTurn = new Map<string, { turn: number; origin: string }>()
  private readonly turnText = new Map<string, string>()
  private readonly pendingSchedule = new Map<string, PendingScheduleTurn>()
  private readonly jobOrigin = new Map<string, string>()
  private readonly handled = new Set<string>()
  private disposed = false

  constructor(options: AutomationObserverOptions) {
    this.options = options
    this.logger = options.logger ?? silentLogger
    this.now = options.now ?? Date.now
    if (typeof options.rootEvents.on === 'function') {
      this.listen('session/event', (session: unknown, event: unknown) => {
        this.handleSessionEvent(session, event)
      })
      this.listen('goal/changed', (payload: unknown) => {
        this.handleGoalChanged(payload)
      })
    }
    this.subscribeJobs()
  }

  dispose(): void {
    this.disposed = true
    for (const dispose of this.disposers.splice(0)) {
      try { dispose() } catch { /* teardown best effort */ }
    }
    this.openTurn.clear()
    this.turnText.clear()
    this.pendingSchedule.clear()
    this.jobOrigin.clear()
    this.handled.clear()
  }

  private listen(eventName: string, listener: (...args: unknown[]) => void): void {
    try {
      const disposer = this.options.rootEvents.on(eventName, listener)
      if (typeof disposer === 'function') this.disposers.push(disposer as () => void)
    } catch (error) {
      this.logger.warn(`feishu-bridge: could not listen to ${eventName}: ${errorMessage(error)}`)
    }
  }

  private subscribeJobs(): void {
    const jobs = asRecord(this.options.optionalService?.('jobs'))
    const events = asRecord(jobs?.events)
    if (typeof events?.subscribe !== 'function') return
    try {
      const unsubscribe = (events.subscribe as (filter: unknown, listener: (event: unknown) => void) => unknown)(
        { owners: 'all' },
        (event: unknown) => { this.handleJobEvent(event) },
      )
      if (typeof unsubscribe === 'function') this.disposers.push(unsubscribe as () => void)
    } catch (error) {
      this.logger.warn(`feishu-bridge: could not subscribe to jobs: ${errorMessage(error)}`)
    }
  }

  private originOfCurrentTurn(sessionId: string): string | undefined {
    return this.openTurn.get(sessionId)?.origin
  }

  private handleSessionEvent(session: unknown, event: unknown): void {
    if (this.disposed) return
    const sessionRecord = asRecord(session)
    const eventRecord = asRecord(event)
    const sessionId = sessionRecord?.id
    const type = eventRecord?.type
    const data = asRecord(eventRecord?.data)
    if (typeof sessionId !== 'string' || typeof type !== 'string' || data === undefined) return

    if (type === 'turn/start') {
      const turn = typeof data.turn === 'number' ? data.turn : undefined
      if (turn === undefined) return
      this.openTurn.set(sessionId, { turn, origin: 'other' })
      this.turnText.set(`${sessionId}:${turn}`, '')
      return
    }
    if (type === 'assistant/message') {
      const turn = typeof data.turn === 'number' ? data.turn : undefined
      const message = asRecord(data.message)
      const text = textOfContent(message?.content)
      if (turn === undefined || text.trim().length === 0) return
      this.turnText.set(`${sessionId}:${turn}`, text)
      return
    }
    if (type === 'user/message') {
      const source = asRecord(data.source)
      const kind = typeof source?.kind === 'string' ? source.kind : 'other'
      const open = this.openTurn.get(sessionId)
      const turn = open?.turn
      if (open !== undefined) open.origin = kind
      if (kind === 'schedule') {
        const reminders = parseScheduleReminders(textOfContent(data.content))
        if (reminders === undefined || turn === undefined) return
        const chatId = this.options.findChatBySession(sessionId)
        if (chatId === undefined) return
        const key = `${sessionId}:${turn}`
        const previous = this.pendingSchedule.get(key)
        this.pendingSchedule.set(key, {
          sessionId, chatId, turn,
          scheduleIds: [...new Set([...(previous?.scheduleIds ?? []), ...reminders.map(item => item.scheduleId)])],
          startedAt: previous?.startedAt ?? this.now(),
        })
      }
      return
    }
    if (type === 'job/registered') {
      const jobId = typeof data.jobId === 'string' ? data.jobId : undefined
      if (jobId === undefined) return
      const origin = this.originOfCurrentTurn(sessionId) ?? 'other'
      this.jobOrigin.set(jobId, origin)
      return
    }
    if (type === 'turn/end') {
      const turn = typeof data.turn === 'number' ? data.turn : undefined
      if (turn === undefined) return
      const open = this.openTurn.get(sessionId)
      if (open !== undefined && open.turn === turn) this.openTurn.delete(sessionId)
      const key = `${sessionId}:${turn}`
      const pending = this.pendingSchedule.get(key)
      if (pending !== undefined) {
        this.pendingSchedule.delete(key)
        const reason = asRecord(data.reason)
        const reasonKind = typeof reason?.kind === 'string' ? reason.kind : 'unknown'
        const outcome: AutomationOutcome = reasonKind === 'completed' ? 'completed'
          : reasonKind === 'error' ? 'failed'
            : reasonKind === 'aborted' ? 'cancelled'
              : reasonKind === 'blocked' ? 'blocked'
                : 'incomplete'
        const errorRecord = asRecord(reason?.error)
        const detail = reasonKind === 'error'
          ? (typeof errorRecord?.message === 'string' ? errorRecord.message : '执行失败')
          : reasonKind === 'aborted' ? '执行被取消'
            : reasonKind === 'max-tokens' ? '达到最大输出长度'
              : undefined
        void this.deliver({
          kind: 'schedule',
          key: `schedule:${sessionId}:${turn}:${pending.scheduleIds.join(',')}`,
          sessionId,
          chatId: pending.chatId,
          title: `定时任务${pending.scheduleIds.length > 0 ? ` ${pending.scheduleIds.join('、')}` : ''} 已触发`,
          outcome,
          startedAt: pending.startedAt,
          finishedAt: this.now(),
          summary: this.turnText.get(key) ?? '',
          ...(detail === undefined ? {} : { detail }),
        })
        this.turnText.delete(key)
      }
      return
    }
  }

  private handleGoalChanged(payload: unknown): void {
    if (this.disposed) return
    const record = asRecord(payload)
    const agent = asRecord(record?.agent)
    const change = asRecord(record?.change)
    const operation = typeof change?.operation === 'string' ? change.operation : undefined
    if (operation !== 'complete' && operation !== 'block') return
    const sessionId = typeof agent?.id === 'string' ? agent.id : undefined
    if (sessionId === undefined) return
    const chatId = this.options.findChatBySession(sessionId)
    if (chatId === undefined) return
    // A goal that completes inside a Feishu-originated turn is already answered by the stream card.
    if (this.originOfCurrentTurn(sessionId) === 'feishu-bridge') return
    const ref = asRecord(change?.ref)
    const goal = asRecord(change?.goal)
    const goalId = typeof ref?.id === 'string' ? ref.id : (typeof goal?.id === 'string' ? goal.id : 'goal')
    const revision = typeof ref?.revision === 'number' ? ref.revision : 0
    const blocked = asRecord(goal?.blockedReason)
    const detail = operation === 'block'
      ? (typeof blocked?.message === 'string' ? blocked.message : 'Goal 已阻塞')
      : undefined
    void this.deliver({
      kind: 'goal',
      key: `goal:${sessionId}:${goalId}:${revision}:${operation}`,
      sessionId,
      chatId,
      title: typeof goal?.objective === 'string' && goal.objective.trim().length > 0 ? goal.objective : 'Goal',
      outcome: operation === 'complete' ? 'completed' : 'blocked',
      ...(detail === undefined ? {} : { detail }),
    })
  }

  private handleJobEvent(event: unknown): void {
    if (this.disposed) return
    const record = asRecord(event)
    if (record?.type !== 'settled') return
    if (record.cause === 'teardown') return
    const job = asRecord(record.job)
    const sessionId = typeof job?.owner === 'string' ? job.owner : undefined
    if (sessionId === undefined) return
    const chatId = this.options.findChatBySession(sessionId)
    if (chatId === undefined) return
    const jobId = typeof job?.id === 'string' ? job.id : undefined
    if (jobId === undefined) return
    // While a turn is open, the job result belongs to that turn and is already
    // visible in its (Feishu streaming or Desktop) conversation. Only jobs that
    // settle after the turn has ended are background notifications.
    if (this.openTurn.has(sessionId)) return
    try {
      if (this.options.isSessionRunning?.(sessionId) === true) return
    } catch { /* fall through to the notification */ }
    const status = typeof job?.status === 'string' ? job.status : 'failed'
    const outcome: AutomationOutcome = status === 'completed' ? 'completed' : status === 'killed' ? 'cancelled' : 'failed'
    const exitCode = typeof job?.exitCode === 'number' ? job.exitCode : undefined
    const isFailure = outcome === 'completed' && exitCode !== undefined && exitCode !== 0
    void this.deliver({
      kind: 'job',
      key: `job:${sessionId}:${jobId}`,
      sessionId,
      chatId,
      title: typeof job?.label === 'string' && job.label.length > 0 ? job.label : `后台作业 ${jobId}`,
      outcome: isFailure ? 'failed' : outcome,
      startedAt: typeof job?.startedAt === 'number' ? job.startedAt : undefined,
      finishedAt: typeof job?.finishedAt === 'number' ? job.finishedAt : this.now(),
      ...(typeof job?.detail === 'string' && job.detail.length > 0 ? { detail: job.detail } : {}),
      ...(exitCode === undefined ? {} : { summary: `exit code: ${exitCode}` }),
    })
  }

  private async deliver(input: {
    kind: AutomationKind
    key: string
    sessionId: string
    chatId: string
    title: string
    outcome: AutomationOutcome
    summary?: string
    detail?: string
    startedAt?: number
    finishedAt?: number
  }): Promise<void> {
    if (this.disposed || this.handled.has(input.key)) return
    this.handled.add(input.key)
    try {
      if (await this.options.hasDelivered(input.key)) {
        return
      }
      const card = buildAutomationCard({
        kind: input.kind,
        sessionId: input.sessionId,
        title: input.title,
        outcome: input.outcome,
        ...(input.summary === undefined ? {} : { summary: input.summary }),
        ...(input.detail === undefined ? {} : { detail: input.detail }),
        ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
        ...(input.finishedAt === undefined ? {} : { finishedAt: input.finishedAt }),
      })
      await this.options.sendCard(input.chatId, card)
      await this.options.markDelivered(input.key)
    } catch (error) {
      this.handled.delete(input.key)
      this.logger.warn(`feishu-bridge: automation notification failed: ${errorMessage(error)}`)
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
