/**
 * Bounded one-shot child-process helper for managed runtime commands/verification.
 *
 * All long-running children go through ProcessSupervisor; this wrapper keeps a
 * short-lived supervisor per call and cleans its temporary pid directory.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createProcessSupervisor } from '../capabilities/process-supervisor.js'

export interface VisionProcessRequest {
  command: string
  args: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  timeoutMs: number
  signal?: AbortSignal
  logCap?: number
  detached?: boolean
}

export interface VisionProcessResult {
  code: number | null
  signal: NodeJS.Signals | 'TIMEOUT' | null
  timedOut: boolean
  aborted: boolean
  stdout: string
  stderr: string
}

export async function runVisionProcess(
  request: VisionProcessRequest,
): Promise<VisionProcessResult> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-vision-process-'))
  const supervisor = createProcessSupervisor({ homeDir: home, preflight: false })
  let aborted = false
  try {
    const handle = supervisor.start({
      command: request.command,
      args: request.args,
      ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
      ...(request.env !== undefined ? { env: request.env } : {}),
      timeoutMs: Math.max(1, request.timeoutMs),
      ...(request.logCap !== undefined ? { logCap: request.logCap } : {}),
      ...(request.detached !== undefined ? { detached: request.detached } : {}),
      stdio: 'pipe',
    })
    const onAbort = (): void => {
      aborted = true
      void handle.cancel()
    }
    if (request.signal) {
      if (request.signal.aborted) onAbort()
      else request.signal.addEventListener('abort', onAbort, { once: true })
    }
    const done = await handle.done
    request.signal?.removeEventListener('abort', onAbort)
    return {
      code: done.code,
      signal: done.timedOut ? 'TIMEOUT' : done.signal,
      timedOut: done.timedOut,
      aborted: done.canceled || aborted,
      stdout: done.stdout,
      stderr: done.stderr || (done.failure ? done.failure.root_cause : ''),
    }
  } finally {
    await supervisor.dispose()
    try {
      fs.rmSync(home, { recursive: true, force: true })
    } catch {
      /* best-effort temp cleanup */
    }
  }
}
