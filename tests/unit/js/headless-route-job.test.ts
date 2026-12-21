import { describe, expect, it, vi } from 'vitest'
import { createHeadlessRoutes } from '../../../runtime/http/routes/headless.js'
import type { CallerIdentity } from '../../../runtime/core/sessions/types.js'
import type { JobRecord } from '../../../runtime/services/jobs/model.js'

const caller: CallerIdentity = {
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main',
}

function fakeJob(id: string, params: Record<string, unknown>): JobRecord {
  return {
    id,
    kind: 'headless',
    params,
    state: 'queued',
    priority: 0,
    slot: null,
    owner: { hostId: 'host-a', dshSessionId: 'dsh-1', agentId: 'agent-main' },
    createdAt: 1,
    updatedAt: 1,
    assignedAt: null,
    startedAt: null,
    finishedAt: null,
    pid: null,
    decision: null,
    result: null,
    artifacts: [],
    logs: { stdout: 'out.log', stderr: 'err.log' },
    error: null,
    events: [],
  }
}

function context(payload: Record<string, unknown>, who: CallerIdentity | null = caller) {
  let streamed: unknown = null
  return {
    payload,
    caller: who,
    stream: async (producer: () => Promise<unknown>) => {
      streamed = await producer()
      return streamed
    },
    get output() {
      return streamed as Record<string, unknown>
    },
  }
}

function setup() {
  const submit = vi.fn((_caller: CallerIdentity, input: Record<string, unknown>) =>
    fakeJob('job-queued-1', input),
  )
  const engine = { headless: vi.fn(async () => ({ ok: true, ms: 2, status: 'done' })) }
  const stats: Record<string, unknown> = {}
  const pushRtt = vi.fn()
  const routes = createHeadlessRoutes({
    engine,
    jobQueue: { submit },
    stats,
    pushRtt,
  } as never)
  return { routes, submit, engine, stats, pushRtt }
}

describe('/headless outer job hand-off', () => {
  it('submits as_job requests through the queue instead of the sync core', async () => {
    const h = setup()
    const ctx = context({
      as_job: true,
      script: 'print(1)',
      timeout_ms: 5000,
      run_id: 'run-explicit',
    })
    await h.routes.headless(ctx as never)
    expect(h.engine.headless).not.toHaveBeenCalled()
    expect(h.submit).toHaveBeenCalledTimes(1)
    const [who, input] = h.submit.mock.calls[0]!
    expect(who).toBe(caller)
    expect(input).toMatchObject({
      kind: 'headless',
      script: 'print(1)',
      timeoutMs: 3600000,
      runId: 'run-explicit',
    })
    expect(input).not.toHaveProperty('as_job')
    expect(input).not.toHaveProperty('run_id')
    expect(ctx.output).toMatchObject({
      ok: true,
      ms: expect.any(Number),
      result: {
        ok: true,
        mode: 'job',
        kind: 'job',
        jobId: 'job-queued-1',
        runId: 'run-explicit',
        job: { id: 'job-queued-1' },
        logs: { stdout: 'out.log', stderr: 'err.log' },
        reason: null,
      },
    })
  })

  it('accepts the legacy asJob flag and defaults the run id to the job id', async () => {
    const h = setup()
    const ctx = context({ asJob: true, script: 'print(1)', timeout_ms: 5000 })
    await h.routes.headless(ctx as never)
    expect(h.engine.headless).not.toHaveBeenCalled()
    const input = h.submit.mock.calls[0]![1]
    expect(input).not.toHaveProperty('runId')
    expect((ctx.output.result as Record<string, unknown>).runId).toBe('job-queued-1')
  })

  it('handles auto_job_ms only at the route and keeps short requests synchronous', async () => {
    const h = setup()
    const queued = context({
      script: 'print(1)',
      timeout_ms: 2000,
      auto_job_ms: 1000,
    })
    await h.routes.headless(queued as never)
    expect(h.submit).toHaveBeenCalledTimes(1)
    expect(h.engine.headless).not.toHaveBeenCalled()

    const sync = context({
      script: 'print(1)',
      timeout_ms: 500,
      auto_job_ms: 1500,
    })
    await h.routes.headless(sync as never)
    expect(h.engine.headless).toHaveBeenCalledTimes(1)
    expect(h.submit).toHaveBeenCalledTimes(1)
    expect(sync.output).toMatchObject({ ok: true, result: { ok: true, status: 'done' } })
  })

  it('refuses job hand-off without caller identity and never submits', async () => {
    const h = setup()
    const ctx = context({ as_job: true, script: 'print(1)' }, null)
    await h.routes.headless(ctx as never)
    expect(h.submit).not.toHaveBeenCalled()
    expect(ctx.output).toMatchObject({
      ok: false,
      code: 'caller_identity_required',
      error: 'caller_identity_required',
    })
  })
})
