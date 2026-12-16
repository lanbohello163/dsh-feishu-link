import { describe, expect, it } from 'vitest'
import { Config } from '../src/config.js'

describe('plugin Config', () => {
  it('applies M1 defaults', () => {
    const config = Config({})

    expect(config.appId).toBe('')
    expect(config.appSecretEnv).toBe('FEISHU_APP_SECRET')
    expect(config.allowUsers).toEqual([])
    expect(config.allowedWorkspaces).toEqual([])
    expect(config.defaultCwd.length).toBeGreaterThan(0)
    expect(config.streaming).toBe(true)
    expect(config.streamThrottleMs).toBe(400)
    expect(config.approvalMode).toBe('feishu-first')
    expect(config.approvalTimeoutSec).toBe(120)
    expect(config.pinConsole).toBe(true)
    expect(config.syncMutationTasks).toBe(false)
    expect(config.mutationToolNames).toEqual(['bash', 'pwsh', 'write', 'edit', 'apply_patch'])
    expect(config.feishuTaskListGuid).toBe('')
    expect(config.feishuTaskMaxCompleted).toBe(20)
  })

  it('accepts whitelist and numeric overrides', () => {
    const config = Config({
      appId: 'cli_example',
      allowUsers: ['ou_owner'],
      streamThrottleMs: 250,
      approvalTimeoutSec: 90,
      approvalMode: 'race',
      pinConsole: false,
      syncMutationTasks: true,
      mutationToolNames: ['bash', 'custom_write'],
      feishuTaskListGuid: 'list_123',
      feishuTaskMaxCompleted: 8,
    })

    expect(config.appId).toBe('cli_example')
    expect(config.allowUsers).toEqual(['ou_owner'])
    expect(config.streamThrottleMs).toBe(250)
    expect(config.approvalTimeoutSec).toBe(90)
    expect(config.approvalMode).toBe('race')
    expect(config.pinConsole).toBe(false)
    expect(config.syncMutationTasks).toBe(true)
    expect(config.mutationToolNames).toEqual(['bash', 'custom_write'])
    expect(config.feishuTaskListGuid).toBe('list_123')
    expect(config.feishuTaskMaxCompleted).toBe(8)
  })

  it('rejects a non-string whitelist entry', () => {
    expect(() => Config({ allowUsers: [123 as never] })).toThrow()
  })
})
