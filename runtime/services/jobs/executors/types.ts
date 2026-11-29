// Shared options for the jobs-service executors.
import type { spawn } from 'node:child_process'
import type { EngineDefault } from '../../../settings-values.js'

export interface SpawnExecutorOptions {
  blenderExe?: string
  now?: () => number
  tempRoot?: string
  spawnImpl?: typeof spawn
  mapPath?: (p: string) => string
  pyPreloadExpr?: (addrs: readonly unknown[]) => string
  engineDefault?: EngineDefault
}
