/**
 * The single /job surface: canonical start/cancel, aliases echoed, list
 * filters, unknown ops and caller-required behavior.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../../runtime/app.js'
import { createRuntimeEnv } from '../../../runtime/app-context.js'
import { JobQueue } from '../../../runtime/services/jobs/queue.js'
import { JobStore } from '../../../runtime/services/jobs/store.js'
import type { JobExecutor, JobHandle, JobRecord } from '../../../runtime/services/jobs/model.js'

const HOST = '127.0.0.1'
const headers = {
  'content-type': 'application/json',
  'x-dsh-host-id': 'host-next',
  'x-dsh-session-id': 'dsh-next',
  'x-dsh-agent-id': 'agent-main',
  'x-dsh-agent-role': 'main',
}

const executor: JobExecutor = {
  start(job: JobRecord): JobHandle {
    return {
      pid: 9200,
      done: new Promise(() => {}),
      cancel: async () => {
        void job
      },
    }
  },
}

const engine = {
  addon: {},
  status: async () => ({ jobs: [], runs: [], ledger: { writable: true } }),
  doctor: async () => ({ kind: 'ok' }),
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

const dirs: string[] = []
let app: ReturnType<typeof createApp>
let base = ''

beforeAll(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-job-next-'))
  dirs.push(home)
  const queue = new JobQueue({
    store: new JobStore({ homeDir: home, queueFile: path.join(home, 'queue', 'queue.json') }),
    executor,
    reservedGpu: () => 0,
  })
  app = createApp({
    runtimeEnv: createRuntimeEnv(),
    engine: engine as never,
    jobQueue: queue as never,
    addonGateway: { gatewayId: 'gw-next', attach: () => {}, close: () => {} } as never,
    addonClient: { instances: [], send: async () => ({}), onEvent: () => {} } as never,
    port: 0,
    host: HOST,
    homeLayout: { ok: true } as never,
  })
  const started = await app.start()
  if (!started.ok) throw new Error('next surface app failed to start')
  base = 'http://127.0.0.1:' + String(app.port)
})

afterAll(() => {
  app.stop()
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
})

async function post(body: Record<string, unknown>, h: Record<string, string> = headers) {
  const res = await fetch(base + '/job', {
    method: 'POST',
    headers: h,
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as any }
}

describe('single /job surface', () => {
  it('accepts start and echoes submit as the caller op', async () => {
    const started = await post({ surface: 'ignored', op: 'start', kind: 'headless', script: '1' })
    expect(started.json.ok).toBe(true)
    expect(started.json.op).toBe('start')
    expect(started.json.job.id).toMatch(/^job-/)

    const submitted = await post({ op: 'submit', kind: 'headless', script: '2' })
    expect(submitted.json.ok).toBe(true)
    expect(submitted.json.op).toBe('submit')
  })

  it('maps kill to cancel and keeps the input op in the receipt', async () => {
    const started = await post({ op: 'start', kind: 'headless', script: '3' })
    const id = started.json.job.id
    const killed = await post({ op: 'kill', id })
    expect(killed.json.op).toBe('kill')
    expect(killed.json.job.state).toBe('canceled')

    const second = await post({ op: 'start', kind: 'headless', script: '5' })
    const canceled = await post({ op: 'cancel', id: second.json.job.id })
    expect(canceled.json.op).toBe('cancel')
    expect(canceled.json.job.state).toBe('canceled')
  })

  it('filters list by state/kind/owner and reports unknown ops', async () => {
    const started = await post({ op: 'start', kind: 'headless', script: '4' })
    const listed = await post({ op: 'list', kind: 'headless', owner: 'dsh-next' })
    expect(listed.json.ok).toBe(true)
    expect(listed.json.jobs.some((row: any) => row.id === started.json.job.id)).toBe(true)
    const empty = await post({ op: 'list', kind: 'render', state: 'done' })
    expect(empty.json.jobs).toEqual([])

    const unknown = await post({ op: 'nope' })
    expect(unknown.json.code).toBe('queue_unknown_op')
  })

  it('requires caller headers for every job op', async () => {
    const missing = await post({ op: 'list' }, { 'content-type': 'application/json' })
    expect(missing.status).toBe(409)
    expect(missing.json.error).toBe('caller_identity_required')
  })
})
