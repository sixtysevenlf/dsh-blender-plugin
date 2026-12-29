// 轨迹包装面
import type { TrajWriteDeps } from './record.js'
import { trajRecord } from './record.js'

/** 给返回对象裹一层记录：this 仍指向原对象（内部 this.xxx() 不会重复记账） */
export function createTrajectoryWrapper(deps: TrajWriteDeps) {
  const TRAJ_SKIP = new Set(['metrics', 'status', 'protocol', 'sceneEpoch'])
  return function withTrajectory(obj: Record<string, unknown>): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const k of Object.keys(obj)) {
      const v = obj[k]
      if (typeof v === 'function') {
        out[k] = function (this: unknown, ...a: unknown[]): unknown {
          const clock = deps.now ?? (() => Date.now())
          const t0 = clock()
          const rawOp = a.length ? a[0] : null
          const opArg = typeof rawOp === 'string' || typeof rawOp === 'number' ? rawOp : null
          const argsArg = a.length > 1 ? a[1] : a[0]
          const errMsg = (e: unknown): unknown =>
            e !== null && typeof e === 'object' && 'message' in e
              ? (e as { message?: unknown }).message
              : e
          const rec = (ok: boolean, err: unknown, res?: unknown): void => {
            if (TRAJ_SKIP.has(k)) return
            const resRec =
              res !== null && typeof res === 'object' ? (res as Record<string, unknown>) : null
            const hinted = !!(
              resRec &&
              (resRec.hint_shown ||
                (typeof resRec.result === 'string' && resRec.result.indexOf('CMD_HINT') === 0))
            )
            const jobRec =
              resRec && resRec.job && typeof resRec.job === 'object'
                ? (resRec.job as Record<string, unknown>)
                : null
            const evidence =
              resRec && resRec.evidence && typeof resRec.evidence === 'object'
                ? (resRec.evidence as Record<string, unknown>)
                : null
            const extraIds: Record<string, unknown> = { hint_shown: hinted }
            const jobId =
              (resRec && typeof resRec.jobId === 'string' && resRec.jobId) ||
              (jobRec && typeof jobRec.id === 'string' && jobRec.id) ||
              null
            const instanceId =
              (resRec && typeof resRec.instanceId === 'string' && resRec.instanceId) || null
            const requestId =
              (resRec && typeof resRec.requestId === 'string' && resRec.requestId) ||
              (evidence && typeof evidence.requestId === 'string' && evidence.requestId) ||
              null
            if (jobId) extraIds.jobId = jobId
            if (instanceId) extraIds.instanceId = instanceId
            if (requestId) extraIds.requestId = requestId
            trajRecord(deps, k, opArg, argsArg, clock() - t0, ok, err, extraIds)
          }
          let r: unknown
          try {
            r = (v as (...args: unknown[]) => unknown).apply(obj, a)
          } catch (e) {
            rec(false, errMsg(e))
            throw e
          }
          if (
            r !== null &&
            typeof r === 'object' &&
            'then' in r &&
            typeof (r as PromiseLike<unknown>).then === 'function'
          ) {
            return (r as Promise<unknown>).then(
              (x: unknown) => {
                rec(true, null, x)
                return x
              },
              (e: unknown) => {
                rec(false, errMsg(e), null)
                throw e
              },
            )
          }
          rec(true, null, r)
          return r
        }
      } else if (v && typeof v === 'object' && !Array.isArray(v)) {
        out[k] = withTrajectory(v as Record<string, unknown>)
      } else {
        out[k] = v
      }
    }
    return out
  }
}
