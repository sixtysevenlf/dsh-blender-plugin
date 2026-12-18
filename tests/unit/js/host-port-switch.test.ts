import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { buildDisplayCapabilities } from '../../../runtime/display/prerequisites.js'
import type {
  DisplayHealth,
  DisplayInstance,
  DisplayProvider,
} from '../../../runtime/display/types.js'
import type { VirtualGuiLimits } from '../../../runtime/display/limits.js'
import { SessionRegistry } from '../../../runtime/core/sessions/registry.js'
import { createLeaseHandler } from '../../../runtime/http/routes/session/close.js'
import { createRouter } from '../../../runtime/http/router.js'
import { createHttpState } from '../../../runtime/http/state.js'
import { ROUTE_SPECS } from '../../../runtime/http/routes.generated.js'
import type { RouteTableEntry } from '../../../runtime/http/route-handlers.js'
import type { HttpRouteDeps } from '../../../runtime/http/routes/deps.js'

const MAIN = { hostId: 'host-1', dshSessionId: 's-1', agentId: 'a-main', role: 'main' as const }
const OWNER_HOST_ID = 'owner-host-1'
const HOST_ONLY = { 'x-dsh-host-id': OWNER_HOST_ID }
const CALLER_HEADERS = {
  'x-dsh-host-id': OWNER_HOST_ID,
  'x-dsh-session-id': MAIN.dshSessionId,
  'x-dsh-agent-id': MAIN.agentId,
  'x-dsh-agent-role': 'main',
}

const servers: http.Server[] = []
afterEach(async () => {
  while (servers.length) {
    const server = servers.pop()!
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

function readyCap() {
  return buildDisplayCapabilities({
    platform: 'win32',
    configured: 'on',
    checks: { 'win-hidden-desktop-helper': true, blender: true },
    providerImplemented: true,
  })
}

function limits(): VirtualGuiLimits {
  return {
    limit: 4,
    configured: 4,
    low_resource: false,
    reason: 'configured',
    total_mem_bytes: 0,
    free_mem_bytes: 0,
  }
}

function fakeProvider(opts: { failStop?: boolean } = {}) {
  const stopped: DisplayInstance[] = []
  let failStop = opts.failStop === true
  const provider: DisplayProvider = {
    kind: 'fake',
    capabilities: readyCap,
    async start() {
      return { id: 'display_1', display: 'dsh-vgui-test', pid: 4242, provider: 'fake' }
    },
    async stop(instance) {
      stopped.push(instance)
      if (failStop) throw new Error('provider still running')
    },
    async health(): Promise<DisplayHealth> {
      return { ok: true, detail: 'fake alive' }
    },
  }
  return {
    provider,
    stopped,
    setFailStop(value: boolean) {
      failStop = value
    },
  }
}

function makeRegistry(provider: DisplayProvider, boot?: { id: string; startedAt: number }) {
  const instances: Array<{ instanceId: string; kind?: string; ready: boolean }> = []
  const reg = new SessionRegistry(() => instances, {
    display: readyCap,
    selectProvider: () => provider,
    waitForInstance: async () => true,
    limits: () => limits(),
    switchProbeTimeoutMs: 20,
    bootGuardId: boot?.id,
    bootGuardStartedAt: boot?.startedAt,
  })
  return { reg, instances }
}

async function serveLease(reg: SessionRegistry): Promise<string> {
  const lease = createLeaseHandler({
    leaseAcquire: () => ({ granted: true, lease: {} }),
    leaseView: () => ({ active: false }),
    releaseStaleLease: () => null,
    sessionRegistry: reg,
    gatewayOwner: () => ({ hostId: OWNER_HOST_ID }),
  } as unknown as HttpRouteDeps)
  const spec = ROUTE_SPECS.find((row) => row.id === 'lease')!
  const table: RouteTableEntry[] = [{ spec, fn: lease }]
  const server = http.createServer(
    createRouter({
      HOST: '127.0.0.1',
      PORT: 0,
      table,
      state: createHttpState(),
      gate: () => null,
    }),
  )
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  return 'http://127.0.0.1:' + String(address.port)
}

async function callLease(
  url: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = HOST_ONLY,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url + '/lease', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

describe('host-scoped switch protocol gate', () => {
  it('rejects missing/wrong hostId and caller headers without leaking sessions or changing guard', async () => {
    const p = fakeProvider()
    const { reg } = makeRegistry(p.provider)
    const url = await serveLease(reg)
    const headerCases: Array<Record<string, string>> = [
      {},
      { 'x-dsh-host-id': 'wrong-host' },
      CALLER_HEADERS,
      { 'x-dsh-host-id': OWNER_HOST_ID, 'x-dsh-session-id': 's-1' },
      { 'x-dsh-host-id': OWNER_HOST_ID, 'x-dsh-agent-id': 'a' },
      { 'x-dsh-host-id': OWNER_HOST_ID, 'x-dsh-agent-role': 'main' },
    ]
    for (const headers of headerCases) {
      const res = await callLease(url, { action: 'switch_occupancy' }, headers)
      expect(res.json).toMatchObject({ ok: false, code: 'forbidden' })
      expect(JSON.stringify(res.json)).not.toContain('sessions')
      expect(JSON.stringify(res.json)).not.toContain('revision')
    }
    // Guard still absent afterwards.
    const occ = await callLease(url, { action: 'switch_occupancy' })
    expect(occ.json.ok).toBe(true)
  })

  it('accepts owner hostId only and leaves normal caller actions on the existing gate', async () => {
    const p = fakeProvider()
    const { reg } = makeRegistry(p.provider)
    const url = await serveLease(reg)
    const occ = await callLease(url, { action: 'switch_occupancy' })
    expect(occ.status).toBe(200)
    expect(occ.json).toMatchObject({
      ok: true,
      occupancy: {
        revision: expect.any(String),
        generatedAt: expect.any(Number),
        sessions: [],
        categories: [],
        counts: { userGui: 0, virtualGui: 0, activePy: 0 },
        starting: { count: 0 },
        canConfirm: false,
        blocking: [],
      },
    })

    const noCaller = await callLease(url, { action: 'list' }, HOST_ONLY)
    expect(noCaller.json).toMatchObject({ ok: false, code: 'caller_identity_required' })
    const withCaller = await callLease(url, { action: 'list' }, CALLER_HEADERS)
    expect(withCaller.json.ok).toBe(true)
  })

  it('implements begin/end review order, revision equality, confirm, guard matching, and idempotent end', async () => {
    const p = fakeProvider()
    const { reg, instances } = makeRegistry(p.provider)
    instances.push({ instanceId: 'inst-1', kind: 'user-gui', ready: true })
    const url = await serveLease(reg)
    reg.attach(MAIN, { instanceId: 'inst-1' })

    const badRevision = await callLease(url, { action: 'switch_begin', revision: '' })
    expect(badRevision.json).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(badRevision.json.evidence).toMatchObject({ field: 'revision' })
    const badConfirm = await callLease(url, {
      action: 'switch_begin',
      revision: 'x',
      confirm: 'yes',
    })
    expect(badConfirm.json).toMatchObject({ ok: false, code: 'invalid_params' })
    expect(badConfirm.json.evidence).toMatchObject({ field: 'confirm' })

    const first = await callLease(url, { action: 'switch_occupancy' })
    const occ = first.json.occupancy as Record<string, unknown>
    const unconfirmed = await callLease(url, {
      action: 'switch_begin',
      revision: occ.revision,
    })
    expect(unconfirmed.json).toMatchObject({ ok: false, code: 'confirmation_required' })
    expect((unconfirmed.json.evidence as Record<string, unknown>).occupancy).toMatchObject({
      revision: occ.revision,
      sessions: occ.sessions,
      counts: occ.counts,
      canConfirm: true,
      blocking: [],
    })

    const stale = await callLease(url, {
      action: 'switch_begin',
      revision: 'stale-revision',
      confirm: true,
    })
    expect(stale.json).toMatchObject({ ok: false, code: 'confirmation_stale' })
    expect((stale.json.evidence as Record<string, unknown>).occupancy).toMatchObject({
      revision: occ.revision,
    })

    const begun = await callLease(url, {
      action: 'switch_begin',
      revision: occ.revision,
      confirm: true,
    })
    expect(begun.json).toMatchObject({
      ok: true,
      guardId: expect.any(String),
      startedAt: expect.any(Number),
    })
    expect((begun.json.occupancy as Record<string, unknown>).revision).toBe(occ.revision)
    const guardId = String(begun.json.guardId)

    // A second begin hits the active guard before revision/occupancy review.
    const concurrent = await callLease(url, {
      action: 'switch_begin',
      revision: 'anything',
      confirm: true,
    })
    expect(concurrent.json).toMatchObject({ ok: false, code: 'switch_in_progress' })
    expect(concurrent.json.evidence).toMatchObject({
      phase: 'guarding',
      startedAt: begun.json.startedAt,
    })

    const mismatch = await callLease(url, { action: 'switch_end', guardId: 'other' })
    expect(mismatch.json).toMatchObject({ ok: false, code: 'switch_blocked' })
    expect(mismatch.json.evidence).toMatchObject({
      reason: 'guard_mismatch',
      guardStartedAt: begun.json.startedAt,
    })
    const ended = await callLease(url, { action: 'switch_end', guardId })
    expect(ended.json).toMatchObject({ ok: true, cleared: true })
    const again = await callLease(url, { action: 'switch_end', guardId })
    expect(again.json).toMatchObject({ ok: true, cleared: false })
  })

  it('blocks switch_begin for starting and activePy even when confirmed', async () => {
    const p = fakeProvider()
    const { reg, instances } = makeRegistry(p.provider)
    instances.push({ instanceId: 'inst-1', kind: 'user-gui', ready: true })
    const url = await serveLease(reg)
    const attached = reg.attach(MAIN, { instanceId: 'inst-1' })
    if (!attached.ok) throw new Error('attach failed')
    const sid = String(attached.session.id)
    expect((await reg.beginPy(MAIN, sid, 0)).ok).toBe(true)

    const occ = (await callLease(url, { action: 'switch_occupancy' })).json.occupancy as Record<
      string,
      unknown
    >
    expect(occ).toMatchObject({ canConfirm: false, counts: { activePy: 1 } })
    const blocked = await callLease(url, {
      action: 'switch_begin',
      revision: occ.revision,
      confirm: true,
    })
    expect(blocked.json).toMatchObject({ ok: false, code: 'switch_blocked' })
    expect((blocked.json.evidence as Record<string, unknown>).occupancy).toMatchObject({
      revision: occ.revision,
      counts: occ.counts,
      canConfirm: false,
    })
    expect(
      Array.isArray(
        blocked.json.evidence && (blocked.json.evidence as Record<string, unknown>).blocking,
      ),
    ).toBe(true)

    // No guard was installed.
    const end = await callLease(url, { action: 'switch_end', guardId: 'none' })
    expect(end.json).toMatchObject({ ok: true, cleared: false })
  })

  it('releases ownerless user-gui without closing Blender and validates release errors', async () => {
    const p = fakeProvider()
    const { reg, instances } = makeRegistry(p.provider)
    instances.push({ instanceId: 'inst-1', kind: 'user-gui', ready: true })
    const url = await serveLease(reg)
    const attached = reg.attach(MAIN, { instanceId: 'inst-1' })
    if (!attached.ok) throw new Error('attach failed')
    const sid = String(attached.session.id)
    const session = reg.getSession(sid)!
    session.owner = null
    session.agents.clear()
    session.grants.clear()

    const occ = (await callLease(url, { action: 'switch_occupancy' })).json.occupancy as Record<
      string,
      unknown
    >
    expect(occ).toMatchObject({ canConfirm: true, counts: { userGui: 1 } })
    const begin = await callLease(url, {
      action: 'switch_begin',
      revision: occ.revision,
      confirm: true,
    })
    const guardId = String(begin.json.guardId)

    const noGuard = await callLease(url, {
      action: 'switch_release',
      guardId: 'wrong',
      sessionId: sid,
    })
    expect(noGuard.json).toMatchObject({ ok: false, code: 'switch_blocked' })
    expect(noGuard.json.evidence).toMatchObject({ reason: 'guard_mismatch' })

    const released = await callLease(url, {
      action: 'switch_release',
      guardId,
      sessionId: sid,
    })
    expect(released.json).toMatchObject({ ok: true, sessionId: sid, released: true })
    expect(session.status).toBe('stopped')
    expect(session.owner).toBeNull()
    expect(session.agents.size).toBe(0)
    expect(session.grants.size).toBe(0)
    expect(session.activePy).toBeNull()
    expect(instances[0]).toMatchObject({ instanceId: 'inst-1', ready: true })
    expect(p.stopped).toEqual([])

    const missing = await callLease(url, {
      action: 'switch_release',
      guardId,
      sessionId: 'user-gui:missing',
    })
    expect(missing.json).toMatchObject({ ok: false, code: 'session_not_found' })
  })

  it('stops ownerless virtual-gui with verified provider cleanup and aborts on cleanup failure', async () => {
    const p = fakeProvider()
    const { reg } = makeRegistry(p.provider)
    const url = await serveLease(reg)
    const started = await reg.start(MAIN)
    if (!started.ok) throw new Error('start failed')
    const sid = String(started.session.id)
    const session = reg.getSession(sid)!
    session.owner = null
    session.agents.clear()
    session.orphanedAt = Date.now()

    const occ = (await callLease(url, { action: 'switch_occupancy' })).json.occupancy as Record<
      string,
      unknown
    >
    expect(occ).toMatchObject({ canConfirm: true, counts: { virtualGui: 1 } })
    const begin = await callLease(url, {
      action: 'switch_begin',
      revision: occ.revision,
      confirm: true,
    })
    const guardId = String(begin.json.guardId)
    const stopped = await callLease(url, {
      action: 'switch_stop',
      guardId,
      sessionId: sid,
    })
    expect(stopped.json).toMatchObject({ ok: true, sessionId: sid, stopped: true })
    expect(p.stopped).toHaveLength(1)
    expect(reg.getSession(sid)).toBeNull()
    const endedStop = await callLease(url, { action: 'switch_end', guardId })
    expect(endedStop.json).toMatchObject({ ok: true, cleared: true })

    // Cleanup failure keeps the session and is reported as switch_failed.
    const second = await reg.start(MAIN)
    if (!second.ok) throw new Error('second start failed')
    const sid2 = String(second.session.id)
    p.setFailStop(true)
    const occ2 = (await callLease(url, { action: 'switch_occupancy' })).json.occupancy as Record<
      string,
      unknown
    >
    const begin2 = await callLease(url, {
      action: 'switch_begin',
      revision: occ2.revision,
      confirm: true,
    })
    const guard2 = String(begin2.json.guardId)
    const failed = await callLease(url, {
      action: 'switch_stop',
      guardId: guard2,
      sessionId: sid2,
    })
    expect(failed.json).toMatchObject({ ok: false, code: 'switch_failed' })
    expect(failed.json.evidence).toMatchObject({
      sessionId: sid2,
      failedStage: 'stop_sessions',
      reason: 'provider_stop_failed',
    })
    expect(reg.getSession(sid2)).not.toBeNull()
  })

  it('rechecks activePy in switch_release and leaves the guarded session untouched', async () => {
    const p = fakeProvider()
    const { reg, instances } = makeRegistry(p.provider)
    instances.push({ instanceId: 'inst-1', kind: 'user-gui', ready: true })
    const url = await serveLease(reg)
    const attached = reg.attach(MAIN, { instanceId: 'inst-1' })
    if (!attached.ok) throw new Error('attach failed')
    const sid = String(attached.session.id)
    const occ = (await callLease(url, { action: 'switch_occupancy' })).json.occupancy as Record<
      string,
      unknown
    >
    const begin = await callLease(url, {
      action: 'switch_begin',
      revision: occ.revision,
      confirm: true,
    })
    const guardId = String(begin.json.guardId)
    const session = reg.getSession(sid)!
    session.activePy = { caller: MAIN, startedAt: Date.now() }
    const blocked = await callLease(url, {
      action: 'switch_release',
      guardId,
      sessionId: sid,
    })
    expect(blocked.json).toMatchObject({ ok: false, code: 'switch_blocked' })
    expect(blocked.json.evidence).toMatchObject({ reason: 'active_py', sessionId: sid })
    expect(session.status).toBe('ready')
    expect(session.owner).not.toBeNull()
    const ended = await callLease(url, { action: 'switch_end', guardId })
    expect(ended.json).toMatchObject({ ok: true, cleared: true })
  })

  it('boot guard is active before first switch and can only be cleared by its own guardId', async () => {
    const p = fakeProvider()
    const { reg, instances } = makeRegistry(p.provider, {
      id: 'boot-guard-1',
      startedAt: 7777,
    })
    instances.push({ instanceId: 'inst-1', kind: 'user-gui', ready: true })
    const url = await serveLease(reg)

    const occRes = await callLease(url, { action: 'switch_occupancy' })
    expect(occRes.json.ok).toBe(true)
    const started = await callLease(url, {
      action: 'switch_begin',
      revision: (occRes.json.occupancy as Record<string, unknown>).revision,
      confirm: true,
    })
    expect(started.json).toMatchObject({ ok: false, code: 'switch_in_progress' })
    expect(started.json.evidence).toMatchObject({ phase: 'committing', startedAt: 7777 })

    const wrong = await callLease(url, { action: 'switch_end', guardId: 'not-boot' })
    expect(wrong.json).toMatchObject({ ok: false, code: 'switch_blocked' })
    expect(wrong.json.evidence).toMatchObject({ reason: 'guard_mismatch', guardStartedAt: 7777 })
    expect(reg.attach(MAIN, { instanceId: 'inst-1' }).ok).toBe(false)

    const cleared = await callLease(url, { action: 'switch_end', guardId: 'boot-guard-1' })
    expect(cleared.json).toMatchObject({ ok: true, cleared: true })
    expect(reg.attach(MAIN, { instanceId: 'inst-1' }).ok).toBe(true)
  })
})
