import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'
// HTTP 路由 /opt：优化
export function createOptRoutes(E: HttpRouteDeps) {
  const { engine, stats } = E
  return {
    async opt(ctx: RequestContext): Promise<void> {
      const payload = ctx.payload
      const op = String(payload.op || 'opt_analyze')
      stats.opt = (stats.opt || 0) + 1
      try {
        const out = await engine.opt(op, payload.args)
        ctx.json(200, { ok: true, op: op, result: out })
      } catch (e) {
        ctx.json(200, {
          ok: false,
          op: op,
          error: errorMessage(e),
          diagnosis: errorField(e, 'diagnosis') || null,
        })
      }
      return
    },
  }
}
