import { enrichError } from '../../core/errors.js'
import type { SpawnResult } from './types.js'

export interface FailureContext {
  traceback: string | null
  lastException: string | null
  hint: string | null
}

function tracebackExceptionLine(traceback: string | null): string | null {
  if (!traceback) return null
  let last: string | null = null
  for (const raw of traceback.split(/\r?\n/).slice(1)) {
    const line = raw.trim()
    if (!line || /^Error: script failed, file: /.test(line)) break
    last = line
  }
  return last
}

export function extractFailureContext(
  stderr: string,
  script: string,
  wslTmp: string,
): FailureContext {
  let traceback: string | null = null
  let lastException: string | null = null
  let hint: string | null = null
  const tbIdx = stderr.lastIndexOf('Traceback (most recent call last)')
  if (tbIdx >= 0) traceback = stderr.slice(tbIdx, tbIdx + 3000)
  const em = stderr.match(/^[\w.]*(?:Error|Exception|Warning)\b.*$/gm)
  const tbLine = tracebackExceptionLine(tbIdx >= 0 ? stderr.slice(tbIdx) : null)
  if (tbLine) lastException = enrichError(tbLine.slice(0, 300), traceback, wslTmp)
  else if (em && em.length)
    lastException = enrichError(em[em.length - 1].slice(0, 300), traceback, wslTmp)
  if (
    lastException &&
    /line continuation character|invalid syntax/i.test(lastException) &&
    /\\n/.test(script)
  ) {
    hint =
      '脚本里出现字面量 \\n（两个字符）而不是真正换行 —— 在 JSON/TS 里请写成 \\n，或用 String.fromCharCode(10) 拼。'
  }
  return { traceback, lastException, hint }
}

export type FailureClass =
  | 'blender_exe_missing'
  | 'timeout'
  | 'gpu_required_missing'
  | 'blender_error'
  | 'script_error'
  | 'finished'

/** Blender --python-exit-code value; uncaught Python exceptions terminate the process with it. */
export const PYTHON_EXIT_CODE = 2

export function classifyFailure(
  res: SpawnResult,
  gpuFailed: boolean,
  _lastException: string | null,
): FailureClass {
  // ---- v0.9.1（93-A4）：失败语义分档 —— "客户端超时"不等于"任务失败"，且要能按 runId 回收
  // A supervisor timeout carries a failure object too; timeout must win over spawnErr.
  // Python failures are decided by Blender's real exit code (--python-exit-code), not by
  // text in stderr: caught exceptions and ordinary logs may legitimately contain Traceback.
  return res.timedOut
    ? 'timeout'
    : res.spawnErr
      ? 'blender_exe_missing'
      : gpuFailed
        ? 'gpu_required_missing'
        : res.exitCode === PYTHON_EXIT_CODE
          ? 'script_error'
          : res.exitCode !== 0 || res.canceled
            ? 'blender_error'
            : 'finished'
}

export function failureHint(failureClass: FailureClass): string | null {
  const FAIL_HINT = {
    finished: null,
    script_error:
      '脚本抛未捕获异常（--python-exit-code 使 Blender 以非 0 退出）—— 看 traceback/lastException 指的那一行；结构化结果可能不存在',
    blender_error: 'Blender 进程退出码非 0（崩溃/参数错）—— 看 stderr 尾巴与日志路径',
    timeout: '超时被 SIGKILL：脚本没跑完。改小批量、或 asJob=true 转作业层（不占客户端连接）',
    gpu_required_missing: '要求 GPU 但设备不可用（gpu="true"/engine="cycles" 时）—— 见 gpu 段回执',
    blender_exe_missing: '起不来 Blender 进程：先配 blenderExe / DSH_BLENDER_EXE',
  }
  return FAIL_HINT[failureClass] || null
}
