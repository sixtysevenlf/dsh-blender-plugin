// Manifest-driven result downloader and D7 two-phase atomic publication.
// Signed URLs stay in memory only; records persist only non-sensitive paths,
// bytes and sha256. Crash recovery verifies a publishing target/staging before
// completing the transaction without re-downloading or renaming twice.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getCapabilitySpec } from './capabilities.js'
import {
  extractTripoTaskResult,
} from './results.js'
import type {
  TripoExtractedArtifact,
} from './results.js'
import type {
  TripoTaskRecord,
  TripoTaskPublication,
  TripoTaskPublicationExpected,
  TripoTaskStore,
} from './store.js'
import { TripoModuleError } from './errors.js'
import type { TripoSubmitClientBundle } from './tasks.js'
import type { TripoDownloadPort } from './reconciler.js'
import type { TripoJson } from './types.js'

export interface TripoDownloaderOptions {
  store: TripoTaskStore
  getClient: () => Promise<TripoSubmitClientBundle>
  fetch?: typeof fetch
  now?: () => number
  signal?: AbortSignal
}

export interface TripoRecoveryOptions {
  now?: () => number
}

const RESERVED_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isoTime(ms: number): string {
  return new Date(ms).toISOString()
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

/** Sanitize a manifest role/basename into a safe single filename component. */
export function sanitizeArtifactFilename(name: string): string {
  const withoutControls = Array.from(String(name ?? ''))
    .map((character) => {
      const code = character.charCodeAt(0)
      return code <= 0x1f || code === 0x7f ? '_' : character
    })
    .join('')
  let cleaned = withoutControls
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
  cleaned = cleaned.replace(/^\.+/, '').replace(/\.+$/, '').replace(/\s+$/g, '')
  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') cleaned = 'artifact'
  if (RESERVED_NAMES.test(cleaned)) cleaned = `_${cleaned}`
  if (cleaned.length > 120) cleaned = cleaned.slice(0, 120)
  return cleaned
}

/** Build the deterministic target-relative filename for a manifest artifact. */
export function buildArtifactRelativePath(artifact: TripoExtractedArtifact): string {
  const base = sanitizeArtifactFilename(artifact.basename ?? artifact.role)
  let urlExt: string
  try {
    urlExt = path.posix.extname(new URL(artifact.url).pathname).toLowerCase()
  } catch {
    urlExt = ''
  }
  const allowed = (artifact.extensions ?? []).map((extension) => extension.toLowerCase())
  let ext = ''
  if (urlExt.length > 0 && allowed.includes(urlExt)) {
    ext = urlExt
  } else if (urlExt.length === 0 && artifact.allowNoExtension === true) {
    ext = ''
  } else if (allowed.length > 0) {
    ext = allowed[0]
  }
  const relativePath = `${base}${ext}`
  if (
    relativePath.length === 0 ||
    relativePath.includes('\0') ||
    path.isAbsolute(relativePath) ||
    /[\\/]/.test(relativePath) ||
    relativePath === '.' ||
    relativePath === '..'
  ) {
    throw new Error('unsafe artifact filename')
  }
  return relativePath
}

function listFilesRelative(dir: string): string[] {
  const root = path.resolve(dir)
  const out: string[] = []
  const visit = (current: string): void => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      throw new Error('directory unreadable')
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        visit(full)
      } else if (entry.isFile()) {
        out.push(path.relative(root, full).split(path.sep).join('/'))
      } else {
        // Symlinks/other entries never count as verified artifacts.
        out.push(path.relative(root, full).split(path.sep).join('/'))
      }
    }
  }
  visit(root)
  out.sort()
  return out
}

/** Exact set/path/bytes/sha256 verification (used for staging and recovery). */
export function verifyExpectedFiles(
  dir: string,
  expected: readonly TripoTaskPublicationExpected[],
): boolean {
  if (!fs.existsSync(dir)) return false
  try {
    if (!fs.statSync(dir).isDirectory()) return false
  } catch {
    return false
  }
  let actual: string[]
  try {
    actual = listFilesRelative(dir)
  } catch {
    return false
  }
  const expectedPaths = expected.map((entry) => entry.relativePath).sort()
  if (actual.length !== expectedPaths.length) return false
  for (let index = 0; index < actual.length; index += 1) {
    if (actual[index] !== expectedPaths[index]) return false
  }
  for (const entry of expected) {
    const resolved = path.resolve(dir, entry.relativePath)
    const relative = path.relative(dir, resolved)
    if (
      relative.startsWith('..') ||
      path.isAbsolute(relative)
    ) {
      return false
    }
    try {
      const stat = fs.statSync(resolved)
      if (!stat.isFile() || stat.size !== entry.bytes) return false
      if (sha256File(resolved) !== entry.sha256) return false
    } catch {
      return false
    }
  }
  return true
}

function isContainedDirectory(rootDir: string, childDir: string, allowEqual = false): boolean {
  const root = path.resolve(rootDir)
  const child = path.resolve(childDir)
  const relative = path.relative(root, child)
  if (relative === '') return allowEqual
  return !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)
}

function chooseUniqueTargetDir(baseDir: string): string {
  if (!fs.existsSync(baseDir)) return baseDir
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${baseDir}-${suffix}`
    if (!fs.existsSync(candidate)) return candidate
  }
  throw new TripoModuleError({
    code: 'tripo_download_failed',
    message: 'Unable to allocate a unique publication target directory',
    retryable: true,
  })
}

function downloadFailure(message: string, details?: TripoJson): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_download_failed',
    message,
    retryable: true,
    ...(details !== undefined ? { details } : {}),
  })
}

function storedRecordFailure(localRef: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_download_failed',
    message: 'Tripo files were published but the stored task record could not be written',
    retryable: true,
    details: { stage: 'record-stored', localRef },
  })
}

function storedRecord(record: TripoTaskRecord, publication: TripoTaskPublication, now: number): TripoTaskRecord {
  const next: TripoTaskRecord = {
    ...record,
    publication: { ...publication, state: 'stored' },
    localStatus: 'stored',
    updatedAt: isoTime(now),
  }
  delete next.error
  return next
}

async function markDownloadFailed(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  message: string,
  reason: string,
  now: number,
): Promise<void> {
  const next: TripoTaskRecord = {
    ...record,
    localStatus: 'download_failed',
    publication: null,
    error: {
      code: 'tripo_download_failed',
      message,
      retryable: true,
      details: { reason },
    },
    updatedAt: isoTime(now),
  }
  try {
    await store.write(next)
  } catch {
    // Best effort: the primary failure is surfaced through record state when possible.
  }
}

async function markExpired(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  message: string,
  data: TripoJson | undefined,
  now: number,
): Promise<void> {
  // Never downgrade a previously published complete local delivery.
  if (record.publication?.state === 'stored' && record.localStatus === 'stored') return
  const next: TripoTaskRecord = {
    ...record,
    localStatus: 'expired',
    publication: null,
    ...(data !== undefined ? { inlineData: data } : {}),
    error: {
      code: 'tripo_output_expired',
      message,
      retryable: false,
    },
    updatedAt: isoTime(now),
  }
  try {
    await store.write(next)
  } catch {
    // Best effort on persistence failure.
  }
}

function cleanupStagingDir(record: TripoTaskRecord): void {
  if (!isContainedDirectory(record.outputDir, record.stagingDir)) return
  try {
    fs.rmSync(record.stagingDir, { recursive: true, force: true })
  } catch {
    // Retry will replace staging files.
  }
}

async function prepareStagingDir(record: TripoTaskRecord): Promise<void> {
  if (!isContainedDirectory(record.outputDir, record.stagingDir)) {
    throw downloadFailure('Tripo staging directory escapes the output directory', {
      reason: 'staging_escape',
    })
  }
  cleanupStagingDir(record)
  try {
    fs.mkdirSync(record.stagingDir, { recursive: true })
    if (!fs.statSync(record.stagingDir).isDirectory()) {
      throw new Error('not a directory')
    }
  } catch {
    throw downloadFailure('Unable to create the Tripo staging directory', {
      reason: 'staging_unwritable',
    })
  }
}

async function streamResponseToFile(
  response: Response,
  filePath: string,
): Promise<{ bytes: number; sha256: string }> {
  const tempPath = `${filePath}.partial`
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  try {
    fs.rmSync(tempPath, { force: true })
  } catch {
    // ignore
  }
  const hash = crypto.createHash('sha256')
  let bytes = 0
  let fd: number | undefined
  try {
    fd = fs.openSync(tempPath, 'wx', 0o600)
    const body = response.body as unknown as {
      getReader?: () => {
        read: () => Promise<{ done: boolean; value?: unknown }>
        cancel?: () => Promise<void>
      }
    } | null
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader()
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        if (chunk.value === undefined) continue
        const buffer = Buffer.from(
          chunk.value instanceof Uint8Array
            ? chunk.value
            : new Uint8Array(chunk.value as ArrayBuffer),
        )
        bytes += buffer.length
        hash.update(buffer)
        fs.writeSync(fd, buffer)
      }
    } else {
      const buffer = Buffer.from(await response.arrayBuffer())
      bytes = buffer.length
      hash.update(buffer)
      fs.writeSync(fd, buffer)
    }
    if (bytes <= 0) {
      throw new Error('empty artifact')
    }
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    fs.renameSync(tempPath, filePath)
    return { bytes, sha256: hash.digest('hex') }
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        // ignore cleanup close
      }
    }
    try {
      fs.rmSync(tempPath, { force: true })
    } catch {
      // ignore cleanup unlink
    }
    throw error
  }
}

async function fetchArtifactToStaging(
  artifact: TripoExtractedArtifact,
  relativePath: string,
  stagingDir: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal | undefined,
): Promise<{ bytes: number; sha256: string }> {
  let response: Response
  try {
    response = await fetchImpl(artifact.url, {
      method: 'GET',
      ...(signal ? { signal } : {}),
    })
  } catch {
    throw downloadFailure('Tripo artifact download failed', {
      role: artifact.role,
      reason: 'network',
    })
  }
  if (!response || typeof response.ok !== 'boolean' || !response.ok) {
    const status =
      response && typeof response.status === 'number' ? response.status : undefined
    throw downloadFailure('Tripo artifact download returned an HTTP error', {
      role: artifact.role,
      reason: 'http',
      ...(status !== undefined ? { httpStatus: status } : {}),
    })
  }
  const destination = path.resolve(stagingDir, relativePath)
  if (!isContainedDirectory(stagingDir, destination)) {
    throw downloadFailure('Tripo artifact path escapes staging', {
      role: artifact.role,
      reason: 'path_escape',
    })
  }
  try {
    return await streamResponseToFile(response, destination)
  } catch {
    throw downloadFailure('Tripo artifact could not be written to staging', {
      role: artifact.role,
      reason: 'write',
    })
  }
}

function publishingRecord(
  record: TripoTaskRecord,
  targetDir: string,
  expected: TripoTaskPublicationExpected[],
  now: number,
): TripoTaskRecord {
  return {
    ...record,
    publication: { state: 'publishing', targetDir, expected },
    localStatus: 'pending_download',
    updatedAt: isoTime(now),
  }
}

async function publishStaging(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  stagingDir: string,
  baseTargetDir: string,
  expected: TripoTaskPublicationExpected[],
  nowFn: () => number,
): Promise<TripoTaskRecord> {
  let targetDir = baseTargetDir
  if (fs.existsSync(targetDir)) {
    // Never overwrite an externally occupied target directory.
    targetDir = chooseUniqueTargetDir(targetDir)
  }
  let publishing = publishingRecord(record, targetDir, expected, nowFn())
  try {
    publishing = await store.write(publishing)
  } catch {
    throw downloadFailure('Unable to persist the publication transaction record', {
      reason: 'publication_record',
    })
  }
  let renamed = false
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      fs.renameSync(stagingDir, targetDir)
      renamed = true
      break
    } catch {
      if (fs.existsSync(targetDir)) {
        // External/race occupant appeared: preserve it and pick a new unique target.
        targetDir = chooseUniqueTargetDir(targetDir)
        const nextPublishing = publishingRecord(publishing, targetDir, expected, nowFn())
        try {
          publishing = await store.write(nextPublishing)
        } catch {
          throw downloadFailure('Unable to persist a replacement publication target', {
            reason: 'publication_record',
          })
        }
        continue
      }
      throw downloadFailure('Tripo staging could not be renamed into the target directory', {
        reason: 'rename',
      })
    }
  }
  if (!renamed) {
    throw downloadFailure('Tripo staging could not be renamed into the target directory', {
      reason: 'rename',
    })
  }
  const stored = storedRecord(publishing, publishing.publication!, nowFn())
  try {
    return await store.write(stored)
  } catch {
    throw storedRecordFailure(record.localRef)
  }
}

interface RecoveryOutcome {
  kind: 'stored' | 'failed' | 'redownload'
  targetDir?: string
}

async function recoverRecordPublication(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  nowFn: () => number,
): Promise<RecoveryOutcome> {
  const publication = record.publication
  if (!publication || publication.state !== 'publishing') {
    if (publication?.state === 'stored' && record.localStatus === 'stored') {
      return { kind: 'stored' }
    }
    return { kind: 'redownload' }
  }
  const expected = publication.expected
  const targetDir = publication.targetDir
  const stagingDir = record.stagingDir
  const targetExists = fs.existsSync(targetDir)
  if (targetExists) {
    if (verifyExpectedFiles(targetDir, expected)) {
      const stored = storedRecord(record, publication, nowFn())
      try {
        await store.write(stored)
      } catch {
        throw storedRecordFailure(record.localRef)
      }
      return { kind: 'stored', targetDir }
    }
    // Foreign/mismatched target: preserve it. Only our complete staging can be published to a new target.
    if (verifyExpectedFiles(stagingDir, expected)) {
      const newTarget = chooseUniqueTargetDir(targetDir)
      let publishing = publishingRecord(record, newTarget, expected, nowFn())
      try {
        publishing = await store.write(publishing)
      } catch {
        throw downloadFailure('Unable to persist the replacement publication target', {
          reason: 'publication_record',
        })
      }
      try {
        fs.renameSync(stagingDir, newTarget)
      } catch {
        throw downloadFailure('Tripo staging could not be renamed into the replacement target', {
          reason: 'rename',
        })
      }
      const stored = storedRecord(publishing, publishing.publication!, nowFn())
      try {
        await store.write(stored)
      } catch {
        throw storedRecordFailure(record.localRef)
      }
      return { kind: 'stored', targetDir: newTarget }
    }
    await markDownloadFailed(
      store,
      record,
      'Tripo publication target is occupied and staging is no longer complete',
      'target_occupied_staging_invalid',
      nowFn(),
    )
    return { kind: 'failed' }
  }
  // targetDir is missing: retry publication from complete staging without network.
  if (verifyExpectedFiles(stagingDir, expected)) {
    try {
      fs.renameSync(stagingDir, targetDir)
    } catch {
      await markDownloadFailed(
        store,
        record,
        'Tripo staging could not be renamed into the missing target directory',
        'rename',
        nowFn(),
      )
      return { kind: 'failed' }
    }
    const stored = storedRecord(record, publication, nowFn())
    try {
      await store.write(stored)
    } catch {
      throw storedRecordFailure(record.localRef)
    }
    return { kind: 'stored', targetDir }
  }
  await markDownloadFailed(
    store,
    record,
    'Tripo staging is missing or corrupt and must be downloaded again',
    'staging_corrupt',
    nowFn(),
  )
  return { kind: 'failed' }
}

/** Startup recovery for publishing records; never downloads or deletes foreign dirs. */
export async function recoverTripoPublications(
  store: TripoTaskStore,
  options: TripoRecoveryOptions = {},
): Promise<void> {
  const nowFn = options.now ?? Date.now
  let records: TripoTaskRecord[]
  try {
    records = (await store.list()).records
  } catch {
    return
  }
  for (const record of records) {
    if (record.publication?.state !== 'publishing') continue
    try {
      await recoverRecordPublication(store, record, nowFn)
    } catch (error) {
      // Stored-record write failures stay publishing for a later recovery pass.
      if (
        error instanceof TripoModuleError &&
        isRecord(error.details) &&
        error.details.stage === 'record-stored'
      ) {
        continue
      }
    }
  }
}

export class TripoDownloader implements TripoDownloadPort {
  private readonly store: TripoTaskStore
  private readonly getClient: () => Promise<TripoSubmitClientBundle>
  private readonly fetchImpl: typeof fetch
  private readonly nowFn: () => number
  private readonly signal: AbortSignal | undefined

  constructor(options: TripoDownloaderOptions) {
    this.store = options.store
    this.getClient = options.getClient
    this.fetchImpl =
      options.fetch ?? globalThis.fetch.bind(globalThis)
    this.nowFn = options.now ?? Date.now
    this.signal = options.signal
  }

  async requestDownload(localRef: string): Promise<void> {
    let record = await this.store.read(localRef)
    if (!record) return
    if (record.publication?.state === 'stored' && record.localStatus === 'stored') {
      return
    }
    let targetOverride: string | undefined
    if (record.publication?.state === 'publishing') {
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
        const latest = (await this.store.read(localRef)) ?? record
        await markDownloadFailed(
          this.store,
          latest,
          'Tripo publication recovery failed',
          'recovery_failed',
          this.nowFn(),
        )
        return
      }
      if (outcome.kind === 'stored' || outcome.kind === 'failed') {
        // A failed recovery leaves download_failed for an explicit retry, which
        // refreshes signed URLs on the next requestDownload call.
        return
      }
      record = (await this.store.read(localRef)) ?? record
      targetOverride = outcome.targetDir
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
      const bundle = await this.getClient()
      const raw = await bundle.client.requestJson<unknown>({
        method: 'GET',
        path: `/tasks/${encodeURIComponent(record.remoteTaskId)}`,
        safetyClass: 'safe-read',
        ...(this.signal ? { signal: this.signal } : {}),
      })
      current = (await this.store.read(localRef)) ?? current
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
      if (extracted.filesExpired || extracted.missingRequired.length > 0) {
        await markExpired(
          this.store,
          { ...current, outcomeKind: extracted.outcomeKind },
          'Tripo result files are expired or missing required artifacts',
          extracted.data,
          this.nowFn(),
        )
        return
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
        return
      }
      const pending: TripoTaskRecord = {
        ...current,
        outcomeKind: extracted.outcomeKind,
        localStatus: 'pending_download',
        publication: null,
        updatedAt: isoTime(this.nowFn()),
      }
      delete pending.error
      current = await this.store.write(pending)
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
      await publishStaging(
        this.store,
        current,
        current.stagingDir,
        targetDir,
        expected,
        this.nowFn,
      )
    } catch (error) {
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
  }
}

export function createTripoDownloader(options: TripoDownloaderOptions): TripoDownloader {
  return new TripoDownloader(options)
}
