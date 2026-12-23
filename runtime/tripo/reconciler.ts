// App-owned background reconciler. It polls only known local remote task
// IDs with a single bounded backoff timer, normalizes remote status, enforces
// poll windows and triggers an injected download port immediately on success.
import { getCapabilitySpec } from './capabilities.js'
import { isRetryableTripoCode, redactTripoText, TripoModuleError } from './errors.js'
import { findTaskRecordByRef, taskRecordToView } from './tasks.js'
import type { TripoSubmitClientBundle } from './tasks.js'
import type { TripoTaskRecord, TripoTaskStore } from './store.js'
import type {
  TripoErrorData,
  TripoJson,
  TripoLocalStatus,
  TripoRemoteStatus,
  TripoTaskView,
} from './types.js'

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

interface Waiter {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isActiveRemoteStatus(status: TripoRemoteStatus | undefined | null): boolean {
  return status === 'queued' || status === 'running' || status === 'unknown'
}

function parseTasksListResponse(data: unknown): {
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

function groupPollableRecords(pollable: TripoTaskRecord[]): {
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

function hasRequiredFiles(capability: string): boolean {
  const cap = getCapabilitySpec(capability)
  return Boolean(cap?.outcome.files.some((file) => file.required))
}

function hasFileOutcome(capability: string): boolean {
  const cap = getCapabilitySpec(capability)
  if (!cap) return false
  return cap.outcome.kind !== 'data' && cap.outcome.kind !== 'none' && cap.outcome.files.length > 0
}

function mapRemoteTaskErrorCode(upstreamCode: string | number | undefined): string {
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

function remoteErrorFromRaw(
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

function clearPollingTimeoutError(record: TripoTaskRecord): void {
  if (
    record.error &&
    (record.error.code === 'tripo_task_poll_timeout' ||
      record.error.code === 'tripo_task_status_unknown')
  ) {
    delete record.error
  }
}

function applyRemoteProgressFields(next: TripoTaskRecord, raw: Record<string, unknown>): void {
  if (typeof raw.progress === 'number' && Number.isFinite(raw.progress)) {
    next.progress = raw.progress
  }
  if (typeof raw.credits_consumed === 'number' && Number.isFinite(raw.credits_consumed)) {
    next.creditsConsumed = raw.credits_consumed
  }
  if (typeof raw.cost_amount === 'string') next.costAmount = raw.cost_amount
  if (typeof raw.currency === 'string') next.currency = raw.currency
}

function stateSignature(record: TripoTaskRecord): string {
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

function viewIsTerminal(view: TripoTaskView): boolean {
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

function timeoutError(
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

export class TripoReconciler {
  private readonly store: TripoTaskStore
  private readonly getClient: () => Promise<TripoSubmitClientBundle>
  private readonly downloadPort: TripoDownloadPort
  private readonly clock: TripoClock
  private readonly random: () => number
  private readonly activePollTimeoutMs: number
  private readonly unknownTimeoutMs: number
  private readonly initialDelayMs: number
  private readonly maxDelayMs: number
  private readonly waitTimeoutMs: number

  private running = false
  private disposed = false
  private timerHandle: unknown = null
  private timerScheduled = false
  private cyclePromise: Promise<void> | null = null
  private wakeAfterCycle = false
  private step = 0
  private readonly downloadRequested = new Set<string>()
  private readonly downloadInFlight = new Set<string>()
  private readonly unknownSince = new Map<string, number>()
  private readonly inflightControllers = new Set<AbortController>()
  private readonly waiters = new Map<string, Set<Waiter>>()

  constructor(options: TripoReconcilerOptions) {
    this.store = options.store
    this.getClient = options.getClient
    this.downloadPort = options.downloadPort ?? { requestDownload: async () => {} }
    this.clock = options.clock ?? createNodeTripoClock()
    this.random = options.random ?? Math.random
    this.activePollTimeoutMs = validatePositive(
      options.activePollTimeoutMs,
      TRIPO_RECONCILER_DEFAULTS.activePollTimeoutMs,
      'activePollTimeoutMs',
    )
    this.unknownTimeoutMs = validatePositive(
      options.unknownTimeoutMs,
      TRIPO_RECONCILER_DEFAULTS.unknownTimeoutMs,
      'unknownTimeoutMs',
    )
    this.initialDelayMs = validatePositive(
      options.initialDelayMs,
      TRIPO_RECONCILER_DEFAULTS.initialDelayMs,
      'initialDelayMs',
    )
    this.maxDelayMs = validatePositive(
      options.maxDelayMs,
      TRIPO_RECONCILER_DEFAULTS.maxDelayMs,
      'maxDelayMs',
    )
    this.waitTimeoutMs = validatePositive(
      options.waitTimeoutMs,
      TRIPO_RECONCILER_DEFAULTS.waitTimeoutMs,
      'waitTimeoutMs',
    )
  }

  async start(): Promise<void> {
    if (this.disposed || this.running) return
    this.running = true
    this.step = 0
    try {
      const scan = await this.store.list()
      const now = this.clock.now()
      for (const record of scan.records) {
        if (
          record.remoteStatus === 'unknown' &&
          !record.pollPausedReason &&
          !this.unknownSince.has(record.localRef)
        ) {
          this.unknownSince.set(record.localRef, now)
        }
      }
    } catch {
      // Seed read errors still allow the loop to retry with backoff.
    }
    if (this.running && !this.disposed) {
      this.scheduleNext()
    }
  }

  wake(): void {
    if (!this.running || this.disposed) return
    this.clearTimer()
    this.step = 0
    if (this.cyclePromise) {
      this.wakeAfterCycle = true
      return
    }
    this.scheduleNext()
  }

  async stop(): Promise<void> {
    await this.dispose()
  }

  async dispose(): Promise<void> {
    const wasDisposed = this.disposed
    this.disposed = true
    this.running = false
    this.clearTimer()
    for (const controller of this.inflightControllers) {
      controller.abort()
    }
    this.inflightControllers.clear()
    this.resolveWaitersForDispose()
    if (this.cyclePromise) {
      try {
        await this.cyclePromise
      } catch {
        // cycle errors are contained
      }
    }
    if (!wasDisposed) {
      this.step = 0
    }
  }

  private validateTimeout(timeoutMs: number | undefined): number {
    if (timeoutMs === undefined) return this.waitTimeoutMs
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new TripoModuleError({
        code: 'tripo_invalid_request',
        message: 'timeoutMs must be a positive finite number',
        retryable: false,
        details: { field: 'timeoutMs' },
      })
    }
    return timeoutMs
  }

  async getTask(ref: string, opts?: { refresh?: boolean }): Promise<TripoTaskView> {
    const record = await findTaskRecordByRef(this.store, ref)
    if (!record) throw taskNotFound(ref)
    if (!opts?.refresh) return taskRecordToView(record)
    return this.refreshRecord(record, true)
  }

  async wait(ref: string, timeoutMs?: number): Promise<TripoTaskView> {
    const timeout = this.validateTimeout(timeoutMs)
    const initialRecord = await findTaskRecordByRef(this.store, ref)
    if (!initialRecord) throw taskNotFound(ref)
    let view: TripoTaskView
    try {
      view = await this.refreshRecord(initialRecord, true)
    } catch {
      const latest = (await this.store.read(initialRecord.localRef)) ?? initialRecord
      // A failed explicit refresh still returns the latest local view rather
      // than fabricating a timeout/failure state.
      return taskRecordToView(latest)
    }
    if (!initialRecord.remoteTaskId || viewIsTerminal(view)) return view
    const latestRecord = (await this.store.read(initialRecord.localRef)) ?? initialRecord
    const baselineSignature = stateSignature(latestRecord)
    if (timeout === 0) return taskRecordToView(latestRecord)
    return new Promise<TripoTaskView>((resolve) => {
      let settled = false
      let timer: unknown = null
      const waiter: Waiter = {
        localRef: initialRecord.localRef,
        baselineSignature,
        cleanup: () => {
          settled = true
          if (timer !== null) {
            this.clock.clearTimeout(timer)
            timer = null
          }
          const set = this.waiters.get(initialRecord.localRef)
          if (set) {
            set.delete(waiter)
            if (set.size === 0) this.waiters.delete(initialRecord.localRef)
          }
        },
        resolveCurrent: () => {
          if (settled) return
          waiter.cleanup()
          void this.store
            .read(initialRecord.localRef)
            .then((record) => resolve(taskRecordToView(record ?? latestRecord)))
            .catch(() => resolve(taskRecordToView(latestRecord)))
        },
        check: () => {
          if (settled) return
          void this.store
            .read(initialRecord.localRef)
            .then((record) => {
              if (settled || !record) return
              const nextView = taskRecordToView(record)
              if (stateSignature(record) !== baselineSignature || viewIsTerminal(nextView)) {
                waiter.cleanup()
                resolve(nextView)
              }
            })
            .catch(() => {
              // Keep waiting until timeout on transient store read failure.
            })
        },
      }
      const set = this.waiters.get(initialRecord.localRef) ?? new Set<Waiter>()
      set.add(waiter)
      this.waiters.set(initialRecord.localRef, set)
      timer = this.clock.setTimeout(() => {
        if (settled) return
        waiter.cleanup()
        void this.store
          .read(initialRecord.localRef)
          .then((record) => resolve(taskRecordToView(record ?? latestRecord)))
          .catch(() => resolve(taskRecordToView(latestRecord)))
      }, timeout)
      // In case a background update landed before registration.
      waiter.check()
    })
  }

  private async tryRecoverPublishingRefresh(
    record: TripoTaskRecord,
  ): Promise<{ done: true; view: TripoTaskView } | { done: false; record: TripoTaskRecord }> {
    if (record.publication?.state !== 'publishing') return { done: false, record }
    // Local publication recovery shares the same single-flight guard as the
    // background trigger: concurrent refresh/wait/cycle must never call
    // requestDownload twice. A stale latch from a prior failed stored-record
    // write is re-armed only when no recovery is currently in flight.
    if (!this.beginDownload(record.localRef, true)) {
      return {
        done: true,
        view: taskRecordToView((await this.store.read(record.localRef)) ?? record),
      }
    }
    try {
      await this.downloadPort.requestDownload(record.localRef)
    } catch (error) {
      const latest = await this.store.read(record.localRef)
      if (latest?.publication?.state === 'stored' && latest.localStatus === 'stored') {
        return { done: true, view: taskRecordToView(latest) }
      }
      throw error
    } finally {
      this.endDownload(record.localRef)
    }
    const latest = await this.store.read(record.localRef)
    if (!latest) return { done: true, view: taskRecordToView(record) }
    if (latest.publication?.state === 'stored' || latest.localStatus === 'stored') {
      return { done: true, view: taskRecordToView(latest) }
    }
    if (latest.localStatus !== 'download_failed') {
      return { done: true, view: taskRecordToView(latest) }
    }
    return { done: false, record: latest }
  }

  private async requestRemoteTask(
    bundle: TripoSubmitClientBundle,
    remoteTaskId: string,
  ): Promise<unknown> {
    const controller = new AbortController()
    this.inflightControllers.add(controller)
    try {
      return await bundle.client.requestJson<unknown>({
        method: 'GET',
        path: `/tasks/${encodeURIComponent(remoteTaskId)}`,
        safetyClass: 'safe-read',
        signal: controller.signal,
      })
    } catch (error) {
      throw error instanceof TripoModuleError
        ? error
        : new TripoModuleError({
            code: 'tripo_upstream_unavailable',
            message: 'Tripo task refresh failed',
            retryable: true,
          })
    } finally {
      this.inflightControllers.delete(controller)
    }
  }

  private async resetExplicitPollingWindow(
    updated: TripoTaskRecord,
    explicitReset: boolean,
  ): Promise<TripoTaskRecord> {
    if (
      !explicitReset ||
      (updated.remoteStatus !== 'queued' &&
        updated.remoteStatus !== 'running' &&
        updated.remoteStatus !== 'unknown')
    ) {
      return updated
    }
    const resetMs = this.clock.now()
    const next: TripoTaskRecord = {
      ...updated,
      pollWindowStartedAt: resetMs,
      updatedAt: isoTime(resetMs),
    }
    delete next.pollPausedReason
    clearPollingTimeoutError(next)
    if (next.remoteStatus === 'unknown') {
      this.unknownSince.set(next.localRef, resetMs)
    } else {
      this.unknownSince.delete(next.localRef)
    }
    return this.persistRecord(next)
  }

  private async refreshRecord(
    record: TripoTaskRecord,
    explicitReset: boolean,
  ): Promise<TripoTaskView> {
    const recovery = await this.tryRecoverPublishingRefresh(record)
    if (recovery.done) return recovery.view
    const current = recovery.record
    if (!current.remoteTaskId) return taskRecordToView(current)
    const bundle = await this.getClient()
    const raw = await this.requestRemoteTask(bundle, current.remoteTaskId)
    if (!isRecord(raw) || typeof raw.status !== 'string') {
      throw new TripoModuleError({
        code: 'tripo_upstream_unavailable',
        message: 'Tripo task response is malformed',
        retryable: true,
        details: { operation: 'task.get' },
      })
    }
    let updated = await this.applyRemoteState(current, raw, bundle.apiKey, true, explicitReset)
    updated = await this.resetExplicitPollingWindow(updated, explicitReset)
    this.wake()
    const latest = (await this.store.read(current.localRef)) ?? updated
    return taskRecordToView(latest)
  }

  private applyRemoteStatusTransition(
    record: TripoTaskRecord,
    next: TripoTaskRecord,
    normalized: TripoRemoteStatus,
    rawStatus: string,
    raw: Record<string, unknown>,
    apiKey: string | undefined,
    now: number,
    explicitReset: boolean,
  ): boolean {
    const rearmDownloadFailed =
      normalized === 'success' &&
      explicitReset &&
      record.localStatus === 'download_failed' &&
      hasFileOutcome(record.capability)
    if (normalized === 'success') {
      delete next.error
      delete next.pollPausedReason
      this.unknownSince.delete(record.localRef)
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
      this.unknownSince.delete(record.localRef)
    } else if (normalized === 'cancelled') {
      delete next.pollPausedReason
      this.unknownSince.delete(record.localRef)
      clearPollingTimeoutError(next)
    } else if (normalized === 'queued' || normalized === 'running') {
      this.unknownSince.delete(record.localRef)
      clearPollingTimeoutError(next)
    } else {
      // unknown nonterminal
      clearPollingTimeoutError(next)
      if (!this.unknownSince.has(record.localRef)) {
        this.unknownSince.set(record.localRef, now)
      }
    }
    return rearmDownloadFailed
  }

  private async applyRemoteState(
    record: TripoTaskRecord,
    raw: Record<string, unknown>,
    apiKey: string | undefined,
    triggerDownload: boolean,
    explicitReset = false,
  ): Promise<TripoTaskRecord> {
    const now = this.clock.now()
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
    const rearmDownloadFailed = this.applyRemoteStatusTransition(
      record,
      next,
      normalized,
      rawStatus,
      raw,
      apiKey,
      now,
      explicitReset,
    )
    const persisted = await this.persistRecord(next)
    if (triggerDownload && normalized === 'success' && hasFileOutcome(record.capability)) {
      if (rearmDownloadFailed && !this.downloadInFlight.has(record.localRef)) {
        this.downloadRequested.delete(record.localRef)
      }
      await this.triggerDownload(persisted)
    }
    return persisted
  }

  private beginDownload(localRef: string, rearm: boolean): boolean {
    if (this.downloadInFlight.has(localRef)) return false
    if (this.downloadRequested.has(localRef)) {
      if (!rearm) return false
      this.downloadRequested.delete(localRef)
    }
    this.downloadRequested.add(localRef)
    this.downloadInFlight.add(localRef)
    return true
  }

  private endDownload(localRef: string): void {
    this.downloadInFlight.delete(localRef)
  }

  private async triggerDownload(record: TripoTaskRecord): Promise<void> {
    if (
      record.localStatus === 'stored' ||
      record.localStatus === 'completed_inline' ||
      record.localStatus === 'expired'
    ) {
      return
    }
    if (!this.beginDownload(record.localRef, false)) return
    try {
      await this.downloadPort.requestDownload(record.localRef)
    } catch {
      // The real downloader owns its failure state and may deliberately leave a
      // publishing record intact after rename so recovery can record stored.
      const latest = (await this.store.read(record.localRef)) ?? record
      if (latest.publication?.state === 'stored' || latest.localStatus === 'stored') {
        return
      }
      if (latest.publication?.state === 'publishing') {
        return
      }
      if (latest.localStatus === 'download_failed') return
      const next: TripoTaskRecord = {
        ...latest,
        localStatus: 'download_failed',
        publication: null,
        error: {
          code: 'tripo_download_failed',
          message: 'Tripo result download request failed',
          retryable: true,
        },
        updatedAt: isoTime(this.clock.now()),
      }
      await this.persistRecord(next)
    } finally {
      this.endDownload(record.localRef)
    }
  }

  private async persistRecord(record: TripoTaskRecord): Promise<TripoTaskRecord> {
    const existing = await this.store.read(record.localRef)
    if (existing && stateSignature(existing) === stateSignature(record)) {
      return existing
    }
    const written = await this.store.write(record)
    this.notifyWaiters(record.localRef)
    return written
  }

  private async pauseRecord(
    record: TripoTaskRecord,
    reason: 'active_timeout' | 'unknown_timeout',
    elapsedMs: number,
  ): Promise<void> {
    const timeoutMs = reason === 'active_timeout' ? this.activePollTimeoutMs : this.unknownTimeoutMs
    const next: TripoTaskRecord = {
      ...record,
      pollPausedReason: reason,
      error:
        reason === 'active_timeout'
          ? timeoutError(
              'tripo_task_poll_timeout',
              timeoutMs,
              elapsedMs,
              'Tripo active task polling window expired',
            )
          : timeoutError(
              'tripo_task_status_unknown',
              timeoutMs,
              elapsedMs,
              'Tripo task status remained unknown past the polling window',
            ),
      updatedAt: isoTime(this.clock.now()),
    }
    await this.persistRecord(next)
  }

  private computeDelay(step: number): number {
    const raw = this.initialDelayMs * Math.pow(TRIPO_RECONCILER_DEFAULTS.backoffFactor, step)
    const base = Math.min(this.maxDelayMs, raw)
    let r = Number(this.random())
    if (!Number.isFinite(r)) r = 0.5
    r = Math.min(1, Math.max(0, r))
    const jittered = base * (1 + (r * 2 - 1) * TRIPO_RECONCILER_DEFAULTS.jitterRatio)
    return Math.round(Math.min(this.maxDelayMs, Math.max(this.initialDelayMs, jittered)))
  }

  private clearTimer(): void {
    if (this.timerHandle !== null) {
      this.clock.clearTimeout(this.timerHandle)
      this.timerHandle = null
    }
    this.timerScheduled = false
  }

  private scheduleNext(): void {
    if (!this.running || this.disposed) return
    this.clearTimer()
    const delay = this.computeDelay(this.step)
    this.timerScheduled = true
    this.timerHandle = this.clock.setTimeout(() => {
      this.timerScheduled = false
      this.timerHandle = null
      if (!this.running || this.disposed) return
      void this.runCycle()
    }, delay)
  }

  private async runCycle(): Promise<void> {
    if (!this.running || this.disposed) return
    if (this.cyclePromise) return
    const cycle = this.reconcileCycle()
    this.cyclePromise = cycle
    try {
      await cycle
    } finally {
      this.cyclePromise = null
      if (this.running && !this.disposed) {
        if (this.wakeAfterCycle) {
          this.wakeAfterCycle = false
          this.step = 0
          this.clearTimer()
        }
        this.scheduleNext()
      }
    }
  }

  private async pauseCycleRecord(
    record: TripoTaskRecord,
    reason: 'active_timeout' | 'unknown_timeout',
    elapsed: number,
  ): Promise<boolean> {
    try {
      await this.pauseRecord(record, reason, elapsed)
      return false
    } catch {
      return true
    }
  }

  private async classifyCycleRecord(
    record: TripoTaskRecord,
    now: number,
  ): Promise<{ pollable: TripoTaskRecord | null; pendingSuccess: boolean; hadError: boolean }> {
    if (!record.remoteTaskId) return { pollable: null, pendingSuccess: false, hadError: false }
    if (
      !record.pollPausedReason &&
      isActiveRemoteStatus(record.remoteStatus) &&
      (record.remoteStatus === 'queued' || record.remoteStatus === 'running')
    ) {
      if (record.pollWindowStartedAt === undefined) {
        const seeded: TripoTaskRecord = {
          ...record,
          pollWindowStartedAt: now,
          updatedAt: isoTime(now),
        }
        const written = await this.persistRecord(seeded).catch(() => record)
        return { pollable: written, pendingSuccess: false, hadError: false }
      }
      const elapsed = now - record.pollWindowStartedAt
      if (elapsed >= this.activePollTimeoutMs) {
        return {
          pollable: null,
          pendingSuccess: false,
          hadError: await this.pauseCycleRecord(record, 'active_timeout', elapsed),
        }
      }
      return { pollable: record, pendingSuccess: false, hadError: false }
    }
    if (!record.pollPausedReason && isActiveRemoteStatus(record.remoteStatus)) {
      let since = this.unknownSince.get(record.localRef)
      if (since === undefined) {
        since = now
        this.unknownSince.set(record.localRef, since)
      }
      const elapsed = now - since
      if (elapsed >= this.unknownTimeoutMs) {
        return {
          pollable: null,
          pendingSuccess: false,
          hadError: await this.pauseCycleRecord(record, 'unknown_timeout', elapsed),
        }
      }
      return { pollable: record, pendingSuccess: false, hadError: false }
    }
    if (
      record.remoteStatus === 'success' &&
      hasFileOutcome(record.capability) &&
      !this.downloadRequested.has(record.localRef)
    ) {
      return { pollable: null, pendingSuccess: true, hadError: false }
    }
    return { pollable: null, pendingSuccess: false, hadError: false }
  }

  private async collectCycleCandidates(
    records: TripoTaskRecord[],
    now: number,
  ): Promise<{
    pollable: TripoTaskRecord[]
    pendingSuccess: TripoTaskRecord[]
    hadError: boolean
  }> {
    const pollable: TripoTaskRecord[] = []
    const pendingSuccess: TripoTaskRecord[] = []
    let hadError = false
    for (const record of records) {
      const item = await this.classifyCycleRecord(record, now)
      if (item.hadError) hadError = true
      if (item.pollable) pollable.push(item.pollable)
      if (item.pendingSuccess) pendingSuccess.push(record)
    }
    return { pollable, pendingSuccess, hadError }
  }

  private async pollTasksBatch(
    bundle: TripoSubmitClientBundle,
    chunk: string[],
    byRemoteId: Map<string, TripoTaskRecord[]>,
    controller: AbortController,
  ): Promise<{ hadError: boolean; hasRemainingActive: boolean; failed: boolean }> {
    try {
      const data = await bundle.client.requestJson<unknown>({
        method: 'POST',
        path: '/tasks/list',
        body: { task_ids: chunk },
        safetyClass: 'safe-read',
        signal: controller.signal,
      })
      const parsed = parseTasksListResponse(data)
      const foundIds = new Set<string>()
      let hadError = false
      let hasRemainingActive = false
      for (const [id, raw] of Object.entries(parsed.tasks)) {
        const targets = byRemoteId.get(id)
        if (!targets) continue
        foundIds.add(id)
        if (!isRecord(raw)) {
          hadError = true
          continue
        }
        for (const target of targets) {
          const updated = await this.applyRemoteState(target, raw, bundle.apiKey, true).catch(
            () => {
              hadError = true
              return target
            },
          )
          if (isActiveRemoteStatus(updated.remoteStatus) && !updated.pollPausedReason) {
            hasRemainingActive = true
          }
        }
      }
      for (const id of chunk) {
        if (foundIds.has(id)) continue
        // missed or absent: preserve local waiting/uncertain state.
        if (parsed.missed.includes(id) || !foundIds.has(id)) {
          const targets = byRemoteId.get(id) ?? []
          if (targets.some((target) => !target.pollPausedReason)) {
            hasRemainingActive = true
          }
        }
      }
      return { hadError, hasRemainingActive, failed: false }
    } catch {
      return { hadError: true, hasRemainingActive: true, failed: true }
    }
  }

  private async pollActiveRecords(
    pollable: TripoTaskRecord[],
    controller: AbortController,
  ): Promise<{ hadError: boolean; hasRemainingActive: boolean }> {
    const { byRemoteId, orderedIds } = groupPollableRecords(pollable)
    let bundle: TripoSubmitClientBundle
    try {
      bundle = await this.getClient()
    } catch {
      return { hadError: true, hasRemainingActive: true }
    }
    let hadError = false
    let hasRemainingActive = false
    for (
      let offset = 0;
      offset < orderedIds.length;
      offset += TRIPO_RECONCILER_DEFAULTS.batchSize
    ) {
      if (this.disposed || controller.signal.aborted) break
      const chunk = orderedIds.slice(offset, offset + TRIPO_RECONCILER_DEFAULTS.batchSize)
      const result = await this.pollTasksBatch(bundle, chunk, byRemoteId, controller)
      if (result.hadError) hadError = true
      if (result.hasRemainingActive) hasRemainingActive = true
      if (result.failed) break
    }
    return { hadError, hasRemainingActive }
  }

  private async reconcileCycle(): Promise<void> {
    const controller = new AbortController()
    this.inflightControllers.add(controller)
    let hadError = false
    let hasRemainingActive = false
    try {
      let records: TripoTaskRecord[] = []
      try {
        records = (await this.store.list()).records
      } catch {
        hadError = true
      }
      const now = this.clock.now()
      const candidates = await this.collectCycleCandidates(records, now)
      if (candidates.hadError) hadError = true
      // Trigger already-known success downloads without waiting for a query.
      for (const record of candidates.pendingSuccess) {
        await this.triggerDownload(record)
      }
      if (candidates.pollable.length > 0 && !this.disposed) {
        const pollResult = await this.pollActiveRecords(candidates.pollable, controller)
        if (pollResult.hadError) hadError = true
        if (pollResult.hasRemainingActive) hasRemainingActive = true
      }
      if (hadError || hasRemainingActive) {
        this.step = Math.min(this.step + 1, 64)
      } else {
        this.step = 0
      }
    } finally {
      this.inflightControllers.delete(controller)
    }
  }

  private notifyWaiters(localRef: string): void {
    const set = this.waiters.get(localRef)
    if (!set) return
    for (const waiter of [...set]) {
      waiter.check()
    }
  }

  private resolveWaitersForDispose(): void {
    for (const [, set] of this.waiters) {
      for (const waiter of [...set]) {
        waiter.resolveCurrent()
      }
    }
    this.waiters.clear()
  }
}

function validatePositive(value: number | undefined, fallback: number, field: string): number {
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

function taskNotFound(ref: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_task_not_found',
    message: `Tripo task record not found for ${ref}`,
    retryable: false,
    details: { ref },
  })
}

function isoTime(ms: number): string {
  return new Date(ms).toISOString()
}

export function createTripoReconciler(options: TripoReconcilerOptions): TripoReconciler {
  return new TripoReconciler(options)
}

// Re-exported for callers classifying normalized remote failures.
export { isRetryableTripoCode }
export type { TripoLocalStatus }
