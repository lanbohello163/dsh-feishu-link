import { readFile, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, normalize, resolve } from 'node:path'

/**
 * Files written by the Agent during a turn, found from DSH session events
 * (write / edit / apply_patch). DSH 0.4.0 and earlier record native calls as
 * `tool/call` with a JSON string `arguments`; DSH 0.4.1's default PTC mode
 * runs nested tools inside `run_code` and records them as settled
 * `tool/ptc-dispatch` events with object `arguments` (and no `turn`). Shell-
 * created files are not visible here; only files an explicit file-writing
 * tool touched are considered.
 */
export interface ProducedFileEventLike {
  type: string
  seq?: number
  data?: unknown
}

/** Tool names that create or modify a file identified by their arguments. */
const WRITE_TOOL_NAMES = new Set([
  'write', 'edit', 'apply_patch', 'write_file', 'edit_file', 'create_file',
  'multi_edit', 'replace_in_file', 'str_replace_editor',
])

/** Extensions considered shareable deliverables (documents, images, archives). */
const SHAREABLE_EXTENSIONS = new Set([
  // images
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp',
  // documents / office
  'md', 'txt', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'rtf',
  // web
  'html', 'htm', 'svg',
  // archives
  'zip',
])

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'])

/** Directories that never contain user-facing deliverables. */
const EXCLUDED_SEGMENTS = new Set([
  'node_modules', '.git', '.svn', '.hg', '.dsh-feishu-inbox', 'coverage', '.venv', 'venv', '__pycache__',
])

export const MAX_AUTO_SEND_FILES = 5
export const MAX_AUTO_SEND_FILE_BYTES = 10 * 1024 * 1024
export const MAX_AUTO_SEND_TOTAL_BYTES = 20 * 1024 * 1024

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined
}

/** Windows drive / UNC paths count as absolute on every platform (CI runs on Linux). */
function isAbsoluteLocalPath(value: string): boolean {
  if (isAbsolute(value)) return true
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\[^\\]+\\[^\\]+/.test(value)
}

/** True when a path looks like a shareable deliverable rather than source code/config. */
export function isShareableArtifact(filePath: string): boolean {
  const segments = filePath.replace(/\\/g, '/').split('/').filter(Boolean)
  const name = segments[segments.length - 1] ?? ''
  if (segments.some(segment => EXCLUDED_SEGMENTS.has(segment))) return false
  if (name.startsWith('.')) return false
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return false
  const extension = name.slice(dot + 1).toLowerCase()
  return SHAREABLE_EXTENSIONS.has(extension)
}

/** True for image extensions that should be sent with Feishu's image message type. */
export function isImageArtifact(filePath: string): boolean {
  const extension = extname(filePath).slice(1).toLowerCase()
  return IMAGE_EXTENSIONS.has(extension)
}

function extractPatchPaths(patch: string): string[] {
  const paths: string[] = []
  const pattern = /^\*\*\* (?:Add|Update) File: (.+)$|^\*\*\* Move to: (.+)$/gm
  for (const match of patch.matchAll(pattern)) {
    const candidate = (match[1] ?? match[2])?.trim()
    if (candidate !== undefined && candidate.length > 0) paths.push(candidate)
  }
  return paths
}

/**
 * Parse write-tool arguments from a native `tool/call` or a settled PTC
 * `tool/ptc-dispatch`. PTC events have no `turn`; when a turn filter is
 * requested, attribute them through their parent `run_code` call when known.
 */
function writeToolArguments(
  event: ProducedFileEventLike,
  callTurns: ReadonlyMap<string, number>,
  turn: number | undefined,
): Record<string, unknown> | undefined {
  if (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch') return undefined
  const data = asRecord(event.data)
  if (data === undefined || typeof data.name !== 'string') return undefined
  if (!WRITE_TOOL_NAMES.has(data.name.toLowerCase())) return undefined
  if (event.type === 'tool/call') {
    if (typeof data.arguments !== 'string') return undefined
    if (turn !== undefined && typeof data.turn === 'number' && data.turn !== turn) return undefined
    try {
      return asRecord(JSON.parse(data.arguments))
    } catch {
      return undefined
    }
  }
  // Only settled sub-calls count: a failed or merely started write produced no file.
  if (data.isError === true) return undefined
  if (turn !== undefined) {
    const parentCallId = typeof data.parentCallId === 'string' ? data.parentCallId : undefined
    const parentTurn = parentCallId === undefined ? undefined : callTurns.get(parentCallId)
    if (parentTurn !== undefined && parentTurn !== turn) return undefined
  }
  if (typeof data.arguments === 'string') {
    try {
      return asRecord(JSON.parse(data.arguments))
    } catch {
      return undefined
    }
  }
  return asRecord(data.arguments)
}

/**
 * Extract candidate file paths produced by write/edit/apply_patch tool calls
 * from session events (native `tool/call` and PTC nested `tool/ptc-dispatch`,
 * optionally restricted to events after baselineSeq and to one turn). Results
 * are de-duplicated and filtered to shareable types.
 */
export function extractProducedFilePaths(
  events: readonly ProducedFileEventLike[],
  options: { baselineSeq?: number; turn?: number } = {},
): string[] {
  const baseline = options.baselineSeq ?? -1
  const turn = options.turn
  const seen = new Set<string>()
  const result: string[] = []
  const add = (value: unknown): void => {
    if (typeof value !== 'string') return
    const trimmed = value.trim()
    if (trimmed.length === 0 || seen.has(trimmed)) return
    seen.add(trimmed)
    if (isShareableArtifact(trimmed)) result.push(trimmed)
  }
  const callTurns = new Map<string, number>()
  for (const event of events) {
    if (event.type !== 'tool/call') continue
    const data = asRecord(event.data)
    if (data === undefined || typeof data.callId !== 'string' || typeof data.turn !== 'number') continue
    callTurns.set(data.callId, data.turn)
  }
  for (const event of events) {
    if (event.type !== 'tool/call' && event.type !== 'tool/ptc-dispatch') continue
    if (typeof event.seq === 'number' && event.seq <= baseline) continue
    const args = writeToolArguments(event, callTurns, turn)
    if (args === undefined) continue
    for (const key of ['file_path', 'filePath', 'path', 'filename', 'target_file']) add(args[key])
    if (typeof args.input === 'string' && args.input.includes('*** ')) {
      for (const path of extractPatchPaths(args.input)) add(path)
    }
  }
  return result
}

/**
 * Extract local artifact paths the Agent referenced in its final answer:
 * markdown images (`![alt](<C:\path\image.png>)`) and markdown links to
 * absolute shareable files (`[report](<C:\path\report.pdf>)`). HTTP(S) URLs,
 * data URLs and non-shareable paths are ignored.
 */
export function extractReferencedArtifactPaths(text: string): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  const add = (value: string): void => {
    if (value.length === 0 || seen.has(value)) return
    if (!isShareableArtifact(value)) return
    seen.add(value)
    result.push(value)
  }
  const pattern = /(!?)\[([^\]]*)\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g
  for (const match of text.matchAll(pattern)) {
    const isImage = match[1] === '!'
    let target = (match[3] ?? match[4] ?? '').trim()
    if (target.length === 0) continue
    if (/^(?:https?:|data:|mailto:)/i.test(target)) continue
    if (target.toLowerCase().startsWith('file://')) {
      try { target = decodeURIComponent(new URL(target).pathname).replace(/^\/([A-Za-z]:)/, '$1') } catch { continue }
    }
    // Bare links to relative files are too ambiguous (often source/docs references);
    // images and absolute local file links are explicit enough to send.
    if (!isImage && !isAbsoluteLocalPath(target)) continue
    add(target)
  }
  return result
}

export interface DeliverableFile {
  path: string
  fileName: string
  buffer: Buffer
  /** Send with the image message type (falls back to file when unavailable). */
  image: boolean
}

export interface SkippedProducedFile {
  path: string
  reason: 'duplicate' | 'not-shareable' | 'missing-or-not-file' | 'empty' | 'too-large' | 'total-limit' | 'max-files'
}

export interface CollectedProducedFiles {
  files: DeliverableFile[]
  skipped: SkippedProducedFile[]
}

export interface CollectProducedFilesOptions {
  maxFiles?: number
  maxBytes?: number
  maxTotalBytes?: number
}

/**
 * Resolve candidate paths against cwd, keep existing shareable files within
 * the count/byte limits, and read them into memory for upload.
 */
export async function collectDeliverableFiles(
  candidates: readonly string[],
  cwd: string,
  options: CollectProducedFilesOptions = {},
): Promise<CollectedProducedFiles> {
  const maxFiles = options.maxFiles ?? MAX_AUTO_SEND_FILES
  const maxBytes = options.maxBytes ?? MAX_AUTO_SEND_FILE_BYTES
  const maxTotalBytes = options.maxTotalBytes ?? MAX_AUTO_SEND_TOTAL_BYTES
  const files: DeliverableFile[] = []
  const skipped: SkippedProducedFile[] = []
  const seen = new Set<string>()
  let totalBytes = 0
  for (const candidate of candidates) {
    const absolute = normalize(isAbsolute(candidate) ? candidate : resolve(cwd, candidate))
    if (seen.has(absolute)) {
      skipped.push({ path: absolute, reason: 'duplicate' })
      continue
    }
    seen.add(absolute)
    if (!isShareableArtifact(absolute)) {
      skipped.push({ path: absolute, reason: 'not-shareable' })
      continue
    }
    if (files.length >= maxFiles) {
      skipped.push({ path: absolute, reason: 'max-files' })
      continue
    }
    try {
      const info = await stat(absolute)
      if (!info.isFile()) {
        skipped.push({ path: absolute, reason: 'missing-or-not-file' })
        continue
      }
      if (info.size === 0) {
        skipped.push({ path: absolute, reason: 'empty' })
        continue
      }
      if (info.size > maxBytes) {
        skipped.push({ path: absolute, reason: 'too-large' })
        continue
      }
      if (totalBytes + info.size > maxTotalBytes) {
        skipped.push({ path: absolute, reason: 'total-limit' })
        continue
      }
      const buffer = await readFile(absolute)
      files.push({
        path: absolute,
        fileName: basename(absolute),
        buffer,
        image: isImageArtifact(absolute),
      })
      totalBytes += info.size
    } catch {
      skipped.push({ path: absolute, reason: 'missing-or-not-file' })
    }
  }
  return { files, skipped }
}
