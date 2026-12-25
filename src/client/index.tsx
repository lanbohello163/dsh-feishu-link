import { useCallback, useEffect, useMemo, useState } from 'react'

const CHANNEL = '/feishu-bridge-config'
const LOCALE_NS = 'feishuBridge'

interface PairingInfo {
  code: string
  expiresAt: number
  remainingMs: number
}

interface PairedUser {
  openId: string
  chatId: string
  pairedAt: number
}

interface RegistrationInfo {
  state: 'pending'
  userCode: string
  verificationUrl: string
  qrDataUrl: string
  expiresAt: number
  intervalMs: number
}

type RegistrationStatus =
  | { state: 'idle' }
  | { state: 'pending' }
  | { state: 'saved'; appId: string }
  | { state: 'denied' }
  | { state: 'expired' }
  | { state: 'error'; message: string }

interface RegistrationState {
  info: RegistrationInfo
  status: 'pending' | 'saved' | 'denied' | 'expired' | 'error'
  message?: string
  appId?: string
}

interface Snapshot {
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
  pairing?: PairingInfo
  pairedUsers: PairedUser[]
  pluginVersion?: string
  logFile?: string
  recentLogs?: Array<{ at: number; level: string; message: string }>
}

interface Draft {
  appId: string
  appSecretEnv: string
  appSecret: string
  defaultCwd: string
  allowedWorkspaces: string
  streaming: boolean
  approvalMode: 'feishu-first' | 'race'
  questionMode: 'feishu-first' | 'race' | 'desktop'
  approvalTimeoutSec: string
  pinConsole: boolean
  autoSendFiles: boolean
  syncMutationTasks: boolean
  mutationToolNames: string
  feishuTaskListGuid: string
  feishuTaskMaxCompleted: string
}

export const inject = ['slots', 'locale', 'connection']

function draftFrom(snapshot: Snapshot): Draft {
  return {
    appId: snapshot.appId,
    appSecretEnv: snapshot.appSecretEnv,
    appSecret: '',
    defaultCwd: snapshot.defaultCwd,
    allowedWorkspaces: snapshot.allowedWorkspaces.join('\n'),
    streaming: snapshot.streaming,
    approvalMode: snapshot.approvalMode,
    questionMode: snapshot.questionMode,
    approvalTimeoutSec: String(snapshot.approvalTimeoutSec),
    pinConsole: snapshot.pinConsole,
    autoSendFiles: snapshot.autoSendFiles,
    syncMutationTasks: snapshot.syncMutationTasks,
    mutationToolNames: snapshot.mutationToolNames.join(', '),
    feishuTaskListGuid: snapshot.feishuTaskListGuid,
    feishuTaskMaxCompleted: String(snapshot.feishuTaskMaxCompleted),
  }
}

function connectionLabel(state: string): { text: string; color: string } {
  if (state === 'connected') return { text: '🟢 已连接', color: 'var(--dsw-alias-state-success-primary, #2a9d62)' }
  if (state === 'starting' || state === 'reconnecting') return { text: state === 'reconnecting' ? '🟡 重连中' : '🟡 连接中', color: 'var(--dsw-alias-state-warning-primary, #b8860b)' }
  if (state === 'failed') return { text: '🔴 连接失败', color: 'var(--dsw-alias-state-error-primary, #c0392b)' }
  return { text: '⚪ 未连接（等待配置完成）', color: 'var(--dsw-alias-label-secondary, #777)' }
}

function formatTime(timestamp: number): string {
  try { return new Date(timestamp).toLocaleString() } catch { return String(timestamp) }
}

function countdownText(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

export function apply(ctx: any): void {
  ctx.effect(() => ctx.locale.register(LOCALE_NS, {
    zh: { settings: 'dsh-feishu-link' },
    en: { settings: 'dsh-feishu-link' },
  }), 'feishu-bridge: settings locale')

  const call = async (method: string, payload: unknown, signal?: AbortSignal): Promise<any> => {
    const result = await ctx.connection.rpc.call(CHANNEL, method, payload, signal)
    if (result === null || typeof result !== 'object') throw new Error('配置服务没有返回结果')
    if (!result.ok) throw new Error(result.error?.message ?? '配置请求失败')
    return result.value
  }

  const load = async (signal?: AbortSignal): Promise<Snapshot> => await call('get', null, signal)
  const save = async (patch: Record<string, unknown>, signal?: AbortSignal): Promise<void> => {
    await call('save', patch, signal)
  }
  const generatePairing = async (): Promise<PairingInfo> => await call('pairing.generate', null)
  const listPaired = async (): Promise<PairedUser[]> => await call('pairing.list', null)
  const unpair = async (openId: string): Promise<PairedUser[]> => await call('pairing.unpair', { openId })
  const registrationBegin = async (): Promise<RegistrationInfo> => await call('registration.begin', null)
  const registrationStatus = async (): Promise<RegistrationStatus> => await call('registration.status', null)
  const registrationCancel = async (): Promise<void> => { await call('registration.cancel', null) }

  ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
    name: 'plugins.bundle.config',
    key: 'dsh-feishu-link',
    inject: () => ({ load, save, generatePairing, listPaired, unpair, registrationBegin, registrationStatus, registrationCancel }),
  }, ConfigurationPage))
}

interface PageProps {
  view?: string
  load: (signal?: AbortSignal) => Promise<Snapshot>
  save: (patch: Record<string, unknown>, signal?: AbortSignal) => Promise<void>
  generatePairing: () => Promise<PairingInfo>
  listPaired: () => Promise<PairedUser[]>
  unpair: (openId: string) => Promise<PairedUser[]>
  registrationBegin: () => Promise<RegistrationInfo>
  registrationStatus: () => Promise<RegistrationStatus>
  registrationCancel: () => Promise<void>
}

export function ConfigurationPage(props: PageProps) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [pairBusy, setPairBusy] = useState(false)
  const [pairing, setPairing] = useState<PairingInfo | null>(null)
  const [pairedUsers, setPairedUsers] = useState<PairedUser[]>([])
  const [now, setNow] = useState(() => Date.now())
  const [copied, setCopied] = useState(false)
  const [mode, setMode] = useState<'qr' | 'manual' | null>(null)
  const [registration, setRegistration] = useState<RegistrationState | null>(null)
  const [registrationBusy, setRegistrationBusy] = useState(false)

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const next = await props.load(signal)
    setSnapshot(next)
    setPairedUsers(next.pairedUsers ?? [])
    setPairing(next.pairing ?? null)
    setNow(Date.now())
    return next
  }, [props.load])

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    refresh(controller.signal).then((next) => {
      if (!controller.signal.aborted) setDraft(draftFrom(next))
      if (!controller.signal.aborted) setMode(current => current ?? (next.appId.trim().length > 0 ? 'manual' : 'qr'))
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => controller.abort()
  }, [refresh])

  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now())
      refresh().then((next) => {
        setDraft(current => current === null ? draftFrom(next) : current)
      }).catch(() => { /* the next poll retries; transient reload states are expected after save */ })
    }, 2000)
    return () => window.clearInterval(timer)
  }, [refresh])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const update = useCallback(<K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft(current => current === null ? current : { ...current, [key]: value })
    setDirty(true)
    setNotice('')
  }, [])

  const remainingMs = pairing === null ? 0 : pairing.expiresAt - now
  const remainingText = useMemo(() => {
    const total = Math.max(0, Math.floor(remainingMs / 1000))
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
  }, [remainingMs])

  const waitForConnectionAfterSave = async (): Promise<void> => {
    for (let attempt = 0; attempt < 15; attempt++) {
      await new Promise(resolve => window.setTimeout(resolve, attempt === 0 ? 250 : 700))
      try {
        const next = await refresh()
        setDraft(draftFrom(next))
        if (next.connectionState === 'connected' || next.connectionState === 'failed') {
          setNotice(next.connectionState === 'connected'
            ? '✅ 已连接'
            : '配置已保存，但飞书长连接未建立；请查看最新日志或发送 /diag 排查。')
          break
        }
      } catch {
        // The plugin is restarting; retry shortly.
      }
    }
  }

  const validateSettings = (draft: Draft): { timeout: number; maxCompleted: number } | null => {
    const timeout = Number(draft.approvalTimeoutSec)
    if (!Number.isFinite(timeout) || timeout < 10 || timeout > 3600) {
      setError('审批超时必须在 10 到 3600 秒之间')
      return null
    }
    const maxCompleted = Number(draft.feishuTaskMaxCompleted)
    if (!Number.isInteger(maxCompleted) || maxCompleted < 0 || maxCompleted > 1000) {
      setError('保留已完成任务数必须是 0 到 1000 的整数')
      return null
    }
    return { timeout, maxCompleted }
  }

  /** Save connection credentials only (manual AppID + AppSecret mode). */
  const submitManualConnection = async () => {
    if (draft === null || snapshot === null) return
    if (draft.appId.trim().length === 0) {
      setError('请填写 App ID')
      return
    }
    if (!/^cli_[0-9a-f]{16}$/.test(draft.appId.trim())) {
      setError('App ID 格式无效：应为 cli_ 加 16 位十六进制字符（例如 cli_0123456789abcdef）')
      return
    }
    if (draft.appSecret.trim().length > 0 && !snapshot.credentialsAvailable) {
      setError('当前环境未提供 DSH credentials 服务，无法安全保存 App Secret；请改用环境变量或先解决 credentials 服务。')
      return
    }
    const patch: Record<string, unknown> = {
      appId: draft.appId.trim(),
      appSecretEnv: draft.appSecretEnv.trim() || 'FEISHU_APP_SECRET',
    }
    if (draft.appSecret.trim().length > 0) patch.appSecret = draft.appSecret.trim()
    setBusy(true)
    setError('')
    setNotice('正在保存连接配置并重新连接…')
    try {
      await props.save(patch)
      setDirty(false)
      setDraft(current => current === null ? current : { ...current, appSecret: '' })
      setNotice('✅ 连接配置已保存，插件正在重载并重新连接…')
      await waitForConnectionAfterSave()
    } catch (reason) {
      setNotice('')
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  /** Save general settings + Task sync options (no credential fields). */
  const submit = async () => {
    if (draft === null || snapshot === null) return
    const checked = validateSettings(draft)
    if (checked === null) return
    const patch: Record<string, unknown> = {
      defaultCwd: draft.defaultCwd,
      allowedWorkspaces: draft.allowedWorkspaces.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
      streaming: draft.streaming,
      approvalMode: draft.approvalMode,
      questionMode: draft.questionMode,
      approvalTimeoutSec: checked.timeout,
      pinConsole: draft.pinConsole,
      autoSendFiles: draft.autoSendFiles,
      syncMutationTasks: draft.syncMutationTasks,
      mutationToolNames: draft.mutationToolNames.split(/[,\r\n]+/).map(name => name.trim()).filter(Boolean),
      feishuTaskListGuid: draft.feishuTaskListGuid.trim(),
      feishuTaskMaxCompleted: checked.maxCompleted,
    }
    setBusy(true)
    setError('')
    setNotice('正在保存设置…')
    try {
      await props.save(patch)
      setDirty(false)
      setNotice('✅ 设置已保存，插件正在重载…')
      await waitForConnectionAfterSave()
    } catch (reason) {
      setNotice('')
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const beginRegistration = async () => {
    setRegistrationBusy(true)
    setError('')
    setNotice('')
    try {
      const info = await props.registrationBegin()
      setRegistration({ info, status: 'pending' })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setRegistrationBusy(false)
    }
  }

  const cancelRegistration = async () => {
    try { await props.registrationCancel() } catch { /* best effort */ }
    setRegistration(null)
    setNotice('')
  }

  const generate = async () => {
    setPairBusy(true)
    setError('')
    try {
      const next = await props.generatePairing()
      setPairing(next)
      setNow(Date.now())
      setCopied(false)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPairBusy(false)
    }
  }

  const unbind = async (openId: string) => {
    setPairBusy(true)
    setError('')
    try {
      const users = await props.unpair(openId)
      setPairedUsers(users)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPairBusy(false)
    }
  }

  const copyCode = async () => {
    if (pairing === null) return
    try {
      await navigator.clipboard.writeText(`/pair ${pairing.code}`)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  useEffect(() => {
    if (registration === null || registration.status !== 'pending') return
    let cancelled = false
    const timer = window.setInterval(() => {
      void props.registrationStatus().then((result) => {
        if (cancelled) return
        if (result.state === 'pending' || result.state === 'idle') return
        if (result.state === 'saved') {
          setRegistration(current => current === null ? current : { ...current, status: 'saved', appId: result.appId })
          setNotice(`✅ 已绑定飞书应用 ${result.appId}，正在重载并重新连接…`)
          void waitForConnectionAfterSave()
          return
        }
        setRegistration(current => current === null ? current : {
          ...current,
          status: result.state,
          ...(result.state === 'error' ? { message: result.message } : {}),
        })
      }).catch(() => { /* plugin reloading; keep polling */ })
    }, 2000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [registration?.status, props.registrationStatus])

  if (snapshot === null || draft === null) {
    return (
      <section className="fb-config" aria-label="dsh-feishu-link 配置">
        <style>{STYLE}</style>
        {error.length > 0 ? <p role="alert" className="fb-error">❌ {error}</p> : <p role="status">正在加载飞书桥配置…</p>}
      </section>
    )
  }

  const status = connectionLabel(snapshot.connectionState)
  const recentWarnings = snapshot.recentLogs ?? []
  return (
    <section className="fb-config" aria-label="dsh-feishu-link 配置">
      <style>{STYLE}</style>
      <div className="fb-row fb-between">
        <h2 className="fb-title">dsh-feishu-link</h2>
        <span role="status" className="fb-badge" style={{ color: status.color }}>{status.text}</span>
      </div>
      {!snapshot.configAvailable ? (
        <p className="fb-warning">当前 profile 不支持在页面中保存配置（缺少 configEditor）。可编辑 profile 的 cordis.patch.yml 后重启 DSH。</p>
      ) : null}
      <div className="fb-connect">
        <div className="fb-row fb-gap fb-modebar">
          <h3 className="fb-subtitle">连接飞书</h3>
          <div className="fb-tabs" role="tablist" aria-label="飞书连接方式">
            <button type="button" role="tab" aria-selected={mode !== 'manual'}
              className={`fb-tab ${mode !== 'manual' ? 'fb-tab-active' : ''}`}
              onClick={() => setMode('qr')}>扫码绑定（推荐）</button>
            <button type="button" role="tab" aria-selected={mode === 'manual'}
              className={`fb-tab ${mode === 'manual' ? 'fb-tab-active' : ''}`}
              onClick={() => setMode('manual')}>手动配置 AppID / AppSecret</button>
          </div>
        </div>
        {mode !== 'manual' ? (
          <div className="fb-qr-panel">
            {registration === null ? (
              <>
                <p className="fb-hint">使用飞书 App 扫描二维码，一键创建并绑定专属机器人应用（推荐）。扫码后按飞书页面提示确认即可，凭证会自动保存。</p>
                <div className="fb-row fb-gap">
                  <button type="button" className="fb-button fb-primary" onClick={() => void beginRegistration()}
                    disabled={registrationBusy || !snapshot.configAvailable}>
                    {registrationBusy ? '正在生成二维码…' : '生成绑定二维码'}
                  </button>
                  {snapshot.appId ? <span className="fb-hint">当前已配置 App ID：{snapshot.appId}</span> : null}
                </div>
              </>
            ) : registration.status === 'pending' ? (
              <div className="fb-qr-layout">
                <img className="fb-qr" src={registration.info.qrDataUrl} alt="飞书扫码绑定二维码" width={240} height={240} />
                <div className="fb-qr-side">
                  <p>请使用飞书 App 扫码，或在浏览器打开下方链接，并按页面提示确认。</p>
                  <p className="fb-hint"><a href={registration.info.verificationUrl} target="_blank" rel="noreferrer">{registration.info.verificationUrl}</a></p>
                  <p className="fb-hint">备用码：<code>{registration.info.userCode}</code></p>
                  <p className="fb-countdown">二维码剩余 {countdownText(registration.info.expiresAt - now)}</p>
                  <button type="button" className="fb-button" onClick={() => void cancelRegistration()}>取消</button>
                </div>
              </div>
            ) : registration.status === 'saved' ? (
              <p className="fb-notice">✅ 已绑定飞书应用 {registration.appId}，正在保存并重新连接…</p>
            ) : (
              <div>
                <p role="alert" className="fb-error">
                  {registration.status === 'denied'
                    ? '扫码绑定已取消。'
                    : registration.status === 'expired'
                      ? '二维码已过期，请重新生成。'
                      : `扫码绑定失败：${registration.message ?? '未知错误'}`}
                </p>
                <button type="button" className="fb-button fb-primary" onClick={() => void beginRegistration()}
                  disabled={registrationBusy || !snapshot.configAvailable}>重新生成二维码</button>
              </div>
            )}
            <p className="fb-hint">扫码会创建/绑定飞书应用并替换当前 App ID 与 App Secret。已有飞书自建应用时请改用「手动配置」。</p>
          </div>
        ) : (
          <div className="fb-manual">
            <div className="fb-grid2">
              <label className="fb-field">App ID
                <input className="fb-input" value={draft.appId} disabled={busy} placeholder="cli_..." onChange={event => update('appId', event.target.value)} />
              </label>
              <label className="fb-field">App Secret（密文）
                <input className="fb-input" type="password" autoComplete="new-password" value={draft.appSecret}
                  disabled={busy || !snapshot.credentialsAvailable}
                  placeholder={snapshot.secretConfigured ? '已配置，留空表示保持不变' : '粘贴飞书 App Secret'}
                  onChange={event => update('appSecret', event.target.value)} />
              </label>
            </div>
            <p className="fb-hint">
              {snapshot.credentialsAvailable
                ? (snapshot.secretConfigured
                    ? '密钥已保存在 DSH 本地凭据存储，配置文件只保存引用名。'
                    : '保存时密钥会写入 DSH 本地凭据存储，不会写入 YAML。')
                : '当前环境未挂载 credentials 服务：这里仅可配置凭据引用名，请改用环境变量提供 App Secret。'}
              {snapshot.secretSource ? ` 来源：${snapshot.secretSource}` : ''}
            </p>
            <label className="fb-field">凭据引用名（appSecretEnv）
              <input className="fb-input" value={draft.appSecretEnv} disabled={busy} placeholder="FEISHU_APP_SECRET"
                onChange={event => update('appSecretEnv', event.target.value)} />
            </label>
            <p className="fb-hint">需要先在飞书开放平台创建企业自建应用并配置权限、事件与回调，步骤见插件详情页 README「手动配置模式」。</p>
            <div className="fb-row fb-gap">
              <button type="button" className="fb-button fb-primary" onClick={() => void submitManualConnection()}
                disabled={busy || !snapshot.configAvailable}>
                {busy ? '保存中…' : '保存并连接'}
              </button>
              <span className="fb-hint">保存后插件会重载并重新连接。</span>
            </div>
          </div>
        )}
      </div>
      <hr className="fb-divider" />
      <h3 className="fb-subtitle">常用设置</h3>
      <label className="fb-field">默认工作目录（defaultCwd）
        <input className="fb-input" value={draft.defaultCwd} disabled={busy}
          onChange={event => update('defaultCwd', event.target.value)} />
      </label>
      <label className="fb-field">工作区白名单（allowedWorkspaces，每行一个目录）
        <textarea className="fb-input" rows={3} value={draft.allowedWorkspaces} disabled={busy}
          onChange={event => update('allowedWorkspaces', event.target.value)} />
      </label>
      <p className="fb-hint">留空：允许 defaultCwd 及所有已注册 DSH 项目目录；非空：只允许 defaultCwd 与列出的目录（严格白名单）。</p>
      <div className="fb-grid2">
        <label className="fb-field">审批模式（approvalMode）
          <select className="fb-input" value={draft.approvalMode} disabled={busy}
            onChange={event => update('approvalMode', event.target.value as Draft['approvalMode'])}>
            <option value="feishu-first">feishu-first（飞书审批卡片）</option>
            <option value="race">race（飞书与桌面端竞速）</option>
          </select>
        </label>
        <label className="fb-field">审批超时（秒）
          <input className="fb-input" type="number" min="10" max="3600" step="1" value={draft.approvalTimeoutSec} disabled={busy}
            onChange={event => update('approvalTimeoutSec', event.target.value)} />
        </label>
      </div>
      <label className="fb-field">提问模式（questionMode）
        <select className="fb-input" value={draft.questionMode} disabled={busy}
          onChange={event => update('questionMode', event.target.value as Draft['questionMode'])}>
          <option value="race">race（飞书卡片与桌面端弹窗同时出现，谁先答谁生效）</option>
          <option value="feishu-first">feishu-first（只由飞书卡片回答）</option>
          <option value="desktop">desktop（不接管，只由桌面端回答）</option>
        </select>
      </label>
      <p className="fb-hint">apply 到 ask_user_question 提问：race 时飞书和 Desktop 都能作答，先提交的生效，另一边自动收尾；feishu-first 会屏蔽 Desktop 的提问弹窗；desktop 则不在飞书显示提问卡片。</p>
      <label className="fb-check">
        <input type="checkbox" checked={draft.streaming} disabled={busy}
          onChange={event => update('streaming', event.target.checked)} />
        启用流式卡片更新（streaming）
      </label>
      <label className="fb-check">
        <input type="checkbox" checked={draft.pinConsole} disabled={busy}
          onChange={event => update('pinConsole', event.target.checked)} />
        在单聊顶部 Pin 常驻 DSH 控制台卡片（pinConsole）
      </label>
      <label className="fb-check">
        <input type="checkbox" checked={draft.autoSendFiles} disabled={busy}
          onChange={event => update('autoSendFiles', event.target.checked)} />
        Agent 产出文件自动回传飞书（autoSendFiles：文档/图片/压缩包，每轮最多 5 个、单个不超过 10MB）
      </label>
      <hr className="fb-divider" />
      <h3 className="fb-subtitle">飞书 Task v2 双向联动（可选）</h3>
      <label className="fb-check">
        <input type="checkbox" checked={draft.syncMutationTasks} disabled={busy}
          onChange={event => update('syncMutationTasks', event.target.checked)} />
        启用飞书任务同步（syncMutationTasks）：修改类任务自动同步到飞书任务；发送到会话的飞书任务也会被接管处理
      </label>
      <div className="fb-grid2">
        <label className="fb-field">修改类工具名（mutationToolNames，逗号或换行分隔）
          <input className="fb-input" value={draft.mutationToolNames} disabled={busy}
            onChange={event => update('mutationToolNames', event.target.value)} />
        </label>
        <label className="fb-field">任务清单 GUID（feishuTaskListGuid，可留空）
          <input className="fb-input" value={draft.feishuTaskListGuid} disabled={busy}
            onChange={event => update('feishuTaskListGuid', event.target.value)} />
        </label>
        <label className="fb-field">保留最近已完成的飞书任务数（Top N）
          <input className="fb-input" type="number" min="0" max="1000" step="1" value={draft.feishuTaskMaxCompleted} disabled={busy}
            onChange={event => update('feishuTaskMaxCompleted', event.target.value)} />
        </label>
      </div>
      <p className="fb-hint">需要飞书应用具备 task:task:write / task:task:read 权限。开启后，向会话发送飞书任务 AppLink 或任务卡片即可让 DSH 处理；任务开始/完成会回写评论与状态。</p>
      <div className="fb-row fb-gap">
        <button type="button" className="fb-button fb-primary" onClick={() => void submit()} disabled={busy || !snapshot.configAvailable}>
          {busy ? '保存中…' : '保存设置'}
        </button>
        <button type="button" className="fb-button" onClick={() => { setDraft(draftFrom(snapshot)); setDirty(false); setNotice('') }}
          disabled={busy || !dirty}>放弃修改</button>
      </div>
      {notice.length > 0 ? <p role="status" className="fb-notice">{notice}</p> : null}
      {error.length > 0 ? <p role="alert" className="fb-error">❌ {error}</p> : null}
      <hr className="fb-divider" />
      <h3 className="fb-subtitle">配对绑定（/pair）</h3>
      <p className="fb-hint">在飞书机器人私聊发送 <code>/pair 六位配对码</code> 完成绑定；5 分钟有效、成功一次即失效，连续输错 5 次作废。</p>
      <div className="fb-row fb-gap">
        <button type="button" className="fb-button" onClick={() => void generate()} disabled={pairBusy}>
          {pairBusy ? '生成中…' : pairing ? '重新生成配对码' : '生成配对码'}
        </button>
        {pairing && remainingMs > 0 ? (
          <>
            <code className="fb-code">{pairing.code}</code>
            <span role="timer" className="fb-countdown">剩余 {remainingText}</span>
            <button type="button" className="fb-button" onClick={() => void copyCode()}>
              {copied ? '已复制 /pair 指令' : '复制 /pair 指令'}
            </button>
          </>
        ) : (
          <span className="fb-hint">{pairing ? '配对码已过期' : '当前没有有效配对码'}</span>
        )}
      </div>
      <h4 className="fb-subtitle">已绑定的飞书用户（{pairedUsers.length}）</h4>
      {pairedUsers.length === 0 ? (
        <p className="fb-hint">暂无已绑定用户。</p>
      ) : (
        <ul className="fb-users">
          {pairedUsers.map(user => (
            <li key={user.openId} className="fb-user">
              <span><code>{user.openId}</code><br /><span className="fb-hint">绑定于 {formatTime(user.pairedAt)}</span></span>
              <button type="button" className="fb-button" disabled={pairBusy}
                onClick={() => void unbind(user.openId)}>解绑</button>
            </li>
          ))}
        </ul>
      )}
      <hr className="fb-divider" />
      <h3 className="fb-subtitle">健康与诊断</h3>
      <p className="fb-hint">
        插件版本：{snapshot.pluginVersion ?? '未知'} · 本地日志：<code>{snapshot.logFile ?? '（未启用）'}</code>
      </p>
      <p className="fb-hint">日志只保存在本机并已脱敏。在飞书发送 <code>/diag</code> 可另外生成带会话与任务信息的诊断 JSON。</p>
      {recentWarnings.length === 0 ? (
        <p className="fb-hint">最近没有警告。</p>
      ) : (
        <ul className="fb-log-list">
          {recentWarnings.map((entry, index) => (
            <li key={`${entry.at}-${index}`} className="fb-log-item">
              <span className="fb-hint">{formatTime(entry.at)}</span> <strong>[{entry.level}]</strong> {entry.message}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const STYLE = `
.fb-config { display: flex; flex-direction: column; gap: 10px; font-size: 13px; color: var(--dsw-alias-label-primary); }
.fb-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.fb-between { justify-content: space-between; }
.fb-gap { gap: 12px; }
.fb-title { margin: 0; font-size: 15px; font-weight: 600; }
.fb-subtitle { margin: 4px 0 0; font-size: 13px; font-weight: 600; }
.fb-field { display: flex; flex-direction: column; gap: 4px; font-weight: 500; }
.fb-input { min-height: 30px; padding: 4px 8px; border: .5px solid var(--dsw-alias-border-l4, #ccc); border-radius: var(--dsw-radius-md, 6px); background: var(--dsw-alias-bg-base, transparent); color: var(--dsw-alias-label-primary, inherit); font: inherit; box-sizing: border-box; width: 100%; }
.fb-grid2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.fb-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
.fb-notice { margin: 0; color: var(--dsw-alias-state-success-primary, #2a9d62); }
.fb-error { margin: 0; color: var(--dsw-alias-state-error-primary, #c0392b); }
.fb-warning { margin: 0; color: var(--dsw-alias-state-warning-primary, #b8860b); }
.fb-button { min-height: 30px; padding: 4px 10px; border: .5px solid var(--dsw-alias-border-l4, #ccc); border-radius: var(--dsw-radius-md, 6px); background: transparent; color: inherit; font: inherit; cursor: pointer; }
.fb-button:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.fb-button:disabled { opacity: .55; cursor: default; }
.fb-primary { background: var(--dsw-alias-link, #3370ff); color: #fff; border-color: transparent; }
.fb-check { display: flex; align-items: center; gap: 6px; }
.fb-divider { border: 0; border-top: .5px solid var(--dsw-alias-border-l4, #ccc); margin: 8px 0; }
.fb-code { font-size: 20px; letter-spacing: 3px; font-weight: 700; padding: 2px 10px; border-radius: var(--dsw-radius-md, 6px); background: var(--dsw-alias-bg-layer-3, rgba(127,127,127,.12)); }
.fb-countdown { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.fb-users { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.fb-user { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 8px; border: .5px solid var(--dsw-alias-border-l4, #ccc); border-radius: var(--dsw-radius-md, 6px); }
.fb-badge { font-weight: 600; }
.fb-connect { display: flex; flex-direction: column; gap: 8px; }
.fb-modebar { justify-content: space-between; margin-top: 4px; }
.fb-tabs { display: flex; gap: 4px; flex-wrap: wrap; }
.fb-tab { min-height: 28px; padding: 4px 10px; border: .5px solid var(--dsw-alias-border-l4, #ccc); border-radius: var(--dsw-radius-md, 6px); background: transparent; color: inherit; font: inherit; cursor: pointer; }
.fb-tab-active { background: var(--dsw-alias-link, #3370ff); color: #fff; border-color: transparent; }
.fb-qr-panel, .fb-manual { display: flex; flex-direction: column; gap: 8px; }
.fb-qr-layout { display: flex; gap: 16px; flex-wrap: wrap; align-items: flex-start; }
.fb-qr { border-radius: var(--dsw-radius-md, 6px); background: #fff; padding: 4px; box-sizing: border-box; }
.fb-qr-side { display: flex; flex-direction: column; gap: 6px; min-width: 220px; flex: 1; }
.fb-qr-side p { margin: 0; overflow-wrap: anywhere; }
.fb-log-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.fb-log-item { padding: 4px 6px; border-radius: var(--dsw-radius-md, 6px); background: var(--dsw-alias-bg-layer-3, rgba(127,127,127,.12)); overflow-wrap: anywhere; line-height: 1.5; }
`
