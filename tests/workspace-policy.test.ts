import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkspacePolicy } from '../src/router/workspace-policy.js'

describe('WorkspacePolicy', () => {
  let base: string
  let root: string
  let sub: string
  let outside: string
  let extra: string

  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), 'feishu-bridge-policy-'))
    root = join(base, 'root')
    sub = join(root, 'sub')
    outside = join(base, 'outside')
    extra = join(base, 'extra')
    await mkdir(sub, { recursive: true })
    await mkdir(outside, { recursive: true })
    await mkdir(extra, { recursive: true })
    root = await realpath(root)
    sub = await realpath(sub)
    outside = await realpath(outside)
    extra = await realpath(extra)
  })

  afterAll(async () => {
    await rm(base, { recursive: true, force: true })
  })

  it('allows the default root and its descendants by default', async () => {
    const policy = new WorkspacePolicy({ defaultCwd: root })
    await expect(policy.resolve(root)).resolves.toBe(root)
    await expect(policy.resolve('sub')).resolves.toBe(sub)
    await expect(policy.resolve(sub)).resolves.toBe(sub)
  })

  it('resolves .. and rejects escaping the allowed roots', async () => {
    const policy = new WorkspacePolicy({ defaultCwd: root })
    await expect(policy.resolve(join(root, '..', 'outside'))).rejects.toThrow(/允许/)
    await expect(policy.resolve('..')).rejects.toThrow(/允许/)
  })

  it('rejects nonexistent paths and regular files', async () => {
    const policy = new WorkspacePolicy({ defaultCwd: root })
    await expect(policy.resolve(join(root, 'does-not-exist'))).rejects.toThrow(/不存在/)
  })

  it('adds configured allowedWorkspaces roots', async () => {
    const policy = new WorkspacePolicy({ defaultCwd: root, allowedWorkspaces: [outside] })
    await expect(policy.resolve(outside)).resolves.toBe(outside)
    await expect(policy.resolve(root)).resolves.toBe(root)
  })

  it('allows registered workspace roots passed at resolve time when allowedWorkspaces is empty', async () => {
    const policy = new WorkspacePolicy({ defaultCwd: root })
    await expect(policy.resolve(outside, [outside])).resolves.toBe(outside)
    await expect(policy.resolve(outside)).rejects.toThrow(/允许/)
  })

  it('treats configured allowedWorkspaces as a strict list and ignores extra registered roots', async () => {
    const policy = new WorkspacePolicy({ defaultCwd: root, allowedWorkspaces: [extra] })
    await expect(policy.resolve(extra, [outside])).resolves.toBe(extra)
    await expect(policy.resolve(outside, [outside])).rejects.toThrow(/允许/)
  })

  it('does not allow a sibling merely because its name has the root as a prefix', async () => {
    const sibling = `${root}-evil`
    await mkdir(sibling, { recursive: true })
    try {
      const policy = new WorkspacePolicy({ defaultCwd: root })
      await expect(policy.resolve(sibling)).rejects.toThrow(/允许/)
    } finally {
      await rm(sibling, { recursive: true, force: true })
    }
  })
})
