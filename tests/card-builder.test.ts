import { describe, expect, it } from 'vitest'
import {
  buildApprovalCard,
  buildConsoleCard,
  buildHelpCard,
  buildProjectListCard,
  buildSessionListCard,
  buildSkillListCard,
  buildTaskNotificationCard,
  buildTaskCard,
  sanitizeCardMarkdown,
  truncateCardText,
} from '../src/renderer/card-builder.js'

function allButtons(node: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(node)) return node.flatMap(allButtons)
  if (typeof node !== 'object' || node === null) return []
  const record = node as Record<string, unknown>
  return [
    ...(record.tag === 'button' ? [record] : []),
    ...Object.values(record).flatMap(allButtons),
  ]
}

describe('card builder', () => {
  it('builds a JSON 2.0 running card with collapsed reasoning, tools, answer, and callback buttons', () => {
    const card = buildTaskCard({
      chatId: 'oc_chat',
      status: 'running',
      startedAt: 1_000,
      answer: '最终回答',
      reasoning: '内部思考',
      tools: [{ id: 'c1', name: 'bash', summary: 'ls -la', status: 'completed' }],
    }, { now: 6_000 })
    const serialized = JSON.stringify(card)
    expect(card.schema).toBe('2.0')
    expect(serialized).toContain('运行中')
    expect(serialized).toContain('5.0s')
    expect(serialized).toContain('内部思考')
    expect(serialized).toContain('bash')
    expect(serialized).toContain('最终回答')
    const panels = (card.body as { elements: Array<Record<string, unknown>> }).elements
      .filter(element => element.tag === 'collapsible_panel')
    expect(panels).toHaveLength(1)
    expect(panels[0]!.expanded).toBe(false)
    const buttons = allButtons(card.body)
    const values = buttons.map(button => (button.behaviors as Array<{ value: unknown }>)[0]!.value)
    expect(values).toEqual([
      { type: 'task:stop', chatId: 'oc_chat' },
      { type: 'session:new', chatId: 'oc_chat' },
    ])
  })

  it('shows terminal status and omits the stop button after completion', () => {
    const card = buildTaskCard({
      chatId: 'oc_chat',
      status: 'completed',
      startedAt: 1_000,
      finishedAt: 2_500,
      answer: 'done',
      reasoning: '',
      tools: [],
    })
    expect(JSON.stringify(card)).toContain('已完成')
    const values = allButtons(card.body).map(button => (button.behaviors as Array<{ value: unknown }>)[0]!.value)
    expect(values).toEqual([{ type: 'session:new', chatId: 'oc_chat' }])
  })

  it('truncates very long answer/reasoning text and advertises the cut', () => {
    expect(truncateCardText('abcdef', 4)).toEqual({ text: 'abc…', truncated: true })
    const card = buildTaskCard({
      chatId: 'oc_chat',
      status: 'completed',
      startedAt: 0,
      finishedAt: 1,
      answer: 'A'.repeat(10_000),
      reasoning: 'R'.repeat(5_000),
      tools: [],
    }, { maxAnswerChars: 120, maxReasoningChars: 60 })
    const serialized = JSON.stringify(card)
    expect(serialized).not.toContain('A'.repeat(121))
    expect(serialized).not.toContain('R'.repeat(61))
    expect(serialized).toContain('回答已截断')
    expect(serialized).toContain('思考已截断')
  })

  it('builds pending and resolved approval cards with allow-once/reject buttons only while pending', () => {
    const pending = buildApprovalCard({
      approvalId: 'ap1',
      toolName: 'bash',
      reason: '需要执行 shell 命令',
      argumentsSummary: '{"command":"git status"}',
      status: 'pending',
    })
    expect(pending.schema).toBe('2.0')
    expect(JSON.stringify(pending)).toContain('工具执行审批')
    expect(JSON.stringify(pending)).toContain('bash')
    expect(JSON.stringify(pending)).toContain('git status')
    const pendingValues = allButtons(pending.body).map(button =>
      (button.behaviors as Array<{ value: unknown }>)[0]!.value)
    expect(pendingValues).toEqual([
      { type: 'approval:decide', approvalId: 'ap1', decision: 'allow' },
      { type: 'approval:decide', approvalId: 'ap1', decision: 'reject' },
    ])

    const resolved = buildApprovalCard({
      approvalId: 'ap1',
      toolName: 'bash',
      status: 'rejected',
      operatorOpenId: 'ou_owner',
    })
    expect(allButtons(resolved.body)).toHaveLength(0)
    expect(JSON.stringify(resolved)).toContain('已拒绝')
  })

  it('builds a button-free proactive task summary card', () => {
    const card = buildTaskNotificationCard({
      taskId: 'T-1000', chatId: 'oc_chat', sessionId: 'session-1', prompt: '写一个长任务',
      status: 'done', createdAt: 1_000, startedAt: 1_000, finishedAt: 4_000, summary: '任务完成摘要',
    })
    const serialized = JSON.stringify(card)
    expect(card.schema).toBe('2.0')
    expect(serialized).toContain('任务完成')
    expect(serialized).toContain('T-1000')
    expect(serialized).toContain('3.0s')
    expect(serialized).toContain('任务完成摘要')
    expect(allButtons(card.body)).toHaveLength(0)
  })

  it('builds a project picker card with switch and view-sessions buttons per project', () => {
    const card = buildProjectListCard({
      projects: [
        { id: 'ws_1', title: 'dsh-feishu-bridge', path: 'D:/projects/dsh-feishu-bridge' },
        { id: 'ws_2', title: 'other', path: 'D:/projects/other' },
      ],
      currentWorkspaceId: 'ws_2',
    })
    const serialized = JSON.stringify(card)
    expect(serialized).toContain('dsh-feishu-bridge')
    expect(serialized).toContain('D:/projects/other')
    expect(serialized).toContain('当前项目')
    expect(allButtons(card.body).map(button => (button.behaviors as Array<{ value: unknown }>)[0]!.value))
      .toEqual([
        { type: 'project:switch', workspaceId: 'ws_1' },
        { type: 'project:sessions', workspaceId: 'ws_1' },
        { type: 'project:new', workspaceId: 'ws_1' },
        { type: 'project:switch', workspaceId: 'ws_2' },
        { type: 'project:sessions', workspaceId: 'ws_2' },
        { type: 'project:new', workspaceId: 'ws_2' },
      ])
  })

  it('builds a session picker card showing title, project, status and a switch button', () => {
    const card = buildSessionListCard({
      scopeLabel: '项目 dsh-feishu-bridge 的最近会话',
      currentSessionId: 's1',
      totalCount: 42,
      sessions: [
        {
          sessionId: 's1', title: '修复 M1 卡片', workspaceTitle: 'dsh-feishu-bridge',
          cwd: 'D:/projects/dsh-feishu-bridge', updatedAt: 1_700_000_000_000, running: false,
        },
        {
          sessionId: 's2', title: '线上日志分析', workspaceTitle: 'ops',
          cwd: 'D:/projects/ops', updatedAt: 1_700_000_050_000, running: true,
        },
      ],
    })
    const serialized = JSON.stringify(card)
    expect(serialized).toContain('修复 M1 卡片')
    expect(serialized).toContain('线上日志分析')
    expect(serialized).toContain('运行中')
    expect(serialized).toContain('dsh-feishu-bridge')
    expect(serialized).toContain('仅展示最近 2 / 42 条')
    expect(serialized).toContain('/use')
    expect(allButtons(card.body).map(button => (button.behaviors as Array<{ value: unknown }>)[0]!.value))
      .toEqual([
        { type: 'session:use', sessionId: 's1' },
        { type: 'session:use', sessionId: 's2' },
        { type: 'project:list' },
      ])
  })

  it('builds a help card listing the M1/M2/M3 commands', () => {
    const card = buildHelpCard()
    const serialized = JSON.stringify(card)
    for (const command of ['/projects', '/ws', '/sessions', '/use', '/new', '/stop', '/steer', '/status', '/diag', '/model', '/cwd', '/tasks', '/task', '/help']) {
      expect(serialized).toContain(command)
    }
    expect(serialized).toContain('im.message.receive_v1')
    expect(serialized).toContain('card.action.trigger')
    expect(serialized).toContain('支持的飞书事件与回调')
  })

  it('builds a compact persistent console card with project/session/model/state and quick buttons', () => {
    const card = buildConsoleCard({
      chatId: 'oc_chat',
      workspaceId: 'ws_1',
      projectTitle: 'dsh-feishu-bridge',
      cwd: 'D:/projects/dsh-feishu-bridge',
      sessionId: 's1',
      sessionTitle: '修复卡片',
      modelLabel: 'deepseek/deepseek-chat',
      state: 'running',
      connectionState: 'connected',
    })
    const serialized = JSON.stringify(card)
    expect(card.schema).toBe('2.0')
    expect(serialized).toContain('DSH 控制台')
    expect(serialized).toContain('dsh-feishu-bridge')
    expect(serialized).toContain('修复卡片')
    expect(serialized).toContain('deepseek/deepseek-chat')
    expect(serialized).toContain('运行中')
    expect(serialized).toContain('connected')
    const values = allButtons(card.body).map(button =>
      (button.behaviors as Array<{ value: unknown }>)[0]!.value)
    expect(values).toContainEqual({ type: 'project:list' })
    expect(values).toContainEqual({ type: 'session:list' })
    expect(values).toContainEqual({
      type: 'session:new', chatId: 'oc_chat', workspaceId: 'ws_1', cwd: 'D:/projects/dsh-feishu-bridge',
    })
    expect(values).toContainEqual({ type: 'task:stop', chatId: 'oc_chat', sessionId: 's1' })
    expect(values).toContainEqual({ type: 'console:refresh', chatId: 'oc_chat' })
  })

  it('builds a skill list card with names, descriptions and a /skill hint', () => {
    const card = buildSkillListCard({
      skills: [
        { name: 'web-design', description: '设计网页界面', whenToUse: '做页面时' },
        { name: 'office', description: '处理 Office 文档' },
      ],
      scopeLabel: '当前会话 / 项目',
    })
    const serialized = JSON.stringify(card)
    expect(card.schema).toBe('2.0')
    expect(serialized).toContain('当前会话 / 项目')
    expect(serialized).toContain('web-design')
    expect(serialized).toContain('设计网页界面')
    expect(serialized).toContain('做页面时')
    expect(serialized).toContain('office')
    expect(serialized).toContain('/skill <名称> [要求]')
    const values = allButtons(card.body).map(button =>
      (button.behaviors as Array<{ value: unknown }>)[0]!.value)
    expect(values).toContainEqual({ type: 'skill:use', skillName: 'web-design' })
    expect(values).toContainEqual({ type: 'skill:use', skillName: 'office' })
  })

  it('handles an empty skill list gracefully', () => {
    const serialized = JSON.stringify(buildSkillListCard({ skills: [] }))
    expect(serialized).toContain('没有可用的用户技能')
  })

  it('shows the DSH todo checklist with completed / in_progress / pending sections', () => {
    const card = buildTaskCard({
      chatId: 'oc_chat', status: 'running', startedAt: 1_000, answer: '', reasoning: '',
      tools: [{ id: 'c1', name: 'bash', status: 'running' }],
      todos: [
        { content: '阅读现有代码', status: 'completed' },
        { content: '修改结算逻辑', status: 'in_progress' },
        { content: '运行相关测试', status: 'pending' },
      ],
    }, { now: 2_000 })
    const serialized = JSON.stringify(card)
    expect(serialized).toContain('DSH 任务清单')
    expect(serialized).toContain('1/3 已完成')
    expect(serialized).toContain('✅ 已完成：阅读现有代码')
    expect(serialized).toContain('🔄 进行中：修改结算逻辑')
    expect(serialized).toContain('⬜ 待处理：运行相关测试')
  })

  it('sanitizes markdown image syntax so Feishu card updates do not fail on local image paths', () => {
    const answer = '随机抽到这张：\n\n![随机图片](<C:\\Users\\zxtech\\Pictures\\Clip@1x.png>)'
    expect(sanitizeCardMarkdown(answer)).toBe(
      '随机抽到这张：\n\n🖼 随机图片（C:\\Users\\zxtech\\Pictures\\Clip@1x.png）',
    )
    const serialized = JSON.stringify(buildTaskCard({
      chatId: 'oc_chat', status: 'completed', startedAt: 1_000, finishedAt: 2_000,
      answer, reasoning: '思考 ![内部](<C:\\secret\\shot.png>)', tools: [],
    }))
    expect(serialized).not.toContain('![')
    expect(serialized).toContain('🖼 随机图片')
    expect(serialized).toContain('🖼 内部')
  })
})
