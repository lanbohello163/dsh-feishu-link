import { describe, expect, it, vi } from 'vitest'
import { createCardActionHandler } from '../src/bridge/card-actions.js'

function event(type: string, extra: Record<string, unknown> = {}, openId = 'ou_owner') {
  return {
    operator: { open_id: openId },
    context: { open_chat_id: 'oc_chat', open_message_id: 'om_card' },
    action: { value: { type, ...extra } },
  }
}

function setup() {
  const router = {
    handleCardStop: vi.fn(async () => true),
    handleCardNew: vi.fn(async () => ({ ok: true, message: 'new session' })),
    handleWorkspaceSwitch: vi.fn(async () => ({ ok: true, message: 'switched' })),
    handleWorkspaceNew: vi.fn(async () => ({ ok: true, message: 'new project session' })),
    handleWorkspaceView: vi.fn(async () => ({ ok: true, card: { schema: '2.0' } })),
    handleSessionSwitch: vi.fn(async () => ({ ok: true, message: 'session switched' })),
    handleProjectsView: vi.fn(async () => ({ schema: '2.0' })),
    handleSessionListView: vi.fn(async () => ({ schema: '2.0' })),
    handleSkillPick: vi.fn(async () => ({ ok: true, message: 'skill picked' })),
    handleModelPick: vi.fn(async () => ({ ok: true, message: 'model picked' })),
  }
  const approvalHub = { handleButton: vi.fn(() => true) }
  const questionBroker = { handleAction: vi.fn(async () => true) }
  const consoleManager = { flush: vi.fn(async () => {}) }
  const sendText = vi.fn(async () => {})
  const sendCard = vi.fn(async () => 'ok')
  const logger = { info() {}, warn() {}, error() {} }
  const handler = createCardActionHandler({
    router: router as any,
    approvalHub: approvalHub as any,
    questionBroker: questionBroker as any,
    consoleManager: consoleManager as any,
    sendText,
    sendCard,
    canOperate: openId => openId === 'ou_owner' || openId === 'ou_paired',
    logger,
  })
  return { handler, router, approvalHub, questionBroker, consoleManager, sendText, sendCard }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

describe('createCardActionHandler dispatch table', () => {
  it('routes card actions to their handlers and returns the matching toast', async () => {
    const { handler, router, sendText, sendCard } = setup()

    expect(handler(event('project:switch', { workspaceId: 'ws_1' }))).toEqual({
      toast: { type: 'info', content: '正在切换项目…' },
    })
    await tick()
    expect(router.handleWorkspaceSwitch).toHaveBeenCalledWith('oc_chat', 'ws_1')
    expect(sendText).toHaveBeenCalledWith('oc_chat', 'switched')

    expect(handler(event('project:sessions', { workspaceId: 'ws_1' }))).toEqual({
      toast: { type: 'info', content: '正在加载项目会话…' },
    })
    await tick()
    expect(router.handleWorkspaceView).toHaveBeenCalledWith('oc_chat', 'ws_1')
    expect(sendCard).toHaveBeenCalledWith('oc_chat', { schema: '2.0' })

    expect(handler(event('model:select', { provider: 'ds', model: 'm1' }))).toEqual({
      toast: { type: 'info', content: '正在切换模型…' },
    })
    await tick()
    expect(router.handleModelPick).toHaveBeenCalledWith('oc_chat', 'ds', 'm1')
    expect(sendText).toHaveBeenCalledWith('oc_chat', 'model picked')
  })

  it('settles approval toasts from handleButton and routes question: actions by prefix', async () => {
    const { handler, approvalHub, questionBroker } = setup()

    expect(handler(event('approval:decide', { approvalId: 'a1', decision: 'allow' }))).toEqual({
      toast: { type: 'success', content: '已提交审批' },
    })
    expect(approvalHub.handleButton).toHaveBeenCalledOnce()

    approvalHub.handleButton.mockReturnValueOnce(false)
    expect(handler(event('approval:decide', { approvalId: 'a1', decision: 'allow' }))).toEqual({
      toast: { type: 'warning', content: '审批已处理或已过期' },
    })

    expect(handler(event('question:answer', { requestId: 'r1', questionId: 'q1' }))).toBeUndefined()
    await tick()
    expect(questionBroker.handleAction).toHaveBeenCalledWith('oc_chat', expect.objectContaining({ action: 'question:answer' }))
  })

  it('ignores unknown actions and non-operators', () => {
    const { handler, router } = setup()
    expect(handler(event('unknown:action'))).toBeUndefined()
    expect(handler(event('project:switch', { workspaceId: 'ws_1' }, 'ou_intruder'))).toBeUndefined()
    expect(router.handleWorkspaceSwitch).not.toHaveBeenCalled()
    expect(handler(null)).toBeUndefined()
  })
})
