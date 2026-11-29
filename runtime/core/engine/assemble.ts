// engine 装配：deps 上下文 + 各能力接线
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AddonClient as AddonClientType } from '../../transport/probes.js'
import { winToWsl } from '../../config/platform.js'
import { createRuntimeEnv } from '../../app-context.js'
import type { RuntimeEnv } from '../../app-context.js'
import { createPySource, kernelBootstrap } from '../../kernel/python-source.js'
import { isWsl } from '../../config/platform.js'
import { launchBlender } from '../../launch/index.js'
import { gatewayInstances } from '../../transport/addon-ws.js'
import { createKernel } from '../kernel/index.js'
import { createRenderState } from '../render-state.js'
import { createDumpResult } from '../output/index.js'
import { createLedger } from '../../execution/ledger/index.js'
import { createTrajectory } from '../../execution/trajectory/index.js'
import { createJobsApi } from '../../execution/jobs/index.js'
import { createWorkersApi } from '../../execution/workers/index.js'
import { createTxnApi } from '../../execution/txn.js'
import { createPresetApi } from '../../execution/preset.js'
import { createEngineApi } from '../engine-api/index.js'
import { createPlanCallInner } from '../dispatcher/index.js'
import { createPlanDispatch } from '../plan-dispatch.js'
import { createHeadlessRun } from '../../execution/headless/index.js'
import type { EngineMetrics, EngineOptions, EngineSurface } from './index.js'
import { createEngineMetrics, installAddonSend } from './lifecycle.js'
import { getHome } from '../../home.js'
import { pluginSettingsFromEnv } from '../../config/load.js'
import { createRuntimeConfigStore } from '../../vision/runtime-config.js'
import { createVisionManager } from '../../vision/manager.js'
import { createVisionDispatch } from '../../vision/dispatch.js'
import { DEFAULT_INSTALL_TIMEOUTS, createVisionInstaller } from '../../vision/installer.js'
import { createProcessSupervisor } from '../../capabilities/process-supervisor.js'
import type { ProcessSupervisor } from '../../capabilities/process-supervisor.js'

const RUNTIME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export interface EngineContext {
  addon: AddonClientType
  E: Record<string, unknown>
  metrics: EngineMetrics
  readRenderFlag: () => unknown
  runtime: RuntimeEnv
  supervisor: ProcessSupervisor
}

export function createEngineContext(opts: EngineOptions = {}): EngineContext {
  const addon = opts.addonClient
  if (!addon) {
    throw new Error('createEngine requires a Gateway addon client (3.1): no direct addon TCP path')
  }
  const runtime = opts.runtime || createRuntimeEnv()
  const { paths, config } = runtime
  const { RENDER_FLAG_WSL, RENDER_FLAG_WIN, RENDER_STALE_MS, readRenderFlag, clearRenderFlag } =
    createRenderState(paths)
  // 需要 Blender 主线程的命令（ping 不在内：它走 addon 服务器线程，渲染中照样可用）

  const injected = new Set<string>()
  const metrics = createEngineMetrics()
  installAddonSend(addon, metrics, readRenderFlag)
  const SESSION_NAME = String(process.env.DSH_SESSION || 'plugin-pid-' + process.pid)
  const RESULTS_DIR = path.join(winToWsl(paths.WIN_TMP), 'results')
  const E: Record<string, unknown> = {
    addon,
    injected,
    metrics,
    RENDER_FLAG_WIN,
    RENDER_FLAG_WSL,
    RENDER_STALE_MS,
    readRenderFlag,
    clearRenderFlag,
    HERE: RUNTIME_DIR,
    SESSION_NAME,
    RESULTS_DIR,
    config,
    paths,
    blenderExe: config.blenderExe,
    winTmp: paths.WIN_TMP,
    envSettings: paths.ENV_SETTINGS,
    kernelBootstrap: kernelBootstrap({
      winTmp: paths.WIN_TMP,
      pyRoot: paths.PY_ROOT,
      envSettings: paths.ENV_SETTINGS,
      blenderExe: config.blenderExe,
      isWsl: isWsl(),
    }),
  }
  const pySource = createPySource({
    pyRoot: paths.PY_ROOT,
    blenderExe: config.blenderExe,
    isWsl: isWsl(),
  })
  E.pyImportExpr = pySource.pyImportExpr
  E.pyPreloadExpr = pySource.pyPreloadExpr
  // One supervisor per engine (one engine per App). The Gateway builder injects
  // the same instance into AppDeps; direct engine tests get their own instance.
  const supervisor = opts.supervisor || createProcessSupervisor({ homeDir: getHome() })
  E.supervisor = supervisor
  return { addon, E, metrics, readRenderFlag, runtime, supervisor }
}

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
  const jobsApi = createJobsApi(E as unknown as Parameters<typeof createJobsApi>[0])
  Object.assign(E, jobsApi)
  const workersApi = createWorkersApi(E as unknown as Parameters<typeof createWorkersApi>[0])
  Object.assign(E, workersApi)
  const txnApi = createTxnApi(E as unknown as Parameters<typeof createTxnApi>[0])
  const presetApi = createPresetApi(E as unknown as Parameters<typeof createPresetApi>[0])
  const engineApi = createEngineApi(E as unknown as Parameters<typeof createEngineApi>[0])
  const dispatchApi = createPlanCallInner(E as unknown as Parameters<typeof createPlanCallInner>[0])
  E.planCallInner = dispatchApi.planCallInner
  // vision：host-local worker 的配置 store + manager + dispatcher（vision 设计）。
  // 只在这里装配一次；plan-dispatch 的 vision_* 短路经 E.visionOp 进来。
  const visionHome = getHome()
  const pluginLayer = pluginSettingsFromEnv(process.env.DSH_BLENDER_PLUGIN_CONFIG).cfg
  const visionStore = createRuntimeConfigStore({
    homeDir: visionHome,
    fileConfig: runtime.config.fileConfig,
    pluginConfig: pluginLayer,
  })
  const visionManager = createVisionManager({ homeDir: visionHome, store: visionStore })
  // 安装器只在 Gateway 启动后由入口后台触发（见 runtime/gateway.ts），不在装配期动 pip。
  const visionInstaller = createVisionInstaller({
    homeDir: visionHome,
    // 安装阶段的子进程预算必须显式给：默认 15 s 只够探针，装不下一个 43 MB wheel。
    timeouts: DEFAULT_INSTALL_TIMEOUTS,
    values: () => {
      const active = visionStore.getState().active?.values
      return {
        python: active?.python ?? '',
        venv: active?.venv ?? '',
        backend: active?.backend ?? 'opencv',
      }
    },
  })
  const visionDispatch = createVisionDispatch({
    homeDir: visionHome,
    store: visionStore,
    manager: visionManager,
    installStatus: () => visionInstaller.status() as unknown as Record<string, unknown>,
  })
  E.visionOp = (op: string, payload?: unknown) => visionDispatch.handle(op, payload)
  E.vision = {
    workerStatus: () => visionManager.status(),
    dnnStatus: () => visionManager.dnnStatus(),
    reconcile: () => visionManager.reconcile(),
    statusReport: () => visionDispatch.handle('vision_status'),
    ensureInstalled: () => visionInstaller.ensureInstalled(),
    installStatus: () => visionInstaller.status(),
    dispose: async () => {
      visionInstaller.dispose()
      await visionManager.dispose()
    },
  }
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
    job: {
      start: jobsApi.jobStart,
      status: jobsApi.jobStatus,
      collect: jobsApi.jobCollect,
      kill: jobsApi.jobKill,
      list: jobsApi.jobList,
      wait: jobsApi.jobWait,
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
