import { describe, expect, it } from 'vitest'
import { DomainBindingStore, feishuDomainSpec } from '../src/store/domain.js'
import type { BindingRecord } from '../src/types.js'

describe('feishu-bridge storage domain', () => {
  it('declares the expected domain, version and binding schema', () => {
    expect(feishuDomainSpec.name).toBe('feishu_bridge')
    expect(feishuDomainSpec.version).toBe(1)
    expect(Object.keys(feishuDomainSpec.tables)).toContain('bindings')
  })

  it('rejects malformed binding records at the schema boundary', () => {
    const schema = feishuDomainSpec.tables.bindings!.valueSchema
    expect(() => schema.parse({ sessionId: 42, cwd: '/x', updatedAt: 1 })).toThrow()
    expect(schema.parse({ sessionId: 's', cwd: '/x', updatedAt: 1 })).toEqual({ sessionId: 's', cwd: '/x', updatedAt: 1 })
    expect(schema.parse({ workspaceId: 'ws_1', cwd: '/x', updatedAt: 1 })).toEqual({
      workspaceId: 'ws_1', cwd: '/x', updatedAt: 1,
    })
  })

  it('delegates reads and durable writes to the bindings table', async () => {
    const records = new Map<string, BindingRecord>()
    const table = {
      get: (key: string) => records.get(key),
      put: async (key: string, value: BindingRecord) => { records.set(key, value) },
    }
    const store = new DomainBindingStore({
      table: () => table as never,
    } as never)
    const binding = { sessionId: 'session-1', cwd: 'C:\\work', updatedAt: 100 }

    await store.put('chat-1', binding)
    expect(records.get('chat-1')).toEqual(binding)
    expect(store.get('chat-1')).toEqual(binding)
  })
})
