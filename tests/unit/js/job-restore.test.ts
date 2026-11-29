/**
 * alpha-2c S0 characterization: restart recovery of persisted queue rows.
 *
 * Current behavior (runtime/core/queue/manager.ts `restore()`):
 *   - `queued` rows come back as queued and are never replayed on their own;
 *   - `assigned` / `running` rows become `failed` with `gateway_restart`
 *     evidence, and their pid/slot/tempDir are cleared so they cannot look live;
 *   - the rewritten snapshot is written once during restore;
 *   - terminal rows keep their state.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JobQueue } from '../../../runtime/core/queue/manager.js'
import { MemoryJobStore } from '../../../runtime/core/queue/store.js'
import type { JobExecutor, JobRecord } from '../../../runtime/core/queue/types.js'

const caller = {
  hostId: 'host-restore',
  dshSessionId: 'dsh-restore',
  agentId: 'agent-main',
  role: 'main' as const,
}

const neverExecutor: JobExecutor = {
  start: () => ({ pid: null, done: new Promise(() => {}), cancel: () => {} }),
}

function record(id: string, state: JobRecord['state'], over: Partial<JobRecord> = {}): JobRecord {
  return {
    id,
    kind: 'render',
    params: { kind: 'render', file: 'scene.blend' },
    state,
    priority: 0,
    slot: 'gpu',
    owner: { hostId: 'host-restore', dshSessionId: 'dsh-restore', agentId: 'agent-main' },
    createdAt: 10,
    updatedAt: 10,
    assignedAt: 11,
    startedAt: 12,
    finishedAt: null,
    pid: 4321,
    decision: null,
    result: null,
    artifacts: [],
    logs: { stdout: '', stderr: '' },
    error: null,
    events: [],
    tempDir: null,
    ...over,
  }
}

const temps: string[] = []
afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true })
})

function queueWith(
  rows: JobRecord[],
  opts: { capacity?: { gpu: number; cpu: number } } = {},
): { queue: JobQueue; store: MemoryJobStore } {
  const store = new MemoryJobStore()
  store.jobs = rows
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-restore-temp-'))
  temps.push(dir)
  const queue = new JobQueue({
    executor: neverExecutor,
    store,
    capacity: opts.capacity,
    id: () => 'job-new',
    now: () => 999,
  })
  return { queue, store }
}

describe('queue restart restore characterization', () => {
  it('keeps queued rows queued and marks assigned/running rows gateway_restart', () => {
    const queued = record('job-q', 'queued', { pid: null, slot: null, assignedAt: null })
    const assigned = record('job-a', 'assigned')
    const running = record('job-r', 'running', {
      tempDir: path.join(os.tmpdir(), 'dsh-restore-temp-does-not-exist'),
    })
    const { queue } = queueWith([queued, assigned, running], { capacity: { gpu: 0, cpu: 0 } })

    expect(queue.status('job-q')?.state).toBe('queued')
    expect(queue.status('job-a')?.state).toBe('failed')
    expect(queue.status('job-a')?.error?.code).toBe('gateway_restart')
    expect(queue.status('job-a')?.error?.evidence.reason).toBe('gateway_restart')
    expect(queue.status('job-r')?.state).toBe('failed')
    expect(queue.status('job-r')?.error?.code).toBe('gateway_restart')
    expect(queue.status('job-r')?.finishedAt).toBe(999)
  })

  it('clears pid, slot and tempDir on restored failed rows', () => {
    const running = record('job-r', 'running', {
      tempDir: path.join(os.tmpdir(), 'dsh-restore-temp-does-not-exist'),
    })
    const { queue } = queueWith([running])
    const restored = queue.status('job-r')
    expect(restored?.pid).toBeNull()
    expect(restored?.slot).toBeNull()
    expect(restored?.tempDir).toBeNull()
    expect(restored?.events.map((event) => event.to)).toEqual(['failed'])
    expect(restored?.events[0].reason).toBe('gateway_restart')
  })

  it('rewrites the snapshot exactly once while restoring terminal rows', () => {
    const done = record('job-done', 'completed', {
      pid: null,
      slot: null,
      finishedAt: 50,
      result: { exitCode: 0, signal: null, ms: 10 },
    })
    const { queue, store } = queueWith([done])
    expect(store.saves).toBe(1)
    expect(queue.status('job-done')?.state).toBe('completed')
    expect(queue.status('job-done')?.result?.exitCode).toBe(0)
  })
})
