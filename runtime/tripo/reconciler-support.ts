// App-owned background reconciler. It polls only known local remote task
// IDs with a single bounded backoff timer, normalizes remote status, enforces
// poll windows and triggers an injected download port immediately on success.
import { getCapabilitySpec } from './capabilities.js'
import type { TripoSubmitClientBundle } from './tasks.js'
import { redactTripoText, TripoModuleError } from './errors.js'
import type { TripoTaskRecord, TripoTaskStore } from './store.js'
import { reduceTaskRecord } from './record-transitions.js'
import type { TripoRemoteObservationEvent, TripoTransitionResult } from './record-transitions.js'
import type { TripoErrorData, TripoJson, TripoRemoteStatus, TripoTaskView } from './types.js'

export const TRIPO_RECONCILER_DEFAULTS = {
  initialDelayMs: 1000,
  backoffFactor: 1.5,
  maxDelayMs: 5000,
  jitterRatio: 0.2,
  batchSize: 100,
  activePollTimeoutMs: 1800000,
  unknownTimeoutMs: 120000,
  waitTimeoutMs: 30000,
} as const

export interface TripoClock {
  now(): number
  setTimeout(handler: () => void, timeoutMs: number): unknown
  clearTimeout(handle: unknown): void
}

export interface TripoDownloadPort {
  requestDownload(localRef: string): Promise<void>
}

export interface TripoReconcilerOptions {
  store: TripoTaskStore
  getClient: () => Promise<TripoSubmitClientBundle>
  downloadPort?: TripoDownloadPort
  clock?: TripoClock
  random?: () => number
  activePollTimeoutMs?: number
  unknownTimeoutMs?: number
  initialDelayMs?: number
  maxDelayMs?: number
  waitTimeoutMs?: number
}

export interface Waiter {
  localRef: string
  baselineSignature: string
  cleanup: () => void
  check: () => void
  resolveCurrent: () => void
}

export function createNodeTripoClock(): TripoClock {
  return {
    now: () => Date.now(),
    setTimeout(handler, timeoutMs) {
      const handle = setTimeout(handler, timeoutMs)
      const maybeUnref = handle as unknown as { unref?: () => void }
      maybeUnref.unref?.()
      return handle
    },
    clearTimeout(handle) {
      clearTimeout(handle as NodeJS.Timeout)
    },
  }
}

export function normalizeTripoRemoteStatus(raw: unknown): TripoRemoteStatus {
  if (
    raw === 'queued' ||
    raw === 'running' ||
    raw === 'success' ||
    raw === 'failed' ||
    raw === 'cancelled'
  ) {
    return raw
  }
  if (raw === 'banned' || raw === 'expired') return 'failed'
  return 'unknown'
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function isActiveRemoteStatus(status: TripoRemoteStatus | undefined | null): boolean {
  return status === 'queued' || status === 'running' || status === 'unknown'
}

export function parseTasksListResponse(data: unknown): {
  tasks: Record<string, unknown>
  missed: string[]
} {
  if (!isRecord(data) || !isRecord(data.tasks)) {
    throw new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message: 'Tripo tasks.list response is malformed',
      retryable: true,
    })
  }
  let missed: string[]
  if (data.missed === null || data.missed === undefined) {
    missed = []
  } else if (
    Array.isArray(data.missed) &&
    data.missed.every((entry) => typeof entry === 'string')
  ) {
    missed = [...data.missed]
  } else {
    throw new TripoModuleError({
      code: 'tripo_upstream_unavailable',
      message: 'Tripo tasks.list missed is malformed',
      retryable: true,
    })
  }
  return { tasks: data.tasks, missed }
}

export function groupPollableRecords(pollable: TripoTaskRecord[]): {
  byRemoteId: Map<string, TripoTaskRecord[]>
  orderedIds: string[]
} {
  const byRemoteId = new Map<string, TripoTaskRecord[]>()
  const orderedIds: string[] = []
  for (const record of pollable) {
    const id = record.remoteTaskId as string
    const existing = byRemoteId.get(id)
    if (existing) {
      existing.push(record)
    } else {
      byRemoteId.set(id, [record])
      orderedIds.push(id)
    }
  }
  return { byRemoteId, orderedIds }
}

export function hasRequiredFiles(capability: string): boolean {
  const cap = getCapabilitySpec(capability)
  return Boolean(cap?.outcome.files.some((file) => file.required))
}

export function hasDeliveryOutcome(capability: string): boolean {
  const cap = getCapabilitySpec(capability)
  if (!cap) return false
  return (
    cap.outcome.kind !== 'none' && (cap.outcome.files.length > 0 || cap.outcome.data.length > 0)
  )
}

export function needsAutomaticDelivery(record: TripoTaskRecord): boolean {
  if (record.remoteStatus !== 'success' || !hasDeliveryOutcome(record.capability)) return false
  return (
    record.localStatus !== 'stored' &&
    record.localStatus !== 'completed_inline' &&
    record.localStatus !== 'expired'
  )
}

export function mapRemoteTaskErrorCode(upstreamCode: string | number | undefined): string {
  const numeric = typeof upstreamCode === 'number' ? upstreamCode : Number(upstreamCode)
  if (numeric === 2 || numeric === 1002) return 'tripo_auth_invalid'
  if (numeric === 1007 || numeric === 2000) return 'tripo_rate_limited'
  if (numeric === 1000 || numeric === 1001 || numeric === 1008) {
    return 'tripo_upstream_unavailable'
  }
  if (numeric === 2010) return 'tripo_insufficient_balance'
  if (numeric === 2015) return 'tripo_model_unsupported'
  if (numeric === 2006) return 'tripo_output_expired'
  if (numeric === 2001) return 'tripo_task_not_found'
  return 'tripo_invalid_request'
}

export function remoteErrorFromRaw(
  raw: Record<string, unknown>,
  rawStatus: string,
  apiKey: string | undefined,
): TripoErrorData | undefined {
  const hasError =
    raw.error_code !== undefined || typeof raw.error_message === 'string' || rawStatus === 'failed'
  if (!hasError) return undefined
  const upstreamCode =
    typeof raw.error_code === 'number' || typeof raw.error_code === 'string'
      ? raw.error_code
      : undefined
  const code =
    upstreamCode !== undefined
      ? mapRemoteTaskErrorCode(upstreamCode)
      : rawStatus === 'expired'
        ? 'tripo_output_expired'
        : 'tripo_upstream_unavailable'
  const rawMessage =
    typeof raw.error_message === 'string' && raw.error_message.trim().length > 0
      ? raw.error_message
      : `Tripo task ${rawStatus}`
  const message = redactTripoText(rawMessage, apiKey ? [apiKey] : [])
  const error: TripoErrorData = {
    code,
    message,
    retryable: false,
  }
  if (upstreamCode !== undefined) error.upstreamCode = upstreamCode
  return error
}

export type TripoRemoteObservationFields = Pick<
  TripoRemoteObservationEvent,
  'progress' | 'creditsConsumed' | 'costAmount' | 'currency' | 'error'
>

export function extractRemoteObservationFields(
  raw: Record<string, unknown>,
  rawStatus: string,
  normalized: TripoRemoteStatus,
  apiKey: string | undefined,
): TripoRemoteObservationFields {
  const fields: TripoRemoteObservationFields = {}
  if (typeof raw.progress === 'number' && Number.isFinite(raw.progress)) {
    fields.progress = raw.progress
  }
  if (typeof raw.credits_consumed === 'number' && Number.isFinite(raw.credits_consumed)) {
    fields.creditsConsumed = raw.credits_consumed
  }
  if (typeof raw.cost_amount === 'string') fields.costAmount = raw.cost_amount
  if (typeof raw.currency === 'string') fields.currency = raw.currency
  if (normalized === 'failed') {
    const error = remoteErrorFromRaw(raw, rawStatus, apiKey)
    if (error) fields.error = error
  }
  return fields
}

export async function commitRemoteObservation(
  store: TripoTaskStore,
  localRef: string,
  event: Omit<TripoRemoteObservationEvent, 'type'>,
): Promise<{ record: TripoTaskRecord | null; transition: TripoTransitionResult | null }> {
  let transition: TripoTransitionResult | null = null
  const committed = await store.transact(localRef, (latest) => {
    if (!latest) return null
    const result = reduceTaskRecord(latest, { type: 'remote-observation', ...event })
    transition = result
    return result.changed ? result.record : null
  })
  return { record: committed, transition }
}

export function buildRemoteStateTransition(
  record: TripoTaskRecord,
  raw: Record<string, unknown>,
  apiKey: string | undefined,
  now: number,
  explicitReset: boolean,
  unknownSince: Map<string, number>,
): { next: TripoTaskRecord; normalized: TripoRemoteStatus; rearmDownloadFailed: boolean } {
  const rawStatus = typeof raw.status === 'string' ? raw.status : 'unknown'
  const normalized = normalizeTripoRemoteStatus(rawStatus)
  const next: TripoTaskRecord = {
    ...record,
    remoteStatus: normalized,
    updatedAt: isoTime(now),
  }
  if (normalized === 'unknown' || rawStatus !== normalized) {
    next.rawRemoteStatus = rawStatus
  } else {
    delete next.rawRemoteStatus
  }
  applyRemoteProgressFields(next, raw)
  const rearmDownloadFailed =
    normalized === 'success' &&
    explicitReset &&
    record.localStatus === 'download_failed' &&
    hasDeliveryOutcome(record.capability)
  if (normalized === 'success') {
    delete next.error
    delete next.pollPausedReason
    unknownSince.delete(record.localRef)
    if (
      next.localStatus === null ||
      next.localStatus === 'pending_download' ||
      next.localStatus === 'submission_uncertain'
    ) {
      if (hasRequiredFiles(record.capability)) {
        next.localStatus = 'pending_download'
      }
    }
    if (rearmDownloadFailed) next.localStatus = 'pending_download'
  } else if (normalized === 'failed') {
    next.error = remoteErrorFromRaw(raw, rawStatus, apiKey)
    delete next.pollPausedReason
    unknownSince.delete(record.localRef)
  } else if (normalized === 'cancelled') {
    delete next.pollPausedReason
    unknownSince.delete(record.localRef)
    clearPollingTimeoutError(next)
  } else if (normalized === 'queued' || normalized === 'running') {
    unknownSince.delete(record.localRef)
    clearPollingTimeoutError(next)
  } else {
    clearPollingTimeoutError(next)
    if (!unknownSince.has(record.localRef)) {
      unknownSince.set(record.localRef, now)
    }
  }
  return { next, normalized, rearmDownloadFailed }
}

export function applyExplicitPollReset(
  latest: TripoTaskRecord,
  resetMs: number,
): TripoTaskRecord | null {
  if (
    latest.remoteStatus !== 'queued' &&
    latest.remoteStatus !== 'running' &&
    latest.remoteStatus !== 'unknown'
  ) {
    return null
  }
  const next: TripoTaskRecord = {
    ...latest,
    pollWindowStartedAt: resetMs,
    updatedAt: isoTime(resetMs),
  }
  delete next.pollPausedReason
  clearPollingTimeoutError(next)
  return next
}

export function clearPollingTimeoutError(record: TripoTaskRecord): void {
  if (
    record.error &&
    (record.error.code === 'tripo_task_poll_timeout' ||
      record.error.code === 'tripo_task_status_unknown')
  ) {
    delete record.error
  }
}

export function applyRemoteProgressFields(
  next: TripoTaskRecord,
  raw: Record<string, unknown>,
): void {
  if (typeof raw.progress === 'number' && Number.isFinite(raw.progress)) {
    next.progress = raw.progress
  }
  if (typeof raw.credits_consumed === 'number' && Number.isFinite(raw.credits_consumed)) {
    next.creditsConsumed = raw.credits_consumed
  }
  if (typeof raw.cost_amount === 'string') next.costAmount = raw.cost_amount
  if (typeof raw.currency === 'string') next.currency = raw.currency
}

export function stateSignature(record: TripoTaskRecord): string {
  return JSON.stringify([
    record.remoteStatus ?? null,
    record.rawRemoteStatus ?? null,
    record.localStatus ?? null,
    record.progress ?? null,
    record.creditsConsumed ?? null,
    record.costAmount ?? null,
    record.currency ?? null,
    record.pollPausedReason ?? null,
    record.error?.code ?? null,
    record.error?.message ?? null,
    record.submissionUncertain ?? false,
  ])
}

export function viewIsTerminal(view: TripoTaskView): boolean {
  if (
    view.remoteStatus === 'success' ||
    view.remoteStatus === 'failed' ||
    view.remoteStatus === 'cancelled'
  ) {
    return true
  }
  return (
    view.localStatus === 'stored' ||
    view.localStatus === 'completed_inline' ||
    view.localStatus === 'expired'
  )
}

export function timeoutError(
  code: 'tripo_task_poll_timeout' | 'tripo_task_status_unknown',
  timeoutMs: number,
  elapsedMs: number,
  message: string,
): TripoErrorData {
  const details: Record<string, TripoJson> = {
    timeoutMs,
    elapsedMs,
  }
  return {
    code,
    message,
    retryable: true,
    details,
  }
}

export function validatePositive(
  value: number | undefined,
  fallback: number,
  field: string,
): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TripoModuleError({
      code: 'tripo_invalid_configuration',
      message: `${field} must be a positive finite number`,
      retryable: false,
      details: { field },
    })
  }
  return value
}

export function taskNotFound(ref: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_task_not_found',
    message: `Tripo task record not found for ${ref}`,
    retryable: false,
    details: { ref },
  })
}

export function isoTime(ms: number): string {
  return new Date(ms).toISOString()
}
