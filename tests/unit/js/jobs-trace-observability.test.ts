import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JobStore } from '../../../runtime/services/jobs/store.js'
import { JobQueue, createJobQueue } from '../../../runtime/services/jobs/queue.js'
import { RenderCache } from '../../../runtime/services/jobs/cache.js'
import type { JobExecutor, JobHandle, JobRecord } from '../../../runtime/services/jobs/model.js'
import type { CallerIdentity } from '../../../runtime/core/sessions/types.js'
import { runWithObservationContext } from '../../../shared/observability/context.js'
import type { EventLogger } from '../../../shared/observability/types.js'

const roots: string[] = []
afterEach(() => {
  while (roots.length) {
    try {
      fs.rmSync(roots.pop()!, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
})

function tempHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-jobs-obs-'))
  roots.push(home)
  return home
}

function fakeLogger(): {
  logger: EventLogger
  events: Array<{ level: string; event: string; fields: Record<string, unknown> }>
} {
  const events: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
  const make = (): EventLogger => ({
    debug: (event, fields) => events.push({ level: 'debug', event, fields: fields || {} }),
    info: (event, fields) => events.push({ level: 'info', event, fields: fields || {} }),
    warn: (event, fields) => events.push({ level: 'warn', event, fields: fields || {} }),
    error: (event, fields) => events.push({ level: 'error', event, fields: fields || {} }),
    child: () => make(),
    whenReady: async () => true,
    flush: async () => true,
    close: async () => {},
    status: () => ({
      service: 'gateway',
      level: 'debug',
      ready: true,
      degraded: false,
      dir: null,
      file: null,
      maxBytes: 1024,
      keep: 1,
      lastError: null,
    }),
  })
  return { logger: make(), events }
}

class ManualExecutor implements JobExecutor {
  private pending: Array<(r: any) => void> = []
  starts = 0
  start(_job: JobRecord): JobHandle {
    this.starts++
    let resolve!: (r: any) => void
    const done = new Promise<any>((r) => {
      resolve = r
    }).then((r) => ({
      exitCode: r.exitCode ?? 0,
      signal: r.signal ?? null,
      stdout: r.stdout ?? '',
      stderr: r.stderr ?? '',
      artifacts: r.artifacts ?? [],
      ...(r.parsed === undefined ? {} : { parsed: r.parsed }),
      ...(r.error ? { error: r.error } : {}),
    }))
    this.pending.push(resolve)
    return {
      pid: 2000 + this.starts,
      done,
      cancel: async () => {
        resolve({ exitCode: null, signal: 'SIGKILL' })
      },
    }
  }
  finish(result: any = {}): void {
    this.pending.shift()?.(result)
  }
  fail(result: any): void {
    this.pending.shift()?.(result)
  }
}

const main: CallerIdentity = {
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main',
}
const params = { kind: 'headless', script: 'print(1)' } as const

describe('Job trace and lifecycle events', () => {
  it('persists trace from ALS/caller and logs submitted/state/finished events', async () => {
    const home = tempHome()
    let now = 1000
    const { logger, events } = fakeLogger()
    const store = new JobStore({
      homeDir: home,
      queueFile: path.join(home, 'queue', 'queue.json'),
      logger,
      now: () => now,
    })
    const executor = new ManualExecutor()
    const queue = createJobQueue({
      executor,
      store,
      logger,
      clock: () => now,
      ownerQuota: 8,
    } as never)
    const job = await runWithObservationContext(
      { requestId: 'req-job-1', agentRole: 'worker', callId: 'call-9', turnId: 'turn-3' },
      async () => queue.submit(main, params),
    )
    expect(job.trace).toMatchObject({
      requestId: 'req-job-1',
      hostId: 'host-a',
      sessionId: 'dsh-1',
      agentId: 'agent-main',
      agentRole: 'worker',
      callId: 'call-9',
      turnId: 'turn-3',
      submittedAt: 1000,
    })
    expect(executor.starts).toBe(1)
    now = 1200
    executor.finish()
    now = 1500
    await queue.wait(main, job.id, 5000)
    const finished = store.get(job.id)!
    expect(finished.state).toBe('completed')
    const persisted = JSON.parse(fs.readFileSync(store.queueFile, 'utf8'))
    expect(persisted.jobs[0].trace.requestId).toBe('req-job-1')

    const submitted = events.find((e) => e.event === 'job_submitted' && e.fields.jobId === job.id)
    expect(submitted?.fields).toMatchObject({
      jobId: job.id,
      kind: 'headless',
      requestId: 'req-job-1',
      sessionId: 'dsh-1',
    })
    const state = events.find((e) => e.event === 'job_state' && e.fields.to === 'queued')
    expect(state?.fields).toMatchObject({
      jobId: job.id,
      trace: expect.objectContaining({ requestId: 'req-job-1' }),
    })
    const fin = events.find((e) => e.event === 'job_finished' && e.fields.jobId === job.id)
    expect(fin?.fields).toMatchObject({
      jobId: job.id,
      kind: 'headless',
      outcome: 'completed',
      exitCode: 0,
    })
    expect(typeof fin?.fields.durationMs).toBe('number')
    expect(typeof fin?.fields.queueWaitMs).toBe('number')
    expect(fin?.fields.requestId).toBe('req-job-1')

    const lines = fs
      .readFileSync(path.join(path.dirname(store.queueFile), 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(
      lines.some(
        (l) => l.type === 'job_submitted' && l.jobId === job.id && l.requestId === 'req-job-1',
      ),
    ).toBe(true)
    expect(
      lines.some((l) => l.type === 'job_state' && l.jobId === job.id && l.to === 'running'),
    ).toBe(true)
    expect(
      lines.some(
        (l) => l.type === 'job_finished' && l.jobId === job.id && l.outcome === 'completed',
      ),
    ).toBe(true)
    const stats = queue.stats()
    expect(stats).toMatchObject({ completed: 1, queued: 0, running: 0, promoteFailures: 0 })
    expect(stats.capacity).toBeTruthy()
  })

  it('reads legacy records without trace and exposes queue stats/promote failure reasons', async () => {
    const home = tempHome()
    const queueDir = path.join(home, 'queue')
    fs.mkdirSync(queueDir, { recursive: true })
    const legacy = {
      schema: 2,
      jobs: [
        {
          id: 'job-old',
          kind: 'headless',
          params: { kind: 'headless' },
          state: 'completed',
          priority: 0,
          slot: null,
          owner: main,
          createdAt: 1,
          updatedAt: 2,
          assignedAt: 1,
          startedAt: 1,
          finishedAt: 2,
          pid: null,
          decision: null,
          result: null,
          artifacts: [],
          logs: { stdout: '', stderr: '' },
          error: null,
          events: [],
        },
      ],
    }
    fs.writeFileSync(path.join(queueDir, 'queue.json'), JSON.stringify(legacy))
    const { logger, events } = fakeLogger()
    let now = 2000
    const store = new JobStore({
      homeDir: home,
      queueFile: path.join(home, 'queue', 'queue.json'),
      logger,
      now: () => now,
    })
    expect(store.get('job-old')?.trace).toBeUndefined()
    const file = path.join(home, 'scene.blend')
    fs.writeFileSync(file, 'scene')
    const executor = new ManualExecutor()
    const realCache = new RenderCache({ home })
    const failingCache = Object.assign(Object.create(realCache), {
      startupCleanup: () => {},
      lookupAll: () => ({ hit: false, entries: [], corrupt: false }),
      promoteJob: async () => {
        throw Object.assign(new Error('promote disk full'), { code: 'ENOSPC' })
      },
      discardStaging: () => {},
    })
    const queue = new JobQueue({
      executor,
      store,
      renderCache: failingCache as any,
      now: () => now,
      logger,
    })
    const job = queue.submit(main, {
      kind: 'render',
      file,
      passes: ['beauty'],
      frames: [1],
      resolution: [64, 64],
      samples: 1,
      engine: 'CYCLES',
    })
    now = 2100
    executor.finish()
    now = 2200
    await queue.wait(main, job.id, 5000)
    const done = store.get(job.id)!
    expect(done.state).toBe('completed')
    expect(done.promoteError).toMatchObject({
      message: expect.stringContaining('promote disk full'),
      code: 'ENOSPC',
    })
    expect(done.result?.cache).toMatchObject({
      skipped: 'promote_failed',
      reason: expect.stringContaining('promote disk full'),
      error: expect.stringContaining('promote disk full'),
    })
    expect(queue.stats().promoteFailures).toBe(1)
    expect(
      events.some(
        (e) =>
          e.event === 'job_promote_failed' &&
          e.fields.jobId === job.id &&
          String(e.fields.message).includes('promote disk full'),
      ),
    ).toBe(true)
    const lines = fs
      .readFileSync(path.join(queueDir, 'events.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(
      lines.some(
        (l) => l.type === 'job_promote_failed' && String(l.message).includes('promote disk full'),
      ),
    ).toBe(true)
  })
})
