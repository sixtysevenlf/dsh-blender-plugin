// engine 装配：deps 上下文 + 各能力接线
import type { AddonClient as AddonClientType } from '../../transport/probes.js'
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
import { createPlanDispatch } from '../plan-dispatch.js'
import { createHeadlessRun } from '../../execution/headless/index.js'
import type { EngineSurface } from './index.js'
import type { EngineContext } from './context.js'

export function assembleEngine(ctx: EngineContext): {
  surface: EngineSurface
  trajectory: ReturnType<typeof createTrajectory>
} {
  const { E, addon, readRenderFlag, runtime } = ctx
  const kernel = createKernel(E as unknown as Parameters<typeof createKernel>[0])
  Object.assign(E, kernel)
  E.dumpResult = createDumpResult(E as unknown as Parameters<typeof createDumpResult>[0]).dumpResult
  const ledger = createLedger(E)
  E.ledger = ledger
  Object.assign(E, ledger)
  const trajectory = createTrajectory(E as unknown as Parameters<typeof createTrajectory>[0])
  Object.assign(E, trajectory)
  const workersApi = createWorkersApi(E as unknown as Parameters<typeof createWorkersApi>[0])
  Object.assign(E, workersApi)
  const txnApi = createTxnApi(E as unknown as Parameters<typeof createTxnApi>[0])
  const presetApi = createPresetApi(E as unknown as Parameters<typeof createPresetApi>[0])
  const engineApi = createEngineApi(E as unknown as Parameters<typeof createEngineApi>[0])
  const dispatchApi = createPlanCallInner(E as unknown as Parameters<typeof createPlanCallInner>[0])
  E.planCallInner = dispatchApi.planCallInner
  const vision = ctx.vision
  E.visionOp = (op: string, payload?: unknown) => vision.op(op, payload)
  E.vision = vision
  const planDispatch = createPlanDispatch(E as unknown as Parameters<typeof createPlanDispatch>[0])
  E.perfCall = planDispatch.perfCall
  const perfCall = E.perfCall as (op: string, payload?: unknown) => Promise<unknown>
  const headlessApi = createHeadlessRun(E as unknown as Parameters<typeof createHeadlessRun>[0])
  const surface: EngineSurface = {
    addon: addon,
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
    ...engineApi,
    // perf / opt 是 perfCall 在 HTTP 路由（/perf、/opt）与脚本里的别名；原 engine-api/frame.ts
    // 的两层纯转发已收口到装配处（4.4）。行为不变：都直接走 plan-dispatch 的 perfCall。
    perf: (op: string, payload?: unknown) => perfCall(op, payload),
    opt: (op: string, payload?: unknown) => perfCall(op, payload),
    headless: headlessApi.headless,
    start: engineApi.start,
    stop: engineApi.stop,
    vision: E.vision as import('../engine-api/index.js').EngineVisionDeps,
  }
  return { surface: surface as EngineSurface, trajectory }
}
