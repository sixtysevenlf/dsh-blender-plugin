import type { IncomingMessage, ServerResponse } from 'node:http'
import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { legacyPayload } from '../middleware.js'
import { errorMessage, errorField } from '../../core/json.js'
// HTTP 路由 /plan：契约层/规划器/catalog
export function createPlanRoutes(E: HttpRouteDeps) {
  const { engine, json, pushRtt, stats } = E
  return {
    async plan(
      req: IncomingMessage,
      res: ServerResponse,
      _url: URL,
      _p: string,
      ctx?: RequestContext,
    ): Promise<void> {
      // 契约层与规划器统一入口：op + args
      const payload = ctx ? ctx.payload : await legacyPayload(req)
      const op = String(payload.op || 'status')
      stats.plan = (stats.plan || 0) + 1
      const t0p = Date.now()
      try {
        const out2 = await engine.plan(op, payload.args || {})
        stats.lastPlanMs = Date.now() - t0p
        pushRtt('plan', stats.lastPlanMs)
        json(res, 200, { ok: true, op: op, result: out2 })
      } catch (e) {
        stats.lastError = errorMessage(e)
        json(res, 200, {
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
