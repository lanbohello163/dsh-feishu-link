import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionRouter, type AgentRuntime, type ModelOffer, type PromptObserver, type PromptProgress, type RoutedAgent, type RunningWatch } from '../src/router/session-router.js'
import { WorkspacePolicy } from '../src/router/workspace-policy.js'
import { TaskManager } from '../src/tasks/task-manager.js'
import { FeishuTaskSync } from '../src/tasks/feishu-task-sync.js'
import type { DiagnosticReport, DiagnosticsPort } from '../src/diagnostics.js'
import type {
  BindingRecord,
  AgentSkillSummary,
  ConnectionState,
  IncomingAttachment,
  IncomingMessage,
  PromptOutcome,
  SessionSummary,
  TaskRecord,
  WorkspaceSummary,
} from '../src/types.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

async function until(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('until timed out')
    await new Promise(resolve => setImmediate(resolve))
  }
}

class FakeRuntime implements AgentRuntime {
  agents = new Map<string, RoutedAgent>()
  nextId = 0
  promptCalls: Array<{ agentId: string; text: string; context: { chatId: string; messageId: string } }> = []
  promptHandler?: (agent: RoutedAgent, text: string, observer?: PromptObserver) => Promise<PromptOutcome> | PromptOutcome
  cancelled: string[] = []
  steers: Array<{ agentId: string; text: string }> = []
  workspaces: WorkspaceSummary[] = []
  sessions: SessionSummary[] = []
  skills: AgentSkillSummary[] = []
  skillCalls: Array<{ sessionId?: string; cwd?: string }> = []
  teamEnabled = false
  teamCalls: Array<{ agentId: string; enabled: boolean }> = []
  modelOffers: ModelOffer[] = []
  selectedModels: Array<{ agentId: string; provider: string; model: string }> = []
  createCalls: Array<{ cwd: string; workspaceId?: string }> = []
  seed(): RoutedAgent {
    const agent: RoutedAgent = {
      id: `session-${++this.nextId}`, status: 'idle', cwd: root, model: { current: () => undefined },
    }
    this.agents.set(agent.id, agent)
    return agent
  }
  async createAgent(cwd: string, workspaceId?: string): Promise<RoutedAgent> {
    this.createCalls.push({ cwd, ...(workspaceId === undefined ? {} : { workspaceId }) })
    const agent: RoutedAgent = {
      id: `session-${++this.nextId}`, status: 'idle', cwd, model: { current: () => undefined },
    }
    this.agents.set(agent.id, agent)
    this.sessions.push({
      sessionId: agent.id, cwd, updatedAt: Date.now(), running: false,
      ...(workspaceId === undefined ? {} : { workspaceId }),
    })
    return agent
  }
  async listWorkspaces(): Promise<WorkspaceSummary[]> { return this.workspaces }
  async ensureWorkspace(cwd: string, title?: string): Promise<WorkspaceSummary | undefined> {
    const existing = this.workspaces.find(workspace => workspace.path === cwd)
    if (existing) return existing
    const workspace = { id: `ws_${this.workspaces.length + 1}`, title: title ?? cwd, path: cwd }
    this.workspaces.push(workspace)
    return workspace
  }
  async resumeAgent(id: string): Promise<RoutedAgent> {
    const agent = this.agents.get(id)
    if (!agent) throw new Error('missing')
    return agent
  }
  getLiveAgent(id: string) { return this.agents.get(id) }
  async prompt(agent: RoutedAgent, text: string, context: { chatId: string; messageId: string }, observer?: PromptObserver): Promise<PromptOutcome> {
    this.promptCalls.push({ agentId: agent.id, text, context })
    return await (this.promptHandler?.(agent, text, observer) ?? { kind: 'completed', text: `echo:${text}` })
  }
  async steer(agent: RoutedAgent, text: string): Promise<void> { this.steers.push({ agentId: agent.id, text }) }
  async cancel(agent: RoutedAgent): Promise<void> { this.cancelled.push(agent.id) }
  async selectModel(agent: RoutedAgent, provider: string, model: string): Promise<void> {
    this.selectedModels.push({ agentId: agent.id, provider, model })
  }
  async listModels(): Promise<ModelOffer[]> { return this.modelOffers }
  async listSessions() { return this.sessions }
  async listSkills(options: { sessionId?: string; cwd?: string } = {}) {
    this.skillCalls.push(options)
    return this.skills
  }
  isAgentTeamEnabled() { return this.teamEnabled }
  async setAgentTeamEnabled(agent: RoutedAgent, enabled: boolean) {
    this.teamCalls.push({ agentId: agent.id, enabled })
    this.teamEnabled = enabled
    return enabled
  }
  observeHandler?: (agent: RoutedAgent, observer?: PromptObserver) => RunningWatch | undefined
  observeRunning(agent: RoutedAgent, observer?: PromptObserver): RunningWatch | undefined {
    return this.observeHandler?.(agent, observer)
  }
}

class RichMessaging {
  state: ConnectionState = 'connected'
  replies: Array<{ messageId: string; text: string }> = []
  reactions: string[] = []
  replyCards: Array<{ messageId: string; card: Record<string, unknown> }> = []
  patches: Array<{ messageId: string; card: Record<string, unknown> }> = []
  chats: Array<{ chatId: string; text: string }> = []
  cards: Array<{ chatId: string; card: Record<string, unknown> }> = []
  files: Array<{ messageId: string; fileName: string; buffer: Buffer }> = []
  images: Array<{ messageId: string; fileName: string; buffer: Buffer }> = []
  downloads: Array<{ messageId: string; attachment: IncomingAttachment; destination: string; content: string }> = []
  connectionState() { return this.state }
  async replyText(messageId: string, text: string) { this.replies.push({ messageId, text }) }
  async reactOnIt(messageId: string) { this.reactions.push(messageId) }
  async replyCard(messageId: string, card: Record<string, unknown>) {
    this.replyCards.push({ messageId, card })
    return 'om_card_1'
  }
  async patchCard(messageId: string, card: Record<string, unknown>) { this.patches.push({ messageId, card }) }
  async sendTextToChat(chatId: string, text: string) { this.chats.push({ chatId, text }) }
  async sendCardToChat(chatId: string, card: Record<string, unknown>) {
    this.cards.push({ chatId, card })
    return `om_chat_card_${this.cards.length}`
  }
  async sendFile(messageId: string, content: Buffer, fileName: string) {
    this.files.push({ messageId, fileName, buffer: content })
  }
  async sendImage(messageId: string, content: Buffer, fileName: string) {
    this.images.push({ messageId, fileName, buffer: content })
  }
  async downloadMedia(messageId: string, attachment: IncomingAttachment, destination: string) {
    const content = `downloaded:${attachment.fileKey}`
    this.downloads.push({ messageId, attachment, destination, content })
    const { mkdir, writeFile } = await import('node:fs/promises')
    await mkdir(join(destination, '..'), { recursive: true })
    await writeFile(destination, content)
  }
}

let base: string
let root: string
let other: string
let empty: string

function message(id: string, text: string, extra: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    eventId: `evt-${id}`, messageId: id, chatId: 'chat-1', chatType: 'p2p',
    senderOpenId: 'ou_owner', messageType: 'text', text, ...extra,
  }
}

class MemoryTaskStore {
  records = new Map<string, TaskRecord>()
  get(id: string) { return this.records.get(id) }
  async put(id: string, task: TaskRecord) { this.records.set(id, task) }
  list() { return [...this.records.values()] }
}

function setup(store = new Map<string, BindingRecord>(), extras: {
  taskManager?: TaskManager
  feishuTasks?: FeishuTaskSync
  notifyThresholdMs?: number
  allowedWorkspaces?: string[]
  welcomeStore?: { has(chatId: string): boolean; mark(chatId: string): Promise<void> | void }
  diagnostics?: DiagnosticsPort
  streaming?: boolean
  autoSendFiles?: boolean
} = {}) {
  const runtime = new FakeRuntime()
  const messaging = new RichMessaging()
  const router = new SessionRouter({
    runtime, messaging,
    store: {
      get: (chatId: string) => store.get(chatId),
      put: async (chatId: string, binding: BindingRecord) => { store.set(chatId, binding) },
    },
    workspacePolicy: new WorkspacePolicy({ defaultCwd: root, allowedWorkspaces: extras.allowedWorkspaces }),
    defaultCwd: root,
    streaming: extras.streaming ?? true,
    streamThrottleMs: 5,
    ...(extras.taskManager === undefined ? {} : { taskManager: extras.taskManager }),
    ...(extras.feishuTasks === undefined ? {} : { feishuTasks: extras.feishuTasks }),
    ...(extras.notifyThresholdMs === undefined ? {} : { notifyThresholdMs: extras.notifyThresholdMs }),
    ...(extras.welcomeStore === undefined ? {} : { welcomeStore: extras.welcomeStore }),
    ...(extras.diagnostics === undefined ? {} : { diagnostics: extras.diagnostics }),
    ...(extras.autoSendFiles === undefined ? {} : { autoSendFiles: extras.autoSendFiles }),
    logger: { info() {}, warn() {}, error() {} },
  })
  return { router, runtime, messaging, store }
}

describe('SessionRouter M2 streaming and media', () => {
  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'feishu-bridge-m2-'))
    root = await mkdir(join(base, 'root'), { recursive: true }).then(() => realpath(join(base, 'root')))
    other = await mkdir(join(base, 'other'), { recursive: true }).then(() => realpath(join(base, 'other')))
    empty = await mkdir(join(base, 'empty'), { recursive: true }).then(() => realpath(join(base, 'empty')))
  })
  afterAll(async () => { await rm(base, { recursive: true, force: true }) })

  it('creates a running card, streams progress into it, and finishes without a duplicate text reply', async () => {
    const { router, runtime, messaging } = setup()
    runtime.promptHandler = async (_agent, _text, observer) => {
      observer?.onUpdate?.({
        answer: '中间回答', reasoning: '先思考', tools: [{ id: 'c1', name: 'bash', summary: 'ls', status: 'running' }],
      })
      return { kind: 'completed', text: '最终回答' }
    }
    await router.handleMessage(message('om_1', '你好'))
    await router.whenIdle('chat-1')

    expect(messaging.replyCards).toHaveLength(1)
    expect(JSON.stringify(messaging.replyCards[0]!.card)).toContain('运行中')
    expect(messaging.patches.length).toBeGreaterThanOrEqual(1)
    const finalCard = JSON.stringify(messaging.patches.at(-1)!.card)
    expect(finalCard).toContain('已完成')
    expect(finalCard).toContain('最终回答')
    expect(finalCard).toContain('先思考')
    expect(finalCard).toContain('bash')
    expect(messaging.replies).toHaveLength(0)
  })

  it('sends long answers as a markdown file while truncating the card', async () => {
    const { router, runtime, messaging } = setup()
    const longAnswer = '长'.repeat(7_000)
    runtime.promptHandler = () => ({ kind: 'completed', text: longAnswer })
    await router.handleMessage(message('om_long', '写长一点'))
    await router.whenIdle('chat-1')

    expect(messaging.files).toHaveLength(1)
    expect(messaging.files[0]!.fileName).toBe('dsh-reply.md')
    expect(messaging.files[0]!.buffer.toString('utf8')).toBe(longAnswer)
    const finalCard = JSON.stringify(messaging.patches.at(-1)!.card)
    expect(finalCard).toContain('回答已截断')
    expect(finalCard).toContain('完整回答已作为文件发送')
  })

  it('downloads image/file attachments into the session inbox and passes their local paths to the Agent', async () => {
    const { router, runtime, messaging } = setup()
    await router.handleMessage(message('om_media', '请分析这两个附件', {
      messageType: 'file',
      attachments: [
        { kind: 'image', fileKey: 'img1', fileName: 'shot.png' },
        { kind: 'file', fileKey: 'file1', fileName: '../app.log' },
      ],
    }))
    await router.whenIdle('chat-1')

    expect(messaging.downloads).toHaveLength(2)
    expect(messaging.downloads[0]!.destination).toContain(join('.dsh-feishu-inbox', 'om_media'))
    expect(messaging.downloads[1]!.destination).not.toContain('..')
    expect(runtime.promptCalls).toHaveLength(1)
    const prompt = runtime.promptCalls[0]!.text
    expect(prompt).toContain('请分析这两个附件')
    expect(prompt).toContain('shot.png')
    expect(prompt).toContain('app.log')
    expect(prompt).toContain(messaging.downloads[0]!.destination)
    await expect(readFile(messaging.downloads[1]!.destination, 'utf8')).resolves.toContain('downloaded:file1')
  })

  it('cancels the active turn from a card stop button and lets the card update to interrupted', async () => {
    const { router, runtime, messaging, store } = setup()
    const gate = deferred<PromptOutcome>()
    const started = deferred<void>()
    runtime.promptHandler = async () => {
      started.resolve()
      return await gate.promise
    }
    await router.handleMessage(message('om_1', '长任务'))
    await started.promise
    const cancelled = router.handleCardStop('chat-1')
    expect(await cancelled).toBe(true)
    expect(runtime.cancelled).toEqual(['session-1'])
    gate.resolve({ kind: 'cancelled' })
    await router.whenIdle('chat-1')
    expect(JSON.stringify(messaging.patches.at(-1)!.card)).toContain('已中断')

    const created = await router.handleCardNew('chat-1')
    expect(created.ok).toBe(true)
    expect(store.get('chat-1')?.sessionId).toBe('session-2')
  })

  it('persists task status and sends a proactive summary card for long/finalized tasks', async () => {
    const taskStore = new MemoryTaskStore()
    const taskManager = new TaskManager({ store: taskStore, now: () => 1_000 })
    const { router, runtime, messaging } = setup(new Map(), { taskManager, notifyThresholdMs: 0, streaming: false })
    runtime.promptHandler = () => ({ kind: 'completed', text: '长任务最终结果' })

    await router.handleMessage(message('om_tracked', '请处理这个长任务'))
    await router.whenIdle('chat-1')

    expect(taskManager.get('T-1000')).toMatchObject({
      status: 'done', chatId: 'chat-1', sessionId: 'session-1', prompt: '请处理这个长任务',
      summary: '长任务最终结果',
    })
    expect(taskManager.get('T-1000')?.finishedAt).toBeTypeOf('number')
    expect(messaging.cards).toHaveLength(1)
    const notification = JSON.stringify(messaging.cards[0]!.card)
    expect(notification).toContain('T-1000')
    expect(notification).toContain('任务完成')
    expect(notification).toContain('长任务最终结果')
  })

  it('does not send a second completion-notification card when the streaming card already shows the result', async () => {
    const taskManager = new TaskManager({ store: new MemoryTaskStore(), now: () => 1_000 })
    const { router, runtime, messaging } = setup(new Map(), { taskManager, notifyThresholdMs: 0 })
    runtime.promptHandler = () => ({ kind: 'completed', text: '流式卡片里的最终结果' })

    await router.handleMessage(message('om_stream_final', '请处理这个长任务'))
    await router.whenIdle('chat-1')

    expect(taskManager.get('T-1000')).toMatchObject({ status: 'done', summary: '流式卡片里的最终结果' })
    expect(messaging.cards).toHaveLength(0)
    expect(messaging.replyCards.length).toBeGreaterThan(0)
    expect(JSON.stringify(messaging.patches.at(-1)?.card ?? {})).toContain('流式卡片里的最终结果')
  })

  it('handles /tasks and /task detail commands, including failed tasks', async () => {
    const taskManager = new TaskManager({ store: new MemoryTaskStore() })
    const { router, runtime, messaging } = setup(new Map(), { taskManager })
    runtime.promptHandler = () => ({ kind: 'completed', text: 'first result' })
    await router.handleMessage(message('om_1', 'first task'))
    await router.whenIdle('chat-1')
    runtime.promptHandler = () => ({ kind: 'failed', message: 'model unavailable' })
    await router.handleMessage(message('om_2', 'second task'))
    await router.whenIdle('chat-1')

    await router.handleMessage(message('om_list', '/tasks'))
    const list = messaging.replies.find(reply => reply.messageId === 'om_list')!.text
    expect(list).toContain('T-1001')
    expect(list).toContain('T-1000')
    expect(list).toContain('失败')
    expect(list).toContain('first result')

    await router.handleMessage(message('om_detail', '/task T-1001'))
    const detail = messaging.replies.find(reply => reply.messageId === 'om_detail')!.text
    expect(detail).toContain('second task')
    expect(detail).toContain('model unavailable')
    expect(detail).toContain('失败')

    await router.handleMessage(message('om_missing', '/task T-9999'))
    expect(messaging.replies.find(reply => reply.messageId === 'om_missing')!.text).toContain('未找到')
  })

  it('/projects and its /ws alias return a project picker card filtered by the strict workspace policy', async () => {
    const { router, runtime, messaging } = setup()
    runtime.workspaces = [
      { id: 'ws_root', title: 'root-project', path: root },
      { id: 'ws_other', title: 'other-project', path: other },
    ]
    await router.handleMessage(message('om_projects', '/projects'))
    const firstCard = JSON.stringify(messaging.replyCards.at(-1)!.card)
    expect(firstCard).toContain('root-project')
    expect(firstCard).toContain('other-project')
    expect(firstCard).toContain('project:switch')
    expect(firstCard).toContain('project:sessions')

    await router.handleMessage(message('om_ws', '/ws'))
    expect(JSON.stringify(messaging.replyCards.at(-1)!.card)).toContain('other-project')

    const strict = setup(new Map(), { allowedWorkspaces: [root] })
    strict.runtime.workspaces = runtime.workspaces
    await strict.router.handleMessage(message('om_strict', '/projects'))
    const strictCard = JSON.stringify(strict.messaging.replyCards.at(-1)!.card)
    expect(strictCard).toContain('root-project')
    expect(strictCard).not.toContain('other-project')
    expect(strictCard).not.toContain('ws_other')
  })

  it('switching to a project with history binds its most recently active session, without changing the old session', async () => {
    const store = new Map<string, BindingRecord>()
    store.set('chat-1', { sessionId: 'old-session', workspaceId: 'ws_root', cwd: root, updatedAt: 1 })
    const { router, runtime, messaging } = setup(store)
    runtime.workspaces = [
      { id: 'ws_root', title: 'root-project', path: root },
      { id: 'ws_other', title: 'other-project', path: other },
    ]
    runtime.sessions = [
      { sessionId: 'archived-newer', title: 'archived newer', cwd: other, workspaceId: 'ws_other', updatedAt: 500, running: false, archived: true },
      { sessionId: 'older', title: 'older', cwd: other, workspaceId: 'ws_other', updatedAt: 100, running: false },
      { sessionId: 'newer', title: 'newer session', cwd: other, workspaceId: 'ws_other', updatedAt: 300, running: false },
    ]

    const result = await router.handleWorkspaceSwitch('chat-1', 'ws_other')

    expect(result.ok).toBe(true)
    expect(result.message).toContain('newer session')
    expect(store.get('chat-1')).toMatchObject({
      workspaceId: 'ws_other', sessionId: 'newer', cwd: other,
    })
    expect(runtime.promptCalls).toHaveLength(0)
    expect(runtime.agents.has('old-session')).toBe(false)
    expect(result.message).toContain('newer')
  })

  it('switching to an empty project leaves sessionId unbound and creates the standard session on the first message', async () => {
    const store = new Map<string, BindingRecord>()
    const { router, runtime } = setup(store)
    runtime.workspaces = [
      { id: 'ws_empty', title: 'empty-project', path: empty },
    ]

    const switched = await router.handleWorkspaceSwitch('chat-1', 'ws_empty')
    expect(switched.ok).toBe(true)
    expect(store.get('chat-1')).toMatchObject({ workspaceId: 'ws_empty', cwd: empty })
    expect(store.get('chat-1')?.sessionId).toBeUndefined()
    expect(runtime.createCalls).toHaveLength(0)

    await router.handleMessage(message('om_first', 'first in empty project'))
    await router.whenIdle('chat-1')

    expect(runtime.createCalls).toEqual([{ cwd: empty, workspaceId: 'ws_empty' }])
    expect(store.get('chat-1')).toMatchObject({ workspaceId: 'ws_empty', sessionId: 'session-1', cwd: empty })
    expect(runtime.promptCalls.at(-1)?.text).toBe('first in empty project')
  })

  it('the project "new session" button binds the project with no sessionId without creating an empty session', async () => {
    const store = new Map<string, BindingRecord>()
    store.set('chat-1', { sessionId: 'old-session', workspaceId: 'ws_root', cwd: root, updatedAt: 1 })
    const { router, runtime } = setup(store)
    runtime.workspaces = [
      { id: 'ws_root', title: 'root-project', path: root },
      { id: 'ws_other', title: 'other-project', path: other },
    ]
    runtime.sessions = [
      { sessionId: 'existing', title: 'Existing', workspaceId: 'ws_other', cwd: other, updatedAt: 300, running: false },
    ]

    const result = await router.handleWorkspaceNew('chat-1', 'ws_other')

    expect(result.ok).toBe(true)
    expect(store.get('chat-1')).toMatchObject({ workspaceId: 'ws_other', cwd: other })
    expect(store.get('chat-1')?.sessionId).toBeUndefined()
    expect(runtime.createCalls).toHaveLength(0)
    expect(runtime.promptCalls).toHaveLength(0)
  })

  it('/new without arguments creates the next standard session in the currently bound project', async () => {
    const store = new Map<string, BindingRecord>()
    store.set('chat-1', { workspaceId: 'ws_other', cwd: other, updatedAt: 1 })
    const { router, runtime, messaging } = setup(store)
    runtime.workspaces = [{ id: 'ws_other', title: 'other-project', path: other }]

    await router.handleMessage(message('om_new', '/new'))

    expect(runtime.createCalls).toEqual([{ cwd: other, workspaceId: 'ws_other' }])
    expect(store.get('chat-1')).toMatchObject({ workspaceId: 'ws_other', cwd: other, sessionId: 'session-1' })
    expect(messaging.replies.at(-1)?.text).toContain('other-project')
  })

  it('/sessions defaults to the current project, /sessions all lists global recent sessions, and titles/status are shown', async () => {
    const store = new Map<string, BindingRecord>()
    store.set('chat-1', { workspaceId: 'ws_root', sessionId: 'sRoot', cwd: root, updatedAt: 1 })
    const { router, runtime, messaging } = setup(store)
    runtime.workspaces = [
      { id: 'ws_root', title: 'root-project', path: root },
      { id: 'ws_other', title: 'other-project', path: other },
    ]
    runtime.sessions = [
      { sessionId: 'sRoot', title: 'Root task', workspaceId: 'ws_root', cwd: root, updatedAt: 100, running: false },
      { sessionId: 'sOtherOld', title: 'Other old', workspaceId: 'ws_other', cwd: other, updatedAt: 200, running: false },
      { sessionId: 'sOtherNew', title: 'Other running', workspaceId: 'ws_other', cwd: other, updatedAt: 300, running: true },
    ]

    await router.handleMessage(message('om_current', '/sessions'))
    const currentCard = JSON.stringify(messaging.replyCards.at(-1)!.card)
    expect(currentCard).toContain('Root task')
    expect(currentCard).toContain('项目 root-project 的最近会话')
    expect(currentCard).not.toContain('sOtherNew')
    expect(currentCard).toContain('session:use')
    expect(currentCard).toContain('project:list')

    await router.handleMessage(message('om_all', '/sessions all'))
    const globalCard = JSON.stringify(messaging.replyCards.at(-1)!.card)
    expect(globalCard).toContain('全局最近会话')
    expect(globalCard).toContain('Other running')
    expect(globalCard).toContain('运行中')
    expect(globalCard.indexOf('sOtherNew')).toBeLessThan(globalCard.indexOf('sOtherOld'))
    expect(globalCard.indexOf('sOtherOld')).toBeLessThan(globalCard.indexOf('sRoot'))
  })

  it('falls back to global recent sessions when defaultCwd has no registered project sessions', async () => {
    const { router, runtime, messaging } = setup()
    runtime.workspaces = [{ id: 'ws_other', title: 'other-project', path: other }]
    runtime.sessions = [
      { sessionId: 'sOther', title: 'Only other', workspaceId: 'ws_other', cwd: other, updatedAt: 400, running: false },
    ]
    await router.handleMessage(message('om_default', '/sessions'))
    const card = JSON.stringify(messaging.replyCards.at(-1)!.card)
    expect(card).toContain('全局最近会话')
    expect(card).toContain('Only other')
  })

  it('switching a session atomically binds workspace/session/cwd, rejects out-of-policy sessions, and /help is a card', async () => {
    const store = new Map<string, BindingRecord>()
    const { router, runtime, messaging } = setup(store, { allowedWorkspaces: [root] })
    runtime.workspaces = [
      { id: 'ws_root', title: 'root-project', path: root },
      { id: 'ws_other', title: 'other-project', path: other },
    ]
    runtime.sessions = [
      { sessionId: 'sOther', title: 'Other task', workspaceId: 'ws_other', cwd: other, updatedAt: 400, running: true },
      { sessionId: 'sRoot', title: 'Root task', workspaceId: 'ws_root', cwd: root, updatedAt: 100, running: false },
    ]

    const allowed = await router.handleSessionSwitch('chat-1', 'sRoot')
    expect(allowed.ok).toBe(true)
    expect(store.get('chat-1')).toMatchObject({
      workspaceId: 'ws_root', sessionId: 'sRoot', cwd: root,
    })

    const blocked = await router.handleSessionSwitch('chat-1', 'sOther')
    expect(blocked.ok).toBe(false)
    expect(blocked.message).toContain('允许')
    expect(store.get('chat-1')?.sessionId).toBe('sRoot')

    await router.handleMessage(message('om_help', '/help'))
    const helpCard = JSON.stringify(messaging.replyCards.at(-1)!.card)
    expect(helpCard).toContain('/projects')
    expect(helpCard).toContain('/sessions')
  })

  it('project session views and auto-switch use Workspace membership, not cwd-only legacy sessions', async () => {
    const store = new Map<string, BindingRecord>()
    store.set('chat-1', { sessionId: 'member-old', workspaceId: 'ws_other', cwd: other, updatedAt: 1 })
    const { router, runtime, messaging } = setup(store)
    runtime.workspaces = [
      { id: 'ws_root', title: 'root-project', path: root, sessionIds: ['member-root'] },
      { id: 'ws_other', title: 'other-project', path: other, sessionIds: ['member-old'] },
    ]
    runtime.sessions = [
      // Same cwd and a path-derived workspaceId, but NOT a member of ws_other.
      { sessionId: 'legacy-newer', title: 'Legacy same-cwd', workspaceId: 'ws_other', cwd: other, updatedAt: 900, running: false },
      { sessionId: 'member-old', title: 'Member old', workspaceId: 'ws_other', cwd: other, updatedAt: 100, running: false },
      { sessionId: 'member-root', title: 'Member root', workspaceId: 'ws_root', cwd: root, updatedAt: 200, running: false },
    ]

    const view = await router.handleWorkspaceView('chat-1', 'ws_other')
    expect(view.ok).toBe(true)
    const viewCard = JSON.stringify(view.card)
    expect(viewCard).toContain('member-old')
    expect(viewCard).not.toContain('legacy-newer')
    // read-only view must not change the binding
    expect(store.get('chat-1')?.sessionId).toBe('member-old')

    const switched = await router.handleWorkspaceSwitch('chat-1', 'ws_other')
    expect(switched.ok).toBe(true)
    expect(store.get('chat-1')?.sessionId).toBe('member-old')

    await router.handleMessage(message('om_sessions', '/sessions'))
    const listing = JSON.stringify(messaging.replyCards.at(-1)!.card)
    expect(listing).toContain('member-old')
    expect(listing).not.toContain('legacy-newer')
  })

  it('streams feedback for a session that is already running in DSH when switched to it', async () => {
    const store = new Map<string, BindingRecord>()
    const { router, runtime, messaging } = setup(store)
    runtime.workspaces = [{ id: 'ws_root', title: 'root-project', path: root }]
    const agent = runtime.seed()
    ;(agent as unknown as { status: 'idle' | 'running' }).status = 'running'
    runtime.sessions = [
      { sessionId: agent.id, title: 'Running in Desktop', workspaceId: 'ws_root', cwd: root, updatedAt: 100, running: true },
    ]
    const done = deferred<PromptOutcome>()
    let observer: PromptObserver | undefined
    let stopCalls = 0
    runtime.observeHandler = (_agent, value) => {
      observer = value
      return {
        initial: {
          answer: '已完成的步骤',
          reasoning: '已有的思考',
          tools: [{ id: 't1', name: 'bash', status: 'running', summary: 'ls' }],
        },
        startedAt: 100,
        done: done.promise,
        stop: () => { stopCalls++ },
      }
    }

    await router.handleMessage(message('om_use_running', `/use ${agent.id}`))
    await until(() => messaging.cards.length === 1)
    expect(messaging.cards[0]!.chatId).toBe('chat-1')
    expect(JSON.stringify(messaging.cards[0]!.card)).toContain('正在同步此会话在 DSH 中运行中的任务')
    expect(JSON.stringify(messaging.cards[0]!.card)).toContain('已完成的步骤')

    observer?.onUpdate?.({
      answer: '新的进度',
      reasoning: '新的思考',
      tools: [{ id: 't2', name: 'pwsh', status: 'running' }],
    })
    await until(() => JSON.stringify(messaging.patches.at(-1)?.card ?? {}).includes('新的进度'))
    expect(JSON.stringify(messaging.patches.at(-1)!.card)).toContain('新的思考')

    done.resolve({ kind: 'completed', text: '桌面任务的最终答复' })
    await until(() => JSON.stringify(messaging.patches.at(-1)?.card ?? {}).includes('桌面任务的最终答复'))
    expect(JSON.stringify(messaging.patches.at(-1)!.card)).toContain('已完成')
    expect(runtime.promptCalls).toHaveLength(0)
    expect(stopCalls).toBe(0)
  })

  it('stops following the previous session when switching away, without cancelling it', async () => {
    const store = new Map<string, BindingRecord>()
    const { router, runtime, messaging } = setup(store)
    runtime.workspaces = [{ id: 'ws_root', title: 'root-project', path: root }]
    const running = runtime.seed()
    ;(running as unknown as { status: 'idle' | 'running' }).status = 'running'
    const idle = runtime.seed()
    runtime.sessions = [
      { sessionId: running.id, title: 'Running in Desktop', workspaceId: 'ws_root', cwd: root, updatedAt: 100, running: true },
      { sessionId: idle.id, title: 'Idle', workspaceId: 'ws_root', cwd: root, updatedAt: 50, running: false },
    ]
    const done = deferred<PromptOutcome>()
    let stopCalls = 0
    runtime.observeHandler = (_agent, _observer) => ({
      initial: { answer: '', reasoning: '', tools: [] },
      done: done.promise,
      stop: () => { stopCalls++; done.resolve({ kind: 'cancelled', reason: 'watch-stopped' }) },
    })

    await router.handleMessage(message('om_use_running', `/use ${running.id}`))
    await until(() => messaging.cards.length === 1)
    await router.handleMessage(message('om_use_idle', `/use ${idle.id}`))
    expect(stopCalls).toBe(1)
    await until(() => JSON.stringify(messaging.patches.at(-1)?.card ?? {}).includes('已切换会话，停止同步上一个会话的进度'))
    expect(messaging.cards).toHaveLength(1)
    expect(runtime.cancelled).toHaveLength(0)
  })

  it('/stop and /steer apply to a watched Desktop-run session', async () => {
    const store = new Map<string, BindingRecord>()
    const { router, runtime, messaging } = setup(store)
    runtime.workspaces = [{ id: 'ws_root', title: 'root-project', path: root }]
    const agent = runtime.seed()
    ;(agent as unknown as { status: 'idle' | 'running' }).status = 'running'
    runtime.sessions = [
      { sessionId: agent.id, title: 'Running in Desktop', workspaceId: 'ws_root', cwd: root, updatedAt: 100, running: true },
    ]
    const done = deferred<PromptOutcome>()
    runtime.observeHandler = () => ({
      initial: { answer: '', reasoning: '', tools: [] },
      done: done.promise,
      stop: () => { done.resolve({ kind: 'cancelled', reason: 'watch-stopped' }) },
    })
    await router.handleMessage(message('om_use_running', `/use ${agent.id}`))
    await until(() => messaging.cards.length === 1)

    await router.handleMessage(message('om_steer_watch', '/steer 加快'))
    expect(messaging.replies.at(-1)?.text).toContain('已把引导发送给正在运行的任务')
    expect(runtime.steers).toContainEqual({ agentId: agent.id, text: '加快' })
    await router.handleMessage(message('om_stop_watch', '/stop'))
    expect(runtime.cancelled).toContain(agent.id)
    expect(messaging.replies.at(-1)?.text).toContain('已请求停止当前任务')
  })

  it('ingests a user-sent Feishu task: reads details + attachments, writes progress comment, completes it', async () => {
    const store = new Map<string, BindingRecord>()
    const taskStore = new MemoryTaskStore()
    const taskManager = new TaskManager({ store: taskStore, now: () => 50_000 })
    const comments: Array<{ guid: string; content: string }> = []
    const updates: Array<{ guid: string; patch: Record<string, unknown> }> = []
    const feishuTasks = new FeishuTaskSync({
      store: taskStore,
      enabled: true,
      mutationToolNames: ['bash'],
      now: () => 60_000,
      api: {
        createTask: async () => ({ guid: 'unused' }),
        updateTask: async (guid, patch) => { updates.push({ guid, patch }) },
        deleteTask: async () => {},
        addComment: async (guid, content) => { comments.push({ guid, content }) },
        getTask: async guid => ({ guid, summary: '修复登录问题', description: '请根据附件日志定位并修复' }),
        listAttachments: async () => [{ guid: 'att1', name: 'debug.log', url: 'https://example.test/log' }],
        downloadAttachment: async () => Buffer.from('task-log-content'),
      },
    })
    const { router, runtime, messaging } = setup(store, { taskManager, feishuTasks })
    const agent = runtime.seed()
    store.set('chat-1', { sessionId: agent.id, workspaceId: 'ws_root', cwd: root, updatedAt: 1 })
    runtime.workspaces = [{ id: 'ws_root', title: 'root-project', path: root, sessionIds: [agent.id] }]

    const taskGuid = 'f6f2fbd1-1234-4abc-9def-1234567890ab'
    await router.handleMessage(message('om_task', `请处理这个任务 https://applink.feishu.cn/client/todo/detail?guid=${taskGuid}`))
    await router.whenIdle('chat-1')

    expect(runtime.promptCalls).toHaveLength(1)
    const prompt = runtime.promptCalls[0]!.text
    expect(prompt).toContain('修复登录问题')
    expect(prompt).toContain('请根据附件日志定位并修复')
    expect(prompt).toContain('debug.log')
    expect(prompt).toContain('用户附言')
    const saved = await readFile(join(root, '.dsh-feishu-inbox', 'om_task', 'debug.log'), 'utf8')
    expect(saved).toBe('task-log-content')

    expect(taskStore.get('T-1000')).toMatchObject({ origin: 'user', feishuTaskGuid: taskGuid })
    expect(comments[0]).toMatchObject({ guid: taskGuid })
    expect(comments[0]!.content).toContain('DSH 已开始处理')
    expect(comments[0]!.content).toContain('项目：root-project')
    expect(comments[0]!.content).toContain(`会话：${agent.id}`)
    expect(updates[0]!.guid).toBe(taskGuid)
    expect(updates[0]!.patch.completedAt).toBe(taskStore.get('T-1000')!.finishedAt)
    expect(comments[1]!.content).toContain('已完成')
    expect(comments[1]!.content).toContain('echo:')

    const rendered = JSON.stringify([
      ...messaging.replyCards.map(card => card.card),
      ...messaging.patches.map(card => card.card),
    ])
    expect(rendered).toContain('运行中')
    expect(rendered).toContain('已完成')
  })

  it('answers with a friendly message when the bot cannot read the user Feishu task (403)', async () => {
    const store = new Map<string, BindingRecord>()
    const taskStore = new MemoryTaskStore()
    const taskManager = new TaskManager({ store: taskStore })
    const feishuTasks = new FeishuTaskSync({
      store: taskStore,
      enabled: true,
      mutationToolNames: ['bash'],
      api: {
        createTask: async () => ({ guid: 'unused' }),
        updateTask: async () => {},
        deleteTask: async () => {},
        getTask: async () => { throw Object.assign(new Error('Feishu task get failed (code 403)'), { code: 403 }) },
      },
    })
    const { router, runtime, messaging } = setup(store, { taskManager, feishuTasks })
    const agent = runtime.seed()
    store.set('chat-1', { sessionId: agent.id, workspaceId: 'ws_root', cwd: root, updatedAt: 1 })
    runtime.workspaces = [{ id: 'ws_root', title: 'root-project', path: root, sessionIds: [agent.id] }]

    await router.handleMessage(message('om_denied', 'https://applink.feishu.cn/client/todo/detail?guid=f6f2fbd1-1234-4abc-9def-1234567890ab'))
    await router.whenIdle('chat-1')
    const reply = messaging.replies.map(entry => entry.text).join('\n')
    expect(reply).toContain('负责人或关注人')
    expect(runtime.promptCalls).toHaveLength(0)
    expect(taskStore.get('T-1000')?.status).toBe('failed')
  })

  it('returns the default session picker card from the session:list callback', async () => {
    const store = new Map<string, BindingRecord>()
    store.set('chat-1', { sessionId: 'sRoot', workspaceId: 'ws_root', cwd: root, updatedAt: 1 })
    const { router, runtime } = setup(store)
    runtime.workspaces = [{ id: 'ws_root', title: 'root-project', path: root, sessionIds: ['sRoot'] }]
    runtime.sessions = [{
      sessionId: 'sRoot', title: 'Root task', workspaceId: 'ws_root', cwd: root, updatedAt: 100, running: false,
    }]
    const card = await router.handleSessionListView('chat-1')
    expect(JSON.stringify(card)).toContain('Root task')
    expect(JSON.stringify(card)).toContain('root-project')
  })

  it('/skills lists the current session catalog and /skill forwards the chosen skill token as a prompt', async () => {
    const store = new Map<string, BindingRecord>()
    const { router, runtime, messaging } = setup(store)
    const agent = runtime.seed()
    store.set('chat-1', { sessionId: agent.id, workspaceId: 'ws_root', cwd: root, updatedAt: 1 })
    runtime.workspaces = [{ id: 'ws_root', title: 'root-project', path: root, sessionIds: [agent.id] }]
    runtime.skills = [{ name: 'web-design', description: '设计网页界面', whenToUse: '做页面时' }]

    await router.handleMessage(message('om_skills', '/skills'))
    expect(runtime.skillCalls.at(-1)).toEqual({ sessionId: agent.id, cwd: root })
    const card = JSON.stringify(messaging.replyCards.at(-1)!.card)
    expect(card).toContain('web-design')
    expect(card).toContain('设计网页界面')
    expect(card).toContain('/skill')

    await router.handleMessage(message('om_skill', '/skill web-design 做一个登录页'))
    await router.whenIdle('chat-1')
    expect(runtime.promptCalls.at(-1)?.text).toBe('/web-design 做一个登录页')

    await router.handleMessage(message('om_skill_bare', '/skill web-design'))
    await router.whenIdle('chat-1')
    expect(runtime.promptCalls.at(-1)?.text).toBe('/web-design')

    await router.handleMessage(message('om_skill_missing', '/skill no-such-skill 帮个忙'))
    expect(messaging.replies.at(-1)?.text).toContain('未找到')
    expect(runtime.promptCalls).toHaveLength(2)
  })

  it('forwards an unknown slash command as an ordinary prompt', async () => {
    const { router, runtime, messaging } = setup()
    runtime.promptHandler = () => ({ kind: 'completed', text: 'goal 已设置' })
    await router.handleMessage(message('om_goal', '/goal 完成迁移并运行测试'))
    await router.whenIdle('chat-1')
    expect(runtime.promptCalls.at(-1)?.text).toBe('/goal 完成迁移并运行测试')
    expect(messaging.replies.some(entry => entry.text.includes('DSH 原生'))).toBe(false)
  })

  it('/team shows and toggles the per-session agent team mode', async () => {
    const store = new Map<string, BindingRecord>()
    const { router, runtime, messaging } = setup(store)
    const agent = runtime.seed()
    store.set('chat-1', { sessionId: agent.id, workspaceId: 'ws_root', cwd: root, updatedAt: 1 })

    await router.handleMessage(message('om_team_status', '/team'))
    expect(messaging.replies.at(-1)?.text).toContain('未开启')

    await router.handleMessage(message('om_team_on', '/team on'))
    expect(messaging.replies.at(-1)?.text).toContain('已开启')
    expect(runtime.teamCalls).toEqual([{ agentId: agent.id, enabled: true }])
    expect(runtime.teamEnabled).toBe(true)

    await router.handleMessage(message('om_team_status2', '/team'))
    expect(messaging.replies.at(-1)?.text).toContain('已开启')

    await router.handleMessage(message('om_team_off', '/team off'))
    expect(messaging.replies.at(-1)?.text).toContain('已关闭')
    expect(runtime.teamEnabled).toBe(false)
  })

  it('/skill resolves a unique prefix and reports ambiguous prefixes', async () => {
    const store = new Map<string, BindingRecord>()
    const { router, runtime, messaging } = setup(store)
    const agent = runtime.seed()
    store.set('chat-1', { sessionId: agent.id, workspaceId: 'ws_root', cwd: root, updatedAt: 1 })
    runtime.workspaces = [{ id: 'ws_root', title: 'root-project', path: root, sessionIds: [agent.id] }]
    runtime.skills = [
      { name: 'dev-test-accept', description: '开发测试验收' },
      { name: 'dev-docs', description: '文档开发' },
      { name: 'writing-plans', description: '写计划' },
    ]

    await router.handleMessage(message('om_prefix', '/s dev-test 请运行测试流程'))
    await router.whenIdle('chat-1')
    expect(runtime.promptCalls.at(-1)?.text).toBe('/dev-test-accept 请运行测试流程')

    const before = runtime.promptCalls.length
    await router.handleMessage(message('om_ambiguous', '/skill dev 做点事'))
    expect(messaging.replies.at(-1)?.text).toContain('匹配到多个技能')
    expect(messaging.replies.at(-1)?.text).toContain('/dev-test-accept')
    expect(messaging.replies.at(-1)?.text).toContain('/dev-docs')
    expect(runtime.promptCalls).toHaveLength(before)
  })

  it('the skill:use pick turns the next message into a skill prompt, and /cancel clears it', async () => {
    const store = new Map<string, BindingRecord>()
    const { router, runtime, messaging } = setup(store)
    const agent = runtime.seed()
    store.set('chat-1', { sessionId: agent.id, workspaceId: 'ws_root', cwd: root, updatedAt: 1 })
    runtime.workspaces = [{ id: 'ws_root', title: 'root-project', path: root, sessionIds: [agent.id] }]
    runtime.skills = [{ name: 'dev-test-accept', description: '开发测试验收' }]

    const picked = await router.handleSkillPick('chat-1', 'dev-test-accept')
    expect(picked.ok).toBe(true)
    expect(picked.message).toContain('已选择技能')
    expect(picked.message).toContain('/cancel')

    await router.handleMessage(message('om_req', '先写个测试再实现'))
    await router.whenIdle('chat-1')
    expect(runtime.promptCalls.at(-1)?.text).toBe('/dev-test-accept 先写个测试再实现')

    await router.handleSkillPick('chat-1', 'dev-test-accept')
    await router.handleMessage(message('om_cancel', '/cancel'))
    expect(messaging.replies.at(-1)?.text).toContain('已取消')
    await router.handleMessage(message('om_plain', '普通的一句话'))
    await router.whenIdle('chat-1')
    expect(runtime.promptCalls.at(-1)?.text).toBe('普通的一句话')
  })

  it('greets a chat once after its first session binding and records the marker', async () => {
    const store = new Map<string, BindingRecord>()
    const welcomed = new Set<string>()
    const marks: string[] = []
    const { router, runtime, messaging } = setup(store, {
      welcomeStore: {
        has: chatId => welcomed.has(chatId),
        mark: async chatId => { welcomed.add(chatId); marks.push(chatId) },
      },
    })

    await router.handleMessage(message('om_welcome_1', '你好'))
    await router.whenIdle('chat-1')
    const greetings = messaging.chats.filter(entry => entry.text.includes('dsh-feishu-link'))
    expect(greetings).toHaveLength(1)
    expect(greetings[0]!.chatId).toBe('chat-1')
    expect(greetings[0]!.text).toContain('/help')
    expect(marks).toEqual(['chat-1'])

    await router.handleMessage(message('om_welcome_2', '再来一条'))
    await router.whenIdle('chat-1')
    expect(messaging.chats.filter(entry => entry.text.includes('dsh-feishu-link'))).toHaveLength(1)
    expect(runtime.promptCalls).toHaveLength(2)
  })

  it('returns a console snapshot before a chat is bound so the pinned panel can appear on first pairing', async () => {
    const { router } = setup()
    const snapshot = await router.getConsoleSnapshot('chat-1')
    expect(snapshot).toMatchObject({
      chatId: 'chat-1',
      cwd: root,
      state: 'idle',
      connectionState: 'connected',
    })
    expect(snapshot?.sessionId).toBeUndefined()
  })

  it('/diag replies with a diagnostic summary and persists a full report', async () => {
    const store = new Map<string, BindingRecord>()
    let written: DiagnosticReport | undefined
    const { router, runtime, messaging } = setup(store, {
      diagnostics: {
        environment: () => ({
          pluginVersion: '0.1.4',
          dshVersion: '0.3.0-rc.4',
          streaming: true,
          allowUsersConfigured: true,
          allowUsersCount: 1,
          isAllowed: openId => openId === 'ou_owner',
          recentLogs: [{ at: 1_700_000_000_000, level: 'warn', message: 'feishu-bridge: sample warning' }],
          gatewayStats: { accepted: 3, denied: 1, duplicate: 0, ignored: 0 },
        }),
        writeReport: async (report) => {
          written = report
          return '/tmp/dsh-feishu-link-diag.json'
        },
      },
    })
    const agent = runtime.seed()
    store.set('chat-1', { sessionId: agent.id, workspaceId: 'ws_root', cwd: root, updatedAt: 1 })
    runtime.workspaces = [{ id: 'ws_root', title: 'root-project', path: root, sessionIds: [agent.id] }]

    await router.handleMessage(message('om_diag', '/diag'))

    const reply = messaging.replies.at(-1)?.text ?? ''
    expect(reply).toContain('dsh-feishu-link 诊断')
    expect(reply).toContain('0.1.4')
    expect(reply).toContain('0.3.0-rc.4')
    expect(reply).toContain('connected')
    expect(reply).toContain('sample warning')
    expect(reply).toContain('/tmp/dsh-feishu-link-diag.json')
    expect(written).toMatchObject({
      pluginVersion: '0.1.4',
      dshVersion: '0.3.0-rc.4',
      chatId: 'chat-1',
      senderOpenId: 'ou_owner',
      senderAllowed: true,
      streaming: true,
      connectionState: 'connected',
      gatewayStats: { accepted: 3, denied: 1, duplicate: 0, ignored: 0 },
    })
    expect(written?.binding?.sessionId).toBe(agent.id)
    expect(written?.recentLogs[0]?.message).toContain('sample warning')
    expect(runtime.promptCalls).toHaveLength(0)
  })

  it('/diag still reports when no report writer is configured', async () => {
    const { router, messaging } = setup()
    await router.handleMessage(message('om_diag_plain', '/diag'))
    const reply = messaging.replies.at(-1)?.text ?? ''
    expect(reply).toContain('dsh-feishu-link 诊断')
    expect(reply).toContain('（尚未绑定会话）')
    expect(reply).toContain('未能写入本地报告文件')
  })

  it('rejects new ordinary messages when the per-chat queue is full', async () => {
    const { router, runtime, messaging } = setup()
    const gate = deferred<PromptOutcome>()
    const started = deferred<void>()
    runtime.promptHandler = async () => {
      started.resolve()
      return await gate.promise
    }
    await router.handleMessage(message('om_q0', 'first'))
    await started.promise
    for (let i = 1; i <= 20; i++) await router.handleMessage(message(`om_q${i}`, `queued ${i}`))
    await router.handleMessage(message('om_q_overflow', 'one too many'))
    expect(messaging.replies.some(r => r.messageId === 'om_q_overflow' && r.text.includes('排队已满'))).toBe(true)
    gate.resolve({ kind: 'completed', text: 'ok' })
    await router.whenIdle('chat-1')
    expect(runtime.promptCalls).toHaveLength(21)
  })

  it('/stop all cancels the active turn, drops queued ordinary messages and lets later messages run', async () => {
    const { router, runtime, messaging } = setup()
    const gate = deferred<PromptOutcome>()
    const started = deferred<void>()
    runtime.promptHandler = async () => {
      started.resolve()
      return await gate.promise
    }
    await router.handleMessage(message('om_s0', 'running'))
    await started.promise
    await router.handleMessage(message('om_s1', 'queued one'))
    await router.handleMessage(message('om_s2', 'queued two'))
    await router.handleMessage(message('om_stopall', '/stop all'))
    expect(messaging.replies.at(-1)?.text).toContain('已停止当前任务并清空排队中的消息')
    expect(runtime.cancelled).toEqual(['session-1'])
    gate.resolve({ kind: 'cancelled' })
    await router.whenIdle('chat-1')
    expect(runtime.promptCalls.map(call => call.text)).toEqual(['running'])
    await router.handleMessage(message('om_status_after', '/status'))
    expect(messaging.replies.at(-1)?.text).toContain('排队消息：0')

    runtime.promptHandler = () => ({ kind: 'completed', text: 'after stop all' })
    await router.handleMessage(message('om_s3', 'after'))
    await router.whenIdle('chat-1')
    expect(runtime.promptCalls.map(call => call.text)).toEqual(['running', 'after'])
  })

  it('/model without arguments shows a model picker card and handleModelPick switches the session model', async () => {
    const store = new Map<string, BindingRecord>()
    const { router, runtime, messaging } = setup(store)
    const agent = runtime.seed()
    store.set('chat-1', { sessionId: agent.id, workspaceId: 'ws_root', cwd: root, updatedAt: 1 })
    runtime.modelOffers = [
      { provider: 'ds', providerName: 'DeepSeek', model: 'deepseek-v4-flash', name: 'DeepSeek V4 Flash' },
      { provider: 'ds', model: 'deepseek-v4-pro' },
    ]

    await router.handleMessage(message('om_model_list', '/model'))
    const serialized = JSON.stringify(messaging.replyCards.at(-1)!.card)
    expect(serialized).toContain('DSH · 选择模型')
    expect(serialized).toContain('ds/deepseek-v4-flash')
    expect(serialized).toContain('DeepSeek V4 Flash')
    expect(serialized).toContain('model:select')
    expect(runtime.promptCalls).toHaveLength(0)

    const result = await router.handleModelPick('chat-1', 'ds', 'deepseek-v4-flash')
    expect(result.ok).toBe(true)
    expect(result.message).toContain('ds/deepseek-v4-flash')
    expect(runtime.selectedModels).toEqual([{ agentId: agent.id, provider: 'ds', model: 'deepseek-v4-flash' }])
  })

  it('auto-sends shareable files produced by the Agent after a completed turn', async () => {
    const { router, runtime, messaging } = setup()
    await writeFile(join(root, 'report.md'), '# report content')
    await writeFile(join(root, 'diagram.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    await writeFile(join(root, 'source.ts'), 'export const x = 1')
    runtime.promptHandler = () => ({
      kind: 'completed',
      text: '已完成报告',
      files: [join(root, 'report.md'), join(root, 'diagram.png'), join(root, 'source.ts')],
    })

    await router.handleMessage(message('om_files', '请生成报告'))
    await router.whenIdle('chat-1')

    expect(messaging.files.map(file => file.fileName)).toEqual(['report.md'])
    expect(messaging.images.map(file => file.fileName)).toEqual(['diagram.png'])
    expect(messaging.files[0]!.buffer.toString()).toBe('# report content')
    expect(JSON.stringify(messaging.patches.at(-1)?.card ?? {})).toContain('已完成报告')
  })

  it('also auto-sends produced files without streaming cards', async () => {
    const { router, runtime, messaging } = setup(new Map(), { streaming: false })
    await writeFile(join(root, 'report-plain.md'), '# plain')
    runtime.promptHandler = () => ({
      kind: 'completed', text: 'done', files: [join(root, 'report-plain.md')],
    })
    await router.handleMessage(message('om_files_plain', '写一个文件'))
    await router.whenIdle('chat-1')
    expect(messaging.files.map(file => file.fileName)).toEqual(['report-plain.md'])
  })

  it('does not auto-send produced files when autoSendFiles is disabled', async () => {
    const { router, runtime, messaging } = setup(new Map(), { autoSendFiles: false })
    await writeFile(join(root, 'report-off.md'), '# off')
    runtime.promptHandler = () => ({
      kind: 'completed', text: 'done', files: [join(root, 'report-off.md')],
    })
    await router.handleMessage(message('om_files_off', '写一个文件'))
    await router.whenIdle('chat-1')
    expect(messaging.files).toHaveLength(0)
  })

  it('sends an existing local image referenced in the final answer as an image message', async () => {
    const { router, runtime, messaging } = setup()
    const imagePath = join(root, 'existing-shot.png')
    await writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    runtime.promptHandler = () => ({
      kind: 'completed', text: `随机抽到这张：\n\n![随机图片](<${imagePath}>)`,
    })

    await router.handleMessage(message('om_img_ref', '随机发一张图片'))
    await router.whenIdle('chat-1')

    expect(messaging.images.map(file => file.fileName)).toEqual(['existing-shot.png'])
    expect(messaging.files).toHaveLength(0)
    const finalCard = JSON.stringify(messaging.patches.at(-1)?.card ?? {})
    expect(finalCard).toContain('随机图片')
    expect(finalCard).not.toContain('![')
  })

  it('falls back to a plain text reply when the final streaming card patch fails', async () => {
    const { router, runtime, messaging } = setup()
    runtime.promptHandler = () => ({ kind: 'completed', text: 'final answer that must not be lost' })
    messaging.patchCard = async () => { throw new Error('Feishu card patch failed: invalid image keys') }

    await router.handleMessage(message('om_card_fail', '回答我'))
    await router.whenIdle('chat-1')

    expect(messaging.replies.some(reply => reply.text === 'final answer that must not be lost')).toBe(true)
  })
})
