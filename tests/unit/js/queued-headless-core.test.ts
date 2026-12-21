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
afterEach(() => {
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 50, retryDelay: 10 })
})
function job(params: Record<string, unknown>): JobRecord {
  return {
    id: 'job-core-1',
    kind: 'headless',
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
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-queued-core-'))
  dirs.push(tmp)
  let captured: Record<string, unknown> | null = null
  let resolveDone: ((r: ProcessResult) => void) | null = null
  const cancel = vi.fn(async () => {})
  const supervisor = {
    start: vi.fn((spec: Record<string, unknown>) => {
      captured = spec
      return {
        pid: 9311,
        done: new Promise<ProcessResult>((resolve) => {
          resolveDone = resolve
        }),
        cancel,
        spawnFailure: Promise.resolve(null),
      }
    }),
  }
  const ledger: Array<Record<string, unknown>> = []
  const deps = {
    kernelBootstrap: 'K = 1',
    paths: createRuntimeEnv().paths,
    blenderExe: 'C:/fake/blender.exe',
    HERE: tmp,
    LEDGER: path.join(tmp, 'ledger.jsonl'),
    SESSION_NAME: 'queued-test',
    dumpResult: vi.fn(() => ({ path: path.join(tmp, 'r.json'), bytes: 12 })),
    ledgerAppend: (rec: Record<string, unknown>) => ledger.push(rec),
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
    getSpec: () => captured,
    emit: (stdout: string) =>
      (captured?.onStdout as ((text: string) => void) | undefined)?.(stdout),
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
    cancel,
    ledger,
  }
}

describe('queued headless uses the canonical full engine as adapter', () => {
  it('executes through full prelude with public snake_case fields and maps expect failure to an error', async () => {
    const h = harness()
    const workdir = path.join(h.tmp, 'probe')
    fs.mkdirSync(workdir)
    const handle = h.core.headlessJob(
      job({
        script: 'print("HELLO")',
        workdir,
        outdir: h.tmp,
        env: { DSH_PROBE_ENV: 'v1' },
        args: '--probe "two words"',
        run_id: 'run-explicit',
        gpu: false,
        hard_exit: false,
        expect: { minNewObjects: 1 },
      }),
    )
    expect(handle.pid).toBe(9311)
    expect(h.supervisor.start).toHaveBeenCalledTimes(1)
    const spec = h.getSpec() as {
      args: string[]
      env: Record<string, string | undefined>
      onStdout: (s: string) => void
    }
    const py = spec.args[spec.args.indexOf('--python') + 1] as string
    const code = fs.readFileSync(py, 'utf8')
    expect(code).toContain('K.paths.win_path')
    expect(code).toContain('DSH_EXPECT')
    expect(code).not.toContain('_dsh_os._exit')
    expect(code).toContain('print("HELLO")')
    expect(spec.args).toContain('two words')
    expect(spec.args).toContain('--probe')
    expect(spec.env.DSH_PROBE_ENV).toBe('v1')
    expect(spec.env.DSH_ARGS).toContain('two words')
    expect(spec.env.DSH_RUN_ID).toBe('run-explicit')
    expect(h.ledger).toEqual([])
    spec.onStdout(
      'DSH_EXPECT {"before":{"objects":0},"after":{"objects":0},"delta":{"objects":0}}\n',
    )
    h.finish()
    const result = await handle.done
    expect(result.exitCode).toBe(0)
    expect(result.error?.code).toBe('script_error')
    expect(String(result.error?.root_cause)).toContain('对象数未达预期')
  })
  it('preserves script_file identity and succeeds when expect is not requested', async () => {
    const h = harness()
    const helper = path.join(h.tmp, 'helper.py')
    const entry = path.join(h.tmp, 'entry.py')
    fs.writeFileSync(helper, 'VALUE=42\n')
    fs.writeFileSync(entry, 'import helper\nprint(helper.VALUE)\n')
    const handle = h.core.headlessJob(
      job({ script_file: entry, outdir: h.tmp, default_unknown_ignored: true }),
    )
    const spec = h.getSpec() as { args: string[] }
    const py = spec.args[spec.args.indexOf('--python') + 1] as string
    const code = fs.readFileSync(py, 'utf8')
    expect(code).toContain('__file__ = _sf')
    expect(code).toContain('DSH_SCRIPT_FILE')
    expect(code).toContain('import helper')
    h.finish()
    const result = await handle.done
    expect(result.error).toBeUndefined()
    expect(result.exitCode).toBe(0)
  })
  it('consumes shots on the queued path and parses DSH_SHOTS into the result', async () => {
    const h = harness()
    const outdir = path.join(h.tmp, 'shots')
    fs.mkdirSync(outdir)
    const handle = h.core.headlessJob(
      job({ script: 'print(1)', outdir, shots: { views: [{ view: 'front' }] } }),
    )
    const spec = h.getSpec() as { args: string[] }
    const py = spec.args[spec.args.indexOf('--python') + 1] as string
    const code = fs.readFileSync(py, 'utf8')
    expect(code).toContain('import render.qc_render')
    expect(code).toContain('K.api("render.qc_render")["render_views"]')
    expect(code).not.toContain('qc_render_views(')
    expect(code).toContain('DSH_SHOTS')
    h.emit(
      'DSH_SHOTS ' +
        JSON.stringify({
          ok: true,
          outdir,
          views: [{ view: 'front', path: 'front.png', frame: { coverage: 0.5 } }],
        }) +
        '\n',
    )
    h.finish()
    const result = await handle.done
    expect(result.error).toBeUndefined()
    expect(result.parsed).toMatchObject({
      ok: true,
      count: 1,
      shots: [
        {
          name: 'front',
          path: 'front.png',
          coverage_estimate: 0.5,
        },
      ],
    })
  })
  it('maps a failed DSH_SHOTS receipt to script_error even when the process exits 0', async () => {
    const h = harness()
    const outdir = path.join(h.tmp, 'shots-failed')
    fs.mkdirSync(outdir)
    const handle = h.core.headlessJob(
      job({ script: 'print(1)', outdir, shots: { views: [{ view: 'front' }] } }),
    )
    h.emit('DSH_SHOTS {"ok":false,"error":"boom"}\nHEADLESS {"ok":true}\n')
    h.finish()
    const result = await handle.done
    expect(result.error?.code).toBe('script_error')
    expect(String(result.error?.root_cause)).toContain('boom')
  })
  it('writes parsed results to out_json on the queued path', async () => {
    const h = harness()
    const outdir = path.join(h.tmp, 'outdir')
    const outJson = path.join(h.tmp, 'result.json')
    fs.mkdirSync(outdir)
    const handle = h.core.headlessJob(job({ script: 'print(1)', outdir, out_json: outJson }))
    h.emit('HEADLESS {"ok":true,"value":42}\n')
    h.finish()
    const result = await handle.done
    expect(result.error).toBeUndefined()
    expect(result.parsed).toEqual({ ok: true, value: 42 })
    expect(fs.existsSync(outJson)).toBe(true)
    expect(JSON.parse(fs.readFileSync(outJson, 'utf8'))).toEqual({ ok: true, value: 42 })
  })
  it('filters noise artifacts unless include_noise is true', async () => {
    const h = harness()
    const run = async (includeNoise: boolean) => {
      const outdir = path.join(h.tmp, includeNoise ? 'noisy' : 'clean')
      fs.mkdirSync(outdir)
      fs.writeFileSync(path.join(outdir, 'keep.txt'), 'keep')
      fs.writeFileSync(path.join(outdir, 'noise.pyc'), 'noise')
      const handle = h.core.headlessJob(
        job({ script: 'print(1)', outdir, include_noise: includeNoise }),
      )
      h.finish()
      return handle.done
    }
    const clean = await run(false)
    const noisy = await run(true)
    expect(clean.artifacts).toContain('keep.txt')
    expect(clean.artifacts).not.toContain('noise.pyc')
    expect(noisy.artifacts).toContain('keep.txt')
    expect(noisy.artifacts).toContain('noise.pyc')
  })
  it('maps timeout, GPU failure, cancel and success distinctly', async () => {
    const timed = harness()
    const timedHandle = timed.core.headlessJob(job({ script: 'print(1)' }))
    timed.finish({ code: null, signal: 'SIGKILL', timedOut: true })
    const timedResult = await timedHandle.done
    expect(timedResult.error?.code).toBe('job_timeout')

    const gpu = harness()
    const gpuHandle = gpu.core.headlessJob(job({ script: 'print(1)', gpu: 'true' }))
    gpu.emit('DSH_GPU {"ok":false,"error":"no gpu"}\n')
    gpu.finish({ code: 0 })
    const gpuResult = await gpuHandle.done
    expect(gpuResult.error?.code).toBe('gpu_required_missing')

    const cancelled = harness()
    const cancelHandle = cancelled.core.headlessJob(job({ script: 'print(1)' }))
    await cancelHandle.cancel()
    expect(cancelled.cancel).toHaveBeenCalledTimes(1)
    cancelled.finish({ code: null, signal: 'SIGKILL', canceled: true })
    const cancelResult = await cancelHandle.done
    expect(cancelResult.exitCode).not.toBe(0)
    expect(cancelResult.error?.code).toBe('job_canceled')

    const ok = harness()
    const okHandle = ok.core.headlessJob(job({ script: 'print(1)' }))
    ok.emit('HEADLESS {"ok":true}\n')
    ok.finish({ code: 0 })
    const okResult = await okHandle.done
    expect(okResult.exitCode).toBe(0)
    expect(okResult.error).toBeUndefined()
  })
  it('maps invalid queued input to invalid_params before spawning', async () => {
    const h = harness()
    const handle = h.core.headlessJob(job({ script: 'print(1)', args: '--bad "unterminated' }))
    expect(h.supervisor.start).not.toHaveBeenCalled()
    const result = await handle.done
    expect(result.exitCode).toBeNull()
    expect(result.error?.code).toBe('invalid_params')
  })
})
