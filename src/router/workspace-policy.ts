import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve as resolvePath, sep } from 'node:path'
import { realpath, stat } from 'node:fs/promises'

export interface WorkspacePolicyOptions {
  defaultCwd: string
  allowedWorkspaces?: readonly string[]
}

function expandHome(input: string): string {
  if (input === '~') return homedir()
  if (input.startsWith('~/') || input.startsWith('~\\')) return join(homedir(), input.slice(2))
  return input
}

function isWithin(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`))
}

/**
 * Resolve a user-supplied directory and prove that its real path stays inside
 * the configured roots. This blocks `..` traversal and symlink escapes.
 */
export class WorkspacePolicy {
  private readonly defaultRoot: string
  private readonly configuredRoots: readonly string[]
  private readonly strictList: boolean

  constructor(options: WorkspacePolicyOptions) {
    this.defaultRoot = resolvePath(expandHome(options.defaultCwd))
    this.configuredRoots = [this.defaultRoot, ...(options.allowedWorkspaces ?? []).map(root => resolvePath(expandHome(root)))]
    this.strictList = (options.allowedWorkspaces ?? []).length > 0
  }

  async resolve(input: string, registeredRoots: readonly string[] = []): Promise<string> {
    const trimmed = input.trim()
    if (trimmed.length === 0) throw new Error('目录不能为空')
    const expanded = expandHome(trimmed)
    const candidate = isAbsolute(expanded) ? resolvePath(expanded) : resolvePath(this.defaultRoot, expanded)

    let realCandidate: string
    try {
      realCandidate = await realpath(candidate)
    } catch {
      throw new Error(`目录不存在：${candidate}`)
    }

    const info = await stat(realCandidate)
    if (!info.isDirectory()) throw new Error(`不是目录：${realCandidate}`)

    const roots = await this.realRoots(this.strictList ? [] : registeredRoots)
    if (!roots.some(root => isWithin(root, realCandidate))) {
      throw new Error(`目录不在允许的 workspace 内：${realCandidate}`)
    }
    return realCandidate
  }

  async isAllowed(input: string, registeredRoots: readonly string[] = []): Promise<boolean> {
    try {
      await this.resolve(input, registeredRoots)
      return true
    } catch {
      return false
    }
  }

  private async realRoots(additionalRoots: readonly string[]): Promise<string[]> {
    const resolved: string[] = []
    for (const root of [...this.configuredRoots, ...additionalRoots.map(expandHome)]) {
      try {
        const real = await realpath(root.startsWith('~') || /^[A-Za-z]:|^[\\/]/.test(root) ? root : resolvePath(root))
        if ((await stat(real)).isDirectory() && !resolved.includes(real)) resolved.push(real)
      } catch {
        // A missing optional root grants nothing; the default root is checked below.
      }
    }
    if (resolved.length === 0) throw new Error('没有可用的允许工作目录')
    return resolved
  }
}
