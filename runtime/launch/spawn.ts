// 启动子进程计划与 detached spawn
import fs from 'node:fs'
import { wslToWin } from '../config/platform.js'
import type { RuntimePaths } from '../app-context.js'
import { writeHeadlessScript } from '../staging.js'
import { baseChildEnv, withWslEnv } from '../proc_env.js'
import { LAUNCH_BOOT_PY } from './resolve.js'
import type { LaunchOpts } from './resolve.js'
import type { ProcessHandle, ProcessSupervisor } from '../capabilities/process-supervisor.js'
import type { AvailabilityFailure } from '#shared/protocol/availability.js'

export interface LaunchPlan {
  sp: ReturnType<typeof writeHeadlessScript>
  args: string[]
  childEnv: Record<string, string | undefined>
}

/** 写启动脚本、拼参数与子进程环境（dryRun 也要先拿到这些） */
export function buildLaunchPlan(
  opts: LaunchOpts,
  statusWsl: string,
  paths: RuntimePaths,
): LaunchPlan {
  const sp = writeHeadlessScript(LAUNCH_BOOT_PY, paths)
  const args = ['--python', sp.win]
  if (opts.file) args.push(wslToWin(String(opts.file)))
  const childEnv = withWslEnv(baseChildEnv({})) as Record<string, string | undefined>
  if (paths.USER_SCRIPTS_WIN) childEnv.BLENDER_USER_SCRIPTS = paths.USER_SCRIPTS_WIN
  if (paths.USER_CONFIG_WIN) childEnv.BLENDER_USER_CONFIG = paths.USER_CONFIG_WIN
  if (opts.addonFile) childEnv.DSH_BLENDER_ADDON_FILE = String(opts.addonFile)
  if (opts.addonModule) childEnv.DSH_BLENDER_ADDON_MODULE = String(opts.addonModule)
  childEnv.DSH_BLENDER_LAUNCH_STATUS = wslToWin(statusWsl)
  try {
    fs.rmSync(statusWsl, { force: true })
  } catch (e) {
    /* 旧状态删不掉也无所谓 */
  }
  return { sp, args, childEnv }
}

/**
 * Detached GUI launch through the App supervisor. `spawnFailure` resolves with
 * the preflight/async spawn error, or null once the child was created; the GUI
 * process itself keeps running after that.
 */
export function spawnDetachedBlender(
  exe: string,
  args: string[],
  childEnv: Record<string, string | undefined>,
  supervisor: ProcessSupervisor,
): { handle: ProcessHandle; spawnFailure: Promise<AvailabilityFailure | null> } {
  const handle = supervisor.start({
    command: exe,
    args,
    env: childEnv,
    timeoutMs: 0,
    detached: true,
    unref: true,
    stdio: 'ignore',
  })
  return { handle, spawnFailure: handle.spawnFailure }
}
