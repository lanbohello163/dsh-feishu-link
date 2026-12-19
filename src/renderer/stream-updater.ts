import type { LoggerLike } from '../types.js'
import {
  buildTaskCard,
  type TaskCardState,
  type TaskCardStatus,
} from './card-builder.js'

export interface CardPatchTransport {
  replyCard(messageId: string, card: Record<string, unknown>): Promise<string>
  patchCard(messageId: string, card: Record<string, unknown>): Promise<void>
}

export interface StreamUpdaterOptions {
  transport: CardPatchTransport
  initialState: TaskCardState
  throttleMs?: number
  now?: () => number
  logger?: LoggerLike
  maxAnswerChars?: number
  maxReasoningChars?: number
  retryDelaysMs?: readonly number[]
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

const terminalStatuses: ReadonlySet<TaskCardStatus> = new Set(['completed', 'cancelled', 'failed'])

/**
 * Starts a running card and coalesces streaming state into throttled patches.
 * A terminal call always flushes its final state even before the next tick.
 */
export class StreamUpdater {
  private readonly transport: CardPatchTransport
  private readonly throttleMs: number
  private readonly now: () => number
  private readonly logger: LoggerLike | undefined
  private readonly maxAnswerChars: number | undefined
  private readonly maxReasoningChars: number | undefined
  private readonly retryDelaysMs: readonly number[]
  private readonly state: TaskCardState
  private messageId: string | undefined
  private started = false
  private closed = false
  private dirty = false
  private lastSentAt = 0
  private lastFlushOk = true
  private timer: ReturnType<typeof setTimeout> | undefined
  private queue: Promise<void> = Promise.resolve()

  constructor(options: StreamUpdaterOptions) {
    this.transport = options.transport
    this.state = { ...options.initialState }
    this.throttleMs = options.throttleMs ?? 400
    this.now = options.now ?? Date.now
    this.logger = options.logger
    this.maxAnswerChars = options.maxAnswerChars
    this.maxReasoningChars = options.maxReasoningChars
    this.retryDelaysMs = options.retryDelaysMs ?? [500, 1_000, 2_000]
  }

  get cardMessageId(): string | undefined {
    return this.messageId
  }

  /** Whether the most recent card patch (usually the terminal one) succeeded. */
  get lastFlushSucceeded(): boolean {
    return this.lastFlushOk
  }

  async start(originalMessageId: string): Promise<string> {
    if (this.started && this.messageId !== undefined) return this.messageId
    const card = buildTaskCard(this.state, {
      now: this.now(),
      ...(this.maxAnswerChars === undefined ? {} : { maxAnswerChars: this.maxAnswerChars }),
      ...(this.maxReasoningChars === undefined ? {} : { maxReasoningChars: this.maxReasoningChars }),
    })
    this.messageId = await this.transport.replyCard(originalMessageId, card)
    this.started = true
    this.lastSentAt = this.now()
    return this.messageId
  }

  update(patch: Partial<TaskCardState>): void {
    if (this.closed) return
    Object.assign(this.state, patch)
    this.dirty = true
    this.schedule()
  }

  async complete(patch: Partial<TaskCardState> = {}): Promise<void> {
    if (this.closed) return
    Object.assign(this.state, patch)
    if (terminalStatuses.has(this.state.status) && this.state.finishedAt === undefined) {
      this.state.finishedAt = this.now()
    }
    this.closed = true
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    if (this.messageId === undefined) return
    this.dirty = true
    await this.queue
    await this.flushInternal()
  }

  async flush(): Promise<void> {
    await this.queue
    await this.flushInternal()
  }

  private schedule(): void {
    if (!this.started || this.closed || this.dirty === false || this.timer !== undefined) return
    const delay = Math.max(0, this.throttleMs - (this.now() - this.lastSentAt))
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.queue = this.queue.then(() => this.flushInternal())
    }, delay)
  }

  private async flushInternal(): Promise<void> {
    if (!this.started || this.messageId === undefined || !this.dirty) return
    this.dirty = false
    const now = this.now()
    const card = buildTaskCard(this.state, {
      now,
      ...(this.maxAnswerChars === undefined ? {} : { maxAnswerChars: this.maxAnswerChars }),
      ...(this.maxReasoningChars === undefined ? {} : { maxReasoningChars: this.maxReasoningChars }),
    })
    const sent = await this.patchWithRetry(this.messageId, card)
    this.lastFlushOk = sent
    if (sent) this.lastSentAt = this.now()
    if (this.dirty && !this.closed) this.schedule()
  }

  private async patchWithRetry(messageId: string, card: Record<string, unknown>): Promise<boolean> {
    let retry = 0
    while (true) {
      try {
        await this.transport.patchCard(messageId, card)
        return true
      } catch (error) {
        if (!isRateLimitError(error) || retry >= this.retryDelaysMs.length) {
          this.logger?.warn(`feishu-bridge: streaming card patch failed: ${errorMessage(error)}`)
          return false
        }
        const delay = this.retryDelaysMs[retry++]!
        await new Promise<void>(resolve => setTimeout(resolve, delay))
      }
    }
  }
}

function isRateLimitError(error: unknown): boolean {
  return /429|99991400|rate.?limit|too many requests/i.test(errorMessage(error))
}
