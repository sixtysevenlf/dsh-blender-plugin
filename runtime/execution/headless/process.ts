import fs from 'node:fs'
import path from 'node:path'
import { headlessLogNames } from '#shared/platform/file-guard.js'
import { wslToWin } from '../../config/platform.js'
import { makeStageScanner } from '../../core/progress.js'
import type { HeadlessRunRec, LogCaptureFailure, SpawnResult } from './types.js'
import { appendTextCapture, captureSummary, createTextCapture } from '../capture.js'
import { processChildShim } from '../../capabilities/process-supervisor.js'
import type { ProcessSupervisor } from '../../capabilities/process-supervisor.js'

export interface HeadlessLogStreams {
  logs: HeadlessRunRec['logs']
  soStream: fs.WriteStream | null
  seStream: fs.WriteStream | null
  stamp: string
  failures: LogCaptureFailure[]
}

function logFailure(
  failures: LogCaptureFailure[],
  stream: LogCaptureFailure['stream'],
  error: unknown,
): void {
  if (failures.length >= 20) return
  failures.push({
    stream,
    code: 'log_capture_failed',
    message: String((error as { message?: unknown })?.message || error).slice(0, 500),
    at: Date.now(),
  })
}

/**
 * Open the per-run stdout/stderr logs. Returning null streams is intentional: a read-only
 * outdir must not fail the run, it only loses live logging (the caller has a fallback).
 */
export function createHeadlessLogStreams(
  logDirWsl: string,
  t0: number,
  runId: string,
): HeadlessLogStreams {
  const stamp = new Date(t0).toISOString().replace(/[:.]/g, '-')
  let logs: HeadlessRunRec['logs']
  let soStream: fs.WriteStream | null = null
  let seStream: fs.WriteStream | null = null
  const failures: LogCaptureFailure[] = []
  try {
    fs.mkdirSync(logDirWsl, { recursive: true })
    const logNames = headlessLogNames(stamp, runId) // F-09：同毫秒两个 run 不再互写同一个 log
    const soPath = path.join(logDirWsl, logNames.stdout)
    const sePath = path.join(logDirWsl, logNames.stderr)
    soStream = fs.createWriteStream(soPath)
    seStream = fs.createWriteStream(sePath)
    soStream.on('error', (e) => logFailure(failures, 'stdout', e))
    seStream.on('error', (e) => logFailure(failures, 'stderr', e))
    logs = {
      stdout: wslToWin(soPath),
      stderr: wslToWin(sePath),
      stdoutWsl: soPath,
      stderrWsl: sePath,
    }
  } catch (e) {
    logs = null
    logFailure(failures, 'logs', e)
  }
  return { logs, soStream, seStream, stamp, failures }
}

/**
 * Spawn Blender and capture its streams until close. The function never rejects for a
 * spawn error: it returns spawnErr so the caller can classify it into a receipt.
 */
export async function spawnHeadless(
  args: string[],
  childEnv: NodeJS.ProcessEnv,
  timeoutMs: number,
  runRec: HeadlessRunRec,
  streams: HeadlessLogStreams,
  blenderExe: string | null,
  supervisorArg?: ProcessSupervisor,
  onHandle?: (handle: { pid: number | null; cancel: () => Promise<void> }) => void,
): Promise<SpawnResult> {
  const CAP = 262144
  let soCap = createTextCapture(CAP)
  let seCap = createTextCapture(CAP)
  const failures = streams.failures || []
  const { soStream, seStream } = streams
  // v0.9.3：stage 心跳扫描 + 增量落盘（run 运行期间 op=status.stage / 日志就有内容）
  const scanOut = makeStageScanner(runRec),
    scanErr = makeStageScanner(runRec)
  const push = (text: string, which: 'o' | 'e'): void => {
    if (which === 'o') {
      soCap = appendTextCapture(soCap, text)
      scanOut(text)
      try {
        if (soStream) soStream.write(text)
      } catch (e) {
        logFailure(failures, 'stdout', e)
      }
    } else {
      seCap = appendTextCapture(seCap, text)
      scanErr(text)
      try {
        if (seStream) seStream.write(text)
      } catch (e) {
        logFailure(failures, 'stderr', e)
      }
    }
  }
  const supervisor = supervisorArg
  if (!supervisor) throw new Error('headless spawn requires the App ProcessSupervisor')
  const handle = supervisor.start({
    command: blenderExe as string,
    args,
    env: childEnv,
    timeoutMs,
    logCap: CAP,
    onStdout: (text) => push(text, 'o'),
    onStderr: (text) => push(text, 'e'),
  })
  runRec.child = processChildShim(handle)
  runRec.pid = handle.pid
  onHandle?.({ pid: handle.pid, cancel: () => handle.cancel() })
  const result = await handle.done
  let spawnErr: Error | null = null
  if (result.failure) {
    spawnErr = new Error(result.failure.root_cause) as Error & { code?: string }
    const code = result.failure.evidence.code
    if (typeof code === 'string') (spawnErr as Error & { code?: string }).code = code
  }
  runRec.logCaptureFailures = failures.slice()
  return {
    so: soCap.tail,
    se: seCap.tail,
    exitCode: result.code,
    signal: result.signal,
    spawnErr,
    timedOut: result.timedOut,
    canceled: result.canceled,
    stdoutCapture: captureSummary(soCap),
    stderrCapture: captureSummary(seCap),
    logCaptureFailures: failures.slice(),
  }
}
