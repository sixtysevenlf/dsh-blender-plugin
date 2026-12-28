import type { HttpRouteDeps } from './deps.js'
import type { RequestContext } from '../context.js'
import { errorMessage, errorField } from '../../core/json.js'
import { failureFromUnknownWithContext } from '#shared/protocol/failure.js'
import { isWorkerRpcError } from '../../execution/workers/api.js'

/** 失败信封：只透出插件约定的 code，并为已知配置错误补齐四问字段。 */
function workerFailureBody(e: unknown, op: string): Record<string, unknown> {
  const error = errorMessage(e)
  if (isWorkerRpcError(e)) {
    const failure = failureFromUnknownWithContext(e, {})
    return {
      ...failure,
      op,
      error,
      hint: failure.hint ?? null,
      code: failure.code,
      stage: failure.stage,
      root_cause: failure.root_cause,
      fix: failure.fix,
      fallback: failure.fallback ?? null,
      evidence: { ...(failure.evidence || {}), ...e.evidence() },
    }
  }
  const code = errorField(e, 'code')
  const known = code === 'blender_exe_missing'
  return {
    ok: false,
    op: op,
    error: error,
    hint: errorField(e, 'hint') || null,
    // Node 内部错误码（ERR_INVALID_ARG_TYPE 等）不该变成模型可见的结构化错误码。
    code: known ? code : null,
    // 安全 fallback：已知配置错误必须带齐四问字段，不能只给一句错误文本。
    ...(known
      ? {
          stage: errorField(e, 'stage') || 'config',
          root_cause: error,
          fix: errorField(e, 'fix') || errorField(e, 'hint') || null,
          fallback: errorField(e, 'fallback') || null,
          evidence: errorField(e, 'evidence') || {},
        }
      : {}),
  }
}

// HTTP 路由 /worker：热无头会话
export function createWorkerRoutes(E: HttpRouteDeps) {
  const { engine, stats } = E
  return {
    async worker(ctx: RequestContext): Promise<void> {
      // 热无头会话：start / exec / status / stop / restart（exec 走流式，长代码不会被客户端超时掐断）
      const payload = ctx.payload
      const op = String(payload.op || 'status')
      // worker 是**独立无头进程**，不碰 live GUI 场景 ⇒ 显式 isolated:true 时不占全局写租约，
      // 否则多会话并行建模会互相 409（C 组调研的 阻塞项）。同一 worker 仍由自身串行。
      stats.worker = (stats.worker || 0) + 1
      await ctx.stream(async () => {
        try {
          // v0.9.4：全部按 name 走（缺省 = 'default'，与老调用逐字节同义）
          if (op === 'start')
            return {
              ok: true,
              op: op,
              result: await engine.worker.start(payload, payload && payload.name),
            }
          if (op === 'stop')
            return { ok: true, op: op, result: await engine.worker.stop(payload && payload.name) }
          if (op === 'restart')
            return {
              ok: true,
              op: op,
              result: await engine.worker.restart(payload && payload.name, payload),
            }
          if (op === 'list')
            return { ok: true, op: op, result: { ok: true, workers: engine.worker.list() } }
          if (op === 'exec') {
            const purge = payload.purgePrefix
              ? String(payload.purgePrefix)
                  .split(',')
                  .map(function (x) {
                    return x.trim()
                  })
                  .filter(Boolean)
              : null
            const r = await engine.worker.exec(
              String(payload.code || ''),
              Number(payload.timeoutMs) || 120000,
              purge,
              payload && payload.name,
            )
            // v0.8.4：错误/回溯提到信封层，避免客户端只看到 unknown
            return {
              ok: !!r.ok,
              op: op,
              result: r,
              error: r && r.error ? String(r.error) : null,
              traceback: r && r.traceback ? String(r.traceback) : null,
            }
          }
          if (op === 'see') {
            // 无头 see：临时相机 + Workbench 离屏；返回 png_b64 + coverage + ms
            return {
              ok: true,
              op: op,
              result: await engine.worker.see(
                payload.spec || payload.see || {},
                payload && payload.name,
              ),
            }
          }
          if (op === 'watch') {
            return {
              ok: true,
              op: op,
              result: await engine.worker.watch(
                payload.spec || payload.watch || {},
                payload && payload.name,
              ),
            }
          }
          if (op === 'reset') {
            return { ok: true, op: op, result: await engine.worker.reset(payload && payload.name) }
          }
          return {
            ok: true,
            op: 'status',
            result: await engine.worker.status(payload && payload.name),
          }
        } catch (e) {
          stats.lastError = errorMessage(e)
          return workerFailureBody(e, op)
        }
      })
      return
    },
  }
}
