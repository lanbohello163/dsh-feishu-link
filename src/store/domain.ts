import { defineDomain, domainTable, type Domain } from '@deepseek-ai/dsh-storage-domain'
import { z as zod } from 'zod'
import type { BindingRecord, TaskRecord } from '../types.js'
import type { BindingStore } from './binding-store.js'
import type { TaskStore } from './task-store.js'
import type { PairingStore, PairedUser } from '../gateway/pairing.js'

const bindingRecordSchema: zod.ZodType<BindingRecord> = zod.object({
  sessionId: zod.string().optional(),
  cwd: zod.string(),
  workspaceId: zod.string().optional(),
  consoleMessageId: zod.string().optional(),
  updatedAt: zod.number(),
})

const taskRecordSchema: zod.ZodType<TaskRecord> = zod.object({
  taskId: zod.string(),
  chatId: zod.string(),
  sessionId: zod.string(),
  prompt: zod.string(),
  status: zod.enum(['queued', 'running', 'waiting_approval', 'done', 'failed', 'cancelled']),
  createdAt: zod.number(),
  startedAt: zod.number().optional(),
  finishedAt: zod.number().optional(),
  messageId: zod.string().optional(),
  summary: zod.string().optional(),
  error: zod.string().optional(),
  mutated: zod.boolean().optional(),
  feishuTaskGuid: zod.string().optional(),
  feishuTaskClosedAt: zod.number().optional(),
  origin: zod.enum(['plugin', 'user']).optional(),
})

const pairedUserSchema: zod.ZodType<PairedUser> = zod.object({
  openId: zod.string(),
  chatId: zod.string(),
  pairedAt: zod.number(),
  name: zod.string().optional(),
})

const deliverySchema = zod.object({
  key: zod.string(),
  deliveredAt: zod.number(),
})

export const feishuDomainSpec = defineDomain({
  // DSH 0.3.0-rc.2 accepts only lower_snake identifiers for Storage Domain names.
  name: 'feishu_bridge',
  version: 1,
  tables: {
    bindings: domainTable(bindingRecordSchema),
    tasks: domainTable(taskRecordSchema),
    paired_users: domainTable(pairedUserSchema),
    deliveries: domainTable(deliverySchema),
  },
})

type BindingDomain = Pick<Domain<typeof feishuDomainSpec>, 'table'>

/** Storage Domain adapter used by the plugin; tests can supply a structural table. */
export class DomainBindingStore implements BindingStore {
  constructor(private readonly domain: BindingDomain) {}

  get(chatId: string): BindingRecord | undefined {
    return this.domain.table('bindings').get(chatId)
  }

  async put(chatId: string, binding: BindingRecord): Promise<void> {
    const table = this.domain.table('bindings')
    const previous = binding.consoleMessageId === undefined ? table.get(chatId) : undefined
    await table.put(chatId, previous?.consoleMessageId === undefined
      ? binding
      : { ...binding, consoleMessageId: previous.consoleMessageId })
  }

  entries(): IterableIterator<[string, BindingRecord]> {
    return this.domain.table('bindings').entries()
  }
}

/** Storage Domain adapter for proactive notification dedupe keys. */
export class DomainDeliveryStore {
  constructor(private readonly domain: BindingDomain) {}

  has(key: string): boolean {
    return this.domain.table('deliveries').get(key) !== undefined
  }

  async mark(key: string): Promise<void> {
    await this.domain.table('deliveries').put(key, { key, deliveredAt: Date.now() })
  }
}

/** Storage Domain adapter for users that completed /pair binding. */
export class DomainPairingStore implements PairingStore {
  constructor(private readonly domain: BindingDomain) {}

  get(openId: string): PairedUser | undefined {
    return this.domain.table('paired_users').get(openId)
  }

  list(): PairedUser[] {
    return [...this.domain.table('paired_users').entries()].map(([, user]) => user)
  }

  async put(user: PairedUser): Promise<void> {
    await this.domain.table('paired_users').put(user.openId, user)
  }

  async remove(openId: string): Promise<void> {
    await this.domain.table('paired_users').delete(openId)
  }
}

/** Storage Domain adapter for persisted task history. */
export class DomainTaskStore implements TaskStore {
  constructor(private readonly domain: BindingDomain) {}

  get(taskId: string): TaskRecord | undefined {
    return this.domain.table('tasks').get(taskId)
  }

  async put(taskId: string, task: TaskRecord): Promise<void> {
    await this.domain.table('tasks').put(taskId, task)
  }

  list(): TaskRecord[] {
    return [...this.domain.table('tasks').entries()].map(([, task]) => task)
  }
}
