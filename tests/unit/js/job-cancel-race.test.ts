/**
 * alpha-2c S0 characterization: cancel vs. promotion ordering.
 *
 * The queue writes `canceled` synchronously, but a render with a cache plan
 * completes asynchronously through `promote()`. These three orderings pin what
 * the current queue does so the new service can be compared against it:
 *
 *   1. cancel arrives before the result is promoted;
 *   2. the promote settles before cancel is requested;
 *   3. cancel arrives while `promote()` is still in flight (known defect: the
 *      late promote overwrites `canceled` with `completed`).
 *
 * No sleeps: the executor and the cache promotion are deferred by hand.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JobQueue } from '../../../runtime/core/queue/manager.js'
import { MemoryJobStore } from '../../../runtime/core/queue/store.js'
import { RenderCache } from '../../../runtime/core/queue/render-cache.js'
import type { PromoteResult } from '../../../runtime/core/queue/render-cache.js'
import type { JobExecutor, JobHandle, JobRecord } from '../../../runtime/core/queue/types.js'
import type { CallerIdentity } from '../../../runtime/core/sessions/types.js'

const caller: CallerIdentity = {
  hostId: 'host-race',
  dshSessionId: 'dsh-race',
  agentId: 'agent-main',
  role: 'main',
}

interface PendingStart {
  job: JobRecord
  resolveDone: (code: number) => void
  cancel: ReturnType<typeof vi.fn>
}

class DeferredExecutor implements JobExecutor {
  readonly starts: PendingStart[] = []
  start(job: JobRecord): JobHandle {
    let resolve!: (code: number) => void
    const done = new Promise<Awaited<JobHandle['done']>>((r) => {
      resolve = (code) => r({ exitCode: code, signal: null, stdout: '', stderr: '' })
    })
    const cancel = vi.fn()
    this.starts.push({ job, resolveDone: resolve, cancel })
    return { pid: 2000 + this.starts.length, done, cancel }
  }
}

function deferredPromote() {
  let resolve!: (result: PromoteResult) => void
  const promise = new Promise<PromoteResult>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()?.()
  vi.restoreAllMocks()
})

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cancel-race-'))
  const scene = path.join(home, 'scene.blend')
  fs.writeFileSync(scene, 'BLENDER-race-fixture')
  const cache = new RenderCache({ home })
  const promote = deferredPromote()
  vi.spyOn(cache, 'promoteJob').mockReturnValue(promote.promise)
  const executor = new DeferredExecutor()
  const store = new MemoryJobStore()
  let id = 0
  const queue = new JobQueue({
    executor,
    store,
    renderCache: cache,
    id: () => 'job-race-' + ++id,
    now: () => 1000 + id,
  })
  cleanups.push(() => fs.rmSync(home, { recursive: true, force: true }))
  const submit = () =>
    queue.submit(caller, {
      kind: 'render',
      file: scene,
      frames: [1, 1],
      resolution: [8, 8],
      passes: ['beauty'],
    })
  return { queue, executor, cache, promote, submit }
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

describe('job cancel/promote characterization', () => {
  it('cancel first: a canceled job stays canceled when the executor result lands late', async () => {
    const { queue, executor, submit } = setup()
    const job = submit()
    expect(queue.status(job.id)?.state).toBe('running')
    const canceled = queue.cancel(caller, job.id)
    expect(canceled.canceled).toBe(true)
    expect(queue.status(job.id)?.state).toBe('canceled')
    executor.starts[0].resolveDone(0)
    await flush()
    expect(queue.status(job.id)?.state).toBe('canceled')
    expect(executor.starts[0].cancel).toHaveBeenCalledTimes(1)
  })

  it('promote first: cancel after completion is an idempotent alreadyFinished result', async () => {
    const { queue, executor, promote, submit } = setup()
    const job = submit()
    executor.starts[0].resolveDone(0)
    await flush()
    promote.resolve({ ok: false, artifacts: [], entries: 0, skipped: 'no_cache', frames: [] })
    await flush()
    expect(queue.status(job.id)?.state).toBe('completed')
    const canceled = queue.cancel(caller, job.id)
    expect(canceled.alreadyFinished).toBe(true)
    expect(canceled.canceled).toBe(false)
    expect(queue.status(job.id)?.state).toBe('completed')
  })

  // Known defect in runtime/core/queue/manager.ts: `promote().then` writes
  // `completed` without re-checking the state, so it overwrites `canceled`.
  // Task 2.4 makes this test pass (and removes `it.fails`).
  it.fails('cancel during promote: a late promote result must not overwrite canceled', async () => {
    const { queue, executor, promote, submit } = setup()
    const job = submit()
    executor.starts[0].resolveDone(0)
    await flush()
    expect(queue.status(job.id)?.state).toBe('running')
    const canceled = queue.cancel(caller, job.id)
    expect(canceled.canceled).toBe(true)
    expect(queue.status(job.id)?.state).toBe('canceled')
    promote.resolve({ ok: false, artifacts: [], entries: 0, skipped: 'no_cache', frames: [] })
    await flush()
    expect(queue.status(job.id)?.state).toBe('canceled')
  })
})
