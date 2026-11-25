// Pure composition root: createApp builds the HTTP server, per-App state and
// the route table. It never listens, attaches, writes files or starts timers;
// start() performs those steps in order and rolls back on failure.
import http from 'node:http'
import type { Server } from 'node:http'
import { createSpecRouter } from './http/spec-router.js'
import { createRouteTable } from './http/route-handlers.js'
import { createRouteGate } from './http/middleware.js'
import { CONTRACT_PATHS } from './http/routes.generated.js'
import { isReadOnlyRouteOp } from '#shared/protocol/op-policy.generated.js'
import { createHttpState } from './http/state.js'
import { LeaseStore } from './http/lease-store.js'
import { SessionRegistry } from './core/sessions/registry.js'
import { createSelectionStore } from './selectionstore.js'
import { gatewayInstances } from './transport/addon-handshake.js'
import { json, streamJson, readBody, hostJson, hostErrText } from './http/response.js'
import { trimJob, clampIntParam } from './http/jobs.js'
import { describeConfig } from './config/load.js'
import { engineProvenance } from './engine.js'
import { installPresencePublisher } from './gateway/presence-push.js'
import type { RuntimeEnv } from './app-context.js'
import type { AppContext } from './app-context.js'
import type { EngineSurface } from './core/engine/index.js'
import type { JobQueue } from './core/queue/manager.js'
import type { AddonGateway, GatewayAddonClient } from './transport/addon-ws.js'
import type { SelectionStoreView } from './http/host/index.js'
import type { HttpRouteDeps } from './http/routes/deps.js'
import type { HttpState } from './http/state.js'
import type { GatewayOwner } from './gateway/owner.js'

export interface CreateAppDeps {
  runtimeEnv: RuntimeEnv
  engine: EngineSurface
  jobQueue: JobQueue
  addonGateway: AddonGateway
  addonClient: GatewayAddonClient
  selectionStore?: SelectionStoreView
  port: number
  host: string
  homeLayout: AppContext['homeLayout']
  clock?: () => number
  logger?: (line: string) => void
}

export interface App {
  start(): Promise<{ ok: boolean; port: number; error?: Record<string, unknown> }>
  stop(): void
  close(): void
  context: AppContext
  server: Server
  routes: readonly string[]
  owner: GatewayOwner | null
  homeLayout: AppContext['homeLayout']
  port: number
  host: string
}

function routeDeps(
  deps: CreateAppDeps,
  state: HttpState,
  leases: LeaseStore,
  sessions: SessionRegistry,
  selectionStore: SelectionStoreView,
): HttpRouteDeps {
  const { runtimeEnv, engine, jobQueue, port, host } = deps
  return {
    sessionRegistry: sessions,
    jobQueue,
    gatewayOwner: () => null,
    engine,
    selectionStore,
    PORT: port,
    HOST: host,
    stats: state.stats,
    json,
    streamJson,
    readBody,
    pushRtt: state.pushRtt,
    rttView: state.rttView,
    reqCounts: state.reqCounts,
    bump: state.bump,
    LEASE: leases.rec,
    leaseView: () => leases.view(),
    releaseStaleLease: (why) => leases.releaseStale(why),
    leaseAcquire: (holder, ttl, force, scope) => leases.acquire(holder, ttl, force, scope),
    isReadOnly: (path, op) => isReadOnlyRouteOp(String(path).replace(/^\//, ''), String(op)),
    trimJob,
    clampIntParam,
    describeConfig: (over) => describeConfig(runtimeEnv.config, over),
    engineProvenance,
    hostJson,
    hostErrText,
  }
}

async function startApp(
  app: App,
  context: AppContext,
  addonGateway: AddonGateway,
  server: Server,
  markStarted: () => void,
): Promise<{ ok: boolean; port: number; error?: Record<string, unknown> }> {
  addonGateway.attach(server)
  installPresencePublisher(context.addonClient)
  const result = await new Promise<{ ok: boolean; port: number; error?: Record<string, unknown> }>(
    (resolve) => {
      server.once('error', (e) =>
        resolve({
          ok: false,
          port: context.port,
          error: { code: 'listen_failed', error: String(e) },
        }),
      )
      server.listen(context.port, context.host, () => {
        const address = server.address()
        if (address && typeof address === 'object' && address.port) context.port = address.port
        app.port = context.port
        markStarted()
        resolve({ ok: true, port: context.port })
      })
    },
  )
  if (!result.ok) {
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
  }
  return result
}

function stopApp(
  stopped: { value: boolean },
  jobQueue: JobQueue,
  engine: EngineSurface,
  addonGateway: AddonGateway,
  server: Server,
): void {
  if (stopped.value) return
  stopped.value = true
  for (const close of [
    () => jobQueue.close(),
    () => engine.stop(),
    () => addonGateway.close(),
    () => server.close(),
  ]) {
    try {
      close()
    } catch (e) {
      /* ignore */
    }
  }
}

export function createApp(deps: CreateAppDeps): App {
  const { runtimeEnv, engine, jobQueue, addonGateway, addonClient, port, host } = deps
  const httpState = createHttpState()
  const leases = new LeaseStore(runtimeEnv.config.leaseTtlMs, httpState.stats)
  const selectionStore = deps.selectionStore ?? createSelectionStore()
  const sessions = new SessionRegistry(
    () =>
      (gatewayInstances(addonClient) || []).map((x) => ({
        instanceId: x.instanceId,
        kind: x.kind,
        ready: x.ready,
        project: x.project,
      })),
    { config: runtimeEnv.config },
  )
  const E = routeDeps(deps, httpState, leases, sessions, selectionStore)
  const table = createRouteTable(E)
  const gate = createRouteGate({ leases, sessions })
  const server = http.createServer(
    createSpecRouter({ HOST: host, PORT: port, table, state: httpState, gate }),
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
    clock: deps.clock ?? Date.now,
    logger: deps.logger ?? ((line) => console.log(line)),
    port,
    host,
    homeLayout: deps.homeLayout,
  }
  const stoppedRef = { value: false }
  const app: App = {
    server,
    context,
    routes: CONTRACT_PATHS,
    owner: null,
    homeLayout: deps.homeLayout,
    port: context.port,
    host: context.host,
    start: () => startApp(app, context, addonGateway, server, () => {}),
    stop: () => stopApp(stoppedRef, jobQueue, engine, addonGateway, server),
    close: () => app.stop(),
  }
  return app
}
