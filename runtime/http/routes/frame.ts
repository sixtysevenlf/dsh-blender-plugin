import { objArg } from './deps.js'
import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'
// HTTP 路由 /frame：单帧 PNG
export function createFrameRoutes(E: HttpRouteDeps) {
  const { engine, pushRtt, stats } = E
  return {
    async frame(ctx: RequestContext): Promise<void> {
      const url = ctx.url
      const size = Math.max(120, Math.min(1600, Number(url.searchParams.get('size') || 560)))
      const full = url.searchParams.get('full') === '1'
      // full=1 without an area is the whole window (screen.screenshot); an
      // explicit area keeps the single-editor grab.
      const rawArea = url.searchParams.get('area')
      const areaIndex = rawArea === null ? -1 : Number(rawArea)
      const instanceId = url.searchParams.get('instanceId') || ''
      const t0 = Date.now()
      try {
        const out = objArg(
          full
            ? await engine.frameArea(full && areaIndex < 0 ? -1 : areaIndex, instanceId, size)
            : await engine.frame(size, instanceId),
        )
        stats.frames++
        stats.lastFrameMs = Date.now() - t0
        pushRtt('frame', stats.lastFrameMs)
        stats.lastError = null
        const png = out.png
        ctx.raw(
          200,
          { 'content-type': 'image/png', 'cache-control': 'no-store' },
          typeof png === 'string' || Buffer.isBuffer(png) ? png : undefined,
        )
      } catch (e) {
        stats.lastError = errorMessage(e)
        ctx.json(502, {
          ok: false,
          error: stats.lastError,
          diagnosis: errorField(e, 'diagnosis') || null,
        })
      }
      return
    },
  }
}
