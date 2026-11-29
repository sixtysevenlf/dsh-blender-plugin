// Graph builder: addon/engine/session/job wiring only. It does not create the
// HTTP server, routes, owner file or signals; createApp/App.start own those.
import { createEngine } from '../engine.js'
import { createApp } from '../app.js'
import type { App } from '../app.js'
import { engineDefault } from '../settings-values.js'
import { createSelectionStore } from '../selectionstore.js'
import type { Config } from '../config/types.js'
import type { EngineSurface } from '../core/engine/index.js'
import type { RuntimeEnv } from '../app-context.js'
import type { HomeLayoutResult } from '../home.js'
import { SessionRegistry } from '../core/sessions/registry.js'
import { JobQueue } from '../core/queue/manager.js'
import { SpawnJobExecutor } from '../core/queue/spawn-executor.js'
import { createRenderCache } from '../core/queue/render-cache.js'
import type { RenderCache } from '../core/queue/render-cache.js'
import type { JobExecutor } from '../core/queue/types.js'
import { gatewayInstances } from '../transport/addon-handshake.js'
import { AddonGateway, GatewayAddonClient } from '../transport/addon-ws.js'
import type { AddonClient } from '../transport/probes.js'
import type { AddonGatewayOptions } from '../transport/addon-ws.js'
import { createProcessSupervisor } from '../capabilities/process-supervisor.js'
import { getHome } from '../home.js'
import {
  JobQueue as NextJobQueue,
  JobStore as NextJobStore,
  createRenderCache as createNextRenderCache,
} from '../services/jobs/index.js'
import type { JobStoreApi } from '../services/jobs/index.js'
import { SpawnJobExecutor as NextSpawnJobExecutor } from '../services/jobs/executors/index.js'

export interface BuildGatewayOptions extends AddonGatewayOptions {
  runtime: RuntimeEnv
  port: number
  host: string
  homeLayout: HomeLayoutResult
}

/** One JobStore per App; the flag selects the implementation during the migration. */
export function jobsStoreMode(): 'legacy' | 'next' {
  return process.env.DSH_JOBS_STORE === 'next' ? 'next' : 'legacy'
}

function createNextJobQueue(
  sessions: Pick<SessionRegistry, 'virtualGuiCount'>,
  runtime: RuntimeEnv,
  engine: EngineSurface,
  renderCache: RenderCache | null | undefined,
): NextJobQueue {
  const store: JobStoreApi = new NextJobStore({ homeDir: getHome() })
  return new NextJobQueue({
    store,
    executor: new NextSpawnJobExecutor({
      blenderExe: runtime.config.blenderExe || undefined,
      mapPath: runtime.paths.toBlenderPath,
      pyPreloadExpr: engine.pyPreloadExpr as (addrs: readonly unknown[]) => string,
      engineDefault: engineDefault(runtime.config),
    }),
    reservedGpu: () => sessions.virtualGuiCount(),
    renderCache: renderCache === undefined ? (createNextRenderCache({ config: runtime.config })?.cache ?? null) : renderCache,
  })
}

export function createGatewayJobQueue(
  sessions: Pick<SessionRegistry, 'virtualGuiCount'>,
  executor: JobExecutor = new SpawnJobExecutor(),
  renderCache?: RenderCache | null,
  config?: Config,
): JobQueue {
  const cache =
    renderCache === undefined ? (createRenderCache({ config })?.cache ?? null) : renderCache
  return new JobQueue({
    executor,
    reservedGpu: () => sessions.virtualGuiCount(),
    renderCache: cache,
  })
}

function addonEventSink(
  opts: BuildGatewayOptions,
  registryRef: { current: SessionRegistry | null },
): (event: Record<string, unknown>) => void {
  return (event) => {
    if (event.type === 'event' && event.name === 'pause' && registryRef.current) {
      registryRef.current.applyHumanPause(
        event.instanceId === null ? undefined : String(event.instanceId),
        event.paused === true,
      )
    }
    if (event.type === 'connection_closed' && registryRef.current) {
      registryRef.current.handleInstanceGone(String(event.instanceId || ''))
    }
    if (event.type === 'event' && event.name === 'human_edit' && registryRef.current) {
      registryRef.current.applyHumanEdits(
        event.instanceId === null ? undefined : String(event.instanceId),
        [
          ...(Array.isArray(event.objects) ? event.objects : []),
          ...(Array.isArray(event.collections) ? event.collections : []),
        ] as Record<string, unknown>[],
      )
    }
    opts.onEvent?.(event)
  }
}

export function buildGatewayApp(opts: BuildGatewayOptions): App {
  const { runtime, port, host, homeLayout } = opts
  const registryRef: { current: SessionRegistry | null } = { current: null }
  const addonGateway = new AddonGateway({
    ...opts,
    runtime,
    onEvent: addonEventSink(opts, registryRef),
  })
  const addonClient = new GatewayAddonClient(addonGateway)
  // One supervisor per App: it owns this App's children and pid table. Startup
  // reaps only children left by a previous Gateway that used the same home.
  const supervisor = createProcessSupervisor({ homeDir: getHome() })
  void supervisor.reapOrphans().catch(() => undefined)
  const engine = createEngine({
    addonClient: addonClient as unknown as AddonClient,
    runtime,
    supervisor,
  })
  const sessions = new SessionRegistry(
    () =>
      (gatewayInstances(addonClient) || []).map((x) => ({
        instanceId: x.instanceId,
        kind: x.kind,
        ready: x.ready,
        project: x.project,
      })),
    { config: runtime.config },
  )
  registryRef.current = sessions
  const cache = homeLayout.ok ? undefined : null
  const legacyQueue = (): JobQueue =>
    createGatewayJobQueue(
      sessions,
      new SpawnJobExecutor({
        blenderExe: runtime.config.blenderExe || undefined,
        mapPath: runtime.paths.toBlenderPath,
        pyPreloadExpr: engine.pyPreloadExpr as (addrs: readonly unknown[]) => string,
        engineDefault: engineDefault(runtime.config),
      }),
      cache,
      runtime.config,
    )
  const jobQueue =
    jobsStoreMode() === 'next'
      ? (createNextJobQueue(sessions, runtime, engine, cache) as unknown as JobQueue)
      : legacyQueue()
  return createApp({
    runtimeEnv: runtime,
    engine,
    jobQueue,
    supervisor,
    addonGateway,
    addonClient,
    sessions,
    selectionStore: createSelectionStore(),
    port,
    host,
    homeLayout,
  })
}
