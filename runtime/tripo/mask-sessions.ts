// Conversational segmentation mask sessions. This is an independent
// interactive namespace: sessions are memory-only and never written to the
// task store, never polled by the reconciler, and billable writes are never
// automatically replayed after timeout/network/5xx/abort.
import { isFileToken, isPublicHttpUrl, isUuid, requireWorkspace } from './capabilities.js'
import { downloadTripoMaskArtifact } from './download.js'
import { invalidRequest, redactTripoText, TripoModuleError } from './errors.js'
import { TripoSseParser } from './mask-sse.js'
import type { TripoSseRawEvent } from './mask-sse.js'
import type { TripoFilesUploader } from './inputs.js'
import type { TripoRequestOptions } from './transport.js'
import type {
  TripoArtifact,
  TripoCallContext,
  TripoFileTokenView,
  TripoInput,
  TripoJson,
  TripoMaskFinishView,
  TripoMaskMessage,
  TripoMaskMessageResult,
  TripoMaskSessionView,
  TripoMaskStreamEvent,
  TripoMaskTerminalResult,
  TripoMaskVersion,
} from './types.js'

const OPEN_PATH = '/mesh/segment-mask/sessions'
const CONTENT_MAX_LENGTH = 4000
const DEFAULT_SEND_TIMEOUT_MS = 300_000
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
const RETRY_BASE_URL = 'https://openapi.tripo3d.ai/v3'

export interface TripoMaskRequestClient {
  requestJson<T = unknown>(options: TripoRequestOptions): Promise<T>
  requestStream?(options: TripoRequestOptions): Promise<TripoMaskStreamHandle>
}

export interface TripoMaskStreamResponse {
  ok?: boolean
  status?: number
  headers?: unknown
  body?: unknown
  text?: () => Promise<string>
}

export interface TripoMaskStreamHandle {
  response: TripoMaskStreamResponse
  requestId?: string
  close?: () => void
}

export interface TripoMaskClientBundle {
  client: TripoMaskRequestClient
  apiKey: string
  files: TripoFilesUploader
}

export interface TripoMaskClock {
  setTimeout(handler: () => void, timeoutMs: number): unknown
  clearTimeout(handle: unknown): void
}

export interface TripoMaskSessionsDeps {
  getClient: () => Promise<TripoMaskClientBundle>
  fetch?: typeof fetch
  clock?: TripoMaskClock
  sendTimeoutMs?: number
  requestTimeoutMs?: number
}

export interface TripoMaskSessions {
  open(
    input: { image: TripoInput; autoAnalyze?: boolean },
    context: TripoCallContext,
  ): Promise<TripoMaskSessionView>
  send(
    id: string,
    input: { content: string; stream?: boolean },
    context: TripoCallContext & { onEvent?: (event: TripoMaskStreamEvent) => void },
  ): Promise<TripoMaskMessageResult>
  get(id: string): Promise<TripoMaskSessionView>
  finish(
    id: string,
    input: { maskVersion?: number | null } | undefined,
    context: TripoCallContext,
  ): Promise<TripoMaskFinishView>
  dispose(): void
}

interface MaskSessionBaseline {
  status: TripoMaskSessionView['status']
  turnCount: number
  assistantMessages: string[]
  masks: string[]
}

interface SessionState {
  sessionId: string
  view?: TripoMaskSessionView
  inFlight: boolean
  uncertain: boolean
  closed: boolean
  uncertainBaseline?: MaskSessionBaseline
}

class MaskGuardError extends Error {
  readonly kind: 'timeout' | 'aborted'
  constructor(kind: 'timeout' | 'aborted') {
    super(kind)
    this.name = 'MaskGuardError'
    this.kind = kind
  }
}

class MaskDefiniteError extends Error {
  readonly tripoError: TripoModuleError
  constructor(error: TripoModuleError) {
    super('mask definite error')
    this.name = 'MaskDefiniteError'
    this.tripoError = error
  }
}

class MaskStreamStop extends Error {
  constructor() {
    super('mask stream stop')
    this.name = 'MaskStreamStop'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function defaultClock(): TripoMaskClock {
  return {
    setTimeout(handler, timeoutMs) {
      return setTimeout(handler, timeoutMs)
    },
    clearTimeout(handle) {
      clearTimeout(handle as ReturnType<typeof setTimeout>)
    },
  }
}

function redactMaskText(text: string, secrets: readonly string[] = []): string {
  return redactTripoText(text, secrets).replace(/https?:\/\/[^\s"'<>]+/g, '[REDACTED_URL]')
}

function redactMaskJson(value: TripoJson, secrets: readonly string[]): TripoJson {
  if (typeof value === 'string') return redactMaskText(value, secrets)
  if (Array.isArray(value)) return value.map((entry) => redactMaskJson(entry, secrets))
  if (value && typeof value === 'object') {
    const out: Record<string, TripoJson> = {}
    for (const [key, entry] of Object.entries(value)) {
      if (/^(?:apiKey|api_key|authorization|headers|url|mask_url)$/i.test(key)) continue
      out[key] = redactMaskJson(entry, secrets)
    }
    return out
  }
  return value
}

function sanitizeMaskError(error: unknown, apiKey: string | undefined): TripoModuleError {
  const secrets = apiKey ? [apiKey] : []
  if (error instanceof TripoModuleError) {
    return new TripoModuleError({
      code: error.code,
      message: redactMaskText(error.message, secrets),
      retryable: error.retryable,
      ...(error.requestId !== undefined ? { requestId: error.requestId } : {}),
      ...(error.upstreamCode !== undefined ? { upstreamCode: error.upstreamCode } : {}),
      ...(error.details !== undefined ? { details: redactMaskJson(error.details, secrets) } : {}),
      secrets,
      ...(error.rawRemoteStatus !== undefined ? { rawRemoteStatus: error.rawRemoteStatus } : {}),
      ...(error.safetyClass !== undefined ? { safetyClass: error.safetyClass } : {}),
      ...(error.httpStatus !== undefined ? { httpStatus: error.httpStatus } : {}),
    })
  }
  return new TripoModuleError({
    code: 'tripo_upstream_unavailable',
    message: redactMaskText(error instanceof Error ? error.message : String(error), secrets),
    retryable: true,
    secrets,
  })
}

function sessionUncertainError(sessionId?: string, reason?: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_session_uncertain',
    message: 'Tripo session state is uncertain; call maskSessions.get before retrying',
    retryable: false,
    details: {
      ...(sessionId ? { sessionId } : {}),
      ...(reason ? { reason } : {}),
    },
  })
}

function sessionBusyError(sessionId?: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_session_busy',
    message: 'Tripo session already has a message in progress',
    retryable: true,
    details: sessionId ? { sessionId } : {},
  })
}

function malformedMask(operation: string, field?: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_upstream_unavailable',
    message: `Tripo ${operation} response is malformed`,
    retryable: true,
    details: {
      operation,
      ...(field ? { field } : {}),
    },
  })
}

function previousMessageStillRunning(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /previous\s+message.*still\s+running|still\s+running/i.test(message)
}

function isUncertainWriteError(error: unknown): boolean {
  if (error instanceof MaskGuardError) return true
  if (error instanceof TripoModuleError) {
    return (
      error.code === 'tripo_submission_uncertain' || error.code === 'tripo_upstream_unavailable'
    )
  }
  if (error instanceof Error) {
    if (error.name === 'AbortError' || error.name === 'TimeoutError') return true
  }
  return true
}

async function guardCall<T>(
  timeoutMs: number,
  outerSignal: AbortSignal | undefined,
  clock: TripoMaskClock,
  controllers: Set<AbortController>,
  task: (signal: AbortSignal, registerCleanup: (cleanup: () => void) => void) => Promise<T>,
): Promise<T> {
  if (outerSignal?.aborted) throw new MaskGuardError('aborted')
  const controller = new AbortController()
  controllers.add(controller)
  const cleanups: Array<() => void> = []
  const registerCleanup = (cleanup: () => void): void => {
    cleanups.push(cleanup)
  }
  const runCleanups = (): void => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop()
      if (!cleanup) continue
      try {
        cleanup()
      } catch {
        // ignore cleanup errors
      }
    }
  }
  let rejectGuard: ((error: unknown) => void) | undefined
  let settled = false
  let guardKind: 'timeout' | 'aborted' | null = null
  const guardPromise = new Promise<never>((_, reject) => {
    rejectGuard = reject
  })
  guardPromise.catch(() => {})
  const onControllerAbort = (): void => {
    if (settled || guardKind !== null) return
    guardKind = 'aborted'
    rejectGuard?.(new MaskGuardError('aborted'))
  }
  controller.signal.addEventListener('abort', onControllerAbort, { once: true })
  const timer = clock.setTimeout(() => {
    if (settled) return
    guardKind = 'timeout'
    controller.abort()
    rejectGuard?.(new MaskGuardError('timeout'))
  }, timeoutMs)
  const onOuterAbort = (): void => {
    if (settled) return
    guardKind = 'aborted'
    controller.abort()
    rejectGuard?.(new MaskGuardError('aborted'))
  }
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true })
  const taskPromise = Promise.resolve().then(() => task(controller.signal, registerCleanup))
  taskPromise.catch(() => {})
  try {
    const result = await Promise.race([taskPromise, guardPromise])
    settled = true
    return result
  } catch (error) {
    if (error instanceof MaskGuardError) {
      controller.abort()
      runCleanups()
    }
    throw error
  } finally {
    settled = true
    controllers.delete(controller)
    clock.clearTimeout(timer)
    outerSignal?.removeEventListener('abort', onOuterAbort)
    controller.signal.removeEventListener('abort', onControllerAbort)
    runCleanups()
  }
}

function requireSessionId(id: unknown): string {
  if (!isUuid(id)) {
    throw invalidRequest('id', 'id must be a valid Tripo session ID (UUID)')
  }
  return id
}

function requirePositiveIntegerField(value: unknown, field: string, operation: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw malformedMask(operation, field)
  }
  return value
}

function requireNonNegativeIntegerField(value: unknown, field: string, operation: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw malformedMask(operation, field)
  }
  return value
}

function requireNumberField(value: unknown, field: string, operation: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw malformedMask(operation, field)
  }
  return value
}

function requireStringField(value: unknown, field: string, operation: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw malformedMask(operation, field)
  }
  return value
}

function requireMaskUrl(value: unknown, field: string, operation: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 8192) {
    throw malformedMask(operation, field)
  }
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw malformedMask(operation, field)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw malformedMask(operation, field)
  }
  if (parsed.username || parsed.password) throw malformedMask(operation, field)
  return value
}

function unwrapEnvelope(raw: unknown): unknown {
  if (
    isRecord(raw) &&
    isRecord(raw.data) &&
    raw.session_id === undefined &&
    raw.type === undefined &&
    (raw.code === 0 || raw.status === 'success')
  ) {
    return raw.data
  }
  return raw
}

function parseMaskVersion(raw: unknown, operation: string): TripoMaskVersion {
  if (!isRecord(raw)) throw malformedMask(operation, 'masks')
  return {
    version: requirePositiveIntegerField(raw.version, 'masks.version', operation),
    maskUrl: requireMaskUrl(raw.mask_url, 'masks.mask_url', operation),
    prompt: requireStringField(raw.prompt, 'masks.prompt', operation),
    createdAt: requireStringField(raw.created_at, 'masks.created_at', operation),
  }
}

function parseMaskMessage(raw: unknown, operation: string): TripoMaskMessage {
  if (!isRecord(raw)) throw malformedMask(operation, 'messages')
  if (raw.role !== 'user' && raw.role !== 'assistant') {
    throw malformedMask(operation, 'messages.role')
  }
  return {
    role: raw.role,
    content: requireStringField(raw.content, 'messages.content', operation),
    createdAt: requireStringField(raw.created_at, 'messages.created_at', operation),
  }
}

function parseMaskSessionView(raw: unknown): TripoMaskSessionView {
  const data = unwrapEnvelope(raw)
  if (!isRecord(data)) throw malformedMask('maskSessions.open')
  const status = data.status
  if (status !== 'ready' && status !== 'awaiting_confirm' && status !== 'closed') {
    throw malformedMask('maskSessions.open', 'status')
  }
  let finalMaskVersion: number | null = null
  if (data.final_mask_version !== null && data.final_mask_version !== undefined) {
    finalMaskVersion = requirePositiveIntegerField(
      data.final_mask_version,
      'final_mask_version',
      'maskSessions.open',
    )
  }
  if (!Array.isArray(data.masks)) throw malformedMask('maskSessions.open', 'masks')
  if (!Array.isArray(data.messages)) throw malformedMask('maskSessions.open', 'messages')
  return {
    sessionId: requireStringField(data.session_id, 'session_id', 'maskSessions.open'),
    status,
    turnCount: requireNonNegativeIntegerField(data.turn_count, 'turn_count', 'maskSessions.open'),
    maxTurns: requireNonNegativeIntegerField(data.max_turns, 'max_turns', 'maskSessions.open'),
    maxMasks: requireNonNegativeIntegerField(data.max_masks, 'max_masks', 'maskSessions.open'),
    finalMaskVersion,
    expiresAt: requireStringField(data.expires_at, 'expires_at', 'maskSessions.open'),
    createdAt: requireStringField(data.created_at, 'created_at', 'maskSessions.open'),
    masks: data.masks.map((entry) => parseMaskVersion(entry, 'maskSessions.open')),
    messages: data.messages.map((entry) => parseMaskMessage(entry, 'maskSessions.open')),
  }
}

function parseLimitReached(
  data: Record<string, unknown>,
  operation: string,
): Extract<TripoMaskTerminalResult, { type: 'limit_reached' }> {
  if (data.limit_reason !== 'max_masks' && data.limit_reason !== 'max_turns') {
    throw malformedMask(operation, 'limit_reason')
  }
  if (data.task_status !== 'success' && data.task_status !== 'cancelled') {
    throw malformedMask(operation, 'task_status')
  }
  if (data.assistant_reply !== undefined && typeof data.assistant_reply !== 'string') {
    throw malformedMask(operation, 'assistant_reply')
  }
  const result: Extract<TripoMaskTerminalResult, { type: 'limit_reached' }> = {
    type: 'limit_reached',
    limitReason: data.limit_reason,
    taskStatus: data.task_status,
    masks: requireNonNegativeIntegerField(data.masks, 'masks', operation),
    llmTurns: requireNonNegativeIntegerField(data.llm_turns, 'llm_turns', operation),
    chargedCredits: requireNumberField(data.charged_credits, 'charged_credits', operation),
    ...(typeof data.assistant_reply === 'string' ? { assistantReply: data.assistant_reply } : {}),
  }
  if (data.task_status === 'success') {
    const maskVersion = requirePositiveIntegerField(data.mask_version, 'mask_version', operation)
    result.maskVersion = maskVersion
    result.maskUrl = requireMaskUrl(data.mask_url, 'mask_url', operation)
  } else {
    if (
      data.mask_version !== null &&
      data.mask_version !== undefined &&
      (typeof data.mask_version !== 'number' ||
        !Number.isInteger(data.mask_version) ||
        data.mask_version <= 0)
    ) {
      throw malformedMask(operation, 'mask_version')
    }
    result.maskVersion = null
  }
  return result
}

function parseMaskMessageResult(raw: unknown, operation: string): TripoMaskTerminalResult {
  const data = unwrapEnvelope(raw)
  if (!isRecord(data)) throw malformedMask(operation)
  const type = data.type
  if (type === 'reply') {
    return {
      type: 'reply',
      assistantReply: requireStringField(data.assistant_reply, 'assistant_reply', operation),
    }
  }
  if (type === 'mask') {
    return {
      type: 'mask',
      assistantReply: requireStringField(data.assistant_reply, 'assistant_reply', operation),
      maskVersion: requirePositiveIntegerField(data.mask_version, 'mask_version', operation),
      maskUrl: requireMaskUrl(data.mask_url, 'mask_url', operation),
    }
  }
  if (type === 'mask_failed') {
    return {
      type: 'mask_failed',
      assistantReply: requireStringField(data.assistant_reply, 'assistant_reply', operation),
    }
  }
  if (type === 'limit_reached') {
    return parseLimitReached(data, operation)
  }
  throw malformedMask(operation, 'type')
}

function parseFinishResponse(
  raw: unknown,
  operation: string,
): {
  sessionId: string
  taskStatus: 'success' | 'cancelled'
  maskVersion: number | null
  maskUrl?: string
  masks: number
  llmTurns: number
  chargedCredits: number
} {
  const data = unwrapEnvelope(raw)
  if (!isRecord(data)) throw malformedMask(operation)
  const taskStatus = data.task_status
  if (taskStatus !== 'success' && taskStatus !== 'cancelled') {
    throw malformedMask(operation, 'task_status')
  }
  const sessionId = requireStringField(data.session_id, 'session_id', operation)
  let maskVersion: number | null = null
  let maskUrl: string | undefined
  if (taskStatus === 'success') {
    maskVersion = requirePositiveIntegerField(data.mask_version, 'mask_version', operation)
    maskUrl = requireMaskUrl(data.mask_url, 'mask_url', operation)
  } else if (data.mask_version !== null && data.mask_version !== undefined) {
    if (
      typeof data.mask_version !== 'number' ||
      !Number.isInteger(data.mask_version) ||
      data.mask_version <= 0
    ) {
      throw malformedMask(operation, 'mask_version')
    }
  }
  return {
    sessionId,
    taskStatus,
    maskVersion,
    ...(maskUrl !== undefined ? { maskUrl } : {}),
    masks: requireNonNegativeIntegerField(data.masks, 'masks', operation),
    llmTurns: requireNonNegativeIntegerField(data.llm_turns, 'llm_turns', operation),
    chargedCredits: requireNumberField(data.charged_credits, 'charged_credits', operation),
  }
}

interface MaskHttpErrorContext {
  message: string
  code: string | number | undefined
  numeric: number | undefined
  details: Record<string, TripoJson>
}

function parseMaskHttpErrorContext(
  status: number,
  bodyText: string,
  apiKey: string,
): MaskHttpErrorContext {
  let parsed: Record<string, unknown> | undefined
  try {
    const candidate = JSON.parse(bodyText) as unknown
    if (isRecord(candidate)) parsed = candidate
  } catch {
    parsed = undefined
  }
  const messageText =
    typeof parsed?.message === 'string'
      ? parsed.message
      : status >= 500
        ? ''
        : bodyText.slice(0, 500)
  const message = redactMaskText(messageText || `Tripo request failed with HTTP ${status}`, [
    apiKey,
  ])
  const code =
    typeof parsed?.code === 'number' || typeof parsed?.code === 'string' ? parsed.code : undefined
  const numeric = typeof code === 'number' ? code : code !== undefined ? Number(code) : undefined
  const details: Record<string, TripoJson> = {
    httpStatus: status,
    ...(code !== undefined ? { upstreamCode: code } : {}),
  }
  return { message, code, numeric, details }
}

function maskHttpError(
  status: number,
  apiKey: string,
  context: MaskHttpErrorContext,
  code: string,
  retryable: boolean,
  details: Record<string, TripoJson> = context.details,
  message = context.message,
): TripoModuleError {
  return new TripoModuleError({
    code,
    message,
    retryable,
    upstreamCode: context.code,
    httpStatus: status,
    details,
    secrets: [apiKey],
  })
}

function classifyMaskHttpError(status: number, bodyText: string, apiKey: string): TripoModuleError {
  const context = parseMaskHttpErrorContext(status, bodyText, apiKey)
  const { message, numeric } = context
  if (previousMessageStillRunning(message)) {
    return maskHttpError(status, apiKey, context, 'tripo_session_busy', true, {
      httpStatus: status,
    })
  }
  if (status >= 500 || numeric === 1000 || numeric === 1001 || numeric === 1008) {
    return maskHttpError(
      status,
      apiKey,
      context,
      'tripo_submission_uncertain',
      false,
      { httpStatus: status, reason: 'upstream_5xx' },
      status >= 500 ? message : 'Tripo session write outcome is uncertain',
    )
  }
  if (status === 401 || numeric === 2 || numeric === 1002) {
    return maskHttpError(status, apiKey, context, 'tripo_auth_invalid', false)
  }
  if (status === 403 || numeric === 2010) {
    const insufficient = /insufficient balance/i.test(message) || numeric === 2010
    return maskHttpError(
      status,
      apiKey,
      context,
      insufficient ? 'tripo_insufficient_balance' : 'tripo_auth_invalid',
      false,
    )
  }
  if (status === 429 || numeric === 1007 || numeric === 2000) {
    return maskHttpError(status, apiKey, context, 'tripo_rate_limited', true)
  }
  if (
    status === 404 ||
    numeric === 2001 ||
    /session.*not found|session_id.*invalid/i.test(message)
  ) {
    return maskHttpError(status, apiKey, context, 'tripo_task_not_found', false)
  }
  return maskHttpError(status, apiKey, context, 'tripo_invalid_request', false)
}

function classifySseEventError(data: Record<string, unknown>, apiKey: string): TripoModuleError {
  const message = redactMaskText(
    typeof data.message === 'string'
      ? data.message
      : typeof data.error === 'string'
        ? data.error
        : 'Tripo mask stream returned an error',
    [apiKey],
  )
  const rawCode = data.code
  const code = typeof rawCode === 'string' || typeof rawCode === 'number' ? rawCode : undefined
  const numeric =
    typeof rawCode === 'number' ? rawCode : rawCode !== undefined ? Number(rawCode) : undefined
  if (previousMessageStillRunning(message)) {
    return new TripoModuleError({
      code: 'tripo_session_busy',
      message,
      retryable: true,
      upstreamCode: code,
      secrets: [apiKey],
    })
  }
  if (numeric === 2 || numeric === 1002 || /unauthori[sz]ed/i.test(message)) {
    return new TripoModuleError({
      code: 'tripo_auth_invalid',
      message,
      retryable: false,
      upstreamCode: code,
      secrets: [apiKey],
    })
  }
  if (numeric === 2010 || /insufficient balance/i.test(message)) {
    return new TripoModuleError({
      code: 'tripo_insufficient_balance',
      message,
      retryable: false,
      upstreamCode: code,
      secrets: [apiKey],
    })
  }
  if (numeric === 1007 || numeric === 2000) {
    return new TripoModuleError({
      code: 'tripo_rate_limited',
      message,
      retryable: true,
      upstreamCode: code,
      secrets: [apiKey],
    })
  }
  if (numeric === 1000 || numeric === 1001 || numeric === 1008) {
    return new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message,
      retryable: true,
      upstreamCode: code,
      secrets: [apiKey],
    })
  }
  return new TripoModuleError({
    code: 'tripo_invalid_request',
    message,
    retryable: false,
    upstreamCode: code,
    secrets: [apiKey],
  })
}

interface MaskStreamReader {
  read: () => Promise<{ done: boolean; value?: unknown }>
  cancel?: () => Promise<void>
  releaseLock?: () => void
}

interface MaskStreamBodyReader {
  getReader?: () => MaskStreamReader
}

type MaskStreamBody =
  MaskStreamBodyReader | AsyncIterable<unknown> | string | Uint8Array | undefined

function pushMaskStreamChunk(parser: TripoSseParser, value: unknown): void {
  if (value === undefined) return
  parser.push(
    typeof value === 'string' || value instanceof Uint8Array
      ? value
      : new Uint8Array(value as ArrayBuffer),
  )
}

async function readMaskReaderStream(
  reader: MaskStreamReader,
  parser: TripoSseParser,
  registerCleanup: (cleanup: () => void) => void,
): Promise<void> {
  registerCleanup(() => {
    try {
      void reader.cancel?.()
    } catch {
      // ignore
    }
    try {
      reader.releaseLock?.()
    } catch {
      // ignore
    }
  })
  for (;;) {
    const chunk = await reader.read()
    if (chunk.done) break
    pushMaskStreamChunk(parser, chunk.value)
  }
}

async function readMaskIteratorStream(
  body: AsyncIterable<unknown>,
  parser: TripoSseParser,
  registerCleanup: (cleanup: () => void) => void,
): Promise<void> {
  const iterator = body[Symbol.asyncIterator]()
  registerCleanup(() => {
    try {
      void iterator.return?.()
    } catch {
      // ignore
    }
  })
  for (;;) {
    const next = await iterator.next()
    if (next.done) break
    pushMaskStreamChunk(parser, next.value)
  }
}

async function readStreamBody(
  response: TripoMaskStreamResponse,
  parser: TripoSseParser,
  registerCleanup: (cleanup: () => void) => void,
): Promise<void> {
  const body = response.body as MaskStreamBody
  if (body && typeof (body as MaskStreamBodyReader).getReader === 'function') {
    await readMaskReaderStream((body as MaskStreamBodyReader).getReader!(), parser, registerCleanup)
    return
  }
  if (body && typeof (body as AsyncIterable<unknown>)[Symbol.asyncIterator] === 'function') {
    await readMaskIteratorStream(body as AsyncIterable<unknown>, parser, registerCleanup)
    return
  }
  if (typeof body === 'string' || body instanceof Uint8Array) {
    parser.push(body)
    return
  }
  if (typeof response.text === 'function') {
    parser.push(await response.text())
    return
  }
  throw malformedMask('maskSessions.send', 'stream')
}

const KNOWN_MASK_STREAM_TYPES = new Set([
  'progress',
  'reply',
  'mask',
  'mask_failed',
  'limit_reached',
  'error',
])

function resolveMaskStreamEventName(raw: TripoSseRawEvent, data: unknown): string {
  let eventName = raw.event
  if (isRecord(data) && typeof data.type === 'string' && KNOWN_MASK_STREAM_TYPES.has(data.type)) {
    // Prefer a known explicit type over generic message framing.
    eventName = data.type
  }
  return eventName
}

function progressStreamEvent(data: unknown): Extract<TripoMaskStreamEvent, { type: 'progress' }> {
  const event: Extract<TripoMaskStreamEvent, { type: 'progress' }> = { type: 'progress' }
  if (isRecord(data)) {
    const reply =
      typeof data.assistant_reply === 'string'
        ? data.assistant_reply
        : typeof data.message === 'string'
          ? data.message
          : typeof data.content === 'string'
            ? data.content
            : undefined
    if (reply !== undefined) event.assistantReply = reply
  } else if (typeof data === 'string' && data.length > 0) {
    event.assistantReply = data
  }
  return event
}

function streamErrorEvent(
  data: unknown,
  apiKey: string,
): { kind: 'error'; error: TripoModuleError } {
  if (isRecord(data)) {
    if (isRecord(data.error)) {
      return { kind: 'error', error: classifySseEventError(data.error, apiKey) }
    }
    return { kind: 'error', error: classifySseEventError(data, apiKey) }
  }
  return {
    kind: 'error',
    error: new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message: 'Tripo mask stream returned an error',
      retryable: true,
      secrets: [apiKey],
    }),
  }
}

function normalizeStreamEvent(
  raw: TripoSseRawEvent,
  apiKey: string,
):
  | { kind: 'progress'; event: Extract<TripoMaskStreamEvent, { type: 'progress' }> }
  | { kind: 'terminal'; event: TripoMaskTerminalResult }
  | { kind: 'error'; error: TripoModuleError }
  | { kind: 'ignore' } {
  if (raw.data === '[DONE]') return { kind: 'ignore' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw.data) as unknown
  } catch {
    parsed = raw.data
  }
  const data = unwrapEnvelope(parsed)
  const eventName = resolveMaskStreamEventName(raw, data)
  if (eventName === 'progress') {
    return { kind: 'progress', event: progressStreamEvent(data) }
  }
  if (eventName === 'error') return streamErrorEvent(data, apiKey)
  if (
    eventName === 'reply' ||
    eventName === 'mask' ||
    eventName === 'mask_failed' ||
    eventName === 'limit_reached'
  ) {
    const withType = isRecord(data) ? { ...data, type: data.type ?? eventName } : data
    return {
      kind: 'terminal',
      event: parseMaskMessageResult(withType, 'maskSessions.send'),
    }
  }
  // Unknown heartbeat/non-whitelisted event: ignored to preserve stream framing.
  return { kind: 'ignore' }
}

function validateContent(content: unknown): string {
  if (typeof content !== 'string') {
    throw invalidRequest('input.content', 'content must be a string')
  }
  if (content.length < 1 || content.length > CONTENT_MAX_LENGTH) {
    throw invalidRequest(
      'input.content',
      `content must be between 1 and ${CONTENT_MAX_LENGTH} characters`,
    )
  }
  if (content.trim().length === 0) {
    throw invalidRequest('input.content', 'content must not be empty')
  }
  return content
}

function validateOptionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') {
    throw invalidRequest(field, `${field} must be a boolean`)
  }
  return value
}

interface MaskRuntime {
  deps: TripoMaskSessionsDeps
  clock: TripoMaskClock
  fetchImpl: typeof fetch | undefined
  sendTimeoutMs: number
  requestTimeoutMs: number
  sessions: Map<string, SessionState>
  controllers: Set<AbortController>
}

type MaskSendContext = TripoCallContext & {
  onEvent?: (event: TripoMaskStreamEvent) => void
}

type MaskStreamSendBody = { content: string; stream: boolean }

function createMaskRuntime(deps: TripoMaskSessionsDeps): MaskRuntime {
  if (!deps || typeof deps !== 'object') {
    throw invalidRequest('deps', 'mask session dependencies are required')
  }
  const clock = deps.clock ?? defaultClock()
  const fetchImpl = deps.fetch ?? (globalThis.fetch ? globalThis.fetch.bind(globalThis) : undefined)
  const sendTimeoutMs = deps.sendTimeoutMs ?? DEFAULT_SEND_TIMEOUT_MS
  const requestTimeoutMs = deps.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
  for (const [name, value] of [
    ['sendTimeoutMs', sendTimeoutMs],
    ['requestTimeoutMs', requestTimeoutMs],
  ] as const) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw invalidRequest(name, `${name} must be a positive finite number`)
    }
  }
  return {
    deps,
    clock,
    fetchImpl,
    sendTimeoutMs,
    requestTimeoutMs,
    sessions: new Map<string, SessionState>(),
    controllers: new Set<AbortController>(),
  }
}

function getOrCreateState(runtime: MaskRuntime, sessionId: string): SessionState {
  let state = runtime.sessions.get(sessionId)
  if (!state) {
    state = {
      sessionId,
      inFlight: false,
      uncertain: false,
      closed: false,
    }
    runtime.sessions.set(sessionId, state)
  }
  return state
}

function updateViewState(view: TripoMaskSessionView, state: SessionState): void {
  state.view = view
  state.closed = view.status === 'closed'
}

function snapshotMaskBaseline(view: TripoMaskSessionView): MaskSessionBaseline {
  return {
    status: view.status,
    turnCount: view.turnCount,
    assistantMessages: view.messages
      .filter((message) => message.role === 'assistant')
      .map((message) => `${message.createdAt}\u0000${message.content}`),
    masks: view.masks.map((mask) => `${mask.version}\u0000${mask.prompt}\u0000${mask.createdAt}`),
  }
}

function recordUncertainBaseline(state: SessionState): void {
  if (state.uncertainBaseline !== undefined && state.uncertain) return
  state.uncertainBaseline = state.view ? snapshotMaskBaseline(state.view) : undefined
}

function viewProgressedSinceBaseline(
  view: TripoMaskSessionView,
  baseline: MaskSessionBaseline,
): boolean {
  if (view.status === 'closed' && baseline.status !== 'closed') return true
  if (view.turnCount > baseline.turnCount) return true
  const previousAssistants = new Set(baseline.assistantMessages)
  for (const message of view.messages) {
    if (message.role !== 'assistant') continue
    const key = `${message.createdAt}\u0000${message.content}`
    if (!previousAssistants.has(key)) return true
  }
  const previousMasks = new Set(baseline.masks)
  for (const mask of view.masks) {
    const key = `${mask.version}\u0000${mask.prompt}\u0000${mask.createdAt}`
    if (!previousMasks.has(key)) return true
  }
  return false
}

async function resolveBundle(runtime: MaskRuntime): Promise<TripoMaskClientBundle> {
  try {
    return await runtime.deps.getClient()
  } catch (error) {
    if (error instanceof TripoModuleError) throw error
    throw sanitizeMaskError(error, undefined)
  }
}

function classifyWriteFailure(
  runtime: MaskRuntime,
  error: unknown,
  apiKey: string,
  sessionId: string | undefined,
): never {
  if (error instanceof MaskDefiniteError) {
    throw sanitizeMaskError(error.tripoError, apiKey)
  }
  if (previousMessageStillRunning(error)) {
    throw sessionBusyError(sessionId)
  }
  if (error instanceof TripoModuleError && error.code === 'tripo_session_busy') {
    throw sanitizeMaskError(error, apiKey)
  }
  if (isUncertainWriteError(error)) {
    if (sessionId) {
      const state = getOrCreateState(runtime, sessionId)
      state.uncertain = true
    }
    const reason =
      error instanceof MaskGuardError
        ? error.kind
        : error instanceof TripoModuleError
          ? error.code
          : 'network'
    throw sessionUncertainError(sessionId, reason)
  }
  throw sanitizeMaskError(error, apiKey)
}

function classifyReadFailure(error: unknown, apiKey: string): never {
  if (error instanceof MaskGuardError) {
    throw new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message:
        error.kind === 'timeout'
          ? 'Tripo session read timed out'
          : 'Tripo session read was aborted',
      retryable: true,
      details: { reason: error.kind },
    })
  }
  throw sanitizeMaskError(error, apiKey)
}

async function publishFinalMask(
  runtime: MaskRuntime,
  workspaceDir: string,
  sessionId: string,
  maskUrl: string,
  signal: AbortSignal | undefined,
): Promise<TripoArtifact> {
  if (!runtime.fetchImpl) {
    throw new TripoModuleError({
      code: 'tripo_invalid_configuration',
      message: 'fetch is required to publish final mask artifacts',
      retryable: false,
    })
  }
  return downloadTripoMaskArtifact({
    workspaceDir,
    sessionId,
    url: maskUrl,
    fetch: runtime.fetchImpl,
    ...(signal ? { signal } : {}),
    timeoutMs: runtime.sendTimeoutMs,
    clock: runtime.clock,
  })
}

function maskStreamUpstreamError(status: number, apiKey: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_submission_uncertain',
    message: 'Tripo mask message stream failed with an upstream error',
    retryable: false,
    httpStatus: status,
    details: { httpStatus: status },
    secrets: [apiKey],
  })
}

async function streamSendViaClient(
  bundle: TripoMaskClientBundle,
  path: string,
  body: MaskStreamSendBody,
  signal: AbortSignal,
  sendTimeoutMs: number,
  registerCleanup: (cleanup: () => void) => void,
): Promise<TripoMaskStreamResponse> {
  const handle: TripoMaskStreamHandle = await bundle.client.requestStream!({
    method: 'POST',
    path,
    body,
    headers: { Accept: 'text/event-stream' },
    safetyClass: 'billable-submit',
    timeoutClass: 'file',
    timeoutMs: sendTimeoutMs,
    signal,
  })
  registerCleanup(() => {
    try {
      handle?.close?.()
    } catch {
      // ignore
    }
  })
  const response = handle.response
  const status =
    typeof response.status === 'number' ? response.status : response.ok === false ? 500 : 200
  const ok = response.ok ?? (status >= 200 && status < 300)
  if (ok) return response
  let text = ''
  try {
    text = typeof response.text === 'function' ? await response.text() : ''
  } catch {
    // keep the empty body text
  }
  if (status >= 500) throw maskStreamUpstreamError(status, bundle.apiKey)
  throw new MaskDefiniteError(classifyMaskHttpError(status, text, bundle.apiKey))
}

async function streamSendViaFetch(
  runtime: MaskRuntime,
  bundle: TripoMaskClientBundle,
  path: string,
  body: MaskStreamSendBody,
  signal: AbortSignal,
): Promise<TripoMaskStreamResponse> {
  const fetchImpl = runtime.fetchImpl
  if (!fetchImpl) {
    throw new TripoModuleError({
      code: 'tripo_invalid_configuration',
      message: 'streaming requires a streaming client or fetch',
      retryable: false,
    })
  }
  let fetchResponse: Response
  try {
    fetchResponse = await fetchImpl(`${RETRY_BASE_URL}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bundle.apiKey}`,
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    })
  } catch (error) {
    if (signal.aborted) throw new MaskGuardError('aborted')
    throw error
  }
  if (fetchResponse.ok) return fetchResponse as unknown as TripoMaskStreamResponse
  let text = ''
  try {
    text = await fetchResponse.text()
  } catch {
    // keep the empty body text
  }
  if (fetchResponse.status >= 500)
    throw maskStreamUpstreamError(fetchResponse.status, bundle.apiKey)
  throw new MaskDefiniteError(classifyMaskHttpError(fetchResponse.status, text, bundle.apiKey))
}

async function acquireMaskStreamResponse(
  runtime: MaskRuntime,
  bundle: TripoMaskClientBundle,
  path: string,
  body: MaskStreamSendBody,
  signal: AbortSignal,
  registerCleanup: (cleanup: () => void) => void,
): Promise<TripoMaskStreamResponse> {
  if (typeof bundle.client.requestStream === 'function') {
    return streamSendViaClient(bundle, path, body, signal, runtime.sendTimeoutMs, registerCleanup)
  }
  return streamSendViaFetch(runtime, bundle, path, body, signal)
}

async function consumeMaskStreamTerminal(
  bundle: TripoMaskClientBundle,
  response: TripoMaskStreamResponse,
  registerCleanup: (cleanup: () => void) => void,
  onEvent: ((event: TripoMaskStreamEvent) => void) | undefined,
): Promise<TripoMaskTerminalResult> {
  let terminal: TripoMaskTerminalResult | undefined
  let streamError: TripoModuleError | undefined
  const parser = new TripoSseParser((raw) => {
    const normalized = normalizeStreamEvent(raw, bundle.apiKey)
    if (normalized.kind === 'ignore') return
    if (normalized.kind === 'progress') {
      onEvent?.(normalized.event)
      return
    }
    if (normalized.kind === 'error') {
      streamError = normalized.error
      throw new MaskStreamStop()
    }
    terminal = normalized.event
    if (normalized.event.type !== 'limit_reached') {
      onEvent?.(normalized.event)
    }
    throw new MaskStreamStop()
  })
  try {
    await readStreamBody(response, parser, registerCleanup)
    parser.end()
  } catch (error) {
    if (!(error instanceof MaskStreamStop)) throw error
  }
  if (streamError) throw new MaskDefiniteError(streamError)
  if (!terminal) {
    throw new TripoModuleError({
      code: 'tripo_submission_uncertain',
      message: 'Tripo mask message stream ended before a terminal event',
      retryable: false,
      details: { reason: 'stream_interrupted' },
      secrets: [bundle.apiKey],
    })
  }
  return terminal
}

async function performStreamSend(
  runtime: MaskRuntime,
  bundle: TripoMaskClientBundle,
  sessionId: string,
  content: string,
  signal: AbortSignal,
  registerCleanup: (cleanup: () => void) => void,
  onEvent: ((event: TripoMaskStreamEvent) => void) | undefined,
): Promise<TripoMaskTerminalResult> {
  const path = `${OPEN_PATH}/${sessionId}/messages`
  const body = { content, stream: true }
  const response = await acquireMaskStreamResponse(
    runtime,
    bundle,
    path,
    body,
    signal,
    registerCleanup,
  )
  return consumeMaskStreamTerminal(bundle, response, registerCleanup, onEvent)
}

function validateOpenImageInput(image: unknown): Record<string, unknown> {
  if (!isRecord(image) || typeof image.kind !== 'string') {
    throw invalidRequest('input.image', 'input.image must be a TripoInput')
  }
  if (image.kind === 'text' || image.kind === 'task_id' || image.kind === 'session_id') {
    throw invalidRequest(
      'input.image',
      'maskSessions.open image must be a local image file, public URL or file_token',
    )
  }
  if (image.kind === 'url' && !isPublicHttpUrl(image.value)) {
    throw invalidRequest('input.image', 'input.image url must be a public http(s) URL')
  }
  if (image.kind === 'file_token' && !isFileToken(image.value)) {
    throw invalidRequest('input.image', 'input.image is not a valid file_token')
  }
  if (image.kind === 'file' && (typeof image.path !== 'string' || image.path.trim().length === 0)) {
    throw invalidRequest('input.image', 'input.image path is required')
  }
  if (image.kind !== 'file' && image.kind !== 'url' && image.kind !== 'file_token') {
    throw invalidRequest('input.image', 'unsupported image input kind')
  }
  return image
}

function validateOpenInput(input: unknown): {
  autoAnalyze: boolean
  image: Record<string, unknown>
} {
  if (!isRecord(input)) {
    throw invalidRequest('input', 'maskSessions.open input must be an object')
  }
  const autoAnalyze = validateOptionalBoolean(input.autoAnalyze, 'input.autoAnalyze') ?? true
  const image = validateOpenImageInput(input.image)
  return { autoAnalyze, image }
}

async function resolveOpenImageValue(
  image: Record<string, unknown>,
  workspaceDir: string,
  context: TripoCallContext,
  bundle: TripoMaskClientBundle,
): Promise<string> {
  if (image.kind !== 'file') return image.value as string
  let uploaded: TripoFileTokenView
  try {
    uploaded = await bundle.files.upload(
      { path: image.path as string, workspaceDir },
      context.signal ? { signal: context.signal } : undefined,
    )
  } catch (error) {
    throw sanitizeMaskError(error, bundle.apiKey)
  }
  if (
    !uploaded ||
    !isFileToken(uploaded.fileToken) ||
    (uploaded.kind !== undefined && uploaded.kind !== 'image')
  ) {
    throw new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message: 'Tripo image upload did not return an image file_token',
      retryable: true,
      secrets: [bundle.apiKey],
    })
  }
  return uploaded.fileToken
}

async function openMaskSession(
  runtime: MaskRuntime,
  input: unknown,
  context: TripoCallContext,
): Promise<TripoMaskSessionView> {
  const { autoAnalyze, image } = validateOpenInput(input)
  const workspaceDir = requireWorkspace(context)
  const bundle = await resolveBundle(runtime)
  const imageValue = await resolveOpenImageValue(image, workspaceDir, context, bundle)
  let raw: unknown
  try {
    raw = await guardCall(
      runtime.requestTimeoutMs,
      context.signal,
      runtime.clock,
      runtime.controllers,
      async (signal) =>
        bundle.client.requestJson<unknown>({
          method: 'POST',
          path: OPEN_PATH,
          body: { image: imageValue, auto_analyze: autoAnalyze },
          safetyClass: 'billable-submit',
          timeoutMs: runtime.requestTimeoutMs,
          signal,
        }),
    )
  } catch (error) {
    classifyWriteFailure(runtime, error, bundle.apiKey, undefined)
  }
  let view: TripoMaskSessionView
  try {
    view = parseMaskSessionView(raw)
  } catch (error) {
    throw sanitizeMaskError(error, bundle.apiKey)
  }
  if (!isUuid(view.sessionId)) throw malformedMask('maskSessions.open', 'session_id')
  const state = getOrCreateState(runtime, view.sessionId)
  updateViewState(view, state)
  return view
}

async function requestMaskSend(
  runtime: MaskRuntime,
  bundle: TripoMaskClientBundle,
  sessionId: string,
  content: string,
  stream: boolean,
  context: MaskSendContext,
): Promise<TripoMaskTerminalResult> {
  if (stream) {
    return guardCall(
      runtime.sendTimeoutMs,
      context.signal,
      runtime.clock,
      runtime.controllers,
      async (signal, registerCleanup) =>
        performStreamSend(
          runtime,
          bundle,
          sessionId,
          content,
          signal,
          registerCleanup,
          context.onEvent,
        ),
    )
  }
  const raw = await guardCall(
    runtime.sendTimeoutMs,
    context.signal,
    runtime.clock,
    runtime.controllers,
    async (signal) =>
      bundle.client.requestJson<unknown>({
        method: 'POST',
        path: `${OPEN_PATH}/${sessionId}/messages`,
        body: { content, stream: false },
        safetyClass: 'billable-submit',
        timeoutMs: runtime.sendTimeoutMs,
        signal,
      }),
  )
  return parseMaskMessageResult(raw, 'maskSessions.send')
}

async function finalizeMaskSendResult(
  runtime: MaskRuntime,
  state: SessionState,
  workspaceDir: string,
  sessionId: string,
  rawResult: TripoMaskTerminalResult,
  stream: boolean,
  context: MaskSendContext,
): Promise<TripoMaskTerminalResult> {
  let result = rawResult
  if (result.type === 'limit_reached') {
    state.closed = true
    if (state.view) state.view = { ...state.view, status: 'closed' }
    if (result.taskStatus === 'success' && result.maskUrl) {
      const artifact = await publishFinalMask(
        runtime,
        workspaceDir,
        sessionId,
        result.maskUrl,
        context.signal,
      )
      result = { ...result, artifact }
    }
    if (stream) context.onEvent?.(result)
  } else if (result.type === 'mask') {
    if (state.view) state.view = { ...state.view, status: 'awaiting_confirm' }
  }
  return result
}

async function sendMaskSession(
  runtime: MaskRuntime,
  id: string,
  input: unknown,
  context: MaskSendContext,
): Promise<TripoMaskMessageResult> {
  const sessionId = requireSessionId(id)
  if (!isRecord(input)) {
    throw invalidRequest('input', 'maskSessions.send input must be an object')
  }
  const content = validateContent(input.content)
  const stream = validateOptionalBoolean(input.stream, 'input.stream') ?? false
  const workspaceDir = requireWorkspace(context)
  const state = getOrCreateState(runtime, sessionId)
  if (state.uncertain) throw sessionUncertainError(sessionId, 'needs_reconcile')
  if (state.closed) {
    throw invalidRequest('id', 'session is closed and cannot accept messages', {
      sessionId,
    })
  }
  if (state.inFlight) throw sessionBusyError(sessionId)
  state.inFlight = true
  recordUncertainBaseline(state)
  try {
    const bundle = await resolveBundle(runtime)
    let rawResult: TripoMaskTerminalResult
    try {
      rawResult = await requestMaskSend(runtime, bundle, sessionId, content, stream, context)
    } catch (error) {
      classifyWriteFailure(runtime, error, bundle.apiKey, sessionId)
    }
    const result = await finalizeMaskSendResult(
      runtime,
      state,
      workspaceDir,
      sessionId,
      rawResult,
      stream,
      context,
    )
    // A confirmed send changes the server-side session state; the cached
    // view/baseline is stale until a fresh GET establishes it again.
    delete state.view
    state.uncertainBaseline = undefined
    return result
  } finally {
    state.inFlight = false
  }
}

async function requestMaskGetRaw(
  runtime: MaskRuntime,
  bundle: TripoMaskClientBundle,
  sessionId: string,
): Promise<unknown> {
  try {
    return await guardCall(
      runtime.requestTimeoutMs,
      undefined,
      runtime.clock,
      runtime.controllers,
      async (signal) =>
        bundle.client.requestJson<unknown>({
          method: 'GET',
          path: `${OPEN_PATH}/${sessionId}`,
          safetyClass: 'safe-read',
          timeoutMs: runtime.requestTimeoutMs,
          signal,
        }),
    )
  } catch (error) {
    classifyReadFailure(error, bundle.apiKey)
  }
}

function applyMaskSessionViewState(
  state: SessionState,
  view: TripoMaskSessionView,
): TripoMaskSessionView {
  if (state.uncertain) {
    const baseline = state.uncertainBaseline
    if (!baseline) {
      // Cold start or invalidated cache: this safe read establishes a new
      // confirmed baseline but must not clear uncertainty by itself.
      state.uncertainBaseline = snapshotMaskBaseline(view)
      updateViewState(view, state)
      return view
    }
    // Only stable previous-turn progress clears uncertainty; a re-signed
    // mask URL or unchanged view cannot unlock another billable send.
    if (!viewProgressedSinceBaseline(view, baseline)) {
      updateViewState(view, state)
      return view
    }
    state.uncertain = false
    state.uncertainBaseline = undefined
  }
  updateViewState(view, state)
  return view
}

async function getMaskSession(runtime: MaskRuntime, id: string): Promise<TripoMaskSessionView> {
  const sessionId = requireSessionId(id)
  const bundle = await resolveBundle(runtime)
  const raw = await requestMaskGetRaw(runtime, bundle, sessionId)
  let view: TripoMaskSessionView
  try {
    view = parseMaskSessionView(raw)
  } catch (error) {
    throw sanitizeMaskError(error, bundle.apiKey)
  }
  if (view.sessionId !== sessionId) {
    throw malformedMask('maskSessions.get', 'session_id')
  }
  const state = getOrCreateState(runtime, sessionId)
  return applyMaskSessionViewState(state, view)
}

function validateFinishBody(input: unknown): Record<string, TripoJson> {
  const body: Record<string, TripoJson> = {}
  if (input === undefined) return body
  if (!isRecord(input)) {
    throw invalidRequest('input', 'maskSessions.finish input must be an object')
  }
  const version = input.maskVersion
  if (version === null) {
    body.mask_version = null
  } else if (version !== undefined) {
    if (typeof version !== 'number' || !Number.isInteger(version) || version <= 0) {
      throw invalidRequest('input.maskVersion', 'maskVersion must be a positive integer or null')
    }
    body.mask_version = version
  }
  return body
}

async function requestMaskFinishRaw(
  runtime: MaskRuntime,
  bundle: TripoMaskClientBundle,
  sessionId: string,
  body: Record<string, TripoJson>,
  context: TripoCallContext,
): Promise<unknown> {
  try {
    return await guardCall(
      runtime.requestTimeoutMs,
      context.signal,
      runtime.clock,
      runtime.controllers,
      async (signal) =>
        bundle.client.requestJson<unknown>({
          method: 'POST',
          path: `${OPEN_PATH}/${sessionId}/finish`,
          body,
          safetyClass: 'billable-submit',
          timeoutMs: runtime.requestTimeoutMs,
          signal,
        }),
    )
  } catch (error) {
    classifyWriteFailure(runtime, error, bundle.apiKey, sessionId)
  }
}

async function finalizeMaskFinishState(
  runtime: MaskRuntime,
  state: SessionState,
  parsed: ReturnType<typeof parseFinishResponse>,
  workspaceDir: string,
  sessionId: string,
  context: TripoCallContext,
): Promise<TripoMaskFinishView> {
  const view: TripoMaskFinishView = {
    sessionId: parsed.sessionId,
    taskStatus: parsed.taskStatus,
    maskVersion: parsed.taskStatus === 'success' ? parsed.maskVersion : null,
    masks: parsed.masks,
    llmTurns: parsed.llmTurns,
    chargedCredits: parsed.chargedCredits,
  }
  if (parsed.taskStatus === 'success' && parsed.maskUrl) {
    view.artifact = await publishFinalMask(
      runtime,
      workspaceDir,
      sessionId,
      parsed.maskUrl,
      context.signal,
    )
  }
  state.closed = true
  state.uncertain = false
  state.uncertainBaseline = undefined
  if (state.view) {
    state.view = {
      ...state.view,
      status: 'closed',
      finalMaskVersion: parsed.taskStatus === 'success' ? parsed.maskVersion : null,
    }
  }
  return view
}

async function finishMaskSession(
  runtime: MaskRuntime,
  id: string,
  input: unknown,
  context: TripoCallContext,
): Promise<TripoMaskFinishView> {
  const sessionId = requireSessionId(id)
  const body = validateFinishBody(input)
  const workspaceDir = requireWorkspace(context)
  const state = getOrCreateState(runtime, sessionId)
  recordUncertainBaseline(state)
  const bundle = await resolveBundle(runtime)
  const raw = await requestMaskFinishRaw(runtime, bundle, sessionId, body, context)
  let parsed: ReturnType<typeof parseFinishResponse>
  try {
    parsed = parseFinishResponse(raw, 'maskSessions.finish')
  } catch (error) {
    throw sanitizeMaskError(error, bundle.apiKey)
  }
  if (parsed.sessionId !== sessionId) {
    throw malformedMask('maskSessions.finish', 'session_id')
  }
  return finalizeMaskFinishState(runtime, state, parsed, workspaceDir, sessionId, context)
}

function disposeMaskSessions(runtime: MaskRuntime): void {
  for (const controller of runtime.controllers) {
    try {
      controller.abort()
    } catch {
      // ignore
    }
  }
  runtime.controllers.clear()
  runtime.sessions.clear()
}

export function createTripoMaskSessions(deps: TripoMaskSessionsDeps): TripoMaskSessions {
  const runtime = createMaskRuntime(deps)
  const service: TripoMaskSessions = {
    open: (input, context) => openMaskSession(runtime, input, context),
    send: (id, input, context) => sendMaskSession(runtime, id, input, context),
    get: (id) => getMaskSession(runtime, id),
    finish: (id, input, context) => finishMaskSession(runtime, id, input, context),
    dispose: () => disposeMaskSessions(runtime),
  }
  return Object.freeze(service)
}
