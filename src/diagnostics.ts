import { createRequire } from 'node:module'
import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { LoggerLike } from './types.js'

export type DiagnosticLogLevel = 'info' | 'warn' | 'error'

export interface DiagnosticLogEntry {
  at: number
  level: DiagnosticLogLevel
  message: string
}

/** Bounded in-memory ring of recent redacted plugin log lines, for `/diag`. */
export class RecentLogBuffer {
  private readonly items: DiagnosticLogEntry[] = []

  constructor(
    private readonly limit = 80,
    private readonly now: () => number = Date.now,
  ) {}

  push(level: DiagnosticLogLevel, message: string): DiagnosticLogEntry {
    const entry: DiagnosticLogEntry = { at: this.now(), level, message: message.slice(0, 2_000) }
    this.items.push(entry)
    if (this.items.length > this.limit) this.items.splice(0, this.items.length - this.limit)
    return entry
  }

  list(): readonly DiagnosticLogEntry[] {
    return [...this.items]
  }
}

/** Wrap a (already redacting) logger and remember what it logged. */
export function captureLogger(
  logger: LoggerLike,
  buffer: RecentLogBuffer,
  sink?: (entry: DiagnosticLogEntry) => void,
): LoggerLike {
  const record = (level: DiagnosticLogLevel, message: string): void => {
    const entry = buffer.push(level, message)
    try { sink?.(entry) } catch { /* a diagnostic sink must never break the bridge */ }
    logger[level](message)
  }
  return {
    info: message => record('info', message),
    warn: message => record('warn', message),
    error: message => record('error', message),
  }
}

/** `~/.dsh/dsh-feishu-link.log` (honors DSH_HOME). */
export function defaultLogFilePath(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'dsh-feishu-link.log')
}

const DEFAULT_MAX_LOG_BYTES = 1_048_576

/**
 * Append redacted plugin log lines to a bounded local file. Rotates to a
 * single `.1` backup when the file would exceed maxBytes, so logs survive
 * restarts without growing without bound. Never throws.
 */
export class RotatingLogFile {
  private readonly path: string
  private readonly maxBytes: number

  constructor(path: string = defaultLogFilePath(), maxBytes: number = DEFAULT_MAX_LOG_BYTES) {
    this.path = path
    this.maxBytes = maxBytes
  }

  append(entry: DiagnosticLogEntry): void {
    const line = `${new Date(entry.at).toISOString()} [${entry.level}] ${entry.message}\n`
    try {
      mkdirSync(dirname(this.path), { recursive: true })
      try {
        if (statSync(this.path).size + Buffer.byteLength(line) > this.maxBytes) {
          const backup = `${this.path}.1`
          try { unlinkSync(backup) } catch { /* no previous backup */ }
          renameSync(this.path, backup)
        }
      } catch { /* file does not exist yet */ }
      appendFileSync(this.path, line, 'utf8')
    } catch { /* logging must never break the bridge */ }
  }
}

export interface DiagnosticConnectionEvent {
  at: number
  state: string
}

export interface GatewayStatisticsLike {
  accepted: number
  denied: number
  duplicate: number
  ignored: number
}

/** Environment-level facts supplied by the composition root (index.ts). */
export interface DiagnosticsEnvironment {
  pluginVersion?: string
  dshVersion?: string
  streaming?: boolean
  streamThrottleMs?: number
  approvalMode?: string
  pinConsole?: boolean
  allowUsersConfigured?: boolean
  allowUsersCount?: number
  isAllowed?: (openId: string) => boolean
  connectionHistory?: readonly DiagnosticConnectionEvent[]
  gatewayStats?: GatewayStatisticsLike
  recentLogs?: readonly DiagnosticLogEntry[]
}

export interface DiagnosticsPort {
  environment(): DiagnosticsEnvironment
  /** Persist the report locally; resolves to the written path (or undefined on failure). */
  writeReport?(report: DiagnosticReport): Promise<string | undefined>
}

export interface DiagnosticTaskSummary {
  taskId: string
  status: string
  createdAt: number
  startedAt?: number
  finishedAt?: number
  durationMs?: number
  prompt?: string
  summary?: string
  error?: string
}

export interface DiagnosticReport {
  schema: 1
  generatedAt: number
  pluginVersion?: string
  dshVersion?: string
  nodeVersion: string
  platform: string
  chatId: string
  senderOpenId: string
  senderAllowed: boolean
  paired: boolean
  welcomeSent?: boolean
  connectionState: string
  connectionHistory?: DiagnosticConnectionEvent[]
  streaming?: boolean
  streamThrottleMs?: number
  approvalMode?: string
  pinConsole?: boolean
  allowUsersConfigured?: boolean
  allowUsersCount?: number
  binding?: {
    sessionId?: string
    cwd: string
    workspaceId?: string
    consoleMessageId?: string
    updatedAt: number
  }
  session?: {
    sessionId: string
    live: boolean
    status?: string
    model?: string
    title?: string
    found?: boolean
    running?: boolean
  }
  queue: {
    pending: number
    activeMessageId?: string
    activeTaskId?: string
    activeSessionId?: string
    waitingApproval: boolean
  }
  recentTasks: DiagnosticTaskSummary[]
  gatewayStats?: GatewayStatisticsLike
  recentLogs: DiagnosticLogEntry[]
  reportPath?: string
}

/** Resolve the current plugin package version from source or bundled layout. */
export function readPluginVersion(): string | undefined {
  try {
    const file = fileURLToPath(new URL('../package.json', import.meta.url))
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version?: unknown }
    return typeof parsed.version === 'string' ? parsed.version : undefined
  } catch {
    return undefined
  }
}

/**
 * Best-effort read of the running DSH version without importing host-only
 * packages. Candidate paths: DSH_INSTALL_DIR (when exported) and the package
 * tree that resolves `@deepseek-ai/dsh-storage-domain` next to `dsh`.
 */
export function readDshVersion(): string | undefined {
  const candidates: string[] = []
  const installDir = process.env.DSH_INSTALL_DIR?.trim()
  if (installDir !== undefined && installDir.length > 0) candidates.push(join(installDir, 'package.json'))
  try {
    const required = createRequire(import.meta.url)
    const resolved = required.resolve('@deepseek-ai/dsh-storage-domain/package.json')
    candidates.push(join(dirname(dirname(resolved)), 'dsh', 'package.json'))
    candidates.push(join(dirname(resolved), 'package.json'))
  } catch { /* optional */ }
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { name?: unknown; version?: unknown }
      if (typeof parsed.version === 'string' && parsed.version.length > 0) return parsed.version
    } catch { /* try next */ }
  }
  return undefined
}

/** Where `/diag` writes its machine-readable report. */
export function diagnosticReportPath(): string {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'dsh-feishu-link-diag.json')
}

function clock(at: number | undefined): string {
  if (at === undefined || !Number.isFinite(at)) return '-'
  try { return new Date(at).toLocaleString() } catch { return String(at) }
}

function duration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '-'
  if (ms < 1_000) return `${Math.round(ms)}ms`
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)}s`
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1_000)}s`
}

function clip(text: string | undefined, max: number): string {
  if (text === undefined) return ''
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/** Short Feishu-friendly text summary; the full detail goes to the report file. */
export function formatDiagnosticReport(report: DiagnosticReport): string {
  const lines: string[] = []
  lines.push('🩺 dsh-feishu-link 诊断')
  lines.push(`插件版本：${report.pluginVersion ?? '未知'} · DSH：${report.dshVersion ?? '未知'} · Node ${report.nodeVersion}`)
  lines.push(`连接：${report.connectionState} · 流式卡片：${report.streaming === true ? '开启' : report.streaming === false ? '关闭' : '未知'} · Pin 控制台：${report.pinConsole === false ? '关闭' : '开启'}`)
  lines.push(`发送者授权：${report.senderAllowed ? '通过' : '未通过'}（配对：${report.paired ? '是' : '否'}）`)
  const binding = report.binding
  lines.push(`绑定：${binding?.sessionId ?? '（尚未绑定会话）'}`)
  if (report.session !== undefined) {
    lines.push(`会话：${report.session.title ?? report.session.sessionId} · ${report.session.status ?? '未知'} · 模型 ${report.session.model ?? '未选择'}${report.session.found === false ? ' · 列表未找到' : ''}`)
  }
  lines.push(`队列：待处理 ${report.queue.pending}${report.queue.activeMessageId !== undefined ? ` · 运行中 ${report.queue.activeTaskId ?? report.queue.activeMessageId}` : ''}${report.queue.waitingApproval ? ' · 等待审批' : ''}`)
  if (report.recentTasks.length > 0) {
    lines.push('最近任务：')
    for (const task of report.recentTasks.slice(0, 5)) {
      const span = task.durationMs !== undefined ? ` · ${duration(task.durationMs)}` : ''
      const detail = task.status === 'done' || task.status === 'failed' || task.status === 'cancelled'
        ? (task.status === 'failed' ? clip(task.error, 90) : clip(task.summary, 90))
        : clip(task.prompt, 90)
      lines.push(`- ${task.taskId} ${task.status} · ${clock(task.createdAt)}${span}${detail.length > 0 ? ` · ${detail}` : ''}`)
    }
  } else {
    lines.push('最近任务：无记录（该聊天没有持久化任务）')
  }
  const logs = report.recentLogs.filter(entry => entry.level !== 'info').slice(-6)
  if (logs.length > 0) {
    lines.push('最近告警：')
    for (const entry of logs) lines.push(`- ${clock(entry.at)} [${entry.level}] ${clip(entry.message, 160)}`)
  }
  if (report.reportPath !== undefined) {
    lines.push('', `完整报告已保存：${report.reportPath}`)
    lines.push(`可把这句话发给桌面端 DSH：「读取 ${report.reportPath}，帮我分析 dsh-feishu-link 的问题」`)
  } else {
    lines.push('（未能写入本地报告文件）')
  }
  return lines.join('\n')
}
