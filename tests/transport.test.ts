import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LarkFeishuTransport } from '../src/connection/feishu-transport.js'
import { createFakeSdk } from './fake-sdk.js'
import { rawMessageEvent } from './helpers.js'

const logger = { info() {}, warn() {}, error() {} }
const TEST_APP_ID = 'cli_0123456789abcdef'

describe('LarkFeishuTransport', () => {
  it('constructs the real official SDK clients without opening a network connection', async () => {
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'not-a-real-secret',
      logger,
      onEvent() {},
    })

    expect(transport.connectionState()).toBe('stopped')
    await transport.close()
    expect(transport.connectionState()).toBe('stopped')
  })

  it('uses the Feishu domain for both clients, registers the message event, and closes gracefully', async () => {
    const fake = createFakeSdk()
    const received: unknown[] = []
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'super-secret',
      sdk: fake.sdk,
      logger,
      onEvent: (event) => { received.push(event); return { status: 'accepted' } },
    })

    await transport.start()

    expect(fake.state.clientOptions).toMatchObject({
      appId: TEST_APP_ID,
      appSecret: 'super-secret',
      domain: 0,
    })
    expect(fake.state.wsOptions).toMatchObject({
      appId: TEST_APP_ID,
      appSecret: 'super-secret',
      domain: 0,
      autoReconnect: true,
    })
    expect(Object.keys(fake.state.dispatcher!.handles)).toEqual(['im.message.receive_v1', 'card.action.trigger'])
    expect(transport.connectionState()).toBe('connected')

    const raw = rawMessageEvent()
    const started = performance.now()
    fake.state.dispatcher!.handles['im.message.receive_v1']!(raw)
    expect(performance.now() - started).toBeLessThan(50)
    expect(received).toEqual([raw])

    await transport.close()
    expect(fake.state.closed).toEqual([{ force: true }])
    expect(transport.connectionState()).toBe('stopped')
    await expect(transport.close()).resolves.toBeUndefined()
  })

  it('replies as a text message and reacts with OnIt using the official SDK payloads', async () => {
    const fake = createFakeSdk()
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'secret',
      sdk: fake.sdk,
      logger,
      onEvent() {},
    })
    await transport.start()

    await transport.replyText('om_1', '你好，世界')
    await transport.reactOnIt('om_2')

    expect(fake.state.replies).toEqual([{
      path: { message_id: 'om_1' },
      data: { msg_type: 'text', content: JSON.stringify({ text: '你好，世界' }) },
    }])
    expect(fake.state.reactions).toEqual([{
      path: { message_id: 'om_2' },
      data: { reaction_type: { emoji_type: 'OnIt' } },
    }])
  })

  it('turns a non-zero Feishu response code into a readable error', async () => {
    const fake = createFakeSdk({ replyResponse: { code: 230002, msg: 'bot not in chat' } })
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'secret',
      sdk: fake.sdk,
      logger,
      onEvent() {},
    })
    await transport.start()

    await expect(transport.replyText('om_1', 'hi')).rejects.toThrow(/230002.*bot not in chat/)
  })

  it('turns a reaction API failure into a readable error', async () => {
    const fake = createFakeSdk({ reactionResponse: { code: 230020, msg: 'reaction denied' } })
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'secret',
      sdk: fake.sdk,
      logger,
      onEvent() {},
    })
    await transport.start()

    await expect(transport.reactOnIt('om_1')).rejects.toThrow(/230020.*reaction denied/)
  })

  it('records failure state when the WebSocket start fails', async () => {
    const fake = createFakeSdk({ startError: new Error('ws refused') })
    const errors: string[] = []
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'secret',
      sdk: fake.sdk,
      logger: { ...logger, error: (message) => errors.push(message) },
      onEvent() {},
    })

    await expect(transport.start()).rejects.toThrow('ws refused')
    expect(transport.connectionState()).toBe('failed')
  })

  it('restart closes the failed WebSocket client and connects with a fresh one', async () => {
    const fake = createFakeSdk({ startErrors: [new Error('ws refused')] })
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'secret',
      sdk: fake.sdk,
      logger,
      onEvent() {},
    })

    await expect(transport.start()).rejects.toThrow('ws refused')
    expect(fake.state.startCalled).toBe(1)
    await transport.restart()
    expect(fake.state.closed).toHaveLength(1)
    expect(fake.state.startCalled).toBe(2)
    expect(transport.connectionState()).toBe('connected')
    await transport.close()
  })

  it('restart ignores callbacks from the replaced WebSocket client', async () => {
    const fake = createFakeSdk({ startErrors: [new Error('ws refused')] })
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'secret',
      sdk: fake.sdk,
      logger,
      onEvent() {},
    })
    await expect(transport.start()).rejects.toThrow('ws refused')
    const oldOptions = fake.state.wsOptions as {
      onError?: (error: Error) => void
      onReady?: () => void
    }
    await transport.restart()
    expect(transport.connectionState()).toBe('connected')
    // A late callback from the closed client must not flip the live state.
    oldOptions.onError?.(new Error('stale'))
    expect(transport.connectionState()).toBe('connected')
    await transport.close()
  })

  it('fails fast with a clear error for a malformed appId instead of staying starting forever', async () => {
    const fake = createFakeSdk()
    const transport = new LarkFeishuTransport({
      appId: 'cli_xxx',
      appSecret: 'secret',
      sdk: fake.sdk,
      logger,
      onEvent() {},
    })

    await expect(transport.start()).rejects.toThrow(/appId/)
    expect(transport.connectionState()).toBe('failed')
    expect(fake.state.startCalled).toBe(0)
  })

  it('does not report connected merely because the official SDK start() promise resolved', async () => {
    const fake = createFakeSdk({ readyOnStart: false })
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'secret',
      sdk: fake.sdk,
      logger,
      onEvent() {},
    })

    await transport.start()
    expect(transport.connectionState()).toBe('starting')

    ;(fake.state.wsOptions!.onReady as () => void)()
    expect(transport.connectionState()).toBe('connected')
    await transport.close()
  })

  it('contains a throwing event handler and logs the error', async () => {
    const fake = createFakeSdk()
    const errors: string[] = []
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'secret',
      sdk: fake.sdk,
      logger: { ...logger, error: (message) => errors.push(message) },
      onEvent: () => { throw new Error('handler exploded') },
    })
    await transport.start()

    expect(() => fake.state.dispatcher!.handles['im.message.receive_v1']!(rawMessageEvent())).not.toThrow()
    expect(errors.join('\n')).toContain('handler exploded')
  })

  it('replies with and patches JSON cards, and forwards card actions from the dispatcher', async () => {
    const fake = createFakeSdk()
    const actions: unknown[] = []
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID,
      appSecret: 'secret',
      sdk: fake.sdk,
      logger,
      onEvent() {},
      onCardAction: (raw) => { actions.push(raw); return { toast: 'ok' } },
    })
    await transport.start()
    const card = { schema: '2.0', body: { elements: [] } }
    await expect(transport.replyCard('om_user', card)).resolves.toBe('om_card_1')
    await transport.patchCard('om_card_1', card)
    expect(fake.state.replies[0]).toEqual({
      path: { message_id: 'om_user' },
      data: { msg_type: 'interactive', content: JSON.stringify(card) },
    })
    expect(fake.state.patches[0]).toEqual({
      path: { message_id: 'om_card_1' },
      data: { content: JSON.stringify(card) },
    })
    const rawAction = { operator: { open_id: 'ou_owner' }, action: { value: { action: 'task.stop' } } }
    expect(fake.state.dispatcher!.handles['card.action.trigger']!(rawAction)).toEqual({ toast: 'ok' })
    expect(actions).toEqual([rawAction])
  })

  it('sends text to a chat and replies with uploaded file/image keys', async () => {
    const fake = createFakeSdk()
    const transport = new LarkFeishuTransport({
      appId: TEST_APP_ID, appSecret: 'secret', sdk: fake.sdk, logger, onEvent() {},
    })
    await transport.start()
    await transport.sendTextToChat('oc_chat', 'hello chat')
    await transport.sendCardToChat('oc_chat', { schema: '2.0', body: { elements: [] } })
    await transport.sendFile('om_user', Buffer.from('full markdown'), 'reply.md')
    await transport.sendImage('om_user', Buffer.from('png-bytes'), 'chart.png')

    expect(fake.state.created[0]).toEqual({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: 'oc_chat', msg_type: 'text', content: JSON.stringify({ text: 'hello chat' }) },
    })
    expect(fake.state.created[1]).toEqual({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: 'oc_chat', msg_type: 'interactive', content: JSON.stringify({ schema: '2.0', body: { elements: [] } }) },
    })
    expect(fake.state.fileUploads[0]).toMatchObject({
      data: { file_type: 'stream', file_name: 'reply.md' },
    })
    expect(fake.state.imageUploads[0]).toMatchObject({
      data: { image_type: 'message' },
    })
    expect(fake.state.replies.at(-2)).toEqual({
      path: { message_id: 'om_user' },
      data: { msg_type: 'file', content: JSON.stringify({ file_key: 'file_key_uploaded' }) },
    })
    expect(fake.state.replies.at(-1)).toEqual({
      path: { message_id: 'om_user' },
      data: { msg_type: 'image', content: JSON.stringify({ image_key: 'image_key_uploaded' }) },
    })
  })

  it('downloads a message resource to the requested destination', async () => {
    const fake = createFakeSdk()
    const dir = await mkdtemp(join(tmpdir(), 'feishu-resource-'))
    const destination = join(dir, 'app.log')
    try {
      const transport = new LarkFeishuTransport({
        appId: TEST_APP_ID, appSecret: 'secret', sdk: fake.sdk, logger, onEvent() {},
      })
      await transport.start()
      await transport.downloadMedia('om_file', {
        kind: 'file', fileKey: 'file_key_1', fileName: 'app.log',
      }, destination)
      await expect(readFile(destination, 'utf8')).resolves.toBe('fake-file-file_key_1')
      expect(fake.state.downloads).toEqual([{ path: destination, type: 'file', fileKey: 'file_key_1' }])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
