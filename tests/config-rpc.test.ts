import { describe, expect, it } from 'vitest'
import { CONFIG_RPC_CHANNEL, registerConfigRpc, validateConfigPatch, type ConfigRpcSnapshot } from '../src/config-rpc.js'

describe('validateConfigPatch', () => {
  it('accepts valid editable fields, trims values and ignores unknown keys', () => {
    expect(validateConfigPatch({
      appId: ' cli_test ',
      appSecretEnv: ' FEISHU_APP_SECRET ',
      appSecret: ' top-secret ',
      defaultCwd: ' D:/work ',
      allowedWorkspaces: [' D:/a ', '', 'D:/b'],
      streaming: false,
      approvalMode: 'race',
      approvalTimeoutSec: 45,
      unknown: 'ignored',
    })).toEqual({
      appId: 'cli_test',
      appSecretEnv: 'FEISHU_APP_SECRET',
      appSecret: 'top-secret',
      defaultCwd: 'D:/work',
      allowedWorkspaces: ['D:/a', 'D:/b'],
      streaming: false,
      approvalMode: 'race',
      approvalTimeoutSec: 45,
    })
  })

  it.each([
    { approvalMode: 'desktop' },
    { defaultCwd: '   ' },
    { allowedWorkspaces: 'D:/a' },
    { allowedWorkspaces: [1] },
    { appSecretEnv: 'not a ref' },
    { approvalTimeoutSec: 0 },
    { streaming: 'yes' },
  ])('rejects invalid patch %j', (patch) => {
    expect(() => validateConfigPatch(patch)).toThrow()
  })

  it('keeps an empty appSecretEnv so the host can fall back to the default reference', () => {
    expect(validateConfigPatch({ appSecretEnv: '' })).toEqual({ appSecretEnv: '' })
  })
})

describe('registerConfigRpc', () => {
  function setup() {
    let handler: ((method: string, payload: unknown, signal?: AbortSignal, peer?: any) => any) | undefined
    const scope: any = {
      connection: { rpc: { handle: (channel: string, h: typeof handler) => { expect(channel).toBe(CONFIG_RPC_CHANNEL); handler = h; return async () => {} } } },
      effect: (fn: () => unknown) => { fn() },
    }
    const injected: string[][] = []
    const ctx: any = {
      inject(names: string[], callback: (scope: any) => unknown) { injected.push(names); callback(scope) },
      logger: { warn() {} },
    }
    const snapshot: ConfigRpcSnapshot = {
      appId: 'cli_test', appSecretEnv: 'FEISHU_APP_SECRET', secretConfigured: false,
      credentialsAvailable: true, defaultCwd: 'D:/work', allowedWorkspaces: [], streaming: true,
      approvalMode: 'feishu-first', approvalTimeoutSec: 120, connectionState: 'stopped',
      configAvailable: true, pairedUsers: [],
      pinConsole: true, syncMutationTasks: false,
      mutationToolNames: ['bash', 'pwsh', 'write', 'edit', 'apply_patch'],
      feishuTaskListGuid: '', feishuTaskMaxCompleted: 20,
    }
    const calls: string[] = []
    registerConfigRpc(ctx, {
      snapshot: () => { calls.push('snapshot'); return snapshot },
      save: async () => { calls.push('save') },
      generatePairingCode: () => ({ code: '123456', expiresAt: 2, remainingMs: 1 }),
      listPairedUsers: async () => [],
      unpairUser: async (openId) => { calls.push(`unpair:${openId}`) },
    })
    return { handler: handler!, injected, scope, calls }
  }

  it('waits for connection, webServer and configEditor before handling owner-only methods', async () => {
    const { handler, injected } = setup()
    expect(injected).toEqual([['connection', 'webServer', 'configEditor']])
    await expect(handler('get', null, undefined, { principal: { kind: 'anonymous' } })).resolves.toMatchObject({ ok: false })
    const got = await handler('get', null, undefined, { principal: { kind: 'owner' } })
    expect(got).toMatchObject({ ok: true, value: { appId: 'cli_test' } })
    await expect(handler('save', { streaming: false }, undefined, { principal: { kind: 'owner' } })).resolves.toEqual({ ok: true, value: null })
    await expect(handler('pairing.generate', null, undefined, { principal: { kind: 'owner' } })).resolves.toMatchObject({ ok: true, value: { code: '123456' } })
    await expect(handler('pairing.unpair', { openId: 'ou_x' }, undefined, { principal: { kind: 'owner' } })).resolves.toMatchObject({ ok: true })
    await expect(handler('unknown', null, undefined, { principal: { kind: 'owner' } })).resolves.toMatchObject({ ok: false })
  })
})
