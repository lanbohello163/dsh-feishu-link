import { randomInt } from 'node:crypto'
import type { LoggerLike } from '../types.js'

export interface PairedUser {
  openId: string
  chatId: string
  pairedAt: number
  name?: string
}

export interface PairingStore {
  get(openId: string): PairedUser | undefined
  list(): PairedUser[]
  put(user: PairedUser): Promise<void>
  remove(openId: string): Promise<void>
}

export type PairingOutcome =
  | { ok: true }
  | { ok: false; reason: 'invalid' | 'expired' | 'locked' | 'inactive' }

export interface PairingCodeInfo {
  code: string
  expiresAt: number
  remainingMs: number
}

export interface PairingServiceOptions {
  store?: PairingStore
  now?: () => number
  ttlMs?: number
  maxAttempts?: number
  generateCode?: () => string
  logger?: LoggerLike
}

const silentLogger: LoggerLike = { info() {}, warn() {}, error() {} }

/**
 * Six-digit one-time pairing codes (default 5 minutes). A code is created only
 * explicitly from the configuration page; success pairs exactly one sender.
 */
export class PairingService {
  private readonly store: PairingStore | undefined
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly maxAttempts: number
  private readonly generateCode: () => string
  private readonly logger: LoggerLike
  private readonly paired = new Set<string>()
  private code: { value: string; expiresAt: number; failedAttempts: number } | undefined
  private loaded = false

  constructor(options: PairingServiceOptions = {}) {
    this.store = options.store
    this.now = options.now ?? Date.now
    this.ttlMs = options.ttlMs ?? 5 * 60_000
    this.maxAttempts = options.maxAttempts ?? 5
    this.generateCode = options.generateCode ?? (() => String(randomInt(0, 1_000_000)).padStart(6, '0'))
    this.logger = options.logger ?? silentLogger
  }

  /** Load persisted paired users once (Storage Domain). */
  async initialize(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    const users = this.store?.list() ?? []
    for (const user of users) this.paired.add(user.openId)
  }

  isPaired(openId: string): boolean {
    return this.paired.has(openId)
  }

  /** Generate a new six-digit code, replacing any previous active code. */
  generate(): PairingCodeInfo {
    const code = this.generateCode()
    const expiresAt = this.now() + this.ttlMs
    this.code = { value: code, expiresAt, failedAttempts: 0 }
    return { code, expiresAt, remainingMs: this.ttlMs }
  }

  /** Describe the active code (for the config page); expired codes are purged. */
  describeCurrent(): PairingCodeInfo | undefined {
    if (this.code === undefined) return undefined
    const remainingMs = this.code.expiresAt - this.now()
    if (remainingMs <= 0) {
      this.code = undefined
      return undefined
    }
    return { code: this.code.value, expiresAt: this.code.expiresAt, remainingMs }
  }

  isActive(): boolean {
    return this.describeCurrent() !== undefined
  }

  clear(): void {
    this.code = undefined
  }

  /**
   * Attempt to consume the active code. Five consecutive wrong entries
   * invalidate the code even if it has not expired.
   */
  async attempt(openId: string, chatId: string, input: string): Promise<PairingOutcome> {
    await this.initialize()
    const info = this.describeCurrent()
    if (info === undefined || this.code === undefined) return { ok: false, reason: 'inactive' }
    if (input !== info.code) {
      this.code.failedAttempts++
      if (this.code.failedAttempts >= this.maxAttempts) {
        this.code = undefined
        this.logger.warn(`feishu-bridge: pairing code invalidated after ${this.maxAttempts} failed attempts`)
        return { ok: false, reason: 'locked' }
      }
      return { ok: false, reason: 'invalid' }
    }
    // Single use: invalidate before awaiting persistence.
    this.code = undefined
    const user: PairedUser = { openId, chatId, pairedAt: this.now() }
    if (this.paired.has(openId)) return { ok: true }
    this.paired.add(openId)
    try {
      await this.store?.put(user)
    } catch (error) {
      this.logger.warn(`feishu-bridge: pairing persist failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return { ok: true }
  }

  /** Paired users, newest first, for the config page. */
  async listPaired(): Promise<PairedUser[]> {
    await this.initialize()
    return (this.store?.list() ?? []).slice().sort((a, b) => b.pairedAt - a.pairedAt)
  }

  /** Explicitly unbind a paired user from the configuration page. */
  async unpair(openId: string): Promise<void> {
    await this.initialize()
    this.paired.delete(openId)
    await this.store?.remove(openId)
  }

  /** Remove every temporary code (e.g. plugin unload). Paired users persist. */
  dispose(): void {
    this.clear()
  }
}

/** In-memory pairing store used by tests and when persistence is not available. */
export class MemoryPairingStore implements PairingStore {
  private readonly users = new Map<string, PairedUser>()

  get(openId: string): PairedUser | undefined {
    return this.users.get(openId)
  }

  list(): PairedUser[] {
    return [...this.users.values()]
  }

  async put(user: PairedUser): Promise<void> {
    this.users.set(user.openId, user)
  }

  async remove(openId: string): Promise<void> {
    this.users.delete(openId)
  }
}
