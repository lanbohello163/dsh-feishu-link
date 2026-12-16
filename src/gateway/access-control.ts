export class AccessControl {
  private readonly allowed: ReadonlySet<string>

  constructor(allowedUsers: readonly string[]) {
    this.allowed = new Set(allowedUsers)
  }

  isAllowed(openId: string): boolean {
    return this.allowed.has(openId)
  }
}
