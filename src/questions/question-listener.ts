import type { UserQuestionBroker, UserQuestionRequestLike } from './question-broker.js'

export type UserQuestionMode = 'feishu-first' | 'race' | 'desktop'

export interface UserQuestionListenerOptions {
  mode: UserQuestionMode
  /** false once the plugin is unloading. */
  active: () => boolean
  broker: () => UserQuestionBroker | undefined
  chatIdForSession: (sessionId: string) => string | undefined
  /**
   * Race mode: DSH's host gateway (`ctx.get('typertGateway')`). After the
   * Feishu side answered, the pending forwarded Desktop request is cancelled
   * through it so the Desktop question card removes itself.
   */
  gateway?: () => unknown
  /** Race mode diagnostics: called once after the waiter ended. */
  onDismiss?: (sessionId: string, dismissed: boolean) => void
}

/**
 * Build the listener for DSH's `user-questions/request` waterfall.
 *
 * It is registered with `prepend: true`, so it runs before the Desktop/Web
 * answerer (which reaches the browser through `api-remotes`). Returning a
 * promise here resolves the waterfall and the Desktop never sees the request
 * — which is why `questionMode` matters:
 *
 * - `feishu-first`: the Feishu card answers alone (the old behaviour).
 * - `race`: the Feishu card is posted and `next()` runs the Desktop answerer
 *   in parallel; the first valid answer resolves the waterfall.
 * - `desktop`: do not intercept at all; just hand the request down to Desktop.
 *
 * Unbound sessions, sessions without an agent id and a stopped plugin always
 * fall through to `next()`.
 */
export function createUserQuestionListener(options: UserQuestionListenerOptions) {
  return async (request: unknown, next: () => Promise<unknown>): Promise<unknown> => {
    if (!options.active()) return await next()
    const broker = options.broker()
    if (broker === undefined) return await next()
    const candidate = request as UserQuestionRequestLike
    const sessionId = typeof candidate.agent?.id === 'string' ? candidate.agent.id : undefined
    if (sessionId === undefined) return await next()
    if (options.mode === 'desktop') return await next()
    const chatId = options.chatIdForSession(sessionId)
    if (chatId === undefined) return await next()
    if (options.mode === 'race' && typeof next === 'function') {
      const gateway = options.gateway?.()
      // Questions already waiting for this agent before our next() call (e.g. a
      // parallel ask_user_question in the same turn) must not be cancelled by us.
      let before: ReadonlySet<object> = new Set()
      try {
        return await broker.handle(chatId, candidate, {
          competing: () => {
            before = pendingQuestionEvents(gateway, sessionId)
            return next()
          },
        })
      } finally {
        // The Feishu answer (or an abort) ends the waiter. If Desktop answered
        // first its request is already gone, so this is a no-op; if Feishu
        // answered first, cancel the forwarded Remote event so the Desktop
        // question card removes itself.
        let dismissed = false
        try { dismissed = dismissDesktopQuestion(gateway, sessionId, before) } catch { /* best effort cleanup */ }
        try { options.onDismiss?.(sessionId, dismissed) } catch { /* logging must not break the answer */ }
      }
    }
    return await broker.handle(chatId, candidate)
  }
}

/** Error code used for the cancellation of a Desktop request answered from Feishu. */
export const FEISHU_ANSWERED_CODE = 'FEISHU_ANSWERED'

interface PendingRemoteEventLike {
  readonly frame?: { readonly event?: unknown; readonly agentId?: unknown } | null
}

interface TypertGatewayInternals {
  readonly pendingRemoteEvents?: { values?: () => Iterable<unknown> } | null
  readonly cancelRemoteEvent?: (pending: unknown, reason: unknown) => void
}

/** Pending forwarded `user-questions/request` entries for one agent. */
export function pendingQuestionEvents(gateway: unknown, agentId: string): Set<object> {
  const found = new Set<object>()
  if (gateway === null || typeof gateway !== 'object') return found
  const pending = (gateway as TypertGatewayInternals).pendingRemoteEvents
  if (pending === null || pending === undefined || typeof pending.values !== 'function') return found
  for (const entry of pending.values()) {
    const frame = (entry as PendingRemoteEventLike | null)?.frame
    if (frame === undefined || frame === null) continue
    if (frame.event === 'user-questions/request' && frame.agentId === agentId) found.add(entry as object)
  }
  return found
}

/**
 * Withdraw the pending forwarded `user-questions/request` Remote events that
 * belong to `agentId` after Feishu answered the question first.
 *
 * DSH's `typertGateway` has no public "cancel one forwarded event" method (only
 * `getPendingRemoteEvents` to inspect). When the Feishu answer wins the race
 * the Desktop client would otherwise keep waiting on `next()` forever and its
 * question card would stay on screen. `cancelRemoteEvent` is the gateway's
 * own path for ending a forwarded event: it sends the `cancel` frame to the
 * Desktop client, which aborts that request's signal and removes the card.
 *
 * `exclude` names entries that were already pending before our `next()` call
 * (a parallel question for the same agent); they are left untouched.
 *
 * The access is defensive: if a future DSH renames the fields, this returns
 * false and the Feishu answer still resolves the question (the Desktop card
 * then only clears on its own state refresh).
 */
export function dismissDesktopQuestion(gateway: unknown, agentId: string, exclude?: ReadonlySet<object>): boolean {
  if (gateway === null || typeof gateway !== 'object') return false
  const candidate = gateway as TypertGatewayInternals
  if (typeof candidate.cancelRemoteEvent !== 'function') return false
  const pending = candidate.pendingRemoteEvents
  if (pending === null || pending === undefined || typeof pending.values !== 'function') return false
  let dismissed = false
  for (const entry of [...pending.values()]) {
    if (exclude !== undefined && exclude.has(entry as object)) continue
    const frame = (entry as PendingRemoteEventLike | null)?.frame
    if (frame === undefined || frame === null) continue
    if (frame.event !== 'user-questions/request') continue
    if (frame.agentId !== agentId) continue
    try {
      const error = new Error('feishu-bridge: question was answered from Feishu')
      ;(error as Error & { code?: string }).code = FEISHU_ANSWERED_CODE
      candidate.cancelRemoteEvent(entry, error)
      dismissed = true
    } catch {
      /* The gateway may have settled this event concurrently. */
    }
  }
  return dismissed
}
