/** 插件生命周期装配：自动拉起、卸载时停止并等待 Gateway 子进程（watchdog 由 supervisor 拥有）。 */
import { isPaused } from './host/backend/index.js'
import { noteGatewayRestartFailure, noteGatewayRestartSuccess } from './host/backend/restart.js'
import type { GatewayBinding } from './host/gateway-binding.js'
import type { HostContext } from './host/context.js'

export function registerLifecycle(
  ctx: HostContext,
  binding: GatewayBinding,
  autoStart: boolean,
): void {
  // The binding is the single construction point: one supervisor + client per
  // port, shared by the six tools and the lifecycle so they cannot disagree.
  const supervisor = binding.supervisor

  void (async () => {
    if (!autoStart || isPaused()) return
    const result = await binding.ensureReady()
    if (!result.ok) noteGatewayRestartFailure()
    else noteGatewayRestartSuccess()
  })()

  // Cordis 逆序释放 effects：先释放工具，最后停 Gateway 并等待子进程退出。
  ctx.effect(() => () => supervisor.stop(), 'dsh-blender-plugin: backend')
}
