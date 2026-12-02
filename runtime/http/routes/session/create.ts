// /session 路由：launch（拆分）
import { objArg } from '../deps.js'
import type { HttpRouteDeps } from '../deps.js'
import type { RequestContext } from '../../context.js'
import { errorMessage } from '../../../core/json.js'

export function createLaunchHandler(E: HttpRouteDeps) {
  const { engine, stats } = E
  return async function launch(ctx: RequestContext): Promise<void> {
    const payload = ctx.payload
    const t0 = Date.now()
    try {
      const out = objArg(await engine.launchBlender(payload))
      stats.launches = (stats.launches || 0) + 1
      stats.lastLaunchMs = Date.now() - t0
      const doc =
        out.ok && (out.launched || out.already) ? await engine.doctor().catch(() => null) : null
      ctx.json(
        out.ok ? 200 : 200,
        Object.assign({ ok: !!out.ok, ms: Date.now() - t0, launches: stats.launches }, out, {
          doctor: doc,
        }),
      )
    } catch (e) {
      ctx.json(500, {
        ok: false,
        ms: Date.now() - t0,
        error: errorMessage(e),
        hint: '看后端日志；也可用 exe/path 显式指定 blender.exe',
      })
    }
    return
  }
}
