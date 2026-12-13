/**
 * alpha-2c 2.2: JobStore is the single writer with a bounded, atomic snapshot
 * and one idempotent import path for the v1 queue file and the legacy ledger.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  EVENTS_MAX_BYTES,
  JobStore,
  LOG_CAP,
  MAX_JOBS,
  defaultQueueFile,
  migrateLegacyQueueState,
} from '../../../runtime/services/jobs/store.js'
import type { JobRecord } from '../../../runtime/services/jobs/model.js'

const temps: string[] = []
afterEach(() => {
  while (temps.length) fs.rmSync(temps.pop()!, { recursive: true, force: true })
  delete process.env.DSH_QUEUE_STATE
})

function tempHome(): { home: string; queueFile: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-jobs-store-'))
  temps.push(home)
  return { home, queueFile: path.join(home, 'queue', 'queue.json') }
}

function record(id: string, over: Partial<JobRecord> = {}): JobRecord {
  return {
    id,
    kind: 'headless',
    params: { kind: 'headless' },
    state: 'queued',
    priority: 0,
    slot: null,
    owner: { hostId: 'host', dshSessionId: 'dsh', agentId: 'agent' },
    createdAt: 1,
    updatedAt: 1,
    assignedAt: null,
    startedAt: null,
    finishedAt: null,
    pid: null,
    decision: null,
    result: null,
    artifacts: [],
    logs: { stdout: '', stderr: '' },
    error: null,
    events: [],
    ...over,
  }
}

function store(queueFile: string, over: Record<string, unknown> = {}): JobStore {
  // queueFile is <home>/queue/queue.json; keep the ledger under the same home
  // so the test never reads the developer's real home.
  const home = path.dirname(path.dirname(queueFile))
  return new JobStore({ homeDir: home, queueFile, now: () => 1000, ...over })
}

describe('JobStore snapshot and single-writer rules', () => {
  it('writes one atomic schema-2 snapshot and leaves no temp file', () => {
    const { queueFile } = tempHome()
    const s = store(queueFile)
    s.put(record('job-1'))
    const parsed = JSON.parse(fs.readFileSync(queueFile, 'utf8'))
    expect(parsed.schema).toBe(2)
    expect(parsed.jobs.map((j: JobRecord) => j.id)).toEqual(['job-1'])
    const files = fs.readdirSync(path.dirname(queueFile))
    expect(files.filter((f) => f.includes('.tmp-'))).toEqual([])
  })

  it('quarantines a corrupt snapshot instead of failing startup', () => {
    const { queueFile } = tempHome()
    fs.mkdirSync(path.dirname(queueFile), { recursive: true })
    fs.writeFileSync(queueFile, '{ truncated', 'utf8')
    const s = store(queueFile)
    expect(s.snapshot()).toEqual([])
    const files = fs.readdirSync(path.dirname(queueFile))
    expect(files.some((f) => f.startsWith('queue.json.corrupt-'))).toBe(true)
  })

  it('rejects put over an existing id', () => {
    const { queueFile } = tempHome()
    const s = store(queueFile)
    s.put(record('job-1'))
    expect(() => s.put(record('job-1'))).toThrow(/already has id/)
  })

  it('update cannot change state or events; state only moves through applyTransition', () => {
    const { queueFile } = tempHome()
    const s = store(queueFile)
    s.put(record('job-1'))
    expect(() => s.update('job-1', (job) => ({ ...job, state: 'running' }))).toThrow(
      /cannot change state/,
    )
    expect(() =>
      s.update('job-1', (job) => ({ ...job, events: [...job.events, { at: 1 } as never] })),
    ).toThrow(/cannot change events/)
    const moved = s.applyTransition('job-1', 'assigned', { reason: 'slot' })
    expect(moved?.state).toBe('assigned')
    expect(moved?.events.at(-1)?.to).toBe('assigned')
  })

  it('assigns job-<uuid> ids and allocates a fresh one each call', () => {
    const { queueFile } = tempHome()
    const s = store(queueFile, { id: undefined })
    const a = s.newId()
    const b = s.newId()
    expect(a).toMatch(/^job-[0-9a-f-]{36}$/)
    expect(b).toMatch(/^job-[0-9a-f-]{36}$/)
    expect(a).not.toBe(b)
  })
})

describe('JobStore bounds', () => {
  it('retains 200 jobs, evicting the oldest terminal row and never the active one', () => {
    const { queueFile } = tempHome()
    const s = store(queueFile)
    // The active row is the oldest: retention must still keep it.
    s.put(record('job-active', { state: 'queued', createdAt: 0 }))
    for (let i = 1; i <= MAX_JOBS; i += 1) {
      s.put(record('job-' + String(i), { state: 'completed', createdAt: i }))
    }
    expect(s.snapshot()).toHaveLength(MAX_JOBS)
    expect(s.get('job-active')?.state).toBe('queued')
    expect(s.get('job-1')).toBeNull()
    expect(s.get('job-' + String(MAX_JOBS))?.state).toBe('completed')
    const persisted = JSON.parse(fs.readFileSync(queueFile, 'utf8')) as { jobs: JobRecord[] }
    expect(persisted.jobs).toHaveLength(MAX_JOBS)
  })

  it('caps per-job events and captured logs', () => {
    const { queueFile } = tempHome()
    const s = store(queueFile, { maxEventsPerJob: 3 })
    s.put(record('job-1', { logs: { stdout: 'x'.repeat(LOG_CAP + 10), stderr: 'e' } }))
    expect(s.get('job-1')?.logs.stdout).toHaveLength(LOG_CAP)
    expect(s.get('job-1')?.logs.stdout.endsWith('x')).toBe(true)
    s.applyTransition('job-1', 'assigned', { reason: 'a' })
    s.applyTransition('job-1', 'running', { reason: 'r' })
    s.applyTransition('job-1', 'completed', { reason: 'c' })
    s.update('job-1', (job) => ({ ...job, logs: { stdout: 'y'.repeat(LOG_CAP + 5), stderr: '' } }))
    expect(s.get('job-1')?.events).toHaveLength(3)
    expect(s.get('job-1')?.logs.stdout).toHaveLength(LOG_CAP)
  })

  it('rotates events.jsonl at the size bound and keeps one rotated file', () => {
    const { queueFile } = tempHome()
    const s = store(queueFile, { eventsMaxBytes: 180 })
    s.put(record('job-1'))
    for (const to of ['assigned', 'running', 'completed'] as const) {
      s.applyTransition('job-1', to, { reason: 'a long reason that fills the log quickly' })
    }
    const events = path.join(path.dirname(queueFile), 'events.jsonl')
    expect(fs.existsSync(events)).toBe(true)
    expect(fs.existsSync(events + '.1')).toBe(true)
    const lines = fs.readFileSync(events, 'utf8').trim().split('\n').filter(Boolean)
    for (const line of lines) expect(JSON.parse(line)).toMatchObject({ jobId: 'job-1' })
    expect(EVENTS_MAX_BYTES).toBe(8 * 1024 * 1024)
  })
})

describe('JobStore legacy state', () => {
  it('quarantines a schema-1 queue instead of importing it', () => {
    const { queueFile } = tempHome()
    fs.mkdirSync(path.dirname(queueFile), { recursive: true })
    fs.writeFileSync(queueFile, JSON.stringify({ version: 1, jobs: [record('job-q')] }), 'utf8')
    const s = store(queueFile)
    expect(s.snapshot()).toHaveLength(0)
    expect(fs.readdirSync(path.dirname(queueFile)).some((f) => f.includes('.corrupt-'))).toBe(true)
  })

  it('copies a legacy workDir queue once without leaving a marker', () => {
    const { home } = tempHome()
    const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-legacy-workdir-'))
    temps.push(legacyDir)
    const from = path.join(legacyDir, 'state', 'queue.json')
    fs.mkdirSync(path.dirname(from), { recursive: true })
    fs.writeFileSync(from, JSON.stringify({ schema: 2, jobs: [] }), 'utf8')
    const target = path.join(home, 'queue', 'queue.json')
    const first = migrateLegacyQueueState(target, [legacyDir])
    expect(first).toHaveLength(1)
    expect(first[0].result).toBe('copied')
    expect(fs.existsSync(target)).toBe(true)
    const second = migrateLegacyQueueState(target, [legacyDir])
    expect(second).toEqual([])
    expect(fs.readFileSync(from, 'utf8')).toContain('"jobs":[]')
  })

  it('honors the DSH_QUEUE_STATE override', () => {
    const { home } = tempHome()
    const override = path.join(home, 'custom', 'state.json')
    process.env.DSH_QUEUE_STATE = override
    expect(defaultQueueFile()).toBe(override)
  })
})
