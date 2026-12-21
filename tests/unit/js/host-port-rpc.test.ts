import { describe, expect, it } from 'vitest'
import type { GatewayBinding, GatewayBindingTarget } from '../../../src/host/gateway-binding.js'
import { createGatewayBinding } from '../../../src/host/gateway-binding.js'
import { registerPortSwitchContext } from '../../../src/host/port-switch.js'
import type { OccupancyLike } from '../../../src/host/port-switch.js'
import type {
  EndpointRecord,
  HostEndpointInput,
  HostEndpointSnapshot,
} from '../../../src/host/endpoint-registry.js'
import type {
  GatewayClient,
  GatewayRequest,
  GatewayResult,
} from '../../../src/gateway-client/index.js'
import type { HostSupervisor, EnsureResult } from '../../../src/supervisor.js'
import { dispatchVirtualGuiRpc } from '../../../src/host/virtual-gui-permission.js'

const OWNER = { principal: { kind: 'owner' } }
const GUEST = { principal: { kind: 'guest' } }
const HOST_ID = 'host-port-rpc'

function emptyOcc(revision = 'r1'): OccupancyLike {
  return {
    revision,
    generatedAt: 100,
    sessions: [],
    categories: [],
    counts: { userGui: 0, virtualGui: 0, activePy: 0 },
    starting: { count: 0 },
    canConfirm: false,
    blocking: [],
  }
}

function userOcc(revision = 'r1', activePy = false): OccupancyLike {
  const sessions = [
    {
      sessionId: 'user-gui:u1',
      kind: 'user-gui',
      status: 'ready',
      instanceId: 'inst-1',
      activePy: activePy ? { holder: {}, startedAt: 5 } : null,
      liveness: 'alive',
    },
  ]
  const blocking = activePy
    ? [{ sessionId: 'user-gui:u1', kind: 'user-gui', reason: 'active_py' }]
    : []
  return {
    revision,
    generatedAt: 100,
    sessions,
    categories: activePy ? ['user-gui', 'active-py'] : ['user-gui'],
    counts: { userGui: 1, virtualGui: 0, activePy: activePy ? 1 : 0 },
    starting: { count: 0 },
    canConfirm: !activePy,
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
    retryable: true,
    evidence: {},
    ...extra,
  }
}

function expectPlainDetails(value: unknown): asserts value is Record<string, unknown> {
  expect(value).toBeTypeOf('object')
  expect(value).not.toBeNull()
  expect(Array.isArray(value)).toBe(false)
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype)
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
  async health() {
    return this.healthHandler()
  }
  async requestJson<T>(req: GatewayRequest): Promise<GatewayResult<T>> {
    this.requests.push(req)
    const value = await this.handler(req)
    if (value.ok === false && typeof value.code === 'string') {
      return { ok: false, failure: value as never }
    }
    return { ok: true, value: value as T }
  }
  async requestNdjson<_T>(): Promise<GatewayResult<void>> {
    return { ok: false, failure: failureRecord('backend_error') as never }
  }
  async requestBytes() {
    return { ok: false as const, failure: failureRecord('backend_error') as never }
  }
}

class FakeSupervisor implements HostSupervisor {
  stopCalls = 0
  stopThrows = false
  ensureResult: EnsureResult = { ok: true, adopted: false }
  constructor(readonly port: number) {}
  async ensureReady(): Promise<EnsureResult> {
    return this.ensureResult
  }
  endpoint() {
    return { port: this.port, baseUrl: 'http://127.0.0.1:' + String(this.port) }
  }
  lastFailure() {
    return null
  }
  async stop() {
    this.stopCalls += 1
    if (this.stopThrows) throw new Error('stop_failed')
  }
}

function makeHarness(
  options: {
    occupancy?: OccupancyLike
    effectivePort?: { port: number; source: any; locked: boolean; file: string | null }
    queryFailure?: Record<string, unknown>
    beginFailure?: Record<string, unknown>
    cleanupFailure?: Record<string, unknown>
    failStart?: boolean
    onAction?: (
      action: string,
      body: Record<string, unknown>,
    ) => Promise<Record<string, unknown> | null> | Record<string, unknown> | null
  } = {},
) {
  const oldPort = options.effectivePort?.port ?? 52001
  const newPort = 52002
  const oldSupervisor = new FakeSupervisor(oldPort)
  let occ = options.occupancy ?? emptyOcc()
  const actions: Array<{ action: string; body: Record<string, unknown>; hostScope?: unknown }> = []
  const guard = { id: 'g1', active: false }
  const oldClient = new FakeClient(
    async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>
      const action = String(body.action)
      if (req.path === '/lease') actions.push({ action, body, hostScope: req.hostScope })
      if (options.onAction) {
        const override = await options.onAction(action, body)
        if (override) return override
      }
      if (action === 'switch_occupancy') {
        if (options.queryFailure) return options.queryFailure
        return { ok: true, occupancy: occ }
      }
      if (action === 'switch_begin') {
        if (options.beginFailure) return options.beginFailure
        if (guard.active) {
          return failureRecord('switch_in_progress', {
            evidence: { phase: 'guarding', startedAt: 99 },
          })
        }
        if (body.revision !== occ.revision) {
          return failureRecord('confirmation_stale', { evidence: { occupancy: occ } })
        }
        if (occ.canConfirm && body.confirm !== true) {
          return failureRecord('confirmation_required', { evidence: { occupancy: occ } })
        }
        guard.active = true
        return { ok: true, guardId: guard.id, startedAt: 99, occupancy: occ }
      }
      if (action === 'switch_end') {
        if (!guard.active) return { ok: true, cleared: false }
        if (body.guardId !== guard.id) {
          return failureRecord('switch_blocked', { evidence: { reason: 'guard_mismatch' } })
        }
        guard.active = false
        return { ok: true, cleared: true }
      }
      if (action === 'switch_release') {
        if (options.cleanupFailure) return options.cleanupFailure
        occ = { ...occ, sessions: [], counts: { ...occ.counts, userGui: 0 } }
        return { ok: true, sessionId: body.sessionId, released: true }
      }
      if (action === 'switch_stop') {
        if (options.cleanupFailure) return options.cleanupFailure
        return { ok: true, sessionId: body.sessionId, stopped: true }
      }
      return failureRecord('unexpected')
    },
    async () => ({
      ok: true,
      gateway: { hostId: HOST_ID, port: oldPort, pid: 1, gatewayId: 'gw-old' },
    }),
  )
  const newSupervisor = new FakeSupervisor(newPort)
  const newClient = new FakeClient(
    async (req) => {
      const body = (req.body ?? {}) as Record<string, unknown>
      if (String(body.action) === 'switch_end') {
        if (body.guardId !== guard.id) return { ok: true, cleared: false }
        guard.active = false
        return { ok: true, cleared: true }
      }
      return failureRecord('unexpected')
    },
    async () => ({
      ok: true,
      gateway: { hostId: HOST_ID, port: newPort, pid: 2, gatewayId: 'gw-new' },
    }),
  )
  const restoredSupervisor = new FakeSupervisor(oldPort)
  const restoredClient = new FakeClient(
    async () => failureRecord('unexpected'),
    async () => ({
      ok: true,
      gateway: { hostId: HOST_ID, port: oldPort, pid: 3, gatewayId: 'gw-restored' },
    }),
  )
  const restoredTarget: GatewayBindingTarget = {
    supervisor: restoredSupervisor,
    client: restoredClient,
  }
  const config: { bytes: Buffer | null } = {
    bytes: Buffer.from(JSON.stringify({ vision: { model: 'yolov5n' } })),
  }
  const endpointState: { bytes: Buffer | null; writes: HostEndpointInput[]; restored: number } = {
    bytes: Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        hostId: HOST_ID,
        profile: { label: 'work' },
        pid: 1,
        port: oldPort,
        address: '127.0.0.1',
        startedAt: 10,
        heartbeatAt: 10,
      }),
    ),
    writes: [],
    restored: 0,
  }
  const configIO = {
    read: () => (config.bytes ? Buffer.from(config.bytes) : null),
    writeAtomic: (_file: string, bytes: Buffer) => {
      config.bytes = Buffer.from(bytes)
    },
    remove: () => {
      config.bytes = null
    },
  }
  const endpointIO = {
    snapshot: (): HostEndpointSnapshot => ({
      existed: true,
      bytes: Buffer.from(endpointState.bytes!),
    }),
    write: (input: HostEndpointInput) => {
      endpointState.writes.push(input)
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
    restore: () => {
      endpointState.restored += 1
      return true
    },
  }
  const binding = createGatewayBinding(oldSupervisor, oldClient)
  const context = registerPortSwitchContext(binding, {
    hostId: HOST_ID,
    profileLabel: 'work',
    sharedHome: '/tmp/shared',
    profileConfigPath: '/tmp/profile/dsh-blender.config.json',
    effectivePort: options.effectivePort ?? {
      port: oldPort,
      source: 'profile_config',
      locked: false,
      file: '/tmp/profile/dsh-blender.config.json',
    },
    deps: {
      configIO,
      endpointIO,
      now: () => 500,
      randomId: () => 'g1',
      probePort: async () => 'free',
      sleep: async () => {},
      createTarget: async () => {
        if (options.failStart) throw Object.assign(new Error('boom'), { code: 'spawn_failed' })
        return { supervisor: newSupervisor, client: newClient }
      },
      restoreOld: async () => restoredTarget,
      stopOld: async (target) => {
        await target.supervisor.stop()
      },
    },
  })
  return {
    oldPort,
    newPort,
    binding,
    context,
    oldSupervisor,
    newSupervisor,
    oldClient,
    newClient,
    actions,
    config,
    endpointState,
    guard,
  }
}

function webHandler(binding: GatewayBinding) {
  return dispatchVirtualGuiRpc(binding)
}

async function call(binding: GatewayBinding, payload: unknown, peer: unknown = OWNER) {
  return (await webHandler(binding)('web', payload, undefined, peer)) as Record<string, any>
}

describe('host gateway-port-get / gateway-port-set RPC', () => {
  it('returns PortState with ready gateway and port-switch occupancy on get', async () => {
    const h = makeHarness({ occupancy: userOcc('r7') })
    const out = await call(h.binding, { op: 'gateway-port-get' })
    expect(out).toMatchObject({
      ok: true,
      value: {
        effectivePort: h.oldPort,
        source: 'profile_config',
        locked: false,
        gateway: { status: 'ready', port: h.oldPort, hostId: HOST_ID },
        occupancy: { revision: 'r7', canConfirm: true },
      },
    })
    expect(h.actions[0]).toMatchObject({
      action: 'switch_occupancy',
      hostScope: { hostId: HOST_ID },
    })
  })

  it('returns switching state without occupancy during host switching and gateway_unreachable otherwise', async () => {
    const h = makeHarness()
    h.context.inFlight = { startedAt: 10, targetPort: 52002, phase: 'committing' }
    const switching = await call(h.binding, { op: 'gateway-port-get' })
    expect(switching.ok).toBe(true)
    expect(switching.value).toMatchObject({
      effectivePort: h.oldPort,
      source: 'profile_config',
      locked: false,
      gateway: { status: 'switching', port: h.oldPort, hostId: HOST_ID },
    })
    expect(switching.value.occupancy).toBeUndefined()
    expect(h.actions).toEqual([])
    h.context.inFlight = null

    const unreachable = makeHarness({
      queryFailure: {
        ok: false,
        code: 'gateway_unreachable',
        error: 'gateway_unreachable',
        stage: 'transport',
        root_cause: 'connect ECONNREFUSED',
        fix: 'start',
        fallback: { kind: 'unavailable', summary: 'down' },
        retryable: true,
        evidence: {},
        transport: true,
      },
    })
    const failed = await call(unreachable.binding, { op: 'gateway-port-get' })
    expect(failed.ok).toBe(false)
    expect(failed.error).toMatchObject({
      code: 'gateway_unreachable',
      message: expect.stringContaining('ECONNREFUSED'),
      details: {
        operation: 'gateway-port-get',
        targetPort: null,
        cause: expect.any(String),
      },
    })
    expectPlainDetails(failed.error.details)
  })

  it('enforces owner and payload validation across both port operations', async () => {
    const h = makeHarness()
    const guest = await call(h.binding, { op: 'gateway-port-get' }, GUEST)
    expect(guest.ok).toBe(false)
    expect(guest.error).toMatchObject({
      code: 'forbidden',
      details: { required: 'owner' },
    })
    expectPlainDetails(guest.error.details)

    const cases: Array<[unknown, string]> = [
      [{ op: 'gateway-port-get', extra: 1 }, 'extra'],
      [{ op: 'gateway-port-set' }, 'port'],
      [{ op: 'gateway-port-set', port: 0 }, 'port'],
      [{ op: 'gateway-port-set', port: 70000 }, 'port'],
      [{ op: 'gateway-port-set', port: 52002, confirm: 'yes' }, 'confirm'],
      [{ op: 'gateway-port-set', port: 52002, revision: '' }, 'revision'],
      [{ op: 'gateway-port-set', port: 52002, token: 'x' }, 'token'],
      [{ op: 'gateway-port-set', port: h.oldPort }, 'port'],
    ]
    for (const [payload, field] of cases) {
      const out = await call(h.binding, payload)
      expect(out.ok, JSON.stringify(payload)).toBe(false)
      expect(out.error.code, JSON.stringify(payload)).toBe('invalid_params')
      expect(out.error.details).toMatchObject({ field, reason: expect.any(String) })
      expectPlainDetails(out.error.details)
    }
    expect(h.actions).toEqual([])
  })

  it('checks explicit port lock before gateway occupancy query', async () => {
    const h = makeHarness({
      effectivePort: { port: 52001, source: 'env', locked: true, file: null },
    })
    const out = await call(h.binding, { op: 'gateway-port-set', port: 52002 })
    expect(out.ok).toBe(false)
    expect(out.error).toMatchObject({
      code: 'port_locked',
      details: { effectivePort: 52001, source: 'env', locked: true },
    })
    expectPlainDetails(out.error.details)
    expect(h.actions).toEqual([])
  })

  it('returns confirmation_required, confirmation_stale and switch_blocked with flattened occupancy details', async () => {
    const required = makeHarness({ occupancy: userOcc('r1') })
    const first = await call(required.binding, { op: 'gateway-port-set', port: required.newPort })
    expect(first.ok).toBe(false)
    expect(first.error.code).toBe('confirmation_required')
    expect(first.error.message).toContain('headless')
    expect(first.error.message).toContain('vision')
    expect(first.error.details).toMatchObject({
      revision: 'r1',
      generatedAt: 100,
      canConfirm: true,
      counts: { userGui: 1, virtualGui: 0, activePy: 0 },
    })
    expect(first.error.details.sessions).toHaveLength(1)
    expectPlainDetails(first.error.details)

    const stale = makeHarness({
      occupancy: userOcc('r1'),
      beginFailure: failureRecord('confirmation_stale', {
        evidence: { occupancy: userOcc('r2') },
      }),
    })
    const second = await call(stale.binding, {
      op: 'gateway-port-set',
      port: stale.newPort,
      confirm: true,
      revision: 'r1',
    })
    expect(second.ok).toBe(false)
    expect(second.error.code).toBe('confirmation_stale')
    expect(second.error.details).toMatchObject({ revision: 'r2', canConfirm: true })
    expectPlainDetails(second.error.details)

    const blocked = makeHarness({ occupancy: userOcc('r1', true) })
    const third = await call(blocked.binding, {
      op: 'gateway-port-set',
      port: blocked.newPort,
      confirm: true,
      revision: 'r1',
    })
    expect(third.ok).toBe(false)
    expect(third.error.code).toBe('switch_blocked')
    expect(third.error.details).toMatchObject({
      revision: 'r1',
      canConfirm: false,
      blocking: [{ sessionId: 'user-gui:u1', reason: 'active_py' }],
    })
    expectPlainDetails(third.error.details)
    expect(blocked.actions.some((a) => a.action === 'switch_begin')).toBe(false)
  })

  it('surfaces switch_in_progress for concurrent set without using a token or TTL', async () => {
    const h = makeHarness()
    h.context.inFlight = { startedAt: 55, targetPort: h.newPort, phase: 'guarding' }
    const out = await call(h.binding, { op: 'gateway-port-set', port: h.newPort })
    expect(out.ok).toBe(false)
    expect(out.error).toMatchObject({
      code: 'switch_in_progress',
      details: { phase: 'guarding', startedAt: 55, targetPort: h.newPort },
    })
    expectPlainDetails(out.error.details)
    h.context.inFlight = null
    const ok = await call(h.binding, { op: 'gateway-port-set', port: h.newPort })
    expect(ok.ok).toBe(true)
    expect(ok.value).toMatchObject({
      effectivePort: h.newPort,
      source: 'profile_config',
      locked: false,
      switched: true,
      previousPort: h.oldPort,
    })
  })

  it('returns switch_failed with failedStage and truthful recovery including stopped sessions', async () => {
    const h = makeHarness({
      occupancy: userOcc('r1'),
      failStart: true,
    })
    const out = await call(h.binding, {
      op: 'gateway-port-set',
      port: h.newPort,
      confirm: true,
      revision: 'r1',
    })
    expect(out.ok).toBe(false)
    expect(out.error.code).toBe('switch_failed')
    expect(out.error.details).toMatchObject({
      failedStage: 'start_new_gateway',
      retryable: true,
      recovery: {
        oldGatewayRestored: true,
        newGatewayStopped: true,
        configRestored: true,
        sharedEntryRestored: true,
        gatewayAvailable: true,
        activePort: h.oldPort,
        effectivePort: h.oldPort,
        stoppedSessionIds: ['user-gui:u1'],
        sessionsRestored: false,
        sessionsRestorable: false,
        sessionFollowUp: 'reattach_user_gui',
      },
    })
    expectPlainDetails(out.error.details)
    expectPlainDetails(out.error.details.recovery)
    expect(h.config.bytes?.toString('utf8')).not.toContain('gatewayPort')
  })
})
