// Task record persistence and publication state: one atomic JSON file per localRef under
// <profile home>/state/tripo/tasks/, strict whitelist, no artifacts/secrets.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { invalidRequest, TripoModuleError } from './errors.js'
import {
  corruptError,
  LOCAL_REF,
  normalizeLoadedRecord,
  normalizeTripoTaskRecord,
  serializeTripoTaskRecord,
  validateLocalRef,
} from './store-record.js'
import type { TripoTaskRecord, TripoTaskStoreIssue, TripoTaskStoreScan } from './store-record.js'
import { TaskRecordTransactionCoordinator } from './store-transaction.js'
import type { TripoTaskCommitListener, TripoTaskTransactionChange } from './store-transaction.js'
import { reserveObservationTicket as reserveRecordObservationTicket } from './record-transitions.js'

export {
  TRIPO_TASK_SCHEMA_VERSION,
  normalizeTripoTaskRecord,
  serializeTripoTaskRecord,
  taskRecordErrorData,
} from './store-record.js'

export type {
  TripoTaskCommit,
  TripoTaskCommitListener,
  TripoTaskTransactionChange,
} from './store-transaction.js'

export type {
  TripoRecordLocalStatus,
  TripoTaskPublication,
  TripoTaskPublicationExpected,
  TripoTaskRecord,
  TripoTaskStoreIssue,
  TripoTaskStoreScan,
} from './store-record.js'

export class TripoTaskStore {
  readonly profileHome: string
  readonly tasksDir: string
  private readonly transactions: TaskRecordTransactionCoordinator

  constructor(profileHome: string) {
    if (typeof profileHome !== 'string' || profileHome.trim().length === 0) {
      throw invalidRequest('profileHome', 'profileHome is required')
    }
    this.profileHome = path.resolve(profileHome)
    this.tasksDir = path.join(this.profileHome, 'state', 'tripo', 'tasks')
    this.transactions = new TaskRecordTransactionCoordinator(
      (localRef) => this.read(localRef),
      (record) => this.write(record),
    )
  }

  async transact(
    localRef: string,
    change: TripoTaskTransactionChange,
  ): Promise<TripoTaskRecord | null> {
    return this.transactions.transact(localRef, change)
  }

  subscribe(listener: TripoTaskCommitListener): () => void {
    return this.transactions.subscribe(listener)
  }

  pendingTransactionKeys(): string[] {
    return this.transactions.pendingKeys()
  }

  async reserveObservationTicket(
    localRef: string,
  ): Promise<{ record: TripoTaskRecord; seq: number } | null> {
    let seq = 0
    let reserved = false
    const committed = await this.transactions.transact(localRef, (latest) => {
      if (!latest) return null
      const next = reserveRecordObservationTicket(latest)
      seq = next.seq
      reserved = true
      return next.record
    })
    if (!committed || !reserved) return null
    return { record: committed, seq }
  }

  private recordPath(localRef: string): string {
    const safe = validateLocalRef(localRef)
    const file = path.join(this.tasksDir, `${safe}.json`)
    const relative = path.relative(this.tasksDir, file)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw invalidRequest('localRef', 'localRef escapes the task store')
    }
    return file
  }

  async write(record: TripoTaskRecord): Promise<TripoTaskRecord> {
    const normalized = normalizeTripoTaskRecord(record)
    const serialized = serializeTripoTaskRecord(normalized)
    const target = this.recordPath(normalized.localRef)
    fs.mkdirSync(this.tasksDir, { recursive: true })
    const temp = path.join(
      this.tasksDir,
      `.${normalized.localRef}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
    )
    let fd: number | undefined
    try {
      fd = fs.openSync(temp, 'wx', 0o600)
      fs.writeFileSync(fd, serialized, 'utf8')
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = undefined
      fs.renameSync(temp, target)
    } catch (error) {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd)
        } catch {
          // ignore cleanup close failure
        }
      }
      try {
        fs.unlinkSync(temp)
      } catch {
        // temp may not exist
      }
      if (error instanceof TripoModuleError) throw error
      throw new TripoModuleError({
        code: 'tripo_invalid_request',
        message: 'Unable to persist task record',
        retryable: false,
        details: { field: 'record', localRef: normalized.localRef },
      })
    }
    return JSON.parse(serialized) as TripoTaskRecord
  }

  async read(localRef: string): Promise<TripoTaskRecord | null> {
    const safe = validateLocalRef(localRef)
    const file = this.recordPath(safe)
    let raw: string
    try {
      raw = fs.readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw corruptError(safe, path.basename(file), 'unreadable file')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw corruptError(safe, path.basename(file), 'invalid JSON')
    }
    return normalizeLoadedRecord(parsed, safe, path.basename(file))
  }

  async list(): Promise<TripoTaskStoreScan> {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(this.tasksDir, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { records: [], errors: [] }
      }
      throw new TripoModuleError({
        code: 'tripo_invalid_request',
        message: 'Unable to read task store',
        retryable: false,
        details: { field: 'record' },
      })
    }
    const records: TripoTaskRecord[] = []
    const errors: TripoTaskStoreIssue[] = []
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) continue
      const localRef = entry.name.slice(0, -'.json'.length)
      const file = path.join(this.tasksDir, entry.name)
      try {
        if (!LOCAL_REF.test(localRef) || localRef.includes('..')) {
          throw corruptError(localRef, entry.name, 'invalid localRef file name')
        }
        const raw = fs.readFileSync(file, 'utf8')
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch {
          throw corruptError(localRef, entry.name, 'invalid JSON')
        }
        records.push(normalizeLoadedRecord(parsed, localRef, entry.name))
      } catch (error) {
        const issueError =
          error instanceof TripoModuleError
            ? error
            : corruptError(localRef, entry.name, 'unreadable file')
        errors.push({ file: entry.name, localRef, error: issueError })
      }
    }
    return { records, errors }
  }

  async remove(localRef: string): Promise<boolean> {
    const file = this.recordPath(localRef)
    try {
      fs.unlinkSync(file)
      return true
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false
      throw new TripoModuleError({
        code: 'tripo_invalid_request',
        message: 'Unable to remove task record',
        retryable: false,
        details: { field: 'record', localRef },
      })
    }
  }
}

export function createTripoTaskStore(profileHome: string): TripoTaskStore {
  return new TripoTaskStore(profileHome)
}
