import { afterEach, expect, it, vi } from 'vitest'
import { SessionRegistry } from '../../../runtime/core/sessions/registry.js'
import { bindNativeRelation } from '../../../runtime/core/sessions/native-delegation.js'
import { sessionReadGateFor, sessionWriteGateFor } from '../../../runtime/http/session-gate.js'
import { formatSessionResult } from '../../../src/tools/session/presenter.js'
import type { CallerIdentity } from '../../../runtime/core/sessions/types.js'

const sid = 'user-gui:one'
const args = { sessionId: sid, instanceId: 'one', py: true }
function setup() {
  const instances = [
    { instanceId: 'one', ready: true },
    { instanceId: 'two', ready: true },
  ]
  const r = new SessionRegistry(() => instances)
  const main: CallerIdentity = {
    hostId: 'host',
    dshSessionId: 'root',
    agentId: 'root',
    role: 'main',
  }
  const child: CallerIdentity = {
    hostId: 'host',
    dshSessionId: 'sub',
    agentId: 'sub',
    role: 'subagent',
    parentAgentId: 'root',
  }
  const link = { parentId: 'root', childId: 'sub', runId: 'run1', live: true }
  bindNativeRelation(child, link)
  bindNativeRelation(main, link)
  expect(r.attach(main, { instanceId: 'one' }).ok).toBe(true)
  const attach = () => r.attach(child, { instanceId: 'one' })
  const grant = () => r.grant(main, sid, ['exclusive'], child, 1000)
  return { r, main, child, link, instances, attach, grant }
}
afterEach(() => vi.useRealTimers())
it('admits an explicitly attached direct member but keeps strict ownership and grant checks', async () => {
  const { r, main, child, attach, grant } = setup()
  expect(grant().ok).toBe(false)
  expect(attach().ok).toBe(true)
  expect(r.listFor(child)).toHaveLength(1)
  expect(r.listFor({ ...child })).toHaveLength(0)
  expect(sessionReadGateFor(child, r, args)).toBeNull()
  expect(sessionReadGateFor({ ...child }, r, args)?.code).toBe('session_in_use')
  expect(sessionReadGateFor(child, r, { ...args, instanceId: 'two' })).toBeTruthy()
  expect(sessionWriteGateFor(child, r, args)?.code).toBe('scope_required')
  expect(r.heartbeat(child, sid).ok).toBe(false)
  expect(r.release(child, sid).ok).toBe(false)
  expect(r.grant(child, sid, 'exclusive', child).ok).toBe(false)
  expect(r.revoke(child, sid).ok).toBe(false)
  expect((await r.start(child, { kind: 'virtual-gui' })).ok).toBe(false)
  expect(r.grant({ ...main }, sid, 'exclusive', child).ok).toBe(false)
  expect(r.grant(main, sid, 'exclusive', { ...child, hostId: 'other' }).ok).toBe(false)
  expect(r.grant(main, sid, 'exclusive', { ...child, agentId: 'sibling' }).ok).toBe(false)
  const ok = grant()
  expect(ok.ok).toBe(true)
  if (!ok.ok) throw Error('missing grant')
  expect(ok.grant.holder).toMatchObject({
    agentId: 'sub',
    dshSessionId: 'sub',
    parentAgentId: 'root',
  })
  expect(sessionWriteGateFor(child, r, { ...args, instanceId: 'two' })).toBeTruthy()
  expect(sessionWriteGateFor(child, r, { sessionId: sid, py: true })).toBeTruthy()
  expect(sessionWriteGateFor(child, r, args)).toBeNull()
  expect(r.authorizeWrite(main, sid, 'exclusive')).toMatchObject({
    ok: false,
    code: 'scope_conflict',
  })
  expect(r.revoke(main, sid, String(ok.grant.id))).toEqual({ ok: true, revoked: [ok.grant.id] })
  expect(r.authorizeWrite(child, sid, 'exclusive')).toMatchObject({
    ok: false,
    code: 'scope_required',
  })
  expect(r.authorizeWrite(main, sid, 'exclusive').ok).toBe(true)
})
it.each(['end', 'detach', 'release', 'lost-owner', 'disconnect', 'replace'])(
  'retires membership and grants after %s',
  (mode) => {
    vi.useFakeTimers()
    const { r, main, child, link, grant, attach, instances } = setup()
    expect(attach().ok).toBe(true)
    expect(grant().ok).toBe(true)
    if (mode === 'end') link.live = false
    if (mode === 'detach') r.detach(child, sid)
    if (mode === 'release') r.release(main, sid)
    if (mode === 'lost-owner') vi.advanceTimersByTime(121000)
    if (mode === 'disconnect') {
      instances[0].ready = false
      r.list()
      instances[0].ready = true
    }
    if (mode === 'replace') {
      const again = { ...child }
      bindNativeRelation(again, { ...link, runId: 'new' })
      link.live = false
      expect(r.attach(again, { instanceId: 'one' }).ok).toBe(true)
      expect(r.authorizeWrite(again, sid, 'exclusive').ok).toBe(false)
    }
    expect(r.authorizeWrite(child, sid, 'exclusive').ok).toBe(false)
    expect(r.listFor(child)).toHaveLength(0)
    expect(r.status(child, sid).ok).toBe(false)
    expect(r.presence(child, sid).ok).toBe(false)
    expect(r.getSession(sid)?.grants.size).toBe(0)
    expect(sessionReadGateFor(child, r, args)).toBeTruthy()
    if (['lost-owner', 'release', 'disconnect'].includes(mode)) {
      expect(
        r.attach({ ...main, agentId: 'next', dshSessionId: 'next' }, { instanceId: 'one' }).ok,
      ).toBe(true)
      expect(attach().ok).toBe(false)
      expect(r.listFor(child)).toHaveLength(0)
    }
  },
)
it('keeps other grants out of child views and does not renew a delegated grant', () => {
  vi.useFakeTimers()
  const { r, child, main, attach } = setup()
  expect(attach().ok).toBe(true)
  const sibling = { ...main, role: 'subagent' as const, agentId: 'other' }
  expect(r.attach(sibling, { instanceId: 'one' }).ok).toBe(true)
  expect(r.grant({ ...main }, sid, 'object:alpha', sibling).ok).toBe(true)
  expect(r.grant(main, sid, 'object:beta', child, 500).ok).toBe(true)
  for (const result of [
    r.listFor(child),
    r.status(child, sid),
    r.grants(child, sid),
    r.presence(child, sid),
    r.doctor(child, sid),
    attach(),
  ])
    expect(JSON.stringify(result)).not.toContain('alpha')
  expect(r.grants(child, sid)).toMatchObject({ ok: true, grants: [{ holder: { agentId: 'sub' } }] })
  expect(r.authorizeWrite(child, sid, 'object:beta').ok).toBe(true)
  vi.advanceTimersByTime(501)
  expect(r.authorizeWrite(child, sid, 'object:beta').ok).toBe(false)
})
it('preserves pause, human conflicts and in-flight Python mutual exclusion', async () => {
  const { r, main, child, attach, grant, link } = setup()
  expect(attach().ok).toBe(true)
  expect(grant().ok).toBe(true)
  r.applyHumanPause('one', true)
  expect(attach().ok).toBe(true)
  expect(await r.beginPy(child, sid)).toMatchObject({ code: 'human_paused' })
  r.applyHumanPause('one', false)
  expect((await r.beginPy(child, sid)).ok).toBe(true)
  link.live = false
  r.list()
  expect(await r.beginPy(main, sid)).toMatchObject({ code: 'py_busy' })
  expect(r.endPy(child, sid).ok).toBe(true)
  const other = setup()
  other.attach()
  other.grant()
  other.r.applyHumanEdits('one', [{ kind: 'object', name: 'ProbeCutter', revision: 1 }])
  expect(await other.r.beginPy(other.child, sid)).toMatchObject({ code: 'human_modified' })
})
it('reports exactly which grant was revoked, including a no-op', () => {
  expect(formatSessionResult('revoke', { ok: true, revoked: [] })).toContain('未找到')
  expect(formatSessionResult('revoke', { ok: true, revoked: ['g-1'] })).toContain('g-1')
})

it('does not let an invocation queued for a revoked grant continue under its replacement', async () => {
  vi.useFakeTimers()
  const { r, main, child, attach, grant } = setup()
  expect(attach().ok).toBe(true)
  const original = grant()
  if (!original.ok) throw Error('missing original')
  expect((await r.beginPy(child, sid)).ok).toBe(true)
  const queued = r.beginPy(child, sid, 600)
  r.revoke(main, sid, String(original.grant.id))
  expect(grant().ok).toBe(true)
  r.endPy(child, sid)
  await vi.advanceTimersByTimeAsync(300)
  expect(await queued).toMatchObject({ ok: false })
  expect(r.getSession(sid)?.activePy).toBeNull()
})
it('holds a running native Python call exclusive even after the relationship ends', async () => {
  const { r, main, child, link, attach, grant } = setup()
  attach()
  grant()
  expect((await r.beginPy(child, sid)).ok).toBe(true)
  link.live = false
  r.list()
  expect(r.authorizeWrite(main, sid, 'object:Cube')).toMatchObject({ ok: false, code: 'py_busy' })
  expect(r.endPy(child, sid).ok).toBe(true)
  expect(r.authorizeWrite(main, sid, 'object:Cube').ok).toBe(true)
})
it('limits ownerless reads to legitimate history and drops stale members on replacement', () => {
  vi.useFakeTimers()
  const { r, main, child, attach } = setup()
  attach()
  const stranger = {
    hostId: 'host',
    agentId: 'new-main',
    dshSessionId: 'new-main',
    role: 'main' as const,
  }
  expect(sessionReadGateFor(main, r, { ...args, instanceId: 'two' })).toBeTruthy()
  vi.advanceTimersByTime(121000)
  r.list()
  expect(sessionReadGateFor(main, r, args)).toBeNull()
  expect(sessionReadGateFor({ ...child }, r, args)).toBeTruthy()
  expect(sessionReadGateFor(stranger, r, args)).toBeTruthy()
  expect(r.attach(stranger, { instanceId: 'one' }).ok).toBe(true)
  expect(r.listFor(main)).toHaveLength(0)
  expect(sessionReadGateFor(main, r, args)).toBeTruthy()
})
it('does not return sibling scopes when updating an attached delegate presence', () => {
  const { r, main, child, attach } = setup()
  attach()
  const other = { ...main, agentId: 'other', role: 'subagent' as const }
  r.attach(other, { instanceId: 'one' })
  expect(r.grant({ ...main }, sid, 'object:private-scope', other).ok).toBe(true)
  for (const result of [
    r.updateSelection(child, sid, ['Box']),
    r.notice(child, sid, 'update'),
    r.updateView(child, sid, { viewpoint: 'viewport' }),
  ]) {
    expect(result.ok).toBe(true)
    expect(JSON.stringify(result)).not.toContain('private-scope')
  }
})

it('checks instance selection even if a caller omitted its session id', () => {
  const { r, main, child, grant, attach } = setup()
  expect(sessionWriteGateFor(main, r, { instanceId: 'two', py: true })).toMatchObject({
    code: 'session_in_use',
  })
  expect(sessionWriteGateFor(main, r, { instanceId: 'one', py: true })).toBeNull()
  attach()
  grant()
  expect(sessionWriteGateFor(child, r, { instanceId: 'one', py: true })).toBeTruthy()
})
it('only lets the owner on record reclaim an expired lease through heartbeat', () => {
  vi.useFakeTimers()
  const { r, main, child, attach } = setup()
  attach()
  const stranger = { ...main, agentId: 'stranger', dshSessionId: 'stranger' }
  vi.advanceTimersByTime(121000)
  expect(r.heartbeat(stranger, sid).ok).toBe(false)
  expect(r.heartbeat(child, sid).ok).toBe(false)
  expect(r.heartbeat(main, sid).ok).toBe(true)
  expect(r.listFor(child)).toEqual([])
  r.release(main, sid)
  expect(r.heartbeat(main, sid).ok).toBe(false)
  expect(r.attach(stranger, { instanceId: 'one' }).ok).toBe(true)
  expect(r.listFor(main)).toEqual([])
})
