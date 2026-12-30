/** 插件生命周期装配：自动拉起、共享端点登记、卸载时停止并等待 Gateway 子进程（watchdog 由 supervisor 拥有）。 */
import { isPaused } from './host/backend/index.js'
import { noteGatewayRestartFailure, noteGatewayRestartSuccess } from './host/backend/restart.js'
import {
  ENDPOINT_HEARTBEAT_MS,
  heartbeatHostEndpoint,
  readEndpointByHostId,
  removeHostEndpoint,
  writeHostEndpoint,
} from './host/endpoint-registry.js'
import type { GatewayBinding } from './host/gateway-binding.js'
import { bindingControlFor } from './host/gateway-binding.js'
import type { HostContext } from './host/context.js'
import type { EventLogger } from '#shared/observability/types.js'

export interface LifecycleEndpoint {
  hostId: string
  profileLabel: string
  sharedHome: string
}

export function registerLifecycle(
  ctx: HostContext,
  binding: GatewayBinding,
  autoStart: boolean,
  endpoint?: LifecycleEndpoint,
  onDispose?: () => void,
  logger?: EventLogger,
): void {
  // Consumers never hold a stale supervisor: switching replaces the holder
  // target, so endpoint publishing and disposal always read the current target.
  let disposed = false
  let registeredHostId: string | null = null
  let stopHeartbeat: (() => void) | null = null

  const cleanupEndpoint = (): void => {
    if (stopHeartbeat) {
      stopHeartbeat()
      stopHeartbeat = null
    }
    if (endpoint && registeredHostId) {
      try {
        removeHostEndpoint(registeredHostId, { sharedHome: endpoint.sharedHome })
      } catch {
        /* discovery registry cleanup is best effort */
      }
      registeredHostId = null
    }
  }

  const publishEndpoint = (): void => {
    if (!endpoint || disposed) return
    if (bindingControlFor(binding)?.switching()) return
    try {
      const port = binding.endpoint().port
      const now = Date.now()
      const existing = readEndpointByHostId(endpoint.hostId, {
        sharedHome: endpoint.sharedHome,
        now: () => now,
      })
      const samePort = existing && existing.port === port
      writeHostEndpoint(
        {
          hostId: endpoint.hostId,
          profile: { label: endpoint.profileLabel },
          pid: samePort ? existing.pid : process.pid,
          port,
          address: '127.0.0.1',
          startedAt: samePort ? existing.startedAt : now,
          heartbeatAt: now,
          ...(samePort && existing.gatewayId ? { gatewayId: existing.gatewayId } : {}),
        },
        { sharedHome: endpoint.sharedHome, now: () => now },
      )
      registeredHostId = endpoint.hostId
      const timer = setInterval(() => {
        try {
          if (bindingControlFor(binding)?.switching()) return
          heartbeatHostEndpoint(endpoint.hostId, {
            sharedHome: endpoint.sharedHome,
            now: () => Date.now(),
          })
        } catch {
          /* the next tick retries; stale entries expire after the TTL */
        }
      }, ENDPOINT_HEARTBEAT_MS)
      timer.unref?.()
      stopHeartbeat = () => clearInterval(timer)
    } catch {
      /* the discovery registry is a hint; never block Gateway startup on it */
    }
  }

  void (async () => {
    if (!autoStart || isPaused()) return
    const result = await binding.ensureReady()
    if (!result.ok) {
      noteGatewayRestartFailure()
      return
    }
    noteGatewayRestartSuccess()
    publishEndpoint()
  })()

  // Cordis 逆序释放 effects：先释放工具，最后停当前 binding 的 Gateway 并等待子进程退出。
  ctx.effect(
    () => () => {
      try {
        onDispose?.()
      } catch {
        /* runtime RPC cleanup must not block plugin shutdown */
      }
      disposed = true
      cleanupEndpoint()
      try {
        logger?.info('host_stopping', { port: binding.endpoint().port })
      } catch {
        /* logging failure must not block disposal */
      }
      return (async () => {
        try {
          await binding.supervisor.stop()
        } finally {
          try {
            await logger?.close(3000)
          } catch {
            /* logger shutdown is best effort */
          }
        }
      })()
    },
    'dsh-blender-plugin: backend',
  )
}
