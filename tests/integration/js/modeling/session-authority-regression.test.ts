/**
 * 7.7 session authority regression: fake transport Gateway control plane
 * (real Gateway + fake WebSocket add-on) plus the in-process SessionRegistry
 * with the kernel resource coordinator. Only the engine is faked; real joint
 * evidence is task 7.3.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { startBackend } from '../../../helpers/backend'
import { startFakeWsAddon } from '../../../helpers/fake-ws-addon.mjs'
import { createOperatorInvoker } from '../../../../src/modeling/operators/invoker.js'
import { createOperatorRegistry } from '../../../../src/modeling/operators/registry.js'
import { SessionRegistry } from '../../../../runtime/core/sessions/registry.js'
import {
  createResourceCoordinator,
  deriveResourcePlan,
} from '../../../../runtime/core/sessions/resource-coordination.js'
import type { CallerIdentity } from '../../../../runtime/core/sessions/types.js'
import type {
  OperatorContext,
  OperatorDomainResult,
  OperatorResourceRef,
} from '../../../../src/modeling/operators/types.js'

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  while (closers.length) {
    const close = closers.pop()!
    try {
      await close()
    } catch {
      /* best effort */
    }
  }
})

type Addon = {
  close: () => Promise<void> | void
  sendEvent: (name: string, payload?: Record<string, unknown>) => void
  requests: Array<{ type: string; params: Record<string, unknown> }>
}
type Behavior = (type: string, params: Record<string, unknown>) => unknown

function headers(
  dshSessionId: string,
  agentId: string,
  role: 'main' | 'subagent',
  parent?: string,
): Record<string, string> {
  return {
    'x-dsh-host-id': 'host-it',
    'x-dsh-session-id': dshSessionId,
    'x-dsh-agent-id': agentId,
    'x-dsh-agent-role': role,
    ...(parent ? { 'x-dsh-parent-agent-id': parent } : {}),
  }
}

async function setup(behavior?: Behavior) {
  const backend = await startBackend()
  closers.push(() => backend.stop())
  const addons: Addon[] = []
  const addon = await startFakeWsAddon({
    gatewayPort: backend.port,
    instanceId: 'inst-1',
    ...(behavior ? { behavior } : {}),
  })
  await addon.ready
  addons.push(addon as never)
  closers.push(() => addon.close())
  return { backend, addons }
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('condition not met before timeout')
}

async function attachAgents(
  backend: Awaited<ReturnType<typeof setup>>['backend'],
  agents: Array<Record<string, string>>,
): Promise<string> {
  const first = await backend.post('/lease', { action: 'attach' }, agents[0])
  expect(first.status, first.json).toBe(200)
  for (const agent of agents.slice(1)) {
    expect((await backend.post('/lease', { action: 'attach' }, agent)).status).toBe(200)
  }
  return String(first.json.session.id)
}

async function who(
  backend: Awaited<ReturnType<typeof setup>>['backend'],
  agent: Record<string, string>,
) {
  const res = await backend.get('/who', agent)
  expect(res.status).toBe(200)
  return res.json
}

const main = headers('dsh-1', 'agent-main', 'main')
const sub = headers('dsh-1', 'agent-sub', 'subagent', 'agent-main')
const sub2 = headers('dsh-1', 'agent-sub-2', 'subagent', 'agent-main')

describe('Gateway fake transport permission control plane', () => {
  it('enforces main/sub grants and isolates revoke so another agent resource stays valid', async () => {
    const { backend } = await setup()
    const sessionId = await attachAgents(backend, [main, sub, sub2])
    const write = (agent: Record<string, string>, scope: string, code: string) =>
      backend.post('/act', { code, write_scope: scope, sessionId }, agent)

    expect((await write(main, 'object:Alpha', 'print(0)')).status).toBe(200)
    const denied = await write(sub, 'object:Alpha', 'print(1)')
    expect(denied.status).toBe(409)
    expect(denied.json.code).toBe('scope_required')

    const granted = await backend.post(
      '/lease',
      { action: 'grant', sessionId, targetAgentId: 'agent-sub', scopes: ['object:Alpha'] },
      main,
    )
    expect(granted.status).toBe(200)
    const grantA = String(granted.json.grant.id)
    expect((await write(sub, 'object:Alpha', 'print(1)')).status).toBe(200)
    const mainConflict = await write(main, 'object:Alpha', 'print(2)')
    expect(mainConflict.status).toBe(409)
    expect(mainConflict.json.code).toBe('scope_conflict')
    expect((await write(sub, 'object:Alpha', 'print(3)')).status).toBe(200)

    const grantedB = await backend.post(
      '/lease',
      { action: 'grant', sessionId, targetAgentId: 'agent-sub-2', scopes: ['object:Beta'] },
      main,
    )
    expect(grantedB.status).toBe(200)
    expect((await write(sub2, 'object:Beta', 'print(4)')).status).toBe(200)

    const revoked = await backend.post(
      '/lease',
      { action: 'revoke', sessionId, grantId: grantA },
      main,
    )
    expect(revoked.status).toBe(200)
    expect(revoked.json.revoked).toEqual([grantA])
    expect((await write(sub, 'object:Alpha', 'print(5)')).json.code).toBe('scope_required')
    expect((await write(sub2, 'object:Beta', 'print(6)')).status).toBe(200)
    expect((await write(main, 'object:Alpha', 'print(7)')).status).toBe(200)
    const view = await who(backend, main)
    const liveGrants = (view.sessions[0].grants as Array<{ id: string }>).map((g) => g.id)
    expect(liveGrants).not.toContain(grantA)
    expect(liveGrants).toContain(String(grantedB.json.grant.id))
  })

  it('expires grants after their TTL and rejects the expired grant on replay', async () => {
    const { backend } = await setup()
    const sessionId = await attachAgents(backend, [main, sub])
    const granted = await backend.post(
      '/lease',
      {
        action: 'grant',
        sessionId,
        targetAgentId: 'agent-sub',
        scopes: ['object:Alpha'],
        ttlMs: 120,
      },
      main,
    )
    expect(granted.status).toBe(200)
    const grantId = String(granted.json.grant.id)
    await new Promise((resolve) => setTimeout(resolve, 220))
    const body = { code: 'print(1)', write_scope: 'object:Alpha', sessionId }
    const expired = await backend.post('/act', body, sub)
    expect(expired.status).toBe(409)
    expect(expired.json.code).toBe('scope_required')
    const replay = await backend.post('/act', body, sub)
    expect(replay.status).toBe(409)
    expect(replay.json.code).toBe('scope_required')
    const view = await who(backend, main)
    expect((view.sessions[0].grants as Array<{ id: string }>).map((g) => g.id)).not.toContain(
      grantId,
    )

    const regranted = await backend.post(
      '/lease',
      { action: 'grant', sessionId, targetAgentId: 'agent-sub', scopes: ['object:Alpha'] },
      main,
    )
    expect(regranted.status).toBe(200)
    expect((await backend.post('/act', body, sub)).status).toBe(200)
  })

  it('honors human pause/resume and scoped manual-edit conflicts with blocked-agent mark_read', async () => {
    const { backend, addons } = await setup()
    const sessionId = await attachAgents(backend, [main, sub, sub2])
    const write = (agent: Record<string, string>, scope: string, code: string) =>
      backend.post('/act', { code, write_scope: scope, sessionId }, agent)

    const agentPause = await backend.post('/lease', { action: 'pause', sessionId }, main)
    expect(agentPause.status).toBe(409)
    expect(agentPause.json.code).toBe('human_action_required')
    const agentResume = await backend.post('/lease', { action: 'resume', sessionId }, main)
    expect(agentResume.json.code).toBe('human_action_required')
    addons[0]!.sendEvent('pause', { paused: true })
    await waitFor(async () => (await who(backend, main)).sessions[0].paused === true)
    expect((await write(main, 'object:Cube', 'print(1)')).json.code).toBe('human_paused')
    expect((await write(sub, 'object:Cube', 'print(2)')).json.code).toBe('human_paused')
    const read = await backend.post('/lease', { action: 'status', sessionId }, main)
    expect(read.status).toBe(200)
    addons[0]!.sendEvent('pause', { paused: false })
    await waitFor(async () => (await who(backend, main)).sessions[0].paused === false)
    expect((await write(main, 'object:Cube', 'print(3)')).status).toBe(200)
    const granted = await backend.post(
      '/lease',
      { action: 'grant', sessionId, targetAgentId: 'agent-sub', scopes: ['object:Cube'] },
      main,
    )
    expect(granted.status).toBe(200)
    expect((await write(sub, 'object:Cube', 'print(4)')).status).toBe(200)

    addons[0]!.sendEvent('human_edit', {
      objects: [{ kind: 'object', name: 'Cube', revision: 2 }],
      collections: [],
    })
    await waitFor(async () => {
      const objects = (await who(backend, main)).sessions[0].humanModified?.objects || []
      return objects.some((entry: { name: string }) => entry.name === 'Cube')
    })
    expect((await write(main, 'object:Other', 'print(5)')).status).toBe(200)
    expect((await write(main, 'object:Cube', 'print(6)')).json.code).toBe('human_modified')
    const bystander = await backend.post(
      '/lease',
      { action: 'mark_read', sessionId, scopes: ['object:Cube'] },
      sub2,
    )
    expect(bystander.status).toBe(200)
    expect(bystander.json.cleared).toBe(0)
    const cleared = await backend.post(
      '/lease',
      { action: 'mark_read', sessionId, scopes: ['object:Cube'] },
      main,
    )
    expect(cleared.status).toBe(200)
    expect(cleared.json.cleared).toBe(1)
    expect((await write(sub, 'object:Cube', 'print(7)')).status).toBe(200)

    addons[0]!.sendEvent('human_edit', {
      objects: [{ kind: 'object', name: 'Cube', revision: 3 }],
      collections: [],
    })
    await waitFor(async () => {
      const objects = (await who(backend, main)).sessions[0].humanModified?.objects || []
      return objects.some((entry: { name: string; revision: number }) => entry.revision === 3)
    })
    expect((await write(sub, 'object:Cube', 'print(8)')).json.code).toBe('human_modified')
    const mainCleared = await backend.post(
      '/lease',
      { action: 'mark_read', sessionId, scopes: ['object:Cube'] },
      main,
    )
    expect(mainCleared.json.cleared).toBe(0)
    const subCleared = await backend.post(
      '/lease',
      { action: 'mark_read', sessionId, scopes: ['object:Cube'] },
      sub,
    )
    expect(subCleared.json.cleared).toBe(1)
    expect((await write(sub, 'object:Cube', 'print(9)')).status).toBe(200)
  })

  it('holds active py exclusively while reads acquire no write grant', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { backend, addons } = await setup(async (type, params) => {
      if (type === 'execute_code' && String(params.code || '').includes('print(1)')) {
        await gate
        return { status: 'success', result: { ok: true, executed: true, stdout: 'done' } }
      }
      return { status: 'success', result: { type } }
    })
    const sessionId = await attachAgents(backend, [main, sub])
    const first = backend.post('/act', { code: 'print(1)', py: true, sessionId }, main)
    await waitFor(async () =>
      addons[0]!.requests.some(
        (request) =>
          request.type === 'execute_code' && String(request.params.code || '').includes('print(1)'),
      ),
    )
    const busy = await backend.post('/act', { code: 'print(2)', py: true, sessionId }, sub)
    expect(busy.status).toBe(409)
    expect(busy.json.code).toBe('py_busy')
    expect(busy.json.evidence.holder.agentId).toBe('agent-main')
    const readPlan = await backend.post('/plan', { op: 'animation_report', args: {} }, sub)
    expect(readPlan.status, JSON.stringify(readPlan.json)).toBe(200)
    const readStatus = await backend.post('/lease', { action: 'status', sessionId }, sub)
    expect(readStatus.status).toBe(200)
    expect((await who(backend, sub)).sessions[0].grants).toEqual([])
    const stillDenied = await backend.post(
      '/act',
      { code: 'print(3)', write_scope: 'object:Alpha', sessionId },
      sub,
    )
    expect(stillDenied.status).toBe(409)
    expect(stillDenied.json.code).toBe('scope_required')
    release()
    const done = await first
    expect(done.status, JSON.stringify(done.json)).toBe(200)
    expect(done.json.ok).toBe(true)
    await waitFor(async () => (await who(backend, main)).sessions[0].activePy === null)
    const after = await backend.post('/act', { code: 'print(4)', py: true, sessionId }, sub)
    expect(after.status).toBe(409)
    expect(after.json.code).toBe('scope_required')
  })

  it('rejects a queued py call after its grant is revoked, even when a replacement grant exists', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { backend, addons } = await setup(async (type, params) => {
      if (type === 'execute_code' && String(params.code || '').includes('print(1)')) {
        await gate
        return { status: 'success', result: { ok: true, executed: true, stdout: 'done' } }
      }
      return { status: 'success', result: { ok: true, executed: true, stdout: 'ok' } }
    })
    const sessionId = await attachAgents(backend, [main, sub])
    const first = backend.post('/act', { code: 'print(1)', py: true, sessionId }, main)
    await waitFor(async () =>
      addons[0]!.requests.some(
        (request) =>
          request.type === 'execute_code' && String(request.params.code || '').includes('print(1)'),
      ),
    )
    const granted = await backend.post(
      '/lease',
      { action: 'grant', sessionId, targetAgentId: 'agent-sub', scopes: ['exclusive'] },
      main,
    )
    expect(granted.status).toBe(200)
    const grantId = String(granted.json.grant.id)
    const queued = backend.post(
      '/act',
      { code: 'print(2)', py: true, sessionId, waitMs: 3000 },
      sub,
    )
    await new Promise((resolve) => setTimeout(resolve, 80))
    const revoked = await backend.post('/lease', { action: 'revoke', sessionId, grantId }, main)
    expect(revoked.status).toBe(200)
    const replacement = await backend.post(
      '/lease',
      { action: 'grant', sessionId, targetAgentId: 'agent-sub', scopes: ['exclusive'] },
      main,
    )
    expect(replacement.status).toBe(200)
    release()
    expect((await first).status).toBe(200)
    const rejected = await queued
    expect(rejected.status, JSON.stringify(rejected.json)).toBe(409)
    expect(rejected.json.code).toBe('scope_required')
    expect(
      addons[0]!.requests.some(
        (request) =>
          request.type === 'execute_code' && String(request.params.code || '').includes('print(2)'),
      ),
    ).toBe(false)
  })

  it('rejects a queued py call after its grant is revoked without any replacement', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const { backend, addons } = await setup(async (type, params) => {
      if (type === 'execute_code' && String(params.code || '').includes('print(1)')) {
        await gate
        return { status: 'success', result: { ok: true, executed: true, stdout: 'done' } }
      }
      return { status: 'success', result: { ok: true, executed: true, stdout: 'ok' } }
    })
    const sessionId = await attachAgents(backend, [main, sub])
    const first = backend.post('/act', { code: 'print(1)', py: true, sessionId }, main)
    await waitFor(async () =>
      addons[0]!.requests.some(
        (request) =>
          request.type === 'execute_code' && String(request.params.code || '').includes('print(1)'),
      ),
    )
    const granted = await backend.post(
      '/lease',
      { action: 'grant', sessionId, targetAgentId: 'agent-sub', scopes: ['exclusive'] },
      main,
    )
    expect(granted.status).toBe(200)
    const queued = backend.post(
      '/act',
      { code: 'print(3)', py: true, sessionId, waitMs: 3000 },
      sub,
    )
    await new Promise((resolve) => setTimeout(resolve, 80))
    expect((await backend.post('/lease', { action: 'revoke', sessionId }, main)).status).toBe(200)
    release()
    expect((await first).status).toBe(200)
    const rejected = await queued
    expect(rejected.status).toBe(409)
    expect(rejected.json.code).toBe('scope_required')
    expect(
      addons[0]!.requests.some(
        (request) =>
          request.type === 'execute_code' && String(request.params.code || '').includes('print(3)'),
      ),
    ).toBe(false)
  })
})

const SESSION_ID = 'user-gui:inst-1'
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = '22222222-3333-4444-8555-666666666666'
const K_MAIN: CallerIdentity = {
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-main',
  role: 'main',
}
const K_SUB: CallerIdentity = {
  hostId: 'host-a',
  dshSessionId: 'dsh-1',
  agentId: 'agent-sub',
  parentAgentId: 'agent-main',
  role: 'subagent',
}
const SUB_CALLER = { id: 'agent-sub', role: 'sub' as const }
const MAIN_CALLER = { id: 'agent-main', role: 'main' as const }
const BEVEL = 'modeling_bevel_add'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function kernelSessions(): SessionRegistry {
  const sessions = new SessionRegistry(() => [
    { instanceId: 'inst-1', kind: 'user-gui', ready: true },
  ])
  if (!sessions.attach(K_MAIN, { instanceId: 'inst-1' }).ok) throw new Error('main attach failed')
  if (!sessions.attach(K_SUB, { instanceId: 'inst-1' }).ok) throw new Error('sub attach failed')
  return sessions
}

function ref(id: string): OperatorResourceRef {
  return { id, kind: 'object', revision: 1, generation: 0 }
}

function bevelArgs(id: string) {
  return { target: ref(id), width_mm: 100, segments: 2, angle_deg: 30, persistence: 'keep_live' }
}

function kernelContext(caller: { id: string; role: 'main' | 'sub' }, id: string): OperatorContext {
  return {
    caller,
    session: { id: SESSION_ID, active: true, authorized: true },
    scope: { id: 'scope-1', kind: 'resources', resources: [id] },
    checkpoint: { id: 'cp-1', verified: true, identity: 'id-fp', digest: 'dg-fp' },
  }
}

function okDomain(args: Record<string, unknown>): OperatorDomainResult {
  const target = args.target as OperatorResourceRef
  return {
    ok: true,
    committed: true,
    targets: [target],
    affected: [{ ...target, revision: target.revision + 1 }],
    persistence: 'keep_live',
    observations: [],
    artifacts: [],
    failure: null,
  }
}

function kernelInvoker(
  sessions: SessionRegistry,
  handler: (
    args: Record<string, unknown>,
    context: OperatorContext,
  ) => Promise<OperatorDomainResult>,
  waitMs = 0,
) {
  const registry = createOperatorRegistry()
  registry.register(BEVEL, handler as never)
  const callers: Record<string, CallerIdentity> = {
    'agent-main': K_MAIN,
    'agent-sub': K_SUB,
  }
  return createOperatorInvoker(registry, {
    coordination: {
      coordinator: createResourceCoordinator(),
      plan: ({ op, request }) => deriveResourcePlan(op, request),
      authorize: ({ caller, plan }) => {
        const who = callers[caller.id]
        if (!who) return { ok: false, code: 'scope_forbidden' }
        const scope = plan as { scope: { kind: string; resources?: string[] } }
        const scopes =
          scope.scope.kind === 'exclusive'
            ? 'exclusive'
            : (scope.scope.resources || []).map((id) => 'object:' + id)
        const result = sessions.authorizeWrite(who, SESSION_ID, scopes)
        return result.ok ? true : { ok: false, code: result.code }
      },
      waitMs,
    },
  })
}

describe('kernel resource coordinator honors live Gateway authority', () => {
  it('does not execute un-granted writes and rejects a queued write once its grant is revoked', async () => {
    const sessions = kernelSessions()
    const gate = deferred()
    const entered = deferred()
    let calls = 0
    let holdNext = false
    const invoker = kernelInvoker(
      sessions,
      async (args) => {
        calls += 1
        if (holdNext) {
          holdNext = false
          entered.resolve()
          await gate.promise
        }
        return okDomain(args)
      },
      500,
    )
    const denied = await invoker.invoke(BEVEL, bevelArgs(ID1), kernelContext(SUB_CALLER, ID1))
    expect(denied.ok).toBe(false)
    expect(denied.failure?.code).toBe('scope_required')
    expect(calls).toBe(0)
    expect(sessions.grant(K_MAIN, SESSION_ID, ['object:' + ID1], K_SUB).ok).toBe(true)
    const allowed = await invoker.invoke(BEVEL, bevelArgs(ID1), kernelContext(SUB_CALLER, ID1))
    expect(allowed.ok, JSON.stringify(allowed.failure)).toBe(true)
    expect(calls).toBe(1)
    holdNext = true
    const first = invoker.invoke(BEVEL, bevelArgs(ID1), kernelContext(SUB_CALLER, ID1))
    await entered.promise
    const queued = invoker.invoke(BEVEL, bevelArgs(ID1), kernelContext(SUB_CALLER, ID1))
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(sessions.revoke(K_MAIN, SESSION_ID).ok).toBe(true)
    gate.resolve()
    expect((await first).ok).toBe(true)
    const rejected = await queued
    expect(rejected.ok).toBe(false)
    expect(rejected.failure?.code).toBe('scope_required')
    expect(calls).toBe(2)
  })

  it('keeps B claims and grants when A is rejected or fails, and releases only on B release', async () => {
    const coordinator = createResourceCoordinator()
    const planFor = (id: string) =>
      deriveResourcePlan(BEVEL, {
        primary: ref(id),
        modifier: null,
        cutter: null,
        consuming: false,
        persistence: 'keep_live',
        taskId: null,
        acceptanceVersion: null,
        revises: false,
      })
    const leaseB = await coordinator.acquire(planFor(ID2), 'agent-sub')
    if (!leaseB.ok) throw new Error('B claim failed: ' + leaseB.code)
    const leaseA = await coordinator.acquire(planFor(ID1), 'agent-main')
    if (!leaseA.ok) throw new Error('A claim failed: ' + leaseA.code)
    leaseA.release()
    const stillHeld = await coordinator.acquire(planFor(ID2), 'agent-main')
    expect(stillHeld.ok).toBe(false)
    if (!stillHeld.ok) expect(stillHeld.code).toBe('scope_conflict')
    leaseB.release()
    const afterRelease = await coordinator.acquire(planFor(ID2), 'agent-main')
    expect(afterRelease.ok).toBe(true)
    if (afterRelease.ok) afterRelease.release()
    const sessions = kernelSessions()
    expect(sessions.grant(K_MAIN, SESSION_ID, ['object:' + ID2], K_SUB).ok).toBe(true)
    const gate = deferred()
    const entered = deferred()
    let hold = true
    const invoker = kernelInvoker(sessions, async (args) => {
      const target = args.target as OperatorResourceRef
      if (target.id === ID2 && hold) {
        hold = false
        entered.resolve()
        await gate.promise
        return okDomain(args)
      }
      if (target.id === ID1) throw new Error('injected A failure')
      return okDomain(args)
    })
    const bFirst = invoker.invoke(BEVEL, bevelArgs(ID2), kernelContext(SUB_CALLER, ID2))
    await entered.promise
    const aDenied = await invoker.invoke(BEVEL, bevelArgs(ID2), kernelContext(MAIN_CALLER, ID2))
    expect(aDenied.ok).toBe(false)
    expect(aDenied.failure?.code).toBe('scope_conflict')
    const aFailed = await invoker.invoke(BEVEL, bevelArgs(ID1), kernelContext(MAIN_CALLER, ID1))
    expect(aFailed.ok).toBe(false)
    const bStill = await invoker.invoke(BEVEL, bevelArgs(ID2), kernelContext(SUB_CALLER, ID2))
    expect(bStill.ok).toBe(false)
    expect(bStill.failure?.code).toBe('scope_conflict')
    gate.resolve()
    expect((await bFirst).ok).toBe(true)
    const bAgain = await invoker.invoke(BEVEL, bevelArgs(ID2), kernelContext(SUB_CALLER, ID2))
    expect(bAgain.ok).toBe(true)
    expect(sessions.revoke(K_MAIN, SESSION_ID).ok).toBe(true)
    const aAfter = await invoker.invoke(BEVEL, bevelArgs(ID2), kernelContext(MAIN_CALLER, ID2))
    expect(aAfter.ok).toBe(true)
  })
})
