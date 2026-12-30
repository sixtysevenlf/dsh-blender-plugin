import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  applyMigrations,
  LATEST_SCHEMA_VERSION,
} from '../../../../src/modeling/tasks/migrations.js'
import { deriveLedger } from '../../../../src/modeling/tasks/reducer.js'
import { LedgerEventError } from '../../../../src/modeling/tasks/schema.js'
import {
  LedgerStoreError,
  openLedgerStore,
  type LedgerStore,
} from '../../../../src/modeling/tasks/store.js'
import type { Actor, TaskEvent } from '../../../../src/modeling/tasks/types.js'

const roots: string[] = []
const stores: LedgerStore[] = []

const main: Actor = { id: 'main-1', role: 'main' }
const sub: Actor = { id: 'sub-1', role: 'sub' }

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dsh-tasks-store-'))
  roots.push(dir)
  return dir
}

function open(file: string): LedgerStore {
  const store = openLedgerStore(file)
  stores.push(store)
  return store
}

function expectStoreError(run: () => unknown, code: string): void {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(LedgerStoreError)
  expect((caught as LedgerStoreError).code).toBe(code)
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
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

function progressed(
  seq: number,
  note: string,
  percent: number,
  taskId = 'car',
  id = 'event-' + seq,
): TaskEvent {
  return {
    ...base(seq, id, sub),
    type: 'progress/reported',
    taskId,
    note,
    percent,
  }
}

afterEach(() => {
  for (const store of stores.splice(0)) {
    try {
      store.close()
    } catch {
      /* 已关闭 */
    }
  }
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

describe('ledger store', () => {
  it('persists appended events and reproduces the derived ledger', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    const events = [created(0), assigned(1), progressed(2, '完成大形', 40)]
    for (const event of events) store.append(event)

    expect(store.file).toBe(file)
    expect(store.schemaVersion).toBe(LATEST_SCHEMA_VERSION)
    const read = store.read()
    expect(read).toEqual(events)
    expect(deriveLedger(read)).toEqual(deriveLedger(events))
    const ledger = deriveLedger(read)
    expect(ledger.tasks.car.assignee).toEqual(sub)
    expect(ledger.tasks.car.progress).toMatchObject({ note: '完成大形', percent: 40 })
  })

  it('lets a new connection read committed events and continue the sequence', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const first = open(file)
    first.append(created(0))
    const second = open(file)
    expect(second.read()).toEqual([created(0)])
    second.append(assigned(1))
    expect(first.read()).toEqual([created(0), assigned(1)])
  })

  it('rolls back the whole appendMany batch when any event is rejected', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    expectStoreError(
      () => store.appendMany([created(0, 'car', 'id-0'), created(2, 'truck', 'id-2')]),
      'seq-mismatch',
    )
    expect(store.read()).toEqual([])
    store.appendMany([created(0), assigned(1)])
    expect(store.read().map((event) => event.seq)).toEqual([0, 1])
  })

  it('rejects non-contiguous seq, duplicate ids and malformed events', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    expectStoreError(() => store.append(created(1)), 'seq-mismatch')
    store.append(created(0, 'car', 'event-a'))
    expectStoreError(() => store.append(created(1, 'truck', 'event-a')), 'duplicate-event')
    expectStoreError(
      () => store.appendMany([assigned(1, 'car', 'event-b'), assigned(2, 'car', 'event-b')]),
      'duplicate-event',
    )
    const malformed = { ...created(1, 'truck', 'event-c'), type: 'task/deleted' }
    expect(() => store.append(malformed as unknown as TaskEvent)).toThrow(LedgerEventError)
    expect(store.read()).toEqual([created(0, 'car', 'event-a')])
  })

  it('serializes interleaved appends from two stores without gaps or duplicates', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const first = open(file)
    const second = open(file)
    first.append(created(0, 'task-a', 'id-0'))
    second.append(created(1, 'task-b', 'id-1'))
    first.append(created(2, 'task-c', 'id-2'))
    second.append(created(3, 'task-d', 'id-3'))

    const events = second.read()
    expect(events.map((event) => event.seq)).toEqual([0, 1, 2, 3])
    expect(new Set(events.map((event) => event.id)).size).toBe(4)
    expect(first.read()).toEqual(events)
    expect(Object.keys(deriveLedger(events).tasks).sort()).toEqual([
      'task-a',
      'task-b',
      'task-c',
      'task-d',
    ])
  })

  it('commits or rolls back transaction callbacks and runs nested callbacks directly', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    store.transaction(() => {
      store.append(created(0))
      store.transaction(() => store.append(assigned(1)))
    })
    expect(store.read().map((event) => event.seq)).toEqual([0, 1])

    expect(() =>
      store.transaction(() => {
        store.append(progressed(2, '不应留下', 50))
        throw new Error('回滚')
      }),
    ).toThrow('回滚')
    expect(store.read().map((event) => event.seq)).toEqual([0, 1])
  })

  it('rolls back an inner transaction error caught by the outer transaction', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    store.append(created(0, 'car', 'id-0'))

    store.transaction(() => {
      expect(() =>
        store.transaction(() => {
          store.append(assigned(1, 'car', 'inner-1'))
          throw new Error('内层回滚')
        }),
      ).toThrow('内层回滚')
      store.append(assigned(1, 'car', 'outer-1'))
    })

    const expected = [created(0, 'car', 'id-0'), assigned(1, 'car', 'outer-1')]
    expect(store.read()).toEqual(expected)
    expect(store.read().map((event) => event.seq)).toEqual([0, 1])
    const other = new DatabaseSync(file, { readOnly: true })
    try {
      const rows = other.prepare('SELECT seq, id FROM events ORDER BY seq ASC').all()
      expect(rows.map((row) => ({ seq: Number(row.seq), id: String(row.id) }))).toEqual([
        { seq: 0, id: 'id-0' },
        { seq: 1, id: 'outer-1' },
      ])
    } finally {
      other.close()
    }
  })

  it('rejects native async transaction callbacks before executing them', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    let executed = false
    const callback = async () => {
      executed = true
      store.append(created(0))
    }

    expectStoreError(() => store.transaction(callback), 'async-transaction')
    expect(executed).toBe(false)
    expect(store.read()).toEqual([])
  })

  it('rejects a promise returned from a transaction callback and rolls back its writes', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    expectStoreError(
      () =>
        store.transaction(() => {
          store.append(created(0))
          return Promise.resolve('later')
        }),
      'async-transaction',
    )
    expect(store.read()).toEqual([])
    const other = new DatabaseSync(file, { readOnly: true })
    try {
      expect(other.prepare('SELECT COUNT(*) AS count FROM events').get()).toMatchObject({
        count: 0,
      })
    } finally {
      other.close()
    }
    store.append(created(0))
    expect(store.read()).toEqual([created(0)])
  })

  it('rejects lazy thenables without invoking then or allowing deferred writes', async () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    let thenCalled = false
    const lazyThenable = {
      then(resolve: () => void) {
        thenCalled = true
        store.append(created(0))
        resolve()
      },
    }

    expectStoreError(() => store.transaction(() => lazyThenable), 'async-transaction')
    await flushMicrotasks()
    expect(thenCalled).toBe(false)
    expect(store.read()).toEqual([])
  })

  it('rejects queued writes scheduled by a rejected async transaction callback', async () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    expectStoreError(
      () => store.transaction(() => Promise.resolve().then(() => store.append(created(0)))),
      'async-transaction',
    )
    await flushMicrotasks()
    expect(store.read()).toEqual([])
    const other = new DatabaseSync(file, { readOnly: true })
    try {
      expect(other.prepare('SELECT COUNT(*) AS count FROM events').get()).toMatchObject({
        count: 0,
      })
    } finally {
      other.close()
    }
    store.append(created(0))
    expect(store.read()).toEqual([created(0)])
  })

  it('returns synchronous results and keeps successful nested transactions', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    const result = store.transaction(() => {
      store.append(created(0))
      const inner = store.transaction(() => {
        store.append(assigned(1))
        return 'inner'
      })
      expect(inner).toBe('inner')
      return 42
    })
    expect(result).toBe(42)
    expect(store.read()).toEqual([created(0), assigned(1)])
  })

  it('migrates an existing v1 database, backs it up and keeps old events readable', () => {
    const dir = tempDir()
    const file = path.join(dir, 'ledger.db')
    const legacy = new DatabaseSync(file)
    legacy.exec('PRAGMA busy_timeout=5000')
    expect(applyMigrations(legacy, file, { upTo: 1 })).toEqual({
      from: 0,
      to: 1,
      backup: null,
    })
    const oldEvent = created(0)
    legacy
      .prepare('INSERT INTO events (seq, id, at, type, task_id, payload) VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        oldEvent.seq,
        oldEvent.id,
        oldEvent.at,
        oldEvent.type,
        oldEvent.taskId,
        JSON.stringify(oldEvent),
      )
    legacy.close()

    const backup = file + '.v1.bak'
    expect(existsSync(backup)).toBe(false)
    const store = open(file)
    expect(store.schemaVersion).toBe(LATEST_SCHEMA_VERSION)
    expect(existsSync(backup)).toBe(true)
    expect(store.read()).toEqual([oldEvent])
    expect(deriveLedger(store.read()).tasks.car).toMatchObject({
      id: 'car',
      title: '建模整车',
      done: false,
    })

    const backupDb = new DatabaseSync(backup, { readOnly: true })
    try {
      expect(backupDb.prepare('SELECT COUNT(*) AS count FROM events').get()).toMatchObject({
        count: 1,
      })
      expect(
        backupDb.prepare("SELECT value FROM ledger_meta WHERE key = 'schema_version'").get(),
      ).toMatchObject({ value: '1' })
    } finally {
      backupDb.close()
    }
  })

  it('preserves an existing v1 backup and writes a fresh backup to another path', () => {
    const dir = tempDir()
    const file = path.join(dir, 'ledger.db')
    const legacy = new DatabaseSync(file)
    legacy.exec('PRAGMA busy_timeout=5000')
    expect(applyMigrations(legacy, file, { upTo: 1 })).toEqual({
      from: 0,
      to: 1,
      backup: null,
    })
    const oldEvent = created(0, 'car', 'legacy-0')
    legacy
      .prepare('INSERT INTO events (seq, id, at, type, task_id, payload) VALUES (?, ?, ?, ?, ?, ?)')
      .run(
        oldEvent.seq,
        oldEvent.id,
        oldEvent.at,
        oldEvent.type,
        oldEvent.taskId,
        JSON.stringify(oldEvent),
      )
    legacy.close()

    const existingBackup = file + '.v1.bak'
    const sentinel = Buffer.from('已有 v1 备份，不得覆盖\n', 'utf8')
    writeFileSync(existingBackup, sentinel)

    const db = new DatabaseSync(file)
    try {
      const result = applyMigrations(db, file)
      expect(result.from).toBe(1)
      expect(result.to).toBe(LATEST_SCHEMA_VERSION)
      const backup = result.backup
      expect(backup).not.toBeNull()
      if (backup === null) throw new Error('migration did not return a backup path')
      expect(backup).not.toBe(existingBackup)
      expect(existsSync(backup)).toBe(true)
      expect(readFileSync(existingBackup).equals(sentinel)).toBe(true)

      const backupDb = new DatabaseSync(backup, { readOnly: true })
      try {
        expect(backupDb.prepare('SELECT COUNT(*) AS count FROM events').get()).toMatchObject({
          count: 1,
        })
        expect(
          backupDb.prepare("SELECT value FROM ledger_meta WHERE key = 'schema_version'").get(),
        ).toMatchObject({ value: '1' })
        const stored = backupDb.prepare('SELECT payload FROM events WHERE id = ?').get('legacy-0')
        expect(JSON.parse(String(stored?.payload))).toEqual(oldEvent)
      } finally {
        backupDb.close()
      }
      expect(
        db.prepare("SELECT value FROM ledger_meta WHERE key = 'schema_version'").get(),
      ).toMatchObject({ value: String(LATEST_SCHEMA_VERSION) })
    } finally {
      db.close()
    }
  })

  it('refuses a database newer than the latest schema without modifying it', () => {
    const dir = tempDir()
    const file = path.join(dir, 'ledger.db')
    const store = open(file)
    store.append(created(0))
    store.close()

    const future = LATEST_SCHEMA_VERSION + 1
    const db = new DatabaseSync(file)
    db.prepare("UPDATE ledger_meta SET value = ? WHERE key = 'schema_version'").run(String(future))
    db.close()

    const before = readFileSync(file)
    const entriesBefore = readdirSync(dir).sort()
    let caught: unknown
    let unexpected: LedgerStore | undefined
    try {
      unexpected = openLedgerStore(file)
    } catch (error) {
      caught = error
    } finally {
      unexpected?.close()
    }
    expect(caught).toBeInstanceOf(LedgerStoreError)
    const error = caught as LedgerStoreError
    expect(error.code).toBe('schema-too-new')
    expect(error.message).toContain(String(future))
    expect(error.message).toContain(String(LATEST_SCHEMA_VERSION))
    expect(readFileSync(file).equals(before)).toBe(true)
    expect(readdirSync(dir).sort()).toEqual(entriesBefore)
  })

  it('closes idempotently and rejects operations after close', () => {
    const file = path.join(tempDir(), 'ledger.db')
    const store = open(file)
    store.append(created(0))
    store.close()
    expect(() => store.close()).not.toThrow()
    expectStoreError(() => store.read(), 'store-closed')
    expectStoreError(() => store.append(created(1)), 'store-closed')
    expectStoreError(() => store.appendMany([created(1)]), 'store-closed')
    expectStoreError(() => store.transaction(() => 1), 'store-closed')
  })
})
