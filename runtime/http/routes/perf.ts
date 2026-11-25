import type { IncomingMessage, ServerResponse } from 'node:http'
import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { legacyPayload } from '../middleware.js'
import { errorMessage, errorField } from '../../core/json.js'
// HTTP 路由 /perf：性能诊断
export function createPerfRoutes(E: HttpRouteDeps) {
  const { engine, json, stats } = E
  return {
    async perf(
      req: IncomingMessage,
      res: ServerResponse,
      _url: URL,
      _p: string,
      ctx?: RequestContext,
    ): Promise<void> {
      const payload = ctx ? ctx.payload : await legacyPayload(req)
      const op = String(payload.op || 'status')
      stats.perf = (stats.perf || 0) + 1
      try {
        const out = await engine.perf(op, payload.args)
        json(res, 200, { ok: true, op: op, result: out })
      } catch (e) {
        json(res, 200, {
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
