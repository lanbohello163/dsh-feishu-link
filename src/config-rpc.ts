import type { Context } from '@deepseek-ai/cordis'
import type { AppRegistrationPoll, AppRegistrationStartInfo } from './connection/app-registration.js'

export const CONFIG_RPC_CHANNEL = '/feishu-bridge-config'

export interface ConfigRpcSnapshot {
  appId: string
  appSecretEnv: string
  secretConfigured: boolean
  secretSource?: string
  credentialsAvailable: boolean
  defaultCwd: string
  allowedWorkspaces: string[]
  streaming: boolean
  approvalMode: 'feishu-first' | 'race'
  questionMode: 'feishu-first' | 'race' | 'desktop'
  approvalTimeoutSec: number
  connectionState: string
  configAvailable: boolean
  pinConsole: boolean
  autoSendFiles: boolean
  syncMutationTasks: boolean
  mutationToolNames: string[]
  feishuTaskListGuid: string
  feishuTaskMaxCompleted: number
  pairing?: { code: string; expiresAt: number; remainingMs: number }
  pairedUsers: Array<{ openId: string; chatId: string; pairedAt: number }>
  pluginVersion?: string
  logFile?: string
  recentLogs?: Array<{ at: number; level: string; message: string }>
}

export interface ConfigRpcPatch {
  appId?: string
  appSecretEnv?: string
  /** Plain secret only travels over the owner-only local RPC to be stored via ctx.credentials; never returned. */
  appSecret?: string
  defaultCwd?: string
  allowedWorkspaces?: string[]
  streaming?: boolean
  approvalMode?: 'feishu-first' | 'race'
  questionMode?: 'feishu-first' | 'race' | 'desktop'
  approvalTimeoutSec?: number
  pinConsole?: boolean
  autoSendFiles?: boolean
  syncMutationTasks?: boolean
  mutationToolNames?: string[]
  feishuTaskListGuid?: string
  feishuTaskMaxCompleted?: number
}

export interface FeishuConfigRpcDeps {
  snapshot(): Promise<ConfigRpcSnapshot> | ConfigRpcSnapshot
  save(patch: ConfigRpcPatch): Promise<void>
  generatePairingCode(): Promise<{ code: string; expiresAt: number; remainingMs: number }> | { code: string; expiresAt: number; remainingMs: number }
  listPairedUsers(): Promise<Array<{ openId: string; chatId: string; pairedAt: number }>>
  unpairUser(openId: string): Promise<void>
  /** Start the Feishu one-click app registration QR flow (optional for bootstrapping tests). */
  registrationBegin?: () => Promise<AppRegistrationStartInfo>
  /** Poll the registration flow; the RPC layer persists credentials on `ok`. */
  registrationPoll?: () => Promise<AppRegistrationPoll>
  registrationCancel?: () => void
}

type RpcResult = {
  ok: true
  value: unknown
} | {
  ok: false
  error: { code: string; message: string; details: Record<string, unknown> }
}

interface RpcPeer {
  principal?: { kind?: string }
}

function ok(value: unknown): RpcResult {
  return { ok: true, value }
}

function fail(code: string, message: string): RpcResult {
  return { ok: false, error: { code, message, details: {} } }
}

export function validateConfigPatch(value: unknown): ConfigRpcPatch {
  if (typeof value !== 'object' || value === null) throw new Error('保存内容格式无效')
  const record = value as Record<string, unknown>
  const patch: ConfigRpcPatch = {}
  if (record.appId !== undefined) {
    if (typeof record.appId !== 'string') throw new Error('appId 必须是字符串')
    const appId = record.appId.trim()
    if (appId.length > 0 && !/^cli_[0-9a-f]{16}$/.test(appId)) {
      throw new Error('App ID 格式无效：应为 cli_ 加 16 位十六进制字符')
    }
    patch.appId = appId
  }
  if (record.appSecretEnv !== undefined) {
    if (typeof record.appSecretEnv !== 'string') throw new Error('appSecretEnv 必须是字符串')
    const ref = record.appSecretEnv.trim()
    if (ref.length > 0 && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) {
      throw new Error('appSecretEnv 必须是一个合法的环境变量/凭据引用名（字母、数字、下划线）')
    }
    patch.appSecretEnv = ref
  }
  if (record.appSecret !== undefined) {
    if (typeof record.appSecret !== 'string') throw new Error('appSecret 必须是字符串')
    if (record.appSecret.trim().length > 0) patch.appSecret = record.appSecret.trim()
  }
  if (record.defaultCwd !== undefined) {
    if (typeof record.defaultCwd !== 'string' || record.defaultCwd.trim().length === 0) throw new Error('defaultCwd 不能为空')
    patch.defaultCwd = record.defaultCwd.trim()
  }
  if (record.allowedWorkspaces !== undefined) {
    if (!Array.isArray(record.allowedWorkspaces) || record.allowedWorkspaces.some(item => typeof item !== 'string')) {
      throw new Error('allowedWorkspaces 必须是字符串数组')
    }
    patch.allowedWorkspaces = (record.allowedWorkspaces as string[]).map(item => item.trim()).filter(item => item.length > 0)
  }
  if (record.streaming !== undefined) {
    if (typeof record.streaming !== 'boolean') throw new Error('streaming 必须是布尔值')
    patch.streaming = record.streaming
  }
  if (record.approvalMode !== undefined) {
    if (record.approvalMode !== 'feishu-first' && record.approvalMode !== 'race') throw new Error('approvalMode 只能是 feishu-first 或 race')
    patch.approvalMode = record.approvalMode
  }
  if (record.questionMode !== undefined) {
    if (record.questionMode !== 'feishu-first' && record.questionMode !== 'race' && record.questionMode !== 'desktop') {
      throw new Error('questionMode 只能是 feishu-first、race 或 desktop')
    }
    patch.questionMode = record.questionMode
  }
  if (record.approvalTimeoutSec !== undefined) {
    if (typeof record.approvalTimeoutSec !== 'number' || !Number.isFinite(record.approvalTimeoutSec)
      || record.approvalTimeoutSec < 10 || record.approvalTimeoutSec > 3_600) {
      throw new Error('approvalTimeoutSec 必须在 10 到 3600 秒之间')
    }
    patch.approvalTimeoutSec = record.approvalTimeoutSec
  }
  if (record.pinConsole !== undefined) {
    if (typeof record.pinConsole !== 'boolean') throw new Error('pinConsole 必须是布尔值')
    patch.pinConsole = record.pinConsole
  }
  if (record.autoSendFiles !== undefined) {
    if (typeof record.autoSendFiles !== 'boolean') throw new Error('autoSendFiles 必须是布尔值')
    patch.autoSendFiles = record.autoSendFiles
  }
  if (record.syncMutationTasks !== undefined) {
    if (typeof record.syncMutationTasks !== 'boolean') throw new Error('syncMutationTasks 必须是布尔值')
    patch.syncMutationTasks = record.syncMutationTasks
  }
  if (record.mutationToolNames !== undefined) {
    if (!Array.isArray(record.mutationToolNames) || record.mutationToolNames.some(item => typeof item !== 'string')) {
      throw new Error('mutationToolNames 必须是字符串数组')
    }
    patch.mutationToolNames = (record.mutationToolNames as string[]).map(item => item.trim()).filter(item => item.length > 0)
  }
  if (record.feishuTaskListGuid !== undefined) {
    if (typeof record.feishuTaskListGuid !== 'string') throw new Error('feishuTaskListGuid 必须是字符串')
    patch.feishuTaskListGuid = record.feishuTaskListGuid.trim()
  }
  if (record.feishuTaskMaxCompleted !== undefined) {
    if (typeof record.feishuTaskMaxCompleted !== 'number' || !Number.isFinite(record.feishuTaskMaxCompleted)
      || record.feishuTaskMaxCompleted < 0 || record.feishuTaskMaxCompleted > 1_000
      || !Number.isInteger(record.feishuTaskMaxCompleted)) {
      throw new Error('feishuTaskMaxCompleted 必须是 0 到 1000 的整数')
    }
    patch.feishuTaskMaxCompleted = record.feishuTaskMaxCompleted
  }
  return patch
}

/**
 * Registers the owner-only local RPC used by the bundle configuration page.
 * Must be called before any early return in apply so the page can repair an
 * incomplete configuration. Uses ctx.inject so it becomes available only when
 * the Desktop web composition provides connection/webServer/configEditor.
 */
export function registerConfigRpc(ctx: Context, deps: FeishuConfigRpcDeps): void {
  const owner = ctx as unknown as {
    inject?: (names: readonly string[], callback: (scope: Record<string, any>) => unknown) => unknown
    logger?: { warn?: (message: string) => void }
  }
  if (typeof owner.inject !== 'function') return
  try {
    owner.inject(['connection', 'webServer', 'configEditor'], (scope) => {
      const rpc = (scope.connection as { rpc?: { handle?: unknown } } | undefined)?.rpc
      if (rpc === undefined || typeof rpc.handle !== 'function') return undefined
      const handle = rpc.handle as (
        channel: string,
        handler: (method: string, payload: unknown, signal?: AbortSignal, peer?: RpcPeer) => Promise<RpcResult> | RpcResult,
      ) => () => Promise<void>
      const dispose = handle.call(rpc, CONFIG_RPC_CHANNEL, async (method, payload, signal, peer) => {
        try {
          if (peer?.principal?.kind !== 'owner') return fail('feishu-bridge/forbidden', '仅本机 DSH 所有者可修改此插件配置')
          if (signal?.aborted === true) return fail('feishu-bridge/aborted', '请求已取消')
          if (method === 'get') return ok(await deps.snapshot())
          if (method === 'save') {
            const patch = validateConfigPatch(payload)
            await deps.save(patch)
            return ok(null)
          }
          if (method === 'pairing.generate') {
            return ok(await deps.generatePairingCode())
          }
          if (method === 'pairing.list') {
            return ok(await deps.listPairedUsers())
          }
          if (method === 'pairing.unpair') {
            const record = payload as { openId?: unknown } | null
            if (typeof record?.openId !== 'string' || record.openId.length === 0) return fail('feishu-bridge/bad-request', '缺少 openId')
            await deps.unpairUser(record.openId)
            return ok(await deps.listPairedUsers())
          }
          if (method === 'registration.begin') {
            if (deps.registrationBegin === undefined) return fail('feishu-bridge/unavailable', '当前环境不支持扫码绑定')
            const info = await deps.registrationBegin()
            return ok({ state: 'pending', ...info })
          }
          if (method === 'registration.status') {
            if (deps.registrationPoll === undefined) return fail('feishu-bridge/unavailable', '当前环境不支持扫码绑定')
            const result = await deps.registrationPoll()
            if (result.state === 'ok') {
              await deps.save({ appId: result.appId, appSecret: result.appSecret })
              deps.registrationCancel?.()
              return ok({ state: 'saved', appId: result.appId })
            }
            return ok(result)
          }
          if (method === 'registration.cancel') {
            deps.registrationCancel?.()
            return ok(null)
          }
          return fail('feishu-bridge/unknown-method', `未知方法 ${method}`)
        } catch (error) {
          return fail('feishu-bridge/request-failed', error instanceof Error ? error.message : String(error))
        }
      })
      if (typeof scope.effect === 'function') {
        scope.effect(() => dispose, 'feishu-bridge: configuration RPC')
      }
      return undefined
    })
  } catch (error) {
    owner.logger?.warn?.(`feishu-bridge: configuration RPC unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }
}
