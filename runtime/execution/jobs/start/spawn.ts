// 作业子进程 spawn 与输出接线
import fs from 'node:fs'
import type { ChildProcess } from 'node:child_process'
import { assertBlenderExe, blenderExeSource } from '../../exe-guard.js'
import { makeStageScanner, startHeartbeat } from '../../../core/progress.js'
import { baseChildEnv, withWslEnv } from '../../../proc_env.js'
import { wslToWin } from '../../../config/platform.js'
import type { JobRecord } from '../types.js'
import type { PreparedJob } from '../script/index.js'
import type { JobStartDeps } from './index.js'
import {
  createProcessSupervisor,
  processChildShim,
} from '../../../capabilities/process-supervisor.js'
import type { ProcessSupervisor } from '../../../capabilities/process-supervisor.js'
import { getHome } from '../../../home.js'

export function spawnJobChild(
  d: JobStartDeps,
  j: JobRecord,
  p: PreparedJob,
  so: fs.WriteStream,
  se: fs.WriteStream,
  opts: Record<string, unknown>,
): { handle: ReturnType<ProcessSupervisor['start']>; child: ChildProcess; stopHb: () => void } {
  const jobs = d.jobs
  // job 与 worker 共用预检；为空时立即抛 blender_exe_missing，
  // 不再让 spawn(null) 抛 Node 的原始 TypeError（路由/工具层拿不到可执行指引）。
  assertBlenderExe(d.E.blenderExe, blenderExeSource(d.E.config), 'blender_run op=start')
  const supervisor =
    d.E.supervisor || createProcessSupervisor({ homeDir: getHome() })
  // v0.9.3：stage 扫描 + 行数/字节计数（stdout 仍然 pipe 到日志文件）
  const scanOut = makeStageScanner(j),
    scanErr = makeStageScanner(j)
  const handle = supervisor.start({
    command: d.E.blenderExe as string,
    args: p.args,
    env: withWslEnv(
      baseChildEnv(Object.assign({}, p.envPairs)),
      opts.env as Record<string, unknown> | undefined,
    ) as NodeJS.ProcessEnv,
    timeoutMs: p.timeoutMs,
    logCap: 262144,
    onStdout: (text) => {
      try {
        j.logBytes = (j.logBytes || 0) + Buffer.byteLength(text)
        scanOut(text)
        so.write(text)
      } catch (e) {
        /* ignore */
      }
    },
    onStderr: (text) => {
      try {
        scanErr(text)
        se.write(text)
      } catch (e) {
        /* ignore */
      }
    },
  })
  j.child = processChildShim(handle)
  j.pid = handle.pid
  jobs.set(p.id, j)
  if (jobs.size > 20) {
    const k = jobs.keys().next().value
    if (k !== undefined && k !== p.id) jobs.delete(k)
  }
  d.ledgerAppend({
    id: p.id,
    kind: 'job',
    status: 'running',
    startedAt: j.startedAt,
    pid: j.pid,
    script: p.sp.win,
    runId: p.runId,
    outdir: p.outdirWin,
    engine: p.engineMode,
    timeoutMs: p.timeoutMs,
    stage: null,
    file: p.fileOpt === undefined ? null : String(p.fileOpt), // F-09：台账记 file，事后可区分"没给档"与"给了没开"
    dir: wslToWin(p.dir),
    stdoutLog: wslToWin(p.outPath),
    stderrLog: wslToWin(p.errPath),
  })
  // The supervisor owns the timeout kill tree; the job status is set from
  // handle.done in start/index.ts (timedOut -> killed, preserving the old view).
  j.timer = null
  const stopHb = startHeartbeat(j, p.dir)
  return { handle, child: j.child, stopHb }
}
