import type { Context } from '@deepseek-ai/cordis'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-storage-domain'
import { ApprovalHub } from './approval/approval-hub.js'
import { createBridge } from './bridge/bridge.js'
import {
  DshAgentRuntime,
  type DshAgentsPort,
} from './bridge/dsh-agent-runtime.js'
import { resolveAppSecret } from './connection/credentials.js'
import { createCardActionHandler } from './bridge/card-actions.js'
import {
  LarkFeishuTransport,
  type LarkFeishuTransportOptions,
} from './connection/feishu-transport.js'
import type { Config as BridgeConfig } from './config.js'
import { AccessControl } from './gateway/access-control.js'
import { createPersistentDedupe, type DedupeTableLike } from './gateway/persistent-dedupe.js'
import { FeishuAppRegistrationFlow } from './connection/app-registration.js'
import { ConsoleManager } from './console/console-manager.js'
import { DomainPairingStore } from './store/domain.js'
import { PairingService } from './gateway/pairing.js'
import { createSafeLogger } from './logging.js'
import type { MessagingPort } from './router/session-router.js'
import { DomainBindingStore, DomainDeliveryStore, DomainTaskStore, feishuDomainSpec } from './store/domain.js'
import { createIndexedBindingStore } from './store/session-chat-index.js'
import { TaskManager } from './tasks/task-manager.js'
import {
  FeishuTaskSync,
  type FeishuTaskAttachmentInfo,
  type FeishuTaskDetail,
} from './tasks/feishu-task-sync.js'
import { AutomationObserver } from './automation/automation-observer.js'
import { registerConfigRpc, type ConfigRpcPatch, type ConfigRpcSnapshot } from './config-rpc.js'
import { UserQuestionBroker } from './questions/question-broker.js'
import { createUserQuestionListener, dismissDesktopQuestion } from './questions/question-listener.js'
import type { ConnectionState, IncomingAttachment, LoggerLike } from './types.js'
import {
  captureLogger,
  defaultLogFilePath,
  diagnosticReportPath,
  readDshVersion,
  readPluginVersion,
  RecentLogBuffer,
  RotatingLogFile,
  type DiagnosticsPort,
} from './diagnostics.js'

export { Config } from './config.js'
export { createBridge } from './bridge/bridge.js'
export { buildApprovalCard, buildTaskCard } from './renderer/card-builder.js'

export const name = 'dsh-feishu-link'
export const inject = ['agents', 'storageDomain']

export interface FeishuTransportAdapter extends MessagingPort {
  start(): Promise<void>
  close(): Promise<void>
  /** Replace the underlying long connection after a terminal failure (optional for test seams). */
  restart?(): Promise<void>
  replyCard(messageId: string, card: Record<string, unknown>): Promise<string>
  patchCard(messageId: string, card: Record<string, unknown>): Promise<void>
  sendTextToChat(chatId: string, text: string): Promise<void>
  sendCardToChat(chatId: string, card: Record<string, unknown>): Promise<string>
  sendFile(messageId: string, content: Buffer, fileName: string): Promise<void>
  downloadMedia(messageId: string, attachment: IncomingAttachment, destination: string): Promise<void>
  createFeishuTask?(input: {
    summary: string
    description: string
    assigneeOpenId?: string
    tasklistGuid?: string
  }): Promise<{ guid: string }>
  updateFeishuTask?(guid: string, patch: {
    completedAt?: number
    description?: string
    summary?: string
  }): Promise<void>
  deleteFeishuTask?(guid: string): Promise<void>
  getFeishuTask?(guid: string): Promise<FeishuTaskDetail | undefined>
  addFeishuTaskComment?(guid: string, content: string): Promise<void>
  listFeishuTaskAttachments?(guid: string): Promise<FeishuTaskAttachmentInfo[]>
  downloadFeishuTaskAttachment?(url: string): Promise<Buffer>
}

export interface FeishuBridgeStatus {
  connectionState: ConnectionState
  appId: string
  defaultCwd: string
  allowUsersConfigured: boolean
  allowedWorkspacesConfigured: number
}

export interface FeishuBridgeService {
  status(): FeishuBridgeStatus
  sendMessage(target: string, content: string): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    feishuBridge: FeishuBridgeService
  }
}

/** Test seams; DSH calls apply(ctx, config) and uses the production defaults. */
export interface ApplyDependencies {
  createTransport?: (options: LarkFeishuTransportOptions) => FeishuTransportAdapter
  env?: Readonly<Record<string, string | undefined>>
  now?: () => number
  /** How long the background wait may poll for a late-mounted credentials service. Default 10s; 0 disables. apply() never blocks on it. */
  credentialsWaitMs?: number
  /** Watchdog interval for restarting a terminally failed Feishu WebSocket. Default 30s; 0 disables. */
  connectionWatchIntervalMs?: number
  /** How long the connection may stay `starting` before the watchdog restarts it. Default 60s. */
  connectionStartingTimeoutMs?: number
}

function optionalService(ctx: Context, serviceName: string): unknown {
  const getter = (ctx as unknown as { get?: (name: string) => unknown }).get
  if (typeof getter !== 'function') return undefined
  return getter.call(ctx, serviceName)
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface CredentialsLike {
  resolve?: (ref: string) => Promise<{ value?: string; source?: string } | undefined>
  describe?: (ref: string) => Promise<{ configured?: boolean; source?: string; writable?: boolean }>
  set?: (ref: string, value: string) => Promise<void>
  unset?: (ref: string) => Promise<void>
}

const CREDENTIAL_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

function credentialsOf(ctx: Context): CredentialsLike | undefined {
  return optionalService(ctx, 'credentials') as CredentialsLike | undefined
}

async function readStoredSecret(ctx: Context, refName: string): Promise<string | undefined> {
  const ref = (refName || '').trim()
  if (!CREDENTIAL_REF_PATTERN.test(ref)) return undefined
  const credentials = credentialsOf(ctx)
  if (typeof credentials?.resolve !== 'function') return undefined
  try {
    const hit = await credentials.resolve(ref)
    const value = typeof hit === 'object' && hit !== null ? hit.value : undefined
    return typeof value === 'string' && value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

async function describeSecret(
  ctx: Context,
  config: Pick<BridgeConfig, 'appSecret' | 'appSecretEnv'>,
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ configured: boolean; source?: string; credentialsAvailable: boolean }> {
  const credentials = credentialsOf(ctx)
  const ref = (config.appSecretEnv || '').trim()
  if (typeof credentials?.describe === 'function' && CREDENTIAL_REF_PATTERN.test(ref)) {
    try {
      const info = await credentials.describe(ref)
      if (info?.configured === true) {
        return {
          configured: true,
          ...(typeof info.source === 'string' ? { source: info.source } : {}),
          credentialsAvailable: true,
        }
      }
    } catch {
      // fall through to environment detection below
    }
  }
  const fallback = resolveAppSecret(config, env) !== undefined
  return { configured: fallback, ...(fallback ? { source: '环境变量 / 配置' } : {}), credentialsAvailable: credentials !== undefined }
}

/**
 * Cordis Host entry. Missing credentials keep the plugin loaded and idle so
 * the bundle remains manageable from the Plugins page.
 */
export async function apply(
  ctx: Context,
  config: BridgeConfig,
  deps: ApplyDependencies = {},
): Promise<void> {
  const env = deps.env ?? process.env
  const appId = config.appId.trim()
  const hostLogger = ctx.logger as unknown as LoggerLike
  // Resolve only what is available right now. If the credentials service has
  // not mounted yet, apply() returns immediately and a background wait starts
  // the bridge once the stored secret appears (see the end of this function).
  const initialSecret = await readStoredSecret(ctx, config.appSecretEnv) ?? resolveAppSecret(config, env)
  const secretLiterals: Array<string | undefined> = [config.appSecret, initialSecret]
  const safeLogger = createSafeLogger(hostLogger, secretLiterals)
  const recentLogs = new RecentLogBuffer(80, deps.now)
  const logFile = new RotatingLogFile()
  const logger = captureLogger(safeLogger, recentLogs, entry => logFile.append(entry))
  const appRegistration = new FeishuAppRegistrationFlow({ logger })

  let transport: FeishuTransportAdapter | undefined
  let router: ReturnType<typeof createBridge>['router'] | undefined
  let runtime: DshAgentRuntime | undefined
  let approvalHub: ApprovalHub | undefined
  let consoleManager: ConsoleManager | undefined
  let automationObserver: AutomationObserver | undefined
  let questionBroker: UserQuestionBroker | undefined
  let pairing: PairingService | undefined
  let unprovide: (() => void) | undefined
  let closed = false
  let connectionWatchdog: ReturnType<typeof setInterval> | undefined
  let questionEventDisposer: (() => void) | undefined
  const connectionHistory: Array<{ at: number; state: string }> = []
  let credentialWaitTimer: ReturnType<typeof setInterval> | undefined
  let bridgeCleanup: (() => Promise<void>) | undefined
  let activating = false
  let activated = false

  const stopCredentialWait = (): void => {
    if (credentialWaitTimer !== undefined) {
      clearInterval(credentialWaitTimer)
      credentialWaitTimer = undefined
    }
  }

  // Outer cleanup owns the closed flag and cancels a pending credential wait.
  // bridgeCleanup (installed by activate) releases bridge resources.
  const cleanup = async (): Promise<void> => {
    if (closed) return
    closed = true
    stopCredentialWait()
    await bridgeCleanup?.()
  }

  const snapshotConfig = async (): Promise<ConfigRpcSnapshot> => {
    const secretInfo = await describeSecret(ctx, config, env)
    const currentPairing = pairing?.describeCurrent()
    const pluginVersion = readPluginVersion()
    const warnings = recentLogs.list()
      .filter(entry => entry.level !== 'info')
      .slice(-8)
      .map(entry => ({ at: entry.at, level: entry.level, message: entry.message }))
    return {
      appId,
      appSecretEnv: config.appSecretEnv,
      secretConfigured: secretInfo.configured,
      ...(secretInfo.source === undefined ? {} : { secretSource: secretInfo.source }),
      credentialsAvailable: secretInfo.credentialsAvailable,
      defaultCwd: config.defaultCwd,
      allowedWorkspaces: [...config.allowedWorkspaces],
      streaming: config.streaming,
      approvalMode: config.approvalMode,
      questionMode: config.questionMode,
      approvalTimeoutSec: config.approvalTimeoutSec,
      pinConsole: config.pinConsole,
      autoSendFiles: config.autoSendFiles,
      syncMutationTasks: config.syncMutationTasks,
      mutationToolNames: [...config.mutationToolNames],
      feishuTaskListGuid: config.feishuTaskListGuid,
      feishuTaskMaxCompleted: config.feishuTaskMaxCompleted,
      connectionState: transport?.connectionState() ?? 'stopped',
      configAvailable: typeof (ctx as unknown as { fiber?: { entry?: unknown } }).fiber?.entry !== 'undefined'
        && typeof (optionalService(ctx, 'configEditor') as { edit?: unknown } | undefined)?.edit === 'function',
      ...(currentPairing === undefined ? {} : { pairing: currentPairing }),
      pairedUsers: pairing === undefined ? [] : await pairing.listPaired(),
      ...(pluginVersion === undefined ? {} : { pluginVersion }),
      logFile: defaultLogFilePath(),
      recentLogs: warnings,
    }
  }

  const saveConfig = async (patch: ConfigRpcPatch): Promise<void> => {
    const editor = optionalService(ctx, 'configEditor') as {
      edit?: (entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>) => Promise<void>
    } | undefined
    const entry = (ctx as unknown as { fiber?: { entry?: unknown } }).fiber?.entry
    if (typeof editor?.edit !== 'function' || entry === undefined) {
      throw new Error('当前 DSH profile 不支持在线保存配置（缺少 configEditor）。请编辑 profile 的 cordis.patch.yml 后重启。')
    }
    const ref = (patch.appSecretEnv ?? config.appSecretEnv ?? '').trim() || 'FEISHU_APP_SECRET'
    if (patch.appSecret !== undefined && patch.appSecret.length > 0) {
      const credentials = credentialsOf(ctx)
      if (typeof credentials?.set !== 'function') {
        throw new Error('当前环境未挂载 credentials 服务，无法安全保存 App Secret；请改用环境变量提供。')
      }
      if (!CREDENTIAL_REF_PATTERN.test(ref)) throw new Error('凭据引用名无效（appSecretEnv）')
      await credentials.set(ref, patch.appSecret)
    }
    const fields: Record<string, unknown> = {}
    if (patch.appId !== undefined) fields.appId = patch.appId
    if (patch.appSecretEnv !== undefined) fields.appSecretEnv = patch.appSecretEnv
    if (patch.defaultCwd !== undefined) fields.defaultCwd = patch.defaultCwd
    if (patch.allowedWorkspaces !== undefined) fields.allowedWorkspaces = patch.allowedWorkspaces
    if (patch.streaming !== undefined) fields.streaming = patch.streaming
    if (patch.approvalMode !== undefined) fields.approvalMode = patch.approvalMode
    if (patch.questionMode !== undefined) fields.questionMode = patch.questionMode
    if (patch.approvalTimeoutSec !== undefined) fields.approvalTimeoutSec = patch.approvalTimeoutSec
    if (patch.pinConsole !== undefined) fields.pinConsole = patch.pinConsole
    if (patch.autoSendFiles !== undefined) fields.autoSendFiles = patch.autoSendFiles
    if (patch.syncMutationTasks !== undefined) fields.syncMutationTasks = patch.syncMutationTasks
    if (patch.mutationToolNames !== undefined) fields.mutationToolNames = patch.mutationToolNames
    if (patch.feishuTaskListGuid !== undefined) fields.feishuTaskListGuid = patch.feishuTaskListGuid
    if (patch.feishuTaskMaxCompleted !== undefined) fields.feishuTaskMaxCompleted = patch.feishuTaskMaxCompleted
    await editor.edit(entry, (current) => {
      const next: Record<string, unknown> = { ...current, ...fields }
      // Secrets live in ctx.credentials; never persist the inline value again.
      delete next.appSecret
      next.configRevision = (typeof current.configRevision === 'number' ? current.configRevision : 0) + 1
      return next
    })
  }

  registerConfigRpc(ctx, {
    snapshot: snapshotConfig,
    save: saveConfig,
    generatePairingCode: () => {
      if (pairing === undefined) throw new Error('飞书桥尚未连接到 DSH（请补全 App ID / App Secret 并等待重载）')
      return pairing.generate()
    },
    listPairedUsers: async () => pairing === undefined ? [] : await pairing.listPaired(),
    unpairUser: async (openId) => { if (pairing !== undefined) await pairing.unpair(openId) },
    registrationBegin: () => appRegistration.begin(),
    registrationPoll: () => appRegistration.poll(),
    registrationCancel: () => appRegistration.cancel(),
  })

  if (appId.length === 0) {
    logger.error('feishu-bridge: 未配置 appId；请在插件配置中填写飞书 App ID。')
    return
  }

  const activate = async (appSecret: string): Promise<void> => {
    if (closed) return
    secretLiterals.push(appSecret)
    if (config.allowUsers.length === 0) {
      logger.warn('feishu-bridge: allowUsers 为空，所有飞书消息都会被拒绝；请查看日志里的 open_id 后配置白名单。')
    }
    const domain = await ctx.storageDomain.open(feishuDomainSpec)
    bridgeCleanup = async (): Promise<void> => {
          appRegistration.cancel()
          try {
            questionEventDisposer?.()
          } catch (error) {
            logger.warn(`feishu-bridge: question listener dispose failed: ${messageOf(error)}`)
          }
          questionEventDisposer = undefined
          if (connectionWatchdog !== undefined) {
            clearInterval(connectionWatchdog)
            connectionWatchdog = undefined
          }
          unprovide?.()
          unprovide = undefined
          try {
            await approvalHub?.dispose()
          } catch (error) {
            logger.error(`feishu-bridge: 取消待审批请求失败：${messageOf(error)}`)
          }
          consoleManager?.dispose()
          automationObserver?.dispose()
          questionBroker?.dispose()
          pairing?.dispose()
          runtime?.dispose()
          try {
            await router?.shutdown()
          } catch (error) {
            logger.error(`feishu-bridge: 停止桥接任务失败：${messageOf(error)}`)
          }
          try {
            await transport?.close()
          } catch (error) {
            logger.error(`feishu-bridge: 关闭飞书连接失败：${messageOf(error)}`)
          }
          try {
            await domain.close()
          } catch (error) {
            logger.error(`feishu-bridge: 关闭持久化域失败：${messageOf(error)}`)
          }
          logger.info('feishu-bridge: unmounted')
    }
    try {

  const dedupe = createPersistentDedupe(
    domain.table('deliveries') as unknown as DedupeTableLike,
    deps.now ?? Date.now,
  )
  const indexedBindings = createIndexedBindingStore(new DomainBindingStore(domain))
  const store = indexedBindings.store
  const taskStore = new DomainTaskStore(domain)
  const taskManager = new TaskManager({
    store: taskStore,
    ...(deps.now === undefined ? {} : { now: deps.now }),
  })
  pairing = new PairingService({ store: new DomainPairingStore(domain), logger })
  await pairing.initialize()
  let feishuTasks: FeishuTaskSync | undefined

    const validateModel = async (selection: Readonly<{ provider: string; model: string }>): Promise<void> => {
      const llm = optionalService(ctx, 'llm') as {
        resolveCallConfig?: (selection: { provider: string; model: string }) => Promise<unknown>
      } | undefined
      if (typeof llm?.resolveCallConfig === 'function') await llm.resolveCallConfig(selection)
    }
    let gateway: ReturnType<typeof createBridge>['gateway'] | undefined
    let cardActionHandler: ((rawEvent: unknown) => unknown) | undefined
    const createTransport = deps.createTransport
      ?? ((options: LarkFeishuTransportOptions) => new LarkFeishuTransport(options))
    const activeTransport = createTransport({
      appId,
      appSecret,
      logger,
      onEvent: rawEvent => gateway?.handleEvent(rawEvent),
      onCardAction: rawEvent => cardActionHandler?.(rawEvent),
      onConnectionStateChange: (state) => {
        connectionHistory.push({ at: Date.now(), state })
        if (connectionHistory.length > 20) connectionHistory.splice(0, connectionHistory.length - 20)
        for (const [chatId, binding] of store.entries?.() ?? []) {
          if (binding.consoleMessageId !== undefined) consoleManager?.requestUpdate(chatId)
        }
      },
    })
    transport = activeTransport

    // One operator policy for every interactive surface: static allowUsers
    // plus users who completed /pair. Approval buttons must use the same
    // check as messages and ordinary card actions.
    const access = new AccessControl(config.allowUsers)
    const canOperate = (openId: string): boolean =>
      access.isAllowed(openId) || pairing?.isPaired(openId) === true

    approvalHub = new ApprovalHub({
      transport: activeTransport,
      allowUsers: config.allowUsers,
      isAllowed: canOperate,
      timeoutMs: config.approvalTimeoutSec * 1_000,
      logger,
      audit: (record) => {
        logger.info(`feishu-bridge: audit ${JSON.stringify(record)}`)
        void taskManager.setWaitingApproval(record.chatId, record.action === 'asked')
          .catch((error: unknown) => logger.warn(`feishu-bridge: approval task state update failed: ${messageOf(error)}`))
        router?.setWaitingApproval(record.chatId, record.action === 'asked')
      },
    })
    const activeRuntime = new DshAgentRuntime({
      agents: ctx.agents as unknown as DshAgentsPort,
      serviceLookup: serviceName => optionalService(ctx, serviceName),
      validateModel,
      approvalHandler: request => approvalHub!.request(request),
      approvalMode: config.approvalMode,
      rootEvents: ctx,
    })
    runtime = activeRuntime

    consoleManager = new ConsoleManager({
      enabled: config.pinConsole,
      messaging: activeTransport,
      getSnapshot: chatId => router!.getConsoleSnapshot(chatId),
      setConsoleMessageId: async (chatId, messageId) => {
        const binding = store.get(chatId)
        if (binding !== undefined) {
          await store.put(chatId, { ...binding, consoleMessageId: messageId, updatedAt: binding.updatedAt })
        } else {
          // A console card may be created right after /pair, before any session
          // binding exists. Persist its id in a minimal placeholder binding so
          // the first real message reuses this card instead of sending another.
          await store.put(chatId, { cwd: config.defaultCwd, consoleMessageId: messageId, updatedAt: Date.now() })
        }
      },
      logger,
    })
    feishuTasks = new FeishuTaskSync({
      api: {
        createTask: async (input) => {
          if (activeTransport.createFeishuTask === undefined) throw new Error('transport has no Task v2 support')
          return await activeTransport.createFeishuTask(input)
        },
        updateTask: async (guid, patch) => {
          if (activeTransport.updateFeishuTask === undefined) throw new Error('transport has no Task v2 support')
          await activeTransport.updateFeishuTask(guid, patch)
        },
        deleteTask: async (guid) => {
          if (activeTransport.deleteFeishuTask === undefined) throw new Error('transport has no Task v2 support')
          await activeTransport.deleteFeishuTask(guid)
        },
        ...(activeTransport.addFeishuTaskComment === undefined ? {} : {
          addComment: (guid: string, content: string) => activeTransport.addFeishuTaskComment!(guid, content),
        }),
        ...(activeTransport.getFeishuTask === undefined ? {} : {
          getTask: (guid: string) => activeTransport.getFeishuTask!(guid),
        }),
        ...(activeTransport.listFeishuTaskAttachments === undefined ? {} : {
          listAttachments: (guid: string) => activeTransport.listFeishuTaskAttachments!(guid),
        }),
        ...(activeTransport.downloadFeishuTaskAttachment === undefined ? {} : {
          downloadAttachment: (url: string) => activeTransport.downloadFeishuTaskAttachment!(url),
        }),
      },
      store: taskStore,
      enabled: config.syncMutationTasks,
      mutationToolNames: config.mutationToolNames,
      tasklistGuid: config.feishuTaskListGuid,
      maxCompleted: config.feishuTaskMaxCompleted,
      logger,
    })
    void feishuTasks.reconcile().catch((error: unknown) => {
      logger.warn(`feishu-bridge: Feishu task reconciliation failed: ${messageOf(error)}`)
    })
    questionBroker = new UserQuestionBroker({ messaging: activeTransport, logger })
    const welcomeDeliveries = new DomainDeliveryStore(domain)
    const diagnosticsPort: DiagnosticsPort = {
      environment: () => ({
        pluginVersion: readPluginVersion(),
        dshVersion: readDshVersion(),
      streaming: config.streaming,
      streamThrottleMs: config.streamThrottleMs,
      approvalMode: config.approvalMode,
      questionMode: config.questionMode,
      pinConsole: config.pinConsole,
        allowUsersConfigured: config.allowUsers.length > 0,
        allowUsersCount: config.allowUsers.length,
        isAllowed: canOperate,
        connectionHistory,
        ...(gateway === undefined ? {} : { gatewayStats: gateway.statistics() }),
        recentLogs: recentLogs.list(),
      }),
      writeReport: async (report) => {
        const target = diagnosticReportPath()
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, `${JSON.stringify({ ...report, reportPath: target }, null, 2)}\n`, 'utf8')
        return target
      },
    }
    const bridge = createBridge({
      config: { ...config, appId },
      runtime: activeRuntime,
      messaging: activeTransport,
      store,
      taskManager,
      logger,
      console: { requestUpdate: chatId => consoleManager!.requestUpdate(chatId) },
      pairing,
      feishuTasks,
      questions: questionBroker,
      welcomeStore: {
        has: chatId => welcomeDeliveries.has(`welcome:${chatId}`),
        mark: async chatId => { await welcomeDeliveries.mark(`welcome:${chatId}`) },
      },
      diagnostics: diagnosticsPort,
      dedupe,
      ...(deps.now === undefined ? {} : { now: deps.now }),
    })
    gateway = bridge.gateway
    router = bridge.router
    for (const [chatId, binding] of store.entries?.() ?? []) {
      if (binding.sessionId !== undefined) {
        activeRuntime.setApprovalBinding(chatId, binding.sessionId)
      }
    }
    cardActionHandler = createCardActionHandler({
      router: router!,
      approvalHub,
      questionBroker,
      consoleManager,
      sendText: async (chatId, text) => { await activeTransport.sendTextToChat(chatId, text) },
      sendCard: async (chatId, card) => await activeTransport.sendCardToChat(chatId, card),
      canOperate,
      logger,
    })
    unprovide = ctx.provide('feishuBridge', {
      status: () => ({
        connectionState: activeTransport.connectionState(),
        appId,
        defaultCwd: config.defaultCwd,
        allowUsersConfigured: config.allowUsers.length > 0,
        allowedWorkspacesConfigured: config.allowedWorkspaces.length,
      }),
      sendMessage: async (target: string, content: string): Promise<void> => {
        await activeTransport.sendTextToChat(target, content)
      },
    } satisfies FeishuBridgeService)

    const deliveries = new DomainDeliveryStore(domain)
    automationObserver = new AutomationObserver({
      rootEvents: ctx,
      optionalService: serviceName => optionalService(ctx, serviceName),
      isSessionRunning: (sessionId) => {
        const agents = ctx.agents as unknown as { get?: (id: string) => { status?: string } | undefined }
        return agents.get?.(sessionId)?.status === 'running'
      },
      findChatBySession: (sessionId) => {
        return indexedBindings.index.chatIdFor(sessionId)
      },
      sendCard: (chatId, card) => activeTransport.sendCardToChat(chatId, card),
      hasDelivered: key => deliveries.has(key),
      markDelivered: key => deliveries.mark(key),
      logger,
    })

    const questionEvents = ctx as unknown as {
      on?: (
        name: string,
        listener: (request: unknown, next: () => Promise<unknown>) => unknown,
        options?: { prepend?: boolean },
      ) => unknown
    }
    if (typeof questionEvents.on === 'function') {
      try {
        // Prepend so bound sessions are answerable from Feishu even when the
        // Desktop Web remote-questions listener is registered earlier.
        const disposer = questionEvents.on('user-questions/request', createUserQuestionListener({
          mode: config.questionMode,
          active: () => !closed,
          broker: () => questionBroker,
          chatIdForSession: sessionId => indexedBindings.index.chatIdFor(sessionId),
          gateway: () => optionalService(ctx, 'typertGateway'),
          onDismiss: (sessionId, dismissed) => {
            logger.info(`feishu-bridge: question waiter for ${sessionId} ended; desktop request dismissed=${dismissed}`)
          },
        }), { prepend: true })
        if (typeof disposer === 'function') {
          questionEventDisposer = disposer as () => void
        } else if (disposer !== null && typeof disposer === 'object'
          && typeof (disposer as { dispose?: unknown }).dispose === 'function') {
          questionEventDisposer = () => (disposer as { dispose(): void }).dispose()
        }
      } catch (error) {
        logger.warn(`feishu-bridge: could not register user-question answerer: ${messageOf(error)}`)
      }
    }

    logger.info(`feishu-bridge: loaded (appId=${appId})`)
    void Promise.resolve()
      .then(() => {
        if (!closed) return activeTransport.start()
        return undefined
      })
      .catch((error: unknown) => {
        logger.error(`feishu-bridge: WebSocket 启动失败：${messageOf(error)}`)
      })

    // The SDK reconnects network blips itself. This watchdog covers the
    // terminal failure case (onError after retries stop / a rejected start)
    // which would otherwise leave the plugin loaded but offline until reload.
    const watchIntervalMs = deps.connectionWatchIntervalMs ?? 30_000
    const startingTimeoutMs = deps.connectionStartingTimeoutMs ?? 60_000
    const restartTransport = activeTransport.restart?.bind(activeTransport)
    if (watchIntervalMs > 0 && restartTransport !== undefined) {
      let attempts = 0
      let nextAttemptAt = 0
      let restarting = false
      let startingSince: number | undefined
      connectionWatchdog = setInterval(() => {
        if (closed || restarting) return
        const now = Date.now()
        const state = activeTransport.connectionState()
        if (state === 'connected') {
          attempts = 0
          nextAttemptAt = 0
          startingSince = undefined
          return
        }
        if (state === 'starting') {
          startingSince ??= now
          if (now - startingSince < startingTimeoutMs) return
        } else {
          startingSince = undefined
          if (state !== 'failed') return
        }
        if (now < nextAttemptAt) return
        attempts += 1
        nextAttemptAt = now + Math.min(300_000, watchIntervalMs * 2 ** Math.min(attempts - 1, 4))
        restarting = true
        startingSince = undefined
        logger.warn(`feishu-bridge: connection ${state === 'starting' ? 'stuck in starting' : 'failed'}; restarting Feishu WebSocket (attempt ${attempts})`)
        void restartTransport().catch((error: unknown) => {
          logger.error(`feishu-bridge: WebSocket restart failed: ${messageOf(error)}`)
        }).finally(() => {
          restarting = false
        })
      }, watchIntervalMs)
      connectionWatchdog.unref?.()
    }
  } catch (error) {
    await cleanup()
    throw error
  }
  }

  // Register before activating so an early disposal releases resources.
  ctx.effect(() => cleanup, 'feishu-bridge: connection and storage')

  if (initialSecret !== undefined) {
    try {
      await activate(initialSecret)
    } catch (error) {
      await cleanup()
      throw error
    }
    return
  }

  // The credentials service may mount after this plugin (DSH startup/upgrade).
  // Wait in the background instead of blocking host startup: the timer is
  // unref-ed, cancelled on disposal, and activation happens only once a
  // stored secret is resolved before the deadline.
  const waitMs = deps.credentialsWaitMs ?? 10_000
  const canWait = typeof (ctx as unknown as { inject?: unknown }).inject === 'function'
  if (waitMs <= 0 || !canWait) {
    logger.error(
      `feishu-bridge: 未配置 AppSecret；请填写 appSecret，或设置环境变量 ${config.appSecretEnv || 'FEISHU_APP_SECRET'}。`,
    )
    return
  }
  logger.warn(`feishu-bridge: AppSecret 尚未就绪，后台等待 credentials 服务（最多 ${Math.round(waitMs / 1000)}s）…`)
  const deadline = Date.now() + waitMs
  let waitBusy = false
  credentialWaitTimer = setInterval(() => {
    if (closed || activating || activated || waitBusy) return
    if (Date.now() >= deadline) {
      stopCredentialWait()
      logger.error(
        `feishu-bridge: 未配置 AppSecret；请填写 appSecret，或设置环境变量 ${config.appSecretEnv || 'FEISHU_APP_SECRET'}。`,
      )
      return
    }
    waitBusy = true
    void (async () => {
      try {
        const secret = await readStoredSecret(ctx, config.appSecretEnv)
        if (secret === undefined || closed || activating || activated) return
        stopCredentialWait()
        activating = true
        try {
          await activate(secret)
          activated = true
        } catch (error) {
          logger.error(`feishu-bridge: 延迟启动失败：${messageOf(error)}`)
          await cleanup()
        } finally {
          activating = false
        }
      } finally {
        waitBusy = false
      }
    })()
  }, 250)
  credentialWaitTimer.unref?.()
}
