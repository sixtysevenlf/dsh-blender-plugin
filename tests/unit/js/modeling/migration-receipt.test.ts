import { validateJsonSchemaValue, type JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, vi } from 'vitest'
import { MODELING_ACTION_SCHEMAS } from '../../../../shared/protocol/tool-surface.generated.js'
import { createOperatorInvoker } from '../../../../src/modeling/operators/invoker.js'
import {
  createOperatorRegistry,
  validateArguments,
} from '../../../../src/modeling/operators/registry.js'
import type {
  OperatorArtifact,
  OperatorContext,
  OperatorDomainResult,
  OperatorObservation,
  OperatorPersistence,
  OperatorReceipt,
  OperatorResourceRef,
} from '../../../../src/modeling/operators/types.js'

type JsonObject = Record<string, unknown>
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const ID3 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ID4 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const ID5 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const ID6 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
const ID7 = 'ffffffff-ffff-4fff-8fff-ffffffffffff'
const SHA = 'b'.repeat(64)
const SHA2 = 'c'.repeat(64)
const MAIN = { id: 'agent-main', role: 'main' as const }
const SUB = { id: 'agent-sub', role: 'sub' as const }
const SESSION = { id: 'session-1', active: true, authorized: true }
const EXCLUSIVE = { id: 'scope-1', kind: 'exclusive' as const }
const scopeFor = (...resources: string[]) => ({
  id: 'scope-2',
  kind: 'resources' as const,
  resources,
})
const ref = (id = ID1, kind = 'object', revision = 3, generation = 0): OperatorResourceRef => ({
  id,
  kind,
  revision,
  generation,
})
const advanced = (entry: OperatorResourceRef): OperatorResourceRef => ({
  ...entry,
  revision: entry.revision + 1,
})
const ctx = (caller: OperatorContext['caller'] = MAIN, extra: Partial<OperatorContext> = {}) =>
  ({
    caller,
    session: SESSION,
    scope: EXCLUSIVE,
    checkpoint: { id: 'cp-1', verified: true, identity: 'identity-fp', digest: 'digest-fp' },
    ...extra,
  }) as OperatorContext
const observation = (
  target: OperatorResourceRef,
  extra: Partial<OperatorObservation> = {},
): OperatorObservation => ({
  target,
  view: 'evaluated',
  revisions: { [target.id]: target.revision },
  digest: SHA,
  coverage: 'complete',
  data: {
    space: 'world',
    counts: {
      vertices: 8,
      edges: 12,
      faces: 6,
      triangles: 12,
      boundary_edges: 0,
      loose_edges: 0,
      objects: 1,
      instances: 0,
    },
    bounds: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] },
    empty: false,
  },
  ...extra,
})
const artifact = (target: OperatorResourceRef, digest = SHA): OperatorArtifact => ({
  id: 'obs-' + target.id,
  kind: 'observation',
  reference: digest,
})
function writeDomain(
  op: string,
  targets: OperatorResourceRef[],
  affected: OperatorResourceRef[],
  persistence: OperatorPersistence | null,
  extra: Partial<OperatorDomainResult> = {},
): OperatorDomainResult {
  const base = affected[0]
  const obs = observation(base)
  return {
    ok: true,
    committed: true,
    complete: true,
    persistence,
    targets,
    affected,
    observations: [obs],
    artifacts: [artifact(base)],
    failure: null,
    ...extra,
  }
}
function setup(op: string, domain: unknown) {
  const registry = createOperatorRegistry()
  const handler = vi.fn(async () => domain as OperatorDomainResult)
  registry.register(op, handler)
  return { invoker: createOperatorInvoker(registry), handler }
}
function expectSuccess(
  receipt: OperatorReceipt,
  op: string,
  persistence: OperatorPersistence | null,
  domain: OperatorDomainResult,
): void {
  expect(receipt).toMatchObject({ version: 1, ok: true, op, persistence, failure: null })
  expect(receipt.targets).toStrictEqual(domain.targets ?? [])
  expect(receipt.affected).toStrictEqual(domain.affected ?? [])
  expect(receipt.observations).toStrictEqual(domain.observations ?? [])
  expect(receipt.artifacts).toStrictEqual(domain.artifacts ?? [])
  expect(receipt.domain).toStrictEqual(domain)
  expect(receipt.summary).toStrictEqual({
    ok: true,
    op,
    persistence,
    targets: (domain.targets ?? []).length,
    affected: (domain.affected ?? []).length,
    observations: (domain.observations ?? []).length,
    artifacts: (domain.artifacts ?? []).length,
    failure: null,
  })
}
function expectRejected(
  receipt: OperatorReceipt,
  op: string,
  code: string,
  domain: unknown = null,
): void {
  expect(receipt).toMatchObject({
    version: 1,
    ok: false,
    op,
    persistence: null,
    failure: { code, scene_changed: false, recovery: 'rejected_before_write' },
  })
  expect([
    receipt.targets,
    receipt.affected,
    receipt.observations,
    receipt.artifacts,
  ]).toStrictEqual([[], [], [], []])
  expect(receipt.domain).toStrictEqual(domain)
}
function expectForged(receipt: OperatorReceipt, op: string, domain: unknown): void {
  expect(receipt).toMatchObject({
    version: 1,
    ok: false,
    op,
    persistence: null,
    failure: {
      code: 'modeling_recovery_required',
      scene_changed: true,
      recovery: 'needs_recovery',
    },
  })
  expect([
    receipt.targets,
    receipt.affected,
    receipt.observations,
    receipt.artifacts,
  ]).toStrictEqual([[], [], [], []])
  expect(receipt.domain).toStrictEqual(domain)
}
async function rejectBefore(
  op: string,
  args: unknown,
  context: OperatorContext,
  code = 'invalid_params',
) {
  const { invoker, handler } = setup(op, null)
  const receipt = await invoker.invoke(op, args, context)
  expectRejected(receipt, op, code)
  expect(handler).not.toHaveBeenCalled()
}
async function forged(
  op: string,
  args: unknown,
  domain: OperatorDomainResult,
  context: OperatorContext = ctx(MAIN),
): Promise<void> {
  const { invoker, handler } = setup(op, domain)
  const receipt = await invoker.invoke(op, args, context)
  expectForged(receipt, op, domain)
  expect(handler).toHaveBeenCalledTimes(1)
}

const TARGET = ref(ID1, 'object', 3, 0)
const MODIFIER = ref(ID2, 'modifier', 2, 0)
const CUTTER = ref(ID3, 'object', 1, 0)
const NEW_OBJECT = ref(ID4, 'object', 1, 0)
const NEW_MESH = ref(ID5, 'mesh', 1, 0)
const NEW_MODIFIER = ref(ID6, 'modifier', 1, 0)

const EFFECT_LIST = 'modeling_effect_list'
const EFFECT_ADD = 'modeling_effect_add'
const EFFECT_SET = 'modeling_effect_set'
const EFFECT_MOVE = 'modeling_effect_move'
const EFFECT_ENABLE = 'modeling_effect_enable'
const EFFECT_REMOVE = 'modeling_effect_remove'
const EFFECT_BAKE = 'modeling_effect_bake'
const BOOLEAN_CUT = 'modeling_boolean_cut'
const HOLE_CUT = 'modeling_hole_cut'
const SLOTS_CUT = 'modeling_slots_cut'
const BEVEL_BAKE = 'modeling_bevel_bake'
const SHADE_AUTO = 'modeling_shade_auto'
const SHADE_FLAT = 'modeling_shade_flat'
const NORMALS_RECALC = 'modeling_normals_recalc'
const MIRROR = 'modeling_mirror_create'
const ARRAY = 'modeling_array_create'
const JOIN = 'modeling_join_world_space'
const MESH_REPAIR = 'modeling_mesh_repair'
const MESH_DECIMATE = 'modeling_mesh_decimate'
const SCULPT_REMESH = 'modeling_sculpt_remesh'
const SCULPT_MULTIRES = 'modeling_sculpt_multires'
const SCULPT_DISPLACE = 'modeling_sculpt_displace'

const EFFECT_ADD_BEVEL = {
  target: TARGET,
  effect: 'bevel',
  parameters: { width_mm: 2.5, segments: 3, angle_deg: 30 },
  persistence: 'keep_live',
}
const EFFECT_ADD_BOOLEAN = {
  target: TARGET,
  effect: 'boolean',
  parameters: { operation: 'difference', cutter: CUTTER },
  persistence: 'bake',
}
const EFFECT_SET_ARGS = { target: TARGET, modifier: MODIFIER, parameters: { width_mm: 1.5 } }
const EFFECT_MOVE_ARGS = { target: TARGET, modifier: MODIFIER, index: 0 }
const EFFECT_ENABLE_ARGS = { target: TARGET, modifier: MODIFIER, enabled: true }
const EFFECT_REMOVE_ARGS = { target: TARGET, modifier: MODIFIER }
const EFFECT_BAKE_ARGS = { target: TARGET, modifier: MODIFIER, persistence: 'bake' }

function effectAddDomain(args: JsonObject): OperatorDomainResult {
  const boolean = args.effect === 'boolean'
  const targets = boolean ? [TARGET, CUTTER] : [TARGET]
  return writeDomain(
    EFFECT_ADD,
    targets,
    [advanced(TARGET)],
    args.persistence as OperatorPersistence,
  )
}
function effectModifierDomain(op: string, _args: JsonObject): OperatorDomainResult {
  const affected =
    op === EFFECT_REMOVE || op === EFFECT_BAKE
      ? [advanced(TARGET), MODIFIER]
      : [advanced(TARGET), advanced(MODIFIER)]
  const persistence = op === EFFECT_BAKE ? ('bake' as const) : null
  return writeDomain(op, [TARGET, MODIFIER], affected, persistence, {
    ...(op === EFFECT_MOVE ? { order: [0] } : {}),
  })
}

describe('migrated modifier effect receipts', () => {
  it('accepts effect list as a session read and rejects missing session', async () => {
    const domain: OperatorDomainResult = {
      ok: true,
      committed: false,
      complete: true,
      persistence: null,
      targets: [TARGET],
      affected: [],
      observations: [],
      artifacts: [],
      failure: null,
      stack: [],
      count: 0,
    }
    const { invoker, handler } = setup(EFFECT_LIST, domain)
    const receipt = await invoker.invoke(EFFECT_LIST, { target: TARGET }, ctx(SUB))
    expectSuccess(receipt, EFFECT_LIST, null, domain)
    expect(handler).toHaveBeenCalledTimes(1)
    const missing = await invoker.invoke(
      EFFECT_LIST,
      { target: TARGET },
      {
        caller: MAIN,
        scope: EXCLUSIVE,
      },
    )
    expectRejected(missing, EFFECT_LIST, 'session_required')
  })

  it('accepts add bevel and boolean with cutter as a real dependency', async () => {
    for (const [args, context] of [
      [EFFECT_ADD_BEVEL, ctx(MAIN)],
      [EFFECT_ADD_BEVEL, ctx(SUB, { scope: scopeFor(ID1) })],
      [EFFECT_ADD_BOOLEAN, ctx(MAIN)],
      [EFFECT_ADD_BOOLEAN, ctx(SUB, { scope: scopeFor(ID1, ID3) })],
    ] as Array<[JsonObject, OperatorContext]>) {
      const domain = effectAddDomain(args)
      const { invoker, handler } = setup(EFFECT_ADD, domain)
      const receipt = await invoker.invoke(EFFECT_ADD, clone(args), context)
      expectSuccess(receipt, EFFECT_ADD, args.persistence as OperatorPersistence, domain)
      expect(handler).toHaveBeenCalledTimes(1)
    }
  })

  it('requires resource scope to cover the nested boolean cutter dependency', async () => {
    await rejectBefore(
      EFFECT_ADD,
      EFFECT_ADD_BOOLEAN,
      ctx(MAIN, { scope: scopeFor(ID1) }),
      'scope_forbidden',
    )
    await rejectBefore(
      EFFECT_ADD,
      EFFECT_ADD_BOOLEAN,
      ctx(MAIN, { scope: scopeFor(ID3) }),
      'scope_forbidden',
    )
    await rejectBefore(
      EFFECT_ADD,
      EFFECT_ADD_BOOLEAN,
      ctx(MAIN, { scope: null }),
      'scope_forbidden',
    )
    await rejectBefore(
      EFFECT_ADD,
      EFFECT_ADD_BEVEL,
      ctx(MAIN, { scope: scopeFor(ID2) }),
      'scope_forbidden',
    )
  })

  it.each([
    [EFFECT_SET, EFFECT_SET_ARGS, 'effect set'],
    [EFFECT_MOVE, EFFECT_MOVE_ARGS, 'effect move'],
    [EFFECT_ENABLE, EFFECT_ENABLE_ARGS, 'effect enable'],
    [EFFECT_REMOVE, EFFECT_REMOVE_ARGS, 'effect remove'],
    [EFFECT_BAKE, EFFECT_BAKE_ARGS, 'effect bake'],
  ] as Array<[string, JsonObject, string]>)(
    'accepts %s with target and modifier receipts',
    async (op, args) => {
      const domain = effectModifierDomain(op, args)
      for (const context of [ctx(MAIN), ctx(SUB, { scope: scopeFor(ID1, ID2) })]) {
        const { invoker, handler } = setup(op, domain)
        const receipt = await invoker.invoke(op, clone(args), context)
        const persistence = op === EFFECT_BAKE ? 'bake' : null
        expectSuccess(receipt, op, persistence, domain)
        expect(handler).toHaveBeenCalledTimes(1)
      }
      await rejectBefore(op, args, ctx(MAIN, { scope: scopeFor(ID1) }), 'scope_forbidden')
    },
  )

  const invalidEffectArgs: Array<[string, string, unknown]> = [
    ['add consume_cutter extra', EFFECT_ADD, { ...EFFECT_ADD_BOOLEAN, consume_cutter: false }],
    [
      'add empty parameters',
      EFFECT_ADD,
      { target: TARGET, effect: 'bevel', parameters: {}, persistence: 'keep_live' },
    ],
    [
      'add unknown parameter',
      EFFECT_ADD,
      {
        target: TARGET,
        effect: 'mirror',
        parameters: { axes: ['x'], bogus: 1 },
        persistence: 'keep_live',
      },
    ],
    [
      'add segments 65',
      EFFECT_ADD,
      {
        target: TARGET,
        effect: 'bevel',
        parameters: { width_mm: 1, segments: 65, angle_deg: 30 },
        persistence: 'keep_live',
      },
    ],
    [
      'add angle 181',
      EFFECT_ADD,
      {
        target: TARGET,
        effect: 'bevel',
        parameters: { width_mm: 1, segments: 2, angle_deg: 181 },
        persistence: 'keep_live',
      },
    ],
    [
      'add width zero',
      EFFECT_ADD,
      {
        target: TARGET,
        effect: 'bevel',
        parameters: { width_mm: 0, segments: 2, angle_deg: 30 },
        persistence: 'keep_live',
      },
    ],
    [
      'add array count 101',
      EFFECT_ADD,
      { target: TARGET, effect: 'array', parameters: { count: 101 }, persistence: 'keep_live' },
    ],
    [
      'add boolean cutter mesh',
      EFFECT_ADD,
      {
        target: TARGET,
        effect: 'boolean',
        parameters: { operation: 'union', cutter: ref(ID3, 'mesh', 1, 0) },
        persistence: 'bake',
      },
    ],
    [
      'add boolean cutter equals target',
      EFFECT_ADD,
      {
        target: TARGET,
        effect: 'boolean',
        parameters: { operation: 'union', cutter: TARGET },
        persistence: 'bake',
      },
    ],
    ['add persistence live', EFFECT_ADD, { ...EFFECT_ADD_BEVEL, persistence: 'live' }],
    ['add target mesh', EFFECT_ADD, { ...EFFECT_ADD_BEVEL, target: ref(ID1, 'mesh', 3, 0) }],
    ['set empty parameters', EFFECT_SET, { target: TARGET, modifier: MODIFIER, parameters: {} }],
    [
      'set unknown parameter',
      EFFECT_SET,
      { target: TARGET, modifier: MODIFIER, parameters: { bogus: 1 } },
    ],
    ['set levels 7', EFFECT_SET, { target: TARGET, modifier: MODIFIER, parameters: { levels: 7 } }],
    [
      'set offset high',
      EFFECT_SET,
      { target: TARGET, modifier: MODIFIER, parameters: { offset: 1.1 } },
    ],
    [
      'set cutter mesh',
      EFFECT_SET,
      { target: TARGET, modifier: MODIFIER, parameters: { cutter: ref(ID3, 'mesh', 1, 0) } },
    ],
    [
      'set modifier wrong kind',
      EFFECT_SET,
      { target: TARGET, modifier: ref(ID2, 'object', 2, 0), parameters: { width_mm: 1 } },
    ],
    ['move negative index', EFFECT_MOVE, { ...EFFECT_MOVE_ARGS, index: -1 }],
    ['enable string', EFFECT_ENABLE, { ...EFFECT_ENABLE_ARGS, enabled: 'true' }],
    ['remove extra field', EFFECT_REMOVE, { ...EFFECT_REMOVE_ARGS, extra: true }],
    ['bake keep_live', EFFECT_BAKE, { ...EFFECT_BAKE_ARGS, persistence: 'keep_live' }],
    ['list target mesh', EFFECT_LIST, { target: ref(ID1, 'mesh', 3, 0) }],
  ]
  it.each(invalidEffectArgs)(
    'rejects effect arguments %s before dispatch',
    async (name, op, args) => {
      await rejectBefore(op, args, ctx(MAIN))
    },
  )

  const forgedAdd: Array<[string, (domain: OperatorDomainResult) => void]> = [
    ['targets empty', (d) => (d.targets = [])],
    ['targets extra', (d) => (d.targets = [TARGET, CUTTER])],
    ['affected old target', (d) => (d.affected = [TARGET])],
    ['affected cutter', (d) => (d.affected = [advanced(TARGET), CUTTER])],
    ['affected modifier', (d) => (d.affected = [advanced(TARGET), advanced(MODIFIER)])],
    ['observation old target', (d) => (d.observations![0].target = TARGET)],
    ['observation base view', (d) => (d.observations![0].view = 'base')],
    ['observation partial coverage', (d) => (d.observations![0].coverage = 'partial')],
    ['observation old revision', (d) => (d.observations![0].revisions = { [ID1]: 3 })],
    ['artifact wrong digest', (d) => (d.artifacts![0].reference = SHA2)],
    ['persistence mismatch', (d) => (d.persistence = 'bake')],
    ['complete false', (d) => (d.complete = false)],
  ]
  it.each(forgedAdd)('rejects forged effect add receipt: %s', async (name, mutate) => {
    const domain = clone(effectAddDomain(EFFECT_ADD_BEVEL))
    mutate(domain)
    await forged(EFFECT_ADD, EFFECT_ADD_BEVEL, domain)
  })

  it('rejects boolean add receipts that omit or consume the cutter', async () => {
    for (const mutate of [
      (d: OperatorDomainResult) => (d.targets = [TARGET]),
      (d: OperatorDomainResult) => (d.targets = [CUTTER]),
      (d: OperatorDomainResult) => (d.affected = [advanced(TARGET), CUTTER]),
    ]) {
      const domain = clone(effectAddDomain(EFFECT_ADD_BOOLEAN))
      mutate(domain)
      await forged(EFFECT_ADD, EFFECT_ADD_BOOLEAN, domain)
    }
  })

  it.each([
    [
      'modifier not advanced',
      EFFECT_SET,
      EFFECT_SET_ARGS,
      (d: OperatorDomainResult) => (d.affected = [advanced(TARGET), MODIFIER]),
    ],
    [
      'affected order swapped',
      EFFECT_SET,
      EFFECT_SET_ARGS,
      (d: OperatorDomainResult) => (d.affected = [advanced(MODIFIER), advanced(TARGET)]),
    ],
    [
      'targets missing modifier',
      EFFECT_SET,
      EFFECT_SET_ARGS,
      (d: OperatorDomainResult) => (d.targets = [TARGET]),
    ],
    [
      'persistence claimed',
      EFFECT_SET,
      EFFECT_SET_ARGS,
      (d: OperatorDomainResult) => (d.persistence = 'bake'),
    ],
    [
      'observation old target',
      EFFECT_SET,
      EFFECT_SET_ARGS,
      (d: OperatorDomainResult) => (d.observations![0].target = TARGET),
    ],
    [
      'remove modifier advanced',
      EFFECT_REMOVE,
      EFFECT_REMOVE_ARGS,
      (d: OperatorDomainResult) => (d.affected = [advanced(TARGET), advanced(MODIFIER)]),
    ],
    [
      'bake modifier advanced',
      EFFECT_BAKE,
      EFFECT_BAKE_ARGS,
      (d: OperatorDomainResult) => (d.affected = [advanced(TARGET), advanced(MODIFIER)]),
    ],
    [
      'bake persistence wrong',
      EFFECT_BAKE,
      EFFECT_BAKE_ARGS,
      (d: OperatorDomainResult) => (d.persistence = 'keep_live'),
    ],
  ] as Array<[string, string, JsonObject, (domain: OperatorDomainResult) => void]>)(
    'rejects forged effect modifier receipt: %s',
    async (_name, op, args, mutate) => {
      const domain = clone(effectModifierDomain(op, args))
      mutate(domain)
      await forged(op, args, domain)
    },
  )
})

const BOOLEAN_CUT_ARGS = {
  target: TARGET,
  cutter: CUTTER,
  operation: 'difference',
  solver: 'exact',
  persistence: 'bake',
}
const HOLE_CUT_ARGS = {
  target: TARGET,
  holes_mm: [{ center: [0, 0, 0], axis: 'Z', r: 100, length: 2000 }],
  persistence: 'bake',
}
const SLOTS_CUT_ARGS = {
  target: TARGET,
  slots_mm: [
    [
      [-100, 100],
      [-100, 100],
      [-100, 100],
    ],
  ],
  persistence: 'bake',
}
const BEVEL_BAKE_ARGS = {
  target: TARGET,
  width_mm: 2.5,
  segments: 2,
  angle_deg: 40,
  persistence: 'bake',
}
const SHADE_AUTO_ARGS = { target: TARGET, angle_deg: 35, persistence: 'bake' }
const SHADE_FLAT_ARGS = { target: TARGET, persistence: 'bake' }
const NORMALS_ARGS = { target: TARGET, persistence: 'bake' }
const IMMEDIATE_CASES: Array<[string, JsonObject, OperatorResourceRef[]]> = [
  [BOOLEAN_CUT, BOOLEAN_CUT_ARGS, [TARGET, CUTTER]],
  [HOLE_CUT, HOLE_CUT_ARGS, [TARGET]],
  [SLOTS_CUT, SLOTS_CUT_ARGS, [TARGET]],
  [BEVEL_BAKE, BEVEL_BAKE_ARGS, [TARGET]],
  [SHADE_AUTO, SHADE_AUTO_ARGS, [TARGET]],
  [SHADE_FLAT, SHADE_FLAT_ARGS, [TARGET]],
  [NORMALS_RECALC, NORMALS_ARGS, [TARGET]],
]

describe('migrated immediate edit receipts', () => {
  it.each(IMMEDIATE_CASES)(
    'accepts %s with target revision advance and exclusive scope',
    async (op, args, targets) => {
      const domain = writeDomain(op, targets, [advanced(TARGET)], 'bake')
      for (const caller of [MAIN, SUB]) {
        const { invoker, handler } = setup(op, domain)
        const receipt = await invoker.invoke(op, clone(args), ctx(caller))
        expectSuccess(receipt, op, 'bake', domain)
        expect(handler).toHaveBeenCalledTimes(1)
      }
      await rejectBefore(op, args, ctx(MAIN, { scope: scopeFor(ID1, ID3) }), 'scope_forbidden')
      await rejectBefore(op, args, ctx(MAIN, { session: null }), 'session_required')
    },
  )
  it('keeps boolean cutter as a dependency without consuming it', async () => {
    const domain = writeDomain(BOOLEAN_CUT, [TARGET, CUTTER], [advanced(TARGET)], 'bake')
    const { invoker, handler } = setup(BOOLEAN_CUT, domain)
    const receipt = await invoker.invoke(BOOLEAN_CUT, clone(BOOLEAN_CUT_ARGS), ctx(MAIN))
    expectSuccess(receipt, BOOLEAN_CUT, 'bake', domain)
    expect(receipt.affected).toStrictEqual([advanced(TARGET)])
    expect(handler).toHaveBeenCalledTimes(1)
    const consumed = clone(
      writeDomain(BOOLEAN_CUT, [TARGET, CUTTER], [advanced(TARGET), CUTTER], 'bake'),
    )
    await forged(BOOLEAN_CUT, BOOLEAN_CUT_ARGS, consumed)
  })
  const invalidImmediate: Array<[string, string, unknown]> = [
    ['boolean consume_cutter extra', BOOLEAN_CUT, { ...BOOLEAN_CUT_ARGS, consume_cutter: true }],
    ['boolean same target', BOOLEAN_CUT, { ...BOOLEAN_CUT_ARGS, cutter: TARGET }],
    ['boolean cutter mesh', BOOLEAN_CUT, { ...BOOLEAN_CUT_ARGS, cutter: ref(ID3, 'mesh', 1, 0) }],
    ['boolean operation xor', BOOLEAN_CUT, { ...BOOLEAN_CUT_ARGS, operation: 'xor' }],
    ['boolean solver bad', BOOLEAN_CUT, { ...BOOLEAN_CUT_ARGS, solver: 'slow' }],
    ['boolean keep_live', BOOLEAN_CUT, { ...BOOLEAN_CUT_ARGS, persistence: 'keep_live' }],
    ['holes empty', HOLE_CUT, { ...HOLE_CUT_ARGS, holes_mm: [] }],
    [
      'hole short center',
      HOLE_CUT,
      { ...HOLE_CUT_ARGS, holes_mm: [{ center: [0, 0], axis: 'Z', r: 1, length: 1 }] },
    ],
    [
      'hole lower axis',
      HOLE_CUT,
      { ...HOLE_CUT_ARGS, holes_mm: [{ center: [0, 0, 0], axis: 'z', r: 1, length: 1 }] },
    ],
    [
      'hole zero radius',
      HOLE_CUT,
      { ...HOLE_CUT_ARGS, holes_mm: [{ center: [0, 0, 0], axis: 'Z', r: 0, length: 1 }] },
    ],
    [
      'hole zero length',
      HOLE_CUT,
      { ...HOLE_CUT_ARGS, holes_mm: [{ center: [0, 0, 0], axis: 'Z', r: 1, length: 0 }] },
    ],
    [
      'hole extra field',
      HOLE_CUT,
      { ...HOLE_CUT_ARGS, holes_mm: [{ center: [0, 0, 0], axis: 'Z', r: 1, length: 1, extra: 1 }] },
    ],
    ['slots empty', SLOTS_CUT, { ...SLOTS_CUT_ARGS, slots_mm: [] }],
    [
      'slot short ranges',
      SLOTS_CUT,
      {
        ...SLOTS_CUT_ARGS,
        slots_mm: [
          [
            [-1, 1],
            [-1, 1],
          ],
        ],
      },
    ],
    [
      'slot zero range',
      SLOTS_CUT,
      {
        ...SLOTS_CUT_ARGS,
        slots_mm: [
          [
            [-1, 1],
            [0, 0],
            [-1, 1],
          ],
        ],
      },
    ],
    ['bevel zero width', BEVEL_BAKE, { ...BEVEL_BAKE_ARGS, width_mm: 0 }],
    ['bevel segments zero', BEVEL_BAKE, { ...BEVEL_BAKE_ARGS, segments: 0 }],
    ['bevel segments 65', BEVEL_BAKE, { ...BEVEL_BAKE_ARGS, segments: 65 }],
    ['bevel angle 181', BEVEL_BAKE, { ...BEVEL_BAKE_ARGS, angle_deg: 181 }],
    ['shade angle high', SHADE_AUTO, { ...SHADE_AUTO_ARGS, angle_deg: 181 }],
    ['shade flat keep_live', SHADE_FLAT, { ...SHADE_FLAT_ARGS, persistence: 'keep_live' }],
    ['normals extra', NORMALS_RECALC, { ...NORMALS_ARGS, extra: true }],
  ]
  it.each(invalidImmediate)(
    'rejects immediate arguments %s before dispatch',
    async (name, op, args) => {
      await rejectBefore(op, args, ctx(MAIN))
    },
  )
  it.each(IMMEDIATE_CASES)('rejects forged %s receipts', async (op, args, targets) => {
    const base = writeDomain(op, targets, [advanced(TARGET)], 'bake')
    for (const mutate of [
      (d: OperatorDomainResult) => (d.affected = [TARGET]),
      (d: OperatorDomainResult) => (d.targets = []),
      (d: OperatorDomainResult) => (d.observations![0].target = TARGET),
      (d: OperatorDomainResult) => (d.artifacts![0].reference = SHA2),
      (d: OperatorDomainResult) => (d.persistence = 'keep_live'),
    ]) {
      const domain = clone(base)
      mutate(domain)
      await forged(op, clone(args), domain)
    }
  })
})

const MIRROR_ARGS = { target: TARGET, axis: 'X', name: 'Mirror', persistence: 'bake' }
const ARRAY_ARGS = {
  target: TARGET,
  count: 3,
  offset_mm: [3000, 0, 0],
  name: 'Array',
  persistence: 'bake',
}
const JOIN_ARGS = {
  targets: [TARGET, CUTTER],
  name: 'Joined',
  consume_sources: true,
  persistence: 'bake',
}
const JOIN_THREE_ARGS = {
  targets: [TARGET, CUTTER, ref(ID7, 'object', 2, 0)],
  consume_sources: true,
  persistence: 'bake',
}
function mirrorDomain(): OperatorDomainResult {
  const obs = observation(NEW_OBJECT, { revisions: { [ID4]: 1, [ID5]: 1 } })
  return {
    ok: true,
    committed: true,
    complete: true,
    persistence: 'bake',
    targets: [TARGET],
    affected: [NEW_OBJECT],
    observations: [obs],
    artifacts: [artifact(NEW_OBJECT, SHA)],
    failure: null,
    mirror: { source: TARGET, object: NEW_OBJECT, mesh: NEW_MESH, axis: 'X', name: 'Mirror' },
  }
}
function arrayDomain(): OperatorDomainResult {
  const secondObject = ref(ID7, 'object', 1, 0)
  const secondMesh = ref(ID6, 'mesh', 1, 0)
  const first = observation(NEW_OBJECT, { revisions: { [ID4]: 1, [ID5]: 1 } })
  const second = observation(secondObject, { revisions: { [ID7]: 1, [ID6]: 1 } })
  return {
    ok: true,
    committed: true,
    complete: true,
    persistence: 'bake',
    targets: [TARGET],
    affected: [NEW_OBJECT, secondObject],
    observations: [first, second],
    artifacts: [artifact(NEW_OBJECT, SHA), artifact(secondObject, SHA)],
    failure: null,
    array: {
      count: 3,
      offset: [3, 0, 0],
      source: TARGET,
      created: [
        { name: 'Array_01', object: NEW_OBJECT, mesh: NEW_MESH },
        { name: 'Array_02', object: secondObject, mesh: secondMesh },
      ],
    },
  }
}
function joinDomain(args: JsonObject, targets: OperatorResourceRef[]): OperatorDomainResult {
  const base = advanced(targets[0])
  const consumed = targets.slice(1)
  const obs = observation(base, {
    revisions: { [base.id]: base.revision, [ID5]: 1 },
  })
  return {
    ok: true,
    committed: true,
    complete: true,
    persistence: 'bake',
    targets: [...targets],
    affected: [base, ...consumed],
    observations: [obs],
    artifacts: [artifact(base, SHA)],
    failure: null,
    joined: {
      base,
      mesh: NEW_MESH,
      consumed,
      world_space: true,
    },
  }
}

describe('migrated copy and join receipts', () => {
  it('accepts mirror and array as independent copies without advancing the source', async () => {
    const mirror = mirrorDomain()
    const mirrorRun = setup(MIRROR, mirror)
    const mirrorReceipt = await mirrorRun.invoker.invoke(MIRROR, clone(MIRROR_ARGS), ctx(MAIN))
    expectSuccess(mirrorReceipt, MIRROR, 'bake', mirror)
    expect(mirrorReceipt.targets).toStrictEqual([TARGET])
    expect(mirrorReceipt.affected).toStrictEqual([NEW_OBJECT])
    const array = arrayDomain()
    const arrayRun = setup(ARRAY, array)
    const arrayReceipt = await arrayRun.invoker.invoke(ARRAY, clone(ARRAY_ARGS), ctx(SUB))
    expectSuccess(arrayReceipt, ARRAY, 'bake', array)
    expect(arrayReceipt.targets).toStrictEqual([TARGET])
    expect(arrayReceipt.affected).toStrictEqual(array.affected)
  })
  it('accepts real array count=1 no-op receipt without advancing the source', async () => {
    const domain: OperatorDomainResult = {
      ok: true,
      committed: true,
      complete: true,
      persistence: 'bake',
      targets: [TARGET],
      affected: [],
      observations: [],
      artifacts: [],
      failure: null,
      array: { count: 1, offset: [3, 0, 0], source: TARGET, created: [] },
    }
    const { invoker, handler } = setup(ARRAY, domain)
    const receipt = await invoker.invoke(ARRAY, { ...ARRAY_ARGS, count: 1 }, ctx(MAIN))
    expectSuccess(receipt, ARRAY, 'bake', domain)
    expect(receipt.targets).toStrictEqual([TARGET])
    expect(receipt.affected).toStrictEqual([])
    expect(handler).toHaveBeenCalledTimes(1)
  })
  it('rejects copy receipts that advance or include the source or miss per-item observations', async () => {
    const mirrorBase = mirrorDomain()
    for (const mutate of [
      (d: OperatorDomainResult) => (d.affected = [TARGET]),
      (d: OperatorDomainResult) => (d.affected = [advanced(TARGET)]),
      (d: OperatorDomainResult) => (d.affected = [NEW_OBJECT, TARGET]),
      (d: OperatorDomainResult) => (d.affected = [{ ...NEW_OBJECT, revision: 2 }]),
      (d: OperatorDomainResult) => (d.targets = []),
      (d: OperatorDomainResult) => (d.targets = [{ ...TARGET, revision: 4 }]),
      (d: OperatorDomainResult) => (d.observations = []),
      (d: OperatorDomainResult) => (d.observations![0].revisions = { [ID4]: 1 }),
      (d: OperatorDomainResult) => (d.observations![0].view = 'base'),
      (d: OperatorDomainResult) => (d.artifacts = []),
      (d: OperatorDomainResult) => (d.persistence = 'keep_live'),
      (d: OperatorDomainResult) => ((d.mirror as JsonObject).object = TARGET),
      (d: OperatorDomainResult) => ((d.mirror as JsonObject).axis = 'x'),
      (d: OperatorDomainResult) => ((d.mirror as JsonObject).name = ''),
      (d: OperatorDomainResult) => delete (d as JsonObject).mirror,
    ]) {
      const domain = clone(mirrorBase)
      mutate(domain)
      await forged(MIRROR, MIRROR_ARGS, domain)
    }
    const arrayBase = arrayDomain()
    for (const mutate of [
      (d: OperatorDomainResult) => (d.affected = [TARGET]),
      (d: OperatorDomainResult) => (d.affected = [NEW_OBJECT]),
      (d: OperatorDomainResult) => (d.observations = [d.observations![0]]),
      (d: OperatorDomainResult) => (d.artifacts = [d.artifacts![0]]),
      (d: OperatorDomainResult) => ((d.array as JsonObject).count = 2),
      (d: OperatorDomainResult) => ((d.array as JsonObject).source = advanced(TARGET)),
      (d: OperatorDomainResult) => (d.observations![1].target = NEW_OBJECT),
      (d: OperatorDomainResult) => (d.affected = [NEW_OBJECT, { ...d.affected![1], revision: 2 }]),
      (d: OperatorDomainResult) =>
        ((d.array as JsonObject).created = [{ object: NEW_OBJECT, mesh: NEW_MESH }]),
      (d: OperatorDomainResult) => ((d.array as JsonObject).offset = [3, 0]),
      (d: OperatorDomainResult) => delete (d as JsonObject).array,
    ]) {
      const domain = clone(arrayBase)
      mutate(domain)
      await forged(ARRAY, ARRAY_ARGS, domain)
    }
  })
  it('accepts join with ordered targets, advanced primary and consumed sources', async () => {
    for (const [args, targets] of [
      [JOIN_ARGS, JOIN_ARGS.targets],
      [JOIN_THREE_ARGS, JOIN_THREE_ARGS.targets],
    ] as Array<[JsonObject, OperatorResourceRef[]]>) {
      const domain = joinDomain(args, targets)
      for (const caller of [MAIN, SUB]) {
        const { invoker, handler } = setup(JOIN, domain)
        const receipt = await invoker.invoke(JOIN, clone(args), ctx(caller))
        expectSuccess(receipt, JOIN, 'bake', domain)
        expect(receipt.targets).toStrictEqual(targets)
        expect(receipt.affected[0]).toStrictEqual(advanced(targets[0]))
        expect(handler).toHaveBeenCalledTimes(1)
      }
    }
  })
  it('rejects forged join ordering, consumption and observation receipts', async () => {
    const base = joinDomain(JOIN_THREE_ARGS, JOIN_THREE_ARGS.targets)
    for (const mutate of [
      (d: OperatorDomainResult) => (d.targets = [d.targets![1], d.targets![0], d.targets![2]]),
      (d: OperatorDomainResult) => (d.targets = d.targets!.slice(0, 2)),
      (d: OperatorDomainResult) => (d.affected = [advanced(TARGET), CUTTER]),
      (d: OperatorDomainResult) => (d.affected = [TARGET, CUTTER, d.affected![2]]),
      (d: OperatorDomainResult) => (d.affected = [advanced(TARGET), d.affected![2], CUTTER]),
      (d: OperatorDomainResult) =>
        (d.affected = [
          { ...advanced(TARGET), revision: TARGET.revision + 2 },
          CUTTER,
          d.affected![2],
        ]),
      (d: OperatorDomainResult) =>
        (d.affected = [advanced(TARGET), advanced(CUTTER), d.affected![2]]),
      (d: OperatorDomainResult) => (d.observations = []),
      (d: OperatorDomainResult) => (d.observations![0].target = TARGET),
      (d: OperatorDomainResult) => (d.observations![0].revisions = { [ID1]: 3 }),
      (d: OperatorDomainResult) => (d.artifacts = []),
      (d: OperatorDomainResult) => (d.persistence = 'keep_live'),
      (d: OperatorDomainResult) => ((d.joined as JsonObject).base = TARGET),
      (d: OperatorDomainResult) => ((d.joined as JsonObject).world_space = false),
      (d: OperatorDomainResult) => delete (d as JsonObject).joined,
    ]) {
      const domain = clone(base)
      mutate(domain)
      await forged(JOIN, JOIN_THREE_ARGS, domain)
    }
  })
  const invalidCopyJoin: Array<[string, string, unknown]> = [
    ['mirror lower axis', MIRROR, { ...MIRROR_ARGS, axis: 'x' }],
    ['mirror empty name', MIRROR, { ...MIRROR_ARGS, name: '' }],
    ['mirror owner extra', MIRROR, { ...MIRROR_ARGS, owner: 'main' }],
    ['mirror keep_live', MIRROR, { ...MIRROR_ARGS, persistence: 'keep_live' }],
    ['array count zero', ARRAY, { ...ARRAY_ARGS, count: 0 }],
    ['array count 257', ARRAY, { ...ARRAY_ARGS, count: 257 }],
    ['array count fraction', ARRAY, { ...ARRAY_ARGS, count: 1.5 }],
    ['array short offset', ARRAY, { ...ARRAY_ARGS, offset_mm: [1, 0] }],
    ['join consume false', JOIN, { ...JOIN_ARGS, consume_sources: false }],
    ['join missing consume', JOIN, { targets: JOIN_ARGS.targets, persistence: 'bake' }],
    ['join one target', JOIN, { ...JOIN_ARGS, targets: [TARGET] }],
    ['join duplicate target', JOIN, { ...JOIN_ARGS, targets: [TARGET, TARGET] }],
    [
      'join same id revision',
      JOIN,
      { ...JOIN_ARGS, targets: [TARGET, { ...TARGET, revision: 4 }] },
    ],
    ['join mesh target', JOIN, { ...JOIN_ARGS, targets: [TARGET, ref(ID3, 'mesh', 1, 0)] }],
    ['join empty name', JOIN, { ...JOIN_ARGS, name: '' }],
    ['join owner extra', JOIN, { ...JOIN_ARGS, owner: 'main' }],
    ['join keep_live', JOIN, { ...JOIN_ARGS, persistence: 'keep_live' }],
  ]
  it.each(invalidCopyJoin)(
    'rejects copy/join arguments %s before dispatch',
    async (name, op, args) => {
      await rejectBefore(op, args, ctx(MAIN))
    },
  )
  it('requires exclusive scope for copy and join writes', async () => {
    await rejectBefore(MIRROR, MIRROR_ARGS, ctx(MAIN, { scope: scopeFor(ID1) }), 'scope_forbidden')
    await rejectBefore(ARRAY, ARRAY_ARGS, ctx(MAIN, { scope: scopeFor(ID1) }), 'scope_forbidden')
    await rejectBefore(JOIN, JOIN_ARGS, ctx(MAIN, { scope: scopeFor(ID1, ID3) }), 'scope_forbidden')
    await rejectBefore(JOIN, JOIN_ARGS, ctx(MAIN, { session: null }), 'session_required')
  })
})

const REPAIR_ARGS = {
  target: TARGET,
  actions: ['merge_doubles', 'recalc_normals'],
  merge_threshold: 0.0001,
  eps_area: 1e-9,
  max_hole_edges: 64,
  persistence: 'bake',
}
const DECIMATE_RATIO_ARGS = { target: TARGET, ratio: 0.5, mode: 'COLLAPSE', persistence: 'bake' }
const DECIMATE_TRIS_ARGS = { target: TARGET, target_tris: 100, persistence: 'bake' }
const REMESH_ARGS = {
  target: TARGET,
  mode: 'voxel',
  voxel_size: 0.5,
  max_cells: 10000,
  persistence: 'bake',
}
const MULTIRES_ARGS = { target: TARGET, levels: 2, persistence: 'keep_live' }
const DISPLACE_ARGS = {
  target: TARGET,
  strokes: [{ brush: 'draw', points: [[0, 0, 0]], radius: 0.1, strength: 0.5 }],
  use_mask: true,
  persistence: 'bake',
}
function meshDomain(op: string, persistence: OperatorPersistence): OperatorDomainResult {
  const mesh = ref(ID5, 'mesh', 2, 0)
  const previous = ref(ID5, 'mesh', 1, 0)
  const obs = observation(TARGET, { revisions: { [ID1]: TARGET.revision, [ID5]: mesh.revision } })
  return {
    ok: true,
    committed: true,
    complete: true,
    persistence,
    targets: [TARGET],
    affected: [mesh, TARGET],
    observations: [obs],
    artifacts: [artifact(TARGET)],
    failure: null,
    mesh: { ref: mesh, previous, revision: mesh.revision, baked: true },
    plan: {
      verb: op,
      writes: [ID5],
      reads: [ID1, ID5],
      affected: [ID1, ID5],
      consumes: [],
      deletes: [],
      scope: { kind: 'exclusive' },
      intent: { verb: op, targets: [TARGET], persistence: 'bake' },
    },
  }
}
function sculptDomain(op: string, persistence: OperatorPersistence): OperatorDomainResult {
  const base = advanced(TARGET)
  const affected = op === SCULPT_MULTIRES ? [base, NEW_MODIFIER] : [base, NEW_MESH]
  const obs = observation(base)
  return {
    ok: true,
    committed: true,
    complete: true,
    persistence,
    targets: [TARGET],
    affected,
    observations: [obs],
    artifacts: [artifact(base)],
    failure: null,
  }
}

describe('measured decimation results', () => {
  it('does not accept a success claim when the supplied triangle counts did not decrease', async () => {
    for (const [before, after] of [
      [12, 12],
      [12, 15],
      [12, -1],
      [12, 0],
      [12, 11.5],
    ]) {
      const domain = meshDomain(MESH_DECIMATE, 'bake')
      domain.mesh = {
        ...(domain.mesh as JsonObject),
        before: { counts: { triangles: before } },
        after: { counts: { triangles: after } },
      }
      await forged(MESH_DECIMATE, DECIMATE_RATIO_ARGS, domain)
    }
  })
})

describe('migrated mesh and sculpt receipts', () => {
  it.each([
    [MESH_REPAIR, REPAIR_ARGS, 'bake'],
    [MESH_DECIMATE, DECIMATE_RATIO_ARGS, 'bake'],
    [MESH_DECIMATE, DECIMATE_TRIS_ARGS, 'bake'],
    [SCULPT_REMESH, REMESH_ARGS, 'bake'],
    [SCULPT_MULTIRES, MULTIRES_ARGS, 'keep_live'],
    [SCULPT_DISPLACE, DISPLACE_ARGS, 'bake'],
  ] as Array<[string, JsonObject, OperatorPersistence]>)(
    'accepts %s with matching persistence and observation',
    async (op, args, persistence) => {
      const domain = op.startsWith('modeling_mesh_')
        ? meshDomain(op, persistence)
        : sculptDomain(op, persistence)
      for (const caller of [MAIN, SUB]) {
        const { invoker, handler } = setup(op, domain)
        const receipt = await invoker.invoke(op, clone(args), ctx(caller))
        expectSuccess(receipt, op, persistence, domain)
        expect(handler).toHaveBeenCalledTimes(1)
      }
      await rejectBefore(op, args, ctx(MAIN, { scope: null }), 'scope_forbidden')
    },
  )
  const invalidMeshSculpt: Array<[string, string, unknown]> = [
    ['repair actions empty', MESH_REPAIR, { ...REPAIR_ARGS, actions: [] }],
    [
      'repair actions duplicate',
      MESH_REPAIR,
      { ...REPAIR_ARGS, actions: ['recalc_normals', 'recalc_normals'] },
    ],
    ['repair action unknown', MESH_REPAIR, { ...REPAIR_ARGS, actions: ['bogus'] }],
    ['repair merge threshold zero', MESH_REPAIR, { ...REPAIR_ARGS, merge_threshold: 0 }],
    ['repair merge threshold high', MESH_REPAIR, { ...REPAIR_ARGS, merge_threshold: 1.1 }],
    ['repair eps negative', MESH_REPAIR, { ...REPAIR_ARGS, eps_area: -0.1 }],
    ['repair eps high', MESH_REPAIR, { ...REPAIR_ARGS, eps_area: 1.1 }],
    ['repair max hole edges low', MESH_REPAIR, { ...REPAIR_ARGS, max_hole_edges: 2 }],
    ['repair max hole edges high', MESH_REPAIR, { ...REPAIR_ARGS, max_hole_edges: 100001 }],
    ['repair keep_live', MESH_REPAIR, { ...REPAIR_ARGS, persistence: 'keep_live' }],
    ['decimate both knobs', MESH_DECIMATE, { ...DECIMATE_RATIO_ARGS, target_tris: 100 }],
    ['decimate no knob', MESH_DECIMATE, { target: TARGET, persistence: 'bake' }],
    ['decimate ratio low', MESH_DECIMATE, { ...DECIMATE_RATIO_ARGS, ratio: 0 }],
    ['decimate ratio high', MESH_DECIMATE, { ...DECIMATE_RATIO_ARGS, ratio: 1.1 }],
    ['decimate tris zero', MESH_DECIMATE, { ...DECIMATE_TRIS_ARGS, target_tris: 0 }],
    ['decimate mode lower', MESH_DECIMATE, { ...DECIMATE_RATIO_ARGS, mode: 'collapse' }],
    ['remesh voxel with octree', SCULPT_REMESH, { ...REMESH_ARGS, octree_depth: 4 }],
    ['remesh voxel size high', SCULPT_REMESH, { ...REMESH_ARGS, voxel_size: 101 }],
    ['remesh voxel size zero', SCULPT_REMESH, { ...REMESH_ARGS, voxel_size: 0 }],
    ['remesh max cells low', SCULPT_REMESH, { ...REMESH_ARGS, max_cells: 999 }],
    [
      'remesh sharp with voxel size',
      SCULPT_REMESH,
      { target: TARGET, mode: 'sharp', voxel_size: 0.5, persistence: 'bake' },
    ],
    [
      'remesh octree low',
      SCULPT_REMESH,
      { target: TARGET, mode: 'sharp', octree_depth: 0, persistence: 'bake' },
    ],
    [
      'remesh octree high',
      SCULPT_REMESH,
      { target: TARGET, mode: 'sharp', octree_depth: 13, persistence: 'bake' },
    ],
    ['remesh keep_live', SCULPT_REMESH, { ...REMESH_ARGS, persistence: 'keep_live' }],
    ['multires levels zero', SCULPT_MULTIRES, { ...MULTIRES_ARGS, levels: 0 }],
    ['multires levels 7', SCULPT_MULTIRES, { ...MULTIRES_ARGS, levels: 7 }],
    ['multires bake', SCULPT_MULTIRES, { ...MULTIRES_ARGS, persistence: 'bake' }],
    ['displace strokes empty', SCULPT_DISPLACE, { ...DISPLACE_ARGS, strokes: [] }],
    [
      'displace radius zero',
      SCULPT_DISPLACE,
      { ...DISPLACE_ARGS, strokes: [{ points: [[0, 0, 0]], radius: 0 }] },
    ],
    [
      'displace strength high',
      SCULPT_DISPLACE,
      { ...DISPLACE_ARGS, strokes: [{ points: [[0, 0, 0]], radius: 0.1, strength: 11 }] },
    ],
    [
      'displace points empty',
      SCULPT_DISPLACE,
      { ...DISPLACE_ARGS, strokes: [{ points: [], radius: 0.1 }] },
    ],
    [
      'displace unknown stroke field',
      SCULPT_DISPLACE,
      { ...DISPLACE_ARGS, strokes: [{ points: [[0, 0, 0]], radius: 0.1, extra: 1 }] },
    ],
    [
      'displace duplicate symmetry',
      SCULPT_DISPLACE,
      { ...DISPLACE_ARGS, strokes: [{ points: [[0, 0, 0]], radius: 0.1, symmetry: ['x', 'x'] }] },
    ],
    [
      'displace bad brush',
      SCULPT_DISPLACE,
      { ...DISPLACE_ARGS, strokes: [{ brush: 'bogus', points: [[0, 0, 0]], radius: 0.1 }] },
    ],
    ['displace keep_live', SCULPT_DISPLACE, { ...DISPLACE_ARGS, persistence: 'keep_live' }],
  ]
  it.each(invalidMeshSculpt)(
    'rejects mesh/sculpt arguments %s before dispatch',
    async (name, op, args) => {
      await rejectBefore(op, args, ctx(MAIN))
    },
  )
  it('rejects forged mesh and sculpt persistence and observation receipts', async () => {
    const repairBase = meshDomain(MESH_REPAIR, 'bake')
    for (const mutate of [
      (d: OperatorDomainResult) => (d.affected = [advanced(TARGET)]),
      (d: OperatorDomainResult) => (d.affected = [NEW_MESH, advanced(TARGET)]),
      (d: OperatorDomainResult) => (d.persistence = 'keep_live'),
      (d: OperatorDomainResult) => (d.observations = []),
      (d: OperatorDomainResult) => (d.observations![0].target = NEW_MESH),
      (d: OperatorDomainResult) => (d.observations![0].revisions[ID5] = 1),
      (d: OperatorDomainResult) => (d.artifacts![0].reference = SHA2),
      (d: OperatorDomainResult) => (d.affected = [ref(ID5, 'mesh', 1, 0), TARGET]),
      (d: OperatorDomainResult) => delete (d as JsonObject).mesh,
      (d: OperatorDomainResult) => delete (d as JsonObject).plan,
      (d: OperatorDomainResult) => ((d.mesh as JsonObject).previous = ref(ID5, 'mesh', 2, 0)),
      (d: OperatorDomainResult) => ((d.mesh as JsonObject).ref = ref(ID5, 'mesh', 3, 0)),
      (d: OperatorDomainResult) => ((d.mesh as JsonObject).revision = 1),
      (d: OperatorDomainResult) => ((d.mesh as JsonObject).baked = false),
      (d: OperatorDomainResult) => ((d.plan as JsonObject).verb = MESH_DECIMATE),
      (d: OperatorDomainResult) => ((d.plan as JsonObject).writes = [ID1]),
      (d: OperatorDomainResult) => ((d.plan as JsonObject).affected = [ID1]),
      (d: OperatorDomainResult) => ((d.plan as JsonObject).consumes = [ID5]),
      (d: OperatorDomainResult) => ((d.plan as JsonObject).deletes = [ID1]),
      (d: OperatorDomainResult) =>
        ((d.plan as JsonObject).scope = { kind: 'resources', resources: [ID1] }),
      (d: OperatorDomainResult) =>
        (((d.plan as JsonObject).intent as JsonObject).targets = [advanced(TARGET)]),
      (d: OperatorDomainResult) =>
        (((d.plan as JsonObject).intent as JsonObject).verb = MESH_DECIMATE),
      (d: OperatorDomainResult) =>
        (((d.plan as JsonObject).intent as JsonObject).persistence = 'keep_live'),
    ]) {
      const domain = clone(repairBase)
      mutate(domain)
      await forged(MESH_REPAIR, REPAIR_ARGS, domain)
    }
    const multiresBase = sculptDomain(SCULPT_MULTIRES, 'keep_live')
    for (const mutate of [
      (d: OperatorDomainResult) => (d.persistence = 'bake'),
      (d: OperatorDomainResult) => (d.affected = [advanced(TARGET)]),
      (d: OperatorDomainResult) => (d.observations![0].target = TARGET),
    ]) {
      const domain = clone(multiresBase)
      mutate(domain)
      await forged(SCULPT_MULTIRES, MULTIRES_ARGS, domain)
    }
  })
})

describe('pure compute shape draft records', () => {
  it('accepts shape_draft_check records beyond host bounded-data limits', async () => {
    const reference = 'b'.repeat(64)
    const domain: OperatorDomainResult = {
      ok: true,
      committed: false,
      complete: true,
      persistence: null,
      targets: [],
      affected: [],
      observations: [],
      artifacts: [
        { id: 'shape-draft-check-' + reference.slice(0, 12), kind: 'artifact', reference },
      ],
      failure: null,
    }
    const deep: JsonObject = {}
    let cursor = deep
    for (let depth = 0; depth < 20; depth += 1) {
      const child: JsonObject = {}
      cursor.child = child
      cursor = child
    }
    const record: JsonObject = {
      object: {
        name: 'seat',
        class: 'furniture',
        size_class: 'C',
        size_ref: 'arms',
        confidence: 'mid',
      },
      parts: [
        {
          part: 'seat',
          role: '主体',
          form_class: 'plate',
          evidence: 'x'.repeat(5000),
          to_confirm: ['shape'],
          confidence: 'mid',
        },
      ],
      extra: deep,
    }
    const { invoker, handler } = setup('modeling_shape_draft_check', domain)
    const receipt = await invoker.invoke('modeling_shape_draft_check', { record }, {
      caller: MAIN,
    } as OperatorContext)
    expectSuccess(receipt, 'modeling_shape_draft_check', null, domain)
    expect(handler).toHaveBeenCalledTimes(1)
  })
})

describe('nested generated schema constraints', () => {
  it('enforces nested optional records, bounded arrays, extra fields, dangerous keys and unsafe numbers', () => {
    const op = EFFECT_ADD
    const base: JsonObject = {
      target: TARGET,
      effect: 'mirror',
      parameters: { axes: ['x'] },
      persistence: 'keep_live',
    }
    expect(
      validateJsonSchemaValue(MODELING_ACTION_SCHEMAS[op] as unknown as JsonSchemaNode, base),
    ).toStrictEqual([])
    expect(validateArguments(op, base as never)).toBe(true)
    const dangerous = JSON.parse(
      '{"target":' +
        JSON.stringify(TARGET) +
        ',"effect":"mirror","parameters":{"axes":["x"],"__proto__":{}},"persistence":"keep_live"}',
    ) as JsonObject
    const invalid: Array<[string, JsonObject]> = [
      ['duplicate axes', { ...base, parameters: { axes: ['x', 'x'] } }],
      ['empty axes', { ...base, parameters: { axes: [] } }],
      ['too many axes', { ...base, parameters: { axes: ['x', 'y', 'z', 'x'] } }],
      ['unknown parameter', { ...base, parameters: { axes: ['x'], bogus: 1 } }],
      [
        'short offset',
        { ...base, effect: 'array', parameters: { count: 2, relative_offset: [1, 0] } },
      ],
      ['count too high', { ...base, effect: 'array', parameters: { count: 101 } }],
      [
        'angle high',
        { ...base, effect: 'bevel', parameters: { width_mm: 1, segments: 1, angle_deg: 181 } },
      ],
      [
        'unsafe width',
        { ...base, effect: 'bevel', parameters: { width_mm: 1e20, segments: 1, angle_deg: 30 } },
      ],
      ['dangerous key', dangerous],
      ['extra top field', { ...base, owner: 'main' }],
    ]
    for (const [name, args] of invalid) {
      expect(validateArguments(op, args as never), name).toBe(false)
    }
  })
})
