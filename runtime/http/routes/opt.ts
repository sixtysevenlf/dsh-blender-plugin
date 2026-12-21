import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'
import { TOOL_OP_SUBACTIONS } from '#shared/protocol/tool-surface.generated.js'
// HTTP 路由 /opt：优化
export function createOptRoutes(E: HttpRouteDeps) {
  const { engine, stats } = E
  return {
    async opt(ctx: RequestContext): Promise<void> {
      const payload = ctx.payload
      const op = String(payload.op || 'opt_analyze')
      stats.opt = (stats.opt || 0) + 1
      if (
        !['opt_analyze', 'opt_join', ...(TOOL_OP_SUBACTIONS.opt as readonly string[])].includes(op)
      ) {
        ctx.json(200, {
          ok: false,
          op,
          code: 'invalid_params',
          error: 'invalid_params: 未知 opt op ' + op + '；可用：analyze | join | help',
        })
        return
      }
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
