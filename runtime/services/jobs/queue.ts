// JobQueue: admission, execution and render-cache promotion over one JobStore.
//
// Capacity, owner quota, priority/FIFO and the render-cache plan/hit/promote
// behavior are the pre-change behavior. The difference is ownership: this class
// never keeps a job array, and it never writes a terminal state that the store
// rejected (cancel wins over a late finish/promote).
import fs from 'node:fs'
import { availabilityFailure } from '../../core/availability.js'
import type { AvailabilityFailure } from '../../core/availability.js'
import type { CallerIdentity } from '../../core/sessions/types.js'
import {
  canManageJob,
  jobOwnerFromCaller,
  jobPermissionFailure,
} from '../../core/sessions/job-owner.js'
import type { JobManageAction } from '../../core/sessions/job-owner.js'
import { JobStore, failureForRestart, failureForShutdown, snapshot, tailText } from './store.js'
import type { JobListFilter, JobStoreApi } from './store.js'
import { isTerminalState } from './model.js'
import type {
  JobCacheState,
  JobDecision,
  JobExecutor,
  JobHandle,
  JobKind,
  JobRecord,
  JobSlot,
  JobState,
  JobTrace,
  QueueCapacity,
} from './model.js'
import { DEFAULT_CAPACITY } from './model.js'
import { snapshotObservationContext } from '#shared/observability/context.js'
import { isWorkerRpcError } from '../../execution/workers/api.js'
import type { EventLogger } from '#shared/observability/types.js'
import type { GatewayMetrics } from '../../core/observability/metrics.js'
import { parseResolution } from './executors/args.js'
import { planRenderCacheWithReason, RENDER_PASSES_MANIFEST_VERSION } from './cache.js'
import type { PromoteFrame, RenderCache, RenderCacheEntry, RenderCachePlan } from './cache.js'

const WAIT_DEFAULT_MS = 120000
const WAIT_MAX_MS = 600000
export const CANCEL_TIMEOUT_MS = 5000

export interface QueueOptions {
  executor: JobExecutor
  /** The store this queue writes through; normally one JobStore per App. */
  store: JobStoreApi
  capacity?: Partial<QueueCapacity>
  reservedGpu?: () => number
  now?: () => number
  /** Render-pass cache; null/absent keeps every submission on the old path. */
  renderCache?: RenderCache | null
  logger?: EventLogger
  gatewayMetrics?: GatewayMetrics
}

export interface CancelResult {
  job: JobRecord
  canceled: boolean
  alreadyFinished: boolean
}

export class QueueError extends Error {
  readonly failure: AvailabilityFailure
  constructor(failure: AvailabilityFailure) {
    super(failure.root_cause)
    this.name = 'QueueError'
    this.failure = failure
  }
}

function queueFailure(
  code: string,
  rootCause: string,
  fix: string,
  evidence: Record<string, unknown> = {},
): AvailabilityFailure {
  return availabilityFailure({
    stage: 'queue',
    code,
    rootCause,
    fix,
    fallback: { kind: 'unavailable', summary: rootCause },
    evidence,
  })
}

function clampPriority(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.max(-100, Math.min(100, Math.trunc(n)))
}

function terminalOf(state: JobState): boolean {
  return isTerminalState(state)
}

function fileSize(file: string): number {
  try {
    return fs.statSync(file).size
  } catch {
    return 0
  }
}

/** Render cache hit summary: the executor never wrote PASSES_DONE for a hit. */
function hitSummary(frames: PromoteFrame[], plan: RenderCachePlan, outdir: string | null): unknown {
  const passSet = plan.inputs[0]?.passSet ?? []
  return {
    ok: true,
    manifestVersion: RENDER_PASSES_MANIFEST_VERSION,
    passes: passSet,
    frames: frames.map((frame) => ({
      frame: frame.frame,
      manifest: frame.manifest,
      passes: Object.fromEntries(
        Object.entries(frame.passes).map(([name, file]) => [
          name,
          { path: file, bytes: fileSize(file) },
        ]),
      ),
      bytes: frame.artifacts.reduce((sum, file) => sum + fileSize(file), 0),
      degraded: [],
      requestedPasses: passSet,
    })),
    degradedFrames: [],
    outdir,
  }
}

/** After promotion the manifests moved: point the receipt at the final copies. */
function rewriteParsedFramePaths(parsed: unknown, frames: PromoteFrame[]): void {
  if (parsed === null || typeof parsed !== 'object') return
  const list = (parsed as { frames?: unknown }).frames
  if (!Array.isArray(list)) return
  const byFrame = new Map<number, PromoteFrame>()
  for (const frame of frames) byFrame.set(frame.frame, frame)
  for (const item of list) {
    if (item === null || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    const target = byFrame.get(Number(record.frame))
    if (!target) continue
    record.manifest = target.manifest
    const passes = record.passes
    if (passes === null || typeof passes !== 'object' || Array.isArray(passes)) continue
    for (const [name, meta] of Object.entries(passes as Record<string, unknown>)) {
      const finalPath = target.passes[name]
      if (!finalPath || meta === null || typeof meta !== 'object') continue
      ;(meta as Record<string, unknown>).path = finalPath
    }
  }
}

type Within<T> =
  | { ok: true; value: T }
  | { ok: false; timeout: true }
  | { ok: false; timeout: false; error: unknown }

async function within<T>(promise: Promise<T>, ms: number): Promise<Within<T>> {
  let timer: NodeJS.Timeout | null = null
  const timeout = new Promise<Within<T>>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, timeout: true }), ms)
  })
  try {
    return await Promise.race([promise.then((value): Within<T> => ({ ok: true, value })), timeout])
  } catch (error) {
    return { ok: false, timeout: false, error }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function traceFields(trace: JobTrace | undefined): Record<string, unknown> {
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

function buildJobTrace(caller: CallerIdentity & { parentAgentId?: string }, now: number): JobTrace {
  const ctx = snapshotObservationContext()
  const trace: JobTrace = { submittedAt: now }
  const set = (key: keyof Omit<JobTrace, 'submittedAt'>, value: unknown): void => {
    if (typeof value === 'string' && value) trace[key] = value
  }
  set('requestId', ctx?.requestId)
  set('hostId', ctx?.hostId ?? caller.hostId)
  set('sessionId', ctx?.sessionId ?? caller.dshSessionId)
  set('agentId', ctx?.agentId ?? caller.agentId)
  set('agentRole', ctx?.agentRole)
  set('parentAgentId', ctx?.parentAgentId ?? caller.parentAgentId)
  set('callId', ctx?.callId)
  set('turnId', ctx?.turnId)
  return trace
}

export interface JobQueueStats {
  queued: number
  assigned: number
  running: number
  completed: number
  failed: number
  canceled: number
  capacity: QueueCapacity
  oldestQueuedAt: number | null
  oldestRunningAt: number | null
  lastProgressAt: number
  promoteFailures: number
}

export interface CreateJobQueueOptions extends QueueOptions {
  logger?: EventLogger
  clock?: () => number
}

/** Composition-root helper: inject logger/clock into the single JobQueue. */
function workerRpcJobFailure(job: JobRecord, error: unknown): AvailabilityFailure {
  const rpc = isWorkerRpcError(error) ? error : null
  const timeout = !!(rpc && (rpc.timedOut || rpc.rpcReason === 'worker_timeout'))
  const evidence = rpc
    ? { jobId: job.id, ...rpc.evidence() }
    : { jobId: job.id, message: errorText(error) }
  return availabilityFailure({
    stage: job.kind === 'render' ? 'render' : 'spawn',
    code: timeout ? 'job_timeout' : 'job_execution_failed',
    rootCause: errorText(error),
    fix: timeout
      ? 'The worker did not answer in time; reduce the workload or raise the timeout, then retry.'
      : 'Read the worker RPC evidence and logs, fix the reported cause, then resubmit.',
    fallback: {
      kind: 'unavailable',
      summary: timeout ? 'retry with a larger timeout' : 'resubmit the job',
    },
    evidence,
  })
}

export function createJobQueue(options: CreateJobQueueOptions): JobQueue {
  const { logger, clock, ...rest } = options
  return new JobQueue({
    ...rest,
    ...(clock ? { now: clock } : {}),
    ...(logger ? { logger } : {}),
  })
}

// ── admission policy ──────────────────────────────────────────────────────────
export function slotFor(kind: JobKind, params: Record<string, unknown>): JobSlot {
  if (kind === 'render') return 'gpu'
  return params.gpu === true ? 'gpu' : 'cpu'
}

export function pendingCount(jobs: JobRecord[]): number {
  return jobs.filter((j) => j.state === 'queued' || j.state === 'assigned' || j.state === 'running')
    .length
}

export function slotUse(jobs: JobRecord[], slot: JobSlot): number {
  return jobs.filter((j) => j.slot === slot && !terminalOf(j.state)).length
}

export function ownerKeyOf(job: JobRecord): string {
  return [job.owner.hostId, job.owner.dshSessionId, job.owner.agentId].join('\u0000')
}

function ownerUse(jobs: JobRecord[], ownerKey: string): number {
  return jobs.filter(
    (j) => (j.state === 'assigned' || j.state === 'running') && ownerKeyOf(j) === ownerKey,
  ).length
}

function canUseSlot(
  job: JobRecord,
  jobs: JobRecord[],
  capacity: QueueCapacity,
  reservedGpu: number,
): boolean {
  const slot = slotFor(job.kind, job.params)
  if (slot === 'gpu') return slotUse(jobs, 'gpu') < Math.max(0, capacity.gpu - reservedGpu)
  return slotUse(jobs, 'cpu') < capacity.cpu
}

function waiting(reason: JobDecision['reason'], detail: string): JobDecision {
  return { outcome: 'waiting', reason, detail }
}

function nextAdmission(
  jobs: JobRecord[],
  capacity: QueueCapacity,
  reservedGpu = 0,
): { job: JobRecord | null; decision: JobDecision } {
  const queued = jobs
    .map((job, index) => ({ job, index }))
    .filter((x) => x.job.state === 'queued')
    .sort(
      (a, b) =>
        b.job.priority - a.job.priority || a.job.createdAt - b.job.createdAt || a.index - b.index,
    )
  if (queued.length === 0) return { job: null, decision: waiting('capacity', 'no queued jobs') }
  const fifoHead = queued.reduce((best, row) =>
    row.job.createdAt < best.job.createdAt ||
    (row.job.createdAt === best.job.createdAt && row.index < best.index)
      ? row
      : best,
  )
  let blocked: JobDecision | null = null
  for (const row of queued) {
    const job = row.job
    if (ownerUse(jobs, ownerKeyOf(job)) >= capacity.ownerQuota) {
      blocked = blocked || waiting('quota', 'owner quota is full')
      continue
    }
    if (!canUseSlot(job, jobs, capacity, reservedGpu)) {
      const reason: JobDecision['reason'] =
        reservedGpu > 0 && slotFor(job.kind, job.params) === 'gpu' ? 'virtual_gui' : 'capacity'
      blocked = blocked || waiting(reason, 'target slot is busy')
      continue
    }
    return {
      job,
      decision: {
        outcome: 'admitted',
        reason: row === fifoHead ? 'fifo' : 'priority',
        detail: job.slot + ' slot admitted',
      },
    }
  }
  return {
    job: null,
    decision: blocked || waiting('capacity', 'no queued job fits the current slots'),
  }
}

function explainWaiting(
  job: JobRecord,
  jobs: JobRecord[],
  capacity: QueueCapacity,
  reservedGpu: number,
): JobDecision {
  if (job.state !== 'queued') return job.decision || waiting('capacity', 'job is not queued')
  if (ownerUse(jobs, ownerKeyOf(job)) >= capacity.ownerQuota)
    return waiting('quota', 'owner quota is full')
  if (!canUseSlot(job, jobs, capacity, reservedGpu))
    return waiting(
      reservedGpu > 0 && slotFor(job.kind, job.params) === 'gpu' ? 'virtual_gui' : 'capacity',
      'target slot is busy',
    )
  return waiting('fifo', 'waiting for an earlier job at the same priority')
}

function isCallerIdentity(value: unknown): value is CallerIdentity {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    typeof v.hostId === 'string' &&
    typeof v.dshSessionId === 'string' &&
    typeof v.agentId === 'string'
  )
}

export class JobQueue {
  private readonly store: JobStoreApi
  private readonly executor: JobExecutor
  private readonly capacity: QueueCapacity
  private readonly reservedGpu: () => number
  private readonly now: () => number
  private readonly renderCache: RenderCache | null
  private readonly logger?: EventLogger
  private readonly gatewayMetrics?: GatewayMetrics
  private readonly handles = new Map<string, JobHandle>()
  /** Why a pass render bypassed the cache (too many frames); reported on finish. */
  private readonly cacheSkips = new Map<string, string>()
  /** Cancel intent: a late finish/promote result must be discarded. */
  private readonly canceling = new Set<string>()
  private closed = false
  private lastProgressAt = 0
  private promoteFailures = 0

  constructor(opts: QueueOptions) {
    this.executor = opts.executor
    this.store = opts.store
    this.capacity = { ...DEFAULT_CAPACITY, ...opts.capacity }
    this.reservedGpu = opts.reservedGpu || (() => 0)
    this.now = opts.now || (() => Date.now())
    this.renderCache = opts.renderCache ?? null
    this.logger = opts.logger
    this.gatewayMetrics = opts.gatewayMetrics
    this.lastProgressAt = this.now()
    if (this.renderCache) {
      try {
        this.renderCache.startupCleanup()
      } catch {
        /* a broken cache must never block the queue */
      }
    }
    if (this.store instanceof JobStore)
      this.store.setCancelHandler((record) => this.cancelProcess(record))
    this.restore()
    this.pump()
  }

  /** The queue owns handles; the store only owns records. */
  private restore(): void {
    const loaded = this.store.snapshot()
    let dirty = false
    for (const job of loaded) {
      if (job.state !== 'assigned' && job.state !== 'running') continue
      this.discardRuntime(job)
      const restored = this.store.applyTransition(
        job.id,
        'failed',
        { reason: 'gateway_restart' },
        { restore: 'gateway_restart' },
      )
      if (!restored) continue
      this.store.update(job.id, (record) => ({ ...record, error: failureForRestart() }))
      dirty = true
    }
    if (dirty) this.pump()
  }

  submit(caller: CallerIdentity, input: Record<string, unknown>): JobRecord {
    const kind = this.validateSubmit(input)
    const id = this.store.newId()
    const now = this.now()
    const trace = buildJobTrace(caller, now)
    try {
      this.gatewayMetrics?.recordJobSubmitted(kind)
    } catch {
      /* metrics must not break submission */
    }
    const cached = this.cacheFor(id, kind, input, caller, now, trace)
    if (cached.hit) {
      this.store.put(cached.hit)
      this.touch(now)
      this.emitSubmitted(cached.hit)
      this.emitCacheHitFinished(cached.hit)
      this.pump()
      return this.store.get(id) as JobRecord
    }
    if (pendingCount(this.store.snapshot()) >= this.capacity.pending) {
      throw new QueueError(
        queueFailure(
          'QUEUE_FULL',
          'The job queue is full.',
          'Wait for a running job to finish, or raise the documented pending limit.',
          { pending: pendingCount(this.store.snapshot()), limit: this.capacity.pending },
        ),
      )
    }
    const job = this.newQueuedJob(id, kind, input, caller, now, trace)
    if (cached.state) {
      job.cache = cached.state
      job.params.outdir = cached.state.stagingDir
    } else if (cached.skip) {
      this.cacheSkips.set(job.id, cached.skip)
    }
    this.store.put(job)
    this.touch(now)
    this.emitSubmitted(job)
    this.pump()
    return this.store.get(id) as JobRecord
  }

  private touch(at = this.now()): void {
    this.lastProgressAt = at
  }

  private emitSubmitted(job: JobRecord): void {
    const fields = {
      type: 'job_submitted',
      jobId: job.id,
      kind: job.kind,
      queuedAt: job.createdAt,
      at: job.createdAt,
      ...traceFields(job.trace),
    }
    try {
      this.logger?.info('job_submitted', fields)
    } catch {
      /* logging must not break submission */
    }
    this.store.recordLifecycleEvent?.(fields)
    const stateFields = {
      type: 'job_state',
      jobId: job.id,
      kind: job.kind,
      state: job.state,
      from: null,
      to: job.state,
      at: job.createdAt,
      reason: job.state === 'queued' ? 'submitted' : 'render cache hit',
      ...traceFields(job.trace),
    }
    try {
      this.logger?.info('job_state', stateFields)
    } catch {
      /* logging must not break submission */
    }
    this.store.recordLifecycleEvent?.(stateFields)
  }

  private emitCacheHitFinished(job: JobRecord): void {
    const fields = {
      type: 'job_finished',
      jobId: job.id,
      kind: job.kind,
      state: job.state,
      outcome: 'completed',
      exitCode: job.result?.exitCode ?? 0,
      errorCode: null,
      durationMs: 0,
      queueWaitMs: 0,
      at: job.finishedAt ?? this.now(),
      ...traceFields(job.trace),
    }
    try {
      this.logger?.info('job_finished', fields)
    } catch {
      /* logging must not break submission */
    }
    this.store.recordLifecycleEvent?.(fields)
  }

  private validateSubmit(input: Record<string, unknown>): JobKind {
    if (this.closed)
      throw new QueueError(
        queueFailure(
          'queue_closed',
          'The Gateway is shutting down and no longer accepts jobs.',
          'Wait for the Gateway to restart, then submit again.',
        ),
      )
    const kind = input.kind === 'render' || input.kind === 'headless' ? input.kind : null
    if (!kind)
      throw new QueueError(
        queueFailure(
          'queue_invalid_kind',
          'kind must be render or headless',
          'Pass kind=render or kind=headless.',
        ),
      )
    if (kind === 'render' && (input.script !== undefined || input.script_file !== undefined))
      throw new QueueError(
        queueFailure(
          'queue_render_script',
          'render does not execute Python scripts',
          'Use kind=headless for a script.',
        ),
      )
    return kind
  }

  private cacheFor(
    id: string,
    kind: JobKind,
    input: Record<string, unknown>,
    caller: CallerIdentity,
    now: number,
    trace?: JobTrace,
  ): { hit: JobRecord | null; state: JobCacheState | null; skip: string | null } {
    // An unusable resolution goes to the executor to be rejected, never to a cache hit.
    if (!this.renderCache || kind !== 'render' || parseResolution(input.resolution) === false)
      return { hit: null, state: null, skip: null }
    const planned = planRenderCacheWithReason({ ...input })
    if (!planned.plan) return { hit: null, state: null, skip: planned.skipped }
    const cache = this.renderCache
    const looks = cache.lookupAll(planned.plan.inputs)
    if (looks.hit) {
      return {
        hit: this.buildCacheHitJob(
          id,
          kind,
          input,
          planned.plan,
          looks.entries,
          caller,
          cache,
          now,
          trace,
        ),
        state: null,
        skip: null,
      }
    }
    return {
      hit: null,
      state: {
        keys: planned.plan.keys,
        frames: planned.plan.frames,
        scene: planned.plan.scene,
        stagingDir: cache.stagingDir(id),
        userOutdir:
          typeof input.outdir === 'string' && input.outdir.trim() ? String(input.outdir) : null,
        hit: false,
        corrupt: looks.corrupt,
      },
      skip: null,
    }
  }

  private newQueuedJob(
    id: string,
    kind: JobKind,
    input: Record<string, unknown>,
    caller: CallerIdentity,
    now: number,
    trace?: JobTrace,
  ): JobRecord {
    return {
      id,
      kind,
      ...(trace ? { trace } : {}),
      params: { ...input, kind },
      state: 'queued',
      priority: clampPriority(input.priority),
      slot: null,
      owner: jobOwnerFromCaller(caller),
      createdAt: now,
      updatedAt: now,
      assignedAt: null,
      startedAt: null,
      finishedAt: null,
      pid: null,
      decision: null,
      result: null,
      artifacts: [],
      logs: { stdout: '', stderr: '' },
      error: null,
      events: [{ at: now, from: null, to: 'queued', slot: null, pid: null, reason: 'submitted' }],
    }
  }

  private buildCacheHitJob(
    id: string,
    kind: JobKind,
    input: Record<string, unknown>,
    cachePlan: RenderCachePlan,
    entries: RenderCacheEntry[],
    caller: CallerIdentity,
    cache: RenderCache,
    now: number,
    trace?: JobTrace,
  ): JobRecord {
    const userOutdir =
      typeof input.outdir === 'string' && input.outdir.trim() ? String(input.outdir) : null
    const artifacts: string[] = []
    const frames: PromoteFrame[] = []
    for (const entry of entries) {
      const copied = userOutdir ? cache.materialize(entry, userOutdir) : null
      if (copied) {
        frames.push(copied)
        artifacts.push(...copied.artifacts)
      } else {
        artifacts.push(...entry.artifacts)
      }
    }
    const hitJob: JobRecord = {
      id,
      kind,
      ...(trace ? { trace } : {}),
      params: { ...input, kind },
      state: 'completed',
      priority: clampPriority(input.priority),
      slot: null,
      owner: jobOwnerFromCaller(caller),
      createdAt: now,
      updatedAt: now,
      assignedAt: null,
      startedAt: null,
      finishedAt: now,
      pid: null,
      decision: null,
      result: {
        exitCode: 0,
        signal: null,
        ms: 0,
        ...(frames.length > 0 ? { parsed: hitSummary(frames, cachePlan, userOutdir) } : {}),
        cache: { hit: true, keys: cachePlan.keys, entries: entries.length },
      },
      artifacts,
      logs: { stdout: '', stderr: '' },
      error: null,
      events: [
        { at: now, from: null, to: 'completed', slot: null, pid: null, reason: 'render cache hit' },
      ],
      cache: {
        keys: cachePlan.keys,
        frames: cachePlan.frames,
        scene: cachePlan.scene,
        stagingDir: '',
        userOutdir,
        hit: true,
        corrupt: false,
      },
    }
    if (!userOutdir && frames.length === 0)
      hitJob.artifacts = entries.flatMap((entry) => entry.artifacts)
    return hitJob
  }

  status(id: string): JobRecord | null
  status(caller: CallerIdentity, id: string): JobRecord | null
  status(callerOrId: string | CallerIdentity, maybeId?: string): JobRecord | null {
    const id = typeof callerOrId === 'string' ? callerOrId : String(maybeId || '')
    const job = this.store.get(id)
    if (!job) return null
    if (typeof callerOrId !== 'string') this.authorize(callerOrId, job, 'status')
    return job
  }

  async wait(
    caller: CallerIdentity,
    id: string,
    timeoutMs = WAIT_DEFAULT_MS,
  ): Promise<Record<string, unknown>> {
    const budget = Math.max(1000, Math.min(WAIT_MAX_MS, Number(timeoutMs) || WAIT_DEFAULT_MS))
    const t0 = Date.now()
    for (;;) {
      const job = this.store.get(id)
      if (!job)
        throw new QueueError(
          queueFailure(
            'queue_unknown_job',
            'No job has id ' + id,
            'Call op=list and use an existing jobId.',
          ),
        )
      this.authorize(caller, job, 'status')
      if (terminalOf(job.state)) return { job, waitedMs: Date.now() - t0, waitTimedOut: false }
      if (Date.now() - t0 >= budget) return { job, waitedMs: Date.now() - t0, waitTimedOut: true }
      await new Promise<void>((resolve) => setTimeout(resolve, 100))
    }
  }

  collect(caller: CallerIdentity, id: string, tail = 4000): Record<string, unknown> {
    const job = this.store.get(id)
    if (!job)
      throw new QueueError(
        queueFailure(
          'queue_unknown_job',
          'No job has id ' + id,
          'Call op=list and use an existing jobId.',
        ),
      )
    this.authorize(caller, job, 'collect')
    return {
      job: {
        ...job,
        logs: {
          stdout: tailText(job.logs.stdout, Math.max(0, Math.min(65536, Number(tail) || 4000))),
          stderr: tailText(job.logs.stderr, Math.max(0, Math.min(65536, Number(tail) || 4000))),
        },
      },
    }
  }

  async cancel(caller: CallerIdentity, id: string): Promise<CancelResult> {
    const before = this.store.get(id)
    if (!before)
      throw new QueueError(
        queueFailure(
          'queue_unknown_job',
          'No job has id ' + id,
          'Call op=list and use an existing jobId.',
        ),
      )
    this.authorize(caller, before, 'cancel')
    if (before.readOnly)
      throw new QueueError(
        queueFailure(
          'job_read_only',
          'Job ' + id + ' came from the legacy ledger and is read-only.',
          'Use status, collect, or list; legacy rows cannot be canceled.',
        ),
      )
    if (terminalOf(before.state)) return { job: before, canceled: false, alreadyFinished: true }
    this.canceling.add(id)
    try {
      const job = await this.store.cancel(id, caller)
      if (job.state === 'canceled') {
        try {
          const started = job.startedAt ?? job.assignedAt ?? job.createdAt
          this.gatewayMetrics?.recordJobFinished(
            job.kind,
            'canceled',
            Math.max(0, this.now() - started),
          )
        } catch {
          /* ignore */
        }
      }
      this.discardRuntime(job)
      return {
        job,
        canceled: job.state === 'canceled',
        alreadyFinished: false,
      }
    } finally {
      this.canceling.delete(id)
    }
  }

  list(filter?: JobListFilter): JobRecord[]
  list(caller: CallerIdentity, filter?: JobListFilter): JobRecord[]
  list(
    callerOrFilter: CallerIdentity | JobListFilter = {},
    maybeFilter: JobListFilter = {},
  ): JobRecord[] {
    const caller = isCallerIdentity(callerOrFilter) ? callerOrFilter : null
    const filter = caller ? maybeFilter : (callerOrFilter as JobListFilter)
    return this.store
      .list(filter)
      .filter((job) => !caller || canManageJob(caller, job.owner).allowed)
  }

  stats(): JobQueueStats {
    const jobs = this.store.snapshot()
    const count = (state: JobState): number => jobs.filter((job) => job.state === state).length
    const running = jobs.filter((job) => job.state === 'running')
    return {
      queued: count('queued'),
      assigned: count('assigned'),
      running: count('running'),
      completed: count('completed'),
      failed: count('failed'),
      canceled: count('canceled'),
      capacity: { ...this.capacity },
      oldestQueuedAt: this.oldestQueuedAt(jobs),
      oldestRunningAt:
        running.length === 0
          ? null
          : Math.min(...running.map((job) => job.startedAt ?? job.assignedAt ?? job.createdAt)),
      lastProgressAt: this.lastProgressAt,
      promoteFailures: this.promoteFailures,
    }
  }

  perf(): Record<string, unknown> {
    const jobs = this.store.snapshot()
    const byState: Record<string, number> = {}
    for (const state of ['queued', 'assigned', 'running', 'completed', 'failed', 'canceled'])
      byState[state] = jobs.filter((job) => job.state === state).length
    return {
      pending: pendingCount(jobs),
      byState,
      capacity: { ...this.capacity },
      slots: {
        gpu: {
          used: slotUse(jobs, 'gpu'),
          total: this.capacity.gpu,
          reserved: this.reservedGpu(),
        },
        cpu: { used: slotUse(jobs, 'cpu'), total: this.capacity.cpu },
      },
      oldestQueuedAt: this.oldestQueuedAt(jobs),
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    const jobs = this.store.snapshot()
    for (const job of jobs) {
      if (job.state !== 'assigned' && job.state !== 'running') continue
      this.canceling.add(job.id)
      const handle = this.handles.get(job.id)
      this.handles.delete(job.id)
      if (handle) {
        try {
          void handle.cancel().catch(() => undefined)
        } catch {
          /* cancellation is idempotent */
        }
      }
      this.discardRuntime(job)
      this.store.update(job.id, (record) => ({
        ...record,
        error: failureForShutdown(),
        pid: null,
        slot: null,
        tempDir: null,
      }))
      this.store.applyTransition(job.id, 'failed', {
        reason: 'gateway_shutdown',
        slot: null,
        pid: null,
      })
    }
    await this.store.close()
  }

  private oldestQueuedAt(jobs: JobRecord[]): number | null {
    const queued = jobs.filter((job) => job.state === 'queued')
    return queued.length === 0 ? null : Math.min(...queued.map((job) => job.createdAt))
  }

  private pump(): void {
    if (this.closed) return
    for (;;) {
      const jobs = this.store.snapshot()
      const admission = nextAdmission(jobs, this.capacity, this.reservedGpu())
      if (!admission.job) {
        this.recordWaiting(jobs)
        return
      }
      const job = admission.job
      const slot = slotFor(job.kind, job.params)
      this.store.update(job.id, (record) => ({ ...record, slot, decision: admission.decision }))
      const assigned = this.store.applyTransition(job.id, 'assigned', {
        reason: admission.decision.reason,
        slot,
      })
      // Cancel may have won between the snapshot and the write: drop this pass.
      if (!assigned) continue
      this.touch()
      this.start(assigned)
    }
  }

  private recordWaiting(jobs: JobRecord[]): void {
    const head = jobs
      .filter((job) => job.state === 'queued')
      .sort((a, b) => b.priority - a.priority || a.createdAt - b.createdAt)[0]
    if (!head) return
    const next = explainWaiting(head, jobs, this.capacity, this.reservedGpu())
    if (JSON.stringify(head.decision) === JSON.stringify(next)) return
    this.store.update(head.id, (record) => ({ ...record, decision: next }))
  }

  private start(job: JobRecord): void {
    let handle: JobHandle
    try {
      handle = this.executor.start(snapshot(job))
    } catch (e) {
      if (isWorkerRpcError(e)) {
        this.fail(job.id, workerRpcJobFailure(job, e))
        return
      }
      this.fail(
        job.id,
        availabilityFailure({
          stage: 'spawn',
          code: 'job_spawn_failed',
          rootCause: errorText(e),
          fix: 'Check the Blender executable and the submitted parameters, then retry.',
          fallback: { kind: 'unavailable', summary: 'retry the job' },
          evidence: { kind: job.kind, params: job.params },
        }),
      )
      return
    }
    this.handles.set(job.id, handle)
    this.store.update(job.id, (record) => ({
      ...record,
      pid: handle.pid,
      tempDir: handle.tempDir ?? null,
    }))
    const running = this.store.applyTransition(job.id, 'running', {
      reason: 'slot acquired',
      pid: handle.pid,
    })
    if (!running) {
      this.handles.delete(job.id)
      void handle.cancel().catch(() => undefined)
      return
    }
    void handle.done.then(
      (result) => this.finish(job.id, result),
      (error) =>
        this.fail(
          job.id,
          isWorkerRpcError(error)
            ? workerRpcJobFailure(job, error)
            : availabilityFailure({
                stage: job.kind === 'render' ? 'render' : 'spawn',
                code: 'job_execution_failed',
                rootCause: errorText(error),
                fix: 'Read the job logs, fix the reported cause, then resubmit.',
                fallback: { kind: 'unavailable', summary: 'resubmit the job' },
                evidence: { jobId: job.id },
              }),
        ),
    )
  }

  private finish(id: string, result: Awaited<JobHandle['done']>): void {
    const job = this.store.get(id)
    // A cancel is in flight: its terminal write owns the state, so the process
    // result is discarded instead of racing it.
    if (!job || terminalOf(job.state) || this.canceling.has(id)) return
    this.handles.delete(id)
    const current = this.store.get(id) as JobRecord
    const ms = Math.max(0, this.now() - (current.startedAt ?? current.assignedAt ?? this.now()))
    this.store.update(id, (record) => ({
      ...record,
      logs: { stdout: result.stdout, stderr: result.stderr },
      ...(result.stdoutCapture || result.stderrCapture || result.logCaptureFailures
        ? {
            logsMeta: {
              stdoutCapture: result.stdoutCapture || null,
              stderrCapture: result.stderrCapture || null,
              logCaptureFailures: result.logCaptureFailures || [],
            },
          }
        : {}),
      result: {
        exitCode: result.exitCode,
        signal: result.signal,
        ms,
        ...(result.parsed === undefined ? {} : { parsed: result.parsed }),
      },
      artifacts: result.artifacts || [],
      pid: null,
      slot: null,
      tempDir: null,
    }))
    if (result.error) {
      this.failWith(id, result.error, result.error.code)
      return
    }
    if (result.exitCode !== 0) {
      this.failWith(
        id,
        availabilityFailure({
          stage: job.kind === 'render' ? 'render' : 'spawn',
          code: 'job_exit_nonzero',
          rootCause: 'Blender exited with code ' + String(result.exitCode) + '.',
          fix: 'Read the job logs and fix the reported Blender error.',
          fallback: { kind: 'unavailable', summary: 'inspect logs then resubmit' },
          evidence: { exitCode: result.exitCode, signal: result.signal },
        }),
        'process exited nonzero',
      )
      return
    }
    this.attachCacheSkip(id)
    const cache = this.renderCache
    const state = this.store.get(id)?.cache
    if (!cache || !state) {
      this.complete(id, 'process exited 0')
      return
    }
    // Promotion is asynchronous; the terminal transition waits for it so a
    // waiter that sees `completed` also sees the final artifact locations.
    void this.promote(id)
      .then(() => {
        this.touch()
        this.complete(id, 'process exited 0')
      })
      .catch((error) => {
        const message = errorText(error)
        const code =
          error &&
          typeof error === 'object' &&
          typeof (error as { code?: unknown }).code === 'string'
            ? (error as { code: string }).code
            : undefined
        const at = this.now()
        this.promoteFailures++
        try {
          this.gatewayMetrics?.recordQueuePromoteFailure()
        } catch {
          /* ignore */
        }
        this.touch(at)
        const record = this.store.get(id)
        const diagnostic = { message: message.slice(0, 512), ...(code ? { code } : {}), at }
        this.store.update(id, (next) => ({
          ...next,
          promoteError: diagnostic,
          lastErrorAt: at,
          result: next.result
            ? {
                ...next.result,
                cache: {
                  hit: false,
                  keys: next.cache?.keys || [],
                  skipped: 'promote_failed',
                  reason: diagnostic.message,
                  error: diagnostic.message,
                  corrupt: false,
                },
              }
            : null,
        }))
        const fields = {
          type: 'job_promote_failed',
          jobId: id,
          kind: record?.kind ?? current.kind,
          errorCode: 'promote_failed',
          message: diagnostic.message,
          at,
          ...traceFields(record?.trace ?? current.trace),
        }
        try {
          this.logger?.error('job_promote_failed', fields)
        } catch {
          /* logging must not block completion */
        }
        this.store.recordLifecycleEvent?.(fields)
        this.complete(id, 'process exited 0')
      })
  }

  /** Terminal write that discards the result when cancel already won. */
  private complete(id: string, reason: string): void {
    if (this.canceling.has(id)) return
    const done = this.store.applyTransition(id, 'completed', {
      reason,
      slot: null,
      pid: null,
    })
    if (!done) return
    const record = this.store.get(id)
    try {
      const started = record?.startedAt ?? record?.assignedAt ?? record?.createdAt ?? this.now()
      this.gatewayMetrics?.recordJobFinished(
        record?.kind ?? 'unknown',
        'completed',
        Math.max(0, this.now() - started),
      )
    } catch {
      /* ignore */
    }
    this.touch()
    this.cacheSkips.delete(id)
    this.pump()
  }

  private failWith(id: string, failure: AvailabilityFailure, reason: string): void {
    const record = this.store.get(id)
    if (!record || terminalOf(record.state) || this.canceling.has(id)) return
    this.store.update(id, (job) => ({
      ...job,
      error: failure,
      pid: null,
      slot: null,
      tempDir: null,
    }))
    this.attachCacheFailure(record)
    const failed = this.store.applyTransition(id, 'failed', { reason, slot: null, pid: null })
    if (!failed) return
    try {
      const started = record.startedAt ?? record.assignedAt ?? record.createdAt
      this.gatewayMetrics?.recordJobFinished(
        record.kind,
        'failed',
        Math.max(0, this.now() - started),
      )
    } catch {
      /* ignore */
    }
    this.touch()
    this.cacheSkips.delete(id)
    this.pump()
  }

  private fail(id: string, failure: AvailabilityFailure): void {
    const record = this.store.get(id)
    if (!record || terminalOf(record.state)) return
    this.handles.delete(id)
    this.discardRuntime(record)
    this.failWith(id, failure, failure.code)
  }

  private attachCacheSkip(id: string): void {
    const skipped = this.cacheSkips.get(id)
    const job = this.store.get(id)
    if (!skipped || !job || job.cache || !job.result) return
    this.store.update(id, (record) => ({
      ...record,
      result: record.result
        ? { ...record.result, cache: { hit: false, keys: [], skipped, corrupt: false } }
        : null,
    }))
  }

  private attachCacheFailure(job: JobRecord): void {
    const cache = this.renderCache
    const state = job.cache
    if (!cache || !state) return
    cache.discardStaging(job.id)
    this.store.update(job.id, (record) => ({
      ...record,
      result: record.result
        ? {
            ...record.result,
            cache: { hit: false, keys: state.keys, corrupt: state.corrupt },
          }
        : null,
    }))
  }

  private async promote(id: string): Promise<void> {
    const cache = this.renderCache
    const job = this.store.get(id)
    const state = job?.cache
    if (!cache || !state) return
    const promoted = await cache.promoteJob({
      jobId: id,
      keys: state.keys,
      frames: state.frames,
      scene: state.scene,
      userOutdir: state.userOutdir,
    })
    const current = this.store.get(id)
    if (!current || terminalOf(current.state) || this.canceling.has(id)) return
    this.store.update(id, (record) => {
      const artifacts =
        promoted.artifacts.length > 0
          ? promoted.artifacts
          : record.artifacts.filter(
              (file) => !file.startsWith(state.stagingDir) || fs.existsSync(file),
            )
      if (record.result && promoted.frames.length > 0)
        rewriteParsedFramePaths(record.result.parsed, promoted.frames)
      return {
        ...record,
        artifacts,
        result: record.result
          ? {
              ...record.result,
              cache: {
                hit: false,
                keys: state.keys,
                entries: promoted.entries,
                ...(promoted.skipped ? { skipped: promoted.skipped } : {}),
                corrupt: state.corrupt,
              },
            }
          : null,
      }
    })
  }

  private async cancelProcess(
    record: JobRecord,
  ): Promise<{ status: 'gone' } | { status: 'kill-failed'; error: string }> {
    const handle = this.handles.get(record.id)
    if (!handle) return { status: 'gone' }
    let killError: string | null = null
    const first = await within(handle.cancel(), CANCEL_TIMEOUT_MS)
    if (!first.ok) {
      killError = first.timeout ? 'cancel_timeout' : errorText(first.error)
      if (first.timeout) {
        // Watchdog: force the tree kill again, then keep waiting for the exit.
        const forced = await within(handle.cancel(), CANCEL_TIMEOUT_MS)
        if (!forced.ok) killError = forced.timeout ? 'cancel_timeout' : errorText(forced.error)
      }
    }
    const gone = await within(
      handle.done.then(
        () => true,
        () => true,
      ),
      CANCEL_TIMEOUT_MS,
    )
    if (!gone.ok) {
      this.handles.set(record.id, handle)
      throw new QueueError(
        queueFailure(
          'job_execution_failed',
          'The job process tree is still alive after the cancel watchdog.',
          'Do not retry the cancel blindly; inspect the process tree and logs.',
          { reason: 'cancel_timeout', jobId: record.id, pid: handle.pid },
        ),
      )
    }
    this.handles.delete(record.id)
    return killError ? { status: 'kill-failed', error: killError } : { status: 'gone' }
  }

  private discardRuntime(job: JobRecord): void {
    if (job.tempDir) {
      try {
        fs.rmSync(job.tempDir, { recursive: true, force: true })
      } catch (error) {
        this.recordCleanupFailure(job, 'temp_dir', error)
      }
    }
    if (this.renderCache && job.cache?.stagingDir) {
      try {
        this.renderCache.discardStaging(job.id)
      } catch (error) {
        this.recordCleanupFailure(job, 'render_cache', error)
      }
    }
  }

  private recordCleanupFailure(job: JobRecord, phase: string, error: unknown): void {
    const message = errorText(error)
    const at = this.now()
    const diagnostic = { message: message.slice(0, 512), code: 'cleanup_failed', at }
    try {
      if (!this.closed) {
        this.store.update(job.id, (record) => ({
          ...record,
          storageError: diagnostic,
          lastErrorAt: at,
        }))
      }
    } catch {
      /* record may already be terminal/closed */
    }
    const fields = {
      type: 'job_cleanup_failed',
      jobId: job.id,
      kind: job.kind,
      phase,
      errorCode: 'cleanup_failed',
      message: diagnostic.message,
      at,
      ...traceFields(job.trace),
    }
    try {
      this.logger?.warn('job_cleanup_failed', fields)
    } catch {
      /* cleanup failure logging is best effort */
    }
    this.store.recordLifecycleEvent?.(fields)
  }

  private authorize(caller: CallerIdentity, job: JobRecord, action: JobManageAction): void {
    const decision = canManageJob(caller, job.owner)
    if (!decision.allowed)
      throw new QueueError(
        queueFailure(
          'job_ownership_denied',
          jobPermissionFailure(decision, action),
          'Use the DSH session that submitted the job, its parent agent, or the main agent.',
          { action, reason: decision.reason },
        ),
      )
  }
}
