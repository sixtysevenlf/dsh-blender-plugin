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
import { winToWsl, wslToWin } from '../../config/platform.js'
import { pidAlive } from '../../core/evidence.js'
import { reconcileLedger } from '../../execution/ledger/recover.js'
import { homePath } from '../../home.js'
import type { LegacyMigration } from '../../home.js'
import { migrateLegacyFile } from '../../home.js'
import { availabilityFailure } from '../../core/availability.js'
import type { AvailabilityFailure } from '../../core/availability.js'
import { canManageJob } from '../../core/sessions/job-owner.js'
import type { CallerIdentity } from '../../core/sessions/types.js'
import {
  TERMINAL_STATES,
  isTerminalState,
  transition,
} from './model.js'
import type {
  JobEvent,
  JobKind,
  JobRecord,
  JobState,
  TransitionContext,
  TransitionMeta,
} from './model.js'

export const SNAPSHOT_SCHEMA = 2
export const MAX_JOBS = 200
export const MAX_EVENTS_PER_JOB = 50
export const LOG_CAP = 65536
export const EVENTS_MAX_BYTES = 8 * 1024 * 1024
export const LEGACY_QUEUE_MARKER = '.legacy-queue-v1'
export const LEGACY_LEDGER_MARKER = '.legacy-import-v1'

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
export function migrateLegacyQueueState(target: string): LegacyMigration[] {
  const out: LegacyMigration[] = []
  if (fs.existsSync(target)) return out
  for (const dir of legacyWorkDirs()) {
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
    error: isRecord(value.error) ? (value.error as unknown as JobRecord['error']) : null,
    events: Array.isArray(value.events)
      ? (value.events.filter((x) => isRecord(x)) as unknown as JobRecord['events'])
      : [],
    ...(tempDir ? { tempDir } : {}),
    ...(cache ? { cache } : {}),
  }
}

const LEGACY_OWNER: JobRecord['owner'] = {
  hostId: 'legacy',
  dshSessionId: 'legacy',
  agentId: 'legacy',
}

function ledgerState(value: unknown): JobState {
  const state = String(value || '')
  if (STATES.includes(state)) return state as JobState
  if (state === 'done' || state === 'ok' || state === 'pass') return 'completed'
  return 'failed'
}

function ledgerRecord(row: Record<string, unknown>): JobRecord | null {
  const id = text(row.id)
  if (!id) return null
  const kind: JobKind = row.kind === 'render' ? 'render' : 'headless'
  const owner = ownerRow(row.owner) || LEGACY_OWNER
  const createdAt = num(row.createdAt ?? row.startedAt ?? row.at)
  const logs = isRecord(row.logs) ? row.logs : null
  const result = isRecord(row.result) ? row.result : null
  const error = isRecord(row.error) ? (row.error as unknown as AvailabilityFailure) : null
  const state = ledgerState(row.status ?? row.state)
  const exitCode = numOrNull(row.exitCode ?? result?.exitCode)
  const resultShape =
    exitCode !== null || num(row.ms) > 0
      ? {
          exitCode,
          signal: text(row.signal) || null,
          ms: num(row.ms),
        }
      : null
  return {
    id,
    kind,
    readOnly: true,
    params: isRecord(row.params) ? row.params : { kind },
    state,
    priority: Math.max(-100, Math.min(100, Math.trunc(num(row.priority)))),
    slot: null,
    owner,
    createdAt,
    updatedAt: num(row.updatedAt ?? row.at ?? createdAt),
    assignedAt: numOrNull(row.assignedAt ?? row.startedAt),
    startedAt: numOrNull(row.startedAt),
    finishedAt: numOrNull(row.finishedAt) ?? (state === 'running' ? null : numOrNull(row.at)),
    pid: state === 'running' ? numOrNull(row.pid) : null,
    decision: null,
    result: resultShape,
    artifacts: Array.isArray(row.artifacts)
      ? row.artifacts.filter((x): x is string => typeof x === 'string')
      : [],
    logs: {
      stdout: logs ? text(logs.stdout) : text(row.stdout),
      stderr: logs ? text(logs.stderr) : text(row.stderr),
    },
    error,
    events: [],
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
  private readonly ledgerFile: string
  private readonly queueMarker: string
  private readonly ledgerMarker: string
  private readonly now: () => number
  private readonly newIdFactory: () => string
  private readonly logCap: number
  private readonly maxJobs: number
  private readonly maxEventsPerJob: number
  private readonly eventsMaxBytes: number
  private cancelRunning?: (record: JobRecord) => Promise<RunningCancelOutcome>
  private readonly records = new Map<string, JobRecord>()
  private loaded = false
  private closed = false

  constructor(opts: JobStoreOptions = {}) {
    this.homeDir = opts.homeDir || homePath()
    this.queueFile = opts.queueFile || defaultQueueFile()
    this.eventsFile = path.join(path.dirname(this.queueFile), 'events.jsonl')
    this.ledgerFile = path.join(this.homeDir, 'jobs', 'index.jsonl')
    this.queueMarker = path.join(path.dirname(this.queueFile), LEGACY_QUEUE_MARKER)
    this.ledgerMarker = path.join(path.dirname(this.queueFile), LEGACY_LEDGER_MARKER)
    this.now = opts.now || (() => Date.now())
    this.newIdFactory = opts.id || (() => 'job-' + randomUUID())
    this.logCap = Math.max(1, opts.logCap ?? LOG_CAP)
    this.maxJobs = Math.max(1, opts.maxJobs ?? MAX_JOBS)
    this.maxEventsPerJob = Math.max(1, opts.maxEventsPerJob ?? MAX_EVENTS_PER_JOB)
    this.eventsMaxBytes = Math.max(1, opts.eventsMaxBytes ?? EVENTS_MAX_BYTES)
    this.cancelRunning = opts.cancelRunning
    this.loadNow()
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
    if (this.records.has(record.id))
      throw new Error('job store already has id ' + record.id)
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
    this.trim()
    this.persist()
    return snapshot(next)
  }

  async cancel(id: string, caller: CallerIdentity): Promise<JobRecord> {
    const current = this.records.get(id)
    if (!current) throw new Error('unknown job id ' + id)
    const decision = canManageJob(caller, current.owner)
    if (!decision.allowed)
      throw new Error('job_ownership_denied: cannot cancel job ' + id)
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
    const terminal = this.applyTransition(
      id,
      killError ? 'failed' : 'canceled',
      {
        reason: killError ? 'cancel_timeout' : 'cancel requested by caller',
        slot: null,
        pid: null,
      },
    )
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
    const imported = this.importLedger()
    this.trim()
    if (imported) this.persist()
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
    const legacy = parsed.schema !== SNAPSHOT_SCHEMA
    let changed = false
    for (const item of parsed.jobs) {
      const row = sanitizeRow(item)
      if (!row) continue
      const restored = legacy ? this.restoreLegacyRow(row) : row
      if (restored !== row) changed = true
      if (!this.records.has(restored.id)) this.records.set(restored.id, this.normalize(restored))
    }
    if (legacy) {
      this.touch(this.queueMarker)
      changed = true
    }
    if (changed) this.persist()
  }

  /** v1 rows: assigned/running lost their process; terminal/queued rows survive. */
  private restoreLegacyRow(row: JobRecord): JobRecord {
    if (row.state !== 'assigned' && row.state !== 'running') return row
    const at = this.now()
    const result = transition(
      row,
      'failed',
      { reason: 'gateway_restart' },
      { at, restore: 'gateway_restart' },
    )
    if (!result) return row
    return {
      ...result.record,
      error: failureForRestart(),
      finishedAt: at,
      events: [...row.events, result.event].slice(-this.maxEventsPerJob),
    }
  }

  private importLedger(): boolean {
    if (fs.existsSync(this.ledgerMarker)) return false
    let raw = ''
    try {
      raw = fs.readFileSync(this.ledgerFile, 'utf8')
    } catch {
      // No legacy ledger: still mark the import done, otherwise a later append
      // by an old version would be imported as if it were current data.
    }
    const byId = new Map<string, Record<string, unknown>>()
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        const row: unknown = JSON.parse(line)
        if (!isRecord(row) || !text(row.id)) continue
        byId.set(text(row.id), Object.assign(byId.get(text(row.id)) || {}, row))
      } catch {
        /* half-written ledger line: skip */
      }
    }
    for (const row of byId.values()) {
      const reconciled =
        reconcileLedger(row, { winToWsl, wslToWin }, pidAlive) || row
      const record = ledgerRecord(reconciled)
      if (!record || this.records.has(record.id)) continue
      if (String(reconciled.status || '') === 'stale') {
        record.error = failureForRestart()
        record.finishedAt = this.now()
      }
      this.records.set(record.id, this.normalize(record))
    }
    this.touch(this.ledgerMarker)
    return true
  }

  private quarantine(): void {
    try {
      fs.renameSync(this.queueFile, this.queueFile + '.corrupt-' + String(this.now()))
    } catch {
      /* quarantine is best effort */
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
    fs.mkdirSync(dir, { recursive: true })
    const tmp = this.queueFile + '.tmp-' + String(process.pid) + '-' + randomUUID()
    const body =
      JSON.stringify({ schema: SNAPSHOT_SCHEMA, jobs: this.snapshot() }, null, 2) + '\n'
    try {
      fs.writeFileSync(tmp, body, 'utf8')
      fs.renameSync(tmp, this.queueFile)
    } finally {
      try {
        fs.rmSync(tmp, { force: true })
      } catch {
        /* the rename already consumed it */
      }
    }
  }

  private appendEvent(jobId: string, event: JobEvent): void {
    try {
      fs.mkdirSync(path.dirname(this.eventsFile), { recursive: true })
      this.rotateEvents()
      fs.appendFileSync(this.eventsFile, JSON.stringify({ jobId, event }) + '\n', 'utf8')
    } catch {
      // The in-memory transition is authoritative; a broken log disk must not
      // turn a successful state change into a failed job.
    }
  }

  private rotateEvents(): void {
    try {
      const size = fs.statSync(this.eventsFile).size
      if (size < this.eventsMaxBytes) return
      const rotated = this.eventsFile + '.1'
      fs.rmSync(rotated, { force: true })
      fs.renameSync(this.eventsFile, rotated)
    } catch {
      /* missing file: nothing to rotate */
    }
  }

  private touch(file: string): void {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, '', 'utf8')
    } catch {
      /* marker is an optimization; import stays idempotent by id */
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
