// Task submission, local task views, billable submission uncertainty and path
// pre-allocation. Expiry recovery is manifest-driven per inputPolicy.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { TRIPO_MANIFEST } from './capabilities.generated.js'
import type { CapabilitySpec } from './capabilities.js'
import type { InputPolicySpec, ValidatedInput, ValidatedTripoRequest } from './capabilities.js'
import { invalidRequest, TripoModuleError } from './errors.js'
import { inputSlot } from './inputs.js'
import type { TripoFilesUploader } from './inputs.js'
import type { TripoTaskRecord, TripoTaskStore } from './store.js'
import type { TripoRequestOptions } from './transport.js'
import type { TripoErrorData, TripoJson } from './types.js'

export interface TripoSubmitClient {
  requestJson<T = unknown>(options: TripoRequestOptions): Promise<T>
}

export interface TripoSubmitClientBundle {
  client: TripoSubmitClient
  apiKey: string
  files: TripoFilesUploader
}

export interface TripoTaskSubmitDeps {
  store: TripoTaskStore
  getClient: () => Promise<TripoSubmitClientBundle>
  generateLocalRef?: () => string
  now?: () => number
}

export interface TaskOperationSpec {
  id: string
  path: string
  method: 'GET' | 'POST'
}

export interface TaskRefSlot {
  key: string
  field: string
  index?: number
  value: string
  policy: InputPolicySpec
  input: ValidatedInput
}

export interface RecoveryNote {
  field: string
  fromTaskId: string
  action: 'reupload-file_token'
}

export interface CompleteBackup {
  path: string
  workspaceDir: string
}

export const TASK_OPERATIONS = (
  TRIPO_MANIFEST as unknown as {
    operations: ReadonlyArray<{
      id: string
      path: string
      method: string
      entry: string
      taskCapability: string | null
    }>
  }
).operations

export const DEFINITE_SUBMIT_REJECTION_CODES = new Set([
  'tripo_auth_invalid',
  'tripo_not_connected',
  'tripo_invalid_configuration',
  'tripo_region_unavailable',
  'tripo_credential_store_unavailable',
  'tripo_connection_readonly',
  'tripo_invalid_request',
  'tripo_model_unsupported',
  'tripo_capability_unsupported',
  'tripo_insufficient_balance',
  'tripo_task_not_found',
  'tripo_rate_limited',
])

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function nowMs(deps: TripoTaskSubmitDeps): number {
  return deps.now ? deps.now() : Date.now()
}

export function isoTime(ms: number): string {
  return new Date(ms).toISOString()
}

export function getTaskOperation(capability: string): TaskOperationSpec {
  const op = TASK_OPERATIONS.find(
    (entry) => entry.taskCapability === capability && entry.entry === 'submit',
  )
  if (!op || op.method !== 'POST') {
    throw invalidRequest('capability', `no task submit operation for ${capability}`)
  }
  return { id: op.id, path: op.path, method: 'POST' }
}

export function ensureBaseDirectory(outputDir: string): void {
  try {
    fs.mkdirSync(outputDir, { recursive: true })
    if (!fs.statSync(outputDir).isDirectory()) {
      throw new Error('not a directory')
    }
    fs.accessSync(outputDir, fs.constants.W_OK)
  } catch {
    throw invalidRequest('outputDir', 'outputDir is not writable')
  }
}

export function defaultGenerateLocalRef(): string {
  return crypto.randomBytes(16).toString('hex')
}

export function allocateLocalPaths(
  outputDir: string,
  deps: TripoTaskSubmitDeps,
): { localRef: string; stagingDir: string; finalDir: string } {
  const generator = deps.generateLocalRef ?? defaultGenerateLocalRef
  for (let attempt = 0; attempt < 32; attempt += 1) {
    let localRef = generator()
    if (
      typeof localRef !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(localRef) ||
      localRef.includes('..')
    ) {
      throw invalidRequest('localRef', 'generated localRef is not a safe identifier')
    }
    if (attempt > 0) {
      // Extend the suffix and keep the final directory name tied to the first
      // 8 chars; if that prefix collides, generate a fresh random suffix.
      localRef = `${localRef.slice(0, Math.min(8, localRef.length))}-${attempt}-${crypto
        .randomBytes(4)
        .toString('hex')}`
    }
    let finalDir = path.join(outputDir, `tripo-${localRef.slice(0, 8)}`)
    let stagingDir = path.join(outputDir, '.tripo-staging', localRef)
    if (fs.existsSync(finalDir)) {
      // Try a fresh prefix rather than ever sharing a final directory.
      localRef = defaultGenerateLocalRef()
      finalDir = path.join(outputDir, `tripo-${localRef.slice(0, 8)}`)
      stagingDir = path.join(outputDir, '.tripo-staging', localRef)
    }
    if (fs.existsSync(finalDir) || fs.existsSync(stagingDir)) continue
    return { localRef, stagingDir, finalDir }
  }
  throw invalidRequest('localRef', 'unable to allocate a unique task directory')
}

export function summarizeInput(input: ValidatedInput, label: string): string {
  switch (input.kind) {
    case 'text':
      return `text(${input.value.length} chars)`
    case 'url': {
      try {
        return `url(${new URL(input.value).host})`
      } catch {
        return 'url'
      }
    }
    case 'file':
      return `file(${input.localFile?.format ?? 'unknown'}, ${input.localFile?.size ?? 0} bytes)`
    case 'file_token':
      return `file_token(${label})`
    case 'task_id':
      return `task_id(${input.value})`
    case 'session_id':
      return `session_id(${input.value})`
    default:
      return input.kind
  }
}

export function buildRequestSummary(
  validated: ValidatedTripoRequest,
  recovery: RecoveryNote[],
): TripoJson {
  const inputs: Array<{ field: string; kind: string; summary: string }> = []
  for (const [field, value] of Object.entries(validated.inputs)) {
    if (Array.isArray(value)) {
      for (const [index, entry] of value.entries()) {
        const label = `${field}[${index}]`
        inputs.push({ field: label, kind: entry.kind, summary: summarizeInput(entry, label) })
      }
    } else {
      inputs.push({
        field,
        kind: value.kind,
        summary: summarizeInput(value, field),
      })
    }
  }
  const summary: Record<string, TripoJson> = {
    inputs: inputs as unknown as TripoJson,
    params: validated.params,
  }
  if (recovery.length > 0) {
    summary.recovery = recovery.map((note) => ({
      field: note.field,
      fromTaskId: note.fromTaskId,
      action: note.action,
    })) as unknown as TripoJson
  }
  return summary
}

export function collectTaskRefSlots(
  validated: ValidatedTripoRequest,
  cap: CapabilitySpec,
): TaskRefSlot[] {
  const slots: TaskRefSlot[] = []
  for (const [field, value] of Object.entries(validated.inputs)) {
    const policy = cap.inputPolicy[field]
    if (!policy) continue
    if (Array.isArray(value)) {
      for (const [index, entry] of value.entries()) {
        if (entry.kind === 'task_id') {
          slots.push({
            key: inputSlot(field, index),
            field,
            index,
            value: entry.value,
            policy,
            input: entry,
          })
        }
      }
    } else if (value.kind === 'task_id') {
      slots.push({
        key: inputSlot(field),
        field,
        value: value.value,
        policy,
        input: value,
      })
    }
  }
  return slots
}

export function effectiveFileKind(
  policy: InputPolicySpec,
  validated: ValidatedTripoRequest,
): 'image' | 'model' | undefined {
  if (policy.fileKind) return policy.fileKind
  if (policy.formatsBySegType) {
    return validated.params.seg_type === 'image' ? 'image' : 'model'
  }
  return undefined
}

export function isRecordExpired(record: TripoTaskRecord): boolean {
  if (record.localStatus === 'expired') return true
  if (record.remoteStatus === 'failed' && record.rawRemoteStatus === 'expired') return true
  const upstream = record.error?.upstreamCode
  if (record.error?.code === 'tripo_output_expired') return true
  if (upstream === 2006 || upstream === '2006') return true
  return false
}

export function findSourceRecord(
  records: TripoTaskRecord[],
  taskId: string,
): TripoTaskRecord | undefined {
  return records.find((record) => record.remoteTaskId === taskId)
}

export function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

export function safePublicationPath(targetDir: string, relativePath: string): string | null {
  if (
    typeof relativePath !== 'string' ||
    relativePath.length === 0 ||
    relativePath.includes('\0') ||
    path.posix.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    /^[A-Za-z]:/.test(relativePath)
  ) {
    return null
  }
  const segments = relativePath.split(/[\\/]/)
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
    return null
  }
  const resolved = path.resolve(targetDir, relativePath)
  const relative = path.relative(targetDir, resolved)
  if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
    return null
  }
  return resolved
}

export function findCompleteBackup(
  record: TripoTaskRecord,
  fileKind: 'image' | 'model' | undefined,
): CompleteBackup | null {
  const publication = record.publication
  if (!publication || publication.state !== 'stored') return null
  if (!Array.isArray(publication.expected) || publication.expected.length === 0) return null
  const targetDir = publication.targetDir
  if (typeof targetDir !== 'string' || !fs.existsSync(targetDir)) return null
  try {
    if (!fs.statSync(targetDir).isDirectory()) return null
  } catch {
    return null
  }
  const verified = new Map<string, string>()
  for (const expected of publication.expected) {
    const resolved = safePublicationPath(targetDir, expected.relativePath)
    if (!resolved) return null
    try {
      const stat = fs.statSync(resolved)
      if (!stat.isFile() || stat.size !== expected.bytes) return null
      if (sha256File(resolved) !== expected.sha256) return null
    } catch {
      return null
    }
    verified.set(expected.role, resolved)
  }
  const preferred =
    fileKind === 'image'
      ? ['generated_image', 'front_view', 'rendered_image', 'mask', 'uv_render', 'seg_model']
      : ['model', 'seg_model']
  for (const role of preferred) {
    const candidate = verified.get(role)
    if (candidate) return { path: candidate, workspaceDir: targetDir }
  }
  return null
}

export function recoveryHint(policy: InputPolicySpec): string {
  return (
    policy.recoveryHint ??
    'The referenced task output has expired. Run the upstream task again or upload a fresh source when the capability supports it.'
  )
}

export function outputExpiredError(
  field: string,
  capability: string,
  policy: InputPolicySpec,
  options: {
    upstreamTaskId?: string
    original?: TripoModuleError
    reason: string
  },
): TripoModuleError {
  const hint = recoveryHint(policy)
  const baseDetails: Record<string, TripoJson> = {
    field,
    capability,
    reason: options.reason,
    recoveryHint: hint,
    hint,
  }
  if (options.upstreamTaskId) baseDetails.upstreamTaskId = options.upstreamTaskId
  const originalDetails =
    options.original?.details && isRecord(options.original.details)
      ? options.original.details
      : undefined
  return new TripoModuleError({
    code: 'tripo_output_expired',
    message:
      options.original?.message ??
      `Tripo source task for ${field} has expired and cannot be reused directly`,
    retryable: false,
    requestId: options.original?.requestId,
    upstreamCode: options.original?.upstreamCode,
    details: { ...(originalDetails ?? {}), ...baseDetails },
    rawRemoteStatus: options.original?.rawRemoteStatus,
    safetyClass: options.original?.safetyClass,
    httpStatus: options.original?.httpStatus,
  })
}

export function sanitizeError(error: unknown, apiKey: string): TripoModuleError {
  if (error instanceof TripoModuleError) {
    return new TripoModuleError({
      code: error.code,
      message: error.message,
      retryable: error.retryable,
      requestId: error.requestId,
      upstreamCode: error.upstreamCode,
      details: error.details,
      secrets: [apiKey],
      rawRemoteStatus: error.rawRemoteStatus,
      safetyClass: error.safetyClass,
      httpStatus: error.httpStatus,
    })
  }
  return new TripoModuleError({
    code: 'tripo_upstream_unavailable',
    message: 'Tripo submit failed with an unexpected error',
    retryable: true,
    secrets: [apiKey],
  })
}

export function submissionUncertainError(
  message: string,
  details: TripoJson,
  original?: TripoModuleError,
  remoteTaskId?: string,
): TripoModuleError {
  const mergedDetails: Record<string, TripoJson> = {
    ...(isRecord(details) ? details : {}),
  }
  if (remoteTaskId) mergedDetails.upstreamTaskId = remoteTaskId
  return new TripoModuleError({
    code: 'tripo_submission_uncertain',
    message,
    retryable: false,
    requestId: original?.requestId,
    upstreamCode: original?.upstreamCode,
    details: mergedDetails,
    rawRemoteStatus: original?.rawRemoteStatus,
    safetyClass: original?.safetyClass ?? 'billable-submit',
    httpStatus: original?.httpStatus,
  })
}

export function taskNotFoundError(ref: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_task_not_found',
    message: `Tripo task record not found for ${ref}`,
    retryable: false,
    details: { ref },
  })
}

export interface SubmitSuccessFields {
  remoteTaskId: string
  externalTaskIdLabel: string
  pollWindowStartedAt: number
  updatedAt: string
}

export function applySubmitError(
  latest: TripoTaskRecord,
  error: TripoErrorData,
  updatedAt?: string,
): TripoTaskRecord {
  return {
    ...latest,
    error,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  }
}

export function applySubmissionUncertain(
  latest: TripoTaskRecord,
  error: TripoErrorData,
  updatedAt?: string,
): TripoTaskRecord {
  return {
    ...latest,
    localStatus: 'submission_uncertain',
    submissionUncertain: true,
    error,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  }
}

export function applySubmitFailure(
  latest: TripoTaskRecord,
  error: TripoErrorData,
  updatedAt: string,
): TripoTaskRecord {
  return {
    ...latest,
    localStatus: null,
    submissionUncertain: false,
    remoteStatus: null,
    error,
    updatedAt,
  }
}

export function applySubmitSuccess(
  latest: TripoTaskRecord,
  fields: SubmitSuccessFields,
): TripoTaskRecord {
  const next: TripoTaskRecord = {
    ...latest,
    remoteTaskId: fields.remoteTaskId,
    externalTaskIdLabel: fields.externalTaskIdLabel,
    remoteStatus: 'queued',
    localStatus: null,
    submissionUncertain: false,
    pollWindowStartedAt: fields.pollWindowStartedAt,
    updatedAt: fields.updatedAt,
  }
  delete next.error
  return next
}

export function applyRecoveredSummary(
  latest: TripoTaskRecord,
  requestSummary: TripoJson,
  updatedAt: string,
): TripoTaskRecord {
  return { ...latest, requestSummary, updatedAt }
}
