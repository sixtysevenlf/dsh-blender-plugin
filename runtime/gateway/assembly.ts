// Gateway HTTP app assembly: one loopback server, the existing 29 routes, and
// the /addon WebSocket upgrade. No addon listener, no second port.
import http from 'node:http'
import type { Server } from 'node:http'
import { createEngine, engineProvenance } from '../engine.js'
import { ensureHomeLayout } from '../home.js'
import type { HomeLayoutResult } from '../home.js'
import { createSelectionStore } from '../selectionstore.js'
import { describeConfig } from '../config/load.js'
import { createRuntimeEnv } from '../app-context.js'
import { engineDefault } from '../settings-values.js'
import type { Config } from '../config/types.js'
import type { RuntimeEnv } from '../app-context.js'
import { resolveHttpConfig } from '../http/config.js'
import { json, streamJson, readBody, hostJson, hostErrText } from '../http/response.js'
import { trimJob, clampIntParam } from '../http/jobs.js'
import { SessionRegistry } from '../core/sessions/registry.js'
import { JobQueue } from '../core/queue/manager.js'
import { SpawnJobExecutor } from '../core/queue/spawn-executor.js'
import { createRenderCache } from '../core/queue/render-cache.js'
import type { RenderCache } from '../core/queue/render-cache.js'
import type { JobExecutor } from '../core/queue/types.js'
import { setSessionRegistry } from '../http/legacy-auth.js'
import { isReadOnly } from '../http/lease.js'
import { installPresencePublisher } from './presence-push.js'
import { gatewayInstances } from '../transport/addon-handshake.js'
import { createSpecRouter } from '../http/spec-router.js'
import { createRouteTable } from '../http/route-handlers.js'
import { createRouteGate } from '../http/middleware.js'
import { CONTRACT_PATHS } from '../http/routes.generated.js'
import { LeaseStore } from '../http/lease-store.js'
import { createHttpState } from '../http/state.js'
import { AddonGateway, GatewayAddonClient } from '../transport/addon-ws.js'
import type { EngineSurface } from '../core/engine/index.js'
import type { AddonClient } from '../transport/probes.js'
import type { HttpRouteDeps } from '../http/routes/deps.js'
import type { AddonGatewayOptions } from '../transport/addon-ws.js'
import type { GatewayOwner } from './owner.js'

export interface GatewayAppOptions extends AddonGatewayOptions {
  port?: number
  host?: string
  runtime?: RuntimeEnv
}

export interface GatewayApp {
  server: Server
  engine: EngineSurface
  sessionRegistry: SessionRegistry
  jobQueue: JobQueue
  addonGateway: AddonGateway
  addonClient: GatewayAddonClient
  port: number
  host: string
  routes: readonly string[]
  owner: GatewayOwner | null
  /** Result of the idempotent home layout probe done at Gateway startup. */
  homeLayout: HomeLayoutResult
  close: () => void
}

/** Forward addon events to the session registry and any external listener. */
function addonEventSink(
  opts: GatewayAppOptions,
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

/**
 * Production wiring for the shared GPU ledger: every virtual-gui session reserves
 * one GPU slot, so render admission waits instead of oversubscribing the device.
 * Exported so a test can assert the wiring without spawning Blender.
 */
export function createGatewayJobQueue(
  sessions: Pick<SessionRegistry, 'virtualGuiCount'>,
  executor: JobExecutor = new SpawnJobExecutor(),
  renderCache?: RenderCache | null,
  config?: Config,
): JobQueue {
  // Cache limits are read once here (cache.render.*), so a settings change only
  // takes effect at the next Gateway start, never mid-flight.
  const cache =
    renderCache === undefined ? (createRenderCache({ config })?.cache ?? null) : renderCache
  return new JobQueue({
    executor,
    reservedGpu: () => sessions.virtualGuiCount(),
    renderCache: cache,
  })
}

/** Build the Gateway app without listening; tests and the process entry share it. */
export function buildGateway(opts: GatewayAppOptions = {}): GatewayApp {
  const runtime = opts.runtime ?? createRuntimeEnv()
  const httpCfg = resolveHttpConfig({
    argv: process.argv.slice(2),
    env: process.env,
    httpPort: runtime.config.httpPort,
  })
  const port = opts.port ?? httpCfg.PORT
  const host = opts.host ?? httpCfg.HOST
  const httpState = createHttpState()
  const leases = new LeaseStore(runtime.config.leaseTtlMs, httpState.stats)
  // Create the persistent layout before any writer exists. A read-only home is
  // reported (doctor reads config.home.layout) and write-heavy subsystems are
  // skipped, but the read-only HTTP surface stays available.
  const homeLayout = ensureHomeLayout()
  const registryRef: { current: SessionRegistry | null } = { current: null }
  const addonGateway = new AddonGateway({
    ...opts,
    runtime,
    onEvent: addonEventSink(opts, registryRef),
  })
  const addonClient = new GatewayAddonClient(addonGateway)
  installPresencePublisher(addonClient)
  const engine = createEngine({ addonClient: addonClient as unknown as AddonClient, runtime })
  const selectionStore = createSelectionStore()
  const sessionRegistry = new SessionRegistry(
    () =>
      (gatewayInstances(addonClient) || []).map((x) => ({
        instanceId: x.instanceId,
        kind: x.kind,
        ready: x.ready,
        project: x.project,
      })),
    { config: runtime.config },
  )
  registryRef.current = sessionRegistry
  setSessionRegistry(sessionRegistry)
  // Render cache is the write-heavy subsystem: without a writable home it is
  // disabled (queue rows still serve renders, just uncached).
  const jobQueue = createGatewayJobQueue(
    sessionRegistry,
    new SpawnJobExecutor({
      blenderExe: runtime.config.blenderExe || undefined,
      mapPath: runtime.paths.toBlenderPath,
      pyPreloadExpr: engine.pyPreloadExpr as (addrs: readonly unknown[]) => string,
      engineDefault: engineDefault(runtime.config),
    }),
    homeLayout.ok ? undefined : null,
    runtime.config,
  )
  const E: HttpRouteDeps = {
    sessionRegistry,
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
    isReadOnly,
    trimJob,
    clampIntParam,
    describeConfig: (over) => describeConfig(runtime.config, over),
    engineProvenance,
    hostJson,
    hostErrText,
  }
  const table = createRouteTable(E)
  const gate = createRouteGate({ leases, sessions: sessionRegistry })
  const server = http.createServer(
    createSpecRouter({ HOST: host, PORT: port, table, state: httpState, gate }),
  )
  addonGateway.attach(server)
  const app: GatewayApp = {
    server,
    engine,
    sessionRegistry,
    jobQueue,
    addonGateway,
    addonClient,
    port,
    host,
    routes: CONTRACT_PATHS,
    owner: null,
    homeLayout,
    close: () => {
      // Queue first: running Blender children must be killed before the process
      // exits, and rows must be persisted as gateway_shutdown (never orphaned).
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
      addonGateway.close()
      try {
        server.close()
      } catch (e) {
        /* ignore */
      }
    },
  }
  return app
}
