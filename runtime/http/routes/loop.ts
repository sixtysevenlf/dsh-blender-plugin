import type { IncomingMessage, ServerResponse } from 'node:http'
import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { legacyPayload } from '../middleware.js'
import { errorMessage, errorField } from '../../core/json.js'
// HTTP 路由 /loop：内环
export function createLoopRoutes(E: HttpRouteDeps) {
  const { engine, json, stats } = E
  return {
    async loop(
      req: IncomingMessage,
      res: ServerResponse,
      _url: URL,
      _p: string,
      ctx?: RequestContext,
    ): Promise<void> {
      const payload = ctx ? ctx.payload : await legacyPayload(req)
      const op = String(payload.op || 'status')
      stats.loops++
      try {
        let out: unknown
        if (op === 'start') out = await engine.loopStart(payload.spec || {})
        else if (op === 'stop') out = await engine.loopStop()
        else if (op === 'bench') out = await engine.loopBench(Number(payload.iterations) || 2000)
        else if (op === 'board')
          out = await engine.loopBoard(Number(payload.limit) || 10, payload.groups !== false)
        else if (op === 'export')
          out = await engine.loopExport({
            path: payload.path,
            top: payload.top,
            includeVariants: !!payload.include_variants,
            note: payload.note,
          })
        else if (op === 'help') out = await engine.loopHelp()
        else out = await engine.loopStatus(Number(payload.history) || 8)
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
