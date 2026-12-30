import fs from 'node:fs'
import path from 'node:path'
import { enforceEventBudget, clipText } from '#shared/observability/bound.js'
import { redactText } from '#shared/observability/redact.js'
import { sanitizeDiagnosticsValue } from './sanitize.js'

export interface TailRead {
  ok: boolean
  error?: string
  text: string
  /** File size at read time. */
  originalBytes: number
  /** Bytes actually read from the source file (bounded tail). */
  bytesRead: number
  truncated: boolean
  mtimeMs: number | null
}

function utf8TailSlice(buf: Buffer, maxBytes: number): Buffer {
  if (buf.length <= maxBytes) return buf
  let start = buf.length - maxBytes
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++
  return buf.subarray(start)
}

export function clipUtf8Tail(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return text
  return utf8TailSlice(buf, maxBytes).toString('utf8')
}

export function readTailFile(file: string, maxBytes: number): TailRead {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile()) {
      return {
        ok: false,
        error: 'not a regular file',
        text: '',
        originalBytes: 0,
        bytesRead: 0,
        truncated: false,
        mtimeMs: stat.mtimeMs,
      }
    }
    if (stat.size <= maxBytes) {
      const buf = fs.readFileSync(file)
      const text = buf.toString('utf8')
      return {
        ok: true,
        text,
        originalBytes: stat.size,
        bytesRead: buf.length,
        truncated: false,
        mtimeMs: stat.mtimeMs,
      }
    }
    const fd = fs.openSync(file, 'r')
    try {
      const buf = Buffer.allocUnsafe(maxBytes)
      const n = fs.readSync(fd, buf, 0, maxBytes, Math.max(0, stat.size - maxBytes))
      const slice = utf8TailSlice(buf.subarray(0, n), maxBytes)
      return {
        ok: true,
        text: slice.toString('utf8'),
        originalBytes: stat.size,
        bytesRead: slice.length,
        truncated: true,
        mtimeMs: stat.mtimeMs,
      }
    } finally {
      fs.closeSync(fd)
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      text: '',
      originalBytes: 0,
      bytesRead: 0,
      truncated: false,
      mtimeMs: null,
    }
  }
}

export function tailLines(read: TailRead): string[] {
  const lines = read.text.split(/\r?\n/)
  if (read.truncated && lines.length > 0) lines.shift()
  return lines.filter((line) => line.length > 0)
}

export function clipRawTail(text: string, maxBytes: number): string {
  const redacted = redactText(text)
  return clipUtf8Tail(redacted, maxBytes)
}

export function boundRawTail(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const redacted = redactText(text)
  const clipped = clipUtf8Tail(redacted, maxBytes)
  return { text: clipped, truncated: Buffer.byteLength(redacted, 'utf8') > maxBytes }
}

export interface SanitizedJsonLineMeta {
  line: string
  truncated: boolean
  truncatedFields: string[]
  truncatedReasons: string[]
  redactedFields: string[]
}

function sourceTruncationFlag(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (record.log_payload_truncated === true || record.args_truncated === true) return true
  return (
    Array.isArray(record.truncatedFields) &&
    record.truncatedFields.some((field) => typeof field === 'string')
  )
}

export function sanitizeJsonLineWithMeta(line: string): SanitizedJsonLineMeta {
  try {
    const parsed = JSON.parse(line) as unknown
    const sanitized = sanitizeDiagnosticsValue(parsed)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const sourceTruncated = sourceTruncationFlag(parsed)
      const bounded = enforceEventBudget(sanitized.value as Record<string, unknown>)
      const boundedFields = Array.isArray(bounded.truncatedFields)
        ? bounded.truncatedFields.filter((field): field is string => typeof field === 'string')
        : []
      const boundedTruncated = Boolean(bounded.log_payload_truncated)
      const changedByBudget = JSON.stringify(bounded) !== JSON.stringify(sanitized.value)
      const reasons = new Set(sanitized.truncatedReasons)
      if (sourceTruncated) reasons.add('source_payload_truncated')
      if (changedByBudget) reasons.add('event_budget')
      const truncated =
        sanitized.truncated || sourceTruncated || boundedTruncated || changedByBudget
      if (truncated && reasons.size === 0) reasons.add('event_budget')
      return {
        line: JSON.stringify(bounded),
        truncated,
        truncatedFields: [...new Set([...sanitized.truncatedFields, ...boundedFields])].sort(),
        truncatedReasons: [...reasons].sort(),
        redactedFields: sanitized.redactedFields,
      }
    }
    return {
      line: JSON.stringify(sanitized.value),
      truncated: sanitized.truncated,
      truncatedFields: sanitized.truncatedFields,
      truncatedReasons: sanitized.truncatedReasons,
      redactedFields: sanitized.redactedFields,
    }
  } catch {
    const redacted = redactText(line)
    const clipped = clipText(redacted, 8192)
    return {
      line: clipped.value,
      truncated: clipped.truncated,
      truncatedFields: [],
      truncatedReasons: clipped.truncated ? ['max_string_chars'] : [],
      redactedFields: [],
    }
  }
}

export function sanitizeJsonLine(line: string): string {
  return sanitizeJsonLineWithMeta(line).line
}

/** Keep the newest tail of already-serialized lines within maxBytes. */
export function joinBoundedLines(
  lines: string[],
  maxBytes: number,
): { text: string; trimmed: boolean } {
  if (!lines.length) return { text: '', trimmed: false }
  const joined = lines.join('\n') + '\n'
  if (Buffer.byteLength(joined, 'utf8') <= maxBytes) return { text: joined, trimmed: false }
  const kept: string[] = []
  let total = 0
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]
    const size = Buffer.byteLength(line, 'utf8') + 1
    if (total + size > maxBytes) break
    kept.push(line)
    total += size
  }
  if (kept.length) {
    kept.reverse()
    return { text: kept.join('\n') + '\n', trimmed: true }
  }
  const last = lines[lines.length - 1]
  const clipped = clipUtf8Tail(last, Math.max(0, maxBytes - 1))
  return { text: clipped + '\n', trimmed: true }
}

export function safeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+$/, '_')
  return cleaned || '_'
}

export function isoFromMs(ms: number | null | undefined): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null
  try {
    return new Date(ms).toISOString()
  } catch {
    return null
  }
}

export function joinOutputPath(...segments: string[]): string {
  return segments.map((s) => safeSegment(s)).join('/')
}

export function resolveOutPath(out: string, outputFile: string): string {
  const parts = outputFile.split('/').map(safeSegment)
  return path.join(out, ...parts)
}
