import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  collectDeliverableFiles,
  extractProducedFilePaths,
  extractReferencedArtifactPaths,
  isImageArtifact,
  isShareableArtifact,
} from '../src/renderer/produced-files.js'
import { promptOutcomeFromEvents, type DshSessionEventLike } from '../src/bridge/dsh-agent-runtime.js'

function call(seq: number, name: string, args: unknown, turn = 1): DshSessionEventLike {
  return {
    seq,
    type: 'tool/call',
    data: { turn, callId: `call_${seq}`, name, arguments: JSON.stringify(args) },
  }
}

describe('produced file extraction', () => {
  it('extracts paths from write/edit calls and apply_patch add/update/move markers', () => {
    const events: DshSessionEventLike[] = [
      call(1, 'read', { file_path: 'D:/proj/readme.md' }),
      call(2, 'write', { file_path: 'D:/proj/report.md', content: '# r' }),
      call(3, 'edit', { file_path: 'src/app.ts', old: 'a', new: 'b' }),
      call(4, 'apply_patch', {
        input: [
          '*** Begin Patch',
          '*** Add File: D:/proj/docs/chart.md',
          '*** Update File: D:/proj/src/main.ts',
          '*** Move to: D:/proj/docs/guide.html',
          '*** Delete File: D:/proj/old.txt',
          '*** End Patch',
        ].join('\n'),
      }),
      call(5, 'write', { file_path: 'D:/proj/.svn_commit_msg.txt' }),
      call(6, 'write', { file_path: 'D:/proj/node_modules/pkg/readme.md' }),
    ]

    expect(extractProducedFilePaths(events)).toEqual([
      'D:/proj/report.md',
      'D:/proj/docs/chart.md',
      'D:/proj/docs/guide.html',
    ])
  })

  it('honours baselineSeq and turn filters and de-duplicates paths', () => {
    const events: DshSessionEventLike[] = [
      call(1, 'write', { file_path: 'D:/proj/old.md' }, 1),
      call(2, 'write', { file_path: 'D:/proj/new.md' }, 2),
      call(3, 'write', { file_path: 'D:/proj/other-turn.md' }, 3),
      call(4, 'write', { file_path: 'D:/proj/new.md' }, 2),
    ]
    expect(extractProducedFilePaths(events, { baselineSeq: 1, turn: 2 })).toEqual(['D:/proj/new.md'])
  })

  it('classifies shareable vs source artifacts', () => {
    expect(isShareableArtifact('D:/a/report.PDF')).toBe(true)
    expect(isShareableArtifact('D:/a/screenshot.png')).toBe(true)
    expect(isShareableArtifact('D:/a/src/index.ts')).toBe(false)
    expect(isShareableArtifact('D:/a/.env')).toBe(false)
    expect(isShareableArtifact('D:/a/package.json')).toBe(false)
    expect(isImageArtifact('screenshot.PNG')).toBe(true)
    expect(isImageArtifact('report.pdf')).toBe(false)
  })

  it('feeds produced files into the completed prompt outcome', () => {
    const events: DshSessionEventLike[] = [
      call(1, 'write', { file_path: 'D:/proj/out/report.md', content: '# done' }),
      { seq: 2, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text: '已完成' }] } } },
      { seq: 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ]
    expect(promptOutcomeFromEvents(events, 0)).toEqual({
      kind: 'completed',
      text: '已完成',
      files: ['D:/proj/out/report.md'],
    })
    // baseline after the tool call: the earlier file is not attributed to the new turn.
    expect(promptOutcomeFromEvents(events, 1)).toEqual({ kind: 'completed', text: '已完成' })
  })

  it('extracts local artifacts referenced in the final answer and ignores URLs/source links', () => {
    const text = [
      '随机抽到这张图片（`Pictures\\Clip@1x.png`，750×549）：',
      '',
      '![随机图片](<C:\\Users\\zxtech\\Pictures\\Clip@1x.png>)',
      '[报告](<D:\\proj\\out\\report.pdf>)',
      '[源码](D:\\proj\\src\\main.ts)',
      '![远程](https://example.com/a.png)',
      '![相对](images/diagram.png)',
    ].join('\n')
    expect(extractReferencedArtifactPaths(text)).toEqual([
      'C:\\Users\\zxtech\\Pictures\\Clip@1x.png',
      'D:\\proj\\out\\report.pdf',
      'images/diagram.png',
    ])
  })
})

describe('collectDeliverableFiles', () => {
  let dir = ''
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dsh-produced-files-'))
    await writeFile(join(dir, 'report.md'), '# report')
    await writeFile(join(dir, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    await writeFile(join(dir, 'main.ts'), 'export const x = 1')
    await writeFile(join(dir, 'huge.pdf'), Buffer.alloc(64))
  })
  afterAll(async () => { await rm(dir, { recursive: true, force: true }) })

  it('reads existing shareable files relative to cwd and skips code, missing and oversized files', async () => {
    const collected = await collectDeliverableFiles(
      ['report.md', 'shot.png', 'main.ts', 'missing.md', 'huge.pdf'],
      dir,
      { maxBytes: 32, maxTotalBytes: 128 },
    )
    expect(collected.files.map(file => file.fileName)).toEqual(['report.md', 'shot.png'])
    expect(collected.files[0]!.buffer.toString()).toBe('# report')
    expect(collected.files[0]!.image).toBe(false)
    expect(collected.files[1]!.image).toBe(true)
    expect(collected.skipped).toEqual([
      { path: join(dir, 'main.ts'), reason: 'not-shareable' },
      { path: join(dir, 'missing.md'), reason: 'missing-or-not-file' },
      { path: join(dir, 'huge.pdf'), reason: 'too-large' },
    ])
  })

  it('enforces the max files and total byte limits', async () => {
    const capped = await collectDeliverableFiles(['report.md', 'shot.png'], dir, { maxFiles: 1 })
    expect(capped.files.map(file => file.fileName)).toEqual(['report.md'])
    expect(capped.skipped).toEqual([{ path: join(dir, 'shot.png'), reason: 'max-files' }])

    const total = await collectDeliverableFiles(['report.md', 'shot.png'], dir, { maxTotalBytes: 8 })
    expect(total.files.map(file => file.fileName)).toEqual(['report.md'])
    expect(total.skipped).toEqual([{ path: join(dir, 'shot.png'), reason: 'total-limit' }])
  })
})
