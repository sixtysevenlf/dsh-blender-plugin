// Manifest-driven result downloader and two-phase atomic publication.
import { getCapabilitySpec } from './capabilities.js'
import { extractTripoTaskResult } from './results.js'
import type { TripoTaskRecord, TripoTaskPublicationExpected, TripoTaskStore } from './store.js'
import { TripoModuleError } from './errors.js'
import type { TripoSubmitClientBundle } from './tasks.js'
import type { TripoDownloadPort } from './reconciler.js'
import {
  isRecord,
  isoTime,
  buildArtifactRelativePath,
  verifyExpectedFiles,
  downloadFailure,
  markDownloadFailed,
  markExpired,
  cleanupStagingDir,
  prepareStagingDir,
  raceWithAbort,
  fetchArtifactToStaging,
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
    let current = record
    const bundle = await this.getClient()
    const raw = await raceWithAbort(
      bundle.client.requestJson<unknown>({
        method: 'GET',
        path: `/tasks/${encodeURIComponent(remoteTaskId)}`,
        safetyClass: 'safe-read',
        signal: this.signal,
      }),
      this.signal,
    )
    current = (await this.store.read(record.localRef)) ?? current
    const extracted = extractTripoTaskResult(current.capability, raw)
    const cap = getCapabilitySpec(current.capability)
    if (!cap) {
      throw downloadFailure('Tripo capability is not present in the manifest', {
        reason: 'manifest_capability',
      })
    }
    // Persist inline data first for mixed data+files results.
    if (extracted.data !== undefined) {
      current = await this.store.write({
        ...current,
        inlineData: extracted.data,
        outcomeKind: extracted.outcomeKind,
        updatedAt: isoTime(this.nowFn()),
      })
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
      return { done: true, current }
    }
    if (extracted.artifacts.length === 0) {
      // Pure data or all-optional-no-files success: no model directory.
      const completed: TripoTaskRecord = {
        ...current,
        outcomeKind: extracted.outcomeKind,
        localStatus: 'completed_inline',
        publication: null,
        ...(extracted.data !== undefined ? { inlineData: extracted.data } : {}),
        updatedAt: isoTime(this.nowFn()),
      }
      delete completed.error
      await this.store.write(completed)
      return { done: true, current: completed }
    }
    const pending: TripoTaskRecord = {
      ...current,
      outcomeKind: extracted.outcomeKind,
      localStatus: 'pending_download',
      publication: null,
      updatedAt: isoTime(this.nowFn()),
    }
    delete pending.error
    const written = await this.store.write(pending)
    return { done: false, current: written }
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
    if (latest.publication?.state === 'stored' && latest.localStatus === 'stored') return
    cleanupStagingDir(latest)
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
    await markDownloadFailed(
      this.store,
      latest,
      'Tripo result download failed',
      reason,
      this.nowFn(),
    )
  }

  async requestDownload(localRef: string): Promise<void> {
    let record = await this.store.read(localRef)
    if (!record) return
    if (record.publication?.state === 'stored' && record.localStatus === 'stored') {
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
