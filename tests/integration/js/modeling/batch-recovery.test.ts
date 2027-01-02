import { describe, expect, it } from 'vitest'
import { EXEC_CTX } from '../../../../src/contracts/exec-context.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { createKernelTransportBinding } from '../../../../src/modeling/operators/kernel-transport.js'
import { operatorSelectors, workflowSelectors } from '../../../../src/modeling/rollout.js'

const op = 'modeling_mesh_repair'
const session = 'user-gui:fixture'
const instance = 'fixture'
const uuid = (n: number) => `11111111-2222-4333-8444-55555555555${n}`
const object = (n: number) => ({ id: uuid(n), kind: 'object', revision: 3, generation: 1 })
const mesh = (n: number) => ({ ...object(n), kind: 'mesh', revision: 1 })
const [a, b, c] = [object(1), object(2), object(3)]
const shared = { reason: 'shared_mesh', target: b, mesh: mesh(5), users: 2 }
const digest = 'e'.repeat(64)
const compensation = { checkpoint_id: uuid(8), identity: b.id, digest }
const modeling = { targets: [a, b, c], actions: ['delete_loose'], persistence: 'bake' }
const artifact = (target: typeof b) => ({
  id: 'obs-' + target.id,
  kind: 'observation',
  reference: digest,
})

function observation(target = b, data = mesh(5), view = 'base') {
  return {
    target,
    view,
    digest,
    revisions: { [target.id]: target.revision, [data.id]: data.revision },
    coverage: 'complete',
    data: { space: 'world', empty: false },
  }
}

function success(target: typeof b) {
  const previous = mesh(target.id === a.id ? 4 : 6)
  const ref = { ...previous, revision: 2 }
  const intent = { verb: op, targets: [target], persistence: 'bake' }
  return {
    op,
    ok: true,
    committed: true,
    complete: true,
    targets: [target],
    affected: [ref, target],
    persistence: 'bake',
    observations: [observation(target, ref, 'evaluated')],
    artifacts: [artifact(target)],
    failure: null,
    intent,
    plan: {
      verb: op,
      validated: true,
      exclusive_scope: true,
      intent,
      scope: { kind: 'exclusive' },
      reads: [target.id, ref.id],
      writes: [ref.id],
      affected: [target.id, ref.id],
      consumes: [],
      deletes: [],
    },
    mesh: { ref, previous, revision: 2, baked: true },
    result: { ok: true },
  }
}

function failure(code = 'unsupported', recovery = 'compensated') {
  return {
    op,
    ok: false,
    committed: false,
    complete: false,
    targets: [b],
    affected: [],
    persistence: null,
    observations: [],
    artifacts: [],
    failure: { code, scene_changed: false, recovery },
  }
}

function readback() {
  return {
    ok: true,
    committed: false,
    complete: true,
    targets: [b],
    affected: [],
    persistence: null,
    observations: [observation()],
    artifacts: [artifact(b)],
    failure: null,
    repair_checkpoint: { id: compensation.checkpoint_id, mesh: mesh(5), before: observation() },
  }
}

type Json = Record<string, unknown>
interface Scenario {
  read?: () => Json
  gateway?: Json
  middle?: Json
  whileWaiting?: (lease: number, agent: { id: string; role: string }, stop: AbortController) => void
  instanceAt?: (lease: number) => string
  afterRead?: (stop: AbortController) => void
}

function mount(scenario: Scenario = {}) {
  const env = {
    DSH_BLENDER_MODELING_ROLLOUT: JSON.stringify({
      web: { version: '0.4.0-alpha.2', enable: ['4.1', '4.2', '4.9', '4.10', '8.5'] },
    }),
  }
  const agent = { id: 'root', role: 'main', session: { id: 'root' } }
  const stop = new AbortController()
  const calls: Array<{ path: string; body: Json }> = []
  let leases = 0
  const binding = {
    ensureReady: async () => ({ ok: true }),
    client: {
      async requestJson({ path, body }: { path: string; body: Json }) {
        if (path === '/lease') {
          leases += 1
          scenario.whileWaiting?.(leases, agent, stop)
          const instanceId = scenario.instanceAt?.(leases) ?? instance
          const sessions = [{ id: session, kind: 'user-gui', status: 'ready', instanceId }]
          return { ok: true, value: { ok: true, sessions } }
        }
        calls.push({ path, body })
        const request = body.modeling as { op: string; input: { target: typeof b } }
        const reply = (result: Json) => ({ ok: true, value: { ok: true, op: request.op, result } })
        if (path === '/plan') {
          const result = scenario.read?.() ?? readback()
          scenario.afterRead?.(stop)
          return reply(result)
        }
        const target = request.input.target
        if (target.id !== b.id) return reply(success(target))
        if (scenario.gateway) return { ok: false, failure: scenario.gateway }
        return reply(scenario.middle ?? { ...failure(), compensation })
      },
    },
  } as unknown as GatewayBinding
  const adapter = createKernelTransportBinding({
    binding,
    selectors: operatorSelectors('web', env),
    workflow: workflowSelectors('web', env),
  })!
  const invoke = async (input: Json = modeling) => {
    const caller = { hostId: 'host', agentId: 'root', dshSessionId: 'root', role: 'main' as const }
    const receipt = await EXEC_CTX.run({ caller }, () =>
      adapter.invoke({ op, modeling: input, session_id: session }, { agent, signal: stop.signal }),
    )
    const rendered = JSON.parse((adapter.render(receipt) as { text: string }[])[0].text) as Json
    return { receipt, rendered }
  }
  return { calls, invoke }
}

const rejected = failure('scope_conflict', 'rejected_before_write')
const applied = { state: 'applied', ok: true }
const stopped = { target: c, state: 'not_attempted', ok: false }
const uncertain = { target: b, state: 'needs_recovery', ok: false }

describe('protected batch repair recovery', () => {
  it('continues past a target-bound shared mesh refusal, retaining both repairs', async () => {
    const { calls, invoke } = mount({ middle: { ...rejected, mesh_conflict: shared } })
    const { rendered } = await invoke()
    expect(rendered).toMatchObject({
      ok: false,
      batch: {
        items: [applied, { target: b, state: 'rejected', code: 'scope_conflict' }, applied],
        succeeded: 2,
        failed: 1,
        not_attempted: 0,
      },
    })
    expect(calls.map((x) => x.path)).toEqual(['/act', '/act', '/act'])
  })

  it('keeps global conflicts, revocation and unbound claims terminal', async () => {
    for (const scenario of [
      { gateway: { code: 'leased', mesh_conflict: shared } },
      { gateway: { code: 'scope_conflict', ...rejected, mesh_conflict: shared } },
      {
        middle: {
          ...rejected,
          detail: 'mesh fix target mesh must be used only by its target object',
        },
      },
      { middle: { ...rejected, targets: [a], mesh_conflict: shared } },
      { middle: { ...rejected, mesh_conflict: { ...shared, target: { ...b, generation: 2 } } } },
      { middle: { ...rejected, mesh_conflict: { ...shared, mesh: a } } },
      { middle: { ...rejected, mesh_conflict: { ...shared, users: 1 } } },
      { middle: { ...rejected, mesh_conflict: shared, committed: true } },
      { middle: { ...failure('scope_forbidden', 'rejected_before_write'), mesh_conflict: shared } },
    ]) {
      const { calls, invoke } = mount(scenario)
      expect((await invoke()).rendered).toMatchObject({
        batch: { items: [applied, { ok: false }, stopped] },
      })
      expect(calls).toHaveLength(2)
    }
  })

  it('uses one independent, protected base read before moving on from a native compensation', async () => {
    const { calls, invoke } = mount()
    const { receipt, rendered } = await invoke()
    const batch = {
      succeeded: 2,
      failed: 1,
      not_attempted: 0,
      items: [
        { ...applied, target: a },
        { target: b, state: 'compensated', code: 'unsupported', ok: false },
        { ...applied, target: c },
      ],
    }
    expect(receipt).toMatchObject({
      ok: false,
      domain: { batch },
      failure: { scene_changed: true },
    })
    expect(rendered).toMatchObject({ ok: false, batch })
    expect(calls.map((x) => x.path)).toEqual(['/act', '/act', '/plan', '/act'])
    expect(calls[2].body).toEqual({
      sessionId: session,
      instanceId: instance,
      modeling: { version: 1, op: 'modeling_observe', input: { targets: [b], view: 'base' } },
    })
    expect(JSON.stringify(rendered)).not.toContain(compensation.checkpoint_id)
  })

  it('never trusts the write response alone or reclassifies single operations', async () => {
    const { calls, invoke } = mount()
    expect((await invoke({ target: b, persistence: 'bake' })).receipt).toMatchObject({
      ok: false,
      failure: { recovery: 'needs_recovery' },
    })
    expect(calls).toHaveLength(1)
    for (const middle of [
      failure(),
      { ...failure(), compensation, targets: [c] },
      { ...failure(), compensation, committed: true },
      { ...failure(), compensation, complete: true },
      { ...failure(), compensation, ok: true },
      { ...failure(), compensation, affected: [b] },
      { ...failure(), compensation, failure: { ...failure().failure, scene_changed: 'unknown' } },
      { ...failure(), compensation: { ...compensation, identity: a.id } },
      { ...failure(), compensation: { ...compensation, digest: '1'.repeat(64) } },
      { ...failure(), compensation: { ...compensation, checkpoint_id: uuid(9) } },
      { ...failure('modeling_recovery_required', 'needs_recovery'), compensation },
    ])
      await expectStop({ middle })
  })

  it('requires matching native checkpoint and independently read complete target, digest and vector', async () => {
    const raw = readback()
    const checkpoint = raw.repair_checkpoint
    const partial = { ...observation(), revisions: { [b.id]: b.revision } }
    for (const read of [
      { ...raw, repair_checkpoint: null },
      { ...raw, repair_checkpoint: { ...checkpoint, id: uuid(7) } },
      {
        ...raw,
        repair_checkpoint: { ...checkpoint, before: { ...observation(), view: 'evaluated' } },
      },
      { ...raw, repair_checkpoint: { ...checkpoint, before: partial } },
      { ...raw, repair_checkpoint: { ...checkpoint, mesh: mesh(7) } },
      { ...raw, repair_checkpoint: { ...checkpoint, before: { ...observation(), target: a } } },
      {
        ...raw,
        repair_checkpoint: { ...checkpoint, before: { ...observation(), coverage: 'partial' } },
      },
      {
        ...raw,
        repair_checkpoint: { ...checkpoint, before: { ...observation(), digest: 'a'.repeat(64) } },
      },
      { ...raw, observations: [partial] },
      { ...raw, observations: [{ ...observation(), coverage: 'partial' }] },
      { ...raw, observations: [{ ...observation(), digest: 'a'.repeat(64) }] },
      {
        ...raw,
        observations: [
          { ...observation(), revisions: { ...observation().revisions, [uuid(9)]: 1 } },
        ],
      },
      { ...raw, observations: [observation(a)] },
      { ...raw, artifacts: [] },
      { ...raw, committed: true },
      { ...raw, complete: false },
    ])
      await expectStop({ read: () => read })
    await expectStop({
      read: () => {
        throw new Error('lost connection')
      },
    })
    await expectStop({ afterRead: (stop) => stop.abort() })
    await expectStop({
      whileWaiting: (lease, agent) => {
        if (lease === 3) agent.role = 'subagent'
      },
    })
    await expectStop({ instanceAt: (lease) => (lease === 3 ? 'other' : instance) })
    await expectStop({
      whileWaiting: (lease, agent) => {
        if (lease === 3) agent.id = 'other'
      },
    })
  })

  it('rechecks the original caller after awaiting the session and before issuing a write', async () => {
    const { invoke, calls } = mount({
      whileWaiting(lease, agent) {
        if (lease === 2) agent.role = 'subagent'
      },
    })
    const { rendered } = await invoke()
    expect(calls).toHaveLength(1)
    expect(rendered).toMatchObject({
      batch: {
        items: [
          applied,
          { target: b, state: 'rejected', code: 'caller_identity_required' },
          stopped,
        ],
      },
    })
  })
})

async function expectStop(scenario: Scenario) {
  const { invoke, calls } = mount(scenario)
  expect((await invoke()).rendered).toMatchObject({
    ok: false,
    batch: { items: [applied, uncertain, stopped], succeeded: 1, failed: 1, not_attempted: 1 },
  })
  expect(calls.filter((x) => x.path === '/act')).toHaveLength(2)
}
