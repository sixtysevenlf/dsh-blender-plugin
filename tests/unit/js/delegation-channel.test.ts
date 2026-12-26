import { afterEach, expect, it, vi } from 'vitest'
import { createTicketStore, fingerprint } from '../../../src/host/backend/delegation-channel.js'
import { DelegationChannel } from '../../../runtime/http/delegation-channel.js'
import { nativeRelation } from '../../../runtime/core/sessions/native-delegation.js'

const child = {
  hostId: 'local',
  agentId: 'child',
  dshSessionId: 'child',
  parentAgentId: 'parent',
  role: 'subagent' as const,
}
const req = { method: 'POST', path: '/lease', body: '{"action":"list"}' }
function setup() {
  const store = createTicketStore()
  let live = true
  const current = {
    parentId: 'parent',
    childId: 'child',
    runId: 'active',
    live: () => live,
    onEnd: vi.fn(),
  }
  const link = () => store.issue(current, child, req.method, req.path, req.body)
  return {
    store,
    current,
    link,
    stop: () => {
      live = false
    },
  }
}
afterEach(() => vi.useRealTimers())
it('consumes each live reference once, even when the requested bytes differ', () => {
  const { store, link } = setup()
  const key = link()
  const sig = fingerprint(child, req.method, req.path, req.body)
  expect(store.take(key, sig)).toMatchObject({
    childId: 'child',
    parentId: 'parent',
    runId: 'active',
  })
  expect(store.take(key, sig)).toBeUndefined()
  for (const wrong of [
    fingerprint(child, 'GET', req.path, req.body),
    fingerprint(child, req.method, '/act', req.body),
    fingerprint(child, req.method, req.path, '{}'),
    fingerprint({ ...child, agentId: 'stranger' }, req.method, req.path, req.body),
  ]) {
    const k = link()
    expect(store.take(k, wrong)).toBeUndefined()
    expect(store.take(k, sig)).toBeUndefined()
  }
})
it('rejects unrelated stores, stale references, ended runs and excess pending requests', () => {
  vi.useFakeTimers()
  const { store, link, stop } = setup()
  const sig = fingerprint(child, req.method, req.path, req.body)
  const key = link()
  expect(createTicketStore().take(key, sig)).toBeUndefined()
  vi.advanceTimersByTime(5100)
  expect(store.take(key, sig)).toBeUndefined()
  const last = link()
  stop()
  expect(store.take(last, sig)).toBeUndefined()
  expect(() => link()).toThrow()
  const full = setup()
  for (let i = 0; i < 256; i++) full.link()
  expect(() => full.link()).toThrow()
  vi.advanceTimersByTime(5100)
  expect(full.link()).toBeTruthy()
})
it('does not recognize unbound metadata, an unconnected channel or late replies', async () => {
  const channel = new DelegationChannel()
  const caller = { ...child }
  expect(nativeRelation({ ...caller, runId: 'active' } as typeof child)).toBeUndefined()
  expect(await channel.verify(caller, 'unused', 'POST', '/lease', '{}')).toBe(false)
  vi.useFakeTimers()
  let send: Record<string, unknown> | undefined
  channel.connect((x) => {
    send = x
  })
  const pending = channel.verify(caller, 'test-reference', 'POST', '/lease', '{}')
  await vi.advanceTimersByTimeAsync(2200)
  expect(await pending).toBe(false)
  channel.receive({
    kind: 'binding',
    id: send?.id,
    proof: { parentId: 'parent', childId: 'child', runId: 'active' },
  })
  expect(nativeRelation(caller)).toBeUndefined()
  channel.close()
})
it('binds the exact caller only, then invalidates all its references on exit or disconnect', async () => {
  const channel = new DelegationChannel()
  let end: () => void = () => {}
  const childProof = { parentId: 'parent', childId: 'child', runId: 'active' }
  channel.connect(({ id }) => {
    channel.receive({ kind: 'binding', id, proof: childProof })
    end = () => channel.receive({ kind: 'ended', runId: 'active' })
  })
  const current = { ...child }
  expect(await channel.verify(current, 'opaque', 'POST', '/lease', '{}')).toBe(true)
  expect(nativeRelation(current)?.childId).toBe('child')
  expect(nativeRelation({ ...current })).toBeUndefined()
  expect(
    await channel.verify({ ...child, dshSessionId: 'other' }, 'unrelated', 'POST', '/lease', '{}'),
  ).toBe(false)
  end()
  expect(nativeRelation(current)).toBeUndefined()
  const next = { ...child }
  childProof.runId = 'second'
  expect(await channel.verify(next, 'opaque2', 'POST', '/lease', '{}')).toBe(true)
  channel.close()
  expect(nativeRelation(next)).toBeUndefined()
})
