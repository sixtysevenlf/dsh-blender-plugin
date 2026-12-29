// 3.1 Gateway process entry: the only HTTP/WebSocket server in the topology.
// The addon dials this process; host tools keep talking to the 29 HTTP routes.
import { parsePortArg } from '#shared/platform/ports.js'
import { createRuntimeEnv } from './app-context.js'
import { ensureHomeLayout, getHome } from './home.js'
import {
  createGatewayLogger,
  writeGatewayEmergencySync,
} from './core/observability/gateway-logger.js'
import { portConflict } from './gateway/lifecycle.js'

const argv = process.argv.slice(2)
const runtime = createRuntimeEnv()
function validPort(value: unknown): number | null {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isInteger(n) && n >= 1 && n <= 65535 ? n : null
}
const port =
  validPort(parsePortArg(argv)) ??
  validPort(process.env.DSH_BLENDER_GATEWAY_PORT) ??
  validPort(runtime.config.gatewayPort) ??
  runtime.config.gatewayPort
runtime.config.gatewayPort = port
runtime.config.httpPort = port
// Fail closed before loading the app: building the engine/catalog on a bound port
// burned seconds and pushed the exit past the port-conflict budget. The app
// modules stay dynamic so this check runs on a bare process.
const conflict = portConflict(port)
if (conflict) {
  console.error(JSON.stringify(conflict))
  writeGatewayEmergencySync(getHome(), {
    event: 'gateway_start_failed',
    ...conflict,
  })
  process.exit(1)
}
const homeLayout = ensureHomeLayout()
const home = homeLayout.ok ? homeLayout.home : getHome()
const logger = createGatewayLogger({ home })
await logger.whenReady(5000)
const { buildGatewayApp } = await import('./gateway/build.js')
const app = buildGatewayApp({ runtime, port, host: '127.0.0.1', homeLayout, events: logger })
if (process.send && process.connected) {
  app.delegation.connect((data) =>
    process.send?.(data, (error: Error | null) => {
      if (error) app.delegation.close()
    }),
  )
  process.on('message', (value) => app.delegation.receive(value))
  process.once('disconnect', () => app.delegation.close())
}
const started = await app.start()
if (!started.ok) {
  logger.error('gateway_start_failed', {
    port,
    host: '127.0.0.1',
    pid: process.pid,
    error: started.error,
  })
  writeGatewayEmergencySync(home, {
    event: 'gateway_start_failed',
    port,
    host: '127.0.0.1',
    error: started.error,
  })
  await logger.close(1000)
  console.error(JSON.stringify(started.error))
  process.exit(1)
}
logger.info('gateway_started', {
  port: app.port,
  host: app.host,
  pid: process.pid,
})
logger.info('gateway_listening', {
  port: app.port,
  host: app.host,
  pid: process.pid,
  routes: app.routes.length,
})
const SHUTDOWN_WAIT_MS = 2000
let shuttingDown = false
const shutdown = (): void => {
  if (shuttingDown) return
  shuttingDown = true
  const force = setTimeout(() => {
    writeGatewayEmergencySync(home, {
      event: 'gateway_shutdown_timeout',
      port: app.port,
      pid: process.pid,
    })
    console.error('[dsh-blender-gateway] shutdown timed out; forcing exit')
    process.exit(1)
  }, SHUTDOWN_WAIT_MS)
  Promise.resolve()
    .then(() => app.stop())
    .catch((error: unknown) => {
      logger.error('gateway_stopping', {
        phase: 'stop_failed',
        error: error instanceof Error ? error.message : String(error),
      })
      console.error(
        '[dsh-blender-gateway] shutdown failed: ' +
          String(error && (error as Error).message ? (error as Error).message : error),
      )
    })
    .finally(async () => {
      try {
        await logger.close(1000)
      } catch {
        /* close is best effort */
      }
      clearTimeout(force)
      process.exit(0)
    })
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
// Windows cannot deliver SIGTERM to a child process (Node force-terminates it),
// so a parent that needs a graceful, flushed shutdown uses the IPC channel.
if (typeof process.send === 'function') {
  // Keep listening after ordinary control traffic: an unrelated message must
  // not consume the one-shot listener and swallow a later shutdown request.
  process.on('message', (message: unknown) => {
    if (
      message === 'shutdown' ||
      (message !== null &&
        typeof message === 'object' &&
        (message as { type?: unknown }).type === 'shutdown')
    ) {
      shutdown()
    }
  })
}
const hostPid = Number(process.env.DSH_BLENDER_HOST_PID)
if (Number.isInteger(hostPid) && hostPid > 0 && hostPid !== process.pid) {
  const parentWatch = setInterval(() => {
    try {
      process.kill(hostPid, 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') shutdown()
    }
  }, 250)
  parentWatch.unref()
}
// 首次安装（下载解释器/venv/pip）只在 Gateway 起来后后台跑：不阻塞监听，也不影响其他工具。
void (app.engine.vision?.ensureInstalled?.() ?? Promise.resolve()).catch((e: unknown) => {
  console.error(
    '[dsh-blender-gateway] vision install failed: ' +
      String(e && (e as Error).message ? (e as Error).message : e),
  )
})
console.log(
  '[dsh-blender-gateway] http://' +
    app.host +
    ':' +
    String(app.port) +
    '/  (routes: ' +
    app.routes.join(' ') +
    ')',
)
console.log(
  '[dsh-blender-gateway] addon control endpoint: ws://' +
    app.host +
    ':' +
    String(app.port) +
    '/addon',
)
