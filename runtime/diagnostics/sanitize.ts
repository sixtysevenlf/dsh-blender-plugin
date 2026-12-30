import {
  MAX_ARRAY,
  MAX_DEPTH,
  MAX_OBJECT_KEYS,
  MAX_RAW,
  MAX_STRING,
  MAX_TRACEBACK,
  REDACTED,
  isSensitiveKey,
  normalizeKey,
  redactText,
  sanitizeTraceback,
} from '#shared/observability/redact.js'

/** Structured bounds used by collect evidence; arrays keep the newest tail. */
export const DIAGNOSTICS_STRUCTURED_POLICY = Object.freeze({
  maxArrayItems: MAX_ARRAY,
  arrayOverflow: 'keep-newest',
  maxObjectKeys: MAX_OBJECT_KEYS,
  maxDepth: MAX_DEPTH,
  maxStringChars: MAX_STRING,
  maxTracebackChars: MAX_TRACEBACK,
  maxRawChars: MAX_RAW,
  scriptFields: 'redacted',
})

export interface DiagnosticsSanitizeResult {
  value: unknown
  truncated: boolean
  truncatedFields: string[]
  truncatedReasons: string[]
  redactedFields: string[]
}

interface SanitizeState {
  truncated: boolean
  truncatedFields: Set<string>
  truncatedReasons: Set<string>
  redactedFields: Set<string>
}

function isScriptKey(key: string): boolean {
  const normalized = normalizeKey(key)
  return (
    normalized === 'script' ||
    normalized.endsWith('script') ||
    normalized.endsWith('scripttext') ||
    normalized.endsWith('scriptbody') ||
    normalized.endsWith('scriptcontent')
  )
}

function fieldPath(path: string): string {
  return path || '$'
}

function noteTruncation(state: SanitizeState, path: string, reason: string): void {
  state.truncated = true
  state.truncatedFields.add(fieldPath(path))
  state.truncatedReasons.add(reason)
}

function noteRedaction(state: SanitizeState, path: string): void {
  state.redactedFields.add(fieldPath(path))
}

function clipString(text: string, max: number): string {
  if (text.length <= max) return text
  const marker = `…[truncated ${text.length - Math.max(0, max - 24)} chars]`
  const keep = Math.max(0, max - marker.length)
  return text.slice(0, keep) + marker
}

function sanitizeString(value: string, key: string, path: string, state: SanitizeState): string {
  const redacted = redactText(value)
  const isTraceback = /stack|traceback/i.test(key)
  const limit = isTraceback ? MAX_TRACEBACK : key.toLowerCase() === 'raw' ? MAX_RAW : MAX_STRING
  if (redacted.length <= limit) return redacted
  noteTruncation(
    state,
    path,
    isTraceback
      ? 'max_traceback_chars'
      : key.toLowerCase() === 'raw'
        ? 'max_raw_chars'
        : 'max_string_chars',
  )
  return isTraceback ? sanitizeTraceback(redacted, limit) : clipString(redacted, limit)
}

function sanitizeArray(
  input: unknown[],
  path: string,
  depth: number,
  seen: WeakSet<object>,
  state: SanitizeState,
): unknown[] {
  const omitted = Math.max(0, input.length - MAX_ARRAY)
  const kept = omitted > 0 ? input.slice(-MAX_ARRAY) : input
  const out: unknown[] = []
  if (omitted > 0) {
    noteTruncation(state, path, 'max_array_items')
    out.push(`…[truncated ${omitted} items]`)
  }
  const offset = omitted > 0 ? 1 : 0
  for (let i = 0; i < kept.length; i++) {
    // Paths use output coordinates (after the placeholder at index 0), so
    // manifest fields resolve directly against the serialized evidence.
    const outputIndex = i + offset
    const childPath = path ? `${path}.${outputIndex}` : String(outputIndex)
    out.push(sanitizeNode(kept[i], childPath, depth + 1, '', seen, state))
  }
  return out
}

function sanitizeObject(
  obj: Record<string, unknown>,
  path: string,
  depth: number,
  seen: WeakSet<object>,
  state: SanitizeState,
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const entries = Object.entries(obj)
  for (const [key, item] of entries.slice(0, MAX_OBJECT_KEYS)) {
    const childPath = path ? `${path}.${key}` : key
    if (isSensitiveKey(key)) {
      if (item !== undefined) {
        out[key] = REDACTED
        noteRedaction(state, childPath)
      }
      continue
    }
    if (isScriptKey(key)) {
      if (item !== undefined) {
        out[key] = REDACTED
        noteRedaction(state, childPath)
      }
      continue
    }
    const child = sanitizeNode(item, childPath, depth + 1, key, seen, state)
    if (child !== undefined) out[key] = child
  }
  if (entries.length > MAX_OBJECT_KEYS) noteTruncation(state, path, 'max_object_keys')
  return out
}

function sanitizeNode(
  value: unknown,
  path: string,
  depth: number,
  key: string,
  seen: WeakSet<object>,
  state: SanitizeState,
): unknown {
  if (value === null || value === undefined) return value
  const type = typeof value
  if (type === 'string') return sanitizeString(value as string, key, path, state)
  if (type === 'number' || type === 'boolean') return value
  if (type === 'bigint' || type === 'symbol' || type === 'function') return String(value)
  if (type !== 'object') return String(value)
  if (seen.has(value as object)) {
    noteTruncation(state, path, 'circular_reference')
    return '[Circular]'
  }
  seen.add(value as object)
  if (depth >= MAX_DEPTH) {
    noteTruncation(state, path, 'max_depth')
    return '[MaxDepth]'
  }
  if (Array.isArray(value)) return sanitizeArray(value, path, depth, seen, state)
  return sanitizeObject(value as Record<string, unknown>, path, depth, seen, state)
}

/** Sanitize parsed JSON for collect, returning bounded/redacted value + audit metadata. */
export function sanitizeDiagnosticsValue(value: unknown): DiagnosticsSanitizeResult {
  const state: SanitizeState = {
    truncated: false,
    truncatedFields: new Set(),
    truncatedReasons: new Set(),
    redactedFields: new Set(),
  }
  const sanitized = sanitizeNode(value, '', 0, '', new WeakSet<object>(), state)
  return {
    value: sanitized,
    truncated: state.truncated,
    truncatedFields: [...state.truncatedFields].sort(),
    truncatedReasons: [...state.truncatedReasons].sort(),
    redactedFields: [...state.redactedFields].sort(),
  }
}
