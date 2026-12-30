// JobStore: the single writer for every job record.
//
// One in-memory map, one atomic snapshot (`queue.json`, schema 2), one
// append-only event log (`events.jsonl`), bounded retention. The queue,
// executors and HTTP surface read through this store; nothing else mutates a
// record or keeps a second job map.
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { legacyWorkDirs } from '../../config/probe.js'
import { getHomeResolution, homePath } from '../../home.js'
import type { LegacyMigration } from '../../home.js'
import { migrateLegacyFile } from '../../home.js'
import { availabilityFailure } from '../../core/availability.js'
import type { AvailabilityFailure } from '../../core/availability.js'
import { canManageJob } from '../../core/sessions/job-owner.js'
import type { CallerIdentity } from '../../core/sessions/types.js'
import { TERMINAL_STATES, isTerminalState, transition } from './model.js'
import type {
  JobDiagnosticError,
  JobEvent,
  JobKind,
  JobRecord,
  JobState,
  JobTrace,
  TransitionContext,
  TransitionMeta,
} from './model.js'
import type { EventLogger } from '#shared/observability/types.js'

export const SNAPSHOT_SCHEMA = 2
export const MAX_JOBS = 200
export const MAX_EVENTS_PER_JOB = 50
export const LOG_CAP = 65536
export const EVENTS_MAX_BYTES = 8 * 1024 * 1024

export interface JobListFilter {
  state?: JobState
  kind?: JobKind
  /** dshSessionId, matching the /job list payload. */
  owner?: string
}

/** The fixed public surface every consumer may depend on. */
export interface JobStoreApi {
  newId(): string
  load(): Promise<void>
  get(id: string): JobRecord | null
  list(filter?: JobListFilter): JobRecord[]
  collect(id: string, tail?: number): JobRecord | null
  snapshot(): JobRecord[]
  /** Load/import only: rejects an id that already exists. */
  put(record: JobRecord): void
  /** Non-state fields only; state/events changes are rejected. */
  update(id: string, mutate: (record: JobRecord) => JobRecord): JobRecord
  applyTransition(
    id: string,
    to: JobState,
    meta: TransitionMeta,
    ctx?: { restore?: 'gateway_restart' },
  ): JobRecord | null
  cancel(id: string, caller: CallerIdentity): Promise<JobRecord>
  close(): Promise<void>
  recordLifecycleEvent?(event: Record<string, unknown>): void
  diagnostics?(): JobStoreDiagnostics
}

export interface JobStoreDiagnostics {
  eventsFile: string
  eventsCorruptCount: number
  eventsCorruptSamples: string[]
  eventsCorruptLastAt: number | null
  corruptEvents: number
  corruptEventSamples: string[]
  persistFailures: number
  storageFailures: number
  lastPersistError: string | null
  lastPersistErrorAt: number | null
  eventAppendFailures: number
  lastEventAppendError: string | null
  quarantineCount: number
  lastQuarantineFile: string | null
  lastQuarantineAt: number | null
}

/**
 * v3.2: queue state lives in the plug-in home, not in the legacy workDir.
 * DSH_QUEUE_STATE still overrides the file (tests / embedded hosts).
 */
export function defaultQueueFile(): string {
  const override = process.env.DSH_QUEUE_STATE
  if (override) return override
  const target = homePath('queue', 'queue.json')
  migrateLegacyQueueState(target)
  return target
}

/**
 * Copy the legacy workDir state file once when the home queue is still
 * missing. The legacy file is read-only input: it is never modified or deleted.
 */
export function migrateLegacyQueueState(
  target: string,
  dirs: string[] = legacyWorkDirs(),
): LegacyMigration[] {
  const out: LegacyMigration[] = []
  // 3.4: profile homes must not inherit legacy workDir queue/jobs copies.
  if (getHomeResolution().source === 'profile') return out
  if (fs.existsSync(target)) return out
  for (const dir of dirs) {
    const from = path.join(dir, 'state', 'queue.json')
    if (path.resolve(from) === path.resolve(target)) continue
    const migration = migrateLegacyFile(from, target)
    if (migration.result === 'missing') continue
    out.push(migration)
    if (migration.result === 'copied') break
  }
  return out
}

export function failureForRestart(): AvailabilityFailure {
  return availabilityFailure({
    stage: 'queue',
    code: 'gateway_restart',
    rootCause: 'Gateway restarted while this job was assigned or running.',
    fix: 'Submit the job again; running work is never replayed automatically.',
    fallback: { kind: 'unavailable', summary: 'resubmit the job' },
    evidence: { reason: 'gateway_restart' },
  })
}

export function failureForCancelTimeout(detail: string): AvailabilityFailure {
  return availabilityFailure({
    stage: 'queue',
    code: 'job_execution_failed',
    rootCause: 'The process tree was gone but terminating it raised an error: ' + detail,
    fix: 'Read the job logs and the supervisor evidence, then resubmit the job.',
    fallback: { kind: 'unavailable', summary: 'resubmit the job' },
    evidence: { reason: 'cancel_timeout', error: detail },
  })
}

export function failureForShutdown(): AvailabilityFailure {
  return availabilityFailure({
    stage: 'queue',
    code: 'gateway_shutdown',
    rootCause: 'Gateway shut down while this job was assigned or running.',
    fix: 'Submit the job again after the Gateway is running.',
    fallback: { kind: 'unavailable', summary: 'resubmit the job' },
    evidence: { reason: 'gateway_shutdown' },
  })
}

/** A running cancel either confirms the tree is gone or says it could not. */
export type RunningCancelOutcome =
  | { status: 'gone' }
  /** The tree is gone but terminating it raised an error. */
  | { status: 'kill-failed'; error: string }

export interface JobStoreOptions {
  /** Overrides the home directory for queue/jobs paths (tests, embedded hosts). */
  homeDir?: string
  /** Overrides the snapshot file (DSH_QUEUE_STATE still wins in defaultQueueFile). */
  queueFile?: string
  now?: () => number
  id?: () => string
  logCap?: number
  maxJobs?: number
  maxEventsPerJob?: number
  eventsMaxBytes?: number
  /**
   * Cancel hook for a running record. The store owns the state decision; the
   * queue owns the process handle. Absent means "cannot confirm the tree is gone".
   */
  cancelRunning?: (record: JobRecord) => Promise<RunningCancelOutcome>
  logger?: EventLogger
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function num(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function numOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

const STATES: readonly string[] = [
  'queued',
  'assigned',
  'running',
  'completed',
  'failed',
  'canceled',
]

function ownerRow(value: unknown): JobRecord['owner'] | null {
  if (!isRecord(value)) return null
  const hostId = text(value.hostId)
  const dshSessionId = text(value.dshSessionId)
  const agentId = text(value.agentId)
  if (!hostId || !dshSessionId || !agentId) return null
  const parentAgentId = text(value.parentAgentId)
  return { hostId, dshSessionId, agentId, ...(parentAgentId ? { parentAgentId } : {}) }
}

/** Keep persisted rows that still carry the fields the queue reads. */
function cacheRow(value: unknown): JobRecord['cache'] | null {
  if (!isRecord(value)) return null
  const keys = Array.isArray(value.keys) ? value.keys.filter((x) => typeof x === 'string') : []
  const frames = Array.isArray(value.frames)
    ? value.frames.map((x) => num(x)).filter((x) => Number.isFinite(x))
    : []
  const scene = isRecord(value.scene) ? value.scene : null
  const stagingDir = text(value.stagingDir)
  if (!scene || !stagingDir || typeof scene.path !== 'string') return null
  return {
    keys,
    frames,
    scene: { path: scene.path, size: num(scene.size), mtimeMs: num(scene.mtimeMs) },
    stagingDir,
    userOutdir: value.userOutdir === null ? null : text(value.userOutdir) || null,
    hit: value.hit === true,
    corrupt: value.corrupt === true,
  }
}

function traceRow(value: unknown): JobTrace | undefined {
  if (!isRecord(value)) return undefined
  const trace: JobTrace = { submittedAt: num(value.submittedAt) }
  for (const key of [
    'requestId',
    'hostId',
    'sessionId',
    'agentId',
    'agentRole',
    'parentAgentId',
    'callId',
    'turnId',
  ] as const) {
    const item = text(value[key])
    if (item) trace[key] = item
  }
  return trace
}

function diagnosticErrorRow(value: unknown): JobDiagnosticError | undefined {
  if (!isRecord(value)) return undefined
  const message = text(value.message)
  if (!message) return undefined
  const code = text(value.code)
  return {
    message,
    ...(code ? { code } : {}),
    at: num(value.at),
  }
}

function sanitizeRow(value: unknown): JobRecord | null {
  if (!isRecord(value)) return null
  const id = text(value.id)
  const kind = value.kind === 'render' || value.kind === 'headless' ? value.kind : null
  const state = typeof value.state === 'string' && STATES.includes(value.state) ? value.state : null
  const params = isRecord(value.params) ? value.params : null
  const owner = ownerRow(value.owner)
  if (!id || !kind || !state || !params || !owner) return null
  const logs = isRecord(value.logs) ? value.logs : null
  const tempDir = text(value.tempDir)
  const cache = cacheRow(value.cache)
  return {
    id,
    kind,
    ...(value.readOnly === true ? { readOnly: true } : {}),
    params,
    state: state as JobState,
    priority: Math.max(-100, Math.min(100, Math.trunc(num(value.priority)))),
    slot: value.slot === 'gpu' || value.slot === 'cpu' ? value.slot : null,
    owner,
    createdAt: num(value.createdAt),
    updatedAt: num(value.updatedAt),
    assignedAt: numOrNull(value.assignedAt),
    startedAt: numOrNull(value.startedAt),
    finishedAt: numOrNull(value.finishedAt),
    pid: numOrNull(value.pid),
    decision: isRecord(value.decision)
      ? (value.decision as unknown as JobRecord['decision'])
      : null,
    result: isRecord(value.result) ? (value.result as unknown as JobRecord['result']) : null,
    artifacts: Array.isArray(value.artifacts)
      ? value.artifacts.filter((x) => typeof x === 'string')
      : [],
    logs: {
      stdout: logs ? text(logs.stdout) : '',
      stderr: logs ? text(logs.stderr) : '',
    },
    ...(isRecord(value.logsMeta) ? { logsMeta: value.logsMeta } : {}),
    error: isRecord(value.error) ? (value.error as unknown as JobRecord['error']) : null,
    events: Array.isArray(value.events)
      ? (value.events.filter((x) => isRecord(x)) as unknown as JobRecord['events'])
      : [],
    ...(tempDir ? { tempDir } : {}),
    ...(cache ? { cache } : {}),
    ...(traceRow(value.trace) ? { trace: traceRow(value.trace) } : {}),
    ...(diagnosticErrorRow(value.promoteError)
      ? { promoteError: diagnosticErrorRow(value.promoteError) }
      : {}),
    ...(diagnosticErrorRow(value.storageError)
      ? { storageError: diagnosticErrorRow(value.storageError) }
      : {}),
    ...(typeof value.lastErrorAt === 'number' && Number.isFinite(value.lastErrorAt)
      ? { lastErrorAt: value.lastErrorAt }
      : {}),
  }
}

/**
 * One JobStore. All methods are synchronous except `cancel`/`close`; the
 * snapshot and the event log are written inline so a crash never observes a
 * half-applied transition.
 */
export class JobStore implements JobStoreApi {
  readonly queueFile: string
  private readonly homeDir: string
  private readonly eventsFile: string
  private readonly now: () => number
  private readonly newIdFactory: () => string
  private readonly logCap: number
  private readonly maxJobs: number
  private readonly maxEventsPerJob: number
  private readonly eventsMaxBytes: number
  private readonly logger?: EventLogger
  private cancelRunning?: (record: JobRecord) => Promise<RunningCancelOutcome>
  private readonly records = new Map<string, JobRecord>()
  private loaded = false
  private closed = false
  private eventsCorruptCount = 0
  private eventsCorruptSamples: string[] = []
  private eventsCorruptLastAt: number | null = null
  private persistFailures = 0
  private lastPersistError: string | null = null
  private lastPersistErrorAt: number | null = null
  private eventAppendFailures = 0
  private lastEventAppendError: string | null = null
  private quarantineCount = 0
  private lastQuarantineFile: string | null = null
  private lastQuarantineAt: number | null = null

  constructor(opts: JobStoreOptions = {}) {
    this.homeDir = opts.homeDir || homePath()
    this.queueFile = opts.queueFile || defaultQueueFile()
    this.eventsFile = path.join(path.dirname(this.queueFile), 'events.jsonl')
    this.now = opts.now || (() => Date.now())
    this.newIdFactory = opts.id || (() => 'job-' + randomUUID())
    this.logCap = Math.max(1, opts.logCap ?? LOG_CAP)
    this.maxJobs = Math.max(1, opts.maxJobs ?? MAX_JOBS)
    this.maxEventsPerJob = Math.max(1, opts.maxEventsPerJob ?? MAX_EVENTS_PER_JOB)
    this.eventsMaxBytes = Math.max(1, opts.eventsMaxBytes ?? EVENTS_MAX_BYTES)
    this.cancelRunning = opts.cancelRunning
    this.logger = opts.logger
    this.loadNow()
  }

  diagnostics(): JobStoreDiagnostics {
    return {
      eventsFile: this.eventsFile,
      eventsCorruptCount: this.eventsCorruptCount,
      eventsCorruptSamples: this.eventsCorruptSamples.slice(),
      eventsCorruptLastAt: this.eventsCorruptLastAt,
      corruptEvents: this.eventsCorruptCount,
      corruptEventSamples: this.eventsCorruptSamples.slice(),
      persistFailures: this.persistFailures,
      storageFailures: this.persistFailures,
      lastPersistError: this.lastPersistError,
      lastPersistErrorAt: this.lastPersistErrorAt,
      eventAppendFailures: this.eventAppendFailures,
      lastEventAppendError: this.lastEventAppendError,
      quarantineCount: this.quarantineCount,
      lastQuarantineFile: this.lastQuarantineFile,
      lastQuarantineAt: this.lastQuarantineAt,
    }
  }

  /** Append one structured lifecycle event to events.jsonl (and never throw). */
  recordLifecycleEvent(event: Record<string, unknown>): void {
    this.appendStructured(event)
  }

  newId(): string {
    return this.newIdFactory()
  }

  /** Internal wiring: the queue owns process handles, the store owns state. */
  setCancelHandler(handler: (record: JobRecord) => Promise<RunningCancelOutcome>): void {
    this.cancelRunning = handler
  }

  load(): Promise<void> {
    this.loadNow()
    return Promise.resolve()
  }

  get(id: string): JobRecord | null {
    const record = this.records.get(id)
    return record ? snapshot(record) : null
  }

  list(filter: JobListFilter = {}): JobRecord[] {
    return Array.from(this.records.values())
      .filter((job) => !filter.state || job.state === filter.state)
      .filter((job) => !filter.kind || job.kind === filter.kind)
      .filter((job) => !filter.owner || job.owner.dshSessionId === filter.owner)
      .map(snapshot)
  }

  collect(id: string, tail = 4000): JobRecord | null {
    const record = this.records.get(id)
    if (!record) return null
    const n = Math.max(0, Math.min(this.logCap, Number(tail) || 4000))
    const copy = snapshot(record)
    copy.logs = {
      stdout: tailText(copy.logs.stdout, n),
      stderr: tailText(copy.logs.stderr, n),
    }
    return copy
  }

  snapshot(): JobRecord[] {
    return Array.from(this.records.values()).map(snapshot)
  }

  put(record: JobRecord): void {
    if (this.closed) throw new Error('job store is closed')
    if (this.records.has(record.id)) throw new Error('job store already has id ' + record.id)
    const next = this.normalize({ ...record, events: [...record.events] })
    this.records.set(next.id, next)
    this.trim()
    this.persist()
  }

  update(id: string, mutate: (record: JobRecord) => JobRecord): JobRecord {
    if (this.closed) throw new Error('job store is closed')
    const current = this.records.get(id)
    if (!current) throw new Error('unknown job id ' + id)
    const next = mutate(snapshot(current))
    if (next.id !== id) throw new Error('job update cannot change id')
    if (next.state !== current.state)
      throw new Error('job update cannot change state; use applyTransition')
    if (next.events.length !== current.events.length)
      throw new Error('job update cannot change events; use applyTransition')
    const normalized = this.normalize(next)
    this.records.set(id, normalized)
    this.trim()
    this.persist()
    return snapshot(normalized)
  }

  applyTransition(
    id: string,
    to: JobState,
    meta: TransitionMeta,
    ctx: { restore?: 'gateway_restart' } = {},
  ): JobRecord | null {
    if (this.closed) return null
    const current = this.records.get(id)
    if (!current) return null
    const at = this.now()
    const context: TransitionContext = { at, ...(ctx.restore ? { restore: ctx.restore } : {}) }
    const result = transition(current, to, meta, context)
    if (!result) return null
    const next = this.normalize({
      ...result.record,
      events: [...current.events, result.event].slice(-this.maxEventsPerJob),
      ...(to === 'assigned' ? { assignedAt: at } : {}),
      ...(to === 'running' ? { startedAt: at } : {}),
      ...(isTerminalState(to) ? { finishedAt: at } : {}),
      ...(ctx.restore ? { error: failureForRestart() } : {}),
    })
    this.records.set(id, next)
    this.appendEvent(id, result.event)
    this.recordTransitionEvents(current, next, result.event, at)
    this.trim()
    this.persist()
    return snapshot(next)
  }

  private traceFields(trace: JobTrace | undefined): Record<string, unknown> {
    if (!trace) return {}
    const fields: Record<string, unknown> = { trace }
    for (const key of [
      'requestId',
      'hostId',
      'sessionId',
      'agentId',
      'agentRole',
      'parentAgentId',
      'callId',
      'turnId',
    ] as const) {
      if (trace[key]) fields[key] = trace[key]
    }
    return fields
  }

  private recordTransitionEvents(
    previous: JobRecord,
    next: JobRecord,
    event: JobEvent,
    at: number,
  ): void {
    const trace = this.traceFields(next.trace)
    const stateEvent: Record<string, unknown> = {
      type: 'job_state',
      jobId: next.id,
      kind: next.kind,
      state: next.state,
      from: event.from,
      to: event.to,
      at,
      slot: event.slot,
      pid: event.pid,
      reason: event.reason,
      ...trace,
    }
    const level = next.state === 'failed' || next.state === 'canceled' ? 'warn' : 'info'
    try {
      this.logger?.[level]('job_state', stateEvent)
    } catch {
      /* logging must not break transitions */
    }
    this.appendStructured(stateEvent)
    if (!isTerminalState(next.state)) return
    const finishedAt = next.finishedAt ?? at
    const startedAt = next.startedAt ?? next.assignedAt ?? previous.startedAt ?? previous.assignedAt
    const durationMs = Math.max(0, finishedAt - (startedAt ?? previous.createdAt ?? finishedAt))
    const queueWaitMs = Math.max(0, (next.startedAt ?? finishedAt) - next.createdAt)
    const finishedEvent: Record<string, unknown> = {
      type: 'job_finished',
      jobId: next.id,
      kind: next.kind,
      state: next.state,
      outcome: next.state,
      exitCode: next.result?.exitCode ?? null,
      errorCode: next.error?.code ?? null,
      durationMs,
      queueWaitMs,
      at,
      ...trace,
    }
    try {
      if (next.state === 'failed') this.logger?.error('job_finished', finishedEvent)
      else if (next.state === 'completed') this.logger?.info('job_finished', finishedEvent)
      else this.logger?.warn('job_finished', finishedEvent)
    } catch {
      /* logging must not break transitions */
    }
    this.appendStructured(finishedEvent)
  }

  async cancel(id: string, caller: CallerIdentity): Promise<JobRecord> {
    const current = this.records.get(id)
    if (!current) throw new Error('unknown job id ' + id)
    const decision = canManageJob(caller, current.owner)
    if (!decision.allowed) throw new Error('job_ownership_denied: cannot cancel job ' + id)
    if (isTerminalState(current.state)) return snapshot(current)
    let killError: string | null = null
    if (current.state === 'running') {
      if (!this.cancelRunning)
        throw new Error('job_execution_failed: cannot confirm the process tree is gone')
      const outcome = await this.cancelRunning(snapshot(current))
      if (outcome.status === 'kill-failed') killError = outcome.error
      // The hook resolves only after the tree is gone; a thrown error means it
      // could not confirm that, so the record must stay running.
    }
    this.update(id, (record) => ({ ...record, tempDir: null, pid: null, slot: null }))
    const terminal = this.applyTransition(id, killError ? 'failed' : 'canceled', {
      reason: killError ? 'cancel_timeout' : 'cancel requested by caller',
      slot: null,
      pid: null,
    })
    if (!terminal) return this.get(id) as JobRecord
    if (killError) {
      this.update(id, (record) => ({ ...record, error: failureForCancelTimeout(killError) }))
      return this.get(id) as JobRecord
    }
    return terminal
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve()
    this.closed = true
    try {
      this.persist()
    } catch {
      /* a shutdown must not throw on a broken state file */
    }
    return Promise.resolve()
  }

  private loadNow(): void {
    if (this.loaded) return
    this.loaded = true
    this.loadSnapshot()
    this.loadEventsIntegrity()
    this.trim()
  }

  private loadSnapshot(): void {
    let raw: string
    try {
      raw = fs.readFileSync(this.queueFile, 'utf8')
    } catch (e) {
      if (isRecord(e) && (e as { code?: string }).code === 'ENOENT') return
      throw e
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      this.quarantine()
      return
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.jobs)) {
      this.quarantine()
      return
    }
    if (parsed.schema !== SNAPSHOT_SCHEMA) {
      this.quarantine()
      return
    }
    for (const item of parsed.jobs) {
      const row = sanitizeRow(item)
      if (!row) continue
      if (!this.records.has(row.id)) this.records.set(row.id, this.normalize(row))
    }
  }

  private loadEventsIntegrity(): void {
    let raw: string
    try {
      raw = fs.readFileSync(this.eventsFile, 'utf8')
    } catch (e) {
      if (isRecord(e) && (e as { code?: string }).code === 'ENOENT') return
      this.lastPersistError = e instanceof Error ? e.message : String(e)
      this.lastPersistErrorAt = this.now()
      this.logger?.warn('job_store_events_unreadable', {
        eventsFile: this.eventsFile,
        error: this.lastPersistError,
      })
      return
    }
    const valid: string[] = []
    const corrupt: string[] = []
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line)
        if (isRecord(parsed)) valid.push(line)
        else corrupt.push(line)
      } catch {
        corrupt.push(line)
      }
    }
    if (corrupt.length === 0) return
    const at = this.now()
    this.eventsCorruptCount += corrupt.length
    this.eventsCorruptLastAt = at
    for (const line of corrupt.slice(0, 5)) {
      if (this.eventsCorruptSamples.length < 5) this.eventsCorruptSamples.push(line.slice(0, 512))
    }
    let quarantineFile: string | null = null
    try {
      quarantineFile = this.eventsFile + '.corrupt-' + String(at)
      fs.appendFileSync(quarantineFile, corrupt.join('\n') + '\n', 'utf8')
      fs.writeFileSync(this.eventsFile, valid.length ? valid.join('\n') + '\n' : '', 'utf8')
    } catch (e) {
      this.lastPersistError = e instanceof Error ? e.message : String(e)
      this.lastPersistErrorAt = at
    }
    this.logger?.warn('job_store_events_corrupt', {
      eventsFile: this.eventsFile,
      corruptEvents: corrupt.length,
      samples: this.eventsCorruptSamples.slice(),
      quarantineFile,
      at,
    })
    this.appendStructured({
      type: 'job_store_events_corrupt',
      eventsFile: this.eventsFile,
      corruptEvents: corrupt.length,
      samples: this.eventsCorruptSamples.slice(),
      quarantineFile,
      at,
    })
  }

  private quarantine(): void {
    try {
      const target = this.queueFile + '.corrupt-' + String(this.now())
      fs.renameSync(this.queueFile, target)
      this.quarantineCount++
      this.lastQuarantineFile = target
      this.lastQuarantineAt = this.now()
      this.logger?.warn('job_store_snapshot_corrupt', {
        queueFile: this.queueFile,
        quarantineFile: target,
        at: this.lastQuarantineAt,
      })
    } catch (e) {
      this.persistFailures++
      this.lastPersistError = e instanceof Error ? e.message : String(e)
      this.lastPersistErrorAt = this.now()
      this.logger?.error('job_store_persist_failed', {
        phase: 'quarantine',
        queueFile: this.queueFile,
        error: this.lastPersistError,
        at: this.lastPersistErrorAt,
      })
    }
  }

  /** Keep the newest `maxJobs`, evicting the oldest terminal row first. */
  private trim(): void {
    while (this.records.size > this.maxJobs) {
      let oldest: JobRecord | null = null
      for (const record of this.records.values()) {
        if (!isTerminalState(record.state)) continue
        if (!oldest || record.createdAt < oldest.createdAt) oldest = record
      }
      // Active rows (queued/assigned/running) are never evicted; a store that
      // is entirely active stays above the bound until one of them finishes.
      if (!oldest) break
      this.records.delete(oldest.id)
    }
  }

  private normalize(record: JobRecord): JobRecord {
    return {
      ...record,
      logs: {
        stdout: tailText(text(record.logs?.stdout), this.logCap),
        stderr: tailText(text(record.logs?.stderr), this.logCap),
      },
      events: record.events.slice(-this.maxEventsPerJob),
    }
  }

  private persist(): void {
    const dir = path.dirname(this.queueFile)
    const tmp = this.queueFile + '.tmp-' + String(process.pid) + '-' + randomUUID()
    try {
      fs.mkdirSync(dir, { recursive: true })
      const body =
        JSON.stringify({ schema: SNAPSHOT_SCHEMA, jobs: this.snapshot() }, null, 2) + '\n'
      fs.writeFileSync(tmp, body, 'utf8')
      fs.renameSync(tmp, this.queueFile)
    } catch (e) {
      this.persistFailures++
      this.lastPersistError = e instanceof Error ? e.message : String(e)
      this.lastPersistErrorAt = this.now()
      try {
        this.logger?.error('job_store_persist_failed', {
          phase: 'persist',
          queueFile: this.queueFile,
          error: this.lastPersistError,
          at: this.lastPersistErrorAt,
        })
      } catch {
        /* logging must not break persistence fallback */
      }
    } finally {
      try {
        fs.rmSync(tmp, { force: true })
      } catch {
        /* best effort */
      }
    }
  }

  private appendStructured(event: Record<string, unknown>): void {
    try {
      fs.mkdirSync(path.dirname(this.eventsFile), { recursive: true })
      this.rotateEvents()
      fs.appendFileSync(this.eventsFile, JSON.stringify(event) + '\n', 'utf8')
    } catch (e) {
      this.eventAppendFailures++
      this.lastEventAppendError = e instanceof Error ? e.message : String(e)
      try {
        this.logger?.error('job_store_event_append_failed', {
          type: event.type,
          jobId: event.jobId,
          error: this.lastEventAppendError,
          at: this.now(),
        })
      } catch {
        /* logging must not break event appends */
      }
    }
  }

  private appendEvent(jobId: string, event: JobEvent): void {
    try {
      fs.mkdirSync(path.dirname(this.eventsFile), { recursive: true })
      this.rotateEvents()
      fs.appendFileSync(this.eventsFile, JSON.stringify({ jobId, event }) + '\n', 'utf8')
    } catch (e) {
      this.eventAppendFailures++
      this.lastEventAppendError = e instanceof Error ? e.message : String(e)
      try {
        this.logger?.error('job_store_event_append_failed', {
          jobId,
          error: this.lastEventAppendError,
          at: this.now(),
        })
      } catch {
        /* logging must not break transitions */
      }
    }
  }

  private rotateEvents(): void {
    try {
      const size = fs.statSync(this.eventsFile).size
      if (size < this.eventsMaxBytes) return
      const rotated = this.eventsFile + '.1'
      fs.rmSync(rotated, { force: true })
      fs.renameSync(this.eventsFile, rotated)
    } catch (e) {
      if (isRecord(e) && (e as { code?: string }).code === 'ENOENT') return
      this.eventAppendFailures++
      this.lastEventAppendError = e instanceof Error ? e.message : String(e)
      try {
        this.logger?.error('job_store_event_rotate_failed', {
          eventsFile: this.eventsFile,
          error: this.lastEventAppendError,
          at: this.now(),
        })
      } catch {
        /* logging must not break transitions */
      }
    }
  }
}

export function snapshot(record: JobRecord): JobRecord {
  return JSON.parse(JSON.stringify(record)) as JobRecord
}

export function tailText(value: string, limit: number): string {
  return value.length > limit ? value.slice(-limit) : value
}

export { TERMINAL_STATES }
