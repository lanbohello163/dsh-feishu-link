export type ParsedCommand =
  | { name: 'new'; cwd?: string }
  | { name: 'stop'; all?: boolean }
  | { name: 'steer'; text: string }
  | { name: 'status' }
  | { name: 'diag' }
  | { name: 'sessions'; all?: boolean }
  | { name: 'projects' }
  | { name: 'tasks' }
  | { name: 'task'; taskId: string }
  | { name: 'use'; sessionId: string }
  | { name: 'model'; provider?: string; model?: string }
  | { name: 'cwd'; cwd: string }
  | { name: 'help' }
  | { name: 'pair'; code: string }
  | { name: 'skills' }
  | { name: 'skill'; skillName: string; request?: string }
  | { name: 'team'; action?: 'on' | 'off' }

export type ParseCommandResult =
  | { kind: 'command'; command: ParsedCommand }
  | { kind: 'text'; text: string }
  | { kind: 'error'; message: string }

function usage(message: string): ParseCommandResult {
  return { kind: 'error', message: `用法：${message}` }
}

/** Parse one inbound p2p text into either DSH prompt text or a bridge command. */
export function parseCommand(input: string): ParseCommandResult {
  const trimmed = input.trim()
  if (!trimmed.startsWith('/')) return { kind: 'text', text: trimmed }

  const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/.exec(trimmed)
  if (match === null) return { kind: 'text', text: trimmed }
  const name = match[1]!.toLowerCase()
  const arg = (match[2] ?? '').trim()

  // Unknown slash input is NOT a bridge error: it may be a DSH-native command
  // (/goal, /compact, /plan…) or a user-invocable skill token (/name). Pass it
  // through to the current DSH session as ordinary prompt text.
  const passthrough: ParseCommandResult = { kind: 'text', text: trimmed }

  switch (name) {
    case 'new':
      return { kind: 'command', command: arg.length === 0 ? { name: 'new' } : { name: 'new', cwd: arg } }
    case 'stop':
      if (arg.length === 0) return { kind: 'command', command: { name: 'stop' } }
      return arg.toLowerCase() === 'all'
        ? { kind: 'command', command: { name: 'stop', all: true } }
        : usage('/stop [all]')
    case 'status':
      return arg.length === 0
        ? { kind: 'command', command: { name: 'status' } }
        : usage('/status')
    case 'diag':
      return arg.length === 0
        ? { kind: 'command', command: { name: 'diag' } }
        : usage('/diag')
    case 'sessions':
      if (arg.length === 0) return { kind: 'command', command: { name: 'sessions' } }
      return arg.toLowerCase() === 'all'
        ? { kind: 'command', command: { name: 'sessions', all: true } }
        : usage('/sessions [all]')
    case 'projects':
    case 'ws':
      return arg.length === 0
        ? { kind: 'command', command: { name: 'projects' } }
        : usage(`/${name}`)
    case 'tasks':
      return arg.length === 0
        ? { kind: 'command', command: { name: 'tasks' } }
        : usage('/tasks')
    case 'task':
      return arg.length === 0 || /\s/.test(arg)
        ? usage('/task <taskId>')
        : { kind: 'command', command: { name: 'task', taskId: arg } }
    case 'help':
      return arg.length === 0
        ? { kind: 'command', command: { name: 'help' } }
        : usage('/help')
    case 'pair':
      return arg.length === 0 || /\s/.test(arg)
        ? usage('/pair <6位配对码>')
        : { kind: 'command', command: { name: 'pair', code: arg } }
    case 'steer':
      return arg.length === 0
        ? usage('/steer <内容>')
        : { kind: 'command', command: { name: 'steer', text: arg } }
    case 'skills':
      return arg.length === 0
        ? { kind: 'command', command: { name: 'skills' } }
        : usage('/skills')
    case 'skill':
    case 's': {
      if (arg.length === 0) return usage('/skill <名称> [要求]')
      const normalized = /^(\S+)(?:\s+([\s\S]*))?$/.exec(arg)!
      const skillName = normalized[1]!
      const request = (normalized[2] ?? '').trim()
      return {
        kind: 'command',
        command: { name: 'skill', skillName, ...(request.length === 0 ? {} : { request }) },
      }
    }
    case 'team': {
      if (arg.length === 0) return { kind: 'command', command: { name: 'team' } }
      const action = arg.toLowerCase()
      if (action === 'on' || action === 'off') {
        return { kind: 'command', command: { name: 'team', action } }
      }
      return usage('/team [on|off]')
    }
    case 'use':
      return arg.length === 0 || /\s/.test(arg)
        ? usage('/use <sessionId>')
        : { kind: 'command', command: { name: 'use', sessionId: arg } }
    case 'cwd':
      return arg.length === 0
        ? usage('/cwd <目录>')
        : { kind: 'command', command: { name: 'cwd', cwd: arg } }
    case 'model': {
      if (arg.length === 0) return { kind: 'command', command: { name: 'model' } }
      const slash = arg.indexOf('/')
      if (slash <= 0 || slash === arg.length - 1 || /\s/.test(arg)) return usage('/model [provider/model]')
      return {
        kind: 'command',
        command: {
          name: 'model',
          provider: arg.slice(0, slash),
          model: arg.slice(slash + 1),
        },
      }
    }
    default:
      return passthrough
  }
}
