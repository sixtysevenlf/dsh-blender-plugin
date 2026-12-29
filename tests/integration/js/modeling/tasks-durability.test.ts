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

interface ChildMarker {
  phase: string
  count: number
}

interface ChildResult {
  code: number | null
  signal: NodeJS.Signals | null
  markers: ChildMarker[]
}

function commitThenKillScript(events: TaskEvent[]): string {
  return [
    "import { writeSync } from 'node:fs'",
    'import { openLedgerStore } from ' + JSON.stringify(storeUrl),
    'const store = openLedgerStore(process.argv[2])',
    'const events = ' + JSON.stringify(events),
    'for (const event of events) store.append(event)',
    "writeSync(1, JSON.stringify({ phase: 'committed', count: store.read().length }) + '\\n')",
    "process.kill(process.pid, 'SIGKILL')",
  ].join('\n')
}

function uncommittedThenKillScript(events: TaskEvent[]): string {
  return [
    "import { writeSync } from 'node:fs'",
    'import { openLedgerStore } from ' + JSON.stringify(storeUrl),
    'const store = openLedgerStore(process.argv[2])',
    'const events = ' + JSON.stringify(events),
    'store.transaction(() => {',
    '  for (const event of events) store.append(event)',
    "  writeSync(1, JSON.stringify({ phase: 'uncommitted', count: store.read().length }) + '\\n')",
    "  process.kill(process.pid, 'SIGKILL')",
    '})',
  ].join('\n')
}

function concurrentWriterScript(prefix: string, rounds: number, perRound: number): string {
  return [
    'import { openLedgerStore } from ' + JSON.stringify(storeUrl),
    'const store = openLedgerStore(process.argv[2])',
    'const prefix = ' + JSON.stringify(prefix),
    'const rounds = ' + String(rounds),
    'const perRound = ' + String(perRound),
    'for (let round = 0; round < rounds; round += 1) {',
    '  store.transaction(() => {',
    '    const next = store.read().length',
    '    for (let index = 0; index < perRound; index += 1) {',
    '      const seq = next + index',
    '      store.append({',
    '        seq,',
    "        id: prefix + '-r' + String(round) + '-' + String(index),",
    '        at: 1_700_000_000_000 + seq,',
    "        actor: { id: prefix + '-writer', role: 'sub' },",
    "        type: 'progress/reported',",
    "        taskId: 'car',",
    "        note: prefix + '-r' + String(round) + '-' + String(index),",
    '        percent: (round * perRound + index) % 100,',
    '      })',
    '    }',
    '  })',
    '}',
    'store.close()',
  ].join('\n')
}

function runChild(scriptFile: string, dbFile: string): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptFile, dbFile], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    })
    let rawMarkers = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      rawMarkers += chunk
    })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      const markers = rawMarkers
        .split('\n')
        .filter((line) => line.trim() !== '')
        .map((line) => JSON.parse(line) as ChildMarker)
      resolve({ code, signal, markers })
    })
  })
}

afterEach(() => {
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('ledger durability across forced exits', () => {
  it('keeps every committed event after a child is killed immediately after commit', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'ledger.db')
    const events = committedEvents()
    const script = path.join(dir, 'commit-then-kill.mjs')
    writeFileSync(script, commitThenKillScript(events), 'utf8')

    const result = await runChild(script, file)
    expect(result.markers).toEqual([{ phase: 'committed', count: events.length }])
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
  }, 20000)

  it('keeps no uncommitted events after a child dies inside a transaction', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'ledger.db')
    const events = [created(0, 'car', 'id-0'), assigned(1, 'car', 'id-1')]
    const script = path.join(dir, 'uncommitted-then-kill.mjs')
    writeFileSync(script, uncommittedThenKillScript(events), 'utf8')

    const result = await runChild(script, file)
    expect(result.markers).toEqual([{ phase: 'uncommitted', count: events.length }])
    expect(result.signal === 'SIGKILL' || result.code !== 0).toBe(true)

    const store = openLedgerStore(file)
    try {
      expect(store.read()).toEqual([])
      expect(deriveLedger([]).tasks).toEqual({})
    } finally {
      store.close()
    }
  }, 20000)

  it('serializes concurrent transactions from two independent processes', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'ledger.db')
    const seed = openLedgerStore(file)
    try {
      seed.append(created(0, 'car', 'seed-0'))
    } finally {
      seed.close()
    }

    const rounds = 8
    const perRound = 3
    const prefixes = ['alpha', 'beta']
    const scripts = prefixes.map((prefix) => {
      const script = path.join(dir, prefix + '-writer.mjs')
      writeFileSync(script, concurrentWriterScript(prefix, rounds, perRound), 'utf8')
      return script
    })

    const results = await Promise.all(scripts.map((script) => runChild(script, file)))
    for (const result of results) {
      expect(result.code).toBe(0)
      expect(result.signal).toBeNull()
    }

    const store = openLedgerStore(file)
    try {
      const events = store.read()
      const total = 1 + prefixes.length * rounds * perRound
      expect(events).toHaveLength(total)
      expect(events.map((event) => event.seq)).toEqual(
        Array.from({ length: total }, (_, index) => index),
      )
      const ids = events.map((event) => event.id)
      expect(new Set(ids).size).toBe(total)
      expect(events[0]).toEqual(created(0, 'car', 'seed-0'))
      const writerIds = ids.filter((id) => id !== 'seed-0').sort()
      const expectedIds = prefixes
        .flatMap((prefix) =>
          Array.from({ length: rounds * perRound }, (_, offset) => {
            const round = Math.floor(offset / perRound)
            const index = offset % perRound
            return prefix + '-r' + String(round) + '-' + String(index)
          }),
        )
        .sort()
      expect(writerIds).toEqual(expectedIds)
    } finally {
      store.close()
    }
  }, 30000)
})
