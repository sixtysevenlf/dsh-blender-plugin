import type { TripoSubmitClientBundle } from './tasks.js'
import type { TripoTaskRecord } from './store.js'
import {
  TRIPO_RECONCILER_DEFAULTS,
  groupPollableRecords,
  parseTasksListResponse,
  isActiveRemoteStatus,
  isRecord,
  needsAutomaticDelivery,
  applyCyclePollWindowSeed,
  commitRemoteObservation,
  extractRemoteObservationFields,
  normalizeTripoRemoteStatus,
} from './reconciler-support.js'
import type { TripoReconcilerOptions } from './reconciler-support.js'
import { TripoReconcilerBase } from './reconciler-base.js'

export class TripoReconciler extends TripoReconcilerBase {
  constructor(options: TripoReconcilerOptions) {
    super(options)
  }

  protected async runCycle(): Promise<void> {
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
    seedAttempted = false,
  ): Promise<{ pollable: TripoTaskRecord | null; pendingSuccess: boolean; hadError: boolean }> {
    if (!record.remoteTaskId) return { pollable: null, pendingSuccess: false, hadError: false }
    if (
      !record.pollPausedReason &&
      isActiveRemoteStatus(record.remoteStatus) &&
      (record.remoteStatus === 'queued' || record.remoteStatus === 'running')
    ) {
      if (record.pollWindowStartedAt === undefined) {
        if (seedAttempted) return { pollable: null, pendingSuccess: false, hadError: false }
        let written: TripoTaskRecord | null
        try {
          written = await this.store.transact(record.localRef, (latest) => {
            if (!latest) return null
            return applyCyclePollWindowSeed(latest, now)
          })
        } catch {
          return { pollable: record, pendingSuccess: false, hadError: false }
        }
        if (!written) return { pollable: null, pendingSuccess: false, hadError: false }
        return this.classifyCycleRecord(written, now, true)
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
    if (needsAutomaticDelivery(record) && !this.downloadRequested.has(record.localRef)) {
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

  private async reserveBatchTickets(
    chunk: string[],
    byRemoteId: Map<string, TripoTaskRecord[]>,
  ): Promise<Map<string, number> | null> {
    const tickets = new Map<string, number>()
    for (const id of chunk) {
      for (const target of byRemoteId.get(id) ?? []) {
        let reservation: { record: TripoTaskRecord; seq: number } | null
        try {
          reservation = await this.store.reserveObservationTicket(target.localRef)
        } catch {
          return null
        }
        if (!reservation) return null
        tickets.set(target.localRef, reservation.seq)
      }
    }
    return tickets
  }

  private async commitBatchTarget(
    bundle: TripoSubmitClientBundle,
    raw: Record<string, unknown>,
    target: TripoTaskRecord,
    seq: number,
    now: number,
  ): Promise<{ hadError: boolean; updated: TripoTaskRecord | null }> {
    const rawStatus = typeof raw.status === 'string' ? raw.status : 'unknown'
    const normalized = normalizeTripoRemoteStatus(rawStatus)
    const fields = extractRemoteObservationFields(raw, rawStatus, normalized, bundle.apiKey)
    try {
      const { record, transition } = await commitRemoteObservation(this.store, target.localRef, {
        seq,
        remoteStatus: normalized,
        rawStatus,
        ...fields,
        explicitRefresh: false,
        now,
      })
      let updated = record
      if (transition?.accepted === true) {
        this.updateUnknownTracking(target.localRef, normalized, now)
        if (updated && normalized === 'success' && needsAutomaticDelivery(updated)) {
          await this.triggerDownload(updated)
          updated = (await this.store.read(target.localRef)) ?? updated
        }
      }
      return { hadError: false, updated: updated ?? target }
    } catch {
      return { hadError: true, updated: null }
    }
  }

  private async pollTasksBatch(
    bundle: TripoSubmitClientBundle,
    chunk: string[],
    byRemoteId: Map<string, TripoTaskRecord[]>,
    controller: AbortController,
  ): Promise<{ hadError: boolean; hasRemainingActive: boolean; failed: boolean }> {
    const tickets = await this.reserveBatchTickets(chunk, byRemoteId)
    if (!tickets) return { hadError: true, hasRemainingActive: true, failed: true }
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
      const now = this.clock.now()
      for (const [id, raw] of Object.entries(parsed.tasks)) {
        const targets = byRemoteId.get(id)
        if (!targets) continue
        foundIds.add(id)
        if (!isRecord(raw)) {
          hadError = true
          continue
        }
        for (const target of targets) {
          const seq = tickets.get(target.localRef)
          if (seq === undefined) continue
          const applied = await this.commitBatchTarget(bundle, raw, target, seq, now)
          if (applied.hadError) hadError = true
          const updated = applied.updated
          if (updated && isActiveRemoteStatus(updated.remoteStatus) && !updated.pollPausedReason) {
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
}
