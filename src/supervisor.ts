/**
 * Host-side Gateway supervisor: the single owner of the Gateway *process*.
 *
 * Spawn, listener probing, health, host ownership (`GATEWAY_IN_USE`), the 15 s
 * watchdog, bounded restart/backoff and exit cleanup all live here. Tools,
 * plugin lifecycle, the virtual-gui panel and (later) the TUI obtain a ready
 * Gateway through `ensureReady()` and the address through `endpoint()`; they
 * never spawn, restart or build a base URL themselves.
 *
 * One supervisor instance belongs to one port. The production construction point
 * (`supervisorFor`) lives in `host/supervisor-wiring.ts`, the composition root
 * that injects the Gateway client's health probe; this module never imports it.
 */
import net from 'node:net'
import { HOSTNAME, baseUrlForPort } from './constants.js'
import { asRecord } from './contracts/dynamic.js'
import { isPaused } from './host/backend/index.js'
import type { EventLogger, LogFields, LogLevel } from '#shared/observability/types.js'
import { killBackendByCmd } from './host/backend/process-scan.js'
import type { LegacyGatewayRetirer } from './host/backend/legacy-gateway.js'
import {
  canRestartGateway,
  noteGatewayRestartFailure,
  noteGatewayRestartSuccess,
} from './host/backend/restart.js'

export type Timer = ReturnType<typeof setTimeout>
export type HealthPayload = Record<string, unknown>

/** Minimal process handle the supervisor needs; `ChildProcess` satisfies it. */
export interface GatewayChild {
  readonly pid?: number
  readonly exitCode: number | null
  readonly signalCode: NodeJS.Signals | null
  kill(signal?: NodeJS.Signals): boolean
  once(event: 'exit' | 'error', listener: (...args: unknown[]) => void): this
}

export interface TypedHealthProbeSuccess {
  ok: true
  payload: HealthPayload
  status?: number
  contentType?: string
  durationMs?: number
  requestId?: string
}

export interface TypedHealthProbeFailure {
  ok: false
  reason: string
  httpStatus?: number
  contentType?: string
  rawExcerpt?: string
  parseError?: string
  error?: string
  durationMs?: number
  requestId?: string
}

export type HealthProbeOutcome =
  HealthPayload | TypedHealthProbeSuccess | TypedHealthProbeFailure | null

export interface SupervisorDeps {
  port: number
  spawnGateway(port: number): GatewayChild
  probePort(port: number): Promise<'free' | 'listening'>
  healthProbe(signal?: AbortSignal): Promise<HealthProbeOutcome>
  hostId(): string
  killTree(child: GatewayChild): Promise<void>
  now(): number
  setTimeout(handler: () => void, ms: number): Timer
  clearTimeout(timer: Timer): void
  logger?: EventLogger
  /** Verified retirement of a v3.0.6 orphan before this host starts its own Gateway. */
  retireLegacyGateway?: LegacyGatewayRetirer
}

/** Structured refusal: the port belongs to another DSH host (or an unknown service). */
export interface BackendOwnerFailure {
  ok: false
  stage: 'config'
  code: 'GATEWAY_IN_USE'
  root_cause: string
  fix: string
  fallback: { kind: 'unavailable'; summary: string }
  evidence: { port: number; owner: Record<string, unknown> } & Record<string, unknown>
}

export type SwitchPhase =
  'guarding' | 'stopping_sessions' | 'stopping_old_gateway' | 'starting_new_gateway' | 'committing'

/** switch in-progress: a port switch is in progress; callers must fail fast, never hit old/new target. */
export interface SwitchInProgressFailure {
  ok: false
  stage: 'config'
  code: 'switch_in_progress'
  root_cause: string
  fix: string
  fallback: { kind: 'unavailable'; summary: string }
  evidence: { phase: SwitchPhase; startedAt: number; targetPort?: number }
  retryable: true
}

export interface GatewayProbeUnavailableFailure {
  ok: false
  stage: 'transport'
  code: 'gateway_unreachable'
  root_cause: string
  fix: string
  fallback: { kind: 'unavailable'; summary: string }
  evidence: Record<string, unknown>
}

export type GatewayEnsureFailure =
  BackendOwnerFailure | SwitchInProgressFailure | GatewayProbeUnavailableFailure

export type EnsureResult =
  { ok: true; adopted: boolean; failure?: null } | { ok: false; failure?: GatewayEnsureFailure }

export interface HostSupervisor {
  ensureReady(): Promise<EnsureResult>
  endpoint(): { port: number; baseUrl: string }
  lastFailure(): GatewayEnsureFailure | null
  stop(): Promise<void>
}

const WATCHDOG_INTERVAL_MS = 15000
const PROBE_MISSES_BEFORE_RESTART = 2
const SPAWN_RETRY_ATTEMPT = 5
const READY_POLL_MS = 300
const READY_ATTEMPTS = 25
const STOP_WAIT_MS = 2000
const PORT_FREE_WAIT_MS = 1000
const PORT_FREE_POLL_MS = 100
const LISTENER_PROBE_MS = 800

interface SupervisorState {
  deps: SupervisorDeps
  child: GatewayChild | null
  stopped: boolean
  starting: Promise<EnsureResult> | null
  watchdog: Timer | null
  ticking: boolean
  tick: Promise<void> | null
  stopping: Promise<void> | null
  probeMisses: number
  lastFailure: GatewayEnsureFailure | null
  lastProbeFailure: TypedHealthProbeFailure | null
}

function alive(child: GatewayChild | null): boolean {
  return !!child && child.exitCode === null && child.signalCode === null
}

function logLifecycle(
  state: SupervisorState,
  level: LogLevel,
  event: string,
  fields: LogFields = {},
): void {
  try {
    const logger = state.deps.logger
    if (!logger) return
    const payload: LogFields = { port: state.deps.port, ...fields }
    if (level === 'error') logger.error(event, payload)
    else if (level === 'warn') logger.warn(event, payload)
    else if (level === 'debug') logger.debug(event, payload)
    else logger.info(event, payload)
  } catch {
    /* observability must never break supervisor lifecycle */
  }
}

function gatewayInUse(
  port: number,
  owner: Record<string, unknown>,
  detail: string,
): BackendOwnerFailure {
  return {
    ok: false,
    stage: 'config',
    code: 'GATEWAY_IN_USE',
    root_cause: '端口 ' + String(port) + ' ' + detail,
    fix:
      '停止占用该端口的另一个 DSH host（或未知服务），或为本 host 设置不同的 ' +
      'DSH_BLENDER_GATEWAY_PORT。',
    fallback: {
      kind: 'unavailable',
      summary: '本 host 未接管端口上的 Gateway；需要独立端口或先停止对方。',
    },
    evidence: { port, owner },
  }
}

function gatewayOwnerHost(health: HealthPayload): string {
  const gateway = asRecord(asRecord(health).gateway)
  return typeof gateway.hostId === 'string' ? gateway.hostId.trim() : ''
}

/** Current Gateway health must name an owner. Ownerless listeners require verified retirement. */
function ownershipFailure(
  state: SupervisorState,
  health: HealthPayload,
): BackendOwnerFailure | null {
  const gateway = asRecord(asRecord(health).gateway)
  const ownerHost = gatewayOwnerHost(health)
  if (!ownerHost) {
    return gatewayInUse(
      state.deps.port,
      gateway,
      '上的 Gateway 没有当前 gateway.hostId，不能作为当前 Gateway 收养或报告就绪。',
    )
  }
  if (ownerHost === state.deps.hostId()) return null
  const ownerPid = typeof gateway.pid === 'number' ? gateway.pid : null
  return gatewayInUse(
    state.deps.port,
    gateway,
    '上的 Gateway 属于另一个 DSH host（hostId=' +
      ownerHost +
      (ownerPid === null ? '' : ' pid=' + String(ownerPid)) +
      '）；本 host 不共享、不 attach、不复用该 Gateway。',
  )
}

function legacyRetirementFailure(
  state: SupervisorState,
  legacy: { code: string; detail: string; evidence: Record<string, unknown> },
): BackendOwnerFailure {
  const pid = legacy.evidence.pid
  const owner = typeof pid === 'number' ? { legacy: true, pid } : { legacy: true }
  return {
    ok: false,
    stage: 'config',
    code: 'GATEWAY_IN_USE',
    root_cause:
      '端口 ' + String(state.deps.port) + ' 上的无 owner Gateway 未被接管：' + legacy.detail,
    fix: '若这是旧版插件残留的后端，请结束该进程或重启 DSH 后重试；未确认归属的进程不会被终止。',
    fallback: {
      kind: 'unavailable',
      summary: '旧版 Gateway 未被当前宿主收养；只有经核验回收后才能启动当前 Gateway。',
    },
    evidence: {
      port: state.deps.port,
      owner,
      legacyRetirement: { code: legacy.code, detail: legacy.detail, evidence: legacy.evidence },
    },
  }
}

function unknownListenerFailure(state: SupervisorState): BackendOwnerFailure {
  const probe = state.lastProbeFailure
  const extra = probe
    ? '（探活失败：' +
      probeFailureLabel(probe.reason) +
      (probe.httpStatus !== undefined ? ' HTTP ' + String(probe.httpStatus) : '') +
      (probe.rawExcerpt ? ' raw=' + probe.rawExcerpt.slice(0, 120) : '') +
      '）'
    : ''
  const out = gatewayInUse(
    state.deps.port,
    {},
    '正在监听，但 /health 没有返回可识别的 Gateway 健康信息；本 host 不复用未知服务。' + extra,
  )
  if (probe) {
    out.evidence = {
      ...out.evidence,
      probe: {
        reason: probe.reason,
        ...(probe.httpStatus !== undefined ? { httpStatus: probe.httpStatus } : {}),
        ...(probe.contentType !== undefined ? { contentType: probe.contentType } : {}),
        ...(probe.rawExcerpt !== undefined ? { rawExcerpt: probe.rawExcerpt } : {}),
        ...(probe.parseError !== undefined ? { parseError: probe.parseError } : {}),
        ...(probe.durationMs !== undefined ? { durationMs: probe.durationMs } : {}),
        ...(probe.requestId !== undefined ? { requestId: probe.requestId } : {}),
      },
    }
  }
  return out
}

function isTypedProbe(value: unknown): value is TypedHealthProbeSuccess | TypedHealthProbeFailure {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const obj = value as Record<string, unknown>
  if (obj.ok === true && obj.payload && typeof obj.payload === 'object') {
    return 'durationMs' in obj || 'requestId' in obj || 'status' in obj
  }
  if (obj.ok === false && typeof obj.reason === 'string') {
    return 'durationMs' in obj || 'requestId' in obj || 'httpStatus' in obj
  }
  return false
}

function probeFailureLabel(reason: string): string {
  if (reason === 'timeout') return '探活超时'
  if (reason === 'connect') return '连接失败'
  if (reason === 'http_status') return 'HTTP 状态异常'
  if (reason === 'malformed') return '响应无法解析'
  if (reason === 'unknown_occupant') return '端口被未知服务占用'
  return '探活失败'
}

function probeLogFields(failure: TypedHealthProbeFailure): LogFields {
  const fields: LogFields = { reason: failure.reason }
  for (const key of [
    'httpStatus',
    'contentType',
    'rawExcerpt',
    'parseError',
    'durationMs',
    'requestId',
    'error',
  ] as const) {
    if (failure[key] !== undefined) fields[key] = failure[key]
  }
  return fields
}

function probeEnsureFailure(state: SupervisorState): GatewayProbeUnavailableFailure | null {
  const probe = state.lastProbeFailure
  if (!probe) return null
  const bits = [probeFailureLabel(probe.reason)]
  if (probe.httpStatus !== undefined) bits.push('HTTP ' + String(probe.httpStatus))
  if (probe.parseError) bits.push('parse=' + probe.parseError)
  if (probe.error) bits.push(probe.error)
  const raw = probe.rawExcerpt ? ' raw=' + probe.rawExcerpt.slice(0, 120) : ''
  const evidence: Record<string, unknown> = { reason: probe.reason }
  for (const key of [
    'httpStatus',
    'contentType',
    'rawExcerpt',
    'parseError',
    'durationMs',
    'requestId',
    'error',
  ] as const) {
    if (probe[key] !== undefined) evidence[key] = probe[key]
  }
  const rootCause = 'Gateway 探活失败：' + bits.join(' · ') + raw
  return {
    ok: false,
    stage: 'transport',
    code: 'gateway_unreachable',
    root_cause: rootCause,
    fix: '检查 Gateway /health 是否可解析、端口是否被其他服务占用，并查看 Host/Gateway 本地日志。',
    fallback: {
      kind: 'unavailable',
      summary: 'Gateway /health 探活失败；未把无法解释的结果当作健康。',
    },
    evidence,
  }
}

async function safeHealth(
  state: SupervisorState,
  signal?: AbortSignal,
): Promise<HealthPayload | null> {
  try {
    const raw = await state.deps.healthProbe(signal)
    if (isTypedProbe(raw)) {
      if (raw.ok) {
        state.lastProbeFailure = null
        return raw.payload
      }
      state.lastProbeFailure = raw
      logLifecycle(state, 'warn', 'gateway_probe_failed', probeLogFields(raw))
      state.lastFailure = probeEnsureFailure(state)
      return null
    }
    const health = raw as HealthPayload | null
    if (!health) {
      state.lastProbeFailure = null
      logLifecycle(state, 'warn', 'gateway_probe_failed', { reason: 'unhealthy' })
      return null
    }
    state.lastProbeFailure = null
    return health
  } catch (error) {
    state.lastProbeFailure = {
      ok: false,
      reason: 'connect',
      error: error instanceof Error ? error.message : String(error),
    }
    logLifecycle(state, 'warn', 'gateway_probe_failed', {
      reason: 'health_probe_error',
      message: error instanceof Error ? error.message : String(error),
    })
    return null
  }
}

function sleepTimer(state: SupervisorState, ms: number): Promise<void> {
  return new Promise((resolve) => {
    state.deps.setTimeout(resolve, ms)
  })
}

async function waitForHealth(state: SupervisorState): Promise<HealthPayload | null> {
  for (let attempt = 0; attempt < READY_ATTEMPTS; attempt += 1) {
    if (state.stopped) return null
    const health = await safeHealth(state)
    if (state.stopped) return null
    if (health) return health
    // alpha.1 retried the spawn once mid-window (i === 5): a previous Gateway may
    // still be releasing the port, so one respawn is cheaper than waiting for the
    // watchdog. After the retry, keep probing rather than spawning again.
    if (attempt === SPAWN_RETRY_ATTEMPT) {
      await retrySpawnDuringWait(state)
      if (state.stopped) return null
    }
    await sleepTimer(state, READY_POLL_MS)
    if (state.stopped) return null
  }
  return null
}

/** One bounded respawn while waiting for /health; stale owned handles are reaped. */
async function retrySpawnDuringWait(state: SupervisorState): Promise<void> {
  if (state.stopped) return
  // alpha.1 probed /health once more before killing the child at the retry
  // point: a Gateway that recovered its listener must be adopted, not killed.
  const recovered = await safeHealth(state)
  if (state.stopped || recovered) return
  const stale = state.child
  state.child = null
  if (stale && alive(stale)) {
    try {
      await state.deps.killTree(stale)
    } catch {
      /* keep probing; the next spawn may still win the port */
    }
  }
  if (state.stopped) return
  try {
    const spawned = state.deps.spawnGateway(state.deps.port)
    state.child = spawned
    logLifecycle(state, 'info', 'gateway_spawn', { pid: spawned.pid ?? null })
    watchChild(state, spawned)
  } catch (error) {
    logLifecycle(state, 'error', 'gateway_spawn', {
      errorCode: 'spawn_failed',
      message: error instanceof Error ? error.message : String(error),
    })
    /* keep probing */
  }
}

function watchChild(state: SupervisorState, target: GatewayChild): void {
  const forget = () => {
    if (state.child === target) state.child = null
  }
  target.once('exit', (...args: unknown[]) => {
    forget()
    logLifecycle(state, 'warn', 'gateway_exited', {
      pid: target.pid ?? null,
      code: typeof args[0] === 'number' ? args[0] : null,
      signal: typeof args[1] === 'string' ? args[1] : null,
      reason: 'exit',
    })
  })
  target.once('error', (error: unknown) => {
    forget()
    logLifecycle(state, 'error', 'gateway_exited', {
      pid: target.pid ?? null,
      reason: 'error',
      message: error instanceof Error ? error.message : String(error),
    })
  })
}

function armWatchdog(state: SupervisorState): void {
  if (state.stopped || state.ticking || state.watchdog !== null) return
  state.watchdog = state.deps.setTimeout(() => {
    state.watchdog = null
    const tracked = watchdogTick(state).finally(() => {
      if (state.tick === tracked) state.tick = null
    })
    state.tick = tracked
  }, WATCHDOG_INTERVAL_MS)
}

async function restartOwnedGateway(state: SupervisorState): Promise<void> {
  if (state.stopped) return
  logLifecycle(state, 'warn', 'gateway_restart', { reason: 'watchdog_unhealthy' })
  const current = state.child
  state.child = null
  if (current && alive(current)) {
    try {
      await state.deps.killTree(current)
    } catch {
      /* the port probe decides whether the old process is really gone */
    }
    if (state.stopped) return
  } else if (!current) {
    // An adopted Gateway (same host / legacy, no owner) has no child handle. Clear
    // a hung listener the same way the alpha.1 watchdog did: SIGTERM, then SIGKILL.
    try {
      killBackendByCmd(state.deps.port, 'SIGTERM')
    } catch {
      /* best effort */
    }
    await sleepTimer(state, 1200)
    if (state.stopped) return
    try {
      killBackendByCmd(state.deps.port, 'SIGKILL')
    } catch {
      /* best effort */
    }
  }
  if (state.stopped) return
  // alpha.1 killed/cleaned the hung Gateway before checking the restart budget, so
  // an exhausted budget never leaves an unresponsive owned process behind.
  if (!canRestartGateway(state.deps.now())) return
  const result = await ensureReadyImpl(state)
  if (state.stopped) return
  if (result.ok) noteGatewayRestartSuccess()
  else noteGatewayRestartFailure(state.deps.now())
}

async function watchdogTick(state: SupervisorState): Promise<void> {
  if (state.stopped) return
  state.ticking = true
  try {
    if (isPaused()) return
    const health = await safeHealth(state)
    if (state.stopped) return
    if (health) {
      state.probeMisses = 0
      state.lastFailure = null
      noteGatewayRestartSuccess()
      return
    }
    state.probeMisses += 1
    if (state.probeMisses < PROBE_MISSES_BEFORE_RESTART) return
    state.probeMisses = 0
    await restartOwnedGateway(state)
  } finally {
    state.ticking = false
    if (!state.stopped) armWatchdog(state)
  }
}

function adoptGateway(state: SupervisorState): EnsureResult {
  state.lastFailure = null
  state.lastProbeFailure = null
  state.probeMisses = 0
  // Ordinary ensureReady calls (including tools) must not reset the restart
  // budget; only watchdog health/restart results and explicit user actions do.
  armWatchdog(state)
  return { ok: true, adopted: true }
}

function failEnsure(state: SupervisorState, failure?: GatewayEnsureFailure): EnsureResult {
  state.lastFailure = failure ?? null
  return failure ? { ok: false, failure } : { ok: false }
}

/** Retire a verified legacy orphan first; unlike adoption, the replacement will be an owned child. */
async function retireLegacyFromPort(
  state: SupervisorState,
  health: HealthPayload,
): Promise<EnsureResult> {
  const retire = state.deps.retireLegacyGateway
  if (!retire) {
    const detail =
      'an ownerless legacy listener (no gateway.hostId) has no verified retirement capability'
    logLifecycle(state, 'warn', 'legacy_gateway_retirement_failed', {
      code: 'legacy_retirement_unavailable',
    })
    return failEnsure(
      state,
      legacyRetirementFailure(state, {
        code: 'legacy_retirement_unavailable',
        detail,
        evidence: { port: state.deps.port },
      }),
    )
  }
  let outcome
  try {
    outcome = await retire({ port: state.deps.port, health })
  } catch (error) {
    outcome = {
      ok: false as const,
      code: 'legacy_reclaim_failed' as const,
      detail: error instanceof Error ? error.message : String(error),
      evidence: { port: state.deps.port },
    }
  }
  if (state.stopped) return { ok: false }
  if (!outcome.ok) {
    logLifecycle(state, 'warn', 'legacy_gateway_retirement_failed', {
      pid: typeof outcome.evidence.pid === 'number' ? outcome.evidence.pid : null,
      code: outcome.code,
    })
    return failEnsure(state, legacyRetirementFailure(state, outcome))
  }
  logLifecycle(state, 'info', 'legacy_gateway_retired', {
    pid: outcome.pid,
    alreadyExited: outcome.alreadyExited,
  })
  await waitForPortFree(state)
  if (state.stopped) return { ok: false }
  let occupied: boolean
  try {
    occupied = (await state.deps.probePort(state.deps.port)) === 'listening'
  } catch {
    occupied = true
  }
  if (occupied) {
    const detail =
      'port ' + String(state.deps.port) + ' still occupies a listener after legacy retirement'
    logLifecycle(state, 'warn', 'legacy_gateway_port_not_released', { pid: outcome.pid })
    return failEnsure(
      state,
      legacyRetirementFailure(state, {
        code: 'legacy_port_not_released',
        detail,
        evidence: { pid: outcome.pid, port: state.deps.port },
      }),
    )
  }
  return spawnAndWait(state)
}

/** Adopt a listening Gateway after the hostId check, or fail closed. */
async function adoptFromPort(state: SupervisorState): Promise<EnsureResult> {
  if (state.stopped) return { ok: false }
  const health = await safeHealth(state)
  if (state.stopped) return { ok: false }
  if (!health) return failEnsure(state, unknownListenerFailure(state))
  if (!gatewayOwnerHost(health)) return retireLegacyFromPort(state, health)
  const failure = ownershipFailure(state, health)
  if (failure) return failEnsure(state, failure)
  return adoptGateway(state)
}

/** Spawn one parent, wait for /health, then apply the same ownership rule. */
async function spawnAndWait(state: SupervisorState): Promise<EnsureResult> {
  if (state.stopped || isPaused()) return { ok: false }
  const stale = state.child
  if (stale) {
    state.child = null
    if (alive(stale)) {
      // The handle says "running" but nothing listens: kill the stale process so a
      // fresh spawn can take the port instead of spinning on EADDRINUSE.
      try {
        await state.deps.killTree(stale)
      } catch {
        /* keep going; the next probe decides */
      }
    }
  }
  if (state.stopped) return { ok: false }
  let spawned: GatewayChild
  try {
    spawned = state.deps.spawnGateway(state.deps.port)
  } catch (error) {
    logLifecycle(state, 'error', 'gateway_spawn', {
      errorCode: 'spawn_failed',
      message: error instanceof Error ? error.message : String(error),
    })
    return failEnsure(state)
  }
  state.child = spawned
  logLifecycle(state, 'info', 'gateway_spawn', { pid: spawned.pid ?? null })
  watchChild(state, spawned)
  const health = await waitForHealth(state)
  if (state.stopped) return { ok: false }
  if (!health) return failEnsure(state, probeEnsureFailure(state) ?? undefined)
  const failure = ownershipFailure(state, health)
  if (failure) return failEnsure(state, failure)
  state.lastFailure = null
  state.probeMisses = 0
  armWatchdog(state)
  return { ok: true, adopted: false }
}

async function runEnsure(state: SupervisorState): Promise<EnsureResult> {
  if (state.stopped) return { ok: false }
  const listening = (await state.deps.probePort(state.deps.port)) === 'listening'
  if (state.stopped) return { ok: false }
  return listening ? adoptFromPort(state) : spawnAndWait(state)
}

function ensureReadyImpl(state: SupervisorState): Promise<EnsureResult> {
  if (state.stopped) return Promise.resolve({ ok: false })
  if (state.starting) return state.starting
  const run = runEnsure(state)
  state.starting = run.finally(() => {
    state.starting = null
  })
  return state.starting
}

function waitForExit(
  state: SupervisorState,
  target: GatewayChild,
  timeoutMs: number,
): Promise<void> {
  if (!alive(target)) return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      state.deps.clearTimeout(timer)
      resolve()
    }
    const timer = state.deps.setTimeout(finish, timeoutMs)
    target.once('exit', finish)
  })
}

async function waitForPortFree(state: SupervisorState): Promise<void> {
  const deadline = Date.now() + PORT_FREE_WAIT_MS
  for (;;) {
    try {
      if ((await state.deps.probePort(state.deps.port)) === 'free') return
    } catch {
      /* keep polling until the bounded deadline */
    }
    if (Date.now() >= deadline) return
    await sleepTimer(state, PORT_FREE_POLL_MS)
  }
}

async function stopSupervisor(state: SupervisorState): Promise<void> {
  if (state.stopping) return state.stopping
  const stopping = (async () => {
    state.stopped = true
    if (state.watchdog !== null) {
      state.deps.clearTimeout(state.watchdog)
      state.watchdog = null
    }
    // Let in-flight ensure/watchdog work observe `stopped` before we collect the
    // child; either path is bounded by the probe/health timeouts it already uses.
    const starting = state.starting
    if (starting) await starting.catch(() => undefined)
    const tick = state.tick
    if (tick) await tick.catch(() => undefined)
    const current = state.child
    state.child = null
    if (!current) return
    try {
      await state.deps.killTree(current)
    } catch {
      /* stop is best effort; the waits below still bound the call */
    }
    await waitForExit(state, current, STOP_WAIT_MS)
    await waitForPortFree(state)
  })()
  state.stopping = stopping
  try {
    await stopping
  } finally {
    if (state.stopping === stopping) state.stopping = null
  }
}

export function createSupervisor(deps: SupervisorDeps): HostSupervisor {
  const endpoint = { port: deps.port, baseUrl: baseUrlForPort(deps.port) }
  const state: SupervisorState = {
    deps,
    child: null,
    stopped: false,
    starting: null,
    watchdog: null,
    ticking: false,
    tick: null,
    stopping: null,
    probeMisses: 0,
    lastFailure: null,
    lastProbeFailure: null,
  }
  // alpha.1 kept the watchdog armed even when autoStart=false; autoStart only
  // controls the initial ensureReady. Arm here so the health-maintenance loop does
  // not depend on a tool call or on the autoStart flag.
  armWatchdog(state)
  return {
    ensureReady: () => ensureReadyImpl(state),
    endpoint: () => ({ ...endpoint }),
    lastFailure: () => state.lastFailure,
    stop: () => stopSupervisor(state),
  }
}

/** TCP listener probe: only answers "is something bound here", never speaks HTTP. */
export function probePortListener(
  port: number,
  timeoutMs = LISTENER_PROBE_MS,
): Promise<'free' | 'listening'> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOSTNAME, port })
    let settled = false
    const finish = (value: 'free' | 'listening') => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish('listening'))
    socket.once('timeout', () => finish('free'))
    socket.once('error', () => finish('free'))
  })
}
