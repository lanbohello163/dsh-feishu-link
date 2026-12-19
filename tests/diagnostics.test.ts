import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { RecentLogBuffer, RotatingLogFile, captureLogger } from '../src/diagnostics.js'

describe('RotatingLogFile', () => {
  it('appends redacted log lines to disk and rotates to a single backup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-feishu-log-'))
    try {
      const path = join(dir, 'nested', 'bridge.log')
      const file = new RotatingLogFile(path, 300)
      const buffer = new RecentLogBuffer(5)
      const sink = { info() {}, warn() {}, error() {} }
      let warns = 0
      const logger = captureLogger(
        { info: sink.info, warn: (message: string) => { warns++; sink.warn() }, error: sink.error },
        buffer,
        entry => file.append(entry),
      )
      for (let i = 0; i < 12; i++) logger.warn(`feishu-bridge: warning ${i} ` + 'x'.repeat(80))

      const current = await readFile(path, 'utf8')
      const backup = await readFile(`${path}.1`, 'utf8')
      expect(current).toContain('warning 11')
      expect(backup).toContain('warning')
      expect((await stat(path)).size).toBeLessThanOrEqual(300)
      expect(warns).toBe(12)
      expect(buffer.list()).toHaveLength(5)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('never throws when the log path is unwritable', () => {
    const file = new RotatingLogFile(join(tmpdir(), 'bad\0dir', 'bridge.log'))
    expect(() => file.append({ at: 1, level: 'info', message: 'hello' })).not.toThrow()
  })
})
