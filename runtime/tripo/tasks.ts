// Task submission, local task views, billable submission uncertainty and path
// pre-allocation. Expiry recovery is manifest-driven per inputPolicy.
import { getCapabilitySpec, validateTripoRequest } from './capabilities.js'
import type { CapabilitySpec, InputPolicySpec, ValidatedTripoRequest } from './capabilities.js'
import { invalidRequest, toTripoErrorData, TripoModuleError } from './errors.js'
import { buildTripoSubmitBody } from './inputs.js'
import type { InputReplacement } from './inputs.js'
import type { TripoTaskRecord, TripoTaskStore } from './store.js'
import type { TripoCallContext, TripoJson, TripoRequest, TripoTaskView } from './types.js'
import {
  DEFINITE_SUBMIT_REJECTION_CODES,
  isRecord,
  nowMs,
  isoTime,
  getTaskOperation,
  ensureBaseDirectory,
  allocateLocalPaths,
  buildRequestSummary,
  collectTaskRefSlots,
  effectiveFileKind,
  isRecordExpired,
  findSourceRecord,
  findCompleteBackup,
  outputExpiredError,
  sanitizeError,
  submissionUncertainError,
  applyRecoveredSummary,
  applySubmitError,
  applySubmitFailure,
  applySubmitSuccess,
  applySubmissionUncertain,
} from './tasks-support.js'
import type {
  TaskOperationSpec,
  TaskRefSlot,
  RecoveryNote,
  SubmitSuccessFields,
  TripoSubmitClientBundle,
  TripoTaskSubmitDeps,
} from './tasks-support.js'
import { taskRecordToView } from './tasks-views.js'

export type {
  TripoSubmitClient,
  TripoSubmitClientBundle,
  TripoTaskSubmitDeps,
} from './tasks-support.js'
export {
  findTaskRecordByRef,
  getTaskViewByRef,
  listTaskViews,
  taskRecordToView,
} from './tasks-views.js'
export type { TripoErrorData } from './types.js'

async function updateRecordBestEffort(
  store: TripoTaskStore,
  localRef: string,
  change: (latest: TripoTaskRecord) => TripoTaskRecord,
): Promise<void> {
  try {
    await store.transact(localRef, (latest) => (latest ? change(latest) : null))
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
  localRef: string,
  error: TripoModuleError,
  apiKey: string,
): Promise<void> {
  const data = toTripoErrorData(error, [apiKey])
  const updatedAt = isoTime(nowMs(deps))
  await updateRecordBestEffort(deps.store, localRef, (latest) =>
    applySubmitError(latest, data, updatedAt),
  )
}

async function throwSubmissionUncertain(
  deps: TripoTaskSubmitDeps,
  localRef: string,
  uncertain: TripoModuleError,
  apiKey: string,
  refreshUpdatedAt = true,
): Promise<never> {
  const data = toTripoErrorData(uncertain, [apiKey])
  const updatedAt = refreshUpdatedAt ? isoTime(nowMs(deps)) : undefined
  await updateRecordBestEffort(deps.store, localRef, (latest) =>
    applySubmissionUncertain(latest, data, updatedAt),
  )
  throw uncertain
}

async function throwUncertainSubmit(
  deps: TripoTaskSubmitDeps,
  record: TripoTaskRecord,
  error: TripoModuleError,
  apiKey: string,
): Promise<never> {
  const uncertain = submissionUncertainError(
    'Tripo task submission outcome is uncertain; check the account/tasks before retrying',
    { localRef: record.localRef },
    error,
  )
  return throwSubmissionUncertain(deps, record.localRef, uncertain, apiKey)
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
  const requestSummary = buildRequestSummary(validated, notes)
  try {
    const recovered = await deps.store.transact(record.localRef, (latest) => {
      if (!latest) throw new Error('Task record is missing during recovery')
      return applyRecoveredSummary(latest, requestSummary, isoTime(recoveryMs))
    })
    if (!recovered) throw new Error('Task record is missing during recovery')
    return recovered
  } catch (writeError) {
    await markSubmitRecordError(deps, record.localRef, firstError, bundle.apiKey)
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
      await markSubmitRecordError(deps, record.localRef, expiredError, bundle.apiKey)
      throw expiredError
    }
    if (isUncertainSubmitOutcome(secondError)) {
      return await throwUncertainSubmit(deps, record, secondError, bundle.apiKey)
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
  await markSubmitRecordError(deps, record.localRef, expiredError, bundle.apiKey)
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
    return await throwSubmissionUncertain(deps, record.localRef, uncertain, apiKey)
  }
  const successMs = nowMs(deps)
  const fields: SubmitSuccessFields = {
    remoteTaskId,
    externalTaskIdLabel: `${cap.taskType}:${remoteTaskId}`,
    pollWindowStartedAt: successMs,
    updatedAt: isoTime(successMs),
  }
  let saved: TripoTaskRecord | null = null
  try {
    saved = await deps.store.transact(record.localRef, (latest) => {
      if (!latest) throw new Error('Task record is missing while recording submission')
      return applySubmitSuccess(latest, fields)
    })
  } catch {
    const uncertain = submissionUncertainError(
      'Tripo task was submitted but the local record could not be updated; verify before retrying',
      { localRef: record.localRef },
      undefined,
      remoteTaskId,
    )
    const data = toTripoErrorData(uncertain, [apiKey])
    await updateRecordBestEffort(deps.store, record.localRef, (latest) =>
      applySubmissionUncertain(applySubmitSuccess(latest, fields), data),
    )
    throw uncertain
  }
  if (!saved) {
    throw new TripoModuleError({
      code: 'tripo_submission_uncertain',
      message: 'Tripo task submission record is missing',
      retryable: false,
      details: { localRef: record.localRef },
    })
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
    const created = await deps.store.transact(initialRecord.localRef, (latest) => {
      if (latest) {
        throw invalidRequest('localRef', 'localRef already exists in the task store', {
          reason: 'local_ref_exists',
        })
      }
      return initialRecord
    })
    if (!created) {
      throw invalidRequest('localRef', 'unable to create the task record', {
        reason: 'local_ref_create_failed',
      })
    }
    record = created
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
      return await throwUncertainSubmit(deps, record, error, bundle.apiKey)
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
  const data = toTripoErrorData(error, [apiKey])
  const updatedAt = isoTime(nowMs(deps))
  await updateRecordBestEffort(deps.store, record.localRef, (latest) =>
    applySubmitFailure(latest, data, updatedAt),
  )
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
