import {
  Client,
  Domain,
  EventDispatcher,
  LoggerLevel,
  WSClient,
} from '@larksuiteoapi/node-sdk'
import type { MessagingPort } from '../router/session-router.js'
import type { ConnectionState, IncomingAttachment, LoggerLike } from '../types.js'

export interface FeishuClientLike {
  im: {
    message: {
      reply(payload: {
        path: { message_id: string }
        data: { msg_type: string; content: string }
      }): Promise<unknown>
      create(payload: {
        params: { receive_id_type: 'chat_id' }
        data: { receive_id: string; msg_type: string; content: string }
      }): Promise<unknown>
      patch(payload: {
        path: { message_id: string }
        data: { content: string }
      }): Promise<unknown>
    }
    messageReaction: {
      create(payload: {
        path: { message_id: string }
        data: { reaction_type: { emoji_type: string } }
      }): Promise<unknown>
    }
    file: {
      create(payload: {
        data: { file_type: 'stream'; file_name: string; file: Buffer }
      }): Promise<unknown>
    }
    image: {
      create(payload: {
        data: { image_type: 'message'; image: Buffer }
      }): Promise<unknown>
    }
    messageResource: {
      get(payload: {
        path: { message_id: string; file_key: string }
        params: { type: string }
      }): Promise<{ writeFile(path: string): Promise<unknown> }>
    }
    pin?: {
      create(payload: { data: { message_id: string } }): Promise<unknown>
      delete(payload: { path: { message_id: string } }): Promise<unknown>
      list(payload: {
        params: { chat_id: string; page_size?: number }
      }): Promise<unknown>
    }
  }
  task?: {
    v2: {
      task: {
        create(payload: { data: Record<string, unknown> }): Promise<unknown>
        patch(payload: {
          path: { task_guid: string }
          data: { task: Record<string, unknown>; update_fields: string[] }
        }): Promise<unknown>
        delete(payload: { path: { task_guid: string } }): Promise<unknown>
        get(payload: { path: { task_guid: string } }): Promise<unknown>
      }
      comment?: {
        create(payload: {
          data: { content: string; resource_type?: string; resource_id?: string }
        }): Promise<unknown>
      }
      attachment?: {
        list(payload: {
          params: { resource_type: string; resource_id: string; page_size?: number; page_token?: string }
        }): Promise<unknown>
        get(payload: { path: { attachment_guid: string } }): Promise<unknown>
      }
    }
  }
}

export interface FeishuDispatcherLike {
  register(handles: Record<string, (data: unknown) => unknown>): unknown
}

export interface FeishuWsClientLike {
  start(params: { eventDispatcher: FeishuDispatcherLike }): Promise<void>
  close(params?: { force?: boolean }): void
}

export interface FeishuSdkLike {
  Client: new (options: {
    appId: string
    appSecret: string
    domain: unknown
    loggerLevel: unknown
  }) => FeishuClientLike
  WSClient: new (options: {
    appId: string
    appSecret: string
    domain: unknown
    loggerLevel: unknown
    autoReconnect: boolean
    onReady?: () => void
    onReconnecting?: () => void
    onReconnected?: () => void
    onError?: (error: Error) => void
  }) => FeishuWsClientLike
  EventDispatcher: new (options: { loggerLevel: unknown }) => FeishuDispatcherLike
  Domain: { Feishu: unknown }
  LoggerLevel: { error: unknown }
}

const DEFAULT_SDK = {
  Client: Client as unknown as FeishuSdkLike['Client'],
  WSClient: WSClient as unknown as FeishuSdkLike['WSClient'],
  EventDispatcher: EventDispatcher as unknown as FeishuSdkLike['EventDispatcher'],
  Domain: { Feishu: Domain.Feishu },
  LoggerLevel: { error: LoggerLevel.error },
} satisfies FeishuSdkLike

const silentLogger: LoggerLike = { info() {}, warn() {}, error() {} }
const FEISHU_APP_ID_PATTERN = /^cli_[0-9a-fA-F]{16}$/

export interface LarkFeishuTransportOptions {
  appId: string
  appSecret: string
  onEvent: (rawEvent: unknown) => unknown
  onCardAction?: (rawEvent: unknown) => unknown
  onConnectionStateChange?: (state: ConnectionState) => void
  sdk?: FeishuSdkLike
  logger?: LoggerLike
}

export class FeishuApiError extends Error {
  readonly code: number | undefined

  constructor(message: string, code?: number) {
    super(message)
    this.name = 'FeishuApiError'
    this.code = code
  }
}

function assertApiOk(response: unknown, action: string): void {
  if (typeof response !== 'object' || response === null || !('code' in response)) return
  const code = (response as { code?: unknown }).code
  if (typeof code === 'number' && code !== 0) {
    const message = (response as { msg?: unknown }).msg
    throw new FeishuApiError(
      `Feishu ${action} failed (code ${code}): ${typeof message === 'string' ? message : 'unknown error'}`,
      code,
    )
  }
}

function extractKey(response: unknown, keyName: 'message_id' | 'file_key' | 'image_key', action: string): string {
  assertApiOk(response, action)
  const record = typeof response === 'object' && response !== null ? response as Record<string, unknown> : undefined
  const data = typeof record?.data === 'object' && record.data !== null
    ? record.data as Record<string, unknown>
    : undefined
  const value = record?.[keyName] ?? data?.[keyName]
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`Feishu ${action} failed: response did not include ${keyName}`)
  }
  return value
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export interface FeishuTaskDetail {
  guid: string
  summary?: string
  description?: string
  completedAt?: string
}

export interface FeishuTaskAttachmentInfo {
  guid: string
  name: string
  size?: number
  url?: string
}

function recordField(value: unknown, key?: string): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const record = value as Record<string, unknown>
  if (key === undefined) return record
  const child = record[key]
  return typeof child === 'object' && child !== null ? child as Record<string, unknown> : undefined
}

/**
 * Thin official-SDK adapter: outbound OpenAPI Client + inbound WSClient.
 * The event handler only calls the synchronous gateway boundary.
 */
export class LarkFeishuTransport implements MessagingPort {
  private readonly client: FeishuClientLike
  private wsClient: FeishuWsClientLike
  private readonly sdk: FeishuSdkLike
  private readonly appId: string
  private readonly appSecret: string
  private readonly onEvent: (rawEvent: unknown) => unknown
  private readonly onCardAction: ((rawEvent: unknown) => unknown) | undefined
  private readonly onConnectionStateChange: ((state: ConnectionState) => void) | undefined
  private readonly logger: LoggerLike
  private state: ConnectionState = 'stopped'
  private started = false
  private disposed = false
  /** Identifies the current WSClient; callbacks from an older client after restart() are ignored. */
  private wsGeneration = 0

  constructor(options: LarkFeishuTransportOptions) {
    this.sdk = options.sdk ?? DEFAULT_SDK
    this.appId = options.appId
    this.appSecret = options.appSecret
    this.onEvent = options.onEvent
    this.onCardAction = options.onCardAction
    this.onConnectionStateChange = options.onConnectionStateChange
    this.logger = options.logger ?? silentLogger

    this.client = new this.sdk.Client({
      appId: this.appId,
      appSecret: this.appSecret,
      domain: this.sdk.Domain.Feishu,
      loggerLevel: this.sdk.LoggerLevel.error,
    })
    this.wsClient = this.createWsClient()
  }

  private createWsClient(): FeishuWsClientLike {
    const generation = ++this.wsGeneration
    const isCurrent = (): boolean => !this.disposed && generation === this.wsGeneration
    return new this.sdk.WSClient({
      appId: this.appId,
      appSecret: this.appSecret,
      domain: this.sdk.Domain.Feishu,
      loggerLevel: this.sdk.LoggerLevel.error,
      autoReconnect: true,
      onReady: () => {
        if (!isCurrent()) return
        this.setState('connected')
        this.logger.info('feishu-bridge: WebSocket connected')
      },
      onReconnecting: () => {
        if (!isCurrent()) return
        this.setState('reconnecting')
        this.logger.warn('feishu-bridge: WebSocket reconnecting')
      },
      onReconnected: () => {
        if (!isCurrent()) return
        this.setState('connected')
        this.logger.info('feishu-bridge: WebSocket reconnected')
      },
      onError: (error) => {
        if (!isCurrent()) return
        this.setState('failed')
        this.logger.error(`feishu-bridge: WebSocket error: ${redactErrorMessage(error)}`)
      },
    })
  }

  async start(): Promise<void> {
    if (this.disposed) return
    if (!FEISHU_APP_ID_PATTERN.test(this.appId)) {
      this.state = 'failed'
      throw new Error('feishu-bridge: appId 格式无效；飞书 App ID 应为 cli_ 加 16 位十六进制字符')
    }
    if (this.started) return
    this.started = true
    this.state = 'starting'

    const dispatcher = new this.sdk.EventDispatcher({ loggerLevel: this.sdk.LoggerLevel.error })
    dispatcher.register({
      'im.message.receive_v1': (data: unknown) => {
        try {
          this.onEvent(data)
        } catch (error) {
          this.logger.error(`feishu-bridge: event handler failed: ${errorMessage(error)}`)
        }
      },
      'card.action.trigger': (data: unknown) => {
        try {
          return this.onCardAction?.(data) ?? {}
        } catch (error) {
          this.logger.error(`feishu-bridge: card action handler failed: ${errorMessage(error)}`)
          return {}
        }
      },
    })

    try {
      await this.wsClient.start({ eventDispatcher: dispatcher })
      // The official SDK's start() only initiates the long-lived connection
      // and resolves immediately. Connected state is published by onReady (or
      // onReconnected) after the WebSocket handshake actually succeeds.
    } catch (error) {
      if (!this.disposed) {
        this.setState('failed')
        throw error
      }
    }
  }

  /**
   * Replace the SDK WebSocket client and connect again after a terminal
   * connection failure. The OpenAPI client and its credentials are kept.
   */
  async restart(): Promise<void> {
    if (this.disposed) return
    this.logger.warn('feishu-bridge: restarting WebSocket client')
    try {
      this.wsClient.close({ force: true })
    } catch (error) {
      this.logger.warn(`feishu-bridge: closing failed WebSocket client failed: ${errorMessage(error)}`)
    }
    this.wsClient = this.createWsClient()
    this.started = false
    await this.start()
  }

  async close(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    try {
      this.wsClient.close({ force: true })
    } finally {
      this.setState('stopped')
    }
  }

  private setState(next: ConnectionState): void {
    if (this.state === next) return
    this.state = next
    try {
      this.onConnectionStateChange?.(next)
    } catch (error) {
      this.logger.warn(`feishu-bridge: connection state listener failed: ${errorMessage(error)}`)
    }
  }

  connectionState(): ConnectionState {
    return this.state
  }

  async replyText(messageId: string, text: string): Promise<void> {
    const response = await this.client.im.message.reply({
      path: { message_id: messageId },
      data: { msg_type: 'text', content: JSON.stringify({ text }) },
    })
    assertApiOk(response, 'message reply')
  }

  async reactOnIt(messageId: string): Promise<void> {
    const response = await this.client.im.messageReaction.create({
      path: { message_id: messageId },
      data: { reaction_type: { emoji_type: 'OnIt' } },
    })
    assertApiOk(response, 'reaction create')
  }

  async replyCard(messageId: string, card: Record<string, unknown>): Promise<string> {
    const response = await this.client.im.message.reply({
      path: { message_id: messageId },
      data: { msg_type: 'interactive', content: JSON.stringify(card) },
    })
    return extractKey(response, 'message_id', 'card reply')
  }

  async patchCard(messageId: string, card: Record<string, unknown>): Promise<void> {
    const response = await this.client.im.message.patch({
      path: { message_id: messageId },
      data: { content: JSON.stringify(card) },
    })
    assertApiOk(response, 'card patch')
  }

  async sendTextToChat(chatId: string, text: string): Promise<void> {
    const response = await this.client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: chatId, msg_type: 'text', content: JSON.stringify({ text }) },
    })
    assertApiOk(response, 'chat message create')
  }

  async sendCardToChat(chatId: string, card: Record<string, unknown>): Promise<string> {
    const response = await this.client.im.message.create({
      params: { receive_id_type: 'chat_id' },
      data: { receive_id: chatId, msg_type: 'interactive', content: JSON.stringify(card) },
    })
    return extractKey(response, 'message_id', 'chat card create')
  }

  async pinMessage(messageId: string): Promise<void> {
    const pin = this.client.im.pin
    if (pin === undefined) throw new Error('feishu-bridge: IM pin API is unavailable')
    assertApiOk(await pin.create({ data: { message_id: messageId } }), 'message pin')
  }

  async unpinMessage(messageId: string): Promise<void> {
    const pin = this.client.im.pin
    if (pin === undefined) return
    try {
      assertApiOk(await pin.delete({ path: { message_id: messageId } }), 'message unpin')
    } catch (error) {
      this.logger.warn(`feishu-bridge: message unpin failed: ${errorMessage(error)}`)
    }
  }

  async listPinnedMessageIds(chatId: string): Promise<string[]> {
    const pin = this.client.im.pin
    if (pin === undefined) throw new Error('feishu-bridge: IM pin API is unavailable')
    const response = await pin.list({ params: { chat_id: chatId, page_size: 50 } })
    assertApiOk(response, 'message pin list')
    const record = typeof response === 'object' && response !== null ? response as Record<string, unknown> : {}
    const data = typeof record.data === 'object' && record.data !== null ? record.data as Record<string, unknown> : {}
    const items = Array.isArray(data.items) ? data.items : []
    return items
      .map(item => (typeof item === 'object' && item !== null ? (item as Record<string, unknown>).message_id : undefined))
      .filter((id): id is string => typeof id === 'string')
  }

  async createFeishuTask(input: {
    summary: string
    description: string
    assigneeOpenId?: string
    tasklistGuid?: string
  }): Promise<{ guid: string }> {
    const taskApi = this.client.task?.v2.task
    if (taskApi === undefined) throw new Error('feishu-bridge: Task v2 API is unavailable')
    const data: Record<string, unknown> = {
      summary: input.summary,
      description: input.description,
      ...(input.assigneeOpenId === undefined ? {} : {
        members: [{ id: input.assigneeOpenId, type: 'user', role: 'assignee' }],
      }),
      ...(input.tasklistGuid === undefined ? {} : { tasklists: [{ tasklist_guid: input.tasklistGuid }] }),
    }
    const response = await taskApi.create({ data })
    assertApiOk(response, 'task create')
    const record = typeof response === 'object' && response !== null ? response as Record<string, unknown> : {}
    const responseData = typeof record.data === 'object' && record.data !== null ? record.data as Record<string, unknown> : {}
    const task = typeof responseData.task === 'object' && responseData.task !== null
      ? responseData.task as Record<string, unknown> : {}
    const guid = task.guid
    if (typeof guid !== 'string' || guid.length === 0) throw new Error('Feishu task create failed: response did not include task guid')
    return { guid }
  }

  async updateFeishuTask(guid: string, patch: {
    completedAt?: number
    description?: string
    summary?: string
  }): Promise<void> {
    const taskApi = this.client.task?.v2.task
    if (taskApi === undefined) throw new Error('feishu-bridge: Task v2 API is unavailable')
    const task: Record<string, unknown> = {}
    const updateFields: string[] = []
    if (patch.completedAt !== undefined) {
      task.completed_at = String(patch.completedAt)
      updateFields.push('completed_at')
    }
    if (patch.description !== undefined) {
      task.description = patch.description
      updateFields.push('description')
    }
    if (patch.summary !== undefined) {
      task.summary = patch.summary
      updateFields.push('summary')
    }
    if (updateFields.length === 0) return
    const response = await taskApi.patch({ path: { task_guid: guid }, data: { task, update_fields: updateFields } })
    assertApiOk(response, 'task update')
  }

  async deleteFeishuTask(guid: string): Promise<void> {
    const taskApi = this.client.task?.v2.task
    if (taskApi === undefined) throw new Error('feishu-bridge: Task v2 API is unavailable')
    assertApiOk(await taskApi.delete({ path: { task_guid: guid } }), 'task delete')
  }

  async getFeishuTask(guid: string): Promise<FeishuTaskDetail | undefined> {
    const taskApi = this.client.task?.v2.task
    if (taskApi === undefined) throw new Error('feishu-bridge: Task v2 API is unavailable')
    const response = await taskApi.get({ path: { task_guid: guid } })
    assertApiOk(response, 'task get')
    const data = recordField(response, 'data')
    const task = recordField(data, 'task')
    if (task === undefined) return undefined
    return {
      guid: typeof task.guid === 'string' ? task.guid : guid,
      ...(typeof task.summary === 'string' ? { summary: task.summary } : {}),
      ...(typeof task.description === 'string' ? { description: task.description } : {}),
      ...(typeof task.completed_at === 'string' ? { completedAt: task.completed_at } : {}),
    }
  }

  async addFeishuTaskComment(guid: string, content: string): Promise<void> {
    const commentApi = this.client.task?.v2.comment
    if (commentApi === undefined) throw new Error('feishu-bridge: Task v2 comment API is unavailable')
    const response = await commentApi.create({
      data: { content, resource_type: 'task', resource_id: guid },
    })
    assertApiOk(response, 'task comment create')
  }

  async listFeishuTaskAttachments(guid: string): Promise<FeishuTaskAttachmentInfo[]> {
    const attachmentApi = this.client.task?.v2.attachment
    if (attachmentApi === undefined) throw new Error('feishu-bridge: Task v2 attachment API is unavailable')
    const result: FeishuTaskAttachmentInfo[] = []
    let pageToken: string | undefined
    for (let page = 0; page < 10; page++) {
      const response = await attachmentApi.list({
        params: {
          resource_type: 'task',
          resource_id: guid,
          page_size: 50,
          ...(pageToken === undefined ? {} : { page_token: pageToken }),
        },
      })
      assertApiOk(response, 'task attachment list')
      const data = recordField(response, 'data')
      const items = Array.isArray(data?.items) ? data.items : []
      for (const item of items) {
        const record = recordField(item)
        if (record === undefined) continue
        const attachmentGuid = typeof record.guid === 'string' ? record.guid : undefined
        const name = typeof record.name === 'string' && record.name.length > 0 ? record.name : attachmentGuid
        if (attachmentGuid === undefined || name === undefined) continue
        result.push({
          guid: attachmentGuid,
          name,
          ...(typeof record.size === 'number' ? { size: record.size } : {}),
          ...(typeof record.url === 'string' && record.url.length > 0 ? { url: record.url } : {}),
        })
      }
      const next = typeof data?.page_token === 'string' ? data.page_token : undefined
      if (data?.has_more !== true || next === undefined || next === pageToken) break
      pageToken = next
    }
    return result
  }

  async downloadFeishuTaskAttachment(url: string): Promise<Buffer> {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Feishu task attachment download failed: HTTP ${response.status}`)
    return Buffer.from(await response.arrayBuffer())
  }

  async sendFile(messageId: string, file: Buffer, fileName: string): Promise<void> {
    const uploaded = await this.client.im.file.create({
      data: { file_type: 'stream', file_name: fileName, file },
    })
    const fileKey = extractKey(uploaded, 'file_key', 'file upload')
    const response = await this.client.im.message.reply({
      path: { message_id: messageId },
      data: { msg_type: 'file', content: JSON.stringify({ file_key: fileKey }) },
    })
    assertApiOk(response, 'file reply')
  }

  async sendImage(messageId: string, image: Buffer, fileName: string): Promise<void> {
    void fileName
    const uploaded = await this.client.im.image.create({
      data: { image_type: 'message', image },
    })
    const imageKey = extractKey(uploaded, 'image_key', 'image upload')
    const response = await this.client.im.message.reply({
      path: { message_id: messageId },
      data: { msg_type: 'image', content: JSON.stringify({ image_key: imageKey }) },
    })
    assertApiOk(response, 'image reply')
  }

  async downloadMedia(
    messageId: string,
    attachment: IncomingAttachment,
    destination: string,
  ): Promise<void> {
    const resource = await this.client.im.messageResource.get({
      path: { message_id: messageId, file_key: attachment.fileKey },
      params: { type: attachment.kind },
    })
    await resource.writeFile(destination)
  }
}

function redactErrorMessage(error: Error): string {
  return error.message.replace(/((?:tenant_access_token|app_secret|appSecret)\s*[:=]\s*"?)([^"\s,}&]+)/gi, '$1[REDACTED]')
}
