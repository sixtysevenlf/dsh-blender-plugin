import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { pkgPath } from '../../../helpers/pkg'
import { deriveLedger } from '../../../../src/modeling/tasks/reducer.js'
import { openLedgerStore } from '../../../../src/modeling/tasks/store.js'
import type { Actor, TaskEvent } from '../../../../src/modeling/tasks/types.js'

const roots: string[] = []
const storeUrl = pathToFileURL(pkgPath('lib', 'modeling', 'tasks', 'store.js')).href

const main: Actor = { id: 'main-1', role: 'main' }
const sub: Actor = { id: 'sub-1', role: 'sub' }

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tasks-durability-'))
  roots.push(dir)
  return dir
}

function base(seq: number, id: string, actor: Actor = main) {
  return { seq, id, at: 1_700_000_000_000 + seq, actor }
}

function created(seq: number, taskId = 'car', id = 'event-' + seq): TaskEvent {
  return {
    ...base(seq, id),
    type: 'task/created',
    taskId,
    parentId: null,
    rootId: taskId,
    order: 0,
    title: '建模整车',
    required: true,
    acceptance: {
      version: 1,
      criteria: ['水密闭合'],
      source: 'user-request',
      reason: '用户交付要求',
      parentVersion: null,
    },
  }
}

function assigned(seq: number, taskId = 'car', id = 'event-' + seq): TaskEvent {
  return { ...base(seq, id), type: 'task/assigned', taskId, assignee: sub }
}

function progressed(seq: number, note: string, percent: number): TaskEvent {
  return {
    ...base(seq, 'event-' + seq, sub),
    type: 'progress/reported',
    taskId: 'car',
    note,
    percent,
  }
}

function evidenceSubmitted(seq: number): TaskEvent {
  return {
    ...base(seq, 'event-' + seq, sub),
    type: 'evidence/submitted',
    taskId: 'car',
    evidence: {
      id: 'ev-1',
      kind: 'observation',
      ref: 'asset://scene/mesh',
      digest: 'sha256:abc123',
      resources: [{ resourceId: 'scene', revision: 1 }],
      ruleVersion: 'rules-v1',
      acceptanceVersion: 1,
    },
  }
}

function resourceRevised(seq: number): TaskEvent {
  return {
    ...base(seq, 'event-' + seq),
    type: 'resource/revised',
    taskId: null,
    resourceId: 'scene',
    revision: 1,
  }
}

function accepted(seq: number): TaskEvent {
  return {
    ...base(seq, 'event-' + seq),
    type: 'task/accepted',
    taskId: 'car',
    acceptanceVersion: 1,
    evidenceIds: ['ev-1'],
  }
}

function committedEvents(): TaskEvent[] {
  return [
    created(0),
    assigned(1),
    progressed(2, '完成大形', 40),
    evidenceSubmitted(3),
    resourceRevised(4),
    accepted(5),
  ]
}

function commitThenKillScript(events: TaskEvent[]): string {
  return [
    'import { openLedgerStore } from ' + JSON.stringify(storeUrl),
    'const store = openLedgerStore(process.argv[2])',
    'const events = ' + JSON.stringify(events),
    'for (const event of events) store.append(event)',
    "process.kill(process.pid, 'SIGKILL')",
  ].join('\n')
}

function uncommittedThenKillScript(events: TaskEvent[]): string {
  return [
    'import { openLedgerStore } from ' + JSON.stringify(storeUrl),
    'const store = openLedgerStore(process.argv[2])',
    'const events = ' + JSON.stringify(events),
    'store.transaction(() => {',
    '  for (const event of events) store.append(event)',
    "  process.kill(process.pid, 'SIGKILL')",
    '})',
  ].join('\n')
}

function runChild(
  scriptFile: string,
  dbFile: string,
): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptFile, dbFile], {
      stdio: 'ignore',
      windowsHide: true,
    })
    child.once('error', reject)
    child.once('close', (code, signal) => resolve({ code, signal }))
  })
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('ledger durability across forced exits', () => {
  it(
    'keeps every committed event after a child is killed immediately after commit',
    async () => {
      const dir = tempDir()
      const file = path.join(dir, 'ledger.db')
      const events = committedEvents()
      const script = path.join(dir, 'commit-then-kill.mjs')
      writeFileSync(script, commitThenKillScript(events), 'utf8')

      const result = await runChild(script, file)
      expect(result.signal === 'SIGKILL' || result.code !== 0).toBe(true)

      const store = openLedgerStore(file)
      try {
        expect(store.read()).toEqual(events)
        const ledger = deriveLedger(store.read())
        expect(ledger.resources).toEqual({ scene: 1 })
        expect(ledger.tasks.car).toMatchObject({
          id: 'car',
          title: '建模整车',
          done: true,
          staleDone: false,
          staleReasons: [],
        })
        expect(ledger.tasks.car.assignee).toEqual(sub)
        expect(ledger.tasks.car.progress).toMatchObject({ note: '完成大形', percent: 40 })
        expect(ledger.tasks.car.evidence).toEqual([
          expect.objectContaining({ id: 'ev-1', fresh: true }),
        ])
      } finally {
        store.close()
      }
    },
    20000,
  )

  it(
    'keeps no uncommitted events after a child dies inside a transaction',
    async () => {
      const dir = tempDir()
      const file = path.join(dir, 'ledger.db')
      const events = [created(0, 'car', 'id-0'), assigned(1, 'car', 'id-1')]
      const script = path.join(dir, 'uncommitted-then-kill.mjs')
      writeFileSync(script, uncommittedThenKillScript(events), 'utf8')

      const result = await runChild(script, file)
      expect(result.signal === 'SIGKILL' || result.code !== 0).toBe(true)

      const store = openLedgerStore(file)
      try {
        expect(store.read()).toEqual([])
        expect(deriveLedger([]).tasks).toEqual({})
      } finally {
        store.close()
      }
    },
    20000,
  )
})
