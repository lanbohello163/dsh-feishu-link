import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import { createUserMessage, type ContentBlock, type ContextFormed } from '@deepseek-ai/dsh-llm'
import { extractTextContent } from '@deepseek-ai/dsh-llm/message'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type {
  AgentRuntime,
  PromptContext,
  PromptObserver,
  PromptProgress,
  RoutedAgent,
  RoutedModelSelection,
  RunningWatch,
  ModelOffer,
} from '../router/session-router.js'
import type { TaskTodoView, ToolCallView } from '../renderer/card-builder.js'
import type { AgentSkillSummary, PromptOutcome, SessionSummary, WorkspaceSummary } from '../types.js'
import { extractProducedFilePaths } from '../renderer/produced-files.js'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'feishu-bridge': {
      kind: 'feishu-bridge'
      chatId: string
      messageId: string
    } & ContextFormed
  }
}

export interface DshSessionEventLike {
  readonly seq: number
  readonly type: string
  readonly data?: unknown
  /** Unix epoch milliseconds at append (present on real DSH session events). */
  readonly time?: number
}

export interface DshModelLike {
  current(): Readonly<RoutedModelSelection> | undefined
  select(selection: Readonly<RoutedModelSelection>): void
}

export interface DshInboxLike {
  readonly nextTurn: readonly { readonly id: string }[]
  readonly nextStep: readonly { readonly id: string }[]
  remove(messageId: string): boolean
}

/** Structural subset of the installed @deepseek-ai/dsh-agent Agent. */
export interface DshAgentLike {
  readonly id: string
  readonly status: 'idle' | 'running'
  readonly session: {
    readonly header: {
      readonly id?: string
      readonly cwd?: string
      readonly createdAt?: number
    }
    snapshotEvents(): readonly DshSessionEventLike[]
  }
  readonly model: DshModelLike
  readonly inbox?: DshInboxLike
  readonly ctx?: {
    on(eventName: string, listener: (...args: unknown[]) => unknown): unknown
  }
  followup(message: unknown): void
  steer(message: unknown): void
  cancel(cause: { kind: 'user' }, options?: { keepInbox?: boolean }): void
  whenIdle(): Promise<void>
}

export interface DshAgentHandleLike {
  readonly agent: DshAgentLike
  dispose(): Promise<void>
}

export interface DshAgentsPort {
  get(id: string): DshAgentLike | undefined
  list(): DshAgentLike[]
  create(options: unknown): Promise<DshAgentHandleLike>
  resume(options: unknown): Promise<DshAgentHandleLike>
}

export interface DshSessionSummaryLike {
  readonly sessionId: string
  readonly cwd?: string
  readonly updatedAt: number
  readonly running: boolean
  readonly title?: string
  readonly workspaceId?: string
  readonly blank?: boolean
  readonly origin?: string
}

/** Structural subset of the installed ctx.sessionController service. */
export interface DshSessionControllerPort {
  create(request: unknown): Promise<{ sessionId: string }>
  resolveAgent(sessionId: string): Promise<{ agent: DshAgentLike } | { error: unknown }>
  list(request: unknown, signal: AbortSignal): Promise<{ items: readonly DshSessionSummaryLike[] }>
}

export interface DshWorkspaceLike {
  readonly id: string
  readonly title: string
  /** DSH <= 0.3: the workspace directory. DSH 0.4 moved it to the default environment. */
  readonly path?: string
  /** DSH >= 0.4: environment whose main directory is this workspace's directory. */
  readonly defaultEnvironmentId?: string
  readonly sessionIds?: readonly string[]
  attachSession?(sessionId: string): Promise<void>
}

export interface DshWorkspaceRegistryPort {
  list(): DshWorkspaceLike[]
  create(path: string, title?: string): Promise<DshWorkspaceLike>
  readonly archivedSessionIds?: readonly string[]
  /** DSH >= 0.4 environment store; resolves a workspace's main directory. */
  readonly environments?: { mainDirectory(environmentId: string): string }
  /** DSH >= 0.4 canonical path lookup. */
  resolveByPath?(path: string): Promise<DshWorkspaceLike | undefined>
}

export interface DshSessionQueryPort {
  listSessions(signal?: AbortSignal): Promise<readonly {
    readonly header: { readonly id: string; readonly cwd?: string; readonly createdAt?: number; readonly origin?: string }
    readonly live?: boolean
    readonly persisted?: boolean
  }[]>
  readTitleSnapshots?(sessionIds: readonly string[], signal?: AbortSignal): Promise<readonly unknown[]>
  readTitle?(sessionId: string, signal?: AbortSignal): Promise<unknown>
}

export interface DshAgentRuntimeOptions {
  agents: DshAgentsPort
  sessionController?: DshSessionControllerPort
  workspaceRegistry?: DshWorkspaceRegistryPort
  sessionQuery?: DshSessionQueryPort
  serviceLookup?: (serviceName: string) => unknown
  generateSessionId?: () => string
  validateModel?: (selection: Readonly<RoutedModelSelection>) => void | Promise<void>
  approvalHandler?: (request: BridgeApprovalRequest) => Promise<ApprovalOutcome>
  approvalMode?: 'feishu-first' | 'race'
  rootEvents?: {
    on: (...args: any[]) => unknown
  }
}

export interface BridgeApprovalRequest {
  chatId: string
  messageId?: string
  toolName: string
  callId?: string
  reason?: string
  argumentsSummary?: string
  competingDecision?: () => Promise<ApprovalOutcome>
  signal?: AbortSignal
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

function toAgentSkill(value: unknown, requireUserInvocable: boolean): AgentSkillSummary | undefined {
  const record = recordOf(value)
  if (record === undefined || typeof record.name !== 'string') return undefined
  if (requireUserInvocable) {
    const invocation = recordOf(record.invocation)
    if (invocation !== undefined && invocation.userInvocable === false) return undefined
  }
  return {
    name: record.name,
    description: typeof record.description === 'string' ? record.description : '',
    ...(typeof record.whenToUse === 'string' ? { whenToUse: record.whenToUse } : {}),
    ...(typeof record.path === 'string' ? { path: record.path } : {}),
  }
}

function errorOf(value: unknown): Error {
  if (value instanceof Error) return value
  const message = recordOf(value)?.message
  if (typeof message === 'string' && message.length > 0) return new Error(message)
  return new Error(String(value))
}

function normalizedPath(path: string | undefined): string | undefined {
  if (path === undefined || path.length === 0) return undefined
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * Resolve a workspace's main directory across DSH versions. DSH <= 0.3 keeps
 * `path` on the workspace; DSH 0.4 removed it and the directory now lives in
 * the workspace's default environment (`workspaceRegistry.environments`).
 */
function workspaceDirectory(registry: DshWorkspaceRegistryPort | undefined, workspace: DshWorkspaceLike): string | undefined {
  if (typeof workspace.path === 'string' && workspace.path.length > 0) return workspace.path
  const environmentId = workspace.defaultEnvironmentId
  if (environmentId !== undefined && environmentId.length > 0) {
    try {
      const directory = registry?.environments?.mainDirectory(environmentId)
      if (typeof directory === 'string' && directory.length > 0) return directory
    } catch {
      // An unresolved environment only hides this workspace; the others still list.
    }
  }
  return undefined
}

function extractTitleObservation(value: unknown): { title: string; updatedAt?: number } | undefined {
  const record = recordOf(value)
  if (record === undefined) return undefined
  const candidate = record.title
  if (typeof candidate === 'string' && candidate.length > 0) {
    const updatedAt = typeof record.updatedAt === 'number' ? record.updatedAt : undefined
    return { title: candidate, ...(updatedAt === undefined ? {} : { updatedAt }) }
  }
  const nested = recordOf(candidate)
  if (nested !== undefined && typeof nested.title === 'string' && nested.title.length > 0) {
    const updatedAt = typeof nested.updatedAt === 'number' ? nested.updatedAt : undefined
    return { title: nested.title, ...(updatedAt === undefined ? {} : { updatedAt }) }
  }
  return undefined
}

/**
 * Fold only this turn's durable events into a bridge reply decision.
 * A baseline of -1 includes every event in the array.
 */
export function promptOutcomeFromEvents(
  events: readonly DshSessionEventLike[],
  baselineSeq: number,
): PromptOutcome {
  const fresh = events.filter(event => event.seq > baselineSeq)
  const producedFiles = extractProducedFilePaths(fresh)
  const fileField = producedFiles.length > 0 ? { files: producedFiles } : {}
  const lastTurnEnd = fresh.findLast(event => event.type === 'turn/end')
  const reason = recordOf(recordOf(lastTurnEnd?.data)?.reason)

  if (reason !== undefined) {
    if (reason.kind === 'aborted' || reason.kind === 'interrupted') {
      const cause = recordOf(reason.reason)?.kind
      return typeof cause === 'string'
        ? { kind: 'cancelled', reason: cause }
        : { kind: 'cancelled' }
    }
    if (reason.kind === 'error') {
      const message = recordOf(reason.error)?.message
      return {
        kind: 'failed',
        message: typeof message === 'string' && message.length > 0 ? message : 'Agent turn failed',
      }
    }
    if (reason.kind === 'blocked') return { kind: 'failed', message: 'Agent turn was blocked' }
  }

  for (let index = fresh.length - 1; index >= 0; index--) {
    const event = fresh[index]!
    if (event.type !== 'assistant/message') continue
    const content = recordOf(recordOf(event.data)?.message)?.content
    if (!Array.isArray(content)) continue
    const text = extractTextContent(content as readonly ContentBlock[], { separator: '\n', trim: true })
    if (text.length > 0) return { kind: 'completed', text, ...fileField }
  }

  return { kind: 'empty', ...fileField }
}

function turnNumberOf(event: DshSessionEventLike | undefined): number | undefined {
  const turn = recordOf(event?.data)?.turn
  return typeof turn === 'number' && Number.isFinite(turn) ? turn : undefined
}

/**
 * Attribute a reply to the exact UserMessage the bridge submitted, so another
 * turn on the same Agent (Desktop or a later prompt) cannot steal the result.
 */
export function promptOutcomeForMessage(
  events: readonly DshSessionEventLike[],
  baselineSeq: number,
  messageId: string,
): PromptOutcome {
  const fresh = events.filter(event => event.seq > baselineSeq)
  const userIndex = fresh.findIndex(event =>
    event.type === 'user/message' && recordOf(event.data)?.id === messageId)
  if (userIndex === -1) return { kind: 'cancelled', reason: 'not-admitted' }

  let startIndex = -1
  let turn: number | undefined
  for (let index = userIndex; index >= 0; index--) {
    const candidate = fresh[index]!
    if (candidate.type !== 'turn/start') continue
    const candidateTurn = turnNumberOf(candidate)
    if (candidateTurn !== undefined) {
      startIndex = index
      turn = candidateTurn
      break
    }
  }

  if (startIndex === -1 || turn === undefined) {
    const slice = fresh.slice(userIndex)
    const firstSeq = slice[0]?.seq
    return promptOutcomeFromEvents(slice, firstSeq === undefined ? baselineSeq : firstSeq - 1)
  }

  let endIndex = fresh.length - 1
  for (let index = userIndex; index < fresh.length; index++) {
    const candidate = fresh[index]!
    if (index > startIndex && candidate.type === 'turn/start') {
      const candidateTurn = turnNumberOf(candidate)
      if (candidateTurn !== undefined && candidateTurn !== turn) {
        endIndex = index - 1
        break
      }
    }
    if (candidate.type === 'turn/end' && turnNumberOf(candidate) === turn) {
      endIndex = index
      break
    }
  }

  return promptOutcomeFromEvents(fresh.slice(startIndex, endIndex + 1), -1)
}

type MessageTurnStatus = 'not-admitted' | 'active' | 'ended'

function messageTurnStatus(
  events: readonly DshSessionEventLike[],
  baselineSeq: number,
  messageId: string,
): MessageTurnStatus {
  const fresh = events.filter(event => event.seq > baselineSeq)
  const userIndex = fresh.findIndex(event =>
    event.type === 'user/message' && recordOf(event.data)?.id === messageId)
  if (userIndex === -1) return 'not-admitted'

  let turn: number | undefined
  for (let index = userIndex; index >= 0; index--) {
    const candidate = fresh[index]!
    if (candidate.type !== 'turn/start') continue
    turn = turnNumberOf(candidate)
    if (turn !== undefined) break
  }
  if (turn === undefined) return 'active'

  for (let index = userIndex; index < fresh.length; index++) {
    const candidate = fresh[index]!
    if (candidate.type === 'turn/end' && turnNumberOf(candidate) === turn) return 'ended'
    if (index > userIndex && candidate.type === 'turn/start') {
      const nextTurn = turnNumberOf(candidate)
      if (nextTurn !== undefined && nextTurn !== turn) return 'ended'
    }
  }
  return 'active'
}

function activeTurnForMessage(
  events: readonly DshSessionEventLike[],
  baselineSeq: number,
  messageId: string,
): { turn: number; ended: boolean } | undefined {
  const fresh = events.filter(event => event.seq > baselineSeq)
  const userIndex = fresh.findIndex(event =>
    event.type === 'user/message' && recordOf(event.data)?.id === messageId)
  if (userIndex === -1) return undefined
  let turn: number | undefined
  for (let index = userIndex; index >= 0; index--) {
    const candidate = fresh[index]!
    if (candidate.type !== 'turn/start') continue
    turn = turnNumberOf(candidate)
    if (turn !== undefined) break
  }
  if (turn === undefined) return undefined
  let ended = false
  for (let index = userIndex; index < fresh.length; index++) {
    const candidate = fresh[index]!
    if (candidate.type === 'turn/end' && turnNumberOf(candidate) === turn) ended = true
    if (index > userIndex && candidate.type === 'turn/start') {
      const next = turnNumberOf(candidate)
      if (next !== undefined && next !== turn) ended = true
    }
  }
  return { turn, ended }
}

/** The turn that started but has no matching turn/end yet. */
function activeTurnFromEvents(
  events: readonly DshSessionEventLike[],
): { turn: number; startSeq: number; startedAt?: number } | undefined {
  const ended = new Set<number>()
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!
    if (event.type === 'turn/end') {
      const endedTurn = turnNumberOf(event)
      if (endedTurn !== undefined) ended.add(endedTurn)
      continue
    }
    if (event.type !== 'turn/start') continue
    const turn = turnNumberOf(event)
    if (turn === undefined || ended.has(turn)) continue
    return {
      turn,
      startSeq: event.seq,
      ...(typeof event.time === 'number' ? { startedAt: event.time } : {}),
    }
  }
  return undefined
}

/** Fold one complete turn (start through its turn/end) into an outcome. */
function turnOutcomeForTurn(
  events: readonly DshSessionEventLike[],
  turn: number,
): PromptOutcome {
  let startIndex = -1
  for (let index = 0; index < events.length; index++) {
    const event = events[index]!
    if (event.type === 'turn/start' && turnNumberOf(event) === turn) startIndex = index
  }
  if (startIndex === -1) return { kind: 'empty' }
  let endIndex = events.length - 1
  for (let index = startIndex + 1; index < events.length; index++) {
    const event = events[index]!
    if (event.type === 'turn/start') {
      const nextTurn = turnNumberOf(event)
      if (nextTurn !== undefined && nextTurn !== turn) {
        endIndex = index - 1
        break
      }
    }
    if (event.type === 'turn/end' && turnNumberOf(event) === turn) {
      endIndex = index
      break
    }
  }
  return promptOutcomeFromEvents(events.slice(startIndex, endIndex + 1), -1)
}

function assistantTextFromEvent(event: DshSessionEventLike): string | undefined {
  const content = recordOf(recordOf(event.data)?.message)?.content
  if (!Array.isArray(content)) return undefined
  const text = extractTextContent(content as readonly ContentBlock[], { separator: '\n', trim: true })
  return text.length > 0 ? text : undefined
}

function reasoningFromStream(stream: unknown): string {
  if (!Array.isArray(stream)) return ''
  let text = ''
  for (const record of stream) {
    const item = recordOf(record)
    if (item === undefined) continue
    if (item.type === 'reasoning-chunks' && Array.isArray(item.texts)) {
      text += item.texts.filter((part): part is string => typeof part === 'string').join('')
    } else if (item.type === 'chunk') {
      const chunk = recordOf(item.chunk)
      if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') text += chunk.text
    }
  }
  return text
}

/** Seed a running view with what the active turn has already completed. */
function seedProgressFromTurn(
  events: readonly DshSessionEventLike[],
  turn: number,
  progress: PromptProgress,
): void {
  let answer: string | undefined
  let reasoning = ''
  for (const event of events) {
    if (event.type !== 'assistant/message' || turnNumberOf(event) !== turn) continue
    const text = assistantTextFromEvent(event)
    if (text !== undefined) answer = text
    reasoning += reasoningFromStream(recordOf(event.data)?.stream)
  }
  if (answer !== undefined) progress.answer = answer
  if (reasoning.length > 0) progress.reasoning = reasoning
}

function summaryFromArguments(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const summary = value.replace(/\s+/g, ' ').trim()
  return summary.length === 0 ? undefined : summary.slice(0, 200)
}

function parsedArguments(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'string') {
    try {
      return recordOf(JSON.parse(value))
    } catch {
      return undefined
    }
  }
  return recordOf(value)
}

/**
 * Compact summary for a tool-progress line. Legacy `tool/call` arguments are
 * raw JSON strings and keep their historical summary; PTC dispatch arguments
 * are JSON values (so they are serialized first). `run_code` shows the model's
 * own description instead of the code body.
 */
function summaryForTool(name: string | undefined, value: unknown): string | undefined {
  if (name === 'run_code') {
    const description = parsedArguments(value)?.description
    if (typeof description === 'string') return summaryFromArguments(description)
  }
  if (typeof value === 'string') return summaryFromArguments(value)
  if (value === undefined || value === null) return undefined
  try {
    return summaryFromArguments(JSON.stringify(value))
  } catch {
    return undefined
  }
}

function syncProgressTools(
  events: readonly DshSessionEventLike[],
  baselineSeq: number,
  turn: number,
  tools: Map<string, ToolCallView>,
): void {
  for (const event of events) {
    if (event.seq <= baselineSeq) continue
    const data = recordOf(event.data)
    if (data === undefined) continue
    if (event.type === 'tool/ptc-dispatch-start' || event.type === 'tool/ptc-dispatch') {
      const parentCallId = typeof data.parentCallId === 'string' ? data.parentCallId : undefined
      const subCallId = typeof data.subCallId === 'string' ? data.subCallId : undefined
      // PTC dispatch events carry no `turn`: attribute them through the parent
      // `run_code` call that this turn's tool map already tracks.
      if (parentCallId === undefined || subCallId === undefined || !tools.has(parentCallId)) continue
      const existing = tools.get(subCallId)
      const name = typeof data.name === 'string' ? data.name : existing?.name ?? 'tool'
      const summary = summaryForTool(name, data.arguments)
      if (event.type === 'tool/ptc-dispatch-start') {
        // Replaying an already settled sub-call must not downgrade its status.
        if (existing?.status === 'completed' || existing?.status === 'failed') continue
        tools.set(subCallId, {
          id: subCallId,
          name,
          status: 'running',
          ...(summary === undefined ? {} : { summary }),
        })
      } else {
        const view: ToolCallView = {
          id: subCallId,
          name,
          status: data.isError === true ? 'failed' : 'completed',
        }
        if (summary !== undefined) view.summary = summary
        else if (existing?.summary !== undefined) view.summary = existing.summary
        tools.set(subCallId, view)
      }
      continue
    }
    if (turnNumberOf(event) !== turn) continue
    if (event.type === 'tool/call') {
      const id = typeof data.callId === 'string' ? data.callId : undefined
      if (id === undefined) continue
      const existing = tools.get(id)
      const name = typeof data.name === 'string' ? data.name : existing?.name ?? 'tool'
      const summary = summaryForTool(name, data.arguments)
      tools.set(id, {
        id,
        name,
        status: existing?.status === 'running' || existing === undefined ? 'running' : existing.status,
        ...(summary === undefined ? {} : { summary }),
      })
    } else if (event.type === 'tool/result') {
      const message = recordOf(data.message)
      const id = typeof message?.toolCallId === 'string'
        ? message.toolCallId
        : typeof data.callId === 'string' ? data.callId : undefined
      if (id === undefined) continue
      const existing = tools.get(id)
      tools.set(id, {
        id,
        name: existing?.name ?? 'tool',
        status: data.error === undefined ? 'completed' : 'failed',
        ...(existing?.summary === undefined ? {} : { summary: existing.summary }),
      })
    }
  }
}

/**
 * Raw JSON arguments for a tool call in DSH's session log. Native calls log
 * them on `tool/call`; PTC nested calls log them on `tool/ptc-dispatch-start`
 * / `tool/ptc-dispatch` under `subCallId`, which is the id approvals carry.
 */
function findToolArguments(
  events: readonly DshSessionEventLike[],
  callId: string,
): string | undefined {
  let found: string | undefined
  for (const event of events) {
    const data = recordOf(event.data)
    if (data === undefined) continue
    if (event.type === 'tool/call') {
      if (data.callId === callId && typeof data.arguments === 'string') found = data.arguments
      continue
    }
    if (event.type !== 'tool/ptc-dispatch-start' && event.type !== 'tool/ptc-dispatch') continue
    if (data.subCallId !== callId || data.arguments === undefined) continue
    if (typeof data.arguments === 'string') {
      found = data.arguments
    } else {
      try {
        found = JSON.stringify(data.arguments)
      } catch {
        // Unserializable arguments cannot be shown in the approval card.
      }
    }
  }
  return found
}

function latestTodoList(
  events: readonly DshSessionEventLike[],
  baselineSeq: number,
): TaskTodoView[] | undefined {
  let latest: TaskTodoView[] | undefined
  for (const event of events) {
    if (event.seq <= baselineSeq || event.type !== 'todo/write') continue
    const todos = recordOf(event.data)?.todos
    if (!Array.isArray(todos)) continue
    const items: TaskTodoView[] = []
    for (const item of todos) {
      const record = recordOf(item)
      if (record === undefined || typeof record.content !== 'string') continue
      const status = record.status === 'completed' || record.status === 'in_progress'
        ? record.status : 'pending'
      items.push({ content: record.content, status })
    }
    latest = items
  }
  return latest
}

async function callNextApproval(next: unknown): Promise<ApprovalOutcome> {
  if (typeof next !== 'function') return 'unavailable'
  return await (next as () => Promise<ApprovalOutcome>)()
}

interface ActivePrompt {
  readonly messageId: string
  readonly baselineSeq: number
  wake(): void
}

/**
 * DSH implementation of the router's AgentRuntime seam.
 * Uses ctx.sessionController when present so sessions stay interoperable with
 * Desktop history; otherwise uses ctx.agents directly.
 */
export class DshAgentRuntime implements AgentRuntime {
  private readonly agents: DshAgentsPort
  private sessionController: DshSessionControllerPort | undefined
  private workspaceRegistry: DshWorkspaceRegistryPort | undefined
  private sessionQuery: DshSessionQueryPort | undefined
  private readonly serviceLookup: DshAgentRuntimeOptions['serviceLookup']
  private readonly generateSessionId: () => string
  private readonly validateModel: DshAgentRuntimeOptions['validateModel']
  private readonly approvalHandler: DshAgentRuntimeOptions['approvalHandler']
  private readonly approvalMode: 'feishu-first' | 'race'
  private readonly views = new WeakMap<DshAgentLike, RoutedAgent>()
  private readonly raws = new WeakMap<RoutedAgent, DshAgentLike>()
  private readonly activePrompts = new WeakMap<RoutedAgent, ActivePrompt>()
  private readonly approvalChatBySession = new Map<string, string>()
  private readonly boundSessionByChat = new Map<string, string>()
  private readonly persistentApprovalDisposers = new Map<string, () => void>()
  private readonly persistentApprovalRaw = new Map<string, DshAgentLike>()
  private readonly rootEventDisposers: Array<() => void> = []

  constructor(options: DshAgentRuntimeOptions) {
    this.agents = options.agents
    this.sessionController = options.sessionController
    this.workspaceRegistry = options.workspaceRegistry
    this.sessionQuery = options.sessionQuery
    this.serviceLookup = options.serviceLookup
    this.generateSessionId = options.generateSessionId ?? (() => `session-${randomUUID()}`)
    this.validateModel = options.validateModel
    this.approvalHandler = options.approvalHandler
    this.approvalMode = options.approvalMode ?? 'feishu-first'
    if (options.rootEvents !== undefined && typeof options.rootEvents.on === 'function') {
      const rootEvents = options.rootEvents
      const created = rootEvents.on('agent/created', (payload: unknown) => {
        const raw = (recordOf(payload)?.agent ?? payload) as unknown
        const record = recordOf(raw)
        if (record !== undefined && typeof record.id === 'string') {
          this.ensurePersistentApproval(raw as DshAgentLike)
        }
      })
      if (typeof created === 'function') this.rootEventDisposers.push(created as () => void)
      const disposed = rootEvents.on('agent/disposed', (payload: unknown) => {
        const raw = (recordOf(payload)?.agent ?? payload) as unknown
        const id = recordOf(raw)?.id
        if (typeof id === 'string') this.removePersistentApproval(id)
      })
      if (typeof disposed === 'function') this.rootEventDisposers.push(disposed as () => void)
    }
  }

  /** Resolve optional DSH services at call time so a later provider activation cannot leave the bridge degraded. */
  private refreshOptionalServices(): void {
    if (this.serviceLookup === undefined) return
    this.sessionController = this.serviceLookup('sessionController') as DshSessionControllerPort | undefined
    this.workspaceRegistry = this.serviceLookup('workspaceRegistry') as DshWorkspaceRegistryPort | undefined
    this.sessionQuery = this.serviceLookup('sessionQuery') as DshSessionQueryPort | undefined
  }

  /** Wrap a live DSH Agent in the stable view the router consumes. */
  asRoutedAgent(raw: DshAgentLike): RoutedAgent {
    const existing = this.views.get(raw)
    if (existing !== undefined) return existing
    const view: RoutedAgent = {
      get id() { return raw.id },
      get status() { return raw.status },
      get cwd() { return raw.session.header.cwd },
      model: { current: () => raw.model.current() },
    }
    this.views.set(raw, view)
    this.raws.set(view, raw)
    return view
  }

  /** Route approvals of this chat's currently bound session to this plugin (even for Desktop-started turns). */
  setApprovalBinding(chatId: string, sessionId?: string): void {
    const previous = this.boundSessionByChat.get(chatId)
    if (previous !== undefined && previous !== sessionId) {
      this.boundSessionByChat.delete(chatId)
      if (this.approvalChatBySession.get(previous) === chatId) {
        this.approvalChatBySession.delete(previous)
        this.removePersistentApproval(previous)
      }
    }
    if (sessionId === undefined) return
    const previousChat = this.approvalChatBySession.get(sessionId)
    if (previousChat !== undefined && previousChat !== chatId) {
      this.boundSessionByChat.delete(previousChat)
    }
    this.boundSessionByChat.set(chatId, sessionId)
    this.approvalChatBySession.set(sessionId, chatId)
    const raw = this.agents.get(sessionId)
    if (raw !== undefined) this.ensurePersistentApproval(raw)
  }

  /** Remove all plugin-owned agent approval listeners and root event hooks. */
  dispose(): void {
    for (const sessionId of [...this.persistentApprovalDisposers.keys()]) {
      this.removePersistentApproval(sessionId)
    }
    for (const dispose of this.rootEventDisposers.splice(0)) {
      try { dispose() } catch { /* teardown is best effort */ }
    }
    this.approvalChatBySession.clear()
    this.boundSessionByChat.clear()
  }

  private ensurePersistentApproval(raw: DshAgentLike): void {
    if (this.approvalHandler === undefined || raw.ctx === undefined) return
    if (this.persistentApprovalDisposers.has(raw.id)) {
      if (this.persistentApprovalRaw.get(raw.id) === raw) return
      this.removePersistentApproval(raw.id)
    }
    const handler = this.approvalHandler
    const disposer = raw.ctx.on('approval/request', async (request: unknown, next: unknown) => {
      const req = recordOf(request)
      if (req === undefined) return await callNextApproval(next)
      const chatId = this.approvalChatBySession.get(raw.id)
      if (chatId === undefined) return await callNextApproval(next)
      const toolName = typeof req.toolName === 'string' ? req.toolName : 'tool'
      const callId = typeof req.callId === 'string' ? req.callId : undefined
      const callArguments = callId === undefined
        ? undefined
        : findToolArguments(raw.session.snapshotEvents(), callId)
      const argumentsSummary = callArguments === undefined
        ? undefined
        : summaryForTool(toolName, callArguments)
      const reason = typeof req.reason === 'string' ? req.reason : undefined
      const signal = req.signal instanceof AbortSignal ? req.signal : undefined
      return await handler({
        chatId,
        toolName,
        ...(callId === undefined ? {} : { callId }),
        ...(reason === undefined ? {} : { reason }),
        ...(argumentsSummary === undefined ? {} : { argumentsSummary }),
        ...(signal === undefined ? {} : { signal }),
        ...(this.approvalMode === 'race' && typeof next === 'function'
          ? { competingDecision: () => callNextApproval(next) }
          : {}),
      })
    })
    if (typeof disposer === 'function') {
      this.persistentApprovalDisposers.set(raw.id, disposer as () => void)
      this.persistentApprovalRaw.set(raw.id, raw)
    }
  }

  private removePersistentApproval(sessionId: string): void {
    const dispose = this.persistentApprovalDisposers.get(sessionId)
    if (dispose === undefined) return
    this.persistentApprovalDisposers.delete(sessionId)
    this.persistentApprovalRaw.delete(sessionId)
    try { dispose() } catch { /* listener may already be gone with its agent context */ }
  }

  async createAgent(cwd: string, workspaceId?: string): Promise<RoutedAgent> {
    this.refreshOptionalServices()
    if (this.sessionController !== undefined) {
      let resolvedWorkspaceId: string | undefined = workspaceId
      if (this.workspaceRegistry !== undefined) {
        resolvedWorkspaceId = undefined
        try {
          let workspace = workspaceId === undefined
            ? undefined
            : this.workspaceRegistry.list().find(item => item.id === workspaceId)
          if (workspace === undefined
            || normalizedPath(workspaceDirectory(this.workspaceRegistry, workspace)) !== normalizedPath(cwd)) {
            workspace = await this.workspaceRegistry.create(cwd, basename(cwd))
          }
          resolvedWorkspaceId = workspace?.id
        } catch {
          // Registry unavailability must not block the plain cwd creation fallback.
        }
      }
      const created = await this.sessionController.create(
        resolvedWorkspaceId === undefined ? { cwd } : { workspaceId: resolvedWorkspaceId },
      )
      const resolved = await this.sessionController.resolveAgent(created.sessionId)
      if ('error' in resolved) throw errorOf(resolved.error)
      return this.asRoutedAgent(resolved.agent)
    }
    const handle = await this.agents.create({
      sessionId: this.generateSessionId(),
      meta: { cwd },
    })
    return this.asRoutedAgent(handle.agent)
  }

  async listWorkspaces(): Promise<WorkspaceSummary[]> {
    this.refreshOptionalServices()
    if (this.workspaceRegistry === undefined) return []
    try {
      const summaries: WorkspaceSummary[] = []
      for (const workspace of this.workspaceRegistry.list()) {
        const path = workspaceDirectory(this.workspaceRegistry, workspace)
        if (path === undefined) continue
        summaries.push({
          id: workspace.id,
          title: workspace.title || basename(path),
          path,
          ...(workspace.sessionIds === undefined ? {} : { sessionIds: [...workspace.sessionIds] }),
        })
      }
      return summaries
    } catch {
      return []
    }
  }

  async listSkills(options: { sessionId?: string; cwd?: string } = {}): Promise<AgentSkillSummary[]> {
    const signal = new AbortController().signal
    const sessionId = options.sessionId
    if (sessionId !== undefined) {
      const catalog = this.serviceLookup?.('sessionSkillCatalog') as {
        list?: (request: { sessionId: string }, signal: AbortSignal) => Promise<{ skills?: unknown[] } | undefined>
      } | undefined
      if (typeof catalog?.list === 'function') {
        try {
          const result = await catalog.list({ sessionId }, signal)
          if (Array.isArray(result?.skills)) {
            return result.skills
              .map(item => toAgentSkill(item, false))
              .filter((item): item is AgentSkillSummary => item !== undefined)
          }
        } catch {
          // Fall back to the registry-scoped listing below.
        }
      }
    }
    const registry = this.serviceLookup?.('skills') as {
      list?: (options: { cwd?: string; signal?: AbortSignal }) => Promise<unknown>
    } | undefined
    if (typeof registry?.list === 'function') {
      try {
        const list = await registry.list({
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          signal,
        })
        if (Array.isArray(list)) {
          return list
            .map(item => toAgentSkill(item, true))
            .filter((item): item is AgentSkillSummary => item !== undefined)
        }
      } catch {
        // No registry available to serve the current session.
      }
    }
    return []
  }

  isAgentTeamEnabled(agent: RoutedAgent): boolean | undefined {
    try {
      const raw = this.rawOf(agent)
      const service = this.serviceLookup?.('agentTeams') as {
        isEnabled?: (agent: unknown) => boolean
      } | undefined
      if (typeof service?.isEnabled !== 'function') return undefined
      return service.isEnabled(raw) === true
    } catch {
      return undefined
    }
  }

  async setAgentTeamEnabled(agent: RoutedAgent, enabled: boolean): Promise<boolean> {
    const raw = this.rawOf(agent)
    const service = this.serviceLookup?.('agentTeams') as {
      setEnabled?: (agent: unknown, enabled: boolean, signal?: AbortSignal) => Promise<void>
    } | undefined
    if (typeof service?.setEnabled !== 'function') {
      throw new Error('当前 DSH 未加载智能体团队服务（ctx.agentTeams 不可用）')
    }
    await service.setEnabled(raw, enabled)
    return this.isAgentTeamEnabled(agent) ?? enabled
  }

  async ensureWorkspace(cwd: string, title?: string): Promise<WorkspaceSummary | undefined> {
    this.refreshOptionalServices()
    if (this.workspaceRegistry === undefined) return undefined
    try {
      const workspace = await this.workspaceRegistry.create(cwd, title ?? basename(cwd))
      const path = workspaceDirectory(this.workspaceRegistry, workspace) ?? cwd
      return {
        id: workspace.id,
        title: workspace.title || basename(path),
        path,
        ...(workspace.sessionIds === undefined ? {} : { sessionIds: [...workspace.sessionIds] }),
      }
    } catch {
      return undefined
    }
  }

  async attachSessionToWorkspace(sessionId: string, cwd: string): Promise<string | undefined> {
    this.refreshOptionalServices()
    if (this.workspaceRegistry === undefined) return undefined
    try {
      const workspace = await this.findWorkspaceByPath(cwd)
      if (workspace === undefined) return undefined
      if (workspace.sessionIds !== undefined && !workspace.sessionIds.includes(sessionId)) {
        await workspace.attachSession?.(sessionId)
      }
      return workspace.id
    } catch {
      return undefined
    }
  }

  /** Find the workspace whose main directory is `cwd` (DSH 0.4 canonical lookup, else ordered scan). */
  private async findWorkspaceByPath(cwd: string): Promise<DshWorkspaceLike | undefined> {
    const registry = this.workspaceRegistry
    if (registry === undefined) return undefined
    if (typeof registry.resolveByPath === 'function') {
      try {
        const resolved = await registry.resolveByPath(cwd)
        if (resolved !== undefined) return resolved
      } catch {
        // Fall through to the ordered scan (missing directories, or DSH 0.3 without resolveByPath).
      }
    }
    const target = normalizedPath(cwd)
    if (target === undefined) return undefined
    return registry.list().find(item => normalizedPath(workspaceDirectory(registry, item)) === target)
  }

  async resumeAgent(sessionId: string): Promise<RoutedAgent> {
    this.refreshOptionalServices()
    const live = this.agents.get(sessionId)
    if (live !== undefined) return this.asRoutedAgent(live)
    if (this.sessionController !== undefined) {
      const resolved = await this.sessionController.resolveAgent(sessionId)
      if ('error' in resolved) throw errorOf(resolved.error)
      return this.asRoutedAgent(resolved.agent)
    }
    const handle = await this.agents.resume({ resumeSessionId: sessionId })
    return this.asRoutedAgent(handle.agent)
  }

  getLiveAgent(sessionId: string): RoutedAgent | undefined {
    const raw = this.agents.get(sessionId)
    return raw === undefined ? undefined : this.asRoutedAgent(raw)
  }

  /**
   * Follow the turn that is already running on a live agent (for example a
   * Desktop-started main-session task) without submitting any new prompt.
   * Returns undefined when the agent is idle, has no visible active turn, or
   * exposes no live event context.
   */
  observeRunning(agent: RoutedAgent, observer?: PromptObserver): RunningWatch | undefined {
    const raw = this.rawOf(agent)
    if (raw.status !== 'running' || raw.ctx === undefined) return undefined
    const initialEvents = raw.session.snapshotEvents()
    const active = activeTurnFromEvents(initialEvents)
    if (active === undefined) return undefined
    const { turn, startSeq } = active

    const tools = new Map<string, ToolCallView>()
    syncProgressTools(initialEvents, startSeq - 1, turn, tools)
    const progress: PromptProgress = { answer: '', reasoning: '', tools: [...tools.values()] }
    const todos = latestTodoList(initialEvents, -1)
    if (todos !== undefined) progress.todos = todos
    seedProgressFromTurn(initialEvents, turn, progress)

    let settled = false
    let streamTurn: number | undefined
    const disposers: Array<() => void> = []
    let resolveDone!: (outcome: PromptOutcome) => void
    const done = new Promise<PromptOutcome>((resolve) => { resolveDone = resolve })
    const disposeListeners = (): void => {
      for (const dispose of disposers.splice(0)) {
        try { dispose() } catch { /* listener disposal must not mask the turn end */ }
      }
    }
    const finish = (): void => {
      if (settled) return
      settled = true
      disposeListeners()
      resolveDone(turnOutcomeForTurn(raw.session.snapshotEvents(), turn))
    }
    const stop = (): void => {
      if (settled) return
      settled = true
      disposeListeners()
      resolveDone({ kind: 'cancelled', reason: 'watch-stopped' })
    }
    const emit = (): void => {
      if (settled) return
      observer?.onUpdate?.({
        answer: progress.answer,
        reasoning: progress.reasoning,
        tools: [...tools.values()],
        ...(progress.todos === undefined ? {} : { todos: progress.todos }),
      })
    }

    const eventDisposer = raw.ctx.on('session/event', (sessionArg: unknown, eventArg: unknown) => {
      if (settled) return
      const appended = recordOf(eventArg) ?? recordOf(sessionArg)
      if (appended === undefined) return
      const event = appended as unknown as DshSessionEventLike
      if (typeof event.seq !== 'number' || typeof event.type !== 'string') return
      const eventTurn = turnNumberOf(event)
      if (event.type === 'turn/end' && eventTurn === turn) {
        finish()
        return
      }
      const isPtcDispatch = event.type === 'tool/ptc-dispatch-start' || event.type === 'tool/ptc-dispatch'
      if (eventTurn !== turn && !isPtcDispatch) return
      if (event.type === 'tool/call' || event.type === 'tool/result' || isPtcDispatch) {
        syncProgressTools([event], -1, turn, tools)
        progress.tools = [...tools.values()]
        emit()
      } else if (event.type === 'todo/write') {
        const updated = latestTodoList([event], -1)
        if (updated !== undefined) progress.todos = updated
        emit()
      }
    })
    if (typeof eventDisposer === 'function') disposers.push(eventDisposer as () => void)

    const streamDisposer = raw.ctx.on('agent/assistant-stream', (payload: unknown) => {
      if (settled) return
      const frame = recordOf(recordOf(payload)?.frame)
      if (frame === undefined) return
      if (frame.type === 'start') {
        streamTurn = typeof frame.turn === 'number' ? frame.turn : undefined
        return
      }
      if (frame.type === 'end') {
        if (streamTurn === turn) streamTurn = undefined
        return
      }
      if (frame.type !== 'chunk') return
      const frameTurn = typeof frame.turn === 'number' ? frame.turn : streamTurn
      if (frameTurn !== turn) return
      const chunk = recordOf(frame.chunk)
      if (chunk === undefined) return
      if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
        progress.answer += chunk.text
      } else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
        progress.reasoning += chunk.text
      } else if (chunk.type === 'tool-call-delta' && typeof chunk.id === 'string') {
        const previous = tools.get(chunk.id)
        const rawArguments = `${previous?.summary ?? ''}${typeof chunk.argumentsDelta === 'string' ? chunk.argumentsDelta : ''}`
        const summary = summaryFromArguments(rawArguments)
        tools.set(chunk.id, {
          id: chunk.id,
          name: typeof chunk.name === 'string' && chunk.name.length > 0 ? chunk.name : previous?.name ?? 'tool',
          status: 'running',
          ...(summary === undefined ? {} : { summary }),
        })
      }
      const current = raw.session.snapshotEvents()
      syncProgressTools(current, startSeq - 1, turn, tools)
      progress.tools = [...tools.values()]
      const updatedTodos = latestTodoList(current, -1)
      if (updatedTodos !== undefined) progress.todos = updatedTodos
      emit()
    })
    if (typeof streamDisposer === 'function') disposers.push(streamDisposer as () => void)

    return {
      initial: {
        answer: progress.answer,
        reasoning: progress.reasoning,
        tools: [...progress.tools],
        ...(progress.todos === undefined ? {} : { todos: progress.todos }),
      },
      ...(active.startedAt === undefined ? {} : { startedAt: active.startedAt }),
      done,
      stop,
    }
  }

  async prompt(
    agent: RoutedAgent,
    text: string,
    context: PromptContext,
    observer?: PromptObserver,
  ): Promise<PromptOutcome> {
    const raw = this.rawOf(agent)
    const events = raw.session.snapshotEvents()
    const baselineSeq = events.length === 0 ? -1 : events[events.length - 1]!.seq
    const message = createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'feishu-bridge', chatId: context.chatId, messageId: context.messageId },
    })
    let woken = false
    let wake!: () => void
    const wakePromise = new Promise<void>((resolveWake) => {
      wake = () => {
        woken = true
        resolveWake()
      }
    })
    const active: ActivePrompt = {
      messageId: message.id,
      baselineSeq,
      wake,
    }
    this.activePrompts.set(agent, active)
    const tools = new Map<string, ToolCallView>()
    const progress: PromptProgress = { answer: '', reasoning: '', tools: [] }
    const disposers: Array<() => void> = []
    if (observer !== undefined && raw.ctx !== undefined) {
      // `start` frames carry the turn; `chunk` frames carry only attemptId /
      // revision (DSH 0.3.0-rc.2). Remember the turn from the latest start.
      let streamTurn: number | undefined
      const disposer = raw.ctx.on('agent/assistant-stream', (payload: unknown) => {
        const frame = recordOf(recordOf(payload)?.frame)
        if (frame?.type === 'start') {
          streamTurn = typeof frame.turn === 'number' ? frame.turn : undefined
          return
        }
        if (frame?.type === 'end') {
          streamTurn = undefined
          return
        }
        if (frame?.type !== 'chunk') return
        const chunk = recordOf(frame.chunk)
        if (chunk === undefined) return
        const current = raw.session.snapshotEvents()
        const activeTurn = activeTurnForMessage(current, baselineSeq, message.id)
        // Chunks don't have a `turn` field; use the one from the matching start
        // frame (fall back to the active turn when a start was missed).
        const frameTurn = typeof frame.turn === 'number' ? frame.turn : streamTurn ?? activeTurn?.turn
        if (activeTurn === undefined || activeTurn.ended || frameTurn !== activeTurn.turn) return
        if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
          progress.answer += chunk.text
        } else if (chunk.type === 'reasoning-delta' && typeof chunk.text === 'string') {
          progress.reasoning += chunk.text
        } else if (chunk.type === 'tool-call-delta' && typeof chunk.id === 'string') {
          const previous = tools.get(chunk.id)
          const rawArguments = `${previous?.summary ?? ''}${typeof chunk.argumentsDelta === 'string' ? chunk.argumentsDelta : ''}`
          const summary = summaryFromArguments(rawArguments)
          tools.set(chunk.id, {
            id: chunk.id,
            name: typeof chunk.name === 'string' && chunk.name.length > 0 ? chunk.name : previous?.name ?? 'tool',
            status: 'running',
            ...(summary === undefined ? {} : { summary }),
          })
        }
        syncProgressTools(current, baselineSeq, activeTurn.turn, tools)
        progress.tools = [...tools.values()]
        const todos = latestTodoList(current, baselineSeq)
        if (todos !== undefined) progress.todos = todos
        observer.onUpdate?.({
          answer: progress.answer,
          reasoning: progress.reasoning,
          tools: [...tools.values()],
          ...(progress.todos === undefined ? {} : { todos: progress.todos }),
        })
      })
      if (typeof disposer === 'function') disposers.push(disposer as () => void)
      // PTC runs nested tools inside one `run_code` call while the assistant
      // stream is idle. Track tool session events directly so the card (and
      // mutation-task sync / auto-send decisions) update without waiting for
      // the next stream chunk after the program finishes.
      const sessionDisposer = raw.ctx.on('session/event', (sessionArg: unknown, eventArg: unknown) => {
        const appended = recordOf(eventArg) ?? recordOf(sessionArg)
        if (appended === undefined) return
        const event = appended as unknown as DshSessionEventLike
        if (typeof event.seq !== 'number' || typeof event.type !== 'string') return
        if (event.seq <= baselineSeq) return
        if (event.type !== 'tool/call' && event.type !== 'tool/result'
          && event.type !== 'tool/ptc-dispatch-start' && event.type !== 'tool/ptc-dispatch') return
        const current = raw.session.snapshotEvents()
        const activeTurn = activeTurnForMessage(current, baselineSeq, message.id)
        if (activeTurn === undefined || activeTurn.ended) return
        syncProgressTools([event], baselineSeq, activeTurn.turn, tools)
        progress.tools = [...tools.values()]
        observer.onUpdate?.({
          answer: progress.answer,
          reasoning: progress.reasoning,
          tools: [...tools.values()],
          ...(progress.todos === undefined ? {} : { todos: progress.todos }),
        })
      })
      if (typeof sessionDisposer === 'function') disposers.push(sessionDisposer as () => void)
    }
    if (this.approvalHandler !== undefined && raw.ctx !== undefined
      && !this.persistentApprovalDisposers.has(raw.id)) {
      const approvalHandler = this.approvalHandler
      const disposer = raw.ctx.on('approval/request', async (request: unknown, next: unknown) => {
        const req = recordOf(request)
        if (req === undefined) return await callNextApproval(next)
        const toolName = typeof req.toolName === 'string' ? req.toolName : 'tool'
        const callId = typeof req.callId === 'string' ? req.callId : undefined
        const callArguments = callId === undefined
          ? undefined
          : findToolArguments(raw.session.snapshotEvents(), callId)
        const argumentsSummary = callArguments === undefined
          ? undefined
          : summaryForTool(toolName, callArguments)
        const reason = typeof req.reason === 'string' ? req.reason : undefined
        const signal = req.signal instanceof AbortSignal ? req.signal : undefined
        return await approvalHandler({
          chatId: context.chatId,
          messageId: context.messageId,
          toolName,
          ...(callId === undefined ? {} : { callId }),
          ...(reason === undefined ? {} : { reason }),
          ...(argumentsSummary === undefined ? {} : { argumentsSummary }),
          ...(signal === undefined ? {} : { signal }),
          ...(this.approvalMode === 'race' && typeof next === 'function'
            ? { competingDecision: () => callNextApproval(next) }
            : {}),
        })
      })
      if (typeof disposer === 'function') disposers.push(disposer as () => void)
    }
    try {
      raw.followup(message)
      await Promise.race([raw.whenIdle(), wakePromise])
      if (woken) return { kind: 'cancelled', reason: 'stopped' }
      return promptOutcomeForMessage(raw.session.snapshotEvents(), baselineSeq, message.id)
    } finally {
      for (const dispose of disposers) {
        try { dispose() } catch { /* listener disposal must not mask the turn result */ }
      }
      if (this.activePrompts.get(agent) === active) this.activePrompts.delete(agent)
    }
  }

  async steer(agent: RoutedAgent, text: string, context: PromptContext): Promise<void> {
    this.rawOf(agent).steer(createUserMessage({
      content: [{ type: 'text', text }],
      source: { kind: 'feishu-bridge', chatId: context.chatId, messageId: context.messageId },
    }))
  }

  async cancel(agent: RoutedAgent): Promise<void> {
    const raw = this.rawOf(agent)
    const active = this.activePrompts.get(agent)
    if (active !== undefined && raw.inbox !== undefined) {
      // If our follow-up is still queued behind a Desktop turn, remove only
      // our own inbox entry and let the bridge wait settle immediately.
      if (raw.inbox.remove(active.messageId)) {
        active.wake()
        return
      }
      // If our own turn has already finished, never cancel a later Desktop turn.
      if (messageTurnStatus(raw.session.snapshotEvents(), active.baselineSeq, active.messageId) === 'ended') {
        active.wake()
        return
      }
    }
    raw.cancel({ kind: 'user' }, { keepInbox: true })
  }

  async selectModel(agent: RoutedAgent, provider: string, model: string): Promise<void> {
    const raw = this.rawOf(agent)
    if (this.validateModel !== undefined) await this.validateModel({ provider, model })
    raw.model.select({ provider, model })
  }

  /** Routable models from DSH's modelController catalogue (provider-grouped). */
  async listModels(): Promise<ModelOffer[]> {
    const controller = this.serviceLookup?.('modelController') as {
      catalog?: () => Promise<unknown>
    } | undefined
    if (typeof controller?.catalog !== 'function') return []
    try {
      const catalog = await controller.catalog()
      const record = catalog !== null && typeof catalog === 'object' ? catalog as Record<string, unknown> : {}
      const groups = Array.isArray(record.groups) ? record.groups : []
      const offers: ModelOffer[] = []
      const seen = new Set<string>()
      for (const group of groups) {
        if (group === null || typeof group !== 'object') continue
        const groupRecord = group as Record<string, unknown>
        const provider = typeof groupRecord.id === 'string' ? groupRecord.id : undefined
        if (provider === undefined) continue
        const providerName = typeof groupRecord.name === 'string' ? groupRecord.name : undefined
        const models = Array.isArray(groupRecord.models) ? groupRecord.models : []
        for (const model of models) {
          if (model === null || typeof model !== 'object') continue
          const modelRecord = model as Record<string, unknown>
          const id = typeof modelRecord.id === 'string' ? modelRecord.id : undefined
          if (id === undefined) continue
          const key = `${provider}\u0000${id}`
          if (seen.has(key)) continue
          seen.add(key)
          offers.push({
            provider,
            ...(providerName === undefined ? {} : { providerName }),
            model: id,
            ...(typeof modelRecord.name === 'string' && modelRecord.name.length > 0 ? { name: modelRecord.name } : {}),
          })
        }
      }
      return offers
    } catch {
      return []
    }
  }

  async listSessions(): Promise<SessionSummary[]> {
    this.refreshOptionalServices()
    const signal = new AbortController().signal
    const liveRunning = new Set(
      this.agents.list().filter(raw => raw.status === 'running').map(raw => raw.id),
    )
    const workspaces = this.workspaceRegistry?.list() ?? []
    let archivedIds = new Set<string>()
    try {
      archivedIds = new Set(this.workspaceRegistry?.archivedSessionIds ?? [])
    } catch {
      // An unavailable archive view must not break session listing.
    }
    const workspaceBySession = new Map<string, string>()
    const workspaceByPath = new Map<string, string>()
    for (const workspace of workspaces) {
      for (const sessionId of workspace.sessionIds ?? []) workspaceBySession.set(sessionId, workspace.id)
      const path = normalizedPath(workspaceDirectory(this.workspaceRegistry, workspace))
      if (path !== undefined) workspaceByPath.set(path, workspace.id)
    }
    const workspaceOf = (sessionId: string, cwd: string | undefined): string | undefined => {
      const direct = workspaceBySession.get(sessionId)
      if (direct !== undefined) return direct
      const path = normalizedPath(cwd)
      return path === undefined ? undefined : workspaceByPath.get(path)
    }

    const controllerItems = new Map<string, DshSessionSummaryLike>()
    if (this.sessionController !== undefined) {
      try {
        const result = await this.sessionController.list({}, signal)
        for (const item of result.items) {
          if (item.origin === 'subagent' || item.origin === 'side') continue
          controllerItems.set(item.sessionId, item)
        }
      } catch {
        // A session-query corpus can still provide the list if the controller read fails.
      }
    }

    const titleObservations = new Map<string, { title: string; updatedAt?: number }>()
    let queryRecords: { readonly header: { readonly id: string; readonly cwd?: string; readonly createdAt?: number; readonly origin?: string } }[] = []
    if (this.sessionQuery !== undefined) {
      try {
        const records = await this.sessionQuery.listSessions(signal)
        queryRecords = records
          .filter(record => record.header.origin !== 'subagent' && record.header.origin !== 'side')
          .map(record => ({ header: record.header }))
        const ids = queryRecords.map(record => record.header.id)
        if (ids.length > 0 && this.sessionQuery.readTitleSnapshots !== undefined) {
          try {
            const results = await this.sessionQuery.readTitleSnapshots(ids, signal)
            for (const raw of results) {
              const record = recordOf(raw)
              if (record === undefined) continue
              const id = record.sessionId
              if (typeof id !== 'string') continue
              const status = record.status
              if (status === 'rejected') continue
              const title = extractTitleObservation(record.value)
                ?? extractTitleObservation(record.result)
                ?? extractTitleObservation(record.title)
                ?? extractTitleObservation(record)
              if (title !== undefined) titleObservations.set(id, title)
            }
          } catch {
            // Titles are presentation metadata; session listing must not fail because of them.
          }
        }
      } catch {
        queryRecords = []
      }
    }

    if (queryRecords.length > 0) {
      return queryRecords.map((record) => {
        const id = record.header.id
        const controllerItem = controllerItems.get(id)
        const titleObservation = titleObservations.get(id)
        const title = titleObservation?.title ?? controllerItem?.title
        const cwd = controllerItem?.cwd ?? record.header.cwd
        const workspaceId = controllerItem?.workspaceId ?? workspaceOf(id, cwd)
        return {
          sessionId: id,
          ...(cwd === undefined ? {} : { cwd }),
          updatedAt: controllerItem?.updatedAt
            ?? titleObservation?.updatedAt
            ?? record.header.createdAt
            ?? 0,
          running: controllerItem?.running ?? liveRunning.has(id),
          ...(title === undefined ? {} : { title }),
          ...(workspaceId === undefined ? {} : { workspaceId }),
          ...(controllerItem?.blank === undefined ? {} : { blank: controllerItem.blank }),
          ...(archivedIds.has(id) ? { archived: true } : {}),
        }
      })
    }

    if (this.sessionController !== undefined && controllerItems.size > 0) {
      return [...controllerItems.values()].map((item) => {
        const workspaceId = item.workspaceId ?? workspaceOf(item.sessionId, item.cwd)
        return {
          sessionId: item.sessionId,
          ...(item.cwd === undefined ? {} : { cwd: item.cwd }),
          updatedAt: item.updatedAt,
          running: item.running,
          ...(item.title === undefined ? {} : { title: item.title }),
          ...(workspaceId === undefined ? {} : { workspaceId }),
          ...(archivedIds.has(item.sessionId) ? { archived: true } : {}),
        }
      })
    }
    return this.agents.list().map(raw => ({
      sessionId: raw.id,
      ...(raw.session.header.cwd === undefined ? {} : { cwd: raw.session.header.cwd }),
      updatedAt: raw.session.header.createdAt ?? 0,
      running: raw.status === 'running',
    }))
  }

  private rawOf(agent: RoutedAgent): DshAgentLike {
    const raw = this.raws.get(agent)
    if (raw === undefined) throw new Error(`feishu-bridge: unknown Agent view ${agent.id}`)
    return raw
  }
}
