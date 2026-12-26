/**
 * Single cross-process lock for shared vision assets (shared vision).
 *
 * Every write below `<shared root>/vision/` that can race across profiles
 * (model download, models.yml/labels merge, managed venv install/upgrade) uses
 * exactly this one file: `<shared root>/vision/install.lock`.
 *
 * Liveness follows the shared process-start normalization: a recorded pid is only
 * trusted when its process start time can be read and matches the lock record.
 * If the start time cannot be read, acquisition fails closed (busy/timeout)
 * instead of guessing or stealing a live lock.
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { readProcessStartedAt } from '../capabilities/process-supervisor.js'

export const SHARED_LOCK_VERSION = 1 as const
export const SHARED_LOCK_FILE = 'install.lock'
export const DEFAULT_LOCK_TIMEOUT_MS = 5_000
export const DEFAULT_LOCK_RETRY_MS = 25
export const DEFAULT_LOCK_MAX_RETRY_MS = 200
/** A malformed lock must outlive this grace period before it is treated as stale. */
export const DEFAULT_LOCK_MALFORMED_STALE_MS = 30_000

export interface SharedVisionLockRecord {
  version: 1
  pid: number
  processStartedAt: number
  hostId: string
  acquiredAt: number
}

export interface SharedVisionLockOptions {
  env?: NodeJS.ProcessEnv
  hostId?: string
  pid?: number
  processStartedAt?: number
  selfProcessStartedAt?: () => number | null
  readProcessStartedAt?: (pid: number) => number | null
  isProcessAlive?: (pid: number) => boolean | null
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  timeoutMs?: number
  retryMs?: number
  maxRetryMs?: number
  malformedStaleMs?: number
}

export interface SharedVisionLockHandle {
  path: string
  record: SharedVisionLockRecord
  release(): void
}

export class SharedLockError extends Error {
  readonly code = 'vision_install_busy'
  readonly details: Record<string, unknown>

  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message)
    this.name = 'SharedLockError'
    this.details = details
  }
}

export function sharedLockPath(sharedRoot: string): string {
  return path.join(path.resolve(sharedRoot), 'vision', SHARED_LOCK_FILE)
}

// process-start-compatible process start reader lives in the process supervisor.
export interface ProcessStartAdapter {
  platform: NodeJS.Platform
  readFileSync?: (file: string, encoding: 'utf8') => string
  execFileSync?: (
    file: string,
    args: string[],
    options?: { encoding?: 'utf8'; timeout?: number; windowsHide?: boolean },
  ) => string
  clockTicksPerSecond?: number
}

export function selfProcessStartedAtOrNull(pid: number = process.pid): number | null {
  return readProcessStartedAt(pid)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function validateRecord(value: unknown): SharedVisionLockRecord | null {
  if (!isRecord(value)) return null
  const allowed = new Set(['version', 'pid', 'processStartedAt', 'hostId', 'acquiredAt'])
  if (Object.keys(value).some((key) => !allowed.has(key))) return null
  if (value.version !== SHARED_LOCK_VERSION) return null
  if (!isPositiveInt(value.pid)) return null
  if (!isPositiveInt(value.processStartedAt)) return null
  if (!isPositiveInt(value.acquiredAt)) return null
  if (typeof value.hostId !== 'string') return null
  const hostId = value.hostId.trim()
  if (!hostId || hostId.length > 128) return null
  return {
    version: 1,
    pid: value.pid,
    processStartedAt: value.processStartedAt,
    hostId,
    acquiredAt: value.acquiredAt,
  }
}

function parseRecord(raw: string): SharedVisionLockRecord | null {
  try {
    return validateRecord(JSON.parse(raw))
  } catch {
    return null
  }
}

function defaultProcessAlive(pid: number): boolean | null {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return false
    if (code === 'EPERM') return true
    return null
  }
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function readLockFile(lockPath: string): { raw: string; record: SharedVisionLockRecord } | null {
  try {
    const raw = fs.readFileSync(lockPath, 'utf8')
    const record = parseRecord(raw)
    return record ? { raw, record } : null
  } catch {
    return null
  }
}

function reclaimIfUnchanged(lockPath: string, expectedRaw: string): void {
  try {
    if (fs.readFileSync(lockPath, 'utf8') !== expectedRaw) return
  } catch {
    return
  }
  try {
    fs.unlinkSync(lockPath)
  } catch {
    /* another process may have reclaimed it first */
  }
}

/**
 * A creator opens the lock with O_EXCL and then writes its record. A killed or
 * interrupted writer can therefore leave an empty/partial file that can never
 * become a valid record. Keep fail-closed behavior during the write grace
 * window, then quarantine such a record without destroying its evidence.
 */
function quarantineIfStaleMalformed(
  lockPath: string,
  expectedRaw: string,
  now: number,
  staleMs: number,
): boolean {
  let currentRaw: string
  let mtimeMs: number
  try {
    currentRaw = fs.readFileSync(lockPath, 'utf8')
    if (currentRaw !== expectedRaw) return false
    mtimeMs = fs.statSync(lockPath).mtimeMs
  } catch {
    return false
  }
  if (!Number.isFinite(mtimeMs) || now - mtimeMs < staleMs) return false
  const quarantinePath =
    lockPath +
    '.malformed-' +
    String(now) +
    '-' +
    String(process.pid) +
    '-' +
    randomBytes(6).toString('hex')
  try {
    fs.renameSync(lockPath, quarantinePath)
    return true
  } catch {
    return false
  }
}

function resolveSharedLockIdentity(
  lockPath: string,
  ownPid: number,
  options: SharedVisionLockOptions,
): { ownStarted: number; hostId: string } {
  let ownStarted = options.processStartedAt
  if (!isPositiveInt(ownStarted)) {
    try {
      const readSelf = options.selfProcessStartedAt ?? (() => selfProcessStartedAtOrNull(ownPid))
      const value = readSelf()
      ownStarted = value === null || value === undefined ? undefined : value
    } catch {
      ownStarted = undefined
    }
  }
  if (!isPositiveInt(ownStarted)) {
    throw new SharedLockError('无法读取当前进程启动时间，拒绝创建共享视觉锁', {
      lockPath,
      reason: 'process_start_unavailable',
    })
  }
  const env = options.env ?? process.env
  const hostId = String(options.hostId ?? env.DSH_HOST_ID ?? 'host-' + String(ownPid)).trim()
  if (!hostId) {
    throw new SharedLockError('共享视觉锁缺少 hostId', {
      lockPath,
      reason: 'host_id_unavailable',
    })
  }
  return { ownStarted, hostId }
}

function makeSharedLockHandle(
  lockPath: string,
  candidate: SharedVisionLockRecord,
): SharedVisionLockHandle {
  let released = false
  return {
    path: lockPath,
    record: candidate,
    release(): void {
      if (released) return
      released = true
      const current = readLockFile(lockPath)
      if (!current) return
      if (
        current.record.pid !== candidate.pid ||
        current.record.processStartedAt !== candidate.processStartedAt ||
        current.record.acquiredAt !== candidate.acquiredAt ||
        current.record.hostId !== candidate.hostId
      ) {
        return
      }
      try {
        fs.unlinkSync(lockPath)
      } catch {
        /* best effort */
      }
    },
  }
}

export async function acquireSharedVisionLock(
  sharedRoot: string,
  options: SharedVisionLockOptions = {},
): Promise<SharedVisionLockHandle> {
  const lockPath = sharedLockPath(sharedRoot)
  const ownPid = options.pid ?? process.pid
  const { ownStarted, hostId } = resolveSharedLockIdentity(lockPath, ownPid, options)
  const nowFn = options.now ?? Date.now
  const sleep = options.sleep ?? defaultSleep
  const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS)
  const retryMs = Math.max(1, options.retryMs ?? DEFAULT_LOCK_RETRY_MS)
  const maxRetryMs = Math.max(retryMs, options.maxRetryMs ?? DEFAULT_LOCK_MAX_RETRY_MS)
  const malformedStaleMs = Math.max(0, options.malformedStaleMs ?? DEFAULT_LOCK_MALFORMED_STALE_MS)
  const readStarted = options.readProcessStartedAt ?? ((pid: number) => readProcessStartedAt(pid))
  const probeAlive = options.isProcessAlive ?? defaultProcessAlive
  const deadline = nowFn() + timeoutMs
  let delay = retryMs

  fs.mkdirSync(path.dirname(lockPath), { recursive: true })

  for (;;) {
    const acquiredAt = nowFn()
    const candidate: SharedVisionLockRecord = {
      version: 1,
      pid: ownPid,
      processStartedAt: ownStarted,
      hostId,
      acquiredAt,
    }
    try {
      fs.writeFileSync(lockPath, JSON.stringify(candidate), {
        encoding: 'utf8',
        flag: 'wx',
        mode: 0o600,
      })
      return makeSharedLockHandle(lockPath, candidate)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') {
        throw new SharedLockError(
          '无法创建共享视觉锁：' + (error instanceof Error ? error.message : String(error)),
          {
            lockPath,
            reason: 'lock_write_failed',
          },
        )
      }
    }

    let existingRaw: string
    let existing: SharedVisionLockRecord | null
    try {
      existingRaw = fs.readFileSync(lockPath, 'utf8')
      existing = parseRecord(existingRaw)
    } catch {
      // The holder may release between EEXIST and read; retry immediately.
      continue
    }
    let busyReason: string
    if (!existing || !existingRaw) {
      if (quarantineIfStaleMalformed(lockPath, existingRaw ?? '', nowFn(), malformedStaleMs)) {
        continue
      }
      busyReason = 'lock_malformed'
    } else {
      const alive = probeAlive(existing.pid)
      if (alive === false) {
        reclaimIfUnchanged(lockPath, existingRaw)
        continue
      }
      if (alive === null) {
        busyReason = 'process_liveness_unknown'
      } else {
        const observed = readStarted(existing.pid)
        if (observed === null) {
          busyReason = 'process_start_unavailable'
        } else if (observed !== existing.processStartedAt) {
          reclaimIfUnchanged(lockPath, existingRaw)
          continue
        } else {
          busyReason = 'lock_held'
        }
      }
    }

    const now = nowFn()
    if (now >= deadline) {
      throw new SharedLockError('共享视觉安装锁正被占用（' + String(busyReason) + '）', {
        lockPath,
        reason: busyReason,
        pid: existing?.pid ?? null,
        hostId: existing?.hostId ?? null,
        acquiredAt: existing?.acquiredAt ?? null,
      })
    }
    const wait = Math.max(1, Math.min(delay, maxRetryMs, deadline - now))
    await sleep(wait)
    delay = Math.min(delay * 2, maxRetryMs)
  }
}

export async function withSharedVisionLock<T>(
  sharedRoot: string,
  fn: (record: SharedVisionLockRecord) => T | Promise<T>,
  options: SharedVisionLockOptions = {},
): Promise<T> {
  const handle = await acquireSharedVisionLock(sharedRoot, options)
  try {
    return await fn(handle.record)
  } finally {
    handle.release()
  }
}
