/**
 * Controlled real HTTP/queue integration for headless script failures (task 1.51).
 *
 * No real Blender process is started: the real app, /job HTTP surface, JobQueue,
 * HeadlessJobExecutor and canonical headless run core are wired together, while a
 * fake ProcessSupervisor injects the process outcomes the real Blender binary would
 * produce (exit code 2 + traceback, success, caught traceback, generic nonzero,
 * timeout). The real-Blender acceptance lives in tests/e2e/headless-script-failure.mjs.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../../../runtime/app.js'
import { createRuntimeEnv } from '../../../../runtime/app-context.js'
import { createHeadlessRun } from '../../../../runtime/execution/headless/index.js'
import type { HeadlessDeps } from '../../../../runtime/execution/headless/types.js'
import type { ProcessResult } from '../../../../runtime/capabilities/process-supervisor.js'
import { HeadlessJobExecutor } from '../../../../runtime/services/jobs/executors/headless.js'
import { JobQueue } from '../../../../runtime/services/jobs/queue.js'
import { JobStore } from '../../../../runtime/services/jobs/store.js'

const headers = {
  'x-dsh-host-id': 'host-headless-script',
  'x-dsh-session-id': 'dsh-headless-script',
  'x-dsh-agent-id': 'agent-main',
  'x-dsh-agent-role': 'main',
}

interface PendingSpec {
  env?: Record<string, string | undefined>
  onStdout?: (text: string) => void
  onStderr?: (text: string) => void
}

interface PendingRun {
  finish: (over?: Partial<ProcessResult>) => void
}

const runs = new Map<string, PendingRun>()
let nextPid = 9600

function fakeSupervisor() {
  return {
    start(spec: PendingSpec) {
      const runId = String(spec.env?.DSH_RUN_ID || '')
      let resolveDone!: (result: ProcessResult) => void
      const done = new Promise<ProcessResult>((resolve) => {
        resolveDone = resolve
      })
      const finish = (over: Partial<ProcessResult> = {}): void => {
        if (!runs.has(runId)) return
        runs.delete(runId)
        const stdout = String(over.stdout ?? '')
        const stderr = String(over.stderr ?? '')
        if (stdout) spec.onStdout?.(stdout)
        if (stderr) spec.onStderr?.(stderr)
        resolveDone({
          code: 0,
          signal: null,
          timedOut: false,
          canceled: false,
          stdout,
          stderr,
          failure: null,
          ...over,
        })
      }
      runs.set(runId, { finish })
      return {
        pid: nextPid++,
        done,
        cancel: async () => {
          finish({ code: null, signal: 'SIGKILL', canceled: true })
        },
        spawnFailure: Promise.resolve(null),
      }
    },
  }
}

function finishRun(runId: string, over: Partial<ProcessResult> = {}): void {
  const pending = runs.get(runId)
  if (!pending) throw new Error('no pending run for ' + runId)
  pending.finish(over)
}

const engine = {
  addon: {},
  status: async () => ({ jobs: [], runs: [], ledger: { writable: true } }),
  doctor: async () => ({ kind: 'ok' }),
  metrics: () => ({ calls: 0 }),
  renderFlag: () => ({ present: false }),
  sceneEpoch: async () => 'epoch',
  frame: async () => ({ png: Buffer.alloc(0), ms: 1, hash: 'h' }),
  frameArea: async () => ({ png: Buffer.alloc(0), ms: 1, hash: 'h' }),
  act: async () => ({ ok: true }),
  commands: async () => ({ total: 0, available: [] }),
  cmd: async () => ({ pong: true }),
  loopStart: async () => ({ ok: true }),
  loopStatus: async () => ({ ok: true }),
  loopStop: async () => ({ ok: true }),
  loopBench: async () => ({ ok: true }),
  loopBoard: async () => ({ ok: true }),
  loopExport: async () => ({ ok: true }),
  loopHelp: async () => ({ ok: true }),
  perf: async () => ({ ok: true }),
  opt: async () => ({ ok: true }),
  view: async () => ({ png: Buffer.alloc(0), meta: {} }),
  headless: async () => ({ ok: true }),
  plan: async () => ({ ok: true }),
  worker: { status: async () => ({ ok: true }) },
  txn: async () => ({ ok: true }),
  preset: async () => ({ ok: true }),
  hostSceneItems: async () => ({ objects: [], materials: [], collections: [] }),
  start: async () => ({ ok: true }),
  stop: async () => ({ ok: true }),
  protocol: async () => ({ ok: true }),
}

const artifactRoot = path.resolve(
  process.cwd(),
  'temp',
  'test-artifacts',
  'headless-script-failure-http-' + String(process.pid),
)
let app: ReturnType<typeof createApp>
let queue: JobQueue
let base = ''

async function postJob(body: Record<string, unknown>): Promise<any> {
  const response = await fetch(base + '/job', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  const raw = await response.text()
  const lines = raw
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  expect(response.status).toBe(200)
  return lines[lines.length - 1]
}

async function startJob(params: Record<string, unknown>): Promise<string> {
  const started = await postJob({ op: 'start', kind: 'headless', timeout_ms: 120000, ...params })
  expect(started.ok).toBe(true)
  return String(started.job.id)
}

beforeAll(async () => {
  const workDir = path.join(artifactRoot, 'work')
  const home = path.join(artifactRoot, 'home')
  fs.mkdirSync(path.join(home, 'queue'), { recursive: true })
  fs.mkdirSync(workDir, { recursive: true })
  const previousWork = process.env.DSH_BLENDER_WORKDIR
  const previousHome = process.env.DSH_BLENDER_HOME
  process.env.DSH_BLENDER_WORKDIR = workDir
  process.env.DSH_BLENDER_HOME = home
  const runtimeEnv = createRuntimeEnv()
  if (previousWork === undefined) delete process.env.DSH_BLENDER_WORKDIR
  else process.env.DSH_BLENDER_WORKDIR = previousWork
  if (previousHome === undefined) delete process.env.DSH_BLENDER_HOME
  else process.env.DSH_BLENDER_HOME = previousHome

  const deps = {
    kernelBootstrap: 'K = 1',
    paths: runtimeEnv.paths,
    blenderExe: 'C:/fake/blender.exe',
    HERE: artifactRoot,
    LEDGER: path.join(artifactRoot, 'ledger.jsonl'),
    SESSION_NAME: 'headless-script-failure-it',
    dumpResult: () => ({ path: path.join(artifactRoot, 'result.json'), bytes: 12 }),
    ledgerAppend: () => {},
    metrics: { headlessRuns: 0 },
    pyImportExpr: (addr: string) => 'import ' + addr,
    readScriptPath: (p: unknown) => ({
      win: path.resolve(String(p)),
      wsl: path.resolve(String(p)),
    }),
    supervisor: fakeSupervisor(),
  } as unknown as HeadlessDeps
  const core = createHeadlessRun(deps)
  const store = new JobStore({
    homeDir: home,
    queueFile: path.join(home, 'queue', 'queue.json'),
  })
  await store.load()
  queue = new JobQueue({
    executor: new HeadlessJobExecutor((job) => core.headlessJob(job)),
    store,
  })
  app = createApp({
    runtimeEnv,
    engine: engine as never,
    jobQueue: queue as never,
    addonGateway: { gatewayId: 'gw-headless-script', attach: () => {}, close: () => {} } as never,
    addonClient: { instances: [], send: async () => ({}), onEvent: () => {} } as never,
    port: 0,
    host: '127.0.0.1',
    homeLayout: { ok: true } as never,
  })
  const started = await app.start()
  if (!started.ok) throw new Error('headless script failure app failed to start')
  base = 'http://127.0.0.1:' + String(app.port)
})

afterAll(() => {
  try {
    app.stop()
  } catch {
    /* best effort */
  }
  fs.rmSync(artifactRoot, { recursive: true, force: true, maxRetries: 50, retryDelay: 10 })
})

describe('controlled real HTTP/queue headless script failures', () => {
  it('reports an uncaught Python failure from exit code 2 in wait and collect', async () => {
    const outdir = path.join(artifactRoot, 'work', 'uncaught-out')
    fs.mkdirSync(outdir, { recursive: true })
    const id = await startJob({
      run_id: 'it-uncaught',
      script: 'raise RuntimeError("boom")',
      outdir,
    })
    finishRun('it-uncaught', {
      code: 2,
      stdout: 'before-boom\n',
      stderr:
        'Traceback (most recent call last):\n' +
        '  File "dsh_headless.py", line 1, in <module>\n' +
        'RuntimeError: HEADLESS_BOOM\n\n' +
        "Error: script failed, file: 'dsh_headless.py', exiting.\n",
    })
    const waited = await postJob({ op: 'wait', id, timeout_ms: 5000 })
    expect(waited.ok).toBe(true)
    expect(waited.waitTimedOut).toBe(false)
    expect(waited.job.state).toBe('failed')
    expect(waited.job.result?.exitCode).toBe(2)
    expect(waited.job.error?.code).toBe('script_error')
    expect(String(waited.job.error?.root_cause || '')).toContain('RuntimeError: HEADLESS_BOOM')

    const collected = await postJob({ op: 'collect', id, tail: 8000 })
    expect(collected.ok).toBe(true)
    expect(collected.job.state).toBe('failed')
    expect(collected.job.error?.code).toBe('script_error')
    expect(String(collected.job.logs.stdout || '')).not.toContain('script-end')
    expect(String(collected.job.logs.stdout || '')).not.toContain('"name": "done"')
    expect(String(collected.job.logs.stderr || '')).toContain('RuntimeError: HEADLESS_BOOM')
  })

  it('completes a normal script with exit code 0', async () => {
    const outdir = path.join(artifactRoot, 'work', 'normal-out')
    fs.mkdirSync(outdir, { recursive: true })
    const id = await startJob({ run_id: 'it-normal', script: 'print("hello")', outdir })
    finishRun('it-normal', {
      code: 0,
      stdout:
        'DSH_STAGE {"name": "script-end"}\n' +
        'DSH_STAGE {"name": "done"}\n' +
        'HEADLESS {"ok":true,"probe":"normal"}\n',
    })
    const waited = await postJob({ op: 'wait', id, timeout_ms: 5000 })
    expect(waited.job.state).toBe('completed')
    expect(waited.job.result?.exitCode).toBe(0)
    expect(waited.job.result?.parsed).toEqual({ ok: true, probe: 'normal' })
    expect(waited.job.error).toBeNull()
    const collected = await postJob({ op: 'collect', id, tail: 4000 })
    expect(collected.job.state).toBe('completed')
    expect(collected.job.error).toBeNull()
  })

  it('completes scripts with caught exceptions and ordinary Traceback logs', async () => {
    const outdir = path.join(artifactRoot, 'work', 'caught-out')
    fs.mkdirSync(outdir, { recursive: true })
    const id = await startJob({ run_id: 'it-caught', script: 'print("caught")', outdir })
    finishRun('it-caught', {
      code: 0,
      stdout:
        'DSH_STAGE {"name": "script-end"}\n' +
        'DSH_STAGE {"name": "done"}\n' +
        'HEADLESS {"ok":true}\n',
      stderr:
        'Traceback (most recent call last):\n' +
        '  File "script.py", line 3, in <module>\n' +
        'ValueError: caught-boom\n',
    })
    const waited = await postJob({ op: 'wait', id, timeout_ms: 5000 })
    expect(waited.job.state).toBe('completed')
    expect(waited.job.result?.exitCode).toBe(0)
    expect(waited.job.result?.parsed).toEqual({ ok: true })
    expect(waited.job.error).toBeNull()
    const collected = await postJob({ op: 'collect', id, tail: 8000 })
    expect(collected.job.state).toBe('completed')
    expect(String(collected.job.logs.stderr || '')).toContain('ValueError: caught-boom')
    expect(collected.job.error).toBeNull()
  })

  it('keeps generic nonzero exits on the existing job_exit_nonzero queue path', async () => {
    const outdir = path.join(artifactRoot, 'work', 'nonzero-out')
    fs.mkdirSync(outdir, { recursive: true })
    const id = await startJob({ run_id: 'it-nonzero', script: 'print("crash")', outdir })
    finishRun('it-nonzero', { code: 3, stderr: 'Blender crashed\n' })
    const waited = await postJob({ op: 'wait', id, timeout_ms: 5000 })
    expect(waited.job.state).toBe('failed')
    expect(waited.job.result?.exitCode).toBe(3)
    expect(waited.job.error?.code).toBe('job_exit_nonzero')
    const collected = await postJob({ op: 'collect', id, tail: 4000 })
    expect(collected.job.state).toBe('failed')
    expect(collected.job.error?.code).toBe('job_exit_nonzero')
  })

  it('maps a timed-out run to job_timeout in wait and collect', async () => {
    const outdir = path.join(artifactRoot, 'work', 'timeout-out')
    fs.mkdirSync(outdir, { recursive: true })
    const id = await startJob({ run_id: 'it-timeout', script: 'print("slow")', outdir })
    finishRun('it-timeout', { code: null, signal: 'SIGKILL', timedOut: true })
    const waited = await postJob({ op: 'wait', id, timeout_ms: 5000 })
    expect(waited.job.state).toBe('failed')
    expect(waited.job.error?.code).toBe('job_timeout')
    const collected = await postJob({ op: 'collect', id, tail: 4000 })
    expect(collected.job.state).toBe('failed')
    expect(collected.job.error?.code).toBe('job_timeout')
  })
})
