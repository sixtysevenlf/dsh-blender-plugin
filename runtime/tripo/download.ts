// Manifest-driven result downloader and two-phase atomic publication.
// Signed URLs stay in memory only; records persist only non-sensitive paths,
// bytes and sha256. Crash recovery verifies a publishing target/staging before
// completing the transaction without re-downloading or renaming twice.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getCapabilitySpec } from './capabilities.js'
import { extractTripoTaskResult } from './results.js'
import type { TripoExtractedArtifact } from './results.js'
import type {
  TripoTaskRecord,
  TripoTaskPublication,
  TripoTaskPublicationExpected,
  TripoTaskStore,
} from './store.js'
import { TripoModuleError } from './errors.js'
import type { TripoSubmitClientBundle } from './tasks.js'
import type { TripoDownloadPort } from './reconciler.js'
import type { TripoArtifact, TripoJson } from './types.js'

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
  let cleaned = withoutControls.replace(/[\\/:*?"<>|]/g, '_').trim()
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
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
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

function storedRecord(
  record: TripoTaskRecord,
  publication: TripoTaskPublication,
  now: number,
): TripoTaskRecord {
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
    fs.rmdirSync(path.dirname(record.stagingDir))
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

function downloadAbortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) return Promise.reject(downloadAbortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(downloadAbortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

async function streamResponseToFile(
  response: Response,
  filePath: string,
  signal?: AbortSignal,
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
        if (signal?.aborted) throw downloadAbortError()
        const chunk = await raceWithAbort(reader.read(), signal)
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
      const buffer = Buffer.from(await raceWithAbort(response.arrayBuffer(), signal))
      bytes = buffer.length
      hash.update(buffer)
      fs.writeSync(fd, buffer)
    }
    if (signal?.aborted) throw downloadAbortError()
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
    if (signal?.aborted) throw downloadAbortError()
    response = await raceWithAbort(
      fetchImpl(artifact.url, {
        method: 'GET',
        ...(signal ? { signal } : {}),
      }),
      signal,
    )
  } catch {
    throw downloadFailure('Tripo artifact download failed', {
      role: artifact.role,
      reason: 'network',
    })
  }
  if (!response || typeof response.ok !== 'boolean' || !response.ok) {
    const status = response && typeof response.status === 'number' ? response.status : undefined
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
    return await streamResponseToFile(response, destination, signal)
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      throw downloadFailure('Tripo artifact download was aborted', {
        role: artifact.role,
        reason: 'aborted',
      })
    }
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

async function storeUnchangedPublication(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  publication: TripoTaskPublication,
  targetDir: string,
  nowFn: () => number,
): Promise<RecoveryOutcome> {
  const stored = storedRecord(record, publication, nowFn())
  try {
    await store.write(stored)
  } catch {
    throw storedRecordFailure(record.localRef)
  }
  return { kind: 'stored', targetDir }
}

async function recoverOccupiedTargetPublication(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  publication: TripoTaskPublication,
  stagingDir: string,
  expected: TripoTaskPublicationExpected[],
  targetDir: string,
  nowFn: () => number,
): Promise<RecoveryOutcome> {
  // Foreign/mismatched target: preserve it. Only our complete staging can be published to a new target.
  if (!verifyExpectedFiles(stagingDir, expected)) {
    await markDownloadFailed(
      store,
      record,
      'Tripo publication target is occupied and staging is no longer complete',
      'target_occupied_staging_invalid',
      nowFn(),
    )
    return { kind: 'failed' }
  }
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

async function recoverMissingTargetPublication(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  publication: TripoTaskPublication,
  stagingDir: string,
  expected: TripoTaskPublicationExpected[],
  targetDir: string,
  nowFn: () => number,
): Promise<RecoveryOutcome> {
  // targetDir is missing: retry publication from complete staging without network.
  if (!verifyExpectedFiles(stagingDir, expected)) {
    await markDownloadFailed(
      store,
      record,
      'Tripo staging is missing or corrupt and must be downloaded again',
      'staging_corrupt',
      nowFn(),
    )
    return { kind: 'failed' }
  }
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
  if (fs.existsSync(targetDir)) {
    if (verifyExpectedFiles(targetDir, expected)) {
      return storeUnchangedPublication(store, record, publication, targetDir, nowFn)
    }
    return recoverOccupiedTargetPublication(
      store,
      record,
      publication,
      stagingDir,
      expected,
      targetDir,
      nowFn,
    )
  }
  return recoverMissingTargetPublication(
    store,
    record,
    publication,
    stagingDir,
    expected,
    targetDir,
    nowFn,
  )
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

export interface TripoMaskArtifactDownloadOptions {
  workspaceDir: string
  sessionId: string
  url: string
  fetch: typeof fetch
  signal?: AbortSignal
  timeoutMs?: number
  clock?: {
    setTimeout(handler: () => void, timeoutMs: number): unknown
    clearTimeout(handle: unknown): void
  }
}

function maskDownloadError(message: string, details?: TripoJson): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_download_failed',
    message,
    retryable: true,
    ...(details !== undefined ? { details } : {}),
  })
}

function validateMaskDownloadOptions(options: TripoMaskArtifactDownloadOptions): {
  workspaceReal: string
  timeoutMs: number
} {
  if (!options || typeof options !== 'object') {
    throw new TripoModuleError({
      code: 'tripo_invalid_request',
      message: 'mask artifact download options are required',
      retryable: false,
    })
  }
  if (typeof options.workspaceDir !== 'string' || options.workspaceDir.trim().length === 0) {
    throw new TripoModuleError({
      code: 'tripo_invalid_request',
      message: 'workspaceDir is required',
      retryable: false,
      details: { field: 'workspaceDir' },
    })
  }
  let workspaceReal: string
  try {
    workspaceReal = fs.realpathSync(options.workspaceDir)
    if (!fs.statSync(workspaceReal).isDirectory()) throw new Error('not a directory')
  } catch {
    throw new TripoModuleError({
      code: 'tripo_invalid_request',
      message: 'workspaceDir does not exist',
      retryable: false,
      details: { field: 'workspaceDir' },
    })
  }
  let parsedUrl: URL
  try {
    parsedUrl = new URL(options.url)
  } catch {
    throw maskDownloadError('Tripo mask URL is invalid')
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw maskDownloadError('Tripo mask URL must use http(s)')
  }
  const timeoutMs = options.timeoutMs ?? 300_000
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TripoModuleError({
      code: 'tripo_invalid_configuration',
      message: 'mask download timeout must be a positive finite number',
      retryable: false,
    })
  }
  return { workspaceReal, timeoutMs }
}

interface MaskDownloadFlags {
  timedOut: boolean
  aborted: boolean
}

interface MaskDownloadGuard {
  promise: Promise<never>
  reject: (error: TripoModuleError) => void
  timerHandle: unknown
}

function createMaskDownloadGuard(
  clock: NonNullable<TripoMaskArtifactDownloadOptions['clock']>,
  timeoutMs: number,
  controller: AbortController,
  flags: MaskDownloadFlags,
): MaskDownloadGuard {
  let rejectGuard: ((error: TripoModuleError) => void) | undefined
  let timerHandle: unknown
  const promise = new Promise<never>((_resolve, reject) => {
    rejectGuard = reject
    timerHandle = clock.setTimeout(() => {
      if (controller.signal.aborted) return
      flags.timedOut = true
      controller.abort()
      reject(maskDownloadError('Tripo mask download timed out', { reason: 'timeout' }))
    }, timeoutMs)
  })
  promise.catch(() => {})
  return {
    promise,
    reject: (error) => rejectGuard?.(error),
    timerHandle,
  }
}

async function fetchMaskResponse(
  options: TripoMaskArtifactDownloadOptions,
  controller: AbortController,
  flags: MaskDownloadFlags,
): Promise<Response> {
  let response: Response
  try {
    response = await options.fetch(options.url, { method: 'GET', signal: controller.signal })
  } catch {
    throw maskDownloadError('Tripo mask download failed', {
      reason: flags.aborted ? 'aborted' : flags.timedOut ? 'timeout' : 'network',
    })
  }
  if (!response || typeof response.ok !== 'boolean' || !response.ok) {
    throw maskDownloadError('Tripo mask download returned an HTTP error', {
      reason: 'http',
      ...(typeof response?.status === 'number' ? { httpStatus: response.status } : {}),
    })
  }
  return response
}

async function streamMaskResponseToStaging(
  response: Response,
  stagingDir: string,
  relativePath: string,
  controller: AbortController,
): Promise<{
  digest: { bytes: number; sha256: string }
  expected: TripoTaskPublicationExpected[]
}> {
  const destination = path.join(stagingDir, relativePath)
  let digest: { bytes: number; sha256: string }
  try {
    digest = await streamResponseToFile(response, destination, controller.signal)
  } catch {
    throw maskDownloadError('Tripo mask could not be written to staging', { reason: 'write' })
  }
  const expected: TripoTaskPublicationExpected[] = [
    { role: 'mask', relativePath, bytes: digest.bytes, sha256: digest.sha256 },
  ]
  if (!verifyExpectedFiles(stagingDir, expected)) {
    throw maskDownloadError('Tripo mask staging verification failed', { reason: 'verify' })
  }
  return { digest, expected }
}

function publishMaskStaging(
  workspaceReal: string,
  stagingDir: string,
  finalBase: string,
  relativePath: string,
  digest: { bytes: number; sha256: string },
): TripoArtifact {
  let finalDir = chooseUniqueTargetDir(finalBase)
  let renamed = false
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      fs.renameSync(stagingDir, finalDir)
      renamed = true
      break
    } catch {
      if (fs.existsSync(finalDir)) {
        finalDir = chooseUniqueTargetDir(finalDir)
        continue
      }
      break
    }
  }
  if (!renamed) {
    throw maskDownloadError('Tripo mask staging could not be published', { reason: 'rename' })
  }
  if (!isContainedDirectory(workspaceReal, finalDir)) {
    throw maskDownloadError('Tripo mask target escapes workspace', { reason: 'path_escape' })
  }
  try {
    fs.rmdirSync(path.dirname(stagingDir))
  } catch {
    // Parent staging directory may still hold other tasks' directories.
  }
  return {
    role: 'mask',
    path: path.join(finalDir, relativePath),
    bytes: digest.bytes,
    sha256: digest.sha256,
  } satisfies TripoArtifact
}

async function downloadMaskTask(
  options: TripoMaskArtifactDownloadOptions,
  workspaceReal: string,
  stagingDir: string,
  finalBase: string,
  relativePath: string,
  controller: AbortController,
  flags: MaskDownloadFlags,
): Promise<TripoArtifact> {
  const response = await fetchMaskResponse(options, controller, flags)
  const { digest } = await streamMaskResponseToStaging(
    response,
    stagingDir,
    relativePath,
    controller,
  )
  return publishMaskStaging(workspaceReal, stagingDir, finalBase, relativePath, digest)
}

function cleanupMaskStaging(workspaceReal: string, stagingDir: string): void {
  try {
    if (isContainedDirectory(workspaceReal, stagingDir)) {
      fs.rmSync(stagingDir, { recursive: true, force: true })
      fs.rmdirSync(path.dirname(stagingDir))
    }
  } catch {
    // ignore cleanup
  }
}

/**
 * Downloads a session's final selected mask into caller workspace staging,
 * verifies bytes/sha256 and atomically renames one complete directory into a
 * unique final target. Session state is never persisted and signed URLs stay
 * in memory only.
 */
export async function downloadTripoMaskArtifact(
  options: TripoMaskArtifactDownloadOptions,
): Promise<TripoArtifact> {
  const { workspaceReal, timeoutMs } = validateMaskDownloadOptions(options)
  const safeId =
    String(options.sessionId)
      .replace(/[^a-zA-Z0-9_-]/g, '')
      .slice(0, 8) || 'session'
  const stagingDir = path.join(
    workspaceReal,
    '.tripo-staging',
    `mask-${safeId}-${crypto.randomBytes(6).toString('hex')}`,
  )
  const finalBase = path.join(workspaceReal, `tripo-mask-${safeId}`)
  const relativePath = 'mask.png'
  const controller = new AbortController()
  const flags: MaskDownloadFlags = { timedOut: false, aborted: false }
  const outerSignal = options.signal
  const onAbort = () => {
    flags.aborted = true
    controller.abort()
  }
  if (outerSignal?.aborted) {
    throw maskDownloadError('Tripo mask download was aborted', { reason: 'aborted' })
  }
  outerSignal?.addEventListener('abort', onAbort, { once: true })
  const clock = options.clock ?? {
    setTimeout: (handler: () => void, ms: number) => setTimeout(handler, ms),
    clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  }
  const guard = createMaskDownloadGuard(clock, timeoutMs, controller, flags)
  const abortReject = () =>
    guard.reject(maskDownloadError('Tripo mask download was aborted', { reason: 'aborted' }))
  if (outerSignal) {
    if (outerSignal.aborted) abortReject()
    else outerSignal.addEventListener('abort', abortReject, { once: true })
  }
  try {
    fs.mkdirSync(stagingDir, { recursive: true })
    if (!isContainedDirectory(workspaceReal, stagingDir)) {
      throw maskDownloadError('Tripo mask staging escapes workspace', { reason: 'path_escape' })
    }
    const fetchTask = downloadMaskTask(
      options,
      workspaceReal,
      stagingDir,
      finalBase,
      relativePath,
      controller,
      flags,
    )
    fetchTask.catch(() => {})
    return await Promise.race([fetchTask, guard.promise])
  } catch (error) {
    cleanupMaskStaging(workspaceReal, stagingDir)
    if (error instanceof TripoModuleError) throw error
    throw maskDownloadError('Tripo mask download failed', { reason: 'download' })
  } finally {
    clock.clearTimeout(guard.timerHandle)
    outerSignal?.removeEventListener('abort', onAbort)
    outerSignal?.removeEventListener('abort', abortReject)
  }
}

export function createTripoDownloader(options: TripoDownloaderOptions): TripoDownloader {
  return new TripoDownloader(options)
}
