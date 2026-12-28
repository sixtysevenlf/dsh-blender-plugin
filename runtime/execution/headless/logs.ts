import fs from 'node:fs'
import path from 'node:path'
import { wslToWin } from '../../config/platform.js'
import { headlessLogNames } from '#shared/platform/file-guard.js'
import type { HeadlessRunRec, LogCaptureFailure } from './types.js'

/** Fallback when live log streams could not be opened: write the captured output once at the end. */
export function writeFallbackLogs(
  logDirWsl: string,
  stamp: string,
  runId: string,
  stdout: string,
  stderr: string,
  failures?: LogCaptureFailure[],
): HeadlessRunRec['logs'] {
  try {
    fs.mkdirSync(logDirWsl, { recursive: true })
    const logNames = headlessLogNames(stamp, runId)
    const soPath = path.join(logDirWsl, logNames.stdout)
    const sePath = path.join(logDirWsl, logNames.stderr)
    fs.writeFileSync(soPath, stdout, 'utf8')
    fs.writeFileSync(sePath, stderr, 'utf8')
    return {
      stdout: wslToWin(soPath),
      stderr: wslToWin(sePath),
      stdoutWsl: soPath,
      stderrWsl: sePath,
    }
  } catch (e) {
    failures?.push({
      stream: 'logs',
      code: 'log_capture_failed',
      message: String((e as { message?: unknown })?.message || e).slice(0, 500),
      at: Date.now(),
    })
    return null
  }
}
