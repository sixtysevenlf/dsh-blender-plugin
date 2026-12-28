/**
 * 3.8 只读任务投影读 API：按与 3.7 相同的哈希路径定位账本，无写副作用地读取既有磁盘数据库，
 * 校验 profile/session/root/task 范围并返回单调游标快照。不提供任何写接口。
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { LedgerPathError, resolveLedgerFile } from './ledger-path.js'
import { LATEST_SCHEMA_VERSION } from './migrations.js'
import {
  buildProjectionSnapshot,
  isProjectionCursor,
  type ProjectionCursor,
  type TaskProjectionScope,
  type TaskProjectionSnapshot,
} from './projection.js'
import type { RevisionProvider } from './freshness.js'
import { deriveServiceLedger } from './rollup.js'
import { parseTaskEvent } from './schema.js'
import type { DerivedLedger, TaskEvent } from './types.js'

const PLACEHOLDER_IDS = new Set(['unknown-agent', 'unknown-session'])
const PROFILES = new Set(['web', 'desktop'])

export type TaskProjectionFailureCode =
  | 'invalid_request'
  | 'scope_forbidden'
  | 'invalid_cursor'
  | 'cursor_ahead'
  | 'ledger_missing'
  | 'ledger_busy'
  | 'ledger_unavailable'
  | 'schema_unsupported'
  | 'task_not_found'

export interface TaskProjectionFailure {
  ok: false
  code: TaskProjectionFailureCode
  message: string
}

export type ReadOnlyLedgerResult = { ok: true; events: TaskEvent[] } | TaskProjectionFailure

export interface TaskProjectionReadRequest {
  home: string
  scope: TaskProjectionScope
  provider?: RevisionProvider
  cursor?: ProjectionCursor
}

export type TaskProjectionReadResult =
  { ok: true; snapshot: TaskProjectionSnapshot; unchanged: boolean } | TaskProjectionFailure

function failure(code: TaskProjectionFailureCode, message: string): TaskProjectionFailure {
  return { ok: false, code, message }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validIdentifier(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > 256 || value.trim() !== value) return false
  if (PLACEHOLDER_IDS.has(value)) return false
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return false
  }
  return true
}

export { resolveLedgerFile }

type ScopeResult = { ok: true; scope: TaskProjectionScope } | TaskProjectionFailure

function validateScope(value: unknown): ScopeResult {
  if (!isRecord(value)) return failure('scope_forbidden', 'read scope is not permitted')
  const { profile, sessionId, rootId, taskId } = value
  if (typeof profile !== 'string' || !PROFILES.has(profile)) {
    return failure('scope_forbidden', 'read scope is not permitted')
  }
  if (!validIdentifier(sessionId) || !validIdentifier(rootId)) {
    return failure('scope_forbidden', 'read scope is not permitted')
  }
  if (sessionId !== rootId) return failure('scope_forbidden', 'read scope is not permitted')
  if (taskId !== undefined && !validIdentifier(taskId)) {
    return failure('scope_forbidden', 'read scope is not permitted')
  }
  return {
    ok: true,
    scope:
      taskId === undefined
        ? { profile, sessionId, rootId }
        : { profile, sessionId, rootId, taskId },
  }
}

function checkLedgerFile(file: string): TaskProjectionFailure | null {
  if (typeof file !== 'string' || file.trim() === '' || file.includes('\0')) {
    return failure('invalid_request', 'ledger path is invalid')
  }
  let stats
  try {
    stats = statSync(file)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === 'ENOENT'
      ? failure('ledger_missing', 'ledger is not available for this session')
      : failure('ledger_unavailable', 'ledger cannot be read')
  }
  if (!stats.isFile()) return failure('ledger_unavailable', 'ledger cannot be read')
  return null
}

function hasPendingJournal(file: string): boolean {
  try {
    const stats = statSync(file + '-journal')
    return stats.isFile() && stats.size > 0
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
}

interface WalInfo {
  pageSize: number
  frameSize: number
  lastCommit: number
}

/** 只读解析 WAL 头与已提交帧；无效或已检查点的遗留 WAL 视为无待写内容。 */
function inspectWal(wal: Buffer): WalInfo | null {
  if (wal.length <= 32) return null
  const magic = wal.readUInt32BE(0)
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return null
  const rawPageSize = wal.readUInt32BE(8)
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize
  if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) return null
  const frameSize = 24 + pageSize
  if ((wal.length - 32) % frameSize !== 0) return null
  const salt1 = wal.readUInt32BE(16)
  const salt2 = wal.readUInt32BE(20)
  const frames = (wal.length - 32) / frameSize
  let lastCommit = -1
  for (let index = 0; index < frames; index += 1) {
    const offset = 32 + index * frameSize
    if (wal.readUInt32BE(offset + 8) !== salt1 || wal.readUInt32BE(offset + 12) !== salt2) break
    if (wal.readUInt32BE(offset) === 0) break
    if (wal.readUInt32BE(offset + 4) > 0) lastCommit = index
  }
  return lastCommit < 0 ? null : { pageSize, frameSize, lastCommit }
}

function walHasUncheckpointedPages(wal: Buffer, main: Buffer, info: WalInfo): boolean {
  for (let index = 0; index <= info.lastCommit; index += 1) {
    const offset = 32 + index * info.frameSize
    const pageNo = wal.readUInt32BE(offset)
    const pageStart = (pageNo - 1) * info.pageSize
    const frameStart = offset + 24
    if (pageStart < 0 || pageStart + info.pageSize > main.length) return true
    const frame = wal.subarray(frameStart, frameStart + info.pageSize)
    const page = main.subarray(pageStart, pageStart + info.pageSize)
    if (!frame.equals(page)) return true
  }
  return false
}

function hasPendingWal(file: string): boolean {
  let stats
  try {
    stats = statSync(file + '-wal')
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT'
  }
  if (!stats.isFile() || stats.size <= 32) return false
  let wal: Buffer
  let main: Buffer
  try {
    wal = readFileSync(file + '-wal')
    main = readFileSync(file)
  } catch {
    return true
  }
  const info = inspectWal(wal)
  if (!info) return false
  return walHasUncheckpointedPages(wal, main, info)
}

function hasPendingWrite(file: string): boolean {
  return hasPendingJournal(file) || hasPendingWal(file)
}

function readOnlyUri(file: string): string {
  return pathToFileURL(path.resolve(file)).href + '?mode=ro&immutable=1'
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name)
  return row !== undefined
}

function readStoredSchemaVersion(db: DatabaseSync): number | null {
  if (!tableExists(db, 'ledger_meta') || !tableExists(db, 'events')) return null
  const row = db.prepare("SELECT value FROM ledger_meta WHERE key = 'schema_version'").get()
  if (!row) return null
  const value = String(row.value)
  if (!/^\d+$/.test(value)) return null
  return Number(value)
}

function readStoredEvents(db: DatabaseSync): TaskEvent[] {
  const rows = db.prepare('SELECT payload FROM events ORDER BY seq ASC').all()
  const events: TaskEvent[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (!row || typeof row.payload !== 'string') throw new Error('corrupt payload')
    const parsed = parseTaskEvent(JSON.parse(row.payload) as unknown)
    if (parsed.seq !== index) throw new Error('corrupt seq')
    events.push(parsed)
  }
  return events
}

/**
 * 无写副作用读取既有磁盘账本：只用 file URI + immutable 只读打开，不迁移、不切换 WAL、
 * 不创建或删除 -shm/-wal。遗留 -shm/-wal 只要没有未检查点帧即忽略；仅当存在未检查点
 * WAL/回滚日志、schema 不匹配或库损坏时返回明确不可用，绝不返回空成功。
 */
export function readLedgerEventsReadOnly(file: string): ReadOnlyLedgerResult {
  const invalid = checkLedgerFile(file)
  if (invalid) return invalid
  if (hasPendingWrite(file)) {
    return failure('ledger_busy', 'ledger has pending writes; retry after the writer commits')
  }
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(readOnlyUri(file), { readOnly: true })
    const version = readStoredSchemaVersion(db)
    if (version === null) return failure('ledger_unavailable', 'ledger schema metadata is missing')
    if (version !== LATEST_SCHEMA_VERSION) {
      return failure(
        'schema_unsupported',
        'ledger schema version ' + String(version) + ' is not readable without migration',
      )
    }
    return { ok: true, events: readStoredEvents(db) }
  } catch {
    return existsSync(file)
      ? failure('ledger_unavailable', 'ledger cannot be read')
      : failure('ledger_missing', 'ledger is not available for this session')
  } finally {
    try {
      db?.close()
    } catch {
      /* 关闭失败不改变读取结果 */
    }
  }
}

/** 只读读取指定 profile/root 的任务投影；条件游标匹配时返回 unchanged 与同一快照。 */
export function readTaskProjection(request: TaskProjectionReadRequest): TaskProjectionReadResult {
  if (!isRecord(request)) return failure('invalid_request', 'request must be an object')
  const home = request.home
  if (typeof home !== 'string' || home.trim() === '' || !path.isAbsolute(home)) {
    return failure('invalid_request', 'home must be an absolute path')
  }
  const scopeResult = validateScope(request.scope)
  if (!scopeResult.ok) return scopeResult
  const cursor = request.cursor
  if (cursor !== undefined && !isProjectionCursor(cursor)) {
    return failure('invalid_cursor', 'cursor is malformed')
  }
  const scope = scopeResult.scope
  let file: string
  try {
    file = resolveLedgerFile(home, scope.profile, scope.rootId)
  } catch (error) {
    if (error instanceof LedgerPathError && error.code !== 'invalid_home') {
      return failure('scope_forbidden', 'read scope is not permitted')
    }
    return failure('invalid_request', 'ledger path input is not valid')
  }
  const read = readLedgerEventsReadOnly(file)
  if (!read.ok) return read
  let derived: DerivedLedger
  try {
    derived = deriveServiceLedger(read.events, request.provider)
  } catch {
    return failure('ledger_unavailable', 'ledger state could not be derived')
  }
  if (scope.taskId !== undefined && !Object.hasOwn(derived.tasks, scope.taskId)) {
    return failure('task_not_found', 'task is not present in this ledger')
  }
  let snapshot: TaskProjectionSnapshot
  try {
    snapshot = buildProjectionSnapshot(derived, scope)
  } catch {
    return failure('ledger_unavailable', 'ledger projection could not be built')
  }
  if (cursor === undefined) return { ok: true, snapshot, unchanged: false }
  if (cursor.seq > snapshot.cursor.seq) {
    return failure('cursor_ahead', 'cursor is newer than the ledger revision')
  }
  const unchanged =
    cursor.seq === snapshot.cursor.seq && cursor.revision === snapshot.cursor.revision
  return { ok: true, snapshot, unchanged }
}
