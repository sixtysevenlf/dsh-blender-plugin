/**
 * alpha-2c S0 characterization: the two /job surfaces that exist before the
 * single-surface change.
 *
 *   - `surface: 'queue'` is served by `JobSurface` (submit/status/wait/collect/
 *     cancel/list/perf); it bypasses the lease gate when caller headers exist.
 *   - everything else falls back to `engine.job.*` (start/status/collect/kill/
 *     list/wait) and goes through the ordinary route gate.
 *
 * The assertions record the current receipt shapes, not a target shape.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../../runtime/app.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { JobQueue } from '../../../runtime/core/queue/manager.js'
import { MemoryJobStore } from '../../../runtime/core/queue/store.js'
import type { JobExecutor, JobHandle, JobRecord } from '../../../runtime/core/queue/types.js'

const HOST = '127.0.0.1'

const main = {
  'x-dsh-host-id': 'host-surface',
  'x-dsh-session-id': 'dsh-surface',
  'x-dsh-agent-id': 'agent-main',
  'x-dsh-agent-role': 'main',
}

const queueExecutor: JobExecutor = {
  start(job: JobRecord): JobHandle {
    return {
      pid: 9000,
      done: new Promise(() => {}),
      cancel: async () => {
        void job
      },
    }
  },
}

const engineJob = {
  start: (payload: Record<string, unknown>) => ({ id: 'engine-job-1', status: 'running', payload }),
  status: (id: unknown) => ({ id: String(id), status: 'done' }),
  collect: (id: unknown, tail: unknown) => ({
    ok: true,
    id: String(id),
    tail: Number(tail),
    stdoutTail: 'out',
    stderrTail: 'err',
  }),
  kill: (id: unknown) => ({ id: String(id), status: 'killed' }),
  list: () => [{ id: 'engine-job-1', status: 'done', ms: 7, artifacts: [] }],
  wait: async (id: unknown) => ({ id: String(id), status: 'done' }),
}

const engine = {
  addon: {},
  status: async () => ({ jobs: [], runs: [], ledger: { writable: true } }),
  doctor: async () => ({ kind: 'ok' }),
  job: engineJob,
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

let app: ReturnType<typeof createApp>
let base = ''
let queue: JobQueue

async function post(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; contentType: string; raw: string; json: any }> {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  const raw = await response.text()
  let json: any = null
  try {
    json = JSON.parse(raw)
  } catch {
    json = null
  }
  return {
    status: response.status,
    contentType: String(response.headers.get('content-type') || ''),
    raw,
    json,
  }
}

function lastNdjson(raw: string): any {
  const lines = raw
    .trim()
    .split('\n')
    .filter(Boolean)
  return JSON.parse(lines[lines.length - 1])
}

beforeAll(async () => {
  const store = new MemoryJobStore()
  queue = new JobQueue({ executor: queueExecutor, store, id: () => 'job-surface-1' })
  app = createApp({
    runtimeEnv: createRuntimeEnv(),
    engine: engine as never,
    jobQueue: queue,
    addonGateway: { gatewayId: 'gw-surface', attach: () => {}, close: () => {} } as never,
    addonClient: { instances: [], send: async () => ({}), onEvent: () => {} } as never,
    port: 0,
    host: HOST,
    homeLayout: { ok: true } as never,
  })
  const started = await app.start()
  if (!started.ok) throw new Error('surface app failed to start')
  base = 'http://127.0.0.1:' + String(app.port)
})

afterAll(() => {
  app.stop()
})

describe('queue surface (/job with surface: queue)', () => {
  it('submit, status, list and cancel keep the current queue receipt shape', async () => {
    const submitted = await post(
      '/job',
      { surface: 'queue', op: 'submit', kind: 'headless', script: 'print(1)' },
      main,
    )
    expect(submitted.status).toBe(200)
    expect(submitted.contentType).toBe('application/json; charset=utf-8')
    expect(submitted.json).toMatchObject({ ok: true, op: 'submit' })
    expect(submitted.json.job).toMatchObject({
      id: 'job-surface-1',
      kind: 'headless',
      state: 'running',
      priority: 0,
      slot: 'cpu',
    })
    expect(submitted.json.job.events.map((e: { to: string }) => e.to)).toEqual([
      'queued',
      'assigned',
      'running',
    ])

    const status = await post(
      '/job',
      { surface: 'queue', op: 'status', id: 'job-surface-1' },
      main,
    )
    expect(status.json).toMatchObject({ ok: true, op: 'status', job: { id: 'job-surface-1' } })

    const list = await post('/job', { surface: 'queue', op: 'list' }, main)
    expect(list.json.ok).toBe(true)
    expect(list.json.op).toBe('list')
    expect(list.json.jobs.map((j: { id: string }) => j.id)).toEqual(['job-surface-1'])

    const canceled = await post(
      '/job',
      { surface: 'queue', op: 'cancel', id: 'job-surface-1' },
      main,
    )
    expect(canceled.json).toMatchObject({
      ok: true,
      op: 'cancel',
      canceled: true,
      alreadyFinished: false,
      job: { id: 'job-surface-1', state: 'canceled' },
    })
  })

  it('wait streams a terminal queue record as one ndjson line', async () => {
    const waited = await post(
      '/job',
      { surface: 'queue', op: 'wait', id: 'job-surface-1', timeout_ms: 1000 },
      main,
    )
    expect(waited.status).toBe(200)
    expect(waited.contentType).toBe('application/x-ndjson; charset=utf-8')
    expect(lastNdjson(waited.raw)).toMatchObject({
      ok: true,
      op: 'wait',
      waitTimedOut: false,
      job: { id: 'job-surface-1', state: 'canceled' },
    })
  })

  it('collect returns the queue job with capped logs', async () => {
    const collected = await post(
      '/job',
      { surface: 'queue', op: 'collect', id: 'job-surface-1', tail: 10 },
      main,
    )
    expect(collected.json).toMatchObject({
      ok: true,
      op: 'collect',
      job: { id: 'job-surface-1', logs: { stdout: '', stderr: '' } },
    })
  })

  it('requires caller headers on the queue surface', async () => {
    const denied = await post('/job', { surface: 'queue', op: 'list' })
    expect(denied.status).toBe(409)
    expect(denied.json).toMatchObject({ ok: false, error: 'caller_identity_required' })
  })

  it('reports an unknown queue op through queue_unknown_op', async () => {
    const unknown = await post('/job', { surface: 'queue', op: 'nope' }, main)
    expect(unknown.status).toBe(200)
    expect(unknown.json).toMatchObject({ ok: false, op: 'nope', code: 'queue_unknown_op' })
  })
})

describe('engine.job surface (/job without surface: queue)', () => {
  it('start/status/collect/kill/list/wait keep the engine receipt shape', async () => {
    const start = await post('/job', { op: 'start', kind: 'headless' })
    expect(start.status).toBe(200)
    expect(start.contentType).toBe('application/json; charset=utf-8')
    expect(start.json).toMatchObject({
      ok: true,
      op: 'start',
      job: { id: 'engine-job-1', status: 'running' },
    })

    const status = await post('/job', { op: 'status', id: 'engine-job-1' })
    expect(status.json).toMatchObject({
      ok: true,
      op: 'status',
      job: { id: 'engine-job-1', status: 'done' },
    })

    const collected = await post('/job', { op: 'collect', id: 'engine-job-1', tail: 7 })
    expect(collected.json).toMatchObject({
      ok: true,
      op: 'collect',
      job: { id: 'engine-job-1', tail: 7, stdoutTail: 'out', stderrTail: 'err' },
    })

    const killed = await post('/job', { op: 'kill', id: 'engine-job-1' })
    expect(killed.json).toMatchObject({
      ok: true,
      op: 'kill',
      job: { id: 'engine-job-1', status: 'killed' },
    })

    const list = await post('/job', { op: 'list' })
    expect(list.json).toMatchObject({
      ok: true,
      op: 'list',
      jobs: [{ id: 'engine-job-1', status: 'done', ms: 7 }],
    })

    const waited = await post('/job', { op: 'wait', id: 'engine-job-1', timeoutMs: 1000 })
    expect(waited.contentType).toBe('application/x-ndjson; charset=utf-8')
    expect(lastNdjson(waited.raw)).toEqual({
      ok: true,
      op: 'wait',
      job: { id: 'engine-job-1', status: 'done' },
    })
  })

  it('falls back to engine.job.list for an unknown op', async () => {
    const unknown = await post('/job', { op: 'nope' })
    expect(unknown.json).toMatchObject({ ok: true, op: 'list' })
    expect(unknown.json.jobs).toHaveLength(1)
  })
})
