import { rm, writeFile } from 'node:fs/promises'
import type {
  BindingRecord,
  ConnectionState,
  IncomingAttachment,
  IncomingMessage,
  LoggerLike,
  PromptOutcome,
  SessionSummary,
  AgentSkillSummary,
  TaskStatus,
  WorkspaceSummary,
} from '../types.js'
import type { BindingStore } from '../store/binding-store.js'
import {
  MAX_CARD_ANSWER_CHARS,
  buildHelpCard,
  buildModelListCard,
  sanitizeCardMarkdown,
  buildProjectListCard,
  buildSessionListCard,
  buildSkillListCard,
  buildTaskNotificationCard,
  type TaskCardState,
  type TaskTodoView,
  type ToolCallView,
} from '../renderer/card-builder.js'
import {
  buildAttachmentPrompt,
  prepareAttachmentDestination,
  sanitizeFileName,
  writeLongOutputFile,
  type SavedAttachment,
} from '../renderer/media.js'
import { StreamUpdater } from '../renderer/stream-updater.js'
import type { TaskManager } from '../tasks/task-manager.js'
import { parseCommand, type ParsedCommand } from './commands.js'
import { WorkspacePolicy } from './workspace-policy.js'
import type { ConsoleSnapshot } from '../console/console-manager.js'
import type { PairingService } from '../gateway/pairing.js'
import type { FeishuTaskSync } from '../tasks/feishu-task-sync.js'
import { extractFeishuTaskGuid } from '../tasks/feishu-task-link.js'
import type { PendingQuestionPort } from '../questions/question-broker.js'
import { collectDeliverableFiles, extractReferencedArtifactPaths } from '../renderer/produced-files.js'
import {
  formatDiagnosticReport,
  type DiagnosticReport,
  type DiagnosticsPort,
  type DiagnosticTaskSummary,
} from '../diagnostics.js'

const silentLogger: LoggerLike = { info() {}, warn() {}, error() {} }

export interface RoutedModelSelection {
  provider: string
  model: string
}

/** One routable model advertised by DSH's model catalogue. */
export interface ModelOffer {
  provider: string
  providerName?: string
  model: string
  name?: string
}

/** Minimal Agent surface the router needs; the DSH adapter supplies the real Agent. */
export interface RoutedAgent {
  readonly id: string
  readonly status: 'idle' | 'running'
  readonly cwd?: string
  readonly model: {
    current(): RoutedModelSelection | undefined
  }
}

export interface PromptContext {
  chatId: string
  messageId: string
}

export interface PromptProgress {
  answer: string
  reasoning: string
  tools: ToolCallView[]
  todos?: readonly TaskTodoView[]
}

export interface PromptObserver {
  onUpdate?(snapshot: PromptProgress): void
}

/** Live view of a turn that is already running in DSH (e.g. started in Desktop). */
export interface RunningWatch {
  /** Latest accumulated view at attach time, for the first card render. */
  readonly initial: PromptProgress
  /** Wall-clock time the observed turn started, when DSH recorded it. */
  readonly startedAt?: number
  /** Resolves when the observed turn ends, or with cancelled after stop(). */
  readonly done: Promise<PromptOutcome>
  /** Stop observing without cancelling the underlying turn. */
  stop(): void
}

export interface AgentRuntime {
  createAgent(cwd: string, workspaceId?: string): Promise<RoutedAgent>
  resumeAgent(sessionId: string): Promise<RoutedAgent>
  getLiveAgent(sessionId: string): RoutedAgent | undefined
  prompt(
    agent: RoutedAgent,
    text: string,
    context: PromptContext,
    observer?: PromptObserver,
  ): Promise<PromptOutcome>
  observeRunning?(agent: RoutedAgent, observer?: PromptObserver): RunningWatch | undefined
  steer(agent: RoutedAgent, text: string, context: PromptContext): Promise<void>
  cancel(agent: RoutedAgent): Promise<void>
  selectModel(agent: RoutedAgent, provider: string, model: string): Promise<void>
  /** Routable models for the `/model` picker; absent when the host has no catalogue. */
  listModels?(): Promise<ModelOffer[]>
  listSessions(): Promise<SessionSummary[]>
  listWorkspaces?(): Promise<WorkspaceSummary[]>
  ensureWorkspace?(cwd: string, title?: string): Promise<WorkspaceSummary | undefined>
  attachSessionToWorkspace?(sessionId: string, cwd: string): Promise<string | undefined>
  setApprovalBinding?(chatId: string, sessionId?: string): void
  listSkills?(options: { sessionId?: string; cwd?: string }): Promise<AgentSkillSummary[]>
  isAgentTeamEnabled?(agent: RoutedAgent): boolean | undefined
  setAgentTeamEnabled?(agent: RoutedAgent, enabled: boolean): Promise<boolean>
}

export interface MessagingPort {
  connectionState(): ConnectionState
  replyText(messageId: string, text: string): Promise<void>
  reactOnIt(messageId: string): Promise<void>
  replyCard?(messageId: string, card: Record<string, unknown>): Promise<string>
  patchCard?(messageId: string, card: Record<string, unknown>): Promise<void>
  sendTextToChat?(chatId: string, text: string): Promise<void>
  sendCardToChat?(chatId: string, card: Record<string, unknown>): Promise<unknown>
  sendFile?(messageId: string, content: Buffer, fileName: string): Promise<void>
  sendImage?(messageId: string, content: Buffer, fileName: string): Promise<void>
  downloadMedia?(messageId: string, attachment: IncomingAttachment, destination: string): Promise<void>
}

export interface SessionRouterOptions {
  runtime: AgentRuntime
  messaging: MessagingPort
  store: BindingStore
  workspacePolicy: WorkspacePolicy
  defaultCwd: string
  logger?: LoggerLike
  now?: () => number
  streaming?: boolean
  streamThrottleMs?: number
  taskManager?: TaskManager
  notifyThresholdMs?: number
  console?: { requestUpdate(chatId: string): void }
  pairing?: PairingService
  feishuTasks?: FeishuTaskSync
  questions?: PendingQuestionPort
  /** One-time onboarding marker per chat (e.g. backed by the deliveries store). */
  welcomeStore?: WelcomeStore
  /** Auto-send shareable files the Agent produced during a Feishu-driven turn (default true). */
  autoSendFiles?: boolean
  /** Environment facts and report writer for the `/diag` command. */
  diagnostics?: DiagnosticsPort
}

export interface WelcomeStore {
  has(chatId: string): boolean
  mark(chatId: string): Promise<void> | void
}

interface ActiveTask {
  agent?: RoutedAgent
  sessionId?: string
  taskId?: string
  taskCreatedAt?: number
  taskFinalized?: boolean
  messageId: string
  cancelled: boolean
}

interface ChatState {
  tail: Promise<void>
  /** Queued plus currently executing ordinary messages. */
  pending: number
  active?: ActiveTask
  /** Bumped by `/stop all` so already-queued ordinary messages are skipped. */
  epoch: number
}

interface RunningWatchHandle {
  sessionId: string
  agent: RoutedAgent
  stopped: boolean
  stop(note?: string): void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function samePath(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return false
  const left = a.replace(/\\/g, '/').replace(/\/+$/, '')
  const right = b.replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

const HELP_TEXT = [
  'dsh-feishu-link 可用指令：',
  '/projects（/ws）— 查看 DSH 项目；点卡片按钮切换项目或查看项目会话',
  '/new [目录] — 新建空白会话（可选工作目录）',
  '/stop [all] — 停止当前任务；加 all 同时清空尚未开始的排队消息',
  '/steer <内容> — 向运行中的任务追加引导',
  '/status — 查看连接、当前会话、目录、模型与运行状态',
  '/diag — 生成诊断报告（回复摘要并写入 ~/.dsh/dsh-feishu-link-diag.json）',
  '/sessions [all] — 列出当前项目或全局最近会话（卡片可直接切换）',
  '/tasks — 列出最近任务',
  '/task <taskId> — 查看任务详情',
  '/use <sessionId> — 切换到指定会话',
  '/model [provider/model] — 不带参数显示模型选择卡片；带参数直接切换当前会话模型',
  '/cwd <目录> — 在允许的目录内切换工作目录并新建会话',
  '/skills — 列出当前项目/会话可用的用户技能',
  '/skill <名称> [要求] — 显式加载并使用指定技能',
  '/team [on|off] — 查看或切换当前会话的智能体团队协作模式',
  '支持的飞书事件：im.message.receive_v1（单聊文本、图片、文件、富文本）；card.action.trigger（卡片按钮、审批、提问、技能选择回调）。群聊与机器人消息不处理。',
  '/help — 显示本帮助',
  '示例：直接发文字开始对话；发图片/文件会作为附件交给 DSH；审批卡片点「允许一次」或「拒绝」；/use <sessionId> 可接管桌面端的会话。',
].join('\n')

const BUSY_TEXT = '⚠️ 当前有任务正在运行或排队，请等待完成，或发送 /stop 停止后再操作。'
const MAX_QUEUED_MESSAGES = 20
const SESSION_OWNED_TEXT = '⚠️ 该会话正在被另一个聊天处理，请等当前任务结束后再发送。'
const WELCOME_TEXT = [
  '👋 你好！我是 dsh-feishu-link，已连接到你的本地 DSH。',
  '直接发送消息即可开始对话；发送 /help 查看全部指令与支持的飞书事件。',
  '常用：/projects 切换项目 · /sessions 切换会话 · /new 新建会话 · /skills 查看技能 · /team on 开启智能体团队。',
].join('\n')

type MutatingCommandName = 'new' | 'cwd' | 'use' | 'model' | 'team'

function isMutatingCommand(name: ParsedCommand['name']): name is MutatingCommandName {
  return name === 'new' || name === 'cwd' || name === 'use' || name === 'model' || name === 'team'
}

const TASK_STATUS_LABELS: Record<TaskStatus, string> = {
  queued: '排队中',
  running: '运行中',
  waiting_approval: '等待审批',
  done: '已完成',
  failed: '失败',
  cancelled: '已中断',
}

function durationText(task: { createdAt: number; finishedAt?: number }, now: number): string {
  return `${(Math.max(0, (task.finishedAt ?? now) - task.createdAt) / 1_000).toFixed(1)}s`
}

/**
 * Owns chat → session bindings, per-chat FIFO work, and M1 slash commands.
 * Ordinary text and mutating commands share a chat FIFO. Read-only commands,
 * /stop, and /steer run immediately instead of waiting behind that FIFO.
 */
export class SessionRouter {
  private readonly runtime: AgentRuntime
  private readonly messaging: MessagingPort
  private readonly store: BindingStore
  private readonly workspacePolicy: WorkspacePolicy
  private readonly defaultCwd: string
  private readonly logger: LoggerLike
  private readonly now: () => number
  private readonly streaming: boolean
  private readonly streamThrottleMs: number
  private readonly taskManager: TaskManager | undefined
  private readonly notifyThresholdMs: number
  private readonly console: { requestUpdate(chatId: string): void } | undefined
  private readonly pairing: PairingService | undefined
  private readonly feishuTasks: FeishuTaskSync | undefined
  private readonly questions: PendingQuestionPort | undefined
  private readonly welcomeStore: WelcomeStore | undefined
  private readonly autoSendFiles: boolean
  private readonly diagnostics: DiagnosticsPort | undefined
  private readonly welcomedChats = new Set<string>()
  private readonly waitingApprovalChats = new Set<string>()
  private readonly states = new Map<string, ChatState>()
  private readonly pendingSkillByChat = new Map<string, string>()
  private readonly sessionOwners = new Map<string, string>()
  private readonly runningWatches = new Map<string, RunningWatchHandle>()
  private shuttingDown = false
  private shutdownPromise: Promise<void> | undefined

  constructor(options: SessionRouterOptions) {
    this.runtime = options.runtime
    this.messaging = options.messaging
    this.store = options.store
    this.workspacePolicy = options.workspacePolicy
    this.defaultCwd = options.defaultCwd
    this.logger = options.logger ?? silentLogger
    this.now = options.now ?? Date.now
    this.streaming = options.streaming ?? false
    this.streamThrottleMs = options.streamThrottleMs ?? 400
    this.taskManager = options.taskManager
    this.notifyThresholdMs = options.notifyThresholdMs ?? 30_000
    this.console = options.console
    this.pairing = options.pairing
    this.feishuTasks = options.feishuTasks
    this.questions = options.questions
    this.welcomeStore = options.welcomeStore
    this.autoSendFiles = options.autoSendFiles ?? true
    this.diagnostics = options.diagnostics
  }

  private requestConsoleUpdate(chatId: string): void {
    try {
      this.console?.requestUpdate(chatId)
    } catch (error) {
      this.logger.warn(`feishu-bridge: console update request failed: ${errorMessage(error)}`)
    }
  }

  /** Send a short hello once per chat after the first successful binding. */
  private async sendWelcomeOnce(chatId: string): Promise<void> {
    if (this.messaging.sendTextToChat === undefined) return
    try {
      if (this.welcomeStore?.has(chatId) === true || this.welcomedChats.has(chatId)) return
      await this.messaging.sendTextToChat(chatId, WELCOME_TEXT)
      this.welcomedChats.add(chatId)
      await this.welcomeStore?.mark(chatId)
    } catch (error) {
      this.logger.warn(`feishu-bridge: welcome message failed: ${errorMessage(error)}`)
    }
  }

  /** Stop the passive running-session sync for this chat without cancelling the DSH turn. */
  private stopRunningWatch(chatId: string, note?: string): void {
    const handle = this.runningWatches.get(chatId)
    if (handle === undefined) return
    handle.stop(note)
  }

  private watchRunningSession(chatId: string, sessionId: string): void {
    if (this.shuttingDown || this.runtime.observeRunning === undefined) return
    void this.startRunningWatch(chatId, sessionId).catch((error: unknown) => {
      this.logger.warn(`feishu-bridge: failed to follow running session: ${errorMessage(error)}`)
    })
  }

  /**
   * After a switch: if the newly bound session is already running (typically a
   * Desktop-started turn), follow that turn and stream its progress into a
   * read-only feedback card. The watch is passive and never submits a prompt.
   */
  private async startRunningWatch(chatId: string, sessionId: string): Promise<void> {
    if (this.runtime.observeRunning === undefined) return
    let agent = this.runtime.getLiveAgent(sessionId)
    if (agent === undefined) {
      try {
        agent = await this.runtime.resumeAgent(sessionId)
      } catch {
        return
      }
    }
    if (this.shuttingDown || agent.status !== 'running') return
    if (this.store.get(chatId)?.sessionId !== sessionId) return

    let updater: StreamUpdater | undefined
    let latest: PromptProgress | undefined
    const watch = this.runtime.observeRunning(agent, {
      onUpdate: (snapshot) => {
        latest = snapshot
        updater?.update(snapshot)
      },
    })
    if (watch === undefined) return
    latest = watch.initial

    const handle: RunningWatchHandle = {
      sessionId,
      agent,
      stopped: false,
      stop: (note?: string) => {
        if (handle.stopped) return
        handle.stopped = true
        watch.stop()
        if (this.runningWatches.get(chatId) === handle) this.runningWatches.delete(chatId)
        if (updater !== undefined) {
          void updater.complete({
            status: 'cancelled',
            answer: note ?? '已停止同步该会话的运行进度。',
            notice: '仅停止飞书进度同步，DSH 任务未被中断。',
          }).catch((error: unknown) => {
            this.logger.warn(`feishu-bridge: running watch card close failed: ${errorMessage(error)}`)
          })
        }
      },
    }

    const initial = latest ?? watch.initial
    if (this.streaming && this.messaging.patchCard !== undefined && this.messaging.sendCardToChat !== undefined) {
      const sendCard = this.messaging.sendCardToChat.bind(this.messaging)
      const patchCard = this.messaging.patchCard.bind(this.messaging)
      try {
        updater = new StreamUpdater({
          transport: {
            replyCard: async (_anchor: string, card: Record<string, unknown>) => {
              const id = await sendCard(chatId, card)
              if (typeof id !== 'string' || id.length === 0) {
                throw new Error('sendCardToChat returned no card message id')
              }
              return id
            },
            patchCard,
          },
          throttleMs: this.streamThrottleMs,
          logger: this.logger,
          initialState: {
            chatId,
            sessionId,
            status: 'running',
            startedAt: watch.startedAt ?? this.now(),
            answer: initial.answer,
            reasoning: initial.reasoning,
            tools: [...initial.tools],
            ...(initial.todos === undefined ? {} : { todos: [...initial.todos] }),
            notice: '正在同步此会话在 DSH 中运行中的任务',
          },
        })
        await updater.start('')
        if (latest !== undefined) updater.update(latest)
      } catch (error) {
        this.logger.warn(`feishu-bridge: failed to start running-session card: ${errorMessage(error)}`)
        updater = undefined
      }
    }

    if (this.shuttingDown || this.store.get(chatId)?.sessionId !== sessionId) {
      watch.stop()
      if (updater !== undefined) {
        await updater.complete({ status: 'cancelled', answer: '已停止同步该会话的运行进度。' })
      }
      return
    }

    this.runningWatches.set(chatId, handle)

    const outcome = await watch.done
    if (handle.stopped) return
    handle.stopped = true
    if (this.runningWatches.get(chatId) === handle) this.runningWatches.delete(chatId)

    let status: TaskCardState['status'] = 'completed'
    let answer: string
    switch (outcome.kind) {
      case 'completed':
        status = 'completed'
        answer = outcome.text
        break
      case 'empty':
        status = 'completed'
        answer = 'Agent 完成了本轮，但没有返回文本内容。'
        break
      case 'cancelled':
        status = 'cancelled'
        answer = '⏹ 任务已中断。'
        break
      case 'failed':
        status = 'failed'
        answer = `❌ Agent 执行失败：${outcome.message}`
        break
    }
    try {
      if (updater !== undefined) await updater.complete({ status, answer })
      else if (this.messaging.sendTextToChat !== undefined) {
        await this.messaging.sendTextToChat(chatId, answer)
      }
    } catch (error) {
      this.logger.warn(`feishu-bridge: running-session feedback send failed: ${errorMessage(error)}`)
    }
  }

  /** Called by the approval audit hook when an approval is asked/decided for a chat. */
  setWaitingApproval(chatId: string, waiting: boolean): void {
    if (waiting) this.waitingApprovalChats.add(chatId)
    else this.waitingApprovalChats.delete(chatId)
    this.requestConsoleUpdate(chatId)
  }

  /** Snapshot for the persistent DSH console card (read-only, never creates a session). */
  async getConsoleSnapshot(chatId: string): Promise<ConsoleSnapshot | undefined> {
    const binding = this.store.get(chatId)
    const state = this.states.get(chatId)
    let workspaces: WorkspaceSummary[] = []
    try { workspaces = await this.runtime.listWorkspaces?.() ?? [] } catch { /* optional */ }
    let sessions: SessionSummary[] = []
    try {
      if (binding?.sessionId !== undefined) sessions = await this.runtime.listSessions()
    } catch { /* optional */ }
    const cwd = binding?.cwd ?? await this.comparableDefaultCwd()
    const workspace = binding?.workspaceId === undefined
      ? workspaces.find(item => samePath(item.path, cwd))
      : workspaces.find(item => item.id === binding.workspaceId)
    const session = binding?.sessionId === undefined
      ? undefined
      : sessions.find(item => item.sessionId === binding.sessionId)
    const live = binding?.sessionId === undefined ? undefined : this.runtime.getLiveAgent(binding.sessionId)
    const running = state?.active !== undefined || live?.status === 'running' || session?.running === true
    const waitingApproval = this.waitingApprovalChats.has(chatId)
    const model = live?.model.current()
    const connectionState = this.messaging.connectionState()
    const consoleState: ConsoleSnapshot['state'] = connectionState !== 'connected' && connectionState !== 'starting'
      ? 'disconnected'
      : waitingApproval ? 'waiting_approval' : running ? 'running' : 'idle'
    return {
      chatId,
      ...(binding?.workspaceId === undefined ? {} : { workspaceId: binding.workspaceId }),
      ...(workspace === undefined ? {} : { projectTitle: workspace.title }),
      cwd,
      ...(binding?.sessionId === undefined ? {} : { sessionId: binding.sessionId }),
      ...(session?.title === undefined ? {} : { sessionTitle: session.title }),
      ...(model === undefined ? {} : { modelLabel: `${model.provider}/${model.model}` }),
      state: consoleState,
      connectionState,
      ...(binding?.consoleMessageId === undefined ? {} : { consoleMessageId: binding.consoleMessageId }),
    }
  }

  /**
   * Fast entry point. Ordinary text is queued and returns immediately;
   * commands are executed in arrival order without waiting behind the queue.
   */
  async handleMessage(message: IncomingMessage): Promise<void> {
    if (this.shuttingDown) return
    if (this.questions?.hasPendingText(message.chatId) === true) {
      try {
        if (await this.questions.answerText(message.chatId, message.text)) return
      } catch (error) {
        this.logger.warn(`feishu-bridge: question answer capture failed: ${errorMessage(error)}`)
      }
    }
    const pendingSkill = this.pendingSkillByChat.get(message.chatId)
    if (pendingSkill !== undefined) {
      const trimmedInput = message.text.trim()
      if (/^\/cancel(?:\s|$)/i.test(trimmedInput)) {
        this.pendingSkillByChat.delete(message.chatId)
        await this.reply(message.messageId, '已取消技能选择。')
        return
      }
      const pendingParsed = parseCommand(message.text)
      if (pendingParsed.kind === 'text') {
        this.pendingSkillByChat.delete(message.chatId)
        await this.handleSkillInvoke(message, pendingSkill, trimmedInput)
        return
      }
      // Another explicit command cancels the pending skill selection.
      this.pendingSkillByChat.delete(message.chatId)
    }
    const parsed = parseCommand(message.text)
    if (parsed.kind === 'text') {
      this.enqueue(message, parsed.text)
      return
    }
    if (parsed.kind === 'error') {
      await this.reply(message.messageId, `❌ ${parsed.message}`)
      return
    }
    if (parsed.command.name === 'skill') {
      await this.handleSkillInvoke(message, parsed.command.skillName, parsed.command.request)
      return
    }
    if (isMutatingCommand(parsed.command.name)) {
      // The check and chain append happen in one synchronous turn, so a
      // concurrent command or ordinary message cannot slip past the guard.
      if (this.busy(message.chatId)) {
        await this.reply(message.messageId, BUSY_TEXT)
        return
      }
      await this.enqueueCommand(message.chatId, () => this.handleCommand(message, parsed.command))
      return
    }
    await this.handleCommand(message, parsed.command)
  }

  /**
   * Stop accepting input, cancel active bridge turns, discard queued text and
   * wait until every queued operation has settled. Idempotent.
   */
  shutdown(): Promise<void> {
    if (this.shutdownPromise !== undefined) return this.shutdownPromise
    this.shuttingDown = true
    for (const chatId of [...this.runningWatches.keys()]) {
      this.stopRunningWatch(chatId, '插件正在卸载，已停止同步该会话的运行进度。')
    }
    const states = [...this.states.entries()]
    for (const [, state] of states) {
      if (state.active !== undefined) state.active.cancelled = true
    }
    this.shutdownPromise = (async () => {
      for (const [, state] of states) {
        const agent = state.active?.agent
        if (agent === undefined) continue
        try {
          await this.runtime.cancel(agent)
        } catch (error) {
          this.logger.warn(`feishu-bridge: shutdown cancel failed: ${errorMessage(error)}`)
        }
      }
      await Promise.all(states.map(([chatId]) => this.whenIdle(chatId)))
    })()
    return this.shutdownPromise
  }

  /** Card button: stop the bridge-owned active turn for this chat. */
  async handleCardStop(chatId: string): Promise<boolean> {
    const active = this.states.get(chatId)?.active
    if (active === undefined) {
      const watch = this.runningWatches.get(chatId)
      if (watch === undefined) return false
      try {
        await this.runtime.cancel(watch.agent)
        return true
      } catch (error) {
        this.logger.warn(`feishu-bridge: card stop (watched session) failed: ${errorMessage(error)}`)
        return false
      }
    }
    active.cancelled = true
    if (active.agent === undefined) return true
    try {
      await this.runtime.cancel(active.agent)
      return true
    } catch (error) {
      active.cancelled = false
      this.logger.warn(`feishu-bridge: card stop failed: ${errorMessage(error)}`)
      return false
    }
  }

  /** Card button: create a fresh default-cwd session when this chat is idle. */
  async handleCardNew(
    chatId: string,
    target: { workspaceId?: string; cwd?: string } = {},
  ): Promise<{ ok: boolean; message: string }> {
    if (this.shuttingDown) return { ok: false, message: '插件正在卸载，暂时不能新建会话。' }
    if (this.busy(chatId)) return { ok: false, message: BUSY_TEXT }
    let result: { ok: boolean; message: string } = { ok: false, message: '新建会话未完成。' }
    await this.enqueueCommand(chatId, async () => {
      try {
        const binding = this.store.get(chatId)
        const cwdInput = target.cwd
          ?? (target.workspaceId !== undefined && binding !== undefined ? binding.cwd : this.defaultCwd)
        const workspaceId = target.workspaceId
          ?? (target.cwd === undefined ? binding?.workspaceId : undefined)
        const created = await this.createBoundAgent(chatId, cwdInput, {
          ...(workspaceId === undefined ? {} : { workspaceId }),
        })
        result = {
          ok: true,
          message: `✅ 已新建会话\nSession: ${created.agent.id}\n工作目录: ${created.cwd}`,
        }
      } catch (error) {
        result = { ok: false, message: `❌ 新建会话失败：${errorMessage(error)}` }
      }
    })
    return result
  }

  /** Resolve after all currently queued work for one chat has settled. */
  async whenIdle(chatId: string): Promise<void> {
    const state = this.states.get(chatId)
    if (state === undefined) return
    while (true) {
      const tail = state.tail
      await tail
      if (state.tail === tail) return
    }
  }

  private stateFor(chatId: string): ChatState {
    let state = this.states.get(chatId)
    if (state === undefined) {
      state = { tail: Promise.resolve(), pending: 0, epoch: 0 }
      this.states.set(chatId, state)
    }
    return state
  }

  private enqueue(message: IncomingMessage, text: string): void {
    const state = this.stateFor(message.chatId)
    const queued = Math.max(0, state.pending - (state.active === undefined ? 0 : 1))
    if (queued >= MAX_QUEUED_MESSAGES) {
      void this.reply(
        message.messageId,
        `⚠️ 排队已满（最多 ${MAX_QUEUED_MESSAGES} 条未开始的消息）。请等待完成，或发送 /stop all 停止任务并清空队列。`,
      )
      return
    }
    state.pending++
    const epoch = state.epoch
    const run = async (): Promise<void> => {
      if (epoch !== state.epoch) {
        // `/stop all` cleared messages that had not started yet.
        state.pending = Math.max(0, state.pending - 1)
        return
      }
      await this.processText(message, text, state)
    }
    const task = state.tail.then(run, run)
    state.tail = task.catch((error: unknown) => {
      this.logger.error(`feishu-bridge: queued message failed: ${errorMessage(error)}`)
    })
  }

  private enqueueCommand(chatId: string, run: () => Promise<void>): Promise<void> {
    const state = this.stateFor(chatId)
    state.pending++
    const execute = async (): Promise<void> => {
      try {
        if (this.shuttingDown) return
        await run()
      } finally {
        state.pending = Math.max(0, state.pending - 1)
      }
    }
    const task = state.tail.then(execute, execute)
    state.tail = task.catch((error: unknown) => {
      this.logger.error(`feishu-bridge: queued command failed: ${errorMessage(error)}`)
    })
    return task
  }

  private async processText(message: IncomingMessage, text: string, state: ChatState): Promise<void> {
    const task: ActiveTask = { messageId: message.messageId, cancelled: false }
    state.active = task
    this.requestConsoleUpdate(message.chatId)
    try {
      if (this.shuttingDown) return
      await this.reactBestEffort(message.messageId)
      if (task.cancelled || this.shuttingDown) return

      const binding = this.store.get(message.chatId)
      let agent: RoutedAgent
      let cwd: string
      if (binding === undefined) {
        try {
          const created = await this.createBoundAgent(message.chatId, this.defaultCwd)
          agent = created.agent
          cwd = created.cwd
        } catch (error) {
          if (task.cancelled || this.shuttingDown) return
          await this.reply(message.messageId, `❌ 无法创建会话：${errorMessage(error)}`)
          return
        }
      } else if (binding.sessionId === undefined) {
        try {
          const created = await this.createBoundAgent(message.chatId, binding.cwd, {
            ...(binding.workspaceId === undefined ? {} : { workspaceId: binding.workspaceId }),
          })
          agent = created.agent
          cwd = created.cwd
        } catch (error) {
          if (task.cancelled || this.shuttingDown) return
          await this.reply(message.messageId, `❌ 无法在当前项目创建会话：${errorMessage(error)}`)
          return
        }
      } else {
        cwd = binding.cwd
        try {
          agent = await this.runtime.resumeAgent(binding.sessionId)
        } catch (error) {
          if (task.cancelled || this.shuttingDown) return
          await this.reply(
            message.messageId,
            `❌ 无法恢复会话 ${binding.sessionId}：${errorMessage(error)}\n可发送 /new 创建新会话。`,
          )
          return
        }
      }

      if (task.cancelled || this.shuttingDown) return

      const owner = this.sessionOwners.get(agent.id)
      if (owner !== undefined && owner !== message.chatId) {
        await this.reply(message.messageId, SESSION_OWNED_TEXT)
        return
      }
      this.sessionOwners.set(agent.id, message.chatId)
      task.agent = agent
      task.sessionId = agent.id
      if (binding !== undefined && binding.workspaceId === undefined) {
        try {
          const workspaceId = await this.runtime.attachSessionToWorkspace?.(agent.id, cwd)
          if (workspaceId !== undefined) {
            await this.store.put(message.chatId, { ...binding, workspaceId, updatedAt: this.now() })
          }
        } catch {
          // Workspace attachment is best-effort; the session itself still resumes.
        }
      }
      this.runtime.setApprovalBinding?.(message.chatId, agent.id)
      if (this.taskManager !== undefined) {
        try {
          const record = await this.taskManager.create({
            chatId: message.chatId,
            sessionId: agent.id,
            prompt: text,
            messageId: message.messageId,
          })
          task.taskId = record.taskId
          task.taskCreatedAt = record.createdAt
        } catch (error) {
          this.logger.warn(`feishu-bridge: task tracking create failed: ${errorMessage(error)}`)
        }
      }

      let promptText = text
      const taskGuid = this.feishuTasks?.isEnabled === true ? extractFeishuTaskGuid(text) : undefined
      if (taskGuid !== undefined && this.feishuTasks !== undefined) {
        const loaded = await this.feishuTasks.loadUserTask(taskGuid)
        if (!loaded.ok) {
          if (!task.cancelled && !this.shuttingDown) {
            await this.reply(message.messageId, `❌ ${loaded.message}`)
          }
          await this.finalizeTrackedTask(task, task.cancelled || this.shuttingDown ? 'cancelled' : 'failed', {
            summary: loaded.message,
          })
          return
        }
        const savedTaskAttachments: SavedAttachment[] = []
        for (const attachment of loaded.attachments) {
          try {
            const fileName = sanitizeFileName(attachment.name, 'task-attachment')
            const destination = await prepareAttachmentDestination(cwd, message.messageId, fileName)
            await writeFile(destination, attachment.buffer)
            savedTaskAttachments.push({ kind: 'file', fileName, path: destination })
          } catch (error) {
            this.logger.warn(`feishu-bridge: failed to save Feishu task attachment: ${errorMessage(error)}`)
          }
        }
        const messageText = text.trim()
        const userNote = messageText.length > 0 && !/^https?:\/\/\S+$/.test(messageText) ? messageText : ''
        const taskText = [
          `[飞书任务] ${loaded.title}`,
          loaded.description.length > 0 ? loaded.description : undefined,
          userNote.length > 0 ? `用户附言：${userNote}` : undefined,
        ].filter((line): line is string => line !== undefined).join('\n\n')
        promptText = savedTaskAttachments.length > 0
          ? buildAttachmentPrompt(taskText, savedTaskAttachments)
          : taskText
        if (task.taskId !== undefined && !task.cancelled && !this.shuttingDown) {
          const latestBinding = this.store.get(message.chatId)
          let projectTitle = latestBinding?.workspaceId
          try {
            const workspace = (await this.runtime.listWorkspaces?.() ?? [])
              .find(item => item.id === latestBinding?.workspaceId)
            projectTitle = workspace?.title ?? latestBinding?.cwd ?? projectTitle
          } catch { /* optional metadata for the progress comment */ }
          await this.feishuTasks.attachUserTask({
            taskId: task.taskId,
            guid: taskGuid,
            title: loaded.title,
            sessionId: agent.id,
            ...(projectTitle === undefined ? {} : { projectTitle }),
          })
        }
      } else if ((message.attachments?.length ?? 0) > 0 && this.messaging.downloadMedia !== undefined) {
        const saved: SavedAttachment[] = []
        for (const attachment of message.attachments ?? []) {
          const originalName = attachment.fileName ?? attachment.fileKey
          const fileName = sanitizeFileName(originalName, attachment.kind === 'image' ? 'image.png' : 'attachment')
          try {
            const destination = await prepareAttachmentDestination(cwd, message.messageId, fileName)
            await this.messaging.downloadMedia(message.messageId, attachment, destination)
            saved.push({ kind: attachment.kind, fileName, path: destination })
          } catch (error) {
            if (!task.cancelled && !this.shuttingDown) {
              await this.reply(message.messageId, `❌ 附件下载失败：${errorMessage(error)}`)
            }
            return
          }
        }
        if (task.cancelled || this.shuttingDown) {
          await this.finalizeTrackedTask(task, 'cancelled')
          return
        }
        promptText = buildAttachmentPrompt(text, saved)
      }

      let updater: StreamUpdater | undefined
      if (this.streaming && this.messaging.replyCard !== undefined && this.messaging.patchCard !== undefined) {
        const replyCard = this.messaging.replyCard.bind(this.messaging)
        const patchCard = this.messaging.patchCard.bind(this.messaging)
        try {
          updater = new StreamUpdater({
            transport: { replyCard, patchCard },
            throttleMs: this.streamThrottleMs,
            logger: this.logger,
            initialState: {
              chatId: message.chatId,
              status: 'running',
              startedAt: this.now(),
              answer: '',
              reasoning: '',
              tools: [],
            },
          })
          await updater.start(message.messageId)
        } catch (error) {
          this.logger.warn(`feishu-bridge: failed to start streaming card; using text reply: ${errorMessage(error)}`)
          updater = undefined
        }
      }
      if (task.cancelled || this.shuttingDown) {
        if (updater !== undefined) await updater.complete({ status: 'cancelled' })
        await this.finalizeTrackedTask(task, 'cancelled')
        return
      }

      let outcome: PromptOutcome
      try {
        let feishuSyncStarted = false
        const observer = updater === undefined && this.feishuTasks === undefined ? undefined : {
          onUpdate: (snapshot: PromptProgress) => {
            updater?.update(snapshot)
            if (!feishuSyncStarted && this.feishuTasks !== undefined && task.taskId !== undefined) {
              void this.feishuTasks.observe({
                taskId: task.taskId,
                chatId: message.chatId,
                sessionId: agent.id,
                prompt: text,
                tools: snapshot.tools,
                assigneeOpenId: message.senderOpenId,
              }).then((synced) => {
                if (synced) feishuSyncStarted = true
              }).catch((error: unknown) => {
                this.logger.warn(`feishu-bridge: Feishu task sync failed: ${errorMessage(error)}`)
              })
            }
          },
        }
        outcome = await this.runtime.prompt(agent, promptText, {
          chatId: message.chatId,
          messageId: message.messageId,
        }, observer)
      } catch (error) {
        outcome = { kind: 'failed', message: errorMessage(error) }
      }

      if (task.cancelled || this.shuttingDown) {
        if (updater !== undefined) await updater.complete({ status: 'cancelled' })
        await this.finalizeTrackedTask(task, 'cancelled')
        return
      }

      if (updater !== undefined) {
        let status: TaskCardState['status']
        let answerText: string
        let trackedStatus: TaskStatus = 'done'
        let trackedError: string | undefined
        switch (outcome.kind) {
          case 'completed':
            status = 'completed'
            answerText = outcome.text
            trackedStatus = 'done'
            break
          case 'empty':
            status = 'completed'
            answerText = 'Agent 完成了本轮，但没有返回文本内容。'
            trackedStatus = 'done'
            break
          case 'cancelled':
            status = 'cancelled'
            answerText = '⏹ 任务已中断。'
            trackedStatus = 'cancelled'
            break
          case 'failed':
            status = 'failed'
            answerText = `❌ Agent 执行失败：${outcome.message}`
            trackedStatus = 'failed'
            trackedError = outcome.message
            break
        }
        const sendLongFile = outcome.kind === 'completed'
          && outcome.text.length > MAX_CARD_ANSWER_CHARS
          && this.messaging.sendFile !== undefined
        await updater.complete({
          status,
          answer: answerText,
          ...(sendLongFile ? { notice: '完整回答已作为文件发送。' } : {}),
        })
        if (!updater.lastFlushSucceeded) {
          // The card update was rejected (e.g. malformed markdown). Fall back
          // to a plain text reply so the final answer is not lost.
          this.logger.warn('feishu-bridge: final card update failed; sending the answer as plain text')
          await this.reply(message.messageId, sanitizeCardMarkdown(answerText))
        }
        await this.finalizeTrackedTask(task, trackedStatus, {
          summary: answerText,
          ...(trackedError === undefined ? {} : { error: trackedError }),
          // The streaming card in this chat already shows the final result;
          // skip the separate "任务完成" card to avoid a double notification.
          notify: false,
        })
        if (sendLongFile && outcome.kind === 'completed') {
          let output: { path: string; fileName: string; buffer: Buffer } | undefined
          try {
            output = await writeLongOutputFile(outcome.text)
            await this.messaging.sendFile!(message.messageId, output.buffer, output.fileName)
          } catch (error) {
            this.logger.error(`feishu-bridge: long answer file upload failed: ${errorMessage(error)}`)
          } finally {
            if (output !== undefined) await rm(output.path, { force: true }).catch(() => {})
          }
        }
        if (outcome.kind === 'completed' || outcome.kind === 'empty') {
          await this.sendProducedFiles(message, cwd, this.collectProducedCandidates(outcome))
        }
        return
      }

      switch (outcome.kind) {
        case 'completed':
          await this.reply(message.messageId, outcome.text)
          await this.finalizeTrackedTask(task, 'done', { summary: outcome.text })
          break
        case 'empty':
          await this.reply(message.messageId, 'Agent 完成了本轮，但没有返回文本内容。')
          await this.finalizeTrackedTask(task, 'done', { summary: 'Agent 完成了本轮，但没有返回文本内容。' })
          break
        case 'cancelled':
          await this.reply(message.messageId, '⏹ 任务已中断。')
          await this.finalizeTrackedTask(task, 'cancelled', { summary: '任务已中断。' })
          break
        case 'failed':
          await this.reply(message.messageId, `❌ Agent 执行失败：${outcome.message}`)
          await this.finalizeTrackedTask(task, 'failed', { summary: `Agent 执行失败：${outcome.message}`, error: outcome.message })
          break
      }
      if (outcome.kind === 'completed' || outcome.kind === 'empty') {
        await this.sendProducedFiles(message, cwd, this.collectProducedCandidates(outcome))
      }
    } catch (error) {
      this.logger.error(`feishu-bridge: failed to process message: ${errorMessage(error)}`)
      await this.finalizeTrackedTask(task, task.cancelled || this.shuttingDown ? 'cancelled' : 'failed', {
        error: errorMessage(error),
      })
      if (!task.cancelled && !this.shuttingDown) {
        await this.reply(message.messageId, `❌ 处理消息失败：${errorMessage(error)}`)
      }
    } finally {
      if (task.sessionId !== undefined && this.sessionOwners.get(task.sessionId) === message.chatId) {
        this.sessionOwners.delete(task.sessionId)
      }
      if (state.active === task) state.active = undefined
      this.requestConsoleUpdate(message.chatId)
      state.pending = Math.max(0, state.pending - 1)
      if (task.taskId !== undefined && task.taskFinalized !== true) {
        await this.finalizeTrackedTask(task, task.cancelled || this.shuttingDown ? 'cancelled' : 'failed')
      }
    }
  }

  private async registeredRoots(): Promise<string[]> {
    try {
      return (await this.runtime.listWorkspaces?.() ?? []).map(workspace => workspace.path)
    } catch {
      return []
    }
  }

  private async resolveAllowedPath(input: string): Promise<string> {
    return await this.workspacePolicy.resolve(input, await this.registeredRoots())
  }

  private async comparableDefaultCwd(): Promise<string> {
    try {
      return await this.resolveAllowedPath(this.defaultCwd)
    } catch {
      return this.defaultCwd
    }
  }

  private async findWorkspace(cwd: string): Promise<WorkspaceSummary | undefined> {
    const workspaces = await this.runtime.listWorkspaces?.() ?? []
    return workspaces.find(workspace => samePath(workspace.path, cwd))
      ?? await this.runtime.ensureWorkspace?.(cwd)
  }

  private async createBoundAgent(
    chatId: string,
    cwdInput: string,
    options: { workspaceId?: string; workspaceTitle?: string } = {},
  ): Promise<{ agent: RoutedAgent; cwd: string; workspaceId?: string }> {
    const cwd = await this.resolveAllowedPath(cwdInput)
    const workspaces = await this.runtime.listWorkspaces?.() ?? []
    let workspace = options.workspaceId === undefined
      ? workspaces.find(item => samePath(item.path, cwd))
      : workspaces.find(item => item.id === options.workspaceId)
    if (workspace === undefined) {
      workspace = await this.runtime.ensureWorkspace?.(cwd, options.workspaceTitle)
    }
    const agent = await this.runtime.createAgent(cwd, workspace?.id)
    const workspaceId = workspace?.id ?? options.workspaceId
    const previous = this.store.get(chatId)
    const record: BindingRecord = {
      sessionId: agent.id,
      cwd,
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(previous?.consoleMessageId === undefined ? {} : { consoleMessageId: previous.consoleMessageId }),
      updatedAt: this.now(),
    }
    this.stopRunningWatch(chatId, '已切换到新会话，停止同步上一个会话的进度。')
    await this.store.put(chatId, record)
    this.runtime.setApprovalBinding?.(chatId, agent.id)
    this.requestConsoleUpdate(chatId)
    await this.sendWelcomeOnce(chatId)
    return {
      agent,
      cwd,
      ...(workspaceId === undefined ? {} : { workspaceId }),
    }
  }

  /** Candidate files to auto-send: tool-written files plus local artifacts referenced in the answer. */
  private collectProducedCandidates(
    outcome: Extract<PromptOutcome, { kind: 'completed' | 'empty' }>,
  ): string[] | undefined {
    const files = [...(outcome.files ?? [])]
    // The Agent may reference an existing local image in its final markdown
    // instead of writing a new one (for example "send me a picture").
    if (outcome.kind === 'completed') files.push(...extractReferencedArtifactPaths(outcome.text))
    return files.length > 0 ? files : undefined
  }

  /**
   * Auto-send shareable files the Agent produced during this turn (docs,
   * images, archives). Source-code edits are filtered out; limits keep a
   * runaway turn from flooding the chat. Never throws.
   */
  private async sendProducedFiles(
    message: IncomingMessage,
    cwd: string,
    candidates: readonly string[] | undefined,
  ): Promise<void> {
    if (candidates === undefined || candidates.length === 0) return
    if (!this.autoSendFiles) return
    if (this.messaging.sendFile === undefined && this.messaging.sendImage === undefined) return
    let collected: Awaited<ReturnType<typeof collectDeliverableFiles>>
    try {
      collected = await collectDeliverableFiles(candidates, cwd)
    } catch (error) {
      this.logger.warn(`feishu-bridge: collecting produced files failed: ${errorMessage(error)}`)
      return
    }
    for (const file of collected.files) {
      try {
        if (file.image && this.messaging.sendImage !== undefined) {
          await this.messaging.sendImage(message.messageId, file.buffer, file.fileName)
        } else if (this.messaging.sendFile !== undefined) {
          await this.messaging.sendFile(message.messageId, file.buffer, file.fileName)
        }
      } catch (error) {
        this.logger.warn(`feishu-bridge: sending produced file failed (${file.fileName}): ${errorMessage(error)}`)
      }
    }
    if (collected.skipped.length > 0) {
      this.logger.info(`feishu-bridge: ${collected.skipped.length} produced file(s) skipped by auto-send filters`)
    }
  }

  private async finalizeTrackedTask(
    task: ActiveTask,
    status: TaskStatus,
    details: { summary?: string; error?: string; notify?: boolean } = {},
  ): Promise<void> {
    if (this.taskManager === undefined || task.taskId === undefined || task.taskFinalized === true) return
    task.taskFinalized = true
    const finishedAt = this.now()
    try {
      const record = await this.taskManager.update(task.taskId, {
        status,
        finishedAt,
        ...(details.summary === undefined ? {} : { summary: details.summary.slice(0, 300) }),
        ...(details.error === undefined ? {} : { error: details.error.slice(0, 1_000) }),
      })
      if (record === undefined) return
      await this.feishuTasks?.finalize(task.taskId, status, details.summary, details.error)
      const duration = finishedAt - (task.taskCreatedAt ?? record.createdAt)
      if ((status === 'done' || status === 'failed')
        && details.notify !== false
        && this.notifyThresholdMs >= 0
        && duration >= this.notifyThresholdMs
        && this.messaging.sendCardToChat !== undefined) {
        try {
          await this.messaging.sendCardToChat(record.chatId, buildTaskNotificationCard(record))
        } catch (error) {
          this.logger.warn(`feishu-bridge: task completion notification failed: ${errorMessage(error)}`)
        }
      }
    } catch (error) {
      this.logger.warn(`feishu-bridge: task tracking update failed: ${errorMessage(error)}`)
    }
  }

  private async handleCommand(message: IncomingMessage, command: ParsedCommand): Promise<void> {
    switch (command.name) {
      case 'stop':
        return await this.handleStop(message, command.all === true)
      case 'steer':
        return await this.handleSteer(message, command.text)
      case 'status':
        return await this.handleStatus(message)
      case 'diag':
        return await this.handleDiag(message)
      case 'sessions':
        return await this.handleSessions(message, command.all === true)
      case 'projects':
        return await this.handleProjects(message)
      case 'tasks':
        return await this.handleTasks(message)
      case 'task':
        return await this.handleTask(message, command.taskId)
      case 'help':
        return await this.handleHelp(message)
      case 'use':
        return await this.handleUse(message, command.sessionId)
      case 'model':
        if (command.provider === undefined || command.model === undefined) {
          return await this.handleModelList(message)
        }
        return await this.handleModel(message, command.provider, command.model)
      case 'new':
        return await this.handleNew(message, command.cwd)
      case 'cwd':
        return await this.handleCwd(message, command.cwd)
      case 'pair':
        return await this.handlePair(message, command.code)
      case 'skills':
        return await this.handleSkills(message)
      case 'team':
        return await this.handleTeam(message, command.action)
    }
  }

  private busy(chatId: string): boolean {
    const state = this.states.get(chatId)
    return state !== undefined && (state.pending > 0 || state.active !== undefined)
  }

  private async handleStop(message: IncomingMessage, all = false): Promise<void> {
    if (all) {
      await this.handleStopAll(message)
      return
    }
    const active = this.states.get(message.chatId)?.active
    if (active === undefined) {
      const watch = this.runningWatches.get(message.chatId)
      if (watch === undefined) {
        await this.reply(message.messageId, '当前没有正在运行的任务。')
        return
      }
      try {
        await this.runtime.cancel(watch.agent)
        await this.reply(message.messageId, '⏹ 已请求停止当前任务。')
      } catch (error) {
        await this.reply(message.messageId, `❌ 停止任务失败：${errorMessage(error)}`)
      }
      return
    }
    active.cancelled = true
    if (active.agent === undefined) {
      await this.reply(message.messageId, '⏹ 已请求停止当前任务。')
      return
    }
    try {
      await this.runtime.cancel(active.agent)
      await this.reply(message.messageId, '⏹ 已请求停止当前任务。')
    } catch (error) {
      active.cancelled = false
      await this.reply(message.messageId, `❌ 停止任务失败：${errorMessage(error)}`)
    }
  }

  /** `/stop all`: cancel the active/watched turn AND drop queued ordinary messages. */
  private async handleStopAll(message: IncomingMessage): Promise<void> {
    const state = this.states.get(message.chatId)
    let cancelled = false
    let error: string | undefined
    if (state !== undefined) {
      // Skip every queued message that has not started yet.
      state.epoch += 1
      const active = state.active
      if (active !== undefined) {
        active.cancelled = true
        if (active.agent === undefined) {
          cancelled = true
        } else {
          try {
            await this.runtime.cancel(active.agent)
            cancelled = true
          } catch (reason) {
            active.cancelled = false
            error = errorMessage(reason)
          }
        }
      } else {
        const watch = this.runningWatches.get(message.chatId)
        if (watch !== undefined) {
          try {
            await this.runtime.cancel(watch.agent)
            cancelled = true
          } catch (reason) {
            error = errorMessage(reason)
          }
        }
      }
    }
    if (error !== undefined) {
      await this.reply(message.messageId, `❌ 停止任务失败：${error}`)
      return
    }
    await this.reply(
      message.messageId,
      cancelled ? '⏹ 已停止当前任务并清空排队中的消息。' : '⏹ 已清空排队中的消息。',
    )
  }

  private async handleSteer(message: IncomingMessage, text: string): Promise<void> {
    const active = this.states.get(message.chatId)?.active
    const target = active?.agent ?? this.runningWatches.get(message.chatId)?.agent
    if (target === undefined) {
      await this.reply(message.messageId, '当前没有正在运行的任务可引导。')
      return
    }
    try {
      await this.runtime.steer(target, text, { chatId: message.chatId, messageId: message.messageId })
      await this.reply(message.messageId, '📝 已把引导发送给正在运行的任务。')
    } catch (error) {
      await this.reply(message.messageId, `❌ 发送引导失败：${errorMessage(error)}`)
    }
  }

  private async handleNew(message: IncomingMessage, cwd: string | undefined): Promise<void> {
    try {
      const binding = this.store.get(message.chatId)
      const cwdInput = cwd
        ?? (binding?.workspaceId !== undefined ? binding.cwd : this.defaultCwd)
      const created = await this.createBoundAgent(message.chatId, cwdInput, {
        ...(cwd === undefined && binding?.workspaceId !== undefined ? { workspaceId: binding.workspaceId } : {}),
      })
      const workspaceTitle = created.workspaceId === undefined
        ? undefined
        : (await this.runtime.listWorkspaces?.())?.find(item => item.id === created.workspaceId)?.title
      await this.reply(
        message.messageId,
        `✅ 已新建会话\nSession: ${created.agent.id}\n工作目录: ${created.cwd}${workspaceTitle === undefined ? '' : `\n项目: ${workspaceTitle}`}`,
      )
    } catch (error) {
      await this.reply(message.messageId, `❌ 新建会话失败：${errorMessage(error)}`)
    }
  }

  private async handleCwd(message: IncomingMessage, cwd: string): Promise<void> {
    try {
      const created = await this.createBoundAgent(message.chatId, cwd)
      await this.reply(
        message.messageId,
        `✅ 已切换工作目录并新建会话\nSession: ${created.agent.id}\n工作目录: ${created.cwd}`,
      )
    } catch (error) {
      await this.reply(message.messageId, `❌ 切换工作目录失败：${errorMessage(error)}`)
    }
  }

  private async handleUse(message: IncomingMessage, sessionId: string): Promise<void> {
    const result = await this.performSessionSwitch(message.chatId, sessionId)
    await this.reply(
      message.messageId,
      result.ok ? result.message : `❌ 无法切换会话 ${sessionId}：${result.message}`,
    )
  }

  private async handleModel(message: IncomingMessage, provider: string, model: string): Promise<void> {
    const binding = this.store.get(message.chatId)
    if (binding === undefined) {
      await this.reply(message.messageId, '当前还没有会话，请先发送一条消息或 /new 创建会话。')
      return
    }
    let reservedSessionId: string | undefined
    try {
      if (binding.sessionId === undefined) {
        await this.reply(message.messageId, '当前项目还没有会话，请先发送一条消息或 /new 创建会话。')
        return
      }
      const agent = await this.runtime.resumeAgent(binding.sessionId)
      const owner = this.sessionOwners.get(agent.id)
      if (owner !== undefined && owner !== message.chatId) {
        await this.reply(message.messageId, SESSION_OWNED_TEXT)
        return
      }
      // Reserve the session for the whole async validation + selection so a
      // concurrent chat cannot start a prompt against a half-switched model.
      this.sessionOwners.set(agent.id, message.chatId)
      reservedSessionId = agent.id
      await this.runtime.selectModel(agent, provider, model)
      await this.reply(message.messageId, `✅ 当前会话模型已切换为 ${provider}/${model}`)
      this.requestConsoleUpdate(message.chatId)
    } catch (error) {
      await this.reply(message.messageId, `❌ 切换模型失败：${errorMessage(error)}`)
    } finally {
      if (reservedSessionId !== undefined && this.sessionOwners.get(reservedSessionId) === message.chatId) {
        this.sessionOwners.delete(reservedSessionId)
      }
    }
  }

  private async handleModelList(message: IncomingMessage): Promise<void> {
    if (this.runtime.listModels === undefined) {
      await this.reply(message.messageId, '当前 DSH 环境不支持模型目录；可以直接发送 /model <provider/model>。')
      return
    }
    let offers: ModelOffer[]
    try {
      offers = await this.runtime.listModels()
    } catch (error) {
      await this.reply(message.messageId, `❌ 读取模型目录失败：${errorMessage(error)}`)
      return
    }
    if (offers.length === 0) {
      await this.reply(message.messageId, '当前没有可用模型；请先在 DSH 模型设置中配置 provider，或直接发送 /model <provider/model>。')
      return
    }
    const binding = this.store.get(message.chatId)
    const live = binding?.sessionId === undefined ? undefined : this.runtime.getLiveAgent(binding.sessionId)
    const current = live?.model.current()
    if (this.messaging.replyCard !== undefined) {
      await this.messaging.replyCard(message.messageId, buildModelListCard({
        models: offers.map(offer => ({
          provider: offer.provider,
          model: offer.model,
          ...(offer.name === undefined ? {} : { name: offer.name }),
          ...(offer.providerName === undefined ? {} : { providerName: offer.providerName }),
        })),
        ...(current === undefined ? {} : { current: { provider: current.provider, model: current.model } }),
        limit: 12,
      }))
      return
    }
    const lines = [
      '可用模型：',
      ...offers.slice(0, 20).map(offer =>
        `- ${offer.provider}/${offer.model}${offer.name !== undefined && offer.name !== offer.model ? ` (${offer.name})` : ''}`),
      '',
      '发送 /model <provider/model> 切换。',
    ]
    await this.reply(message.messageId, lines.join('\n'))
  }

  /** Model picker card callback. Never throws. */
  async handleModelPick(chatId: string, provider: string, model: string): Promise<{ ok: boolean; message: string }> {
    if (this.shuttingDown) return { ok: false, message: '插件正在卸载，暂时不能切换模型。' }
    const binding = this.store.get(chatId)
    if (binding === undefined || binding.sessionId === undefined) {
      return { ok: false, message: '当前还没有会话，请先发送一条消息或 /new 创建会话。' }
    }
    let reservedSessionId: string | undefined
    try {
      const agent = await this.runtime.resumeAgent(binding.sessionId)
      const owner = this.sessionOwners.get(agent.id)
      if (owner !== undefined && owner !== chatId) return { ok: false, message: SESSION_OWNED_TEXT }
      this.sessionOwners.set(agent.id, chatId)
      reservedSessionId = agent.id
      await this.runtime.selectModel(agent, provider, model)
      this.requestConsoleUpdate(chatId)
      return { ok: true, message: `✅ 当前会话模型已切换为 ${provider}/${model}` }
    } catch (error) {
      return { ok: false, message: `❌ 切换模型失败：${errorMessage(error)}` }
    } finally {
      if (reservedSessionId !== undefined && this.sessionOwners.get(reservedSessionId) === chatId) {
        this.sessionOwners.delete(reservedSessionId)
      }
    }
  }

  private async handleStatus(message: IncomingMessage): Promise<void> {
    const binding = this.store.get(message.chatId)
    const state = this.states.get(message.chatId)
    const live = binding?.sessionId === undefined ? undefined : this.runtime.getLiveAgent(binding.sessionId)
    const running = state?.active !== undefined || live?.status === 'running'
    const model = live?.model.current()
    const workspaces = await this.runtime.listWorkspaces?.() ?? []
    const fallbackWorkspaceCwd = binding?.cwd ?? await this.comparableDefaultCwd()
    const currentWorkspace = binding?.workspaceId === undefined
      ? workspaces.find(workspace => samePath(workspace.path, fallbackWorkspaceCwd))
      : workspaces.find(workspace => workspace.id === binding.workspaceId)
    const modelText = live !== undefined
      ? (model === undefined ? '默认（尚未选择）' : `${model.provider}/${model.model}`)
      : (binding === undefined ? '默认（尚未选择）' : '未加载（恢复会话后显示）')
    const queued = Math.max(0, (state?.pending ?? 0) - (state?.active === undefined ? 0 : 1))
    const lines = [
      `连接状态：${this.messaging.connectionState()}`,
      `当前项目：${currentWorkspace === undefined ? (binding?.workspaceId ?? '（尚未选择）') : `${currentWorkspace.title} (${currentWorkspace.id})`}`,
      `当前会话：${binding?.sessionId ?? '（尚未创建）'}`,
      `工作目录：${binding?.cwd ?? '（尚未选择）'}`,
      `模型：${modelText}`,
      `运行状态：${running ? '运行中' : binding === undefined ? '空闲' : live === undefined ? '未加载' : '空闲'}`,
      `排队消息：${queued}`,
    ]
    await this.reply(message.messageId, lines.join('\n'))
  }

  private async handleDiag(message: IncomingMessage): Promise<void> {
    try {
      const now = this.now()
      const environment = this.diagnostics?.environment() ?? {}
      const binding = this.store.get(message.chatId)
      const state = this.states.get(message.chatId)
      let session: DiagnosticReport['session']
      if (binding?.sessionId !== undefined) {
        const sessionId = binding.sessionId
        const live = this.runtime.getLiveAgent(sessionId)
        let summary: SessionSummary | undefined
        try {
          summary = (await this.runtime.listSessions()).find(item => item.sessionId === sessionId)
        } catch { /* optional */ }
        const model = live?.model.current()
        session = {
          sessionId,
          live: live !== undefined,
          ...(live === undefined ? {} : { status: live.status }),
          ...(model === undefined ? {} : { model: `${model.provider}/${model.model}` }),
          ...(summary?.title === undefined ? {} : { title: summary.title }),
          ...(summary === undefined ? { found: false } : { found: true, running: summary.running }),
        }
      }
      let recentTasks: DiagnosticTaskSummary[] = []
      try {
        recentTasks = (this.taskManager?.listRecent(8, message.chatId) ?? []).map(task => ({
          taskId: task.taskId,
          status: task.status,
          createdAt: task.createdAt,
          ...(task.startedAt === undefined ? {} : { startedAt: task.startedAt }),
          ...(task.finishedAt === undefined ? {} : { finishedAt: task.finishedAt }),
          ...(task.startedAt === undefined ? {} : { durationMs: (task.finishedAt ?? now) - task.startedAt }),
          ...(task.prompt === undefined ? {} : { prompt: task.prompt.slice(0, 300) }),
          ...(task.summary === undefined ? {} : { summary: task.summary.slice(0, 500) }),
          ...(task.error === undefined ? {} : { error: task.error.slice(0, 500) }),
        }))
      } catch { /* diagnostics must not throw */ }
      const active = state?.active
      const report: DiagnosticReport = {
        schema: 1,
        generatedAt: now,
        ...(environment.pluginVersion === undefined ? {} : { pluginVersion: environment.pluginVersion }),
        ...(environment.dshVersion === undefined ? {} : { dshVersion: environment.dshVersion }),
        nodeVersion: process.version,
        platform: `${process.platform}/${process.arch}`,
        chatId: message.chatId,
        senderOpenId: message.senderOpenId,
        senderAllowed: environment.isAllowed?.(message.senderOpenId) === true,
        paired: this.pairing?.isPaired(message.senderOpenId) === true,
        ...(this.welcomeStore === undefined ? {} : {
          welcomeSent: this.welcomeStore.has(message.chatId) || this.welcomedChats.has(message.chatId),
        }),
        connectionState: this.messaging.connectionState(),
        ...(environment.connectionHistory === undefined ? {} : { connectionHistory: [...environment.connectionHistory] }),
        ...(environment.streaming === undefined ? {} : { streaming: environment.streaming }),
        ...(environment.streamThrottleMs === undefined ? {} : { streamThrottleMs: environment.streamThrottleMs }),
        ...(environment.approvalMode === undefined ? {} : { approvalMode: environment.approvalMode }),
        ...(environment.pinConsole === undefined ? {} : { pinConsole: environment.pinConsole }),
        ...(environment.allowUsersConfigured === undefined ? {} : { allowUsersConfigured: environment.allowUsersConfigured }),
        ...(environment.allowUsersCount === undefined ? {} : { allowUsersCount: environment.allowUsersCount }),
        ...(binding === undefined ? {} : { binding: { ...binding } }),
        ...(session === undefined ? {} : { session }),
        queue: {
          pending: state?.pending ?? 0,
          ...(active?.messageId === undefined ? {} : { activeMessageId: active.messageId }),
          ...(active?.taskId === undefined ? {} : { activeTaskId: active.taskId }),
          ...(active?.sessionId === undefined ? {} : { activeSessionId: active.sessionId }),
          waitingApproval: this.waitingApprovalChats.has(message.chatId),
        },
        recentTasks,
        ...(environment.gatewayStats === undefined ? {} : { gatewayStats: { ...environment.gatewayStats } }),
        recentLogs: [...(environment.recentLogs ?? [])],
      }
      let reportPath: string | undefined
      try {
        reportPath = await this.diagnostics?.writeReport?.(report)
      } catch (error) {
        this.logger.warn(`feishu-bridge: diagnostic report write failed: ${errorMessage(error)}`)
      }
      if (reportPath !== undefined) report.reportPath = reportPath
      await this.reply(message.messageId, formatDiagnosticReport(report))
    } catch (error) {
      await this.reply(message.messageId, `❌ 诊断收集失败：${errorMessage(error)}`)
    }
  }

  private async visibleWorkspaces(): Promise<{ all: WorkspaceSummary[]; visible: WorkspaceSummary[] }> {
    const all = await this.runtime.listWorkspaces?.() ?? []
    const roots = all.map(workspace => workspace.path)
    const visible: WorkspaceSummary[] = []
    for (const workspace of all) {
      if (await this.workspacePolicy.isAllowed(workspace.path, roots)) visible.push(workspace)
    }
    return { all, visible }
  }

  private sessionInWorkspace(session: SessionSummary, workspace: WorkspaceSummary): boolean {
    // Real Workspace entities carry authoritative membership (what the Desktop
    // sidebar shows). Only fall back to cwd matching for older structural
    // runtimes/tests that do not expose sessionIds.
    if (workspace.sessionIds !== undefined) {
      return workspace.sessionIds.includes(session.sessionId)
    }
    return session.workspaceId === workspace.id
      || (session.workspaceId === undefined && samePath(session.cwd, workspace.path))
  }

  /**
   * Sessions the Desktop sidebar would offer for a project: authoritative
   * Workspace members that are neither archived nor blank placeholders.
   */
  private workspacePickerSessions(sessions: readonly SessionSummary[], workspace: WorkspaceSummary): SessionSummary[] {
    return sessions.filter(session =>
      this.sessionInWorkspace(session, workspace) && session.archived !== true && session.blank !== true)
  }

  private async allowedSessions(sessions: readonly SessionSummary[], allWorkspaces: readonly WorkspaceSummary[]): Promise<SessionSummary[]> {
    const roots = allWorkspaces.map(workspace => workspace.path)
    const visible = new Set(
      (await Promise.all(allWorkspaces.map(async workspace =>
        await this.workspacePolicy.isAllowed(workspace.path, roots) ? workspace.id : undefined)))
        .filter((id): id is string => id !== undefined),
    )
    const result: SessionSummary[] = []
    for (const session of sessions) {
      if (session.workspaceId !== undefined) {
        if (visible.has(session.workspaceId)) result.push(session)
      } else if (session.cwd !== undefined && await this.workspacePolicy.isAllowed(session.cwd, roots)) {
        result.push(session)
      }
    }
    return result
  }

  private async sessionCardData(
    chatId: string,
    options: { all?: boolean; workspaceId?: string } = {},
  ): Promise<{
    scopeLabel: string
    sessions: SessionSummary[]
    currentSessionId?: string
    workspaces: WorkspaceSummary[]
    totalCount: number
  }> {
    const { all: allWorkspaces, visible } = await this.visibleWorkspaces()
    const everything = (await this.runtime.listSessions())
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
    const binding = this.store.get(chatId)
    let sessions: SessionSummary[]
    let scopeLabel: string
    if (options.workspaceId !== undefined) {
      const workspace = visible.find(item => item.id === options.workspaceId)
      if (workspace === undefined) throw new Error('该项目不存在或不在允许的 workspace 内')
      sessions = this.workspacePickerSessions(everything, workspace)
      scopeLabel = `项目 ${workspace.title} 的最近会话`
    } else if (options.all === true) {
      sessions = await this.allowedSessions(everything, allWorkspaces)
      scopeLabel = '全局最近会话'
    } else if (binding?.workspaceId !== undefined) {
      const workspace = visible.find(item => item.id === binding.workspaceId)
      if (workspace !== undefined) {
        sessions = this.workspacePickerSessions(everything, workspace)
        scopeLabel = `项目 ${workspace.title} 的最近会话`
      } else {
        sessions = await this.allowedSessions(everything, allWorkspaces)
        scopeLabel = '全局最近会话'
      }
    } else {
      const comparableDefault = await this.comparableDefaultCwd()
      const defaultWorkspace = visible.find(workspace => samePath(workspace.path, comparableDefault))
      const defaultSessions = defaultWorkspace === undefined
        ? []
        : this.workspacePickerSessions(everything, defaultWorkspace)
      if (defaultWorkspace !== undefined && defaultSessions.length > 0) {
        sessions = defaultSessions
        scopeLabel = `项目 ${defaultWorkspace.title} 的最近会话`
      } else {
        sessions = await this.allowedSessions(everything, allWorkspaces)
        scopeLabel = '全局最近会话'
      }
    }
    return {
      scopeLabel,
      sessions: sessions.slice(0, 10),
      ...(binding?.sessionId === undefined ? {} : { currentSessionId: binding.sessionId }),
      workspaces: visible,
      totalCount: sessions.length,
    }
  }

  private sessionPickerState(
    data: {
      scopeLabel: string
      sessions: readonly SessionSummary[]
      currentSessionId?: string
      workspaces: readonly WorkspaceSummary[]
      totalCount?: number
    },
  ) {
    const workspaceTitles = new Map(data.workspaces.map(workspace => [workspace.id, workspace.title]))
    return {
      scopeLabel: data.scopeLabel,
      ...(data.totalCount === undefined ? {} : { totalCount: data.totalCount }),
      ...(data.currentSessionId === undefined ? {} : { currentSessionId: data.currentSessionId }),
      sessions: data.sessions.map(session => ({
        sessionId: session.sessionId,
        ...(session.title === undefined ? {} : { title: session.title }),
        ...(session.workspaceId === undefined || !workspaceTitles.has(session.workspaceId)
          ? {}
          : { workspaceTitle: workspaceTitles.get(session.workspaceId) }),
        ...(session.cwd === undefined ? {} : { cwd: session.cwd }),
        updatedAt: session.updatedAt,
        running: session.running,
        ...(session.archived === true ? { archived: true } : {}),
      })),
    }
  }

  private async handleSessions(message: IncomingMessage, all: boolean): Promise<void> {
    try {
      const data = await this.sessionCardData(message.chatId, { all })
      if (all) {
        const state = this.sessionPickerState({ ...data, scopeLabel: '全局最近会话' })
        await this.sendSessionCard(message.messageId, state, data.sessions)
      } else {
        await this.sendSessionCard(message.messageId, this.sessionPickerState(data), data.sessions)
      }
    } catch (error) {
      await this.reply(message.messageId, `❌ 获取会话列表失败：${errorMessage(error)}`)
    }
  }

  /** Card callback: return the default session picker card without queueing. */
  async handleSessionListView(chatId: string): Promise<Record<string, unknown>> {
    const data = await this.sessionCardData(chatId, {})
    return buildSessionListCard(this.sessionPickerState(data))
  }

  private async sendSessionCard(
    messageId: string,
    state: ReturnType<SessionRouter['sessionPickerState']>,
    sessions: readonly SessionSummary[],
  ): Promise<void> {
    if (this.messaging.replyCard !== undefined) {
      await this.messaging.replyCard(messageId, buildSessionListCard(state))
      return
    }
    if (sessions.length === 0) {
      await this.reply(messageId, '暂无会话。发送一条普通消息即可开始对话。')
      return
    }
    const current = state.currentSessionId
    const lines = [`${state.scopeLabel}：`]
    for (const session of sessions.slice(0, 10)) {
      const marker = session.sessionId === current ? '* ' : '  '
      const running = session.running ? ' [运行中]' : ''
      lines.push(
        `${marker}${session.sessionId}${running} · ${session.cwd ?? '未知目录'} · ${new Date(session.updatedAt).toISOString()}`,
      )
    }
    lines.push('发送 /use <sessionId> 可切换会话；/sessions all 查看全局最近会话。')
    await this.reply(messageId, lines.join('\n'))
  }

  private async handleHelp(message: IncomingMessage): Promise<void> {
    if (this.messaging.replyCard !== undefined) {
      await this.messaging.replyCard(message.messageId, buildHelpCard())
      return
    }
    await this.reply(message.messageId, HELP_TEXT)
  }

  private async handleSkills(message: IncomingMessage): Promise<void> {
    if (this.runtime.listSkills === undefined) {
      await this.reply(message.messageId, '当前 DSH 环境不支持技能目录。')
      return
    }
    try {
      const binding = this.store.get(message.chatId)
      const cwd = binding?.cwd ?? await this.comparableDefaultCwd()
      const skills = await this.runtime.listSkills({
        ...(binding?.sessionId === undefined ? {} : { sessionId: binding.sessionId }),
        cwd,
      })
      if (skills.length === 0) {
        await this.reply(message.messageId, '当前会话/项目没有可用的用户技能。')
        return
      }
      if (this.messaging.replyCard !== undefined) {
        const scopeLabel = binding?.sessionId === undefined
          ? `当前项目（${cwd}）`
          : '当前会话 / 项目'
        await this.messaging.replyCard(message.messageId, buildSkillListCard({ skills, scopeLabel }))
        return
      }
      const lines = ['当前可用技能：']
      for (const skill of skills.slice(0, 30)) {
        lines.push(`- /${skill.name} — ${skill.description}`)
      }
      lines.push('发送 /skill <名称> [要求] 使用技能。')
      await this.reply(message.messageId, lines.join('\n'))
    } catch (error) {
      await this.reply(message.messageId, `❌ 获取技能列表失败：${errorMessage(error)}`)
    }
  }

  private async handleTeam(message: IncomingMessage, action?: 'on' | 'off'): Promise<void> {
    if (this.runtime.setAgentTeamEnabled === undefined) {
      await this.reply(message.messageId, '当前 DSH 环境未提供智能体团队服务（agentTeams）。')
      return
    }
    const binding = this.store.get(message.chatId)
    if (binding?.sessionId === undefined) {
      await this.reply(message.messageId, '当前还没有会话。请先发送一条消息或 /new 创建会话，再发送 /team on 开启智能体团队。')
      return
    }
    try {
      const agent = await this.runtime.resumeAgent(binding.sessionId)
      const owner = this.sessionOwners.get(agent.id)
      if (owner !== undefined && owner !== message.chatId) {
        await this.reply(message.messageId, SESSION_OWNED_TEXT)
        return
      }
      if (action === undefined) {
        const enabled = this.runtime.isAgentTeamEnabled?.(agent)
        if (enabled === undefined) {
          await this.reply(message.messageId, '当前 DSH 环境未提供智能体团队状态（agentTeams）。')
          return
        }
        await this.reply(
          message.messageId,
          `智能体团队协作：${enabled ? '已开启' : '未开启'}。\n发送 /team on 开启，或 /team off 关闭（仅影响当前会话）。`,
        )
        return
      }
      const enabled = await this.runtime.setAgentTeamEnabled(agent, action === 'on')
      await this.reply(
        message.messageId,
        enabled
          ? '✅ 已开启当前会话的智能体团队协作。后续回合模型可使用团队任务板与队友工具；设置会随会话持久化。'
          : '✅ 已关闭当前会话的智能体团队协作。已存在的子代理与任务记录仍保留，后续步骤不再显示团队工具。',
      )
      this.requestConsoleUpdate(message.chatId)
    } catch (error) {
      await this.reply(message.messageId, `❌ 切换智能体团队失败：${errorMessage(error)}`)
    }
  }

  private async handleSkillInvoke(
    message: IncomingMessage,
    skillName: string,
    request: string | undefined,
  ): Promise<void> {
    if (this.runtime.listSkills === undefined) {
      await this.reply(message.messageId, '当前 DSH 环境不支持技能目录。')
      return
    }
    const normalizedName = skillName.trim().replace(/^\//, '')
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(normalizedName)) {
      await this.reply(message.messageId, `❌ 技能名称无效：${skillName}。发送 /skills 查看可用技能。`)
      return
    }
    try {
      const binding = this.store.get(message.chatId)
      const cwd = binding?.cwd ?? await this.comparableDefaultCwd()
      const skills = await this.runtime.listSkills({
        ...(binding?.sessionId === undefined ? {} : { sessionId: binding.sessionId }),
        cwd,
      })
      const lowerName = normalizedName.toLowerCase()
      let skill = skills.find(item => item.name.toLowerCase() === lowerName)
      if (skill === undefined) {
        const candidates = skills.filter(item => item.name.toLowerCase().startsWith(lowerName))
        if (candidates.length === 1) {
          skill = candidates[0]
        } else if (candidates.length > 1) {
          await this.reply(
            message.messageId,
            `❌ 技能名 \`${normalizedName}\` 匹配到多个技能：${candidates.map(item => `\`/${item.name}\``).join('、')}。请使用更完整的名称/前缀，或发送 /skills 点击技能下方的「使用此技能」。`,
          )
          return
        }
      }
      if (skill === undefined) {
        await this.reply(
          message.messageId,
          `❌ 未找到名为 \`${normalizedName}\` 的可用技能。发送 /skills 查看当前可用技能。`,
        )
        return
      }
      // DSH's skill loader injects a skill's instructions when a claimed user
      // message contains the `/<name>` token; later text becomes the request.
      const promptText = `/${skill.name}${request === undefined || request.length === 0 ? '' : ` ${request}`}`
      this.enqueue(message, promptText)
    } catch (error) {
      await this.reply(message.messageId, `❌ 加载技能失败：${errorMessage(error)}`)
    }
  }

  /**
   * Card callback `skill:use`: remember a skill choice for this chat and turn
   * the user's next text message into the explicit `/<skill> <requirement>` prompt.
   */
  async handleSkillPick(chatId: string, skillName: string): Promise<{ ok: boolean; message: string }> {
    if (this.shuttingDown) return { ok: false, message: '插件正在卸载，暂时不能选择技能。' }
    if (this.runtime.listSkills === undefined) {
      return { ok: false, message: '当前 DSH 环境不支持技能目录。' }
    }
    const normalizedName = skillName.trim().replace(/^\//, '')
    try {
      const binding = this.store.get(chatId)
      const cwd = binding?.cwd ?? await this.comparableDefaultCwd()
      const skills = await this.runtime.listSkills({
        ...(binding?.sessionId === undefined ? {} : { sessionId: binding.sessionId }),
        cwd,
      })
      const skill = skills.find(item => item.name === normalizedName)
        ?? skills.find(item => item.name.toLowerCase() === normalizedName.toLowerCase())
      if (skill === undefined) {
        return { ok: false, message: `❌ 未找到名为 \`${normalizedName}\` 的可用技能。发送 /skills 查看当前可用技能。` }
      }
      this.pendingSkillByChat.set(chatId, skill.name)
      return {
        ok: true,
        message: `✅ 已选择技能 \`/${skill.name}\`。\n请发送你的具体要求，我会把下一条消息作为 /${skill.name} <要求> 执行；发送 /cancel 取消。`,
      }
    } catch (error) {
      return { ok: false, message: `❌ 选择技能失败：${errorMessage(error)}` }
    }
  }

  private async handlePair(message: IncomingMessage, code: string): Promise<void> {
    if (this.pairing === undefined) {
      await this.reply(message.messageId, '当前插件未启用配对功能。')
      return
    }
    if (!/^\d{6}$/.test(code)) {
      await this.reply(message.messageId, '❌ 配对码应为 6 位数字。请在 DSH 插件配置页生成配对码。')
      return
    }
    const outcome = await this.pairing.attempt(message.senderOpenId, message.chatId, code)
    if (outcome.ok) {
      await this.reply(
        message.messageId,
        '✅ 绑定成功！此飞书账号现在可以使用 dsh-feishu-link。\n发送 /projects 选择项目，或直接发消息开始对话。',
      )
      this.requestConsoleUpdate(message.chatId)
      await this.sendWelcomeOnce(message.chatId)
      return
    }
    if (outcome.reason === 'locked') {
      await this.reply(message.messageId, '❌ 配对码连续输错次数过多，已作废。请在 DSH 插件配置页重新生成。')
    } else if (outcome.reason === 'inactive') {
      await this.reply(message.messageId, '❌ 当前没有有效的配对码，请在 DSH 插件配置页生成。')
    } else {
      await this.reply(message.messageId, '❌ 配对码不正确或已过期，请核对后重试。')
    }
  }

  private async handleProjects(message: IncomingMessage): Promise<void> {
    try {
      const { visible } = await this.visibleWorkspaces()
      const binding = this.store.get(message.chatId)
      const fallbackCwd = binding?.cwd ?? await this.comparableDefaultCwd()
      const currentWorkspaceId = binding?.workspaceId
        ?? visible.find(workspace => samePath(workspace.path, fallbackCwd))?.id
      const card = buildProjectListCard({
        projects: visible.map(workspace => ({
          id: workspace.id, title: workspace.title, path: workspace.path,
        })),
        ...(currentWorkspaceId === undefined ? {} : { currentWorkspaceId }),
      })
      if (this.messaging.replyCard !== undefined) {
        await this.messaging.replyCard(message.messageId, card)
      } else {
        await this.reply(
          message.messageId,
          ['DSH 项目：', ...visible.map(workspace => `- ${workspace.title} (${workspace.id}) · ${workspace.path}`)].join('\n'),
        )
      }
    } catch (error) {
      await this.reply(message.messageId, `❌ 获取项目列表失败：${errorMessage(error)}`)
    }
  }

  /** Card callback: return the current project picker without changing the binding. */
  async handleProjectsView(chatId: string): Promise<Record<string, unknown>> {
    const { visible } = await this.visibleWorkspaces()
    const binding = this.store.get(chatId)
    const fallbackCwd = binding?.cwd ?? await this.comparableDefaultCwd()
    const currentWorkspaceId = binding?.workspaceId
      ?? visible.find(workspace => samePath(workspace.path, fallbackCwd))?.id
    return buildProjectListCard({
      projects: visible.map(workspace => ({
        id: workspace.id, title: workspace.title, path: workspace.path,
      })),
      ...(currentWorkspaceId === undefined ? {} : { currentWorkspaceId }),
    })
  }

  /** Card callback: bind the chat to a workspace, auto-selecting its most recent session when present. */
  async handleWorkspaceSwitch(chatId: string, workspaceId: string): Promise<{ ok: boolean; message: string }> {
    if (this.shuttingDown) return { ok: false, message: '插件正在卸载，暂时不能切换项目。' }
    if (this.busy(chatId)) return { ok: false, message: BUSY_TEXT }
    let result: { ok: boolean; message: string } = { ok: false, message: '切换项目未完成。' }
    await this.enqueueCommand(chatId, async () => {
      try {
        const { all, visible } = await this.visibleWorkspaces()
        const workspace = visible.find(item => item.id === workspaceId)
        if (workspace === undefined) {
          result = { ok: false, message: '该项目不存在或不在允许的 workspace 内。' }
          return
        }
        const roots = all.map(item => item.path)
        const cwd = await this.workspacePolicy.resolve(workspace.path, roots)
        const candidates = (await this.runtime.listSessions())
          .filter(session => this.sessionInWorkspace(session, workspace)
            && session.blank !== true && session.archived !== true)
          .sort((a, b) => b.updatedAt - a.updatedAt)
        const latest = candidates[0]
        if (latest !== undefined) {
          await this.runtime.attachSessionToWorkspace?.(latest.sessionId, latest.cwd ?? cwd).catch(() => undefined)
          await this.store.put(chatId, {
            workspaceId: workspace.id,
            sessionId: latest.sessionId,
            cwd: latest.cwd === undefined ? cwd : await this.resolveAllowedPath(latest.cwd),
            updatedAt: this.now(),
          })
            this.runtime.setApprovalBinding?.(chatId, latest.sessionId)
            this.requestConsoleUpdate(chatId)
            this.stopRunningWatch(chatId, '已切换会话，停止同步上一个会话的进度。')
            this.watchRunningSession(chatId, latest.sessionId)
            await this.sendWelcomeOnce(chatId)
            const title = latest.title ?? latest.sessionId
          result = {
            ok: true,
            message: `✅ 已切换到项目 ${workspace.title}\n当前会话：${title}\nSession: ${latest.sessionId}\n如需全新对话，直接发送 /new。`,
          }
        } else {
          await this.store.put(chatId, {
            workspaceId: workspace.id,
            cwd,
            updatedAt: this.now(),
          })
            this.runtime.setApprovalBinding?.(chatId, undefined)
            this.requestConsoleUpdate(chatId)
            this.stopRunningWatch(chatId, '已切换项目，停止同步上一个会话的进度。')
            result = {
            ok: true,
            message: `✅ 已切换到项目 ${workspace.title}\n该项目还没有会话；下一条消息会在项目中新建标准 DSH 会话。`,
          }
        }
      } catch (error) {
        result = { ok: false, message: errorMessage(error) }
      }
    })
    return result
  }

  /** Card callback: switch this chat to a project and prepare a fresh session for its next message. */
  async handleWorkspaceNew(chatId: string, workspaceId: string): Promise<{ ok: boolean; message: string }> {
    if (this.shuttingDown) return { ok: false, message: '插件正在卸载，暂时不能切换项目。' }
    if (this.busy(chatId)) return { ok: false, message: BUSY_TEXT }
    let result: { ok: boolean; message: string } = { ok: false, message: '切换项目未完成。' }
    await this.enqueueCommand(chatId, async () => {
      try {
        const { all, visible } = await this.visibleWorkspaces()
        const workspace = visible.find(item => item.id === workspaceId)
        if (workspace === undefined) {
          result = { ok: false, message: '该项目不存在或不在允许的 workspace 内。' }
          return
        }
        const roots = all.map(item => item.path)
        const cwd = await this.workspacePolicy.resolve(workspace.path, roots)
        await this.store.put(chatId, {
          workspaceId: workspace.id,
          cwd,
          updatedAt: this.now(),
        })
        this.runtime.setApprovalBinding?.(chatId, undefined)
        this.requestConsoleUpdate(chatId)
        this.stopRunningWatch(chatId, '已准备新会话，停止同步上一个会话的进度。')
        result = {
          ok: true,
          message: `✅ 已切换到项目 ${workspace.title}\n已准备全新会话；发送下一条消息时会在该项目中创建标准 DSH 会话。`,
        }
      } catch (error) {
        result = { ok: false, message: errorMessage(error) }
      }
    })
    return result
  }

  /** Card callback: return a project's session picker without changing the chat binding. */
  async handleWorkspaceView(chatId: string, workspaceId: string): Promise<{ ok: boolean; message?: string; card?: Record<string, unknown> }> {
    try {
      const { visible } = await this.visibleWorkspaces()
      const workspace = visible.find(item => item.id === workspaceId)
      if (workspace === undefined) return { ok: false, message: '该项目不存在或不在允许的 workspace 内。' }
      const data = await this.sessionCardData(chatId, { workspaceId })
      return { ok: true, card: buildSessionListCard(this.sessionPickerState(data)) }
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  }

  /** Card callback and /use: atomically bind workspace/session/cwd after path validation. */
  async handleSessionSwitch(chatId: string, sessionId: string): Promise<{ ok: boolean; message: string }> {
    if (this.shuttingDown) return { ok: false, message: '插件正在卸载，暂时不能切换会话。' }
    if (this.busy(chatId)) return { ok: false, message: BUSY_TEXT }
    let result: { ok: boolean; message: string } = { ok: false, message: '切换会话未完成。' }
    await this.enqueueCommand(chatId, async () => {
      result = await this.performSessionSwitch(chatId, sessionId)
    })
    return result
  }

  private async performSessionSwitch(chatId: string, sessionId: string): Promise<{ ok: boolean; message: string }> {
    try {
      const { all, visible } = await this.visibleWorkspaces()
      const roots = all.map(item => item.path)
      const summary = (await this.runtime.listSessions()).find(session => session.sessionId === sessionId)
      let cwdCandidate = summary?.cwd
      if (cwdCandidate === undefined) {
        const agent = await this.runtime.resumeAgent(sessionId)
        if (agent.cwd === undefined || agent.cwd.trim().length === 0) {
          throw new Error('该会话没有记录工作目录')
        }
        cwdCandidate = agent.cwd
      }
      if (cwdCandidate === undefined) throw new Error('该会话没有记录工作目录')
      const cwd = await this.workspacePolicy.resolve(cwdCandidate, roots)
      const owner = this.sessionOwners.get(sessionId)
      if (owner !== undefined && owner !== chatId) {
        return { ok: false, message: SESSION_OWNED_TEXT }
      }
      let workspace = visible.find(item => item.id === summary?.workspaceId)
      if (workspace === undefined) workspace = visible.find(item => samePath(item.path, cwd))
      if (workspace === undefined) {
        const registryList = all.find(item => samePath(item.path, cwd))
        workspace = registryList === undefined ? await this.runtime.ensureWorkspace?.(cwd) : registryList
      }
      await this.store.put(chatId, {
        sessionId,
        cwd,
        ...(workspace === undefined ? {} : { workspaceId: workspace.id }),
        updatedAt: this.now(),
      })
      await this.runtime.attachSessionToWorkspace?.(sessionId, cwd).catch(() => undefined)
      this.runtime.setApprovalBinding?.(chatId, sessionId)
      this.requestConsoleUpdate(chatId)
      this.stopRunningWatch(chatId, '已切换会话，停止同步上一个会话的进度。')
      this.watchRunningSession(chatId, sessionId)
      await this.sendWelcomeOnce(chatId)
      const title = summary?.title ?? sessionId
      return {
        ok: true,
        message: `✅ 已切换到会话 ${title}\nSession: ${sessionId}\n工作目录: ${cwd}${workspace === undefined ? '' : `\n项目: ${workspace.title}`}`,
      }
    } catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  }

  private async handleTasks(message: IncomingMessage): Promise<void> {
    if (this.taskManager === undefined) {
      await this.reply(message.messageId, '任务跟踪未启用。')
      return
    }
    const tasks = this.taskManager.listRecent(10, message.chatId)
    if (tasks.length === 0) {
      await this.reply(message.messageId, '暂无任务记录。')
      return
    }
    const now = this.now()
    const lines = ['最近任务：']
    for (const task of tasks) {
      const summary = (task.summary ?? task.error ?? task.prompt).replace(/\s+/g, ' ').slice(0, 80)
      lines.push(
        `${task.taskId} · ${TASK_STATUS_LABELS[task.status]} · ${durationText(task, now)} · ${summary}`,
      )
    }
    lines.push('发送 /task <taskId> 查看任务详情。')
    await this.reply(message.messageId, lines.join('\n'))
  }

  private async handleTask(message: IncomingMessage, taskId: string): Promise<void> {
    if (this.taskManager === undefined) {
      await this.reply(message.messageId, '任务跟踪未启用。')
      return
    }
    const task = this.taskManager.get(taskId)
    if (task === undefined || task.chatId !== message.chatId) {
      await this.reply(message.messageId, `未找到任务 ${taskId}。`)
      return
    }
    const lines = [
      `任务：${task.taskId}`,
      `状态：${TASK_STATUS_LABELS[task.status]}`,
      `会话：${task.sessionId}`,
      `创建：${new Date(task.createdAt).toISOString()}`,
      `耗时：${durationText(task, this.now())}`,
      `请求：${task.prompt}`,
    ]
    if (task.feishuTaskGuid !== undefined) {
      lines.push(`飞书任务：https://applink.feishu.cn/client/todo/detail?guid=${encodeURIComponent(task.feishuTaskGuid)}`)
    }
    if (task.summary !== undefined) lines.push(`摘要：${task.summary}`)
    if (task.error !== undefined) lines.push(`错误：${task.error}`)
    await this.reply(message.messageId, lines.join('\n'))
  }

  private async reactBestEffort(messageId: string): Promise<void> {
    try {
      await this.messaging.reactOnIt(messageId)
    } catch (error) {
      this.logger.warn(`feishu-bridge: receipt reaction failed: ${errorMessage(error)}`)
    }
  }

  private async reply(messageId: string, text: string): Promise<void> {
    try {
      await this.messaging.replyText(messageId, text)
    } catch (error) {
      this.logger.error(`feishu-bridge: failed to send reply: ${errorMessage(error)}`)
    }
  }
}
