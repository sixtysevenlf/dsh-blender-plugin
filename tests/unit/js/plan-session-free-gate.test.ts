import { describe, expect, it, vi } from 'vitest'
import { createRouteGate } from '../../../runtime/http/middleware.js'
import { LeaseStore } from '../../../runtime/http/lease-store.js'
import { createHttpState } from '../../../runtime/http/state.js'
import { SessionRegistry } from '../../../runtime/core/sessions/registry.js'
import type { CallerIdentity } from '../../../runtime/core/sessions/types.js'
import { PLAN_SESSION_FREE_OPS } from '../../../shared/protocol/op-policy.generated.js'

const route = { id: 'plan', gate: 'policy', opPolicy: 'plan' } as never

const main: CallerIdentity = {
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main',
}
const foreign: CallerIdentity = {
  hostId: 'host-a',
  dshSessionId: 'dsh-2',
  agentId: 'agent-other',
  role: 'main',
}
const unattached: CallerIdentity = {
  hostId: 'host-a',
  dshSessionId: 'dsh-3',
  agentId: 'agent-other',
  role: 'main',
}

function ctx(payload: Record<string, unknown>, caller: CallerIdentity | null) {
  return {
    payload,
    query: new URLSearchParams(),
    caller,
  } as never
}

function setup() {
  const leaseStore = new LeaseStore(600000, createHttpState().stats)
  const registry = new SessionRegistry(() => [{ instanceId: 'inst-1', ready: true }])
  const attached = registry.attach(main)
  if (!attached.ok) throw new Error('attach failed: ' + attached.code)
  const session = registry.getSession('user-gui:inst-1')
  if (!session) throw new Error('missing attached session')
  const gate = vi.spyOn(leaseStore, 'gate')
  const ask = createRouteGate({ leases: leaseStore, sessions: registry })
  return { leaseStore, registry, session, gate, ask }
}

describe('Gateway /plan session-free gate', () => {
  it('returns before leases.gate for every explicitly session-free op and takes no lease', () => {
    const { leaseStore, gate, ask } = setup()
    for (const op of PLAN_SESSION_FREE_OPS) {
      for (const caller of [null, unattached]) {
        gate.mockClear()
        expect(ask(route, ctx({ op }, caller)), op).toBeNull()
        expect(gate, op).not.toHaveBeenCalled()
        expect(leaseStore.view().active, op).toBe(false)
      }
    }
  })

  it('still gates scene reads with the session read gate and real rejection codes', () => {
    const { session, gate, ask } = setup()
    for (const op of ['audit_mesh', 'audit_connectivity', 'montage']) {
      const unavailable = ask(route, ctx({ op }, unattached)) as Record<string, unknown>
      expect(unavailable, op).toMatchObject({ ok: false, code: 'session_unavailable' })
      expect(unavailable.error, op).toBe('session_unavailable')

      const inUse = ask(route, ctx({ op, sessionId: session.id }, foreign)) as Record<
        string,
        unknown
      >
      expect(inUse, op).toMatchObject({ ok: false, code: 'session_in_use' })
      expect(inUse.error, op).toBe('session_in_use')

      // The owner may run the scene read without a write grant.
      expect(ask(route, ctx({ op, sessionId: session.id }, main)), op).toBeNull()
    }
    const readCall = gate.mock.calls.find(
      (c) =>
        (c[2] as Record<string, unknown>).op === 'audit_mesh' &&
        (c[2] as Record<string, unknown>).sessionId === session.id,
    )
    expect(readCall).toBeTruthy()
    expect(readCall?.[3]).toMatchObject({ readOnly: true })
  })

  it('still rejects writes and unlisted ops, and never skips the write gate', () => {
    const { session, gate, ask } = setup()
    for (const op of ['material_apply', 'shape_loft', 'shape_search', 'unknown_op']) {
      gate.mockClear()
      const blockedUnattached = ask(route, ctx({ op }, unattached)) as Record<string, unknown>
      expect(blockedUnattached, op + ' unattached').toMatchObject({ ok: false })
      expect(gate, op + ' unattached').toHaveBeenCalledTimes(1)
      expect(gate.mock.calls[0]?.[3], op + ' unattached').toMatchObject({ readOnly: false })

      gate.mockClear()
      const blockedForeign = ask(route, ctx({ op, sessionId: session.id }, foreign)) as Record<
        string,
        unknown
      >
      expect(blockedForeign, op + ' foreign').toMatchObject({
        ok: false,
        code: 'session_in_use',
      })
      expect(gate.mock.calls[0]?.[3], op + ' foreign').toMatchObject({ readOnly: false })

      gate.mockClear()
      const allowedOwner = ask(route, ctx({ op, sessionId: session.id }, main))
      expect(gate, op + ' owner').toHaveBeenCalledTimes(1)
      expect(gate.mock.calls[0]?.[3], op + ' owner').toMatchObject({ readOnly: false })
      expect(allowedOwner, op + ' owner').toBeNull()
    }
  })

  it('keeps dry-run short-circuit and session-read ordering intact', () => {
    const { registry, gate, ask } = setup()
    // Dry-run of a non-session-read op remains a local validation pass.
    expect(
      ask(route, ctx({ op: 'material_apply', args: { dry_run: true } }, unattached)),
    ).toBeNull()
    // A session-read op still resolves the session even for dry-run.
    const out = ask(route, ctx({ op: 'animation_report', args: { dry_run: true } }, unattached))
    expect(out).toMatchObject({ ok: false, code: 'session_unavailable' })
    expect(gate).toHaveBeenCalledWith(
      unattached,
      registry,
      expect.objectContaining({ op: 'animation_report' }),
      expect.objectContaining({ readOnly: true }),
    )
  })
})
