/**
 * 7.2 resource-level coordination at the operator invocation boundary.
 * Uses the real OperatorRegistry/Invoker with fake P handlers; no Blender/Gateway process.
 */
import { describe, expect, it } from 'vitest'
import { createOperatorInvoker } from '../../../../src/modeling/operators/invoker.js'
import { createOperatorRegistry } from '../../../../src/modeling/operators/registry.js'
import {
  createResourceCoordinator,
  deriveResourcePlan,
  validateResourcePlan,
} from '../../../../runtime/core/sessions/resource-coordination.js'
import type { OperatorCoordinationOptions } from '../../../../src/modeling/operators/invoker.js'
import type {
  OperatorContext,
  OperatorDomainResult,
  OperatorPersistence,
  OperatorResourceRef,
} from '../../../../src/modeling/operators/types.js'

const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const ID3 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const BEVEL_ADD = 'modeling_bevel_add'
const BEVEL_SET = 'modeling_bevel_set'
const BOOL_ADD = 'modeling_boolean_add'

type JsonObject = Record<string, unknown>

const ref = (id = ID1, kind = 'object', revision = 1, generation = 0): OperatorResourceRef => ({
  id,
  kind,
  revision,
  generation,
})
const MAIN = { id: 'agent-main', role: 'main' as const }
const SUB = { id: 'agent-sub', role: 'sub' as const }
const SESSION = { id: 'session-1', active: true, authorized: true }
const CHECKPOINT = { id: 'cp-1', verified: true, identity: 'id-fp', digest: 'dg-fp' }
const scopeFor = (...resources: string[]) => ({
  id: 'scope-1',
  kind: 'resources' as const,
  resources,
})
const context = (
  caller: OperatorContext['caller'] = MAIN,
  scope = scopeFor(ID1),
  extra: Partial<OperatorContext> = {},
): OperatorContext => ({
  caller,
  session: { ...SESSION },
  scope,
  checkpoint: CHECKPOINT,
  ...extra,
})

function deferred<T = void>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function advanced(entry: OperatorResourceRef): OperatorResourceRef {
  return { ...entry, revision: entry.revision + 1 }
}

function successDomain(op: string, args: JsonObject): OperatorDomainResult {
  const primary = args.target as OperatorResourceRef
  const modifier = args.modifier as OperatorResourceRef | undefined
  const cutter = args.cutter as OperatorResourceRef | undefined
  const targets = [
    primary,
    ...(modifier ? [modifier] : []),
    ...(op === BOOL_ADD && cutter ? [cutter] : []),
  ]
  const affected = [advanced(primary)]
  if (modifier) affected.push(advanced(modifier))
  if (op === BOOL_ADD && args.consume_cutter === true && cutter) affected.push({ ...cutter })
  const persistence = (args.persistence ?? null) as OperatorPersistence | null
  return {
    ok: true,
    committed: true,
    targets,
    affected,
    persistence,
    observations: [],
    artifacts: [],
    failure: null,
  }
}

function validArgs(op: string, target = ref()): JsonObject {
  if (op === BEVEL_ADD) {
    return { target, width_mm: 100, segments: 2, angle_deg: 30, persistence: 'keep_live' }
  }
  if (op === BEVEL_SET) {
    return { target, modifier: ref(ID2, 'modifier', 2), width_mm: 50 }
  }
  return {
    target,
    cutter: ref(ID2, 'object', 1),
    operation: 'difference',
    persistence: 'keep_live',
  }
}

function coordination(extra: OperatorCoordinationOptions = {}): OperatorCoordinationOptions {
  return {
    coordinator: createResourceCoordinator(),
    plan: ({ op, request }) => deriveResourcePlan(op, request),
    ...extra,
  }
}

function setup(
  op: string,
  handler: (
    args: JsonObject,
    context: OperatorContext,
  ) => Promise<OperatorDomainResult> | OperatorDomainResult,
  options: Parameters<typeof createOperatorInvoker>[1] = {},
) {
  const registry = createOperatorRegistry()
  registry.register(op, handler as never)
  const merged = options.coordination
    ? { ...options, coordination: coordination(options.coordination) }
    : options
  return createOperatorInvoker(registry, merged)
}

describe('deriveResourcePlan and validateResourcePlan', () => {
  it('separates read dependency from explicit cutter consumption', () => {
    const target = ref(ID1)
    const cutter = ref(ID2)
    const keep = deriveResourcePlan(BOOL_ADD, {
      primary: target,
      modifier: null,
      cutter,
      consuming: false,
      persistence: 'keep_live',
      taskId: null,
      acceptanceVersion: null,
      revises: false,
    })
    expect(keep.reads).toEqual([ID1, ID2])
    expect(keep.writes).toEqual([ID1])
    expect(keep.consumes).toEqual([])
    expect(keep.deletes).toEqual([])
    expect(keep.affected).toEqual([ID1])
    expect(keep.scope).toEqual({ kind: 'resources', resources: [ID1] })

    const consume = deriveResourcePlan(BOOL_ADD, {
      primary: target,
      modifier: null,
      cutter,
      consuming: true,
      persistence: 'bake',
      taskId: null,
      acceptanceVersion: null,
      revises: false,
    })
    expect(consume.writes).toEqual([ID1])
    expect(consume.consumes).toEqual([ID2])
    expect(consume.deletes).toEqual([ID2])
    expect(consume.scope).toEqual({ kind: 'resources', resources: [ID1, ID2] })
    expect(
      validateResourcePlan(consume, BOOL_ADD, {
        primary: target,
        modifier: null,
        cutter,
        consuming: true,
        persistence: 'bake',
        taskId: null,
        acceptanceVersion: null,
        revises: false,
      }),
    ).not.toBeNull()

    const tampered = {
      ...consume,
      consumes: [],
      deletes: [],
      affected: [ID1],
      scope: { kind: 'resources' as const, resources: [ID1] },
    }
    expect(
      validateResourcePlan(tampered, BOOL_ADD, {
        primary: target,
        modifier: null,
        cutter,
        consuming: true,
        persistence: 'bake',
        taskId: null,
        acceptanceVersion: null,
        revises: false,
      }),
    ).toBeNull()
    expect(
      validateResourcePlan({ ...consume, validated: false }, BOOL_ADD, {
        primary: target,
        modifier: null,
        cutter,
        consuming: true,
        persistence: 'bake',
        taskId: null,
        acceptanceVersion: null,
        revises: false,
      }),
    ).toBeNull()
  })

  it('derives modifier writes and affected references', () => {
    const plan = deriveResourcePlan(BEVEL_SET, {
      primary: ref(ID1),
      modifier: ref(ID2, 'modifier', 2),
      cutter: null,
      consuming: false,
      persistence: undefined,
      taskId: null,
      acceptanceVersion: null,
      revises: false,
    })
    expect(plan.writes).toEqual([ID1, ID2])
    expect(plan.affected).toEqual([ID1, ID2])
    expect(plan.scope).toEqual({ kind: 'resources', resources: [ID1, ID2] })
  })
})

describe('invoker resource coordination', () => {
  it('allows disjoint resources to proceed and serialize conflicting resources', async () => {
    const events: string[] = []
    const gates = new Map<string, { promise: Promise<void>; resolve: (value: void) => void }>()
    const invoker = setup(
      BEVEL_ADD,
      async (args) => {
        const target = args.target as OperatorResourceRef
        events.push('start:' + target.id)
        const gate = gates.get(target.id)
        if (gate) await gate.promise
        events.push('end:' + target.id)
        return successDomain(BEVEL_ADD, args)
      },
      { coordination: {} },
    )
    const ctxA = context(MAIN, scopeFor(ID1))
    const ctxB = context(SUB, scopeFor(ID3))
    const a = invoker.invoke(BEVEL_ADD, validArgs(BEVEL_ADD, ref(ID1)), ctxA)
    const b = invoker.invoke(BEVEL_ADD, validArgs(BEVEL_ADD, ref(ID3)), ctxB)
    const [ra, rb] = await Promise.all([a, b])
    expect(ra.ok).toBe(true)
    expect(rb.ok).toBe(true)
    expect(events).toContain('start:' + ID1)
    expect(events).toContain('start:' + ID3)

    const gate = deferred()
    gates.set(ID1, gate)
    const first = invoker.invoke(BEVEL_ADD, validArgs(BEVEL_ADD, ref(ID1)), ctxA)
    const second = invoker.invoke(
      BEVEL_ADD,
      validArgs(BEVEL_ADD, ref(ID1)),
      context(SUB, scopeFor(ID1)),
    )
    const rejected = await second
    expect(rejected.ok).toBe(false)
    expect(rejected.failure?.code).toBe('scope_conflict')
    expect(rejected.failure?.recovery).toBe('rejected_before_write')
    gate.resolve()
    expect((await first).ok).toBe(true)
  })

  it('waits at the call boundary and rechecks live authorization before writing', async () => {
    const events: string[] = []
    const gate = deferred()
    const entered = deferred()
    let calls = 0
    const invoker = setup(
      BEVEL_ADD,
      async (args) => {
        calls += 1
        events.push('call:' + calls)
        if (calls === 1) {
          entered.resolve()
          await gate.promise
        }
        return successDomain(BEVEL_ADD, args)
      },
      { coordination: { waitMs: 500 } },
    )
    const ctx = context(MAIN, scopeFor(ID1))
    const first = invoker.invoke(BEVEL_ADD, validArgs(BEVEL_ADD, ref(ID1)), ctx)
    await entered.promise
    const second = invoker.invoke(BEVEL_ADD, validArgs(BEVEL_ADD, ref(ID1)), ctx)
    gate.resolve()
    const [r1, r2] = await Promise.all([first, second])
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    expect(events).toEqual(['call:1', 'call:2'])

    const state = { allowed: true }
    const gate2 = deferred()
    const entered2 = deferred()
    let handlerCalls = 0
    const invoker2 = setup(
      BEVEL_ADD,
      async (args) => {
        handlerCalls += 1
        if (handlerCalls === 1) {
          entered2.resolve()
          await gate2.promise
        }
        return successDomain(BEVEL_ADD, args)
      },
      {
        coordination: {
          waitMs: 500,
          authorize: () => (state.allowed ? true : { ok: false, code: 'session_not_ready' }),
        },
      },
    )
    const held = invoker2.invoke(BEVEL_ADD, validArgs(BEVEL_ADD, ref(ID1)), ctx)
    await entered2.promise
    const waiting = invoker2.invoke(BEVEL_ADD, validArgs(BEVEL_ADD, ref(ID1)), ctx)
    state.allowed = false
    gate2.resolve()
    expect((await held).ok).toBe(true)
    const denied = await waiting
    expect(denied.ok).toBe(false)
    expect(denied.failure?.code).toBe('session_not_ready')
    expect(handlerCalls).toBe(1)
  })

  it('requires plan scope coverage for shared affected references and rejects tampered plans', async () => {
    const calls: string[] = []
    const handler = (args: JsonObject) => {
      calls.push('called')
      return successDomain(BEVEL_ADD, args)
    }
    const sharedPlan = {
      version: 1 as const,
      validated: true,
      verb: BEVEL_ADD,
      reads: [ID1, ID3],
      writes: [ID1],
      consumes: [],
      deletes: [],
      affected: [ID1, ID3],
      scope: { kind: 'resources' as const, resources: [ID1, ID3] },
      exclusive_scope: false,
    }
    const narrow = setup(BEVEL_ADD, handler, { coordination: { plan: () => sharedPlan } })
    const denied = await narrow.invoke(
      BEVEL_ADD,
      validArgs(BEVEL_ADD, ref(ID1)),
      context(MAIN, scopeFor(ID1)),
    )
    expect(denied.ok).toBe(false)
    expect(denied.failure?.code).toBe('scope_forbidden')
    expect(calls).toEqual([])

    const wide = setup(BEVEL_ADD, handler, { coordination: { plan: () => sharedPlan } })
    const allowed = await wide.invoke(
      BEVEL_ADD,
      validArgs(BEVEL_ADD, ref(ID1)),
      context(MAIN, scopeFor(ID1, ID3)),
    )
    expect(allowed.ok).toBe(true)
    expect(calls).toEqual(['called'])

    const tampered = setup(BEVEL_ADD, handler, {
      coordination: { plan: () => ({ ...sharedPlan, validated: false }) },
    })
    const bad = await tampered.invoke(
      BEVEL_ADD,
      validArgs(BEVEL_ADD, ref(ID1)),
      context(MAIN, scopeFor(ID1, ID3)),
    )
    expect(bad.ok).toBe(false)
    expect(bad.failure?.code).toBe('invalid_params')
    expect(calls).toEqual(['called'])
  })

  it('checks fresh session facts at the call boundary and rejects model-supplied authority', async () => {
    const gate = deferred()
    const entered = deferred()
    let calls = 0
    const invoker = setup(
      BEVEL_ADD,
      async (args) => {
        calls += 1
        if (calls === 1) {
          entered.resolve()
          await gate.promise
        }
        return successDomain(BEVEL_ADD, args)
      },
      { coordination: { waitMs: 500 } },
    )
    const session = { id: 'session-1', active: true, authorized: true }
    const ctx = context(MAIN, scopeFor(ID1), { session })
    const first = invoker.invoke(BEVEL_ADD, validArgs(BEVEL_ADD, ref(ID1)), ctx)
    await entered.promise
    const second = invoker.invoke(BEVEL_ADD, validArgs(BEVEL_ADD, ref(ID1)), ctx)
    session.active = false
    gate.resolve()
    expect((await first).ok).toBe(true)
    const denied = await second
    expect(denied.ok).toBe(false)
    expect(denied.failure?.code).toBe('session_not_ready')
    expect(calls).toBe(1)

    const forged = await invoker.invoke(
      BEVEL_ADD,
      { ...validArgs(BEVEL_ADD, ref(ID1)), scope: { kind: 'exclusive' }, authorized: true },
      ctx,
    )
    expect(forged.ok).toBe(false)
    expect(forged.failure?.code).toBe('invalid_params')
    expect(calls).toBe(1)
    expect(createResourceCoordinator()).toBeDefined()
  })
})
