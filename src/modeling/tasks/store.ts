import { DatabaseSync } from 'node:sqlite'
import { applyMigrations, LedgerStoreError } from './migrations.js'
import { parseTaskEvent } from './schema.js'
import type { TaskEvent } from './types.js'

export { LedgerStoreError }

/** 建模任务账本的事务持久存储接口。 */
export interface LedgerStore {
  readonly file: string
  readonly schemaVersion: number
  read(): TaskEvent[]
  append(event: TaskEvent): void
  appendMany(events: readonly TaskEvent[]): void
  transaction<T>(run: () => T): T
  close(): void
}

function readEventCount(db: DatabaseSync): number {
  const row = db.prepare('SELECT COUNT(*) AS count FROM events').get()
  if (!row) {
    throw new LedgerStoreError('corrupt-ledger', 'events count query returned no row')
  }
  return Number(row.count)
}

function eventExists(db: DatabaseSync, id: string): boolean {
  const row = db
    .prepare('SELECT 1 AS present FROM events WHERE id = ? LIMIT 1')
    .get(id)
  return row !== undefined
}

function insertEvent(db: DatabaseSync, event: TaskEvent): void {
  db.prepare(
    'INSERT INTO events (seq, id, at, type, task_id, payload) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    event.seq,
    event.id,
    event.at,
    event.type,
    event.taskId,
    JSON.stringify(event),
  )
}

/** 读取时重新解析并校验 payload，畸形记录直接抛错。 */
function parseStoredEvent(payload: unknown): TaskEvent {
  if (typeof payload !== 'string') {
    throw new LedgerStoreError('corrupt-event', 'stored event payload must be text')
  }
  let value: unknown
  try {
    value = JSON.parse(payload)
  } catch (error) {
    throw new LedgerStoreError(
      'corrupt-event',
      'stored event payload is not valid JSON: ' + String(error),
    )
  }
  return parseTaskEvent(value)
}

class SqliteLedgerStore implements LedgerStore {
  readonly file: string
  readonly schemaVersion: number
  private readonly db: DatabaseSync
  private depth = 0
  private savepointSeq = 0
  private closed = false

  constructor(file: string) {
    this.file = file
    const db = new DatabaseSync(file)
    this.db = db
    let schemaVersion: number
    try {
      db.exec('PRAGMA busy_timeout=5000')
      const result = applyMigrations(db, file)
      db.exec('PRAGMA journal_mode=WAL')
      schemaVersion = result.to
    } catch (error) {
      db.close()
      throw error
    }
    this.schemaVersion = schemaVersion
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new LedgerStoreError('store-closed', 'ledger store is closed: ' + this.file)
    }
  }

  private runTransaction<T>(run: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    this.depth = 1
    try {
      const result = run()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        this.db.exec('ROLLBACK')
      } catch {
        /* 回滚失败时保留原始错误 */
      }
      throw error
    } finally {
      this.depth = 0
    }
  }

  private runSavepoint<T>(run: () => T): T {
    this.savepointSeq += 1
    const name = 'ledger_sp_' + String(this.savepointSeq)
    this.db.exec('SAVEPOINT ' + name)
    try {
      const result = run()
      this.db.exec('RELEASE ' + name)
      return result
    } catch (error) {
      try {
        this.db.exec('ROLLBACK TO ' + name)
        this.db.exec('RELEASE ' + name)
      } catch {
        /* 回滚失败时保留原始错误 */
      }
      throw error
    }
  }

  private atomicWrite<T>(run: () => T): T {
    this.assertOpen()
    if (this.depth > 0) return this.runSavepoint(run)
    return this.runTransaction(run)
  }

  read(): TaskEvent[] {
    this.assertOpen()
    const rows = this.db
      .prepare('SELECT payload FROM events ORDER BY seq ASC')
      .all()
    return rows.map((row) => parseStoredEvent(row.payload))
  }

  append(event: TaskEvent): void {
    this.assertOpen()
    const parsed = parseTaskEvent(event)
    this.atomicWrite(() => {
      const count = readEventCount(this.db)
      if (parsed.seq !== count) {
        throw new LedgerStoreError(
          'seq-mismatch',
          'event seq ' +
            String(parsed.seq) +
            ' does not match ledger length ' +
            String(count),
        )
      }
      if (eventExists(this.db, parsed.id)) {
        throw new LedgerStoreError('duplicate-event', 'event id already exists: ' + parsed.id)
      }
      insertEvent(this.db, parsed)
    })
  }

  appendMany(events: readonly TaskEvent[]): void {
    this.assertOpen()
    const parsed = events.map((event) => parseTaskEvent(event))
    if (parsed.length === 0) return
    this.atomicWrite(() => {
      const count = readEventCount(this.db)
      const seen = new Set<string>()
      for (let index = 0; index < parsed.length; index += 1) {
        const event = parsed[index]
        const expected = count + index
        if (event.seq !== expected) {
          throw new LedgerStoreError(
            'seq-mismatch',
            'event seq ' +
              String(event.seq) +
              ' does not match ledger length ' +
              String(expected),
          )
        }
        if (seen.has(event.id) || eventExists(this.db, event.id)) {
          throw new LedgerStoreError(
            'duplicate-event',
            'event id already exists: ' + event.id,
          )
        }
        seen.add(event.id)
      }
      for (const event of parsed) insertEvent(this.db, event)
    })
  }

  transaction<T>(run: () => T): T {
    this.assertOpen()
    if (this.depth > 0) return run()
    return this.runTransaction(run)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.db.close()
  }
}

/** 打开或创建账本数据库；启用 WAL 与忙等超时并按 migrations.ts 迁移。 */
export function openLedgerStore(file: string): LedgerStore {
  return new SqliteLedgerStore(file)
}
