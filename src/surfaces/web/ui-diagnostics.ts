/** Browser-side bounded UI error reporting via the existing /dsh-blender RPC. */
export type UiRpc = (channel: string, endpoint: string, payload: unknown) => Promise<unknown>
export type UiErrorPhase = 'render' | 'event' | 'rpc' | 'unhandled' | 'promise'
export const UI_ERROR_PHASES: readonly UiErrorPhase[] = [
  'render',
  'event',
  'rpc',
  'unhandled',
  'promise',
]
const PHASE_SET = new Set<string>(UI_ERROR_PHASES)
const UI_EVENT_MAX_BYTES = 16384
const REQUEST_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/

const SECRET_WORDS =
  'authorization|proxyauthorization|cookie|set-cookie|token|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|secret|client[_-]?secret|password|passwd|private[_-]?key|credentials?|access[_-]?key'

export interface UiErrorInput {
  view: string
  action: string
  phase?: UiErrorPhase
  errorName?: string
  message?: string
  stack?: string
  clientRequestId?: string
  /** Optional thrown value convenience for callers; never sent as DOM/input. */
  error?: unknown
}

export interface UiReportResult {
  requestId: string
  logged: boolean
  reason?: 'rpc_unavailable' | 'report_failed' | 'deduped' | 'rate_limited'
}

export type UiEventLike = unknown
export interface UiListenerTarget {
  addEventListener(type: string, listener: (event: UiEventLike) => void): unknown
  removeEventListener(type: string, listener: (event: UiEventLike) => void): unknown
}

export interface UiDiagnosticsDeps {
  getRpc: () => UiRpc | null
  now?: () => number
  dedupeWindowMs?: number
  uuid?: () => string
  target?: UiListenerTarget | null
  notify?: (text: string) => void
}

export interface UiDiagnostics {
  createRequestId(): string
  reportUiError(input: UiErrorInput): Promise<UiReportResult>
  installGlobalErrorHandlers(): () => void
  dispose(): void
  setNotify?(notify: ((text: string) => void) | null): void
}

function clipText(value: string, max: number): string {
  if (value.length <= max) return value
  const marker = `…[truncated ${value.length - Math.max(0, max - 24)} chars]`
  const keep = Math.max(0, max - marker.length)
  return value.slice(0, keep) + marker
}

function redactText(value: unknown): string {
  let text = typeof value === 'string' ? value : String(value ?? '')
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
  text = text.replace(/\bsk-[A-Za-z0-9_-]{6,}\b/g, '[REDACTED]')
  text = text.replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]*@/gi, '$1[REDACTED]@')
  const quoted = new RegExp(`(["'])(${SECRET_WORDS})\\1(\\s*:\\s*)(["'])(.*?)\\4`, 'gi')
  text = text.replace(quoted, (_m, q, key, sep, q2) => `${q}${key}${q}${sep}${q2}[REDACTED]${q2}`)
  const plain = new RegExp(
    `(^|[^A-Za-z0-9_])(${SECRET_WORDS})(\\s*[=:]\\s*)("?)([^"'\\s,;&]+)`,
    'gi',
  )
  text = text.replace(
    plain,
    (_m, prefix, key, sep, quote) => `${prefix}${key}${sep}${quote}[REDACTED]`,
  )
  return text
}

function sanitizeStack(value: unknown, max = 4000): string {
  const redacted = redactText(value)
  if (redacted.length <= max) return redacted
  const lines = redacted.split(/\r?\n/)
  let last = ''
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].trim()) {
      last = lines[i].trim()
      break
    }
  }
  const excLike =
    /(?:^|[\s.])(?:[A-Za-z_][A-Za-z0-9_.]*)?(?:Error|Exception|Warning|Interrupt|Exit)(?::|\b)/.test(
      last,
    )
  if (last && excLike && last.length < Math.floor(max / 2)) {
    const marker = `\n…[truncated ${redacted.length - last.length} chars]`
    const headLen = Math.max(0, max - last.length - marker.length - 1)
    return clipText(redacted.slice(0, headLen).replace(/\s+$/, '') + marker + '\n' + last, max)
  }
  return clipText(redacted, max)
}

function safeString(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  try {
    return String(value)
  } catch {
    return ''
  }
}

function defaultUuid(): string {
  const c = (
    globalThis as unknown as {
      crypto?: { randomUUID?: () => string; getRandomValues?: (a: Uint8Array) => Uint8Array }
    }
  ).crypto
  try {
    if (c && typeof c.randomUUID === 'function') return String(c.randomUUID())
  } catch {
    /* fall through */
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = Math.floor(Math.random() * 16)
    const v = ch === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

function normalizeMessage(message: string): string {
  return redactText(message)
    .replace(/\breq-[A-Za-z0-9._:-]+/g, '<id>')
    .replace(/\bui-[A-Za-z0-9._:-]+/g, '<id>')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>')
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?/g, '<ts>')
    .replace(/\b\d{10,13}\b/g, '<ts>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 512)
}

function encoderBytes(value: string): number {
  try {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(value).length
  } catch {
    /* fall through */
  }
  let bytes = 0
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3
  }
  return bytes
}

function fitPayload(payload: Record<string, unknown>): Record<string, unknown> {
  let text = JSON.stringify(payload)
  if (encoderBytes(text) <= UI_EVENT_MAX_BYTES) return payload
  let stack = typeof payload.stack === 'string' ? payload.stack : ''
  let message = typeof payload.message === 'string' ? payload.message : ''
  while (encoderBytes(text) > UI_EVENT_MAX_BYTES && stack.length > 0) {
    stack = clipText(stack, Math.max(0, Math.floor(stack.length / 2) - 1))
    text = JSON.stringify({ ...payload, stack })
  }
  const next = { ...payload, stack }
  if (encoderBytes(JSON.stringify(next)) <= UI_EVENT_MAX_BYTES) return next
  while (
    encoderBytes(JSON.stringify({ ...next, message })) > UI_EVENT_MAX_BYTES &&
    message.length > 0
  ) {
    message = clipText(message, Math.max(0, Math.floor(message.length / 2) - 1))
  }
  return { ...next, message }
}

function errNameOf(error: unknown): string {
  if (error && typeof error === 'object' && 'name' in error) {
    return safeString((error as { name?: unknown }).name) || 'Error'
  }
  return 'Error'
}

function errMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object' && 'message' in error) {
    return safeString((error as { message?: unknown }).message)
  }
  return safeString(error) || 'Unknown error'
}

function errStackOf(error: unknown): string {
  if (error instanceof Error && typeof error.stack === 'string') return error.stack
  if (error && typeof error === 'object' && 'stack' in error) {
    return safeString((error as { stack?: unknown }).stack)
  }
  return ''
}

export function isValidUiRequestId(value: unknown): value is string {
  return typeof value === 'string' && REQUEST_ID_RE.test(value)
}

export function extractUiRequestId(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null
  const obj = value as Record<string, unknown>
  const candidates: unknown[] = [
    obj.clientRequestId,
    obj.requestId,
    obj.details && typeof obj.details === 'object'
      ? (obj.details as Record<string, unknown>).requestId
      : undefined,
    obj.error && typeof obj.error === 'object'
      ? (obj.error as Record<string, unknown>).details &&
        typeof (obj.error as Record<string, unknown>).details === 'object'
        ? ((obj.error as Record<string, unknown>).details as Record<string, unknown>).requestId
        : (obj.error as Record<string, unknown>).requestId
      : undefined,
  ]
  for (const candidate of candidates) {
    if (isValidUiRequestId(candidate)) return candidate
  }
  return null
}

export function formatDiagnosticText(message: string, requestId: string): string {
  if (message.includes(requestId)) return message
  return message + '（requestId: ' + requestId + '）'
}

function localSummary(text: string): void {
  try {
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
      console.error('[dsh-blender ui] ' + clipText(redactText(text), 512))
    }
  } catch {
    /* local summary must not throw */
  }
}

function normalizeInput(
  input: UiErrorInput,
  makeId: () => string,
): {
  view: string
  action: string
  phase: UiErrorPhase
  errorName: string
  message: string
  stack: string
  clientRequestId: string
  rawMessage: string
} {
  const record = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const error = record.error
  const rawView = safeString(record.view) || 'web'
  const rawAction = safeString(record.action) || 'unknown'
  const rawPhase = safeString(record.phase)
  const phase: UiErrorPhase = PHASE_SET.has(rawPhase) ? (rawPhase as UiErrorPhase) : 'event'
  const rawErrorName = safeString(record.errorName) || errNameOf(error) || 'Error'
  const rawMessage =
    typeof record.message === 'string'
      ? record.message
      : error !== undefined
        ? errMessageOf(error)
        : ''
  const rawStack = typeof record.stack === 'string' ? record.stack : errStackOf(error)
  const providedId = record.clientRequestId
  const clientRequestId = isValidUiRequestId(providedId) ? providedId : makeId()
  return {
    view: clipText(redactText(rawView), 128) || 'web',
    action: clipText(redactText(rawAction), 128) || 'unknown',
    phase,
    errorName: clipText(redactText(rawErrorName), 128) || 'Error',
    message: clipText(redactText(rawMessage), 2048),
    stack: sanitizeStack(rawStack, 4000),
    clientRequestId,
    rawMessage,
  }
}

interface UiRuntimeState {
  deps: UiDiagnosticsDeps
  now: () => number
  dedupeWindowMs: number
  uuid: () => string
  dedupe: Map<string, number>
  notify: ((text: string) => void) | null
  installed: boolean
  installedTarget: UiListenerTarget | null
  removeListeners: (() => void) | null
}

function makeUiRequestId(uuid: () => string): string {
  const raw = (() => {
    try {
      return String(uuid())
    } catch {
      return defaultUuid()
    }
  })()
  const cleaned = raw.replace(/[^A-Za-z0-9._:-]/g, '-').slice(0, 124)
  let id = 'ui-' + (cleaned || 'id')
  if (!isValidUiRequestId(id)) id = 'ui-' + defaultUuid()
  return id
}

async function sendUiReport(
  rpc: UiRpc,
  payload: Record<string, unknown>,
  requestId: string,
): Promise<UiReportResult> {
  try {
    const res = await rpc('/dsh-blender', 'ui-event', payload)
    const record = res && typeof res === 'object' ? (res as Record<string, unknown>) : {}
    if (record.ok !== true) {
      const error = record.error as Record<string, unknown> | undefined
      localSummary('report rejected: ' + safeString(error && error.message))
      return { requestId, logged: false, reason: 'report_failed' }
    }
    const value =
      record.value && typeof record.value === 'object'
        ? (record.value as Record<string, unknown>)
        : {}
    const returnedId = extractUiRequestId(value) || requestId
    if (value.logged === true) return { requestId: returnedId, logged: true }
    if (value.reason === 'rate_limited') {
      return { requestId: returnedId, logged: false, reason: 'rate_limited' }
    }
    return { requestId: returnedId, logged: false, reason: 'report_failed' }
  } catch (error) {
    localSummary('report failed: ' + errMessageOf(error))
    return { requestId, logged: false, reason: 'report_failed' }
  }
}

async function reportWithState(
  state: UiRuntimeState,
  input: UiErrorInput,
): Promise<UiReportResult> {
  let requestId = ''
  try {
    const normalized = normalizeInput(input, () => makeUiRequestId(state.uuid))
    requestId = normalized.clientRequestId
    const signature = [
      normalized.view,
      normalized.action,
      normalized.phase,
      normalized.errorName,
      normalizeMessage(normalized.rawMessage),
    ].join('|')
    const current = state.now()
    const previous = state.dedupe.get(signature)
    if (previous !== undefined && current - previous < state.dedupeWindowMs) {
      return { requestId, logged: false, reason: 'deduped' }
    }
    state.dedupe.set(signature, current)
    const rpc = state.deps.getRpc()
    if (!rpc) {
      localSummary('report skipped: rpc unavailable: ' + normalized.message)
      return { requestId, logged: false, reason: 'rpc_unavailable' }
    }
    const payload = fitPayload({
      view: normalized.view,
      action: normalized.action,
      phase: normalized.phase,
      errorName: normalized.errorName,
      message: normalized.message,
      stack: normalized.stack,
      clientRequestId: requestId,
    })
    return await sendUiReport(rpc, payload, requestId)
  } catch (error) {
    localSummary('report error: ' + errMessageOf(error))
    return {
      requestId: requestId || makeUiRequestId(state.uuid),
      logged: false,
      reason: 'report_failed',
    }
  }
}

function eventField(event: UiEventLike, key: string): unknown {
  return event && typeof event === 'object' ? (event as Record<string, unknown>)[key] : undefined
}

function dispatchGlobalEvent(
  state: UiRuntimeState,
  type: 'error' | 'unhandledrejection',
  event: UiEventLike,
): void {
  try {
    const isReject = type === 'unhandledrejection'
    const err = isReject ? eventField(event, 'reason') : eventField(event, 'error')
    const message = isReject
      ? '未处理的 Promise 拒绝：' + errMessageOf(err ?? eventField(event, 'reason'))
      : '未捕获异常：' + errNameOf(err) + ': ' + errMessageOf(err ?? eventField(event, 'message'))
    const id = makeUiRequestId(state.uuid)
    const visible = formatDiagnosticText(message, id)
    if (state.notify) {
      try {
        state.notify(visible)
      } catch (notifyError) {
        localSummary('notify failed: ' + errMessageOf(notifyError))
      }
    }
    void reportWithState(state, {
      view: 'global',
      action: isReject ? 'unhandledrejection' : 'error',
      phase: isReject ? 'promise' : 'unhandled',
      errorName: errNameOf(err),
      message,
      stack: errStackOf(err),
      clientRequestId: id,
    })
  } catch (inner) {
    localSummary('global handler failed: ' + errMessageOf(inner))
  }
}

function installGlobalHandlers(state: UiRuntimeState): () => void {
  if (state.installed) return state.removeListeners || (() => {})
  const target =
    state.deps.target ??
    (typeof window !== 'undefined' ? (window as unknown as UiListenerTarget) : null)
  if (!target || typeof target.addEventListener !== 'function') return () => {}
  const onError = (event: UiEventLike) => dispatchGlobalEvent(state, 'error', event)
  const onRejection = (event: UiEventLike) =>
    dispatchGlobalEvent(state, 'unhandledrejection', event)
  target.addEventListener('error', onError)
  target.addEventListener('unhandledrejection', onRejection)
  state.installed = true
  state.installedTarget = target
  const remove = () => {
    if (!state.installed || state.installedTarget !== target) return
    try {
      target.removeEventListener('error', onError)
      target.removeEventListener('unhandledrejection', onRejection)
    } catch {
      /* removal is best effort */
    }
    state.installed = false
    state.installedTarget = null
    state.removeListeners = null
  }
  state.removeListeners = remove
  return remove
}

export function createUiDiagnostics(deps: UiDiagnosticsDeps): UiDiagnostics {
  const state: UiRuntimeState = {
    deps,
    now: deps.now ?? (() => Date.now()),
    dedupeWindowMs: deps.dedupeWindowMs ?? 5000,
    uuid: deps.uuid ?? defaultUuid,
    dedupe: new Map<string, number>(),
    notify: deps.notify ?? null,
    installed: false,
    installedTarget: null,
    removeListeners: null,
  }
  return {
    createRequestId: () => makeUiRequestId(state.uuid),
    reportUiError: (input) => reportWithState(state, input),
    installGlobalErrorHandlers: () => installGlobalHandlers(state),
    dispose: () => {
      if (state.removeListeners) state.removeListeners()
      state.installed = false
      state.installedTarget = null
      state.removeListeners = null
      state.dedupe.clear()
    },
    setNotify: (next) => {
      state.notify = typeof next === 'function' ? next : null
    },
  }
}

export interface VisibleErrorOptions {
  view: string
  action: string
  phase?: UiErrorPhase
  errorName?: string
  message: string
  stack?: string
  error?: unknown
  response?: unknown
  requestId?: string
  notify?: (text: string) => void
  display?: (text: string) => void
}

export interface VisibleErrorResult {
  requestId: string
  text: string
  report: Promise<UiReportResult>
}

/** Show readable error + same requestId first, then best-effort report. */
export function showAndReportUiError(
  diagnostics: UiDiagnostics | null | undefined,
  options: VisibleErrorOptions,
): VisibleErrorResult {
  const fallbackId = 'ui-' + defaultUuid()
  if (!diagnostics) {
    const id =
      options.requestId && isValidUiRequestId(options.requestId) ? options.requestId : fallbackId
    const text = formatDiagnosticText(options.message, id)
    if (options.display) options.display(text)
    else if (options.notify) options.notify(text)
    return {
      requestId: id,
      text,
      report: Promise.resolve({ requestId: id, logged: false, reason: 'rpc_unavailable' }),
    }
  }
  const fromResponse = extractUiRequestId(options.response) || extractUiRequestId(options.error)
  const id =
    fromResponse ||
    (isValidUiRequestId(options.requestId) ? options.requestId : diagnostics.createRequestId())
  const text = formatDiagnosticText(options.message, id)
  let displayError: unknown = undefined
  try {
    if (options.display) options.display(text)
    else if (options.notify) options.notify(text)
  } catch (error) {
    displayError = error
  }
  if (displayError !== undefined) {
    localSummary('display failed: ' + errMessageOf(displayError))
  }
  const report = diagnostics
    .reportUiError({
      view: options.view,
      action: options.action,
      phase: options.phase ?? 'rpc',
      errorName: options.errorName ?? errNameOf(options.error) ?? 'Error',
      message: options.message,
      stack: options.stack ?? errStackOf(options.error),
      clientRequestId: id,
    })
    .then((result) => {
      if (result.requestId && result.requestId !== id) {
        const updated = formatDiagnosticText(options.message, result.requestId)
        try {
          if (options.display) options.display(updated)
          else if (options.notify) options.notify(updated)
        } catch (error) {
          localSummary('display update failed: ' + errMessageOf(error))
        }
      }
      return result
    })
  return { requestId: id, text, report }
}
