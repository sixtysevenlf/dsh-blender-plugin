import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorCode, errorMessage, errorField } from '../../core/json.js'
import { JobSurface } from '../../core/queue/handler.js'

/** The internal queue surface lives behind the same /job route until section 7 exposes blender_run. */
async function handleQueueSurface(
  E: HttpRouteDeps,
  ctx: RequestContext,
  payload: Record<string, unknown>,
  op: string,
): Promise<boolean> {
  if (payload.surface !== 'queue') return false
  if (!ctx.caller) {
    ctx.json(409, {
      ok: false,
      error: 'caller_identity_required',
      hint: 'send X-DSH-* headers',
    })
    return true
  }
  const caller = ctx.caller
  const surface = new JobSurface(E.jobQueue)
  E.stats.job = (E.stats.job || 0) + 1
  if (op === 'wait') await ctx.stream(() => surface.handle(caller, payload))
  else ctx.json(200, await surface.handle(caller, payload))
  return true
}

// HTTP 路由 /job：作业层
export function createJobRoutes(E: HttpRouteDeps) {
  const { engine, pushRtt, stats } = E
  return {
    async job(ctx: RequestContext): Promise<void> {
      // 作业层：start / status / collect / kill / list（长任务后台化，渲染一整晚）
      const payload = ctx.payload
      const op = String(payload.op || 'list')
      if (await handleQueueSurface(E, ctx, payload, op)) return
      stats.job = (stats.job || 0) + 1
      // v0.9.3：op=wait 会阻塞到终态/超时 → 走流式回执（每 15 s 一行心跳，客户端不会被判超时）
      if (op === 'wait') {
        await ctx.stream(async () => {
          try {
            const j = await engine.job.wait(
              payload.id,
              Number(payload.timeoutMs) || Number(payload.timeout_ms) || 120000,
            )
            return { ok: true, op: op, job: j }
          } catch (e) {
            stats.lastError = errorMessage(e)
            return {
              ok: false,
              op: op,
              error: stats.lastError,
              code: errorField(e, 'code') || errorCode(e) || null,
            }
          }
        })
        return
      }
      const t0j = Date.now() // v0.9.4：作业路由耗时进 rtt 分布（那种"偶发卡住"要看出趋势）
      try {
        if (op === 'start') {
          ctx.json(200, { ok: true, op: op, job: engine.job.start(payload) })
          return
        }
        if (op === 'kill') {
          ctx.json(200, { ok: true, op: op, job: engine.job.kill(payload.id) })
          return
        }
        if (op === 'collect') {
          ctx.json(200, {
            ok: true,
            op: op,
            job: engine.job.collect(payload.id, Number(payload.tail) || 4000),
          })
          return
        }
        if (op === 'status') {
          ctx.json(200, { ok: true, op: op, job: engine.job.status(payload.id) })
          return
        }
        ctx.json(200, { ok: true, op: 'list', jobs: engine.job.list() })
      } catch (e) {
        stats.lastError = errorMessage(e)
        // 把 blender_exe_missing 等结构化 code 透出，工具层才能给配置指引而不是泛化 backend_error。
        ctx.json(200, {
          ok: false,
          op: op,
          error: stats.lastError,
          code: errorField(e, 'code') || errorCode(e) || null,
        })
      } finally {
        pushRtt('job', Date.now() - t0j)
      }
      return
    },
  }
}
