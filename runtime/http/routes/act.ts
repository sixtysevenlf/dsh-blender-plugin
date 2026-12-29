import { objArg } from './deps.js'
import type { HttpRouteDeps } from './deps.js'
import { errorMessage, errorField } from '../../core/json.js'
import { gateResponse, sessionWriteGateFor } from '../session-gate.js'
import type { RequestContext } from '../context.js'
import { verifiedModelingCall } from '../delegation-channel.js'
import {
  MODELING_TIMEOUT_MS,
  hasModelingField,
  modelingActOutcome,
  modelingBoundContext,
  modelingCallerRole,
  modelingFailure,
  modelingInstruction,
  safeModelingError,
  validateModelingRequest,
  type ModelingBoundContext,
  type ModelingRequest,
} from '../../core/dispatcher/modeling.js'

type VerifiedRole =
  | { ok: true; caller: NonNullable<RequestContext['caller']>; role: 'main' | 'sub' }
  | { ok: false; code: 'caller_identity_required' | 'scope_forbidden' }

function verifiedCallRole(ctx: RequestContext): VerifiedRole {
  const caller = ctx.caller
  if (!caller) return { ok: false, code: 'caller_identity_required' }
  const proof = verifiedModelingCall(caller)
  const role = modelingCallerRole({
    callerRole: caller.role,
    parentAgentId: caller.parentAgentId,
    proofRole: proof?.role,
    live: proof?.live() === true,
  })
  return role ? { ok: true, caller, role } : { ok: false, code: 'scope_forbidden' }
}

function roleFailure(
  code: 'caller_identity_required' | 'scope_forbidden',
): Record<string, unknown> {
  return code === 'caller_identity_required'
    ? modelingFailure('caller_identity_required', 'modeling requires complete Host caller identity')
    : modelingFailure('scope_forbidden', 'unverified supervised modeling call')
}

/** Take the session py lock (waiting up to waitMs); a failure is already a gate body. */
async function takePyLock(
  payload: Record<string, unknown>,
  caller: RequestContext['caller'],
  registry: HttpRouteDeps['sessionRegistry'] | null,
): Promise<{ gate: Record<string, unknown> | null; held: boolean; sessionId: string | null }> {
  if (!caller || !registry) return { gate: null, held: false, sessionId: null }
  const sessionId = payload.sessionId === undefined ? undefined : String(payload.sessionId)
  const begin = await registry.beginPy(caller, sessionId, Number(payload.waitMs) || 0)
  return begin.ok
    ? { gate: null, held: true, sessionId: begin.sessionId }
    : { gate: gateResponse(begin), held: false, sessionId: null }
}

/** A timed-out call is still running inside Blender: keep the lock and say so. */
function pyTimeoutBody(
  payload: Record<string, unknown>,
  caller: RequestContext['caller'],
  registry: HttpRouteDeps['sessionRegistry'] | null,
): Record<string, unknown> | null {
  if (!caller || !registry) return null
  const sessionId = payload.sessionId === undefined ? undefined : String(payload.sessionId)
  const still = registry.timeoutPy(caller, sessionId)
  return still.ok ? null : gateResponse(still)
}

/** Successful act receipt: one place for the fields the tools read. */
function actReply(o: Record<string, unknown>, t0: number): Record<string, unknown> {
  return {
    ok: o.ok !== false,
    ms: o.ms != null ? o.ms : Date.now() - t0,
    mainThreadMs: o.mainThreadMs != null ? o.mainThreadMs : null,
    executed: !!o.executed,
    stdout: String(o.stdout || ''),
    stderr: String(o.stderr || ''),
    error: o.error || null,
    traceback: o.traceback || null,
    file: o.file || null,
    marker_missing: !!o.marker_missing,
    sceneEpoch: o.sceneEpoch || null,
    errorKind: o.error ? 'execution' : null,
  }
}

function modelingActPreflight(
  ctx: RequestContext,
  payload: Record<string, unknown>,
): ModelingRequest | null {
  const validated = validateModelingRequest(payload, 'act')
  if (!validated.ok) {
    ctx.json(
      409,
      modelingFailure(validated.code, validated.message, validated.op ? { op: validated.op } : {}),
    )
    return null
  }
  const verified = verifiedCallRole(ctx)
  if (!verified.ok) {
    ctx.json(409, roleFailure(verified.code))
    return null
  }
  return validated.request
}

type ModelingWriteCall =
  { ok: true; context: ModelingBoundContext } | { ok: false; body: Record<string, unknown> }

function modelingWriteCall(
  E: HttpRouteDeps,
  ctx: RequestContext,
  request: ModelingRequest,
  acquiredSessionId: string | null,
): ModelingWriteCall {
  const verified = verifiedCallRole(ctx)
  if (!verified.ok) return { ok: false, body: roleFailure(verified.code) }
  const { caller, role } = verified
  const registry = E.sessionRegistry
  registry.guiConnectionCounts()
  const session = registry.getSession(request.sessionId)
  if (
    !session ||
    acquiredSessionId !== request.sessionId ||
    session.id !== request.sessionId ||
    session.instanceId !== request.instanceId ||
    session.status !== 'ready'
  ) {
    return {
      ok: false,
      body: modelingFailure(
        'session_in_use',
        'modeling session or instance changed after lock acquisition',
        { op: request.op },
      ),
    }
  }
  const failure = sessionWriteGateFor(
    caller,
    registry,
    {
      sessionId: request.sessionId,
      instanceId: request.instanceId,
      py: true,
      write_scope: 'exclusive',
    },
    'exclusive',
    { pyLock: false },
  )
  if (failure) return { ok: false, body: gateResponse(failure) }
  const still = verifiedCallRole(ctx)
  if (!still.ok || still.role !== role || still.caller.agentId !== caller.agentId) {
    return { ok: false, body: roleFailure('scope_forbidden') }
  }
  const context = modelingBoundContext({
    callerId: caller.agentId,
    role,
    sessionId: session.id,
    effect: 'write',
  })
  if (!context) {
    return {
      ok: false,
      body: modelingFailure('scope_forbidden', 'modeling call context is unavailable', {
        op: request.op,
      }),
    }
  }
  return { ok: true, context }
}

function respondModelingAct(
  E: HttpRouteDeps,
  ctx: RequestContext,
  request: ModelingRequest,
  out: unknown,
): void {
  const outcome = modelingActOutcome(out, request.op)
  if (!outcome.ok) {
    E.stats.lastError = safeModelingError(outcome.failure.error ?? 'modeling execution failed')
    ctx.json(200, outcome.failure)
    return
  }
  E.stats.lastError = null
  ctx.json(200, outcome)
}

function respondActSuccess(
  E: HttpRouteDeps,
  ctx: RequestContext,
  request: ModelingRequest | null,
  out: Record<string, unknown>,
  t0: number,
): void {
  if (request) {
    respondModelingAct(E, ctx, request, out)
    return
  }
  E.stats.lastError = null
  ctx.json(200, actReply(out || {}, t0))
}

function respondActError(
  E: HttpRouteDeps,
  ctx: RequestContext,
  payload: Record<string, unknown>,
  caller: RequestContext['caller'],
  registry: HttpRouteDeps['sessionRegistry'] | null,
  request: ModelingRequest | null,
  e: unknown,
  t0: number,
  pyHeld: boolean,
): boolean {
  const rawError = errorMessage(e)
  E.stats.acts++
  E.stats.lastError = request ? safeModelingError(rawError) : rawError
  const timedOut = errorField(e, 'code') === 'addon_timeout' || /addon timeout/i.test(rawError)
  if (pyHeld && timedOut) {
    const still = pyTimeoutBody(payload, caller, registry)
    if (still) ctx.json(409, still)
    else if (request)
      ctx.json(200, modelingFailure('backend_error', E.stats.lastError, { op: request.op }))
    else ctx.json(200, legacyActError(e, t0, E.stats.lastError))
    return false
  }
  if (request) {
    ctx.json(200, modelingFailure('backend_error', E.stats.lastError, { op: request.op }))
  } else {
    ctx.json(200, legacyActError(e, t0, E.stats.lastError))
  }
  return pyHeld
}

function legacyActError(e: unknown, t0: number, error: string): Record<string, unknown> {
  return {
    ok: false,
    ms: Date.now() - t0,
    error,
    errorKind: errorField(e, 'kind') || null,
    diagnosis: errorField(e, 'diagnosis') || null,
  }
}

// HTTP 路由 /act：Python 执行
export function createActRoutes(E: HttpRouteDeps) {
  const { engine, pushRtt, stats } = E
  return {
    async act(ctx: RequestContext): Promise<void> {
      const payload = ctx.payload
      const modeling = hasModelingField(payload)
      const modelingRequest = modeling ? modelingActPreflight(ctx, payload) : null
      if (modeling && !modelingRequest) return
      const isPy = payload.py === true
      const caller = isPy ? ctx.caller : null
      const registry = caller ? E.sessionRegistry : null
      const lock = await takePyLock(payload, caller, registry)
      if (lock.gate) return ctx.json(409, lock.gate)
      let pyHeld = lock.held
      let modelingContext: ModelingBoundContext | null = null
      if (modelingRequest) {
        const checked = modelingWriteCall(E, ctx, modelingRequest, lock.sessionId)
        if (!checked.ok) {
          if (pyHeld && caller && registry) registry.endPy(caller, lock.sessionId ?? undefined)
          return ctx.json(409, checked.body)
        }
        modelingContext = checked.context
      }
      const t0 = Date.now()
      const endSessionId = modelingRequest
        ? (lock.sessionId ?? modelingRequest.sessionId)
        : payload.sessionId
      try {
        const out = objArg(
          modelingRequest && modelingContext
            ? await engine.act(
                modelingInstruction(modelingRequest, modelingContext),
                MODELING_TIMEOUT_MS,
                null,
                modelingRequest.instanceId,
                'modeling',
              )
            : await engine.act(
                payload.code || '',
                Number(payload.timeoutMs) || 120000,
                payload.file || null,
                payload.instanceId === undefined ? '' : String(payload.instanceId),
              ),
        )
        stats.acts++
        stats.lastActMs = Date.now() - t0
        pushRtt('act', stats.lastActMs)
        respondActSuccess(E, ctx, modelingRequest, out, t0)
      } catch (e) {
        pyHeld = respondActError(E, ctx, payload, caller, registry, modelingRequest, e, t0, pyHeld)
      } finally {
        if (pyHeld && caller && registry) {
          registry.endPy(caller, endSessionId === undefined ? undefined : String(endSessionId))
        }
      }
      return
    },
  }
}
