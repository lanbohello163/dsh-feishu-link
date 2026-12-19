import { randomUUID } from 'node:crypto'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type { LoggerLike } from '../types.js'
import {
  buildApprovalCard,
  type ApprovalCardStatus,
} from '../renderer/card-builder.js'

export interface ApprovalCardTransport {
  replyCard(messageId: string, card: Record<string, unknown>): Promise<string>
  patchCard(messageId: string, card: Record<string, unknown>): Promise<void>
  sendCardToChat?(chatId: string, card: Record<string, unknown>): Promise<string>
  pinMessage?(messageId: string): Promise<void>
  unpinMessage?(messageId: string): Promise<void>
}

export interface ApprovalRequestInput {
  chatId: string
  messageId?: string
  toolName: string
  reason?: string
  callId?: string
  argumentsSummary?: string
  signal?: AbortSignal
  /** Race mode only: the downstream (Desktop) answerer decision. */
  competingDecision?: () => Promise<ApprovalOutcome>
}

export interface ApprovalAuditRecord {
  action: 'asked' | 'decided'
  approvalId: string
  chatId: string
  toolName: string
  outcome?: ApprovalOutcome
  operatorOpenId?: string
  at: number
}

export interface ApprovalButtonInput {
  operatorOpenId: string
  value: {
    action?: string
    type?: string
    approvalId?: string
    decision?: string
  }
}

export interface ApprovalHubOptions {
  transport: ApprovalCardTransport
  /** Static allowlist. Kept for compatibility with direct callers/tests. */
  allowUsers?: readonly string[]
  /** Unified operator check (static allowUsers OR dynamically paired users). Takes precedence over allowUsers. */
  isAllowed?: (operatorOpenId: string) => boolean
  timeoutMs?: number
  now?: () => number
  generateId?: () => string
  logger?: LoggerLike
  audit?: (record: ApprovalAuditRecord) => void
}

interface PendingApproval {
  readonly id: string
  readonly input: ApprovalRequestInput
  readonly resolve: (outcome: ApprovalOutcome) => void
  cardMessageId?: string
  settled: boolean
  settledCardStatus?: ApprovalCardStatus
  timer?: ReturnType<typeof setTimeout>
  signal?: AbortSignal
  abortListener?: () => void
  patch?: Promise<void>
}

const silentLogger: LoggerLike = { info() {}, warn() {}, error() {} }

/**
 * One-shot interactive approval answers using Feishu cards.
 * Unauthorized clicks never settle the pending request; timeout is a safe rejection.
 */
export class ApprovalHub {
  private readonly transport: ApprovalCardTransport
  private readonly allowUsers: ReadonlySet<string>
  private readonly isAllowed: (operatorOpenId: string) => boolean
  private readonly timeoutMs: number
  private readonly now: () => number
  private readonly generateId: () => string
  private readonly logger: LoggerLike
  private readonly audit: ((record: ApprovalAuditRecord) => void) | undefined
  private readonly pending = new Map<string, PendingApproval>()

  constructor(options: ApprovalHubOptions) {
    this.transport = options.transport
    this.allowUsers = new Set(options.allowUsers)
    this.isAllowed = options.isAllowed ?? (operatorOpenId => this.allowUsers.has(operatorOpenId))
    this.timeoutMs = options.timeoutMs ?? 120_000
    this.now = options.now ?? Date.now
    this.generateId = options.generateId ?? randomUUID
    this.logger = options.logger ?? silentLogger
    this.audit = options.audit
  }

  async request(input: ApprovalRequestInput): Promise<ApprovalOutcome> {
    if (input.signal?.aborted) return 'cancelled'
    const id = this.generateId()
    let resolveOutcome!: (outcome: ApprovalOutcome) => void
    const outcome = new Promise<ApprovalOutcome>((resolve) => { resolveOutcome = resolve })
    const pending: PendingApproval = {
      id,
      input,
      resolve: resolveOutcome,
      settled: false,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    }
    this.pending.set(id, pending)
    this.record({ action: 'asked', approvalId: id, chatId: input.chatId, toolName: input.toolName, at: this.now() })
    this.logger.info(`feishu-bridge: approval ${id} requested for ${input.toolName} in chat ${input.chatId}`)

    let desktopRawPromise: Promise<ApprovalOutcome> | undefined
    if (input.competingDecision !== undefined) {
      const compete = input.competingDecision
      desktopRawPromise = Promise.resolve().then(() => compete())
      desktopRawPromise
        .then((desktopOutcome) => {
          if (desktopOutcome === 'unavailable') return
          if (desktopOutcome === 'allowed-once') {
            this.settle(pending, desktopOutcome, 'desktop-allowed-once')
          } else if (desktopOutcome === 'rejected') {
            this.settle(pending, desktopOutcome, 'desktop-rejected')
          } else if (desktopOutcome === 'cancelled') {
            this.settle(pending, desktopOutcome, 'cancelled')
          }
        })
        .catch((error: unknown) => {
          this.logger.warn(`feishu-bridge: desktop approval answerer failed: ${errorMessage(error)}`)
        })
    }

    try {
      const card = buildApprovalCard({
        approvalId: id,
        toolName: input.toolName,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        ...(input.argumentsSummary === undefined ? {} : { argumentsSummary: input.argumentsSummary }),
        status: 'pending',
      })
      const cardMessageId = input.messageId !== undefined
        ? await this.transport.replyCard(input.messageId, card)
        : this.transport.sendCardToChat !== undefined
          ? await this.transport.sendCardToChat(input.chatId, card)
          : (() => { throw new Error('approval transport has no chat-card sender') })()
    pending.cardMessageId = cardMessageId
    if (!pending.settled && this.transport.pinMessage !== undefined) {
      try {
        await this.transport.pinMessage(cardMessageId)
      } catch (error) {
        this.logger.warn(`feishu-bridge: approval card pin failed: ${errorMessage(error)}`)
      }
      if (pending.settled) this.unpin(pending)
    }
    } catch (error) {
      this.logger.error(`feishu-bridge: failed to send approval card: ${errorMessage(error)}`)
      if (pending.settled) return outcome
      if (desktopRawPromise !== undefined) {
        let timeoutHandle: ReturnType<typeof setTimeout> | undefined
        const timeoutPromise = new Promise<'timeout'>((resolve) => {
          timeoutHandle = setTimeout(() => resolve('timeout'), this.timeoutMs)
        })
        const desktopOutcome = await Promise.race([
          desktopRawPromise.catch((): ApprovalOutcome => 'unavailable'),
          timeoutPromise,
        ])
        if (timeoutHandle !== undefined) clearTimeout(timeoutHandle)
        if (desktopOutcome === 'timeout') {
          if (!pending.settled) this.settle(pending, 'rejected', 'expired')
          return outcome
        }
        if (desktopOutcome !== 'unavailable') {
          if (!pending.settled) {
            this.settle(
              pending,
              desktopOutcome,
              desktopOutcome === 'allowed-once'
                ? 'desktop-allowed-once'
                : desktopOutcome === 'rejected' ? 'desktop-rejected' : 'cancelled',
            )
          }
          return outcome
        }
      }
      this.pending.delete(id)
      this.cleanup(pending)
      this.record({
        action: 'decided', approvalId: id, chatId: input.chatId, toolName: input.toolName,
        outcome: 'unavailable', at: this.now(),
      })
      pending.settled = true
      pending.resolve('unavailable')
      return outcome
    }

    if (pending.settled) {
      // settle() already started a terminal patch when the click arrived
      // after the card existed; only patch here when it arrived before send.
      if (pending.patch !== undefined) await pending.patch
      else await this.patchTerminal(pending)
      return outcome
    }

    pending.timer = setTimeout(() => {
      this.settle(pending, 'rejected', 'expired')
    }, this.timeoutMs)
    if (typeof pending.timer === 'object' && pending.timer !== null && 'unref' in pending.timer) {
      pending.timer.unref()
    }
    const signal = input.signal
    if (signal !== undefined) {
      pending.abortListener = () => {
        this.settle(pending, 'cancelled', 'cancelled')
      }
      signal.addEventListener('abort', pending.abortListener, { once: true })
      if (signal.aborted) pending.abortListener()
    }
    return outcome
  }

  /** Apply a whitelisted card click. Returns true only when it settled a pending approval. */
  handleButton(click: ApprovalButtonInput): boolean {
    if (click.value.action !== 'approval' && click.value.action !== 'approval:decide') return false
    const id = click.value.approvalId
    const rawDecision = click.value.decision
    const decision = rawDecision === 'allow' || rawDecision === 'allowed-once'
      ? 'allow'
      : rawDecision === 'reject' || rawDecision === 'rejected' ? 'reject' : undefined
    if (typeof id !== 'string' || decision === undefined) return false
    const pending = this.pending.get(id)
    if (pending === undefined) return false
    if (!this.isAllowed(click.operatorOpenId)) {
      this.logger.warn(`feishu-bridge: ignored approval click from non-whitelisted operator ${click.operatorOpenId}`)
      return false
    }
    if (pending.settled) return false
    if (decision === 'allow') {
      this.settle(pending, 'allowed-once', 'allowed-once', click.operatorOpenId)
    } else {
      this.settle(pending, 'rejected', 'rejected', click.operatorOpenId)
    }
    return true
  }

  /** Withdraw every pending approval on plugin shutdown; callers unblock as cancelled. */
  async dispose(): Promise<void> {
    const records = [...this.pending.values()]
    for (const pending of records) this.settle(pending, 'cancelled', 'cancelled')
    await Promise.allSettled(records.map(record => record.patch).filter(Boolean))
  }

  private settle(
    pending: PendingApproval,
    outcome: ApprovalOutcome,
    cardStatus: ApprovalCardStatus,
    operatorOpenId?: string,
  ): void {
    if (pending.settled) return
    pending.settled = true
    pending.settledCardStatus = cardStatus
    this.pending.delete(pending.id)
    this.cleanup(pending)
    this.record({
      action: 'decided', approvalId: pending.id, chatId: pending.input.chatId,
      toolName: pending.input.toolName, outcome, at: this.now(),
      ...(operatorOpenId === undefined ? {} : { operatorOpenId }),
    })
    this.logger.info(`feishu-bridge: approval ${pending.id} decided: ${outcome}`)
    pending.resolve(outcome)
    if (pending.cardMessageId !== undefined) {
      pending.patch = this.patchCard(pending, cardStatus, operatorOpenId)
      this.unpin(pending)
    }
  }

  private unpin(pending: PendingApproval): void {
    const messageId = pending.cardMessageId
    if (messageId === undefined || this.transport.unpinMessage === undefined) return
    void this.transport.unpinMessage(messageId).catch((error: unknown) => {
      this.logger.warn(`feishu-bridge: approval card unpin failed: ${errorMessage(error)}`)
    })
  }

  private async patchTerminal(pending: PendingApproval): Promise<void> {
    const cardStatus: ApprovalCardStatus = pending.settledCardStatus
      ?? (pending.input.signal?.aborted ? 'cancelled' : 'rejected')
    pending.patch = this.patchCard(pending, cardStatus)
    await pending.patch
  }

  private async patchCard(
    pending: PendingApproval,
    status: ApprovalCardStatus,
    operatorOpenId?: string,
  ): Promise<void> {
    if (pending.cardMessageId === undefined) return
    try {
      await this.transport.patchCard(pending.cardMessageId, buildApprovalCard({
        approvalId: pending.id,
        toolName: pending.input.toolName,
        ...(pending.input.reason === undefined ? {} : { reason: pending.input.reason }),
        ...(pending.input.argumentsSummary === undefined ? {} : { argumentsSummary: pending.input.argumentsSummary }),
        status,
        ...(operatorOpenId === undefined ? {} : { operatorOpenId }),
      }))
    } catch (error) {
      this.logger.warn(`feishu-bridge: approval card update failed: ${errorMessage(error)}`)
    }
  }

  private cleanup(pending: PendingApproval): void {
    if (pending.timer !== undefined) clearTimeout(pending.timer)
    pending.timer = undefined
    if (pending.signal !== undefined && pending.abortListener !== undefined) {
      pending.signal.removeEventListener('abort', pending.abortListener)
    }
  }

  private record(record: ApprovalAuditRecord): void {
    this.audit?.(record)
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
