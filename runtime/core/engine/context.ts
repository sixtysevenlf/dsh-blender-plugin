// Explicit engine context: the composition root builds every dependency here and
// hands the same object to the assembler and factories. No shared mutable bag.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AddonClient as AddonClientType } from '../../transport/probes.js'
import { winToWsl } from '../../config/platform.js'
import { createRuntimeEnv } from '../../app-context.js'
import { getHome } from '../../home.js'
import type { RuntimeEnv } from '../../app-context.js'
import { createPySource, kernelBootstrap } from '../../kernel/python-source.js'
import { isWsl } from '../../config/platform.js'
import { createRenderState } from '../render-state.js'
import type { EngineMetrics } from './index.js'
import { createEngineMetrics, installAddonSend } from './lifecycle.js'
import { createProcessSupervisor } from '../../capabilities/process-supervisor.js'
import type { ProcessSupervisor } from '../../capabilities/process-supervisor.js'
import { createVisionService } from '../../vision/service.js'
import type { VisionService } from '../../vision/service.js'
import type { Config } from '../../config/types.js'

const RUNTIME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** App-injected dependencies. Only addon/runtime have defaults. */
export interface EngineDepsInput {
  addonClient?: AddonClientType
  runtime?: RuntimeEnv
  config?: Config
  supervisor?: ProcessSupervisor
  vision?: VisionService
  ledger?: unknown
  jobs?: unknown
  jobQueue?: unknown
  workers?: unknown
  txn?: unknown
  preset?: unknown
  engineApi?: unknown
  dispatch?: unknown
  planDispatch?: unknown
  perfCall?: unknown
  headless?: unknown
}

/** Everything a factory may need; optional slots are filled by the assembler in 6.2. */
export interface EngineContext {
  addon: AddonClientType
  runtime: RuntimeEnv
  paths: RuntimeEnv['paths']
  config: Config
  metrics: EngineMetrics
  readRenderFlag: () => unknown
  supervisor: ProcessSupervisor
  vision: VisionService
  flags: {
    RENDER_FLAG_WSL: string
    RENDER_FLAG_WIN: string
    RENDER_STALE_MS: number
    clearRenderFlag: () => unknown
  }
  kernelBootstrap: string
  pySource: ReturnType<typeof createPySource>
  ledger?: unknown
  jobs?: unknown
  jobQueue?: unknown
  workers?: unknown
  txn?: unknown
  preset?: unknown
  engineApi?: unknown
  dispatch?: unknown
  planDispatch?: unknown
  perfCall?: unknown
  headless?: unknown
  /** Transitional assembler bag; removed by 6.2. */
  E: Record<string, unknown>
}

export function createEngineContext(input: EngineDepsInput = {}): EngineContext {
  const addon = input.addonClient
  if (!addon) {
    throw new Error('createEngine requires a Gateway addon client (3.1): no direct addon TCP path')
  }
  const runtime = input.runtime || createRuntimeEnv()
  const { paths, config } = runtime
  const { RENDER_FLAG_WSL, RENDER_FLAG_WIN, RENDER_STALE_MS, readRenderFlag, clearRenderFlag } =
    createRenderState(paths)
  const injected = new Set<string>()
  const metrics = createEngineMetrics()
  installAddonSend(addon, metrics, readRenderFlag)
  const SESSION_NAME = String(process.env.DSH_SESSION || 'plugin-pid-' + process.pid)
  const RESULTS_DIR = path.join(winToWsl(paths.WIN_TMP), 'results')
  const kernel = kernelBootstrap({
    winTmp: paths.WIN_TMP,
    pyRoot: paths.PY_ROOT,
    envSettings: paths.ENV_SETTINGS,
    blenderExe: config.blenderExe,
    isWsl: isWsl(),
  })
  const pySource = createPySource({
    pyRoot: paths.PY_ROOT,
    blenderExe: config.blenderExe,
    isWsl: isWsl(),
  })
  const supervisor = input.supervisor || createProcessSupervisor({ homeDir: getHome() })
  const vision =
    input.vision || createVisionService({ homeDir: getHome(), config, supervisor })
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
    kernelBootstrap: kernel,
    pyImportExpr: pySource.pyImportExpr,
    pyPreloadExpr: pySource.pyPreloadExpr,
    supervisor,
  }
  return {
    addon,
    runtime,
    paths,
    config,
    metrics,
    readRenderFlag,
    supervisor,
    vision,
    flags: { RENDER_FLAG_WSL, RENDER_FLAG_WIN, RENDER_STALE_MS, clearRenderFlag },
    kernelBootstrap: kernel,
    pySource,
    ledger: input.ledger,
    jobs: input.jobs,
    jobQueue: input.jobQueue,
    workers: input.workers,
    txn: input.txn,
    preset: input.preset,
    engineApi: input.engineApi,
    dispatch: input.dispatch,
    planDispatch: input.planDispatch,
    perfCall: input.perfCall,
    headless: input.headless,
    E,
  }
}
