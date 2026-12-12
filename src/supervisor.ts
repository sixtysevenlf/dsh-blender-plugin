/**
 * Host-side Gateway supervisor: the single owner of the Gateway *process*.
 *
 * Spawn, listener probing, health, host ownership (`GATEWAY_IN_USE`), the 15 s
 * watchdog, bounded restart/backoff and exit cleanup all live here. Tools,
 * plugin lifecycle, the virtual-gui panel and (later) the TUI obtain a ready
 * Gateway through `ensureReady()` and the address through `endpoint()`; they
 * never spawn, restart or build a base URL themselves.
 *
 * One supervisor instance belongs to one port. `supervisorFor(port)` is the
 * production construction point so a host can keep using the configured port
 * (the config value can differ from `resolveHttpPort()`).
 */
import net from 'node:net'
import type { ChildProcess } from 'node:child_process'
import { HOSTNAME, baseUrlForPort } from './constants.js'
import { asRecord } from './contracts/dynamic.js'
import { isPaused } from './host/backend/index.js'
import { clientFor } from './gateway-client/index.js'
import { hostIdentity } from './host/backend/host-id.js'
import { killBackendByCmd } from './host/backend/process-scan.js'
import {
  canRestartGateway,
  noteGatewayRestartFailure,
  noteGatewayRestartSuccess,
} from './host/backend/restart.js'
import { killGatewayTree, spawnGatewayChild } from './host/backend/spawn.js'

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

export interface SupervisorDeps {
  port: number
  spawnGateway(port: number): GatewayChild
  probePort(port: number): Promise<'free' | 'listening'>
  healthProbe(signal?: AbortSignal): Promise<HealthPayload | null>
  hostId(): string
  killTree(child: GatewayChild): Promise<void>
  now(): number
  setTimeout(handler: () => void, ms: number): Timer
  clearTimeout(timer: Timer): void
}

/** Structured refusal: the port belongs to another DSH host (or an unknown service). */
export interface BackendOwnerFailure {
  ok: false
  stage: 'config'
  code: 'GATEWAY_IN_USE'
  root_cause: string
  fix: string
  fallback: { kind: 'unavailable'; summary: string }
  evidence: { port: number; owner: Record<string, unknown> }
}

export type EnsureResult =
  { ok: true; adopted: boolean; failure?: null } | { ok: false; failure?: BackendOwnerFailure }

export interface HostSupervisor {
  ensureReady(): Promise<EnsureResult>
  endpoint(): { port: number; baseUrl: string }
  lastFailure(): BackendOwnerFailure | null
  stop(): Promise<void>
}

const WATCHDOG_INTERVAL_MS = 15000
const PROBE_MISSES_BEFORE_RESTART = 2
const READY_POLL_MS = 300
const READY_ATTEMPTS = 25
const STOP_WAIT_MS = 2000
const LISTENER_PROBE_MS = 800

interface SupervisorState {
  deps: SupervisorDeps
  child: GatewayChild | null
  stopped: boolean
  starting: Promise<EnsureResult> | null
  watchdog: Timer | null
  ticking: boolean
  probeMisses: number
  lastFailure: BackendOwnerFailure | null
}

function alive(child: GatewayChild | null): boolean {
  return !!child && child.exitCode === null && child.signalCode === null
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

/** One ownership rule: an empty owner is a legacy/test Gateway we may adopt. */
function ownershipFailure(
  state: SupervisorState,
  health: HealthPayload,
): BackendOwnerFailure | null {
  const gateway = asRecord(asRecord(health).gateway)
  const ownerHost = typeof gateway.hostId === 'string' ? gateway.hostId : ''
  if (!ownerHost || ownerHost === state.deps.hostId()) return null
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

function unknownListenerFailure(state: SupervisorState): BackendOwnerFailure {
  return gatewayInUse(
    state.deps.port,
    {},
    '正在监听，但 /health 没有返回可识别的 Gateway 健康信息；本 host 不复用未知服务。',
  )
}

async function safeHealth(
  state: SupervisorState,
  signal?: AbortSignal,
): Promise<HealthPayload | null> {
  try {
    return await state.deps.healthProbe(signal)
  } catch {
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
    const health = await safeHealth(state)
    if (health) return health
    await sleepTimer(state, READY_POLL_MS)
  }
  return null
}

function watchChild(state: SupervisorState, target: GatewayChild): void {
  const forget = () => {
    if (state.child === target) state.child = null
  }
  target.once('exit', forget)
  target.once('error', forget)
}

function armWatchdog(state: SupervisorState): void {
  if (state.stopped || state.ticking || state.watchdog !== null) return
  state.watchdog = state.deps.setTimeout(() => {
    state.watchdog = null
    void watchdogTick(state)
  }, WATCHDOG_INTERVAL_MS)
}

async function restartOwnedGateway(state: SupervisorState): Promise<void> {
  if (!canRestartGateway(state.deps.now())) return
  const current = state.child
  state.child = null
  if (current && alive(current)) {
    try {
      await state.deps.killTree(current)
    } catch {
      /* the port probe decides whether the old process is really gone */
    }
  } else if (!current) {
    // An adopted Gateway (same host / legacy, no owner) has no child handle. Clear
    // a hung listener the same way the alpha.1 watchdog did: SIGTERM, then SIGKILL.
    try {
      killBackendByCmd(state.deps.port, 'SIGTERM')
    } catch {
      /* best effort */
    }
    await sleepTimer(state, 1200)
    try {
      killBackendByCmd(state.deps.port, 'SIGKILL')
    } catch {
      /* best effort */
    }
  }
  const result = await ensureReadyImpl(state)
  if (result.ok) noteGatewayRestartSuccess()
  else noteGatewayRestartFailure(state.deps.now())
}

async function watchdogTick(state: SupervisorState): Promise<void> {
  if (state.stopped) return
  state.ticking = true
  try {
    if (isPaused()) return
    const health = await safeHealth(state)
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
  state.probeMisses = 0
  noteGatewayRestartSuccess()
  armWatchdog(state)
  return { ok: true, adopted: true }
}

function failEnsure(state: SupervisorState, failure?: BackendOwnerFailure): EnsureResult {
  state.lastFailure = failure ?? null
  return failure ? { ok: false, failure } : { ok: false }
}

/** Adopt a listening Gateway after the hostId check, or fail closed. */
async function adoptFromPort(state: SupervisorState): Promise<EnsureResult> {
  const health = await safeHealth(state)
  if (!health) return failEnsure(state, unknownListenerFailure(state))
  const failure = ownershipFailure(state, health)
  if (failure) return failEnsure(state, failure)
  return adoptGateway(state)
}

/** Spawn one parent, wait for /health, then apply the same ownership rule. */
async function spawnAndWait(state: SupervisorState): Promise<EnsureResult> {
  if (isPaused()) return { ok: false }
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
  let spawned: GatewayChild
  try {
    spawned = state.deps.spawnGateway(state.deps.port)
  } catch {
    return failEnsure(state)
  }
  state.child = spawned
  watchChild(state, spawned)
  const health = await waitForHealth(state)
  if (!health) return failEnsure(state)
  const failure = ownershipFailure(state, health)
  if (failure) return failEnsure(state, failure)
  state.lastFailure = null
  state.probeMisses = 0
  noteGatewayRestartSuccess()
  armWatchdog(state)
  return { ok: true, adopted: false }
}

async function runEnsure(state: SupervisorState): Promise<EnsureResult> {
  const listening = (await state.deps.probePort(state.deps.port)) === 'listening'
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

async function stopSupervisor(state: SupervisorState): Promise<void> {
  state.stopped = true
  if (state.watchdog !== null) {
    state.deps.clearTimeout(state.watchdog)
    state.watchdog = null
  }
  const current = state.child
  state.child = null
  if (!current) return
  const exited = waitForExit(state, current, STOP_WAIT_MS)
  try {
    await state.deps.killTree(current)
  } catch {
    /* stop is best effort; the wait below still bounds the call */
  }
  await exited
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
    probeMisses: 0,
    lastFailure: null,
  }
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

/** Production dependencies for one port. 1.3 replaces the health probe with gateway-client. */
export function productionDeps(port: number): SupervisorDeps {
  return {
    port,
    spawnGateway: (target) => {
      // Contract/unit tests exercise the unreachable path on a closed port; they
      // must never spawn a real Gateway from inside the suite.
      if (process.env.DSH_BLENDER_TEST_NO_SPAWN === '1') {
        throw new Error('Gateway spawn disabled by DSH_BLENDER_TEST_NO_SPAWN')
      }
      return spawnGatewayChild(target) as unknown as GatewayChild
    },
    probePort: probePortListener,
    healthProbe: (signal) => clientFor(port).health(signal),
    hostId: () => hostIdentity(),
    killTree: (target) => killGatewayTree(target as unknown as ChildProcess),
    now: () => Date.now(),
    setTimeout: (handler, ms) => setTimeout(handler, ms),
    clearTimeout: (timer) => clearTimeout(timer),
  }
}

const supervisors = new Map<number, HostSupervisor>()

/**
 * The production construction point: one supervisor per port, recreated after a
 * previous plugin load stopped it. Tools and lifecycle in one plugin load share
 * this instance, so they cannot disagree about whether the Gateway is running.
 */
export function supervisorFor(port: number): HostSupervisor {
  const existing = supervisors.get(port)
  if (existing) return existing
  const supervisor = createSupervisor(productionDeps(port))
  const registered: HostSupervisor = {
    ensureReady: () => supervisor.ensureReady(),
    endpoint: () => supervisor.endpoint(),
    lastFailure: () => supervisor.lastFailure(),
    stop: async () => {
      // Drop the registry entry before awaiting the kill so a re-apply on the same
      // port builds a fresh supervisor instead of reusing the stopping one.
      if (supervisors.get(port) === registered) supervisors.delete(port)
      await supervisor.stop()
    },
  }
  supervisors.set(port, registered)
  return registered
}

/** Test seam: forget every cached supervisor without touching live processes. */
export function resetSupervisorsForTest(): void {
  supervisors.clear()
}
