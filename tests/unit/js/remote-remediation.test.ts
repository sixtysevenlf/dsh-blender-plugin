import { describe, expect, it } from 'vitest'
import { SessionRegistry } from '../../../runtime/core/sessions/registry.js'
import type { CallerIdentity, InstanceRef } from '../../../runtime/core/sessions/types.js'
import { sessionReadGateFor, sessionWriteGateFor } from '../../../runtime/http/session-gate.js'
import { validateHandshake } from '../../../runtime/transport/addon-handshake.js'

const main = (over: Partial<CallerIdentity> = {}): CallerIdentity => ({
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main',
  ...over,
})
const sub = (over: Partial<CallerIdentity> = {}): CallerIdentity => ({
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-sub',
  parentAgentId: 'agent-main',
  role: 'subagent',
  ...over,
})
const otherSession = (over: Partial<CallerIdentity> = {}): CallerIdentity => ({
  hostId: 'host-a',
  dshSessionId: 'dsh-2',
  agentId: 'agent-other',
  role: 'main',
  ...over,
})

function setup(instances: InstanceRef[] = [{ instanceId: 'inst-1', ready: true, access: 'control' }]) {
  return new SessionRegistry(() => instances)
}

describe('remote Blender remediation session policy', () => {
  it('lists connected instances including explicit sessions not yet attached', () => {
    const registry = setup([
      { instanceId: 'inst-1', kind: 'user-gui', ready: true, targetId: 'target-1', access: 'control' },
      { instanceId: 'stale', kind: 'user-gui', ready: false, targetId: 'target-stale' },
    ])
    expect(registry.listConnectedInstances()).toEqual([
      {
        instanceId: 'inst-1',
        kind: 'user-gui',
        ready: true,
        project: '',
        targetId: 'target-1',
        access: 'control',
      },
    ])
    expect(registry.listFor(main())).toEqual([])
  })

  it('allows an explicit scoped cross-session grant with bounded TTL', () => {
    const registry = setup()
    const attached = registry.attach(main())
    expect(attached.ok).toBe(true)
    if (!attached.ok) return
    const sessionId = String(attached.session.id)
    const granted = registry.grant(main(), sessionId, ['exclusive'], otherSession(), 60_000)
    expect(granted.ok).toBe(true)
    if (!granted.ok) return
    expect(granted.grant).toMatchObject({ crossSession: true, scopes: [{ kind: 'exclusive' }] })
    expect(registry.listFor(otherSession()).map((s) => s.id)).toEqual([sessionId])
    expect(registry.status(otherSession(), sessionId).ok).toBe(true)
    expect(registry.authorizeWrite(otherSession(), sessionId, ['exclusive'])).toMatchObject({
      ok: true,
      mode: 'grant',
    })
    expect(sessionReadGateFor(otherSession(), registry, { sessionId })).toBeNull()
    const revoked = registry.revoke(main(), sessionId, String(granted.grant.id))
    expect(revoked).toMatchObject({ ok: true, revoked: [granted.grant.id] })
    expect(registry.listFor(otherSession())).toEqual([])
    expect(registry.grant(main(), sessionId, ['collection:COL_A'], sub())).toMatchObject({ ok: true })
  })

  it('blocks mutating routes for observe-only instances while keeping reads available', () => {
    const instances: InstanceRef[] = [{ instanceId: 'inst-1', ready: true, access: 'observe-only' }]
    const registry = new SessionRegistry(() => instances)
    const attached = registry.attach(main())
    expect(attached.ok).toBe(true)
    if (!attached.ok) return
    const sessionId = String(attached.session.id)
    expect(sessionReadGateFor(main(), registry, { sessionId })).toBeNull()
    const write = sessionWriteGateFor(main(), registry, { sessionId }, 'exclusive')
    expect(write).toMatchObject({ ok: false, code: 'scope_forbidden' })
  })

  it('accepts the optional addon access handshake field and rejects invalid values', () => {
    const base = {
      instanceId: 'inst-1',
      kind: 'user-gui',
      version: '2.1.1',
      protocol: 13,
      project: '',
      capabilities: [],
    }
    const ok = validateHandshake({ ...base, access: 'observe-only' })
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.handshake.access).toBe('observe-only')
    const bad = validateHandshake({ ...base, access: 'admin' })
    expect(bad.ok).toBe(false)
  })
})
