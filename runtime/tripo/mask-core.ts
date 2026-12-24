// Conversational segmentation mask sessions. This is an independent
// interactive namespace: sessions are memory-only and never written to the
// task store, never polled by the reconciler, and billable writes are never
// automatically replayed after timeout/network/5xx/abort.
import { invalidRequest, redactTripoText, TripoModuleError } from './errors.js'
import type { TripoFilesUploader } from './inputs.js'
import type { TripoRequestOptions } from './transport.js'
import type {
  TripoCallContext,
  TripoInput,
  TripoJson,
  TripoMaskFinishView,
  TripoMaskMessageResult,
  TripoMaskSessionView,
  TripoMaskStreamEvent,
} from './types.js'

export const OPEN_PATH = '/mesh/segment-mask/sessions'
export const CONTENT_MAX_LENGTH = 4000
export const DEFAULT_SEND_TIMEOUT_MS = 300_000
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
export const RETRY_BASE_URL = 'https://openapi.tripo3d.ai/v3'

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

export interface MaskSessionBaseline {
  status: TripoMaskSessionView['status']
  turnCount: number
  assistantMessages: string[]
  masks: string[]
}

export interface MaskFinishResponse {
  sessionId: string
  taskStatus: 'success' | 'cancelled'
  maskVersion: number | null
  maskUrl?: string
  masks: number
  llmTurns: number
  chargedCredits: number
}

export type MaskLimitReachedResult = Extract<TripoMaskMessageResult, { type: 'limit_reached' }>

export interface PendingFinishDelivery {
  kind: 'finish'
  parsed: MaskFinishResponse
}

export interface PendingLimitDelivery {
  kind: 'limit_reached'
  result: MaskLimitReachedResult
}

export type PendingMaskDelivery = PendingFinishDelivery | PendingLimitDelivery

export interface SessionState {
  sessionId: string
  view?: TripoMaskSessionView
  inFlight: boolean
  uncertain: boolean
  closed: boolean
  uncertainBaseline?: MaskSessionBaseline
  pendingDelivery?: PendingMaskDelivery
}

export class MaskGuardError extends Error {
  readonly kind: 'timeout' | 'aborted'
  constructor(kind: 'timeout' | 'aborted') {
    super(kind)
    this.name = 'MaskGuardError'
    this.kind = kind
  }
}

export class MaskDefiniteError extends Error {
  readonly tripoError: TripoModuleError
  constructor(error: TripoModuleError) {
    super('mask definite error')
    this.name = 'MaskDefiniteError'
    this.tripoError = error
  }
}

export class MaskStreamStop extends Error {
  constructor() {
    super('mask stream stop')
    this.name = 'MaskStreamStop'
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function defaultClock(): TripoMaskClock {
  return {
    setTimeout(handler, timeoutMs) {
      return setTimeout(handler, timeoutMs)
    },
    clearTimeout(handle) {
      clearTimeout(handle as ReturnType<typeof setTimeout>)
    },
  }
}

export function redactMaskText(text: string, secrets: readonly string[] = []): string {
  return redactTripoText(text, secrets).replace(/https?:\/\/[^\s"'<>]+/g, '[REDACTED_URL]')
}

export function redactMaskJson(value: TripoJson, secrets: readonly string[]): TripoJson {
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

export function sanitizeMaskError(error: unknown, apiKey: string | undefined): TripoModuleError {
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

export function sessionUncertainError(sessionId?: string, reason?: string): TripoModuleError {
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

export function maskSessionClosedError(sessionId?: string): TripoModuleError {
  return invalidRequest('id', 'session is closed and cannot accept writes', {
    ...(sessionId ? { sessionId } : {}),
  })
}

export function sessionBusyError(sessionId?: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_session_busy',
    message: 'Tripo session already has a message in progress',
    retryable: true,
    details: sessionId ? { sessionId } : {},
  })
}

export function malformedMask(operation: string, field?: string): TripoModuleError {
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

export function previousMessageStillRunning(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /previous\s+message.*still\s+running|still\s+running/i.test(message)
}

export function isUncertainWriteError(error: unknown): boolean {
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

export async function guardCall<T>(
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
