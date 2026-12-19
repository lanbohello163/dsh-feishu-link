import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { apply, Config } from '../src/index.js'

describe('plugin under a real Cordis context', () => {
  it('activates, starts the transport once, and disposes effects exactly once', async () => {
    const ctx = new Context()
    let starts = 0
    let closes = 0
    let domainCloses = 0
    const domain = {
      table() {
        return {
          get: () => undefined,
          put: async () => {},
          entries: () => [][Symbol.iterator]() as IterableIterator<[string, unknown]>,
        }
      },
      async close() { domainCloses++ },
    }
    ctx.provide('agents', {})
    ctx.provide('storageDomain', {
      open: async () => domain,
    } as never)

    const plugin = {
      name: 'feishu-bridge-cordis-test',
      Config,
      inject: ['agents', 'storageDomain'],
      apply(pluginCtx: Context, config: ReturnType<typeof Config>) {
        return apply(pluginCtx, config, {
          env: {},
          createTransport() {
            return {
              async start() { starts++ },
              async close() { closes++ },
              connectionState: () => 'connected' as const,
              async replyText() {},
              async reactOnIt() {},
              async replyCard() { return 'om_card_1' },
              async patchCard() {},
              async sendTextToChat() {},
              async sendCardToChat() { return 'om_sent_card' },
              async sendFile() {},
              async downloadMedia() {},
            }
          },
        })
      },
    }

    const fiber = await ctx.plugin(plugin, Config({
      appId: 'cli_0123456789abcdef',
      appSecret: 'secret',
      allowUsers: ['ou_owner'],
    }))
    try {
      await new Promise(resolve => setImmediate(resolve))
      expect(fiber.uid).not.toBeNull()
      expect(starts).toBe(1)
      expect(ctx.get('feishuBridge')?.status().connectionState).toBe('connected')
    } finally {
      await fiber.dispose()
      await ctx.fiber.dispose()
    }

    expect(fiber.uid).toBeNull()
    expect(ctx.get('feishuBridge')).toBeUndefined()
    expect(closes).toBe(1)
    expect(domainCloses).toBe(1)
  })
})
