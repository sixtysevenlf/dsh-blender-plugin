import { clipText } from '#shared/observability/bound.js'
import { redactText } from '#shared/observability/redact.js'
import type { TailRead } from './fs-util.js'
import { tailLines } from './fs-util.js'

export interface DiagnosticEvent {
  ts: string
  tsMs: number
  time: string
  level: string
  service: string
  event: string
  requestId?: string
  addonRequestId?: string
  jobId?: string
  instanceId?: string
  outcome?: string
  status?: number | string
  durationMs?: number
  errorCode?: string
  message?: string
  route?: string
  method?: string
  op?: string
  state?: string
  reason?: string
  channel?: string
  stage?: string
  errorName?: string
  source: string
  format: 'jsonl' | 'json' | 'job' | 'trajectory'
  dedupeKey?: string
}

export interface ParsedEvents {
  events: DiagnosticEvent[]
  malformed: number
}

const ID_KEYS = ['requestId', 'addonRequestId', 'jobId', 'instanceId'] as const
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/

function recordOf(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function parseTime(value: unknown): { iso: string; ms: number } | null {
  let ms: number
  if (typeof value === 'number' && Number.isFinite(value)) ms = value
  else if (typeof value === 'string' && value.trim()) {
    ms = Date.parse(value)
    if (!Number.isFinite(ms)) return null
  } else return null
  try {
    return { iso: new Date(ms).toISOString(), ms }
  } catch {
    return null
  }
}

function pickString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  return clipText(redactText(trimmed), max).value
}

function pickId(obj: Record<string, unknown>, key: string): string | undefined {
  for (const holder of [obj, recordOf(obj.evidence), recordOf(obj.trace), recordOf(obj.context)]) {
    if (!holder) continue
    const value = holder[key]
    if (typeof value === 'string') {
      const trimmed = value.trim()
      if (trimmed && ID_RE.test(trimmed)) return trimmed
    }
  }
  return undefined
}

function pickMessage(obj: Record<string, unknown>): string | undefined {
  const direct = pickString(obj.message, 512)
  if (direct) return direct
  const rootCause = pickString(obj.root_cause, 512)
  if (rootCause) return rootCause
  const err = recordOf(obj.error)
  if (err) return pickString(err.message, 512) ?? pickString(err.root_cause, 512)
  return pickString(obj.err, 512) ?? pickString(obj.error, 512)
}

function pickErrorCode(obj: Record<string, unknown>): string | undefined {
  for (const value of [obj.errorCode, obj.code, recordOf(obj.error)?.code]) {
    if (typeof value === 'string' && value.trim())
      return clipText(redactText(value.trim()), 64).value
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return undefined
}

function pickNumber(obj: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = obj[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

function pickStatus(obj: Record<string, unknown>): number | string | undefined {
  const value = obj.status ?? obj.httpStatus
  return typeof value === 'number' || typeof value === 'string' ? value : undefined
}

function baseEvent(
  obj: Record<string, unknown>,
  source: string,
  defaultService: string,
  format: DiagnosticEvent['format'],
): DiagnosticEvent | null {
  const eventName = pickString(obj.event, 128) ?? pickString(obj.type, 128)
  if (!eventName) return null
  const ts = parseTime(obj.ts ?? obj.time ?? obj.t ?? obj.at)
  if (!ts) return null
  const out: DiagnosticEvent = {
    ts: ts.iso,
    tsMs: ts.ms,
    time: ts.iso,
    level: (pickString(obj.level, 16) ?? 'info').toLowerCase(),
    service: pickString(obj.service, 64) ?? defaultService,
    event: eventName,
    source,
    format,
  }
  for (const key of ID_KEYS) {
    const value = pickId(obj, key)
    if (value) out[key] = value
  }
  const outcome = pickString(obj.outcome, 64)
  if (outcome) out.outcome = outcome
  const state = pickString(obj.state, 64)
  if (state) out.state = state
  const status = pickStatus(obj)
  if (status !== undefined) out.status = status
  const durationMs = pickNumber(obj, ['durationMs', 'ms'])
  if (durationMs !== undefined) out.durationMs = durationMs
  const errorCode = pickErrorCode(obj)
  if (errorCode) out.errorCode = errorCode
  const message = pickMessage(obj)
  if (message) out.message = message
  for (const key of ['route', 'method', 'op', 'reason', 'channel', 'stage', 'errorName'] as const) {
    const value = pickString(obj[key], key === 'reason' ? 256 : 128)
    if (value) out[key] = value
  }
  return out
}

export function parseLogText(read: TailRead, source: string, defaultService: string): ParsedEvents {
  if (!read.ok) return { events: [], malformed: 0 }
  const events: DiagnosticEvent[] = []
  let malformed = 0
  for (const line of tailLines(read)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      malformed++
      continue
    }
    const obj = recordOf(parsed)
    const ev = obj ? baseEvent(obj, source, defaultService, 'jsonl') : null
    if (!ev) {
      malformed++
      continue
    }
    ev.dedupeKey = line
    events.push(ev)
  }
  return { events, malformed }
}

function jobRowEvent(obj: Record<string, unknown>, source: string): DiagnosticEvent | null {
  const nested = recordOf(obj.event)
  if (nested && typeof obj.jobId === 'string') {
    const ts = parseTime(nested.at)
    if (!ts) return null
    const to = pickString(nested.to, 64) ?? 'unknown'
    const ev: DiagnosticEvent = {
      ts: ts.iso,
      tsMs: ts.ms,
      time: ts.iso,
      level: to === 'failed' || to === 'canceled' ? 'warn' : 'info',
      service: 'job',
      event: 'job_state',
      jobId: obj.jobId,
      state: to,
      outcome: to,
      source,
      format: 'job',
      dedupeKey: JSON.stringify(obj),
    }
    const reason = pickString(nested.reason, 256)
    if (reason) ev.reason = reason
    return ev
  }
  if (typeof obj.type !== 'string') return null
  const ev = baseEvent(obj, source, 'job', 'job')
  if (!ev) return null
  ev.event = obj.type.trim().slice(0, 128)
  ev.service = 'job'
  if (!ev.jobId && typeof obj.jobId === 'string' && ID_RE.test(obj.jobId)) ev.jobId = obj.jobId
  if (!ev.outcome) {
    const outcome = pickString(obj.outcome, 64) ?? pickString(obj.state, 64)
    if (outcome) ev.outcome = outcome
  }
  if (!ev.level || ev.level === 'info') {
    if (ev.outcome === 'failed' || ev.errorCode) ev.level = 'error'
    else if (ev.outcome === 'canceled') ev.level = 'warn'
  }
  ev.dedupeKey = JSON.stringify(obj)
  return ev
}

export function parseJobEvents(read: TailRead, source: string): ParsedEvents {
  if (!read.ok) return { events: [], malformed: 0 }
  const events: DiagnosticEvent[] = []
  let malformed = 0
  for (const line of tailLines(read)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      malformed++
      continue
    }
    const obj = recordOf(parsed)
    const ev = obj ? jobRowEvent(obj, source) : null
    if (!ev) {
      malformed++
      continue
    }
    events.push(ev)
  }
  return { events, malformed }
}

export interface ParsedQueue {
  ok: boolean
  error?: string
  jobs: Record<string, unknown>[]
  events: DiagnosticEvent[]
  malformed: number
}

export function parseQueueJson(text: string, source: string): ParsedQueue {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      jobs: [],
      events: [],
      malformed: 1,
    }
  }
  const obj = recordOf(parsed)
  const rawJobs = obj && Array.isArray(obj.jobs) ? obj.jobs : []
  const jobs: Record<string, unknown>[] = []
  const events: DiagnosticEvent[] = []
  for (const item of rawJobs) {
    const job = recordOf(item)
    if (!job) continue
    jobs.push(job)
    const id = pickString(job.id, 128)
    const ts = parseTime(job.updatedAt ?? job.finishedAt ?? job.createdAt)
    if (!id || !ts) continue
    const state = pickString(job.state, 64) ?? 'unknown'
    const ev: DiagnosticEvent = {
      ts: ts.iso,
      tsMs: ts.ms,
      time: ts.iso,
      level: state === 'failed' || state === 'canceled' ? 'warn' : 'info',
      service: 'job',
      event: 'job_record',
      jobId: id,
      state,
      outcome: state,
      status: state,
      source,
      format: 'job',
      dedupeKey: JSON.stringify([id, state, ts.ms]),
    }
    for (const key of ['requestId', 'addonRequestId', 'instanceId'] as const) {
      const value = pickId(job, key)
      if (value) ev[key] = value
    }
    const err = recordOf(job.error)
    const errorCode = err ? pickErrorCode(err) : pickErrorCode(job)
    if (errorCode) ev.errorCode = errorCode
    const message = err ? pickMessage(err) : pickMessage(job)
    if (message) ev.message = message
    events.push(ev)
  }
  return { ok: true, jobs, events, malformed: 0 }
}

export function parseTrajectoryText(read: TailRead, source: string): ParsedEvents {
  if (!read.ok) return { events: [], malformed: 0 }
  const events: DiagnosticEvent[] = []
  let malformed = 0
  for (const line of tailLines(read)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      malformed++
      continue
    }
    const row = recordOf(parsed)
    const ts = row ? parseTime(row.t ?? row.ts ?? row.time) : null
    if (!row || !ts) {
      malformed++
      continue
    }
    const ok = row.ok !== false
    const ev: DiagnosticEvent = {
      ts: ts.iso,
      tsMs: ts.ms,
      time: ts.iso,
      level: pickString(row.level, 16) ?? (ok ? 'info' : 'error'),
      service: 'trajectory',
      event: 'trajectory',
      outcome: pickString(row.outcome, 64) ?? (ok ? 'success' : 'failure'),
      source,
      format: 'trajectory',
      dedupeKey: line,
    }
    for (const key of ID_KEYS) {
      const value = pickId(row, key)
      if (value) ev[key] = value
    }
    const ms = pickNumber(row, ['ms', 'durationMs'])
    if (ms !== undefined) ev.durationMs = ms
    const route = pickString(row.route, 64)
    if (route) ev.route = route
    const op = pickString(row.op, 128)
    if (op) ev.op = op
    const errorCode = pickErrorCode(row)
    if (errorCode) ev.errorCode = errorCode
    const message = pickMessage(row)
    if (message) ev.message = message
    events.push(ev)
  }
  return { events, malformed }
}

export function eventIds(event: DiagnosticEvent, includeInstance = true): string[] {
  const ids: string[] = []
  for (const key of ID_KEYS) {
    if (key === 'instanceId' && !includeInstance) continue
    const value = event[key]
    if (typeof value === 'string' && value) ids.push(value)
  }
  return ids
}

function compareEvents(a: DiagnosticEvent, b: DiagnosticEvent): number {
  return (
    a.tsMs - b.tsMs ||
    a.service.localeCompare(b.service) ||
    a.event.localeCompare(b.event) ||
    a.source.localeCompare(b.source)
  )
}

export function matchTraceEvents(events: DiagnosticEvent[], id: string): DiagnosticEvent[] {
  const unique = new Map<string, DiagnosticEvent>()
  for (const event of events) {
    const key = event.dedupeKey ?? `${event.source}|${event.ts}|${event.service}|${event.event}`
    if (!unique.has(key)) unique.set(key, event)
  }
  const all = [...unique.values()]
  const matched = new Set<DiagnosticEvent>()
  for (const event of all) if (eventIds(event, true).includes(id)) matched.add(event)
  for (let round = 0; round < 3; round++) {
    const ids = new Set<string>()
    for (const event of matched) {
      for (const value of eventIds(event, false)) ids.add(value)
    }
    let changed = false
    for (const event of all) {
      if (matched.has(event)) continue
      if (eventIds(event, false).some((value) => ids.has(value))) {
        matched.add(event)
        changed = true
      }
    }
    if (!changed) break
  }
  return [...matched].sort(compareEvents)
}

export function publicEvent(event: DiagnosticEvent): Omit<DiagnosticEvent, 'dedupeKey'> {
  const { dedupeKey: _drop, ...rest } = event
  return rest
}
