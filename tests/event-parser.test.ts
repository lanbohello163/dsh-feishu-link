import { describe, expect, it } from 'vitest'
import { parseCardAction, parseImMessageEvent } from '../src/connection/event-parser.js'
import { rawMessageEvent } from './helpers.js'

describe('parseImMessageEvent', () => {
  it('parses a p2p text message from a user', () => {
    expect(parseImMessageEvent(rawMessageEvent())).toEqual({
      eventId: 'evt_1',
      messageId: 'om_1',
      chatId: 'oc_chat_1',
      chatType: 'p2p',
      senderOpenId: 'ou_owner',
      messageType: 'text',
      text: '你好',
      createTime: 1760000000000,
    })
  })

  it('does not accept group messages in M1', () => {
    expect(parseImMessageEvent(rawMessageEvent({ chatType: 'group' }))).toBeNull()
  })

  it('does not accept bot-originated messages', () => {
    expect(parseImMessageEvent(rawMessageEvent({ senderType: 'app' }))).toBeNull()
  })

  it('does not accept empty text', () => {
    expect(parseImMessageEvent(rawMessageEvent({ text: '   ' }))).toBeNull()
  })

  it('parses image and file messages into download attachments', () => {
    expect(parseImMessageEvent(rawMessageEvent({
      messageId: 'om_img',
      messageType: 'image',
      content: JSON.stringify({ image_key: 'img_key_1' }),
    }))).toMatchObject({
      messageId: 'om_img',
      text: '',
      messageType: 'image',
      attachments: [{ kind: 'image', fileKey: 'img_key_1' }],
    })
    expect(parseImMessageEvent(rawMessageEvent({
      messageId: 'om_file',
      messageType: 'file',
      content: JSON.stringify({ file_key: 'file_key_1', file_name: 'app.log' }),
    }))).toMatchObject({
      messageId: 'om_file',
      text: '',
      messageType: 'file',
      attachments: [{ kind: 'file', fileKey: 'file_key_1', fileName: 'app.log' }],
    })
  })

  it('parses rich-text post body text and image tags', () => {
    const post = {
      zh_cn: {
        title: '截图说明',
        content: [
          [{ tag: 'text', text: '请查看这张截图 ' }, { tag: 'img', image_key: 'img_post_1' }],
          [{ tag: 'text', text: '并分析问题' }],
        ],
      },
    }
    expect(parseImMessageEvent(rawMessageEvent({
      messageId: 'om_post',
      messageType: 'post',
      content: JSON.stringify(post),
    }))).toMatchObject({
      messageType: 'post',
      text: '截图说明\n请查看这张截图\n并分析问题',
      attachments: [{ kind: 'image', fileKey: 'img_post_1' }],
    })
  })

  it('rejects malformed or unsupported attachment messages', () => {
    expect(parseImMessageEvent(rawMessageEvent({ messageType: 'image', content: '{}' }))).toBeNull()
    expect(parseImMessageEvent(rawMessageEvent({ messageType: 'sticker', content: '{}' }))).toBeNull()
  })

  it('returns null for malformed JSON or missing identity fields', () => {
    expect(parseImMessageEvent(rawMessageEvent({ content: '{bad json' }))).toBeNull()
    expect(parseImMessageEvent({ ...rawMessageEvent(), event_id: undefined })).toBeNull()
    expect(parseImMessageEvent({ ...rawMessageEvent(), sender: {} })).toBeNull()
  })

  it('trims surrounding whitespace but preserves inner line breaks', () => {
    const parsed = parseImMessageEvent(rawMessageEvent({ text: '  第一行\n第二行  ' }))
    expect(parsed?.text).toBe('第一行\n第二行')
  })
})

describe('parseCardAction', () => {
  it('normalizes the JSON 2.0 card callback shape and object value', () => {
    expect(parseCardAction({
      operator: { open_id: 'ou_owner' },
      context: { open_chat_id: 'oc_chat', open_message_id: 'om_card' },
      action: { value: { action: 'task.stop', chatId: 'oc_chat' } },
    })).toEqual({
      operatorOpenId: 'ou_owner',
      chatId: 'oc_chat',
      messageId: 'om_card',
      value: { action: 'task:stop', chatId: 'oc_chat' },
    })
  })

  it('parses stringified callback values and rejects missing identity/value', () => {
    const parsed = parseCardAction({
      operator: { open_id: 'ou_owner' },
      open_chat_id: 'oc_chat',
      open_message_id: 'om_card',
      action: { value: JSON.stringify({ action: 'approval', approvalId: 'a1', decision: 'allow' }) },
    })
    expect(parsed?.value).toEqual({ action: 'approval:decide', approvalId: 'a1', decision: 'allow' })
    expect(parseCardAction({ operator: {}, action: { value: '{}' } })).toBeNull()
    expect(parseCardAction({ operator: { open_id: 'ou_owner' }, action: {} })).toBeNull()
  })

  it('normalizes the v3 type protocol and legacy action values into canonical actions', () => {
    const v3 = parseCardAction({
      operator: { open_id: 'ou_owner' },
      context: { open_chat_id: 'oc_chat', open_message_id: 'om_card' },
      action: { value: { type: 'project:switch', workspaceId: 'ws_1' } },
    })
    expect(v3?.value).toMatchObject({ action: 'project:switch', workspaceId: 'ws_1' })
    const legacy = parseCardAction({
      operator: { open_id: 'ou_owner' },
      context: { open_chat_id: 'oc_chat', open_message_id: 'om_card' },
      action: { value: { action: 'workspace.switch', workspaceId: 'ws_1' } },
    })
    expect(legacy?.value).toMatchObject({ action: 'project:switch', workspaceId: 'ws_1' })
    const approval = parseCardAction({
      operator: { open_id: 'ou_owner' },
      context: { open_chat_id: 'oc_chat', open_message_id: 'om_card' },
      action: { value: { type: 'approval:decide', approvalId: 'ap1', decision: 'allowed-once' } },
    })
    expect(approval?.value).toMatchObject({ action: 'approval:decide', decision: 'allow' })
  })
})
