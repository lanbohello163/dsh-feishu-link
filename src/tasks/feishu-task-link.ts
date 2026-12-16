const GUID_PATTERN = /^[A-Za-z0-9_-]{12,128}$/
const GUID_KEYS = new Set(['guid', 'task_guid', 'taskguid', 'todo_guid', 'todoguid', 'task_id', 'taskid'])

/**
 * Extract a Feishu Task GUID from an AppLink such as
 * `https://applink.feishu.cn/client/todo/detail?guid=...`.
 */
export function extractFeishuTaskGuid(text: string): string | undefined {
  if (text.length === 0) return undefined
  const linkPattern = /(?:https?:\/\/)?[^\s<>"')]*(?:todo|task)\/[^\s<>"')]*/gi
  for (const match of text.matchAll(linkPattern)) {
    const link = match[0]
    const query = link.indexOf('?')
    if (query < 0) continue
    try {
      const params = new URLSearchParams(link.slice(query + 1))
      for (const name of ['guid', 'task_guid', 'taskGuid']) {
        const value = params.get(name)
        if (value !== null && GUID_PATTERN.test(value)) return value
      }
    } catch {
      // Malformed URLs are ignored; a later link may still work.
    }
  }
  return undefined
}

/**
 * Search a parsed message-card / todo payload for a task GUID. Feishu has
 * multiple card schemas for tasks, so this accepts the common key spellings
 * and any nested AppLink.
 */
export function extractFeishuTaskGuidFromContent(content: unknown, depth = 0): string | undefined {
  if (depth > 8) return undefined
  if (typeof content === 'string') {
    const direct = extractFeishuTaskGuid(content)
    if (direct !== undefined) return direct
    const trimmed = content.trim()
    if ((trimmed.startsWith('{') || trimmed.startsWith('[')) && trimmed.length < 200_000) {
      try {
        return extractFeishuTaskGuidFromContent(JSON.parse(trimmed) as unknown, depth + 1)
      } catch {
        return undefined
      }
    }
    return undefined
  }
  if (Array.isArray(content)) {
    for (const item of content) {
      const found = extractFeishuTaskGuidFromContent(item, depth + 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  if (typeof content !== 'object' || content === null) return undefined
  const record = content as Record<string, unknown>
  let fallback: string | undefined
  for (const [key, value] of Object.entries(record)) {
    if (typeof value === 'string' && GUID_KEYS.has(key.toLowerCase()) && GUID_PATTERN.test(value)) {
      if (key.toLowerCase().includes('task') || key.toLowerCase().includes('todo')) return value
      fallback ??= value
    }
  }
  if (fallback !== undefined) return fallback
  for (const value of Object.values(record)) {
    const found = extractFeishuTaskGuidFromContent(value, depth + 1)
    if (found !== undefined) return found
  }
  return undefined
}
