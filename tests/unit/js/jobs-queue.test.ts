/**
 * alpha-2c 2.3: the new queue keeps the 64/1/2/8 admission policy, FIFO within
 * a priority band, the owner quota, the list filters and restart recovery.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { JobStore } from '../../../runtime/services/jobs/store.js'
import { JobQueue, QueueError } from '../../../runtime/services/jobs/queue.js'
import type { JobExecutor, JobHandle, JobRecord } from '../../../runtime/services/jobs/model.js'
import type { CallerIdentity } from '../../../runtime/core/sessions/types.js'

const main = (over: Partial<CallerIdentity> = {}): CallerIdentity => ({
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main',
  ...over,
})
const sub = (over: Partial<CallerIdentity> = {}): CallerIdentity => ({
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-sub',
  parentAgentId: 'agent-main',
  role: 'subagent',
  ...over,
})
const other = (): CallerIdentity => ({
  hostId: 'host-a',
  dshSessionId: 'dsh-2',
  agentId: 'agent-other',
  role: 'main',
})

interface Start {
  job: JobRecord
  resolve: (r: Awaited<JobHandle['done']>) => void
  cancel: ReturnType<typeof vi.fn>
}

class FakeExecutor implements JobExecutor {
  starts: Start[] = []
  start(job: JobRecord): JobHandle {
    let resolve!: Start['resolve']
    const done = new Promise<Awaited<JobHandle['done']>>((r) => {
      resolve = r
    })
    const cancel = vi.fn(async () => {
      resolve({ exitCode: null, signal: 'SIGKILL', stdout: '', stderr: '' })
    })
    this.starts.push({ job, resolve, cancel })
    return { pid: 1000 + this.starts.length, done, cancel }
  }
  finish(index = 0, exitCode = 0): void {
    this.starts[index].resolve({ exitCode, signal: null, stdout: 'ok', stderr: '' })
  }
}

const roots: string[] = []
afterEach(() => {
  while (roots.length) fs.rmSync(roots.pop()!, { recursive: true, force: true })
  vi.useRealTimers()
})

function setup(over: { capacity?: Record<string, number>; reserved?: number } = {}): {
  queue: JobQueue
  executor: FakeExecutor
  store: JobStore
  queueFile: string
} {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-jobs-queue-'))
  roots.push(home)
  const queueFile = path.join(home, 'queue', 'queue.json')
  let id = 0
  const now = () => 1000 + id * 10
  const store = new JobStore({
    homeDir: home,
    queueFile,
    id: () => 'job-' + String(++id),
    now,
  })
  const executor = new FakeExecutor()
  const queue = new JobQueue({
    executor,
    store,
    capacity: over.capacity,
    reservedGpu: () => over.reserved || 0,
    now,
  })
  return { queue, executor, store, queueFile }
}

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

describe('jobs queue admission', () => {
  it('submit returns one job id immediately and uses it for later operations', async () => {
    const { queue, executor, store } = setup()
    const job = queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    expect(job.id).toMatch(/^job-/)
    expect(job.state).toBe('running')
    expect(executor.starts).toHaveLength(1)
    expect(queue.status(job.id)?.id).toBe(job.id)
    expect(queue.list().map((j) => j.id)).toEqual([job.id])
    expect(store.get(job.id)?.events.map((e) => e.to)).toEqual(['queued', 'assigned', 'running'])
  })

  it('rejects a render script and an unknown kind', () => {
    const { queue } = setup()
    expect(() => queue.submit(main(), { kind: 'render', script: 'print(1)' })).toThrow(QueueError)
    expect(() => queue.submit(main(), { kind: 'other' })).toThrow(QueueError)
  })

  it('does not oversell the GPU slot, while headless uses a CPU slot', async () => {
    const { queue, executor } = setup()
    const first = queue.submit(main(), { kind: 'render', file: 'a.blend', frames: '1' })
    const second = queue.submit(main(), { kind: 'render', file: 'b.blend', frames: '1' })
    const cpu = queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    expect(executor.starts).toHaveLength(2)
    expect(queue.status(first.id)?.state).toBe('running')
    expect(queue.status(second.id)?.state).toBe('queued')
    expect(queue.status(cpu.id)?.state).toBe('running')
    executor.finish(0)
    await flush()
    expect(queue.status(second.id)?.state).toBe('running')
    expect(queue.perf().slots).toMatchObject({
      gpu: { used: 1, total: 1 },
      cpu: { used: 1, total: 2 },
    })
  })

  it('rejects a full pending queue with QUEUE_FULL instead of waiting', () => {
    const { queue } = setup({ capacity: { pending: 2 } })
    queue.submit(main(), { kind: 'render', file: 'a.blend' })
    queue.submit(main(), { kind: 'render', file: 'b.blend' })
    const t0 = performance.now()
    try {
      queue.submit(main(), { kind: 'render', file: 'c.blend' })
      throw new Error('expected queue full')
    } catch (e) {
      const elapsedMs = performance.now() - t0
      expect(e).toBeInstanceOf(QueueError)
      expect((e as QueueError).failure.code).toBe('QUEUE_FULL')
      expect((e as QueueError).failure.evidence.limit).toBe(2)
      expect(elapsedMs).toBeLessThan(100)
    }
  })

  it('records every transition and keeps terminal states immutable', async () => {
    const { queue, executor } = setup()
    const job = queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    executor.finish(0)
    await flush()
    const done = queue.status(job.id)
    expect(done?.state).toBe('completed')
    expect(done?.events.map((e) => e.to)).toEqual(['queued', 'assigned', 'running', 'completed'])
    executor.starts[0].resolve({ exitCode: 7, signal: null, stdout: '', stderr: '' })
    await flush()
    expect(queue.status(job.id)?.state).toBe('completed')
  })

  it('marks assigned/running rows failed after a Gateway restart and never replays them', async () => {
    const first = setup()
    const job = first.queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    expect(first.queue.status(job.id)?.state).toBe('running')
    // A second store over the same snapshot is what a restarted Gateway sees.
    const store = new JobStore({
      homeDir: path.dirname(path.dirname(first.queueFile)),
      queueFile: first.queueFile,
      id: () => 'job-next',
      now: () => 5000,
    })
    const executor = new FakeExecutor()
    const restarted = new JobQueue({ executor, store, now: () => 5000 })
    const restored = restarted.status(job.id)
    expect(restored?.state).toBe('failed')
    expect(restored?.error?.code).toBe('gateway_restart')
    expect(restored?.pid).toBeNull()
    expect(restored?.slot).toBeNull()
    expect(executor.starts).toHaveLength(0)
  })

  it('cancels a running job once and keeps the canceled state', async () => {
    const { queue, executor } = setup()
    const job = queue.submit(main(), { kind: 'render', file: 'a.blend' })
    const first = await queue.cancel(main(), job.id)
    expect(first.canceled).toBe(true)
    expect(queue.status(job.id)?.state).toBe('canceled')
    expect(executor.starts[0].cancel).toHaveBeenCalledTimes(1)
    const again = await queue.cancel(main(), job.id)
    expect(again.alreadyFinished).toBe(true)
    expect(queue.status(job.id)?.state).toBe('canceled')
  })

  it('restricts cancel to the owner, its parent, and the main agent', async () => {
    const { queue } = setup()
    const job = queue.submit(sub(), { kind: 'render', file: 'a.blend' })
    await expect(queue.cancel(other(), job.id)).rejects.toBeInstanceOf(QueueError)
    expect(queue.status(job.id)?.state).not.toBe('canceled')
    expect((await queue.cancel(main(), job.id)).canceled).toBe(true)
  })

  it('explains quota and admits another owner instead of starving', () => {
    const { queue, executor } = setup({ capacity: { ownerQuota: 1 } })
    queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    const blocked = queue.submit(main(), { kind: 'headless', script: 'print(2)' })
    const otherJob = queue.submit(other(), { kind: 'headless', script: 'print(3)' })
    expect(queue.status(blocked.id)?.state).toBe('queued')
    expect(queue.status(blocked.id)?.decision?.reason).toBe('quota')
    expect(executor.starts.map((s) => s.job.id)).toContain(otherJob.id)
  })

  it('admits a higher priority job at the next slot boundary', async () => {
    const { queue, executor } = setup({ capacity: { gpu: 1, ownerQuota: 8 } })
    queue.submit(main(), { kind: 'render', file: 'running.blend' })
    const low = queue.submit(main(), { kind: 'render', file: 'low.blend', priority: 0 })
    const high = queue.submit(main(), { kind: 'render', file: 'high.blend', priority: 10 })
    expect(queue.status(low.id)?.state).toBe('queued')
    expect(queue.status(high.id)?.state).toBe('queued')
    executor.finish(0)
    await flush()
    expect(queue.status(high.id)?.state).toBe('running')
    expect(queue.status(high.id)?.decision?.reason).toBe('priority')
    expect(queue.status(low.id)?.state).toBe('queued')
  })

  it('ties resource admission to a virtual-gui GPU reservation', () => {
    const { queue, executor } = setup({ reserved: 1 })
    const job = queue.submit(main(), { kind: 'render', file: 'a.blend' })
    expect(queue.status(job.id)?.state).toBe('queued')
    expect(queue.status(job.id)?.decision?.reason).toBe('virtual_gui')
    expect(executor.starts).toHaveLength(0)
  })

  it('times a bounded wait out without canceling the job', async () => {
    vi.useFakeTimers()
    const { queue } = setup()
    const job = queue.submit(main(), { kind: 'render', file: 'a.blend' })
    const pending = queue.wait(main(), job.id, 1000)
    await vi.advanceTimersByTimeAsync(1200)
    const result = await pending
    expect(result.waitTimedOut).toBe(true)
    expect(queue.status(job.id)?.state).toBe('running')
  })

  it('lists by state, kind and owner, and hides other sessions', () => {
    const { queue } = setup()
    const mine = queue.submit(main(), { kind: 'headless', script: 'print(1)' })
    const foreign = queue.submit(other(), { kind: 'render', file: 'b.blend' })
    expect(queue.list({ kind: 'render' }).map((j) => j.id)).toEqual([foreign.id])
    expect(queue.list({ state: 'running' })).toHaveLength(2)
    expect(queue.list({ owner: 'dsh-1' }).map((j) => j.id)).toEqual([mine.id])
    expect(queue.list(main()).map((j) => j.id)).toEqual([mine.id])
  })

  it('reports the documented capacity and slot view', () => {
    const { queue } = setup()
    expect(queue.perf()).toMatchObject({
      capacity: { pending: 64, gpu: 1, cpu: 2, ownerQuota: 8 },
    })
  })
})
