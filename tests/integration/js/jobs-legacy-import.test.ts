/**
 * Legacy ledger import: one read-only pass, reconciled running rows, stable ids.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { JobStore } from '../../../runtime/services/jobs/store.js'
import { JobQueue } from '../../../runtime/services/jobs/queue.js'
import type { JobExecutor, JobHandle, JobRecord } from '../../../runtime/services/jobs/model.js'

const dirs: string[] = []

function home(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-legacy-import-'))
  dirs.push(dir)
  return dir
}

function writeLedger(root: string, rows: Record<string, unknown>[]): string {
  const file = path.join(root, 'jobs', 'index.jsonl')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
  return file
}

const executor: JobExecutor = {
  start(_job: JobRecord): JobHandle {
    return { pid: null, cancel: async () => {}, done: new Promise(() => {}) }
  },
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('legacy ledger import', () => {
  it('reconciles running rows, keeps live evidence and never rewrites the ledger', async () => {
    const root = home()
    const ledger = writeLedger(root, [
      { id: 'run-dead', kind: 'headless', status: 'running', pid: 2147483646, startedAt: 1 },
      { id: 'run-live', kind: 'headless', status: 'running', pid: process.pid, startedAt: 2 },
      { id: 'run-done', kind: 'headless', status: 'done', startedAt: 3, stdout: 'ok' },
    ])
    const before = fs.readFileSync(ledger, 'utf8')
    const caller = {
      hostId: 'legacy',
      dshSessionId: 'legacy',
      agentId: 'legacy',
    }
    const store = new JobStore({ homeDir: root, queueFile: path.join(root, 'queue', 'queue.json') })
    await store.load()
    const dead = store.get('run-dead') as JobRecord
    const live = store.get('run-live') as JobRecord
    const done = store.get('run-done') as JobRecord
    expect(dead.state).toBe('failed')
    expect(dead.error?.code).toBe('gateway_restart')
    expect(live.state).toBe('running')
    expect(live.readOnly).toBe(true)
    expect(live.pid).toBe(process.pid)
    expect(done.state).toBe('completed')
    expect(done.readOnly).toBe(true)

    const queue = new JobQueue({ store, executor })
    await expect(queue.cancel(caller, 'run-live')).rejects.toMatchObject({
      failure: { code: 'job_read_only' },
    })
    expect(fs.readFileSync(ledger, 'utf8')).toBe(before)

    // A second store sees the same ids without duplicating the import.
    const again = new JobStore({ homeDir: root, queueFile: path.join(root, 'queue', 'queue.json') })
    await again.load()
    expect(
      again
        .list()
        .map((row) => row.id)
        .sort(),
    ).toEqual(['run-dead', 'run-done', 'run-live'])
    expect(fs.readFileSync(ledger, 'utf8')).toBe(before)
    await store.close()
    await queue.close()
    await again.close()
  })
})
