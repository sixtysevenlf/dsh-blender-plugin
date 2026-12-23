import type { TripoSubmitClientBundle } from './tasks.js'
import type { TripoTaskRecord } from './store.js'
import {
  TRIPO_RECONCILER_DEFAULTS,
  groupPollableRecords,
  parseTasksListResponse,
  isActiveRemoteStatus,
  isRecord,
  hasFileOutcome,
  isoTime,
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
}
