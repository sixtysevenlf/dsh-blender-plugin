import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  HeadlessJobExecutor,
  RenderJobExecutor,
  SpawnJobExecutor,
} from '../../../runtime/services/jobs/executors/index.js'
import type {
  JobExecutionResult,
  JobHandle,
  JobRecord,
} from '../../../runtime/services/jobs/model.js'
import { createProcessSupervisor } from '../../../runtime/capabilities/process-supervisor.js'

const HOME_DIR = vi.hoisted(() => {
  const raw = String(process.env.TEMP || process.env.TMPDIR || '.')
  const base = raw.endsWith('/') || raw.endsWith(String.fromCharCode(92)) ? raw.slice(0, -1) : raw
  const dir = base + '/dsh-jobs-executors-' + String(process.pid)
  process.env.DSH_BLENDER_HOME = dir
  return dir
})
afterAll(() => {
  vi.useRealTimers()
  fs.rmSync(HOME_DIR, { recursive: true, force: true })
})

class FakeChild extends EventEmitter {
  pid: number
  stdout = new PassThrough()
  stderr = new PassThrough()
  killed = false
  constructor(pid: number) {
    super()
    this.pid = pid
  }
  kill(): boolean {
    this.killed = true
    queueMicrotask(() => this.emit('close', null, 'SIGKILL'))
    return true
  }
}
function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-jobs-exec-'))
}
function job(kind: 'render' | 'headless', params: Record<string, unknown> = {}): JobRecord {
  return {
    id: 'job-exec-' + kind,
    kind,
    params: { kind, ...params },
    state: 'assigned',
    priority: 0,
    slot: null,
    owner: { hostId: 'host', dshSessionId: 'dsh', agentId: 'main' },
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
function renderOptions(child: FakeChild) {
  const spawnImpl = (() => child) as unknown as typeof import('node:child_process').spawn
  return {
    blenderExe: 'C:/fake/blender.exe',
    spawnImpl,
    tempRoot: tempDir(),
    supervisor: createProcessSupervisor({
      homeDir: tempDir(),
      spawnImpl,
      preflight: false,
      killTreeImpl: async () => {
        child.kill()
      },
    }),
  }
}
function fakeHandle(over: Partial<JobHandle> = {}): JobHandle {
  const done: JobExecutionResult = { exitCode: null, signal: null, stdout: '', stderr: '' }
  return { pid: 8123, done: Promise.resolve(done), cancel: vi.fn(async () => {}), ...over }
}

describe('jobs executors', () => {
  it('maps a successful render process to exitCode/parsed/artifacts', async () => {
    const child = new FakeChild(8101)
    const executorApi = new RenderJobExecutor(renderOptions(child))
    const outdir = tempDir()
    const handle = executorApi.start(job('render', { outdir, file: 'C:/scene.blend' }))
    expect(handle.pid).toBe(8101)
    child.stdout.write('PASSES_DONE {"ok":true,"frames":1}\n')
    const frame = path.join(outdir, 'frame_0001.png')
    fs.writeFileSync(frame, 'png')
    const future = new Date(Date.now() + 1000)
    fs.utimesSync(frame, future, future)
    child.emit('close', 0, null)
    const result = await handle.done
    expect(result.exitCode).toBe(0)
    expect(result.signal).toBeNull()
    expect(result.parsed).toEqual({ ok: true, frames: 1 })
    expect(result.artifacts).toContain(path.join(outdir, 'frame_0001.png'))
    expect(result.error).toBeUndefined()
  })
  it('delegates the entire headless JobRecord to the shared core and returns its handle unchanged', async () => {
    const seen: JobRecord[] = []
    const handle = fakeHandle({ pid: 8102 })
    const run = vi.fn((j: JobRecord) => {
      seen.push(j)
      return handle
    })
    const executorApi = new HeadlessJobExecutor(run)
    const record = job('headless', {
      script: 'print(1)',
      workdir: 'temp/probe',
      expect: { minNewObjects: 1 },
    })
    const got = executorApi.start(record)
    expect(got).toBe(handle)
    expect(got.pid).toBe(8102)
    expect(got.done).toBe(handle.done)
    expect(run).toHaveBeenCalledTimes(1)
    expect(seen[0]).toBe(record)
    expect(seen[0]?.params).toMatchObject({ workdir: 'temp/probe', expect: { minNewObjects: 1 } })
  })
  it('does not hide structured errors or cancellation returned through the core handle', async () => {
    const cancel = vi.fn(async () => {})
    const done: Promise<JobExecutionResult> = Promise.resolve({
      exitCode: 0,
      signal: null,
      stdout: 'fail',
      stderr: '',
      error: { code: 'expect_failed' } as never,
    })
    const handle = fakeHandle({ done, cancel })
    const executorApi = new HeadlessJobExecutor(() => handle)
    const got = executorApi.start(job('headless'))
    expect((await got.done).error?.code).toBe('expect_failed')
    await got.cancel()
    expect(cancel).toHaveBeenCalledTimes(1)
  })
  it('forwards cancellation to the injected handle and keeps the canceled result non-success', async () => {
    const cancel = vi.fn(async () => {})
    const done: Promise<JobExecutionResult> = Promise.resolve({
      exitCode: null,
      signal: 'SIGKILL',
      stdout: '',
      stderr: 'canceled',
      error: {
        stage: 'spawn',
        code: 'job_canceled',
        rootCause: 'headless job was canceled',
        fix: 'resubmit',
        fallback: { kind: 'unavailable', summary: 'canceled' },
        evidence: {},
      } as never,
    })
    const handle = fakeHandle({ done, cancel })
    const executorApi = new HeadlessJobExecutor(() => handle)
    const got = executorApi.start(job('headless'))
    await got.cancel()
    expect(cancel).toHaveBeenCalledTimes(1)
    const result = await got.done
    expect(result.exitCode).toBeNull()
    expect(result.error?.code).toBe('job_canceled')
  })
  it('dispatches by kind, requires a headless core adapter, and rejects the wrong kind', () => {
    const child = new FakeChild(8104)
    const opts = renderOptions(child)
    expect(() => new SpawnJobExecutor(opts).start(job('headless'))).toThrow(/headlessRun/)
    const headlessRun = vi.fn(() => fakeHandle({ pid: 8104 }))
    const composite = new SpawnJobExecutor({ ...opts, headlessRun })
    expect(composite.start(job('headless')).pid).toBe(8104)
    expect(headlessRun).toHaveBeenCalledTimes(1)
    expect(() => new RenderJobExecutor(opts).start(job('headless'))).toThrow(/render jobs/)
    expect(() => new HeadlessJobExecutor(headlessRun).start(job('render'))).toThrow(/headless jobs/)
  })
})
