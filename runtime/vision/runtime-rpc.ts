/**
 * Owner-only managed runtime RPC (tasks 6.1/6.2).
 *
 * Fixed methods: catalog/status/plan/install/cancel/retry/remove.
 * - No arbitrary package/URL/path/command fields are ever accepted.
 * - Install/retry require a bound confirmation token from plan.
 * - Jobs run in the background; status exposes redacted progress; cancel is idempotent.
 * - Remove is restricted to managed targets and delegates active/in-flight protection
 *   to runtime-installer's shared-lock transaction.
 */
import crypto from 'node:crypto'
import {
  MANAGED_RUNTIME_TARGETS,
  runtimeCatalog,
  type ManagedRuntimeTarget,
} from './runtime-catalog.js'
import {
  installManagedRuntime,
  issueRuntimeInstallConfirmation,
  planRuntimeInstall,
  redactRuntimeInstallText,
  removeManagedRuntime,
  verifyRuntimeInstallConfirmation,
  type RuntimeInstallCommandRunner,
  type RuntimeInstallConfirmation,
  type RuntimeInstallPlan,
  type RuntimeInstallProgressEvent,
  type RuntimeInstallResult,
  type RuntimeInstallTransactionOptions,
  type RuntimeInstallVerifier,
  type RuntimeRemoveResult,
  type RuntimeRemoveOptions,
} from './runtime-installer.js'
import {
  readRuntimeInstallState,
  type RuntimeInstallRecord,
  type RuntimeVerifiedPointer,
} from './runtime-state.js'
import { readRuntimeSnapshot } from './runtime-config.js'
import { logRpcRegistrationFailure, withRpcDiagnostics } from '#shared/observability/rpc.js'
import type { EventLogger } from '#shared/observability/types.js'

export const RUNTIME_RPC_CHANNEL = '/dsh-blender-runtime'
export const RUNTIME_RPC_ENDPOINT = 'runtime'
export const RUNTIME_RPC_METHODS = [
  'vision.runtime.catalog',
  'vision.runtime.status',
  'vision.runtime.plan',
  'vision.runtime.install',
  'vision.runtime.cancel',
  'vision.runtime.retry',
  'vision.runtime.remove',
] as const
export type RuntimeRpcMethod = (typeof RUNTIME_RPC_METHODS)[number]

export interface RuntimeRpcDeps {
  sharedRoot?: string | (() => string)
  profileHome?: string | (() => string)
  platform?: string
  env?: NodeJS.ProcessEnv
  now?: () => string | number | Date
  basePython?: string
  run?: RuntimeInstallCommandRunner
  verify?: RuntimeInstallVerifier
  install?: (options: RuntimeInstallTransactionOptions) => Promise<RuntimeInstallResult>
  remove?: (options: RuntimeRemoveOptions) => Promise<RuntimeRemoveResult>
  activeTargets?: () => readonly string[] | Promise<readonly string[]>
  inFlightTargets?: () => readonly string[] | Promise<readonly string[]>
  lockTimeoutMs?: number
  pipTimeoutMs?: number
  venvTimeoutMs?: number
  verifyTimeoutMs?: number
  generateInstallationId?: () => string
  logger?: EventLogger
  rpcNow?: () => number
}

interface RpcFailure {
  ok: false
  error: { code: string; message: string; details: Record<string, unknown> }
}

interface RpcSuccess<T = unknown> {
  ok: true
  value: T
}

interface RuntimeJob {
  jobId: string
  target: ManagedRuntimeTarget
  status: 'running' | 'verified' | 'failed' | 'cancelled'
  stage: string
  installationId?: string
  startedAt: string
  finishedAt?: string
  progress: RuntimeInstallProgressEvent[]
  error?: {
    code: string
    stage: string
    message: string
    retryable?: boolean
    details?: Record<string, unknown>
  }
  result?: Record<string, unknown>
  planDigest: string
  confirmationHash: string
  controller: AbortController
  promise: Promise<void>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function failure(code: string, message: string, details: Record<string, unknown> = {}): RpcFailure {
  return { ok: false, error: { code, message, details: isRecord(details) ? { ...details } : {} } }
}

function success<T>(value: T): RpcSuccess<T> {
  return { ok: true, value }
}

function ownerPeer(peer: unknown): boolean {
  if (!isRecord(peer)) return false
  const principal = peer.principal
  return isRecord(principal) && principal.kind === 'owner'
}

function isManagedTarget(value: unknown): value is ManagedRuntimeTarget {
  return typeof value === 'string' && (MANAGED_RUNTIME_TARGETS as readonly string[]).includes(value)
}

function nowIso(deps: RuntimeRpcDeps): string {
  const raw = deps.now ? deps.now() : Date.now()
  if (raw instanceof Date) return raw.toISOString()
  if (typeof raw === 'number') return new Date(raw).toISOString()
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString()
}

function nowValue(deps: RuntimeRpcDeps): string | number | Date {
  return deps.now ? deps.now() : Date.now()
}

function resolveRoot(value: string | (() => string) | undefined): string {
  if (typeof value === 'function') return String(value() || '').trim()
  return typeof value === 'string' ? value.trim() : ''
}

function hashToken(value: unknown): string {
  const token =
    typeof value === 'string'
      ? value
      : isRecord(value) && typeof value.token === 'string'
        ? value.token
        : ''
  return crypto.createHash('sha256').update(token).digest('hex')
}

function allowedKeysError(
  body: Record<string, unknown>,
  allowed: readonly string[],
): string | null {
  const set = new Set(['method', ...allowed])
  for (const key of Object.keys(body)) {
    if (!set.has(key)) return 'runtime RPC request has unsupported field: ' + key
  }
  return null
}

function publicPointer(pointer: RuntimeVerifiedPointer | undefined): RuntimeVerifiedPointer | null {
  if (!pointer) return null
  return { ...pointer }
}

function publicRecord(record: RuntimeInstallRecord): RuntimeInstallRecord {
  return {
    installationId: record.installationId,
    target: record.target,
    directory: record.directory,
    status: record.status,
    stage: record.stage,
    startedAt: record.startedAt,
    finishedAt: record.finishedAt ?? null,
    lockFile: record.lockFile,
    lockSha256: record.lockSha256,
    planDigest: record.planDigest ?? null,
    error: record.error
      ? {
          code: record.error.code,
          stage: record.error.stage,
          message: redactRuntimeInstallText(record.error.message),
          retryable: record.error.retryable,
          details: record.error.details,
        }
      : null,
    logPath: record.logPath ?? null,
    removedAt: record.removedAt ?? null,
  }
}

function publicJob(job: RuntimeJob): Record<string, unknown> {
  return {
    jobId: job.jobId,
    target: job.target,
    status: job.status,
    stage: job.stage,
    installationId: job.installationId ?? null,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt ?? null,
    progress: job.progress.map((item) => ({
      target: item.target,
      installationId: item.installationId,
      stage: item.stage,
      status: item.status,
      message: redactRuntimeInstallText(item.message),
      at: item.at,
    })),
    error: job.error
      ? {
          code: job.error.code,
          stage: job.error.stage,
          message: redactRuntimeInstallText(job.error.message),
          retryable: job.error.retryable,
          details: job.error.details,
        }
      : null,
    result: job.result ?? null,
  }
}

class RuntimeRpcController {
  private readonly jobs = new Map<ManagedRuntimeTarget, RuntimeJob>()
  private seq = 0

  constructor(private readonly deps: RuntimeRpcDeps) {}

  private jobId(): string {
    this.seq += 1
    return 'rtjob-' + String(this.seq)
  }

  private startJob(
    target: ManagedRuntimeTarget,
    plan: RuntimeInstallPlan,
    confirmation: RuntimeInstallConfirmation | string,
    jobIdOverride?: string,
  ): RuntimeJob {
    const controller = new AbortController()
    const job: RuntimeJob = {
      jobId: jobIdOverride ?? this.jobId(),
      target,
      status: 'running',
      stage: 'starting',
      startedAt: nowIso(this.deps),
      progress: [],
      planDigest: plan.planDigest,
      confirmationHash: hashToken(confirmation),
      controller,
      promise: Promise.resolve(),
    }
    const sharedRoot = resolveRoot(this.deps.sharedRoot)
    const installFn = this.deps.install ?? installManagedRuntime
    const options: RuntimeInstallTransactionOptions = {
      sharedRoot,
      target,
      ...(this.deps.platform !== undefined ? { platform: this.deps.platform as never } : {}),
      plan,
      confirmation,
      ...(this.deps.basePython !== undefined ? { basePython: this.deps.basePython } : {}),
      ...(this.deps.run !== undefined ? { run: this.deps.run } : {}),
      ...(this.deps.verify !== undefined ? { verify: this.deps.verify } : {}),
      ...(this.deps.env !== undefined ? { env: this.deps.env } : {}),
      signal: controller.signal,
      ...(this.deps.now !== undefined ? { now: this.deps.now } : {}),
      ...(this.deps.lockTimeoutMs !== undefined ? { lockTimeoutMs: this.deps.lockTimeoutMs } : {}),
      ...(this.deps.pipTimeoutMs !== undefined ? { pipTimeoutMs: this.deps.pipTimeoutMs } : {}),
      ...(this.deps.venvTimeoutMs !== undefined ? { venvTimeoutMs: this.deps.venvTimeoutMs } : {}),
      ...(this.deps.verifyTimeoutMs !== undefined
        ? { verifyTimeoutMs: this.deps.verifyTimeoutMs }
        : {}),
      ...(this.deps.generateInstallationId !== undefined
        ? { generateInstallationId: this.deps.generateInstallationId }
        : {}),
      onProgress: (event) => {
        const clean: RuntimeInstallProgressEvent = {
          ...event,
          message: redactRuntimeInstallText(event.message),
        }
        job.progress.push(clean)
        job.stage = event.stage
        job.installationId = event.installationId || job.installationId
      },
    }
    job.promise = (async () => {
      try {
        const result = await installFn(options)
        job.finishedAt = nowIso(this.deps)
        if (result.ok) {
          job.status = 'verified'
          job.stage = 'verified'
          job.installationId = result.installationId
          job.result = {
            target: result.target,
            installationId: result.installationId,
            provider: result.provider,
            directory: result.directory,
            python: result.python,
            pointer: publicPointer(result.pointer),
          }
          return
        }
        job.installationId = result.installationId ?? job.installationId
        job.status = result.code === 'vision_runtime_install_cancelled' ? 'cancelled' : 'failed'
        job.stage = result.stage || (job.status === 'cancelled' ? 'cancelled' : 'failed')
        job.error = {
          code: result.code,
          stage: result.stage,
          message: redactRuntimeInstallText(result.message),
          retryable: true,
          details: result.details,
        }
      } catch (error) {
        job.finishedAt = nowIso(this.deps)
        job.status = controller.signal.aborted ? 'cancelled' : 'failed'
        job.stage = job.status
        job.error = {
          code:
            job.status === 'cancelled'
              ? 'vision_runtime_install_cancelled'
              : 'vision_runtime_install_failed',
          stage: job.stage,
          message: redactRuntimeInstallText(error instanceof Error ? error.message : String(error)),
          retryable: true,
        }
      }
    })()
    this.jobs.set(target, job)
    return job
  }

  async handle(
    body: Record<string, unknown>,
    method: RuntimeRpcMethod,
  ): Promise<RpcSuccess<unknown> | RpcFailure> {
    if (method === 'vision.runtime.catalog') return this.handleCatalog(body)
    if (method === 'vision.runtime.status') return this.handleStatus(body)
    if (method === 'vision.runtime.plan') return this.handlePlan(body)
    if (method === 'vision.runtime.install' || method === 'vision.runtime.retry') {
      return this.handleInstallOrRetry(body, method)
    }
    if (method === 'vision.runtime.cancel') return this.handleCancel(body)
    if (method === 'vision.runtime.remove') return this.handleRemove(body)
    return failure('not_found', 'unknown runtime RPC method: ' + String(method))
  }

  private handleCatalog(body: Record<string, unknown>): RpcSuccess<unknown> | RpcFailure {
    const bad = allowedKeysError(body, [])
    if (bad) return failure('invalid_params', bad)
    return success({
      schemaVersion: 1,
      entries: runtimeCatalog().map((entry) => ({
        ...entry,
        locks: entry.locks.map((lock) => ({ ...lock })),
      })),
    })
  }

  private handleStatus(body: Record<string, unknown>): RpcSuccess<unknown> | RpcFailure {
    const bad = allowedKeysError(body, ['target'])
    if (bad) return failure('invalid_params', bad)
    if (body.target !== undefined && !isManagedTarget(body.target)) {
      return failure('invalid_params', 'target must be a managed runtime target id')
    }
    const sharedRoot = resolveRoot(this.deps.sharedRoot)
    if (!sharedRoot) return failure('invalid_params', 'shared root is unavailable')
    const read = readRuntimeInstallState(sharedRoot)
    if (!read.ok) return failure('vision_runtime_state_invalid', read.message)
    const state = read.state
    const targets = runtimeCatalog().map((entry) => {
      const entryState = state.targets[entry.target]
      return {
        target: entry.target,
        package: entry.package,
        version: entry.version,
        extras: [...entry.extras],
        provider: entry.provider,
        license: entry.license,
        licenseUrl: entry.licenseUrl,
        supportLevel: entry.supportLevel,
        platforms: [...entry.platforms],
        prerequisites: [...entry.prerequisites],
        includesProprietary: entry.includesProprietary,
        proprietaryComponents: [...entry.proprietaryComponents],
        estimatedCompressedBytes: entry.estimatedCompressedBytes,
        locks: entry.locks.map((lock) => ({ ...lock })),
        ready: publicPointer(entryState?.ready),
        history: (entryState?.history ?? []).map((pointer) => publicPointer(pointer)),
        installations: Object.values(entryState?.installations ?? {}).map((record) =>
          publicRecord(record),
        ),
      }
    })
    const jobs: Record<string, unknown> = {}
    for (const [target, job] of this.jobs.entries()) jobs[target] = publicJob(job)
    return success({ schemaVersion: 1, generatedAt: nowIso(this.deps), targets, jobs })
  }

  private handlePlan(body: Record<string, unknown>): RpcSuccess<unknown> | RpcFailure {
    const bad = allowedKeysError(body, ['target'])
    if (bad) return failure('invalid_params', bad)
    if (!isManagedTarget(body.target))
      return failure('invalid_params', 'target must be a managed runtime target id')
    const target = body.target
    const planned = planRuntimeInstall(
      { target },
      this.deps.platform !== undefined ? { platform: this.deps.platform } : {},
    )
    if (!planned.ok) return failure(planned.code, planned.message)
    const issued = issueRuntimeInstallConfirmation(planned.plan, { now: nowValue(this.deps) })
    if (!issued.ok) return failure('vision_runtime_plan_invalid', issued.message)
    return success({ plan: planned.plan, confirmation: issued.confirmation })
  }

  private prepareStartJob(body: Record<string, unknown>):
    | {
        target: ManagedRuntimeTarget
        plan: RuntimeInstallPlan
        confirmation: RuntimeInstallConfirmation
      }
    | { failure: RpcFailure } {
    const bad = allowedKeysError(body, ['target', 'confirmation'])
    if (bad) return { failure: failure('invalid_params', bad) }
    if (!isManagedTarget(body.target)) {
      return {
        failure: failure('invalid_params', 'target must be a managed runtime target id'),
      }
    }
    if (body.confirmation === undefined || body.confirmation === null || body.confirmation === '') {
      return {
        failure: failure('invalid_params', 'confirmation token from plan is required'),
      }
    }
    const target = body.target
    const planned = planRuntimeInstall(
      { target },
      this.deps.platform !== undefined ? { platform: this.deps.platform } : {},
    )
    if (!planned.ok) return { failure: failure(planned.code, planned.message) }
    const verified = verifyRuntimeInstallConfirmation(body.confirmation, planned.plan, {
      now: nowValue(this.deps),
    })
    if (!verified.ok) return { failure: failure(verified.code, verified.message) }
    return { target, plan: planned.plan, confirmation: verified.confirmation }
  }

  private hasRetryableInstallation(
    target: ManagedRuntimeTarget,
    existing: RuntimeJob | undefined,
  ): boolean {
    let retryable = existing?.status === 'failed' || existing?.status === 'cancelled'
    if (!retryable) {
      const sharedRoot = resolveRoot(this.deps.sharedRoot)
      if (sharedRoot) {
        const read = readRuntimeInstallState(sharedRoot)
        if (read.ok) {
          retryable = Object.values(read.state.targets[target]?.installations ?? {}).some(
            (record) => record.status === 'failed' || record.status === 'cancelled',
          )
        }
      }
    }
    return retryable
  }

  private handleInstallOrRetry(
    body: Record<string, unknown>,
    method: RuntimeRpcMethod,
  ): RpcSuccess<unknown> | RpcFailure {
    const prepared = this.prepareStartJob(body)
    if ('failure' in prepared) return prepared.failure
    const { target, plan, confirmation } = prepared
    const existing = this.jobs.get(target)
    if (method === 'vision.runtime.install') {
      if (existing && existing.status === 'running') {
        if (
          existing.planDigest === plan.planDigest &&
          existing.confirmationHash === hashToken(confirmation)
        ) {
          return success({
            jobId: existing.jobId,
            target,
            status: 'running',
            reused: true,
            startedAt: existing.startedAt,
          })
        }
        return failure('vision_install_busy', 'an install is already running for this target', {
          target,
          jobId: existing.jobId,
        })
      }
      const job = this.startJob(target, plan, confirmation)
      return success({
        jobId: job.jobId,
        target,
        status: 'running',
        reused: false,
        startedAt: job.startedAt,
      })
    }
    if (existing && existing.status === 'running') {
      return failure('vision_install_busy', 'cannot retry while an install is still running', {
        target,
        jobId: existing.jobId,
      })
    }
    if (!this.hasRetryableInstallation(target, existing)) {
      return failure(
        'vision_runtime_retry_unavailable',
        'target has no failed or cancelled install to retry',
        {
          target,
        },
      )
    }
    const job = this.startJob(target, plan, confirmation)
    return success({
      jobId: job.jobId,
      target,
      status: 'running',
      reused: false,
      startedAt: job.startedAt,
    })
  }

  private async handleCancel(
    body: Record<string, unknown>,
  ): Promise<RpcSuccess<unknown> | RpcFailure> {
    const bad = allowedKeysError(body, ['target'])
    if (bad) return failure('invalid_params', bad)
    if (!isManagedTarget(body.target))
      return failure('invalid_params', 'target must be a managed runtime target id')
    const target = body.target
    const job = this.jobs.get(target)
    if (!job) {
      return success({ target, jobId: null, cancelled: false, status: 'idle' })
    }
    if (job.status !== 'running') {
      return success({ target, jobId: job.jobId, cancelled: false, status: job.status })
    }
    job.controller.abort()
    await job.promise
    const finalStatus = (job as RuntimeJob).status
    return success({
      target,
      jobId: job.jobId,
      cancelled: finalStatus === 'cancelled',
      status: finalStatus,
    })
  }

  private async handleRemove(
    body: Record<string, unknown>,
  ): Promise<RpcSuccess<unknown> | RpcFailure> {
    const bad = allowedKeysError(body, ['target'])
    if (bad) return failure('invalid_params', bad)
    if (!isManagedTarget(body.target))
      return failure('invalid_params', 'target must be a managed runtime target id')
    const target = body.target
    const sharedRoot = resolveRoot(this.deps.sharedRoot)
    if (!sharedRoot) return failure('invalid_params', 'shared root is unavailable')
    const activeTargets = new Set<string>()
    for (const item of (await this.deps.activeTargets?.()) ?? []) activeTargets.add(item)
    for (const [jobTarget, job] of this.jobs.entries()) {
      if (job.status === 'running') activeTargets.add(jobTarget)
    }
    const inFlightTargets = new Set<string>()
    for (const item of (await this.deps.inFlightTargets?.()) ?? []) inFlightTargets.add(item)
    for (const [jobTarget, job] of this.jobs.entries()) {
      if (job.status === 'running') inFlightTargets.add(jobTarget)
    }
    const removeFn = this.deps.remove ?? removeManagedRuntime
    const options: RuntimeRemoveOptions = {
      sharedRoot,
      target,
      ...(this.deps.env !== undefined ? { env: this.deps.env } : {}),
      ...(this.deps.now !== undefined ? { now: this.deps.now } : {}),
      ...(this.deps.lockTimeoutMs !== undefined ? { lockTimeoutMs: this.deps.lockTimeoutMs } : {}),
    }
    const result = await removeFn({
      ...options,
      activeTargets: [...activeTargets] as ManagedRuntimeTarget[],
      inFlightTargets: [...inFlightTargets] as ManagedRuntimeTarget[],
    })
    if (!result.ok) return failure(result.code, result.message, result.details)
    return success({
      target: result.target,
      removedInstallationIds: result.removedInstallationIds,
      removedDirectories: result.removedDirectories,
      logPath: result.logPath,
      state: result.state,
    })
  }

  dispose(): void {
    for (const job of this.jobs.values()) {
      if (job.status === 'running') job.controller.abort()
    }
  }
}

const controllers = new WeakMap<object, RuntimeRpcController>()
const defaultDeps: RuntimeRpcDeps = {}
const defaultController = new RuntimeRpcController(defaultDeps)

function controllerFor(deps?: RuntimeRpcDeps): RuntimeRpcController {
  if (!deps) return defaultController
  let controller = controllers.get(deps)
  if (!controller) {
    controller = new RuntimeRpcController(deps)
    controllers.set(deps, controller)
  }
  return controller
}

export async function handleRuntimeRpc(
  payload: unknown,
  peer: unknown,
  deps?: RuntimeRpcDeps,
): Promise<RpcSuccess<unknown> | RpcFailure> {
  if (!ownerPeer(peer)) {
    return failure('forbidden', 'managed runtime controls are owner-only', { required: 'owner' })
  }
  if (!isRecord(payload)) return failure('invalid_params', 'runtime RPC payload must be an object')
  const method = payload.method
  if (typeof method !== 'string' || !(RUNTIME_RPC_METHODS as readonly string[]).includes(method)) {
    return failure('not_found', 'unknown runtime RPC method: ' + String(method ?? ''))
  }
  const controller = controllerFor(deps)
  return await controller.handle(payload, method as RuntimeRpcMethod)
}

function classifyRuntimeRpc(
  _endpoint: unknown,
  payload: unknown,
): { endpoint: string; op: string } {
  const method = isRecord(payload) && typeof payload.method === 'string' ? payload.method : ''
  const op = (RUNTIME_RPC_METHODS as readonly string[]).includes(method) ? method : 'unknown'
  return { endpoint: 'runtime', op }
}

function wrapRuntimeHandler(
  handler: (
    endpoint: string,
    payload: unknown,
    signal?: unknown,
    peer?: unknown,
  ) => Promise<unknown>,
  deps?: RuntimeRpcDeps,
) {
  return withRpcDiagnostics(handler, {
    channel: RUNTIME_RPC_CHANNEL,
    logger: deps?.logger,
    now: deps?.rpcNow,
    classify: classifyRuntimeRpc,
  })
}

export function createRuntimeRpcDispatcher(deps?: RuntimeRpcDeps) {
  const controller = new RuntimeRpcController(deps ?? {})
  const raw = async (
    endpoint: string,
    payload: unknown,
    _signal?: unknown,
    peer?: unknown,
  ): Promise<RpcSuccess<unknown> | RpcFailure> => {
    if (endpoint !== RUNTIME_RPC_ENDPOINT) {
      return failure('not_found', 'unknown runtime RPC endpoint: ' + endpoint)
    }
    if (!ownerPeer(peer)) {
      return failure('forbidden', 'managed runtime controls are owner-only', { required: 'owner' })
    }
    if (!isRecord(payload))
      return failure('invalid_params', 'runtime RPC payload must be an object')
    const method = payload.method
    if (
      typeof method !== 'string' ||
      !(RUNTIME_RPC_METHODS as readonly string[]).includes(method)
    ) {
      return failure('not_found', 'unknown runtime RPC method: ' + String(method ?? ''))
    }
    return await controller.handle(payload, method as RuntimeRpcMethod)
  }
  const wrapped = wrapRuntimeHandler(raw as never, deps) as unknown as typeof raw
  return Object.assign(wrapped, { dispose: () => controller.dispose() })
}

interface ConnectionService {
  rpc: {
    handle: (
      channel: string,
      handler: (
        endpoint: string,
        payload: unknown,
        signal?: unknown,
        peer?: unknown,
      ) => Promise<unknown>,
    ) => unknown
  }
}

function connectionOf(ctx: unknown): ConnectionService | null {
  const candidate = ctx as { connection?: unknown; get?: (name: string) => unknown }
  const service =
    candidate.connection ??
    (typeof candidate.get === 'function' ? candidate.get('connection') : undefined)
  if (!isRecord(service)) return null
  const rpc = service.rpc
  if (!isRecord(rpc) || typeof rpc.handle !== 'function') return null
  return service as unknown as ConnectionService
}

export interface RuntimeRpcRegistration {
  dispose(): void
}

/** Register the dedicated owner-only runtime channel; host lifecycle calls dispose(). */
export function registerRuntimeRpc(
  ctx: unknown,
  _binding?: unknown,
  deps?: RuntimeRpcDeps,
): RuntimeRpcRegistration {
  const sharedDeps: RuntimeRpcDeps = { ...(deps ?? {}) }
  // Default active-target detection reads the profile snapshot when a profile home is provided.
  if (!sharedDeps.activeTargets && sharedDeps.profileHome) {
    sharedDeps.activeTargets = () => {
      const home = resolveRoot(sharedDeps.profileHome)
      if (!home) return []
      const read = readRuntimeSnapshot(home)
      if (!read.ok || !read.snapshot) return []
      const values = read.snapshot.values
      if (
        values.backend === 'onnxruntime' &&
        !String(values.venv || '').trim() &&
        (values.runtime === 'cpu' || values.runtime === 'cuda' || values.runtime === 'directml')
      ) {
        return [values.runtime]
      }
      return []
    }
  }
  const controller = new RuntimeRpcController(sharedDeps)
  const raw = async (endpoint: string, payload: unknown, _signal?: unknown, peer?: unknown) => {
    if (endpoint !== RUNTIME_RPC_ENDPOINT) {
      return failure('not_found', 'unknown runtime RPC endpoint: ' + endpoint)
    }
    if (!ownerPeer(peer)) {
      return failure('forbidden', 'managed runtime controls are owner-only', { required: 'owner' })
    }
    if (!isRecord(payload))
      return failure('invalid_params', 'runtime RPC payload must be an object')
    const method = payload.method
    if (
      typeof method !== 'string' ||
      !(RUNTIME_RPC_METHODS as readonly string[]).includes(method)
    ) {
      return failure('not_found', 'unknown runtime RPC method: ' + String(method ?? ''))
    }
    return await controller.handle(payload, method as RuntimeRpcMethod)
  }
  const handler = wrapRuntimeHandler(raw as never, sharedDeps) as unknown as typeof raw
  const fail = (stage: 'register' | 'unavailable', error?: unknown, message?: string) =>
    logRpcRegistrationFailure({
      logger: sharedDeps.logger,
      channel: RUNTIME_RPC_CHANNEL,
      stage,
      error,
      errorName: error instanceof Error ? error.name : undefined,
      message,
    })
  try {
    const candidate = ctx as { inject?: (names: string[], fn: (scope: unknown) => void) => void }
    const register = (scope: unknown): void => {
      const connection = connectionOf(scope)
      if (!connection) {
        fail('unavailable', undefined, 'DSH connection RPC service unavailable')
        return
      }
      try {
        connection.rpc.handle(RUNTIME_RPC_CHANNEL, handler)
      } catch (error) {
        fail('register', error)
      }
    }
    if (typeof candidate.inject === 'function')
      candidate.inject(['connection', 'webServer'], register)
    else register(ctx)
  } catch (error) {
    fail('register', error)
  }
  return {
    dispose: () => controller.dispose(),
  }
}
