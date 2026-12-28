// Job model: one state machine for queued, render and headless work.
//
// This module owns the persisted job shape and the transition table. It is a
// pure module: `transition()` never reads the clock, never mutates its input and
// never persists. `JobStore` applies the returned record/event.
import type { AvailabilityFailure } from '../../core/availability.js'
import type { JobOwner } from '../../core/sessions/job-owner.js'

export type JobKind = 'render' | 'headless'
export type JobState = 'queued' | 'assigned' | 'running' | 'completed' | 'failed' | 'canceled'
export type JobSlot = 'gpu' | 'cpu'

export const JOB_STATES: readonly JobState[] = [
  'queued',
  'assigned',
  'running',
  'completed',
  'failed',
  'canceled',
]

export const TERMINAL_STATES: readonly JobState[] = ['completed', 'failed', 'canceled']

export const TRANSITION_TABLE: Readonly<Record<JobState, readonly JobState[]>> = {
  queued: ['assigned', 'canceled'],
  assigned: ['running', 'failed', 'canceled'],
  running: ['completed', 'failed', 'canceled'],
  completed: [],
  failed: [],
  canceled: [],
}

export interface JobEvent {
  at: number
  from: JobState | null
  to: JobState
  slot: JobSlot | null
  pid: number | null
  reason: string
}

export interface JobDecision {
  /** Why this job is (or is not yet) on a slot. */
  outcome: 'admitted' | 'waiting'
  reason: 'fifo' | 'priority' | 'quota' | 'capacity' | 'virtual_gui'
  detail: string
}

export interface JobLogs {
  stdout: string
  stderr: string
}

export interface JobTrace {
  requestId?: string
  hostId?: string
  sessionId?: string
  agentId?: string
  agentRole?: string
  parentAgentId?: string
  callId?: string
  turnId?: string
  submittedAt: number
}

export interface JobDiagnosticError {
  message: string
  code?: string
  at: number
}

/** Render-pass cache receipt attached to a job result. Metadata only, never pixels. */
export interface JobCacheReceipt {
  hit?: boolean
  keys?: string[]
  key?: string
  entries?: number
  skipped?: string
  corrupt?: boolean
  reason?: string
  error?: string
}

export interface JobResult {
  exitCode: number | null
  signal: string | null
  ms: number
  parsed?: unknown
  cache?: JobCacheReceipt
}

export interface JobCacheState {
  keys: string[]
  frames: number[]
  /** Scene identity frozen at submit time: promotion stores it in the index. */
  scene: { path: string; size: number; mtimeMs: number }
  stagingDir: string
  userOutdir: string | null
  hit: boolean
  corrupt: boolean
}

/** Persisted job shape. Handles and timers are never part of this record. */
export interface JobRecord {
  id: string
  kind: JobKind
  params: Record<string, unknown>
  state: JobState
  priority: number
  slot: JobSlot | null
  owner: JobOwner
  createdAt: number
  updatedAt: number
  assignedAt: number | null
  startedAt: number | null
  finishedAt: number | null
  pid: number | null
  decision: JobDecision | null
  result: JobResult | null
  artifacts: string[]
  logs: JobLogs
  logsMeta?: Record<string, unknown>
  error: AvailabilityFailure | null
  events: JobEvent[]
  /** Temp working directory owned by the executor; removed on finish/restore. */
  tempDir?: string | null
  /** Render-pass cache state; absent when the job is not cacheable. */
  cache?: JobCacheState
  /** Imported legacy ledger row: queryable, never enters cancel/promote writes. */
  readOnly?: boolean
  /** Submission correlation snapshot (optional; legacy records stay readable). */
  trace?: JobTrace
  /** Last promote/cache failure retained on the record. */
  promoteError?: JobDiagnosticError
  /** Last cleanup/storage diagnostic failure retained on the record. */
  storageError?: JobDiagnosticError
  lastErrorAt?: number | null
}

export interface JobExecutionResult {
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  artifacts?: string[]
  parsed?: unknown
  error?: AvailabilityFailure
  stdoutCapture?: unknown
  stderrCapture?: unknown
  logCaptureFailures?: unknown
}

export interface JobHandle {
  pid: number | null
  done: Promise<JobExecutionResult>
  /** Terminate the process tree and resolve only once it is gone. */
  cancel: () => Promise<void>
  /** Executor-owned temp directory (headless script staging). */
  tempDir?: string | null
}

export interface JobExecutor {
  start: (job: JobRecord) => JobHandle
}

export interface QueueCapacity {
  pending: number
  gpu: number
  cpu: number
  ownerQuota: number
}

export const DEFAULT_CAPACITY: QueueCapacity = { pending: 64, gpu: 1, cpu: 2, ownerQuota: 8 }

/**
 * Per-transition metadata. `slot`/`pid` default to the record's current values;
 * `null` clears them (cancel, finish, restore). `reason` is stored on the event.
 */
export interface TransitionMeta {
  reason: string
  slot?: JobSlot | null
  pid?: number | null
}

/**
 * `at` is supplied by the caller so the transition stays pure. `restore` is the
 * single startup-recovery context: only `assigned|running -> failed`, it forces
 * the reason to `gateway_restart` and clears slot/pid/tempDir.
 */
export interface TransitionContext {
  at: number
  restore?: 'gateway_restart'
}

export interface TransitionResult {
  record: JobRecord
  event: JobEvent
}

export function isTerminalState(state: JobState): boolean {
  return (TERMINAL_STATES as readonly string[]).includes(state)
}

export function canTransition(from: JobState, to: JobState): boolean {
  return (TRANSITION_TABLE[from] as readonly string[]).includes(to)
}

/**
 * Apply one state transition on a copy. Legal edge -> `{ record, event }`;
 * illegal edge or a state that is already terminal -> `null`. The input record
 * and its event list are never changed.
 */
export function transition(
  record: JobRecord,
  to: JobState,
  meta: TransitionMeta,
  ctx: TransitionContext,
): TransitionResult | null {
  const from = record.state
  if (!canTransition(from, to)) return null
  const restore = ctx.restore === 'gateway_restart'
  if (restore) {
    // Startup recovery is not a generic fail: it is exactly the persisted
    // assigned/running rows that lost their process.
    if (to !== 'failed' || (from !== 'assigned' && from !== 'running')) return null
  }
  const slot = restore ? null : meta.slot === undefined ? record.slot : meta.slot
  const pid = restore ? null : meta.pid === undefined ? record.pid : meta.pid
  const reason = restore ? 'gateway_restart' : meta.reason
  const next: JobRecord = {
    ...record,
    state: to,
    slot,
    pid,
    updatedAt: ctx.at,
    ...(restore ? { tempDir: null } : {}),
  }
  return {
    record: next,
    event: { at: ctx.at, from, to, slot, pid, reason },
  }
}
