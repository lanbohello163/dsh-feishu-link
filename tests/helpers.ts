export function rawMessageEvent(overrides: {
  eventId?: string
  messageId?: string
  openId?: string
  chatId?: string
  chatType?: string
  senderType?: string
  messageType?: string
  text?: string
  content?: string
} = {}) {
  return {
    event_id: overrides.eventId ?? 'evt_1',
    sender: {
      sender_id: { open_id: overrides.openId ?? 'ou_owner' },
      sender_type: overrides.senderType ?? 'user',
    },
    message: {
      message_id: overrides.messageId ?? 'om_1',
      chat_id: overrides.chatId ?? 'oc_chat_1',
      chat_type: overrides.chatType ?? 'p2p',
      message_type: overrides.messageType ?? 'text',
      create_time: '1760000000000',
      content: overrides.content ?? JSON.stringify({ text: overrides.text ?? '你好' }),
    },
  }
}
