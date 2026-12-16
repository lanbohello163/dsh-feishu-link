import { rmSync } from 'node:fs'

// tsup builds the host and client entries in parallel; clean once up front so
// neither build deletes the other's output.
rmSync(new URL('../lib', import.meta.url), { recursive: true, force: true })
