import {
  MAX_ARRAY,
  MAX_DEPTH,
  MAX_OBJECT_KEYS,
  MAX_RAW,
  MAX_STRING,
  MAX_TRACEBACK,
  REDACTED,
  isSensitiveKey,
  redactText,
  sanitizeRaw,
  sanitizeTraceback,
} from './redact.js'

export const EVENT_MAX_BYTES = 32768
export const DEFAULT_MAX_BYTES = 5000000
export const DEFAULT_KEEP = 3
export const PROTECTED_EVENT_KEYS = new Set([
  'ts',
  'level',
  'event',
  'service',
  'pid',
  'requestId',
  'addonRequestId',
  'jobId',
  'instanceId',
])

export interface ClipResult {
  value: string
  truncated: boolean
  originalLength: number
}

export function truncationMarker(omittedChars: number): string {
  return `…[truncated ${Math.max(0, omittedChars)} chars]`
}

export function clipText(value: string, max: number): ClipResult {
  const originalLength = value.length
  if (originalLength <= max) return { value, truncated: false, originalLength }
  if (max <= 0) return { value: '', truncated: true, originalLength }
  let marker = truncationMarker(originalLength)
  if (marker.length >= max) {
    marker = '…' + marker
    marker = marker.slice(0, max)
  }
  const keep = Math.max(0, max - marker.length)
  return { value: value.slice(0, keep) + marker, truncated: true, originalLength }
}

export function sanitizeTracebackField(text: unknown, max = MAX_TRACEBACK): string {
  return sanitizeTraceback(text, max)
}

export interface BoundOptions {
  maxString?: number
  maxTraceback?: number
  maxRaw?: number
  maxDepth?: number
  maxArray?: number
  maxKeys?: number
}

export interface BoundResult {
  fields: Record<string, unknown>
  truncatedFields: string[]
  logPayloadTruncated: boolean
}

interface WalkState {
  truncated: boolean
  paths: string[]
}

function limitForLeaf(leaf: string, opts: BoundOptions): number {
  const lower = leaf.toLowerCase()
  if (lower.includes('stack') || lower.includes('traceback')) {
    return opts.maxTraceback ?? MAX_TRACEBACK
  }
  if (lower === 'raw') return opts.maxRaw ?? MAX_RAW
  return opts.maxString ?? MAX_STRING
}

function mark(state: WalkState, path: string): void {
  state.truncated = true
  if (path) state.paths.push(path)
}

function boundString(
  value: string,
  path: string,
  leaf: string,
  opts: BoundOptions,
  state: WalkState,
): string {
  if (isSensitiveKey(leaf)) return REDACTED
  const limit = limitForLeaf(leaf, opts)
  if (limit === (opts.maxTraceback ?? MAX_TRACEBACK) && /stack|traceback/i.test(leaf)) {
    const sanitized = sanitizeTraceback(value, limit)
    if (sanitized.length >= limit || sanitized.includes('truncated')) mark(state, path)
    if (redactText(value) !== value) mark(state, path)
    return sanitized
  }
  if (leaf.toLowerCase() === 'raw') {
    const sanitized = sanitizeRaw(value, limit)
    if (sanitized.length >= limit || sanitized.includes('truncated')) mark(state, path)
    if (redactText(value) !== value) mark(state, path)
    return sanitized
  }
  let text = redactText(value)
  if (text !== value) state.truncated = state.truncated || false
  if (text.length > limit) {
    text = clipText(text, limit).value
    mark(state, path)
  }
  return text
}

function boundValue(
  value: unknown,
  path: string,
  depth: number,
  seen: WeakSet<object>,
  opts: BoundOptions,
  state: WalkState,
): unknown {
  if (value === null || value === undefined) return value
  if (typeof value === 'string') {
    const leaf = path.split('.').pop() ?? ''
    return boundString(value, path, leaf, opts, state)
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'function' || typeof value === 'symbol') return String(value)
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Error) {
    const obj = { name: value.name, message: value.message, stack: value.stack ?? '' }
    return boundValue(obj, path, depth, seen, opts, state)
  }
  if (typeof value !== 'object') return String(value)
  if (seen.has(value)) {
    mark(state, path)
    return '[Circular]'
  }
  seen.add(value)
  const maxDepth = opts.maxDepth ?? MAX_DEPTH
  if (depth >= maxDepth) {
    mark(state, path)
    return '[MaxDepth]'
  }
  if (Array.isArray(value)) {
    const maxArray = opts.maxArray ?? MAX_ARRAY
    const out = value
      .slice(0, maxArray)
      .map((item, i) => boundValue(item, `${path}.${i}`, depth + 1, seen, opts, state))
    if (value.length > maxArray) {
      mark(state, path)
      out.push(truncationMarker(value.length - maxArray))
    }
    return out
  }
  const maxKeys = opts.maxKeys ?? MAX_OBJECT_KEYS
  const entries = Object.entries(value as Record<string, unknown>)
  const out: Record<string, unknown> = {}
  for (const [key, item] of entries.slice(0, maxKeys)) {
    const childPath = path ? `${path}.${key}` : key
    if (isSensitiveKey(key)) {
      if (item !== undefined) out[key] = REDACTED
      continue
    }
    const child = boundValue(item, childPath, depth + 1, seen, opts, state)
    if (child !== undefined) out[key] = child
  }
  if (entries.length > maxKeys) mark(state, path)
  return out
}

export function boundFields(fields: Record<string, unknown>, opts: BoundOptions = {}): BoundResult {
  const state: WalkState = { truncated: false, paths: [] }
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue
    if (isSensitiveKey(key)) {
      out[key] = REDACTED
      continue
    }
    out[key] = boundValue(value, key, 0, new WeakSet<object>(), opts, state)
  }
  const truncatedFields = [...new Set(state.paths)].sort()
  return {
    fields: out,
    truncatedFields,
    logPayloadTruncated: state.truncated || truncatedFields.length > 0,
  }
}

function byteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

function mergeTruncated(out: Record<string, unknown>, paths: string[]): void {
  const existing = Array.isArray(out.truncatedFields)
    ? (out.truncatedFields as unknown[]).filter((x): x is string => typeof x === 'string')
    : []
  out.truncatedFields = [...new Set([...existing, ...paths])].sort()
  out.log_payload_truncated = true
}

function compressLargeNonProtected(out: Record<string, unknown>): string[] {
  const paths: string[] = []
  for (const [key, value] of Object.entries(out)) {
    if (
      PROTECTED_EVENT_KEYS.has(key) ||
      key === 'truncatedFields' ||
      key === 'log_payload_truncated'
    )
      continue
    if (typeof value === 'string' && value.length > 256) {
      out[key] = clipText(value, 256).value
      paths.push(key)
    } else if (Array.isArray(value) && value.length > 8) {
      out[key] = value.slice(0, 8)
      paths.push(key)
    } else if (value && typeof value === 'object') {
      const serialized = byteLength(value)
      if (serialized > 1024) {
        out[key] = clipText(JSON.stringify(value), 512).value
        paths.push(key)
      }
    }
  }
  return paths
}

function dropUntilBudget(out: Record<string, unknown>, maxBytes: number): string[] {
  const dropped: string[] = []
  const candidates = Object.keys(out)
    .filter(
      (k) =>
        !PROTECTED_EVENT_KEYS.has(k) && k !== 'truncatedFields' && k !== 'log_payload_truncated',
    )
    .sort((a, b) => byteLength(out[b]) - byteLength(out[a]) || a.localeCompare(b))
  for (const key of candidates) {
    if (byteLength(out) <= maxBytes) break
    delete out[key]
    dropped.push(key)
  }
  return dropped
}

export function enforceEventBudget(
  event: Record<string, unknown>,
  maxBytes = EVENT_MAX_BYTES,
): Record<string, unknown> {
  const bounded = boundFields(event)
  const out: Record<string, unknown> = { ...bounded.fields }
  if (bounded.logPayloadTruncated) mergeTruncated(out, bounded.truncatedFields)
  if (byteLength(out) <= maxBytes) return out
  const compressed = compressLargeNonProtected(out)
  if (compressed.length) mergeTruncated(out, compressed)
  if (byteLength(out) <= maxBytes) return out
  const dropped = dropUntilBudget(out, maxBytes)
  if (dropped.length) mergeTruncated(out, dropped)
  if (byteLength(out) > maxBytes) {
    const minimal: Record<string, unknown> = {}
    for (const key of PROTECTED_EVENT_KEYS) if (key in out) minimal[key] = out[key]
    if (Array.isArray(out.truncatedFields)) minimal.truncatedFields = out.truncatedFields
    minimal.log_payload_truncated = true
    return minimal
  }
  return out
}
