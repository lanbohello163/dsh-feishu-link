import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConsoleManager, type ConsoleSnapshot } from '../src/console/console-manager.js'

class FakeConsoleMessaging {
  sent: Array<{ chatId: string; card: Record<string, unknown>; messageId: string }> = []
  patched: Array<{ messageId: string; card: Record<string, unknown> }> = []
  pinned: string[] = []
  unpinned: string[] = []
  messageCounter = 0
  failPatch = false
  failPin = false
  async sendCardToChat(chatId: string, card: Record<string, unknown>) {
    const messageId = `om_console_${++this.messageCounter}`
    this.sent.push({ chatId, card, messageId })
    return messageId
  }
  async patchCard(messageId: string, card: Record<string, unknown>) {
    if (this.failPatch) throw new Error('message recalled')
    this.patched.push({ messageId, card })
  }
  async pinMessage(messageId: string) {
    if (this.failPin) throw new Error('pin forbidden')
    this.pinned.push(messageId)
  }
  async unpinMessage(messageId: string) {
    this.unpinned.push(messageId)
  }
  async listPinnedMessageIds() { return [...this.pinned] }
}

describe('ConsoleManager', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function setup(snapshotOverrides: Partial<ConsoleSnapshot> = {}) {
    const messaging = new FakeConsoleMessaging()
    const state: { snapshot: ConsoleSnapshot } = {
      snapshot: {
        chatId: 'oc_chat',
        workspaceId: 'ws_1',
        projectTitle: 'bridge',
        cwd: 'D:/work',
        sessionId: 's1',
        sessionTitle: 'task',
        modelLabel: 'deepseek/deepseek-chat',
        state: 'idle',
        connectionState: 'connected',
        ...snapshotOverrides,
      },
    }
    const saved: Array<{ chatId: string; messageId: string }> = []
    const manager = new ConsoleManager({
      enabled: true,
      debounceMs: 300,
      messaging,
      getSnapshot: async () => ({ ...state.snapshot }),
      setConsoleMessageId: async (chatId, messageId) => {
        saved.push({ chatId, messageId })
        state.snapshot.consoleMessageId = messageId
      },
      logger: { info() {}, warn() {}, error() {} },
    })
    return { manager, messaging, state, saved }
  }

  it('creates and pins one console card on first update, then patches it in place', async () => {
    const { manager, messaging, state, saved } = setup()
    await manager.flush('oc_chat')
    expect(messaging.sent).toHaveLength(1)
    expect(messaging.pinned).toEqual(['om_console_1'])
    expect(saved).toEqual([{ chatId: 'oc_chat', messageId: 'om_console_1' }])
    expect(JSON.stringify(messaging.sent[0]!.card)).toContain('DSH 控制台')

    state.snapshot.state = 'running'
    await manager.flush('oc_chat')
    expect(messaging.sent).toHaveLength(1)
    expect(messaging.patched).toHaveLength(1)
    expect(messaging.patched[0]!.messageId).toBe('om_console_1')
    expect(JSON.stringify(messaging.patched[0]!.card)).toContain('运行中')
  })

  it('debounces rapid state changes into a single update after 300ms', async () => {
    const { manager, messaging, state } = setup()
    await manager.flush('oc_chat')
    manager.requestUpdate('oc_chat')
    state.snapshot.state = 'running'
    manager.requestUpdate('oc_chat')
    state.snapshot.state = 'waiting_approval'
    manager.requestUpdate('oc_chat')
    await vi.advanceTimersByTimeAsync(299)
    expect(messaging.patched).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(messaging.patched).toHaveLength(1)
    expect(JSON.stringify(messaging.patched[0]!.card)).toContain('等待审批')
  })

  it('rebuilds and re-pins the console card if it is no longer pinned or cannot be patched', async () => {
    const { manager, messaging, state } = setup()
    await manager.flush('oc_chat')
    messaging.pinned = []
    await manager.flush('oc_chat')
    expect(messaging.sent).toHaveLength(2)
    expect(messaging.pinned).toEqual(['om_console_2'])
    expect(state.snapshot.consoleMessageId).toBe('om_console_2')

    messaging.failPatch = true
    await manager.flush('oc_chat')
    expect(messaging.sent).toHaveLength(3)
    expect(messageOf(messaging.sent[2]!.card)).toContain('DSH 控制台')
  })

  it('does not spam rebuilds when pinning is not allowed; it keeps patching the existing card', async () => {
    const { manager, messaging, state } = setup()
    messaging.failPin = true
    await manager.flush('oc_chat')
    expect(messaging.sent).toHaveLength(1)
    expect(state.snapshot.consoleMessageId).toBe('om_console_1')
    state.snapshot.state = 'running'
    await manager.flush('oc_chat')
    expect(messaging.sent).toHaveLength(1)
    expect(messaging.patched).toHaveLength(1)
  })

  it('does nothing when disabled or when the chat has no binding snapshot', async () => {
    const snapshot = setup()
    snapshot.manager.dispose()
    const disabled = new ConsoleManager({
      enabled: false,
      messaging: snapshot.messaging,
      getSnapshot: async () => snapshot.state.snapshot,
      setConsoleMessageId: async () => {},
    })
    await disabled.flush('oc_chat')
    expect(snapshot.messaging.sent).toHaveLength(0)
    const noBinding = setup()
    const manager = new ConsoleManager({
      enabled: true,
      messaging: noBinding.messaging,
      getSnapshot: async () => undefined,
      setConsoleMessageId: async () => {},
    })
    await manager.flush('oc_chat')
    expect(noBinding.messaging.sent).toHaveLength(0)
  })
})

function messageOf(card: Record<string, unknown>): string {
  return JSON.stringify(card)
}
