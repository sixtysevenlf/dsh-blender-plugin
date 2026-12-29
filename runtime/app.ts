// Pure composition root: createApp builds the HTTP server, per-App state and
// the route table. It never listens, attaches, writes files or starts timers;
// start() performs those steps in order and rolls back on failure.
import http from 'node:http'
import type { Server } from 'node:http'
import { createRouter } from './http/router.js'
import { createObservationRegistry } from './http/observation.js'
import type { FinalHttpObservation, ObservationRegistry } from './http/observation.js'
import { createLegacyLoggerAdapter } from './core/observability/gateway-logger.js'
import type { EventLogger } from '#shared/observability/types.js'
import { DelegationChannel } from './http/delegation-channel.js'
import { createRouteTable } from './http/route-handlers.js'
import { createRouteGate } from './http/middleware.js'
import { CONTRACT_PATHS } from './http/routes.generated.js'
import { isReadOnlyRouteOp } from '#shared/protocol/op-policy.generated.js'
import { createHttpState } from './http/state.js'
import { LeaseStore } from './http/lease-store.js'
import { SessionRegistry } from './core/sessions/registry.js'
import { createSelectionStore } from './selectionstore.js'
import { gatewayInstances } from './transport/addon-handshake.js'
import { json, streamJson, readBody, hostErrText } from './http/response.js'
import { trimJob, clampIntParam } from './http/jobs.js'
import { describeConfig } from './config/load.js'
import { engineProvenance } from './engine.js'
import { createPresencePublisher } from './gateway/presence-push.js'
import { conflictError } from './gateway/lifecycle.js'
import {
  gatewayHostId,
  readGatewayOwner,
  removeGatewayOwner,
  writeGatewayOwner,
} from './gateway/owner.js'
import type { RuntimeEnv } from './app-context.js'
import type { AppContext } from './app-context.js'
import type { EngineSurface } from './core/engine/index.js'
import type { JobQueue } from './services/jobs/queue.js'
import type { AddonGateway, GatewayAddonClient } from './transport/addon-ws.js'
import type { SelectionStoreView } from './http/host/index.js'
import type { HttpRouteDeps } from './http/routes/deps.js'
import type { HttpState } from './http/state.js'
import type { GatewayOwner } from './gateway/owner.js'
import type { ProcessSupervisor } from './capabilities/process-supervisor.js'
import type { VisionService } from './vision/service.js'
import type { TripoRuntime } from './tripo/wire.js'
import { createGatewayMetrics } from './core/observability/metrics.js'
import type { GatewayMetrics } from './core/observability/metrics.js'
import { createHealthService } from './core/observability/health.js'
import type { HealthService } from './core/observability/health.js'
import { createHealthMonitor } from './core/observability/monitor.js'
import type { HealthMonitor } from './core/observability/monitor.js'
import { createDefaultCollectors } from './core/observability/collectors.js'
import { BpyEvidenceCache } from './core/observability/bpy-evidence.js'
import { bindAppQueueMetrics } from './core/observability/metrics-wiring.js'

export interface CreateAppDeps {
  runtimeEnv: RuntimeEnv
  engine: EngineSurface
  jobQueue: JobQueue
  addonGateway: AddonGateway
  addonClient: GatewayAddonClient
  selectionStore?: SelectionStoreView
  sessions?: SessionRegistry
  /** One supervisor per App; owns child processes and the per-instance pid table. */
  supervisor?: ProcessSupervisor
  /** Resolves after orphan reaping; start waits before listen. */
  supervisorReady?: Promise<unknown>
  /** One vision owner per App; disposed exactly once by stop(). */
  vision?: VisionService
  port: number
  host: string
  homeLayout: AppContext['homeLayout']
  clock?: () => number
  /** Legacy text-line logger callback; kept for existing callers. */
  logger?: (line: string) => void
  /** Structured Gateway event logger; when provided the legacy callback is not dual-written. */
  events?: EventLogger
  observations?: ObservationRegistry
  onHttpFinalize?: (obs: FinalHttpObservation) => void
  now?: () => number
  /** Close/finalize optional observability after stop has finished flushing requests. */
  closeObservability?: () => Promise<void> | void
  /** Optional Gateway-owned Tripo runtime; started after listen/owner and disposed before other services. */
  tripo?: TripoRuntime
  /** Per-App private metrics registry; defaults to a fresh in-memory registry. */
  metrics?: GatewayMetrics
  health?: HealthService
  healthMonitor?: HealthMonitor
  bpyEvidence?: BpyEvidenceCache
}

export interface App {
  delegation: DelegationChannel
  start(): Promise<{ ok: boolean; port: number; error?: Record<string, unknown> }>
  stop(): Promise<void>
  close(): Promise<void>
  context: AppContext
  server: Server
  routes: readonly string[]
  owner: GatewayOwner | null
  homeLayout: AppContext['homeLayout']
  port: number
  host: string
  engine: EngineSurface
  sessionRegistry: SessionRegistry
  jobQueue: JobQueue
  supervisor?: ProcessSupervisor
  /** Resolves after orphan reaping; start waits before listen. */
  supervisorReady?: Promise<unknown>
  vision?: VisionService
  tripo?: TripoRuntime
  addonGateway: AddonGateway
  addonClient: GatewayAddonClient
  observations: ObservationRegistry
  metrics?: GatewayMetrics
  health?: HealthService
  healthMonitor?: HealthMonitor
  bpyEvidence?: BpyEvidenceCache
}

function routeDeps(
  deps: CreateAppDeps,
  state: HttpState,
  leases: LeaseStore,
  sessions: SessionRegistry,
  selectionStore: SelectionStoreView,
  portRef: { value: number },
  ownerRef: { current: GatewayOwner | null },
): HttpRouteDeps {
  const { runtimeEnv, engine, jobQueue, host } = deps
  return {
    sessionRegistry: sessions,
    jobQueue,
    gatewayOwner: () => ownerRef.current,
    engine,
    selectionStore,
    get PORT() {
      return portRef.value
    },
    HOST: host,
    stats: state.stats,
    json,
    streamJson,
    readBody,
    pushRtt: state.pushRtt,
    rttView: state.rttView,
    reqCounts: state.reqCounts,
    bump: state.bump,
    leaseRelease: (holder) => leases.release(holder),
    leaseView: () => leases.view(),
    releaseStaleLease: (why) => leases.releaseStale(why),
    leaseAcquire: (holder, ttl, force, scope) => leases.acquire(holder, ttl, force, scope),
    isReadOnly: (path, op) => isReadOnlyRouteOp(String(path).replace(/^\//, ''), String(op)),
    trimJob,
    clampIntParam,
    describeConfig: (over) => describeConfig(runtimeEnv.config, over),
    engineProvenance,
    hostErrText,
    ...(deps.metrics ? { metrics: deps.metrics } : {}),
    ...(deps.clock ? { clock: deps.clock } : {}),
    ...(deps.health ? { health: deps.health } : {}),
    ...(deps.bpyEvidence ? { bpyEvidence: deps.bpyEvidence } : {}),
    ...(deps.events ? { events: deps.events } : {}),
    ...(deps.addonGateway ? { addonGateway: deps.addonGateway } : {}),
  }
}

type AppStartResult = { ok: boolean; port: number; error?: Record<string, unknown> }

function listenFailureResult(context: AppContext, error: NodeJS.ErrnoException): AppStartResult {
  return {
    ok: false,
    port: context.port,
    error:
      error && error.code === 'EADDRINUSE'
        ? conflictError(context.port, readGatewayOwner(context.port), {
            port: context.port,
            pid: null,
            process: null,
          })
        : { code: 'listen_failed', error: String(error) },
  }
}

function publishListeningOwner(
  app: App,
  context: AppContext,
  ownerRef: { current: GatewayOwner | null },
): void {
  const owner = {
    gatewayId: context.addonGateway.gatewayId,
    hostId: gatewayHostId(),
    pid: process.pid,
    endpoint: 'ws://' + context.host + ':' + String(context.port) + '/addon',
    startedAt: Date.now(),
    port: context.port,
  }
  app.owner = owner
  ownerRef.current = owner
  // A port-switch target starts under a boot guard; the host publishes the
  // shared endpoint only after it commits the profile config (port-switch step 6).
  if (!process.env.DSH_BLENDER_SWITCH_GUARD_ID) writeGatewayOwner(owner)
}

function listenAppServer(
  app: App,
  context: AppContext,
  server: Server,
  portRef: { value: number },
  ownerRef: { current: GatewayOwner | null },
  markStarted: () => void,
): Promise<AppStartResult> {
  return new Promise<AppStartResult>((resolve) => {
    server.once('error', (e: NodeJS.ErrnoException) => {
      resolve(listenFailureResult(context, e))
    })
    server.listen(context.port, context.host, () => {
      const address = server.address()
      if (address && typeof address === 'object' && address.port) {
        context.port = address.port
        portRef.value = address.port
      }
      app.port = context.port
      // port priority: the actual listening port is the effective runtime port.
      context.config.gatewayPort = context.port
      context.config.httpPort = context.port
      publishListeningOwner(app, context, ownerRef)
      markStarted()
      resolve({ ok: true, port: context.port })
    })
  })
}

function resetAppPresence(context: AppContext): void {
  context.presence = null
  context.sessions.bindPresence(null)
}

function closeBestEffort(close: () => void): void {
  try {
    close()
  } catch {
    /* rollback/shutdown best effort */
  }
}

function rollbackListenFailure(
  context: AppContext,
  addonGateway: AddonGateway,
  server: Server,
): void {
  resetAppPresence(context)
  closeBestEffort(() => addonGateway.close())
  closeBestEffort(() => server.close())
}

function removeOwnedGatewayRecord(
  context: AppContext,
  ownerRef: { current: GatewayOwner | null },
): void {
  const owned = ownerRef.current
  if (!owned) return
  const current = readGatewayOwner(context.port)
  if (!current || current.gatewayId === owned.gatewayId) {
    removeGatewayOwner(context.port)
  }
}

async function rollbackTripoStart(
  app: App,
  context: AppContext,
  addonGateway: AddonGateway,
  server: Server,
  ownerRef: { current: GatewayOwner | null },
  tripo: TripoRuntime,
): Promise<void> {
  resetAppPresence(context)
  try {
    await tripo.dispose()
  } catch {
    /* rollback best effort */
  }
  closeBestEffort(() => addonGateway.close())
  closeBestEffort(() => {
    server.close()
    server.closeAllConnections()
  })
  removeOwnedGatewayRecord(context, ownerRef)
  app.owner = null
  ownerRef.current = null
}

function tripoStartFailure(error: unknown, port: number): AppStartResult {
  const message = error instanceof Error ? error.message : String(error)
  return {
    ok: false,
    port,
    error: {
      stage: 'startup',
      code: 'tripo_start_failed',
      message: message.slice(0, 200),
    },
  }
}

async function startApp(
  app: App,
  context: AppContext,
  addonGateway: AddonGateway,
  server: Server,
  portRef: { value: number },
  ownerRef: { current: GatewayOwner | null },
  tripo: TripoRuntime | undefined,
  markStarted: () => void,
): Promise<AppStartResult> {
  if (server.listening) return { ok: true, port: context.port }
  await app.supervisorReady
  addonGateway.attach(server)
  const presence = createPresencePublisher(context.addonClient)
  context.presence = presence
  context.sessions.bindPresence(presence)
  const result = await listenAppServer(app, context, server, portRef, ownerRef, markStarted)
  if (!result.ok) {
    rollbackListenFailure(context, addonGateway, server)
    return result
  }
  if (tripo) {
    try {
      await tripo.start()
    } catch (error) {
      // Start failure after listen/owner must roll everything back and cancel
      // any partial background work started by the module.
      await rollbackTripoStart(app, context, addonGateway, server, ownerRef, tripo)
      return tripoStartFailure(error, context.port)
    }
  }
  return result
}

async function stopApp(
  stopped: { value: boolean },
  port: number,
  ownerRef: { current: GatewayOwner | null },
  jobQueue: JobQueue,
  engine: EngineSurface,
  addonGateway: AddonGateway,
  server: Server,
  tripo?: TripoRuntime,
  vision?: VisionService,
  supervisor?: ProcessSupervisor,
): Promise<void> {
  if (stopped.value) return
  stopped.value = true
  const owned = ownerRef.current
  if (owned) {
    const current = readGatewayOwner(port)
    if (!current || current.gatewayId === owned.gatewayId) {
      removeGatewayOwner(port)
    }
  }
  ownerRef.current = null
  // Tripo first: stop querying/writing and abort in-flight work before other
  // App-owned services are released.
  try {
    await tripo?.dispose()
  } catch (e) {
    /* shutdown is best effort */
  }
  // Vision first: its worker must stop before the shared supervisor is disposed.
  try {
    await vision?.dispose()
  } catch (e) {
    /* shutdown is best effort */
  }
  try {
    await supervisor?.dispose()
  } catch (e) {
    /* shutdown is best effort */
  }
  try {
    await jobQueue.close()
  } catch (e) {
    /* shutdown is best effort */
  }
  for (const close of [() => engine.stop(), () => addonGateway.close()]) {
    try {
      close()
    } catch (e) {
      /* ignore */
    }
  }
  await new Promise<void>((resolve) => {
    try {
      server.close(() => resolve())
      // An idle keep-alive or upgraded connection otherwise keeps the TCP
      // handle (and this process) alive after stop() resolves.
      server.closeAllConnections()
    } catch (e) {
      resolve()
    }
  })
}

function resolveCreateAppSessions(
  deps: CreateAppDeps,
  runtimeEnv: RuntimeEnv,
  addonClient: CreateAppDeps['addonClient'],
): SessionRegistry {
  if (deps.sessions) return deps.sessions
  return new SessionRegistry(
    () =>
      (gatewayInstances(addonClient) || []).map((x) => ({
        instanceId: x.instanceId,
        kind: x.kind,
        ready: x.ready,
        project: x.project,
      })),
    { config: runtimeEnv.config },
  )
}

function resolveAppEvents(deps: CreateAppDeps): EventLogger | undefined {
  if (deps.events) return deps.events
  if (typeof deps.logger === 'function') return createLegacyLoggerAdapter(deps.logger)
  return undefined
}

function createAppHttpServer(
  deps: CreateAppDeps,
  httpState: HttpState,
  leases: LeaseStore,
  sessions: SessionRegistry,
  selectionStore: SelectionStoreView,
  portRef: { value: number },
  ownerRef: { current: GatewayOwner | null },
  observations: ObservationRegistry,
  events: EventLogger | undefined,
  metrics: GatewayMetrics,
  delegation: DelegationChannel,
): Server {
  const E = routeDeps(
    { ...deps, metrics },
    httpState,
    leases,
    sessions,
    selectionStore,
    portRef,
    ownerRef,
  )
  const table = createRouteTable(E)
  const gate = createRouteGate({ leases, sessions })
  const now = deps.now ?? deps.clock ?? (() => Date.now())
  return http.createServer(
    createRouter({
      HOST: deps.host,
      PORT: deps.port,
      table,
      state: httpState,
      gate,
      delegation,
      ...(events ? { events } : {}),
      observations,
      onFinalize: (obs: FinalHttpObservation) => {
        try {
          metrics.recordHttp(obs)
        } catch {
          /* metrics must not break requests */
        }
        try {
          deps.onHttpFinalize?.(obs)
        } catch {
          /* user hook must not break requests */
        }
      },
      now,
    }),
  )
}

function createAppContext(
  deps: CreateAppDeps,
  sessions: SessionRegistry,
  leases: LeaseStore,
  httpState: HttpState,
  selectionStore: SelectionStoreView,
): AppContext {
  return {
    ...deps.runtimeEnv,
    engine: deps.engine,
    jobQueue: deps.jobQueue,
    addonGateway: deps.addonGateway,
    addonClient: deps.addonClient,
    sessions,
    leases,
    httpState,
    selectionStore,
    presence: null,
    clock: deps.clock ?? Date.now,
    logger: deps.logger ?? ((line) => console.log(line)),
    port: deps.port,
    host: deps.host,
    homeLayout: deps.homeLayout,
    ...(deps.tripo ? { tripo: deps.tripo } : {}),
  }
}

async function finishAppStop(
  deps: CreateAppDeps,
  health: HealthService | undefined,
  healthMonitor: HealthMonitor | undefined,
  unbindMetrics: () => void,
): Promise<void> {
  try {
    await healthMonitor?.stop()
    health?.dispose()
  } catch {
    /* ignore */
  }
  try {
    unbindMetrics()
  } catch {
    /* ignore */
  }
  await deps.closeObservability?.()
}

function createAppFacade(
  deps: CreateAppDeps,
  server: Server,
  context: AppContext,
  sessions: SessionRegistry,
  portRef: { value: number },
  ownerRef: { current: GatewayOwner | null },
  observations: ObservationRegistry,
  events: EventLogger | undefined,
  metrics: GatewayMetrics,
  delegation: DelegationChannel,
  health?: HealthService,
  healthMonitor?: HealthMonitor,
  bpyEvidence?: BpyEvidenceCache,
): App {
  const stoppedRef = { value: false }
  const unbindMetrics = bindAppQueueMetrics(
    metrics,
    deps.jobQueue,
    deps.clock ?? (() => Date.now()),
  )
  let stopPromise: Promise<void> | null = null
  const app: App = {
    delegation,
    server,
    context,
    routes: CONTRACT_PATHS,
    owner: null,
    homeLayout: deps.homeLayout,
    port: context.port,
    host: context.host,
    engine: deps.engine,
    sessionRegistry: sessions,
    jobQueue: deps.jobQueue,
    supervisor: deps.supervisor,
    supervisorReady: deps.supervisorReady,
    vision: deps.vision,
    ...(deps.tripo ? { tripo: deps.tripo } : {}),
    addonGateway: deps.addonGateway,
    addonClient: deps.addonClient,
    observations,
    metrics,
    ...(health ? { health } : {}),
    ...(healthMonitor ? { healthMonitor } : {}),
    ...(bpyEvidence ? { bpyEvidence } : {}),
    start: async () => {
      metrics.enableDefaults?.()
      const r = await startApp(
        app,
        context,
        deps.addonGateway,
        server,
        portRef,
        ownerRef,
        deps.tripo,
        () => {},
      )
      healthMonitor?.start()
      return r
    },
    stop: () => {
      resetAppPresence(context)
      if (!stopPromise) {
        try {
          events?.info('gateway_stopping', {
            port: context.port,
            host: context.host,
            pid: process.pid,
          })
        } catch {
          /* logging must not block shutdown */
        }
        delegation.close()
        stopPromise = stopApp(
          stoppedRef,
          context.port,
          ownerRef,
          deps.jobQueue,
          deps.engine,
          deps.addonGateway,
          server,
          deps.tripo,
          deps.vision,
          deps.supervisor,
        ).then(
          () => finishAppStop(deps, health, healthMonitor, unbindMetrics),
          async (error: unknown) => {
            await finishAppStop(deps, health, healthMonitor, unbindMetrics)
            throw error
          },
        )
      }
      return stopPromise
    },
    close: () => app.stop(),
  }
  return app
}

export function createApp(deps: CreateAppDeps): App {
  const httpState = createHttpState()
  const leases = new LeaseStore(deps.runtimeEnv.config.leaseTtlMs, httpState.stats)
  const selectionStore = deps.selectionStore ?? createSelectionStore()
  const sessions = resolveCreateAppSessions(deps, deps.runtimeEnv, deps.addonClient)
  const portRef = { value: deps.port }
  const ownerRef: { current: GatewayOwner | null } = { current: null }
  const metrics = deps.metrics ?? createGatewayMetrics({ collectDefaults: false })
  const observations =
    deps.observations ??
    createObservationRegistry({
      onChange: (entries) => {
        const streaming = entries.filter((entry) => entry.streaming).length
        metrics.setHttpInflight(entries.length - streaming, streaming)
      },
    })
  const events = resolveAppEvents(deps)
  const bpyEvidence = deps.bpyEvidence ?? new BpyEvidenceCache({ clock: deps.clock })
  const health =
    deps.health ??
    createHealthService({
      collectors: createDefaultCollectors({
        addonGateway: deps.addonGateway,
        bpyEvidence,
        engine: deps.engine,
        jobQueue: deps.jobQueue,
        observations,
        logger: events,
        metrics,
        clock: deps.clock,
      }),
      clock: deps.clock,
      logger: events,
      metrics,
      bpyEvidence,
    })
  const healthMonitor =
    deps.healthMonitor ??
    createHealthMonitor({
      health,
      logger: events,
      metrics,
      clock: deps.clock,
      intervalMs: health.policy.monitorIntervalMs,
    })
  const withMetrics = { ...deps, metrics, health, healthMonitor, bpyEvidence }
  const delegation = new DelegationChannel()
  const server = createAppHttpServer(
    withMetrics,
    httpState,
    leases,
    sessions,
    selectionStore,
    portRef,
    ownerRef,
    observations,
    events,
    metrics,
    delegation,
  )
  const context = createAppContext(withMetrics, sessions, leases, httpState, selectionStore)
  return createAppFacade(
    withMetrics,
    server,
    context,
    sessions,
    portRef,
    ownerRef,
    observations,
    events,
    metrics,
    delegation,
    health,
    healthMonitor,
    bpyEvidence,
  )
}
