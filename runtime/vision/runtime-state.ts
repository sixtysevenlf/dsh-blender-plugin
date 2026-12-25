/**
 * Versioned managed-runtime installation state and atomic verified pointer model
 * (tasks 5.8/5.10/5.12).
 *
 * State lives in the shared vision root as `runtime-install-state.json` and is
 * independent from any profile's `vision/runtime.json` (installation never
 * auto-applies active configuration). Ready pointers are the only verified
 * source of truth; candidates/staged/failed records never become ready.
 */
import fs from 'node:fs'
import path from 'node:path'
import { MANAGED_RUNTIME_TARGETS, type ManagedRuntimeTarget } from './runtime-catalog.js'

export const RUNTIME_INSTALL_STATE_FILE = 'runtime-install-state.json'
export const RUNTIME_INSTALL_STATE_VERSION = 1 as const

export interface RuntimeVerifiedPointer {
  installationId: string
  target?: ManagedRuntimeTarget
  directory: string
  python: string
  provider: string
  engine: string
  verifiedAt: string
  supportLevel?: 'verified' | 'candidate'
  ortVersion?: string
  opencvVersion?: string
  cv2Version?: string
  numpyVersion?: string
  modelSha256?: string
  modelBytes?: number
  lockFile?: string
  lockSha256?: string
  packages?: Record<string, string>
  verification?: Record<string, unknown>
}

export interface RuntimeInstallError {
  code: string
  stage: string
  message: string
  retryable?: boolean
  details?: Record<string, unknown>
}

export interface RuntimeInstallRecord {
  installationId: string
  target: ManagedRuntimeTarget
  directory: string
  status: 'staged' | 'verified' | 'failed' | 'cancelled' | 'removed'
  stage: string
  startedAt: string
  finishedAt: string | null
  lockFile: string
  lockSha256: string
  planDigest?: string | null
  ortVersion?: string
  opencvVersion?: string
  cv2Version?: string
  numpyVersion?: string
  error?: RuntimeInstallError | null
  logPath?: string | null
  removedAt?: string | null
}

export interface RuntimeTargetState {
  ready?: RuntimeVerifiedPointer
  history?: RuntimeVerifiedPointer[]
  installations?: Record<string, RuntimeInstallRecord>
}

export interface RuntimeInstallState {
  schemaVersion: 1
  updatedAt: string
  targets: Partial<Record<ManagedRuntimeTarget, RuntimeTargetState>>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function validString(value: unknown, max = 4096): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

function nowIso(now?: string | number | Date): string {
  if (typeof now === 'string' && now.trim()) return new Date(now).toISOString()
  if (typeof now === 'number' && Number.isFinite(now)) return new Date(now).toISOString()
  if (now instanceof Date) return now.toISOString()
  return new Date().toISOString()
}

export function createEmptyRuntimeState(now?: string | number | Date): RuntimeInstallState {
  return { schemaVersion: RUNTIME_INSTALL_STATE_VERSION, updatedAt: nowIso(now), targets: {} }
}

export function runtimeInstallStatePath(sharedRoot: string): string {
  return path.join(path.resolve(sharedRoot), 'vision', RUNTIME_INSTALL_STATE_FILE)
}

function validatePointer(
  raw: unknown,
  target: ManagedRuntimeTarget,
  errors: string[],
): RuntimeVerifiedPointer | null {
  if (!isRecord(raw)) {
    errors.push('target ' + target + ' ready pointer must be an object')
    return null
  }
  for (const key of ['installationId', 'directory', 'python', 'provider', 'engine', 'verifiedAt']) {
    if (!validString(raw[key])) errors.push('target ' + target + ' ready.' + key + ' is required')
  }
  if (raw.target !== undefined && raw.target !== target) {
    errors.push('target ' + target + ' ready pointer target mismatch')
  }
  if (
    raw.supportLevel !== undefined &&
    raw.supportLevel !== 'verified' &&
    raw.supportLevel !== 'candidate'
  ) {
    errors.push('target ' + target + ' ready.supportLevel invalid')
  }
  if (
    raw.installationId !== undefined &&
    typeof raw.installationId === 'string' &&
    raw.installationId.includes('/')
  ) {
    errors.push('target ' + target + ' ready.installationId must not contain path separators')
  }
  for (const key of ['ortVersion', 'opencvVersion', 'cv2Version', 'numpyVersion'] as const) {
    if (raw[key] !== undefined && !validString(raw[key], 128)) {
      errors.push('target ' + target + ' ready.' + key + ' invalid')
    }
  }
  return raw as unknown as RuntimeVerifiedPointer
}

function validateInstallationRecord(
  raw: unknown,
  target: ManagedRuntimeTarget,
  key: string,
  errors: string[],
): void {
  if (!isRecord(raw)) {
    errors.push('installation ' + key + ' must be an object')
    return
  }
  if (raw.installationId !== key) errors.push('installation key/id mismatch: ' + key)
  if (raw.target !== target) errors.push('installation target mismatch: ' + key)
  if (
    raw.status !== 'staged' &&
    raw.status !== 'verified' &&
    raw.status !== 'failed' &&
    raw.status !== 'cancelled' &&
    raw.status !== 'removed'
  ) {
    errors.push('installation status invalid: ' + key)
  }
  if (!validString(raw.directory, 4096)) errors.push('installation directory invalid: ' + key)
  if (!validString(raw.stage, 128)) errors.push('installation stage invalid: ' + key)
  if (!validString(raw.startedAt, 128)) errors.push('installation startedAt invalid: ' + key)
  if (
    raw.finishedAt !== null &&
    raw.finishedAt !== undefined &&
    !validString(raw.finishedAt, 128)
  ) {
    errors.push('installation finishedAt invalid: ' + key)
  }
  for (const versionKey of ['ortVersion', 'opencvVersion', 'cv2Version', 'numpyVersion'] as const) {
    if (raw[versionKey] !== undefined && !validString(raw[versionKey], 128)) {
      errors.push('installation ' + versionKey + ' invalid: ' + key)
    }
  }
}

export function validateRuntimeInstallState(
  raw: unknown,
):
  | { ok: true; state: RuntimeInstallState }
  | { ok: false; code: 'vision_runtime_state_invalid'; message: string } {
  const errors: string[] = []
  if (!isRecord(raw)) {
    return {
      ok: false,
      code: 'vision_runtime_state_invalid',
      message: 'state must be a JSON object',
    }
  }
  if (raw.schemaVersion !== RUNTIME_INSTALL_STATE_VERSION) {
    errors.push('schemaVersion must be 1')
  }
  if (!validString(raw.updatedAt, 128)) errors.push('updatedAt is required')
  if (!isRecord(raw.targets)) {
    errors.push('targets must be an object')
    return { ok: false, code: 'vision_runtime_state_invalid', message: errors.join('; ') }
  }
  for (const key of Object.keys(raw.targets)) {
    if (!MANAGED_RUNTIME_TARGETS.includes(key as ManagedRuntimeTarget)) {
      errors.push('unknown managed target: ' + key)
    }
  }
  const targets: Partial<Record<ManagedRuntimeTarget, RuntimeTargetState>> = {}
  for (const target of MANAGED_RUNTIME_TARGETS) {
    const entryRaw = raw.targets[target]
    if (entryRaw === undefined) continue
    if (!isRecord(entryRaw)) {
      errors.push('target ' + target + ' must be an object')
      continue
    }
    const entry: RuntimeTargetState = {}
    if (entryRaw.ready !== undefined) {
      const ready = validatePointer(entryRaw.ready, target, errors)
      if (ready) entry.ready = ready
    }
    if (entryRaw.history !== undefined) {
      if (!Array.isArray(entryRaw.history))
        errors.push('target ' + target + ' history must be an array')
      else {
        entry.history = []
        for (const item of entryRaw.history) {
          const pointer = validatePointer(item, target, errors)
          if (pointer) entry.history.push(pointer)
        }
      }
    }
    if (entryRaw.installations !== undefined) {
      if (!isRecord(entryRaw.installations)) {
        errors.push('target ' + target + ' installations must be an object')
      } else {
        entry.installations = {}
        for (const [key, record] of Object.entries(entryRaw.installations)) {
          validateInstallationRecord(record, target, key, errors)
          entry.installations[key] = record as unknown as RuntimeInstallRecord
        }
      }
    }
    targets[target] = entry
  }
  if (errors.length > 0) {
    return { ok: false, code: 'vision_runtime_state_invalid', message: errors.join('; ') }
  }
  return {
    ok: true,
    state: {
      schemaVersion: RUNTIME_INSTALL_STATE_VERSION,
      updatedAt: String(raw.updatedAt),
      targets,
    },
  }
}

export function readRuntimeInstallState(
  sharedRoot: string,
):
  | { ok: true; exists: boolean; state: RuntimeInstallState }
  | { ok: false; code: 'vision_runtime_state_invalid'; message: string } {
  const file = runtimeInstallStatePath(sharedRoot)
  let rawText: string
  try {
    rawText = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { ok: true, exists: false, state: createEmptyRuntimeState() }
    }
    return {
      ok: false,
      code: 'vision_runtime_state_invalid',
      message: 'cannot read runtime-install-state.json: ' + String((error as Error).message),
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch (error) {
    return {
      ok: false,
      code: 'vision_runtime_state_invalid',
      message: 'runtime-install-state.json is not valid JSON: ' + String((error as Error).message),
    }
  }
  const checked = validateRuntimeInstallState(parsed)
  if (!checked.ok) return checked
  return { ok: true, exists: true, state: checked.state }
}

export function writeRuntimeInstallState(
  sharedRoot: string,
  state: RuntimeInstallState,
):
  | { ok: true; path: string; state: RuntimeInstallState }
  | { ok: false; code: 'vision_runtime_state_invalid'; message: string } {
  const checked = validateRuntimeInstallState(state)
  if (!checked.ok) return checked
  const normalized: RuntimeInstallState = {
    schemaVersion: RUNTIME_INSTALL_STATE_VERSION,
    updatedAt: state.updatedAt,
    targets: checked.state.targets,
  }
  const file = runtimeInstallStatePath(sharedRoot)
  const dir = path.dirname(file)
  const temp = path.join(
    dir,
    '.runtime-install-state.' + String(process.pid) + '.' + String(Date.now()) + '.tmp',
  )
  try {
    fs.mkdirSync(dir, { recursive: true })
    const text = JSON.stringify(normalized, null, 2) + '\n'
    fs.writeFileSync(temp, text, { encoding: 'utf8', mode: 0o600 })
    fs.renameSync(temp, file)
  } catch (error) {
    try {
      if (fs.existsSync(temp)) fs.rmSync(temp, { force: true })
    } catch {
      /* best effort cleanup */
    }
    return {
      ok: false,
      code: 'vision_runtime_state_invalid',
      message: 'cannot write runtime-install-state.json: ' + String((error as Error).message),
    }
  }
  return { ok: true, path: file, state: normalized }
}

export function publishReadyPointer(
  state: RuntimeInstallState,
  pointer: RuntimeVerifiedPointer,
): RuntimeInstallState {
  const target = pointer.target
  if (!target || !MANAGED_RUNTIME_TARGETS.includes(target)) {
    throw new Error('ready pointer target must be a managed runtime target')
  }
  const clone: RuntimeInstallState = JSON.parse(JSON.stringify(state)) as RuntimeInstallState
  const entry = clone.targets[target] ?? {}
  const history = Array.isArray(entry.history) ? [...entry.history] : []
  if (entry.ready && entry.ready.installationId !== pointer.installationId) {
    if (!history.some((item) => item.installationId === entry.ready?.installationId)) {
      history.push(entry.ready)
    }
  }
  const normalizedPointer: RuntimeVerifiedPointer = { ...pointer, target }
  entry.ready = normalizedPointer
  if (history.length > 0) entry.history = history
  entry.installations = entry.installations ?? {}
  const existing = entry.installations[pointer.installationId]
  entry.installations[pointer.installationId] = {
    installationId: pointer.installationId,
    target,
    directory: pointer.directory,
    status: 'verified',
    stage: 'verified',
    startedAt: existing?.startedAt ?? pointer.verifiedAt,
    finishedAt: pointer.verifiedAt,
    lockFile: pointer.lockFile ?? existing?.lockFile ?? '',
    lockSha256: pointer.lockSha256 ?? existing?.lockSha256 ?? '',
    planDigest: existing?.planDigest ?? null,
    ortVersion: pointer.ortVersion ?? existing?.ortVersion,
    opencvVersion: pointer.opencvVersion ?? existing?.opencvVersion,
    cv2Version: pointer.cv2Version ?? existing?.cv2Version,
    numpyVersion: pointer.numpyVersion ?? existing?.numpyVersion,
    error: null,
    logPath: existing?.logPath ?? null,
  }
  clone.updatedAt = pointer.verifiedAt || new Date().toISOString()
  clone.targets[target] = entry
  return clone
}

export function upsertInstallationRecord(
  state: RuntimeInstallState,
  record: RuntimeInstallRecord,
): RuntimeInstallState {
  const target = record.target
  if (!MANAGED_RUNTIME_TARGETS.includes(target)) {
    throw new Error('installation target must be a managed runtime target')
  }
  const clone: RuntimeInstallState = JSON.parse(JSON.stringify(state)) as RuntimeInstallState
  const entry = clone.targets[target] ?? {}
  entry.installations = entry.installations ?? {}
  entry.installations[record.installationId] = { ...record }
  clone.targets[target] = entry
  clone.updatedAt = record.finishedAt ?? record.startedAt
  return clone
}
