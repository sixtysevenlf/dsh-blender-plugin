// Task record persistence and publication state: one atomic JSON file per localRef under
// <profile home>/state/tripo/tasks/, strict whitelist, no artifacts/secrets.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getCapabilitySpec } from './capabilities.js'
import type { TripoCapabilityId } from './capabilities.generated.js'
import {
  invalidRequest,
  redactTripoJson,
  redactTripoText,
  toTripoErrorData,
  TripoModuleError,
} from './errors.js'
import type {
  TripoErrorData,
  TripoJson,
  TripoLocalStatus,
  TripoPollPausedReason,
  TripoRemoteStatus,
} from './types.js'

export const TRIPO_TASK_SCHEMA_VERSION = 1 as const

export type TripoRecordLocalStatus = TripoLocalStatus | 'submission_uncertain' | null

export interface TripoTaskPublicationExpected {
  role: string
  relativePath: string
  bytes: number
  sha256: string
}

export interface TripoTaskPublication {
  state: 'publishing' | 'stored'
  targetDir: string
  expected: TripoTaskPublicationExpected[]
}

export interface TripoTaskRecord {
  schemaVersion?: 1
  localRef: string
  remoteTaskId?: string
  capability: TripoCapabilityId
  model?: string
  requestSummary?: TripoJson
  externalTaskIdLabel?: string
  createdAt?: string
  updatedAt?: string
  pollWindowStartedAt?: number
  pollPausedReason?: TripoPollPausedReason
  remoteStatus?: TripoRemoteStatus | null
  rawRemoteStatus?: string
  progress?: number
  creditsConsumed?: number
  costAmount?: string
  currency?: string
  outcomeKind?: 'files' | 'data' | 'files-and-data' | 'none'
  inlineData?: TripoJson
  outputDir: string
  stagingDir: string
  finalDir: string
  localStatus: TripoRecordLocalStatus
  publication?: TripoTaskPublication | null
  error?: TripoErrorData
  submissionUncertain?: boolean
}

export interface TripoTaskStoreIssue {
  file: string
  localRef?: string
  error: TripoModuleError
}

export interface TripoTaskStoreScan {
  records: TripoTaskRecord[]
  errors: TripoTaskStoreIssue[]
}

const LOCAL_REF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SHA256 = /^[0-9a-f]{64}$/
const LOCAL_STATUSES = new Set<string>([
  'pending_download',
  'stored',
  'completed_inline',
  'download_failed',
  'expired',
  'submission_uncertain',
])
const REMOTE_STATUSES = new Set<string>([
  'queued',
  'running',
  'success',
  'failed',
  'cancelled',
  'unknown',
])
const PAUSED_REASONS = new Set<string>(['unknown_timeout', 'active_timeout'])
const OUTCOME_KINDS = new Set<string>(['files', 'data', 'files-and-data', 'none'])
const PUBLICATION_STATES = new Set<string>(['publishing', 'stored'])

const RECORD_KEYS = new Set([
  'schemaVersion',
  'localRef',
  'remoteTaskId',
  'capability',
  'model',
  'requestSummary',
  'externalTaskIdLabel',
  'createdAt',
  'updatedAt',
  'pollWindowStartedAt',
  'pollPausedReason',
  'remoteStatus',
  'rawRemoteStatus',
  'progress',
  'creditsConsumed',
  'costAmount',
  'currency',
  'outcomeKind',
  'inlineData',
  'outputDir',
  'stagingDir',
  'finalDir',
  'localStatus',
  'publication',
  'error',
  'submissionUncertain',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function corruptError(localRef: string, file: string, reason: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_invalid_request',
    message: `Task record ${file} is corrupt: ${reason}`,
    retryable: false,
    details: { field: 'record', localRef, file },
  })
}

function sanitizeStoredString(value: string, _field: string): string {
  return redactTripoText(value)
}

function sanitizeStoredJson(value: unknown, field: string): TripoJson {
  if (value === null) return null
  if (typeof value === 'boolean' || typeof value === 'number') {
    if (typeof value === 'number' && !Number.isFinite(value)) {
      throw invalidRequest(field, `${field} must be JSON serializable`)
    }
    return value
  }
  if (typeof value === 'string') return redactTripoText(value)
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeStoredJson(entry, field))
  }
  if (isRecord(value)) {
    const out: { [key: string]: TripoJson } = {}
    for (const [key, entry] of Object.entries(value)) {
      if (/^(?:apiKey|api_key|authorization|headers)$/i.test(key)) continue
      if (entry === undefined) continue
      out[key] = sanitizeStoredJson(entry, field)
    }
    return out
  }
  throw invalidRequest(field, `${field} must be JSON serializable`)
}

function validateLocalRef(value: unknown): string {
  if (typeof value !== 'string' || !LOCAL_REF.test(value) || value.includes('..')) {
    throw invalidRequest('localRef', 'localRef must be a safe file name component')
  }
  return value
}

function validateExpected(value: unknown): TripoTaskPublicationExpected[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw invalidRequest('publication.expected', 'publication.expected must be a non-empty array')
  }
  return value.map((entry, index) => {
    const field = `publication.expected[${index}]`
    if (!isRecord(entry)) {
      throw invalidRequest(field, 'expected artifact must be an object')
    }
    if (typeof entry.role !== 'string' || entry.role.trim().length === 0) {
      throw invalidRequest(`${field}.role`, 'artifact role must be a non-empty string')
    }
    if (
      typeof entry.relativePath !== 'string' ||
      entry.relativePath.length === 0 ||
      entry.relativePath.includes('\0') ||
      path.posix.isAbsolute(entry.relativePath) ||
      path.win32.isAbsolute(entry.relativePath) ||
      /^[A-Za-z]:/.test(entry.relativePath)
    ) {
      throw invalidRequest(
        `${field}.relativePath`,
        'artifact relativePath must stay inside targetDir',
      )
    }
    const segments = entry.relativePath.split(/[\\/]/)
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      throw invalidRequest(
        `${field}.relativePath`,
        'artifact relativePath must stay inside targetDir',
      )
    }
    if (typeof entry.bytes !== 'number' || !Number.isInteger(entry.bytes) || entry.bytes <= 0) {
      throw invalidRequest(`${field}.bytes`, 'artifact bytes must be a positive integer')
    }
    if (typeof entry.sha256 !== 'string' || !SHA256.test(entry.sha256)) {
      throw invalidRequest(`${field}.sha256`, 'artifact sha256 must be 64 lowercase hex chars')
    }
    return {
      role: sanitizeStoredString(entry.role, `${field}.role`),
      relativePath: sanitizeStoredString(entry.relativePath, `${field}.relativePath`),
      bytes: entry.bytes,
      sha256: entry.sha256,
    }
  })
}

function validatePublication(value: unknown): TripoTaskPublication | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (!isRecord(value)) {
    throw invalidRequest('publication', 'publication must be an object or null')
  }
  if (typeof value.state !== 'string' || !PUBLICATION_STATES.has(value.state)) {
    throw invalidRequest('publication.state', 'publication state must be publishing or stored')
  }
  if (typeof value.targetDir !== 'string' || value.targetDir.trim().length === 0) {
    throw invalidRequest(
      'publication.targetDir',
      'publication targetDir must be a non-empty string',
    )
  }
  return {
    state: value.state as 'publishing' | 'stored',
    targetDir: sanitizeStoredString(value.targetDir, 'publication.targetDir'),
    expected: validateExpected(value.expected),
  }
}

function validateError(value: unknown): TripoErrorData {
  if (!isRecord(value)) throw invalidRequest('error', 'error must be an object')
  if (typeof value.code !== 'string' || value.code.trim().length === 0) {
    throw invalidRequest('error.code', 'error code must be a non-empty string')
  }
  if (typeof value.message !== 'string') {
    throw invalidRequest('error.message', 'error message must be a string')
  }
  if (typeof value.retryable !== 'boolean') {
    throw invalidRequest('error.retryable', 'error retryable must be a boolean')
  }
  const out: TripoErrorData = {
    code: value.code,
    message: sanitizeStoredString(value.message, 'error.message'),
    retryable: value.retryable,
  }
  if (value.requestId !== undefined) {
    if (typeof value.requestId !== 'string') {
      throw invalidRequest('error.requestId', 'error requestId must be a string')
    }
    out.requestId = sanitizeStoredString(value.requestId, 'error.requestId')
  }
  if (value.upstreamCode !== undefined) {
    if (typeof value.upstreamCode !== 'string' && typeof value.upstreamCode !== 'number') {
      throw invalidRequest('error.upstreamCode', 'error upstreamCode must be string or number')
    }
    if (typeof value.upstreamCode === 'number' && !Number.isFinite(value.upstreamCode)) {
      throw invalidRequest('error.upstreamCode', 'error upstreamCode must be finite')
    }
    out.upstreamCode = value.upstreamCode
  }
  if (value.details !== undefined) {
    out.details = redactTripoJson(sanitizeStoredJson(value.details, 'error.details'))
  }
  return out
}

function normalizeRecordBase(input: Record<string, unknown>): TripoTaskRecord {
  if (input.schemaVersion !== undefined && input.schemaVersion !== TRIPO_TASK_SCHEMA_VERSION) {
    throw invalidRequest('schemaVersion', 'unsupported task record schemaVersion')
  }
  const localRef = validateLocalRef(input.localRef)
  if (typeof input.capability !== 'string' || !getCapabilitySpec(input.capability)) {
    throw invalidRequest('capability', 'task record capability must be a manifest capability')
  }
  if (typeof input.outputDir !== 'string' || input.outputDir.trim().length === 0) {
    throw invalidRequest('outputDir', 'outputDir must be a non-empty string')
  }
  if (typeof input.stagingDir !== 'string' || input.stagingDir.trim().length === 0) {
    throw invalidRequest('stagingDir', 'stagingDir must be a non-empty string')
  }
  if (typeof input.finalDir !== 'string' || input.finalDir.trim().length === 0) {
    throw invalidRequest('finalDir', 'finalDir must be a non-empty string')
  }
  if (
    input.localStatus !== undefined &&
    input.localStatus !== null &&
    (typeof input.localStatus !== 'string' || !LOCAL_STATUSES.has(input.localStatus))
  ) {
    throw invalidRequest('localStatus', 'unsupported localStatus')
  }
  const localStatus: TripoRecordLocalStatus =
    input.localStatus === undefined ? null : (input.localStatus as TripoRecordLocalStatus)
  return {
    schemaVersion: TRIPO_TASK_SCHEMA_VERSION,
    localRef,
    capability: input.capability as TripoCapabilityId,
    outputDir: sanitizeStoredString(input.outputDir, 'outputDir'),
    stagingDir: sanitizeStoredString(input.stagingDir, 'stagingDir'),
    finalDir: sanitizeStoredString(input.finalDir, 'finalDir'),
    localStatus,
  }
}

function applyNormalizedIdentityFields(
  record: TripoTaskRecord,
  input: Record<string, unknown>,
): void {
  if (input.remoteTaskId !== undefined) {
    if (typeof input.remoteTaskId !== 'string' || input.remoteTaskId.trim().length === 0) {
      throw invalidRequest('remoteTaskId', 'remoteTaskId must be a non-empty string')
    }
    record.remoteTaskId = sanitizeStoredString(input.remoteTaskId, 'remoteTaskId')
  }
  if (input.model !== undefined) {
    if (typeof input.model !== 'string') throw invalidRequest('model', 'model must be a string')
    record.model = sanitizeStoredString(input.model, 'model')
  }
  if (input.requestSummary !== undefined) {
    record.requestSummary = sanitizeStoredJson(input.requestSummary, 'requestSummary')
  }
  if (input.externalTaskIdLabel !== undefined) {
    if (typeof input.externalTaskIdLabel !== 'string') {
      throw invalidRequest('externalTaskIdLabel', 'externalTaskIdLabel must be a string')
    }
    record.externalTaskIdLabel = sanitizeStoredString(
      input.externalTaskIdLabel,
      'externalTaskIdLabel',
    )
  }
  if (input.createdAt !== undefined) {
    if (typeof input.createdAt !== 'string') {
      throw invalidRequest('createdAt', 'createdAt must be a string')
    }
    record.createdAt = sanitizeStoredString(input.createdAt, 'createdAt')
  }
  if (input.updatedAt !== undefined) {
    if (typeof input.updatedAt !== 'string') {
      throw invalidRequest('updatedAt', 'updatedAt must be a string')
    }
    record.updatedAt = sanitizeStoredString(input.updatedAt, 'updatedAt')
  }
}

function applyNormalizedPollingFields(
  record: TripoTaskRecord,
  input: Record<string, unknown>,
): void {
  if (input.pollWindowStartedAt !== undefined) {
    if (
      typeof input.pollWindowStartedAt !== 'number' ||
      !Number.isFinite(input.pollWindowStartedAt) ||
      input.pollWindowStartedAt < 0
    ) {
      throw invalidRequest(
        'pollWindowStartedAt',
        'pollWindowStartedAt must be a non-negative number',
      )
    }
    record.pollWindowStartedAt = input.pollWindowStartedAt
  }
  if (input.pollPausedReason !== undefined) {
    if (typeof input.pollPausedReason !== 'string' || !PAUSED_REASONS.has(input.pollPausedReason)) {
      throw invalidRequest('pollPausedReason', 'unsupported pollPausedReason')
    }
    record.pollPausedReason = input.pollPausedReason as TripoPollPausedReason
  }
  if (input.remoteStatus !== undefined) {
    if (
      input.remoteStatus !== null &&
      (typeof input.remoteStatus !== 'string' || !REMOTE_STATUSES.has(input.remoteStatus))
    ) {
      throw invalidRequest('remoteStatus', 'unsupported remoteStatus')
    }
    record.remoteStatus = input.remoteStatus as TripoRemoteStatus | null
  }
  if (input.rawRemoteStatus !== undefined) {
    if (typeof input.rawRemoteStatus !== 'string') {
      throw invalidRequest('rawRemoteStatus', 'rawRemoteStatus must be a string')
    }
    record.rawRemoteStatus = sanitizeStoredString(input.rawRemoteStatus, 'rawRemoteStatus')
  }
  if (input.progress !== undefined) {
    if (typeof input.progress !== 'number' || !Number.isFinite(input.progress)) {
      throw invalidRequest('progress', 'progress must be a finite number')
    }
    record.progress = input.progress
  }
}

function applyNormalizedCostFields(record: TripoTaskRecord, input: Record<string, unknown>): void {
  if (input.creditsConsumed !== undefined) {
    if (typeof input.creditsConsumed !== 'number' || !Number.isFinite(input.creditsConsumed)) {
      throw invalidRequest('creditsConsumed', 'creditsConsumed must be a finite number')
    }
    record.creditsConsumed = input.creditsConsumed
  }
  if (input.costAmount !== undefined) {
    if (typeof input.costAmount !== 'string') {
      throw invalidRequest('costAmount', 'costAmount must be a string')
    }
    record.costAmount = sanitizeStoredString(input.costAmount, 'costAmount')
  }
  if (input.currency !== undefined) {
    if (typeof input.currency !== 'string') {
      throw invalidRequest('currency', 'currency must be a string')
    }
    record.currency = sanitizeStoredString(input.currency, 'currency')
  }
}

function applyNormalizedOutcomeFields(
  record: TripoTaskRecord,
  input: Record<string, unknown>,
): void {
  if (input.outcomeKind !== undefined) {
    if (typeof input.outcomeKind !== 'string' || !OUTCOME_KINDS.has(input.outcomeKind)) {
      throw invalidRequest('outcomeKind', 'unsupported outcomeKind')
    }
    record.outcomeKind = input.outcomeKind as TripoTaskRecord['outcomeKind']
  }
  if (input.inlineData !== undefined) {
    record.inlineData = sanitizeStoredJson(input.inlineData, 'inlineData')
  }
  if (input.publication !== undefined) {
    const publication = validatePublication(input.publication)
    if (publication !== undefined) record.publication = publication
  }
  if (input.error !== undefined) record.error = validateError(input.error)
  if (input.submissionUncertain !== undefined) {
    if (typeof input.submissionUncertain !== 'boolean') {
      throw invalidRequest('submissionUncertain', 'submissionUncertain must be a boolean')
    }
    record.submissionUncertain = input.submissionUncertain
  }
}

/** Validate, whitelist and sanitize a record before it is written. */
export function normalizeTripoTaskRecord(input: unknown): TripoTaskRecord {
  if (!isRecord(input)) {
    throw invalidRequest('record', 'task record must be an object')
  }
  const record = normalizeRecordBase(input)
  applyNormalizedIdentityFields(record, input)
  applyNormalizedPollingFields(record, input)
  applyNormalizedCostFields(record, input)
  applyNormalizedOutcomeFields(record, input)
  return record
}

function normalizeLoadedRecord(raw: unknown, localRef: string, file: string): TripoTaskRecord {
  if (!isRecord(raw)) throw corruptError(localRef, file, 'not an object')
  if (raw.schemaVersion !== TRIPO_TASK_SCHEMA_VERSION) {
    throw corruptError(localRef, file, 'unsupported schemaVersion')
  }
  for (const key of Object.keys(raw)) {
    if (!RECORD_KEYS.has(key)) throw corruptError(localRef, file, `unknown field ${key}`)
  }
  if (raw.localRef !== localRef) {
    throw corruptError(localRef, file, 'localRef does not match file name')
  }
  try {
    const normalized = normalizeTripoTaskRecord(raw)
    // Confirm every persisted key is part of the versioned whitelist.
    const serialized = serializeTripoTaskRecord(normalized)
    const parsed = JSON.parse(serialized) as unknown
    return parsed as TripoTaskRecord
  } catch {
    throw corruptError(localRef, file, 'invalid field shape')
  }
}

/** Serialize exactly the saved task-record whitelist (used by atomic writes and tests). */
export function serializeTripoTaskRecord(input: unknown): string {
  const record = normalizeTripoTaskRecord(input)
  const out: Record<string, unknown> = {
    schemaVersion: TRIPO_TASK_SCHEMA_VERSION,
    localRef: record.localRef,
  }
  const optionalKeys = [
    'remoteTaskId',
    'capability',
    'model',
    'requestSummary',
    'externalTaskIdLabel',
    'createdAt',
    'updatedAt',
    'pollWindowStartedAt',
    'pollPausedReason',
    'remoteStatus',
    'rawRemoteStatus',
    'progress',
    'creditsConsumed',
    'costAmount',
    'currency',
    'outcomeKind',
    'inlineData',
    'outputDir',
    'stagingDir',
    'finalDir',
    'localStatus',
    'publication',
    'error',
    'submissionUncertain',
  ] as const
  for (const key of optionalKeys) {
    if (record[key] !== undefined) out[key] = record[key]
  }
  // Capability/output paths/localStatus are always written after localRef.
  out.capability = record.capability
  out.outputDir = record.outputDir
  out.stagingDir = record.stagingDir
  out.finalDir = record.finalDir
  out.localStatus = record.localStatus
  return JSON.stringify(out)
}

export class TripoTaskStore {
  readonly profileHome: string
  readonly tasksDir: string

  constructor(profileHome: string) {
    if (typeof profileHome !== 'string' || profileHome.trim().length === 0) {
      throw invalidRequest('profileHome', 'profileHome is required')
    }
    this.profileHome = path.resolve(profileHome)
    this.tasksDir = path.join(this.profileHome, 'state', 'tripo', 'tasks')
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

// Re-exported for callers converting corrupted-record reports without
// depending on internal error internals.
export function taskRecordErrorData(issue: TripoTaskStoreIssue): TripoErrorData {
  return toTripoErrorData(issue.error)
}
