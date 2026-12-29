/**
 * 3.8 只读任务投影读 API：按与 3.7 相同的哈希路径定位账本，无写副作用地读取既有磁盘数据库，
 * 校验 profile/session/root/task 范围并返回单调游标快照。不提供任何写接口。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, type BigIntStats } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import type { DeliveryProjectionContext } from './delivery-gate.js'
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
  delivery?: DeliveryProjectionContext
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

const WAL_MAGIC_LE = 0x377f0682
const WAL_MAGIC_BE = 0x377f0683
const WAL_VERSION = 3007000
const PENDING_MESSAGE = 'ledger has pending writes; retry after the writer commits'

interface WalChecksum {
  s1: number
  s2: number
}

function walChecksum(
  data: Buffer,
  start: number,
  end: number,
  bigEndian: boolean,
  seed1: number,
  seed2: number,
): WalChecksum {
  let s1 = seed1
  let s2 = seed2
  for (let offset = start; offset < end; offset += 8) {
    const word0 = bigEndian ? data.readUInt32BE(offset) : data.readUInt32LE(offset)
    const word1 = bigEndian ? data.readUInt32BE(offset + 4) : data.readUInt32LE(offset + 4)
    s1 = (s1 + word0 + s2) >>> 0
    s2 = (s2 + word1 + s1) >>> 0
  }
  return { s1, s2 }
}

type WalScanResult =
  | { status: 'clean' }
  | { status: 'busy' }
  | { status: 'unavailable' }
  | { status: 'committed'; pageSize: number; pages: Map<number, Buffer> }

/** 严格解析 WAL：校验头/帧校验和与盐；只采用匹配盐前缀，并记录每页最新已提交帧。 */
function parseWal(wal: Buffer): WalScanResult {
  if (wal.length < 32) return { status: 'unavailable' }
  const magic = wal.readUInt32BE(0)
  if (magic !== WAL_MAGIC_LE && magic !== WAL_MAGIC_BE) return { status: 'unavailable' }
  if (wal.readUInt32BE(4) !== WAL_VERSION) return { status: 'unavailable' }
  const rawPageSize = wal.readUInt32BE(8)
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize
  if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) {
    return { status: 'unavailable' }
  }
  const bigEndian = magic === WAL_MAGIC_BE
  const header = walChecksum(wal, 0, 24, bigEndian, 0, 0)
  if (header.s1 !== wal.readUInt32BE(24) || header.s2 !== wal.readUInt32BE(28)) {
    return { status: 'unavailable' }
  }
  const frameSize = 24 + pageSize
  if ((wal.length - 32) % frameSize !== 0) return { status: 'unavailable' }
  const frameCount = (wal.length - 32) / frameSize
  if (frameCount === 0) return { status: 'clean' }
  const salt1 = wal.readUInt32BE(16)
  const salt2 = wal.readUInt32BE(20)
  let seed = header
  let matched = 0
  let lastCommit = -1
  const pages = new Map<number, Buffer>()
  for (let index = 0; index < frameCount; index += 1) {
    const offset = 32 + index * frameSize
    if (wal.readUInt32BE(offset + 8) !== salt1 || wal.readUInt32BE(offset + 12) !== salt2) {
      if (index === 0) return { status: 'unavailable' }
      break
    }
    const pageNo = wal.readUInt32BE(offset)
    if (pageNo === 0) return { status: 'unavailable' }
    const frameSeed = walChecksum(wal, offset, offset + 8, bigEndian, seed.s1, seed.s2)
    seed = walChecksum(
      wal,
      offset + 24,
      offset + 24 + pageSize,
      bigEndian,
      frameSeed.s1,
      frameSeed.s2,
    )
    if (seed.s1 !== wal.readUInt32BE(offset + 16) || seed.s2 !== wal.readUInt32BE(offset + 20)) {
      return { status: 'unavailable' }
    }
    matched = index + 1
    if (wal.readUInt32BE(offset + 4) > 0) lastCommit = index
    pages.set(pageNo, wal.subarray(offset + 24, offset + 24 + pageSize))
  }
  if (lastCommit < 0 || lastCommit !== matched - 1) return { status: 'busy' }
  return { status: 'committed', pageSize, pages }
}

interface BarrierCheck {
  failure: TaskProjectionFailure | null
  fingerprint: string
}

function inspectJournal(file: string): BarrierCheck {
  try {
    const stats = statSync(file + '-journal', { bigint: true })
    if (!stats.isFile() || stats.size > 0n) {
      return { failure: failure('ledger_busy', PENDING_MESSAGE), fingerprint: '' }
    }
    return { failure: null, fingerprint: 'journal:empty:' + String(stats.mtimeNs) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { failure: null, fingerprint: 'journal:none' }
    }
    return { failure: failure('ledger_busy', PENDING_MESSAGE), fingerprint: '' }
  }
}

function inspectWal(file: string): BarrierCheck {
  let stats: BigIntStats
  try {
    stats = statSync(file + '-wal', { bigint: true })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { failure: null, fingerprint: 'wal:none' }
    }
    return {
      failure: failure('ledger_unavailable', 'ledger write-ahead log cannot be read'),
      fingerprint: '',
    }
  }
  if (!stats.isFile()) {
    return {
      failure: failure('ledger_unavailable', 'ledger write-ahead log cannot be read'),
      fingerprint: '',
    }
  }
  let wal: Buffer
  try {
    wal = readFileSync(file + '-wal')
  } catch {
    return {
      failure: failure('ledger_unavailable', 'ledger write-ahead log cannot be read'),
      fingerprint: '',
    }
  }
  const token = 'wal:' + String(stats.size) + ':' + createHash('sha256').update(wal).digest('hex')
  if (wal.length === 0) return { failure: null, fingerprint: token }
  const scan = parseWal(wal)
  if (scan.status === 'unavailable') {
    return {
      failure: failure('ledger_unavailable', 'ledger write-ahead log is corrupt'),
      fingerprint: token,
    }
  }
  if (scan.status === 'busy') {
    return { failure: failure('ledger_busy', PENDING_MESSAGE), fingerprint: token }
  }
  if (scan.status === 'committed') {
    let main: Buffer
    try {
      main = readFileSync(file)
    } catch {
      return { failure: failure('ledger_unavailable', 'ledger cannot be read'), fingerprint: token }
    }
    for (const [pageNo, page] of scan.pages) {
      const start = (pageNo - 1) * scan.pageSize
      if (start + scan.pageSize > main.length) {
        return { failure: failure('ledger_busy', PENDING_MESSAGE), fingerprint: token }
      }
      if (!main.subarray(start, start + scan.pageSize).equals(page)) {
        return { failure: failure('ledger_busy', PENDING_MESSAGE), fingerprint: token }
      }
    }
  }
  return { failure: null, fingerprint: token }
}

function inspectReadBarrier(file: string): BarrierCheck {
  const journal = inspectJournal(file)
  if (journal.failure) return journal
  const wal = inspectWal(file)
  if (wal.failure) return wal
  let stats: BigIntStats
  try {
    stats = statSync(file, { bigint: true })
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT'
    return {
      failure: missing
        ? failure('ledger_missing', 'ledger is not available for this session')
        : failure('ledger_unavailable', 'ledger cannot be read'),
      fingerprint: '',
    }
  }
  if (!stats.isFile()) {
    return { failure: failure('ledger_unavailable', 'ledger cannot be read'), fingerprint: '' }
  }
  return {
    failure: null,
    fingerprint: [
      String(stats.size),
      String(stats.mtimeNs),
      String(stats.ctimeNs),
      String(stats.ino),
      journal.fingerprint,
      wal.fingerprint,
    ].join('|'),
  }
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

function readLedgerDatabase(file: string): ReadOnlyLedgerResult {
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

/**
 * 无写副作用读取既有磁盘账本：只用 file URI + immutable 只读打开，不迁移、不切换 WAL、
 * 不创建或删除 -shm/-wal。读取前后各做一次只读屏障核查：待写 -journal、损坏/截断/无效盐
 * WAL 或未提交 WAL 帧明确失败；仅当已提交 WAL 最新页已全部检查点进主库且指纹未变时成功。
 */
export function readLedgerEventsReadOnly(file: string): ReadOnlyLedgerResult {
  const invalid = checkLedgerFile(file)
  if (invalid) return invalid
  const before = inspectReadBarrier(file)
  if (before.failure) return before.failure
  const result = readLedgerDatabase(file)
  if (!result.ok) return result
  const after = inspectReadBarrier(file)
  if (after.failure) return after.failure
  if (after.fingerprint !== before.fingerprint) {
    return failure('ledger_busy', 'ledger changed while it was being read; retry the read')
  }
  return result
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
  if (request.delivery !== undefined && !isRecord(request.delivery)) {
    return failure('invalid_request', 'delivery context must be an object')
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
    snapshot = buildProjectionSnapshot(
      derived,
      scope,
      request.delivery === undefined ? {} : { delivery: request.delivery },
    )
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
