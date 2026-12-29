import { wslToWin } from '../../config/platform.js'
import { availabilityFailure } from '../../core/availability.js'
import type { AvailabilityFailure } from '../../core/availability.js'
import { normalizeHeadlessRequest } from './request.js'
import {
  buildRunReceipt,
  collectHeadlessOutcome,
  finishRunRecord,
  prepareRun,
  recordCompletedRun,
} from './run-stages.js'
import type { HeadlessOutcome } from './run-stages.js'
import type {
  HeadlessDeps,
  HeadlessJobHandle,
  HeadlessJobRecord,
  HeadlessJobResult,
  HeadlessOpts,
  SpawnedHandle,
} from './types.js'

function jobFailure(
  code: string,
  rootCause: string,
  fix: string,
  evidence?: Record<string, unknown>,
): AvailabilityFailure {
  return availabilityFailure({
    stage: 'spawn',
    code,
    rootCause,
    fix,
    fallback: { kind: 'unavailable', summary: rootCause },
    evidence,
  })
}

function outcomeFailure(outcome: HeadlessOutcome, runId: string): AvailabilityFailure | undefined {
  if (outcome.res.canceled)
    return jobFailure('job_canceled', 'headless job was canceled', '需要结果时重新提交作业', {
      runId,
    })
  if (outcome.res.timedOut)
    return jobFailure('job_timeout', 'headless job timed out', '缩小任务或增大 timeout_ms 后重试', {
      runId,
    })
  if (outcome.gpuFailed)
    return jobFailure(
      'gpu_required_missing',
      'headless job required an unavailable GPU',
      '改用 gpu=false/可用设备后重试',
      { runId },
    )
  if (outcome.failureClass === 'script_error')
    return jobFailure(
      'script_error',
      outcome.failure.lastException ||
        outcome.failureHint ||
        'headless script raised an uncaught exception',
      '查看 stderr、traceback 与失败分类；修复脚本后重试',
      {
        runId,
        failureClass: outcome.failureClass,
        exitCode: outcome.res.exitCode,
        signal: outcome.res.signal,
      },
    )
  if (outcome.failureClass === 'blender_error')
    return jobFailure(
      'blender_error',
      outcome.res.exitCode !== null && outcome.res.exitCode !== undefined
        ? 'Blender exited with code ' + String(outcome.res.exitCode)
        : outcome.res.signal
          ? 'Blender terminated by signal ' + outcome.res.signal
          : outcome.failureHint || 'Blender exited abnormally',
      '查看 stderr 尾巴与日志路径，修复后重试',
      {
        runId,
        failureClass: outcome.failureClass,
        exitCode: outcome.res.exitCode,
        signal: outcome.res.signal,
      },
    )
  if (outcome.expectEval && !outcome.expectEval.ok)
    return jobFailure(
      'script_error',
      outcome.expectEval.warnings.join('; ') || 'expect 不满足',
      '检查脚本是否真正完成断言中的变化；不要绕过 expect',
      { runId, expect: outcome.expectEval },
    )
  if (outcome.shotsSummary && outcome.shotsSummary.ok === false)
    return jobFailure(
      'script_error',
      outcome.shotsSummary.error ? String(outcome.shotsSummary.error) : 'shots 失败',
      '检查 shots 渲染错误；不要把它当作成功',
      { runId, shots: outcome.shotsSummary },
    )
  if (!outcome.runOk && outcome.res.exitCode === 0)
    return jobFailure(
      'script_error',
      outcome.failureHint || 'headless job did not finish',
      '查看 stdout/stderr 与失败分类',
      { runId, failureClass: outcome.failureClass },
    )
  return undefined
}

function resultFromOutcome(outcome: HeadlessOutcome, runId: string): HeadlessJobResult {
  const error = outcomeFailure(outcome, runId)
  return {
    exitCode: outcome.res.exitCode,
    signal: outcome.res.signal,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    artifacts: outcome.artifacts.artifacts.map((a) => a.name),
    parsed: outcome.parsed,
    ...(error ? { error } : {}),
  }
}

function queuedDeps(E: HeadlessDeps): HeadlessDeps {
  // A queued job is owned by JobQueue. The core must never put/transition that same JobRecord.
  return {
    ...E,
    jobStore: undefined,
    ledgerAppend: () => {},
  }
}

function completionRecord(
  run: ReturnType<typeof prepareRun>,
  outcome: HeadlessOutcome,
  deps: HeadlessDeps,
): void {
  recordCompletedRun({
    p: run.p,
    runRec: run.runRec,
    res: outcome.res,
    failureClass: outcome.failureClass,
    artifacts: outcome.artifacts,
    logs: outcome.logs,
    expectEval: outcome.expectEval,
    parsed: outcome.parsed,
    parsedOut: outcome.parsedOut,
    outJsonInfo: outcome.outJsonInfo,
    resultTruncated: outcome.resultTruncated,
    pathWarnings: outcome.pathWarnings,
    shotsSummary: outcome.shotsSummary,
    runOk: outcome.runOk,
    ledgerAppend: deps.ledgerAppend,
    jobStore: deps.jobStore,
  })
  finishRunRecord({
    runRec: run.runRec,
    stopRunHb: run.stopRunHb,
    pathWarnings: outcome.pathWarnings,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    fileOpt: run.p.fileOpt,
    fileLooksPython: run.p.fileLooksPython,
  })
}

function collectInput(
  E: HeadlessDeps,
  run: ReturnType<typeof prepareRun>,
  opts: HeadlessOpts,
  onHandle?: (h: SpawnedHandle) => void,
) {
  return {
    p: run.p,
    built: run.built,
    opts,
    runRec: run.runRec,
    logStreams: run.logStreams,
    logDirWsl: run.logDirWsl,
    t0: run.t0,
    sessionName: E.SESSION_NAME,
    metrics: E.metrics,
    dumpResult: E.dumpResult,
    readScriptPath: E.readScriptPath,
    onHandle,
  }
}

async function runQueued(
  E: HeadlessDeps,
  rawOpts: HeadlessOpts,
  job: HeadlessJobRecord,
  observe?: (h: SpawnedHandle) => void,
): Promise<HeadlessJobResult> {
  const deps = queuedDeps(E)
  let run: ReturnType<typeof prepareRun> | null = null
  try {
    const opts = normalizeHeadlessRequest(rawOpts)
    if (opts.runId === undefined) opts.runId = job.id
    run = prepareRun(opts, deps)
    const outcome = await collectHeadlessOutcome(collectInput(E, run, opts, observe))
    completionRecord(run, outcome, deps)
    await outcome.logsClosed
    return resultFromOutcome(outcome, run.p.runId)
  } catch (e) {
    try {
      run?.stopRunHb()
    } catch {
      /* best effort */
    }
    const err = e as Error & { code?: string }
    const code =
      err?.code === 'invalid_params'
        ? 'invalid_params'
        : err?.code === 'blender_exe_missing'
          ? 'blender_exe_missing'
          : 'job_execution_failed'
    return {
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: err instanceof Error ? err.message : String(e),
      error: jobFailure(
        code,
        err instanceof Error ? err.message : String(e),
        '修正输入或执行环境后重试',
      ),
    }
  }
}

async function runSync(E: HeadlessDeps, rawOpts: HeadlessOpts): Promise<Record<string, unknown>> {
  const opts = normalizeHeadlessRequest(rawOpts)
  const run = prepareRun(opts, E)
  const outcome = await collectHeadlessOutcome(collectInput(E, run, opts))
  completionRecord(run, outcome, E)
  const receipt = buildRunReceipt({
    outcome,
    p: run.p,
    opts,
    runRec: run.runRec,
    sessionName: E.SESSION_NAME,
    ledgerWin: wslToWin(E.LEDGER),
  })
  await outcome.logsClosed
  return receipt
}

export function createHeadlessRun(E: HeadlessDeps) {
  return {
    headless: (rawOpts: HeadlessOpts = {}) => runSync(E, rawOpts),
    headlessJob(job: HeadlessJobRecord): HeadlessJobHandle {
      if (job.kind !== 'headless') throw new Error('headlessJob only accepts headless jobs')
      let native: SpawnedHandle | null = null
      const done = runQueued(E, { ...job.params }, job, (h) => {
        native = h
      }).finally(() => {
        native = null
      })
      return {
        get pid() {
          return native?.pid ?? null
        },
        done,
        cancel: async () => {
          if (native) await native.cancel()
        },
      }
    },
  }
}
