import { describe, expect, it } from 'vitest'
import { FeishuTaskSync, type FeishuTaskApi } from '../src/tasks/feishu-task-sync.js'
import type { TaskStore } from '../src/store/task-store.js'
import type { TaskRecord } from '../src/types.js'

class MemoryTaskStore implements TaskStore {
  readonly tasks = new Map<string, TaskRecord>()
  get(taskId: string) { return this.tasks.get(taskId) }
  async put(taskId: string, task: TaskRecord) { this.tasks.set(taskId, task) }
  list() { return [...this.tasks.values()] }
}

function record(taskId: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    taskId, chatId: 'oc_chat', sessionId: 's1', prompt: '改一下页面', status: 'running', createdAt: 1_000,
    ...overrides,
  }
}

function setup(enabled = true, maxCompleted = 20) {
  const store = new MemoryTaskStore()
  const created: Array<unknown> = []
  const updated: Array<{ guid: string; patch: Record<string, unknown> }> = []
  const deleted: string[] = []
  const api: FeishuTaskApi = {
    async createTask(input) { created.push(input); return { guid: `guid_${created.length}` } },
    async updateTask(guid, patch) { updated.push({ guid, patch }) },
    async deleteTask(guid) { deleted.push(guid) },
  }
  const sync = new FeishuTaskSync({
    api, store, enabled, maxCompleted,
    mutationToolNames: ['bash', 'write', 'edit', 'apply_patch', 'pwsh'],
    tasklistGuid: 'list_1',
    now: () => 9_999,
    logger: { info() {}, warn() {}, error() {} },
  })
  return { store, created, updated, deleted, sync }
}

describe('FeishuTaskSync', () => {
  it('does nothing when disabled or when every tool is read-only', async () => {
    const disabled = setup(false)
    await disabled.store.put('T-1', record('T-1'))
    expect(await disabled.sync.observe({ taskId: 'T-1', chatId: 'oc_chat', sessionId: 's1', prompt: 'p', tools: [{ name: 'bash' }], assigneeOpenId: 'ou_a' })).toBe(false)
    expect(disabled.created).toHaveLength(0)

    const enabled = setup(true)
    await enabled.store.put('T-1', record('T-1'))
    expect(await enabled.sync.observe({ taskId: 'T-1', chatId: 'oc_chat', sessionId: 's1', prompt: 'p', tools: [{ name: 'read' }, { name: 'grep' }], assigneeOpenId: 'ou_a' })).toBe(false)
    expect(enabled.created).toHaveLength(0)
  })

  it('creates one Feishu task with the bound user as assignee when a mutating tool appears', async () => {
    const { store, created, sync } = setup()
    await store.put('T-1', record('T-1'))
    const input = { taskId: 'T-1', chatId: 'oc_chat', sessionId: 's1', prompt: '修复登录并运行测试', assigneeOpenId: 'ou_a' }
    expect(await sync.observe({ ...input, tools: [{ name: 'read' }, { name: 'edit' }] })).toBe(true)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      assigneeOpenId: 'ou_a', tasklistGuid: 'list_1', summary: 'DSH · 修复登录并运行测试',
    })
    expect(await sync.observe({ ...input, tools: [{ name: 'bash' }] })).toBe(true)
    expect(created).toHaveLength(1)
    expect(store.get('T-1')).toMatchObject({ feishuTaskGuid: 'guid_1', mutated: true })
  })

  it('finalizes the Feishu task as completed and keeps at most the newest completed tasks', async () => {
    const { store, created, updated, deleted, sync } = setup(true, 2)
    for (const [id, finishedAt] of [['T-1', 1_000], ['T-2', 2_000], ['T-3', 3_000]] as const) {
      await store.put(id, record(id, { status: 'done', finishedAt, feishuTaskGuid: `g-${id}` }))
    }
    await store.put('T-4', record('T-4'))
    expect(await sync.observe({ taskId: 'T-4', chatId: 'oc_chat', sessionId: 's1', prompt: 'run', tools: [{ name: 'bash' }] })).toBe(true)
    await store.put('T-4', { ...store.get('T-4')!, status: 'done', finishedAt: 4_000 })

    await sync.finalize('T-4', 'done', '完成了修改')
    expect(updated[0]).toMatchObject({ guid: 'guid_1', patch: { completedAt: 4_000 } })
    expect(updated[0]!.patch.description).toContain('已完成')
    expect(updated[0]!.patch.description).toContain('完成了修改')
    expect(deleted).toEqual(['g-T-2', 'g-T-1'])
    expect(store.get('T-1')?.feishuTaskGuid).toBeUndefined()
    expect(store.get('T-2')?.feishuTaskGuid).toBeUndefined()
    expect(store.get('T-3')?.feishuTaskGuid).toBe('g-T-3')
    expect(created).toHaveLength(1)
  })

  it('does not mark failed or cancelled tasks as completed', async () => {
    const { store, updated, sync } = setup()
    await store.put('T-1', record('T-1', { feishuTaskGuid: 'g-1' }))
    await sync.finalize('T-1', 'failed', undefined, 'tool failed')
    expect(updated[0]!.patch.completedAt).toBeUndefined()
    expect(updated[0]!.patch.description).toContain('失败')
    expect(updated[0]!.patch.description).toContain('tool failed')
  })

  it('swallows Feishu API errors and leaves the local task usable', async () => {
    const store = new MemoryTaskStore()
    await store.put('T-1', record('T-1'))
    const sync = new FeishuTaskSync({
      store, enabled: true, mutationToolNames: ['bash'], maxCompleted: 20,
      api: {
        createTask: async () => { throw new Error('network down') },
        updateTask: async () => {},
        deleteTask: async () => {},
      },
    })
    await expect(sync.observe({ taskId: 'T-1', chatId: 'oc_chat', sessionId: 's1', prompt: 'p', tools: [{ name: 'bash' }] })).resolves.toBe(false)
    expect(store.get('T-1')?.feishuTaskGuid).toBeUndefined()
  })

  it('tags plugin-origin tasks and writes progress + completion comments', async () => {
    const store = new MemoryTaskStore()
    await store.put('T-1', record('T-1', { startedAt: 500, createdAt: 500 }))
    const comments: Array<{ guid: string; content: string }> = []
    const updates: Array<Record<string, unknown>> = []
    const sync = new FeishuTaskSync({
      store, enabled: true, mutationToolNames: ['bash'], now: () => 2_500,
      api: {
        createTask: async () => ({ guid: 'g-1' }),
        updateTask: async (_guid, patch) => { updates.push(patch) },
        deleteTask: async () => {},
        addComment: async (guid, content) => { comments.push({ guid, content }) },
      },
    })
    await sync.observe({ taskId: 'T-1', chatId: 'oc', sessionId: 's1', prompt: '改代码', tools: [{ name: 'bash' }] })
    expect(store.get('T-1')).toMatchObject({ feishuTaskGuid: 'g-1', origin: 'plugin', mutated: true })
    expect(comments[0]).toMatchObject({ guid: 'g-1' })
    expect(comments[0]!.content).toContain('DSH 正在处理')

    await sync.finalize('T-1', 'done', '已修复登录')
    expect(updates[0]).toMatchObject({ completedAt: 2_500 })
    expect(comments[1]!.content).toContain('已完成')
    expect(comments[1]!.content).toContain('耗时 2.0s')
    expect(comments[1]!.content).toContain('已修复登录')
  })

  it('writes a failure reason comment without marking the task completed', async () => {
    const store = new MemoryTaskStore()
    await store.put('T-1', record('T-1', { feishuTaskGuid: 'g-1', origin: 'plugin', startedAt: 1_000 }))
    const comments: string[] = []
    const updates: Array<Record<string, unknown>> = []
    const sync = new FeishuTaskSync({
      store, enabled: true, mutationToolNames: ['bash'], now: () => 2_000,
      api: {
        createTask: async () => ({ guid: 'x' }), updateTask: async (_g, p) => { updates.push(p) },
        deleteTask: async () => {}, addComment: async (_g, c) => { comments.push(c) },
      },
    })
    await sync.finalize('T-1', 'failed', undefined, '工具失败')
    expect(updates[0]!.completedAt).toBeUndefined()
    expect(comments[0]).toContain('处理失败')
    expect(comments[0]).toContain('工具失败')
  })

  it('loads a user task with its attachments and reports forbidden access', async () => {
    const store = new MemoryTaskStore()
    const downloads: string[] = []
    const api = {
      createTask: async () => ({ guid: 'x' }),
      updateTask: async () => {},
      deleteTask: async () => {},
      getTask: async () => ({ guid: 'task_a', summary: '修登录', description: '详情' }),
      listAttachments: async () => [{ guid: 'a1', name: 'log.txt', url: 'https://example.test/a' }],
      downloadAttachment: async (url: string) => { downloads.push(url); return Buffer.from('hello') },
    }
    const sync = new FeishuTaskSync({ store, api, enabled: true, mutationToolNames: ['bash'] })
    const loaded = await sync.loadUserTask('task_a')
    expect(loaded).toEqual({
      ok: true, title: '修登录', description: '详情', completed: false,
      attachments: [{ name: 'log.txt', buffer: Buffer.from('hello') }],
    })
    expect(downloads).toEqual(['https://example.test/a'])

    const forbidden = new FeishuTaskSync({
      store, enabled: true, mutationToolNames: ['bash'],
      api: { ...api, getTask: async () => { throw Object.assign(new Error('Feishu task get failed (code 403)'), { code: 403 }) } },
    })
    const denied = await forbidden.loadUserTask('task_a')
    expect(denied).toMatchObject({ ok: false, reason: 'forbidden' })
    if (!denied.ok) expect(denied.message).toContain('负责人或关注人')

    const notFound = new FeishuTaskSync({
      store, enabled: true, mutationToolNames: ['bash'],
      api: { ...api, getTask: async () => undefined },
    })
    await expect(notFound.loadUserTask('nope')).resolves.toMatchObject({ ok: false, reason: 'not_found' })
  })

  it('attaches a user-origin task to the local record and writes its start comment', async () => {
    const store = new MemoryTaskStore()
    await store.put('T-1', record('T-1'))
    const comments: string[] = []
    const sync = new FeishuTaskSync({
      store, enabled: true, mutationToolNames: ['bash'],
      api: {
        createTask: async () => ({ guid: 'x' }), updateTask: async () => {}, deleteTask: async () => {},
        addComment: async (_g, c) => { comments.push(c) },
      },
    })
    await sync.attachUserTask({ taskId: 'T-1', guid: 'task_a', title: '修登录', sessionId: 's1', projectTitle: 'bridge' })
    expect(store.get('T-1')).toMatchObject({ feishuTaskGuid: 'task_a', origin: 'user' })
    expect(comments[0]).toContain('DSH 已开始处理')
    expect(comments[0]).toContain('项目：bridge')
    expect(comments[0]).toContain('会话：s1')
  })

  it('deduplicates concurrent observe calls for the same task into one Feishu task create', async () => {
    const store = new MemoryTaskStore()
    await store.put('T-1', record('T-1'))
    let creates = 0
    const sync = new FeishuTaskSync({
      store, enabled: true, mutationToolNames: ['bash'],
      api: {
        createTask: async () => {
          creates++
          await new Promise(resolve => setTimeout(resolve, 10))
          return { guid: 'g-1' }
        },
        updateTask: async () => {},
        deleteTask: async () => {},
        addComment: async () => {},
      },
    })
    const input = { taskId: 'T-1', chatId: 'oc', sessionId: 's1', prompt: '改代码', tools: [{ name: 'bash' }] }
    const results = await Promise.all([sync.observe(input), sync.observe(input), sync.observe(input)])
    expect(results).toEqual([true, true, true])
    expect(creates).toBe(1)
    expect(store.get('T-1')?.feishuTaskGuid).toBe('g-1')
  })

  it('reconciles terminal tasks without a completion marker and sets the marker', async () => {
    const store = new MemoryTaskStore()
    await store.put('T-1', record('T-1', { status: 'done', finishedAt: 2_000, feishuTaskGuid: 'g-1' }))
    await store.put('T-2', record('T-2', { status: 'running', feishuTaskGuid: 'g-2' }))
    await store.put('T-3', record('T-3', { status: 'done', feishuTaskGuid: 'g-3', feishuTaskClosedAt: 1_234 }))
    const completions: Array<{ guid: string; patch: Record<string, unknown> }> = []
    const comments: string[] = []
    const sync = new FeishuTaskSync({
      store, enabled: true, mutationToolNames: ['bash'], now: () => 5_000,
      api: {
        createTask: async () => ({ guid: 'x' }),
        updateTask: async (guid, patch) => { completions.push({ guid, patch }) },
        deleteTask: async () => {},
        addComment: async (_guid, content) => { comments.push(content) },
      },
    })
    await sync.reconcile()
    expect(completions.map(item => item.guid)).toEqual(['g-1'])
    expect(completions[0]!.patch).toMatchObject({ completedAt: 2_000 })
    expect(comments[0]).toContain('已完成')
    expect(store.get('T-1')?.feishuTaskClosedAt).toBe(5_000)
    expect(store.get('T-2')?.feishuTaskClosedAt).toBeUndefined()
    expect(store.get('T-3')?.feishuTaskClosedAt).toBe(1_234)
  })

  it('stops retrying a terminal task that Feishu reports as permanently gone, but retries transient failures', async () => {
    const store = new MemoryTaskStore()
    await store.put('T-gone', record('T-gone', { status: 'done', finishedAt: 2_000, feishuTaskGuid: 'g-gone' }))
    await store.put('T-flaky', record('T-flaky', { status: 'done', finishedAt: 2_000, feishuTaskGuid: 'g-flaky' }))
    const updates: string[] = []
    const sync = new FeishuTaskSync({
      store, enabled: true, mutationToolNames: ['bash'], now: () => 7_000,
      api: {
        createTask: async () => ({ guid: 'x' }),
        updateTask: async (guid) => {
          updates.push(guid)
          if (guid === 'g-gone') throw new Error('Request failed with status code 404')
          throw new Error('Request failed with status code 500')
        },
        deleteTask: async () => {},
        addComment: async () => {},
      },
    })

    await sync.reconcile()
    expect(updates.sort()).toEqual(['g-flaky', 'g-gone'])
    expect(store.get('T-gone')?.feishuTaskClosedAt).toBe(7_000)
    expect(store.get('T-flaky')?.feishuTaskClosedAt).toBeUndefined()

    await sync.reconcile()
    expect(updates).toEqual(['g-flaky', 'g-gone', 'g-flaky'])
    expect(store.get('T-flaky')?.feishuTaskClosedAt).toBeUndefined()
  })

  it('stops retrying when the completion comment is permanently rejected after a successful update', async () => {
    const store = new MemoryTaskStore()
    await store.put('T-1', record('T-1', { status: 'done', finishedAt: 2_000, feishuTaskGuid: 'g-1' }))
    let comments = 0
    const sync = new FeishuTaskSync({
      store, enabled: true, mutationToolNames: ['bash'], now: () => 8_000,
      api: {
        createTask: async () => ({ guid: 'x' }),
        updateTask: async () => {},
        deleteTask: async () => {},
        addComment: async () => { comments++; throw new Error('Request failed with status code 404') },
      },
    })
    await sync.reconcile()
    expect(comments).toBe(1)
    expect(store.get('T-1')?.feishuTaskClosedAt).toBe(8_000)
    await sync.reconcile()
    expect(comments).toBe(1)
  })
})
