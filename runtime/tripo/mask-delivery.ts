// Final mask delivery state: closed confirmation is locked before any fetch or
// publish, and failed downloads keep an in-memory pending result for local-only
// retries without issuing new session API writes or reads.
import type {
  TripoArtifact,
  TripoCallContext,
  TripoMaskFinishView,
  TripoMaskMessageResult,
} from './types.js'
import { maskSessionClosedError } from './mask-core.js'
import type { MaskFinishResponse, PendingMaskDelivery, SessionState } from './mask-core.js'
import { publishFinalMask } from './mask-runtime.js'
import type { MaskRuntime, MaskSendContext } from './mask-runtime.js'

export function lockMaskSessionClosed(state: SessionState, finalMaskVersion: number | null): void {
  state.closed = true
  state.uncertain = false
  state.uncertainBaseline = undefined
  if (state.view) {
    state.view = { ...state.view, status: 'closed', finalMaskVersion }
  }
}

function pendingMaskUrl(pending: PendingMaskDelivery): string | undefined {
  return pending.kind === 'finish' ? pending.parsed.maskUrl : pending.result.maskUrl
}

async function deliverPendingFinalMask(
  runtime: MaskRuntime,
  state: SessionState,
  workspaceDir: string,
  sessionId: string,
  signal: AbortSignal | undefined,
): Promise<TripoArtifact> {
  const pending = state.pendingDelivery
  const url = pending ? pendingMaskUrl(pending) : undefined
  if (!pending || !url) throw maskSessionClosedError(sessionId)
  const artifact = await publishFinalMask(runtime, workspaceDir, sessionId, url, signal)
  state.pendingDelivery = undefined
  return artifact
}

export async function finalizeMaskSendResult(
  runtime: MaskRuntime,
  state: SessionState,
  workspaceDir: string,
  sessionId: string,
  rawResult: TripoMaskMessageResult,
  stream: boolean,
  context: MaskSendContext,
): Promise<TripoMaskMessageResult> {
  let result = rawResult
  if (result.type === 'limit_reached') {
    lockMaskSessionClosed(state, result.maskVersion ?? null)
    if (result.taskStatus === 'success' && result.maskUrl) {
      state.pendingDelivery = { kind: 'limit_reached', result }
      const artifact = await deliverPendingFinalMask(
        runtime,
        state,
        workspaceDir,
        sessionId,
        context.signal,
      )
      result = { ...result, artifact }
    } else {
      state.pendingDelivery = undefined
    }
    if (stream) context.onEvent?.(result)
  } else if (result.type === 'mask') {
    if (state.view) state.view = { ...state.view, status: 'awaiting_confirm' }
  }
  return result
}

export async function retryLocalMaskSend(
  runtime: MaskRuntime,
  state: SessionState,
  sessionId: string,
  workspaceDir: string,
  context: MaskSendContext,
): Promise<TripoMaskMessageResult> {
  const pending = state.pendingDelivery
  if (!pending || pending.kind !== 'limit_reached') throw maskSessionClosedError(sessionId)
  state.inFlight = true
  try {
    const artifact = await deliverPendingFinalMask(
      runtime,
      state,
      workspaceDir,
      sessionId,
      context.signal,
    )
    return { ...pending.result, artifact }
  } finally {
    state.inFlight = false
  }
}

export function buildMaskFinishView(parsed: MaskFinishResponse): TripoMaskFinishView {
  return {
    sessionId: parsed.sessionId,
    taskStatus: parsed.taskStatus,
    maskVersion: parsed.taskStatus === 'success' ? parsed.maskVersion : null,
    masks: parsed.masks,
    llmTurns: parsed.llmTurns,
    chargedCredits: parsed.chargedCredits,
  }
}

export async function finalizeMaskFinishState(
  runtime: MaskRuntime,
  state: SessionState,
  parsed: MaskFinishResponse,
  workspaceDir: string,
  sessionId: string,
  signal: AbortSignal | undefined,
): Promise<TripoMaskFinishView> {
  lockMaskSessionClosed(state, parsed.taskStatus === 'success' ? parsed.maskVersion : null)
  const view = buildMaskFinishView(parsed)
  if (parsed.taskStatus === 'success' && parsed.maskUrl) {
    state.pendingDelivery = { kind: 'finish', parsed }
    view.artifact = await deliverPendingFinalMask(runtime, state, workspaceDir, sessionId, signal)
  } else {
    state.pendingDelivery = undefined
  }
  return view
}

export async function retryLocalMaskFinish(
  runtime: MaskRuntime,
  state: SessionState,
  sessionId: string,
  workspaceDir: string,
  context: TripoCallContext,
): Promise<TripoMaskFinishView> {
  const pending = state.pendingDelivery
  if (!pending) throw maskSessionClosedError(sessionId)
  state.inFlight = true
  try {
    if (pending.kind === 'finish') {
      return await finalizeMaskFinishState(
        runtime,
        state,
        pending.parsed,
        workspaceDir,
        sessionId,
        context.signal,
      )
    }
    const result = pending.result
    const view: TripoMaskFinishView = {
      sessionId,
      taskStatus: result.taskStatus,
      maskVersion: result.taskStatus === 'success' ? (result.maskVersion ?? null) : null,
      masks: result.masks,
      llmTurns: result.llmTurns,
      chargedCredits: result.chargedCredits,
    }
    if (result.taskStatus === 'success' && result.maskUrl) {
      view.artifact = await deliverPendingFinalMask(
        runtime,
        state,
        workspaceDir,
        sessionId,
        context.signal,
      )
    } else {
      state.pendingDelivery = undefined
    }
    return view
  } finally {
    state.inFlight = false
  }
}
