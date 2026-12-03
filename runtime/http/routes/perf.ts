import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'
// HTTP 路由 /perf：性能诊断
export function createPerfRoutes(E: HttpRouteDeps) {
  const { engine, stats } = E
  return {
    async perf(ctx: RequestContext): Promise<void> {
      const payload = ctx.payload
      const op = String(payload.op || 'status')
      stats.perf = (stats.perf || 0) + 1
      try {
        const out = await engine.perf(op, payload.args)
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
