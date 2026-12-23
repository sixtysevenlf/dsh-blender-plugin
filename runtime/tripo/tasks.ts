// Task submission, local task views, billable submission uncertainty and path
// pre-allocation. Expiry recovery is manifest-driven per inputPolicy.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { TRIPO_MANIFEST } from './capabilities.generated.js'
import { getCapabilitySpec, validateTripoRequest } from './capabilities.js'
import type {
  CapabilitySpec,
  InputPolicySpec,
  ValidatedInput,
  ValidatedTripoRequest,
} from './capabilities.js'
import { invalidRequest, toTripoErrorData, TripoModuleError } from './errors.js'
import { buildTripoSubmitBody, inputSlot } from './inputs.js'
import type { InputReplacement, TripoFilesUploader } from './inputs.js'
import type { TripoTaskRecord, TripoTaskStore } from './store.js'
import type { TripoRequestOptions } from './transport.js'
import type {
  TripoCallContext,
  TripoErrorData,
  TripoJson,
  TripoLocalStatus,
  TripoPollPausedReason,
  TripoRequest,
  TripoTaskView,
} from './types.js'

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

interface TaskOperationSpec {
  id: string
  path: string
  method: 'GET' | 'POST'
}

interface TaskRefSlot {
  key: string
  field: string
  index?: number
  value: string
  policy: InputPolicySpec
  input: ValidatedInput
}

interface RecoveryNote {
  field: string
  fromTaskId: string
  action: 'reupload-file_token'
}

interface CompleteBackup {
  path: string
  workspaceDir: string
}

const TASK_OPERATIONS = (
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

const DEFINITE_SUBMIT_REJECTION_CODES = new Set([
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function nowMs(deps: TripoTaskSubmitDeps): number {
  return deps.now ? deps.now() : Date.now()
}

function isoTime(ms: number): string {
  return new Date(ms).toISOString()
}

function getTaskOperation(capability: string): TaskOperationSpec {
  const op = TASK_OPERATIONS.find(
    (entry) => entry.taskCapability === capability && entry.entry === 'submit',
  )
  if (!op || op.method !== 'POST') {
    throw invalidRequest('capability', `no task submit operation for ${capability}`)
  }
  return { id: op.id, path: op.path, method: 'POST' }
}

function ensureBaseDirectory(outputDir: string): void {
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

function defaultGenerateLocalRef(): string {
  return crypto.randomBytes(16).toString('hex')
}

function allocateLocalPaths(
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

function summarizeInput(input: ValidatedInput, label: string): string {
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

function buildRequestSummary(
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

function collectTaskRefSlots(validated: ValidatedTripoRequest, cap: CapabilitySpec): TaskRefSlot[] {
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

function effectiveFileKind(
  policy: InputPolicySpec,
  validated: ValidatedTripoRequest,
): 'image' | 'model' | undefined {
  if (policy.fileKind) return policy.fileKind
  if (policy.formatsBySegType) {
    return validated.params.seg_type === 'image' ? 'image' : 'model'
  }
  return undefined
}

function isRecordExpired(record: TripoTaskRecord): boolean {
  if (record.localStatus === 'expired') return true
  if (record.remoteStatus === 'failed' && record.rawRemoteStatus === 'expired') return true
  const upstream = record.error?.upstreamCode
  if (record.error?.code === 'tripo_output_expired') return true
  if (upstream === 2006 || upstream === '2006') return true
  return false
}

function findSourceRecord(records: TripoTaskRecord[], taskId: string): TripoTaskRecord | undefined {
  return records.find((record) => record.remoteTaskId === taskId)
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function safePublicationPath(targetDir: string, relativePath: string): string | null {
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

function findCompleteBackup(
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

function recoveryHint(policy: InputPolicySpec): string {
  return (
    policy.recoveryHint ??
    'The referenced task output has expired. Run the upstream task again or upload a fresh source when the capability supports it.'
  )
}

function outputExpiredError(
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

function sanitizeError(error: unknown, apiKey: string): TripoModuleError {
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

function submissionUncertainError(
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

function taskNotFoundError(ref: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_task_not_found',
    message: `Tripo task record not found for ${ref}`,
    retryable: false,
    details: { ref },
  })
}

export function taskRecordToView(record: TripoTaskRecord): TripoTaskView {
  const submissionUncertain =
    record.submissionUncertain === true || record.localStatus === 'submission_uncertain'
  const localStatus: TripoLocalStatus | null =
    record.localStatus === 'submission_uncertain'
      ? null
      : (record.localStatus as TripoLocalStatus | null)
  const view: TripoTaskView = {
    ref: record.localRef,
    localRef: record.localRef,
    capability: record.capability,
    submissionUncertain,
    remoteStatus: record.remoteStatus ?? null,
    localStatus,
    createdAt: record.createdAt ?? isoTime(0),
    updatedAt: record.updatedAt ?? record.createdAt ?? isoTime(0),
  }
  if (record.remoteTaskId !== undefined) view.remoteTaskId = record.remoteTaskId
  if (record.model !== undefined) view.model = record.model
  if (record.externalTaskIdLabel !== undefined) {
    view.externalTaskIdLabel = record.externalTaskIdLabel
  }
  if (record.rawRemoteStatus !== undefined) view.rawRemoteStatus = record.rawRemoteStatus
  if (record.progress !== undefined) view.progress = record.progress
  if (record.pollPausedReason !== undefined) {
    view.pollPausedReason = record.pollPausedReason as TripoPollPausedReason
  }
  if (record.creditsConsumed !== undefined) view.creditsConsumed = record.creditsConsumed
  if (record.costAmount !== undefined) view.costAmount = record.costAmount
  if (record.currency !== undefined) view.currency = record.currency
  if (record.error !== undefined) view.error = record.error
  const resultAvailable = record.remoteStatus === 'success'
  const artifacts =
    resultAvailable && record.publication?.state === 'stored'
      ? record.publication.expected.map((expected) => ({
          role: expected.role,
          path: path.resolve(record.publication!.targetDir, expected.relativePath),
          bytes: expected.bytes,
          sha256: expected.sha256,
        }))
      : undefined
  const inlineData = resultAvailable ? record.inlineData : undefined
  const hasResult = resultAvailable && (inlineData !== undefined || artifacts !== undefined)
  if (hasResult) {
    view.result = {
      outcomeKind: record.outcomeKind ?? (artifacts ? 'files' : 'data'),
      ...(artifacts && artifacts.length > 0 ? { artifacts } : {}),
      ...(inlineData !== undefined ? { data: inlineData } : {}),
    }
  }
  return view
}

function taskUpdatedAtMs(record: TripoTaskRecord): number {
  const raw = record.updatedAt ?? record.createdAt
  if (typeof raw !== 'string') return 0
  const ms = Date.parse(raw)
  return Number.isFinite(ms) ? ms : 0
}

export async function listTaskViews(store: TripoTaskStore): Promise<TripoTaskView[]> {
  const scan = await store.list()
  return scan.records
    .map((record, index) => ({ record, index }))
    .sort((left, right) => {
      const byTime = taskUpdatedAtMs(right.record) - taskUpdatedAtMs(left.record)
      return byTime !== 0 ? byTime : left.index - right.index
    })
    .map(({ record }) => taskRecordToView(record))
}

export async function findTaskRecordByRef(
  store: TripoTaskStore,
  ref: string,
): Promise<TripoTaskRecord | null> {
  if (typeof ref !== 'string' || ref.trim().length === 0) {
    throw invalidRequest('ref', 'ref must be a non-empty string')
  }
  const direct = await store.read(ref)
  if (direct) return direct
  const scan = await store.list()
  const matches = scan.records.filter((record) => record.remoteTaskId === ref)
  if (matches.length === 0) return null
  if (matches.length > 1) {
    throw invalidRequest('ref', 'ref matches multiple local task records', {
      count: matches.length,
    })
  }
  return matches[0]
}

export async function getTaskViewByRef(store: TripoTaskStore, ref: string): Promise<TripoTaskView> {
  const record = await findTaskRecordByRef(store, ref)
  if (!record) throw taskNotFoundError(ref)
  return taskRecordToView(record)
}

async function updateRecordBestEffort(
  store: TripoTaskStore,
  record: TripoTaskRecord,
): Promise<void> {
  try {
    await store.write(record)
  } catch {
    // Preserve the primary error; the caller still surfaces the real failure.
  }
}

interface SubmitRecoveryPreparation {
  records: TripoTaskRecord[]
  replacements: Map<string, InputReplacement>
  recovery: RecoveryNote[]
}

function canRecoverExpiredPolicy(policy: InputPolicySpec): boolean {
  return !(
    policy.onExpired === 'restricted' ||
    policy.onExpired !== 'reupload-file_token' ||
    !policy.accepts.includes('file_token')
  )
}

async function prepareSubmitExpiry(
  deps: TripoTaskSubmitDeps,
  validated: ValidatedTripoRequest,
  cap: CapabilitySpec,
  taskSlots: TaskRefSlot[],
): Promise<SubmitRecoveryPreparation> {
  // Local-only expiry preflight: restricted capabilities and missing backups
  // must never trigger an upload or a billable POST.
  const scan = await deps.store.list()
  const replacements = new Map<string, InputReplacement>()
  const recovery: RecoveryNote[] = []
  for (const slot of taskSlots) {
    const source = findSourceRecord(scan.records, slot.value)
    if (!source || !isRecordExpired(source)) continue
    if (!canRecoverExpiredPolicy(slot.policy)) {
      throw outputExpiredError(slot.field, cap.id, slot.policy, {
        upstreamTaskId: slot.value,
        reason: 'task_reference_expired',
      })
    }
    const backup = findCompleteBackup(source, effectiveFileKind(slot.policy, validated))
    if (!backup) {
      throw outputExpiredError(slot.field, cap.id, slot.policy, {
        upstreamTaskId: slot.value,
        reason: 'no_complete_local_backup',
      })
    }
    replacements.set(slot.key, {
      uploadPath: backup.path,
      uploadWorkspaceDir: backup.workspaceDir,
    })
    recovery.push({
      field: slot.field,
      fromTaskId: slot.value,
      action: 'reupload-file_token',
    })
  }
  return { records: scan.records, replacements, recovery }
}

function buildInitialTaskRecord(
  validated: ValidatedTripoRequest,
  cap: CapabilitySpec,
  paths: ReturnType<typeof allocateLocalPaths>,
  recovery: RecoveryNote[],
  createdMs: number,
): TripoTaskRecord {
  const createdIso = isoTime(createdMs)
  return {
    schemaVersion: 1,
    localRef: paths.localRef,
    capability: validated.capability,
    ...(validated.model !== undefined ? { model: validated.model } : {}),
    requestSummary: buildRequestSummary(validated, recovery),
    externalTaskIdLabel: `${cap.taskType}:pending`,
    createdAt: createdIso,
    updatedAt: createdIso,
    pollWindowStartedAt: createdMs,
    remoteStatus: null,
    outcomeKind: cap.outcome.kind,
    outputDir: validated.outputDir,
    stagingDir: paths.stagingDir,
    finalDir: paths.finalDir,
    localStatus: null,
    publication: null,
    submissionUncertain: false,
  }
}

function isExpiredSubmitError(error: TripoModuleError): boolean {
  return (
    error.code === 'tripo_output_expired' ||
    error.upstreamCode === 2006 ||
    error.upstreamCode === '2006'
  )
}

function isUncertainSubmitOutcome(error: TripoModuleError): boolean {
  return (
    error.code === 'tripo_submission_uncertain' ||
    !(error instanceof TripoModuleError) ||
    !DEFINITE_SUBMIT_REJECTION_CODES.has(error.code)
  )
}

async function markSubmitRecordError(
  deps: TripoTaskSubmitDeps,
  record: TripoTaskRecord,
  error: TripoModuleError,
  apiKey: string,
): Promise<void> {
  await updateRecordBestEffort(deps.store, {
    ...record,
    error: toTripoErrorData(error, [apiKey]),
    updatedAt: isoTime(nowMs(deps)),
  })
}

async function throwSubmissionUncertain(
  deps: TripoTaskSubmitDeps,
  record: TripoTaskRecord,
  uncertain: TripoModuleError,
  apiKey: string,
  refreshUpdatedAt = true,
): Promise<never> {
  await updateRecordBestEffort(deps.store, {
    ...record,
    localStatus: 'submission_uncertain',
    submissionUncertain: true,
    error: toTripoErrorData(uncertain, [apiKey]),
    ...(refreshUpdatedAt ? { updatedAt: isoTime(nowMs(deps)) } : {}),
  })
  throw uncertain
}

async function buildRecoveredSubmissionBody(
  validated: ValidatedTripoRequest,
  taskSlots: TaskRefSlot[],
  scanRecords: TripoTaskRecord[],
  bundle: TripoSubmitClientBundle,
  context: TripoCallContext,
): Promise<{ body: Record<string, TripoJson>; notes: RecoveryNote[] } | null> {
  if (taskSlots.length === 0) return null
  const replacements = new Map<string, InputReplacement>()
  const notes: RecoveryNote[] = []
  for (const slot of taskSlots) {
    const source = findSourceRecord(scanRecords, slot.value)
    const backup = source
      ? findCompleteBackup(source, effectiveFileKind(slot.policy, validated))
      : null
    if (!backup) return null
    replacements.set(slot.key, {
      uploadPath: backup.path,
      uploadWorkspaceDir: backup.workspaceDir,
    })
    notes.push({
      field: slot.field,
      fromTaskId: slot.value,
      action: 'reupload-file_token',
    })
  }
  try {
    const rebuilt = await buildTripoSubmitBody(validated, {
      files: bundle.files,
      workspaceDir: context.workspaceDir,
      signal: context.signal,
      replacements,
    })
    return { body: rebuilt.body, notes }
  } catch (uploadError) {
    throw sanitizeError(uploadError, bundle.apiKey)
  }
}

async function writeRecoveredSubmissionRecord(
  deps: TripoTaskSubmitDeps,
  validated: ValidatedTripoRequest,
  record: TripoTaskRecord,
  notes: RecoveryNote[],
  bundle: TripoSubmitClientBundle,
  firstError: TripoModuleError,
): Promise<TripoTaskRecord> {
  const recoveryMs = nowMs(deps)
  const recoveredRecord: TripoTaskRecord = {
    ...record,
    requestSummary: buildRequestSummary(validated, notes),
    updatedAt: isoTime(recoveryMs),
  }
  try {
    return await deps.store.write(recoveredRecord)
  } catch (writeError) {
    await markSubmitRecordError(deps, record, firstError, bundle.apiKey)
    throw sanitizeError(writeError, bundle.apiKey)
  }
}

async function submitRecoveredTask(
  deps: TripoTaskSubmitDeps,
  cap: CapabilitySpec,
  taskSlots: TaskRefSlot[],
  field: string,
  policy: InputPolicySpec,
  bundle: TripoSubmitClientBundle,
  record: TripoTaskRecord,
  operation: TaskOperationSpec,
  body: Record<string, TripoJson>,
  context: TripoCallContext,
): Promise<{ response: unknown; record: TripoTaskRecord }> {
  try {
    const response = await postSubmit(bundle, operation, body, context)
    return { response, record }
  } catch (secondRaw) {
    const secondError = sanitizeError(secondRaw, bundle.apiKey)
    if (isExpiredSubmitError(secondError)) {
      const expiredError = outputExpiredError(field, cap.id, policy, {
        upstreamTaskId: taskSlots[0]?.value,
        original: secondError,
        reason: 'task_reference_expired',
      })
      await markSubmitRecordError(deps, record, expiredError, bundle.apiKey)
      throw expiredError
    }
    return await handleSubmitFailure(deps, record, secondError, bundle.apiKey)
  }
}

async function handleExpiredOutputSubmit(
  deps: TripoTaskSubmitDeps,
  validated: ValidatedTripoRequest,
  cap: CapabilitySpec,
  taskSlots: TaskRefSlot[],
  scanRecords: TripoTaskRecord[],
  recovery: RecoveryNote[],
  bundle: TripoSubmitClientBundle,
  record: TripoTaskRecord,
  operation: TaskOperationSpec,
  context: TripoCallContext,
  firstError: TripoModuleError,
): Promise<{ response: unknown; record: TripoTaskRecord }> {
  const firstSlot = taskSlots[0]
  const field = firstSlot?.field ?? 'input'
  const policy = firstSlot?.policy
  if (policy && canRecoverExpiredPolicy(policy)) {
    const rebuilt = await buildRecoveredSubmissionBody(
      validated,
      taskSlots,
      scanRecords,
      bundle,
      context,
    )
    if (rebuilt) {
      const recoveredRecord = await writeRecoveredSubmissionRecord(
        deps,
        validated,
        record,
        rebuilt.notes,
        bundle,
        firstError,
      )
      recovery.push(...rebuilt.notes)
      return submitRecoveredTask(
        deps,
        cap,
        taskSlots,
        field,
        policy,
        bundle,
        recoveredRecord,
        operation,
        rebuilt.body,
        context,
      )
    }
  }
  const expiredError = outputExpiredError(
    field,
    cap.id,
    policy ?? {
      accepts: [],
      recoveryHint:
        'The referenced task output has expired. Re-run the upstream task to get a fresh task_id.',
    },
    {
      upstreamTaskId: firstSlot?.value,
      original: firstError,
      reason: 'task_reference_expired',
    },
  )
  await markSubmitRecordError(deps, record, expiredError, bundle.apiKey)
  throw expiredError
}

async function finalizeSubmittedTask(
  deps: TripoTaskSubmitDeps,
  cap: CapabilitySpec,
  record: TripoTaskRecord,
  response: unknown,
  apiKey: string,
): Promise<TripoTaskView> {
  const remoteTaskId = extractTaskId(response)
  if (!remoteTaskId) {
    const uncertain = submissionUncertainError(
      'Tripo task submission returned no usable task_id; outcome is uncertain',
      { localRef: record.localRef },
    )
    return await throwSubmissionUncertain(deps, record, uncertain, apiKey)
  }
  const successMs = nowMs(deps)
  const submittedRecord: TripoTaskRecord = {
    ...record,
    remoteTaskId,
    externalTaskIdLabel: `${cap.taskType}:${remoteTaskId}`,
    remoteStatus: 'queued',
    localStatus: null,
    submissionUncertain: false,
    pollWindowStartedAt: successMs,
    updatedAt: isoTime(successMs),
  }
  delete submittedRecord.error
  let saved: TripoTaskRecord
  try {
    saved = await deps.store.write(submittedRecord)
  } catch (writeError) {
    const uncertain = submissionUncertainError(
      'Tripo task was submitted but the local record could not be updated; verify before retrying',
      { localRef: record.localRef },
      undefined,
      remoteTaskId,
    )
    return await throwSubmissionUncertain(deps, submittedRecord, uncertain, apiKey, false)
  }
  return taskRecordToView(saved)
}

export async function submitTripoTask(
  deps: TripoTaskSubmitDeps,
  request: TripoRequest,
  context: TripoCallContext,
): Promise<TripoTaskView> {
  const validated = validateTripoRequest(request, context)
  const cap = getCapabilitySpec(validated.capability)
  if (!cap) {
    throw invalidRequest('capability', 'unknown Tripo capability')
  }
  const operation = getTaskOperation(cap.id)
  const taskSlots = collectTaskRefSlots(validated, cap)
  const expiry = await prepareSubmitExpiry(deps, validated, cap, taskSlots)
  ensureBaseDirectory(validated.outputDir)
  const paths = allocateLocalPaths(validated.outputDir, deps)
  // Files uploads happen before the billable POST; validation above already
  // rejected bad kinds/paths, and auth/not_connected fails before any upload.
  const bundle = await deps.getClient()
  let built
  try {
    built = await buildTripoSubmitBody(validated, {
      files: bundle.files,
      workspaceDir: context.workspaceDir,
      signal: context.signal,
      replacements: expiry.replacements,
    })
  } catch (error) {
    throw sanitizeError(error, bundle.apiKey)
  }
  const createdMs = nowMs(deps)
  const initialRecord = buildInitialTaskRecord(validated, cap, paths, expiry.recovery, createdMs)
  let record: TripoTaskRecord
  try {
    record = await deps.store.write(initialRecord)
  } catch (error) {
    // Pre-submit record write failure means no billable POST.
    throw sanitizeError(error, bundle.apiKey)
  }
  let response: unknown
  try {
    response = await postSubmit(bundle, operation, built.body, context)
  } catch (rawError) {
    const error = sanitizeError(rawError, bundle.apiKey)
    if (isExpiredSubmitError(error)) {
      const recovered = await handleExpiredOutputSubmit(
        deps,
        validated,
        cap,
        taskSlots,
        expiry.records,
        expiry.recovery,
        bundle,
        record,
        operation,
        context,
        error,
      )
      record = recovered.record
      response = recovered.response
    } else if (isUncertainSubmitOutcome(error)) {
      const uncertain = submissionUncertainError(
        'Tripo task submission outcome is uncertain; check the account/tasks before retrying',
        { localRef: record.localRef },
        error,
      )
      return await throwSubmissionUncertain(deps, record, uncertain, bundle.apiKey)
    } else {
      return await handleSubmitFailure(deps, record, error, bundle.apiKey)
    }
  }
  return finalizeSubmittedTask(deps, cap, record, response, bundle.apiKey)
}

async function handleSubmitFailure(
  deps: TripoTaskSubmitDeps,
  record: TripoTaskRecord,
  error: TripoModuleError,
  apiKey: string,
): Promise<never> {
  await updateRecordBestEffort(deps.store, {
    ...record,
    localStatus: null,
    submissionUncertain: false,
    remoteStatus: null,
    error: toTripoErrorData(error, [apiKey]),
    updatedAt: isoTime(nowMs(deps)),
  })
  throw error
}

async function postSubmit(
  bundle: TripoSubmitClientBundle,
  operation: TaskOperationSpec,
  body: Record<string, TripoJson>,
  context: TripoCallContext,
): Promise<unknown> {
  try {
    return await bundle.client.requestJson<unknown>({
      method: 'POST',
      path: operation.path,
      body,
      safetyClass: 'billable-submit',
      signal: context.signal,
    })
  } catch (error) {
    throw sanitizeError(error, bundle.apiKey)
  }
}

function extractTaskId(response: unknown): string | null {
  if (!isRecord(response)) return null
  const id = response.task_id
  if (typeof id !== 'string' || id.trim().length === 0 || id.length > 256 || /[\s\0]/.test(id)) {
    return null
  }
  return id
}

// Keep the unused type referenced for public helper signatures.
export type { TripoErrorData }
