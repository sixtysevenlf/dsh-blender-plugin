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
import type { JobRecord } from '../../../runtime/services/jobs/model.js'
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

function executor(kind: 'render' | 'headless', child: FakeChild) {
  const spawnImpl = (() => child) as unknown as typeof import('node:child_process').spawn
  const opts = {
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
  return kind === 'render' ? new RenderJobExecutor(opts) : new HeadlessJobExecutor(opts)
}

describe('jobs executors', () => {
  it('maps a successful render process to exitCode/parsed/artifacts', async () => {
    const child = new FakeChild(8101)
    const executorApi = executor('render', child)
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

  it('maps a headless result and keeps stderr on a non-zero exit', async () => {
    const child = new FakeChild(8102)
    const executorApi = executor('headless', child)
    const handle = executorApi.start(job('headless', { script: 'print(1)' }))
    child.stdout.write('HEADLESS {"ok":true,"value":7}\n')
    child.stderr.write('boom\n')
    child.emit('close', 3, null)
    const result = await handle.done
    expect(result.exitCode).toBe(3)
    expect(result.parsed).toEqual({ ok: true, value: 7 })
    expect(result.stderr).toContain('boom')
  })

  it('maps a supervisor timeout to job_timeout and kills the child', async () => {
    vi.useFakeTimers()
    const child = new FakeChild(8103)
    const executorApi = executor('headless', child)
    const handle = executorApi.start(job('headless', { script: 'print(1)', timeout_ms: 1000 }))
    await vi.advanceTimersByTimeAsync(1000)
    const result = await handle.done
    expect(child.killed).toBe(true)
    expect(result.exitCode).toBeNull()
    expect(result.error).toMatchObject({ code: 'job_timeout' })
  })

  it('dispatches by kind and rejects a job given to the wrong executor', () => {
    const child = new FakeChild(8104)
    const spawnImpl = (() => child) as unknown as typeof import('node:child_process').spawn
    const composite = new SpawnJobExecutor({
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
    })
    expect(() => composite.start(job('render', { outdir: tempDir() }))).not.toThrow()
    expect(() => executor('render', child).start(job('headless'))).toThrow(/render jobs/)
    expect(() => executor('headless', child).start(job('render'))).toThrow(/headless jobs/)
  })
})
