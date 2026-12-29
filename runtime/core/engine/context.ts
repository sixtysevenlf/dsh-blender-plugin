// Explicit engine context: the composition root builds every dependency here and
// hands the same object to the assembler and factories. No shared mutable bag.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AddonClient as AddonClientType } from '../../transport/probes.js'
import { winToWsl } from '../../config/platform.js'
import { createRuntimeEnv } from '../../app-context.js'
import type { RuntimeEnv } from '../../app-context.js'
import { createPySource, createPythonInvoker } from '../../kernel/python-source.js'
import type { BootPayload, PythonInvoker } from '../../kernel/python-source.js'
import { isWsl } from '../../config/platform.js'
import { createRenderState } from '../render-state.js'
import type { EngineMetrics } from './index.js'
import { createEngineMetrics, installAddonSend } from './lifecycle.js'
import type { ProcessSupervisor } from '../../capabilities/process-supervisor.js'
import type { VisionService } from '../../vision/service.js'
import type { Config } from '../../config/types.js'
import type { JobRecord } from '../../services/jobs/model.js'
import type { LedgerApi } from '../../execution/ledger/state.js'
import type { JobStoreApi } from '../../services/jobs/store.js'
import type { RenderFlagInfo } from '../render-state.js'
import type { TripoRuntime } from '../../tripo/wire.js'
import type { EventLogger } from '#shared/observability/types.js'
import type { GatewayMetrics } from '../observability/metrics.js'
import type { BpyEvidenceCache } from '../observability/bpy-evidence.js'
import { createNoopLogger } from '#shared/observability/logger.js'

const RUNTIME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** App-injected dependencies. Only addon/runtime have defaults. */
export interface EngineDepsInput {
  addonClient?: AddonClientType
  runtime?: RuntimeEnv
  config?: Config
  supervisor?: ProcessSupervisor
  vision?: VisionService
  ledger?: LedgerApi
  jobs?: JobStoreApi
  jobStore?: JobStoreApi
  jobQueue?: { snapshot: () => JobRecord[] }
  jobStart?: (opts?: object) => { id: string }
  workers?: Record<string, (...args: never[]) => string | number | boolean | null>
  txn?: (...args: never[]) => string | number | boolean | null
  preset?: (...args: never[]) => string | number | boolean | null
  engineApi?: Record<string, (...args: never[]) => string | number | boolean | null>
  dispatch?: (...args: never[]) => string | number | boolean | null
  planDispatch?: Record<string, (...args: never[]) => string | number | boolean | null>
  perfCall?: (op: string, payload?: object) => Promise<string | number | boolean | null>
  headless?: (opts?: object) => Promise<Record<string, string | number | boolean | null>>
  tripo?: TripoRuntime
  events?: EventLogger
  logger?: EventLogger
  clock?: () => number
  observabilityMetrics?: GatewayMetrics
  gatewayMetrics?: GatewayMetrics
  bpyEvidence?: BpyEvidenceCache
  bpyEvidenceCache?: BpyEvidenceCache
}

/** Everything a factory may need; optional slots are filled by the assembler in 6.2. */
export interface EngineContext {
  addon: AddonClientType
  runtime: RuntimeEnv
  paths: RuntimeEnv['paths']
  config: Config
  metrics: EngineMetrics
  logger: EventLogger
  clock: () => number
  observabilityMetrics?: GatewayMetrics
  gatewayMetrics?: GatewayMetrics
  bpyEvidence?: BpyEvidenceCache
  injected: Set<string>
  SESSION_NAME: string
  RESULTS_DIR: string
  HERE: string
  blenderExe: string | null
  winTmp: string
  envSettings: RuntimeEnv['paths']['ENV_SETTINGS']
  pyImportExpr: ReturnType<typeof createPySource>['pyImportExpr']
  pyPreloadExpr: ReturnType<typeof createPySource>['pyPreloadExpr']
  RENDER_FLAG_WSL: string
  RENDER_FLAG_WIN: string
  RENDER_STALE_MS: number
  clearRenderFlag: () => boolean
  readRenderFlag: () => RenderFlagInfo
  supervisor: ProcessSupervisor
  vision: VisionService
  flags: {
    RENDER_FLAG_WSL: string
    RENDER_FLAG_WIN: string
    RENDER_STALE_MS: number
    clearRenderFlag: () => boolean
  }
  kernelBootstrap: string
  pythonInvoker: PythonInvoker
  bootPayload: BootPayload
  pySource: ReturnType<typeof createPySource>
  ledger?: LedgerApi
  jobs?: JobStoreApi
  jobStore?: JobStoreApi
  jobQueue?: { snapshot: () => JobRecord[] }
  jobStart?: (opts?: object) => { id: string }
  workers?: Record<string, (...args: never[]) => string | number | boolean | null>
  txn?: (...args: never[]) => string | number | boolean | null
  preset?: (...args: never[]) => string | number | boolean | null
  engineApi?: Record<string, (...args: never[]) => string | number | boolean | null>
  dispatch?: (...args: never[]) => string | number | boolean | null
  planDispatch?: Record<string, (...args: never[]) => string | number | boolean | null>
  perfCall?: (op: string, payload?: object) => Promise<string | number | boolean | null>
  headless?: (opts?: object) => Promise<Record<string, string | number | boolean | null>>
  tripo?: TripoRuntime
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
  const logger = input.events ?? input.logger ?? createNoopLogger('gateway')
  const clock = input.clock ?? (() => Date.now())
  const gatewayMetrics = input.observabilityMetrics ?? input.gatewayMetrics
  const bpyEvidence = input.bpyEvidence ?? input.bpyEvidenceCache
  installAddonSend(addon, metrics, readRenderFlag, logger, clock, gatewayMetrics, bpyEvidence)
  const SESSION_NAME = String(process.env.DSH_SESSION || 'plugin-pid-' + process.pid)
  const RESULTS_DIR = path.join(winToWsl(paths.WIN_TMP), 'results')
  const pythonInvoker = createPythonInvoker({
    pyRoot: paths.PY_ROOT,
    blenderExe: config.blenderExe,
    isWsl: isWsl(),
  })
  const bootPayload: BootPayload = {
    runtime_dir: pythonInvoker.runtimeDir,
    win_tmp: paths.WIN_TMP,
    env: paths.ENV_SETTINGS,
  }
  const kernel = pythonInvoker.boot(bootPayload)
  const pySource = createPySource({
    pyRoot: paths.PY_ROOT,
    blenderExe: config.blenderExe,
    isWsl: isWsl(),
  })
  const supervisor = input.supervisor
  const vision = input.vision
  if (!supervisor) throw new Error('createEngine requires the App ProcessSupervisor')
  if (!vision) throw new Error('createEngine requires the App VisionService')
  return {
    addon,
    runtime,
    paths,
    config,
    metrics,
    logger,
    clock,
    ...(gatewayMetrics ? { observabilityMetrics: gatewayMetrics, gatewayMetrics } : {}),
    ...(bpyEvidence ? { bpyEvidence } : {}),
    readRenderFlag,
    supervisor,
    vision,
    injected,
    SESSION_NAME,
    RESULTS_DIR,
    HERE: RUNTIME_DIR,
    blenderExe: config.blenderExe,
    winTmp: paths.WIN_TMP,
    envSettings: paths.ENV_SETTINGS,
    pyImportExpr: pySource.pyImportExpr,
    pyPreloadExpr: pySource.pyPreloadExpr,
    RENDER_FLAG_WSL,
    RENDER_FLAG_WIN,
    RENDER_STALE_MS,
    clearRenderFlag,
    flags: { RENDER_FLAG_WSL, RENDER_FLAG_WIN, RENDER_STALE_MS, clearRenderFlag },
    kernelBootstrap: kernel,
    pythonInvoker,
    bootPayload,
    pySource,
    ledger: input.ledger,
    jobs: input.jobs,
    jobStore: input.jobStore,
    jobQueue: input.jobQueue,
    jobStart: input.jobStart,
    workers: input.workers,
    txn: input.txn,
    preset: input.preset,
    engineApi: input.engineApi,
    dispatch: input.dispatch,
    planDispatch: input.planDispatch,
    perfCall: input.perfCall,
    headless: input.headless,
    ...(input.tripo ? { tripo: input.tripo } : {}),
  }
}
