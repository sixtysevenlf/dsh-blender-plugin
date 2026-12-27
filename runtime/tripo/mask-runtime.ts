import { downloadTripoMaskArtifact } from './download.js'
import { invalidRequest, TripoModuleError } from './errors.js'
import { TripoSseParser } from './mask-sse.js'
import type {
  TripoArtifact,
  TripoCallContext,
  TripoMaskSessionView,
  TripoMaskStreamEvent,
  TripoMaskTerminalResult,
} from './types.js'
import {
  OPEN_PATH,
  DEFAULT_SEND_TIMEOUT_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  RETRY_BASE_URL,
  MaskGuardError,
  MaskDefiniteError,
  MaskStreamStop,
  defaultClock,
  sanitizeMaskError,
  sessionUncertainError,
  sessionBusyError,
  previousMessageStillRunning,
  isUncertainWriteError,
} from './mask-core.js'
import type {
  TripoMaskStreamResponse,
  TripoMaskStreamHandle,
  TripoMaskClientBundle,
  TripoMaskClock,
  TripoMaskSessionsDeps,
  MaskSessionBaseline,
  SessionState,
} from './mask-core.js'
import { classifyMaskHttpError } from './mask-parsers.js'
import { readStreamBody, normalizeStreamEvent } from './mask-stream.js'

export interface MaskRuntime {
  deps: TripoMaskSessionsDeps
  clock: TripoMaskClock
  fetchImpl: typeof fetch | undefined
  sendTimeoutMs: number
  requestTimeoutMs: number
  sessions: Map<string, SessionState>
  controllers: Set<AbortController>
}

export type MaskSendContext = TripoCallContext & {
  onEvent?: (event: TripoMaskStreamEvent) => void
}

export type MaskStreamSendBody = { content: string; stream: boolean }

export function createMaskRuntime(deps: TripoMaskSessionsDeps): MaskRuntime {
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

export function getOrCreateState(runtime: MaskRuntime, sessionId: string): SessionState {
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

export function updateViewState(view: TripoMaskSessionView, state: SessionState): void {
  state.view = view
  state.closed = state.closed || view.status === 'closed'
}

export function snapshotMaskBaseline(view: TripoMaskSessionView): MaskSessionBaseline {
  return {
    status: view.status,
    turnCount: view.turnCount,
    assistantMessages: view.messages
      .filter((message) => message.role === 'assistant')
      .map((message) => `${message.createdAt}\u0000${message.content}`),
    masks: view.masks.map((mask) => `${mask.version}\u0000${mask.prompt}\u0000${mask.createdAt}`),
  }
}

export function recordUncertainBaseline(state: SessionState): void {
  if (state.uncertainBaseline !== undefined && state.uncertain) return
  state.uncertainBaseline = state.view ? snapshotMaskBaseline(state.view) : undefined
}

export function viewProgressedSinceBaseline(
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

export async function resolveBundle(runtime: MaskRuntime): Promise<TripoMaskClientBundle> {
  try {
    return await runtime.deps.getClient()
  } catch (error) {
    if (error instanceof TripoModuleError) throw error
    throw sanitizeMaskError(error, undefined)
  }
}

export function classifyWriteFailure(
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

export function classifyReadFailure(error: unknown, apiKey: string): never {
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

export async function publishFinalMask(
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

export function maskStreamUpstreamError(status: number, apiKey: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_submission_uncertain',
    message: 'Tripo mask message stream failed with an upstream error',
    retryable: false,
    httpStatus: status,
    details: { httpStatus: status },
    secrets: [apiKey],
  })
}

export async function streamSendViaClient(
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

export async function streamSendViaFetch(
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

export async function acquireMaskStreamResponse(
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

export async function consumeMaskStreamTerminal(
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

export async function performStreamSend(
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
