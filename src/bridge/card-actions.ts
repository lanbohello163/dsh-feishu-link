import { parseCardAction } from '../connection/event-parser.js'
import type { CardActionValue, LoggerLike, ParsedCardAction } from '../types.js'
import type { SessionRouter } from '../router/session-router.js'
import type { ApprovalHub } from '../approval/approval-hub.js'
import type { UserQuestionBroker } from '../questions/question-broker.js'
import type { ConsoleManager } from '../console/console-manager.js'

export interface CardActionToast {
  type: 'success' | 'info' | 'warning' | 'error'
  content: string
}

/** Synchronous Feishu card callback response: an optional toast while work continues in the background. */
export interface CardActionReply {
  toast?: CardActionToast
}

/** Dependencies of the card action dispatcher; only the surfaces used by buttons are required. */
export interface CardActionDeps {
  router: Pick<SessionRouter,
    | 'handleCardStop'
    | 'handleCardNew'
    | 'handleWorkspaceSwitch'
    | 'handleWorkspaceNew'
    | 'handleWorkspaceView'
    | 'handleSessionSwitch'
    | 'handleProjectsView'
    | 'handleSessionListView'
    | 'handleSkillPick'
    | 'handleModelPick'
  >
  approvalHub: Pick<ApprovalHub, 'handleButton'> | undefined
  questionBroker: Pick<UserQuestionBroker, 'handleAction'> | undefined
  consoleManager: Pick<ConsoleManager, 'flush'> | undefined
  sendText(chatId: string, text: string): Promise<void>
  sendCard(chatId: string, card: Record<string, unknown>): Promise<unknown>
  /** Unified operator policy (static allowUsers plus dynamically paired users). */
  canOperate(openId: string): boolean
  logger: LoggerLike
}

type ActionHandler = (parsed: ParsedCardAction) => CardActionReply | undefined

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Build the Feishu card callback handler. Each `action.value.type` maps to one
 * handler in a table; every handler answers synchronously (returning a toast
 * for the callback response) and runs its async work in the background.
 */
export function createCardActionHandler(deps: CardActionDeps): (rawEvent: unknown) => unknown {
  const { router, logger } = deps

  const infoToast = (content: string): CardActionReply => ({ toast: { type: 'info', content } })
  const warnFailure = (label: string) => (error: unknown): void => {
    logger.warn(`feishu-bridge: ${label} action failed: ${errorText(error)}`)
  }
  const actions: Record<string, ActionHandler> = {
    'approval:decide': (parsed) => {
      const settled = deps.approvalHub?.handleButton({
        operatorOpenId: parsed.operatorOpenId,
        value: parsed.value,
      }) === true
      return {
        toast: settled
          ? { type: 'success', content: '已提交审批' }
          : { type: 'warning', content: '审批已处理或已过期' },
      }
    },

    'task:stop': (parsed) => {
      void router.handleCardStop(parsed.chatId).then(async (stopped) => {
        if (!stopped) await deps.sendText(parsed.chatId, '当前没有正在运行的任务。')
      }).catch(warnFailure('card stop'))
      return infoToast('正在停止任务…')
    },

    'session:new': (parsed) => {
      void router.handleCardNew(parsed.chatId, {
        ...(parsed.value.workspaceId === undefined ? {} : { workspaceId: parsed.value.workspaceId }),
        ...(parsed.value.cwd === undefined ? {} : { cwd: parsed.value.cwd }),
      }).then(async (result) => {
        await deps.sendText(parsed.chatId, result.message)
      }).catch(warnFailure('card new-session'))
      return infoToast('正在新建会话…')
    },

    'project:switch': (parsed) => {
      if (parsed.value.workspaceId !== undefined) {
        const workspaceId = parsed.value.workspaceId
        void router.handleWorkspaceSwitch(parsed.chatId, workspaceId).then(async (result) => {
          await deps.sendText(parsed.chatId, result.message)
        }).catch(warnFailure('workspace switch'))
      }
      return infoToast('正在切换项目…')
    },

    'project:new': (parsed) => {
      if (parsed.value.workspaceId !== undefined) {
        const workspaceId = parsed.value.workspaceId
        void router.handleWorkspaceNew(parsed.chatId, workspaceId).then(async (result) => {
          await deps.sendText(parsed.chatId, result.message)
        }).catch(warnFailure('workspace new-session'))
      }
      return infoToast('正在新建项目会话…')
    },

    'project:sessions': (parsed) => {
      if (parsed.value.workspaceId !== undefined) {
        const workspaceId = parsed.value.workspaceId
        void router.handleWorkspaceView(parsed.chatId, workspaceId).then(async (result) => {
          if (result.ok && result.card !== undefined) {
            await deps.sendCard(parsed.chatId, result.card)
          } else if (result.message !== undefined) {
            await deps.sendText(parsed.chatId, result.message)
          }
        }).catch(warnFailure('workspace sessions'))
      }
      return infoToast('正在加载项目会话…')
    },

    'session:use': (parsed) => {
      if (parsed.value.sessionId !== undefined) {
        const sessionId = parsed.value.sessionId
        void router.handleSessionSwitch(parsed.chatId, sessionId).then(async (result) => {
          await deps.sendText(parsed.chatId, result.message)
        }).catch(warnFailure('session switch'))
      }
      return infoToast('正在切换会话…')
    },

    'project:list': (parsed) => {
      void router.handleProjectsView(parsed.chatId).then(async (card) => {
        await deps.sendCard(parsed.chatId, card)
      }).catch(warnFailure('projects open'))
      return infoToast('正在加载项目列表…')
    },

    'session:list': (parsed) => {
      void router.handleSessionListView(parsed.chatId).then(async (card) => {
        await deps.sendCard(parsed.chatId, card)
      }).catch(warnFailure('session list'))
      return infoToast('正在加载会话列表…')
    },

    'skill:use': (parsed) => {
      if (typeof parsed.value.skillName === 'string') {
        void router.handleSkillPick(parsed.chatId, parsed.value.skillName).then(async (result) => {
          await deps.sendText(parsed.chatId, result.message)
        }).catch(warnFailure('skill use'))
      }
      return infoToast('已选择技能…')
    },

    'model:select': (parsed) => {
      if (typeof parsed.value.provider === 'string' && typeof parsed.value.model === 'string') {
        const provider = parsed.value.provider
        const model = parsed.value.model
        void router.handleModelPick(parsed.chatId, provider, model).then(async (result) => {
          await deps.sendText(parsed.chatId, result.message)
        }).catch(warnFailure('model select'))
      }
      return infoToast('正在切换模型…')
    },

    'console:refresh': (parsed) => {
      void deps.consoleManager?.flush(parsed.chatId).catch(warnFailure('console refresh'))
      return infoToast('正在刷新控制台…')
    },
  }

  return (rawEvent: unknown): unknown => {
    const parsed = parseCardAction(rawEvent)
    if (parsed === null) return undefined
    if (!deps.canOperate(parsed.operatorOpenId)) {
      logger.warn(`feishu-bridge: ignored card action from non-whitelisted operator ${parsed.operatorOpenId}`)
      return undefined
    }
    const action: string = parsed.value.action
    const handler = actions[action]
    if (handler !== undefined) return handler(parsed)
    if (action.startsWith('question:') && deps.questionBroker !== undefined) {
      void deps.questionBroker.handleAction(parsed.chatId, parsed.value as CardActionValue).catch((error: unknown) => {
        logger.warn(`feishu-bridge: question card action failed: ${errorText(error)}`)
      })
      return undefined
    }
    return undefined
  }
}
