/**
 * Single-writer lock for a profile-private home.
 *
 * The lock file is created atomically under <profile home>/.dsh-blender-profile.lock
 * and records hostId, pid, process start time and an ownership token. A lock is
 * stale only when its pid is dead or its pid was reused by a different process
 * (observed start time differs). If the start time cannot be read while the pid
 * is alive, acquisition fails closed with profile_in_use. A same-host/same-pid
 * reload waits a bounded time for the previous disposer to release the lock.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { readProcessStartedAt, selfProcessStartedAt } from './process-start.js'

export const PROFILE_LOCK_FILENAME = '.dsh-blender-profile.lock'

export interface ProfileLockRecord {
  version: 1
  hostId: string
  pid: number
  processStartedAt: number
  token: string
}

export interface ProfileLockError {
  code: 'profile_in_use' | 'profile_lock_failed'
  message: string
  owner?: ProfileLockRecord | null
}

export type AcquireProfileLockResult =
  | {
      ok: true
      path: string
      lock: ProfileLockRecord
      release: () => void
    }
  | { ok: false; error: ProfileLockError }

export interface AcquireProfileLockOptions {
  home: string
  hostId: string
  pid?: number
  processStartedAt?: number
  readProcessStartedAt?: (pid: number) => number | null
  isPidAlive?: (pid: number) => boolean
  reloadWaitMs?: number
  sleep?: (ms: number) => void
}

export function profileLockPath(home: string): string {
  return path.join(path.resolve(home), PROFILE_LOCK_FILENAME)
}

function errorCode(error: unknown): string {
  return error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code || '')
    : ''
}

function defaultIsPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // ESRCH proves the pid is gone; EPERM still means a process exists.
    return errorCode(error) !== 'ESRCH'
  }
}

function defaultSleep(ms: number): void {
  const wait = Math.max(0, Math.min(50, Math.floor(ms)))
  if (wait <= 0) return
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait)
  } catch {
    // Environments without SharedArrayBuffer still try again immediately.
  }
}

function parseLock(raw: string): ProfileLockRecord | null {
  try {
    const parsed = JSON.parse(raw) as Partial<ProfileLockRecord>
    if (!parsed || typeof parsed !== 'object') return null
    if (parsed.version !== 1) return null
    if (typeof parsed.hostId !== 'string' || !parsed.hostId.trim()) return null
    if (!Number.isInteger(parsed.pid) || Number(parsed.pid) <= 0) return null
    if (!Number.isFinite(parsed.processStartedAt)) return null
    if (typeof parsed.token !== 'string' || !parsed.token) return null
    return {
      version: 1,
      hostId: parsed.hostId,
      pid: Number(parsed.pid),
      processStartedAt: Number(parsed.processStartedAt),
      token: parsed.token,
    }
  } catch {
    return null
  }
}

type CreateResult = { status: 'created' } | { status: 'exists' } | { status: 'retry'; code: string }

function createExclusive(lockPath: string, record: ProfileLockRecord): CreateResult {
  let fd: number
  try {
    fd = fs.openSync(lockPath, 'wx', 0o600)
  } catch (error) {
    const code = errorCode(error)
    if (code === 'EEXIST') return { status: 'exists' }
    // Windows can briefly report EPERM/EBUSY while another handle is being
    // deleted. If the path still exists treat it as contention; otherwise
    // retry briefly before failing closed as profile_lock_failed.
    if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
      if (fs.existsSync(lockPath)) return { status: 'exists' }
      return { status: 'retry', code }
    }
    throw error
  }
  try {
    fs.writeFileSync(fd, JSON.stringify(record))
  } catch (error) {
    try {
      fs.closeSync(fd)
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(lockPath)
    } catch {
      /* ignore */
    }
    throw error
  }
  try {
    fs.closeSync(fd)
  } catch {
    /* ignore */
  }
  return { status: 'created' }
}

function removeIfUnchanged(lockPath: string, raw: string): void {
  try {
    const current = fs.readFileSync(lockPath, 'utf8')
    if (current === raw) fs.unlinkSync(lockPath)
  } catch {
    /* another process already removed or replaced it */
  }
}

function makeRelease(lockPath: string, record: ProfileLockRecord): () => void {
  return () => {
    try {
      const raw = fs.readFileSync(lockPath, 'utf8')
      const current = parseLock(raw)
      if (!current) return
      if (
        current.token !== record.token ||
        current.hostId !== record.hostId ||
        current.pid !== record.pid ||
        current.processStartedAt !== record.processStartedAt
      ) {
        return
      }
      fs.unlinkSync(lockPath)
    } catch {
      /* best effort; never throw from a disposer */
    }
  }
}

function failure(
  code: ProfileLockError['code'],
  message: string,
  owner?: ProfileLockRecord | null,
): AcquireProfileLockResult {
  return {
    ok: false,
    error: owner === undefined ? { code, message } : { code, message, owner },
  }
}

interface PreparedProfileLock {
  home: string
  lockPath: string
  pid: number
  hostId: string
  processStartedAt: number
  readStart: (pid: number) => number | null
  isAlive: (pid: number) => boolean
  reloadWaitMs: number
  sleep: (ms: number) => void
  record: ProfileLockRecord
}

function prepareProfileLock(
  options: AcquireProfileLockOptions,
): { ok: true; prepared: PreparedProfileLock } | { ok: false; result: AcquireProfileLockResult } {
  const home = path.resolve(options.home)
  const lockPath = profileLockPath(home)
  const pid = options.pid ?? process.pid
  const hostId = String(options.hostId || '').trim()
  if (!hostId) {
    return {
      ok: false,
      result: failure('profile_lock_failed', 'profile_lock_failed: empty hostId'),
    }
  }
  let processStartedAt = options.processStartedAt
  if (processStartedAt === undefined) {
    try {
      processStartedAt = selfProcessStartedAt(pid)
    } catch (error) {
      return {
        ok: false,
        result: failure(
          'profile_lock_failed',
          'profile_lock_failed: ' + (error instanceof Error ? error.message : String(error)),
        ),
      }
    }
  }
  return {
    ok: true,
    prepared: {
      home,
      lockPath,
      pid,
      hostId,
      processStartedAt: Number(processStartedAt),
      readStart: options.readProcessStartedAt || ((target: number) => readProcessStartedAt(target)),
      isAlive: options.isPidAlive || defaultIsPidAlive,
      reloadWaitMs: Math.max(0, options.reloadWaitMs ?? 2000),
      sleep: options.sleep || defaultSleep,
      record: {
        version: 1,
        hostId,
        pid,
        processStartedAt: Number(processStartedAt),
        token: randomUUID(),
      },
    },
  }
}

type ExistingLockAction =
  | { kind: 'retry-corrupt'; corruptAttempts: number }
  | { kind: 'reclaimed' }
  | { kind: 'wait'; ms: number }
  | { kind: 'fail'; result: AcquireProfileLockResult }

function handleExistingProfileLock(
  prepared: PreparedProfileLock,
  raw: string,
  corruptAttempts: number,
  deadline: number,
): ExistingLockAction {
  const { lockPath, hostId, pid, processStartedAt, readStart, isAlive } = prepared
  const existing = parseLock(raw)
  if (!existing) {
    const next = corruptAttempts + 1
    if (next < 3) return { kind: 'retry-corrupt', corruptAttempts: next }
    removeIfUnchanged(lockPath, raw)
    return { kind: 'reclaimed' }
  }
  if (!isAlive(existing.pid)) {
    removeIfUnchanged(lockPath, raw)
    return { kind: 'reclaimed' }
  }
  let observed: number | null
  try {
    observed = readStart(existing.pid)
  } catch {
    observed = null
  }
  if (observed === null || !Number.isFinite(observed)) {
    return {
      kind: 'fail',
      result: failure(
        'profile_in_use',
        'profile_in_use: cannot verify lock owner process start time',
        existing,
      ),
    }
  }
  if (observed !== existing.processStartedAt) {
    removeIfUnchanged(lockPath, raw)
    return { kind: 'reclaimed' }
  }
  const isSelf =
    existing.hostId === hostId &&
    existing.pid === pid &&
    existing.processStartedAt === Number(processStartedAt)
  if (isSelf) {
    const remaining = deadline - Date.now()
    if (remaining > 0) return { kind: 'wait', ms: Math.min(20, remaining) }
    return {
      kind: 'fail',
      result: failure(
        'profile_in_use',
        'profile_in_use: previous plugin instance did not release the profile lock',
        existing,
      ),
    }
  }
  return {
    kind: 'fail',
    result: failure(
      'profile_in_use',
      'profile_in_use: profile is already open by another host',
      existing,
    ),
  }
}

export function acquireProfileLock(options: AcquireProfileLockOptions): AcquireProfileLockResult {
  const preparedResult = prepareProfileLock(options)
  if (!preparedResult.ok) return preparedResult.result
  const prepared = preparedResult.prepared
  const { home, lockPath, reloadWaitMs, sleep, record } = prepared

  try {
    fs.mkdirSync(home, { recursive: true })
  } catch (error) {
    return failure(
      'profile_lock_failed',
      'profile_lock_failed: cannot create profile home: ' +
        (error instanceof Error ? error.message : String(error)),
    )
  }

  const deadline = Date.now() + reloadWaitMs
  let corruptAttempts = 0
  let transientRetries = 0
  for (;;) {
    try {
      const created = createExclusive(lockPath, record)
      if (created.status === 'created') {
        return {
          ok: true,
          path: lockPath,
          lock: record,
          release: makeRelease(lockPath, record),
        }
      }
      if (created.status === 'retry') {
        transientRetries += 1
        if (transientRetries > 20) {
          return failure(
            'profile_lock_failed',
            'profile_lock_failed: cannot create lock file (' + created.code + ')',
          )
        }
        sleep(10)
        continue
      }
      transientRetries = 0
    } catch (error) {
      return failure(
        'profile_lock_failed',
        'profile_lock_failed: ' + (error instanceof Error ? error.message : String(error)),
      )
    }

    let raw: string
    try {
      raw = fs.readFileSync(lockPath, 'utf8')
    } catch (error) {
      if (errorCode(error) === 'ENOENT') continue
      return failure(
        'profile_lock_failed',
        'profile_lock_failed: ' + (error instanceof Error ? error.message : String(error)),
      )
    }

    const action = handleExistingProfileLock(prepared, raw, corruptAttempts, deadline)
    if (action.kind === 'retry-corrupt') {
      corruptAttempts = action.corruptAttempts
      sleep(10)
      continue
    }
    corruptAttempts = 0
    if (action.kind === 'reclaimed') continue
    if (action.kind === 'wait') {
      sleep(action.ms)
      continue
    }
    return action.result
  }
}
