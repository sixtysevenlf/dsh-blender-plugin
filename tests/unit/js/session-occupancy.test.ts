import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildDisplayCapabilities } from '../../../runtime/display/prerequisites.js'
import type {
  DisplayHealth,
  DisplayInstance,
  DisplayProvider,
  DisplayStartRequest,
} from '../../../runtime/display/types.js'
import { SessionRegistry } from '../../../runtime/core/sessions/registry.js'
import type { SessionRecord } from '../../../runtime/core/sessions/types.js'
import { createActRoutes } from '../../../runtime/http/routes/act.js'
import type { HttpRouteDeps } from '../../../runtime/http/routes/deps.js'
import type { RequestContext } from '../../../runtime/http/context.js'
import type { VirtualGuiLimits } from '../../../runtime/display/limits.js'

const MAIN = { hostId: 'host-1', dshSessionId: 's-1', agentId: 'a-main', role: 'main' as const }
const OTHER = { hostId: 'host-1', dshSessionId: 's-2', agentId: 'a-other', role: 'main' as const }

function readyCap() {
  return buildDisplayCapabilities({
    platform: 'win32',
    configured: 'on',
    checks: { 'win-hidden-desktop-helper': true, blender: true },
    providerImplemented: true,
  })
}

function limits(limit = 4): VirtualGuiLimits {
  return {
    limit,
    configured: limit,
    low_resource: false,
    reason: 'configured',
    total_mem_bytes: 0,
    free_mem_bytes: 0,
  }
}

function fakeProvider() {
  const started: DisplayStartRequest[] = []
  const stopped: DisplayInstance[] = []
  let healthImpl: () => Promise<DisplayHealth> = async () => ({ ok: true, detail: 'fake alive' })
  let startImpl: ((request: DisplayStartRequest) => Promise<DisplayInstance>) | null = null
  const provider: DisplayProvider = {
    kind: 'fake',
    capabilities: readyCap,
    async start(request) {
      started.push(request)
      if (startImpl) return startImpl(request)
      return { id: 'display_1', display: 'dsh-vgui-test', pid: 4242, provider: 'fake' }
    },
    async stop(instance) {
      stopped.push(instance)
    },
    async health() {
      return healthImpl()
    },
  }
  return {
    provider,
    started,
    stopped,
    setHealth(fn: () => Promise<DisplayHealth>) {
      healthImpl = fn
    },
    setStart(fn: ((request: DisplayStartRequest) => Promise<DisplayInstance>) | null) {
      startImpl = fn
    },
  }
}

function makeRegistry(opts: {
  provider?: DisplayProvider | null
  instances?: Array<{ instanceId: string; kind?: string; ready: boolean }>
  probeTimeoutMs?: number
  bootGuardId?: string
  bootGuardStartedAt?: number
}) {
  const instances = opts.instances ?? []
  return {
    instances,
    reg: new SessionRegistry(() => instances, {
      display: readyCap,
      selectProvider: () => (opts.provider === undefined ? null : opts.provider),
      waitForInstance: async () => true,
      limits: () => limits(),
      switchProbeTimeoutMs: opts.probeTimeoutMs,
      bootGuardId: opts.bootGuardId,
      bootGuardStartedAt: opts.bootGuardStartedAt,
    }),
  }
}

function bareVirtual(overrides: Partial<SessionRecord>): SessionRecord {
  const now = Date.now()
  return {
    id: 'virtual-gui:missing',
    kind: 'virtual-gui',
    instanceId: 'missing',
    status: 'ready',
    owner: null,
    agents: new Map(),
    claimants: new Set(),
    grants: new Map(),
    paused: false,
    pausedAt: null,
    activePy: null,
    humanEdits: new Map(),
    humanModifiedAt: null,
    orphanedAt: null,
    notice: null,
    display: null,
    provider: null,
    createdAt: now,
    lastActivityAt: now,
    ...overrides,
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('session occupancy snapshot', () => {
  it('returns the complete snapshot shape and stable revision until state changes', async () => {
    const p = fakeProvider()
    const { reg, instances } = makeRegistry({ provider: p.provider })
    instances.push({ instanceId: 'inst-1', kind: 'user-gui', ready: true })
    const first = await reg.switchController.occupancy()
    expect(first).toMatchObject({
      categories: [],
      counts: { userGui: 0, virtualGui: 0, activePy: 0 },
      starting: { count: 0 },
      canConfirm: false,
      blocking: [],
    })
    expect(typeof first.revision).toBe('string')
    expect(first.revision.length).toBeGreaterThan(0)
    expect(typeof first.generatedAt).toBe('number')
    expect(first.sessions).toEqual([])

    // Reading without changes must not bump the revision.
    const again = await reg.switchController.occupancy()
    expect(again.revision).toBe(first.revision)

    const attached = reg.attach(MAIN, { instanceId: 'inst-1' })
    expect(attached.ok).toBe(true)
    const changed = await reg.switchController.occupancy()
    expect(changed.revision).not.toBe(first.revision)
    expect(changed.counts.userGui).toBe(1)
    expect(changed.categories).toContain('user-gui')
    expect(changed.canConfirm).toBe(true)
  })

  it('ignores stopped and terminal records but counts owner/agents/grants/ready user-gui', async () => {
    const { reg, instances } = makeRegistry({
      instances: [{ instanceId: 'inst-1', kind: 'user-gui', ready: true }],
    })
    const attached = reg.attach(MAIN, { instanceId: 'inst-1' })
    if (!attached.ok) throw new Error('attach failed')
    const sid = String(attached.session.id)
    const session = reg.getSession(sid)!
    // A stopped record left in the map must be excluded.
    const stopped = bareVirtual({ id: 'user-gui:stopped', kind: 'user-gui', status: 'stopped' })
    reg.addSession(stopped)
    const active = await reg.switchController.occupancy()
    expect(active.sessions.map((s) => s.sessionId)).toEqual([sid])
    expect(active.sessions[0]).toMatchObject({
      sessionId: sid,
      kind: 'user-gui',
      status: 'ready',
      instanceId: 'inst-1',
      activePy: null,
      liveness: 'alive',
    })
    expect(active.categories).toEqual(['user-gui'])
    expect(active.canConfirm).toBe(true)

    // Removing the live connection leaves the record with unknown liveness;
    // conservative occupancy keeps the still-owned session active.
    instances.length = 0
    const gone = await reg.switchController.occupancy()
    expect(gone.sessions).toHaveLength(1)
    expect(gone.sessions[0]).toMatchObject({ sessionId: sid, liveness: 'unknown' })
    expect(gone.counts.userGui).toBe(1)
    expect(session.status).toBe('ready')
  })

  it('virtual-gui health true/false/throw/timeout/missing map to alive/dead/unknown conservatively', async () => {
    const p = fakeProvider()
    const { reg } = makeRegistry({ provider: p.provider, probeTimeoutMs: 20 })
    const started = await reg.start(MAIN)
    if (!started.ok) throw new Error('start failed')
    const sid = String(started.session.id)

    const alive = await reg.switchController.occupancy()
    expect(alive.counts.virtualGui).toBe(1)
    expect(alive.sessions[0].liveness).toBe('alive')
    expect(alive.canConfirm).toBe(true)

    p.setHealth(async () => ({ ok: false, detail: 'helper exited' }))
    const dead = await reg.switchController.occupancy()
    expect(dead.counts.virtualGui).toBe(0)
    expect(dead.sessions).toEqual([])
    expect(dead.revision).not.toBe(alive.revision)

    p.setHealth(async () => {
      throw new Error('health probe failed')
    })
    const thrown = await reg.switchController.occupancy()
    expect(thrown.counts.virtualGui).toBe(1)
    expect(thrown.sessions[0].liveness).toBe('unknown')

    p.setHealth(() => new Promise<DisplayHealth>(() => {}))
    const timedOut = await reg.switchController.occupancy()
    expect(timedOut.sessions[0].liveness).toBe('unknown')
    expect(timedOut.counts.virtualGui).toBe(1)

    // A ready session with no provider/display cannot be proven dead: conservatively unknown.
    const missing = bareVirtual({ id: 'virtual-gui:missing-provider' })
    reg.addSession(missing)
    p.setHealth(async () => ({ ok: true, detail: 'ok' }))
    const withMissing = await reg.switchController.occupancy()
    const row = withMissing.sessions.find((s) => s.sessionId === missing.id)
    expect(row?.liveness).toBe('unknown')

    // Ensure the original session is still represented too.
    expect(withMissing.sessions.some((s) => s.sessionId === sid)).toBe(true)
  })

  it('includes ownerless virtual-gui in grace and marks it ownerlessGrace', async () => {
    const p = fakeProvider()
    const { reg } = makeRegistry({ provider: p.provider })
    const started = await reg.start(MAIN)
    if (!started.ok) throw new Error('start failed')
    const sid = String(started.session.id)
    const session = reg.getSession(sid)!
    session.owner = null
    session.orphanedAt = Date.now()
    const snap = await reg.switchController.occupancy()
    expect(snap.counts.virtualGui).toBe(1)
    expect(snap.sessions[0]).toMatchObject({
      sessionId: sid,
      kind: 'virtual-gui',
      ownerlessGrace: true,
      liveness: 'alive',
    })
    expect(snap.canConfirm).toBe(true)
  })

  it('counts starting attempts as non-confirmable blockers and does not create a ready session', async () => {
    const p = fakeProvider()
    let release!: (instance: DisplayInstance) => void
    p.setStart(
      () =>
        new Promise<DisplayInstance>((resolve) => {
          release = resolve
        }),
    )
    const { reg } = makeRegistry({ provider: p.provider })
    const pending = reg.start(MAIN)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const snap = await reg.switchController.occupancy()
    expect(snap.starting.count).toBe(1)
    expect(snap.counts.virtualGui).toBe(0)
    expect(snap.sessions).toEqual([])
    expect(snap.canConfirm).toBe(false)
    expect(snap.blocking).toEqual([{ kind: 'virtual-gui', reason: 'starting' }])

    release({ id: 'display_1', display: 'dsh-vgui-test', pid: 1, provider: 'fake' })
    await pending
  })

  it('treats activePy as a hard non-confirmable blocker', async () => {
    const p = fakeProvider()
    const { reg, instances } = makeRegistry({ provider: p.provider })
    instances.push({ instanceId: 'inst-1', kind: 'user-gui', ready: true })
    const attached = reg.attach(MAIN, { instanceId: 'inst-1' })
    if (!attached.ok) throw new Error('attach failed')
    const sid = String(attached.session.id)
    const begin = await reg.beginPy(MAIN, sid, 0)
    expect(begin.ok).toBe(true)
    const snap = await reg.switchController.occupancy()
    expect(snap.counts.activePy).toBe(1)
    expect(snap.categories).toContain('active-py')
    expect(snap.blocking).toContainEqual({ sessionId: sid, kind: 'user-gui', reason: 'active_py' })
    expect(snap.canConfirm).toBe(false)
    expect(snap.sessions[0].activePy).toMatchObject({ startedAt: expect.any(Number) })
  })

  it('does not count headless jobs or vision work as session occupancy', async () => {
    const { reg } = makeRegistry({ provider: fakeProvider().provider })
    const snap = await reg.switchController.occupancy()
    expect(snap.sessions).toEqual([])
    expect(snap.counts).toEqual({ userGui: 0, virtualGui: 0, activePy: 0 })
    expect(snap.blocking).toEqual([])
  })
})

describe('switch guard write-entry rules', () => {
  it('rejects attach/claim/start/authorizeWrite/beginPy and /act with switch_in_progress', async () => {
    const p = fakeProvider()
    const { reg, instances } = makeRegistry({
      provider: p.provider,
      instances: [{ instanceId: 'inst-1', kind: 'user-gui', ready: true }],
    })
    const attached = reg.attach(MAIN, { instanceId: 'inst-1' })
    if (!attached.ok) throw new Error('attach failed')
    const sid = String(attached.session.id)
    const occupancy = await reg.switchController.occupancy()
    const begun = await reg.switchController.begin({
      revision: occupancy.revision,
      confirm: true,
    })
    if (!begun.ok) throw new Error('begin failed: ' + JSON.stringify(begun))

    const startedBefore = p.started.length
    for (const result of [
      reg.attach(OTHER, { instanceId: 'inst-1' }),
      reg.claim(OTHER, { instanceId: 'inst-1' }),
      await reg.start(OTHER),
      reg.authorizeWrite(MAIN, sid, ['exclusive']),
      await reg.beginPy(MAIN, sid, 0),
    ]) {
      expect(result.ok).toBe(false)
      if (result.ok) continue
      expect(result.code).toBe('switch_in_progress')
      expect(result.evidence).toMatchObject({
        phase: 'guarding',
        startedAt: expect.any(Number),
      })
    }
    expect(p.started.length).toBe(startedBefore)

    // Direct /act Python path is rejected by the same guard.
    let replied: Record<string, unknown> | null = null
    const act = createActRoutes({
      engine: { act: vi.fn() },
      sessionRegistry: reg,
      pushRtt: vi.fn(),
      stats: { acts: 0, lastActMs: 0, lastError: null },
    } as unknown as HttpRouteDeps)
    const ctx = {
      caller: MAIN,
      payload: { py: true, sessionId: sid, code: 'print(1)' },
      json: (_code: number, body: Record<string, unknown>) => {
        replied = body
      },
    } as unknown as RequestContext
    await act.act(ctx)
    expect(replied).toMatchObject({
      ok: false,
      code: 'switch_in_progress',
      error: 'switch_in_progress',
    })
    expect(reg.getSession(sid)?.activePy).toBeNull()

    // Read/status and release remain allowed during the guard.
    expect(reg.status(MAIN, sid).ok).toBe(true)
    expect(reg.release(MAIN, sid)).toMatchObject({ ok: true, released: true })
  })

  it('rechecks the guard after waiting for the py lock before setting activePy', async () => {
    const p = fakeProvider()
    const { reg, instances } = makeRegistry({ provider: p.provider })
    instances.push({ instanceId: 'inst-1', kind: 'user-gui', ready: true })
    const attached = reg.attach(MAIN, { instanceId: 'inst-1' })
    if (!attached.ok) throw new Error('attach failed')
    const sid = String(attached.session.id)
    expect((await reg.beginPy(MAIN, sid, 0)).ok).toBe(true)

    const waiting = reg.beginPy(MAIN, sid, 1000)
    await new Promise((resolve) => setTimeout(resolve, 10))
    // The waiter is sleeping after py_busy. End the activePy, then start the
    // guard before the waiter retries so it must not set activePy.
    expect(reg.endPy(MAIN, sid)).toMatchObject({ ok: true, released: true })
    const occupancy = await reg.switchController.occupancy()
    const begun = await reg.switchController.begin({
      revision: occupancy.revision,
      confirm: true,
    })
    expect(begun.ok).toBe(true)
    const result = await waiting
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.code).toBe('switch_in_progress')
    expect(reg.getSession(sid)?.activePy).toBeNull()
  })

  it('installs a boot guard before listening and clears only with the matching guardId', async () => {
    const p = fakeProvider()
    const { reg, instances } = makeRegistry({
      provider: p.provider,
      instances: [{ instanceId: 'inst-1', kind: 'user-gui', ready: true }],
      bootGuardId: 'boot-guard-1',
      bootGuardStartedAt: 123456,
    })
    const blocked = reg.attach(MAIN, { instanceId: 'inst-1' })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.code).toBe('switch_in_progress')
      expect(blocked.evidence).toMatchObject({ phase: 'committing', startedAt: 123456 })
    }
    const occupancy = await reg.switchController.occupancy()
    expect(occupancy.counts.userGui).toBe(0)

    const wrong = reg.switchController.end({ guardId: 'other-guard' })
    expect(wrong.ok).toBe(false)
    if (!wrong.ok) {
      expect(wrong.code).toBe('switch_blocked')
      expect(wrong.evidence).toMatchObject({ reason: 'guard_mismatch', guardStartedAt: 123456 })
    }
    expect(reg.attach(MAIN, { instanceId: 'inst-1' }).ok).toBe(false)

    expect(reg.switchController.end({ guardId: 'boot-guard-1' })).toMatchObject({
      ok: true,
      cleared: true,
    })
    expect(reg.attach(MAIN, { instanceId: 'inst-1' }).ok).toBe(true)
    expect(p.started).toHaveLength(0)
  })
})
