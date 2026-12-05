// engine API 入口（server-compat 更名并拆分）
import type { AddonClient } from '../../transport/probes.js'
import type { JobRecord } from '../../services/jobs/model.js'
import { createMetricsApi } from './metrics.js'
import { createDoctorApi } from './doctor.js'
import { createActApi } from './act.js'
import { createLoopApi } from './loop.js'
import { createFrameApi } from './frame.js'
import { createViewApi } from './view.js'
import { createHostApi } from './host.js'

export interface EngineApiMetrics {
  [k: string]: unknown
  lastCmdAt: number | null
  views: number
}

/** vision worker 的装配面（assemble.ts 注入；测试构造 deps 时可省略）。 */
export interface EngineVisionDeps {
  workerStatus: () => Record<string, unknown>
  dnnStatus: () => Record<string, unknown>
  reconcile: () => Promise<unknown>
  statusReport: () => Promise<unknown>
  /** Gateway 启动后后台触发一次；并发调用共享同一个 promise。 */
  ensureInstalled: () => Promise<unknown>
  installStatus: () => unknown
  dispose: () => Promise<void>
}

import type { Config } from '../../config/types.js'

export interface EngineApiDeps {
  paths: import('../../app-context.js').RuntimePaths
  kernelBootstrap: string
  pythonInvoker: import('../../kernel/python-source.js').PythonInvoker
  bootPayload: import('../../kernel/python-source.js').BootPayload
  config: Config
  LEDGER: string
  RESULTS_DIR: string
  SESSION_NAME: string
  TRAJ_DIR: string
  TRAJ_FULL: boolean
  TRAJ_OFF: boolean
  addon: AddonClient
  clearWorkerReaper: () => void
  /** One read view over the App's JobStore; no second jobs map. */
  jobQueue?: { snapshot: () => JobRecord[] }
  killWorkers: () => void
  ledgerList: (limit?: number) => Array<Record<string, unknown>>
  ledgerState: () => Record<string, unknown>
  metrics: EngineApiMetrics
  perfCall: (op: string, payload?: unknown) => Promise<unknown>
  runSnapshot: (r: Record<string, unknown>) => Record<string, unknown>
  runs: Map<string, unknown>
  /** vision manager/dispatcher（可选：纯 addon 测试不装配）。 */
  vision?: EngineVisionDeps
}

export function createEngineApi(E: EngineApiDeps) {
  return {
    ...createMetricsApi(E),
    ...createDoctorApi(E),
    ...createActApi(E),
    ...createLoopApi(E),
    ...createFrameApi(E),
    ...createViewApi(E),
    ...createHostApi(E),
  }
}
