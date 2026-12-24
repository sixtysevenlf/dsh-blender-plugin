// Manifest-driven result downloader and two-phase atomic publication.
// Signed URLs stay in memory only; records persist only non-sensitive paths,
// bytes and sha256. Crash recovery verifies a publishing target/staging before
// completing the transaction without re-downloading or renaming twice.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { TripoExtractedArtifact } from './results.js'
import type {
  TripoTaskRecord,
  TripoTaskPublication,
  TripoTaskPublicationExpected,
  TripoTaskStore,
} from './store.js'
import { TripoModuleError } from './errors.js'
import { reduceTaskRecord } from './record-transitions.js'
import type { TripoRecordEvent } from './record-transitions.js'
import type { TripoSubmitClientBundle } from './tasks.js'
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

export const RESERVED_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function isoTime(ms: number): string {
  return new Date(ms).toISOString()
}

export function sha256File(filePath: string): string {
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

export function listFilesRelative(dir: string): string[] {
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

export function isContainedDirectory(
  rootDir: string,
  childDir: string,
  allowEqual = false,
): boolean {
  const root = path.resolve(rootDir)
  const child = path.resolve(childDir)
  const relative = path.relative(root, child)
  if (relative === '') return allowEqual
  return !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)
}

export function chooseUniqueTargetDir(baseDir: string): string {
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

export function downloadFailure(message: string, details?: TripoJson): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_download_failed',
    message,
    retryable: true,
    ...(details !== undefined ? { details } : {}),
  })
}

export function storedRecordFailure(localRef: string): TripoModuleError {
  return new TripoModuleError({
    code: 'tripo_download_failed',
    message: 'Tripo files were published but the stored task record could not be written',
    retryable: true,
    details: { stage: 'record-stored', localRef },
  })
}

export async function commitRecordEvent(
  store: TripoTaskStore,
  localRef: string,
  event: TripoRecordEvent,
): Promise<{ record: TripoTaskRecord | null; changed: boolean }> {
  let changed = false
  const record = await store.transact(localRef, (latest) => {
    if (!latest) return null
    const result = reduceTaskRecord(latest, event)
    if (!result.changed) return null
    changed = true
    return result.record
  })
  return { record, changed }
}

export function storedRecord(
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

export async function markDownloadFailed(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  message: string,
  reason: string,
  now: number,
  options: { fromPublicationTarget?: string | null } = {},
): Promise<boolean> {
  try {
    const result = await commitRecordEvent(store, record.localRef, {
      type: 'download-failed',
      message,
      reason,
      ...(options.fromPublicationTarget !== undefined
        ? { fromPublicationTarget: options.fromPublicationTarget }
        : {}),
      now,
    })
    return result.changed
  } catch {
    // Best effort: the primary failure is surfaced through record state when possible.
    return false
  }
}

export async function markExpired(
  store: TripoTaskStore,
  record: TripoTaskRecord,
  message: string,
  data: TripoJson | undefined,
  now: number,
): Promise<void> {
  try {
    await commitRecordEvent(store, record.localRef, {
      type: 'expired',
      message,
      ...(data !== undefined ? { data } : {}),
      ...(record.outcomeKind !== undefined ? { outcomeKind: record.outcomeKind } : {}),
      now,
    })
  } catch {
    // Best effort on persistence failure.
  }
}

export function cleanupStagingDir(record: TripoTaskRecord): void {
  if (!isContainedDirectory(record.outputDir, record.stagingDir)) return
  try {
    fs.rmSync(record.stagingDir, { recursive: true, force: true })
    fs.rmdirSync(path.dirname(record.stagingDir))
  } catch {
    // Retry will replace staging files.
  }
}

export async function prepareStagingDir(record: TripoTaskRecord): Promise<void> {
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

export function downloadAbortError(): Error {
  const error = new Error('aborted')
  error.name = 'AbortError'
  return error
}

export function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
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

function declaredContentLength(response: Response): bigint | null {
  const headers = response?.headers
  if (!headers || typeof headers.get !== 'function') return null
  const encoding = headers.get('content-encoding')
  if (encoding && encoding.trim().toLowerCase() !== 'identity') return null
  const raw = headers.get('content-length')
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  return BigInt(trimmed)
}

export async function streamResponseToFile(
  response: Response,
  filePath: string,
  signal?: AbortSignal,
): Promise<{ bytes: number; sha256: string }> {
  const declaredLength = declaredContentLength(response)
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
    if (declaredLength !== null && BigInt(bytes) !== declaredLength) {
      throw downloadFailure('Tripo artifact length does not match Content-Length', {
        reason: 'content_length',
        declaredLength: declaredLength.toString(),
        actualBytes: bytes,
      })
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

export async function fetchArtifactToStaging(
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
    if (error instanceof TripoModuleError && error.code === 'tripo_download_failed') {
      throw error
    }
    throw downloadFailure('Tripo artifact could not be written to staging', {
      role: artifact.role,
      reason: 'write',
    })
  }
}
