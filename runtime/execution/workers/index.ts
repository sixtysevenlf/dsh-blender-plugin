// 热无头 worker 会话池入口（拆分）
import { errorMessage } from '../../core/json.js'
import type { WorkerRecord } from './api.js'
import { snapshotObservationContext } from '#shared/observability/context.js'
import { redactText } from '#shared/observability/redact.js'
import {
  isWorkerRpcError,
  workerAlive,
  workerCall,
  workerList,
  workerSnapshot,
  workerState,
} from './api.js'
import type { WorkersCtx, WorkersDeps } from './api.js'
import { workerStart } from './worker-start.js'
import { createWorkerReaper, workerRestart, workerStop } from './lifecycle.js'

export type { WorkersDeps, WorkerRecord } from './api.js'
export type { WorkerInfo } from './worker-start.js'

function logRpcFailure(ctx: WorkersCtx, w: WorkerRecord, op: string, e: unknown): void {
  w.lastError = errorMessage(e)
  w.lastErrorAt = Date.now()
  const evidence = isWorkerRpcError(e)
    ? e.evidence()
    : { message: redactText(errorMessage(e)).slice(0, 500) }
  if (isWorkerRpcError(e))
    ctx.metrics.workerRpcFailures = Number(ctx.metrics.workerRpcFailures || 0) + 1
  const observation = snapshotObservationContext() || {}
  const trace = Object.fromEntries(
    Object.entries(observation).filter(([, value]) => typeof value === 'string' && value),
  )
  try {
    ctx.logger?.error('worker_rpc_failed', {
      name: w.name,
      workerName: w.name,
      op,
      pid: w.pid,
      state: w.state,
      ...evidence,
      ...trace,
    })
  } catch {
    /* logging must not mask the RPC error */
  }
}
async function callWorker(
  ctx: WorkersCtx,
  w: WorkerRecord,
  op: string,
  req: Record<string, unknown>,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  if (workerAlive(w) && w.ready) w.state = 'busy'
  const startedAt = Date.now()
  const beforeMalformed = w.malformedLines || 0
  try {
    const res = await workerCall(w, req, timeoutMs)
    const malformed = Math.max(0, (w.malformedLines || 0) - beforeMalformed)
    try {
      ctx.gatewayMetrics?.recordWorkerRpc({
        op,
        outcome: 'success',
        durationMs: Date.now() - startedAt,
      })
      if (malformed > 0) ctx.gatewayMetrics?.recordMalformedLines(malformed)
    } catch {
      /* ignore */
    }
    return res
  } catch (e) {
    logRpcFailure(ctx, w, op, e)
    try {
      const outcome = isWorkerRpcError(e)
        ? e.rpcReason === 'worker_timeout'
          ? 'timeout'
          : e.rpcReason === 'worker_closed'
            ? 'worker_closed'
            : 'worker_eof'
        : 'error'
      ctx.gatewayMetrics?.recordWorkerRpc({ op, outcome, durationMs: Date.now() - startedAt })
      if (isWorkerRpcError(e) && e.malformedLines > 0) {
        ctx.gatewayMetrics?.recordMalformedLines(e.malformedLines)
      }
    } catch {
      /* ignore */
    }
    throw e
  } finally {
    if (workerAlive(w) && w.ready && w.state === 'busy') w.state = 'ready'
    try {
      ctx.gatewayMetrics?.recordWorkerStates(ctx.WORKERS)
    } catch {
      /* ignore */
    }
  }
}
export function createWorkersApi(E: WorkersDeps) {
  const ctx: WorkersCtx = {
    kernelBootstrap: E.kernelBootstrap,
    paths: E.paths,
    blenderExe: E.blenderExe,
    config: E.config,
    metrics: E.metrics,
    pyImportExpr: E.pyImportExpr,
    WORKERS: new Map<string, WorkerRecord>(),
    WORKER_PORT: Number(process.env.DSH_BLENDER_WORKER_PORT) || E.config.workerPort || 9879,
    supervisor: E.supervisor,
    logger: E.logger,
    gatewayMetrics: E.gatewayMetrics,
  }
  const { metrics } = ctx
  const start = (opts: Record<string, unknown> = {}, nameArg?: unknown) =>
    workerStart(ctx, opts, nameArg)
  async function workerExec(
    code: string,
    timeoutMs = 120000,
    purgePrefixes: unknown = null,
    nameArg?: unknown,
  ): Promise<Record<string, unknown>> {
    const w = workerState(ctx, nameArg)
    if (!workerAlive(w) || !w.ready) await workerStart(ctx, {}, w.name)
    w.lastUsed = Date.now()
    metrics.workerExecs++
    return callWorker(
      ctx,
      w,
      'exec',
      { op: 'exec', code: String(code || ''), purgePrefixes: purgePrefixes || undefined },
      timeoutMs,
    )
  }
  async function workerSee(spec: unknown, nameArg?: unknown): Promise<Record<string, unknown>> {
    const w = workerState(ctx, nameArg)
    if (!workerAlive(w) || !w.ready) await workerStart(ctx, {}, w.name)
    w.lastUsed = Date.now()
    metrics.workerExecs = (metrics.workerExecs || 0) + 1
    return callWorker(ctx, w, 'see', { op: 'see', spec: spec || {} }, 60000)
  }
  async function workerWatch(spec: unknown, nameArg?: unknown): Promise<Record<string, unknown>> {
    const w = workerState(ctx, nameArg)
    if (!workerAlive(w) || !w.ready)
      await workerStart(ctx, { engine: 'workbench', warmup: true }, w.name)
    w.lastUsed = Date.now()
    metrics.workerExecs = (metrics.workerExecs || 0) + 1
    return callWorker(ctx, w, 'watch', { op: 'watch', spec: spec || {} }, 180000)
  }
  async function workerReset(nameArg?: unknown): Promise<Record<string, unknown>> {
    const w = workerState(ctx, nameArg)
    if (!workerAlive(w) || !w.ready) await workerStart(ctx, {}, w.name)
    return callWorker(ctx, w, 'reset', { op: 'reset' }, 60000)
  }
  async function workerStatus(nameArg?: unknown): Promise<Record<string, unknown>> {
    const w = workerState(ctx, nameArg)
    if (!workerAlive(w) || !w.ready) return workerSnapshot(w)
    w.lastUsed = Date.now()
    try {
      const r = await callWorker(ctx, w, 'status', { op: 'status' }, 15000)
      return Object.assign(workerSnapshot(w), { status: r.status || null })
    } catch (e) {
      return Object.assign(workerSnapshot(w), { statusError: w.lastError })
    }
  }
  const { clearWorkerReaper, killWorkers } = createWorkerReaper(ctx)
  return {
    workerStart: start,
    workerExec,
    workerSee,
    workerWatch,
    workerReset,
    workerStatus,
    workerStop: (nameArg?: unknown) => workerStop(ctx, nameArg),
    workerRestart: (nameArg?: unknown, opts?: Record<string, unknown>) =>
      workerRestart(ctx, nameArg, opts),
    workerList: () => {
      try {
        ctx.gatewayMetrics?.recordWorkerStates(ctx.WORKERS)
      } catch {
        /* ignore */
      }
      return workerList(ctx)
    },
    workerSnapshot: (w: WorkerRecord) => {
      try {
        ctx.gatewayMetrics?.recordWorkerStates(ctx.WORKERS)
      } catch {
        /* ignore */
      }
      return workerSnapshot(w)
    },
    workerState: (name: unknown) => {
      const w = workerState(ctx, name)
      try {
        ctx.gatewayMetrics?.recordWorkerStates(ctx.WORKERS)
      } catch {
        /* ignore */
      }
      return w
    },
    clearWorkerReaper,
    killWorkers,
  }
}
