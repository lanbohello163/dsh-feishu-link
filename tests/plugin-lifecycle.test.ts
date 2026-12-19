import { describe, expect, it } from 'vitest'
import {
  Config,
  apply,
  inject,
  name,
  type ApplyDependencies,
  type FeishuBridgeService,
} from '../src/index.js'
import type { LarkFeishuTransportOptions } from '../src/connection/feishu-transport.js'
import type { ConnectionState } from '../src/types.js'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rawMessageEvent } from './helpers.js'

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

function createContext() {
  const logs: Array<[string, string]> = []
  const opened: unknown[] = []
  const disposers: Array<() => Promise<void> | void> = []
  const services: Record<string, unknown> = {}
  const agents: { list?: () => unknown[]; get?: (id: string) => unknown } = {}
  const domain = {
    closed: 0,
    table() {
      return {
        get: () => undefined,
        put: async () => {},
        entries: () => [][Symbol.iterator]() as IterableIterator<[string, unknown]>,
      }
    },
    async close() {
      this.closed++
    },
  }
  const ctx = {
    agents,
    logger: {
      info: (message: string) => logs.push(['info', message]),
      warn: (message: string) => logs.push(['warn', message]),
      error: (message: string) => logs.push(['error', message]),
    },
    storageDomain: {
      open: async (spec: unknown) => {
        opened.push(spec)
        return domain
      },
    },
    get(serviceName: string) { return services[serviceName] },
    provide(serviceName: string, value: unknown) {
      services[serviceName] = value
      return () => { delete services[serviceName] }
    },
    effect(execute: () => (() => Promise<void> | void)) {
      disposers.push(execute())
      return () => {}
    },
  }
  return { ctx, logs, opened, domain, disposers, services }
}

function createFakeTransportFactory(result?: { startError?: Error; closeError?: Error }) {
  const calls = {
    options: [] as LarkFeishuTransportOptions[],
    starts: 0,
    closes: 0,
    restarts: 0,
    order: [] as string[],
    sentTexts: [] as Array<{ chatId: string; text: string }>,
    sentCards: [] as Array<{ chatId: string; card: Record<string, unknown> }>,
    replyTexts: [] as Array<{ messageId: string; text: string }>,
  }
  const state: { value: ConnectionState } = { value: 'stopped' }
  const createTransport: NonNullable<ApplyDependencies['createTransport']> = (options) => {
    calls.options.push(options)
    return {
      async start() {
        calls.starts++
        calls.order.push('transport.start')
        if (result?.startError !== undefined) {
          state.value = 'failed'
          throw result.startError
        }
        state.value = 'connected'
      },
      async close() {
        calls.closes++
        calls.order.push('transport.close')
        if (result?.closeError !== undefined) throw result.closeError
        state.value = 'stopped'
      },
      async restart() {
        calls.restarts++
        state.value = 'connected'
      },
      connectionState: () => state.value,
      async replyText(messageId: string, text: string) { calls.replyTexts.push({ messageId, text }) },
      async reactOnIt() {},
      async replyCard() { return 'om_card_1' },
      async patchCard() {},
      async sendTextToChat(chatId: string, text: string) { calls.sentTexts.push({ chatId, text }) },
      async sendCardToChat(chatId: string, card: Record<string, unknown>) {
        calls.sentCards.push({ chatId, card })
        return 'om_sent_card'
      },
      async sendFile() {},
      async downloadMedia() {},
    }
  }
  return { createTransport, calls, state }
}

describe('plugin entry and lifecycle', () => {
  it('exports the Cordis entry metadata and required services', () => {
    expect(name).toBe('dsh-feishu-link')
    expect(inject).toEqual(['agents', 'storageDomain'])
    expect(Config({}).appId).toBe('')
  })

  it('stays loadable without credentials, logs guidance, and never starts a connection', async () => {
    const env = createContext()
    const factory = createFakeTransportFactory()
    const deps: ApplyDependencies = { createTransport: factory.createTransport, env: {} }
    const config = Config({ allowUsers: ['ou_owner'] })

    await expect(apply(env.ctx as never, config, deps)).resolves.toBeUndefined()

    expect(env.opened).toHaveLength(0)
    expect(factory.calls.starts).toBe(0)
    expect(env.logs.some(([level, message]) => level === 'error' && message.includes('appId'))).toBe(true)
  })

  it('does not start when the app secret is missing from both env and inline config', async () => {
    const env = createContext()
    const factory = createFakeTransportFactory()
    const config = Config({ appId: 'cli_0123456789abcdef' })

    await apply(env.ctx as never, config, {
      createTransport: factory.createTransport,
      env: { FEISHU_APP_SECRET: '   ' },
    })

    expect(factory.calls.starts).toBe(0)
    expect(env.logs.some(([, message]) => message.includes('AppSecret'))).toBe(true)
  })

  it('resolves a late-mounting credentials service in the background without blocking apply', async () => {
    const env = createContext()
    ;(env.ctx as unknown as { inject: unknown }).inject = () => {}
    const factory = createFakeTransportFactory()
    const config = Config({ appId: 'cli_0123456789abcdef', allowUsers: ['ou_owner'] })
    setTimeout(() => {
      env.services.credentials = {
        resolve: async (ref: string) => ref === 'FEISHU_APP_SECRET' ? { value: 'late-secret', source: 'file' } : undefined,
      }
    }, 30)

    await apply(env.ctx as never, config, {
      createTransport: factory.createTransport,
      env: {},
      credentialsWaitMs: 500,
      connectionWatchIntervalMs: 0,
    })

    // apply() returned immediately: the credentials service mounted 30ms later.
    expect(factory.calls.starts).toBe(0)
    await waitFor(() => factory.calls.starts === 1)
    expect(factory.calls.options[0]?.appSecret).toBe('late-secret')
    expect(factory.calls.starts).toBe(1)
    await env.disposers[0]!()
  })

  it('cancels the background credential wait when disposed before the secret appears', async () => {
    const env = createContext()
    ;(env.ctx as unknown as { inject: unknown }).inject = () => {}
    const factory = createFakeTransportFactory()
    const config = Config({ appId: 'cli_0123456789abcdef', allowUsers: ['ou_owner'] })
    setTimeout(() => {
      env.services.credentials = {
        resolve: async (ref: string) => ref === 'FEISHU_APP_SECRET' ? { value: 'too-late-secret', source: 'file' } : undefined,
      }
    }, 120)

    await apply(env.ctx as never, config, {
      createTransport: factory.createTransport,
      env: {},
      credentialsWaitMs: 500,
      connectionWatchIntervalMs: 0,
    })
    expect(factory.calls.starts).toBe(0)
    await env.disposers[0]!()
    await new Promise(resolve => setTimeout(resolve, 250))
    expect(factory.calls.starts).toBe(0)
    expect(factory.calls.options).toHaveLength(0)
  })

  it('restarts a terminally failed connection and stops restarting after disposal', async () => {
    const env = createContext()
    const factory = createFakeTransportFactory({ startError: new Error('ws down') })
    const config = Config({ appId: 'cli_0123456789abcdef', appSecret: 'secret', allowUsers: ['ou_owner'] })

    await apply(env.ctx as never, config, {
      createTransport: factory.createTransport,
      env: {},
      credentialsWaitMs: 0,
      connectionWatchIntervalMs: 5,
    })
    await waitFor(() => factory.calls.restarts >= 1)
    expect(factory.state.value).toBe('connected')

    await env.disposers[0]!()
    const restarts = factory.calls.restarts
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(factory.calls.restarts).toBe(restarts)
  })

  it('restarts a connection that stays in the starting state past the timeout', async () => {
    const env = createContext()
    const factory = createFakeTransportFactory()
    const config = Config({ appId: 'cli_0123456789abcdef', appSecret: 'secret', allowUsers: ['ou_owner'] })
    await apply(env.ctx as never, config, {
      createTransport: factory.createTransport,
      env: {},
      credentialsWaitMs: 0,
      connectionWatchIntervalMs: 5,
      connectionStartingTimeoutMs: 20,
    })
    await new Promise(resolve => setImmediate(resolve))
    expect(factory.state.value).toBe('connected')

    factory.state.value = 'starting'
    await waitFor(() => factory.calls.restarts >= 1)
    expect(factory.state.value).toBe('connected')
    await env.disposers[0]!()
  })

  it('opens storage, creates the transport with the resolved secret, starts it, and registers cleanup', async () => {
    const env = createContext()
    const factory = createFakeTransportFactory()
    const config = Config({
      appId: 'cli_0123456789abcdef',
      appSecretEnv: 'CUSTOM_FEISHU_SECRET',
      appSecret: 'inline-secret',
      allowUsers: ['ou_owner'],
    })

    await apply(env.ctx as never, config, {
      createTransport: factory.createTransport,
      env: { CUSTOM_FEISHU_SECRET: 'env-secret' },
    })
    await new Promise(resolve => setImmediate(resolve))

    expect(env.opened).toHaveLength(1)
    expect(env.opened[0]).toMatchObject({ name: 'feishu_bridge', version: 1 })
    expect(factory.calls.options).toHaveLength(1)
    expect(factory.calls.options[0]).toMatchObject({
      appId: 'cli_0123456789abcdef',
      appSecret: 'env-secret',
    })
    expect(typeof factory.calls.options[0]!.onEvent).toBe('function')
    expect(factory.calls.starts).toBe(1)
    expect(env.logs.some(([level, message]) => level === 'info' && message.includes('loaded'))).toBe(true)
    expect(env.disposers).toHaveLength(1)
    expect(factory.state.value).toBe('connected')

    await env.disposers[0]!()
    expect(factory.calls.closes).toBe(1)
    expect(env.domain.closed).toBe(1)
    expect(factory.calls.order).toEqual(['transport.start', 'transport.close'])
    await env.disposers[0]!()
    expect(factory.calls.closes).toBe(1)
    expect(env.domain.closed).toBe(1)
  })

  it('warns when allowUsers is empty but still loads the transport so the user can discover open_id values', async () => {
    const env = createContext()
    const factory = createFakeTransportFactory()
    const config = Config({ appId: 'cli_0123456789abcdef', appSecret: 'secret', allowUsers: [] })

    await apply(env.ctx as never, config, { createTransport: factory.createTransport, env: {} })
    await new Promise(resolve => setImmediate(resolve))

    expect(env.logs.some(([level, message]) => level === 'warn' && message.includes('allowUsers'))).toBe(true)
    expect(factory.calls.starts).toBe(1)
  })

  it('logs an asynchronous WebSocket start failure without making apply reject', async () => {
    const env = createContext()
    const factory = createFakeTransportFactory({ startError: new Error('network refused') })
    const config = Config({ appId: 'cli_0123456789abcdef', appSecret: 'secret', allowUsers: ['ou_owner'] })

    await expect(apply(env.ctx as never, config, {
      createTransport: factory.createTransport,
      env: {},
    })).resolves.toBeUndefined()
    await new Promise(resolve => setImmediate(resolve))

    expect(env.logs.some(([level, message]) => level === 'error' && message.includes('network refused'))).toBe(true)
    expect(factory.state.value).toBe('failed')
  })

  it('closes storage even if transport.close throws during disposal', async () => {
    const env = createContext()
    const factory = createFakeTransportFactory({ closeError: new Error('close failed') })
    const config = Config({ appId: 'cli_0123456789abcdef', appSecret: 'secret', allowUsers: ['ou_owner'] })
    await apply(env.ctx as never, config, { createTransport: factory.createTransport, env: {} })
    await new Promise(resolve => setImmediate(resolve))

    await env.disposers[0]!()

    expect(env.domain.closed).toBe(1)
    expect(factory.calls.closes).toBe(1)
    expect(env.logs.some(([level, message]) => level === 'error' && message.includes('close failed'))).toBe(true)
  })

  it('closes the opened storage domain when transport construction throws', async () => {
    const env = createContext()
    const config = Config({ appId: 'cli_0123456789abcdef', appSecret: 'secret', allowUsers: ['ou_owner'] })

    await expect(apply(env.ctx as never, config, {
      env: {},
      createTransport: () => { throw new Error('transport setup failed') },
    })).rejects.toThrow('transport setup failed')

    expect(env.domain.closed).toBe(1)
  })

  it('provides ctx.feishuBridge.status() for live connection diagnostics', async () => {
    const env = createContext()
    const factory = createFakeTransportFactory()
    const config = Config({
      appId: 'cli_0123456789abcdef',
      appSecret: 'secret',
      allowUsers: ['ou_owner'],
      defaultCwd: 'D:/work',
      allowedWorkspaces: ['D:/extra'],
    })
    await apply(env.ctx as never, config, { createTransport: factory.createTransport, env: {} })
    await new Promise(resolve => setImmediate(resolve))

    const service = env.services.feishuBridge as FeishuBridgeService
    expect(service.status()).toEqual({
      connectionState: 'connected',
      appId: 'cli_0123456789abcdef',
      defaultCwd: 'D:/work',
      allowUsersConfigured: true,
      allowedWorkspacesConfigured: 1,
    })
    await service.sendMessage('oc_target', 'hello from another plugin')
    expect(factory.calls.sentTexts).toEqual([{ chatId: 'oc_target', text: 'hello from another plugin' }])

    await env.disposers[0]!()
    expect(env.services.feishuBridge).toBeUndefined()
  })

  it('dispatches whitelisted workspace card actions to the router and ignores other operators', async () => {
    const env = createContext()
    const factory = createFakeTransportFactory()
    const cwd = process.cwd()
    const rawAgent = {
      id: 'session-1', status: 'idle' as const,
      session: { header: { id: 'session-1', cwd, createdAt: 1 }, snapshotEvents: () => [] },
      model: { current: () => undefined, select() {} },
      followup() {}, steer() {}, cancel() {}, async whenIdle() {},
    }
    env.services.workspaceRegistry = {
      list: () => [{ id: 'ws_1', title: 'bridge', path: cwd, sessionIds: [] }],
      create: async () => ({ id: 'ws_1', title: 'bridge', path: cwd, sessionIds: [] }),
    }
    env.services.sessionController = {
      create: async () => ({ sessionId: 'session-1' }),
      resolveAgent: async () => ({ agent: rawAgent }),
      list: async () => ({ items: [] }),
    }
    env.ctx.agents.list = () => []
    env.ctx.agents.get = () => undefined
    const config = Config({
      appId: 'cli_0123456789abcdef', appSecret: 'secret', allowUsers: ['ou_owner'], defaultCwd: cwd,
    })
    await apply(env.ctx as never, config, { createTransport: factory.createTransport, env: {} })
    await new Promise(resolve => setImmediate(resolve))
    const handler = factory.calls.options[0]!.onCardAction
    expect(typeof handler).toBe('function')

    handler!({
      operator: { open_id: 'ou_other' }, context: { open_chat_id: 'chat-1', open_message_id: 'card-1' },
        action: { value: { type: 'project:switch', workspaceId: 'ws_1' } },
    })
    await new Promise(resolve => setImmediate(resolve))
    expect(factory.calls.sentTexts).toHaveLength(0)

    const toastReply = handler!({
      operator: { open_id: 'ou_owner' }, context: { open_chat_id: 'chat-1', open_message_id: 'card-1' },
        action: { value: { type: 'project:switch', workspaceId: 'ws_1' } },
    })
    expect(JSON.stringify(toastReply)).toContain('正在切换项目')
    await waitFor(() => factory.calls.sentTexts.length > 0)
    expect(factory.calls.sentTexts.some(entry => entry.text.includes('已切换到项目 bridge'))).toBe(true)

    handler!({
      operator: { open_id: 'ou_owner' }, context: { open_chat_id: 'chat-1', open_message_id: 'card-1' },
        action: { value: { type: 'project:list' } },
    })
    await waitFor(() => factory.calls.sentCards.length > 0)
    expect(factory.calls.sentCards.at(-1)?.card.schema).toBe('2.0')
    expect(JSON.stringify(factory.calls.sentCards.at(-1)?.card)).toContain('bridge')
    await env.disposers[0]!()
  })

  it('/diag writes the local JSON report and replies with its path', async () => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-feishu-diag-'))
    const previousHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    const env = createContext()
    const factory = createFakeTransportFactory()
    const config = Config({
      appId: 'cli_0123456789abcdef', appSecret: 'secret', allowUsers: ['ou_owner'], defaultCwd: 'D:/work',
    })
    try {
      await apply(env.ctx as never, config, { createTransport: factory.createTransport, env: {} })
      const onEvent = factory.calls.options[0]!.onEvent
      onEvent(rawMessageEvent({ messageId: 'om_diag', openId: 'ou_owner', text: '/diag' }))
      await waitFor(() => factory.calls.replyTexts.length > 0)

      const target = join(home, 'dsh-feishu-link-diag.json')
      const reply = factory.calls.replyTexts.at(-1)!.text
      expect(reply).toContain('dsh-feishu-link 诊断')
      expect(reply).toContain(target)

      const report = JSON.parse(await readFile(target, 'utf8')) as Record<string, any>
      expect(report.chatId).toBe('oc_chat_1')
      expect(report.connectionState).toBe('connected')
      expect(report.reportPath).toBe(target)
      expect(report.streaming).toBe(true)
      expect(report.allowUsersConfigured).toBe(true)
      expect(report.gatewayStats.accepted).toBeGreaterThanOrEqual(1)
      expect(typeof report.pluginVersion).toBe('string')
      expect(report.recentLogs.length).toBeGreaterThan(0)
      expect(JSON.stringify(report)).not.toContain('secret')
    } finally {
      await env.disposers[0]?.()
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
      await rm(home, { recursive: true, force: true })
    }
  })
})
