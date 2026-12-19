import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Keep plugin log/report files produced by tests out of the real ~/.dsh.
process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'dsh-feishu-link-tests-'))
