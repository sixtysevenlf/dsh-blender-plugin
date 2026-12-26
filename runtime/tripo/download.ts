// Manifest-driven result downloader and two-phase atomic publication.
import { getCapabilitySpec } from './capabilities.js'
import { extractTripoTaskResult } from './results.js'
import type { TripoTaskRecord, TripoTaskPublicationExpected, TripoTaskStore } from './store.js'
import { TripoModuleError } from './errors.js'
import type { TripoSubmitClientBundle } from './tasks.js'
import type { TripoDownloadPort } from './reconciler.js'
import {
  commitRemoteObservation,
  extractRemoteObservationFields,
  normalizeTripoRemoteStatus,
} from './reconciler-support.js'
import { hasStoredDelivery } from './record-transitions.js'
import {
  isRecord,
  buildArtifactRelativePath,
  verifyExpectedFiles,
  downloadFailure,
  markDownloadFailed,
  markExpired,
  cleanupStagingDir,
  prepareStagingDir,
  raceWithAbort,
  fetchArtifactToStaging,
  commitRecordEvent,
} from './download-artifacts.js'
import type { TripoDownloaderOptions } from './download-artifacts.js'
import { publishStaging, recoverRecordPublication } from './download-publish.js'
import type { RecoveryOutcome } from './download-publish.js'

export type { TripoDownloaderOptions, TripoRecoveryOptions } from './download-artifacts.js'
export {
  buildArtifactRelativePath,
  sanitizeArtifactFilename,
  verifyExpectedFiles,
} from './download-artifacts.js'
export { recoverTripoPublications } from './download-publish.js'
export type { TripoMaskArtifactDownloadOptions } from './download-mask.js'
export { downloadTripoMaskArtifact } from './download-mask.js'

export class TripoDownloader implements TripoDownloadPort {
  private readonly store: TripoTaskStore
  private readonly getClient: () => Promise<TripoSubmitClientBundle>
  private readonly fetchImpl: typeof fetch
  private readonly nowFn: () => number
  private readonly abortController = new AbortController()
  private readonly signal: AbortSignal

  constructor(options: TripoDownloaderOptions) {
    this.store = options.store
    this.getClient = options.getClient
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis)
    this.nowFn = options.now ?? Date.now
    this.signal = this.abortController.signal
    if (options.signal) {
      if (options.signal.aborted) this.abortController.abort()
      else {
        options.signal.addEventListener('abort', () => this.abortController.abort(), { once: true })
      }
    }
  }

  /** Abort in-flight task refresh/download fetches; safe to call repeatedly. */
  abort(): void {
    try {
      this.abortController.abort()
    } catch {
      // ignore already-aborted
    }
  }

  private async recoverPublishingBeforeDownload(
    record: TripoTaskRecord,
  ): Promise<{ done: boolean; record: TripoTaskRecord; targetOverride: string | undefined }> {
    let outcome: RecoveryOutcome
    try {
      outcome = await recoverRecordPublication(this.store, record, this.nowFn)
    } catch (error) {
      if (
        error instanceof TripoModuleError &&
        isRecord(error.details) &&
        error.details.stage === 'record-stored'
      ) {
        throw error
      }
      const latest = (await this.store.read(record.localRef)) ?? record
      await markDownloadFailed(
        this.store,
        latest,
        'Tripo publication recovery failed',
        'recovery_failed',
        this.nowFn(),
        { fromPublicationTarget: record.publication?.targetDir ?? null },
      )
      return { done: true, record: latest, targetOverride: undefined }
    }
    if (outcome.kind === 'stored' || outcome.kind === 'failed') {
      // A failed recovery leaves download_failed for an explicit retry, which
      // refreshes signed URLs on the next requestDownload call.
      return { done: true, record, targetOverride: outcome.targetDir }
    }
    const latest = (await this.store.read(record.localRef)) ?? record
    return { done: false, record: latest, targetOverride: outcome.targetDir }
  }

  private async loadTaskResultForDownload(
    record: TripoTaskRecord,
    remoteTaskId: string,
  ): Promise<{ current: TripoTaskRecord; extracted: ReturnType<typeof extractTripoTaskResult> }> {
    const bundle = await this.getClient()
    const reservation = await this.store.reserveObservationTicket(record.localRef)
    if (!reservation) {
      throw downloadFailure('Tripo task record is missing before download', {
        reason: 'record_missing',
      })
    }
    const targetRemoteId = reservation.record.remoteTaskId ?? remoteTaskId
    const raw = await raceWithAbort(
      bundle.client.requestJson<unknown>({
        method: 'GET',
        path: `/tasks/${encodeURIComponent(targetRemoteId)}`,
        safetyClass: 'safe-read',
        signal: this.signal,
      }),
      this.signal,
    )
    let current = reservation.record
    const now = this.nowFn()
    if (isRecord(raw) && typeof raw.status === 'string') {
      const rawStatus = raw.status
      const normalized = normalizeTripoRemoteStatus(rawStatus)
      const fields = extractRemoteObservationFields(raw, rawStatus, normalized, bundle.apiKey)
      const committed = await commitRemoteObservation(this.store, record.localRef, {
        seq: reservation.seq,
        remoteStatus: normalized,
        rawStatus,
        ...fields,
        explicitRefresh: false,
        now,
      })
      if (committed.record) current = committed.record
    } else {
      current = (await this.store.read(record.localRef)) ?? current
    }
    const extracted = extractTripoTaskResult(current.capability, raw)
    const cap = getCapabilitySpec(current.capability)
    if (!cap) {
      throw downloadFailure('Tripo capability is not present in the manifest', {
        reason: 'manifest_capability',
      })
    }
    // Persist inline data first for mixed data+files results.
    if (extracted.data !== undefined) {
      const result = await commitRecordEvent(this.store, record.localRef, {
        type: 'inline-data',
        outcomeKind: extracted.outcomeKind,
        data: extracted.data,
        now: this.nowFn(),
      })
      if (result.record) current = result.record
    }
    return { current, extracted }
  }

  private async settleNonFileDownload(
    current: TripoTaskRecord,
    extracted: ReturnType<typeof extractTripoTaskResult>,
  ): Promise<{ done: boolean; current: TripoTaskRecord }> {
    if (extracted.filesExpired || extracted.missingRequired.length > 0) {
      await markExpired(
        this.store,
        { ...current, outcomeKind: extracted.outcomeKind },
        'Tripo result files are expired or missing required artifacts',
        extracted.data,
        this.nowFn(),
      )
      const latest = (await this.store.read(current.localRef)) ?? current
      return { done: true, current: latest }
    }
    if (extracted.artifacts.length === 0) {
      // Pure data or all-optional-no-files success: no model directory.
      const result = await commitRecordEvent(this.store, current.localRef, {
        type: 'inline-completed',
        outcomeKind: extracted.outcomeKind,
        ...(extracted.data !== undefined ? { data: extracted.data } : {}),
        now: this.nowFn(),
      })
      const latest = result.record ?? (await this.store.read(current.localRef)) ?? current
      return { done: true, current: latest }
    }
    const result = await commitRecordEvent(this.store, current.localRef, {
      type: 'delivery-pending',
      outcomeKind: extracted.outcomeKind,
      now: this.nowFn(),
    })
    const latest = result.record ?? (await this.store.read(current.localRef)) ?? current
    if (!result.changed || hasStoredDelivery(latest) || latest.localStatus === 'expired') {
      return { done: true, current: latest }
    }
    return { done: false, current: latest }
  }

  private async downloadAndPublishArtifacts(
    current: TripoTaskRecord,
    extracted: ReturnType<typeof extractTripoTaskResult>,
    targetOverride: string | undefined,
  ): Promise<void> {
    await prepareStagingDir(current)
    const expected: TripoTaskPublicationExpected[] = []
    const usedPaths = new Set<string>()
    for (const artifact of extracted.artifacts) {
      let relativePath = buildArtifactRelativePath(artifact)
      if (usedPaths.has(relativePath)) {
        let suffix = 2
        const dot = relativePath.lastIndexOf('.')
        const stem = dot > 0 ? relativePath.slice(0, dot) : relativePath
        const extension = dot > 0 ? relativePath.slice(dot) : ''
        while (usedPaths.has(`${stem}-${suffix}${extension}`)) suffix += 1
        relativePath = `${stem}-${suffix}${extension}`
      }
      usedPaths.add(relativePath)
      const digest = await fetchArtifactToStaging(
        artifact,
        relativePath,
        current.stagingDir,
        this.fetchImpl,
        this.signal,
      )
      expected.push({
        role: artifact.role,
        relativePath,
        bytes: digest.bytes,
        sha256: digest.sha256,
      })
    }
    if (!verifyExpectedFiles(current.stagingDir, expected)) {
      throw downloadFailure('Tripo staging files failed expected verification', {
        reason: 'staging_verify',
      })
    }
    const targetDir = targetOverride ?? current.finalDir
    await publishStaging(this.store, current, current.stagingDir, targetDir, expected, this.nowFn)
  }

  private async handleDownloadFailure(
    localRef: string,
    current: TripoTaskRecord,
    error: unknown,
  ): Promise<void> {
    if (
      error instanceof TripoModuleError &&
      isRecord(error.details) &&
      error.details.stage === 'record-stored'
    ) {
      throw error
    }
    const latest = (await this.store.read(localRef)) ?? current
    // A concurrent successful recovery wins over a stale failure.
    if (hasStoredDelivery(latest)) return
    const reason =
      error instanceof TripoModuleError &&
      isRecord(error.details) &&
      typeof error.details.reason === 'string'
        ? error.details.reason
        : error instanceof TripoModuleError &&
            isRecord(error.details) &&
            typeof error.details.stage === 'string'
          ? error.details.stage
          : 'download'
    const publicationTarget =
      error instanceof TripoModuleError &&
      isRecord(error.details) &&
      typeof error.details.publicationTarget === 'string'
        ? error.details.publicationTarget
        : null
    await markDownloadFailed(
      this.store,
      latest,
      'Tripo result download failed',
      reason,
      this.nowFn(),
      { fromPublicationTarget: publicationTarget },
    )
    const after = (await this.store.read(localRef)) ?? latest
    if (
      !hasStoredDelivery(after) &&
      after.localStatus !== 'expired' &&
      after.publication?.state !== 'publishing'
    ) {
      cleanupStagingDir(after)
    }
  }

  async requestDownload(localRef: string): Promise<void> {
    let record = await this.store.read(localRef)
    if (!record) return
    if (hasStoredDelivery(record)) {
      return
    }
    let targetOverride: string | undefined
    if (record.publication?.state === 'publishing') {
      const recovered = await this.recoverPublishingBeforeDownload(record)
      if (recovered.done) return
      record = recovered.record
      targetOverride = recovered.targetOverride
    }
    if (!record.remoteTaskId) {
      await markDownloadFailed(
        this.store,
        record,
        'Tripo task has no remote task ID for result download',
        'missing_remote_task_id',
        this.nowFn(),
        { fromPublicationTarget: null },
      )
      return
    }
    let current = record
    try {
      const loaded = await this.loadTaskResultForDownload(record, record.remoteTaskId)
      current = loaded.current
      const settled = await this.settleNonFileDownload(current, loaded.extracted)
      current = settled.current
      if (settled.done) return
      await this.downloadAndPublishArtifacts(current, loaded.extracted, targetOverride)
    } catch (error) {
      await this.handleDownloadFailure(localRef, current, error)
    }
  }
}

export function createTripoDownloader(options: TripoDownloaderOptions): TripoDownloader {
  return new TripoDownloader(options)
}
