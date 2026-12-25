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
  expect(config.questionMode).toBe('race')
  expect(config.approvalTimeoutSec).toBe(120)
    expect(config.pinConsole).toBe(true)
    expect(config.autoSendFiles).toBe(true)
    expect(config.syncMutationTasks).toBe(false)
    expect(config.mutationToolNames).toEqual(['bash', 'pwsh', 'write', 'edit', 'apply_patch'])
    expect(config.feishuTaskListGuid).toBe('')
    expect(config.feishuTaskMaxCompleted).toBe(20)
  })

  it('accepts whitelist and numeric overrides', () => {
    const config = Config({
      appId: 'cli_0123456789abcdef',
      allowUsers: ['ou_owner'],
      streamThrottleMs: 250,
  approvalTimeoutSec: 90,
  approvalMode: 'race',
  questionMode: 'desktop',
  pinConsole: false,
      syncMutationTasks: true,
      mutationToolNames: ['bash', 'custom_write'],
      feishuTaskListGuid: 'list_123',
      feishuTaskMaxCompleted: 8,
    })

    expect(config.appId).toBe('cli_0123456789abcdef')
    expect(config.allowUsers).toEqual(['ou_owner'])
    expect(config.streamThrottleMs).toBe(250)
  expect(config.approvalTimeoutSec).toBe(90)
  expect(config.approvalMode).toBe('race')
  expect(config.questionMode).toBe('desktop')
  expect(config.pinConsole).toBe(false)
    expect(config.syncMutationTasks).toBe(true)
    expect(config.mutationToolNames).toEqual(['bash', 'custom_write'])
    expect(config.feishuTaskListGuid).toBe('list_123')
    expect(config.feishuTaskMaxCompleted).toBe(8)
  })

  it('rejects a non-string whitelist entry', () => {
    expect(() => Config({ allowUsers: [123 as never] })).toThrow()
  })

  it('validates the appId format and numeric bounds', () => {
    expect(() => Config({ appId: 'cli_nothex' })).toThrow()
    expect(() => Config({ appId: 'not-a-cli-id' })).toThrow()
    expect(() => Config({ streamThrottleMs: 99 })).toThrow()
    expect(() => Config({ streamThrottleMs: 5_001 })).toThrow()
    expect(() => Config({ approvalTimeoutSec: 9 })).toThrow()
  expect(() => Config({ approvalTimeoutSec: 3_601 })).toThrow()
  expect(() => Config({ questionMode: 'bogus' as never })).toThrow()
    expect(() => Config({ feishuTaskMaxCompleted: -1 })).toThrow()
    expect(() => Config({ feishuTaskMaxCompleted: 1_001 })).toThrow()
    expect(Config({ appId: 'cli_abcdef0123456789', streamThrottleMs: 100, approvalTimeoutSec: 10, feishuTaskMaxCompleted: 0 }).appId)
      .toBe('cli_abcdef0123456789')
  })
})
