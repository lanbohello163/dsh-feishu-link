import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  attachmentDestination,
  buildAttachmentPrompt,
  sanitizeFileName,
  writeLongOutputFile,
} from '../src/renderer/media.js'

describe('feishu media helpers', () => {
  it('sanitizes attachment names and keeps destinations inside the inbox', () => {
    expect(sanitizeFileName('../../evil?.log', 'fallback')).toBe('evil_.log')
    expect(sanitizeFileName('   ', 'fallback')).toBe('fallback')
    const destination = attachmentDestination('C:/work/project', 'om_1', '../../app.log')
    expect(destination).toContain('.dsh-feishu-inbox')
    expect(destination).not.toContain('..')
    expect(destination.endsWith('app.log')).toBe(true)
  })

  it('builds a prompt with local paths and writes a long-output markdown file', async () => {
    const prompt = buildAttachmentPrompt('请分析', [
      { kind: 'file', fileName: 'app.log', path: 'C:/work/.dsh-feishu-inbox/om_1/app.log' },
    ])
    expect(prompt).toContain('请分析')
    expect(prompt).toContain('app.log')
    expect(prompt).toContain('C:/work/.dsh-feishu-inbox/om_1/app.log')

    const dir = await mkdtemp(join(tmpdir(), 'feishu-long-'))
    try {
      const result = await writeLongOutputFile('完整回答', dir)
      expect(result.fileName).toBe('dsh-reply.md')
      expect(await readFile(result.path, 'utf8')).toBe('完整回答')
      expect(result.buffer.toString('utf8')).toBe('完整回答')
      await rm(result.path, { force: true })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
