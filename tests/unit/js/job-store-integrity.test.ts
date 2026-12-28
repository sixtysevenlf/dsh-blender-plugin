import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JobStore } from '../../../runtime/services/jobs/store.js'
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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-job-store-int-'))
  roots.push(home)
  return home
}
function fakeLogger() {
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

describe('JobStore event log integrity', () => {
  it('isolates corrupt events.jsonl lines, counts/samples them, logs an event and keeps appending', () => {
    const home = tempHome()
    const queueDir = path.join(home, 'queue')
    fs.mkdirSync(queueDir, { recursive: true })
    const queueFile = path.join(queueDir, 'queue.json')
    const eventsFile = path.join(queueDir, 'events.jsonl')
    const record = {
      id: 'job-1',
      kind: 'headless',
      params: { kind: 'headless' },
      state: 'queued',
      priority: 0,
      slot: null,
      owner: { hostId: 'h', dshSessionId: 'd', agentId: 'a' },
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
    }
    fs.writeFileSync(queueFile, JSON.stringify({ schema: 2, jobs: [record] }))
    fs.writeFileSync(
      eventsFile,
      '{"jobId":"job-1","event":{"to":"queued"}}\n{truncated bad line\nnot json\n',
    )
    const { logger, events } = fakeLogger()
    const store = new JobStore({ homeDir: home, queueFile, logger, now: () => 5000 })
    expect(store.get('job-1')?.state).toBe('queued')
    const diag = store.diagnostics()
    expect(diag.eventsCorruptCount).toBe(2)
    expect(diag.corruptEvents).toBe(2)
    expect(diag.eventsCorruptSamples.length).toBe(2)
    expect(diag.eventsCorruptSamples[0]).toContain('truncated bad line')
    expect(
      events.some((e) => e.event === 'job_store_events_corrupt' && e.fields.corruptEvents === 2),
    ).toBe(true)
    const valid = fs
      .readFileSync(eventsFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(valid.some((l) => l.jobId === 'job-1' && l.event)).toBe(true)
    expect(valid.some((l) => l.type === 'job_store_events_corrupt' && l.corruptEvents === 2)).toBe(
      true,
    )
    const quarantine = fs.readdirSync(queueDir).find((f) => f.startsWith('events.jsonl.corrupt-'))
    expect(quarantine).toBeTruthy()
    const bad = fs.readFileSync(path.join(queueDir, quarantine!), 'utf8')
    expect(bad).toContain('truncated bad line')
    expect(bad).toContain('not json')
    store.applyTransition('job-1', 'assigned', { reason: 'test' })
    const after = fs
      .readFileSync(eventsFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(after.some((l) => l.type === 'job_state')).toBe(true)
  })

  it('records snapshot corrupt quarantine and persist failures in diagnostics', () => {
    const home = tempHome()
    const queueDir = path.join(home, 'queue')
    fs.mkdirSync(queueDir, { recursive: true })
    const queueFile = path.join(queueDir, 'queue.json')
    fs.writeFileSync(queueFile, '{ bad snapshot')
    const { logger, events } = fakeLogger()
    const store = new JobStore({ homeDir: home, queueFile, logger, now: () => 6000 })
    expect(store.diagnostics().quarantineCount).toBe(1)
    expect(store.diagnostics().lastQuarantineFile).toContain('queue.json.corrupt-6000')
    expect(events.some((e) => e.event === 'job_store_snapshot_corrupt')).toBe(true)
    fs.rmSync(queueDir, { recursive: true, force: true })
    fs.writeFileSync(path.join(home, 'queue'), 'not a directory')
    const record = {
      id: 'job-2',
      kind: 'headless',
      params: { kind: 'headless' },
      state: 'queued',
      priority: 0,
      slot: null,
      owner: { hostId: 'h', dshSessionId: 'd', agentId: 'a' },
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
    }
    store.put(record as any)
    expect(store.diagnostics().persistFailures).toBeGreaterThan(0)
    expect(store.diagnostics().lastPersistError).toBeTruthy()
    expect(events.some((e) => e.event === 'job_store_persist_failed')).toBe(true)
  })
})
