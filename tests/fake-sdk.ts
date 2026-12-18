import { writeFile } from 'node:fs/promises'

export interface FakeSdkState {
  clientOptions?: Record<string, unknown>
  wsOptions?: Record<string, unknown>
  dispatcherOptions?: Record<string, unknown>
  dispatcher?: { handles: Record<string, (data: unknown) => unknown> }
  replies: Array<Record<string, unknown>>
  created: Array<Record<string, unknown>>
  patches: Array<Record<string, unknown>>
  reactions: Array<Record<string, unknown>>
  fileUploads: Array<Record<string, unknown>>
  imageUploads: Array<Record<string, unknown>>
  downloads: Array<{ path: string; type: string; fileKey: string }>
  closed: Array<Record<string, unknown> | undefined>
  startCalled: number
}

export function createFakeSdk(options: {
  replyResponse?: unknown
  reactionResponse?: unknown
  startError?: Error
  /** Per-start failures consumed one at a time before a later start can succeed. */
  startErrors?: Error[]
  readyOnStart?: boolean
} = {}) {
  const pendingStartErrors = [...(options.startErrors ?? [])]
  const state: FakeSdkState = {
    replies: [], created: [], patches: [], reactions: [], fileUploads: [], imageUploads: [],
    downloads: [], closed: [], startCalled: 0,
  }

  class FakeClient {
    readonly im = {
      message: {
        reply: async (payload: Record<string, unknown>) => {
          state.replies.push(payload)
          return options.replyResponse ?? { code: 0, data: { message_id: 'om_card_1' } }
        },
        create: async (payload: Record<string, unknown>) => {
          state.created.push(payload)
          return { code: 0, data: { message_id: 'om_created_1' } }
        },
        patch: async (payload: Record<string, unknown>) => {
          state.patches.push(payload)
          return { code: 0 }
        },
      },
      messageReaction: {
        create: async (payload: Record<string, unknown>) => {
          state.reactions.push(payload)
          return options.reactionResponse ?? { code: 0 }
        },
      },
      file: {
        create: async (payload: Record<string, unknown>) => {
          state.fileUploads.push(payload)
          return { file_key: 'file_key_uploaded' }
        },
      },
      image: {
        create: async (payload: Record<string, unknown>) => {
          state.imageUploads.push(payload)
          return { image_key: 'image_key_uploaded' }
        },
      },
      messageResource: {
        get: async (payload: { path: { message_id: string; file_key: string }; params: { type: string } }) => {
          return {
            writeFile: async (destination: string) => {
              state.downloads.push({
                path: destination,
                type: payload.params.type,
                fileKey: payload.path.file_key,
              })
              await writeFile(destination, `fake-${payload.params.type}-${payload.path.file_key}`)
            },
          }
        },
      },
    }
    constructor(config: Record<string, unknown>) {
      state.clientOptions = config
    }
  }

  class FakeDispatcher {
    handles: Record<string, (data: unknown) => unknown> = {}
    constructor(config: Record<string, unknown>) {
      state.dispatcherOptions = config
    }
    register(handles: Record<string, (data: unknown) => unknown>) {
      this.handles = handles
      state.dispatcher = this
      return this
    }
  }

  class FakeWSClient {
    private readonly onReady?: () => void
    constructor(config: Record<string, unknown>) {
      state.wsOptions = config
      this.onReady = config.onReady as (() => void) | undefined
    }
    async start(params: { eventDispatcher: FakeDispatcher }) {
      state.startCalled++
      state.dispatcher = params.eventDispatcher
      if (options.startError !== undefined) throw options.startError
      const transient = pendingStartErrors.shift()
      if (transient !== undefined) throw transient
      if (options.readyOnStart !== false) this.onReady?.()
    }
    close(params?: Record<string, unknown>) {
      state.closed.push(params)
    }
  }

  const sdk = {
    Client: FakeClient,
    WSClient: FakeWSClient,
    EventDispatcher: FakeDispatcher,
    Domain: { Feishu: 0 },
    LoggerLevel: { error: 1 },
  }

  return { sdk: sdk as never, state }
}
