import type { IncomingAttachment, IncomingMessage, ParsedCardAction } from '../types.js'
import { extractFeishuTaskGuidFromContent } from '../tasks/feishu-task-link.js'

type UnknownRecord = Record<string, unknown>

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null
}

/**
 * Parse one raw `im.message.receive_v1` event payload.
 * M1 deliberately admits only p2p text messages sent by a human user.
 */
export function parseImMessageEvent(input: unknown): IncomingMessage | null {
  if (!isRecord(input)) return null
  const sender = input.sender
  const message = input.message
  if (!isRecord(sender) || !isRecord(message)) return null
  if (sender.sender_type !== 'user') return null

  const senderId = sender.sender_id
  if (!isRecord(senderId) || typeof senderId.open_id !== 'string' || senderId.open_id.length === 0) return null
  if (typeof input.event_id !== 'string' || input.event_id.length === 0) return null
  if (typeof message.message_id !== 'string' || message.message_id.length === 0) return null
  if (typeof message.chat_id !== 'string' || message.chat_id.length === 0) return null
  if (message.chat_type !== 'p2p') return null
  if (typeof message.content !== 'string') return null
  if (message.message_type !== 'text' && message.message_type !== 'image'
    && message.message_type !== 'file' && message.message_type !== 'post'
    && message.message_type !== 'todo' && message.message_type !== 'interactive') return null

  let content: unknown
  try {
    content = JSON.parse(message.content)
  } catch {
    return null
  }
  if (!isRecord(content)) return null

  let text = ''
  let attachments: IncomingAttachment[] = []
  if (message.message_type === 'text') {
    if (typeof content.text !== 'string' || content.text.trim().length === 0) return null
    text = content.text.trim()
  } else if (message.message_type === 'image') {
    if (typeof content.image_key !== 'string' || content.image_key.length === 0) return null
    attachments = [{
      kind: 'image',
      fileKey: content.image_key,
      fileName: `image-${message.message_id}.png`,
    }]
  } else if (message.message_type === 'file') {
    if (typeof content.file_key !== 'string' || content.file_key.length === 0) return null
    attachments = [{
      kind: 'file',
      fileKey: content.file_key,
      fileName: typeof content.file_name === 'string' && content.file_name.length > 0
        ? content.file_name
        : `file-${message.message_id}`,
    }]
  } else if (message.message_type === 'todo' || message.message_type === 'interactive') {
    // Feishu Task cards / shared task messages. Only admit them when a task
    // GUID can actually be extracted; ordinary interactive cards stay ignored.
    const guid = extractFeishuTaskGuidFromContent(content)
    if (guid === undefined) return null
    text = `https://applink.feishu.cn/client/todo/detail?guid=${encodeURIComponent(guid)}`
  } else {
    const post = extractPost(content, message.message_id)
    if (post === null) return null
    text = post.text
    attachments = post.attachments
  }

  const rawCreateTime = typeof message.create_time === 'string' ? Number(message.create_time) : NaN
  const createTime = Number.isFinite(rawCreateTime) ? rawCreateTime : undefined

  return {
    eventId: input.event_id,
    messageId: message.message_id,
    chatId: message.chat_id,
    chatType: 'p2p',
    senderOpenId: senderId.open_id,
    messageType: message.message_type,
    text,
    ...(attachments.length === 0 ? {} : { attachments }),
    ...(createTime === undefined ? {} : { createTime }),
  }
}

function extractPost(
  content: Record<string, unknown>,
  messageId: string,
): { text: string; attachments: IncomingAttachment[] } | null {
  const candidate = ['zh_cn', 'en_us']
    .map(key => content[key])
    .find(value => isRecord(value) && Array.isArray(value.content))
    ?? Object.values(content).find(value => isRecord(value) && Array.isArray(value.content))
  if (!isRecord(candidate) || !Array.isArray(candidate.content)) return null

  const lines: string[] = []
  if (typeof candidate.title === 'string' && candidate.title.trim().length > 0) {
    lines.push(candidate.title.trim())
  }
  const attachments: IncomingAttachment[] = []
  for (const paragraph of candidate.content) {
    if (!Array.isArray(paragraph)) continue
    let line = ''
    for (const node of paragraph) {
      if (!isRecord(node)) continue
      if (node.tag === 'text' || node.tag === 'link' || node.tag === 'md') {
        if (typeof node.text === 'string') line += node.text
      } else if (node.tag === 'img' && typeof node.image_key === 'string' && node.image_key.length > 0) {
        attachments.push({
          kind: 'image',
          fileKey: node.image_key,
          fileName: `post-${messageId}-${attachments.length + 1}.png`,
        })
      } else if (node.tag === 'file' && typeof node.file_key === 'string' && node.file_key.length > 0) {
        attachments.push({
          kind: 'file',
          fileKey: node.file_key,
          fileName: typeof node.file_name === 'string' ? node.file_name : `post-${messageId}-${attachments.length + 1}`,
        })
      }
    }
    if (line.trim().length > 0) lines.push(line.trim())
  }
  if (lines.length === 0 && attachments.length === 0) return null
  return { text: lines.join('\n'), attachments }
}

/** Parse a `card.action.trigger` callback payload from Feishu JSON 2.0 cards. */
export function parseCardAction(input: unknown): ParsedCardAction | null {
  if (!isRecord(input)) return null
  const operator = input.operator
  const action = input.action
  if (!isRecord(operator) || typeof operator.open_id !== 'string' || !isRecord(action)) return null
  const context = isRecord(input.context) ? input.context : undefined
  const chatId = context?.open_chat_id ?? input.open_chat_id
  const messageId = context?.open_message_id ?? input.open_message_id
  if (typeof chatId !== 'string' || typeof messageId !== 'string') return null
  let value: unknown = action.value
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch { return null }
  }
  if (!isRecord(value)) return null
  const rawType = typeof value.type === 'string'
    ? value.type
    : typeof value.action === 'string' ? value.action : undefined
  if (rawType === undefined) return null
  const canonical = LEGACY_CARD_ACTION_NAMES[rawType] ?? rawType
  const rawDecision = value.decision
  const decision = rawDecision === 'allow' || rawDecision === 'allowed-once'
    ? 'allow'
    : rawDecision === 'reject' || rawDecision === 'rejected' ? 'reject' : rawDecision
  return {
    operatorOpenId: operator.open_id,
    chatId,
    messageId,
    value: {
      ...value,
      action: canonical,
      ...(typeof decision === 'string' ? { decision } : {}),
    } as ParsedCardAction['value'],
  }
}

const LEGACY_CARD_ACTION_NAMES: Readonly<Record<string, string>> = {
  'approval': 'approval:decide',
  'task.stop': 'task:stop',
  'task.new': 'session:new',
  'workspace.switch': 'project:switch',
  'workspace.sessions': 'project:sessions',
  'workspace.new': 'project:new',
  'projects.open': 'project:list',
  'session.switch': 'session:use',
}
