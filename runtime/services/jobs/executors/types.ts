// Shared options for the jobs-service executors.
import type { spawn } from 'node:child_process'
import type { EngineDefault } from '../../../settings-values.js'
import type { ProcessSupervisor } from '../../../capabilities/process-supervisor.js'

export interface SpawnExecutorOptions {
  blenderExe?: string
  now?: () => number
  tempRoot?: string
  spawnImpl?: typeof spawn
  mapPath?: (p: string) => string
  pyPreloadExpr?: (addrs: readonly unknown[]) => string
  engineDefault?: EngineDefault
  /** App-owned process boundary; required in production. */
  supervisor?: ProcessSupervisor
}
