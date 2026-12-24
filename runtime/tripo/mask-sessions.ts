// Conversational segmentation mask sessions entry: owns the factory and re-exports public session types.
import { isFileToken, isPublicHttpUrl, isUuid, requireWorkspace } from './capabilities.js'
import { invalidRequest, TripoModuleError } from './errors.js'
import type {
  TripoCallContext,
  TripoFileTokenView,
  TripoJson,
  TripoMaskFinishView,
  TripoMaskMessageResult,
  TripoMaskSessionView,
  TripoMaskTerminalResult,
} from './types.js'
import {
  OPEN_PATH,
  isRecord,
  sanitizeMaskError,
  sessionUncertainError,
  sessionBusyError,
  maskSessionClosedError,
  assertMaskWriteGuard,
  malformedMask,
  guardCall,
} from './mask-core.js'
import type {
  TripoMaskClientBundle,
  TripoMaskSessionsDeps,
  TripoMaskSessions,
  SessionState,
} from './mask-core.js'
import {
  requireSessionId,
  parseMaskSessionView,
  parseMaskMessageResult,
  parseFinishResponse,
} from './mask-parsers.js'
import { validateContent, validateOptionalBoolean } from './mask-stream.js'
import {
  createMaskRuntime,
  getOrCreateState,
  updateViewState,
  snapshotMaskBaseline,
  recordUncertainBaseline,
  viewProgressedSinceBaseline,
  resolveBundle,
  classifyWriteFailure,
  classifyReadFailure,
  publishFinalMask,
  performStreamSend,
} from './mask-runtime.js'
import type { MaskRuntime, MaskSendContext } from './mask-runtime.js'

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
  assertMaskWriteGuard(state, sessionId)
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

function buildMaskFinishView(parsed: ReturnType<typeof parseFinishResponse>): TripoMaskFinishView {
  return {
    sessionId: parsed.sessionId,
    taskStatus: parsed.taskStatus,
    maskVersion: parsed.taskStatus === 'success' ? parsed.maskVersion : null,
    masks: parsed.masks,
    llmTurns: parsed.llmTurns,
    chargedCredits: parsed.chargedCredits,
  }
}

function lockMaskFinishClosed(
  state: SessionState,
  parsed: ReturnType<typeof parseFinishResponse>,
): void {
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
}

async function finalizeMaskFinishState(
  runtime: MaskRuntime,
  state: SessionState,
  parsed: ReturnType<typeof parseFinishResponse>,
  workspaceDir: string,
  sessionId: string,
  context: TripoCallContext,
): Promise<TripoMaskFinishView> {
  lockMaskFinishClosed(state, parsed)
  const view = buildMaskFinishView(parsed)
  if (parsed.taskStatus === 'success' && parsed.maskUrl) {
    state.pendingFinish = parsed
    view.artifact = await publishFinalMask(
      runtime,
      workspaceDir,
      sessionId,
      parsed.maskUrl,
      context.signal,
    )
    state.pendingFinish = undefined
  } else {
    state.pendingFinish = undefined
  }
  return view
}

async function retryLocalMaskFinish(
  runtime: MaskRuntime,
  state: SessionState,
  sessionId: string,
  workspaceDir: string,
  context: TripoCallContext,
): Promise<TripoMaskFinishView> {
  const pending = state.pendingFinish
  if (!pending) throw maskSessionClosedError(sessionId)
  state.inFlight = true
  try {
    return await finalizeMaskFinishState(runtime, state, pending, workspaceDir, sessionId, context)
  } finally {
    state.inFlight = false
  }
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
  if (state.uncertain) throw sessionUncertainError(sessionId, 'needs_reconcile')
  if (state.inFlight) throw sessionBusyError(sessionId)
  if (state.closed) {
    return retryLocalMaskFinish(runtime, state, sessionId, workspaceDir, context)
  }
  state.inFlight = true
  recordUncertainBaseline(state)
  try {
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
    return await finalizeMaskFinishState(runtime, state, parsed, workspaceDir, sessionId, context)
  } finally {
    state.inFlight = false
  }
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

export type {
  TripoMaskRequestClient,
  TripoMaskStreamResponse,
  TripoMaskStreamHandle,
  TripoMaskClientBundle,
  TripoMaskClock,
  TripoMaskSessionsDeps,
  TripoMaskSessions,
} from './mask-core.js'
