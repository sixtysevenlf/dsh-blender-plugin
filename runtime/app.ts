// Pure composition root: createApp builds the HTTP server, per-App state and
// the route table. It never listens, attaches, writes files or starts timers;
// start() performs those steps in order and rolls back on failure.
import http from 'node:http'
import type { Server } from 'node:http'
import { createRouter } from './http/router.js'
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
  logger?: (line: string) => void
  /** Optional Gateway-owned Tripo runtime; started after listen/owner and disposed before other services. */
  tripo?: TripoRuntime
}

export interface App {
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
): Promise<{ ok: boolean; port: number; error?: Record<string, unknown> }> {
  if (server.listening) return { ok: true, port: context.port }
  await app.supervisorReady
  addonGateway.attach(server)
  const presence = createPresencePublisher(context.addonClient)
  context.presence = presence
  context.sessions.bindPresence(presence)
  const result = await new Promise<{ ok: boolean; port: number; error?: Record<string, unknown> }>(
    (resolve) => {
      server.once('error', (e: NodeJS.ErrnoException) => {
        resolve({
          ok: false,
          port: context.port,
          error:
            e && e.code === 'EADDRINUSE'
              ? conflictError(context.port, readGatewayOwner(context.port), {
                  port: context.port,
                  pid: null,
                  process: null,
                })
              : { code: 'listen_failed', error: String(e) },
        })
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
        markStarted()
        resolve({ ok: true, port: context.port })
      })
    },
  )
  if (!result.ok) {
    context.presence = null
    context.sessions.bindPresence(null)
    try {
      addonGateway.close()
    } catch (e) {
      /* rollback */
    }
    try {
      server.close()
    } catch (e) {
      /* rollback */
    }
    return result
  }

  if (tripo) {
    try {
      await tripo.start()
    } catch (error) {
      // Start failure after listen/owner must roll everything back and cancel
      // any partial background work started by the module.
      context.presence = null
      context.sessions.bindPresence(null)
      try {
        await tripo.dispose()
      } catch {
        /* rollback best effort */
      }
      try {
        addonGateway.close()
      } catch {
        /* rollback best effort */
      }
      try {
        server.close()
        server.closeAllConnections()
      } catch {
        /* rollback best effort */
      }
      const owned = ownerRef.current
      if (owned) {
        const current = readGatewayOwner(context.port)
        if (!current || current.gatewayId === owned.gatewayId) {
          removeGatewayOwner(context.port)
        }
      }
      app.owner = null
      ownerRef.current = null
      const message = error instanceof Error ? error.message : String(error)
      return {
        ok: false,
        port: context.port,
        error: {
          stage: 'startup',
          code: 'tripo_start_failed',
          message: message.slice(0, 200),
        },
      }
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

export function createApp(deps: CreateAppDeps): App {
  const { runtimeEnv, engine, jobQueue, addonGateway, addonClient, port, host } = deps
  const httpState = createHttpState()
  const leases = new LeaseStore(runtimeEnv.config.leaseTtlMs, httpState.stats)
  const selectionStore = deps.selectionStore ?? createSelectionStore()
  const sessions =
    deps.sessions ??
    new SessionRegistry(
      () =>
        (gatewayInstances(addonClient) || []).map((x) => ({
          instanceId: x.instanceId,
          kind: x.kind,
          ready: x.ready,
          project: x.project,
        })),
      { config: runtimeEnv.config },
    )
  const portRef = { value: port }
  const ownerRef: { current: GatewayOwner | null } = { current: null }
  const E = routeDeps(deps, httpState, leases, sessions, selectionStore, portRef, ownerRef)
  const table = createRouteTable(E)
  const gate = createRouteGate({ leases, sessions })
  const server = http.createServer(
    createRouter({ HOST: host, PORT: port, table, state: httpState, gate }),
  )
  const context: AppContext = {
    ...runtimeEnv,
    engine,
    jobQueue,
    addonGateway,
    addonClient,
    sessions,
    leases,
    httpState,
    selectionStore,
    presence: null,
    clock: deps.clock ?? Date.now,
    logger: deps.logger ?? ((line) => console.log(line)),
    port,
    host,
    homeLayout: deps.homeLayout,
    ...(deps.tripo ? { tripo: deps.tripo } : {}),
  }
  const stoppedRef = { value: false }
  let stopPromise: Promise<void> | null = null
  const app: App = {
    server,
    context,
    routes: CONTRACT_PATHS,
    owner: null,
    homeLayout: deps.homeLayout,
    port: context.port,
    host: context.host,
    engine,
    sessionRegistry: sessions,
    jobQueue,
    supervisor: deps.supervisor,
    supervisorReady: deps.supervisorReady,
    vision: deps.vision,
    ...(deps.tripo ? { tripo: deps.tripo } : {}),
    addonGateway,
    addonClient,
    start: () =>
      startApp(
        app,
        context,
        addonGateway,
        server,
        portRef,
        ownerRef,
        deps.tripo,
        () => {},
      ),
    stop: () => {
      context.presence = null
      sessions.bindPresence(null)
      if (!stopPromise) {
        stopPromise = stopApp(
          stoppedRef,
          context.port,
          ownerRef,
          jobQueue,
          engine,
          addonGateway,
          server,
          deps.tripo,
          deps.vision,
          deps.supervisor,
        )
      }
      return stopPromise
    },
    close: () => app.stop(),
  }
  return app
}
