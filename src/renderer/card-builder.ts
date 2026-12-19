import type { AgentSkillSummary, TaskRecord } from '../types.js'

/**
 * Feishu card markdown interprets `![alt](target)` as an image *key* and
 * rejects the whole card update (HTTP 400 / 230099) when the target is a local
 * path or URL. The bridge sends such files as real uploads separately, so in
 * the card text turn markdown images into plain readable text.
 */
export function sanitizeCardMarkdown(text: string): string {
  return text.replace(
    /!\[([^\]]*)\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g,
    (_match, altRaw: string, angleTarget: string | undefined, bareTarget: string | undefined) => {
      const alt = altRaw.trim()
      const target = (angleTarget ?? bareTarget ?? '').trim()
      const label = alt.length > 0 ? alt : '图片'
      return target.length > 0 ? `🖼 ${label}（${target}）` : `🖼 ${label}`
    },
  )
}

export type TaskCardStatus = 'running' | 'waiting_approval' | 'completed' | 'cancelled' | 'failed'
export type ToolViewStatus = 'running' | 'completed' | 'failed' | 'cancelled'

export interface ToolCallView {
  id: string
  name: string
  summary?: string
  status: ToolViewStatus
}

export interface TaskTodoView {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

export interface TaskCardState {
  chatId: string
  sessionId?: string
  workspaceId?: string
  cwd?: string
  status: TaskCardStatus
  startedAt: number
  finishedAt?: number
  answer: string
  reasoning: string
  tools: ToolCallView[]
  todos?: readonly TaskTodoView[]
  notice?: string
  approval?: { toolName: string; reason?: string }
}

export type ApprovalCardStatus =
  | 'pending'
  | 'allowed-once'
  | 'rejected'
  | 'cancelled'
  | 'expired'
  | 'desktop-allowed-once'
  | 'desktop-rejected'

export interface ApprovalCardState {
  approvalId: string
  toolName: string
  reason?: string
  argumentsSummary?: string
  status: ApprovalCardStatus
  operatorOpenId?: string
}

export interface ProjectPickerItem {
  id: string
  title: string
  path: string
}

export interface ProjectListCardState {
  projects: readonly ProjectPickerItem[]
  currentWorkspaceId?: string
}

export interface SessionPickerItem {
  sessionId: string
  title?: string
  workspaceTitle?: string
  cwd?: string
  updatedAt: number
  running: boolean
  archived?: boolean
}

export interface SessionListCardState {
  scopeLabel: string
  sessions: readonly SessionPickerItem[]
  currentSessionId?: string
  totalCount?: number
}

export interface TaskCardOptions {
  now?: number
  maxAnswerChars?: number
  maxReasoningChars?: number
}

type CardObject = Record<string, unknown>

export const MAX_CARD_ANSWER_CHARS = 6_000

const STATUS_META: Record<TaskCardStatus, { label: string; template: string }> = {
  running: { label: '运行中', template: 'blue' },
  waiting_approval: { label: '等待审批', template: 'orange' },
  completed: { label: '已完成', template: 'green' },
  cancelled: { label: '已中断', template: 'grey' },
  failed: { label: '失败', template: 'red' },
}

const APPROVAL_META: Record<ApprovalCardStatus, { label: string; template: string }> = {
  pending: { label: '等待审批', template: 'orange' },
  'allowed-once': { label: '已允许一次', template: 'green' },
  rejected: { label: '已拒绝', template: 'red' },
  cancelled: { label: '已取消', template: 'grey' },
  expired: { label: '审批超时，已自动拒绝', template: 'grey' },
  'desktop-allowed-once': { label: '已在桌面端处理（已允许）', template: 'green' },
  'desktop-rejected': { label: '已在桌面端处理（已拒绝）', template: 'red' },
}

function truncateText(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false }
  return { text: `${text.slice(0, Math.max(0, max - 1))}…`, truncated: true }
}

export function truncateCardText(text: string, max: number): { text: string; truncated: boolean } {
  return truncateText(text, max)
}

function plainButton(label: string, type: string, value: CardObject): CardObject {
  return {
    tag: 'button',
    text: { tag: 'plain_text', content: label },
    type,
    behaviors: [{ type: 'callback', value }],
  }
}

function formatElapsed(state: TaskCardState, now: number): string {
  const end = state.finishedAt ?? now
  const seconds = Math.max(0, end - state.startedAt) / 1000
  return `${seconds.toFixed(1)}s`
}

/** Build a Feishu JSON 2.0 task card. */
export function buildTaskCard(state: TaskCardState, options: TaskCardOptions = {}): CardObject {
  const now = options.now ?? Date.now()
  const meta = STATUS_META[state.status]
  const maxAnswer = options.maxAnswerChars ?? MAX_CARD_ANSWER_CHARS
  const maxReasoning = options.maxReasoningChars ?? 2_500
  const elements: CardObject[] = [
    {
      tag: 'markdown',
      content: `**状态：** ${meta.label} · 已用时 ${formatElapsed(state, now)}${state.notice ? `\n${state.notice}` : ''}`,
    },
  ]

  if (state.approval !== undefined) {
    elements.push({
      tag: 'markdown',
      content: `⏳ **等待工具审批：** \`${state.approval.toolName}\`${state.approval.reason ? ` — ${state.approval.reason}` : ''}`,
    })
  }

  if (state.reasoning.trim().length > 0) {
    const truncated = truncateText(state.reasoning, maxReasoning)
    elements.push({
      tag: 'collapsible_panel',
      expanded: false,
      header: {
        title: { tag: 'markdown', content: '**思考过程**' },
        vertical_align: 'center',
      },
      elements: [{
        tag: 'markdown',
        content: `${sanitizeCardMarkdown(truncated.text)}${truncated.truncated ? '\n\n…（思考已截断）' : ''}`,
      }],
    })
  }

  if (state.tools.length > 0) {
    const icons: Record<ToolViewStatus, string> = {
      running: '⏳',
      completed: '✅',
      failed: '❌',
      cancelled: '⏹',
    }
    const lines = state.tools.map((tool) => {
      const summary = tool.summary ? ` — ${truncateText(tool.summary, 120).text.replace(/\s+/g, ' ')}` : ''
      return `- ${icons[tool.status]} \`${tool.name}\`${summary}`
    })
    elements.push({ tag: 'markdown', content: `**工具调用**\n${lines.join('\n')}` })
  }

  if (state.todos !== undefined && state.todos.length > 0) {
    const icons: Record<TaskTodoView['status'], string> = {
      completed: '✅ 已完成',
      in_progress: '🔄 进行中',
      pending: '⬜ 待处理',
    }
    const completed = state.todos.filter(todo => todo.status === 'completed').length
    const lines = state.todos.slice(0, 40).map(todo =>
      `- ${icons[todo.status]}：${truncateText(todo.content.replace(/\s+/g, ' ').trim(), 160).text}`)
    if (state.todos.length > 40) lines.push(`- …另有 ${state.todos.length - 40} 项`)
    const content = `**DSH 任务清单（${completed}/${state.todos.length} 已完成）**\n${lines.join('\n')}`
    elements.push({ tag: 'markdown', content: truncateText(content, 3_000).text })
  }

  if (state.answer.trim().length > 0) {
    const truncated = truncateText(state.answer, maxAnswer)
    elements.push({
      tag: 'markdown',
      content: `${sanitizeCardMarkdown(truncated.text)}${truncated.truncated ? '\n\n…（回答已截断，完整内容将作为文件发送）' : ''}`,
    })
  } else if (state.status === 'running') {
    elements.push({ tag: 'markdown', content: '正在等待模型输出…' })
  }

  if (state.status === 'running' || state.status === 'waiting_approval') {
    elements.push(plainButton('停止任务', 'danger', {
      type: 'task:stop',
      chatId: state.chatId,
      ...(state.sessionId === undefined ? {} : { sessionId: state.sessionId }),
    }))
  }
  elements.push(plainButton('新会话', 'primary', {
    type: 'session:new',
    chatId: state.chatId,
    ...(state.workspaceId === undefined ? {} : { workspaceId: state.workspaceId }),
    ...(state.cwd === undefined ? {} : { cwd: state.cwd }),
  }))

  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: meta.template,
      title: { tag: 'plain_text', content: `DSH · ${meta.label}` },
    },
    body: { elements },
  }
}

/** Build a high-visibility approval card for a DSH `approval/request`. */
export function buildApprovalCard(state: ApprovalCardState): CardObject {
  const meta = APPROVAL_META[state.status]
  const elements: CardObject[] = [
    {
      tag: 'markdown',
      content: `**状态：** ${meta.label}${state.operatorOpenId ? ` · 操作人 \`${state.operatorOpenId}\`` : ''}`,
    },
    { tag: 'markdown', content: `**工具：** \`${state.toolName}\`` },
    {
      tag: 'markdown',
      content: `**原因：** ${state.reason?.trim() || '调用方未提供原因'}`,
    },
  ]
  if (state.argumentsSummary?.trim()) {
    elements.push({
      tag: 'markdown',
      content: `**关联调用参数摘要**\n\`\`\`\n${truncateText(state.argumentsSummary, 900).text}\n\`\`\``,
    })
  }
  if (state.status === 'pending') {
    elements.push(
      plainButton('允许一次', 'primary', {
        type: 'approval:decide', approvalId: state.approvalId, decision: 'allow',
      }),
      plainButton('拒绝', 'danger', {
        type: 'approval:decide', approvalId: state.approvalId, decision: 'reject',
      }),
    )
  }
  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: meta.template,
      title: { tag: 'plain_text', content: `⚠️ 工具执行审批 · ${meta.label}` },
    },
    body: { elements },
  }
}

/** Plain summary card sent proactively when a long tracked task settles. */
export function buildTaskNotificationCard(task: TaskRecord): CardObject {
  const startedAt = task.startedAt ?? task.createdAt
  const finishedAt = task.finishedAt ?? Date.now()
  const done = task.status === 'done'
  const seconds = Math.max(0, finishedAt - startedAt) / 1_000
  const label = done ? '任务完成' : task.status === 'failed' ? '任务失败' : `任务${task.status}`
  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: done ? 'green' : 'red',
      title: { tag: 'plain_text', content: `DSH · ${label}` },
    },
    body: {
      elements: [
        {
          tag: 'markdown',
          content: `**任务：** \`${task.taskId}\` · 耗时 ${seconds.toFixed(1)}s\n**会话：** \`${task.sessionId}\``,
        },
        { tag: 'markdown', content: `**请求：** ${truncateText(task.prompt, 300).text}` },
        {
          tag: 'markdown',
          content: task.status === 'failed'
            ? `**错误：** ${truncateText(task.error ?? task.summary ?? '未知错误', 500).text}`
            : `**摘要：** ${truncateText(task.summary ?? '无摘要', 500).text}`,
        },
      ],
    },
  }
}

/** Project picker shown by /projects and /ws. */
export function buildProjectListCard(state: ProjectListCardState): CardObject {
  const elements: CardObject[] = []
  if (state.projects.length === 0) {
    elements.push({ tag: 'markdown', content: '暂无可用的 DSH 项目。' })
  }
  for (const project of state.projects.slice(0, 10)) {
    const current = project.id === state.currentWorkspaceId
    elements.push({
      tag: 'markdown',
      content: `**${current ? '⭐ 当前项目 · ' : ''}${project.title}**\n\`${project.path}\``,
    })
    elements.push({
      tag: 'button',
      text: { tag: 'plain_text', content: '切换项目' },
      type: current ? 'default' : 'primary',
      behaviors: [{ type: 'callback', value: { type: 'project:switch', workspaceId: project.id } }],
    })
    elements.push({
      tag: 'button',
      text: { tag: 'plain_text', content: '查看会话' },
      type: 'default',
      behaviors: [{ type: 'callback', value: { type: 'project:sessions', workspaceId: project.id } }],
    })
    elements.push({
      tag: 'button',
      text: { tag: 'plain_text', content: '新建会话' },
      type: 'default',
      behaviors: [{ type: 'callback', value: { type: 'project:new', workspaceId: project.id } }],
    })
  }
  if (state.projects.length > 10) {
    elements.push({ tag: 'markdown', content: `仅显示前 10 个项目，共 ${state.projects.length} 个。` })
  }
  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: 'blue',
      title: { tag: 'plain_text', content: 'DSH 项目 · 选择工作区' },
    },
    body: { elements },
  }
}

/** Session picker shown by /sessions and "查看会话" buttons. */
export function buildSessionListCard(state: SessionListCardState): CardObject {
  const elements: CardObject[] = [
    { tag: 'markdown', content: `**范围：** ${state.scopeLabel}` },
  ]
  if (state.sessions.length === 0) {
    elements.push({ tag: 'markdown', content: '这个范围内暂无会话。直接发送消息即可新建一个标准 DSH 会话。' })
  }
  for (const session of state.sessions.slice(0, 26)) {
    const current = session.sessionId === state.currentSessionId
    const title = session.title?.trim() || `新会话 ${session.sessionId.slice(0, 8)}`
    const project = session.workspaceTitle ?? session.cwd ?? '未知项目'
    const updated = new Date(session.updatedAt).toISOString().replace('T', ' ').slice(0, 19)
    elements.push({
      tag: 'markdown',
      content: `**${current ? '⭐ 当前会话 · ' : ''}${truncateText(title, 80).text}**\n项目：${project} · 更新：${updated} UTC · ${session.archived ? '已归档' : session.running ? '运行中' : '空闲'}\n\`${session.sessionId}\``,
    })
    elements.push({
      tag: 'button',
      text: { tag: 'plain_text', content: '切换' },
      type: current ? 'default' : 'primary',
      behaviors: [{ type: 'callback', value: { type: 'session:use', sessionId: session.sessionId } }],
    })
  }
  if (state.sessions.length > 26) {
    elements.push({ tag: 'markdown', content: `仅显示前 26 个会话，共 ${state.sessions.length} 个。` })
  }
  if (state.totalCount !== undefined && state.totalCount > state.sessions.length) {
    elements.push({
      tag: 'markdown',
      content: `仅展示最近 ${state.sessions.length} / ${state.totalCount} 条，更早会话可使用 \`/use <sessionId>\`。`,
    })
  }
  elements.push({
    tag: 'button',
    text: { tag: 'plain_text', content: '查看全部项目' },
    type: 'default',
    behaviors: [{ type: 'callback', value: { type: 'project:list' } }],
  })
  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: 'blue',
      title: { tag: 'plain_text', content: 'DSH 会话 · 选择要接管的会话' },
    },
    body: { elements },
  }
}

/** Command help as an interactive card, as specified for stage 2. */
export function buildHelpCard(): CardObject {
  const rows: Array<[string, string]> = [
    ['/projects · /ws', '查看 DSH 全部项目；按钮切换项目或查看该项目会话'],
    ['/sessions [all]', '会话选择卡片：当前项目最近 10 条，或全局最近 10 条'],
    ['/use <sessionId>', '直接切换到指定历史会话'],
    ['/new [目录]', '在当前项目或指定目录新建标准 DSH 会话'],
    ['/stop [all]', '中断当前任务；加 all 同时清空尚未开始排队的消息'],
    ['/steer <内容>', '向运行中的任务追加引导'],
    ['/status', '查看连接、当前项目、会话、目录、模型与队列状态'],
    ['/diag', '生成诊断报告：回复摘要，并写入 ~/.dsh/dsh-feishu-link-diag.json 供桌面端 DSH 排查'],
    ['/model [provider/model]', '不带参数显示模型选择卡片；带参数直接切换当前会话模型'],
    ['/cwd <目录>', '校验目录后切换工作目录并新建会话'],
    ['/tasks · /task <id>', '查看持久化任务列表与任务详情'],
    ['/skills', '列出当前项目/会话可用的用户技能'],
    ['/skill <名称> [要求]', '显式加载并使用指定技能'],
    ['/team [on|off]', '查看或切换当前会话的智能体团队协作模式'],
    ['/help', '显示本帮助卡片'],
  ]
  return {
    schema: '2.0',
    config: { wide_screen_mode: true },
    header: {
      template: 'blue',
      title: { tag: 'plain_text', content: 'dsh-feishu-link · 指令帮助' },
    },
    body: {
      elements: [
        {
          tag: 'markdown',
          content: rows.map(([command, description]) => `- \`${command}\` — ${description}`).join('\n'),
        },
        {
          tag: 'markdown',
          content: [
            '**支持的飞书事件与回调**',
            '- `im.message.receive_v1` — 接收单聊文本、图片、文件、富文本（post）消息',
            '- `card.action.trigger` — 控制台/任务卡片按钮、工具审批、提问选项卡与技能选择回调',
            '仅处理单聊中的用户消息，群聊与机器人消息不会处理；无需订阅其他飞书事件。',
          ].join('\n'),
        },
        { tag: 'markdown', content: '普通文本直接发给当前绑定的 DSH 会话；同一聊天内的普通消息串行排队（最多 20 条）。其他 `/` 开头的 DSH 原生命令（如 /goal、/compact、/plan）会透传给会话处理。' },
        { tag: 'markdown', content: '**上手示例**：发文字开始对话 · 发图片/文件自动作为附件交给 DSH · 审批卡片点「允许一次」或「拒绝」 · `/use <sessionId>` 接管桌面端会话 · 长时间任务运行中可发 `/steer` 追加引导。' },
      ],
    },
  }
}

export interface SkillListCardState {
  skills: readonly AgentSkillSummary[]
  scopeLabel?: string
}

export interface ModelListCardState {
  models: ReadonlyArray<{
    provider: string
    model: string
    name?: string
    providerName?: string
  }>
  current?: { provider: string; model: string }
  limit?: number
}

/** Card with a "use this model" button per routable DSH model. */
export function buildModelListCard(state: ModelListCardState): CardObject {
  const limit = Math.max(1, state.limit ?? 12)
  const shown = state.models.slice(0, limit)
  const elements: CardObject[] = [{
    tag: 'markdown',
    content: state.current === undefined
      ? '当前会话模型：默认（尚未加载或尚未选择）'
      : `当前会话模型：\`${state.current.provider}/${state.current.model}\``,
  }]
  if (shown.length === 0) {
    elements.push({
      tag: 'markdown',
      content: '当前 DSH 没有上报可用模型；请先在 DSH 的模型设置里配置 provider，或直接发送 `/model provider/model`。',
    })
  }
  for (const model of shown) {
    const isCurrent = state.current !== undefined
      && state.current.provider === model.provider
      && state.current.model === model.model
    const name = model.name !== undefined && model.name !== model.model ? `**${model.name}** · ` : ''
    const providerLabel = model.providerName !== undefined && model.providerName !== model.provider
      ? ` · ${model.providerName}`
      : ''
    elements.push({
      tag: 'markdown',
      content: `${isCurrent ? '✓ ' : ''}${name}\`${model.provider}/${model.model}\`${providerLabel}`,
    })
    elements.push(plainButton(isCurrent ? '当前模型' : '使用此模型', 'default', {
      type: 'model:select', provider: model.provider, model: model.model,
    }))
  }
  if (state.models.length > limit) {
    elements.push({
      tag: 'markdown',
      content: `仅显示前 ${limit} 个，共 ${state.models.length} 个。可直接发送 \`/model <provider/model>\` 使用其他模型。`,
    })
  }
  return {
    schema: '2.0',
    config: { wide_screen_mode: true },
    header: {
      template: 'blue',
      title: { tag: 'plain_text', content: 'DSH · 选择模型' },
    },
    body: { elements },
  }
}

/** Card listing the user-invocable skills visible to the current session. */
export function buildSkillListCard(state: SkillListCardState): CardObject {
  const elements: CardObject[] = []
  if (state.scopeLabel !== undefined && state.scopeLabel.length > 0) {
    elements.push({ tag: 'markdown', content: `**范围：** ${state.scopeLabel}` })
  }
  const shown = state.skills.slice(0, 20)
  if (shown.length === 0) {
    elements.push({ tag: 'markdown', content: '当前会话/项目没有可用的用户技能。你可以直接发送普通消息，或使用 DSH 原生命令。' })
  }
  for (const skill of shown) {
    const lines = [
      `**\`/${truncateText(skill.name, 64).text}\`**`,
      truncateText(skill.description.trim(), 240).text,
    ]
    if (skill.whenToUse !== undefined && skill.whenToUse.trim().length > 0) {
      lines.push(`适用：${truncateText(skill.whenToUse.trim(), 160).text}`)
    }
    elements.push({ tag: 'markdown', content: lines.filter(line => line.length > 0).join('\n') })
    elements.push(plainButton('使用此技能', 'default', { type: 'skill:use', skillName: skill.name }))
  }
  if (state.skills.length > shown.length) {
    elements.push({ tag: 'markdown', content: `仅显示前 ${shown.length} / ${state.skills.length} 个技能。` })
  }
  elements.push({
    tag: 'markdown',
    content: '点技能下方「使用此技能」后发送要求即可；也可以发送 `/skill <名称> [要求]`（唯一前缀可省略，如 `/s dev 要求`），其他 `/` 开头的 DSH 原生命令会直接透传给当前会话。',
  })
  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: { template: 'blue', title: { tag: 'plain_text', content: 'DSH 技能 · 当前会话可用技能' } },
    body: { elements },
  }
}

export type ConsoleState = 'idle' | 'running' | 'waiting_approval' | 'failed' | 'disconnected'

export interface ConsoleCardState {
  chatId: string
  workspaceId?: string
  projectTitle?: string
  cwd?: string
  sessionId?: string
  sessionTitle?: string
  modelLabel?: string
  state: ConsoleState
  connectionState: string
}

const CONSOLE_STATE_LABELS: Record<ConsoleState, string> = {
  idle: '空闲',
  running: '运行中',
  waiting_approval: '等待审批',
  failed: '失败',
  disconnected: '连接已断开',
}

/** Compact, persistent Pin console card. One card per chat, updated in place. */
export function buildConsoleCard(state: ConsoleCardState): CardObject {
  const title = state.sessionTitle?.trim()
    || (state.sessionId === undefined ? '尚未创建会话' : `新会话 ${state.sessionId.slice(0, 8)}`)
  const lines = [
    `项目：**${state.projectTitle ?? '尚未选择'}**`,
    `会话：${truncateText(title, 60).text}${state.sessionId === undefined ? '' : `\n\`${state.sessionId}\``}`,
    `目录：\`${state.cwd ?? '尚未选择'}\``,
    `模型：${state.modelLabel ?? '默认（尚未选择）'}`,
    `状态：${CONSOLE_STATE_LABELS[state.state]} · 连接：${state.connectionState}`,
  ]
  const elements: CardObject[] = [
    { tag: 'markdown', content: lines.join('\n') },
    {
      tag: 'column_set',
      columns: [
        {
          tag: 'column',
          width: 'auto',
          elements: [
            plainButton('切换项目', 'default', { type: 'project:list' }),
            plainButton('切换会话', 'default', { type: 'session:list' }),
            plainButton('新会话', 'primary', {
              type: 'session:new',
              chatId: state.chatId,
              ...(state.workspaceId === undefined ? {} : { workspaceId: state.workspaceId }),
              ...(state.cwd === undefined ? {} : { cwd: state.cwd }),
            }),
          ],
        },
        ...(state.state === 'running' || state.state === 'waiting_approval'
          ? [{
              tag: 'column',
              width: 'auto',
              elements: [
                plainButton('停止任务', 'danger', {
                  type: 'task:stop',
                  chatId: state.chatId,
                  ...(state.sessionId === undefined ? {} : { sessionId: state.sessionId }),
                }),
              ],
            }]
          : []),
        {
          tag: 'column',
          width: 'auto',
          elements: [
            plainButton('刷新', 'default', { type: 'console:refresh', chatId: state.chatId }),
          ],
        },
      ],
    },
    ...(state.state === 'disconnected'
      ? [{ tag: 'markdown', content: '连接已断开，重连后控制台会自动刷新。' }]
      : []),
  ]
  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: state.state === 'waiting_approval' ? 'orange'
        : state.state === 'failed' || state.state === 'disconnected' ? 'red'
          : state.state === 'running' ? 'blue' : 'grey',
      title: { tag: 'plain_text', content: 'DSH 控制台' },
    },
    body: { elements },
  }
}

export type AutomationKind = 'schedule' | 'goal' | 'job'
export type AutomationOutcome = 'completed' | 'failed' | 'blocked' | 'cancelled' | 'incomplete'

export interface AutomationCardState {
  kind: AutomationKind
  sessionId: string
  title: string
  outcome: AutomationOutcome
  summary?: string
  detail?: string
  startedAt?: number
  finishedAt?: number
}

const AUTOMATION_META: Record<AutomationOutcome, { label: string; template: string }> = {
  completed: { label: '已完成', template: 'green' },
  failed: { label: '失败', template: 'red' },
  blocked: { label: '已阻塞', template: 'orange' },
  cancelled: { label: '已取消', template: 'grey' },
  incomplete: { label: '已结束（未完整）', template: 'orange' },
}

/** Compact proactive notification card for schedule/goal/background-job automation. */
export function buildAutomationCard(state: AutomationCardState): CardObject {
  const meta = AUTOMATION_META[state.outcome]
  const lines = [
    `**${state.title}**`,
    `状态：${meta.label}`,
    `会话：\`${state.sessionId}\``,
  ]
  if (state.startedAt !== undefined && state.finishedAt !== undefined && state.finishedAt >= state.startedAt) {
    lines.push(`耗时：${((state.finishedAt - state.startedAt) / 1000).toFixed(1)}s`)
  }
  if (state.detail !== undefined && state.detail.trim().length > 0) {
    lines.push(`说明：${truncateText(state.detail.trim(), 600).text}`)
  }
  if (state.summary !== undefined && state.summary.trim().length > 0) {
    lines.push('', '**摘要**', truncateText(state.summary.trim(), MAX_CARD_ANSWER_CHARS).text)
  }
  return {
    schema: '2.0',
    config: { wide_screen_mode: true, update_multi: true },
    header: {
      template: meta.template,
      title: { tag: 'plain_text', content: `DSH 自动化 · ${state.kind === 'schedule' ? '定时任务' : state.kind === 'goal' ? 'Goal' : '后台作业'}` },
    },
    body: { elements: [{ tag: 'markdown', content: lines.join('\n') }] },
  }
}
