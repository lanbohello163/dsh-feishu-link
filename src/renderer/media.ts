import { randomUUID } from 'node:crypto'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, writeFile } from 'node:fs/promises'

export interface SavedAttachment {
  kind: 'image' | 'file'
  fileName: string
  path: string
}

export interface LongOutputFile {
  path: string
  fileName: string
  buffer: Buffer
}

/** Keep only a safe basename for files downloaded from untrusted chat content. */
export function sanitizeFileName(input: string, fallback = 'attachment'): string {
  const base = input.split(/[\\/]/).pop() ?? ''
  let safe = base
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim()
  if (safe.length === 0 || safe === '.' || safe === '..') safe = fallback
  const limited = safe.slice(0, 120)
  return limited.length === 0 ? fallback : limited
}

export function attachmentDestination(cwd: string, messageId: string, fileName: string): string {
  const inbox = resolve(cwd, '.dsh-feishu-inbox')
  const messageDir = resolve(inbox, sanitizeFileName(messageId, 'message'))
  const destination = resolve(messageDir, sanitizeFileName(fileName))
  if (!destination.startsWith(`${inbox}${sep}`)) {
    throw new Error('feishu-bridge: attachment destination escaped the inbox')
  }
  return destination
}

export async function prepareAttachmentDestination(
  cwd: string,
  messageId: string,
  fileName: string,
): Promise<string> {
  const destination = attachmentDestination(cwd, messageId, fileName)
  await mkdir(resolve(destination, '..'), { recursive: true })
  return destination
}

export function buildAttachmentPrompt(text: string, saved: readonly SavedAttachment[]): string {
  if (saved.length === 0) return text
  const lines = [
    '飞书消息包含以下本地附件，请使用文件/图片读取工具分析：',
    ...saved.map(item => `- ${item.kind === 'image' ? '图片' : '文件'}：${item.path}（原文件名：${item.fileName}）`),
  ]
  return [text.trim(), lines.join('\n')].filter(part => part.length > 0).join('\n\n')
}

export async function writeLongOutputFile(
  answer: string,
  directory: string = tmpdir(),
): Promise<LongOutputFile> {
  const fileName = 'dsh-reply.md'
  const path = join(directory, `dsh-feishu-${randomUUID()}.md`)
  const buffer = Buffer.from(answer, 'utf8')
  await writeFile(path, buffer)
  return { path, fileName, buffer }
}
