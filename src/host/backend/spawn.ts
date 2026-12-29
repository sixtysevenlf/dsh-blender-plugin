/** host/backend/spawn：子进程句柄与生命周期（issue #51 的 win32 三件套集中在这里）。 */
import { spawn } from 'node:child_process'
import path from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { GATEWAY_PATH } from '../../constants.js'
import { winKillPids } from '#shared/platform/win-proc.js'
import { hostIdentity } from './host-id.js'
import { bindChildChannel } from './delegation-channel.js'
import { resolveSharedHome } from '../../features/dnn/home.js'
import { gatewayBootstrapLogPath, openBootstrapCapture } from './bootstrap-capture.js'
import type { BootstrapCapture } from './bootstrap-capture.js'

/** Host-owned Gateway bootstrap capture path: <profile home>/logs/bootstrap/gateway-bootstrap.log. */
export function gatewayLogPath(env: NodeJS.ProcessEnv = process.env): string {
  return gatewayBootstrapLogPath(env)
}

export { gatewayBootstrapLogPath }

function clean(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * Environment passed to the Gateway child. Keeps hostId, profile home and the
 * shared root explicit so the child never mixes DSH_BLENDER_HOME with a profile.
 */
export function gatewayChildEnv(
  env: NodeJS.ProcessEnv = process.env,
  port?: number,
  extraEnv?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env, ELECTRON_RUN_AS_NODE: '1' }
  if (port !== undefined) out.DSH_BLENDER_GATEWAY_PORT = String(port)
  const profile = clean(env.DSH_BLENDER_PROFILE) || clean(env.DSH_BLENDER_PROFILE_HOME) || 'legacy'
  out.DSH_HOST_ID = hostIdentity(env, { profile })
  out.DSH_BLENDER_SHARED_HOME = resolveSharedHome(env).root
  // The Gateway watches this pid so it exits if the host process dies abruptly
  // (POSIX has no automatic parent-death signal; Windows keeps the same contract
  // on top of the process-group/job binding).
  out.DSH_BLENDER_HOST_PID = String(process.pid)
  if (clean(env.DSH_BLENDER_PROFILE_HOME)) {
    out.DSH_BLENDER_PROFILE_HOME = path.resolve(clean(env.DSH_BLENDER_PROFILE_HOME))
  } else if (!clean(env.DSH_BLENDER_HOME)) {
    delete out.DSH_BLENDER_PROFILE_HOME
  }
  if (extraEnv) Object.assign(out, extraEnv)
  return out
}

export function spawnGatewayChild(port: number, extraEnv?: NodeJS.ProcessEnv): ChildProcess {
  // issue #51（win32 宿主）：三处都必须显式给，不能靠环境继承。
  //   ① ELECTRON_RUN_AS_NODE：host 跑在 Electron 里时 process.execPath 是 **GUI 可执行体**，
  //      不带这个变量会另起一个 GUI 实例（或直接被单实例锁吞掉），而不是 node 子进程；
  //   ② windowsHide：console-subsystem 可执行体在"宿主无控制台"时会新配一个控制台（#38/#43 同族）；
  //   ③ detached=false：Gateway 生命周期归 host/plugin；不 detach、不 unref，host 退出由插件清理。
  let capture: BootstrapCapture | null = null
  let captureError: unknown = null
  try {
    capture = openBootstrapCapture(port, process.env)
  } catch (error) {
    captureError = error
    try {
      console.error(
        '[dsh-blender] gateway_bootstrap_log_unavailable: ' +
          (error instanceof Error ? error.message : String(error)),
      )
    } catch {
      /* visible degradation must never crash the host */
    }
  }
  const env = gatewayChildEnv(process.env, port, extraEnv)
  const stdio: Array<'ignore' | 'pipe' | 'inherit' | 'ipc'> = capture
    ? ['ignore', 'pipe', 'pipe', 'ipc']
    : ['ignore', 'inherit', 'inherit', 'ipc']
  const spawned = spawn(process.execPath, [GATEWAY_PATH, '--port', String(port)], {
    // DSH_HOST_ID makes the Gateway owner record agree with the caller's
    // x-dsh-host-id, so a reload is the same host and another host fails closed.
    env,
    stdio,
    detached: false,
    windowsHide: true,
  })
  if (capture) {
    const activeCapture = capture
    const append = (chunk: unknown): void => {
      try {
        activeCapture.append(String(chunk))
      } catch (error) {
        try {
          console.error(
            '[dsh-blender] gateway_bootstrap_capture_failed: ' +
              (error instanceof Error ? error.message : String(error)),
          )
        } catch {
          /* ignore logging failure */
        }
      }
    }
    const streams = spawned as unknown as {
      stdout?: { on?: (event: 'data', listener: (chunk: unknown) => void) => unknown }
      stderr?: { on?: (event: 'data', listener: (chunk: unknown) => void) => unknown }
    }
    streams.stdout?.on?.('data', append)
    streams.stderr?.on?.('data', append)
  } else if (captureError) {
    // Keep the fallback visible even when console.error itself is wrapped.
    try {
      process.stderr.write(
        '[dsh-blender] gateway_bootstrap_log_unavailable: ' +
          (captureError instanceof Error ? captureError.message : String(captureError)) +
          '\n',
      )
    } catch {
      /* stderr is best effort */
    }
  }
  // ★ 必须挂监听：spawn 的失败（EPERM / EACCES / ENOENT）是**异步 'error' 事件**。
  //   没有监听时它会冒到宿主的 uncaughtException —— 现场（#51）表现为 dsh-desktop-host 每 15 s
  //   整个被打死一次（看护间隔 ENSURE_INTERVAL_MS 一到就重试），并且残留后端占着端口。
  //   有监听则只降级为"后端不可用"，宿主照常跑。
  spawned.on('error', (err: Error) => {
    try {
      console.error('[dsh-blender] Gateway 子进程启动失败（已降级，宿主不受影响）：' + err.message)
    } catch {
      /* 日志失败不影响主流程 */
    }
  })
  bindChildChannel(spawned, port, String(env.DSH_HOST_ID))
  return spawned
}

/** Minimal handle needed to stop a Gateway tree and wait for its exit. */
export interface KillableGateway {
  readonly pid?: number
  readonly exitCode: number | null
  readonly signalCode: NodeJS.Signals | null
  once(event: 'exit', listener: (...args: unknown[]) => void): unknown
}

const KILL_WAIT_MS = 2000

function signalPid(pid: number, signal: NodeJS.Signals): void {
  try {
    if (process.platform === 'win32') winKillPids([pid])
    else process.kill(pid, signal)
  } catch {
    /* 已经没了 */
  }
}

function waitChildExit(child: KillableGateway, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise((resolve) => {
    let settled = false
    const finish = (exited: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(exited)
    }
    const timer = setTimeout(() => finish(false), timeoutMs)
    child.once('exit', () => finish(true))
  })
}

/**
 * Stop one Gateway parent tree with bounded waits: SIGTERM/Windows tree-kill,
 * bounded wait, SIGKILL escalation, then bounded wait for the exit event.
 */
export async function killGatewayTree(child: KillableGateway): Promise<void> {
  const pid = child.pid
  if (!pid || child.exitCode !== null || child.signalCode !== null) return
  signalPid(pid, 'SIGTERM')
  if (await waitChildExit(child, KILL_WAIT_MS)) return
  signalPid(pid, 'SIGKILL')
  await waitChildExit(child, KILL_WAIT_MS)
}
