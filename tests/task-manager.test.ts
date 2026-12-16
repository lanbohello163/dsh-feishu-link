import { describe, expect, it } from 'vitest'
import { TaskManager } from '../src/tasks/task-manager.js'
import type { TaskRecord } from '../src/types.js'

class MemoryTaskStore {
  records = new Map<string, TaskRecord>()
  get(id: string) { return this.records.get(id) }
  async put(id: string, value: TaskRecord) { this.records.set(id, value) }
  list() { return [...this.records.values()] }
}

describe('TaskManager', () => {
  it('allocates short sequential ids, persists running tasks, and lists newest first', async () => {
    const store = new MemoryTaskStore()
    let now = 1_000
    const manager = new TaskManager({ store, now: () => now })
    const first = await manager.create({ chatId: 'c1', sessionId: 's1', prompt: 'first' })
    now = 2_000
    const second = await manager.create({ chatId: 'c1', sessionId: 's2', prompt: 'second' })

    expect(first.taskId).toBe('T-1000')
    expect(second.taskId).toBe('T-1001')
    expect(first).toMatchObject({ status: 'running', chatId: 'c1', sessionId: 's1', prompt: 'first' })
    expect(manager.listRecent(10).map(task => task.taskId)).toEqual(['T-1001', 'T-1000'])
    expect(manager.listRecent(10, 'other-chat')).toEqual([])
  })

  it('updates a task to a terminal state and resumes task numbering after a restart', async () => {
    const store = new MemoryTaskStore()
    const manager = new TaskManager({ store, now: () => 100 })
    await manager.create({ chatId: 'c1', sessionId: 's1', prompt: 'first' })
    await manager.update('T-1000', {
      status: 'done', finishedAt: 200, summary: 'finished',
    })
    expect(store.get('T-1000')).toMatchObject({ status: 'done', finishedAt: 200, summary: 'finished' })

    const restarted = new TaskManager({ store, now: () => 300 })
    const next = await restarted.create({ chatId: 'c1', sessionId: 's1', prompt: 'after restart' })
    expect(next.taskId).toBe('T-1001')
  })

  it('marks the latest active task as waiting for approval and back to running on decision', async () => {
    const store = new MemoryTaskStore()
    const manager = new TaskManager({ store, now: () => 10 })
    await manager.create({ chatId: 'c1', sessionId: 's1', prompt: 'first' })
    await manager.update('T-1000', { status: 'done', finishedAt: 11 })
    await manager.create({ chatId: 'c1', sessionId: 's1', prompt: 'active' })

    await manager.setWaitingApproval('c1', true)
    expect(store.get('T-1001')?.status).toBe('waiting_approval')
    expect(store.get('T-1000')?.status).toBe('done')
    await manager.setWaitingApproval('c1', false)
    expect(store.get('T-1001')?.status).toBe('running')
  })
})
