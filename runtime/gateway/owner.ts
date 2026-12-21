// Gateway owner state and shared endpoint registry (shared registry).
//
// The shared runtime directory (<shared root>/runtime) is the single source of
// truth for cross-profile ownership and endpoint discovery. Legacy per-profile
// state/gateway-<port>.json files are read-only compatibility input and are
// cleaned up; they are never written again.
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { homePath, resolveSharedHome } from '../home.js'

export const SHARED_ENDPOINT_SCHEMA_VERSION = 1 as const
export const SHARED_ENDPOINT_TTL_MS = 20_000
export const SHARED_ENDPOINT_MAX_BYTES = 4096
export const SHARED_ENDPOINT_ADDRESS = '127.0.0.1' as const

export interface GatewayOwner {
  gatewayId: string
  hostId: string
  pid: number
  endpoint: string
  startedAt: number
  port?: number
}

export interface SharedEndpointRecord {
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

const SAFE_HOST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const RECORD_FILE = /^host-[0-9a-f]{16}\.json$/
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

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function normalizeSharedHostId(raw: unknown): string | null {
  const value = clean(raw)
  if (!value) return null
  if (SAFE_HOST_ID.test(value) && !value.includes('..')) return value
  const hash = createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 16)
  return 'host-' + hash
}

export function sharedEndpointFileName(hostId: string): string {
  const safe = normalizeSharedHostId(hostId)
  if (!safe) throw new Error('invalid hostId')
  return 'host-' + createHash('sha256').update(safe, 'utf8').digest('hex').slice(0, 16) + '.json'
}

export function sharedRuntimeDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(resolveSharedHome(env).root, 'runtime')
}

export function sharedEndpointPath(hostId: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(sharedRuntimeDir(env), sharedEndpointFileName(hostId))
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

/** A recorded pid that no longer exists means the shared record is stale. */
function ownerAlive(pid: unknown): boolean {
  const value = Number(pid)
  if (!Number.isInteger(value) || value <= 0) return false
  try {
    process.kill(value, 0)
    return true
  } catch (e) {
    // EPERM means the process exists but belongs to someone else.
    return !!e && (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function validateSharedEndpointRecord(value: unknown): SharedEndpointRecord | null {
  if (!isPlainObject(value)) return null
  for (const key of Object.keys(value)) {
    if (!ALLOWED_KEYS.has(key)) return null
  }
  if (value.schemaVersion !== SHARED_ENDPOINT_SCHEMA_VERSION) return null
  if (typeof value.hostId !== 'string') return null
  const hostId = normalizeSharedHostId(value.hostId)
  if (!hostId || hostId !== value.hostId) return null
  const profile = value.profile
  if (!isPlainObject(profile)) return null
  if (Object.keys(profile).some((key) => key !== 'label')) return null
  const label = clean(profile.label)
  if (!label || label.length > 128) return null
  if (!isPositiveInt(value.pid)) return null
  if (!isPositiveInt(value.port) || value.port > 65535) return null
  if (value.address !== SHARED_ENDPOINT_ADDRESS) return null
  if (!isEpochMs(value.startedAt) || !isEpochMs(value.heartbeatAt)) return null
  if (value.gatewayId !== undefined) {
    if (!clean(value.gatewayId) || clean(value.gatewayId).length > 128) return null
  }
  const record: SharedEndpointRecord = {
    schemaVersion: 1,
    hostId,
    profile: { label },
    pid: value.pid,
    port: value.port,
    address: SHARED_ENDPOINT_ADDRESS,
    startedAt: value.startedAt,
    heartbeatAt: value.heartbeatAt,
  }
  if (value.gatewayId !== undefined) record.gatewayId = clean(value.gatewayId)
  return record
}

function cleanup(file: string): void {
  try {
    fs.unlinkSync(file)
  } catch {
    /* best effort */
  }
}

function readSharedFile(
  file: string,
  now: number,
  opts: { checkTtl: boolean; cleanupInvalid: boolean; checkAlive?: boolean },
): SharedEndpointRecord | null {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(file)
  } catch {
    return null
  }
  if (!stat.isFile()) return null
  if (stat.size > SHARED_ENDPOINT_MAX_BYTES) {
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
  const record = validateSharedEndpointRecord(parsed)
  if (!record) {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  if (path.basename(file) !== sharedEndpointFileName(record.hostId)) {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  if (opts.checkTtl && now - record.heartbeatAt > SHARED_ENDPOINT_TTL_MS) {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  if (opts.checkAlive !== false && !ownerAlive(record.pid)) {
    if (opts.cleanupInvalid) cleanup(file)
    return null
  }
  return record
}

function scanSharedRecords(
  env: NodeJS.ProcessEnv,
  now: number,
  opts: { checkTtl: boolean; cleanupInvalid: boolean; checkAlive?: boolean },
): SharedEndpointRecord[] {
  const dir = sharedRuntimeDir(env)
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  const records: SharedEndpointRecord[] = []
  for (const name of names) {
    if (!RECORD_FILE.test(name)) continue
    const record = readSharedFile(path.join(dir, name), now, opts)
    if (record) records.push(record)
  }
  records.sort((a, b) => a.hostId.localeCompare(b.hostId))
  return records
}

/** Read active shared endpoint records (used by Gateway owner checks and doctor discovery). */
export function listSharedEndpointRecords(
  env: NodeJS.ProcessEnv = process.env,
  now: number = Date.now(),
): SharedEndpointRecord[] {
  return scanSharedRecords(env, now, { checkTtl: true, cleanupInvalid: true, checkAlive: true })
}

function legacyStatePath(port: number): string {
  return homePath('state', 'gateway-' + String(port) + '.json')
}

/** Legacy per-profile owner path (read-only compatibility, cleaned up on read). */
export function gatewayStatePath(port: number): string {
  return legacyStatePath(port)
}

function atomicWriteRecord(
  file: string,
  record: SharedEndpointRecord,
  env: NodeJS.ProcessEnv,
): void {
  const json = JSON.stringify(record, null, 2) + '\n'
  if (Buffer.byteLength(json, 'utf8') > SHARED_ENDPOINT_MAX_BYTES) return
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    const tmp = file + '.tmp-' + String(process.pid) + '-' + String(Date.now())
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
    } catch {
      if (fd !== null) {
        try {
          fs.closeSync(fd)
        } catch {
          /* ignore */
        }
      }
      cleanup(tmp)
    }
  } catch {
    /* owner state is diagnostic; not fatal */
  }
  void env
}

function profileLabel(env: NodeJS.ProcessEnv): string {
  return (
    clean(env.DSH_BLENDER_PROFILE) ||
    (clean(env.DSH_BLENDER_PROFILE_HOME) ? 'profile' : undefined) ||
    (clean(env.DSH_BLENDER_HOME) ? 'explicit' : 'legacy')
  )
}

function parseEndpointPort(endpoint: unknown): number | null {
  const text = clean(endpoint)
  const match = /:(\d+)(?:\/|$)/.exec(text)
  if (!match) return null
  const port = Number(match[1])
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null
}

/** Write this Gateway host's shared endpoint/owner record (never a legacy file). */
export function writeGatewayOwner(owner: GatewayOwner): void {
  const env = process.env
  const hostId = normalizeSharedHostId(owner.hostId || gatewayHostId())
  if (!hostId) return
  const port =
    typeof owner.port === 'number' &&
    Number.isInteger(owner.port) &&
    owner.port >= 1 &&
    owner.port <= 65535
      ? owner.port
      : parseEndpointPort(owner.endpoint)
  if (!port) return
  const now = Date.now()
  const file = sharedEndpointPath(hostId, env)
  const existing = readSharedFile(file, now, {
    checkTtl: false,
    cleanupInvalid: false,
    checkAlive: false,
  })
  const record: SharedEndpointRecord = {
    schemaVersion: 1,
    hostId,
    profile: existing?.profile ?? { label: profileLabel(env) },
    pid: isPositiveInt(owner.pid) ? owner.pid : process.pid,
    port,
    address: SHARED_ENDPOINT_ADDRESS,
    startedAt: isEpochMs(owner.startedAt) ? owner.startedAt : now,
    heartbeatAt: now,
    ...(clean(owner.gatewayId) ? { gatewayId: clean(owner.gatewayId) } : {}),
  }
  const validated = validateSharedEndpointRecord(record)
  if (!validated) return
  atomicWriteRecord(file, validated, env)
  // Cleanup the legacy per-profile owner file for this port (no double write).
  cleanup(legacyStatePath(port))
}

export function removeGatewayOwner(port: number): void {
  const env = process.env
  const hostId = normalizeSharedHostId(gatewayHostId())
  if (hostId) {
    const file = sharedEndpointPath(hostId, env)
    const existing = readSharedFile(file, Date.now(), {
      checkTtl: false,
      cleanupInvalid: false,
      checkAlive: false,
    })
    if (!existing || existing.port === port) {
      cleanup(file)
    }
  }
  cleanup(legacyStatePath(port))
}

function toGatewayOwner(record: SharedEndpointRecord): GatewayOwner {
  return {
    gatewayId: record.gatewayId ?? '',
    hostId: record.hostId,
    pid: record.pid,
    endpoint: 'ws://127.0.0.1:' + String(record.port) + '/addon',
    startedAt: record.startedAt,
    port: record.port,
  }
}

function readLegacyOwner(port: number): GatewayOwner | null {
  const file = legacyStatePath(port)
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    cleanup(file)
    return null
  }
  cleanup(file)
  if (!isPlainObject(parsed)) return null
  if (!ownerAlive(parsed.pid)) return null
  const hostId = clean(parsed.hostId)
  const gatewayId = clean(parsed.gatewayId)
  const endpoint = clean(parsed.endpoint)
  const startedAt = Number(parsed.startedAt)
  const recordedPort = Number(parsed.port)
  const resolvedPort = Number.isInteger(recordedPort) && recordedPort > 0 ? recordedPort : port
  if (!gatewayId || !hostId || !endpoint) return null
  if (!Number.isFinite(startedAt)) return null
  return {
    gatewayId,
    hostId,
    pid: Number(parsed.pid),
    endpoint,
    startedAt,
    port: resolvedPort,
  }
}

/**
 * Read the owner of a port from the shared endpoint registry (single source),
 * preferring a foreign host when duplicate port claims exist so conflict checks
 * fail closed. Legacy profile files are read once for compatibility and removed.
 */
export function readGatewayOwner(port: number): GatewayOwner | null {
  const env = process.env
  const now = Date.now()
  const matches = scanSharedRecords(env, now, {
    checkTtl: true,
    cleanupInvalid: true,
    checkAlive: true,
  }).filter((record) => record.port === port)
  if (matches.length > 0) {
    const current = normalizeSharedHostId(gatewayHostId())
    const chosen = matches.find((record) => record.hostId !== current) ?? matches[0]
    return toGatewayOwner(chosen)
  }
  return readLegacyOwner(port)
}

let fallbackHostId: string | null = null

export function gatewayHostId(holder?: string): string {
  const env = process.env
  const explicit = clean(env.DSH_HOST_ID)
  if (explicit) return normalizeSharedHostId(explicit) ?? 'host-unknown'
  const seedHolder = clean(holder)
  if (seedHolder) return normalizeSharedHostId(seedHolder) ?? 'host-unknown'
  if (!fallbackHostId) {
    const profile =
      clean(env.DSH_BLENDER_PROFILE) ||
      clean(env.DSH_BLENDER_PROFILE_HOME) ||
      clean(env.DSH_BLENDER_HOME) ||
      'legacy'
    const startedAt = Math.round(Date.now() - process.uptime() * 1000)
    const seed = profile + '|' + String(process.pid) + '|' + String(startedAt)
    fallbackHostId = 'host-' + createHash('sha256').update(seed).digest('hex').slice(0, 12)
  }
  return fallbackHostId
}
