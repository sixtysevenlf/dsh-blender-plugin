import { findTaskRecordByRef, taskRecordToView } from './tasks.js'
import type { TripoSubmitClientBundle } from './tasks.js'
import type { TripoTaskRecord, TripoTaskStore } from './store.js'
import {
  TRIPO_RECONCILER_DEFAULTS,
  isRecord,
  needsAutomaticDelivery,
  buildRemoteStateTransition,
  applyExplicitPollReset,
  commitRemoteObservation,
  extractRemoteObservationFields,
  stateSignature,
  viewIsTerminal,
  timeoutError,
  validatePositive,
  taskNotFound,
  isoTime,
  createNodeTripoClock,
  normalizeTripoRemoteStatus,
} from './reconciler-support.js'
import type {
  TripoClock,
  TripoDownloadPort,
  TripoReconcilerOptions,
  Waiter,
} from './reconciler-support.js'
import { TripoModuleError } from './errors.js'
import { reduceTaskRecord } from './record-transitions.js'
import type { TripoRemoteStatus, TripoTaskView } from './types.js'

export abstract class TripoReconcilerBase {
  protected abstract runCycle(): Promise<void>
  protected readonly store: TripoTaskStore
  protected readonly getClient: () => Promise<TripoSubmitClientBundle>
  protected readonly downloadPort: TripoDownloadPort
  protected readonly clock: TripoClock
  protected readonly random: () => number
  protected readonly activePollTimeoutMs: number
  protected readonly unknownTimeoutMs: number
  protected readonly initialDelayMs: number
  protected readonly maxDelayMs: number
  protected readonly waitTimeoutMs: number

  protected running = false
  protected disposed = false
  protected timerHandle: unknown = null
  protected timerScheduled = false
  protected cyclePromise: Promise<void> | null = null
  protected wakeAfterCycle = false
  protected step = 0
  protected readonly downloadRequested = new Set<string>()
  protected readonly downloadInFlight = new Set<string>()
  protected readonly unknownSince = new Map<string, number>()
  protected readonly inflightControllers = new Set<AbortController>()
  protected readonly waiters = new Map<string, Set<Waiter>>()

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

  protected validateTimeout(timeoutMs: number | undefined): number {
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

  protected async tryRecoverPublishingRefresh(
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

  protected async requestRemoteTask(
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

  protected async resetExplicitPollingWindow(
    latest: TripoTaskRecord,
    explicitReset: boolean,
  ): Promise<TripoTaskRecord> {
    if (!explicitReset) return latest
    const resetMs = this.clock.now()
    let applied = false
    const committed = await this.store.transact(latest.localRef, (current) => {
      if (!current) return null
      const next = applyExplicitPollReset(current, resetMs)
      if (!next) return null
      applied = true
      return next
    })
    const result = committed ?? latest
    if (applied) {
      if (result.remoteStatus === 'unknown') {
        this.unknownSince.set(result.localRef, resetMs)
      } else {
        this.unknownSince.delete(result.localRef)
      }
    }
    return result
  }

  private updateUnknownTracking(
    localRef: string,
    normalized: TripoRemoteStatus,
    now: number,
  ): void {
    if (normalized === 'unknown') {
      if (!this.unknownSince.has(localRef)) this.unknownSince.set(localRef, now)
    } else {
      this.unknownSince.delete(localRef)
    }
  }

  protected async refreshRecord(
    record: TripoTaskRecord,
    explicitReset: boolean,
  ): Promise<TripoTaskView> {
    const recovery = await this.tryRecoverPublishingRefresh(record)
    if (recovery.done) return recovery.view
    const current = recovery.record
    if (!current.remoteTaskId) return taskRecordToView(current)
    const bundle = await this.getClient()
    const reservation = await this.store.reserveObservationTicket(current.localRef)
    if (!reservation) {
      const latest = (await this.store.read(current.localRef)) ?? current
      return taskRecordToView(latest)
    }
    const remoteTaskId = reservation.record.remoteTaskId
    if (!remoteTaskId) return taskRecordToView(reservation.record)
    const raw = await this.requestRemoteTask(bundle, remoteTaskId)
    if (!isRecord(raw) || typeof raw.status !== 'string') {
      throw new TripoModuleError({
        code: 'tripo_upstream_unavailable',
        message: 'Tripo task response is malformed',
        retryable: true,
        details: { operation: 'task.get' },
      })
    }
    const rawStatus = raw.status
    const normalized = normalizeTripoRemoteStatus(rawStatus)
    const now = this.clock.now()
    const fields = extractRemoteObservationFields(raw, rawStatus, normalized, bundle.apiKey)
    const { record: committed, transition } = await commitRemoteObservation(
      this.store,
      current.localRef,
      {
        seq: reservation.seq,
        remoteStatus: normalized,
        rawStatus,
        ...fields,
        explicitRefresh: explicitReset,
        now,
      },
    )
    let latest = committed ?? (await this.store.read(current.localRef)) ?? reservation.record
    if (transition?.accepted === true) {
      this.updateUnknownTracking(latest.localRef, normalized, now)
      latest = await this.resetExplicitPollingWindow(latest, explicitReset)
      if (normalized === 'success' && needsAutomaticDelivery(latest)) {
        if (transition.rearmDownloadFailed && !this.downloadInFlight.has(latest.localRef)) {
          this.downloadRequested.delete(latest.localRef)
        }
        await this.triggerDownload(latest)
        latest = (await this.store.read(current.localRef)) ?? latest
      }
      this.notifyWaiters(latest.localRef)
      this.wake()
    }
    return taskRecordToView(latest)
  }

  protected async applyRemoteState(
    record: TripoTaskRecord,
    raw: Record<string, unknown>,
    apiKey: string | undefined,
    triggerDownload: boolean,
    explicitReset = false,
  ): Promise<TripoTaskRecord> {
    const now = this.clock.now()
    const { next, normalized, rearmDownloadFailed } = buildRemoteStateTransition(
      record,
      raw,
      apiKey,
      now,
      explicitReset,
      this.unknownSince,
    )
    const persisted = await this.persistRecord(next)
    if (triggerDownload && normalized === 'success' && needsAutomaticDelivery(persisted)) {
      if (rearmDownloadFailed && !this.downloadInFlight.has(record.localRef)) {
        this.downloadRequested.delete(record.localRef)
      }
      await this.triggerDownload(persisted)
    }
    return persisted
  }

  protected beginDownload(localRef: string, rearm: boolean): boolean {
    if (this.downloadInFlight.has(localRef)) return false
    if (this.downloadRequested.has(localRef)) {
      if (!rearm) return false
      this.downloadRequested.delete(localRef)
    }
    this.downloadRequested.add(localRef)
    this.downloadInFlight.add(localRef)
    return true
  }

  protected endDownload(localRef: string): void {
    this.downloadInFlight.delete(localRef)
  }

  protected async triggerDownload(record: TripoTaskRecord): Promise<void> {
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
      let applied = false
      await this.store.transact(record.localRef, (current) => {
        if (!current) return null
        if (current.publication?.state === 'publishing') return null
        if (current.localStatus === 'download_failed') return null
        const result = reduceTaskRecord(current, {
          type: 'download-failed',
          message: 'Tripo result download request failed',
          reason: 'download_request',
          now: this.clock.now(),
        })
        if (!result.changed) return null
        applied = true
        return result.record
      })
      if (applied) this.notifyWaiters(record.localRef)
    } finally {
      this.endDownload(record.localRef)
    }
  }

  protected async persistRecord(record: TripoTaskRecord): Promise<TripoTaskRecord> {
    const existing = await this.store.read(record.localRef)
    if (existing && stateSignature(existing) === stateSignature(record)) {
      return existing
    }
    const written = await this.store.write(record)
    this.notifyWaiters(record.localRef)
    return written
  }

  protected async pauseRecord(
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

  protected computeDelay(step: number): number {
    const raw = this.initialDelayMs * Math.pow(TRIPO_RECONCILER_DEFAULTS.backoffFactor, step)
    const base = Math.min(this.maxDelayMs, raw)
    let r = Number(this.random())
    if (!Number.isFinite(r)) r = 0.5
    r = Math.min(1, Math.max(0, r))
    const jittered = base * (1 + (r * 2 - 1) * TRIPO_RECONCILER_DEFAULTS.jitterRatio)
    return Math.round(Math.min(this.maxDelayMs, Math.max(this.initialDelayMs, jittered)))
  }

  protected clearTimer(): void {
    if (this.timerHandle !== null) {
      this.clock.clearTimeout(this.timerHandle)
      this.timerHandle = null
    }
    this.timerScheduled = false
  }

  protected scheduleNext(): void {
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

  protected notifyWaiters(localRef: string): void {
    const set = this.waiters.get(localRef)
    if (!set) return
    for (const waiter of [...set]) {
      waiter.check()
    }
  }

  protected resolveWaitersForDispose(): void {
    for (const [, set] of this.waiters) {
      for (const waiter of [...set]) {
        waiter.resolveCurrent()
      }
    }
    this.waiters.clear()
  }
}
