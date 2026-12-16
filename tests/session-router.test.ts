import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SessionRouter } from '../src/router/session-router.js'
import { WorkspacePolicy } from '../src/router/workspace-policy.js'
import type {
  BindingRecord,
  ConnectionState,
  IncomingMessage,
  PromptOutcome,
  SessionSummary,
} from '../src/types.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function until(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('until() timed out')
    await new Promise(resolve => setImmediate(resolve))
  }
}

class MemoryStore {
  readonly records = new Map<string, BindingRecord>()
  get(chatId: string): BindingRecord | undefined {
    return this.records.get(chatId)
  }
  async put(chatId: string, binding: BindingRecord): Promise<void> {
    this.records.set(chatId, binding)
  }
}

interface FakeAgent {
  id: string
  cwd: string
  status: 'idle' | 'running'
  modelValue?: { provider: string; model: string }
  model: { current(): { provider: string; model: string } | undefined }
}

class FakeRuntime {
  readonly agents = new Map<string, FakeAgent>()
  readonly calls: unknown[][] = []
  readonly summaries: SessionSummary[] = []
  promptHandler?: (agent: FakeAgent, text: string, context: { chatId: string; messageId: string }) => Promise<PromptOutcome> | PromptOutcome
  steerHandler?: (agent: FakeAgent, text: string) => Promise<void> | void
  cancelHandler?: (agent: FakeAgent) => Promise<void> | void
  selectModelHandler?: (agent: FakeAgent, provider: string, model: string) => Promise<void> | void
  createHandler?: (cwd: string) => Promise<void> | void
  resumeHandler?: (sessionId: string) => Promise<void> | void
  resumeStarted?: { resolve(): void }
  nextId = 0

  seedAgent(id: string, cwd: string): FakeAgent {
    const agent: FakeAgent = {
      id,
      cwd,
      status: 'idle',
      model: { current: () => undefined },
    }
    this.agents.set(agent.id, agent)
    return agent
  }

  async createAgent(cwd: string): Promise<FakeAgent> {
    this.calls.push(['create', cwd])
    await this.createHandler?.(cwd)
    const agent = this.seedAgent(`session-${++this.nextId}`, cwd)
    this.summaries.push({ sessionId: agent.id, cwd, updatedAt: 1_000 + this.nextId, running: false })
    return agent
  }

  async resumeAgent(sessionId: string): Promise<FakeAgent> {
    this.calls.push(['resume', sessionId])
    this.resumeStarted?.resolve()
    await this.resumeHandler?.(sessionId)
    const agent = this.agents.get(sessionId)
    if (agent === undefined) throw new Error(`session not found: ${sessionId}`)
    return agent
  }

  getLiveAgent(sessionId: string): FakeAgent | undefined {
    return this.agents.get(sessionId)
  }

  async prompt(agent: FakeAgent, text: string, context: { chatId: string; messageId: string }): Promise<PromptOutcome> {
    this.calls.push(['prompt', agent.id, text, context])
    agent.status = 'running'
    try {
      return await (this.promptHandler?.(agent, text, context) ?? { kind: 'completed', text: `echo:${text}` })
    } finally {
      agent.status = 'idle'
    }
  }

  async steer(agent: FakeAgent, text: string, context: { chatId: string; messageId: string }): Promise<void> {
    this.calls.push(['steer', agent.id, text, context])
    await this.steerHandler?.(agent, text)
  }

  async cancel(agent: FakeAgent): Promise<void> {
    this.calls.push(['cancel', agent.id])
    await this.cancelHandler?.(agent)
  }

  async selectModel(agent: FakeAgent, provider: string, model: string): Promise<void> {
    this.calls.push(['model', agent.id, provider, model])
    await this.selectModelHandler?.(agent, provider, model)
    agent.modelValue = { provider, model }
    agent.model = { current: () => agent.modelValue }
  }

  async listSessions(): Promise<SessionSummary[]> {
    return [...this.summaries].sort((a, b) => b.updatedAt - a.updatedAt)
  }
}

class FakeMessaging {
  state: ConnectionState = 'connected'
  readonly replies: Array<{ messageId: string; text: string }> = []
  readonly reactions: string[] = []
  failReaction = false

  connectionState(): ConnectionState {
    return this.state
  }
  async replyText(messageId: string, text: string): Promise<void> {
    this.replies.push({ messageId, text })
  }
  async reactOnIt(messageId: string): Promise<void> {
    if (this.failReaction) throw new Error('reaction failed')
    this.reactions.push(messageId)
  }
}

function message(id: string, text: string, chatId = 'chat-1'): IncomingMessage {
  return {
    eventId: `evt-${id}`,
    messageId: id,
    chatId,
    chatType: 'p2p',
    senderOpenId: 'ou_owner',
    messageType: 'text',
    text,
  }
}

describe('SessionRouter', () => {
  let base: string
  let root: string
  let extra: string
  let outside: string

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'feishu-bridge-router-'))
    root = join(base, 'root')
    extra = join(base, 'extra')
    outside = join(base, 'outside')
    await mkdir(root, { recursive: true })
    await mkdir(extra, { recursive: true })
    await mkdir(outside, { recursive: true })
    root = await realpath(root)
    extra = await realpath(extra)
    outside = await realpath(outside)
  })

  afterAll(async () => {
    await rm(base, { recursive: true, force: true })
  })

  function setup(options: { allowedWorkspaces?: string[]; store?: MemoryStore; runtime?: FakeRuntime } = {}) {
    const runtime = options.runtime ?? new FakeRuntime()
    const messaging = new FakeMessaging()
    const store = options.store ?? new MemoryStore()
    const router = new SessionRouter({
      runtime,
      messaging,
      store,
      workspacePolicy: new WorkspacePolicy({ defaultCwd: root, allowedWorkspaces: options.allowedWorkspaces }),
      defaultCwd: root,
      now: () => 42,
      logger: { info() {}, warn() {}, error() {} },
    })
    return { runtime, messaging, store, router }
  }

  it('creates one session, reacts, prompts with the Feishu message context, and replies', async () => {
    const { router, runtime, messaging, store } = setup()
    const inbound = message('om-1', '你好')

    await router.handleMessage(inbound)
    await router.whenIdle('chat-1')

    expect(messaging.reactions).toEqual(['om-1'])
    expect(runtime.calls).toContainEqual([
      'prompt', 'session-1', '你好', { chatId: 'chat-1', messageId: 'om-1' },
    ])
    expect(messaging.replies).toEqual([{ messageId: 'om-1', text: 'echo:你好' }])
    expect(store.records.get('chat-1')).toEqual({ sessionId: 'session-1', cwd: root, updatedAt: 42 })
  })

  it('reuses and resumes the same session for a second turn in the same chat', async () => {
    const { router, runtime } = setup()

    await router.handleMessage(message('om-1', '第一轮'))
    await router.whenIdle('chat-1')
    await router.handleMessage(message('om-2', '第二轮'))
    await router.whenIdle('chat-1')

    expect(runtime.calls.filter(call => call[0] === 'create')).toHaveLength(1)
    expect(runtime.calls).toContainEqual(['resume', 'session-1'])
    expect(runtime.calls.filter(call => call[0] === 'prompt').map(call => call[1])).toEqual(['session-1', 'session-1'])
  })

  it('recovers the persisted session with a brand-new router after restart', async () => {
    const store = new MemoryStore()
    const runtime = new FakeRuntime()
    const first = setup({ store, runtime })
    await first.router.handleMessage(message('om-1', '记住暗号 42'))
    await first.router.whenIdle('chat-1')

    const restarted = setup({ store: new MemoryStore(), runtime })
    restarted.store.records.set('chat-1', store.records.get('chat-1')!)
    await restarted.router.handleMessage(message('om-2', '暗号是什么'))
    await restarted.router.whenIdle('chat-1')

    expect(runtime.calls.filter(call => call[0] === 'create')).toHaveLength(1)
    expect(runtime.calls.at(-1)).toEqual([
      'prompt', 'session-1', '暗号是什么', { chatId: 'chat-1', messageId: 'om-2' },
    ])
  })

  it('runs queued ordinary messages serially in arrival order', async () => {
    const { router, runtime, messaging } = setup()
    const firstGate = deferred<PromptOutcome>()
    const order: string[] = []
    let inPrompt = 0
    runtime.promptHandler = async (_agent, text) => {
      inPrompt++
      expect(inPrompt).toBe(1)
      order.push(`start:${text}`)
      if (text === 'one') await firstGate.promise
      inPrompt--
      order.push(`end:${text}`)
      return { kind: 'completed', text: `done:${text}` }
    }

    await router.handleMessage(message('om-1', 'one'))
    await router.handleMessage(message('om-2', 'two'))
    await until(() => order.includes('start:one'))
    await new Promise(resolve => setImmediate(resolve))
    expect(order).toEqual(['start:one'])

    firstGate.resolve({ kind: 'completed', text: 'done:one' })
    await router.whenIdle('chat-1')
    expect(order).toEqual(['start:one', 'end:one', 'start:two', 'end:two'])
    expect(messaging.replies.map(reply => reply.messageId)).toEqual(['om-1', 'om-2'])
  })

  it('handles /stop immediately while a prompt is blocked and suppresses a stale final reply', async () => {
    const { router, runtime, messaging } = setup()
    const promptGate = deferred<PromptOutcome>()
    const promptStarted = deferred<void>()
    runtime.promptHandler = async () => {
      promptStarted.resolve()
      return await promptGate.promise
    }
    runtime.cancelHandler = () => {
      promptGate.resolve({ kind: 'cancelled' })
    }

    await router.handleMessage(message('om-1', '长任务'))
    await promptStarted.promise

    const before = performance.now()
    await router.handleMessage(message('om-stop', '/stop'))
    const elapsed = performance.now() - before

    expect(elapsed).toBeLessThan(200)
    expect(runtime.calls).toContainEqual(['cancel', 'session-1'])
    expect(messaging.replies).toContainEqual({ messageId: 'om-stop', text: '⏹ 已请求停止当前任务。' })
    await router.whenIdle('chat-1')
    expect(messaging.replies.some(reply => reply.messageId === 'om-1')).toBe(false)
  })

  it('handles /steer immediately while a prompt is blocked', async () => {
    const { router, runtime, messaging } = setup()
    const promptGate = deferred<PromptOutcome>()
    const promptStarted = deferred<void>()
    runtime.promptHandler = async () => {
      promptStarted.resolve()
      return await promptGate.promise
    }

    await router.handleMessage(message('om-1', '长任务'))
    await promptStarted.promise
    await router.handleMessage(message('om-steer', '/steer 先写测试'))

    expect(runtime.calls).toContainEqual([
      'steer', 'session-1', '先写测试', { chatId: 'chat-1', messageId: 'om-steer' },
    ])
    expect(messaging.replies).toContainEqual({ messageId: 'om-steer', text: '📝 已把引导发送给正在运行的任务。' })
    promptGate.resolve({ kind: 'completed', text: '完成' })
    await router.whenIdle('chat-1')
  })

  it('reports no running task for /stop and /steer when idle', async () => {
    const { router, messaging } = setup()
    await router.handleMessage(message('stop-1', '/stop'))
    await router.handleMessage(message('steer-1', '/steer hi'))

    expect(messaging.replies.find(reply => reply.messageId === 'stop-1')?.text).toContain('没有正在运行')
    expect(messaging.replies.find(reply => reply.messageId === 'steer-1')?.text).toContain('没有正在运行')
  })

  it('/new creates a fresh context and /cwd changes the session directory', async () => {
    const { router, runtime, store, messaging } = setup({ allowedWorkspaces: [extra] })
    await router.handleMessage(message('om-1', 'before'))
    await router.whenIdle('chat-1')

    await router.handleMessage(message('om-new', '/new'))
    expect(store.records.get('chat-1')?.sessionId).toBe('session-2')
    expect(messaging.replies.at(-1)?.text).toContain('session-2')

    await router.handleMessage(message('om-cwd', `/cwd ${extra}`))
    expect(store.records.get('chat-1')).toMatchObject({ sessionId: 'session-3', cwd: extra })
    expect(runtime.calls).toContainEqual(['create', extra])
  })

  it('/cwd and /new reject paths outside the allowed workspace without creating an agent', async () => {
    const { router, runtime, store, messaging } = setup()
    await router.handleMessage(message('om-1', 'hello'))
    await router.whenIdle('chat-1')
    const original = store.records.get('chat-1')
    const creates = runtime.calls.filter(call => call[0] === 'create').length

    await router.handleMessage(message('om-cwd', `/cwd ${outside}`))
    await router.handleMessage(message('om-new', `/new ${join(root, '..', 'outside')}`))

    expect(runtime.calls.filter(call => call[0] === 'create')).toHaveLength(creates)
    expect(store.records.get('chat-1')).toEqual(original)
    expect(messaging.replies.at(-2)?.text).toContain('允许')
    expect(messaging.replies.at(-1)?.text).toContain('允许')
  })

  it('rejects /new, /cwd and /use while messages are queued or running', async () => {
    const { router, runtime, messaging } = setup({ allowedWorkspaces: [extra] })
    const gate = deferred<PromptOutcome>()
    const started = deferred<void>()
    runtime.promptHandler = async () => {
      started.resolve()
      return await gate.promise
    }
    await router.handleMessage(message('om-1', 'long'))
    await started.promise

    await router.handleMessage(message('om-new', '/new'))
    await router.handleMessage(message('om-cwd', `/cwd ${extra}`))
    await router.handleMessage(message('om-use', '/use session-1'))
    expect(runtime.calls.filter(call => call[0] === 'create')).toHaveLength(1)
    for (const id of ['om-new', 'om-cwd', 'om-use']) {
      expect(messaging.replies.find(reply => reply.messageId === id)?.text).toContain('正在运行或排队')
    }
    gate.resolve({ kind: 'completed', text: 'ok' })
    await router.whenIdle('chat-1')
  })

  it('/model switches the agent model and /status reports the bridge state', async () => {
    const { router, runtime, messaging } = setup()
    await router.handleMessage(message('om-1', 'hello'))
    await router.whenIdle('chat-1')

    await router.handleMessage(message('om-model', '/model deepseek/deepseek-chat'))
    expect(runtime.calls).toContainEqual(['model', 'session-1', 'deepseek', 'deepseek-chat'])
    expect(messaging.replies.at(-1)?.text).toContain('deepseek/deepseek-chat')

    await router.handleMessage(message('om-status', '/status'))
    const status = messaging.replies.at(-1)!.text
    expect(status).toContain('connected')
    expect(status).toContain('session-1')
    expect(status).toContain(root)
    expect(status).toContain('deepseek/deepseek-chat')
    expect(status).toContain('空闲')
  })

  it('/sessions lists recent conversations and /use switches to another existing session', async () => {
    const { router, runtime, messaging, store } = setup()
    await router.handleMessage(message('om-1', 'first'))
    await router.whenIdle('chat-1')
    await router.handleMessage(message('om-new', '/new'))
    await router.handleMessage(message('om-other', 'second'))
    await router.whenIdle('chat-1')
    const current = store.records.get('chat-1')!.sessionId
    expect(current).toBe('session-2')

    await router.handleMessage(message('om-list', '/sessions'))
    const listing = messaging.replies.at(-1)!.text
    expect(listing).toContain('session-1')
    expect(listing).toContain('session-2')
    expect(listing).toContain('*')

    await router.handleMessage(message('om-use', '/use session-1'))
    expect(store.records.get('chat-1')?.sessionId).toBe('session-1')
    await router.handleMessage(message('om-after', 'after use'))
    await router.whenIdle('chat-1')
    expect(runtime.calls.filter(call => call[0] === 'prompt').at(-1)?.[1]).toBe('session-1')
  })

  it('/help lists all M1 commands', async () => {
    const { router, messaging } = setup()
    await router.handleMessage(message('om-help', '/help'))
    const help = messaging.replies.at(-1)!.text
    for (const command of ['/new', '/stop', '/steer', '/status', '/sessions', '/use', '/model', '/cwd', '/help']) {
      expect(help).toContain(command)
    }
  })

  it('replies with a readable error for invalid commands, failed turns and stale sessions', async () => {
    const { router, runtime, messaging, store } = setup()
    await router.handleMessage(message('bad-1', '/cwd'))
    expect(messaging.replies.at(-1)?.text).toContain('用法')

    runtime.promptHandler = () => ({ kind: 'failed', message: '模型不可用' })
    await router.handleMessage(message('om-1', 'hello'))
    await router.whenIdle('chat-1')
    expect(messaging.replies.at(-1)?.text).toContain('模型不可用')

    store.records.set('chat-2', { sessionId: 'missing-session', cwd: root, updatedAt: 1 })
    await router.handleMessage(message('om-2', 'hi', 'chat-2'))
    await router.whenIdle('chat-2')
    expect(messaging.replies.at(-1)?.text).toContain('missing-session')
  })

  it('continues to the Agent when the receipt reaction fails', async () => {
    const { router, runtime, messaging } = setup()
    messaging.failReaction = true
    await router.handleMessage(message('om-1', '继续'))
    await router.whenIdle('chat-1')

    expect(runtime.calls.some(call => call[0] === 'prompt')).toBe(true)
    expect(messaging.replies.at(-1)?.text).toBe('echo:继续')
  })

  it('/use revalidates the target session cwd against the workspace policy', async () => {
    const { router, runtime, store, messaging } = setup()
    runtime.seedAgent('outside-session', outside)

    await router.handleMessage(message('om-use', '/use outside-session'))

    expect(store.records.get('chat-1')).toBeUndefined()
    expect(messaging.replies.at(-1)?.text).toContain('允许')
  })

  it('/stop can cancel the current task while a cold session is still resuming', async () => {
    const { router, runtime, store, messaging } = setup()
    runtime.seedAgent('session-1', root)
    store.records.set('chat-1', { sessionId: 'session-1', cwd: root, updatedAt: 1 })
    const gate = deferred<void>()
    const started = deferred<void>()
    runtime.resumeStarted = started
    runtime.resumeHandler = () => gate.promise

    await router.handleMessage(message('om-1', '恢复后要执行'))
    await started.promise
    await router.handleMessage(message('om-stop', '/stop'))

    expect(messaging.replies.find(reply => reply.messageId === 'om-stop')?.text).toContain('已请求停止当前任务')
    gate.resolve()
    await router.whenIdle('chat-1')
    expect(runtime.calls.filter(call => call[0] === 'prompt')).toHaveLength(0)
    expect(runtime.calls.some(call => call[0] === 'cancel')).toBe(false)
    expect(messaging.replies.some(reply => reply.messageId === 'om-1')).toBe(false)
  })

  it('does not drive the same session concurrently from another chat', async () => {
    const { router, runtime, store, messaging } = setup()
    const gate = deferred<PromptOutcome>()
    const started = deferred<void>()
    runtime.promptHandler = async () => {
      started.resolve()
      return await gate.promise
    }

    await router.handleMessage(message('om-a', 'first chat', 'chat-a'))
    await started.promise
    store.records.set('chat-b', { sessionId: 'session-1', cwd: root, updatedAt: 1 })
    await router.handleMessage(message('om-b', 'second chat', 'chat-b'))
    await router.whenIdle('chat-b')

    expect(runtime.calls.filter(call => call[0] === 'prompt')).toHaveLength(1)
    expect(messaging.replies.find(reply => reply.messageId === 'om-b')?.text).toContain('另一个聊天')

    gate.resolve({ kind: 'completed', text: 'done' })
    await router.whenIdle('chat-a')
    await router.handleMessage(message('om-b2', 'retry after release', 'chat-b'))
    await router.whenIdle('chat-b')
    expect(runtime.calls.filter(call => call[0] === 'prompt')).toHaveLength(2)
  })

  it('/stop while the bridge is shutting down is not required to wait for queued work', async () => {
    const { router, runtime, messaging } = setup()
    const gate = deferred<PromptOutcome>()
    const started = deferred<void>()
    runtime.promptHandler = async () => {
      started.resolve()
      return await gate.promise
    }
    runtime.cancelHandler = () => { gate.resolve({ kind: 'cancelled' }) }

    await router.handleMessage(message('om-1', 'long'))
    await router.handleMessage(message('om-2', 'queued'))
    await started.promise

    await router.shutdown()
    await router.whenIdle('chat-1')

    expect(runtime.calls.filter(call => call[0] === 'prompt')).toHaveLength(1)
    expect(runtime.calls.filter(call => call[0] === 'cancel')).toHaveLength(1)
    expect(messaging.replies.some(reply => reply.messageId === 'om-1')).toBe(false)
    expect(messaging.replies.some(reply => reply.messageId === 'om-2')).toBe(false)

    await router.handleMessage(message('om-3', 'after shutdown'))
    await router.whenIdle('chat-1')
    expect(runtime.calls.filter(call => call[0] === 'prompt')).toHaveLength(1)
    expect(messaging.replies.some(reply => reply.messageId === 'om-3')).toBe(false)
  })

  it('serializes mutating commands with the same chat queue and rejects a concurrent command', async () => {
    const { router, runtime, messaging, store } = setup()

    const first = router.handleMessage(message('om-new-1', '/new'))
    const second = router.handleMessage(message('om-new-2', '/new'))
    await Promise.all([first, second])
    await router.whenIdle('chat-1')

    expect(runtime.calls.filter(call => call[0] === 'create')).toHaveLength(1)
    expect(messaging.replies.find(reply => reply.messageId === 'om-new-2')?.text).toContain('正在运行或排队')
    expect(store.records.get('chat-1')?.sessionId).toBe('session-1')
  })

  it('queues an ordinary message behind an in-flight /new so it uses the newly bound session', async () => {
    const { router, runtime, messaging, store } = setup()
    const createGate = deferred<void>()
    const createStarted = deferred<void>()
    runtime.createHandler = async () => {
      createStarted.resolve()
      await createGate.promise
    }

    const first = router.handleMessage(message('om-new', '/new'))
    await createStarted.promise
    const text = router.handleMessage(message('om-text', 'hello'))
    createGate.resolve()
    await Promise.all([first, text])
    await router.whenIdle('chat-1')

    expect(store.records.get('chat-1')?.sessionId).toBe('session-1')
    expect(runtime.calls.filter(call => call[0] === 'prompt').map(call => call[1])).toEqual(['session-1'])
    expect(messaging.replies.at(-1)?.text).toBe('echo:hello')
  })

  it('does not start a queued /new after shutdown has begun', async () => {
    const { router, runtime, store } = setup()

    const pendingCommand = router.handleMessage(message('om-new', '/new'))
    const shutdown = router.shutdown()
    await Promise.all([pendingCommand, shutdown])

    expect(runtime.calls.filter(call => call[0] === 'create')).toHaveLength(0)
    expect(store.records.get('chat-1')).toBeUndefined()
  })

  it('/status reports queue depth without counting the currently active turn', async () => {
    const { router, runtime, messaging } = setup()
    const gate = deferred<PromptOutcome>()
    const started = deferred<void>()
    runtime.promptHandler = async () => {
      started.resolve()
      return await gate.promise
    }
    await router.handleMessage(message('om-1', 'long'))
    await started.promise

    await router.handleMessage(message('om-status', '/status'))
    const status = messaging.replies.find(reply => reply.messageId === 'om-status')!.text
    expect(status).toContain('运行状态：运行中')
    expect(status).toContain('排队消息：0')

    gate.resolve({ kind: 'completed', text: 'ok' })
    await router.whenIdle('chat-1')
  })

  it('/model reserves the session across asynchronous validation so another chat cannot start mid-switch', async () => {
    const { router, runtime, store, messaging } = setup()
    await router.handleMessage(message('om-a', 'create', 'chat-a'))
    await router.whenIdle('chat-a')
    store.records.set('chat-b', { sessionId: 'session-1', cwd: root, updatedAt: 1 })
    const started = deferred<void>()
    const gate = deferred<void>()
    runtime.selectModelHandler = async () => {
      started.resolve()
      await gate.promise
    }

    const modelPromise = router.handleMessage(message('om-model', '/model deepseek/deepseek-chat', 'chat-a'))
    await started.promise
    await router.handleMessage(message('om-b', 'during model switch', 'chat-b'))
    await router.whenIdle('chat-b')

    expect(messaging.replies.find(reply => reply.messageId === 'om-b')?.text).toContain('另一个聊天')
    expect(runtime.calls.filter(call => call[0] === 'prompt')).toHaveLength(1)

    gate.resolve()
    await modelPromise
    await router.handleMessage(message('om-b2', 'after model switch', 'chat-b'))
    await router.whenIdle('chat-b')
    expect(runtime.calls.filter(call => call[0] === 'prompt')).toHaveLength(2)
    expect(runtime.calls.filter(call => call[0] === 'prompt').at(-1)?.[3]).toMatchObject({ chatId: 'chat-b' })
  })
})
