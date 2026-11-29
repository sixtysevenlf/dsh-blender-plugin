/**
 * alpha-2c 2.4: cancel/promotion ordering against the new services/jobs queue.
 *
 * The seven scenarios pin the full contract: queued/assigned rows cancel
 * without a handle, a running cancel wins against finish and promote, the
 * watchdog force-kills and reports `failed(cancel_timeout)` when killing raised
 * an error, and an unconfirmable process tree leaves the job running.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JobStore } from '../../../runtime/services/jobs/store.js'
import { JobQueue, QueueError } from '../../../runtime/services/jobs/queue.js'
import { RenderCache } from '../../../runtime/services/jobs/cache.js'
import type { PromoteResult } from '../../../runtime/services/jobs/cache.js'
import type { JobExecutor, JobHandle, JobRecord } from '../../../runtime/services/jobs/model.js'
import type { CallerIdentity } from '../../../runtime/core/sessions/types.js'

const caller: CallerIdentity = {
  hostId: 'host-race',
  dshSessionId: 'dsh-race',
  agentId: 'agent-main',
  role: 'main',
}

const roots: string[] = []
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
  vi.useRealTimers()
  vi.restoreAllMocks()
})

interface PendingStart {
  job: JobRecord
  resolveDone: (code: number | null) => void
  cancel: ReturnType<typeof vi.fn>
}

class DeferredExecutor implements JobExecutor {
  readonly starts: PendingStart[] = []
  cancelImpl: (() => Promise<void>) | null = null
  start(job: JobRecord): JobHandle {
    let resolve!: (code: number | null) => void
    const done = new Promise<Awaited<JobHandle['done']>>((r) => {
      resolve = (code) =>
        r({ exitCode: code, signal: code === null ? 'SIGKILL' : null, stdout: '', stderr: '' })
    })
    const cancel = vi.fn(async () => {
      if (this.cancelImpl) await this.cancelImpl()
      else resolve(null)
    })
    this.starts.push({ job, resolveDone: resolve, cancel })
    return { pid: 2000 + this.starts.length, done, cancel }
  }
}

function setup(over: { cache?: boolean } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-jobs-race-'))
  roots.push(home)
  let id = 0
  const store = new JobStore({
    homeDir: home,
    queueFile: path.join(home, 'queue', 'queue.json'),
    id: () => 'job-race-' + String(++id),
    now: () => 1000 + id,
  })
  let cache: RenderCache | null = null
  let promote: { promise: Promise<PromoteResult>; resolve: (r: PromoteResult) => void } | null =
    null
  if (over.cache) {
    cache = new RenderCache({ home })
    let resolvePromote!: (r: PromoteResult) => void
    promote = {
      promise: new Promise<PromoteResult>((r) => {
        resolvePromote = r
      }),
      resolve: resolvePromote,
    }
    vi.spyOn(cache, 'promoteJob').mockReturnValue(promote.promise)
  }
  const executor = new DeferredExecutor()
  const queue = new JobQueue({ executor, store, renderCache: cache, now: () => 1000 + id })
  const scene = path.join(home, 'scene.blend')
  fs.writeFileSync(scene, 'BLENDER-race-fixture')
  return { home, store, executor, queue, cache, promote, scene }
}

function assignedRecord(id: string, home: string): JobRecord {
  return {
    id,
    kind: 'headless',
    params: { kind: 'headless' },
    state: 'assigned',
    priority: 0,
    slot: 'cpu',
    owner: { hostId: 'host-race', dshSessionId: 'dsh-race', agentId: 'agent-main' },
    createdAt: 1,
    updatedAt: 1,
    assignedAt: 1,
    startedAt: null,
    finishedAt: null,
    pid: 4242,
    decision: null,
    result: null,
    artifacts: [],
    logs: { stdout: '', stderr: '' },
    error: null,
    events: [],
    tempDir: path.join(home, 'staging'),
  }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const render = (scene: string) => ({
  kind: 'render',
  file: scene,
  frames: [1, 1],
  resolution: [8, 8],
  passes: ['beauty'],
})

describe('job cancel contract', () => {
  it('cancels queued and assigned rows without a handle', async () => {
    const { queue, store, home, scene } = setup()
    queue.submit(caller, render(scene))
    const queued = queue.submit(caller, render(scene))
    expect(queued.state).toBe('queued')
    const canceledQueued = await queue.cancel(caller, queued.id)
    expect(canceledQueued.job.state).toBe('canceled')
    expect(canceledQueued.canceled).toBe(true)

    store.put(assignedRecord('job-assigned', home))
    const canceledAssigned = await store.cancel('job-assigned', caller)
    expect(canceledAssigned.state).toBe('canceled')
    expect(canceledAssigned.slot).toBeNull()
    expect(canceledAssigned.pid).toBeNull()
    expect(canceledAssigned.tempDir).toBeNull()
  })

  it('cancel first: a running job stays canceled when the executor result lands late', async () => {
    const { queue, executor, scene } = setup()
    const job = queue.submit(caller, { kind: 'headless', script: 'print(1)' })
    expect(job.state).toBe('running')
    const canceled = await queue.cancel(caller, job.id)
    expect(canceled.canceled).toBe(true)
    expect(queue.status(job.id)?.state).toBe('canceled')
    executor.starts[0].resolveDone(0)
    await flush()
    expect(queue.status(job.id)?.state).toBe('canceled')
    expect(executor.starts[0].cancel).toHaveBeenCalledTimes(1)
    void scene
  })

  it('promote first: cancel after completion is alreadyFinished', async () => {
    const { queue, executor, promote, scene } = setup({ cache: true })
    const job = queue.submit(caller, render(scene))
    executor.starts[0].resolveDone(0)
    await flush()
    promote!.resolve({ ok: false, artifacts: [], entries: 0, skipped: 'no_cache', frames: [] })
    await flush()
    expect(queue.status(job.id)?.state).toBe('completed')
    const canceled = await queue.cancel(caller, job.id)
    expect(canceled.alreadyFinished).toBe(true)
    expect(canceled.canceled).toBe(false)
    expect(queue.status(job.id)?.state).toBe('completed')
  })

  it('cancel during promote: a late promote result must not overwrite canceled', async () => {
    const { queue, executor, promote, scene } = setup({ cache: true })
    const job = queue.submit(caller, render(scene))
    executor.starts[0].resolveDone(0)
    await flush()
    expect(queue.status(job.id)?.state).toBe('running')
    const canceled = await queue.cancel(caller, job.id)
    expect(canceled.canceled).toBe(true)
    expect(queue.status(job.id)?.state).toBe('canceled')
    promote!.resolve({ ok: false, artifacts: [], entries: 0, skipped: 'no_cache', frames: [] })
    await flush()
    expect(queue.status(job.id)?.state).toBe('canceled')
  })

  it('timeout: the watchdog force-kills and records failed(cancel_timeout)', async () => {
    vi.useFakeTimers()
    const { queue, executor, scene } = setup()
    const job = queue.submit(caller, { kind: 'headless', script: 'print(1)' })
    let calls = 0
    executor.cancelImpl = async () => {
      calls += 1
      if (calls === 1) await new Promise<void>(() => {})
      executor.starts[0].resolveDone(null)
    }
    const pending = queue.cancel(caller, job.id)
    await vi.advanceTimersByTimeAsync(16000)
    const canceled = await pending
    expect(calls).toBe(2)
    expect(canceled.canceled).toBe(false)
    expect(canceled.job.state).toBe('failed')
    expect(canceled.job.error?.code).toBe('job_execution_failed')
    expect(canceled.job.error?.evidence.reason).toBe('cancel_timeout')
    void scene
  })

  it('writes failed(cancel_timeout) when the kill raised but the tree is gone', async () => {
    const { queue, executor, scene } = setup()
    const job = queue.submit(caller, { kind: 'headless', script: 'print(1)' })
    executor.cancelImpl = async () => {
      executor.starts[0].resolveDone(null)
      throw new Error('taskkill failed')
    }
    const canceled = await queue.cancel(caller, job.id)
    expect(canceled.job.state).toBe('failed')
    expect(canceled.job.error?.evidence.reason).toBe('cancel_timeout')
    void scene
  })

  it('unconfirmable: cancel throws a structured failure and the job stays running', async () => {
    vi.useFakeTimers()
    const { queue, executor, scene } = setup()
    const job = queue.submit(caller, { kind: 'headless', script: 'print(1)' })
    executor.cancelImpl = async () => {
      await new Promise<void>(() => {})
    }
    const pending = queue.cancel(caller, job.id)
    const assertion = expect(pending).rejects.toMatchObject({
      failure: { code: 'job_execution_failed' },
    })
    await vi.advanceTimersByTimeAsync(16000)
    await assertion
    await expect(pending).rejects.toBeInstanceOf(QueueError)
    expect(queue.status(job.id)?.state).toBe('running')
    expect(queue.status(job.id)?.error).toBeNull()
    void scene
  })
})
