// engine 装配：deps 上下文 + 各能力接线
import { launchBlender } from '../../launch/index.js'
import { gatewayInstances } from '../../transport/addon-ws.js'
import { createKernel } from '../kernel/index.js'
import { createDumpResult } from '../output/index.js'
import { createLedger } from '../../execution/ledger/index.js'
import { createTrajectory } from '../../execution/trajectory/index.js'
import { createWorkersApi } from '../../execution/workers/index.js'
import { createTxnApi } from '../../execution/txn.js'
import { createPresetApi } from '../../execution/preset.js'
import { createEngineApi } from '../engine-api/index.js'
import { createPlanCallInner } from '../dispatcher/index.js'
import { localAssetOp } from '../plan/asset/index.js'
import { homePath } from '../../home.js'
import { createPlanDispatch } from '../plan-dispatch.js'
import { createHeadlessRun } from '../../execution/headless/index.js'
import type { EngineSurface } from './index.js'
import type { EngineContext } from './context.js'

export function assembleEngine(ctx: EngineContext): {
  surface: EngineSurface
  trajectory: ReturnType<typeof createTrajectory>
} {
  const { addon, readRenderFlag, runtime, vision } = ctx
  const kernel = createKernel(ctx)
  const dumpResult = createDumpResult(ctx).dumpResult
  const ledger = createLedger(ctx)
  const trajectory = createTrajectory(ctx)
  const workersApi = createWorkersApi(ctx)
  const txnApi = createTxnApi(ctx)
  const presetApi = createPresetApi(ctx)
  const shared = {
    ...ctx,
    ...kernel,
    ...ledger,
    ...trajectory,
    ...workersApi,
    dumpResult,
  }
  const jobStart =
    ctx.jobStart ??
    ((): Record<string, unknown> & { id: string } => {
      throw new Error('headless job mode requires the App JobQueue')
    })
  const dispatchApi = createPlanCallInner({
    ...shared,
    jobStart: jobStart as (opts: Record<string, unknown>) => Record<string, unknown>,
  })
  const visionOp = (op: string, payload?: unknown) => vision.op(op, payload)
  const loopApi = createEngineApi({
    ...shared,
    perfCall: async () => ({}),
    vision,
  })
  let headlessRun: ((opts: Record<string, unknown>) => Promise<Record<string, unknown>>) | null =
    null
  const assetOp = (op: string, payload?: unknown) =>
    localAssetOp(op, payload, {
      runHeadless: (opts) => {
        if (!headlessRun) {
          return Promise.reject(
            Object.assign(new Error('headless runner is not ready'), {
              code: 'headless_not_ready',
            }),
          )
        }
        return headlessRun(opts)
      },
      dshRoot: runtime.paths.toBlenderPath(homePath('assets')),
    })
  const planDispatch = createPlanDispatch({
    ...shared,
    ...loopApi,
    loopStatus: loopApi.loopStatus as (limit: number) => Promise<Record<string, unknown> | null>,
    planCallInner: dispatchApi.planCallInner,
    visionOp,
    assetOp,
  })
  const perfCall = planDispatch.perfCall
  const engineApi = createEngineApi({ ...shared, perfCall, vision })
  const headlessApi = createHeadlessRun({
    ...shared,
    ...engineApi,
    metrics: ctx.metrics,
  })
  headlessRun = headlessApi.headless as (
    opts: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>
  const surface: EngineSurface = {
    ...engineApi,
    addon,
    plan: (op: string, payload?: unknown) => planDispatch.planCall(op, payload),
    txn: (op: string, payload?: unknown) => txnApi.txnCall(op, payload),
    preset: (op: string, payload?: unknown) => presetApi.presetCall(op, payload),
    worker: {
      start: workersApi.workerStart,
      exec: workersApi.workerExec,
      see: workersApi.workerSee,
      watch: workersApi.workerWatch,
      reset: workersApi.workerReset,
      status: workersApi.workerStatus,
      stop: workersApi.workerStop,
      restart: workersApi.workerRestart,
      list: workersApi.workerList,
      snapshot: workersApi.workerSnapshot,
      state: workersApi.workerState,
    },
    launchBlender: (o?: unknown) =>
      launchBlender((o || {}) as Parameters<typeof launchBlender>[0], {
        paths: runtime.paths,
        config: runtime.config,
        supervisor: ctx.supervisor,
        instanceCount: () =>
          (gatewayInstances(addon) || []).filter((instance) => instance.ready).length,
      }),
    sceneEpoch: kernel.sceneEpoch,
    renderFlag: () => readRenderFlag(),
    perf: (op: string, payload?: unknown) => perfCall(op, payload),
    opt: (op: string, payload?: unknown) => perfCall(op, payload),
    headless: headlessApi.headless,
    headlessJob: headlessApi.headlessJob,
    start: engineApi.start,
    stop: engineApi.stop,
    vision,
    trajectoryStatus: trajectory.getStatus(),
    ...(ctx.tripo ? { tripo: ctx.tripo } : {}),
  }
  return { surface, trajectory }
}
