import { readTailFile, isoFromMs } from './fs-util.js'
import type { DiagnosticEvent } from './events.js'
import {
  matchTraceEvents,
  parseJobEvents,
  parseLogText,
  parseQueueJson,
  parseTrajectoryText,
  publicEvent,
} from './events.js'
import type { DiagnosticsEnvInput } from './sources.js'
import { discoverSources } from './sources.js'
import type { SourceListing } from './sources.js'
import {
  BOOTSTRAP_RAW_NOTE,
  COLLECT_PER_FILE_MAX_BYTES,
  REGISTRATION_FAILED_NOTE,
  TRACE_DEFAULT_LIMIT,
  TRACE_ROTATION_NOTE,
} from './policy.js'

export interface TraceFileInfo {
  path: string
  relativePath: string
  size: number
  bytesIncluded: number
  originalBytes: number
  truncated: boolean
  mtime: string | null
  error?: string
}

export interface TraceSourceInfo {
  kind: string
  path: string
  exists: boolean
  format: string
  raw?: boolean
  parsed?: boolean
  files: TraceFileInfo[]
  bytesIncluded: number
  truncated: boolean
}

export interface TraceResult {
  command: 'trace'
  id: string
  home: string
  generatedAt: string
  offline: true
  limit: number
  totalMatched: number
  shown: number
  truncated: boolean
  events: Array<Omit<DiagnosticEvent, 'dedupeKey'>>
  sources: TraceSourceInfo[]
  missingSources: string[]
  notes: string[]
}

interface ScanBucket {
  events: DiagnosticEvent[]
  info: TraceSourceInfo
  malformed: number
}

function emptySource(listing: SourceListing, raw = false): TraceSourceInfo {
  return {
    kind: listing.kind,
    path: listing.path,
    exists: listing.exists,
    format: listing.format,
    ...(raw ? { raw: true, parsed: false } : {}),
    files: [],
    bytesIncluded: 0,
    truncated: false,
  }
}

function scanLogListing(
  listing: SourceListing,
  defaultService: string,
  kind: 'log' | 'trajectory',
  notes: string[],
): ScanBucket {
  const events: DiagnosticEvent[] = []
  const info = emptySource(listing)
  let malformed = 0
  for (const file of listing.files) {
    const read = readTailFile(file.path, COLLECT_PER_FILE_MAX_BYTES)
    if (!read.ok) {
      notes.push(`读取失败 ${file.path}: ${read.error ?? 'unknown error'}`)
      info.files.push({
        path: file.path,
        relativePath: file.relativePath,
        size: file.size,
        bytesIncluded: 0,
        originalBytes: file.size,
        truncated: false,
        mtime: isoFromMs(file.mtimeMs),
        error: read.error,
      })
      continue
    }
    const parsed =
      kind === 'trajectory'
        ? parseTrajectoryText(read, file.path)
        : parseLogText(read, file.path, defaultService)
    events.push(...parsed.events)
    malformed += parsed.malformed
    info.files.push({
      path: file.path,
      relativePath: file.relativePath,
      size: file.size,
      bytesIncluded: read.bytesRead,
      originalBytes: read.originalBytes,
      truncated: read.truncated,
      mtime: isoFromMs(file.mtimeMs),
    })
    info.bytesIncluded += read.bytesRead
    info.truncated = info.truncated || read.truncated
  }
  return { events, info, malformed }
}

function scanQueueAndJobs(
  queueListing: SourceListing,
  eventsListing: SourceListing,
  notes: string[],
): ScanBucket {
  const events: DiagnosticEvent[] = []
  const info = emptySource(queueListing)
  let malformed = 0
  const queueFile = queueListing.files[0]
  if (queueFile) {
    const read = readTailFile(queueFile.path, 8 * 1024 * 1024)
    if (read.ok) {
      const parsed = parseQueueJson(read.text, queueFile.path)
      if (parsed.ok) events.push(...parsed.events)
      else {
        malformed++
        notes.push(`queue.json 解析失败: ${parsed.error ?? 'invalid json'}`)
      }
      info.files.push({
        path: queueFile.path,
        relativePath: queueFile.relativePath,
        size: queueFile.size,
        bytesIncluded: read.bytesRead,
        originalBytes: read.originalBytes,
        truncated: read.truncated,
        mtime: isoFromMs(queueFile.mtimeMs),
      })
      info.bytesIncluded += read.bytesRead
      info.truncated = info.truncated || read.truncated
    } else {
      notes.push(`读取失败 queue.json: ${read.error ?? 'unknown error'}`)
    }
  }
  for (const file of eventsListing.files) {
    const read = readTailFile(file.path, COLLECT_PER_FILE_MAX_BYTES)
    if (!read.ok) {
      notes.push(`读取失败 ${file.path}: ${read.error ?? 'unknown error'}`)
      continue
    }
    const parsed = parseJobEvents(read, file.path)
    events.push(...parsed.events)
    malformed += parsed.malformed
    info.files.push({
      path: file.path,
      relativePath: file.relativePath,
      size: file.size,
      bytesIncluded: read.bytesRead,
      originalBytes: read.originalBytes,
      truncated: read.truncated,
      mtime: isoFromMs(file.mtimeMs),
    })
    info.bytesIncluded += read.bytesRead
    info.truncated = info.truncated || read.truncated
  }
  return { events, info, malformed }
}

function scanBootstrapInfo(listing: SourceListing): TraceSourceInfo {
  const info = emptySource(listing, true)
  for (const file of listing.files) {
    info.files.push({
      path: file.path,
      relativePath: file.relativePath,
      size: file.size,
      bytesIncluded: 0,
      originalBytes: file.size,
      truncated: false,
      mtime: isoFromMs(file.mtimeMs),
    })
  }
  return info
}

export function runTrace(
  id: string,
  home: string,
  options: DiagnosticsEnvInput & { limit?: number } = {},
): TraceResult {
  const limit = options.limit ?? TRACE_DEFAULT_LIMIT
  const discovery = discoverSources(home, options)
  const notes = [...discovery.notes]
  const host = scanLogListing(discovery.listings.host, 'host', 'log', notes)
  const gateway = scanLogListing(discovery.listings.gateway, 'gateway', 'log', notes)
  const addon = scanLogListing(discovery.listings.addon, 'addon', 'log', notes)
  const trajectory = scanLogListing(
    discovery.listings.trajectory,
    'trajectory',
    'trajectory',
    notes,
  )
  const job = scanQueueAndJobs(discovery.listings.queue, discovery.listings.events, notes)
  const bootstrap = scanBootstrapInfo(discovery.listings.bootstrap)
  const all = [
    ...host.events,
    ...gateway.events,
    ...addon.events,
    ...job.events,
    ...trajectory.events,
  ]
  const matched = matchTraceEvents(all, id)
  const totalMatched = matched.length
  const shownEvents = matched.slice(0, limit).map(publicEvent)
  const truncated = totalMatched > shownEvents.length
  if (truncated) {
    notes.push(
      `结果已按 --limit=${limit} 截断（truncated）：共 ${totalMatched} 条，仅显示前 ${shownEvents.length} 条`,
    )
  }
  if (malformedCount(host, gateway, addon, job, trajectory) > 0) {
    notes.push(`部分日志行无法解析（malformed），已跳过且可能影响时间线完整性`)
  }
  notes.push(TRACE_ROTATION_NOTE)
  notes.push(BOOTSTRAP_RAW_NOTE)
  notes.push(REGISTRATION_FAILED_NOTE)
  if (totalMatched === 0) notes.push(`没有匹配到事件（no matching events）: ${id}`)
  return {
    command: 'trace',
    id,
    home,
    generatedAt: new Date().toISOString(),
    offline: true,
    limit,
    totalMatched,
    shown: shownEvents.length,
    truncated,
    events: shownEvents,
    sources: [host.info, gateway.info, addon.info, bootstrap, job.info, trajectory.info],
    missingSources: discovery.missingSources,
    notes,
  }
}

function malformedCount(...buckets: ScanBucket[]): number {
  return buckets.reduce((sum, bucket) => sum + bucket.malformed, 0)
}
