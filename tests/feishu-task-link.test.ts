import { describe, expect, it } from 'vitest'
import { extractFeishuTaskGuid, extractFeishuTaskGuidFromContent } from '../src/tasks/feishu-task-link.js'
import { parseImMessageEvent } from '../src/connection/event-parser.js'
import { rawMessageEvent } from './helpers.js'

const GUID = 'f6f2fbd1-1234-4abc-9def-1234567890ab'

describe('Feishu task link extraction', () => {
  it('extracts a task GUID from common AppLink shapes', () => {
    expect(extractFeishuTaskGuid(`https://applink.feishu.cn/client/todo/detail?guid=${GUID}&source=chat`)).toBe(GUID)
    expect(extractFeishuTaskGuid(`请处理 https://www.feishu.cn/todo/detail?task_guid=${GUID}`)).toBe(GUID)
    expect(extractFeishuTaskGuid(`https://applink.feishu.cn/client/task/detail?guid=${GUID}`)).toBe(GUID)
    expect(extractFeishuTaskGuid('https://example.com/todo/detail?guid=short')).toBeUndefined()
    expect(extractFeishuTaskGuid('普通文本 without link')).toBeUndefined()
    expect(extractFeishuTaskGuid(`https://example.com/other?guid=${GUID}`)).toBeUndefined()
  })

  it('finds a GUID inside task cards / todo payloads, including nested content', () => {
    expect(extractFeishuTaskGuidFromContent({ task_guid: GUID })).toBe(GUID)
    expect(extractFeishuTaskGuidFromContent({ header: { title: '任务' }, body: { elements: [{ tag: 'button', url: `https://applink.feishu.cn/client/todo/detail?guid=${GUID}` }] } })).toBe(GUID)
    expect(extractFeishuTaskGuidFromContent({ task: { guid: GUID, summary: '修 bug' } })).toBe(GUID)
    expect(extractFeishuTaskGuidFromContent(JSON.stringify({ guid: GUID }))).toBe(GUID)
    expect(extractFeishuTaskGuidFromContent({ title: 'no task here', guid: 'short' })).toBeUndefined()
    expect(extractFeishuTaskGuidFromContent(null)).toBeUndefined()
  })

  it('parses a todo card message into a synthetic AppLink text', () => {
    const parsed = parseImMessageEvent(rawMessageEvent({
      messageType: 'todo',
      content: JSON.stringify({ task_guid: GUID, summary: '处理登录问题' }),
      text: '',
    }))
    expect(parsed?.messageType).toBe('todo')
    expect(parsed?.text).toBe(`https://applink.feishu.cn/client/todo/detail?guid=${GUID}`)
  })

  it('admits an interactive task card only when it contains a task GUID', () => {
    const withGuid = parseImMessageEvent(rawMessageEvent({
      messageType: 'interactive',
      content: JSON.stringify({ title: '任务卡片', elements: [{ task_guid: GUID }] }),
      text: '',
    }))
    expect(withGuid?.messageType).toBe('interactive')
    expect(extractFeishuTaskGuid(withGuid!.text)).toBe(GUID)
    expect(parseImMessageEvent(rawMessageEvent({ messageType: 'interactive', content: JSON.stringify({ title: '普通卡片' }), text: '' }))).toBeNull()
    expect(parseImMessageEvent(rawMessageEvent({ messageType: 'todo', content: JSON.stringify({ title: 'no guid' }), text: '' }))).toBeNull()
  })
})
