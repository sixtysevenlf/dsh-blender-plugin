/**
 * alpha-2c 1.2: a restarted Gateway must keep queued jobs but fail jobs that
 * were assigned/running, clear their runtime fields, and rewrite the snapshot.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JobStore } from '../../../runtime/services/jobs/store.js'
import { JobQueue } from '../../../runtime/services/jobs/queue.js'
import type { JobExecutor, JobRecord } from '../../../runtime/services/jobs/model.js'

const temps: string[] = []
afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true })
})

const never: JobExecutor = {
  start(): never {
    throw new Error('restore must not start a job')
  },
}

function record(id: string, state: JobRecord['state']): JobRecord {
  return {
    id,
    kind: 'headless',
    params: { kind: 'headless' },
    state,
    priority: 0,
    slot: 'cpu',
    owner: { hostId: 'host', dshSessionId: 'dsh', agentId: 'agent' },
    createdAt: 1,
    updatedAt: 1,
    assignedAt: 2,
    startedAt: 3,
    finishedAt: null,
    pid: 4242,
    decision: null,
    result: null,
    artifacts: [],
    logs: { stdout: '', stderr: '' },
    error: null,
    events: [],
    tempDir: '/tmp/job-run',
  }
}

describe('Gateway restart restore', () => {
  it('keeps queued, fails assigned/running with gateway_restart and clears runtime fields', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-job-restore-'))
    temps.push(home)
    const queueFile = path.join(home, 'queue', 'queue.json')
    const store = new JobStore({ homeDir: home, queueFile, now: () => 1000 })
    store.put(record('job-queued', 'queued'))
    store.put(record('job-assigned', 'assigned'))
    store.put(record('job-running', 'running'))
    const before = fs.readFileSync(queueFile, 'utf8')

    new JobQueue({
      store,
      executor: never,
      capacity: { pending: 0, gpu: 0, cpu: 0, ownerQuota: 0 },
    })

    expect(store.get('job-queued')?.state).toBe('queued')
    for (const id of ['job-assigned', 'job-running']) {
      const job = store.get(id)!
      expect(job.state).toBe('failed')
      expect(job.error?.code).toBe('gateway_restart')
      expect(job.pid).toBeNull()
      expect(job.slot).toBeNull()
      expect(job.tempDir).toBeNull()
      expect(job.events.at(-1)).toMatchObject({ to: 'failed', reason: 'gateway_restart' })
    }
    const after = fs.readFileSync(queueFile, 'utf8')
    expect(after).not.toBe(before)
    expect(JSON.parse(after).jobs.filter((j: JobRecord) => j.state === 'failed')).toHaveLength(2)
  })
})
