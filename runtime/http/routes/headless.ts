import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorCode, errorField } from '../../core/json.js'
import { normalizeHeadlessRequest } from '../../execution/headless/request.js'
import type { HeadlessOpts } from '../../execution/headless/types.js'

const HEADLESS_TIMEOUT_MIN = 1000
const HEADLESS_TIMEOUT_MAX = 1800000
const HEADLESS_TIMEOUT_DEFAULT = 180000
const JOB_TIMEOUT_MIN = 3600000
const RUN_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

function timeoutOf(payload: Record<string, unknown>): number {
  const raw = payload.timeoutMs !== undefined ? payload.timeoutMs : payload.timeout_ms
  return Math.max(
    HEADLESS_TIMEOUT_MIN,
    Math.min(HEADLESS_TIMEOUT_MAX, Number(raw) || HEADLESS_TIMEOUT_DEFAULT),
  )
}

function wantsJob(payload: Record<string, unknown>): boolean {
  const asJob = Boolean(payload.asJob ?? payload.as_job)
  const autoJobMs = Number(payload.autoJobMs ?? payload.auto_job_ms) || 0
  return asJob || (autoJobMs > 0 && timeoutOf(payload) >= autoJobMs)
}

function jobParams(payload: Record<string, unknown>, timeoutMs: number): HeadlessOpts {
  const normalized = normalizeHeadlessRequest(payload) as Record<string, unknown>
  delete normalized.asJob
  delete normalized.as_job
  delete normalized.autoJobMs
  delete normalized.auto_job_ms
  delete normalized.kind
  // Queued jobs default their run id to the JobRecord id; only an explicit, valid
  // public run_id is forwarded to the child as DSH_RUN_ID.
  if (typeof normalized.runId !== 'string' || !RUN_ID_RE.test(normalized.runId))
    delete normalized.runId
  return {
    ...(normalized as HeadlessOpts),
    kind: 'headless',
    timeoutMs: Math.max(timeoutMs, JOB_TIMEOUT_MIN),
  }
}

// HTTP 路由 /headless：同步无头 + 外层长任务转交作业层
export function createHeadlessRoutes(E: HttpRouteDeps) {
  const { engine, pushRtt, stats } = E
  return {
    async headless(ctx: RequestContext): Promise<void> {
      const payload = ctx.payload
      const t0 = Date.now()
      stats.headless++
      if (wantsJob(payload)) {
        const timeoutMs = timeoutOf(payload)
        await ctx.stream(async () => {
          try {
            if (!ctx.caller) {
              throw Object.assign(new Error('caller_identity_required'), {
                code: 'caller_identity_required',
                hint: 'send X-DSH-* headers',
              })
            }
            const job = E.jobQueue.submit(ctx.caller, jobParams(payload, timeoutMs))
            const runId = typeof job.params?.runId === 'string' ? job.params.runId : job.id
            const out = {
              ok: true,
              mode: 'job',
              kind: 'job',
              ms: Date.now() - t0,
              jobId: job.id,
              runId,
              job,
              logs: {
                stdout: job.logs?.stdout ?? null,
                stderr: job.logs?.stderr ?? null,
              },
              reason: null,
              hint:
                '已转作业层（长任务）：用 blender_run(action="status"/"collect"/"wait", id="' +
                job.id +
                '") 跟进',
            }
            stats.lastHeadlessMs = Date.now() - t0
            pushRtt('headless', stats.lastHeadlessMs)
            stats.lastError = null
            return { ok: true, ms: out.ms, result: out }
          } catch (e) {
            stats.lastError = errorMessage(e)
            return {
              ok: false,
              ms: Date.now() - t0,
              error: stats.lastError,
              hint: errorField(e, 'hint') || null,
              code: errorCode(e) || null,
            }
          }
        })
        return
      }
      await ctx.stream(async () => {
        try {
          const out = await engine.headless(payload)
          stats.lastHeadlessMs = Date.now() - t0
          pushRtt('headless', stats.lastHeadlessMs)
          stats.lastError = null
          return { ok: !!out.ok, ms: out.ms, result: out }
        } catch (e) {
          stats.lastError = errorMessage(e)
          return {
            ok: false,
            ms: Date.now() - t0,
            error: stats.lastError,
            hint: errorField(e, 'hint') || null,
            code: errorCode(e) || null,
          }
        }
      })
      return
    },
  }
}
