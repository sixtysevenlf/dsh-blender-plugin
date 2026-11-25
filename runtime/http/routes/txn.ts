import type { IncomingMessage, ServerResponse } from 'node:http'
import { objArg } from './deps.js'
import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { legacyPayload } from '../middleware.js'
import { errorMessage, errorField } from '../../core/json.js'
// HTTP 路由 /txn：事务
export function createTxnRoutes(E: HttpRouteDeps) {
  const { engine, stats, streamJson } = E
  return {
    async txn(
      req: IncomingMessage,
      res: ServerResponse,
      _url: URL,
      _p: string,
      ctx?: RequestContext,
    ): Promise<void> {
      // 事务：snapshot / restore / list / prune / mark / revert / marks / drop / help
      const payload = ctx ? ctx.payload : await legacyPayload(req)
      const op = String(payload.op || 'list')
      // A snapshot restore rewrites the whole scene: the caller's own
      // write_scope must not narrow what the gate asks for.
      stats.txn = (stats.txn || 0) + 1
      await streamJson(res, async () => {
        try {
          const r = objArg(await engine.txn(op, payload.args || {}))
          return { ok: !!(r && r.ok !== false), op: op, result: r }
        } catch (e) {
          stats.lastError = errorMessage(e)
          return {
            ok: false,
            op: op,
            error: stats.lastError,
            diagnosis: errorField(e, 'diagnosis') || null,
          }
        }
      })
      return
    },
  }
}
