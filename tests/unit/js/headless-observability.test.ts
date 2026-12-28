import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { spawnHeadless } from '../../../runtime/execution/headless/process.js'
import { executeHeadless } from '../../../runtime/execution/headless/execute.js'
import { createTextCapture } from '../../../runtime/execution/capture.js'

const dirs: string[] = []
void dirs
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      rmSync(d, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
})

function fakeStreams() {
  return {
    logs: { stdout: 's.log', stderr: 'e.log', stdoutWsl: 's.log', stderrWsl: 'e.log' },
    soStream: null,
    seStream: null,
    stamp: 'stamp',
    failures: [],
  }
}

describe('headless capture and spawn classification', () => {
  it('keeps bounded metadata and records log stream failure diagnostics', async () => {
    const runRec: Record<string, unknown> = {
      warnings: [],
      artifacts: [],
      logs: null,
      scriptStaging: null,
      child: null,
      pid: null,
    }
    const streams: any = fakeStreams()
    streams.failures.push({
      stream: 'stdout',
      code: 'log_capture_failed',
      message: 'read-only log dir',
      at: 1,
    })
    const supervisor = {
      start: (spec: any) => {
        spec.onStdout('x'.repeat(1000))
        spec.onStderr('err'.repeat(100))
        return {
          pid: 42,
          cancel: async () => {},
          done: Promise.resolve({ code: 0, signal: null, timedOut: false, canceled: false }),
        }
      },
    } as any
    const res = await spawnHeadless(
      [],
      {},
      1000,
      runRec as any,
      streams as any,
      'C:/blender.exe',
      supervisor,
    )
    expect(res.stdoutCapture).toMatchObject({
      totalBytes: 1000,
      capturedBytes: 1000,
      omittedBytes: 0,
      truncated: false,
    })
    expect(res.logCaptureFailures).toHaveLength(1)
    expect(res.logCaptureFailures?.[0]).toMatchObject({
      code: 'log_capture_failed',
      message: 'read-only log dir',
    })
    expect((runRec as any).logCaptureFailures).toHaveLength(1)
    expect(createTextCapture).toBeTruthy()
  })

  it('maps EACCES to job_spawn_failed and ENOENT to blender_exe_missing', async () => {
    const mk = (code: string, failureCode: string) => ({
      start: () => ({
        pid: 1,
        cancel: async () => {},
        done: Promise.resolve({
          code: null,
          signal: null,
          timedOut: false,
          canceled: false,
          failure: {
            code: failureCode,
            root_cause: code === 'EACCES' ? 'permission denied' : 'not found',
            fix: 'fix',
            evidence: { code },
          },
        }),
      }),
    })
    const input = (code: string, failureCode: string) => ({
      p: {
        timeoutMs: 1000,
        blenderExe: 'C:/blender.exe',
        supervisor: mk(code, failureCode),
      } as any,
      built: { args: [] } as any,
      childEnv: {},
      runRec: {
        warnings: [],
        artifacts: [],
        logs: null,
        scriptStaging: null,
        child: null,
        pid: null,
      } as any,
      logStreams: fakeStreams() as any,
      t0: Date.now(),
    })
    const denied = (await executeHeadless(input('EACCES', 'spawn_executable_denied')).catch(
      (e) => e,
    )) as any
    expect(denied.code).toBe('job_spawn_failed')
    expect(denied.stage).toBe('spawn')
    expect(denied.evidence).toMatchObject({ spawnError: 'EACCES', errno: 'EACCES' })
    const missing = (await executeHeadless(input('ENOENT', 'spawn_executable_missing')).catch(
      (e) => e,
    )) as any
    expect(missing.code).toBe('blender_exe_missing')
  })
})
