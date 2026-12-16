import type { TaskRecord } from '../types.js'
import type { TaskStore } from '../store/task-store.js'

export interface TaskManagerOptions {
  store: TaskStore
  now?: () => number
  firstNumber?: number
}

export interface CreateTaskInput {
  chatId: string
  sessionId: string
  prompt: string
  messageId?: string
}

/**
 * Assigns short persistent ids (T-1000, T-1001, ...) and records task status.
 * Numbering resumes from the highest existing persisted id after a restart.
 */
export class TaskManager {
  private readonly store: TaskStore
  private readonly now: () => number
  private readonly firstNumber: number
  private nextNumber: number | undefined
  private initializing: Promise<void> | undefined

  constructor(options: TaskManagerOptions) {
    this.store = options.store
    this.now = options.now ?? Date.now
    this.firstNumber = options.firstNumber ?? 1_000
  }

  private async init(): Promise<void> {
    if (this.nextNumber !== undefined) return
    if (this.initializing === undefined) {
      this.initializing = Promise.resolve().then(() => {
        let max = this.firstNumber - 1
        for (const task of this.store.list()) {
          const match = /^T-(\d+)$/.exec(task.taskId)
          if (match !== null) max = Math.max(max, Number(match[1]))
        }
        this.nextNumber = Math.max(this.firstNumber, max + 1)
      })
    }
    await this.initializing
  }

  async create(input: CreateTaskInput): Promise<TaskRecord> {
    await this.init()
    const now = this.now()
    const task: TaskRecord = {
      taskId: `T-${this.nextNumber!++}`,
      chatId: input.chatId,
      sessionId: input.sessionId,
      prompt: input.prompt,
      status: 'running',
      createdAt: now,
      startedAt: now,
      ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
    }
    await this.store.put(task.taskId, task)
    return task
  }

  get(taskId: string): TaskRecord | undefined {
    return this.store.get(taskId)
  }

  listRecent(limit = 10, chatId?: string): TaskRecord[] {
    return this.store.list()
      .filter(task => chatId === undefined || task.chatId === chatId)
      .sort((a, b) => (b.createdAt - a.createdAt)
        || b.taskId.localeCompare(a.taskId, 'en', { numeric: true }))
      .slice(0, Math.max(0, limit))
  }

  async update(taskId: string, patch: Partial<Omit<TaskRecord, 'taskId' | 'chatId' | 'createdAt'>>): Promise<TaskRecord | undefined> {
    const current = this.store.get(taskId)
    if (current === undefined) return undefined
    const next: TaskRecord = { ...current, ...patch }
    await this.store.put(taskId, next)
    return next
  }

  /**
   * Reflect a pending approval on the newest active task for this chat.
   */
  async setWaitingApproval(chatId: string, waiting: boolean): Promise<void> {
    const candidates = this.listRecent(100, chatId)
    const active = candidates.find(task => waiting
      ? task.status === 'running' || task.status === 'waiting_approval'
      : task.status === 'waiting_approval')
    if (active === undefined) return
    await this.update(active.taskId, { status: waiting ? 'waiting_approval' : 'running' })
  }
}
