/**
 * port-switch host-side Gateway port-switch transaction.
 *
 * The host is the only waiter: it asks the current Gateway for a fresh
 * occupancy snapshot, sets the switch guard, stops sessions with explicit
 * host-scoped calls, stops the old Gateway, starts a guarded new Gateway,
 * commits profile config and the shared endpoint record, and only then
 * activates the new Gateway with `switch_end`. Any failure rolls back the
 * persistent state and restores the old Gateway; stopped sessions are never
 * recreated and are reported truthfully in `recovery`.
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { asRecord } from '../contracts/dynamic.js'
import type { GatewayClient, GatewayRequest } from '../gateway-client/index.js'
import { probePortListener } from '../supervisor.js'
import type { SwitchPhase } from '../supervisor.js'
import { createSwitchTargetSupervisor, registerSwitchedTarget } from './supervisor-wiring.js'
import {
  restoreHostEndpointSnapshot,
  snapshotHostEndpoint,
  writeHostEndpoint,
} from './endpoint-registry.js'
import type { HostEndpointInput, HostEndpointSnapshot } from './endpoint-registry.js'
import type { EffectivePortResolution } from './backend/index.js'
import {
  bindingControlFor,
  type GatewayBinding,
  type GatewayBindingTarget,
} from './gateway-binding.js'

type JsonRecord = Record<string, unknown>

export interface OccupancyLike {
  revision: string
  generatedAt: number
  sessions: Array<Record<string, unknown>>
  categories: string[]
  counts: { userGui: number; virtualGui: number; activePy: number }
  starting: { count: number }
  canConfirm: boolean
  blocking: Array<Record<string, unknown>>
}

export type PortSwitchFailedStage =
  | 'query_occupancy'
  | 'guard_begin'
  | 'stop_sessions'
  | 'stop_old_gateway'
  | 'start_new_gateway'
  | 'write_profile_config'
  | 'publish_shared_entry'
  | 'activate_new_gateway'
  | 'restore_old_gateway'

export interface PortSwitchSuccess {
  effectivePort: number
  source: EffectivePortResolution['source']
  locked: boolean
  gateway: { status: 'ready'; port: number; hostId: string }
  switched: true
  previousPort: number
}

export interface SwitchRecovery {
  oldGatewayRestored: boolean
  newGatewayStopped: boolean
  configRestored: boolean
  sharedEntryRestored: boolean
  gatewayAvailable: boolean
  activePort: number | null
  effectivePort: number
  stoppedSessionIds: string[]
  sessionsRestored: boolean
  sessionsRestorable: boolean
  sessionFollowUp: 'none' | 'reattach_user_gui' | 'restart_virtual_gui' | 'mixed'
}

export type PortSwitchFailureCode =
  | 'invalid_params'
  | 'forbidden'
  | 'port_locked'
  | 'switch_in_progress'
  | 'confirmation_required'
  | 'confirmation_stale'
  | 'switch_blocked'
  | 'switch_failed'
  | 'gateway_unreachable'

export interface PortSwitchFailure {
  ok: false
  code: PortSwitchFailureCode
  message: string
  details: JsonRecord
}

export type PortSwitchResult = { ok: true; value: PortSwitchSuccess } | PortSwitchFailure

export interface ProfileConfigIO {
  read(file: string): Buffer | null
  writeAtomic(file: string, bytes: Buffer): void
  remove(file: string): void
}

export interface SharedEndpointIO {
  snapshot(hostId: string, sharedHome: string): HostEndpointSnapshot
  write(input: HostEndpointInput, sharedHome: string): void
  restore(hostId: string, sharedHome: string, snapshot: HostEndpointSnapshot): boolean
}

export interface PortSwitchDeps {
  configIO?: ProfileConfigIO
  endpointIO?: SharedEndpointIO
  createTarget?: (
    port: number,
    bootGuard: { id: string; startedAt: number } | null,
  ) => Promise<GatewayBindingTarget> | GatewayBindingTarget
  stopOld?: (target: GatewayBindingTarget) => Promise<void>
  restoreOld?: (port: number) => Promise<GatewayBindingTarget | null>
  probePort?: (port: number) => Promise<'free' | 'listening'>
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  randomId?: () => string
  onActivated?: (oldPort: number, newPort: number, target: GatewayBindingTarget) => void
  onRestored?: (port: number, target: GatewayBindingTarget) => void
  waitPortFreeMs?: number
  waitPortFreePollMs?: number
  hostActionTimeoutMs?: number
}

export interface PortSwitchContextInit {
  hostId: string
  profileLabel: string
  sharedHome: string
  profileConfigPath: string
  effectivePort: EffectivePortResolution
  deps?: PortSwitchDeps
}

export interface PortSwitchContext extends PortSwitchContextInit {
  effectivePort: EffectivePortResolution
  inFlight: { startedAt: number; targetPort?: number; phase: SwitchPhase } | null
}

const contexts = new WeakMap<GatewayBinding, PortSwitchContext>()

export function registerPortSwitchContext(
  binding: GatewayBinding,
  init: PortSwitchContextInit,
): PortSwitchContext {
  const context: PortSwitchContext = {
    ...init,
    effectivePort: { ...init.effectivePort },
    inFlight: null,
  }
  contexts.set(binding, context)
  return context
}

export function portSwitchContextFor(binding: GatewayBinding): PortSwitchContext | null {
  return contexts.get(binding) ?? null
}

function errorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    const code = (error as { code?: unknown }).code
    if (typeof code === 'string' && code.trim()) return code.trim()
  }
  if (error instanceof Error) {
    const m = /^[A-Za-z0-9_.-]+/.exec(error.message)
    if (m) return m[0]
  }
  return 'error'
}

function failure(
  code: PortSwitchFailureCode,
  message: string,
  details: JsonRecord = {},
): PortSwitchFailure {
  return { ok: false, code, message, details }
}

function occupancyDetails(value: OccupancyLike): JsonRecord {
  return {
    revision: value.revision,
    generatedAt: value.generatedAt,
    sessions: value.sessions,
    categories: value.categories,
    counts: value.counts,
    starting: value.starting,
    canConfirm: value.canConfirm,
    blocking: value.blocking,
  }
}

export function parseOccupancySnapshot(raw: unknown): OccupancyLike | null {
  return parseOccupancy(raw)
}

function parseOccupancy(raw: unknown): OccupancyLike | null {
  const row = asRecord(raw)
  if (typeof row.revision !== 'string' || !row.revision) return null
  if (typeof row.generatedAt !== 'number') return null
  if (
    !Array.isArray(row.sessions) ||
    !Array.isArray(row.blocking) ||
    !Array.isArray(row.categories)
  )
    return null
  const counts = asRecord(row.counts)
  const starting = asRecord(row.starting)
  if (
    typeof counts.userGui !== 'number' ||
    typeof counts.virtualGui !== 'number' ||
    typeof counts.activePy !== 'number' ||
    typeof starting.count !== 'number' ||
    typeof row.canConfirm !== 'boolean'
  ) {
    return null
  }
  return {
    revision: row.revision,
    generatedAt: row.generatedAt,
    sessions: row.sessions.map((item) => asRecord(item)),
    categories: row.categories.filter((item): item is string => typeof item === 'string'),
    counts: {
      userGui: counts.userGui,
      virtualGui: counts.virtualGui,
      activePy: counts.activePy,
    },
    starting: { count: starting.count },
    canConfirm: row.canConfirm,
    blocking: row.blocking.map((item) => asRecord(item)),
  }
}

function failureMessage(failureRecord: JsonRecord): string {
  if (typeof failureRecord.root_cause === 'string' && failureRecord.root_cause) {
    return failureRecord.root_cause
  }
  if (typeof failureRecord.message === 'string' && failureRecord.message) {
    return failureRecord.message
  }
  if (typeof failureRecord.error === 'string' && failureRecord.error) {
    return failureRecord.error
  }
  if (typeof failureRecord.code === 'string' && failureRecord.code) return failureRecord.code
  return 'Gateway request failed'
}

function switchInProgressBody(
  phase: string,
  startedAt: number,
  targetPort?: number,
): PortSwitchFailure {
  return failure('switch_in_progress', 'Gateway 端口切换进行中（phase=' + phase + '）', {
    phase,
    startedAt,
    ...(targetPort === undefined ? {} : { targetPort }),
  })
}

export function buildUpdatedProfileConfig(existing: Buffer | null, port: number): Buffer {
  let object: JsonRecord = {}
  if (existing && existing.length > 0) {
    const text = existing.toString('utf8').replace(/^\uFEFF/, '')
    if (text.trim()) {
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        throw new Error('invalid_profile_config')
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('invalid_profile_config')
      }
      object = { ...(parsed as JsonRecord) }
    }
  }
  object.gatewayPort = port
  return Buffer.from(JSON.stringify(object, null, 2) + '\n', 'utf8')
}

const defaultConfigIO: ProfileConfigIO = {
  read(file) {
    try {
      return fs.readFileSync(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  },
  writeAtomic(file, bytes) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp =
      file +
      '.tmp-' +
      String(process.pid) +
      '-' +
      String(Date.now()) +
      '-' +
      Math.random().toString(16).slice(2)
    let fd: number | null = null
    try {
      fd = fs.openSync(tmp, 'wx', 0o600)
      fs.writeFileSync(fd, bytes)
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = null
      fs.renameSync(tmp, file)
      try {
        const dirFd = fs.openSync(path.dirname(file), 'r')
        try {
          fs.fsyncSync(dirFd)
        } finally {
          fs.closeSync(dirFd)
        }
      } catch {
        /* directory fsync is best effort on Windows */
      }
    } catch (error) {
      if (fd !== null) {
        try {
          fs.closeSync(fd)
        } catch {
          /* ignore */
        }
      }
      try {
        fs.unlinkSync(tmp)
      } catch {
        /* ignore */
      }
      throw error
    }
  },
  remove(file) {
    try {
      fs.unlinkSync(file)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  },
}

const defaultEndpointIO: SharedEndpointIO = {
  snapshot(hostId, sharedHome) {
    return snapshotHostEndpoint(hostId, { sharedHome })
  },
  write(input, sharedHome) {
    writeHostEndpoint(input, { sharedHome })
  },
  restore(hostId, sharedHome, snapshot) {
    return restoreHostEndpointSnapshot(hostId, snapshot, { sharedHome })
  },
}

const defaultDeps: Required<
  Pick<
    PortSwitchDeps,
    | 'configIO'
    | 'endpointIO'
    | 'createTarget'
    | 'stopOld'
    | 'probePort'
    | 'sleep'
    | 'now'
    | 'randomId'
    | 'waitPortFreeMs'
    | 'waitPortFreePollMs'
    | 'hostActionTimeoutMs'
  >
> = {
  configIO: defaultConfigIO,
  endpointIO: defaultEndpointIO,
  createTarget: (port, bootGuard) => createSwitchTargetSupervisor(port, bootGuard),
  stopOld: (target) => target.supervisor.stop(),
  probePort: (port) => probePortListener(port, 800),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
  randomId: () => 'swg-' + randomUUID(),
  waitPortFreeMs: 5000,
  waitPortFreePollMs: 100,
  hostActionTimeoutMs: 10_000,
}

async function safeStopTarget(target: GatewayBindingTarget | null): Promise<boolean> {
  if (!target) return true
  try {
    await target.supervisor.stop()
    return true
  } catch {
    return false
  }
}

async function targetHealth(
  target: GatewayBindingTarget,
  hostId: string,
  port: number,
): Promise<JsonRecord | null> {
  try {
    const health = await target.client.health()
    const gateway = asRecord(asRecord(health).gateway)
    if (!health) return null
    if (gateway.hostId !== hostId) return null
    if (typeof gateway.port === 'number' && gateway.port !== port) return null
    return gateway
  } catch {
    return null
  }
}

async function hostAction(
  client: GatewayClient,
  hostId: string,
  action: string,
  payload: JsonRecord,
  timeoutMs: number,
): Promise<{ ok: true; body: JsonRecord } | { ok: false; failure: JsonRecord }> {
  const req: GatewayRequest = {
    method: 'POST',
    path: '/lease',
    hostScope: { hostId },
    timeoutMs,
    body: { action, ...payload },
  }
  try {
    const result = await client.requestJson<JsonRecord>(req)
    if (!result.ok) return { ok: false, failure: asRecord(result.failure) }
    const body = asRecord(result.value)
    if (body.ok === false) return { ok: false, failure: body }
    return { ok: true, body }
  } catch (error) {
    return {
      ok: false,
      failure: {
        code: 'gateway_unreachable',
        root_cause: error instanceof Error ? error.message : String(error),
        transport: true,
      },
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type ResolvedPortSwitchDeps = typeof defaultDeps & PortSwitchDeps

interface PortSwitchRunState {
  binding: GatewayBinding
  ctx: PortSwitchContext
  deps: ResolvedPortSwitchDeps
  control: ReturnType<typeof bindingControlFor>
  request: { port?: unknown; confirm?: unknown; revision?: unknown }
  targetPort: number
  startedAt: number
  rawOld: GatewayClient
  oldTarget: GatewayBindingTarget
  oldPort: number
  oldEffectivePort: number
  hostTimeoutMs: number
  switchingStarted: boolean
  guardId: string
  guardStartedAt: number
  guardActive: boolean
  stoppedSessions: Array<{ sessionId: string; kind: string }>
  newTarget: GatewayBindingTarget | null
  oldWasStopped: boolean
  configSnapshot: Buffer | null | undefined
  nextConfigBytes: Buffer | null
  sharedSnapshot: HostEndpointSnapshot | undefined
  configWritten: boolean
  sharedWritten: boolean
  newGatewayStopped: boolean
  newGatewayHealth: JsonRecord | null
}

type PortRequestValidation =
  { kind: 'failure'; result: PortSwitchResult } | { kind: 'ok'; targetPort: number }

function validatePortSwitchRequest(
  ctx: PortSwitchContext,
  request: { port?: unknown; confirm?: unknown; revision?: unknown },
  control: ReturnType<typeof bindingControlFor>,
): PortRequestValidation {
  if (
    typeof request.port !== 'number' ||
    !Number.isInteger(request.port) ||
    request.port < 1 ||
    request.port > 65535
  ) {
    return {
      kind: 'failure',
      result: failure('invalid_params', 'port must be an integer between 1 and 65535', {
        field: 'port',
        reason: 'port must be an integer between 1 and 65535',
      }),
    }
  }
  if (request.confirm !== undefined && typeof request.confirm !== 'boolean') {
    return {
      kind: 'failure',
      result: failure('invalid_params', 'confirm must be a boolean', {
        field: 'confirm',
        reason: 'confirm must be a boolean',
      }),
    }
  }
  if (
    request.revision !== undefined &&
    (typeof request.revision !== 'string' || request.revision.trim().length === 0)
  ) {
    return {
      kind: 'failure',
      result: failure('invalid_params', 'revision must be a non-empty string', {
        field: 'revision',
        reason: 'revision must be a non-empty string',
      }),
    }
  }
  const targetPort = request.port
  if (targetPort === ctx.effectivePort.port) {
    return {
      kind: 'failure',
      result: failure('invalid_params', 'new port equals the current effective port', {
        field: 'port',
        reason: 'port equals current effectivePort',
      }),
    }
  }
  if (ctx.effectivePort.locked) {
    return {
      kind: 'failure',
      result: failure('port_locked', 'the effective port is locked by an explicit override', {
        effectivePort: ctx.effectivePort.port,
        source: ctx.effectivePort.source,
        locked: true,
      }),
    }
  }
  const existingSwitch = control?.switching() ?? null
  if (ctx.inFlight || existingSwitch) {
    if (existingSwitch) {
      return {
        kind: 'failure',
        result: switchInProgressBody(
          existingSwitch.phase,
          existingSwitch.startedAt,
          existingSwitch.targetPort ?? targetPort,
        ),
      }
    }
    return {
      kind: 'failure',
      result: switchInProgressBody(
        ctx.inFlight!.phase,
        ctx.inFlight!.startedAt,
        ctx.inFlight!.targetPort ?? targetPort,
      ),
    }
  }
  return { kind: 'ok', targetPort }
}

type PreparedPortSwitch =
  { kind: 'failure'; result: PortSwitchResult } | { kind: 'ok'; state: PortSwitchRunState }

function preparePortSwitch(
  binding: GatewayBinding,
  request: { port?: unknown; confirm?: unknown; revision?: unknown },
): PreparedPortSwitch {
  const context = contexts.get(binding)
  if (!context) {
    return {
      kind: 'failure',
      result: failure('gateway_unreachable', 'host port-switch context is not registered', {
        operation: 'gateway-port-set',
        targetPort: typeof request.port === 'number' ? request.port : null,
        cause: 'missing_port_switch_context',
      }),
    }
  }
  const ctx: PortSwitchContext = context
  const deps = { ...defaultDeps, ...(ctx.deps ?? {}) }
  const control = bindingControlFor(binding)
  const validation = validatePortSwitchRequest(ctx, request, control)
  if (validation.kind === 'failure') return validation
  const targetPort = validation.targetPort
  const startedAt = deps.now()
  ctx.inFlight = { startedAt, targetPort, phase: 'guarding' }
  try {
    control?.beginSwitch({ phase: 'guarding', startedAt, targetPort })
  } catch {
    ctx.inFlight = null
    return { kind: 'failure', result: switchInProgressBody('guarding', startedAt, targetPort) }
  }
  const rawOld = control ? control.rawClient() : binding.client
  const oldTarget: GatewayBindingTarget = control
    ? control.target()
    : { supervisor: binding.supervisor, client: binding.client }
  const oldEffectivePort = ctx.effectivePort.port
  const oldPort = oldTarget.supervisor.endpoint().port
  return {
    kind: 'ok',
    state: {
      binding,
      ctx,
      deps,
      control,
      request,
      targetPort,
      startedAt,
      rawOld,
      oldTarget,
      oldPort,
      oldEffectivePort,
      hostTimeoutMs: deps.hostActionTimeoutMs,
      switchingStarted: control !== null,
      guardId: '',
      guardStartedAt: startedAt,
      guardActive: false,
      stoppedSessions: [],
      newTarget: null,
      oldWasStopped: false,
      configSnapshot: undefined,
      nextConfigBytes: null,
      sharedSnapshot: undefined,
      configWritten: false,
      sharedWritten: false,
      newGatewayStopped: true,
      newGatewayHealth: null,
    },
  }
}

function updateSwitchPhase(state: PortSwitchRunState, phase: SwitchPhase): void {
  state.control?.setSwitchPhase(phase)
  if (state.ctx.inFlight) state.ctx.inFlight.phase = phase
}

function clearSwitch(state: PortSwitchRunState): void {
  if (state.switchingStarted) {
    state.control?.endSwitch()
    state.switchingStarted = false
  }
  state.ctx.inFlight = null
}

async function endGuard(state: PortSwitchRunState): Promise<void> {
  if (!state.guardActive) return
  state.guardActive = false
  await hostAction(
    state.rawOld,
    state.ctx.hostId,
    'switch_end',
    { guardId: state.guardId },
    state.hostTimeoutMs,
  ).catch(() => undefined)
}

async function queryOccupancy(
  state: PortSwitchRunState,
  client: GatewayClient,
): Promise<{ ok: true; occupancy: OccupancyLike } | { ok: false; failure: JsonRecord }> {
  const result = await hostAction(
    client,
    state.ctx.hostId,
    'switch_occupancy',
    {},
    state.hostTimeoutMs,
  )
  if (!result.ok) return result
  const occupancy = parseOccupancy(result.body.occupancy)
  if (!occupancy) {
    return {
      ok: false,
      failure: {
        code: 'invalid_occupancy',
        root_cause: 'switch_occupancy returned an invalid snapshot',
      },
    }
  }
  return { ok: true, occupancy }
}

function recoveryFromValues(input: {
  oldGatewayRestored: boolean
  newGatewayStopped: boolean
  configRestored: boolean
  sharedEntryRestored: boolean
  gatewayAvailable: boolean
  activePort: number | null
  effectivePort: number
  stoppedSessions: Array<{ sessionId: string; kind: string }>
}): SwitchRecovery {
  const ids = input.stoppedSessions.map((row) => row.sessionId)
  const kinds = new Set(input.stoppedSessions.map((row) => row.kind))
  const hasUser = kinds.has('user-gui')
  const hasVirtual = kinds.has('virtual-gui')
  const followUp: SwitchRecovery['sessionFollowUp'] =
    ids.length === 0
      ? 'none'
      : hasUser && hasVirtual
        ? 'mixed'
        : hasUser
          ? 'reattach_user_gui'
          : 'restart_virtual_gui'
  return {
    oldGatewayRestored: input.oldGatewayRestored,
    newGatewayStopped: input.newGatewayStopped,
    configRestored: input.configRestored,
    sharedEntryRestored: input.sharedEntryRestored,
    gatewayAvailable: input.gatewayAvailable,
    activePort: input.activePort,
    effectivePort: input.effectivePort,
    stoppedSessionIds: ids,
    sessionsRestored: ids.length === 0,
    sessionsRestorable: ids.length === 0,
    sessionFollowUp: followUp,
  }
}

function makeRecovery(
  state: PortSwitchRunState,
  input: {
    oldGatewayRestored: boolean
    newGatewayStopped: boolean
    configRestored: boolean
    sharedEntryRestored: boolean
    gatewayAvailable: boolean
    activePort: number | null
    stoppedSessions: Array<{ sessionId: string; kind: string }>
  },
): SwitchRecovery {
  return recoveryFromValues({ ...input, effectivePort: state.oldEffectivePort })
}

function queryFailureToResult(
  state: PortSwitchRunState,
  failureRecord: JsonRecord,
): PortSwitchResult {
  const code = typeof failureRecord.code === 'string' ? failureRecord.code : ''
  if (code === 'gateway_unreachable' || failureRecord.transport === true) {
    return failure('gateway_unreachable', failureMessage(failureRecord), {
      operation: 'gateway-port-set',
      targetPort: state.targetPort,
      cause: failureMessage(failureRecord),
    })
  }
  if (code === 'switch_in_progress') {
    const evidence = asRecord(failureRecord.evidence)
    const source = Object.prototype.hasOwnProperty.call(evidence, 'phase')
      ? evidence
      : failureRecord
    const phase = typeof source.phase === 'string' ? source.phase : 'guarding'
    const startedAt =
      typeof source.startedAt === 'number' && Number.isFinite(source.startedAt)
        ? source.startedAt
        : state.startedAt
    return switchInProgressBody(phase, startedAt, state.targetPort)
  }
  return failure('switch_failed', failureMessage(failureRecord), {
    failedStage: 'query_occupancy',
    retryable: false,
    causeCode: code || 'unknown',
    recovery: makeRecovery(state, {
      oldGatewayRestored: true,
      newGatewayStopped: true,
      configRestored: true,
      sharedEntryRestored: true,
      gatewayAvailable: true,
      activePort: state.oldPort,
      stoppedSessions: [],
    }),
  })
}

function confirmOccupancyRequest(
  state: PortSwitchRunState,
  occupancy: OccupancyLike,
  request: { port?: unknown; confirm?: unknown; revision?: unknown },
): PortSwitchResult | null {
  if (occupancy.blocking.length > 0) {
    clearSwitch(state)
    return failure(
      'switch_blocked',
      '端口切换被阻塞：存在 starting 或 activePy 状态（即使 confirm 也不能停止）',
      occupancyDetails(occupancy),
    )
  }
  if (occupancy.canConfirm && request.confirm !== true) {
    clearSwitch(state)
    return failure(
      'confirmation_required',
      '存在可停止的 GUI 会话；确认后将停止这些会话并重启 Gateway。停止旧 Gateway 会中断 headless jobs/vision worker 等后台工作。',
      occupancyDetails(occupancy),
    )
  }
  if (occupancy.canConfirm && request.revision === undefined) {
    clearSwitch(state)
    return failure('invalid_params', 'revision is required to confirm session cleanup', {
      field: 'revision',
      reason: 'revision is required when canConfirm is true',
    })
  }
  return null
}

async function mapBeginGuardFailure(
  state: PortSwitchRunState,
  f: JsonRecord,
  occupancy: OccupancyLike,
): Promise<PortSwitchResult> {
  const code = typeof f.code === 'string' ? f.code : ''
  const evidence = asRecord(f.evidence)
  if (code === 'confirmation_stale' || code === 'switch_blocked') {
    let occ = parseOccupancy(evidence.occupancy)
    if (!occ) {
      const fresh = await queryOccupancy(state, state.rawOld)
      if (fresh.ok) occ = fresh.occupancy
    }
    clearSwitch(state)
    if (code === 'confirmation_stale') {
      return failure('confirmation_stale', failureMessage(f), occ ? occupancyDetails(occ) : {})
    }
    if (occ) return failure('switch_blocked', failureMessage(f), occupancyDetails(occ))
    const blocking = Array.isArray(evidence.blocking) ? evidence.blocking : []
    return failure('switch_blocked', failureMessage(f), {
      ...occupancyDetails(occupancy),
      canConfirm: false,
      blocking: blocking.map((item) => asRecord(item)),
    })
  }
  if (code === 'switch_in_progress') {
    const source = Object.prototype.hasOwnProperty.call(evidence, 'phase') ? evidence : f
    const phase = typeof source.phase === 'string' ? source.phase : 'guarding'
    const at =
      typeof source.startedAt === 'number' && Number.isFinite(source.startedAt)
        ? source.startedAt
        : state.startedAt
    clearSwitch(state)
    return switchInProgressBody(phase, at, state.targetPort)
  }
  if (code === 'forbidden' || code === 'invalid_params') {
    clearSwitch(state)
    return failure(code, failureMessage(f), {
      ...(code === 'forbidden' ? { required: 'owner' } : {}),
    })
  }
  clearSwitch(state)
  return failure('switch_failed', failureMessage(f), {
    failedStage: 'guard_begin',
    retryable: true,
    causeCode: code || 'guard_begin_failed',
    recovery: makeRecovery(state, {
      oldGatewayRestored: true,
      newGatewayStopped: true,
      configRestored: true,
      sharedEntryRestored: true,
      gatewayAvailable: true,
      activePort: state.oldPort,
      stoppedSessions: [],
    }),
  })
}

async function beginGuardStage(
  state: PortSwitchRunState,
  occupancy: OccupancyLike,
  request: { port?: unknown; confirm?: unknown; revision?: unknown },
): Promise<PortSwitchResult | null> {
  const beginRevision =
    occupancy.canConfirm && typeof request.revision === 'string'
      ? request.revision
      : typeof request.revision === 'string'
        ? request.revision
        : occupancy.revision
  const beginPayload: JsonRecord = { revision: beginRevision }
  if (request.confirm === true) beginPayload.confirm = true
  const begin = await hostAction(
    state.rawOld,
    state.ctx.hostId,
    'switch_begin',
    beginPayload,
    state.hostTimeoutMs,
  )
  if (!begin.ok) return await mapBeginGuardFailure(state, begin.failure, occupancy)
  state.guardId =
    typeof begin.body.guardId === 'string' && begin.body.guardId.trim() ? begin.body.guardId : ''
  if (!state.guardId) {
    clearSwitch(state)
    return failure('switch_failed', 'switch_begin returned no guardId', {
      failedStage: 'guard_begin',
      retryable: true,
      causeCode: 'missing_guard_id',
      recovery: makeRecovery(state, {
        oldGatewayRestored: true,
        newGatewayStopped: true,
        configRestored: true,
        sharedEntryRestored: true,
        gatewayAvailable: true,
        activePort: state.oldPort,
        stoppedSessions: [],
      }),
    })
  }
  state.guardStartedAt =
    typeof begin.body.startedAt === 'number' && Number.isFinite(begin.body.startedAt)
      ? begin.body.startedAt
      : state.startedAt
  state.guardActive = true
  return null
}

async function snapshotBeforeMutation(state: PortSwitchRunState): Promise<PortSwitchResult | null> {
  try {
    state.configSnapshot = state.deps.configIO.read(state.ctx.profileConfigPath)
    state.nextConfigBytes = buildUpdatedProfileConfig(state.configSnapshot, state.targetPort)
  } catch (error) {
    await endGuard(state)
    clearSwitch(state)
    return failure('switch_failed', 'cannot prepare profile config: ' + errorMessage(error), {
      failedStage: 'write_profile_config',
      retryable: true,
      causeCode: errorCode(error),
      recovery: makeRecovery(state, {
        oldGatewayRestored: true,
        newGatewayStopped: true,
        configRestored: true,
        sharedEntryRestored: true,
        gatewayAvailable: true,
        activePort: state.oldPort,
        stoppedSessions: [],
      }),
    })
  }
  try {
    state.sharedSnapshot = state.deps.endpointIO.snapshot(state.ctx.hostId, state.ctx.sharedHome)
  } catch (error) {
    await endGuard(state)
    clearSwitch(state)
    return failure('switch_failed', 'cannot snapshot shared endpoint: ' + errorMessage(error), {
      failedStage: 'publish_shared_entry',
      retryable: true,
      causeCode: errorCode(error),
      recovery: makeRecovery(state, {
        oldGatewayRestored: true,
        newGatewayStopped: true,
        configRestored: true,
        sharedEntryRestored: true,
        gatewayAvailable: true,
        activePort: state.oldPort,
        stoppedSessions: [],
      }),
    })
  }
  return null
}

async function stopSessionsStage(
  state: PortSwitchRunState,
  occupancy: OccupancyLike,
): Promise<PortSwitchResult | null> {
  if (occupancy.sessions.length === 0) return null
  updateSwitchPhase(state, 'stopping_sessions')
  for (const row of occupancy.sessions) {
    const sessionId = typeof row.sessionId === 'string' ? row.sessionId : ''
    const kind = typeof row.kind === 'string' ? row.kind : ''
    if (!sessionId || (kind !== 'user-gui' && kind !== 'virtual-gui')) continue
    const fresh = await queryOccupancy(state, state.rawOld)
    if (!fresh.ok) {
      const code =
        typeof fresh.failure.code === 'string' ? fresh.failure.code : 'gateway_unreachable'
      return await rollbackAndFail(state, 'stop_sessions', code)
    }
    const occupiedRow = fresh.occupancy.sessions.find((item) => item.sessionId === sessionId)
    if (occupiedRow && occupiedRow.activePy) {
      await endGuard(state)
      clearSwitch(state)
      return failure(
        'switch_blocked',
        '会话在停止前出现 activePy，已中止端口切换并保留旧 Gateway',
        occupancyDetails(fresh.occupancy),
      )
    }
    const action = kind === 'virtual-gui' ? 'switch_stop' : 'switch_release'
    const cleanup = await hostAction(
      state.rawOld,
      state.ctx.hostId,
      action,
      { guardId: state.guardId, sessionId },
      state.hostTimeoutMs,
    )
    if (!cleanup.ok) {
      const f = cleanup.failure
      const code = typeof f.code === 'string' ? f.code : ''
      const evidence = asRecord(f.evidence)
      if (code === 'switch_blocked' && evidence.reason === 'active_py') {
        await endGuard(state)
        clearSwitch(state)
        const latest = await queryOccupancy(state, state.rawOld)
        if (latest.ok) {
          return failure(
            'switch_blocked',
            '会话在停止前出现 activePy，已中止端口切换并保留旧 Gateway',
            occupancyDetails(latest.occupancy),
          )
        }
        const fallback = { ...occupancyDetails(occupancy) }
        fallback.canConfirm = false
        fallback.blocking = [...occupancy.blocking, { sessionId, kind, reason: 'active_py' }]
        return failure(
          'switch_blocked',
          '会话在停止前出现 activePy，已中止端口切换并保留旧 Gateway',
          fallback,
        )
      }
      if (kind === 'user-gui' && code === 'session_not_found') {
        state.stoppedSessions.push({ sessionId, kind })
        continue
      }
      return await rollbackAndFail(state, 'stop_sessions', code || 'session_cleanup_failed')
    }
    state.stoppedSessions.push({ sessionId, kind })
  }
  return null
}

async function stopOldGatewayStage(state: PortSwitchRunState): Promise<PortSwitchResult | null> {
  updateSwitchPhase(state, 'stopping_old_gateway')
  let stopOldError: unknown = null
  try {
    await state.deps.stopOld(state.oldTarget)
    state.oldWasStopped = true
  } catch (error) {
    stopOldError = error
  }
  const oldPortFree = await waitPortFree(state.oldPort, state.deps)
  if (stopOldError || !oldPortFree) {
    return await rollbackAndFail(
      state,
      'stop_old_gateway',
      stopOldError ? errorCode(stopOldError) : 'old_port_not_freed',
    )
  }
  return null
}

async function startNewGatewayStage(state: PortSwitchRunState): Promise<PortSwitchResult | null> {
  updateSwitchPhase(state, 'starting_new_gateway')
  try {
    if ((await state.deps.probePort(state.targetPort)) === 'listening') {
      return await rollbackAndFail(state, 'start_new_gateway', 'target_port_in_use')
    }
  } catch {
    /* a failed probe is treated like a free port; startup below will decide */
  }
  let target: GatewayBindingTarget
  try {
    target = await state.deps.createTarget(state.targetPort, {
      id: state.guardId,
      startedAt: state.guardStartedAt,
    })
    state.newTarget = target
    state.newGatewayStopped = false
  } catch (error) {
    return await rollbackAndFail(state, 'start_new_gateway', errorCode(error))
  }
  try {
    const ready = await target.supervisor.ensureReady()
    if (!ready.ok) {
      return await rollbackAndFail(
        state,
        'start_new_gateway',
        ready.failure && typeof ready.failure.code === 'string'
          ? ready.failure.code
          : 'start_failed',
      )
    }
    if (ready.adopted) return await rollbackAndFail(state, 'start_new_gateway', 'target_adopted')
  } catch (error) {
    return await rollbackAndFail(state, 'start_new_gateway', errorCode(error))
  }
  const health = await targetHealth(target, state.ctx.hostId, state.targetPort)
  if (!health)
    return await rollbackAndFail(state, 'start_new_gateway', 'new_gateway_owner_mismatch')
  state.newGatewayHealth = health
  return null
}

function sharedProfileLabelFrom(snapshot: HostEndpointSnapshot | undefined): string | undefined {
  if (!snapshot?.bytes) return undefined
  try {
    const raw = JSON.parse(snapshot.bytes.toString('utf8')) as unknown
    const label = asRecord(asRecord(raw).profile).label
    return typeof label === 'string' && label.trim() ? label : undefined
  } catch {
    return undefined
  }
}

function buildSharedEndpointInput(
  state: PortSwitchRunState,
  health: JsonRecord,
): HostEndpointInput {
  const now = state.deps.now
  return {
    hostId: state.ctx.hostId,
    profile: { label: sharedProfileLabelFrom(state.sharedSnapshot) || state.ctx.profileLabel },
    pid:
      typeof health.pid === 'number' && Number.isInteger(health.pid) && health.pid > 0
        ? health.pid
        : process.pid,
    port: state.targetPort,
    startedAt:
      typeof health.startedAt === 'number' &&
      Number.isFinite(health.startedAt) &&
      health.startedAt > 0
        ? Math.floor(health.startedAt)
        : now(),
    heartbeatAt: now(),
    ...(typeof health.gatewayId === 'string' && health.gatewayId.trim()
      ? { gatewayId: health.gatewayId.trim() }
      : {}),
  }
}

async function commitProfileAndSharedStage(
  state: PortSwitchRunState,
): Promise<PortSwitchResult | null> {
  updateSwitchPhase(state, 'committing')
  if (state.nextConfigBytes === null) {
    return await rollbackAndFail(state, 'write_profile_config', 'missing_profile_config')
  }
  try {
    state.deps.configIO.writeAtomic(state.ctx.profileConfigPath, state.nextConfigBytes)
    state.configWritten = true
  } catch (error) {
    return await rollbackAndFail(state, 'write_profile_config', errorCode(error))
  }
  const health = state.newGatewayHealth
  if (!health) {
    return await rollbackAndFail(state, 'publish_shared_entry', 'new_gateway_owner_mismatch')
  }
  const sharedRecord = buildSharedEndpointInput(state, health)
  try {
    state.deps.endpointIO.write(sharedRecord, state.ctx.sharedHome)
    state.sharedWritten = true
  } catch (error) {
    return await rollbackAndFail(state, 'publish_shared_entry', errorCode(error))
  }
  return null
}

async function restoreConfig(state: PortSwitchRunState): Promise<boolean> {
  if (state.configSnapshot === undefined) return true
  try {
    let current: Buffer | null = null
    try {
      current = state.deps.configIO.read(state.ctx.profileConfigPath)
    } catch {
      current = null
    }
    const equal = (a: Buffer | null, b: Buffer | null): boolean => {
      if (a === null || b === null) return a === b
      return a.equals(b)
    }
    if (equal(current, state.configSnapshot)) return true
    if (state.configSnapshot === null) state.deps.configIO.remove(state.ctx.profileConfigPath)
    else state.deps.configIO.writeAtomic(state.ctx.profileConfigPath, state.configSnapshot)
    const after = state.deps.configIO.read(state.ctx.profileConfigPath)
    return equal(after, state.configSnapshot)
  } catch {
    return false
  }
}

async function restoreSharedEntry(state: PortSwitchRunState): Promise<boolean> {
  if (!state.sharedWritten && state.sharedSnapshot === undefined) return true
  if (!state.sharedWritten && !state.oldWasStopped) return true
  if (state.sharedSnapshot === undefined) return !state.sharedWritten
  try {
    return state.deps.endpointIO.restore(
      state.ctx.hostId,
      state.ctx.sharedHome,
      state.sharedSnapshot,
    )
  } catch {
    return false
  }
}

async function restoreOldTarget(state: PortSwitchRunState): Promise<{
  target: GatewayBindingTarget | null
  restored: boolean
  available: boolean
  activePort: number | null
}> {
  if (!state.oldWasStopped) {
    const health = await targetHealth(state.oldTarget, state.ctx.hostId, state.oldPort)
    if (health) {
      return { target: state.oldTarget, restored: true, available: true, activePort: state.oldPort }
    }
  }
  let restored: GatewayBindingTarget | null = null
  try {
    if (state.deps.restoreOld) restored = await state.deps.restoreOld(state.oldPort)
    else {
      const raw = createSwitchTargetSupervisor(state.oldPort, null)
      const ready = await raw.supervisor.ensureReady()
      if (ready.ok && !ready.adopted) restored = raw
      else if (ready.ok && ready.adopted) restored = raw
      else await safeStopTarget(raw)
    }
  } catch {
    restored = null
  }
  if (!restored) {
    return { target: null, restored: false, available: false, activePort: null }
  }
  const health = await targetHealth(restored, state.ctx.hostId, state.oldPort)
  if (!health) {
    await safeStopTarget(restored)
    return { target: null, restored: false, available: false, activePort: null }
  }
  const activated = registerSwitchedTarget(state.oldPort, state.oldPort, state.binding, restored)
  if (state.control) state.control.setTarget(activated)
  if (state.deps.onRestored) state.deps.onRestored(state.oldPort, activated)
  return { target: activated, restored: true, available: true, activePort: state.oldPort }
}

async function rollbackAndFail(
  state: PortSwitchRunState,
  failedStage: PortSwitchFailedStage,
  causeCode?: string,
): Promise<PortSwitchResult> {
  if (state.guardActive) await endGuard(state)
  if (state.newTarget) state.newGatewayStopped = await safeStopTarget(state.newTarget)
  const configRestored = await restoreConfig(state)
  const sharedEntryRestored = await restoreSharedEntry(state)
  const old = await restoreOldTarget(state)
  const recovery = makeRecovery(state, {
    oldGatewayRestored: old.restored,
    newGatewayStopped: state.newGatewayStopped,
    configRestored,
    sharedEntryRestored,
    gatewayAvailable: old.available,
    activePort: old.activePort,
    stoppedSessions: state.stoppedSessions,
  })
  clearSwitch(state)
  return failure(
    'switch_failed',
    '端口切换失败：' + failedStage + (causeCode ? ' (' + causeCode + ')' : ''),
    {
      failedStage,
      retryable: state.newGatewayStopped && configRestored && sharedEntryRestored,
      ...(causeCode ? { causeCode } : {}),
      recovery,
    },
  )
}

async function activateNewGatewayStage(state: PortSwitchRunState): Promise<PortSwitchResult> {
  const newTarget = state.newTarget
  if (!newTarget) {
    return await rollbackAndFail(state, 'activate_new_gateway', 'new_target_missing')
  }
  const activate = await hostAction(
    newTarget.client,
    state.ctx.hostId,
    'switch_end',
    { guardId: state.guardId },
    state.hostTimeoutMs,
  )
  if (!activate.ok || activate.body.cleared !== true) {
    const actCode = !activate.ok
      ? typeof activate.failure.code === 'string'
        ? activate.failure.code
        : 'activation_failed'
      : 'guard_not_cleared'
    return await rollbackAndFail(state, 'activate_new_gateway', actCode)
  }
  const activated = registerSwitchedTarget(
    state.oldPort,
    state.targetPort,
    state.binding,
    newTarget,
  )
  if (state.control) state.control.setTarget(activated)
  if (state.deps.onActivated) state.deps.onActivated(state.oldPort, state.targetPort, activated)
  state.ctx.effectivePort = {
    port: state.targetPort,
    source: 'profile_config',
    locked: false,
    file: state.ctx.profileConfigPath,
  }
  state.guardActive = false
  clearSwitch(state)
  return {
    ok: true,
    value: {
      effectivePort: state.targetPort,
      source: 'profile_config',
      locked: false,
      gateway: { status: 'ready', port: state.targetPort, hostId: state.ctx.hostId },
      switched: true,
      previousPort: state.oldEffectivePort,
    },
  }
}

export async function runPortSwitch(
  binding: GatewayBinding,
  request: { port?: unknown; confirm?: unknown; revision?: unknown },
): Promise<PortSwitchResult> {
  const prepared = preparePortSwitch(binding, request)
  if (prepared.kind === 'failure') return prepared.result
  const state = prepared.state
  const first = await queryOccupancy(state, state.rawOld)
  if (!first.ok) {
    const mapped = queryFailureToResult(state, first.failure)
    if (mappingSucceeded(mapped)) clearSwitch(state)
    return mapped
  }
  const occupancy = first.occupancy
  const confirmed = confirmOccupancyRequest(state, occupancy, request)
  if (confirmed) return confirmed
  const beginFailure = await beginGuardStage(state, occupancy, request)
  if (beginFailure) return beginFailure
  const snapshotFailure = await snapshotBeforeMutation(state)
  if (snapshotFailure) return snapshotFailure
  const stopSessionsFailure = await stopSessionsStage(state, occupancy)
  if (stopSessionsFailure) return stopSessionsFailure
  const stopOldFailure = await stopOldGatewayStage(state)
  if (stopOldFailure) return stopOldFailure
  const startFailure = await startNewGatewayStage(state)
  if (startFailure) return startFailure
  const commitFailure = await commitProfileAndSharedStage(state)
  if (commitFailure) return commitFailure
  return await activateNewGatewayStage(state)
}

function mappingSucceeded(result: PortSwitchResult): boolean {
  return result.ok === false
}

async function waitPortFree(
  port: number,
  deps: {
    probePort: (port: number) => Promise<'free' | 'listening'>
    sleep: (ms: number) => Promise<void>
    now: () => number
    waitPortFreeMs: number
    waitPortFreePollMs: number
  },
): Promise<boolean> {
  const deadline = deps.now() + deps.waitPortFreeMs
  for (;;) {
    try {
      if ((await deps.probePort(port)) === 'free') return true
    } catch {
      /* keep polling until the deadline */
    }
    if (deps.now() >= deadline) return false
    await deps.sleep(deps.waitPortFreePollMs)
  }
}
