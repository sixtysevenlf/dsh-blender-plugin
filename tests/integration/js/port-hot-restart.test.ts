import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as plugin from '../../../src/index.js'
import { resetSupervisorsForTest } from '../../../src/host/supervisor-wiring.js'
import { createSwitchTargetSupervisor } from '../../../src/host/supervisor-wiring.js'
import { freePort } from '../../helpers/backend.js'
import { createFakeContext } from '../../helpers/fake-context.js'
import { createGatewayBinding } from '../../../src/host/gateway-binding.js'
import type { GatewayBinding, GatewayBindingTarget } from '../../../src/host/gateway-binding.js'
import {
  registerPortSwitchContext,
  runPortSwitch,
  buildUpdatedProfileConfig,
} from '../../../src/host/port-switch.js'
import type { PortSwitchDeps, PortSwitchSuccess } from '../../../src/host/port-switch.js'
import type {
  GatewayClient,
  GatewayRequest,
  GatewayResult,
} from '../../../src/gateway-client/index.js'
import type { HostSupervisor, EnsureResult } from '../../../src/supervisor.js'
import type {
  EndpointRecord,
  HostEndpointInput,
  HostEndpointSnapshot,
} from '../../../src/host/endpoint-registry.js'

const HOST_ID = 'host-test-1'

interface OccupancyShape {
  revision: string
  generatedAt: number
  sessions: Array<Record<string, unknown>>
  categories: string[]
  counts: { userGui: number; virtualGui: number; activePy: number }
  starting: { count: number }
  canConfirm: boolean
  blocking: Array<Record<string, unknown>>
}

function emptyOccupancy(revision = 'r1'): OccupancyShape {
  return {
    revision,
    generatedAt: 1,
    sessions: [],
    categories: [],
    counts: { userGui: 0, virtualGui: 0, activePy: 0 },
    starting: { count: 0 },
    canConfirm: false,
    blocking: [],
  }
}

function sessionOcc(
  revision: string,
  sessions: Array<{ id: string; kind: 'user-gui' | 'virtual-gui' }>,
  opts: { activePy?: string; starting?: number } = {},
): OccupancyShape {
  const rows = sessions.map((s) => ({
    sessionId: s.id,
    kind: s.kind,
    status: 'ready',
    instanceId: s.kind === 'user-gui' ? 'inst-1' : null,
    activePy: opts.activePy === s.id ? { holder: {}, startedAt: 2 } : null,
    liveness: 'alive',
  }))
  const userGui = sessions.filter((s) => s.kind === 'user-gui').length
  const virtualGui = sessions.filter((s) => s.kind === 'virtual-gui').length
  const activePy = rows.filter((r) => r.activePy).length
  const categories: string[] = []
  if (userGui) categories.push('user-gui')
  if (virtualGui) categories.push('virtual-gui')
  if (activePy) categories.push('active-py')
  const blocking: Array<Record<string, unknown>> = []
  if (opts.starting) blocking.push({ kind: 'virtual-gui', reason: 'starting' })
  if (opts.activePy) {
    const row = rows.find((r) => r.sessionId === opts.activePy)
    blocking.push({ sessionId: opts.activePy, kind: row?.kind, reason: 'active_py' })
  }
  return {
    revision,
    generatedAt: 1,
    sessions: rows,
    categories,
    counts: { userGui, virtualGui, activePy },
    starting: { count: opts.starting ?? 0 },
    canConfirm: blocking.length === 0 && sessions.length > 0,
    blocking,
  }
}

function failureRecord(code: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: false,
    code,
    error: code,
    stage: 'config',
    root_cause: 'fake ' + code,
    fix: 'retry',
    fallback: { kind: 'unavailable', summary: code },
    retryable: false,
    evidence: {},
    ...extra,
  }
}

class FakeClient implements GatewayClient {
  requests: GatewayRequest[] = []
  handler: (req: GatewayRequest) => Promise<Record<string, unknown>>
  healthHandler: () => Promise<Record<string, unknown> | null>
  constructor(
    handler: (req: GatewayRequest) => Promise<Record<string, unknown>>,
    healthHandler: () => Promise<Record<string, unknown> | null> = async () => null,
  ) {
    this.handler = handler
    this.healthHandler = healthHandler
  }
  async health(): Promise<Record<string, unknown> | null> {
    return this.healthHandler()
  }
  async requestJson<T>(req: GatewayRequest): Promise<GatewayResult<T>> {
    this.requests.push(req)
    const value = await this.handler(req)
    if (typeof value.code === 'string' && value.ok === false) {
      return { ok: false, failure: value as never }
    }
    return { ok: true, value: value as T }
  }
  async requestNdjson<_T>(): Promise<GatewayResult<void>> {
    return { ok: false, failure: failureRecord('backend_error') as never }
  }
  async requestBytes(): Promise<
    GatewayResult<{ status: number; headers: Record<string, string>; bytes: Uint8Array }>
  > {
    return { ok: false, failure: failureRecord('backend_error') as never }
  }
}

class FakeSupervisor implements HostSupervisor {
  port: number
  stopCalls = 0
  stopThrows = false
  ensureResult: EnsureResult = { ok: true, adopted: false }
  ensureCalled = false
  constructor(port: number) {
    this.port = port
  }
  async ensureReady(): Promise<EnsureResult> {
    this.ensureCalled = true
    return this.ensureResult
  }
  endpoint() {
    return { port: this.port, baseUrl: 'http://127.0.0.1:' + String(this.port) }
  }
  lastFailure() {
    return null
  }
  async stop(): Promise<void> {
    this.stopCalls += 1
    if (this.stopThrows) throw new Error('stop_failed')
  }
}

function healthFor(port: number, gatewayId = 'gw-' + String(port)): Record<string, unknown> {
  return {
    ok: true,
    gateway: {
      gatewayId,
      hostId: HOST_ID,
      pid: 43210,
      port,
      startedAt: 12345,
      endpoint: 'ws://127.0.0.1:' + String(port) + '/addon',
    },
  }
}

interface HarnessOptions {
  oldPort?: number
  newPort?: number
  initialOccupancy?: OccupancyShape
  initialConfig?: string | null
  /** Called before each host occupancy query (after the first). */
  onOccupancyQuery?: (queryIndex: number, current: OccupancyShape) => OccupancyShape
  onAction?: (
    action: string,
    payload: Record<string, unknown>,
  ) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null
  newEnsureResult?: EnsureResult
  newStopThrows?: boolean
  oldStopThrows?: boolean
  failConfigWrite?: boolean
  failConfigRestore?: boolean
  failEndpointWrite?: boolean
  failEndpointRestore?: boolean
  failActivation?: boolean
  restoreOldReturnsNull?: boolean
  skipRestoreOld?: boolean
  deps?: Partial<PortSwitchDeps>
}

function makeHarness(opts: HarnessOptions = {}) {
  const oldPort = opts.oldPort ?? 51001
  const newPort = opts.newPort ?? 51002
  const initialConfig =
    opts.initialConfig === undefined
      ? JSON.stringify({ features: { dnn: true } }, null, 2) + '\n'
      : opts.initialConfig
  const configState: {
    bytes: Buffer | null
    failWrite: boolean
    failRestore: boolean
    writes: Buffer[]
  } = {
    bytes: initialConfig === null ? null : Buffer.from(initialConfig),
    failWrite: opts.failConfigWrite === true,
    failRestore: opts.failConfigRestore === true,
    writes: [],
  }
  const configIO = {
    read(_file: string): Buffer | null {
      return configState.bytes ? Buffer.from(configState.bytes) : null
    },
    writeAtomic(_file: string, bytes: Buffer): void {
      if (configState.failWrite || (configState.failRestore && configState.writes.length > 0)) {
        throw new Error('config_write_failed')
      }
      configState.writes.push(Buffer.from(bytes))
      configState.bytes = Buffer.from(bytes)
    },
    remove(_file: string): void {
      if (configState.failRestore) throw new Error('config_remove_failed')
      configState.bytes = null
    },
  }
  const oldRecord: EndpointRecord = {
    schemaVersion: 1,
    hostId: HOST_ID,
    profile: { label: 'work' },
    pid: 111,
    port: oldPort,
    address: '127.0.0.1',
    startedAt: 100,
    heartbeatAt: 200,
    gatewayId: 'gw-old',
  }
  const endpointState: {
    bytes: Buffer | null
    snapshotCalls: number
    writeCalls: HostEndpointInput[]
    restoreCalls: number
    restoreResult: boolean
  } = {
    bytes: Buffer.from(JSON.stringify(oldRecord)),
    snapshotCalls: 0,
    writeCalls: [],
    restoreCalls: 0,
    restoreResult: true,
  }
  const endpointIO = {
    snapshot(): HostEndpointSnapshot {
      endpointState.snapshotCalls += 1
      return {
        existed: endpointState.bytes !== null,
        bytes: endpointState.bytes ? Buffer.from(endpointState.bytes) : null,
      }
    },
    write(input: HostEndpointInput): void {
      if (opts.failEndpointWrite) throw new Error('endpoint_write_failed')
      endpointState.writeCalls.push(input)
      const record: EndpointRecord = {
        schemaVersion: 1,
        hostId: input.hostId,
        profile: input.profile,
        pid: input.pid,
        port: input.port,
        address: '127.0.0.1',
        startedAt: input.startedAt ?? 1,
        heartbeatAt: input.heartbeatAt ?? 1,
        ...(input.gatewayId ? { gatewayId: input.gatewayId } : {}),
      }
      endpointState.bytes = Buffer.from(JSON.stringify(record))
    },
    restore(): boolean {
      endpointState.restoreCalls += 1
      if (opts.failEndpointRestore) return false
      return endpointState.restoreResult
    },
  }

  let occupancy = opts.initialOccupancy ?? emptyOccupancy()
  let occupancyQueries = 0
  const actions: Array<{ action: string; payload: Record<string, unknown>; hostScope?: unknown }> =
    []
  const guard = { id: '', active: false, startedAt: 0 }
  const oldSupervisor = new FakeSupervisor(oldPort)
  oldSupervisor.stopThrows = opts.oldStopThrows === true
  const oldClient = new FakeClient(
    async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>
      const action = String(body.action ?? '')
      if (req.path === '/lease') {
        actions.push({ action, payload: body, hostScope: req.hostScope })
      }
      if (req.hostScope && Object.keys(req.hostScope).length !== 1) {
        return failureRecord('forbidden', { evidence: {} })
      }
      if (opts.onAction) {
        const override = await opts.onAction(action, body)
        if (override) return override
      }
      if (action === 'switch_occupancy') {
        if (occupancyQueries > 0 && opts.onOccupancyQuery) {
          occupancy = opts.onOccupancyQuery(occupancyQueries, occupancy)
        }
        occupancyQueries += 1
        return { ok: true, occupancy }
      }
      if (action === 'switch_begin') {
        if (guard.active) {
          return failureRecord('switch_in_progress', {
            evidence: { phase: 'guarding', startedAt: guard.startedAt },
          })
        }
        if (body.revision !== occupancy.revision) {
          return failureRecord('confirmation_stale', { evidence: { occupancy } })
        }
        if (occupancy.blocking.length > 0) {
          return failureRecord('switch_blocked', {
            evidence: { occupancy, blocking: occupancy.blocking },
          })
        }
        if (occupancy.canConfirm && body.confirm !== true) {
          return failureRecord('confirmation_required', { evidence: { occupancy } })
        }
        guard.active = true
        guard.id = 'swg-test-guard'
        guard.startedAt = 777
        return { ok: true, guardId: guard.id, startedAt: guard.startedAt, occupancy }
      }
      if (action === 'switch_end') {
        if (!guard.active) return { ok: true, cleared: false }
        if (body.guardId !== guard.id) {
          return failureRecord('switch_blocked', {
            evidence: { reason: 'guard_mismatch', guardStartedAt: guard.startedAt },
          })
        }
        guard.active = false
        return { ok: true, cleared: true }
      }
      if (action === 'switch_release') {
        if (!guard.active || body.guardId !== guard.id) {
          return failureRecord('switch_blocked', { evidence: { reason: 'guard_mismatch' } })
        }
        const sid = String(body.sessionId)
        const row = occupancy.sessions.find((s) => s.sessionId === sid)
        if (row?.activePy) {
          return failureRecord('switch_blocked', {
            evidence: { reason: 'active_py', sessionId: sid },
          })
        }
        occupancy = {
          ...occupancy,
          sessions: occupancy.sessions.filter((s) => s.sessionId !== sid),
          counts: {
            ...occupancy.counts,
            userGui: occupancy.counts.userGui - 1,
          },
        }
        return { ok: true, sessionId: sid, released: true }
      }
      if (action === 'switch_stop') {
        if (!guard.active || body.guardId !== guard.id) {
          return failureRecord('switch_blocked', { evidence: { reason: 'guard_mismatch' } })
        }
        const sid = String(body.sessionId)
        const row = occupancy.sessions.find((s) => s.sessionId === sid)
        if (row?.activePy) {
          return failureRecord('switch_blocked', {
            evidence: { reason: 'active_py', sessionId: sid },
          })
        }
        occupancy = {
          ...occupancy,
          sessions: occupancy.sessions.filter((s) => s.sessionId !== sid),
          counts: {
            ...occupancy.counts,
            virtualGui: occupancy.counts.virtualGui - 1,
          },
        }
        return { ok: true, sessionId: sid, stopped: true }
      }
      return failureRecord('invalid_actions')
    },
    async () => healthFor(oldPort),
  )

  const newSupervisor = new FakeSupervisor(newPort)
  newSupervisor.ensureResult = opts.newEnsureResult ?? { ok: true, adopted: false }
  newSupervisor.stopThrows = opts.newStopThrows === true
  const newClient = new FakeClient(
    async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>
      const action = String(body.action ?? '')
      if (req.path === '/lease') {
        actions.push({ action: 'new:' + action, payload: body, hostScope: req.hostScope })
      }
      if (action === 'switch_end') {
        if (opts.failActivation) return failureRecord('switch_failed', { evidence: {} })
        if (body.guardId !== guard.id) return { ok: true, cleared: false }
        guard.active = false
        return { ok: true, cleared: true }
      }
      return failureRecord('invalid_actions')
    },
    async () => healthFor(newPort, 'gw-new'),
  )
  const newTarget: GatewayBindingTarget = { supervisor: newSupervisor, client: newClient }

  const restoredSupervisor = new FakeSupervisor(oldPort)
  const restoredClient = new FakeClient(
    async () => failureRecord('invalid_actions'),
    async () => healthFor(oldPort, 'gw-restored'),
  )
  const restoredTarget: GatewayBindingTarget = {
    supervisor: restoredSupervisor,
    client: restoredClient,
  }

  const createTargetCalls: Array<{ port: number; bootGuard: unknown }> = []
  const restoreCalls: number[] = []
  const probeCalls: number[] = []
  let oldListening = true
  const deps: Partial<PortSwitchDeps> = {
    configIO,
    endpointIO,
    probePort: async (port: number) => {
      probeCalls.push(port)
      if (port === newPort) return 'free'
      if (port === oldPort) return oldListening ? 'listening' : 'free'
      return 'free'
    },
    sleep: async () => {},
    now: () => 1000,
    randomId: () => 'swg-test-guard',
    createTarget: async (port, bootGuard) => {
      createTargetCalls.push({ port, bootGuard })
      return newTarget
    },
    restoreOld: opts.skipRestoreOld
      ? undefined
      : async (port) => {
          restoreCalls.push(port)
          if (opts.restoreOldReturnsNull) return null
          return restoredTarget
        },
    stopOld: async (target) => {
      if (target.supervisor === oldSupervisor) {
        oldListening = false
        await target.supervisor.stop()
      } else {
        await target.supervisor.stop()
      }
    },
    ...(opts.deps ?? {}),
  }
  // The default restoreOld can be disabled via explicit undefined in spread,
  // but our object spread with undefined would leave the default in deps. Use
  // a wrapper to honor skipRestoreOld by overriding after the spread.
  const mergedDeps: Partial<PortSwitchDeps> = {
    ...deps,
    ...(opts.skipRestoreOld ? { restoreOld: async () => null } : {}),
  }
  const binding: GatewayBinding = createGatewayBinding(oldSupervisor, oldClient)
  const context = registerPortSwitchContext(binding, {
    hostId: HOST_ID,
    profileLabel: 'work',
    sharedHome: '/tmp/fake-shared',
    profileConfigPath: '/tmp/fake-profile/dsh-blender.config.json',
    effectivePort: {
      port: oldPort,
      source: 'profile_config',
      locked: false,
      file: '/tmp/fake-profile/dsh-blender.config.json',
    },
    deps: mergedDeps,
  })

  return {
    oldPort,
    newPort,
    binding,
    context,
    oldClient,
    newClient,
    oldSupervisor,
    newSupervisor,
    restoredSupervisor,
    restoredClient,
    restoredTarget,
    newTarget,
    actions,
    configState,
    endpointState,
    configIO,
    endpointIO,
    createTargetCalls,
    restoreCalls,
    probeCalls,
    guard,
    setOldListening(v: boolean) {
      oldListening = v
    },
    setConfigIO(io: typeof configIO) {
      context.deps!.configIO = io
    },
    setEndpointIO(io: typeof endpointIO) {
      context.deps!.endpointIO = io
    },
  }
}

afterEach(() => {
  // tests use only in-memory fakes here; real-Gateway test cleans up itself.
})

describe('host port hot restart (switch in-progress/port-switch)', () => {
  it('switches with no sessions, commits profile config then shared endpoint, and activates new target', async () => {
    const h = makeHarness()
    const result = await runPortSwitch(h.binding, { port: h.newPort })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    const value = result.value as PortSwitchSuccess
    expect(value).toMatchObject({
      effectivePort: h.newPort,
      source: 'profile_config',
      locked: false,
      switched: true,
      previousPort: h.oldPort,
      gateway: { status: 'ready', port: h.newPort, hostId: HOST_ID },
    })
    expect(h.createTargetCalls).toEqual([
      { port: h.newPort, bootGuard: { id: 'swg-test-guard', startedAt: 777 } },
    ])
    expect(h.oldSupervisor.stopCalls).toBe(1)
    expect(h.configState.bytes?.toString('utf8')).toContain('"gatewayPort": ' + String(h.newPort))
    expect(h.configState.bytes?.toString('utf8')).toContain('"dnn": true')
    expect(h.endpointState.writeCalls).toHaveLength(1)
    expect(h.endpointState.writeCalls[0]).toMatchObject({
      hostId: HOST_ID,
      port: h.newPort,
      gatewayId: 'gw-new',
      profile: { label: 'work' },
    })
    expect(h.endpointState.restoreCalls).toBe(0)
    // Target swapped only after activation; consumers follow the holder.
    expect(h.binding.endpoint().port).toBe(h.newPort)
    expect(h.context.effectivePort).toMatchObject({
      port: h.newPort,
      source: 'profile_config',
      locked: false,
    })
    const next = await h.binding.client.requestJson<Record<string, unknown>>({
      method: 'GET',
      path: '/x',
    })
    expect(next.ok).toBe(false)
    expect(h.newClient.requests.some((r) => r.path === '/x')).toBe(true)
    expect(h.oldClient.requests.some((r) => r.path === '/x')).toBe(false)
    // host-scoped calls carry only hostScope, never caller headers/body holder.
    for (const call of h.actions) {
      expect(call.hostScope).toEqual({ hostId: HOST_ID })
    }
    expect(h.actions.map((a) => a.action)).toEqual([
      'switch_occupancy',
      'switch_begin',
      'new:switch_end',
    ])
  })

  it('requests confirmation for sessions, then confirms same revision and stops user-gui/virtual-gui', async () => {
    const h = makeHarness({
      initialOccupancy: sessionOcc('r1', [
        { id: 'user-gui:u1', kind: 'user-gui' },
        { id: 'virtual-gui:v1', kind: 'virtual-gui' },
      ]),
    })
    const first = await runPortSwitch(h.binding, { port: h.newPort })
    expect(first.ok).toBe(false)
    if (first.ok) return
    expect(first.code).toBe('confirmation_required')
    expect(first.details).toMatchObject({
      revision: 'r1',
      canConfirm: true,
      counts: { userGui: 1, virtualGui: 1, activePy: 0 },
    })
    expect(first.message).toContain('headless')
    expect(first.message).toContain('vision')
    expect(h.actions).toEqual([expect.objectContaining({ action: 'switch_occupancy' })])
    expect(h.configState.bytes).toEqual(
      Buffer.from(JSON.stringify({ features: { dnn: true } }, null, 2) + '\n'),
    )
    // Confirming without the current revision is an invalid parameter.
    const missingRevision = await runPortSwitch(h.binding, { port: h.newPort, confirm: true })
    expect(missingRevision.ok).toBe(false)
    if (!missingRevision.ok) {
      expect(missingRevision.code).toBe('invalid_params')
      expect(missingRevision.details).toMatchObject({ field: 'revision' })
    }
    // Cancellation leaves no state; a later confirmed call starts from a fresh snapshot.
    h.actions.length = 0
    const confirmed = await runPortSwitch(h.binding, {
      port: h.newPort,
      confirm: true,
      revision: 'r1',
    })
    expect(confirmed.ok).toBe(true)
    const actions = h.actions.map((a) => a.action)
    expect(actions).toContain('switch_release')
    expect(actions).toContain('switch_stop')
    expect(actions.indexOf('switch_release')).toBeLessThan(actions.indexOf('switch_stop'))
    const begin = h.actions.find((a) => a.action === 'switch_begin')
    expect(begin?.payload).toMatchObject({ revision: 'r1', confirm: true })
    expect(h.guard.active).toBe(false)
  })

  it('blocks starting/activePy hard blockers and stale revisions without touching old Gateway', async () => {
    const starting = makeHarness({
      initialOccupancy: sessionOcc('r1', [], { starting: 1 }),
    })
    const blocked = await runPortSwitch(starting.binding, { port: starting.newPort, confirm: true })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.code).toBe('switch_blocked')
      expect(blocked.details).toMatchObject({ canConfirm: false, starting: { count: 1 } })
    }
    expect(starting.oldSupervisor.stopCalls).toBe(0)
    expect(starting.guard.active).toBe(false)

    const h = makeHarness({
      initialOccupancy: sessionOcc('r1', [{ id: 'user-gui:u1', kind: 'user-gui' }]),
    })
    h.oldClient.handler = async (req) => {
      if (req.path !== '/lease') return { ok: true, value: { ok: true } }
      const body = (req.body ?? {}) as Record<string, unknown>
      const action = String(body.action)
      h.actions.push({ action, payload: body, hostScope: req.hostScope })
      if (action === 'switch_occupancy') {
        return { ok: true, occupancy: sessionOcc('r2', [{ id: 'user-gui:u1', kind: 'user-gui' }]) }
      }
      if (action === 'switch_begin') {
        return failureRecord('confirmation_stale', {
          evidence: { occupancy: sessionOcc('r2', []) },
        })
      }
      return failureRecord('unexpected')
    }
    const stale = await runPortSwitch(h.binding, {
      port: h.newPort,
      confirm: true,
      revision: 'r1',
    })
    expect(stale.ok).toBe(false)
    if (!stale.ok) {
      expect(stale.code).toBe('confirmation_stale')
      expect(stale.details).toMatchObject({ revision: 'r2' })
    }
    expect(h.oldSupervisor.stopCalls).toBe(0)
    // Switching flag cleared: binding can still call old target.
    const res = await h.binding.client.requestJson<Record<string, unknown>>({
      method: 'GET',
      path: '/old',
    })
    expect(res.ok).toBe(true)
  })

  it('rechecks activePy before each stop; activePy appearing aborts and ends guard', async () => {
    const h = makeHarness({
      initialOccupancy: sessionOcc('r1', [{ id: 'user-gui:u1', kind: 'user-gui' }]),
      onOccupancyQuery: (_index, _current) =>
        sessionOcc('r2', [{ id: 'user-gui:u1', kind: 'user-gui' }], { activePy: 'user-gui:u1' }),
    })
    const result = await runPortSwitch(h.binding, {
      port: h.newPort,
      confirm: true,
      revision: 'r1',
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('switch_blocked')
      expect(result.details).toMatchObject({ revision: 'r2', canConfirm: false })
      expect(result.details.blocking).toContainEqual(
        expect.objectContaining({ sessionId: 'user-gui:u1', reason: 'active_py' }),
      )
    }
    expect(h.actions.some((a) => a.action === 'switch_end')).toBe(true)
    expect(h.oldSupervisor.stopCalls).toBe(0)
    expect(h.configState.bytes?.toString('utf8')).not.toContain('gatewayPort')
    expect(h.guard.active).toBe(false)
  })

  it('reports stopped sessions when virtual-gui cleanup fails and preserves the old Gateway', async () => {
    const h = makeHarness({
      initialOccupancy: sessionOcc('r1', [
        { id: 'user-gui:u1', kind: 'user-gui' },
        { id: 'virtual-gui:v1', kind: 'virtual-gui' },
      ]),
      onAction: (action, payload) => {
        if (action === 'switch_stop') {
          return failureRecord('switch_failed', {
            evidence: {
              sessionId: payload.sessionId,
              failedStage: 'stop_sessions',
              reason: 'provider_stop_failed',
            },
          })
        }
        return null
      },
    })
    const result = await runPortSwitch(h.binding, {
      port: h.newPort,
      confirm: true,
      revision: 'r1',
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('switch_failed')
    expect(result.details).toMatchObject({
      failedStage: 'stop_sessions',
      causeCode: 'switch_failed',
      retryable: true,
      recovery: {
        oldGatewayRestored: true,
        newGatewayStopped: true,
        configRestored: true,
        sharedEntryRestored: true,
        gatewayAvailable: true,
        activePort: h.oldPort,
        stoppedSessionIds: ['user-gui:u1'],
        sessionsRestored: false,
        sessionsRestorable: false,
        sessionFollowUp: 'reattach_user_gui',
      },
    })
    expect(h.oldSupervisor.stopCalls).toBe(0)
    expect(h.guard.active).toBe(false)
  })

  it.each([
    ['old stop failure', {} as HarnessOptions, 'stop_old_gateway'],
    [
      'target port occupied',
      { newEnsureResult: { ok: false } } as HarnessOptions,
      'start_new_gateway',
    ],
  ])('restores old Gateway after %s', async (_name, extra, stage) => {
    const opts: HarnessOptions = { ...extra }
    if (stage === 'stop_old_gateway') opts.oldStopThrows = true
    const h = makeHarness(opts)
    const result = await runPortSwitch(h.binding, { port: h.newPort })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('switch_failed')
    expect(result.details.failedStage).toBe(stage)
    const recovery = result.details.recovery as Record<string, unknown>
    expect(recovery).toMatchObject({
      oldGatewayRestored: true,
      gatewayAvailable: true,
      activePort: h.oldPort,
      effectivePort: h.oldPort,
      sessionsRestored: true,
      sessionsRestorable: true,
      sessionFollowUp: 'none',
    })
    expect(h.binding.endpoint().port).toBe(h.oldPort)
    expect(h.context.effectivePort.port).toBe(h.oldPort)
    if (stage === 'start_new_gateway') {
      expect(h.newSupervisor.stopCalls).toBeGreaterThanOrEqual(1)
      expect(h.restoreCalls).toContain(h.oldPort)
    }
  })

  it('does not report success and rolls back when profile config write fails after new Gateway is ready', async () => {
    const h = makeHarness({ failConfigWrite: true })
    const before = Buffer.from(h.configState.bytes!)
    const result = await runPortSwitch(h.binding, { port: h.newPort })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('switch_failed')
    expect(result.details).toMatchObject({
      failedStage: 'write_profile_config',
      retryable: true,
      recovery: {
        oldGatewayRestored: true,
        newGatewayStopped: true,
        configRestored: true,
        sharedEntryRestored: true,
        gatewayAvailable: true,
        activePort: h.oldPort,
        effectivePort: h.oldPort,
      },
    })
    expect(h.configState.bytes?.equals(before)).toBe(true)
    expect(h.endpointState.writeCalls).toHaveLength(0)
    expect(h.newSupervisor.stopCalls).toBeGreaterThanOrEqual(1)
    expect(h.binding.endpoint().port).toBe(h.oldPort)
    expect(h.context.effectivePort.port).toBe(h.oldPort)
  })

  it('rolls back profile config on shared endpoint write failure', async () => {
    const h = makeHarness({ failEndpointWrite: true })
    const before = Buffer.from(h.configState.bytes!)
    const result = await runPortSwitch(h.binding, { port: h.newPort })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('switch_failed')
    expect(result.details).toMatchObject({
      failedStage: 'publish_shared_entry',
      retryable: true,
      recovery: {
        oldGatewayRestored: true,
        newGatewayStopped: true,
        configRestored: true,
        sharedEntryRestored: true,
        gatewayAvailable: true,
        activePort: h.oldPort,
      },
    })
    expect(h.configState.bytes?.equals(before)).toBe(true)
    expect(h.endpointState.restoreCalls).toBe(1)
    expect(h.newSupervisor.stopCalls).toBeGreaterThanOrEqual(1)
    expect(h.restoreCalls).toContain(h.oldPort)
    expect(h.binding.endpoint().port).toBe(h.oldPort)
    expect(h.context.effectivePort.port).toBe(h.oldPort)
  })

  it('rolls back config/shared/old Gateway and reports activate_new_gateway on activation failure', async () => {
    const h = makeHarness({
      failActivation: true,
      initialOccupancy: sessionOcc('r1', [{ id: 'virtual-gui:v1', kind: 'virtual-gui' }]),
    })
    const before = Buffer.from(h.configState.bytes!)
    const result = await runPortSwitch(h.binding, {
      port: h.newPort,
      confirm: true,
      revision: 'r1',
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('switch_failed')
    expect(result.details).toMatchObject({
      failedStage: 'activate_new_gateway',
      retryable: true,
      recovery: {
        oldGatewayRestored: true,
        newGatewayStopped: true,
        configRestored: true,
        sharedEntryRestored: true,
        gatewayAvailable: true,
        activePort: h.oldPort,
        effectivePort: h.oldPort,
        stoppedSessionIds: ['virtual-gui:v1'],
        sessionsRestored: false,
        sessionsRestorable: false,
        sessionFollowUp: 'restart_virtual_gui',
      },
    })
    expect(h.configState.bytes?.equals(before)).toBe(true)
    expect(h.endpointState.restoreCalls).toBe(1)
    expect(h.binding.endpoint().port).toBe(h.oldPort)
    expect(h.guard.active).toBe(false)
  })

  it('reports every rollback failure truthfully and never claims success', async () => {
    const h = makeHarness({
      failActivation: true,
      newStopThrows: true,
      restoreOldReturnsNull: true,
      failConfigRestore: true,
      failEndpointRestore: true,
      initialOccupancy: sessionOcc('r1', [{ id: 'user-gui:u1', kind: 'user-gui' }]),
    })
    const result = await runPortSwitch(h.binding, {
      port: h.newPort,
      confirm: true,
      revision: 'r1',
    })
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('switch_failed')
    expect(result.details).toMatchObject({
      failedStage: 'activate_new_gateway',
      retryable: false,
      recovery: {
        oldGatewayRestored: false,
        newGatewayStopped: false,
        configRestored: false,
        sharedEntryRestored: false,
        gatewayAvailable: false,
        activePort: null,
        effectivePort: h.oldPort,
        stoppedSessionIds: ['user-gui:u1'],
        sessionsRestored: false,
        sessionsRestorable: false,
        sessionFollowUp: 'reattach_user_gui',
      },
    })
    // Even when rollback fails, the binding stays usable on the old target (not switching).
    h.context.deps = h.context.deps ?? {}
    expect(h.context.effectivePort.port).toBe(h.oldPort)
  })

  it('fails fast for concurrent gateway-port-set and keeps payload/lock priority', async () => {
    const h = makeHarness()
    let releaseQuery!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseQuery = resolve
    })
    let firstQuery = true
    h.oldClient.handler = async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>
      const action = String(body.action)
      if (action === 'switch_occupancy' && firstQuery) {
        firstQuery = false
        await gate
        return { ok: true, occupancy: emptyOccupancy('r1') }
      }
      if (action === 'switch_begin') {
        return {
          ok: true,
          guardId: 'swg-concurrent',
          startedAt: 10,
          occupancy: emptyOccupancy('r1'),
        }
      }
      if (action === 'switch_end') return { ok: true, cleared: true }
      if (action === 'switch_occupancy') return { ok: true, occupancy: emptyOccupancy('r1') }
      return failureRecord('unexpected')
    }
    // New target activation for the concurrent test is simple; reuse defaults.
    h.guard.id = 'swg-concurrent'
    h.guard.active = true
    const pending = runPortSwitch(h.binding, { port: h.newPort })
    await new Promise((resolve) => setTimeout(resolve, 0))
    // While querying, the binding is already switching: consumers fail fast.
    const during = await h.binding.ensureReady()
    expect(during.ok).toBe(false)
    if (!during.ok) {
      expect(during.failure).toMatchObject({
        code: 'switch_in_progress',
        stage: 'config',
        retryable: true,
        evidence: { phase: 'guarding', targetPort: h.newPort, startedAt: 1000 },
      })
    }
    const failClient = await h.binding.client.requestJson({ method: 'GET', path: '/x' })
    expect(failClient.ok).toBe(false)
    if (!failClient.ok) {
      expect(failClient.failure).toMatchObject({
        code: 'switch_in_progress',
        stage: 'config',
        retryable: true,
      })
    }
    const second = await runPortSwitch(h.binding, { port: 51003 })
    expect(second.ok).toBe(false)
    if (!second.ok) {
      expect(second.code).toBe('switch_in_progress')
      expect(second.details).toMatchObject({ phase: 'guarding', targetPort: h.newPort })
    }
    releaseQuery()
    const done = await pending
    expect(done.ok).toBe(true)

    // Payload check precedes lock and single-flight.
    h.context.effectivePort = { port: h.oldPort, source: 'env', locked: true, file: null }
    const same = await runPortSwitch(h.binding, { port: h.oldPort })
    expect(same.ok).toBe(false)
    if (!same.ok) expect(same.code).toBe('invalid_params')
    const locked = await runPortSwitch(h.binding, { port: 51009 })
    expect(locked.ok).toBe(false)
    if (!locked.ok) {
      expect(locked.code).toBe('port_locked')
      expect(locked.details).toMatchObject({
        effectivePort: h.oldPort,
        source: 'env',
        locked: true,
      })
    }
  })

  it('switches a real Gateway end-to-end with a boot-guarded new target', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-port-switch-real-'))
    const workDir = path.join(root, 'work')
    const profileHome = path.join(root, 'profile')
    const sharedHome = path.join(root, 'shared')
    fs.mkdirSync(workDir, { recursive: true })
    fs.mkdirSync(profileHome, { recursive: true })
    fs.mkdirSync(sharedHome, { recursive: true })
    const oldPort = await freePort()
    let newPort = await freePort()
    while (newPort === oldPort) newPort = await freePort()
    fs.writeFileSync(
      path.join(profileHome, 'dsh-blender.config.json'),
      JSON.stringify({ gatewayPort: oldPort }, null, 2) + '\n',
    )
    const keys = [
      'DSH_BLENDER_WORKDIR',
      'DSH_BLENDER_PROFILE_HOME',
      'DSH_BLENDER_PROFILE',
      'DSH_BLENDER_SHARED_HOME',
      'DSH_BLENDER_HOME',
      'DSH_BLENDER_GATEWAY_PORT',
      'DSH_BLENDER_HTTP_PORT',
      'DSH_BLENDER_TEST_NO_SPAWN',
      'DSH_HOST_ID',
    ]
    const saved: Record<string, string | undefined> = {}
    for (const key of keys) saved[key] = process.env[key]
    resetSupervisorsForTest()
    const fake = createFakeContext()
    let reloaded: ReturnType<typeof createFakeContext> | null = null
    try {
      process.env.DSH_BLENDER_WORKDIR = workDir
      process.env.DSH_BLENDER_PROFILE_HOME = profileHome
      process.env.DSH_BLENDER_PROFILE = 'work'
      process.env.DSH_BLENDER_SHARED_HOME = sharedHome
      delete process.env.DSH_BLENDER_HOME
      delete process.env.DSH_BLENDER_GATEWAY_PORT
      delete process.env.DSH_BLENDER_HTTP_PORT
      delete process.env.DSH_BLENDER_TEST_NO_SPAWN
      delete process.env.DSH_HOST_ID
      plugin.apply(fake.ctx, { autoStart: true, tui: false } as unknown as plugin.Config)

      const waitHealth = async (port: number): Promise<Record<string, unknown>> => {
        const deadline = Date.now() + 15000
        while (Date.now() < deadline) {
          try {
            const res = await fetch('http://127.0.0.1:' + String(port) + '/health')
            if (res.ok) return (await res.json()) as Record<string, unknown>
          } catch {
            /* retry */
          }
          await new Promise((resolve) => setTimeout(resolve, 150))
        }
        throw new Error('Gateway health timeout on ' + String(port))
      }
      const oldHealth = await waitHealth(oldPort)
      const oldPid = (oldHealth.gateway as Record<string, unknown>).pid as number
      const binding = (await import('../../../src/host/supervisor-wiring.js')).gatewayBindingFor(
        oldPort,
      )
      const context = (await import('../../../src/host/port-switch.js')).portSwitchContextFor(
        binding,
      )
      expect(context?.effectivePort).toMatchObject({
        port: oldPort,
        source: 'profile_config',
        locked: false,
      })
      const sharedRuntime = path.join(sharedHome, 'runtime')
      expect(fs.readdirSync(sharedRuntime).some((name) => name.endsWith('.json'))).toBe(true)

      // Wrap the new target to assert the boot guard is active while it is ready
      // and before the host commits config/shared state and activates it.
      let bootGuardObserved = false
      const targetFactory = createSwitchTargetSupervisor
      context!.deps = {
        createTarget: async (port: number, bootGuard: { id: string; startedAt: number } | null) => {
          const target = targetFactory(port, bootGuard)
          const originalEnsure = target.supervisor.ensureReady.bind(target.supervisor)
          target.supervisor.ensureReady = async () => {
            const ready = await originalEnsure()
            if (ready.ok) {
              const health = (await target.client.health()) as Record<string, unknown> | null
              const gateway = (health?.gateway ?? {}) as Record<string, unknown>
              const res = await fetch('http://127.0.0.1:' + String(port) + '/lease', {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  'x-dsh-host-id': String(gateway.hostId),
                  'x-dsh-session-id': 's-guard',
                  'x-dsh-agent-id': 'a-guard',
                  'x-dsh-agent-role': 'main',
                },
                body: JSON.stringify({ action: 'attach', instanceId: 'inst-guard' }),
              })
              const body = (await res.json()) as Record<string, unknown>
              expect(res.status).toBe(409)
              expect(body).toMatchObject({ ok: false, code: 'switch_in_progress' })
              expect((body.evidence as Record<string, unknown>)?.phase).toBe('committing')
              bootGuardObserved = true
            }
            return ready
          }
          return target
        },
      }

      const switched = await runPortSwitch(binding, { port: newPort })
      expect(switched.ok).toBe(true)
      expect(bootGuardObserved).toBe(true)
      if (!switched.ok) return
      expect(switched.value).toMatchObject({
        effectivePort: newPort,
        source: 'profile_config',
        locked: false,
        switched: true,
        previousPort: oldPort,
      })
      expect(binding.endpoint().port).toBe(newPort)
      expect(context!.effectivePort.port).toBe(newPort)
      expect(
        JSON.parse(fs.readFileSync(path.join(profileHome, 'dsh-blender.config.json'), 'utf8')),
      ).toMatchObject({ gatewayPort: newPort })
      const newHealth = await waitHealth(newPort)
      const newGateway = newHealth.gateway as Record<string, unknown>
      expect(newGateway.port).toBe(newPort)
      expect(newGateway.pid).not.toBe(oldPid)
      // Shared endpoint record committed with the new target's port/gatewayId.
      const records = fs
        .readdirSync(sharedRuntime)
        .filter((name) => name.startsWith('host-') && name.endsWith('.json'))
        .map((name) => JSON.parse(fs.readFileSync(path.join(sharedRuntime, name), 'utf8')))
      expect(records).toContainEqual(
        expect.objectContaining({ port: newPort, gatewayId: newGateway.gatewayId }),
      )
      // Old process exited and its port is bindable again.
      const deadline = Date.now() + 5000
      let oldExited = false
      while (Date.now() < deadline) {
        try {
          process.kill(oldPid, 0)
        } catch {
          oldExited = true
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      expect(oldExited).toBe(true)
      // New target accepts normal actions (boot guard cleared).
      const after = await fetch('http://127.0.0.1:' + String(newPort) + '/lease', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-dsh-host-id': String(newGateway.hostId),
          'x-dsh-session-id': 's-after',
          'x-dsh-agent-id': 'a-after',
          'x-dsh-agent-role': 'main',
        },
        body: JSON.stringify({ action: 'attach', instanceId: 'inst-missing' }),
      })
      const afterBody = (await after.json()) as Record<string, unknown>
      expect(afterBody.code).not.toBe('switch_in_progress')
      // 配置页切换成功后，同一 effectivePort 上的插件重载仍必须真正启动
      // Gateway，而不是复用切换前/已停止的按端口 supervisor 缓存。
      const switchedPid = newGateway.pid as number
      const switchedHostId = String(newGateway.hostId)
      await fake.disposeAsync()
      reloaded = createFakeContext()
      plugin.apply(reloaded.ctx, { autoStart: true, tui: false } as unknown as plugin.Config)
      const reloadedHealth = await waitHealth(newPort)
      const reloadedGateway = reloadedHealth.gateway as Record<string, unknown>
      expect(reloadedGateway.port).toBe(newPort)
      expect(reloadedGateway.pid).not.toBe(switchedPid)
      expect(reloadedGateway.hostId).toBe(switchedHostId)
    } finally {
      if (reloaded) {
        try {
          await reloaded.disposeAsync()
        } catch {
          /* best effort */
        }
      }
      try {
        await fake.disposeAsync()
      } catch {
        /* best effort */
      }
      resetSupervisorsForTest()
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
      try {
        fs.rmSync(root, { recursive: true, force: true })
      } catch {
        /* ignore */
      }
    }
  }, 45000)

  it('buildUpdatedProfileConfig keeps unrelated keys and rejects invalid JSON', () => {
    const bytes = buildUpdatedProfileConfig(
      Buffer.from(JSON.stringify({ vision: { model: 'yolov5n' }, httpPort: 29877 })),
      31000,
    )
    expect(JSON.parse(bytes.toString('utf8'))).toEqual({
      vision: { model: 'yolov5n' },
      httpPort: 29877,
      gatewayPort: 31000,
    })
    expect(() => buildUpdatedProfileConfig(Buffer.from('{bad'), 31000)).toThrow(
      'invalid_profile_config',
    )
    expect(JSON.parse(buildUpdatedProfileConfig(null, 31000).toString('utf8'))).toEqual({
      gatewayPort: 31000,
    })
  })
})
