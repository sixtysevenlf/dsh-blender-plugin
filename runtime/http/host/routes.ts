// /host 路由处理器
import { hostCorsHeaders } from '../response.js'
import type { RequestContext } from '../context.js'
import { trimJob, clampIntParam, legacyJobRow, legacyJobLog } from '../jobs.js'
import { handleSceneItems, hostStateView } from './scene-items.js'
import type { HostRoutesDeps } from './index.js'

function hostJson(ctx: RequestContext, code: number, obj: unknown): void {
  ctx.raw(
    code,
    Object.assign(
      { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      hostCorsHeaders(ctx.origin),
    ),
    JSON.stringify(obj),
  )
}

async function handleHostJobs(E: HostRoutesDeps, ctx: RequestContext): Promise<void> {
  const limit = clampIntParam(ctx.url.searchParams.get('limit'), 20, 1, 100)
  let all: Array<Record<string, unknown>>
  try {
    all = E.jobQueue.list().map((job) => legacyJobRow(job as unknown as Record<string, unknown>))
  } catch (e) {
    all = []
  }
  const trimmed = all.map(trimJob)
  // running 在前；其余按耗时倒序（契约 §8.3）
  trimmed.sort(
    (a, b) =>
      (b.status === 'running' ? 1 : 0) - (a.status === 'running' ? 1 : 0) ||
      (Number(b.ms) || 0) - (Number(a.ms) || 0),
  )
  const running = trimmed.filter((j) => j.status === 'running').length
  hostJson(ctx, 200, {
    ok: true,
    jobs: trimmed.slice(0, limit),
    running: running,
    total: trimmed.length,
  })
}

async function handleHostJobsLog(E: HostRoutesDeps, ctx: RequestContext): Promise<void> {
  const id = String(ctx.url.searchParams.get('id') || '')
  const tail = clampIntParam(ctx.url.searchParams.get('tail'), 8000, 1, 200000)
  let snap: Record<string, unknown> | null
  try {
    snap = legacyJobLog(
      E.jobQueue.status(id) as unknown as Record<string, unknown> | null,
      tail,
    )
  } catch (e) {
    snap = null
  }
  if (!snap || snap.status === 'unknown' || snap.ok === false) {
    hostJson(ctx, 200, {
      ok: false,
      id: id,
      error: 'unknown_job',
      stdout: null,
      stderr: null,
      job: null,
    })
    return
  }
  hostJson(ctx, 200, {
    ok: true,
    id: id,
    stdout: snap.stdoutTail === undefined ? null : snap.stdoutTail,
    stderr: snap.stderrTail === undefined ? null : snap.stderrTail,
    job: trimJob(snap),
  })
}

function readJsonPayload(ctx: RequestContext): unknown {
  if (!ctx.body) return null
  try {
    return JSON.parse(ctx.body)
  } catch (e) {
    return null
  }
}

async function handleSelectionPost(E: HostRoutesDeps, ctx: RequestContext): Promise<void> {
  const { selectionStore } = E
  const payload = readJsonPayload(ctx)
  const t0 = Date.now()
  const stored = selectionStore.put(payload)
  if (!stored.ok) {
    hostJson(ctx, 400, { ok: false, error: stored.error || 'invalid_payload' })
    return
  }
  E.stats.selections = (E.stats.selections || 0) + 1
  E.stats.lastSelectionMs = Date.now() - t0
  hostJson(ctx, 200, stored)
}

export async function handleHost(E: HostRoutesDeps, ctx: RequestContext): Promise<void> {
  const { selectionStore } = E
  try {
    // §1.1 CORS 预检：204 空体
    if (ctx.method === 'OPTIONS') {
      ctx.raw(204, hostCorsHeaders(ctx.origin), '')
      return
    }
    // §1.6 @ 提及数据源
    if (ctx.method === 'GET' && ctx.path === '/host/scene-items') {
      await handleSceneItems(E, ctx, (code, obj) => hostJson(ctx, code, obj))
      return
    }
    // §8.3 headless 作业区（只读：只读后端已有的 engine.job 台账，零 Blender 往返）
    if (ctx.method === 'GET' && ctx.path === '/host/jobs') {
      await handleHostJobs(E, ctx)
      return
    }
    if (ctx.method === 'GET' && ctx.path === '/host/jobs/log') {
      await handleHostJobsLog(E, ctx)
      return
    }
    // v2.6.1：通道 / 租约 / 渲染 / 作业 / AI 暂停一次给全（零 Blender 往返）
    if (ctx.method === 'GET' && ctx.path === '/host/state') {
      hostJson(ctx, 200, hostStateView(E))
      return
    }
    if (ctx.method === 'POST' && ctx.path === '/host/selection') {
      await handleSelectionPost(E, ctx)
      return
    }
    if (ctx.method === 'GET' && ctx.path === '/host/selection/latest') {
      hostJson(ctx, 200, selectionStore.snapshot())
      return
    }
    if (ctx.method === 'POST' && ctx.path === '/host/selection/consume') {
      const payload = readJsonPayload(ctx)
      const payloadRec: Record<string, unknown> =
        payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {}
      const consumed = selectionStore.consume(payloadRec.seq, payloadRec)
      hostJson(ctx, consumed.ok ? 200 : 400, consumed)
      return
    }
    hostJson(ctx, 404, { ok: false, error: 'not found', path: ctx.path })
  } catch (e) {
    try {
      hostJson(ctx, 500, { ok: false, error: E.hostErrText(e) })
    } catch (e2) {
      /* 已经断了就算了 */
    }
  }
}
