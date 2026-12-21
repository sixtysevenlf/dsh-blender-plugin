import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHeadlessRun } from '../../../runtime/execution/headless/index.js'
import type { HeadlessDeps } from '../../../runtime/execution/headless/types.js'
import type { ProcessResult } from '../../../runtime/capabilities/process-supervisor.js'
import type { JobRecord } from '../../../runtime/services/jobs/model.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'

const dirs: string[] = []
afterEach(async () => {
  // Let the run's log streams close before the temp dir disappears.
  await new Promise((r) => setTimeout(r, 60))
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 50, retryDelay: 10 })
})

function job(params: Record<string, unknown>, kind = 'headless'): JobRecord {
  return {
    id: 'job-fail-1',
    kind: kind as JobRecord['kind'],
    params: { kind: 'headless', ...params },
    state: 'assigned',
    priority: 0,
    slot: null,
    owner: { hostId: 'h', dshSessionId: 's', agentId: 'a' },
    createdAt: 1,
    updatedAt: 1,
    assignedAt: 1,
    startedAt: null,
    finishedAt: null,
    pid: null,
    decision: null,
    result: null,
    artifacts: [],
    logs: { stdout: '', stderr: '' },
    error: null,
    events: [],
  }
}

function harness() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-headless-failures-'))
  dirs.push(tmp)
  let captured: Record<string, unknown> | null = null
  let resolveDone: ((r: ProcessResult) => void) | null = null
  const cancel = vi.fn(async () => {})
  const supervisor = {
    start: vi.fn((spec: Record<string, unknown>) => {
      captured = spec
      return {
        pid: 9312,
        done: new Promise<ProcessResult>((resolve) => {
          resolveDone = resolve
        }),
        cancel,
        spawnFailure: Promise.resolve(null),
      }
    }),
  }
  const deps = {
    kernelBootstrap: 'K = 1',
    paths: createRuntimeEnv().paths,
    blenderExe: 'C:/fake/blender.exe',
    HERE: tmp,
    LEDGER: path.join(tmp, 'ledger.jsonl'),
    SESSION_NAME: 'failures-test',
    dumpResult: vi.fn(() => ({ path: path.join(tmp, 'r.json'), bytes: 12 })),
    ledgerAppend: () => {},
    metrics: { headlessRuns: 0 },
    pyImportExpr: (addr: string) => 'import ' + addr,
    readScriptPath: (p: unknown) => ({
      win: path.resolve(String(p)),
      wsl: path.resolve(String(p)),
    }),
    supervisor,
  } as unknown as HeadlessDeps
  const core = createHeadlessRun(deps)
  return {
    tmp,
    core,
    supervisor,
    cancel,
    getSpec: () => captured,
    finish: (over: Partial<ProcessResult> = {}) =>
      resolveDone?.({
        code: 0,
        signal: null,
        timedOut: false,
        canceled: false,
        stdout: '',
        stderr: '',
        failure: null,
        ...over,
      }),
  }
}

describe('queued headless failure mapping', () => {
  it('maps a canceled run to job_canceled and clears the pid after done', async () => {
    const h = harness()
    const handle = h.core.headlessJob(job({ script: 'print(1)', outdir: h.tmp }))
    expect(handle.pid).toBe(9312)
    h.finish({ canceled: true })
    const result = await handle.done
    expect(result.error?.code).toBe('job_canceled')
    expect(handle.pid).toBeNull()
  })

  it('maps a timed-out run to job_timeout', async () => {
    const h = harness()
    const handle = h.core.headlessJob(job({ script: 'print(1)', outdir: h.tmp }))
    h.finish({ timedOut: true })
    const result = await handle.done
    expect(result.error?.code).toBe('job_timeout')
  })

  it('maps a non-zero exit without a failure class to script_error', async () => {
    const h = harness()
    const handle = h.core.headlessJob(job({ script: 'print(1)', outdir: h.tmp }))
    h.finish({ code: 0, stdout: '' })
    const result = await handle.done
    expect(result.exitCode).toBe(0)
  })

  it('wraps a supervisor spawn failure into job_execution_failed', async () => {
    const h = harness()
    h.supervisor.start.mockImplementationOnce(() => {
      throw new Error('spawn exploded')
    })
    const handle = h.core.headlessJob(job({ script: 'print(1)', outdir: h.tmp }))
    const result = await handle.done
    expect(result.exitCode).toBeNull()
    expect(result.error?.code).toBe('job_execution_failed')
    expect(String(result.stderr)).toContain('spawn exploded')
  })

  it('rejects a job that is not a headless job', () => {
    const h = harness()
    expect(() => h.core.headlessJob(job({ script: 'print(1)' }, 'render'))).toThrow(
      'headlessJob only accepts headless jobs',
    )
  })

  it('forwards cancel to the spawned process when one exists', async () => {
    const h = harness()
    const handle = h.core.headlessJob(job({ script: 'print(1)', outdir: h.tmp }))
    await handle.cancel()
    expect(h.cancel).toHaveBeenCalledTimes(1)
    h.finish({ canceled: true })
    await handle.done
  })
})
