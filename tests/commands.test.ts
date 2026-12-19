import { describe, expect, it } from 'vitest'
import { parseCommand } from '../src/router/commands.js'

describe('parseCommand', () => {
  it.each([
    ['/new', { kind: 'command', command: { name: 'new' } }],
    ['/new   D:\\work space\\demo  ', { kind: 'command', command: { name: 'new', cwd: 'D:\\work space\\demo' } }],
    ['/stop', { kind: 'command', command: { name: 'stop' } }],
    ['/stop all', { kind: 'command', command: { name: 'stop', all: true } }],
    ['/status', { kind: 'command', command: { name: 'status' } }],
    ['/diag', { kind: 'command', command: { name: 'diag' } }],
    ['/sessions', { kind: 'command', command: { name: 'sessions' } }],
    ['/sessions all', { kind: 'command', command: { name: 'sessions', all: true } }],
    ['/projects', { kind: 'command', command: { name: 'projects' } }],
    ['/ws', { kind: 'command', command: { name: 'projects' } }],
    ['/tasks', { kind: 'command', command: { name: 'tasks' } }],
    ['/task T-1000', { kind: 'command', command: { name: 'task', taskId: 'T-1000' } }],
    ['/help', { kind: 'command', command: { name: 'help' } }],
    ['/use session-123', { kind: 'command', command: { name: 'use', sessionId: 'session-123' } }],
    ['/cwd C:\\Users\\me\\project', { kind: 'command', command: { name: 'cwd', cwd: 'C:\\Users\\me\\project' } }],
    ['/steer 请先写测试', { kind: 'command', command: { name: 'steer', text: '请先写测试' } }],
    ['/model deepseek/deepseek-chat', { kind: 'command', command: { name: 'model', provider: 'deepseek', model: 'deepseek-chat' } }],
    ['/model', { kind: 'command', command: { name: 'model' } }],
    ['/model vendor/model/with-slash', { kind: 'command', command: { name: 'model', provider: 'vendor', model: 'model/with-slash' } }],
  ])('parses %s', (input, expected) => {
    expect(parseCommand(input)).toEqual(expected)
  })

  it('passes ordinary text through, including slash inside the sentence', () => {
    expect(parseCommand('  你好，看看 D:/work  ')).toEqual({ kind: 'text', text: '你好，看看 D:/work' })
  })

  it.each(['/cwd', '/use', '/model onlyprovider', '/model /model', '/steer   ', '/task'])(
    'returns a usage error for malformed %s',
    (input) => {
      const parsed = parseCommand(input)
      expect(parsed.kind).toBe('error')
      if (parsed.kind === 'error') expect(parsed.message).toContain('用法')
    },
  )

  it('forwards unknown slash commands to the current DSH session unchanged', () => {
    expect(parseCommand('/unknown something')).toEqual({ kind: 'text', text: '/unknown something' })
    expect(parseCommand('  /goal 完成迁移  ')).toEqual({ kind: 'text', text: '/goal 完成迁移' })
    expect(parseCommand('/compact')).toEqual({ kind: 'text', text: '/compact' })
    expect(parseCommand('/plan 帮我拆步骤')).toEqual({ kind: 'text', text: '/plan 帮我拆步骤' })
  })

  it('parses /skills and /skill with optional requirement text', () => {
    expect(parseCommand('/skills')).toEqual({ kind: 'command', command: { name: 'skills' } })
    expect(parseCommand('/skills extra').kind).toBe('error')
    expect(parseCommand('/skill web-design')).toEqual({
      kind: 'command', command: { name: 'skill', skillName: 'web-design' },
    })
    expect(parseCommand('/skill web-design 做一个登录页')).toEqual({
      kind: 'command', command: { name: 'skill', skillName: 'web-design', request: '做一个登录页' },
    })
    expect(parseCommand('/skill').kind).toBe('error')
    expect(parseCommand('/s web-design 做一个登录页')).toEqual({
      kind: 'command', command: { name: 'skill', skillName: 'web-design', request: '做一个登录页' },
    })
    expect(parseCommand('/s').kind).toBe('error')
  })

  it('parses /team status and on/off switching', () => {
    expect(parseCommand('/team')).toEqual({ kind: 'command', command: { name: 'team' } })
    expect(parseCommand('/team on')).toEqual({ kind: 'command', command: { name: 'team', action: 'on' } })
    expect(parseCommand('/team OFF')).toEqual({ kind: 'command', command: { name: 'team', action: 'off' } })
    expect(parseCommand('/team maybe').kind).toBe('error')
  })

  it.each(['/stop extra', '/status extra', '/diag extra', '/sessions extra', '/help extra', '/tasks extra', '/projects extra', '/ws extra'])(
    'rejects arguments on %s',
    (input) => {
      expect(parseCommand(input).kind).toBe('error')
    },
  )

  it('parses /pair with a code and rejects missing or multi-token arguments', () => {
    expect(parseCommand('/pair 482910')).toEqual({ kind: 'command', command: { name: 'pair', code: '482910' } })
    expect(parseCommand('/pair').kind).toBe('error')
    expect(parseCommand('/pair 482910 extra').kind).toBe('error')
  })
})
