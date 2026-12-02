import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { JobSurface } from '../../services/jobs/surface.js'
import type { JobQueueLike } from '../../services/jobs/surface.js'

// HTTP /job: one surface. The gate normalizes submit→start and kill→cancel
// before op-policy; the receipt still echoes the caller's original op.
export function createJobRoutes(E: HttpRouteDeps) {
  return {
    async job(ctx: RequestContext): Promise<void> {
      const payload = ctx.payload
      const op = String(payload.op || 'list')
      const inputOp = String(payload.inputOp || op)
      const caller = ctx.caller
      if (!caller) {
        ctx.json(409, {
          ok: false,
          error: 'caller_identity_required',
          hint: 'send X-DSH-* headers',
        })
        return
      }
      E.stats.job = (E.stats.job || 0) + 1
      const surface = new JobSurface(E.jobQueue as unknown as JobQueueLike)
      if (op === 'wait') await ctx.stream(() => surface.handle(caller, payload, inputOp))
      else ctx.json(200, await surface.handle(caller, payload, inputOp))
    },
  }
}
