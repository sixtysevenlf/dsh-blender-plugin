import { existsSync, rmSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'

/** 账本存储错误；code 是稳定的拒绝标识。 */
export class LedgerStoreError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'LedgerStoreError'
    this.code = code
  }
}

/** 单个 schema 迁移；每个迁移在自己的事务内执行并写入版本号。 */
export interface Migration {
  version: number
  up(db: DatabaseSync): void
}

/** 账本 schema 迁移列表，按 version 升序排列。 */
export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    up(db: DatabaseSync): void {
      db.exec(
        'CREATE TABLE ledger_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
      )
      db.exec(
        'CREATE TABLE events (' +
          'seq INTEGER PRIMARY KEY, ' +
          'id TEXT NOT NULL UNIQUE, ' +
          'at INTEGER NOT NULL, ' +
          'type TEXT NOT NULL, ' +
          'task_id TEXT, ' +
          'payload TEXT NOT NULL' +
          ')',
      )
      db.exec("INSERT INTO ledger_meta (key, value) VALUES ('schema_version', '1')")
    },
  },
  {
    version: 2,
    up(db: DatabaseSync): void {
      db.exec('CREATE INDEX events_task_id_idx ON events(task_id)')
      db.exec('CREATE INDEX events_type_idx ON events(type)')
      db.exec("UPDATE ledger_meta SET value = '2' WHERE key = 'schema_version'")
    },
  },
]

/** 当前支持的最新 schema 版本。 */
export const LATEST_SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version

/** 迁移选项；upTo 用于测试构造旧版本数据库。 */
export interface MigrationOptions {
  upTo?: number
}

/** 迁移结果：起始版本、结束版本与备份路径（无备份时为 null）。 */
export interface MigrationResult {
  from: number
  to: number
  backup: string | null
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name)
  return row !== undefined
}

/** 读取当前 schema 版本；尚未建表的空库视为版本 0。 */
function readSchemaVersion(db: DatabaseSync): number {
  if (!tableExists(db, 'ledger_meta')) return 0
  const row = db
    .prepare("SELECT value FROM ledger_meta WHERE key = 'schema_version'")
    .get()
  if (!row) return 0
  const value = String(row.value)
  if (!/^\d+$/.test(value)) {
    throw new LedgerStoreError(
      'invalid-schema-version',
      'ledger schema_version is not a non-negative integer: ' + value,
    )
  }
  return Number(value)
}

function hasStoredEvents(db: DatabaseSync): boolean {
  if (!tableExists(db, 'events')) return false
  const row = db.prepare('SELECT COUNT(*) AS count FROM events').get()
  return row !== undefined && Number(row.count) > 0
}

/** 用 VACUUM INTO 生成一致性备份；目标已存在时先删除旧备份。 */
function createBackup(db: DatabaseSync, file: string, from: number): string {
  const backup = file + '.v' + String(from) + '.bak'
  if (existsSync(backup)) rmSync(backup, { force: true })
  db.exec("VACUUM INTO '" + backup.replace(/'/g, "''") + "'")
  return backup
}

function runMigration(db: DatabaseSync, migration: Migration): void {
  db.exec('BEGIN IMMEDIATE')
  try {
    migration.up(db)
    db.exec('COMMIT')
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* 回滚失败时保留原始错误 */
    }
    throw error
  }
}

/**
 * 按版本顺序应用迁移。库版本高于最新版本时抛出 schema-too-new 且不修改文件；
 * 已有内容的旧库在迁移前先用 VACUUM INTO 生成备份。
 */
export function applyMigrations(
  db: DatabaseSync,
  file: string,
  options: MigrationOptions = {},
): MigrationResult {
  const from = readSchemaVersion(db)
  if (from > LATEST_SCHEMA_VERSION) {
    throw new LedgerStoreError(
      'schema-too-new',
      'ledger schema version ' +
        String(from) +
        ' is newer than supported version ' +
        String(LATEST_SCHEMA_VERSION),
    )
  }
  const requested = options.upTo ?? LATEST_SCHEMA_VERSION
  if (!Number.isInteger(requested) || requested < 0) {
    throw new LedgerStoreError(
      'invalid-migration-target',
      'upTo must be a non-negative integer, got ' + String(requested),
    )
  }
  const target = Math.min(requested, LATEST_SCHEMA_VERSION)
  if (from >= target) return { from, to: from, backup: null }
  let backup: string | null = null
  if (from > 0 || hasStoredEvents(db)) backup = createBackup(db, file, from)
  for (const migration of MIGRATIONS) {
    if (migration.version <= from || migration.version > target) continue
    runMigration(db, migration)
  }
  return { from, to: readSchemaVersion(db), backup }
}
