// Graph builder: addon/engine/session/job wiring only. It does not create the
// HTTP server, routes, owner file or signals; createApp/App.start own those.
import { createEngine } from '../engine.js'
import { createApp } from '../app.js'
import { createGatewayLogger } from '../core/observability/gateway-logger.js'
import type { EventLogger } from '#shared/observability/types.js'
import type { App } from '../app.js'
import { engineDefault } from '../settings-values.js'
import { createSelectionStore } from '../selectionstore.js'
import type { EngineSurface } from '../core/engine/index.js'
import type { RuntimeEnv } from '../app-context.js'
import type { HomeLayoutResult } from '../home.js'
import { SessionRegistry } from '../core/sessions/registry.js'
import { gatewayInstances } from '../transport/addon-handshake.js'
import { AddonGateway, GatewayAddonClient } from '../transport/addon-ws.js'
import type { AddonGatewayOptions } from '../transport/addon-ws.js'
import { createProcessSupervisor } from '../capabilities/process-supervisor.js'
import type { ProcessSupervisor } from '../capabilities/process-supervisor.js'
import { createVisionService } from '../vision/service.js'
import type { VisionService } from '../vision/service.js'
import { getHome, resolveSharedHome } from '../home.js'
import { resolveGatewayTripo } from '../tripo/wire.js'
import type { TripoRuntime } from '../tripo/wire.js'
import type { TripoModuleOptions } from '../tripo/index.js'
import { JobQueue, JobStore, createRenderCache } from '../services/jobs/index.js'
import type { RenderCache } from '../services/jobs/index.js'
import type { JobStoreApi } from '../services/jobs/index.js'
import type { CallerIdentity } from '../core/sessions/types.js'
import { SpawnJobExecutor } from '../services/jobs/executors/index.js'

export interface BuildGatewayOptions extends AddonGatewayOptions {
  runtime: RuntimeEnv
  port: number
  host: string
  homeLayout: HomeLayoutResult
  /** Injected module instance (tests/fakes); otherwise built from profile home + env. */
  tripo?: TripoRuntime
  /** Options forwarded to createTripoModule (vault/transport/env/fakes). */
  tripoOptions?: Partial<TripoModuleOptions>
  /** Alias kept for callers/tests that name the options bag explicitly. */
  tripoModuleOptions?: Partial<TripoModuleOptions>
  /** Structured Gateway logger; when omitted buildGatewayApp owns one and closes it on stop. */
  events?: EventLogger
}

export function createAppJobQueue(
  sessions: Pick<SessionRegistry, 'virtualGuiCount'>,
  runtime: RuntimeEnv,
  engine: EngineSurface,
  renderCache: RenderCache | null | undefined,
  supervisor: ProcessSupervisor,
  store: JobStoreApi,
  events?: EventLogger,
  clock?: () => number,
): JobQueue {
  return new JobQueue({
    store,
    executor: new SpawnJobExecutor({
      blenderExe: runtime.config.blenderExe || undefined,
      mapPath: runtime.paths.toBlenderPath,
      pyPreloadExpr: engine.pyPreloadExpr as (addrs: readonly unknown[]) => string,
      engineDefault: engineDefault(runtime.config),
      supervisor,
      headlessRun: (job) => engine.headlessJob(job),
    }),
    reservedGpu: () => sessions.virtualGuiCount(),
    renderCache:
      renderCache === undefined
        ? (createRenderCache({ config: runtime.config })?.cache ?? null)
        : renderCache,
    ...(events ? { logger: events } : {}),
    ...(clock ? { now: clock } : {}),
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

interface JobQueueRef {
  current: JobQueue | null
}

function createJobStart(queueRef: JobQueueRef): (opts?: object) => { id: string } {
  return (opts) => {
    if (!queueRef.current) throw new Error('job queue is not ready')
    const input = (opts ?? {}) as Record<string, unknown>
    const caller = input.caller as CallerIdentity | undefined
    if (!caller) throw new Error('jobStart requires a caller identity')
    return { id: queueRef.current.submit(caller, input).id }
  }
}

function resolveBuildTripo(opts: BuildGatewayOptions): TripoRuntime {
  const tripoOptions: Partial<TripoModuleOptions> = {
    ...(opts.tripoModuleOptions ?? {}),
    ...(opts.tripoOptions ?? {}),
  }
  return resolveGatewayTripo({
    home: getHome(),
    env: process.env,
    ...(opts.tripo ? { tripo: opts.tripo } : {}),
    ...(Object.keys(tripoOptions).length > 0 ? { tripoOptions } : {}),
  })
}

function createGatewayEngine(
  addonClient: GatewayAddonClient,
  runtime: RuntimeEnv,
  supervisor: ProcessSupervisor,
  vision: VisionService,
  jobStore: JobStore,
  jobStart: (opts?: object) => { id: string },
  queueRef: JobQueueRef,
  tripo: TripoRuntime,
  events?: EventLogger,
): EngineSurface {
  return createEngine(
    { addonClient, runtime },
    {
      supervisor,
      vision,
      jobStore,
      jobStart,
      jobQueue: { snapshot: () => queueRef.current?.list() ?? [] },
      tripo,
      ...(events ? { events } : {}),
    },
  )
}

function createGatewaySessions(
  runtime: RuntimeEnv,
  addonClient: GatewayAddonClient,
  supervisor: ProcessSupervisor,
): SessionRegistry {
  const bootGuardStartedAt = Number(process.env.DSH_BLENDER_SWITCH_STARTED_AT)
  return new SessionRegistry(
    () =>
      (gatewayInstances(addonClient) || []).map((x) => ({
        instanceId: x.instanceId,
        kind: x.kind,
        ready: x.ready,
        project: x.project,
      })),
    {
      config: runtime.config,
      supervisor,
      bootGuardId: process.env.DSH_BLENDER_SWITCH_GUARD_ID,
      bootGuardStartedAt:
        Number.isFinite(bootGuardStartedAt) && bootGuardStartedAt > 0
          ? bootGuardStartedAt
          : undefined,
    },
  )
}

export function buildGatewayApp(opts: BuildGatewayOptions): App {
  const { runtime, port, host, homeLayout } = opts
  const home = homeLayout.ok ? homeLayout.home : getHome()
  const ownedLogger = opts.events ? null : createGatewayLogger({ home })
  const events = opts.events ?? ownedLogger ?? undefined
  const registryRef: { current: SessionRegistry | null } = { current: null }
  const addonGateway = new AddonGateway({
    ...opts,
    runtime,
    ...(events ? { events } : {}),
    onEvent: addonEventSink(opts, registryRef),
  })
  const addonClient = new GatewayAddonClient(addonGateway)
  // One supervisor per App: it owns this App's children and pid table. Startup
  // reaps only children left by a previous Gateway that used the same home.
  const supervisor = createProcessSupervisor({ homeDir: getHome() })
  const supervisorReady = supervisor.reapOrphans()
  const vision = createVisionService({
    homeDir: getHome(),
    sharedRoot: resolveSharedHome(process.env).root,
    config: runtime.config,
    supervisor,
  })
  const jobStore = new JobStore({
    homeDir: getHome(),
    ...(events ? { logger: events } : {}),
    ...(opts.clock ? { now: opts.clock } : {}),
  })
  const queueRef: JobQueueRef = { current: null }
  const jobStart = createJobStart(queueRef)
  const tripo = resolveBuildTripo(opts)
  const engine = createGatewayEngine(
    addonClient,
    runtime,
    supervisor,
    vision,
    jobStore,
    jobStart,
    queueRef,
    tripo,
    events,
  )
  const sessions = createGatewaySessions(runtime, addonClient, supervisor)
  registryRef.current = sessions
  const cache = homeLayout.ok ? undefined : null
  const jobQueue = createAppJobQueue(
    sessions,
    runtime,
    engine,
    cache,
    supervisor,
    jobStore,
    events,
    opts.clock,
  )
  queueRef.current = jobQueue
  return createApp({
    runtimeEnv: runtime,
    engine,
    jobQueue,
    supervisor,
    supervisorReady,
    addonGateway,
    addonClient,
    vision,
    sessions,
    selectionStore: createSelectionStore(),
    port,
    host,
    homeLayout,
    tripo,
    ...(events ? { events } : {}),
    ...(ownedLogger
      ? {
          closeObservability: async () => {
            await ownedLogger.close(1000)
          },
        }
      : {}),
  })
}
