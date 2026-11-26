import { objArg } from './deps.js'
import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'
// HTTP 路由 /preset：配方库
export function createPresetRoutes(E: HttpRouteDeps) {
  const { engine, stats } = E
  return {
    async preset(ctx: RequestContext): Promise<void> {
      // 配方库：save / list / get / delete / apply / export / import / help
      const payload = ctx.payload
      const op = String(payload.op || 'list')
      stats.preset = (stats.preset || 0) + 1
      await ctx.stream(async () => {
        try {
          const r = objArg(await engine.preset(op, payload.args || {}))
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
