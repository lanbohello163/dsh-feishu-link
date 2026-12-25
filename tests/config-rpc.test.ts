import { describe, expect, it } from 'vitest'
import { CONFIG_RPC_CHANNEL, registerConfigRpc, validateConfigPatch, type ConfigRpcSnapshot } from '../src/config-rpc.js'

describe('validateConfigPatch', () => {
  it('accepts valid editable fields, trims values and ignores unknown keys', () => {
    expect(validateConfigPatch({
      appId: ' cli_0123456789abcdef ',
      appSecretEnv: ' FEISHU_APP_SECRET ',
      appSecret: ' top-secret ',
      defaultCwd: ' D:/work ',
      allowedWorkspaces: [' D:/a ', '', 'D:/b'],
  streaming: false,
  approvalMode: 'race',
  questionMode: 'race',
  approvalTimeoutSec: 45,
      unknown: 'ignored',
    })).toEqual({
      appId: 'cli_0123456789abcdef',
      appSecretEnv: 'FEISHU_APP_SECRET',
      appSecret: 'top-secret',
      defaultCwd: 'D:/work',
      allowedWorkspaces: ['D:/a', 'D:/b'],
  streaming: false,
  approvalMode: 'race',
  questionMode: 'race',
  approvalTimeoutSec: 45,
    })
  })

it.each([
  { approvalMode: 'desktop' },
  { questionMode: 'always' },
  { defaultCwd: '   ' },
    { allowedWorkspaces: 'D:/a' },
    { allowedWorkspaces: [1] },
    { appSecretEnv: 'not a ref' },
    { approvalTimeoutSec: 0 },
    { appId: 'cli_invalid' },
    { approvalTimeoutSec: 9 },
    { approvalTimeoutSec: 3_601 },
    { feishuTaskMaxCompleted: 1_001 },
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
    let pollState: any = { state: 'pending' }
    const saves: any[] = []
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
      appId: 'cli_0123456789abcdef', appSecretEnv: 'FEISHU_APP_SECRET', secretConfigured: false,
      credentialsAvailable: true, defaultCwd: 'D:/work', allowedWorkspaces: [], streaming: true,
  approvalMode: 'feishu-first', questionMode: 'race', approvalTimeoutSec: 120, connectionState: 'stopped',
      configAvailable: true, pairedUsers: [],
      pinConsole: true, autoSendFiles: true, syncMutationTasks: false,
      mutationToolNames: ['bash', 'pwsh', 'write', 'edit', 'apply_patch'],
      feishuTaskListGuid: '', feishuTaskMaxCompleted: 20,
    }
    const calls: string[] = []
    registerConfigRpc(ctx, {
      snapshot: () => { calls.push('snapshot'); return snapshot },
      save: async (patch) => { calls.push('save'); saves.push(patch) },
      generatePairingCode: () => ({ code: '123456', expiresAt: 2, remainingMs: 1 }),
      listPairedUsers: async () => [],
      unpairUser: async (openId) => { calls.push(`unpair:${openId}`) },
      registrationBegin: async () => ({
        userCode: 'WZSD-CHQZ',
        verificationUrl: 'https://open.feishu.cn/page/launcher?user_code=WZSD-CHQZ',
        qrDataUrl: 'data:image/png;base64,AAAA',
        expiresAt: 1_700_000_000_000,
        intervalMs: 5_000,
      }),
      registrationPoll: async () => pollState,
      registrationCancel: () => { calls.push('registration.cancel') },
    })
    return { handler: handler!, injected, scope, calls, saves, setPollState: (next: any) => { pollState = next } }
  }

  it('waits for connection, webServer and configEditor before handling owner-only methods', async () => {
    const { handler, injected } = setup()
    expect(injected).toEqual([['connection', 'webServer', 'configEditor']])
    await expect(handler('get', null, undefined, { principal: { kind: 'anonymous' } })).resolves.toMatchObject({ ok: false })
    const got = await handler('get', null, undefined, { principal: { kind: 'owner' } })
    expect(got).toMatchObject({ ok: true, value: { appId: 'cli_0123456789abcdef' } })
    await expect(handler('save', { streaming: false }, undefined, { principal: { kind: 'owner' } })).resolves.toEqual({ ok: true, value: null })
    await expect(handler('pairing.generate', null, undefined, { principal: { kind: 'owner' } })).resolves.toMatchObject({ ok: true, value: { code: '123456' } })
    await expect(handler('pairing.unpair', { openId: 'ou_x' }, undefined, { principal: { kind: 'owner' } })).resolves.toMatchObject({ ok: true })
    await expect(handler('unknown', null, undefined, { principal: { kind: 'owner' } })).resolves.toMatchObject({ ok: false })
  })

  it('starts, polls and completes the QR app-registration flow without exposing the secret', async () => {
    const { handler, calls, saves, setPollState } = setup()
    const peer = { principal: { kind: 'owner' } }

    await expect(handler('registration.begin', null, undefined, peer)).resolves.toEqual({
      ok: true,
      value: {
        state: 'pending',
        userCode: 'WZSD-CHQZ',
        verificationUrl: 'https://open.feishu.cn/page/launcher?user_code=WZSD-CHQZ',
        qrDataUrl: 'data:image/png;base64,AAAA',
        expiresAt: 1_700_000_000_000,
        intervalMs: 5_000,
      },
    })
    await expect(handler('registration.status', null, undefined, peer)).resolves.toEqual({ ok: true, value: { state: 'pending' } })
    expect(saves).toHaveLength(0)

    setPollState({ state: 'ok', appId: 'cli_new_app', appSecret: 'top-secret-value' })
    const saved = await handler('registration.status', null, undefined, peer)
    expect(saved).toEqual({ ok: true, value: { state: 'saved', appId: 'cli_new_app' } })
    expect(JSON.stringify(saved)).not.toContain('top-secret-value')
    expect(saves).toEqual([{ appId: 'cli_new_app', appSecret: 'top-secret-value' }])
    expect(calls).toContain('registration.cancel')

    setPollState({ state: 'denied' })
    await expect(handler('registration.status', null, undefined, peer)).resolves.toEqual({ ok: true, value: { state: 'denied' } })
    await expect(handler('registration.cancel', null, undefined, peer)).resolves.toEqual({ ok: true, value: null })
    await expect(handler('registration.begin', null, undefined, { principal: { kind: 'anonymous' } })).resolves.toMatchObject({ ok: false })
  })
})
