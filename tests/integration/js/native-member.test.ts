import { expect, it } from 'vitest'
import { SessionRegistry } from '../../../runtime/core/sessions/registry.js'
import { dispatchSessionAction } from '../../../runtime/http/routes/session/api.js'
import { DelegationChannel } from '../../../runtime/http/delegation-channel.js'
import { sessionWriteGateFor } from '../../../runtime/http/session-gate.js'

it('checks the verified relationship together with the live GUI grant and the current activation', async () => {
  const registry = new SessionRegistry(() => [{ instanceId: 'one', ready: true }])
  const sessionId = 'user-gui:one'
  const parent = { hostId: 'host', dshSessionId: 'root', agentId: 'root', role: 'main' as const }
  const child = {
    hostId: 'host',
    dshSessionId: 'child',
    agentId: 'child',
    role: 'subagent' as const,
    parentAgentId: 'root',
  }
  const channel = new DelegationChannel()
  const proof = { parentId: 'root', childId: 'child', runId: 'epoch' }
  channel.connect(({ id }) => channel.receive({ kind: 'binding', id, proof }))
  const attach = { instanceId: 'one' }
  const grant = {
    sessionId,
    scopes: ['exclusive'],
    targetDshSessionId: 'child',
    targetAgentId: 'child',
  }
  const call = async (
    c: typeof parent | typeof child,
    action: string,
    args: Record<string, unknown>,
  ) => {
    const current = { ...c }
    expect(
      await channel.verify(
        current,
        'reference',
        'POST',
        '/lease',
        JSON.stringify({ action, ...args }),
      ),
    ).toBe(true)
    return (await dispatchSessionAction(registry, current, action, args)).body
  }
  expect((await dispatchSessionAction(registry, parent, 'attach', attach)).body.ok).toBe(true)
  expect((await dispatchSessionAction(registry, child, 'attach', attach)).body.ok).toBe(false)
  expect((await call(child, 'attach', attach)).ok).toBe(true)
  expect((await call(parent, 'grant', { ...grant, targetHostId: 'foreign' })).ok).toBe(false)
  expect((await call(parent, 'grant', { ...grant, targetDshSessionId: 'foreign' })).ok).toBe(false)
  const approved = await call(parent, 'grant', grant)
  expect(approved.ok).toBe(true)
  const body = { sessionId, instanceId: 'one', py: true }
  const writer = { ...child }
  expect(await channel.verify(writer, 'reference', 'POST', '/act', JSON.stringify(body))).toBe(true)
  expect(sessionWriteGateFor(writer, registry, body)).toBeNull()
  expect(sessionWriteGateFor({ ...writer }, registry, body)).toBeTruthy()
  const id = (approved.grant as { id: string }).id
  expect(
    (await dispatchSessionAction(registry, parent, 'revoke', { sessionId, grantId: id })).body,
  ).toMatchObject({ ok: true, revoked: [id] })
  expect(sessionWriteGateFor(writer, registry, body)).toMatchObject({ code: 'scope_required' })
  channel.close()
  expect(sessionWriteGateFor(writer, registry, body)).toBeTruthy()
  expect(registry.listFor(writer)).toEqual([])
})
