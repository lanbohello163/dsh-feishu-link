import type { LoggerLike } from '../types.js'
import type { ConsoleState } from '../renderer/card-builder.js'
import { buildConsoleCard } from '../renderer/card-builder.js'

export interface ConsoleMessaging {
  sendCardToChat(chatId: string, card: Record<string, unknown>): Promise<string>
  patchCard(messageId: string, card: Record<string, unknown>): Promise<void>
  pinMessage?(messageId: string): Promise<void>
  unpinMessage?(messageId: string): Promise<void>
  listPinnedMessageIds?(chatId: string): Promise<string[]>
}

export interface ConsoleSnapshot {
  chatId: string
  workspaceId?: string
  projectTitle?: string
  cwd?: string
  sessionId?: string
  sessionTitle?: string
  modelLabel?: string
  state: ConsoleState
  connectionState: string
  consoleMessageId?: string
}

export interface ConsoleManagerOptions {
  enabled: boolean
  messaging: ConsoleMessaging
  getSnapshot(chatId: string): Promise<ConsoleSnapshot | undefined> | ConsoleSnapshot | undefined
  setConsoleMessageId(chatId: string, messageId: string): Promise<void> | void
  debounceMs?: number
  logger?: LoggerLike
}

const silentLogger: LoggerLike = { info() {}, warn() {}, error() {} }

/**
 * One pinned "DSH console" card per chat, updated strictly on state changes
 * (300ms debounce). No timers other than the debounce; never polls.
 */
export class ConsoleManager {
  private readonly enabled: boolean
  private readonly messaging: ConsoleMessaging
  private readonly getSnapshot: ConsoleManagerOptions['getSnapshot']
  private readonly setConsoleMessageId: ConsoleManagerOptions['setConsoleMessageId']
  private readonly debounceMs: number
  private readonly logger: LoggerLike
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly queues = new Map<string, Promise<void>>()
  private readonly requestedWhileRunning = new Set<string>()
  private pinSupported = true
  private disposed = false

  constructor(options: ConsoleManagerOptions) {
    this.enabled = options.enabled
    this.messaging = options.messaging
    this.getSnapshot = options.getSnapshot
    this.setConsoleMessageId = options.setConsoleMessageId
    this.debounceMs = options.debounceMs ?? 300
    this.logger = options.logger ?? silentLogger
  }

  /** Schedule a debounced refresh for one chat. Safe to call many times. */
  requestUpdate(chatId: string): void {
    if (!this.enabled || this.disposed) return
    const existing = this.timers.get(chatId)
    if (existing !== undefined) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.timers.delete(chatId)
      void this.flush(chatId)
    }, this.debounceMs)
    if (typeof timer === 'object' && timer !== null && 'unref' in timer) timer.unref()
    this.timers.set(chatId, timer)
  }

  /** Pending timer exists for a chat (used by tests/diagnostics). */
  isScheduled(chatId: string): boolean {
    return this.timers.has(chatId)
  }

  /** Immediately synchronize the console for a chat; serialized per chat. */
  flush(chatId: string): Promise<void> {
    if (!this.enabled || this.disposed) return Promise.resolve()
    const previous = this.queues.get(chatId) ?? Promise.resolve()
    const next = previous.catch(() => undefined).then(async () => {
      if (this.disposed) return
      try {
        await this.sync(chatId)
      } catch (error) {
        this.logger.warn(`feishu-bridge: console update failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
    this.queues.set(chatId, next)
    void next.finally(() => {
      if (this.queues.get(chatId) === next) this.queues.delete(chatId)
    })
    return next
  }

  /** Flush any chat that has a pending debounced update. */
  async flushAll(): Promise<void> {
    const chats = [...new Set([...this.timers.keys(), ...this.queues.keys()])]
    for (const chat of chats) {
      const timer = this.timers.get(chat)
      if (timer !== undefined) {
        clearTimeout(timer)
        this.timers.delete(chat)
      }
      await this.flush(chat)
    }
  }

  dispose(): void {
    this.disposed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  /** Refresh the console before replying to a pressed button, so the card never looks stale. */
  async respondTo(chatId: string): Promise<void> {
    this.requestUpdate(chatId)
  }

  private async sync(chatId: string): Promise<void> {
    const snapshot = await this.getSnapshot(chatId)
    if (snapshot === undefined || this.disposed) return
    const card = buildConsoleCard(snapshot)
    const messageId = snapshot.consoleMessageId
    if (messageId !== undefined && messageId.length > 0) {
      if (this.pinSupported && this.messaging.listPinnedMessageIds !== undefined) {
        try {
          const pinned = await this.messaging.listPinnedMessageIds(chatId)
          if (!pinned.includes(messageId)) {
            await this.rebuild(chatId, card)
            return
          }
        } catch (error) {
          this.logger.warn(`feishu-bridge: could not check console pin: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      try {
        await this.messaging.patchCard(messageId, card)
        return
      } catch (error) {
        this.logger.warn(`feishu-bridge: console patch failed, rebuilding: ${error instanceof Error ? error.message : String(error)}`)
        await this.rebuild(chatId, card)
        return
      }
    }
    await this.rebuild(chatId, card)
  }

  private async rebuild(chatId: string, card: Record<string, unknown>): Promise<void> {
    const messageId = await this.messaging.sendCardToChat(chatId, card)
    try {
      await this.setConsoleMessageId(chatId, messageId)
    } catch (error) {
      this.logger.warn(`feishu-bridge: console message id persist failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (this.messaging.pinMessage !== undefined) {
      try {
        await this.messaging.pinMessage(messageId)
      } catch (error) {
        this.pinSupported = false
        this.logger.warn(`feishu-bridge: console pin failed (will keep patching): ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}
