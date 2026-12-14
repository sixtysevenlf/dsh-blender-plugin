/** 插件生命周期装配：自动拉起、卸载时停止并等待 Gateway 子进程（watchdog 由 supervisor 拥有）。 */
import { isPaused } from './host/backend/index.js'
import { supervisorFor } from './host/supervisor-wiring.js'
import type { HostContext } from './host/context.js'

export function registerLifecycle(ctx: HostContext, port: number, autoStart: boolean): void {
  // supervisorFor() is the single construction point: one supervisor per port, shared
  // by the six tools so they cannot disagree about whether the Gateway is running.
  const supervisor = supervisorFor(port)

  void (async () => {
    if (autoStart && !isPaused()) await supervisor.ensureReady()
  })()

  // Cordis 逆序释放 effects：先释放工具，最后停 Gateway 并等待子进程退出。
  ctx.effect(
    () => () => {
      void supervisor.stop()
    },
    'dsh-blender-plugin: backend',
  )
}
