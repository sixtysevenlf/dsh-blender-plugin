/** Single composition root for the two owner-only RPC channels. */
import type { EventLogger } from '#shared/observability/types.js'
import type { HostContext } from './context.js'
import type { GatewayBinding } from './gateway-binding.js'
import { logRpcRegistrationFailure } from '#shared/observability/rpc.js'
import { registerVirtualGuiPermissionRpc } from './virtual-gui-permission.js'
import { registerRuntimeRpcSurface } from './ui-diagnostics.js'

export interface WireHostRpcOptions {
  logger?: EventLogger
  now?: () => number
  loader?: () => Promise<unknown> | unknown
  runtimeDeps?: Record<string, unknown>
}

function missingLoader(): Promise<never> {
  return Promise.reject(new Error('runtime RPC loader unavailable'))
}

/** Wire /dsh-blender and /dsh-blender-runtime with shared Host diagnostics. */
export function wireHostRpcDiagnostics(
  ctx: HostContext,
  binding: GatewayBinding,
  options: WireHostRpcOptions = {},
): () => void {
  registerVirtualGuiPermissionRpc(ctx, binding, {
    logger: options.logger,
    now: options.now,
  })
  let disposeRuntime: () => void = () => {}
  try {
    const loader = typeof options.loader === 'function' ? options.loader : missingLoader
    disposeRuntime = registerRuntimeRpcSurface(ctx, binding, {
      logger: options.logger,
      now: options.now,
      loader,
      runtimeDeps: options.runtimeDeps,
    })
  } catch (error) {
    logRpcRegistrationFailure({
      logger: options.logger,
      channel: '/dsh-blender-runtime',
      stage: 'register',
      error,
    })
  }
  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    disposeRuntime()
  }
}
