import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'
import { verifiedModelingCall } from '../delegation-channel.js'
import { gateResponse, sessionReadGateFor } from '../session-gate.js'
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

type ModelingReadCall =
  | { ok: true; context: ModelingBoundContext }
  | { ok: false; status: number; body: Record<string, unknown> }

function modelingReadCall(
  E: HttpRouteDeps,
  ctx: RequestContext,
  request: ModelingRequest,
): ModelingReadCall {
  const caller = ctx.caller
  if (!caller) {
    return {
      ok: false,
      status: 409,
      body: modelingFailure(
        'caller_identity_required',
        'modeling requires complete Host caller identity',
      ),
    }
  }
  const proof = verifiedModelingCall(caller)
  const role = modelingCallerRole({
    callerRole: caller.role,
    parentAgentId: caller.parentAgentId,
    proofRole: proof?.role,
    live: proof?.live() === true,
  })
  if (!role) {
    return {
      ok: false,
      status: 409,
      body: modelingFailure('scope_forbidden', 'unverified supervised modeling call'),
    }
  }
  const registry = E.sessionRegistry
  registry.guiConnectionCounts()
  const session = registry.getSession(request.sessionId)
  if (
    !session ||
    session.id !== request.sessionId ||
    session.instanceId !== request.instanceId ||
    session.status !== 'ready'
  ) {
    return {
      ok: false,
      status: 409,
      body: modelingFailure(
        'session_unavailable',
        'modeling session is not ready for this instance',
        { op: request.op },
      ),
    }
  }
  const failure = sessionReadGateFor(caller, registry, {
    sessionId: request.sessionId,
    instanceId: request.instanceId,
  })
  if (failure) return { ok: false, status: 409, body: gateResponse(failure) }
  const context = modelingBoundContext({
    callerId: caller.agentId,
    role,
    sessionId: session.id,
    effect: 'read',
  })
  if (!context) {
    return {
      ok: false,
      status: 409,
      body: modelingFailure('scope_forbidden', 'modeling call context is unavailable', {
        op: request.op,
      }),
    }
  }
  return { ok: true, context }
}

async function runModelingPlan(
  E: HttpRouteDeps,
  ctx: RequestContext,
  payload: Record<string, unknown>,
): Promise<void> {
  const t0 = Date.now()
  E.stats.plan = (E.stats.plan || 0) + 1
  // The existing proof covers the entire body. Never read a decision from modeling.input.
  const evaluation = payload.decision_context
  const validated = validateModelingRequest(payload, 'plan')
  if (!validated.ok) {
    E.stats.lastError = validated.message
    ctx.json(
      200,
      modelingFailure(validated.code, validated.message, validated.op ? { op: validated.op } : {}),
    )
    return
  }
  const request = validated.request
  const call = modelingReadCall(E, ctx, request)
  if (!call.ok) {
    E.stats.lastError = String(call.body.error || 'modeling call rejected')
    ctx.json(call.status, call.body)
    return
  }
  if (
    evaluation !== undefined &&
    (request.op !== 'modeling_evaluate' ||
      call.context.caller.role !== 'main' ||
      ctx.caller?.dshSessionId !== call.context.caller.id)
  ) {
    ctx.json(
      409,
      modelingFailure('scope_forbidden', 'decision context requires a supervised main evaluation'),
    )
    return
  }
  try {
    const out = await E.engine.act(
      modelingInstruction(request, call.context, evaluation),
      MODELING_TIMEOUT_MS,
      null,
      request.instanceId,
      'modeling',
    )
    const outcome = modelingActOutcome(out, request.op)
    if (!outcome.ok) {
      E.stats.lastError = safeModelingError(outcome.failure.error ?? 'modeling execution failed')
      ctx.json(200, outcome.failure)
      return
    }
    E.stats.lastPlanMs = Date.now() - t0
    E.pushRtt('plan', E.stats.lastPlanMs)
    E.stats.lastError = null
    ctx.json(200, outcome)
  } catch (e) {
    E.stats.lastError = safeModelingError(e)
    ctx.json(200, modelingFailure('backend_error', E.stats.lastError, { op: request.op }))
  }
}

// HTTP 路由 /plan：契约层/规划器/catalog
export function createPlanRoutes(E: HttpRouteDeps) {
  const { engine, pushRtt, stats } = E
  return {
    async plan(ctx: RequestContext): Promise<void> {
      // 契约层与规划器统一入口：op + args
      const payload = ctx.payload
      if (hasModelingField(payload)) {
        await runModelingPlan(E, ctx, payload)
        return
      }
      const op = String(payload.op || 'status')
      stats.plan = (stats.plan || 0) + 1
      const t0p = Date.now()
      try {
        const out2 = await engine.plan(op, payload.args || {})
        stats.lastPlanMs = Date.now() - t0p
        pushRtt('plan', stats.lastPlanMs)
        ctx.json(200, { ok: true, op: op, result: out2 })
      } catch (e) {
        stats.lastError = errorMessage(e)
        ctx.json(200, {
          ok: false,
          op: op,
          error: stats.lastError,
          diagnosis: errorField(e, 'diagnosis') || null,
        })
      }
      return
    },
  }
}
