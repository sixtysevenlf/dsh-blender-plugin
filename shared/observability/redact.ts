export const REDACTED = '[REDACTED]'
export const MAX_STRING = 8192
export const MAX_TRACEBACK = 4000
export const MAX_RAW = 512
export const MAX_DEPTH = 8
export const MAX_ARRAY = 50
export const MAX_OBJECT_KEYS = 100

const SENSITIVE_KEYS = new Set([
  'authorization',
  'proxyauthorization',
  'cookie',
  'setcookie',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'authtoken',
  'apikey',
  'secret',
  'clientsecret',
  'password',
  'passwd',
  'pwd',
  'privatekey',
  'credential',
  'credentials',
  'accesskey',
])

const TEXT_KEY_WORDS =
  'authorization|proxyauthorization|cookie|set-cookie|token|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|secret|client[_-]?secret|password|passwd|private[_-]?key|credentials?|access[_-]?key'

export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '')
}

export function isSensitiveKey(key: string): boolean {
  const normalized = normalizeKey(key)
  if (!normalized) return false
  if (SENSITIVE_KEYS.has(normalized)) return true
  for (const sensitive of SENSITIVE_KEYS) {
    if (normalized.endsWith(sensitive) && normalized.length > sensitive.length) return true
  }
  return false
}

function isSensitiveTextKey(key: string): boolean {
  const normalized = normalizeKey(key)
  if (SENSITIVE_KEYS.has(normalized)) return true
  return (
    normalized.endsWith('token') ||
    normalized.endsWith('password') ||
    normalized.endsWith('secret') ||
    normalized.endsWith('apikey')
  )
}

function replaceQuoted(text: string): string {
  const re = new RegExp(`(["'])(${TEXT_KEY_WORDS})\\1(\\s*:\\s*)(["'])(.*?)\\4`, 'gi')
  return text.replace(
    re,
    (_m, q: string, key: string, sep: string, q2: string) =>
      `${q}${key}${q}${sep}${q2}${REDACTED}${q2}`,
  )
}

function replacePlain(text: string): string {
  const re = new RegExp(
    `(^|[^A-Za-z0-9_])(${TEXT_KEY_WORDS})(\\s*[=:]\\s*)("?)([^"'\\s,;&]+)`,
    'gi',
  )
  return text.replace(
    re,
    (_m, prefix: string, key: string, sep: string, quote: string) =>
      `${prefix}${key}${sep}${quote}${REDACTED}`,
  )
}

export function redactText(input: unknown): string {
  let text = typeof input === 'string' ? input : String(input ?? '')
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`)
  text = text.replace(/\bsk-[A-Za-z0-9_-]{6,}\b/g, REDACTED)
  text = text.replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]*@/gi, `$1${REDACTED}@`)
  text = replaceQuoted(text)
  text = replacePlain(text)
  return text
}

function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const marker = `…[truncated ${text.length - Math.max(0, max - 24)} chars]`
  const keep = Math.max(0, max - marker.length)
  return text.slice(0, keep) + marker
}

export function sanitizeTraceback(input: unknown, max = MAX_TRACEBACK): string {
  const redacted = redactText(input)
  if (redacted.length <= max) return redacted
  const lines = redacted.split(/\r?\n/)
  let last = ''
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trim()) {
      last = lines[i].trim()
      break
    }
  }
  const exceptionLike =
    /(?:^|[\s.])(?:[A-Za-z_][A-Za-z0-9_.]*)?(?:Error|Exception|Warning|Interrupt|Exit)(?::|\b)/.test(
      last,
    )
  if (last && exceptionLike && last.length < Math.floor(max / 2)) {
    const omitted = redacted.length - last.length
    const marker = `\n…[truncated ${omitted} chars]`
    const headLen = Math.max(0, max - last.length - marker.length - 1)
    const head = redacted.slice(0, headLen).replace(/\s+$/, '')
    return clip(`${head}${marker}\n${last}`, max)
  }
  return clip(redacted, max)
}

export interface RedactOptions {
  maxString?: number
  maxDepth?: number
  maxArray?: number
  maxKeys?: number
  maxTraceback?: number
  maxRaw?: number
}

export interface SanitizedValue {
  value: unknown
  truncated: boolean
  truncatedFields: string[]
}

function walk(
  value: unknown,
  path: string,
  depth: number,
  seen: WeakSet<object>,
  opts: RedactOptions,
  state: SanitizedValue,
): unknown {
  const maxDepth = opts.maxDepth ?? MAX_DEPTH
  const maxArray = opts.maxArray ?? MAX_ARRAY
  const maxKeys = opts.maxKeys ?? MAX_OBJECT_KEYS
  const maxString = opts.maxString ?? MAX_STRING
  const maxTraceback = opts.maxTraceback ?? MAX_TRACEBACK
  const maxRaw = opts.maxRaw ?? MAX_RAW
  if (value === null || value === undefined) return value
  const type = typeof value
  if (type === 'string') {
    let text = redactText(value as string)
    const leaf = path.split('.').pop() ?? ''
    const limit = /stack|traceback/i.test(leaf)
      ? maxTraceback
      : leaf.toLowerCase() === 'raw'
        ? maxRaw
        : maxString
    if (text.length > limit) {
      text = /stack|traceback/i.test(leaf) ? sanitizeTraceback(text, limit) : clip(text, limit)
      state.truncated = true
      state.truncatedFields.push(path)
    }
    return text
  }
  if (type === 'number' || type === 'boolean' || type === 'bigint') return value
  if (type === 'symbol' || type === 'function') return String(value)
  if (value instanceof Date) return value.toISOString()
  if (value instanceof Error) {
    if (seen.has(value)) return '[Circular]'
    seen.add(value)
    return {
      name: value.name,
      message: redactText(value.message),
      stack: sanitizeTraceback(value.stack ?? '', maxTraceback),
    }
  }
  if (type !== 'object') return String(value)
  const obj = value as Record<string, unknown>
  if (seen.has(obj)) {
    state.truncated = true
    state.truncatedFields.push(path)
    return '[Circular]'
  }
  seen.add(obj)
  if (depth >= maxDepth) {
    state.truncated = true
    state.truncatedFields.push(path)
    return '[MaxDepth]'
  }
  if (Array.isArray(value)) {
    const out = value
      .slice(0, maxArray)
      .map((item, index) => walk(item, `${path}.${index}`, depth + 1, seen, opts, state))
    if (value.length > maxArray) {
      out.push(`…[truncated ${value.length - maxArray} items]`)
      state.truncated = true
      state.truncatedFields.push(path)
    }
    return out
  }
  const out: Record<string, unknown> = {}
  const entries = Object.entries(obj)
  for (const [key, item] of entries.slice(0, maxKeys)) {
    const childPath = path ? `${path}.${key}` : key
    if (isSensitiveKey(key)) {
      if (item !== undefined) out[key] = REDACTED
      continue
    }
    const child = walk(item, childPath, depth + 1, seen, opts, state)
    if (child !== undefined) out[key] = child
  }
  if (entries.length > maxKeys) {
    state.truncated = true
    state.truncatedFields.push(path)
  }
  return out
}

export function redactValue(value: unknown, opts: RedactOptions = {}): unknown {
  const state: SanitizedValue = { value: undefined, truncated: false, truncatedFields: [] }
  const out = walk(value, '', 0, new WeakSet<object>(), opts, state)
  return out
}

export function sanitizeValueWithMeta(
  value: unknown,
  opts: RedactOptions = {},
  rootPath = '',
): SanitizedValue {
  const state: SanitizedValue = { value: undefined, truncated: false, truncatedFields: [] }
  state.value = walk(value, rootPath, 0, new WeakSet<object>(), opts, state)
  return state
}

export function sanitizeRaw(text: unknown, max = MAX_RAW): string {
  return clip(redactText(text), max)
}

export function isSensitiveTextKeyName(key: string): boolean {
  return isSensitiveTextKey(key)
}
