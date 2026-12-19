import QRCode from 'qrcode'
import type { LoggerLike } from '../types.js'

/**
 * Feishu Open Platform "one-click create app" device flow (the same flow
 * `lark-cli config init --new` drives). The host calls the registration
 * endpoint, shows the returned verification URL as a QR code, and polls with
 * the private device_code until the user confirms in Feishu.
 *
 * Endpoint: POST https://accounts.feishu.cn/oauth/v1/app/registration
 *   action=begin  archetype=PersonalAgent auth_method=client_secret
 *   action=poll   device_code=<opaque>
 */

export const FEISHU_APP_REGISTRATION_ENDPOINT = 'https://accounts.feishu.cn/oauth/v1/app/registration'

export interface FeishuAppRegistrationOptions {
  endpoint?: string
  /** Test seam; defaults to globalThis.fetch. */
  fetch?: typeof fetch
  now?: () => number
  logger?: LoggerLike
}

export interface AppRegistrationStartInfo {
  userCode: string
  verificationUrl: string
  /** PNG data URL suitable for an <img> in the DSH settings page. */
  qrDataUrl: string
  expiresAt: number
  intervalMs: number
}

export type AppRegistrationPoll =
  | { state: 'idle' }
  | { state: 'pending' }
  | { state: 'ok'; appId: string; appSecret: string }
  | { state: 'denied' }
  | { state: 'expired' }
  | { state: 'error'; message: string }

interface ActiveFlow {
  deviceCode: string
  userCode: string
  verificationUrl: string
  qrDataUrl: string
  expiresAt: number
  intervalMs: number
  lastPollAt: number
  terminal?: AppRegistrationPoll
}

const silentLogger: LoggerLike = { info() {}, warn() {}, error() {} }

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class FeishuAppRegistrationFlow {
  private readonly endpoint: string
  private readonly fetchImpl: typeof fetch
  private readonly now: () => number
  private readonly logger: LoggerLike
  private flow: ActiveFlow | undefined

  constructor(options: FeishuAppRegistrationOptions = {}) {
    this.endpoint = options.endpoint ?? FEISHU_APP_REGISTRATION_ENDPOINT
    this.fetchImpl = options.fetch ?? globalThis.fetch
    this.now = options.now ?? Date.now
    this.logger = options.logger ?? silentLogger
  }

  /** True while a QR flow is waiting for the user to scan. */
  isActive(): boolean {
    return this.flow !== undefined && this.flow.terminal === undefined
  }

  /** Start a new registration flow, replacing any previous one. */
  async begin(): Promise<AppRegistrationStartInfo> {
    this.flow = undefined
    const body = new URLSearchParams({
      action: 'begin',
      archetype: 'PersonalAgent',
      auth_method: 'client_secret',
      request_user_info: 'open_id tenant_brand',
    })
    const data = await this.post(body)
    const deviceCode = asString(data.device_code)
    const userCode = asString(data.user_code)
    if (deviceCode === undefined || userCode === undefined) {
      const reason = asString(data.error_description) ?? asString(data.error)
      throw new Error(`飞书扫码绑定暂时不可用：${reason ?? '开放平台返回了不完整的响应'}`)
    }
    const verificationUrl = asString(data.verification_uri_complete)
      ?? asString(data.verification_uri)
      ?? `https://open.feishu.cn/page/cli?user_code=${encodeURIComponent(userCode)}`
    const expiresIn = asNumber(data.expires_in) ?? 600
    const interval = asNumber(data.interval) ?? 5
    const qrDataUrl = await QRCode.toDataURL(verificationUrl, {
      errorCorrectionLevel: 'M',
      margin: 2,
      width: 280,
    })
    const startedAt = this.now()
    this.flow = {
      deviceCode,
      userCode,
      verificationUrl,
      qrDataUrl,
      expiresAt: startedAt + Math.max(30, expiresIn) * 1_000,
      intervalMs: Math.max(1, interval) * 1_000,
      // The first status check may poll immediately (like lark-cli does).
      lastPollAt: startedAt - Math.max(1, interval) * 1_000,
    }
    this.logger.info('feishu-bridge: app registration flow started')
    return {
      userCode,
      verificationUrl,
      qrDataUrl,
      expiresAt: this.flow.expiresAt,
      intervalMs: this.flow.intervalMs,
    }
  }

  /** Poll for the registration result, honoring Feishu's interval and expiry. */
  async poll(): Promise<AppRegistrationPoll> {
    const flow = this.flow
    if (flow === undefined) return { state: 'idle' }
    if (flow.terminal !== undefined) return flow.terminal
    const now = this.now()
    if (now >= flow.expiresAt) {
      flow.terminal = { state: 'expired' }
      return flow.terminal
    }
    if (now - flow.lastPollAt < flow.intervalMs) return { state: 'pending' }
    flow.lastPollAt = now
    let data: Record<string, unknown>
    try {
      data = await this.post(new URLSearchParams({ action: 'poll', device_code: flow.deviceCode }))
    } catch (error) {
      // Keep the flow alive: a transient network failure should not force a new QR.
      this.logger.warn(`feishu-bridge: app registration poll failed: ${errorText(error)}`)
      return { state: 'error', message: `轮询飞书授权状态失败：${errorText(error)}` }
    }
    const errorCode = asString(data.error)
    if (errorCode !== undefined) {
      switch (errorCode) {
        case 'authorization_pending':
          return { state: 'pending' }
        case 'slow_down':
          flow.intervalMs = Math.min(60_000, flow.intervalMs + 5_000)
          return { state: 'pending' }
        case 'access_denied':
          flow.terminal = { state: 'denied' }
          return flow.terminal
        case 'expired_token':
        case 'invalid_grant':
          flow.terminal = { state: 'expired' }
          return flow.terminal
        default: {
          const message = asString(data.error_description) ?? errorCode
          flow.terminal = { state: 'error', message }
          return flow.terminal
        }
      }
    }
    const userInfo = asRecord(data.user_info)
    const tenantBrand = asString(userInfo?.tenant_brand)
    if (tenantBrand !== undefined && tenantBrand !== 'feishu') {
      flow.terminal = {
        state: 'error',
        message: '当前账号属于 Lark 国际版；dsh-feishu-link 仅支持飞书国内版（open.feishu.cn）。',
      }
      return flow.terminal
    }
    const appId = asString(data.client_id) ?? asString(data.app_id)
    const appSecret = asString(data.client_secret) ?? asString(data.app_secret)
    if (appId === undefined || appSecret === undefined) return { state: 'pending' }
    flow.terminal = { state: 'ok', appId, appSecret }
    this.logger.info(`feishu-bridge: app registration completed for ${appId}`)
    return flow.terminal
  }

  cancel(): void {
    if (this.flow !== undefined) this.logger.info('feishu-bridge: app registration flow cancelled')
    this.flow = undefined
  }

  private async post(body: URLSearchParams): Promise<Record<string, unknown>> {
    const response = await this.fetchImpl(this.endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
    let json: unknown
    try {
      json = await response.json()
    } catch {
      throw new Error(`飞书开放平台返回了非 JSON 响应（HTTP ${response.status}）`)
    }
    const data = asRecord(json)
    if (data === undefined) throw new Error(`飞书开放平台返回了无效响应（HTTP ${response.status}）`)
    if (response.ok === false) {
      const detail = asString(data.error_description) ?? asString(data.error) ?? `HTTP ${response.status}`
      throw new Error(detail)
    }
    return data
  }
}
