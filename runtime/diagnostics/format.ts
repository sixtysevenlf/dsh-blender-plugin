import type { CollectResult } from './collect.js'
import type { SummaryResult } from './summary.js'
import type { TraceResult } from './trace.js'
import type { DiagnosticEvent } from './events.js'

function eventFields(event: Omit<DiagnosticEvent, 'dedupeKey'>): string {
  const parts: string[] = []
  for (const key of ['requestId', 'addonRequestId', 'jobId', 'instanceId'] as const) {
    const value = event[key]
    if (value) parts.push(`${key}=${value}`)
  }
  if (event.outcome) parts.push(`outcome=${event.outcome}`)
  if (event.status !== undefined) parts.push(`status=${event.status}`)
  if (event.durationMs !== undefined) parts.push(`durationMs=${event.durationMs}`)
  if (event.errorCode) parts.push(`errorCode=${event.errorCode}`)
  if (event.message) parts.push(`message=${event.message.replace(/\s+/g, ' ').slice(0, 200)}`)
  if (event.route) parts.push(`route=${event.route}`)
  if (event.method) parts.push(`method=${event.method}`)
  if (event.op) parts.push(`op=${event.op}`)
  return parts.join(' ')
}

function sourceLines(summary: SummaryResult): string[] {
  const lines: string[] = []
  for (const source of summary.sources) {
    lines.push(
      `  ${source.kind}: ${source.path} exists=${source.exists} files=${source.files.length} bytes=${source.size} latest=${source.latestFile ?? '-'}`,
    )
    for (const file of source.files) {
      const rel = file.relativePath || file.name
      const detail = [`${rel}`, `size=${file.size}`, `mtime=${file.mtime ?? '-'}`]
      if (file.bytesIncluded !== undefined) detail.push(`bytesIncluded=${file.bytesIncluded}`)
      if (file.truncated) detail.push('truncated=true')
      if (file.error) detail.push(`error=${file.error}`)
      lines.push(`    - ${detail.join(' ')}`)
    }
  }
  return lines
}

function bootstrapLines(summary: SummaryResult): string[] {
  const lines: string[] = ['Bootstrap raw/unparsed (not JSONL, excluded from structured counts):']
  if (!summary.bootstrap.length) {
    lines.push('  (none)')
    return lines
  }
  for (const item of summary.bootstrap) {
    lines.push(
      `  [raw/unparsed] ${item.relativePath} bytesIncluded=${item.bytesIncluded ?? 0} originalBytes=${item.originalBytes ?? item.size} truncated=${!!item.truncated} mtime=${item.mtime ?? '-'}`,
    )
    const tail = (item.tail ?? '').trimEnd()
    if (tail) {
      for (const line of tail.split(/\r?\n/)) lines.push(`    | ${line}`)
    }
  }
  return lines
}

function problemLines(summary: SummaryResult): string[] {
  const lines: string[] = [`Recent problems (warn/error, max ${summary.recentProblems.length}):`]
  if (!summary.recentProblems.length) {
    lines.push('  (none)')
    return lines
  }
  for (const event of summary.recentProblems) {
    const extra = eventFields(event)
    lines.push(
      `  ${event.time} [${event.level}] ${event.service}/${event.event}${extra ? ' ' + extra : ''}`,
    )
  }
  return lines
}

export function formatSummaryHuman(summary: SummaryResult): string {
  const lines: string[] = [
    'DSH Blender diagnostics summary (offline)',
    summary.offlineNotice,
    `home: ${summary.home}`,
    `generatedAt: ${summary.generatedAt}`,
    `logLevel: ${summary.logLevel.level} maxBytes=${summary.logLevel.maxBytes} keep=${summary.logLevel.keep}`,
    `paths: host=${summary.paths.hostLogDir} gateway=${summary.paths.gatewayLogDir} bootstrap=${summary.paths.bootstrapDir} addon=${summary.paths.addonLogBaseDir} queue=${summary.paths.queueDir} trajectory=${summary.paths.trajectoryDir}`,
    'Sources:',
    ...sourceLines(summary),
    `Queue: available=${summary.queue.available} total=${summary.queue.total} counts=${JSON.stringify(summary.queue.counts)} note=${summary.queue.note}`,
    `Trajectory: dir=${summary.trajectory.dir} exists=${summary.trajectory.exists} files=${summary.trajectory.files.length} rows=${summary.trajectory.rows}`,
    ...problemLines(summary),
    ...bootstrapLines(summary),
    `Structured counts: events=${summary.structuredCounts.eventsRead} warn=${summary.structuredCounts.warn} error=${summary.structuredCounts.error} malformed=${summary.structuredCounts.malformedLines}`,
    `Degraded: signals=${summary.degraded.signals.join(',') || '-'} malformedLines=${summary.degraded.malformedLines}`,
    `Notes: ${summary.notes.length ? '' : '(none)'}`,
    ...summary.notes.map((note) => `  - ${note}`),
  ]
  return lines.join('\n') + '\n'
}

export function formatTraceHuman(trace: TraceResult): string {
  const lines: string[] = [
    `DSH Blender diagnostics trace (offline) id=${trace.id}`,
    `home: ${trace.home} total=${trace.totalMatched} shown=${trace.shown} limit=${trace.limit} truncated=${trace.truncated}`,
    `sources: ${trace.sources.map((s) => `${s.kind}(${s.files.length}${s.raw ? ',raw' : ''})`).join(' ')}`,
  ]
  if (!trace.events.length) {
    lines.push(`没有匹配到事件 (no matching events): ${trace.id}`)
  } else {
    lines.push('timestamp                    service    event                    level ids/outcome')
    for (const event of trace.events) {
      const extra = eventFields(event)
      lines.push(
        `${event.time} ${event.service.padEnd(10)} ${event.event.padEnd(24)} ${event.level.padEnd(5)}${extra ? ' ' + extra : ''}`,
      )
    }
  }
  lines.push(`Notes:`)
  for (const note of trace.notes) lines.push(`  - ${note}`)
  return lines.join('\n') + '\n'
}

export function formatCollectHuman(result: CollectResult): string {
  const lines: string[] = [
    'DSH Blender diagnostics collect (offline)',
    `home: ${result.home}`,
    `out: ${result.out}`,
    `manifest: ${result.manifestPath}`,
    `sources: included=${result.sourcesIncluded} skipped=${result.sourcesSkipped} bytes=${result.totalBytes}`,
    `generatedAt: ${result.generatedAt}`,
  ]
  for (const note of result.notes) lines.push(`note: ${note}`)
  return lines.join('\n') + '\n'
}
