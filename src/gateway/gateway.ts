import { parseImMessageEvent } from '../connection/event-parser.js'
import type { IncomingMessage, LoggerLike } from '../types.js'
import { AccessControl } from './access-control.js'
import { DedupeCache } from './dedupe.js'

const silentLogger: LoggerLike = {
  info() {},
  warn() {},
  error() {},
}

export interface MessageGatewayOptions {
  allowUsers: readonly string[]
  /** Additional paired users (e.g. from /pair) checked at dispatch time. */
  isPairedUser?: (openId: string) => boolean
  /** Whether a temporary pairing code is active, allowing a /pair message from a stranger. */
  isPairingActive?: () => boolean
  onMessage: (message: IncomingMessage) => void | Promise<unknown>
  dedupe?: DedupeCache
  logger?: LoggerLike
}

export interface GatewayResult {
  status: 'accepted' | 'denied' | 'duplicate' | 'ignored'
  openId?: string
}

export interface GatewayStatistics {
  accepted: number
  denied: number
  duplicate: number
  ignored: number
}

/**
 * Security and fast-ACK boundary for raw Feishu message events.
 * The event callback does only in-memory checks and schedules work in a
 * microtask, so an Agent run can never delay Feishu's event acknowledgement.
 */
export class MessageGateway {
  private readonly access: AccessControl
  private readonly dedupe: DedupeCache
  private readonly logger: LoggerLike
  private readonly onMessage: MessageGatewayOptions['onMessage']
  private readonly isPairedUser: MessageGatewayOptions['isPairedUser']
  private readonly isPairingActive: MessageGatewayOptions['isPairingActive']
  private readonly counters: GatewayStatistics = { accepted: 0, denied: 0, duplicate: 0, ignored: 0 }

  constructor(options: MessageGatewayOptions) {
    this.access = new AccessControl(options.allowUsers)
    this.dedupe = options.dedupe ?? new DedupeCache()
    this.logger = options.logger ?? silentLogger
    this.onMessage = options.onMessage
    this.isPairedUser = options.isPairedUser
    this.isPairingActive = options.isPairingActive
  }

  handleEvent(rawEvent: unknown): GatewayResult {
    const message = parseImMessageEvent(rawEvent)
    if (message === null) {
      this.counters.ignored++
      return { status: 'ignored' }
    }

    const allowed = this.access.isAllowed(message.senderOpenId)
      || this.optionsIsPairedUser(message.senderOpenId)
    const pairingAttempt = !allowed
      && this.optionsIsPairingActive()
      && /^\/pair(?:\s+[\s\S]*)?$/i.test(message.text.trim())
    if (!allowed && !pairingAttempt) {
      this.counters.denied++
      this.logger.warn(
        `feishu-bridge: denied sender open_id=${message.senderOpenId}; add it to allowUsers to permit access`,
      )
      return { status: 'denied', openId: message.senderOpenId }
    }

    if (!this.dedupe.accept([message.eventId, message.messageId])) {
      this.counters.duplicate++
      return { status: 'duplicate', openId: message.senderOpenId }
    }

    Promise.resolve()
      .then(() => this.onMessage(message))
      .catch((error: unknown) => {
        this.logger.error(`feishu-bridge: message dispatch failed: ${error instanceof Error ? error.message : String(error)}`)
      })

    this.counters.accepted++
    return { status: 'accepted', openId: message.senderOpenId }
  }

  /** Cumulative in-process counters (since plugin activation); used by `/diag`. */
  statistics(): GatewayStatistics {
    return { ...this.counters }
  }

  private optionsIsPairedUser(openId: string): boolean {
    try { return this.isPairedUser?.(openId) === true } catch { return false }
  }

  private optionsIsPairingActive(): boolean {
    try { return this.isPairingActive?.() === true } catch { return false }
  }
}
