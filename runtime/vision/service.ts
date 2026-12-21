// One owner for the vision worker, installer and dispatch.
//
// The service is built by the Gateway App, injected into the engine and disposed
// exactly once by App.stop(); the engine no longer constructs or releases it.
import type { Config } from '../config/types.js'
import type { ProcessSupervisor } from '../capabilities/process-supervisor.js'
import path from 'node:path'
import { pluginSettingsFromEnv } from '../config/load.js'
import { createRuntimeConfigStore } from './runtime-config.js'
import { createVisionManager } from './manager.js'
import { createVisionDispatch } from './dispatch.js'
import { DEFAULT_INSTALL_TIMEOUTS, createVisionInstaller } from './installer.js'

export interface VisionServiceDeps {
  /** Profile-private home (runtime.json / runtime-state.json). */
  homeDir: string
  /** Shared root for models/venv/cache/install.lock. */
  sharedRoot?: string
  /** Explicit shared vision directory (`<shared root>/vision`). */
  sharedVisionRoot?: string
  config: Config
  supervisor: ProcessSupervisor
}

export interface VisionService {
  workerStatus: () => Record<string, unknown>
  dnnStatus: () => Record<string, unknown>
  reconcile: () => Promise<Record<string, unknown>>
  statusReport: () => Promise<Record<string, unknown>>
  ensureInstalled: () => Promise<Record<string, unknown>>
  installStatus: () => Record<string, unknown>
  dispose: () => Promise<void>
  /** Vision dispatcher op (vision_status / analyze / ...). */
  op: (op: string, payload?: unknown) => Promise<unknown>
  status: () => Record<string, unknown>
}

export function createVisionService(deps: VisionServiceDeps): VisionService {
  const sharedRoot =
    deps.sharedRoot ??
    (deps.sharedVisionRoot ? path.dirname(path.resolve(deps.sharedVisionRoot)) : deps.homeDir)
  const store = createRuntimeConfigStore({
    homeDir: deps.homeDir,
    fileConfig: deps.config.fileConfig,
    pluginConfig: pluginSettingsFromEnv(process.env.DSH_BLENDER_PLUGIN_CONFIG).cfg,
  })
  const manager = createVisionManager({
    homeDir: deps.homeDir,
    sharedRoot,
    store,
    supervisor: deps.supervisor,
  })
  const installer = createVisionInstaller({
    homeDir: deps.homeDir,
    sharedRoot,
    supervisor: deps.supervisor,
    timeouts: DEFAULT_INSTALL_TIMEOUTS,
    values: () => {
      const active = store.getState().active?.values
      return {
        python: active?.python ?? '',
        venv: active?.venv ?? '',
        backend: active?.backend ?? 'opencv',
      }
    },
  })
  const dispatch = createVisionDispatch({
    homeDir: deps.homeDir,
    sharedRoot,
    store,
    manager,
    installStatus: () => installer.status() as unknown as Record<string, unknown>,
  })
  let disposed = false
  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    installer.dispose()
    await manager.dispose()
  }
  return {
    workerStatus: () => manager.status() as unknown as Record<string, unknown>,
    dnnStatus: () => manager.dnnStatus() as unknown as Record<string, unknown>,
    reconcile: () => manager.reconcile() as unknown as Promise<Record<string, unknown>>,
    statusReport: () => dispatch.handle('vision_status') as Promise<Record<string, unknown>>,
    ensureInstalled: () =>
      installer.ensureInstalled() as unknown as Promise<Record<string, unknown>>,
    installStatus: () => installer.status() as unknown as Record<string, unknown>,
    dispose,
    op: (op, payload) => dispatch.handle(op, payload),
    status: () => manager.status() as unknown as Record<string, unknown>,
  }
}
