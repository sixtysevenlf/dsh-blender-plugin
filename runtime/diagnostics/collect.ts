import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { redactText } from '#shared/observability/redact.js'
import { DIAGNOSTICS_STRUCTURED_POLICY, sanitizeDiagnosticsValue } from './sanitize.js'
import {
  boundRawTail,
  clipUtf8Tail,
  isoFromMs,
  joinBoundedLines,
  readTailFile,
  safeSegment,
  sanitizeJsonLineWithMeta,
  tailLines,
} from './fs-util.js'
import { resolvePluginVersion } from './package-info.js'
import {
  COLLECT_PER_FILE_MAX_BYTES,
  COLLECT_TOTAL_MAX_BYTES,
  DIAGNOSTICS_OFFLINE_NOTICE,
  DIAGNOSTICS_POLICY,
  MANIFEST_SCHEMA_VERSION,
  RAW_TAIL_BYTES,
} from './policy.js'
import type { DiagnosticsPolicy } from './policy.js'
import type { DiagnosticsEnvInput, DiscoveredFile, Discovery } from './sources.js'
import { discoverSources } from './sources.js'
import { runSummary } from './summary.js'
import type { SummaryResult } from './summary.js'

export type CollectFormat = 'jsonl' | 'raw' | 'json'

export interface CollectSourceEntry {
  source: string
  path: string
  relativePath?: string
  format: CollectFormat
  outputFile: string
  bytes: number
  bytesIncluded: number
  originalBytes: number
  truncated: boolean
  truncatedReason?: string
  truncatedFields?: string[]
  redactedFields?: string[]
  included: boolean
  skipped: boolean
  skippedReason?: string
  mtime: string | null
  time: string | null
  collectedAt: string
}

export interface CollectManifest {
  schemaVersion: number
  generatedAt: string
  command: 'collect'
  exitStatus: 0
  offline: true
  platform: string
  node: string
  pluginVersion: string
  home: string
  out: string
  policy: DiagnosticsPolicy
  structuredPolicy: typeof DIAGNOSTICS_STRUCTURED_POLICY
  totals: { files: number; included: number; skipped: number; bytes: number }
  recentProblems: SummaryResult['recentProblems']
  sources: CollectSourceEntry[]
  notes: string[]
  missingSources: string[]
  offlineNotice: string
}

export interface CollectResult {
  command: 'collect'
  home: string
  out: string
  manifestPath: string
  generatedAt: string
  sourcesIncluded: number
  sourcesSkipped: number
  totalBytes: number
  exitStatus: 0
  offline: true
  notes: string[]
}

interface PlannedSource {
  source: string
  path: string
  relativePath?: string
  format: CollectFormat
  outputFile: string
  content: string
  bytes: number
  originalBytes: number
  truncated: boolean
  truncatedReason?: string
  truncatedFields?: string[]
  redactedFields?: string[]
  mtime: string | null
  error?: string
}

export class CollectIoError extends Error {
  readonly code = 'collect_io_error'
}

function outputPathFor(source: string, file: DiscoveredFile): string {
  if (source === 'addon') {
    const parts = file.relativePath.split('/').filter(Boolean).map(safeSegment)
    return ['addon', ...parts].join('/')
  }
  if (source === 'bootstrap') return `bootstrap/${safeSegment(file.name)}`
  if (source === 'queue') return `queue/${safeSegment(file.name)}`
  if (source === 'events') return `queue/${safeSegment(file.name)}`
  if (source === 'trajectory') return `trajectory/${safeSegment(file.name)}`
  return `${safeSegment(source)}/${safeSegment(file.name)}`
}

interface SanitizedTextPayload {
  content: string
  extraTruncated: boolean
  structuredTruncated: boolean
  truncatedFields: string[]
  truncatedReasons: string[]
  redactedFields: string[]
}

function emptyPayload(content: string, extraTruncated: boolean): SanitizedTextPayload {
  return {
    content,
    extraTruncated,
    structuredTruncated: false,
    truncatedFields: [],
    truncatedReasons: [],
    redactedFields: [],
  }
}

function jsonPayload(readText: string, maxBytes: number): SanitizedTextPayload {
  try {
    const parsed = JSON.parse(readText) as unknown
    const sanitized = sanitizeDiagnosticsValue(parsed)
    const serialized = JSON.stringify(sanitized.value) + '\n'
    const oversized = Buffer.byteLength(serialized, 'utf8') > maxBytes
    return {
      content: oversized ? clipUtf8Tail(redactText(serialized), maxBytes) : serialized,
      extraTruncated: oversized,
      structuredTruncated: sanitized.truncated,
      truncatedFields: sanitized.truncatedFields,
      truncatedReasons: sanitized.truncatedReasons,
      redactedFields: sanitized.redactedFields,
    }
  } catch {
    const redacted = redactText(readText)
    return emptyPayload(
      clipUtf8Tail(redacted, maxBytes),
      Buffer.byteLength(redacted, 'utf8') > maxBytes,
    )
  }
}

function jsonlPayload(readText: string, maxBytes: number): SanitizedTextPayload {
  const metas = tailLines({
    ok: true,
    text: readText,
    originalBytes: Buffer.byteLength(readText, 'utf8'),
    bytesRead: Buffer.byteLength(readText, 'utf8'),
    truncated: false,
    mtimeMs: null,
  }).map(sanitizeJsonLineWithMeta)
  const bounded = joinBoundedLines(
    metas.map((meta) => meta.line),
    maxBytes,
  )
  const fields = new Set<string>()
  const reasons = new Set<string>()
  const redacted = new Set<string>()
  let structuredTruncated = false
  for (const meta of metas) {
    if (meta.truncated) structuredTruncated = true
    for (const field of meta.truncatedFields) fields.add(field)
    for (const reason of meta.truncatedReasons) reasons.add(reason)
    for (const field of meta.redactedFields) redacted.add(field)
  }
  return {
    content: bounded.text,
    extraTruncated: bounded.trimmed,
    structuredTruncated,
    truncatedFields: [...fields],
    truncatedReasons: [...reasons],
    redactedFields: [...redacted],
  }
}

function sanitizeTextPayload(
  readText: string,
  format: CollectFormat,
  maxBytes: number,
): SanitizedTextPayload {
  if (format === 'raw') {
    const bounded = boundRawTail(readText, maxBytes)
    return emptyPayload(bounded.text, bounded.truncated)
  }
  if (format === 'json') return jsonPayload(readText, maxBytes)
  return jsonlPayload(readText, maxBytes)
}

function planFile(source: string, file: DiscoveredFile, format: CollectFormat): PlannedSource {
  const maxBytes = format === 'raw' ? RAW_TAIL_BYTES : COLLECT_PER_FILE_MAX_BYTES
  const outputFile = outputPathFor(source, file)
  const mtime = isoFromMs(file.mtimeMs)
  const read = readTailFile(file.path, maxBytes)
  if (!read.ok) {
    return {
      source,
      path: file.path,
      relativePath: file.relativePath,
      format,
      outputFile,
      content: '',
      bytes: 0,
      originalBytes: file.size,
      truncated: false,
      mtime,
      error: read.error ?? 'read failed',
    }
  }
  const sourceText =
    format === 'jsonl' ? tailTextWithoutPartial(read.text, read.truncated) : read.text
  const payload = sanitizeTextPayload(sourceText, format, maxBytes)
  const reasons = new Set<string>()
  if (read.truncated) reasons.add(format === 'raw' ? 'raw_tail_bytes' : 'per_file_max_bytes')
  if (payload.extraTruncated) reasons.add('output_bound')
  for (const reason of payload.truncatedReasons) reasons.add(reason)
  const truncated = read.truncated || payload.extraTruncated || payload.structuredTruncated
  const truncatedFields = [...new Set(payload.truncatedFields)].sort()
  const redactedFields = [...new Set(payload.redactedFields)].sort()
  return {
    source,
    path: file.path,
    relativePath: file.relativePath,
    format,
    outputFile,
    content: payload.content,
    bytes: Buffer.byteLength(payload.content, 'utf8'),
    originalBytes: read.originalBytes,
    truncated,
    ...(reasons.size ? { truncatedReason: [...reasons].sort().join(',') } : {}),
    ...(truncatedFields.length ? { truncatedFields } : {}),
    ...(redactedFields.length ? { redactedFields } : {}),
    mtime,
  }
}

function tailTextWithoutPartial(text: string, truncated: boolean): string {
  if (!truncated) return text
  const idx = text.indexOf('\n')
  return idx >= 0 ? text.slice(idx + 1) : ''
}

function collectPlans(discovery: Discovery): PlannedSource[] {
  const plans: PlannedSource[] = []
  const add = (source: string, files: DiscoveredFile[], format: CollectFormat): void => {
    for (const file of files) plans.push(planFile(source, file, format))
  }
  add('host', discovery.listings.host.files, 'jsonl')
  add('gateway', discovery.listings.gateway.files, 'jsonl')
  add('bootstrap', discovery.listings.bootstrap.files, 'raw')
  add('queue', discovery.listings.queue.files, 'json')
  add('events', discovery.listings.events.files, 'jsonl')
  add('trajectory', discovery.listings.trajectory.files, 'jsonl')
  add('addon', discovery.listings.addon.files, 'jsonl')
  return plans
}

function initialSkipState(plan: PlannedSource): boolean {
  return !plan.error
}

function makeEntry(
  plan: PlannedSource,
  included: boolean,
  reason: string | undefined,
  now: string,
): CollectSourceEntry {
  const bytes = included ? plan.bytes : 0
  const skipped = !included
  return {
    source: plan.source,
    path: plan.path,
    ...(plan.relativePath ? { relativePath: plan.relativePath } : {}),
    format: plan.format,
    outputFile: plan.outputFile,
    bytes,
    bytesIncluded: bytes,
    originalBytes: plan.originalBytes,
    truncated: plan.truncated,
    ...(plan.truncatedReason ? { truncatedReason: plan.truncatedReason } : {}),
    ...(plan.truncatedFields?.length ? { truncatedFields: plan.truncatedFields } : {}),
    ...(plan.redactedFields?.length ? { redactedFields: plan.redactedFields } : {}),
    included,
    skipped,
    ...(skipped ? { skippedReason: reason ?? plan.error ?? 'skipped' } : {}),
    mtime: plan.mtime,
    time: plan.mtime,
    collectedAt: now,
  }
}

function buildManifest(input: {
  home: string
  out: string
  plans: PlannedSource[]
  included: boolean[]
  skipReasons: Array<string | undefined>
  summary: SummaryResult
  discovery: Discovery
  now: string
  pluginVersion: string
}): CollectManifest {
  const sources = input.plans.map((plan, index) =>
    makeEntry(plan, input.included[index], input.skipReasons[index], input.now),
  )
  const includedEntries = sources.filter((s) => s.included)
  const skippedEntries = sources.filter((s) => s.skipped)
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    generatedAt: input.now,
    command: 'collect',
    exitStatus: 0,
    offline: true,
    platform: process.platform,
    node: process.version,
    pluginVersion: input.pluginVersion,
    home: input.home,
    out: input.out,
    policy: { ...DIAGNOSTICS_POLICY },
    structuredPolicy: { ...DIAGNOSTICS_STRUCTURED_POLICY },
    totals: {
      files: sources.length,
      included: includedEntries.length,
      skipped: skippedEntries.length,
      bytes: includedEntries.reduce((sum, s) => sum + s.bytes, 0),
    },
    recentProblems: input.summary.recentProblems,
    sources,
    notes: [...new Set([...input.discovery.notes, ...input.summary.notes])],
    missingSources: input.discovery.missingSources,
    offlineNotice: DIAGNOSTICS_OFFLINE_NOTICE,
  }
}

function applyBudgetAndManifest(input: {
  home: string
  out: string
  plans: PlannedSource[]
  summary: SummaryResult
  discovery: Discovery
  now: string
  pluginVersion: string
}): { manifest: CollectManifest; included: boolean[] } {
  const included: boolean[] = []
  const skipReasons: Array<string | undefined> = []
  let remaining = COLLECT_TOTAL_MAX_BYTES
  for (const plan of input.plans) {
    if (!initialSkipState(plan)) {
      included.push(false)
      skipReasons.push(`read_failed: ${plan.error ?? 'unknown'}`)
      continue
    }
    if (plan.bytes > remaining) {
      included.push(false)
      skipReasons.push('total_budget_exceeded')
      continue
    }
    included.push(true)
    skipReasons.push(undefined)
    remaining -= plan.bytes
  }
  for (let pass = 0; pass < input.plans.length + 2; pass++) {
    const manifest = buildManifest({ ...input, included, skipReasons })
    const manifestBytes = Buffer.byteLength(JSON.stringify(manifest, null, 2) + '\n', 'utf8')
    const contentBytes = input.plans.reduce((sum, p, i) => sum + (included[i] ? p.bytes : 0), 0)
    if (contentBytes + manifestBytes <= COLLECT_TOTAL_MAX_BYTES) return { manifest, included }
    let last = -1
    for (let i = included.length - 1; i >= 0; i--) {
      if (included[i]) {
        last = i
        break
      }
    }
    if (last < 0) return { manifest, included }
    included[last] = false
    skipReasons[last] = 'total_budget_exceeded'
  }
  const manifest = buildManifest({ ...input, included, skipReasons })
  return { manifest, included }
}

function writeStaging(out: string, staging: string): void {
  try {
    fs.mkdirSync(out, { recursive: true })
    const stat = fs.statSync(out)
    if (!stat.isDirectory()) throw new Error(`output path is not a directory: ${out}`)
    fs.mkdirSync(staging, { recursive: true })
  } catch (error) {
    throw new CollectIoError(error instanceof Error ? error.message : String(error))
  }
}

function moveIntoPlace(
  out: string,
  staging: string,
  files: Array<{ rel: string; content?: string }>,
  manifestText: string,
): void {
  const moved: string[] = []
  try {
    for (const file of files) {
      const src = path.join(staging, ...file.rel.split('/'))
      const dest = path.join(out, ...file.rel.split('/'))
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.rmSync(dest, { force: true })
      fs.renameSync(src, dest)
      moved.push(dest)
    }
    const tmpManifest = path.join(out, `.manifest.json.tmp-${process.pid}-${randomUUID()}`)
    fs.writeFileSync(tmpManifest, manifestText, 'utf8')
    try {
      fs.rmSync(path.join(out, 'manifest.json'), { force: true })
      fs.renameSync(tmpManifest, path.join(out, 'manifest.json'))
    } catch (error) {
      fs.rmSync(tmpManifest, { force: true })
      throw error
    }
    fs.rmSync(staging, { recursive: true, force: true })
  } catch (error) {
    for (const file of moved) {
      try {
        fs.rmSync(file, { force: true })
      } catch {
        /* best effort cleanup */
      }
    }
    try {
      fs.rmSync(staging, { recursive: true, force: true })
    } catch {
      /* best effort cleanup */
    }
    throw new CollectIoError(error instanceof Error ? error.message : String(error))
  }
}

export function runCollect(
  home: string,
  out: string,
  input: DiagnosticsEnvInput = {},
): CollectResult {
  const discovery = discoverSources(home, input)
  const summary = runSummary(home, input)
  const plans = collectPlans(discovery)
  const now = new Date().toISOString()
  const pluginVersion = resolvePluginVersion()
  const { manifest, included } = applyBudgetAndManifest({
    home,
    out,
    plans,
    summary,
    discovery,
    now,
    pluginVersion,
  })
  const manifestText = JSON.stringify(manifest, null, 2) + '\n'
  const staging = path.join(out, `.diagnostics-tmp-${process.pid}-${randomUUID()}`)
  writeStaging(out, staging)
  try {
    const stagedFiles: Array<{ rel: string }> = []
    for (let i = 0; i < plans.length; i++) {
      if (!included[i]) continue
      const target = path.join(staging, ...plans[i].outputFile.split('/'))
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, plans[i].content, 'utf8')
      stagedFiles.push({ rel: plans[i].outputFile })
    }
    moveIntoPlace(out, staging, stagedFiles, manifestText)
  } catch (error) {
    try {
      fs.rmSync(staging, { recursive: true, force: true })
    } catch {
      /* best effort cleanup */
    }
    if (error instanceof CollectIoError) throw error
    throw new CollectIoError(error instanceof Error ? error.message : String(error))
  }
  return {
    command: 'collect',
    home,
    out,
    manifestPath: path.join(out, 'manifest.json'),
    generatedAt: now,
    sourcesIncluded: manifest.totals.included,
    sourcesSkipped: manifest.totals.skipped,
    totalBytes: manifest.totals.bytes,
    exitStatus: 0,
    offline: true,
    notes: manifest.notes,
  }
}
