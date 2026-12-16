/**
 * User-level shared endpoint registry (shared registry).
 *
 * One atomic JSON record per active host lives under
 * `<shared root>/runtime/host-<sha256(hostId) first 16 hex>.json`. It is a
 * discovery hint and the single cross-profile owner/occupancy source; it is
 * never a port-resolution input or an authentication claim.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveSharedHome } from '../features/dnn/home.js'

export const ENDPOINT_SCHEMA_VERSION = 1 as const
export const ENDPOINT_HEARTBEAT_MS = 5000
export const ENDPOINT_TTL_MS = 20_000
export const ENDPOINT_MAX_BYTES = 4096
export const ENDPOINT_ADDRESS = '127.0.0.1' as const

const SAFE_HOST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const RECORD_FILE = /^host-[0-9a-f]{16}\.json$/

export interface EndpointRecord {
  schemaVersion: 1
  hostId: string
  profile: { label: string }
  pid: number
  port: number
  address: '127.0.0.1'
  startedAt: number
  heartbeatAt: number
  gatewayId?: string
}

export interface EndpointRegistryOptions {
  env?: NodeJS.ProcessEnv
  homedir?: string
  sharedHome?: string
  now?: () => number
}

export type HostEndpointInput = Omit<EndpointRecord, 'schemaVersion' | 'address' | 'profile'> & {
  schemaVersion?: 1
  address?: '127.0.0.1'
  profile: { label: string }
  startedAt?: number
  heartbeatAt?: number
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** Normalize an externally supplied hostId into a safe token. */
export function normalizeHostId(raw: unknown): string | null {
  const value = clean(raw)
  if (!value) return null
  if (SAFE_HOST_ID.test(value) && !value.includes('..')) return value
  const hash = createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16)
  return 'host-' + hash
}

export function endpointFileName(hostId: string): string {
  const safe = normalizeHostId(hostId)
  if (!safe) throw new Error('invalid hostId')
  return 'host-' + createHash('sha256').update(safe, 'utf8').digest('hex').slice(0, 16) + '.json'
}

export function endpointRegistryDir(options: EndpointRegistryOptions = {}): string {
  const shared =
    options.sharedHome !== undefined
      ? path.resolve(options.sharedHome)
      : resolveSharedHome(options.env ?? process.env, options.homedir ?? os.homedir()).root
  return path.join(shared, 'runtime')
}

export function endpointRegistryPath(
  hostId: string,
  options: EndpointRegistryOptions = {},
): string {
  return path.join(endpointRegistryDir(options), endpointFileName(hostId))
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function isEpochMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return !!e && (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

const ALLOWED_KEYS = new Set([
  'schemaVersion',
  'hostId',
  'profile',
  'pid',
  'port',
  'address',
  'startedAt',
  'heartbeatAt',
  'gatewayId',
])

/** Validate the fixed record schema (returns a normalized copy or null). */
export function validateEndpointRecord(value: unknown): EndpointRecord | null {
  if (!isPlainObject(value)) return null
  for (const key of Object.keys(value)) {
    if (!ALLOWED_KEYS.has(key)) return null
  }
  if (value.schemaVersion !== ENDPOINT_SCHEMA_VERSION) return null
  if (typeof value.hostId !== 'string') return null
  const hostId = normalizeHostId(value.hostId)
  if (!hostId || hostId !== value.hostId) return null
  const profile = value.profile
  if (!isPlainObject(profile)) return null
  if (Object.keys(profile).some((key) => key !== 'label')) return null
  const label = clean(profile.label)
  if (!label || label.length > 128) return null
  if (!isPositiveInt(value.pid)) return null
  if (!isPositiveInt(value.port) || value.port > 65535) return null
  if (value.address !== ENDPOINT_ADDRESS) return null
  if (!isEpochMs(value.startedAt) || !isEpochMs(value.heartbeatAt)) return null
  if (value.gatewayId !== undefined) {
    if (!clean(value.gatewayId) || clean(value.gatewayId).length > 128) return null
  }
  const record: EndpointRecord = {
    schemaVersion: 1,
    hostId,
    profile: { label },
    pid: value.pid,
    port: value.port,
    address: ENDPOINT_ADDRESS,
    startedAt: value.startedAt,
    heartbeatAt: value.heartbeatAt,
  }
  if (value.gatewayId !== undefined) record.gatewayId = clean(value.gatewayId)
  return record
}

function buildRecord(input: HostEndpointInput, options: EndpointRegistryOptions): EndpointRecord {
  if (input.schemaVersion !== undefined && input.schemaVersion !== 1) {
    throw new Error('invalid endpoint schemaVersion')
  }
  const now = (options.now ?? Date.now)()
  const hostId = normalizeHostId(input.hostId)
  if (!hostId) throw new Error('invalid endpoint hostId')
  const candidate = {
    schemaVersion: 1,
    hostId,
    profile: input.profile,
    pid: input.pid,
    port: input.port,
    address: input.address ?? ENDPOINT_ADDRESS,
    startedAt: input.startedAt ?? now,
    heartbeatAt: input.heartbeatAt ?? now,
    ...(input.gatewayId !== undefined ? { gatewayId: input.gatewayId } : {}),
  }
  const record = validateEndpointRecord(candidate)
  if (!record) throw new Error('invalid endpoint record')
  return record
}

function atomicWrite(
  file: string,
  record: EndpointRecord,
  options: EndpointRegistryOptions,
): EndpointRecord {
  const json = JSON.stringify(record, null, 2) + '\n'
  if (Buffer.byteLength(json, 'utf8') > ENDPOINT_MAX_BYTES) {
    throw new Error('endpoint record exceeds 4 KiB')
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp =
    file +
    '.tmp-' +
    String(process.pid) +
    '-' +
    String((options.now ?? Date.now)()) +
    '-' +
    Math.random().toString(16).slice(2)
  let fd: number | null = null
  try {
    fd = fs.openSync(tmp, 'wx', 0o600)
    fs.writeFileSync(fd, json, 'utf8')
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = null
    fs.renameSync(tmp, file)
    try {
      fs.chmodSync(file, 0o600)
    } catch {
      /* best effort on platforms without POSIX modes */
    }
    return record
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd)
      } catch {
        /* ignore */
      }
    }
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* ignore */
    }
    throw error
  }
}

/** Write/replace this host's own endpoint record atomically. */
export function writeHostEndpoint(
  input: HostEndpointInput,
  options: EndpointRegistryOptions = {},
): EndpointRecord {
  const record = buildRecord(input, options)
  return atomicWrite(endpointRegistryPath(record.hostId, options), record, options)
}

function cleanup(file: string): void {
  try {
    fs.unlinkSync(file)
  } catch {
    /* best effort */
  }
}

function readRecordFile(
  file: string,
  options: EndpointRegistryOptions,
  opts: {
    checkTtl: boolean
    cleanupInvalid: boolean
    checkAlive?: boolean
    expectedHostId?: string
  },
): EndpointRecord | null {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(file)
  } catch {
    return null
  }
  if (!stat.isFile()) return null
  const now = (options.now ?? Date.now)()
  if (stat.size > ENDPOINT_MAX_BYTES) {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  const record = validateEndpointRecord(parsed)
  if (!record) {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  if (opts.expectedHostId && record.hostId !== opts.expectedHostId) {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  if (path.basename(file) !== endpointFileName(record.hostId)) {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  if (opts.checkTtl && now - record.heartbeatAt > ENDPOINT_TTL_MS) {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  if (opts.checkAlive !== false && !pidAlive(record.pid)) {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  return record
}

export function readEndpointByHostId(
  hostId: string,
  options: EndpointRegistryOptions = {},
): EndpointRecord | null {
  const safe = normalizeHostId(hostId)
  if (!safe) return null
  const file = endpointRegistryPath(safe, options)
  return readRecordFile(file, options, {
    checkTtl: true,
    cleanupInvalid: true,
    checkAlive: true,
    expectedHostId: safe,
  })
}

export function listActiveEndpoints(options: EndpointRegistryOptions = {}): EndpointRecord[] {
  const dir = endpointRegistryDir(options)
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const records: EndpointRecord[] = []
  for (const name of names) {
    if (!RECORD_FILE.test(name)) continue
    const file = path.join(dir, name)
    const record = readRecordFile(file, options, {
      checkTtl: true,
      cleanupInvalid: true,
      checkAlive: true,
    })
    if (record) records.push(record)
  }
  records.sort((a, b) => a.hostId.localeCompare(b.hostId))
  return records
}

/** Update this host's own record; returns null when it does not exist. */
export function updateHostEndpoint(
  hostId: string,
  patch: Partial<
    Pick<
      EndpointRecord,
      'profile' | 'pid' | 'port' | 'address' | 'startedAt' | 'heartbeatAt' | 'gatewayId'
    >
  >,
  options: EndpointRegistryOptions = {},
): EndpointRecord | null {
  const safe = normalizeHostId(hostId)
  if (!safe) return null
  const file = endpointRegistryPath(safe, options)
  const current = readRecordFile(file, options, {
    checkTtl: false,
    cleanupInvalid: true,
    checkAlive: true,
    expectedHostId: safe,
  })
  if (!current) return null
  const next = validateEndpointRecord({
    ...current,
    ...patch,
    schemaVersion: 1,
    hostId: safe,
  })
  if (!next) throw new Error('invalid endpoint record')
  return atomicWrite(file, next, options)
}

export function heartbeatHostEndpoint(
  hostId: string,
  options: EndpointRegistryOptions = {},
): EndpointRecord | null {
  return updateHostEndpoint(hostId, { heartbeatAt: (options.now ?? Date.now)() }, options)
}

/** Raw snapshot of this host's endpoint file, without TTL/aliveness cleanup. */
export interface HostEndpointSnapshot {
  existed: boolean
  bytes: Buffer | null
}

export function snapshotHostEndpoint(
  hostId: string,
  options: EndpointRegistryOptions = {},
): HostEndpointSnapshot {
  const safe = normalizeHostId(hostId)
  if (!safe) return { existed: false, bytes: null }
  const file = endpointRegistryPath(safe, options)
  try {
    return { existed: true, bytes: fs.readFileSync(file) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { existed: false, bytes: null }
    }
    throw error
  }
}

/** Restore a raw snapshot atomically; returns true when the file matches it. */
export function restoreHostEndpointSnapshot(
  hostId: string,
  snapshot: HostEndpointSnapshot,
  options: EndpointRegistryOptions = {},
): boolean {
  const safe = normalizeHostId(hostId)
  if (!safe) return !snapshot.existed
  const file = endpointRegistryPath(safe, options)
  try {
    if (!snapshot.existed || snapshot.bytes === null) {
      fs.unlinkSync(file)
      return true
    }
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const tmp =
      file +
      '.restore-' +
      String(process.pid) +
      '-' +
      String((options.now ?? Date.now)()) +
      '-' +
      Math.random().toString(16).slice(2)
    let fd: number | null = null
    try {
      fd = fs.openSync(tmp, 'wx', 0o600)
      fs.writeFileSync(fd, snapshot.bytes)
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = null
      fs.renameSync(tmp, file)
      try {
        fs.chmodSync(file, 0o600)
      } catch {
        /* best effort */
      }
    } catch (error) {
      if (fd !== null) {
        try {
          fs.closeSync(fd)
        } catch {
          /* ignore */
        }
      }
      try {
        fs.unlinkSync(tmp)
      } catch {
        /* ignore */
      }
      throw error
    }
    const current = fs.readFileSync(file)
    return current.equals(snapshot.bytes)
  } catch {
    return false
  }
}

/** Delete this host's own record; returns true when a file was removed. */
export function removeHostEndpoint(hostId: string, options: EndpointRegistryOptions = {}): boolean {
  const safe = normalizeHostId(hostId)
  if (!safe) return false
  try {
    fs.unlinkSync(endpointRegistryPath(safe, options))
    return true
  } catch {
    return false
  }
}
