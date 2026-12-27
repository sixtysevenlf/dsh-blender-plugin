import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { TripoModuleError } from './errors.js'
import type { TripoArtifact, TripoJson } from './types.js'
import type { TripoTaskPublicationExpected } from './store.js'
import {
  verifyExpectedFiles,
  streamResponseToFile,
  isContainedDirectory,
  chooseUniqueTargetDir,
} from './download-artifacts.js'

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
  } catch (error) {
    if (error instanceof TripoModuleError && error.code === 'tripo_download_failed') throw error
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
