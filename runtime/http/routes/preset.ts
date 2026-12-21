import { objArg } from './deps.js'
import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'
import { TOOL_OP_SUBACTIONS } from '#shared/protocol/tool-surface.generated.js'
// HTTP 路由 /preset：配方库
export function createPresetRoutes(E: HttpRouteDeps) {
  const { engine, stats } = E
  return {
    async preset(ctx: RequestContext): Promise<void> {
      // 配方库：save / list / get / delete / apply / export / import / help
      const payload = ctx.payload
      const op = String(payload.op || 'list')
      stats.preset = (stats.preset || 0) + 1
      if (!(TOOL_OP_SUBACTIONS.preset as readonly string[]).includes(op)) {
        await ctx.stream(async () => ({
          ok: false,
          op,
          code: 'invalid_params',
          error:
            'invalid_params: 未知 preset op ' +
            op +
            '；可用：' +
            TOOL_OP_SUBACTIONS.preset.join(' | '),
        }))
        return
      }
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
