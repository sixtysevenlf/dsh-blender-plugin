import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'
import {
  MODELING_TIMEOUT_MS,
  hasModelingField,
  modelingActOutcome,
  modelingFailure,
  modelingInstruction,
  validateModelingRequest,
} from '../../core/dispatcher/modeling.js'
// HTTP 路由 /plan：契约层/规划器/catalog
export function createPlanRoutes(E: HttpRouteDeps) {
  const { engine, pushRtt, stats } = E
  return {
    async plan(ctx: RequestContext): Promise<void> {
      // 契约层与规划器统一入口：op + args
      const payload = ctx.payload
      if (hasModelingField(payload)) {
        const t0m = Date.now()
        stats.plan = (stats.plan || 0) + 1
        const validated = validateModelingRequest(payload, 'plan')
        if (!validated.ok) {
          stats.lastError = validated.message
          ctx.json(
            200,
            modelingFailure(
              validated.code,
              validated.message,
              validated.op ? { op: validated.op } : {},
            ),
          )
          return
        }
        const request = validated.request
        try {
          const out = await engine.act(
            modelingInstruction(request),
            MODELING_TIMEOUT_MS,
            null,
            request.instanceId,
          )
          const outcome = modelingActOutcome(out, request.op)
          if (!outcome.ok) {
            stats.lastError = String(outcome.failure.error || 'modeling execution failed')
            ctx.json(200, outcome.failure)
            return
          }
          stats.lastPlanMs = Date.now() - t0m
          pushRtt('plan', stats.lastPlanMs)
          stats.lastError = null
          ctx.json(200, outcome)
        } catch (e) {
          stats.lastError = errorMessage(e)
          ctx.json(200, modelingFailure('backend_error', stats.lastError, { op: request.op }))
        }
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
