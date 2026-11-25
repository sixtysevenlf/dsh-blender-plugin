// Pure composition root: createApp builds the HTTP server, per-App state and
// the route table. It never listens, attaches, writes files or starts timers;
// start() performs those steps in order and rolls back on failure.
import http from 'node:http'
import type { Server } from 'node:http'
import { createRouter } from './http/router.js'
import { createRoutes, CONTRACT_ROUTES } from './http/routes/index.js'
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
import type { AddonClient } from './transport/probes.js'
import type { AddonGateway, GatewayAddonClient } from './transport/addon-ws.js'
import type { SelectionStoreView } from './http/host/index.js'
import type { HttpRouteDeps } from './http/routes/deps.js'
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
  const E: HttpRouteDeps = {
    sessionRegistry: sessions,
    jobQueue,
    gatewayOwner: () => app.owner,
    engine,
    selectionStore,
    PORT: port,
    HOST: host,
    stats: httpState.stats,
    json,
    streamJson,
    readBody,
    pushRtt: httpState.pushRtt,
    rttView: httpState.rttView,
    reqCounts: httpState.reqCounts,
    bump: httpState.bump,
    LEASE: leases.rec,
    leaseView: () => leases.view(),
    releaseStaleLease: (why) => leases.releaseStale(why),
    leaseAcquire: (holder, ttl, force, scope) => leases.acquire(holder, ttl, force, scope),
    leaseGate: () => null,
    isReadOnly: (path, op) =>
      // The router-level gate lands in the next task; keep the legacy route
      // classification so handler behaviour is unchanged here.
      Boolean(path && op),
    trimJob,
    clampIntParam,
    describeConfig: (over) => describeConfig(runtimeEnv.config, over),
    engineProvenance,
    hostJson,
    hostErrText,
  }
  const routes = createRoutes(E)
  const server = http.createServer(
    createRouter({ HOST: host, PORT: port, bump: httpState.bump, routes }),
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
  let started = false
  let stopped = false
  const app: App = {
    server,
    context,
    routes: CONTRACT_ROUTES,
    owner: null,
    homeLayout: deps.homeLayout,
    port: context.port,
    host: context.host,
    start: async () => {
      if (started) return { ok: true, port: app.port }
      addonGateway.attach(server)
      installPresencePublisher(addonClient)
      const result = await new Promise<{
        ok: boolean
        port: number
        error?: Record<string, unknown>
      }>((resolve) => {
        server.once('error', (e) =>
          resolve({
            ok: false,
            port: context.port,
            error: { code: 'listen_failed', error: String(e) },
          }),
        )
        server.listen(context.port, host, () => {
          const address = server.address()
          if (address && typeof address === 'object' && address.port) context.port = address.port
          app.port = context.port
          started = true
          resolve({ ok: true, port: context.port })
        })
      })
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
    },
    stop: () => {
      if (stopped) return
      stopped = true
      try {
        jobQueue.close()
      } catch (e) {
        /* ignore */
      }
      try {
        engine.stop()
      } catch (e) {
        /* ignore */
      }
      try {
        addonGateway.close()
      } catch (e) {
        /* ignore */
      }
      try {
        server.close()
      } catch (e) {
        /* ignore */
      }
    },
    close: () => app.stop(),
  }
  return app
}
