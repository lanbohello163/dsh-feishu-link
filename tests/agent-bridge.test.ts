import { describe, expect, it } from 'vitest'
import {
  DshAgentRuntime,
  promptOutcomeForMessage,
  promptOutcomeFromEvents,
  type DshAgentLike,
  type DshAgentsPort,
  type DshSessionControllerPort,
  type DshSessionEventLike,
} from '../src/bridge/dsh-agent-runtime.js'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

function event(
  seq: number,
  type: string,
  data: Record<string, unknown> = {},
): DshSessionEventLike {
  return { seq, type, data }
}

function assistant(seq: number, text: string): DshSessionEventLike {
  return event(seq, 'assistant/message', {
    message: { role: 'assistant', content: [{ type: 'text', text }] },
  })
}

function turnEnd(seq: number, reason: Record<string, unknown>): DshSessionEventLike {
  return event(seq, 'turn/end', { reason })
}

class FakeRawAgent implements DshAgentLike {
  readonly id: string
  status: 'idle' | 'running' = 'idle'
  readonly session: {
    header: { id: string; cwd?: string; createdAt: number }
    snapshotEvents: () => readonly DshSessionEventLike[]
  }
  readonly events: DshSessionEventLike[]
  readonly pendingMessages: Array<{ id: string }> = []
  readonly inbox = {
    nextTurn: this.pendingMessages,
    nextStep: [] as Array<{ id: string }>,
    remove: (messageId: string): boolean => {
      const index = this.pendingMessages.findIndex(message => message.id === messageId)
      if (index === -1) return false
      this.pendingMessages.splice(index, 1)
      return true
    },
  }
  deferFollowup = false
  manualTurn = false
  readonly followups: unknown[] = []
  readonly steers: unknown[] = []
  readonly cancels: unknown[] = []
  readonly listeners = new Map<string, Set<(...args: unknown[]) => unknown>>()
  readonly ctx = {
    on: (eventName: string, listener: (...args: unknown[]) => unknown) => {
      const listeners = this.listeners.get(eventName) ?? new Set()
      listeners.add(listener)
      this.listeners.set(eventName, listeners)
      return () => { listeners.delete(listener) }
    },
  }
  emit(eventName: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(eventName) ?? [])]) listener(...args)
  }
  readonly selections: Array<{ provider: string; model: string }> = []
  selected?: { provider: string; model: string }
  nextSeq: number
  turnCounter = 0
  whenIdleHandler?: () => Promise<void>
  readonly model = {
    current: () => this.selected,
    select: (selection: { provider: string; model: string }) => {
      this.selected = selection
      this.selections.push(selection)
    },
  }

  constructor(id: string, cwd?: string, events: DshSessionEventLike[] = []) {
    this.id = id
    this.events = events
    this.nextSeq = events.length === 0 ? 0 : Math.max(...events.map(e => e.seq)) + 1
    this.session = {
      header: { id, ...(cwd === undefined ? {} : { cwd }), createdAt: 100 },
      snapshotEvents: () => this.events,
    }
  }

  followup(message: unknown): void {
    this.followups.push(message)
    if (this.deferFollowup) {
      const id = (message as { id?: string }).id
      if (id !== undefined) this.pendingMessages.push({ id })
      return
    }
    const turn = ++this.turnCounter
    this.events.push(event(this.nextSeq++, 'turn/start', { turn }))
    this.events.push(event(this.nextSeq++, 'user/message', message as Record<string, unknown>))
    if (this.manualTurn) return
    this.events.push(event(this.nextSeq++, 'assistant/message', {
      turn,
      message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
    }))
    this.events.push(event(this.nextSeq++, 'turn/end', { turn, reason: { kind: 'completed' } }))
  }
  steer(message: unknown): void { this.steers.push(message) }
  cancel(cause: unknown, options?: unknown): void { this.cancels.push({ cause, options }) }
  async whenIdle(): Promise<void> { await this.whenIdleHandler?.() }
}

class FakeAgentsPort implements DshAgentsPort {
  readonly live = new Map<string, FakeRawAgent>()
  readonly createCalls: unknown[] = []
  readonly resumeCalls: unknown[] = []
  readonly created: FakeRawAgent[] = []

  get(id: string): FakeRawAgent | undefined { return this.live.get(id) }
  list(): FakeRawAgent[] { return [...this.live.values()] }
  async create(options: unknown): Promise<{ agent: FakeRawAgent; dispose(): Promise<void> }> {
    this.createCalls.push(options)
    const opts = options as { sessionId: string; meta?: { cwd?: string } }
    const agent = new FakeRawAgent(opts.sessionId, opts.meta?.cwd)
    this.created.push(agent)
    this.live.set(agent.id, agent)
    return { agent, dispose: async () => { this.live.delete(agent.id) } }
  }
  async resume(options: unknown): Promise<{ agent: FakeRawAgent; dispose(): Promise<void> }> {
    this.resumeCalls.push(options)
    const opts = options as { resumeSessionId: string }
    const agent = this.live.get(opts.resumeSessionId)
    if (agent === undefined) throw new Error(`resume failed: ${opts.resumeSessionId}`)
    return { agent, dispose: async () => { this.live.delete(agent.id) } }
  }
}

describe('promptOutcomeFromEvents', () => {
  it('returns only the assistant text produced after the baseline', () => {
    const events = [
      assistant(0, 'old answer'),
      turnEnd(1, { kind: 'completed' }),
      event(2, 'user/message', {}),
      assistant(3, 'new answer'),
      turnEnd(4, { kind: 'completed' }),
    ]
    expect(promptOutcomeFromEvents(events, 1)).toEqual({ kind: 'completed', text: 'new answer' })
  })

  it('picks the last text-bearing assistant message of a multi-step turn', () => {
    const events = [
      assistant(0, 'working...'),
      event(1, 'tool/call', {}),
      assistant(2, 'final answer'),
      turnEnd(3, { kind: 'completed' }),
    ]
    expect(promptOutcomeFromEvents(events, -1)).toEqual({ kind: 'completed', text: 'final answer' })
  })

  it('returns empty when the turn produced no text blocks', () => {
    const events = [
      event(0, 'assistant/message', {
        message: { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'x', arguments: '{}' }] },
      }),
      turnEnd(1, { kind: 'completed' }),
    ]
    expect(promptOutcomeFromEvents(events, -1)).toEqual({ kind: 'empty' })
    expect(promptOutcomeFromEvents([], -1)).toEqual({ kind: 'empty' })
  })

  it('maps aborted and interrupted turn endings to cancelled, not the prior turn text', () => {
    const aborted = [
      assistant(0, 'old'),
      turnEnd(1, { kind: 'completed' }),
      turnEnd(2, { kind: 'aborted', reason: { kind: 'user' } }),
    ]
    expect(promptOutcomeFromEvents(aborted, 1)).toEqual({ kind: 'cancelled', reason: 'user' })
    expect(promptOutcomeFromEvents([turnEnd(0, { kind: 'interrupted' })], -1)).toEqual({ kind: 'cancelled' })
  })

  it('maps an errored turn to failed with the model failure message', () => {
    const events = [
      turnEnd(0, { kind: 'error', error: { message: 'quota exceeded', code: 'QUOTA' } }),
    ]
    expect(promptOutcomeFromEvents(events, -1)).toEqual({ kind: 'failed', message: 'quota exceeded' })
  })

  it('ignores older failed turns before the new baseline', () => {
    const events = [
      turnEnd(0, { kind: 'error', error: { message: 'old failure' } }),
      assistant(1, 'recovered'),
      turnEnd(2, { kind: 'completed' }),
    ]
    expect(promptOutcomeFromEvents(events, 0)).toEqual({ kind: 'completed', text: 'recovered' })
  })

  it('attributes the answer to the exact UserMessage id even when another turn interleaves first', () => {
    const events = [
      event(0, 'turn/start', { turn: 1 }),
      event(1, 'user/message', { id: 'other-message' }),
      assistant(2, 'other answer'),
      event(3, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
      event(4, 'turn/start', { turn: 2 }),
      event(5, 'user/message', { id: 'feishu-message' }),
      assistant(6, 'our answer'),
      event(7, 'turn/end', { turn: 2, reason: { kind: 'completed' } }),
      event(8, 'turn/start', { turn: 3 }),
      event(9, 'user/message', { id: 'desktop-message' }),
      assistant(10, 'later desktop answer'),
      event(11, 'turn/end', { turn: 3, reason: { kind: 'completed' } }),
    ]

    expect(promptOutcomeForMessage(events, -1, 'feishu-message')).toEqual({
      kind: 'completed',
      text: 'our answer',
    })
  })

  it('reports an unadmitted bridged message as cancelled instead of reusing another turn', () => {
    const events = [
      event(0, 'turn/start', { turn: 1 }),
      event(1, 'user/message', { id: 'desktop-message' }),
      assistant(2, 'desktop answer'),
      event(3, 'turn/end', { turn: 1, reason: { kind: 'completed' } }),
    ]
    expect(promptOutcomeForMessage(events, -1, 'feishu-message')).toEqual({
      kind: 'cancelled',
      reason: 'not-admitted',
    })
  })

  it('uses only the matched turn error for the bridged message', () => {
    const events = [
      event(0, 'turn/start', { turn: 1 }),
      event(1, 'user/message', { id: 'feishu-message' }),
      event(2, 'turn/end', { turn: 1, reason: { kind: 'error', error: { message: 'our failure' } } }),
      event(3, 'turn/start', { turn: 2 }),
      event(4, 'user/message', { id: 'desktop-message' }),
      assistant(5, 'desktop success'),
      event(6, 'turn/end', { turn: 2, reason: { kind: 'completed' } }),
    ]

    expect(promptOutcomeForMessage(events, -1, 'feishu-message')).toEqual({
      kind: 'failed',
      message: 'our failure',
    })
  })
})

describe('DshAgentRuntime', () => {
  it('creates through sessionController.create + resolveAgent when available', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-9', 'C:\\work')
    const createCalls: unknown[] = []
    const resolveCalls: string[] = []
    const controller: DshSessionControllerPort = {
      async create(request) {
        createCalls.push(request)
        return { sessionId: 'session-9' }
      },
      async resolveAgent(sessionId) {
        resolveCalls.push(sessionId)
        return { agent: raw }
      },
      async list() { return { items: [] } },
    }
    const runtime = new DshAgentRuntime({ agents, sessionController: controller })

    const agent = await runtime.createAgent('C:\\work')

    expect(createCalls).toEqual([{ cwd: 'C:\\work' }])
    expect(resolveCalls).toEqual(['session-9'])
    expect(agents.createCalls).toHaveLength(0)
    expect(agent.id).toBe('session-9')
    expect(agent.cwd).toBe('C:\\work')
  })

  it('falls back to agents.create with a generated SessionId when sessionController is absent', async () => {
    const agents = new FakeAgentsPort()
    const runtime = new DshAgentRuntime({
      agents,
      generateSessionId: () => 'session-generated-1',
    })

    const agent = await runtime.createAgent('C:\\fallback')

    expect(agents.createCalls).toEqual([
      { sessionId: 'session-generated-1', meta: { cwd: 'C:\\fallback' } },
    ])
    expect(agent.id).toBe('session-generated-1')
    expect(agent.cwd).toBe('C:\\fallback')
  })

  it('returns a live agent before asking sessionController to resume', async () => {
    const agents = new FakeAgentsPort()
    const live = new FakeRawAgent('session-live', 'C:\\live')
    agents.live.set(live.id, live)
    let resolveCalls = 0
    const controller: DshSessionControllerPort = {
      async create() { return { sessionId: 'unused' } },
      async resolveAgent() {
        resolveCalls++
        return { agent: new FakeRawAgent('wrong') }
      },
      async list() { return { items: [] } },
    }
    const runtime = new DshAgentRuntime({ agents, sessionController: controller })

    const agent = await runtime.resumeAgent('session-live')

    expect(agent.id).toBe('session-live')
    expect(resolveCalls).toBe(0)
    expect(agents.resumeCalls).toHaveLength(0)
  })

  it('resumes a cold session through sessionController.resolveAgent', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-cold', 'C:\\cold')
    let resolveCalls: string[] = []
    const controller: DshSessionControllerPort = {
      async create() { return { sessionId: 'unused' } },
      async resolveAgent(sessionId) {
        resolveCalls.push(sessionId)
        return { agent: raw }
      },
      async list() { return { items: [] } },
    }
    const runtime = new DshAgentRuntime({ agents, sessionController: controller })

    const agent = await runtime.resumeAgent('session-cold')

    expect(resolveCalls).toEqual(['session-cold'])
    expect(agent.id).toBe('session-cold')
    expect(agents.resumeCalls).toHaveLength(0)
  })

  it('falls back to agents.resume without a sessionController', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-cold', 'C:\\cold')
    agents.live.set(raw.id, raw)
    const runtime = new DshAgentRuntime({ agents })
    // Remove it from the live registry to force the cold resume path.
    const originalGet = agents.get.bind(agents)
    agents.get = () => undefined

    const agent = await runtime.resumeAgent('session-cold')

    expect(agents.resumeCalls).toEqual([{ resumeSessionId: 'session-cold' }])
    expect(agent.id).toBe('session-cold')
    agents.get = originalGet
  })

  it('throws a sessionController resolution error without falling back', async () => {
    const agents = new FakeAgentsPort()
    const controller: DshSessionControllerPort = {
      async create() { return { sessionId: 'unused' } },
      async resolveAgent() { return { error: new Error('writer-held') } },
      async list() { return { items: [] } },
    }
    const runtime = new DshAgentRuntime({ agents, sessionController: controller })

    await expect(runtime.resumeAgent('session-x')).rejects.toThrow('writer-held')
    expect(agents.resumeCalls).toHaveLength(0)
  })

  it('submits a feishu-bridge sourced UserMessage and extracts only this turn', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-1', 'C:\\work', [
      assistant(0, 'stale answer'),
      turnEnd(1, { kind: 'completed' }),
    ])
    const runtime = new DshAgentRuntime({ agents })
    const agent = runtime.asRoutedAgent(raw)

    const outcome = await runtime.prompt(agent, '看看当前目录', {
      chatId: 'oc_chat',
      messageId: 'om_msg',
    })

    expect(outcome).toEqual({ kind: 'completed', text: 'answer' })
    expect(raw.followups).toHaveLength(1)
    expect(raw.followups[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: '看看当前目录' }],
      source: { kind: 'feishu-bridge', chatId: 'oc_chat', messageId: 'om_msg' },
    })
  })

  it('uses the same Feishu source for steer and calls model.select without a catalog dependency', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-1', 'C:\\work')
    const runtime = new DshAgentRuntime({ agents })
    const agent = runtime.asRoutedAgent(raw)

    await runtime.steer(agent, '先写测试', { chatId: 'oc_chat', messageId: 'om_steer' })
    await runtime.cancel(agent)
    await runtime.selectModel(agent, 'deepseek', 'deepseek-chat')

    expect(raw.steers[0]).toMatchObject({
      content: [{ type: 'text', text: '先写测试' }],
      source: { kind: 'feishu-bridge', chatId: 'oc_chat', messageId: 'om_steer' },
    })
    expect(raw.cancels).toEqual([{ cause: { kind: 'user' }, options: { keepInbox: true } }])
    expect(raw.selections).toEqual([{ provider: 'deepseek', model: 'deepseek-chat' }])
    expect(agent.model.current()).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
  })

  it('validates a model selection before changing the Agent model', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-1', 'C:\\work')
    const validations: unknown[] = []
    const runtime = new DshAgentRuntime({
      agents,
      validateModel: async (selection) => {
        validations.push(selection)
        if (selection.model === 'bad-model') throw new Error('model unavailable')
      },
    })
    const agent = runtime.asRoutedAgent(raw)

    await expect(runtime.selectModel(agent, 'deepseek', 'bad-model')).rejects.toThrow('model unavailable')
    expect(raw.selections).toHaveLength(0)

    await runtime.selectModel(agent, 'deepseek', 'deepseek-chat')
    expect(validations).toEqual([
      { provider: 'deepseek', model: 'bad-model' },
      { provider: 'deepseek', model: 'deepseek-chat' },
    ])
    expect(raw.selections).toEqual([{ provider: 'deepseek', model: 'deepseek-chat' }])
  })

  it('cancels only its own pending prompt and settles without cancelling a Desktop turn', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-1', 'C:\\work')
    raw.deferFollowup = true
    raw.whenIdleHandler = () => new Promise<void>(() => {})
    const runtime = new DshAgentRuntime({ agents })
    const agent = runtime.asRoutedAgent(raw)

    const promptPromise = runtime.prompt(agent, 'queued behind desktop', {
      chatId: 'oc_chat',
      messageId: 'om_queued',
    })
    expect(raw.pendingMessages).toHaveLength(1)

    await runtime.cancel(agent)
    await expect(promptPromise).resolves.toEqual({ kind: 'cancelled', reason: 'stopped' })
    expect(raw.pendingMessages).toHaveLength(0)
    expect(raw.cancels).toHaveLength(0)
  })

  it('cancels the Agent when its own prompt has already become the active turn', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-1', 'C:\\work')
    raw.deferFollowup = true
    const idle = deferred<void>()
    raw.whenIdleHandler = () => idle.promise
    const runtime = new DshAgentRuntime({ agents })
    const agent = runtime.asRoutedAgent(raw)

    const promptPromise = runtime.prompt(agent, 'active turn', {
      chatId: 'oc_chat',
      messageId: 'om_active',
    })
    const messageId = raw.pendingMessages[0]!.id
    raw.pendingMessages.length = 0
    raw.events.push(
      event(raw.nextSeq++, 'turn/start', { turn: 7 }),
      event(raw.nextSeq++, 'user/message', { id: messageId }),
    )

    await runtime.cancel(agent)
    expect(raw.cancels).toEqual([{ cause: { kind: 'user' }, options: { keepInbox: true } }])

    raw.events.push(
      assistant(raw.nextSeq++, 'cancelled answer'),
      event(raw.nextSeq++, 'turn/end', { turn: 7, reason: { kind: 'aborted', reason: { kind: 'user' } } }),
    )
    idle.resolve()
    await expect(promptPromise).resolves.toEqual({ kind: 'cancelled', reason: 'user' })
  })

  it('streams reasoning/text/tool updates scoped to this message turn and disposes listeners', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-1', 'C:\\work')
    raw.manualTurn = true
    const idle = deferred<void>()
    raw.whenIdleHandler = () => idle.promise
    const runtime = new DshAgentRuntime({ agents })
    const agent = runtime.asRoutedAgent(raw)
    const updates: Array<{ answer: string; reasoning: string; tools: unknown[]; todos?: readonly unknown[] }> = []
    const promptPromise = runtime.prompt(agent, 'stream me', {
      chatId: 'oc_chat', messageId: 'om_stream',
    }, {
      onUpdate: snapshot => { updates.push(snapshot) },
    })
    const turn = raw.turnCounter
    raw.emit('agent/assistant-stream', {
      agent: raw,
      frame: { type: 'start', attemptId: 'attempt-1', revision: 1, turn, step: 1 },
    })
    let chunkIndex = 0
    const frame = (chunk: unknown) => {
      raw.emit('agent/assistant-stream', {
        agent: raw,
        // Real DSH 0.3.0-rc.2 chunk frames carry no `turn`; only `start` does.
        frame: { type: 'chunk', attemptId: 'attempt-1', revision: 1, index: chunkIndex++, time: 1, chunk },
      })
    }
    frame({ type: 'reasoning-delta', text: '先想一下' })
    frame({ type: 'text-delta', text: '你好' })
    frame({ type: 'text-delta', text: '，世界' })
    frame({ type: 'tool-call-delta', id: 'c1', name: 'bash', argumentsDelta: '{"command":"ls"}' })
    raw.events.push(
      event(raw.nextSeq++, 'tool/call', {
        turn, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"ls"}',
      }),
      event(raw.nextSeq++, 'tool/result', {
        turn, step: 1,
        message: { role: 'tool', content: [], toolCallId: 'c1', source: { kind: 'tool', callId: 'c1' } },
      }),
      event(raw.nextSeq++, 'todo/write', {
        todos: [
          { content: '阅读现有代码', status: 'completed' },
          { content: '修改结算逻辑', status: 'in_progress' },
          { content: '运行相关测试', status: 'pending' },
        ],
      }),
    )
    frame({ type: 'text-delta', text: '!' })
    expect(updates.at(-1)).toMatchObject({
      answer: '你好，世界!',
      reasoning: '先想一下',
      tools: [{ id: 'c1', name: 'bash', status: 'completed' }],
      todos: [
        { content: '阅读现有代码', status: 'completed' },
        { content: '修改结算逻辑', status: 'in_progress' },
        { content: '运行相关测试', status: 'pending' },
      ],
    })
    raw.events.push(
      assistant(raw.nextSeq++, '你好，世界!'),
      event(raw.nextSeq++, 'turn/end', { turn, reason: { kind: 'completed' } }),
    )
    idle.resolve()
    await expect(promptPromise).resolves.toEqual({ kind: 'completed', text: '你好，世界!' })
    expect(raw.listeners.get('agent/assistant-stream')?.size ?? 0).toBe(0)
  })

  it('tracks PTC nested tool dispatches live and uses run_code description as summary', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-ptc', 'C:\\work')
    raw.manualTurn = true
    const idle = deferred<void>()
    raw.whenIdleHandler = () => idle.promise
    const runtime = new DshAgentRuntime({ agents })
    const agent = runtime.asRoutedAgent(raw)
    const updates: Array<{ tools: unknown[] }> = []
    const promptPromise = runtime.prompt(agent, 'write a report', {
      chatId: 'oc_chat', messageId: 'om_ptc',
    }, {
      onUpdate: snapshot => { updates.push(snapshot) },
    })
    const turn = raw.turnCounter
    const parent = 'call_run_code'
    const writeCall = `${parent}:ptc:1`
    const readCall = `${parent}:ptc:2`
    const push = (type: string, data: Record<string, unknown>) => {
      const appended = event(raw.nextSeq++, type, data)
      raw.events.push(appended)
      raw.emit('session/event', raw, appended)
    }
    push('tool/call', {
      turn, step: 1, callId: parent, name: 'run_code',
      arguments: JSON.stringify({ code: 'await tools.write(...)', description: '写周报' }),
    })
    expect(updates.at(-1)).toMatchObject({
      tools: [{ id: parent, name: 'run_code', status: 'running', summary: '写周报' }],
    })
    push('tool/ptc-dispatch-start', {
      rootCallId: parent, parentCallId: parent, subCallId: writeCall, name: 'write',
      arguments: { file_path: 'D:/proj/report.md', content: '# r' },
    })
    expect(updates.at(-1)).toMatchObject({
      tools: [
        { id: parent, name: 'run_code', status: 'running', summary: '写周报' },
        { id: writeCall, name: 'write', status: 'running' },
      ],
    })
    push('tool/ptc-dispatch', {
      rootCallId: parent, parentCallId: parent, subCallId: writeCall, name: 'write',
      arguments: { file_path: 'D:/proj/report.md', content: '# r' }, isError: false, content: [],
    })
    push('tool/ptc-dispatch-start', {
      rootCallId: parent, parentCallId: parent, subCallId: readCall, name: 'read',
      arguments: { file_path: 'D:/proj/report.md' },
    })
    push('tool/ptc-dispatch', {
      rootCallId: parent, parentCallId: parent, subCallId: readCall, name: 'read',
      arguments: { file_path: 'D:/proj/report.md' }, isError: true, content: [],
    })
    push('tool/result', {
      turn, step: 1,
      message: { role: 'tool', content: [], toolCallId: parent, source: { kind: 'tool', callId: parent } },
    })
    expect(updates.at(-1)).toMatchObject({
      tools: [
        { id: parent, name: 'run_code', status: 'completed', summary: '写周报' },
        { id: writeCall, name: 'write', status: 'completed' },
        { id: readCall, name: 'read', status: 'failed' },
      ],
    })
    raw.events.push(
      assistant(raw.nextSeq++, '周报完成'),
      event(raw.nextSeq++, 'turn/end', { turn, reason: { kind: 'completed' } }),
    )
    idle.resolve()
    await expect(promptPromise).resolves.toEqual({
      kind: 'completed',
      text: '周报完成',
      files: ['D:/proj/report.md'],
    })
    expect(raw.listeners.get('session/event')?.size ?? 0).toBe(0)
    expect(raw.listeners.get('agent/assistant-stream')?.size ?? 0).toBe(0)
  })

  it('installs an agent-scoped approval waterfall only during the bridged prompt', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-1', 'C:\\work')
    raw.manualTurn = true
    const idle = deferred<void>()
    raw.whenIdleHandler = () => idle.promise
    const approvalRequests: unknown[] = []
    const runtime = new DshAgentRuntime({
      agents,
      approvalHandler: async (request) => {
        approvalRequests.push(request)
        return 'allowed-once'
      },
    })
    const agent = runtime.asRoutedAgent(raw)
    const promptPromise = runtime.prompt(agent, 'need approval', {
      chatId: 'oc_chat', messageId: 'om_approval',
    })
    const listeners = [...(raw.listeners.get('approval/request') ?? [])]
    expect(listeners).toHaveLength(1)
    raw.events.push({
      seq: raw.nextSeq++,
      type: 'tool/call',
      data: { turn: raw.turnCounter, step: 1, callId: 'c1', name: 'bash', arguments: '{"command":"rm -rf temp"}' },
    })
    const next = async (): Promise<string> => 'unavailable'
    const outcome = await listeners[0]!(
      { agent: raw, toolName: 'bash', callId: 'c1', reason: '需要执行命令' },
      next,
    )
    expect(outcome).toBe('allowed-once')
    expect(approvalRequests).toEqual([{
      chatId: 'oc_chat',
      messageId: 'om_approval',
      toolName: 'bash',
      callId: 'c1',
      reason: '需要执行命令',
      argumentsSummary: '{"command":"rm -rf temp"}',
    }])
    raw.events.push(
      assistant(raw.nextSeq++, '允许后完成'),
      event(raw.nextSeq++, 'turn/end', { turn: raw.turnCounter, reason: { kind: 'completed' } }),
    )
    idle.resolve()
    await promptPromise
    expect(raw.listeners.get('approval/request')?.size ?? 0).toBe(0)
  })

  it('reads nested PTC approval arguments from ptc dispatch events', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-1', 'C:\\work')
    raw.manualTurn = true
    const idle = deferred<void>()
    raw.whenIdleHandler = () => idle.promise
    const approvalRequests: unknown[] = []
    const runtime = new DshAgentRuntime({
      agents,
      approvalHandler: async (request) => {
        approvalRequests.push(request)
        return 'allowed-once'
      },
    })
    const agent = runtime.asRoutedAgent(raw)
    const promptPromise = runtime.prompt(agent, 'nested approval', {
      chatId: 'oc_ptc', messageId: 'om_ptc_approval',
    })
    const listeners = [...(raw.listeners.get('approval/request') ?? [])]
    expect(listeners).toHaveLength(1)
    const parent = 'call_run_code'
    const sub = `${parent}:ptc:1`
    raw.events.push(
      {
        seq: raw.nextSeq++,
        type: 'tool/call',
        data: {
          turn: raw.turnCounter, step: 1, callId: parent, name: 'run_code',
          arguments: JSON.stringify({ code: 'await tools.write(...)', description: '写文件' }),
        },
      },
      {
        seq: raw.nextSeq++,
        type: 'tool/ptc-dispatch-start',
        data: {
          rootCallId: parent, parentCallId: parent, subCallId: sub, name: 'write',
          arguments: { file_path: 'D:/proj/a.md', content: 'x' },
        },
      },
    )
    const outcome = await listeners[0]!(
      { agent: raw, toolName: 'write', callId: sub, reason: '需要写文件' },
      async (): Promise<string> => 'unavailable',
    )
    expect(outcome).toBe('allowed-once')
    expect(approvalRequests).toEqual([{
      chatId: 'oc_ptc',
      messageId: 'om_ptc_approval',
      toolName: 'write',
      callId: sub,
      reason: '需要写文件',
      argumentsSummary: '{"file_path":"D:/proj/a.md","content":"x"}',
    }])
    raw.events.push(
      assistant(raw.nextSeq++, '已完成'),
      event(raw.nextSeq++, 'turn/end', { turn: raw.turnCounter, reason: { kind: 'completed' } }),
    )
    idle.resolve()
    await expect(promptPromise).resolves.toEqual({ kind: 'completed', text: '已完成' })
    expect(raw.listeners.get('approval/request')?.size ?? 0).toBe(0)
  })

  it('exposes the downstream approval answerer only in race approval mode', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-1', 'C:\\work')
    raw.manualTurn = true
    const idle = deferred<void>()
    raw.whenIdleHandler = () => idle.promise
    let captured: Record<string, unknown> | undefined
    const runtime = new DshAgentRuntime({
      agents,
      approvalMode: 'race',
      approvalHandler: async (request) => {
        captured = request as unknown as Record<string, unknown>
        return 'allowed-once'
      },
    })
    const agent = runtime.asRoutedAgent(raw)
    const promptPromise = runtime.prompt(agent, 'race approval', {
      chatId: 'oc_chat', messageId: 'om_race',
    })
    const listener = [...(raw.listeners.get('approval/request') ?? [])][0]!
    const desktopNext = async (): Promise<'rejected'> => 'rejected'
    await expect(listener(
      { agent: raw, toolName: 'bash', callId: 'c1' },
      desktopNext,
    )).resolves.toBe('allowed-once')
    expect(typeof captured?.competingDecision).toBe('function')
    await expect((captured!.competingDecision as () => Promise<string>)()).resolves.toBe('rejected')

    raw.events.push(
      assistant(raw.nextSeq++, 'done'),
      event(raw.nextSeq++, 'turn/end', { turn: raw.turnCounter, reason: { kind: 'completed' } }),
    )
    idle.resolve()
    await promptPromise
  })

  it('keeps a persistent agent-scoped approval listener for sessions bound to a chat, including Desktop-initiated agents', async () => {
    const agents = new FakeAgentsPort()
    const rootListeners = new Map<string, (payload: unknown) => void>()
    const rootEvents = {
      on: (eventName: string, listener: (payload: unknown) => void) => {
        rootListeners.set(eventName, listener)
        return () => rootListeners.delete(eventName)
      },
    }
    const calls: Array<Record<string, unknown>> = []
    const runtime = new DshAgentRuntime({
      agents,
      rootEvents,
      approvalMode: 'race',
      approvalHandler: async (request) => {
        calls.push(request as unknown as Record<string, unknown>)
        return 'rejected'
      },
    })
    runtime.setApprovalBinding('chat-1', 'session-desktop')
    const raw = new FakeRawAgent('session-desktop', 'C:\\work')
    agents.live.set(raw.id, raw)
    rootListeners.get('agent/created')!({ agent: raw })

    const listeners = [...(raw.listeners.get('approval/request') ?? [])]
    expect(listeners).toHaveLength(1)
    const signal = new AbortController().signal
    await expect(listeners[0]!(
      { agent: raw, toolName: 'bash', callId: 'c1', signal },
      async () => 'unavailable',
    )).resolves.toBe('rejected')
    expect(calls[0]).toMatchObject({ chatId: 'chat-1', toolName: 'bash', callId: 'c1' })
    expect(calls[0]!.signal).toBe(signal)
    expect(typeof calls[0]!.competingDecision).toBe('function')

    runtime.setApprovalBinding('chat-2', 'session-desktop')
    expect(raw.listeners.get('approval/request')?.size).toBe(1)
    await listeners[0]!(
      { agent: raw, toolName: 'bash', callId: 'c2' },
      async () => 'unavailable',
    )
    expect(calls[1]).toMatchObject({ chatId: 'chat-2', callId: 'c2' })

    runtime.setApprovalBinding('chat-1', undefined)
    expect(raw.listeners.get('approval/request')?.size ?? 0).toBe(1)
    runtime.setApprovalBinding('chat-2', undefined)
    expect(raw.listeners.get('approval/request')?.size ?? 0).toBe(0)
    runtime.dispose()
    expect(rootListeners.size).toBe(0)
  })

  it('does not install a duplicate per-prompt approval listener when the session already has a persistent binding', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-bound', 'C:\\work')
    raw.manualTurn = true
    const idle = deferred<void>()
    raw.whenIdleHandler = () => idle.promise
    agents.live.set(raw.id, raw)
    const runtime = new DshAgentRuntime({
      agents,
      approvalHandler: async () => 'allowed-once',
    })
    runtime.setApprovalBinding('chat-1', raw.id)
    expect(raw.listeners.get('approval/request')?.size).toBe(1)
    const promptPromise = runtime.prompt(runtime.asRoutedAgent(raw), 'bound prompt', {
      chatId: 'chat-1', messageId: 'om_bound',
    })
    expect(raw.listeners.get('approval/request')?.size).toBe(1)
    raw.events.push(
      assistant(raw.nextSeq++, 'done'),
      event(raw.nextSeq++, 'turn/end', { turn: raw.turnCounter, reason: { kind: 'completed' } }),
    )
    idle.resolve()
    await promptPromise
    expect(raw.listeners.get('approval/request')?.size).toBe(1)
    runtime.dispose()
    expect(raw.listeners.get('approval/request')?.size ?? 0).toBe(0)
  })

  it('lists session summaries from sessionController when present', async () => {
    const agents = new FakeAgentsPort()
    const listCalls: unknown[] = []
    const controller: DshSessionControllerPort = {
      async create() { return { sessionId: 'unused' } },
      async resolveAgent() { return { error: new Error('no') } },
      async list(request, signal) {
        listCalls.push([request, signal instanceof AbortSignal])
        return {
          items: [
            { sessionId: 's1', cwd: 'C:\\a', updatedAt: 10, running: false },
            { sessionId: 's2', cwd: 'C:\\b', updatedAt: 20, running: true },
          ],
        }
      },
    }
    const runtime = new DshAgentRuntime({ agents, sessionController: controller })

    await expect(runtime.listSessions()).resolves.toEqual([
      { sessionId: 's1', cwd: 'C:\\a', updatedAt: 10, running: false },
      { sessionId: 's2', cwd: 'C:\\b', updatedAt: 20, running: true },
    ])
    expect(listCalls).toHaveLength(1)
    expect(listCalls[0]).toEqual([{}, true])
  })

  it('lists live agents as summaries when sessionController is absent', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('s1', 'C:\\a')
    raw.status = 'running'
    agents.live.set(raw.id, raw)
    const runtime = new DshAgentRuntime({ agents })

    await expect(runtime.listSessions()).resolves.toEqual([
      { sessionId: 's1', cwd: 'C:\\a', updatedAt: 100, running: true },
    ])
  })

  it('creates a standard Workspace-backed session through sessionController when workspaceRegistry is present', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-ws', 'C:\\work')
    const createRequests: unknown[] = []
    const workspaces = [{ id: 'ws_1', title: 'work', path: 'C:\\work', sessionIds: [] }]
    const controller: DshSessionControllerPort = {
      async create(request) { createRequests.push(request); return { sessionId: 'session-ws' } },
      async resolveAgent() { return { agent: raw } },
      async list() { return { items: [] } },
    }
    const runtime = new DshAgentRuntime({
      agents,
      sessionController: controller,
      workspaceRegistry: {
        list: () => workspaces,
        create: async (path, title) => ({
          id: 'ws_1', path, title: title ?? 'work', sessionIds: [],
        }),
      },
    })

    const listed = await runtime.listWorkspaces()
    expect(listed).toEqual([{ id: 'ws_1', title: 'work', path: 'C:\\work', sessionIds: [] }])
    await expect(runtime.ensureWorkspace('C:\\work')).resolves.toMatchObject({ id: 'ws_1' })
    await runtime.createAgent('C:\\work', 'ws_1')
    expect(createRequests).toEqual([{ workspaceId: 'ws_1' }])
    expect(agents.createCalls).toHaveLength(0)
  })

  it('reads DSH 0.4 workspace directories from the default environment', async () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-ws4', 'C:\\work')
    const createRequests: unknown[] = []
    const controller: DshSessionControllerPort = {
      async create(request) { createRequests.push(request); return { sessionId: 'session-ws4' } },
      async resolveAgent() { return { agent: raw } },
      async list() {
        return {
          items: [{ sessionId: 's4', cwd: 'C:\\work', updatedAt: 5, running: false }],
        }
      },
    }
    const environments = new Map([['env_1', 'C:\\work']])
    const workspaces = [{ id: 'ws_4', title: 'work', defaultEnvironmentId: 'env_1', sessionIds: ['s-old'] }]
    const runtime = new DshAgentRuntime({
      agents,
      sessionController: controller,
      workspaceRegistry: {
        list: () => workspaces,
        create: async (path, title) => ({ id: 'ws_4', path, title: title ?? 'work', sessionIds: [] }),
        environments: {
          mainDirectory: (id) => {
            const directory = environments.get(id)
            if (directory === undefined) throw new Error(`unknown environment ${id}`)
            return directory
          },
        },
      },
    })

    await expect(runtime.listWorkspaces()).resolves.toEqual([
      { id: 'ws_4', title: 'work', path: 'C:\\work', sessionIds: ['s-old'] },
    ])
    await expect(runtime.ensureWorkspace('C:\\work')).resolves.toMatchObject({ id: 'ws_4', path: 'C:\\work' })
    await expect(runtime.attachSessionToWorkspace('s-new', 'C:\\work')).resolves.toBe('ws_4')
    await runtime.createAgent('C:\\work', 'ws_4')
    expect(createRequests).toEqual([{ workspaceId: 'ws_4' }])
    const sessions = await runtime.listSessions()
    expect(sessions).toEqual([
      expect.objectContaining({ sessionId: 's4', workspaceId: 'ws_4' }),
    ])
  })

  it('prefers workspaceRegistry.resolveByPath for path lookups when available', async () => {
    const agents = new FakeAgentsPort()
    const calls: string[] = []
    const workspace = { id: 'ws_canonical', title: 'work', defaultEnvironmentId: 'env_1', sessionIds: [] as string[] }
    const runtime = new DshAgentRuntime({
      agents,
      workspaceRegistry: {
        list: () => [workspace],
        create: async () => workspace,
        environments: { mainDirectory: () => 'C:\\real-work' },
        resolveByPath: async (path) => {
          calls.push(path)
          return workspace
        },
      },
    })

    await expect(runtime.attachSessionToWorkspace('s-canonical', 'C:\\link-work')).resolves.toBe('ws_canonical')
    expect(calls).toEqual(['C:\\link-work'])
  })

  it('merges sessionQuery corpus, controller state and title snapshots into session picker summaries', async () => {
    const agents = new FakeAgentsPort()
    const controller: DshSessionControllerPort = {
      async create() { return { sessionId: 'unused' } },
      async resolveAgent() { return { error: new Error('unused') } },
      async list() {
        return {
          items: [
            { sessionId: 's1', cwd: 'C:\\work', updatedAt: 500, running: true, blank: false },
          ],
        }
      },
    }
    const runtime = new DshAgentRuntime({
      agents,
      sessionController: controller,
      workspaceRegistry: {
        list: () => [{ id: 'ws_1', title: 'work', path: 'C:\\work', sessionIds: ['s1', 's2'] }],
        create: async () => ({ id: 'ws_1', title: 'work', path: 'C:\\work' }),
        archivedSessionIds: ['s2'],
      },
      sessionQuery: {
        async listSessions() {
          return [
            { header: { id: 's1', cwd: 'C:\\work', createdAt: 100 } },
            { header: { id: 's2', cwd: 'C:\\work', createdAt: 300 } },
            { header: { id: 'sub', cwd: 'C:\\work', createdAt: 400, origin: 'subagent' } },
            { header: { id: 'side', cwd: 'C:\\work', createdAt: 450, origin: 'side' } },
          ]
        },
        async readTitleSnapshots(ids) {
          return [
            { sessionId: ids[0], status: 'fulfilled', value: { title: '修复 M1 卡片', updatedAt: 700 } },
            { sessionId: ids[1], status: 'fulfilled', value: { title: '线上日志分析', updatedAt: 350 } },
          ]
        },
      },
    })

    const sessions = await runtime.listSessions()
    expect(sessions.map(session => session.sessionId)).toEqual(['s1', 's2'])
    expect(sessions[0]).toMatchObject({
      sessionId: 's1', title: '修复 M1 卡片', workspaceId: 'ws_1', running: true, updatedAt: 500,
    })
    expect(sessions[1]).toMatchObject({
      sessionId: 's2', title: '线上日志分析', workspaceId: 'ws_1', updatedAt: 350, running: false, archived: true,
    })
  })

  it('resolves optional DSH services at call time so a later workspace/session service activation is picked up', async () => {
    const agents = new FakeAgentsPort()
    const services: Record<string, unknown> = {}
    const runtime = new DshAgentRuntime({
      agents,
      serviceLookup: name => services[name],
    })
    await expect(runtime.listWorkspaces()).resolves.toEqual([])

    services.workspaceRegistry = {
      list: () => [{ id: 'ws_late', title: 'late', path: 'C:\\late', sessionIds: [] }],
      create: async () => ({ id: 'ws_late', title: 'late', path: 'C:\\late' }),
    }
    services.sessionController = {
      create: async () => ({ sessionId: 'late-session' }),
      resolveAgent: async () => ({ agent: new FakeRawAgent('late-session', 'C:\\late') }),
      list: async () => ({ items: [] }),
    }
    await expect(runtime.listWorkspaces()).resolves.toEqual([
      { id: 'ws_late', title: 'late', path: 'C:\\late', sessionIds: [] },
    ])
    const agent = await runtime.createAgent('C:\\late', 'ws_late')
    expect(agent.id).toBe('late-session')
    expect(agents.createCalls).toHaveLength(0)
  })

  it('lists user-invocable skills through sessionSkillCatalog and falls back to ctx.skills', async () => {
    const agents = new FakeAgentsPort()
    const services: Record<string, unknown> = {}
    const runtime = new DshAgentRuntime({ agents, serviceLookup: name => services[name] })
    let requestSeen: unknown
    services.sessionSkillCatalog = {
      list: async (request: unknown, signal: unknown) => {
        requestSeen = request
        expect(signal).toBeInstanceOf(AbortSignal)
        return {
          skills: [{ name: 'web-design', description: '设计网页', whenToUse: '做页面时', path: '/x/SKILL.md' }],
        }
      },
    }
    await expect(runtime.listSkills({ sessionId: 's1', cwd: 'C:\\work' })).resolves.toEqual([
      { name: 'web-design', description: '设计网页', whenToUse: '做页面时', path: '/x/SKILL.md' },
    ])
    expect(requestSeen).toEqual({ sessionId: 's1' })

    services.skills = {
      list: async () => [
        { name: 'user-skill', description: '可用', invocation: { userInvocable: true, modelInvocable: false } },
        { name: 'model-only', description: '仅模型', invocation: { userInvocable: false, modelInvocable: true } },
        { name: 'both', description: '两者', invocation: { userInvocable: true, modelInvocable: true } },
      ],
    }
    await expect(runtime.listSkills({ cwd: 'C:\\work' })).resolves.toEqual([
      { name: 'user-skill', description: '可用' },
      { name: 'both', description: '两者' },
    ])
  })
})

describe('observeRunning', () => {
  const timed = (
    seq: number,
    type: string,
    data: Record<string, unknown> = {},
    time = 1_000 + seq,
  ) => ({ ...event(seq, type, data), time })

  function runningAgent(): FakeRawAgent {
    const raw = new FakeRawAgent('session-running', 'C:\\work', [
      timed(0, 'turn/start', { turn: 1 }, 500),
      timed(1, 'turn/end', { turn: 1, reason: { kind: 'completed' } }, 600),
      timed(2, 'turn/start', { turn: 2 }, 7_000),
      timed(3, 'user/message', { id: 'u-desktop' }, 7_001),
      timed(4, 'assistant/message', {
        turn: 2, step: 1,
        message: { role: 'assistant', content: [{ type: 'text', text: '先看一下现状' }] },
        stream: [
          { type: 'reasoning-chunks', time0: 1, index: 0, dt: [], texts: ['先分析'] },
          { type: 'text-chunks', time0: 2, index: 1, dt: [], texts: ['先看一下现状'] },
        ],
      }, 7_100),
      timed(5, 'tool/call', { turn: 2, step: 1, callId: 'c1', name: 'bash', arguments: '{"cmd":"ls"}' }, 7_200),
      timed(6, 'todo/write', {
        todos: [
          { content: '梳理现状', status: 'completed' },
          { content: '改代码', status: 'in_progress' },
          { content: '跑测试', status: 'pending' },
        ],
      }, 7_300),
    ])
    raw.status = 'running'
    return raw
  }

  it('follows an already-running turn from its existing history through live chunks to its outcome', async () => {
    const agents = new FakeAgentsPort()
    const raw = runningAgent()
    agents.live.set(raw.id, raw)
    const runtime = new DshAgentRuntime({ agents })
    const agent = runtime.asRoutedAgent(raw)
    const updates: Array<{ answer: string; reasoning: string; tools: unknown[] }> = []
    const watch = runtime.observeRunning(agent, { onUpdate: snapshot => { updates.push(snapshot) } })
    expect(watch).toBeDefined()
    expect(watch!.startedAt).toBe(7_000)
    expect(watch!.initial).toMatchObject({
      answer: '先看一下现状',
      reasoning: '先分析',
      tools: [{ id: 'c1', name: 'bash', status: 'running' }],
      todos: [
        { content: '梳理现状', status: 'completed' },
        { content: '改代码', status: 'in_progress' },
        { content: '跑测试', status: 'pending' },
      ],
    })

    raw.emit('agent/assistant-stream', {
      agent: raw,
      frame: { type: 'start', attemptId: 'a2', revision: 1, turn: 2, step: 2 },
    })
    raw.emit('agent/assistant-stream', {
      agent: raw,
      frame: { type: 'chunk', attemptId: 'a2', revision: 1, index: 0, time: 1, chunk: { type: 'reasoning-delta', text: '再想想' } },
    })
    raw.emit('agent/assistant-stream', {
      agent: raw,
      frame: { type: 'chunk', attemptId: 'a2', revision: 1, index: 1, time: 2, chunk: { type: 'text-delta', text: '新结论' } },
    })
    expect(updates.at(-1)).toMatchObject({ answer: '先看一下现状新结论', reasoning: '先分析再想想' })
    expect(raw.followups).toHaveLength(0)

    const finalMessage = timed(7, 'assistant/message', {
      turn: 2, step: 2,
      message: { role: 'assistant', content: [{ type: 'text', text: '最终答复' }] },
    })
    const ended = timed(8, 'turn/end', { turn: 2, reason: { kind: 'completed' } })
    raw.events.push(finalMessage, ended)
    raw.emit('session/event', raw.session, ended)
    await expect(watch!.done).resolves.toEqual({ kind: 'completed', text: '最终答复' })
    expect(raw.listeners.get('session/event')?.size ?? 0).toBe(0)
    expect(raw.listeners.get('agent/assistant-stream')?.size ?? 0).toBe(0)
  })

  it('seeds and follows PTC nested dispatches for an already-running turn', async () => {
    const agents = new FakeAgentsPort()
    const parent = 'call_parent'
    const sub = `${parent}:ptc:1`
    const raw = new FakeRawAgent('session-ptc-running', 'C:\\work', [
      timed(0, 'turn/start', { turn: 1 }, 500),
      timed(1, 'user/message', { id: 'u-desktop' }, 501),
      timed(2, 'assistant/message', {
        turn: 1, step: 1,
        message: { role: 'assistant', content: [{ type: 'tool-call', id: parent, name: 'run_code', arguments: '{}' }] },
      }, 600),
      timed(3, 'tool/call', {
        turn: 1, step: 1, callId: parent, name: 'run_code',
        arguments: JSON.stringify({ code: 'await tools.write(...)', description: '并行写文件' }),
      }, 700),
      timed(4, 'tool/ptc-dispatch-start', {
        rootCallId: parent, parentCallId: parent, subCallId: sub, name: 'write',
        arguments: { file_path: 'D:/proj/watch.md', content: 'x' },
      }, 800),
    ])
    raw.status = 'running'
    agents.live.set(raw.id, raw)
    const runtime = new DshAgentRuntime({ agents })
    const updates: Array<{ tools: unknown[] }> = []
    const watch = runtime.observeRunning(runtime.asRoutedAgent(raw), {
      onUpdate: snapshot => { updates.push(snapshot) },
    })
    expect(watch).toBeDefined()
    expect(watch!.initial).toMatchObject({
      tools: [
        { id: parent, name: 'run_code', status: 'running', summary: '并行写文件' },
        { id: sub, name: 'write', status: 'running' },
      ],
    })
    const settled = timed(raw.nextSeq++, 'tool/ptc-dispatch', {
      rootCallId: parent, parentCallId: parent, subCallId: sub, name: 'write',
      arguments: { file_path: 'D:/proj/watch.md', content: 'x' }, isError: false, content: [],
    }, 900)
    raw.events.push(settled)
    raw.emit('session/event', raw.session, settled)
    expect(updates.at(-1)).toMatchObject({
      tools: [
        { id: parent, name: 'run_code', status: 'running' },
        { id: sub, name: 'write', status: 'completed' },
      ],
    })
    const ended = timed(raw.nextSeq++, 'turn/end', { turn: 1, reason: { kind: 'completed' } }, 1000)
    raw.events.push(assistant(raw.nextSeq++, '完成'), ended)
    raw.emit('session/event', raw.session, ended)
    await expect(watch!.done).resolves.toEqual({
      kind: 'completed',
      text: '完成',
      files: ['D:/proj/watch.md'],
    })
    expect(raw.listeners.get('session/event')?.size ?? 0).toBe(0)
  })

  it('stops following on stop() without cancelling the DSH turn', async () => {
    const agents = new FakeAgentsPort()
    const raw = runningAgent()
    agents.live.set(raw.id, raw)
    const runtime = new DshAgentRuntime({ agents })
    const watch = runtime.observeRunning(runtime.asRoutedAgent(raw))
    expect(watch).toBeDefined()
    watch!.stop()
    await expect(watch!.done).resolves.toEqual({ kind: 'cancelled', reason: 'watch-stopped' })
    expect(raw.cancels).toHaveLength(0)
    expect(raw.listeners.get('session/event')?.size ?? 0).toBe(0)
  })

  it('returns undefined for an idle agent', () => {
    const agents = new FakeAgentsPort()
    const raw = new FakeRawAgent('session-idle', 'C:\\work')
    agents.live.set(raw.id, raw)
    const runtime = new DshAgentRuntime({ agents })
    expect(runtime.observeRunning(runtime.asRoutedAgent(raw))).toBeUndefined()
  })
})
