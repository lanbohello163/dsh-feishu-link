import type { LoggerLike, TaskRecord, TaskStatus } from '../types.js'
import type { TaskStore } from '../store/task-store.js'

export interface FeishuTaskCreateInput {
  summary: string
  description: string
  assigneeOpenId?: string
  tasklistGuid?: string
  completedAt?: number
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

export interface FeishuTaskApi {
  createTask(input: FeishuTaskCreateInput): Promise<{ guid: string }>
  updateTask(guid: string, patch: { completedAt?: number; description?: string; summary?: string }): Promise<void>
  deleteTask(guid: string): Promise<void>
  addComment?(guid: string, content: string): Promise<void>
  getTask?(guid: string): Promise<FeishuTaskDetail | undefined>
  listAttachments?(guid: string): Promise<FeishuTaskAttachmentInfo[]>
  downloadAttachment?(url: string): Promise<Buffer>
}

export interface FeishuTaskSyncOptions {
  api: FeishuTaskApi
  store: TaskStore
  enabled: boolean
  mutationToolNames: readonly string[]
  tasklistGuid?: string
  maxCompleted?: number
  now?: () => number
  logger?: LoggerLike
}

const silentLogger: LoggerLike = { info() {}, warn() {}, error() {} }

export interface FeishuTaskStartInput {
  taskId: string
  chatId: string
  sessionId: string
  prompt: string
  tools: readonly { name: string }[]
  assigneeOpenId?: string
}

export interface FeishuTaskLoadResult {
  ok: true
  title: string
  description: string
  completed: boolean
  attachments: Array<{ name: string; buffer: Buffer }>
}

export type FeishuUserTaskLoadResult =
  | FeishuTaskLoadResult
  | { ok: false; reason: 'forbidden' | 'not_found' | 'error'; message: string }

export interface FeishuUserTaskAttachInput {
  taskId: string
  guid: string
  title: string
  sessionId: string
  projectTitle?: string
}

/** Best-effort sync of DSH tasks with Feishu Task v2, in both directions. */
export class FeishuTaskSync {
  private readonly api: FeishuTaskApi
  private readonly store: TaskStore
  private readonly enabled: boolean
  private readonly mutationToolNames: ReadonlySet<string>
  private readonly tasklistGuid: string | undefined
  private readonly maxCompleted: number
  private readonly now: () => number
  private readonly logger: LoggerLike
  /** One in-flight create promise per local task, so concurrent stream updates cannot duplicate tasks. */
  private readonly creatingTasks = new Map<string, Promise<boolean>>()

  constructor(options: FeishuTaskSyncOptions) {
    this.api = options.api
    this.store = options.store
    this.enabled = options.enabled
    this.mutationToolNames = new Set(options.mutationToolNames)
    this.tasklistGuid = options.tasklistGuid !== undefined && options.tasklistGuid.trim().length > 0
      ? options.tasklistGuid.trim()
      : undefined
    this.maxCompleted = Math.max(0, options.maxCompleted ?? 20)
    this.now = options.now ?? Date.now
    this.logger = options.logger ?? silentLogger
  }

  get isEnabled(): boolean {
    return this.enabled
  }

  isMutationTask(tools: readonly { name: string }[]): boolean {
    return tools.some(tool => this.mutationToolNames.has(tool.name))
  }

  /**
   * Called while a prompt streams; creates the Feishu task on the first
   * mutating tool call and immediately writes a "processing" comment.
   */
  async observe(input: FeishuTaskStartInput): Promise<boolean> {
    if (!this.enabled) return false
    const inflight = this.creatingTasks.get(input.taskId)
    if (inflight !== undefined) return await inflight
    const record = this.store.get(input.taskId)
    if (record === undefined) return false
    if (record.feishuTaskGuid !== undefined) return true
    if (!this.isMutationTask(input.tools)) return false
    const creation = this.createTask(input, record)
    this.creatingTasks.set(input.taskId, creation)
    try {
      return await creation
    } finally {
      if (this.creatingTasks.get(input.taskId) === creation) this.creatingTasks.delete(input.taskId)
    }
  }

  private async createTask(input: FeishuTaskStartInput, record: TaskRecord): Promise<boolean> {
    try {
      const created = await this.api.createTask({
        summary: `DSH · ${truncate(input.prompt.replace(/\s+/g, ' ').trim() || '修改类任务', 80)}`,
        description: [
          '由 dsh-feishu-link 自动同步的 DSH 任务。',
          `任务：${input.taskId}`,
          `会话：${input.sessionId}`,
          `请求：${truncate(input.prompt, 1_000)}`,
        ].join('\n'),
        ...(input.assigneeOpenId === undefined ? {} : { assigneeOpenId: input.assigneeOpenId }),
        ...(this.tasklistGuid === undefined ? {} : { tasklistGuid: this.tasklistGuid }),
      })
      if (typeof created.guid !== 'string' || created.guid.length === 0) return false
      await this.store.put(input.taskId, {
        ...record, feishuTaskGuid: created.guid, mutated: true, origin: 'plugin',
      })
      await this.comment(created.guid, [
        '🤖 DSH 正在处理',
        `任务：${input.taskId}`,
        `会话：${input.sessionId}`,
      ].join('\n'))
      return true
    } catch (error) {
      this.logger.warn(`feishu-bridge: Feishu task create failed: ${errorMessage(error)}`)
      return false
    }
  }

  /** Called when the tracked task reaches a terminal state. */
  async finalize(taskId: string, status: TaskStatus, summary?: string, error?: string): Promise<void> {
    if (!this.enabled) return
    const record = this.store.get(taskId)
    if (record === undefined || record.feishuTaskGuid === undefined) return
    // Prefer the recorded finish time so a later reconciliation does not
    // inflate durations or overwrite completed_at with a much later timestamp.
    const finishedAt = record.finishedAt ?? this.now()
    const completedAt = status === 'done' ? finishedAt : undefined
    const elapsed = Math.max(0, finishedAt - (record.startedAt ?? record.createdAt)) / 1_000
    const lines = [
      `状态：${STATUS_TEXT[status]}`,
      summary === undefined ? undefined : `摘要：${truncate(summary, 1_000)}`,
      error === undefined ? undefined : `错误：${truncate(error, 1_000)}`,
    ].filter((line): line is string => line !== undefined)
    let updated = true
    let permanent = false
    try {
      await this.api.updateTask(record.feishuTaskGuid, {
        ...(completedAt === undefined ? {} : { completedAt }),
        description: [
          '由 dsh-feishu-link 自动同步的 DSH 任务。',
          `任务：${taskId}`,
          `会话：${record.sessionId}`,
          `请求：${truncate(record.prompt, 1_000)}`,
          ...lines,
        ].join('\n'),
      })
    } catch (error) {
      updated = false
      permanent = isPermanentTaskSyncError(error)
      this.logger.warn(`feishu-bridge: Feishu task update failed: ${errorMessage(error)}`)
    }
    if (permanent) {
      await this.giveUp(taskId, record)
      return
    }
    const commentLines = status === 'done'
      ? [
          `✅ 已完成 · 耗时 ${elapsed.toFixed(1)}s`,
          summary === undefined ? undefined : `摘要：${truncate(summary, 1_500)}`,
        ]
      : [
          `${status === 'cancelled' ? '⏹ 已中断' : '❌ 处理失败'} · 耗时 ${elapsed.toFixed(1)}s`,
          `原因：${truncate(error ?? summary ?? STATUS_TEXT[status], 1_000)}`,
        ]
    const commented = await this.comment(
      record.feishuTaskGuid,
      commentLines.filter((line): line is string => line !== undefined).join('\n'),
    )
    if (commented === 'permanent') {
      await this.giveUp(taskId, record)
      return
    }
    if (updated && commented === 'ok') {
      const latest = this.store.get(taskId) ?? record
      await this.store.put(taskId, { ...latest, feishuTaskClosedAt: this.now() })
    }
    if (completedAt !== undefined) await this.pruneCompleted()
  }

  /**
   * Startup reconciliation: retry terminal tasks whose Feishu completion
   * update/comment failed or was interrupted (e.g. by a plugin reload).
   */
  async reconcile(): Promise<void> {
    if (!this.enabled) return
    const terminal = new Set<TaskStatus>(['done', 'failed', 'cancelled'])
    for (const record of this.store.list()) {
      if (record.feishuTaskGuid === undefined || record.feishuTaskClosedAt !== undefined) continue
      if (!terminal.has(record.status)) continue
      await this.finalize(record.taskId, record.status, record.summary, record.error)
    }
  }

  /**
   * Fetch a user-sent task's details and attachments with the bot identity.
   * Never throws: callers turn failures into a friendly reply.
   */
  async loadUserTask(taskGuid: string): Promise<FeishuUserTaskLoadResult> {
    if (!this.enabled) {
      return { ok: false, reason: 'error', message: '飞书任务同步未启用（syncMutationTasks=false）' }
    }
    if (typeof this.api.getTask !== 'function') {
      return { ok: false, reason: 'error', message: '当前传输层不支持获取飞书任务' }
    }
    let detail: FeishuTaskDetail | undefined
    try {
      detail = await this.api.getTask(taskGuid)
    } catch (error) {
      if (errorCode(error) === 403) {
        return {
          ok: false,
          reason: 'forbidden',
          message: '机器人无权读取该任务。请将机器人添加为该任务的负责人或关注人后重试。',
        }
      }
      return { ok: false, reason: 'error', message: `读取飞书任务失败：${errorMessage(error)}` }
    }
    if (detail === undefined) return { ok: false, reason: 'not_found', message: '未找到该飞书任务，可能已被删除。' }
    const attachments: Array<{ name: string; buffer: Buffer }> = []
    if (typeof this.api.listAttachments === 'function' && typeof this.api.downloadAttachment === 'function') {
      try {
        const list = await this.api.listAttachments(taskGuid)
        for (let index = 0; index < list.length; index++) {
          const attachment = list[index]!
          if (attachment.url === undefined) continue
          try {
            const buffer = await this.api.downloadAttachment(attachment.url)
            attachments.push({ name: attachment.name || `attachment-${index + 1}`, buffer })
          } catch (error) {
            this.logger.warn(`feishu-bridge: Feishu task attachment download failed (${attachment.name}): ${errorMessage(error)}`)
          }
        }
      } catch (error) {
        if (errorCode(error) === 403) {
          return {
            ok: false,
            reason: 'forbidden',
            message: '机器人无权读取该任务。请将机器人添加为该任务的负责人或关注人后重试。',
          }
        }
        this.logger.warn(`feishu-bridge: Feishu task attachment list failed: ${errorMessage(error)}`)
      }
    }
    return {
      ok: true,
      title: detail.summary?.trim() || '飞书任务',
      description: detail.description?.trim() ?? '',
      completed: detail.completedAt !== undefined && detail.completedAt !== '0' && detail.completedAt !== '',
      attachments,
    }
  }

  /** Link the local task to a user-origin Feishu task and write the start comment. */
  async attachUserTask(input: FeishuUserTaskAttachInput): Promise<void> {
    if (!this.enabled) return
    const record = this.store.get(input.taskId)
    if (record === undefined) return
    await this.store.put(input.taskId, {
      ...record,
      feishuTaskGuid: input.guid,
      origin: 'user',
    })
    await this.comment(input.guid, [
      '🤖 DSH 已开始处理',
      `任务：${input.title}`,
      ...(input.projectTitle === undefined || input.projectTitle.length === 0 ? [] : [`项目：${input.projectTitle}`]),
      `会话：${input.sessionId}`,
      `本地任务：${input.taskId}`,
    ].join('\n'))
  }

  /** Keep at most maxCompleted completed synced tasks; delete older ones from Feishu. */
  async pruneCompleted(): Promise<void> {
    if (!this.enabled) return
    const completed = this.store.list()
      .filter(task => task.feishuTaskGuid !== undefined && task.status === 'done')
      .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt))
    for (const task of completed.slice(this.maxCompleted)) {
      if (task.feishuTaskGuid === undefined) continue
      try {
        await this.api.deleteTask(task.feishuTaskGuid)
        const { feishuTaskGuid: _removed, ...rest } = task
        await this.store.put(task.taskId, rest)
      } catch (error) {
        // A user-origin task may not be deletable by the bot (403). Log and keep
        // it rather than touching unrelated tasks or retrying blindly in a loop.
        this.logger.warn(`feishu-bridge: Feishu task cleanup failed (${task.feishuTaskGuid}): ${errorMessage(error)}`)
      }
    }
  }

  private async giveUp(taskId: string, record: TaskRecord): Promise<void> {
    const latest = this.store.get(taskId) ?? record
    await this.store.put(taskId, { ...latest, feishuTaskClosedAt: this.now() })
    this.logger.info(`feishu-bridge: Feishu task ${taskId} is no longer accessible; stopping completion retries`)
  }

  private async comment(guid: string, content: string): Promise<'ok' | 'permanent' | 'failed'> {
    if (this.api.addComment === undefined) return 'ok'
    try {
      await this.api.addComment(guid, content)
      return 'ok'
    } catch (error) {
      this.logger.warn(`feishu-bridge: Feishu task comment failed: ${errorMessage(error)}`)
      return isPermanentTaskSyncError(error) ? 'permanent' : 'failed'
    }
  }
}

const STATUS_TEXT: Record<TaskStatus, string> = {
  queued: '排队中',
  running: '运行中',
  waiting_approval: '等待审批',
  done: '已完成',
  failed: '失败',
  cancelled: '已中断',
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorCode(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'number') return code
  }
  const match = /\(code (\d+)\)/.exec(errorMessage(error))
  return match === null ? undefined : Number(match[1])
}

/** HTTP-like failure statuses from SDK/axios errors (`status code 404`, response.status, etc.). */
function taskSyncHttpStatus(error: unknown): number | undefined {
  if (typeof error === 'object' && error !== null) {
    const record = error as { response?: { status?: unknown }; status?: unknown }
    const responseStatus = record.response?.status
    if (typeof responseStatus === 'number') return responseStatus
    if (typeof responseStatus === 'string' && /^\d{3}$/.test(responseStatus)) return Number(responseStatus)
    if (typeof record.status === 'number') return record.status
  }
  const match = /(?:status code|HTTP)\s+(\d{3})/i.exec(errorMessage(error)) ?? /\(code (\d+)\)/.exec(errorMessage(error))
  return match === null ? errorCode(error) : Number(match[1])
}

/**
 * A deleted/inaccessible Feishu task should not be retried on every plugin
 * start forever. 400/403/404/410/422 mean the remote object or request is
 * permanently unusable; 5xx and network failures stay retryable.
 */
function isPermanentTaskSyncError(error: unknown): boolean {
  const status = taskSyncHttpStatus(error)
  return status === 400 || status === 403 || status === 404 || status === 410 || status === 422
}

export type { TaskRecord }
