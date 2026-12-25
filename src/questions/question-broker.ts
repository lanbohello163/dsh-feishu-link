import { randomUUID } from 'node:crypto'
import type { LoggerLike } from '../types.js'
import {
  buildQuestionCard,
  splitRecommendedLabel,
  type QuestionCardQuestionState,
  type QuestionCardState,
} from './question-card.js'

export interface UserQuestionOptionLike {
  label: string
  description?: string
}

export interface UserQuestionItemLike {
  id: string
  question: string
  detail?: string
  header?: string
  options?: readonly UserQuestionOptionLike[]
  multiSelect?: boolean
}

export interface UserQuestionRequestLike {
  questions: readonly UserQuestionItemLike[]
  signal?: AbortSignal
  agent?: { id?: string }
  wait?: { callId?: string; timed?: boolean }
}

export interface UserQuestionAnswerItem {
  id: string
  selected: string[]
  custom?: string
}

export interface UserQuestionAnswer {
  answers: UserQuestionAnswerItem[]
}

export interface UserQuestionMessaging {
  sendCardToChat(chatId: string, card: Record<string, unknown>): Promise<string>
  patchCard(messageId: string, card: Record<string, unknown>): Promise<void>
}

export interface UserQuestionBrokerOptions {
  messaging: UserQuestionMessaging
  logger?: LoggerLike
}

export interface UserQuestionHandleOptions {
  /**
   * Race mode: a second answerer (the Desktop question UI, reached through the
   * downstream waterfall `next()`), asked in parallel with the Feishu card.
   * The first valid answer wins; a rejected or unavailable Desktop answerer
   * leaves the Feishu card in charge.
   */
  competing?: () => Promise<unknown>
}

/** Router-facing port: while a question awaits custom text, the next plain message is its answer. */
export interface PendingQuestionPort {
  hasPendingText(chatId: string): boolean
  answerText(chatId: string, text: string): Promise<boolean>
}

export interface UserQuestionActionValue {
  action?: string
  type?: string
  requestId?: string
  questionId?: string
  optionIndex?: number
}

interface NormalizedOption {
  label: string
  displayLabel: string
  description?: string
  recommended: boolean
}

interface QuestionState {
  id: string
  question: string
  detail?: string
  header?: string
  multiSelect: boolean
  options: NormalizedOption[]
  selected: string[]
  custom?: string
  committed: boolean
}

interface QuestionRun {
  id: string
  chatId: string
  states: QuestionState[]
  cardMessageId?: string
  awaitingQuestionId?: string
  settled: boolean
  cancelled: boolean
  /** The Desktop UI answered while the Feishu card was still waiting (race mode). */
  answeredOnDesktop?: boolean
  chain: Promise<void>
  resolve(answer: UserQuestionAnswer): void
  reject(error: Error): void
  signal?: AbortSignal
  abortListener?: () => void
}

const silentLogger: LoggerLike = { info() {}, warn() {}, error() {} }

/**
 * Bridges DSH's ask_user_question waterfall to Feishu: renders the questions
 * as a JSON 2.0 card with option buttons and resolves the originating tool
 * call with the structured answer. Bound sessions are answered from Feishu.
 */
export class UserQuestionBroker implements PendingQuestionPort {
  private readonly messaging: UserQuestionMessaging
  private readonly logger: LoggerLike
  private readonly runs = new Map<string, QuestionRun>()
  private disposed = false

  constructor(options: UserQuestionBrokerOptions) {
    this.messaging = options.messaging
    this.logger = options.logger ?? silentLogger
  }

  async handle(chatId: string, request: UserQuestionRequestLike, options: UserQuestionHandleOptions = {}): Promise<UserQuestionAnswer> {
    if (this.disposed) throw new Error('feishu-bridge: user questions are no longer available')
    const id = randomUUID()
    let resolveAnswer!: (answer: UserQuestionAnswer) => void
    let rejectAnswer!: (error: Error) => void
    const answer = new Promise<UserQuestionAnswer>((resolve, reject) => {
      resolveAnswer = resolve
      rejectAnswer = reject
    })
    const run: QuestionRun = {
      id,
      chatId,
      states: request.questions.map(question => ({
        id: question.id,
        question: question.question,
        ...(question.detail === undefined ? {} : { detail: question.detail }),
        ...(question.header === undefined ? {} : { header: question.header }),
        multiSelect: question.multiSelect === true,
        options: (question.options ?? []).map((option) => {
          const split = splitRecommendedLabel(option.label)
          return {
            label: split.label,
            displayLabel: split.recommended ? `${split.label}（推荐）` : split.label,
            ...(option.description === undefined ? {} : { description: option.description }),
            recommended: split.recommended,
          }
        }),
        selected: [],
        committed: false,
      })),
      settled: false,
      cancelled: false,
      chain: Promise.resolve(),
      resolve: resolveAnswer,
      reject: rejectAnswer,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    }
    this.runs.set(id, run)
    this.advanceAwaiting(run)
    if (request.signal !== undefined) {
      if (request.signal.aborted) {
        this.cancelRun(run, new Error('feishu-bridge: user question was aborted'))
        return answer
      }
      const listener = (): void => {
        this.cancelRun(run, new Error('feishu-bridge: user question was aborted'))
      }
      run.abortListener = listener
      request.signal.addEventListener('abort', listener, { once: true })
    }

    let desktop: Promise<unknown> | undefined
    if (options.competing !== undefined) {
      desktop = Promise.resolve().then(options.competing)
      desktop.then((raw) => {
        const answer = parseCompetingAnswer(raw, run.states)
        if (answer === undefined) {
          if (!run.settled) this.logger.warn('feishu-bridge: ignored an invalid Desktop answer to a user question')
          return
        }
        this.settleFromDesktop(run, answer)
      }, (error: unknown) => {
        // No Desktop client is listening (or it detached): the Feishu card stays in charge.
        if (error !== null && typeof error === 'object' && (error as { code?: unknown }).code === 'FEISHU_ANSWERED') {
          // We answered from Feishu and withdrew the Desktop request ourselves.
          return
        }
        this.logger.info(`feishu-bridge: Desktop answerer unavailable for a user question: ${message(error)}`)
      })
    }

    try {
      run.cardMessageId = await this.messaging.sendCardToChat(chatId, buildQuestionCard(this.cardState(run)))
    } catch (error) {
      if (desktop !== undefined) {
        // Race mode: the card could not be posted, so let a real Desktop answer settle the question.
        try {
          const answer = parseCompetingAnswer(await desktop, run.states)
          if (answer !== undefined) {
            this.settleFromDesktop(run, answer)
            return answer
          }
        } catch {
          /* Desktop is unavailable too; fall through and reject below. */
        }
      }
      if (!run.settled) {
        this.removeRun(run)
        run.settled = true
        run.reject(error instanceof Error ? error : new Error(String(error)))
      }
      return answer
    }
    if (run.settled) {
      // Aborted while the initial card was being sent: still leave a clean
      // terminal card instead of stale buttons.
      await this.render(run).catch(() => {})
    }
    return answer
  }

  /** Race mode: the Desktop UI answered first. Close the Feishu card without buttons. */
  private settleFromDesktop(run: QuestionRun, answer: UserQuestionAnswer): void {
    if (run.settled) return
    run.settled = true
    run.answeredOnDesktop = true
    this.removeRun(run)
    run.resolve(answer)
    if (run.cardMessageId !== undefined) {
      void this.render(run).catch(error => this.logger.warn(`feishu-bridge: question card patch failed: ${message(error)}`))
    }
  }

  /** Apply one card callback for a question card. Returns false when it no longer applies. */
  async handleAction(chatId: string, value: UserQuestionActionValue): Promise<boolean> {
    const action = value.action ?? value.type
    if (action === undefined || !action.startsWith('question:')) return false
    const requestId = value.requestId
    const questionId = value.questionId
    if (typeof requestId !== 'string' || typeof questionId !== 'string') return false
    const run = this.runs.get(requestId)
    if (run === undefined || run.chatId !== chatId || run.settled) return false
    let handled = false
    await this.serialize(run, async () => {
      if (run.settled) return
      const state = run.states.find(item => item.id === questionId)
      if (state === undefined || state.committed) return
      if (action === 'question:pick') {
        if (typeof value.optionIndex !== 'number' || !Number.isInteger(value.optionIndex)) return
        const option = state.options[value.optionIndex]
        if (option === undefined) return
        if (state.multiSelect) {
          state.selected = state.selected.includes(option.label)
            ? state.selected.filter(label => label !== option.label)
            : [...state.selected, option.label]
        } else {
          state.selected = [option.label]
          delete state.custom
          state.committed = true
          if (run.awaitingQuestionId === state.id) run.awaitingQuestionId = undefined
        }
        handled = true
      } else if (action === 'question:submit') {
        if (state.selected.length === 0 && (state.custom?.trim().length ?? 0) === 0) return
        state.committed = true
        if (run.awaitingQuestionId === state.id) run.awaitingQuestionId = undefined
        handled = true
      } else if (action === 'question:text') {
        run.awaitingQuestionId = state.id
        handled = true
      } else if (action === 'question:skip') {
        state.selected = []
        delete state.custom
        state.committed = true
        if (run.awaitingQuestionId === state.id) run.awaitingQuestionId = undefined
        handled = true
      } else {
        return
      }
      this.advanceAwaiting(run)
      await this.render(run).catch(error => this.logger.warn(`feishu-bridge: question card patch failed: ${message(error)}`))
      if (this.allCommitted(run)) await this.finish(run)
    })
    return handled
  }

  /** True when this chat's next plain message should be consumed as a custom question answer. */
  hasPendingText(chatId: string): boolean {
    return this.findAwaitingRun(chatId) !== undefined
  }

  /**
   * Consume a plain text message as a custom answer. Slash input other than
   * /cancel is left for the normal command/passthrough router.
   */
  async answerText(chatId: string, text: string): Promise<boolean> {
    const run = this.findAwaitingRun(chatId)
    if (run === undefined) return false
    const trimmed = text.trim()
    if (trimmed.length === 0) return false
    const cancel = /^\/cancel\s*$/i.test(trimmed)
    if (trimmed.startsWith('/') && !cancel) return false
    let handled = false
    await this.serialize(run, async () => {
      if (run.settled) return
      const state = run.states.find(item => item.id === run.awaitingQuestionId)
      if (state === undefined || state.committed) return
      if (cancel) {
        state.selected = []
        delete state.custom
      } else {
        if (!state.multiSelect) state.selected = []
        state.custom = trimmed
      }
      state.committed = true
      run.awaitingQuestionId = undefined
      this.advanceAwaiting(run)
      handled = true
      await this.render(run).catch(error => this.logger.warn(`feishu-bridge: question card patch failed: ${message(error)}`))
      if (this.allCommitted(run)) await this.finish(run)
    })
    return handled
  }

  /** Unload: fail all pending questions (the tool returns an error) and close their cards. */
  dispose(): void {
    this.disposed = true
    for (const run of [...this.runs.values()]) {
      this.cancelRun(run, new Error('feishu-bridge: user questions were cancelled because the plugin unloaded'))
    }
  }

  private findAwaitingRun(chatId: string): QuestionRun | undefined {
    let found: QuestionRun | undefined
    for (const run of this.runs.values()) {
      if (run.chatId === chatId && !run.settled && run.awaitingQuestionId !== undefined) found = run
    }
    return found
  }

  private advanceAwaiting(run: QuestionRun): void {
    if (run.awaitingQuestionId !== undefined) {
      const current = run.states.find(item => item.id === run.awaitingQuestionId)
      if (current === undefined || current.committed) run.awaitingQuestionId = undefined
    }
    if (run.awaitingQuestionId === undefined) {
      const next = run.states.find(item => !item.committed && item.options.length === 0)
      if (next !== undefined) run.awaitingQuestionId = next.id
    }
  }

  private allCommitted(run: QuestionRun): boolean {
    return run.states.length > 0 && run.states.every(item => item.committed)
  }

  private serialize(run: QuestionRun, task: () => Promise<void>): Promise<void> {
    const next = run.chain.then(task, task)
    run.chain = next.catch(() => {})
    return next
  }

  private async finish(run: QuestionRun): Promise<void> {
    if (run.settled) return
    run.settled = true
    this.removeRun(run)
    await this.render(run).catch(error => this.logger.warn(`feishu-bridge: question card patch failed: ${message(error)}`))
    run.resolve({
      answers: run.states.map(item => ({
        id: item.id,
        selected: [...item.selected],
        ...(item.custom === undefined || item.custom.length === 0 ? {} : { custom: item.custom }),
      })),
    })
  }

  private cancelRun(run: QuestionRun, error: Error): void {
    if (run.settled) return
    run.settled = true
    run.cancelled = true
    run.reject(error)
    this.removeRun(run)
    if (run.cardMessageId !== undefined) {
      void this.render(run).catch(() => {})
    }
  }

  private removeRun(run: QuestionRun): void {
    if (run.signal !== undefined && run.abortListener !== undefined) {
      run.signal.removeEventListener('abort', run.abortListener)
    }
    this.runs.delete(run.id)
  }

  private cardState(run: QuestionRun): QuestionCardState {
    const questions: QuestionCardQuestionState[] = run.states.map(state => ({
      id: state.id,
      question: state.question,
      ...(state.detail === undefined ? {} : { detail: state.detail }),
      ...(state.header === undefined ? {} : { header: state.header }),
      multiSelect: state.multiSelect,
      options: state.options,
      selected: [...state.selected],
      ...(state.custom === undefined ? {} : { custom: state.custom }),
      committed: state.committed,
      awaitingText: run.awaitingQuestionId === state.id,
    }))
    return {
      requestId: run.id,
      questions,
      settled: run.settled,
      ...(run.cancelled ? { cancelled: true } : {}),
      ...(run.answeredOnDesktop === true ? { answeredOnDesktop: true } : {}),
    }
  }

  private async render(run: QuestionRun): Promise<void> {
    if (run.cardMessageId === undefined) return
    await this.messaging.patchCard(run.cardMessageId, buildQuestionCard(this.cardState(run)))
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Validate and normalize an answer a competing (Desktop) answerer returned.
 * Anything that does not answer exactly this question batch is ignored.
 */
function parseCompetingAnswer(raw: unknown, states: readonly { id: string }[]): UserQuestionAnswer | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const answers = (raw as { answers?: unknown }).answers
  if (!Array.isArray(answers)) return undefined
  const byId = new Map<string, UserQuestionAnswerItem>()
  for (const item of answers) {
    if (item === null || typeof item !== 'object') return undefined
    const entry = item as Record<string, unknown>
    if (typeof entry.id !== 'string' || byId.has(entry.id)) return undefined
    if (!Array.isArray(entry.selected) || entry.selected.some(option => typeof option !== 'string')) return undefined
    if (entry.custom !== undefined && typeof entry.custom !== 'string') return undefined
    const custom = typeof entry.custom === 'string' && entry.custom.length > 0 ? entry.custom : undefined
    byId.set(entry.id, {
      id: entry.id,
      selected: [...(entry.selected as string[])],
      ...(custom === undefined ? {} : { custom }),
    })
  }
  if (byId.size !== states.length || states.some(state => !byId.has(state.id))) return undefined
  return { answers: states.map(state => byId.get(state.id) as UserQuestionAnswerItem) }
}
