// Pure synchronous task-record transitions: observation tickets, remote field
// ownership, and monotonic local delivery. No I/O, network or clock reads.
import { getCapabilitySpec } from './capabilities.js'
import { invalidRequest } from './errors.js'
import type {
  TripoTaskPublication,
  TripoTaskPublicationExpected,
  TripoTaskRecord,
} from './store-record.js'
import type { TripoErrorData, TripoJson, TripoRemoteStatus } from './types.js'

export interface TripoRemoteObservationEvent {
  type: 'remote-observation'
  seq: number
  remoteStatus: TripoRemoteStatus
  rawStatus?: string
  progress?: number
  creditsConsumed?: number
  costAmount?: string
  currency?: string
  error?: TripoErrorData
  explicitRefresh?: boolean
  now: number
}

export type TripoRecordEvent =
  | TripoRemoteObservationEvent
  | {
      type: 'delivery-pending'
      outcomeKind?: TripoTaskRecord['outcomeKind']
      inlineData?: TripoJson
      now: number
    }
  | {
      type: 'inline-data'
      outcomeKind?: TripoTaskRecord['outcomeKind']
      data?: TripoJson
      now: number
    }
  | {
      type: 'inline-completed'
      outcomeKind: TripoTaskRecord['outcomeKind']
      data?: TripoJson
      now: number
    }
  | {
      type: 'download-failed'
      message: string
      reason: string
      fromPublicationTarget?: string | null
      now: number
    }
  | {
      type: 'expired'
      message: string
      data?: TripoJson
      outcomeKind?: TripoTaskRecord['outcomeKind']
      now: number
    }
  | {
      type: 'publication-publishing'
      targetDir: string
      expected: TripoTaskPublicationExpected[]
      now: number
    }
  | {
      type: 'publication-retarget'
      fromTargetDir: string
      targetDir: string
      expected?: TripoTaskPublicationExpected[]
      now: number
    }
  | { type: 'publication-stored'; targetDir: string; now: number }

export interface TripoTransitionResult {
  record: TripoTaskRecord
  changed: boolean
  accepted?: boolean
  rearmDownloadFailed?: boolean
}

const POLLING_ERROR_CODES = new Set(['tripo_task_poll_timeout', 'tripo_task_status_unknown'])
const LOCAL_DELIVERY_ERROR_CODES = new Set(['tripo_download_failed', 'tripo_submission_uncertain'])

function isoTime(ms: number): string {
  return new Date(ms).toISOString()
}

function unchanged(latest: TripoTaskRecord): TripoTransitionResult {
  return { record: latest, changed: false }
}

export function observationIssuedOf(record: TripoTaskRecord): number {
  return record.observationIssued ?? 0
}

export function observationAcceptedOf(record: TripoTaskRecord): number {
  return record.observationAccepted ?? 0
}

export function isTerminalRemoteStatus(status: TripoRemoteStatus | null | undefined): boolean {
  return status === 'success' || status === 'failed' || status === 'cancelled'
}

export function hasStoredDelivery(record: TripoTaskRecord): boolean {
  return (
    record.localStatus === 'stored' ||
    record.localStatus === 'completed_inline' ||
    record.publication?.state === 'stored'
  )
}

function hasRequiredFiles(capability: string): boolean {
  const cap = getCapabilitySpec(capability)
  return Boolean(cap?.outcome.files.some((file) => file.required))
}

function hasDeliveryOutcome(capability: string): boolean {
  const cap = getCapabilitySpec(capability)
  if (!cap) return false
  return (
    cap.outcome.kind !== 'none' && (cap.outcome.files.length > 0 || cap.outcome.data.length > 0)
  )
}

function isPollingError(error: TripoErrorData | undefined): boolean {
  return error !== undefined && POLLING_ERROR_CODES.has(error.code)
}

function isLocalDeliveryError(error: TripoErrorData | undefined): boolean {
  return error !== undefined && LOCAL_DELIVERY_ERROR_CODES.has(error.code)
}

function clearPollingTimeoutError(record: TripoTaskRecord): void {
  if (isPollingError(record.error)) delete record.error
}

export function reserveObservationTicket(latest: TripoTaskRecord): {
  record: TripoTaskRecord
  seq: number
} {
  const issued = Math.max(observationIssuedOf(latest), observationAcceptedOf(latest))
  const seq = issued + 1
  return { record: { ...latest, observationIssued: seq }, seq }
}

function mergeRemoteProgress(next: TripoTaskRecord, event: TripoRemoteObservationEvent): void {
  if (typeof event.progress === 'number' && Number.isFinite(event.progress)) {
    if (next.progress === undefined || event.progress >= next.progress) {
      next.progress = event.progress
    }
  }
  if (typeof event.creditsConsumed === 'number' && Number.isFinite(event.creditsConsumed)) {
    next.creditsConsumed = event.creditsConsumed
  }
  if (typeof event.costAmount === 'string') next.costAmount = event.costAmount
  if (typeof event.currency === 'string') next.currency = event.currency
}

function applySuccessTransition(
  next: TripoTaskRecord,
  latest: TripoTaskRecord,
  event: TripoRemoteObservationEvent,
): boolean {
  delete next.pollPausedReason
  clearPollingTimeoutError(next)
  if (next.error && !isLocalDeliveryError(next.error) && latest.localStatus !== 'expired') {
    delete next.error
  }
  if (hasStoredDelivery(latest) || latest.localStatus === 'expired') return false
  const rearm =
    event.explicitRefresh === true &&
    latest.localStatus === 'download_failed' &&
    hasDeliveryOutcome(latest.capability)
  if (rearm) {
    next.localStatus = 'pending_download'
    delete next.error
    return true
  }
  if (
    latest.localStatus === null ||
    latest.localStatus === 'pending_download' ||
    latest.localStatus === 'submission_uncertain'
  ) {
    if (hasRequiredFiles(latest.capability)) next.localStatus = 'pending_download'
  }
  return false
}

function applyNonSuccessTransition(
  next: TripoTaskRecord,
  latest: TripoTaskRecord,
  event: TripoRemoteObservationEvent,
): void {
  if (event.remoteStatus === 'failed') {
    delete next.pollPausedReason
    clearPollingTimeoutError(next)
    if (event.error && !isLocalDeliveryError(next.error) && latest.localStatus !== 'expired') {
      next.error = event.error
    }
    return
  }
  if (event.remoteStatus === 'cancelled') {
    delete next.pollPausedReason
    clearPollingTimeoutError(next)
    return
  }
  clearPollingTimeoutError(next)
}

function reduceRemoteObservation(
  latest: TripoTaskRecord,
  event: TripoRemoteObservationEvent,
): TripoTransitionResult {
  if (!Number.isInteger(event.seq) || event.seq < 0) {
    throw invalidRequest('seq', 'observation seq must be a non-negative integer')
  }
  if (event.seq <= observationAcceptedOf(latest)) {
    return { record: latest, changed: false, accepted: false }
  }
  const next: TripoTaskRecord = {
    ...latest,
    observationAccepted: event.seq,
    updatedAt: isoTime(event.now),
  }
  const latestTerminal = isTerminalRemoteStatus(latest.remoteStatus)
  const incomingTerminal = isTerminalRemoteStatus(event.remoteStatus)
  if (latestTerminal) {
    let rearmDownloadFailed = false
    if (incomingTerminal && event.remoteStatus === latest.remoteStatus) {
      mergeRemoteProgress(next, event)
      if (
        event.remoteStatus === 'success' &&
        !hasStoredDelivery(latest) &&
        latest.localStatus !== 'expired'
      ) {
        rearmDownloadFailed = applySuccessTransition(next, latest, event)
      }
    }
    return {
      record: next,
      changed: true,
      accepted: true,
      ...(rearmDownloadFailed ? { rearmDownloadFailed: true } : {}),
    }
  }
  next.remoteStatus = event.remoteStatus
  const rawStatus = event.rawStatus ?? event.remoteStatus
  if (event.remoteStatus === 'unknown' || rawStatus !== event.remoteStatus) {
    next.rawRemoteStatus = rawStatus
  } else {
    delete next.rawRemoteStatus
  }
  mergeRemoteProgress(next, event)
  let rearmDownloadFailed = false
  if (event.remoteStatus === 'success') {
    rearmDownloadFailed = applySuccessTransition(next, latest, event)
  } else {
    applyNonSuccessTransition(next, latest, event)
  }
  return {
    record: next,
    changed: true,
    accepted: true,
    ...(rearmDownloadFailed ? { rearmDownloadFailed: true } : {}),
  }
}

function reduceDeliveryPending(
  latest: TripoTaskRecord,
  event: Extract<TripoRecordEvent, { type: 'delivery-pending' }>,
): TripoTransitionResult {
  if (hasStoredDelivery(latest) || latest.localStatus === 'expired') return unchanged(latest)
  const next: TripoTaskRecord = {
    ...latest,
    localStatus: 'pending_download',
    updatedAt: isoTime(event.now),
  }
  if (event.outcomeKind !== undefined) next.outcomeKind = event.outcomeKind
  if (event.inlineData !== undefined) next.inlineData = event.inlineData
  if (latest.publication?.state !== 'publishing') next.publication = null
  delete next.error
  return { record: next, changed: true }
}

function reduceInlineData(
  latest: TripoTaskRecord,
  event: Extract<TripoRecordEvent, { type: 'inline-data' }>,
): TripoTransitionResult {
  if (hasStoredDelivery(latest) || latest.localStatus === 'expired') return unchanged(latest)
  const next: TripoTaskRecord = { ...latest, updatedAt: isoTime(event.now) }
  if (event.outcomeKind !== undefined) next.outcomeKind = event.outcomeKind
  if (event.data !== undefined) next.inlineData = event.data
  return { record: next, changed: true }
}

function reduceInlineCompleted(
  latest: TripoTaskRecord,
  event: Extract<TripoRecordEvent, { type: 'inline-completed' }>,
): TripoTransitionResult {
  if (hasStoredDelivery(latest) || latest.localStatus === 'expired') return unchanged(latest)
  const next: TripoTaskRecord = {
    ...latest,
    outcomeKind: event.outcomeKind,
    localStatus: 'completed_inline',
    publication: null,
    updatedAt: isoTime(event.now),
  }
  if (event.data !== undefined) next.inlineData = event.data
  delete next.error
  return { record: next, changed: true }
}

function reduceDownloadFailed(
  latest: TripoTaskRecord,
  event: Extract<TripoRecordEvent, { type: 'download-failed' }>,
): TripoTransitionResult {
  if (hasStoredDelivery(latest) || latest.localStatus === 'expired') return unchanged(latest)
  if (event.fromPublicationTarget !== undefined && latest.publication?.state === 'publishing') {
    if (
      event.fromPublicationTarget === null ||
      event.fromPublicationTarget !== latest.publication.targetDir
    ) {
      return unchanged(latest)
    }
  }
  const next: TripoTaskRecord = {
    ...latest,
    localStatus: 'download_failed',
    publication: null,
    error: {
      code: 'tripo_download_failed',
      message: event.message,
      retryable: true,
      details: { reason: event.reason },
    },
    updatedAt: isoTime(event.now),
  }
  return { record: next, changed: true }
}

function reduceExpired(
  latest: TripoTaskRecord,
  event: Extract<TripoRecordEvent, { type: 'expired' }>,
): TripoTransitionResult {
  if (hasStoredDelivery(latest) || latest.publication?.state === 'publishing') {
    return unchanged(latest)
  }
  const next: TripoTaskRecord = {
    ...latest,
    localStatus: 'expired',
    publication: null,
    error: {
      code: 'tripo_output_expired',
      message: event.message,
      retryable: false,
    },
    updatedAt: isoTime(event.now),
  }
  if (event.data !== undefined) next.inlineData = event.data
  if (event.outcomeKind !== undefined) next.outcomeKind = event.outcomeKind
  return { record: next, changed: true }
}

function reducePublicationPublishing(
  latest: TripoTaskRecord,
  event: Extract<TripoRecordEvent, { type: 'publication-publishing' }>,
): TripoTransitionResult {
  if (hasStoredDelivery(latest) || latest.localStatus === 'expired') return unchanged(latest)
  if (latest.publication?.state === 'publishing') return unchanged(latest)
  const publication: TripoTaskPublication = {
    state: 'publishing',
    targetDir: event.targetDir,
    expected: event.expected,
  }
  const next: TripoTaskRecord = {
    ...latest,
    publication,
    localStatus: 'pending_download',
    updatedAt: isoTime(event.now),
  }
  return { record: next, changed: true }
}

function reducePublicationRetarget(
  latest: TripoTaskRecord,
  event: Extract<TripoRecordEvent, { type: 'publication-retarget' }>,
): TripoTransitionResult {
  if (hasStoredDelivery(latest) || latest.localStatus === 'expired') return unchanged(latest)
  const publication = latest.publication
  if (!publication || publication.state !== 'publishing') return unchanged(latest)
  if (publication.targetDir !== event.fromTargetDir) return unchanged(latest)
  const next: TripoTaskRecord = {
    ...latest,
    publication: {
      state: 'publishing',
      targetDir: event.targetDir,
      expected: event.expected ?? publication.expected,
    },
    localStatus: 'pending_download',
    updatedAt: isoTime(event.now),
  }
  return { record: next, changed: true }
}

function reducePublicationStored(
  latest: TripoTaskRecord,
  event: Extract<TripoRecordEvent, { type: 'publication-stored' }>,
): TripoTransitionResult {
  if (latest.localStatus === 'stored' || latest.publication?.state === 'stored') {
    return unchanged(latest)
  }
  if (latest.localStatus === 'completed_inline' || latest.localStatus === 'expired') {
    return unchanged(latest)
  }
  const publication = latest.publication
  if (!publication || publication.state !== 'publishing') return unchanged(latest)
  if (publication.targetDir !== event.targetDir) return unchanged(latest)
  const next: TripoTaskRecord = {
    ...latest,
    publication: { ...publication, state: 'stored' },
    localStatus: 'stored',
    updatedAt: isoTime(event.now),
  }
  delete next.error
  return { record: next, changed: true }
}

export function reduceTaskRecord(
  latest: TripoTaskRecord,
  event: TripoRecordEvent,
): TripoTransitionResult {
  switch (event.type) {
    case 'remote-observation':
      return reduceRemoteObservation(latest, event)
    case 'delivery-pending':
      return reduceDeliveryPending(latest, event)
    case 'inline-data':
      return reduceInlineData(latest, event)
    case 'inline-completed':
      return reduceInlineCompleted(latest, event)
    case 'download-failed':
      return reduceDownloadFailed(latest, event)
    case 'expired':
      return reduceExpired(latest, event)
    case 'publication-publishing':
      return reducePublicationPublishing(latest, event)
    case 'publication-retarget':
      return reducePublicationRetarget(latest, event)
    case 'publication-stored':
      return reducePublicationStored(latest, event)
  }
}
