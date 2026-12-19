import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBridge } from '../src/bridge/bridge.js'
import { Config } from '../src/config.js'
import { WorkspacePolicy } from '../src/router/workspace-policy.js'
import type {
  BindingRecord,
  ConnectionState,
  IncomingMessage,
  PromptOutcome,
  SessionSummary,
} from '../src/types.js'
import { rawMessageEvent } from './helpers.js'

class FakeAgent {
  status: 'idle' | 'running' = 'idle'
  constructor(readonly id: string, readonly cwd: string) {}
  model = { current: () => undefined }
}

class FakeRuntime {
  agents = new Map<string, FakeAgent>()
  nextId = 0
  prompts: IncomingMessage[] = []
  creates = 0
  async createAgent(cwd: string) {
    const agent = new FakeAgent(`session-${++this.nextId}`, cwd)
    this.agents.set(agent.id, agent)
    this.creates++
    return agent
  }
  async resumeAgent(id: string) {
    const agent = this.agents.get(id)
    if (agent === undefined) throw new Error('not found')
    return agent
  }
  getLiveAgent(id: string) { return this.agents.get(id) }
  async prompt(_agent: FakeAgent, text: string, context: { chatId: string; messageId: string }): Promise<PromptOutcome> {
    this.prompts.push({ ...context, text } as IncomingMessage)
    return { kind: 'completed', text: `agent says: ${text}` }
  }
  async steer() {}
  async cancel() {}
  async selectModel() {}
  async listSessions(): Promise<SessionSummary[]> { return [] }
}

class FakeMessaging {
  state: ConnectionState = 'connected'
  replies: Array<{ messageId: string; text: string }> = []
  reactions: string[] = []
  connectionState() { return this.state }
  async replyText(messageId: string, text: string) { this.replies.push({ messageId, text }) }
  async reactOnIt(messageId: string) { this.reactions.push(messageId) }
}

class MemoryStore {
  records = new Map<string, BindingRecord>()
  get(chatId: string) { return this.records.get(chatId) }
  async put(chatId: string, binding: BindingRecord) { this.records.set(chatId, binding) }
}

describe('bridge integration', () => {
  let base: string
  let root: string
  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'feishu-bridge-integration-'))
    root = await realpath(base)
  })
  afterAll(async () => {
    await rm(base, { recursive: true, force: true })
  })

  function setup(allowUsers = ['ou_owner']) {
    const runtime = new FakeRuntime()
    const messaging = new FakeMessaging()
    const store = new MemoryStore()
    const config = Config({ appId: 'cli_0123456789abcdef', allowUsers, defaultCwd: root })
    const bridge = createBridge({
      config,
      runtime,
      messaging,
      store,
      workspacePolicy: new WorkspacePolicy({ defaultCwd: root }),
      logger: { info() {}, warn() {}, error() {} },
    })
    return { bridge, runtime, messaging, store }
  }

  it('moves a raw Feishu event through allowlist, dedupe, reaction, Agent prompt and reply exactly once', async () => {
    const { bridge, runtime, messaging, store } = setup()

    expect(bridge.gateway.handleEvent(rawMessageEvent()).status).toBe('accepted')
    expect(bridge.gateway.handleEvent(rawMessageEvent()).status).toBe('duplicate')
    await new Promise(resolve => setImmediate(resolve))
    await bridge.router.whenIdle('oc_chat_1')

    expect(runtime.creates).toBe(1)
    expect(runtime.prompts).toEqual([{
      chatId: 'oc_chat_1',
      messageId: 'om_1',
      text: '你好',
    }])
    expect(messaging.reactions).toEqual(['om_1'])
    expect(messaging.replies).toEqual([{ messageId: 'om_1', text: 'agent says: 你好' }])
    expect(store.records.get('oc_chat_1')?.sessionId).toBe('session-1')
  })

  it('never triggers the Agent for a non-whitelisted sender', async () => {
    const { bridge, runtime, messaging } = setup()

    const first = bridge.gateway.handleEvent(rawMessageEvent({ openId: 'ou_intruder' }))
    const retry = bridge.gateway.handleEvent(rawMessageEvent({ openId: 'ou_intruder', eventId: 'evt_other' }))
    await new Promise(resolve => setImmediate(resolve))

    expect(first.status).toBe('denied')
    expect(retry.status).toBe('denied')
    expect(runtime.creates).toBe(0)
    expect(runtime.prompts).toHaveLength(0)
    expect(messaging.reactions).toHaveLength(0)
    expect(messaging.replies).toHaveLength(0)
  })
})
