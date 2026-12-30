import { readLogConfig } from './config.js'
import type { DiagnosticEvent } from './events.js'
import {
  parseJobEvents,
  parseLogText,
  parseQueueJson,
  parseTrajectoryText,
  publicEvent,
} from './events.js'
import type { DiagnosticsEnvInput } from './sources.js'
import { discoverSources } from './sources.js'
import type { DiscoveredFile, SourceKind, SourceListing } from './sources.js'
import {
  DIAGNOSTICS_OFFLINE_NOTICE,
  RAW_TAIL_BYTES,
  SUMMARY_TAIL_BYTES,
  SUMMARY_TAIL_EVENTS,
} from './policy.js'
import { boundRawTail, isoFromMs, readTailFile } from './fs-util.js'

export interface FileSummary {
  path: string
  relativePath: string
  name: string
  size: number
  originalBytes?: number
  bytesIncluded?: number
  truncated?: boolean
  format: string
  mtime: string | null
  mtimeMs: number | null
  error?: string
}

export interface SourceSummary {
  kind: SourceKind
  path: string
  exists: boolean
  format: string
  size: number
  latestFile: string | null
  latestMtime: string | null
  files: FileSummary[]
  bytesIncluded?: number
  originalBytes?: number
  truncated?: boolean
  error?: string
}

export interface BootstrapSummary extends FileSummary {
  kind: 'bootstrap'
  format: 'raw'
  unparsed: true
  label: 'raw/unparsed'
  tail: string
}

export interface SummaryResult {
  command: 'summary'
  home: string
  generatedAt: string
  offline: true
  offlineNotice: string
  logLevel: ReturnType<typeof readLogConfig>
  paths: Record<string, string>
  sources: SourceSummary[]
  bootstrap: BootstrapSummary[]
  recentProblems: Array<Omit<DiagnosticEvent, 'dedupeKey'>>
  structuredCounts: {
    eventsRead: number
    warn: number
    error: number
    malformedLines: number
  }
  queue: {
    available: boolean
    path: string
    exists: boolean
    counts: Record<string, number>
    total: number
    eventsPath: string
    eventsRead: number
    malformedLines: number
    note: string
  }
  trajectory: {
    dir: string
    exists: boolean
    files: FileSummary[]
    rows: number
    malformedLines: number
  }
  degraded: { malformedLines: number; signals: string[] }
  notes: string[]
  missingSources: string[]
}

const STATES = ['queued', 'assigned', 'running', 'completed', 'failed', 'canceled']

function baseFileSummary(file: DiscoveredFile): FileSummary {
  return {
    path: file.path,
    relativePath: file.relativePath,
    name: file.name,
    size: file.size,
    format: file.format,
    mtime: isoFromMs(file.mtimeMs),
    mtimeMs: file.mtimeMs,
  }
}

interface StructuredScan {
  listing: SourceSummary
  events: DiagnosticEvent[]
  malformed: number
}

function scanStructuredListing(
  listing: SourceListing,
  defaultService: string,
  notes: string[],
): StructuredScan {
  const files: FileSummary[] = []
  const events: DiagnosticEvent[] = []
  let malformed = 0
  let bytesIncluded = 0
  let originalBytes = 0
  let truncated = false
  for (const file of listing.files) {
    const meta = baseFileSummary(file)
    const read = readTailFile(file.path, SUMMARY_TAIL_BYTES)
    if (!read.ok) {
      notes.push(`读取失败 ${listing.kind} ${file.path}: ${read.error ?? 'unknown error'}`)
      files.push({
        ...meta,
        bytesIncluded: 0,
        originalBytes: file.size,
        truncated: false,
        error: read.error,
      })
      continue
    }
    const parsed = parseLogText(read, file.path, defaultService)
    events.push(...parsed.events)
    malformed += parsed.malformed
    bytesIncluded += read.bytesRead
    originalBytes += read.originalBytes
    truncated = truncated || read.truncated
    files.push({
      ...meta,
      size: read.originalBytes,
      originalBytes: read.originalBytes,
      bytesIncluded: read.bytesRead,
      truncated: read.truncated,
    })
  }
  return {
    listing: {
      kind: listing.kind,
      path: listing.path,
      exists: listing.exists,
      format: listing.format,
      size: listing.size,
      latestFile: listing.latestFile,
      latestMtime: isoFromMs(listing.latestMtimeMs),
      files,
      bytesIncluded,
      originalBytes,
      truncated,
      ...(listing.error ? { error: listing.error } : {}),
    },
    events,
    malformed,
  }
}

function scanBootstrap(listing: SourceListing, notes: string[]): BootstrapSummary[] {
  const out: BootstrapSummary[] = []
  for (const file of listing.files) {
    const meta = baseFileSummary(file)
    const read = readTailFile(file.path, RAW_TAIL_BYTES)
    if (!read.ok) {
      notes.push(`读取失败 bootstrap ${file.path}: ${read.error ?? 'unknown error'}`)
      out.push({
        ...meta,
        kind: 'bootstrap',
        format: 'raw',
        unparsed: true,
        label: 'raw/unparsed',
        bytesIncluded: 0,
        originalBytes: file.size,
        truncated: false,
        tail: '',
        error: read.error,
      })
      continue
    }
    const bounded = boundRawTail(read.text, RAW_TAIL_BYTES)
    out.push({
      ...meta,
      kind: 'bootstrap',
      format: 'raw',
      unparsed: true,
      label: 'raw/unparsed',
      size: read.originalBytes,
      originalBytes: read.originalBytes,
      bytesIncluded: read.bytesRead,
      truncated: read.truncated || bounded.truncated,
      tail: bounded.text,
    })
  }
  return out
}

function scanOtherListing(listing: SourceListing): SourceSummary {
  return {
    kind: listing.kind,
    path: listing.path,
    exists: listing.exists,
    format: listing.format,
    size: listing.size,
    latestFile: listing.latestFile,
    latestMtime: isoFromMs(listing.latestMtimeMs),
    files: listing.files.map(baseFileSummary),
    ...(listing.error ? { error: listing.error } : {}),
  }
}

function scanQueue(
  queueListing: SourceListing,
  eventsRead: ReturnType<typeof readTailFile>,
  eventsPath: string,
  notes: string[],
): SummaryResult['queue'] {
  const counts: Record<string, number> = {}
  for (const state of STATES) counts[state] = 0
  let available = false
  let total = 0
  const queueFile = queueListing.files[0]
  if (queueFile) {
    const full = readTailFile(queueFile.path, 8 * 1024 * 1024)
    if (full.ok) {
      const parsed = parseQueueJson(full.text, queueFile.path)
      if (parsed.ok) {
        available = true
        total = parsed.jobs.length
        for (const job of parsed.jobs) {
          const state = typeof job.state === 'string' ? job.state : 'unknown'
          counts[state] = (counts[state] ?? 0) + 1
        }
      } else {
        notes.push(`queue.json 解析失败: ${parsed.error ?? 'invalid json'}`)
      }
    } else {
      notes.push(`读取失败 queue.json: ${full.error ?? 'unknown error'}`)
    }
  }
  const parsedEvents = parseJobEvents(eventsRead, eventsPath)
  return {
    available,
    path: queueListing.files[0]?.path ?? queueListing.path,
    exists: !!queueFile,
    counts,
    total,
    eventsPath,
    eventsRead: parsedEvents.events.length,
    malformedLines: parsedEvents.malformed,
    note: '离线读取 queue.json/events.jsonl，可能滞后于未落盘状态',
  }
}

function scanTrajectory(listing: SourceListing, notes: string[]): SummaryResult['trajectory'] {
  const files: FileSummary[] = []
  let rows = 0
  let malformedLines = 0
  for (const file of listing.files) {
    const meta = baseFileSummary(file)
    const read = readTailFile(file.path, SUMMARY_TAIL_BYTES)
    if (!read.ok) {
      notes.push(`读取失败 trajectory ${file.path}: ${read.error ?? 'unknown error'}`)
      files.push({ ...meta, bytesIncluded: 0, truncated: false, error: read.error })
      continue
    }
    const parsed = parseTrajectoryText(read, file.path)
    rows += parsed.events.length
    malformedLines += parsed.malformed
    files.push({
      ...meta,
      bytesIncluded: read.bytesRead,
      originalBytes: read.originalBytes,
      truncated: read.truncated,
    })
  }
  return { dir: listing.path, exists: listing.exists, files, rows, malformedLines }
}

function recentProblems(events: DiagnosticEvent[]): Array<Omit<DiagnosticEvent, 'dedupeKey'>> {
  return events
    .filter((event) => event.level === 'warn' || event.level === 'error')
    .sort(
      (a, b) =>
        b.tsMs - a.tsMs || a.service.localeCompare(b.service) || a.event.localeCompare(b.event),
    )
    .slice(0, SUMMARY_TAIL_EVENTS)
    .map(publicEvent)
}

export function runSummary(home: string, input: DiagnosticsEnvInput = {}): SummaryResult {
  const env = input.env ?? process.env
  const discovery = discoverSources(home, input)
  const logLevel = readLogConfig(env)
  const notes = [...discovery.notes]
  for (const warning of logLevel.warnings) notes.push(`日志配置警告: ${warning}`)
  const host = scanStructuredListing(discovery.listings.host, 'host', notes)
  const gateway = scanStructuredListing(discovery.listings.gateway, 'gateway', notes)
  const addon = scanStructuredListing(discovery.listings.addon, 'addon', notes)
  const structured = [...host.events, ...gateway.events, ...addon.events]
  const bootstrap = scanBootstrap(discovery.listings.bootstrap, notes)
  const eventsFile = discovery.paths.eventsFile
  const eventsRead = readTailFile(eventsFile, SUMMARY_TAIL_BYTES)
  const queue = scanQueue(discovery.listings.queue, eventsRead, eventsFile, notes)
  const trajectory = scanTrajectory(discovery.listings.trajectory, notes)
  const malformedLines =
    host.malformed +
    gateway.malformed +
    addon.malformed +
    queue.malformedLines +
    trajectory.malformedLines
  if (host.malformed + gateway.malformed + addon.malformed > 0) {
    notes.push(`结构化日志存在 ${host.malformed + gateway.malformed + addon.malformed} 行无法解析`)
  }
  const problems = recentProblems(structured)
  const signals = problems
    .filter((event) => /degraded|failed|corrupt|trajectory_write_failed/.test(event.event))
    .map((event) => event.event)
  const sources: SourceSummary[] = [
    host.listing,
    gateway.listing,
    addon.listing,
    {
      ...scanOtherListing(discovery.listings.bootstrap),
      files: bootstrap.map(({ tail: _tail, ...rest }) => rest),
    },
    scanOtherListing(discovery.listings.queue),
    scanOtherListing(discovery.listings.events),
    scanOtherListing(discovery.listings.trajectory),
  ]
  return {
    command: 'summary',
    home,
    generatedAt: new Date().toISOString(),
    offline: true,
    offlineNotice: DIAGNOSTICS_OFFLINE_NOTICE,
    logLevel,
    paths: { ...discovery.paths },
    sources,
    bootstrap,
    recentProblems: problems,
    structuredCounts: {
      eventsRead: structured.length,
      warn: structured.filter((e) => e.level === 'warn').length,
      error: structured.filter((e) => e.level === 'error').length,
      malformedLines: host.malformed + gateway.malformed + addon.malformed,
    },
    queue,
    trajectory,
    degraded: { malformedLines, signals: [...new Set(signals)].sort() },
    notes,
    missingSources: discovery.missingSources,
  }
}
