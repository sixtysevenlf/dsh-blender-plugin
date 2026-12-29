import { describe, expect, it, vi } from 'vitest'
import {
  defineTool,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ParameterSchemaSpec,
  type ValueSchemaSpec,
} from '@deepseek-ai/dsh-tools'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  TOOL_OUTPUT_SCHEMAS,
  TOOL_PARAM_SCHEMAS,
} from '../../../shared/protocol/tool-surface.generated.js'
import { PLUGIN_VERSION } from '../../../src/constants.js'
import {
  buildKernelModelingOpOutputSchema,
  buildKernelModelingOpParameters,
  createKernelModelingSurface,
  issueKernelRouteEvidence,
  legalModelingOps,
  revokeKernelRouteEvidence,
  type KernelRuntimeFacts,
  type KernelRouteEvidence,
} from '../../../src/contracts/modeling-op.js'
import { vModelingOpTool, vTool, type ModelingOpToolSpec } from '../../../src/contracts/tool.js'
import { createOperatorInvoker } from '../../../src/modeling/operators/invoker.js'
import { createOperatorRegistry } from '../../../src/modeling/operators/registry.js'
import { registryKernelFacts } from '../../../src/modeling/operators/adapters.js'
import type { OperatorContext, OperatorHandler } from '../../../src/modeling/operators/types.js'

type JsonRecord = Record<string, unknown>

interface ToolView {
  name: string
  description: string
  parameters: JsonSchemaNode
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown }
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

const P_OPS = [
  'modeling_observe',
  'modeling_modifier_list',
  'modeling_bevel_add',
  'modeling_bevel_set',
  'modeling_modifier_move',
  'modeling_modifier_enable',
  'modeling_modifier_remove',
  'modeling_modifier_bake',
  'modeling_boolean_add',
] as const
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = '22222222-3333-4444-8555-666666666666'
const ID3 = '33333333-4444-4555-8666-777777777777'
const ID4 = '44444444-5555-4666-8777-888888888888'
const RES = { id: ID1, kind: 'object', revision: 3, generation: 0 }
const MOD = { id: ID2, kind: 'modifier', revision: 2, generation: 0 }
const CUT = { id: ID3, kind: 'object', revision: 1, generation: 0 }
const TREE = { id: ID4, kind: 'node_tree', revision: 1, generation: 0 }
const GRAPH_P_OPS = [
  'modeling_gn_catalog',
  'modeling_gn_inspect',
  'modeling_gn_sample',
  'modeling_gn_create',
  'modeling_gn_add',
  'modeling_gn_property',
  'modeling_gn_default',
  'modeling_gn_connect',
  'modeling_gn_expose',
  'modeling_gn_attach',
  'modeling_gn_value',
] as const
const ALL_P_OPS = [...P_OPS, ...GRAPH_P_OPS] as const
const EVALUATE_OP = 'modeling_evaluate' as const
const BOX_CREATE_OP = 'modeling_box_create' as const
const FULL_P_OPS = [...ALL_P_OPS, EVALUATE_OP] as const
const FINAL_P_OPS = [...FULL_P_OPS, BOX_CREATE_OP] as const
const SCENE_P_OPS = [
  'modeling_effect_list',
  'modeling_effect_add',
  'modeling_effect_set',
  'modeling_effect_move',
  'modeling_effect_enable',
  'modeling_effect_remove',
  'modeling_effect_bake',
  'modeling_cylinder_create',
  'modeling_prism_create',
  'modeling_loft_create',
  'modeling_stack_create',
  'modeling_boolean_cut',
  'modeling_hole_cut',
  'modeling_slots_cut',
  'modeling_bevel_bake',
  'modeling_shade_auto',
  'modeling_shade_flat',
  'modeling_normals_recalc',
  'modeling_mirror_create',
  'modeling_array_create',
  'modeling_join_world_space',
  'modeling_mesh_repair',
  'modeling_mesh_decimate',
  'modeling_sculpt_remesh',
  'modeling_sculpt_multires',
  'modeling_sculpt_displace',
] as const
const COMPUTE_C_OPS = [
  'modeling_surface_spec_normalize',
  'modeling_surface_mesh_data',
  'modeling_shape_plan',
  'modeling_shape_draft',
  'modeling_shape_draft_check',
  'modeling_shape_help',
] as const
const EXPANDED_P_OPS = [...FINAL_P_OPS, ...SCENE_P_OPS] as const
const GRAPH_SAMPLES: Record<string, JsonRecord> = {
  modeling_gn_catalog: { query: 'Grid' },
  modeling_gn_inspect: { target: TREE, node: 'n1' },
  modeling_gn_sample: { target: RES, tree: TREE },
  modeling_gn_create: { target: RES, name: 'Geometry' },
  modeling_gn_add: { target: TREE, node_type: 'GeometryNodeMeshGrid', shared: false },
  modeling_gn_property: {
    target: TREE,
    node: 'n1',
    property: 'operation',
    choice: 'ADD',
    shared: true,
  },
  modeling_gn_default: { target: TREE, node: 'n1', socket: 'Value', value: -0.5, shared: false },
  modeling_gn_connect: {
    target: TREE,
    source: 'n1:output:Mesh',
    destination: 'n2:input:Geometry',
    shared: true,
  },
  modeling_gn_expose: {
    target: TREE,
    name: 'Height',
    socket_type: 'NodeSocketFloat',
    direction: 'INPUT',
    default_value: 0,
    minimum: -1,
    maximum: 2,
    shared: false,
  },
  modeling_gn_attach: { target: RES, tree: TREE },
  modeling_gn_value: { target: RES, tree: TREE, identifier: 'c1', value: -0.25 },
}
const APPENDED_SAMPLES: Record<string, JsonRecord> = {
  modeling_effect_list: { target: RES },
  modeling_effect_add: {
    target: RES,
    effect: 'bevel',
    parameters: { width_mm: 1.5, segments: 2, angle_deg: 30 },
    persistence: 'keep_live',
  },
  modeling_effect_set: { target: RES, modifier: MOD, parameters: { width_mm: 1.5 } },
  modeling_effect_move: { target: RES, modifier: MOD, index: 0 },
  modeling_effect_enable: { target: RES, modifier: MOD, enabled: true },
  modeling_effect_remove: { target: RES, modifier: MOD },
  modeling_effect_bake: { target: RES, modifier: MOD, persistence: 'bake' },
  modeling_cylinder_create: {
    p0_mm: [0, 0, 0],
    p1_mm: [0, 0, 1],
    radius_mm: 1,
    persistence: 'bake',
  },
  modeling_prism_create: {
    profile_mm: [
      [0, 0],
      [1, 0],
      [1, 1],
    ],
    axis: 'X',
    a0_mm: 0,
    a1_mm: 1,
    persistence: 'bake',
  },
  modeling_loft_create: {
    rings_mm: [
      [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
      ],
      [
        [0, 0, 1],
        [1, 0, 1],
        [1, 1, 1],
      ],
    ],
    persistence: 'bake',
  },
  modeling_stack_create: {
    sections_mm: [
      {
        at: 0,
        points: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
      },
      {
        at: 1,
        points: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
      },
    ],
    persistence: 'bake',
  },
  modeling_boolean_cut: { target: RES, cutter: CUT, persistence: 'bake' },
  modeling_hole_cut: {
    target: RES,
    holes_mm: [{ center: [0, 0, 0], axis: 'X', r: 1, length: 2 }],
    persistence: 'bake',
  },
  modeling_slots_cut: {
    target: RES,
    slots_mm: [
      [
        [0, 0],
        [1, 0],
        [1, 1],
      ],
    ],
    persistence: 'bake',
  },
  modeling_bevel_bake: { target: RES, width_mm: 1.5, persistence: 'bake' },
  modeling_shade_auto: { target: RES, persistence: 'bake' },
  modeling_shade_flat: { target: RES, persistence: 'bake' },
  modeling_normals_recalc: { target: RES, persistence: 'bake' },
  modeling_mirror_create: { target: RES, persistence: 'bake' },
  modeling_array_create: { target: RES, count: 2, offset_mm: [1, 0, 0], persistence: 'bake' },
  modeling_join_world_space: { targets: [RES, CUT], consume_sources: true, persistence: 'bake' },
  modeling_mesh_repair: { target: RES, persistence: 'bake' },
  modeling_mesh_decimate: { target: RES, ratio: 0.5, persistence: 'bake' },
  modeling_sculpt_remesh: { target: RES, persistence: 'bake' },
  modeling_sculpt_multires: { target: RES, levels: 1, persistence: 'keep_live' },
  modeling_sculpt_displace: {
    target: RES,
    strokes: [{ points: [[0, 0, 0]], radius: 1 }],
    persistence: 'bake',
  },
  modeling_surface_spec_normalize: { spec: {} },
  modeling_surface_mesh_data: { spec: {} },
  modeling_shape_plan: {},
  modeling_shape_draft: {},
  modeling_shape_draft_check: { record: {} },
  modeling_shape_help: {},
}
const BASE_ENUM = (TOOL_PARAM_SCHEMAS.blender_op as unknown as { op: { enum: readonly string[] } })
  .op.enum
const descriptors = new Map<string, (typeof MODELING_ACTION_DESCRIPTORS)[number]>(
  MODELING_ACTION_DESCRIPTORS.map((entry) => [entry.op, entry]),
)
const H_OPS = MODELING_ACTION_ENUM.filter((op) => {
  const entry = descriptors.get(op)
  return entry?.owner === 'H' && entry.tier === 'host-local'
})

function asRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as JsonRecord
}

function violations(schema: unknown, value: unknown): string[] {
  return validateJsonSchemaValue(schema as JsonSchemaNode, value)
}

function makeSpec(): ModelingOpToolSpec {
  return {
    description: 'kernel binding test tool',
    execute: vi.fn(async () => ({ text: 'ok' })),
    render: vi.fn(() => []),
    isConcurrencySafe: () => false,
    timeoutMs: 4242,
  }
}

function defineTestTool(
  parameters: ParameterSchemaSpec,
  schema: ValueSchemaSpec,
  execute: (args: unknown, exec?: unknown) => Promise<unknown> | unknown = async () => ({
    text: 'ok',
  }),
): ToolView {
  const tool = defineTool({
    name: 'blender_op',
    description: 'kernel binding test tool',
    parameters,
    output: { schema, render: () => [] },
    execute: async (args: unknown, exec?: unknown) => execute(args, exec),
  } as never)
  return tool as unknown as ToolView
}

function issueEvidence(op: string, overrides: JsonRecord = {}): KernelRouteEvidence {
  const descriptor = descriptors.get(op)
  if (!descriptor) throw new Error('missing descriptor ' + op)
  const result = issueKernelRouteEvidence({
    op,
    route: 'fixture.kernel.route',
    version: 1,
    owner: descriptor.owner,
    tier: descriptor.tier,
    effect: descriptor.effect,
    roles: [...descriptor.roles],
    receiptVersion: 1,
    ...overrides,
  })
  if (!result.ok) throw new Error('evidence rejected: ' + op + ' ' + result.code)
  return result.evidence
}

function registerAll(registry: ReturnType<typeof createOperatorRegistry>): void {
  for (const op of P_OPS)
    registry.register(
      op,
      vi.fn(async () => ({ ok: true, committed: true })),
    )
}

function registerEach(
  registry: ReturnType<typeof createOperatorRegistry>,
  ops: readonly string[],
): void {
  for (const op of ops)
    registry.register(
      op,
      vi.fn(async () => ({ ok: true, committed: true })),
    )
}

function sampleFor(op: string): JsonRecord {
  if (Object.hasOwn(GRAPH_SAMPLES, op)) return { ...GRAPH_SAMPLES[op] }
  if (Object.hasOwn(APPENDED_SAMPLES, op)) return { ...APPENDED_SAMPLES[op] }
  if (op === EVALUATE_OP) return { target: RES, task_id: 'task-1', acceptance_version: 1 }
  if (op === BOX_CREATE_OP)
    return {
      length_mm: 2300,
      width_mm: 1050,
      height_mm: 360,
      x_mm: 0,
      y_mm: 0,
      z_mm: 0,
      name: 'Body',
      persistence: 'bake',
    }
  switch (op) {
    case 'modeling_observe':
      return { targets: [RES], view: 'base' }
    case 'modeling_modifier_list':
      return { target: RES }
    case 'modeling_bevel_add':
      return {
        target: RES,
        width_mm: 1.5,
        segments: 2,
        angle_deg: 30,
        persistence: 'keep_live',
      }
    case 'modeling_bevel_set':
      return { target: RES, modifier: MOD, width_mm: 1.5 }
    case 'modeling_modifier_move':
      return { target: RES, modifier: MOD, index: 0 }
    case 'modeling_modifier_enable':
      return { target: RES, modifier: MOD, enabled: true }
    case 'modeling_modifier_remove':
      return { target: RES, modifier: MOD }
    case 'modeling_modifier_bake':
      return { target: RES, modifier: MOD, persistence: 'bake' }
    case 'modeling_boolean_add':
      return { target: RES, cutter: CUT, operation: 'difference', persistence: 'keep_live' }
    default:
      throw new Error('no sample for ' + op)
  }
}

function receiptSample(op: string, ok: boolean): JsonRecord {
  const failure = {
    code: 'unsupported',
    scene_changed: false,
    recovery: 'rejected_before_write',
  }
  return {
    version: 1,
    ok,
    op,
    targets: [],
    affected: [],
    persistence: null,
    observations: [],
    artifacts: [],
    failure: ok ? null : failure,
    domain: null,
    summary: {
      ok,
      op,
      persistence: null,
      targets: 0,
      affected: 0,
      observations: 0,
      artifacts: 0,
      failure: ok ? null : failure,
    },
  }
}

function trustedContext(overrides: Partial<OperatorContext> = {}): OperatorContext {
  return {
    caller: { id: 'agent-main', role: 'main' },
    session: { id: 'sess-1', active: true, authorized: true },
    scope: { id: 'scope-1', kind: 'exclusive' },
    checkpoint: null,
    ...overrides,
  }
}

describe('kernel P action SDK binding contract', () => {
  it('keeps legacy H-only SDK strong assertions and refuses plain ops as route proof', () => {
    const spec = makeSpec()
    const baseline = vTool('blender_op', spec) as unknown as ToolView
    const legacyEmpty = vModelingOpTool([], spec) as unknown as ToolView
    expect(legacyEmpty.parameters).toEqual(baseline.parameters)
    expect(legacyEmpty.output.schema).toEqual(baseline.output.schema)
    const legacyTool = vModelingOpTool(H_OPS, spec) as unknown as ToolView
    expect(legalModelingOps([...P_OPS])).toEqual([])
    expect(legalModelingOps([...MODELING_ACTION_ENUM])).toEqual(H_OPS)

    const snapshot = JSON.stringify({
      params: TOOL_PARAM_SCHEMAS.blender_op,
      output: TOOL_OUTPUT_SCHEMAS.blender_op,
    })
    for (const ops of [[], [...P_OPS]]) {
      const tool = vModelingOpTool(ops, spec) as unknown as ToolView
      const props = asRecord(asRecord(tool.parameters).properties)
      expect(props.modeling, JSON.stringify(ops)).toBeUndefined()
      expect(asRecord(props.op).enum).toEqual([...BASE_ENUM])
    }
    const allLegacy = vModelingOpTool(MODELING_ACTION_ENUM, spec) as unknown as ToolView
    const allProps = asRecord(asRecord(allLegacy.parameters).properties)
    expect(allProps.modeling).toBeDefined()
    expect(asRecord(allProps.op).enum).toEqual([...BASE_ENUM, ...H_OPS])

    const emptySurface = createKernelModelingSurface([], undefined)
    expect(emptySurface.legalOps()).toEqual([])
    expect(emptySurface.parameters()).toEqual(buildKernelModelingOpParameters([], emptySurface))
    const plainSurface = createKernelModelingSurface(
      [...P_OPS] as unknown as readonly unknown[],
      undefined,
    )
    expect(plainSurface.legalOps()).toEqual([])
    const plainParams = buildKernelModelingOpParameters([...P_OPS], plainSurface)
    const plainProps = asRecord(plainParams as unknown as JsonRecord)
    expect(plainProps.modeling).toBeUndefined()
    expect(asRecord(plainProps.op).enum).toEqual([...BASE_ENUM])

    const registry = createOperatorRegistry()
    registerAll(registry)
    const forged = P_OPS.map((op) => ({
      kind: 'kernel-route',
      version: 1,
      op,
      route: 'fixture.kernel.route',
      owner: 'P',
      tier: 'blender-session',
      effect: descriptors.get(op)?.effect,
      roles: ['main', 'sub'],
      receiptVersion: 1,
    }))
    const forgedSurface = createKernelModelingSurface(forged, registryKernelFacts(registry))
    expect(forgedSurface.legalOps()).toEqual([])

    const noEvidenceTool = defineTestTool(
      buildKernelModelingOpParameters(H_OPS, emptySurface),
      buildKernelModelingOpOutputSchema(H_OPS, emptySurface),
    )
    expect(noEvidenceTool.parameters).toEqual(legacyTool.parameters)
    expect(noEvidenceTool.output.schema).toEqual(legacyTool.output.schema)
    expect(
      JSON.stringify({
        params: TOOL_PARAM_SCHEMAS.blender_op,
        output: TOOL_OUTPUT_SCHEMAS.blender_op,
      }),
    ).toBe(snapshot)
    expect(PLUGIN_VERSION).toBe('3.1.0-alpha.2')
  })

  it('issues only v1 frozen P evidence matching policy and filters by runtime registration facts', () => {
    expect(P_OPS).toHaveLength(9)
    expect(GRAPH_P_OPS).toHaveLength(11)
    expect(ALL_P_OPS).toHaveLength(20)
    expect(FULL_P_OPS).toHaveLength(21)
    expect(FINAL_P_OPS).toHaveLength(22)
    const generatedP = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'P')
    expect(generatedP).toEqual([...EXPANDED_P_OPS])
    expect(generatedP.slice(0, 9)).toEqual([...P_OPS])
    expect(generatedP.slice(9, 20)).toEqual([...GRAPH_P_OPS])
    expect(generatedP.slice(20, 21)).toEqual([EVALUATE_OP])
    expect(generatedP.slice(21, 22)).toEqual([BOX_CREATE_OP])
    expect(generatedP.slice(22)).toEqual([...SCENE_P_OPS])
    const generatedC = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'C')
    expect(generatedC).toEqual([...COMPUTE_C_OPS])
    expect(descriptors.get(EVALUATE_OP)).toMatchObject({
      op: EVALUATE_OP,
      owner: 'P',
      tier: 'blender-session',
      effect: 'read',
      roles: ['main', 'sub'],
    })
    expect(descriptors.get(BOX_CREATE_OP)).toMatchObject({
      op: BOX_CREATE_OP,
      owner: 'P',
      tier: 'blender-session',
      effect: 'write',
      roles: ['main', 'sub'],
    })
    for (const op of P_OPS) expect(descriptors.get(op)?.tier).toBe('blender-session')
    for (const op of GRAPH_P_OPS) {
      const descriptor = descriptors.get(op)
      expect(descriptor?.owner, op).toBe('P')
      expect(descriptor?.tier, op).toBe('blender-session')
      expect(descriptor?.roles, op).toEqual(['main', 'sub'])
      expect(descriptor?.effect, op).toBe(
        ['modeling_gn_catalog', 'modeling_gn_inspect', 'modeling_gn_sample'].includes(op)
          ? 'read'
          : 'write',
      )
    }

    const observe = descriptors.get('modeling_observe')
    if (!observe) throw new Error('missing observe descriptor')
    const base = {
      op: 'modeling_observe',
      route: 'fixture.kernel.route',
      version: 1,
      owner: observe.owner,
      tier: observe.tier,
      effect: observe.effect,
      roles: [...observe.roles],
      receiptVersion: 1,
    }
    const cases: Array<[string, JsonRecord, string]> = [
      ['wrong version', { ...base, version: 2 }, 'unsupported_version'],
      ['wrong receipt version', { ...base, receiptVersion: 2 }, 'unsupported_version'],
      ['wrong owner', { ...base, owner: 'H' }, 'policy_mismatch'],
      ['wrong tier', { ...base, tier: 'host-local' }, 'policy_mismatch'],
      ['wrong effect', { ...base, effect: 'write' }, 'policy_mismatch'],
      ['wrong roles', { ...base, roles: ['main'] }, 'policy_mismatch'],
      ['swapped roles', { ...base, roles: ['sub', 'main'] }, 'policy_mismatch'],
      ['unknown op', { ...base, op: 'modeling_unknown' }, 'not_frozen_kernel'],
      ['host op', { ...base, op: 'modeling_task_read' }, 'not_frozen_kernel'],
      ['empty route', { ...base, route: '' }, 'invalid_route'],
      ['route with space', { ...base, route: 'fixture kernel' }, 'invalid_route'],
      ['route path', { ...base, route: 'C:\\secret\\route' }, 'invalid_route'],
      ['extra key', { ...base, extra: true }, 'invalid_input'],
    ]
    for (const [name, input, code] of cases) {
      expect(issueKernelRouteEvidence(input), name).toEqual({ ok: false, code })
    }
    expect(issueKernelRouteEvidence(null)).toEqual({ ok: false, code: 'invalid_input' })
    const graphBase = {
      ...base,
      op: 'modeling_gn_default',
      effect: descriptors.get('modeling_gn_default')?.effect,
    }
    const graphCases: Array<[string, JsonRecord, string]> = [
      ['graph wrong version', { ...graphBase, version: 2 }, 'unsupported_version'],
      ['graph wrong receipt version', { ...graphBase, receiptVersion: 2 }, 'unsupported_version'],
      ['graph wrong owner', { ...graphBase, owner: 'H' }, 'policy_mismatch'],
      ['graph wrong tier', { ...graphBase, tier: 'host-local' }, 'policy_mismatch'],
      ['graph wrong effect', { ...graphBase, effect: 'read' }, 'policy_mismatch'],
      ['graph wrong roles', { ...graphBase, roles: ['main'] }, 'policy_mismatch'],
      ['graph swapped roles', { ...graphBase, roles: ['sub', 'main'] }, 'policy_mismatch'],
      ['graph unknown op', { ...graphBase, op: 'modeling_gn_unknown' }, 'not_frozen_kernel'],
      ['graph empty route', { ...graphBase, route: '' }, 'invalid_route'],
      ['graph path route', { ...graphBase, route: 'C:\\secret\\route' }, 'invalid_route'],
      ['graph extra key', { ...graphBase, extra: true }, 'invalid_input'],
    ]
    for (const [name, input, code] of graphCases) {
      expect(issueKernelRouteEvidence(input), name).toEqual({ ok: false, code })
    }

    const evidence = P_OPS.map((op) => issueEvidence(op))
    expect(evidence.every((entry) => Object.isFrozen(entry))).toBe(true)
    for (const item of evidence) {
      const descriptor = descriptors.get(item.op)
      expect(item).toEqual({
        kind: 'kernel-route',
        op: item.op,
        route: 'fixture.kernel.route',
        version: 1,
        owner: 'P',
        tier: 'blender-session',
        effect: descriptor?.effect,
        roles: ['main', 'sub'],
        receiptVersion: 1,
      })
    }

    const registry = createOperatorRegistry()
    const facts = registryKernelFacts(registry)
    const surface = createKernelModelingSurface(evidence, facts)
    expect(surface.legalOps()).toEqual([])
    registerAll(registry)
    expect(surface.legalOps()).toEqual([...P_OPS])

    const subset = createOperatorRegistry()
    subset.register(
      'modeling_modifier_remove',
      vi.fn(async () => ({ ok: true })),
    )
    subset.register(
      'modeling_observe',
      vi.fn(async () => ({ ok: true })),
    )
    subset.register(
      'modeling_bevel_set',
      vi.fn(async () => ({ ok: true })),
    )
    const subsetSurface = createKernelModelingSurface(evidence, registryKernelFacts(subset))
    expect(subsetSurface.legalOps()).toEqual([
      'modeling_observe',
      'modeling_bevel_set',
      'modeling_modifier_remove',
    ])

    const badFacts: KernelRuntimeFacts = {
      registered: (op) => ({
        owner: 'P',
        tier: 'blender-session',
        effect: op === 'modeling_observe' ? 'write' : 'read',
        roles: ['main'],
        schemaVersion: 1,
      }),
    }
    expect(createKernelModelingSurface(evidence, badFacts).legalOps()).toEqual([])
    const wrongVersionFacts: KernelRuntimeFacts = {
      registered: () => ({
        owner: 'P',
        tier: 'blender-session',
        effect: 'read',
        roles: ['main', 'sub'],
        schemaVersion: 2,
      }),
    }
    expect(createKernelModelingSurface([evidence[0]], wrongVersionFacts).legalOps()).toEqual([])
    const allRegistry = createOperatorRegistry()
    registerEach(allRegistry, FINAL_P_OPS)
    const allFacts = registryKernelFacts(allRegistry)
    const graphEvidence = GRAPH_P_OPS.map((op) => issueEvidence(op))
    const unionEvidence = [...evidence, ...graphEvidence]
    expect(createKernelModelingSurface(evidence, allFacts).legalOps()).toEqual([...P_OPS])
    const forgedGraph = graphEvidence.map((item) => ({ ...item }))
    expect(createKernelModelingSurface([...evidence, ...forgedGraph], allFacts).legalOps()).toEqual(
      [...P_OPS],
    )
    expect(createKernelModelingSurface(forgedGraph, allFacts).legalOps()).toEqual([])
    expect(createKernelModelingSurface(graphEvidence, allFacts).legalOps()).toEqual([
      ...GRAPH_P_OPS,
    ])
    const unionSurface = createKernelModelingSurface([...unionEvidence].reverse(), allFacts)
    expect(unionSurface.legalOps()).toEqual([...ALL_P_OPS])
    expect(unionSurface.legalOps()).not.toContain(EVALUATE_OP)
    expect(unionSurface.legalOps()).not.toContain(BOX_CREATE_OP)
    expect(createKernelModelingSurface(unionEvidence, badFacts).legalOps()).toEqual([])
    expect(createKernelModelingSurface(unionEvidence, wrongVersionFacts).legalOps()).toEqual([])
    const graphSubset = createOperatorRegistry()
    for (const op of ['modeling_gn_value', 'modeling_observe', 'modeling_gn_catalog'])
      graphSubset.register(
        op,
        vi.fn(async () => ({ ok: true })),
      )
    expect(
      createKernelModelingSurface(unionEvidence, registryKernelFacts(graphSubset)).legalOps(),
    ).toEqual(['modeling_observe', 'modeling_gn_catalog', 'modeling_gn_value'])
    expect(revokeKernelRouteEvidence(graphEvidence[0])).toBe(true)
    expect(unionSurface.legalOps()).toEqual(ALL_P_OPS.filter((op) => op !== 'modeling_gn_catalog'))
    expect(revokeKernelRouteEvidence(graphEvidence[0])).toBe(false)

    const shuffled = [...evidence].reverse()
    const reordered = createKernelModelingSurface(shuffled, facts)
    expect(reordered.legalOps()).toEqual([...P_OPS])
    expect(revokeKernelRouteEvidence(evidence[0])).toBe(true)
    expect(revokeKernelRouteEvidence(evidence[0])).toBe(false)
    expect(reordered.legalOps()).toEqual(P_OPS.filter((op) => op !== 'modeling_observe'))
  })

  it('validates controlled schemas through real defineTool and rechecks merged P branches via Invoker', async () => {
    const registry = createOperatorRegistry()
    registerAll(registry)
    const evidence = P_OPS.map((op) => issueEvidence(op))
    const facts = registryKernelFacts(registry)
    const surface = createKernelModelingSurface(evidence, facts)
    expect(surface.legalOps()).toEqual([...P_OPS])

    const params = buildKernelModelingOpParameters([], surface)
    const output = buildKernelModelingOpOutputSchema([], surface)
    const execute = vi.fn(async () => ({ text: 'ok' }))
    const tool = defineTestTool(params, output, execute)
    const props = asRecord(asRecord(tool.parameters).properties)
    const enumOps = asRecord(props.op).enum as string[]
    expect(enumOps).toEqual([...BASE_ENUM, ...P_OPS])
    expect(new Set(enumOps).size).toBe(enumOps.length)
    const modeling = asRecord(props.modeling)
    expect(modeling.required).toBeUndefined()
    expect(modeling.type).toBeUndefined()
    const branches = (modeling.oneOf as unknown[]).map(asRecord)
    expect(branches).toHaveLength(8)
    const descriptions = branches.map((branch) => String(branch.description))
    for (const op of P_OPS) {
      expect(
        descriptions.filter((text) => text.includes(op)),
        op,
      ).toHaveLength(1)
      expect(descriptions.some((text) => text.includes(descriptors.get(op)?.summary ?? ''))).toBe(
        true,
      )
    }
    for (const branch of branches) {
      expect(branch.type).toBe('object')
      expect(branch.additionalProperties).toBe(false)
      expect(Object.hasOwn(asRecord(branch.properties), 'op')).toBe(false)
    }
    const merged = branches.find((branch) =>
      String(branch.description).includes('modeling_bevel_set'),
    )
    expect(merged).toBeDefined()
    expect(String(merged?.description)).toContain('modeling_modifier_remove')
    expect(Object.keys(asRecord(merged?.properties)).sort()).toEqual(
      ['angle_deg', 'modifier', 'segments', 'target', 'width_mm'].sort(),
    )

    const schemas = MODELING_ACTION_SCHEMAS as unknown as Record<
      string,
      { properties: Record<string, unknown>; required: string[] }
    >
    for (const op of P_OPS) {
      const sample = sampleFor(op)
      expect(violations(tool.parameters, { op, modeling: sample }), op).toEqual([])
      expect(violations(tool.parameters, { action: 'plan', op, modeling: sample }), op).toEqual([])
      if (
        [
          'modeling_observe',
          'modeling_modifier_list',
          'modeling_bevel_add',
          'modeling_boolean_add',
        ].includes(op)
      ) {
        for (const key of schemas[op].required) {
          const missing = { ...sample }
          delete missing[key]
          expect(
            violations(tool.parameters, { op, modeling: missing }).length,
            op + ' missing ' + key,
          ).toBeGreaterThan(0)
        }
      }
      expect(
        violations(tool.parameters, { op, modeling: { ...sample, extra: true } }).length,
        op + ' extra',
      ).toBeGreaterThan(0)
      expect(
        violations(tool.parameters, { op, modeling: { ...sample, op } }).length,
        op + ' duplicate op',
      ).toBeGreaterThan(0)
    }
    const wrongTypes: Array<[string, JsonRecord]> = [
      ['modeling_observe', { targets: 'bad', view: 'base' }],
      ['modeling_bevel_add', { ...sampleFor('modeling_bevel_add'), width_mm: '1.5' }],
      ['modeling_modifier_move', { ...sampleFor('modeling_modifier_move'), index: 1.5 }],
      ['modeling_modifier_enable', { ...sampleFor('modeling_modifier_enable'), enabled: 'yes' }],
      [
        'modeling_modifier_bake',
        { ...sampleFor('modeling_modifier_bake'), persistence: 'keep_live' },
      ],
      ['modeling_boolean_add', { ...sampleFor('modeling_boolean_add'), operation: 'xor' }],
    ]
    for (const [op, modelingValue] of wrongTypes) {
      expect(
        violations(tool.parameters, { op, modeling: modelingValue }).length,
        op + ' wrong type',
      ).toBeGreaterThan(0)
    }
    expect(violations(tool.parameters, { op: 'not_an_op', modeling: {} }).length).toBeGreaterThan(0)
    expect(
      violations(tool.parameters, {
        op: 'modeling_observe',
        modeling: sampleFor('modeling_observe'),
      }),
    ).toEqual([])
    await tool.execute({ op: 'modeling_observe', modeling: sampleFor('modeling_observe') }, {})
    expect(execute).toHaveBeenCalledTimes(1)
    await expect(
      tool.execute(
        { op: 'modeling_observe', modeling: { ...sampleFor('modeling_observe'), extra: true } },
        {},
      ),
    ).rejects.toThrow()
    expect(execute).toHaveBeenCalledTimes(1)

    const planReceipt = {
      text: 'ok',
      envelope: {
        contract: 'receipt.v2',
        op: 'object.create',
        verdict: 'pass',
        summary: 'created',
        top_defects: [],
        next: [],
        images: [],
        provenance: { ms: 1 },
      },
    }
    expect(violations(tool.output.schema, planReceipt)).toEqual([])
    for (const op of P_OPS) {
      expect(violations(tool.output.schema, receiptSample(op, true)), op + ' ok').toEqual([])
      expect(violations(tool.output.schema, receiptSample(op, false)), op + ' fail').toEqual([])
    }
    expect(
      violations(tool.output.schema, { ...receiptSample('modeling_observe', true), version: 2 })
        .length,
    ).toBeGreaterThan(0)
    expect(
      violations(tool.output.schema, receiptSample('modeling_unknown', true)).length,
    ).toBeGreaterThan(0)

    const recheckRegistry = createOperatorRegistry()
    const recheckHandlers: Record<string, ReturnType<typeof vi.fn>> = {}
    for (const op of [
      'modeling_bevel_set',
      'modeling_modifier_remove',
      'modeling_modifier_move',
      'modeling_modifier_enable',
      'modeling_modifier_bake',
      'modeling_boolean_add',
    ]) {
      const handler = vi.fn(async (input: JsonRecord) => {
        const target = asRecord(input.target)
        const affected = [{ ...target, revision: Number(target.revision) + 1 }]
        if (op === 'modeling_boolean_add' && input.consume_cutter === true) {
          const cutter = asRecord(input.cutter)
          affected.push({ ...cutter, revision: Number(cutter.revision) + 1 })
        }
        return { ok: true, committed: true, targets: [target], affected }
      })
      recheckHandlers[op] = handler
      recheckRegistry.register(op, handler as unknown as OperatorHandler)
    }
    const invoker = createOperatorInvoker(recheckRegistry)
    const ctx = trustedContext()
    const validSet = await invoker.invoke(
      'modeling_bevel_set',
      { target: RES, modifier: MOD, width_mm: 1.5 },
      ctx,
    )
    expect(validSet.ok).toBe(true)
    expect(recheckHandlers.modeling_bevel_set).toHaveBeenCalledTimes(1)
    const perOpRejects: Array<[string, JsonRecord]> = [
      ['modeling_bevel_set', { target: RES, modifier: MOD }],
      ['modeling_modifier_remove', { target: RES, modifier: MOD, width_mm: 1.5 }],
      ['modeling_modifier_move', { target: RES, modifier: MOD }],
      ['modeling_modifier_enable', { target: RES, modifier: MOD }],
      ['modeling_modifier_bake', { target: RES, modifier: MOD }],
      ['modeling_boolean_add', { target: RES, cutter: CUT, persistence: 'keep_live' }],
    ]
    for (const [op, input] of perOpRejects) {
      const rejected = await invoker.invoke(op, input, ctx)
      expect(rejected.ok, op).toBe(false)
      expect(rejected.failure?.code, op).toBe('invalid_params')
      expect(recheckHandlers[op], op).toHaveBeenCalledTimes(op === 'modeling_bevel_set' ? 1 : 0)
    }
    const validRemove = await invoker.invoke(
      'modeling_modifier_remove',
      { target: RES, modifier: MOD },
      ctx,
    )
    expect(validRemove.ok).toBe(true)
    expect(recheckHandlers.modeling_modifier_remove).toHaveBeenCalledTimes(1)
  })

  it('validates the full twenty-two-op controlled surface and rejects invalid graph payloads through Invoker', async () => {
    const registry = createOperatorRegistry()
    registerEach(registry, FINAL_P_OPS)
    const evidence = FINAL_P_OPS.map((op) => issueEvidence(op))
    const surface = createKernelModelingSurface(evidence, registryKernelFacts(registry))
    expect(surface.legalOps()).toEqual([...FINAL_P_OPS])
    const tool = defineTestTool(
      buildKernelModelingOpParameters([], surface),
      buildKernelModelingOpOutputSchema([], surface),
    )
    const props = asRecord(asRecord(tool.parameters).properties)
    const enumOps = asRecord(props.op).enum as string[]
    expect(enumOps).toEqual([...BASE_ENUM, ...FINAL_P_OPS])
    expect(new Set(enumOps).size).toBe(enumOps.length)
    const branches = (asRecord(props.modeling).oneOf as unknown[]).map(asRecord)
    const described = new Set<string>()
    for (const branch of branches) {
      expect(branch.type).toBe('object')
      expect(branch.additionalProperties).toBe(false)
      expect(Object.hasOwn(asRecord(branch.properties), 'op')).toBe(false)
      for (const match of String(branch.description).matchAll(/modeling_[a-z_]+/g))
        described.add(match[0])
    }
    expect([...described].sort()).toEqual([...FINAL_P_OPS].sort())
    const schemas = MODELING_ACTION_SCHEMAS as unknown as Record<
      string,
      { properties: Record<string, unknown>; required: string[] }
    >
    for (const op of FINAL_P_OPS) {
      const sample = sampleFor(op)
      const schema = schemas[op] as unknown as JsonSchemaNode
      expect(violations(schema, sample), op + ' schema sample').toEqual([])
      expect(violations(schema, { ...sample, extra: true }).length, op + ' extra').toBeGreaterThan(
        0,
      )
      for (const key of schemas[op].required) {
        const missing = { ...sample }
        delete missing[key]
        expect(violations(schema, missing).length, op + ' missing ' + key).toBeGreaterThan(0)
      }
      expect(violations(schema, { ...sample, op }).length, op + ' duplicate op').toBeGreaterThan(0)
      // Original nine remain covered on their exact original surface test; every graph,
      // evaluation and base-primitive sample must also pass the merged twenty-two-op tool schema.
      if (op.startsWith('modeling_gn_') || op === EVALUATE_OP || op === BOX_CREATE_OP)
        expect(violations(tool.parameters, { op, modeling: sample }), op).toEqual([])
      expect(violations(tool.output.schema, receiptSample(op, true)), op + ' ok').toEqual([])
      expect(violations(tool.output.schema, receiptSample(op, false)), op + ' fail').toEqual([])
    }
    const wrongGraph: Array<[string, JsonRecord]> = [
      ['modeling_gn_catalog', { query: 1 }],
      ['modeling_gn_inspect', { target: TREE, node: 1 }],
      ['modeling_gn_sample', { target: RES }],
      ['modeling_gn_add', { target: TREE, node_type: 'Grid', shared: 'yes' }],
      ['modeling_gn_property', { target: TREE, node: 'n1', property: 'p', choice: 1 }],
      ['modeling_gn_default', { target: TREE, node: 'n1', socket: 's', value: '1' }],
      ['modeling_gn_connect', { target: TREE, source: 'a', destination: 'b', shared: 1 }],
      ['modeling_gn_expose', { target: TREE, name: 'n', socket_type: 'RNA', direction: 'INPUT' }],
      [
        'modeling_gn_expose',
        { target: TREE, name: 'n', socket_type: 'NodeSocketFloat', direction: 'BOTH' },
      ],
      [
        'modeling_gn_expose',
        {
          target: TREE,
          name: 'n',
          socket_type: 'NodeSocketFloat',
          direction: 'INPUT',
          minimum: '0',
        },
      ],
      ['modeling_gn_attach', { target: RES }],
      ['modeling_gn_value', { target: RES, tree: TREE, identifier: 'c1', value: '1' }],
      [
        'modeling_box_create',
        { length_mm: '2300', width_mm: 1050, height_mm: 360, persistence: 'bake' },
      ],
      [
        'modeling_box_create',
        { length_mm: 2300, width_mm: 1050, height_mm: 360, persistence: 'keep_live' },
      ],
      [
        'modeling_box_create',
        { length_mm: 2300, width_mm: 1050, height_mm: 360, persistence: 'bake', owner: 'main' },
      ],
      ['modeling_box_create', { length_mm: 2300, width_mm: 1050, persistence: 'bake' }],
      [
        'modeling_box_create',
        { length_mm: 2300, width_mm: 1050, height_mm: 360, persistence: 'bake', x_mm: '0' },
      ],
    ]
    for (const [op, modeling] of wrongGraph) {
      expect(
        violations(schemas[op] as unknown as JsonSchemaNode, modeling).length,
        op + ' wrong graph type',
      ).toBeGreaterThan(0)
    }
    const execute = vi.fn(async () => ({ text: 'ok' }))
    const runnable = defineTestTool(
      buildKernelModelingOpParameters([], surface),
      buildKernelModelingOpOutputSchema([], surface),
      execute,
    )
    await runnable.execute(
      { op: 'modeling_gn_default', modeling: sampleFor('modeling_gn_default') },
      {},
    )
    expect(execute).toHaveBeenCalledTimes(1)
    await expect(
      runnable.execute(
        {
          op: 'modeling_gn_default',
          modeling: { target: TREE, node: 'n1', socket: 'Value', value: '1' },
        },
        {},
      ),
    ).rejects.toThrow()
    expect(execute).toHaveBeenCalledTimes(1)
    const recheckRegistry = createOperatorRegistry()
    const handlers: Record<string, ReturnType<typeof vi.fn>> = {}
    for (const op of ['modeling_gn_default', 'modeling_gn_expose']) {
      const handler = vi.fn(async (input: JsonRecord) => {
        const target = asRecord(input.target)
        return {
          ok: true,
          committed: true,
          targets: [target],
          affected: [{ ...target, revision: Number(target.revision) + 1 }],
        }
      })
      handlers[op] = handler
      recheckRegistry.register(op, handler as unknown as OperatorHandler)
    }
    const invoker = createOperatorInvoker(recheckRegistry)
    const ctx = trustedContext()
    const validDefault = await invoker.invoke(
      'modeling_gn_default',
      sampleFor('modeling_gn_default'),
      ctx,
    )
    expect(validDefault.ok).toBe(true)
    expect(handlers.modeling_gn_default).toHaveBeenCalledTimes(1)
    const invalidDefault = await invoker.invoke(
      'modeling_gn_default',
      { target: TREE, node: 'n1', socket: 'Value' },
      ctx,
    )
    expect(invalidDefault.ok).toBe(false)
    expect(invalidDefault.failure?.code).toBe('invalid_params')
    expect(handlers.modeling_gn_default).toHaveBeenCalledTimes(1)
    const validExpose = await invoker.invoke(
      'modeling_gn_expose',
      sampleFor('modeling_gn_expose'),
      ctx,
    )
    expect(validExpose.ok).toBe(true)
    expect(handlers.modeling_gn_expose).toHaveBeenCalledTimes(1)
    const invalidExpose = await invoker.invoke(
      'modeling_gn_expose',
      { target: TREE, name: 'Height', socket_type: 'NodeSocketFloat', direction: 'BOTH' },
      ctx,
    )
    expect(invalidExpose.ok).toBe(false)
    expect(invalidExpose.failure?.code).toBe('invalid_params')
    expect(handlers.modeling_gn_expose).toHaveBeenCalledTimes(1)
  })

  it('keeps the original nine issuance proofs exact while requiring signed graph evidence for the twenty-op slice', () => {
    expect(P_OPS).toHaveLength(9)
    expect(GRAPH_P_OPS).toHaveLength(11)
    expect(ALL_P_OPS).toHaveLength(20)
    const generatedP = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'P')
    expect(generatedP).toEqual([...EXPANDED_P_OPS])
    expect(generatedP.slice(0, 9)).toEqual([...P_OPS])
    expect(generatedP.slice(9, 20)).toEqual([...GRAPH_P_OPS])
    expect(generatedP.slice(20, 21)).toEqual([EVALUATE_OP])
    expect(generatedP.slice(21, 22)).toEqual([BOX_CREATE_OP])
    expect(generatedP.slice(22)).toEqual([...SCENE_P_OPS])
    const generatedC = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'C')
    expect(generatedC).toEqual([...COMPUTE_C_OPS])
    for (const op of ALL_P_OPS) {
      const descriptor = descriptors.get(op)
      expect(descriptor?.owner, op).toBe('P')
      expect(descriptor?.tier, op).toBe('blender-session')
      expect(descriptor?.roles, op).toEqual(['main', 'sub'])
      if (op.startsWith('modeling_gn_')) {
        const read = ['modeling_gn_catalog', 'modeling_gn_inspect', 'modeling_gn_sample'].includes(
          op,
        )
        expect(descriptor?.effect, op).toBe(read ? 'read' : 'write')
      }
    }
    const original = P_OPS.map((op) => issueEvidence(op))
    const graph = GRAPH_P_OPS.map((op) => issueEvidence(op))
    for (const item of [...original, ...graph]) {
      const descriptor = descriptors.get(item.op)
      expect(item).toEqual({
        kind: 'kernel-route',
        op: item.op,
        route: 'fixture.kernel.route',
        version: 1,
        owner: 'P',
        tier: 'blender-session',
        effect: descriptor?.effect,
        roles: ['main', 'sub'],
        receiptVersion: 1,
      })
      expect(Object.isFrozen(item)).toBe(true)
    }
    const registry = createOperatorRegistry()
    registerEach(registry, ALL_P_OPS)
    const facts = registryKernelFacts(registry)
    expect(createKernelModelingSurface([], facts).legalOps()).toEqual([])
    const forgedGraph = graph.map((item) => ({ ...item }))
    expect(createKernelModelingSurface(forgedGraph, facts).legalOps()).toEqual([])
    expect(createKernelModelingSurface(original, facts).legalOps()).toEqual([...P_OPS])
    expect(createKernelModelingSurface([...original, ...forgedGraph], facts).legalOps()).toEqual([
      ...P_OPS,
    ])
    expect(createKernelModelingSurface(graph, facts).legalOps()).toEqual([...GRAPH_P_OPS])
    const unionSurface = createKernelModelingSurface([...graph, ...original].reverse(), facts)
    expect(unionSurface.legalOps()).toEqual([...ALL_P_OPS])
    const tool = defineTestTool(
      buildKernelModelingOpParameters([], unionSurface),
      buildKernelModelingOpOutputSchema([], unionSurface),
    )
    const props = asRecord(asRecord(tool.parameters).properties)
    expect(asRecord(props.op).enum).toEqual([...BASE_ENUM, ...ALL_P_OPS])
    for (const op of GRAPH_P_OPS) {
      const sample = GRAPH_SAMPLES[op]
      expect(violations(tool.parameters, { op, modeling: sample }), op).toEqual([])
      expect(
        violations(tool.parameters, { op, modeling: { ...sample, extra: true } }).length,
        op + ' extra',
      ).toBeGreaterThan(0)
      expect(violations(tool.output.schema, receiptSample(op, true)), op + ' receipt').toEqual([])
    }
    expect(
      violations(tool.parameters, {
        op: 'modeling_gn_default',
        modeling: { target: TREE, node: 'n1', socket: 'Value', value: '1' },
      }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(tool.parameters, {
        op: 'modeling_gn_expose',
        modeling: { target: TREE, name: 'H', socket_type: 'RNA', direction: 'INPUT' },
      }).length,
    ).toBeGreaterThan(0)
    expect(revokeKernelRouteEvidence(graph[0])).toBe(true)
    expect(unionSurface.legalOps()).toEqual(ALL_P_OPS.filter((op) => op !== 'modeling_gn_catalog'))
    expect(revokeKernelRouteEvidence(graph[0])).toBe(false)
  })

  it('appends evaluate at the end of the twenty-one P union and rejects unsigned 6.9 evaluation evidence', () => {
    expect(P_OPS).toHaveLength(9)
    expect(GRAPH_P_OPS).toHaveLength(11)
    expect(ALL_P_OPS).toHaveLength(20)
    expect(FULL_P_OPS).toHaveLength(21)
    expect(FINAL_P_OPS).toHaveLength(22)
    expect(FULL_P_OPS.slice(0, 9)).toEqual([...P_OPS])
    expect(FULL_P_OPS.slice(9, 20)).toEqual([...GRAPH_P_OPS])
    expect(FULL_P_OPS[20]).toBe(EVALUATE_OP)
    expect(FINAL_P_OPS[21]).toBe(BOX_CREATE_OP)
    const generatedP = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'P')
    expect(generatedP).toEqual([...EXPANDED_P_OPS])
    expect(generatedP.slice(0, 20)).toEqual([...ALL_P_OPS])
    expect(generatedP.slice(20, 21)).toEqual([EVALUATE_OP])
    expect(generatedP.slice(21, 22)).toEqual([BOX_CREATE_OP])
    expect(generatedP.slice(22)).toEqual([...SCENE_P_OPS])
    const generatedC = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'C')
    expect(generatedC).toEqual([...COMPUTE_C_OPS])
    const descriptor = descriptors.get(EVALUATE_OP)
    expect(descriptor).toMatchObject({
      op: EVALUATE_OP,
      owner: 'P',
      tier: 'blender-session',
      effect: 'read',
      roles: ['main', 'sub'],
    })
    const evaluate = issueEvidence(EVALUATE_OP)
    expect(evaluate).toEqual({
      kind: 'kernel-route',
      op: EVALUATE_OP,
      route: 'fixture.kernel.route',
      version: 1,
      owner: 'P',
      tier: 'blender-session',
      effect: 'read',
      roles: ['main', 'sub'],
      receiptVersion: 1,
    })
    expect(Object.isFrozen(evaluate)).toBe(true)
    const oldEvidence = ALL_P_OPS.map((op) => issueEvidence(op))
    const registry = createOperatorRegistry()
    registerEach(registry, FINAL_P_OPS)
    const facts = registryKernelFacts(registry)
    // 6.9 evaluation and 1.26 creation must not activate from evidence that only signs older actions.
    const oldOnly = createKernelModelingSurface(oldEvidence, facts)
    expect(oldOnly.legalOps()).toEqual([...ALL_P_OPS])
    expect(oldOnly.legalOps()).not.toContain(EVALUATE_OP)
    expect(oldOnly.legalOps()).not.toContain(BOX_CREATE_OP)
    const forgedEvaluate = { ...evaluate }
    expect(createKernelModelingSurface([forgedEvaluate], facts).legalOps()).toEqual([])
    expect(createKernelModelingSurface([...oldEvidence, forgedEvaluate], facts).legalOps()).toEqual(
      [...ALL_P_OPS],
    )
    expect(createKernelModelingSurface([], facts).legalOps()).toEqual([])
    expect(createKernelModelingSurface([evaluate], facts).legalOps()).toEqual([EVALUATE_OP])
    const full = createKernelModelingSurface([...oldEvidence, evaluate].reverse(), facts)
    expect(full.legalOps()).toEqual([...FULL_P_OPS])
    expect(full.legalOps()).not.toContain(BOX_CREATE_OP)
    const base = {
      op: EVALUATE_OP,
      route: 'fixture.kernel.route',
      version: 1,
      owner: 'P',
      tier: 'blender-session',
      effect: 'read',
      roles: ['main', 'sub'],
      receiptVersion: 1,
    }
    const rejects: Array<[string, JsonRecord, string]> = [
      ['evaluate wrong version', { ...base, version: 2 }, 'unsupported_version'],
      ['evaluate wrong receipt version', { ...base, receiptVersion: 2 }, 'unsupported_version'],
      ['evaluate wrong owner', { ...base, owner: 'H' }, 'policy_mismatch'],
      ['evaluate wrong tier', { ...base, tier: 'host-local' }, 'policy_mismatch'],
      ['evaluate wrong effect', { ...base, effect: 'write' }, 'policy_mismatch'],
      ['evaluate single role', { ...base, roles: ['main'] }, 'policy_mismatch'],
      ['evaluate swapped roles', { ...base, roles: ['sub', 'main'] }, 'policy_mismatch'],
      ['evaluate empty route', { ...base, route: '' }, 'invalid_route'],
      ['evaluate path route', { ...base, route: 'C:\\secret\\route' }, 'invalid_route'],
      ['evaluate extra key', { ...base, extra: true }, 'invalid_input'],
    ]
    for (const [name, input, code] of rejects) {
      expect(issueKernelRouteEvidence(input), name).toEqual({ ok: false, code })
    }
    const tool = defineTestTool(
      buildKernelModelingOpParameters([], full),
      buildKernelModelingOpOutputSchema([], full),
    )
    const props = asRecord(asRecord(tool.parameters).properties)
    expect(asRecord(props.op).enum).toEqual([...BASE_ENUM, ...FULL_P_OPS])
    const sample = { target: RES, task_id: 'task-1', acceptance_version: 1 }
    expect(violations(tool.parameters, { op: EVALUATE_OP, modeling: sample })).toEqual([])
    expect(
      violations(tool.parameters, {
        op: EVALUATE_OP,
        modeling: { ...sample, conclusion: 'pass' },
      }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(tool.parameters, {
        op: EVALUATE_OP,
        modeling: { target: RES, task_id: 'task-1' },
      }).length,
    ).toBeGreaterThan(0)
    expect(
      violations(tool.parameters, {
        op: EVALUATE_OP,
        modeling: { ...sample, acceptance_version: '1' },
      }).length,
    ).toBeGreaterThan(0)
    expect(violations(tool.output.schema, receiptSample(EVALUATE_OP, true))).toEqual([])
    expect(violations(tool.output.schema, receiptSample(EVALUATE_OP, false))).toEqual([])
    expect(revokeKernelRouteEvidence(evaluate)).toBe(true)
    expect(full.legalOps()).toEqual([...ALL_P_OPS])
    expect(revokeKernelRouteEvidence(evaluate)).toBe(false)
  })

  it('appends base-primitive creation after the twenty-one P union and rejects old or unsigned evidence', () => {
    expect(P_OPS).toHaveLength(9)
    expect(GRAPH_P_OPS).toHaveLength(11)
    expect(ALL_P_OPS).toHaveLength(20)
    expect(FULL_P_OPS).toHaveLength(21)
    expect(FINAL_P_OPS).toHaveLength(22)
    expect(FINAL_P_OPS.slice(0, 20)).toEqual([...ALL_P_OPS])
    expect(FINAL_P_OPS[20]).toBe(EVALUATE_OP)
    expect(FINAL_P_OPS[21]).toBe(BOX_CREATE_OP)
    const descriptor = descriptors.get(BOX_CREATE_OP)
    expect(descriptor).toMatchObject({
      op: BOX_CREATE_OP,
      owner: 'P',
      tier: 'blender-session',
      effect: 'write',
      roles: ['main', 'sub'],
    })
    const box = issueEvidence(BOX_CREATE_OP)
    expect(box).toEqual({
      kind: 'kernel-route',
      op: BOX_CREATE_OP,
      route: 'fixture.kernel.route',
      version: 1,
      owner: 'P',
      tier: 'blender-session',
      effect: 'write',
      roles: ['main', 'sub'],
      receiptVersion: 1,
    })
    expect(Object.isFrozen(box)).toBe(true)
    const registry = createOperatorRegistry()
    registerEach(registry, FINAL_P_OPS)
    const facts = registryKernelFacts(registry)
    const oldTwenty = ALL_P_OPS.map((op) => issueEvidence(op))
    const oldTwentyOne = FULL_P_OPS.map((op) => issueEvidence(op))
    const before = createKernelModelingSurface(oldTwentyOne, facts)
    expect(before.legalOps()).toEqual([...FULL_P_OPS])
    expect(before.legalOps()).not.toContain(BOX_CREATE_OP)
    expect(createKernelModelingSurface(oldTwenty, facts).legalOps()).toEqual([...ALL_P_OPS])
    expect(createKernelModelingSurface([box], facts).legalOps()).toEqual([BOX_CREATE_OP])
    const forgedBox = { ...box }
    expect(createKernelModelingSurface([forgedBox], facts).legalOps()).toEqual([])
    expect(createKernelModelingSurface([...oldTwentyOne, forgedBox], facts).legalOps()).toEqual([
      ...FULL_P_OPS,
    ])
    const all = createKernelModelingSurface([...oldTwentyOne, box].reverse(), facts)
    expect(all.legalOps()).toEqual([...FINAL_P_OPS])
    const boxBase = {
      op: BOX_CREATE_OP,
      route: 'fixture.kernel.route',
      version: 1,
      owner: 'P',
      tier: 'blender-session',
      effect: 'write',
      roles: ['main', 'sub'],
      receiptVersion: 1,
    }
    const rejects: Array<[string, JsonRecord, string]> = [
      ['box wrong version', { ...boxBase, version: 2 }, 'unsupported_version'],
      ['box wrong receipt version', { ...boxBase, receiptVersion: 2 }, 'unsupported_version'],
      ['box wrong owner', { ...boxBase, owner: 'H' }, 'policy_mismatch'],
      ['box wrong tier', { ...boxBase, tier: 'host-local' }, 'policy_mismatch'],
      ['box wrong effect', { ...boxBase, effect: 'read' }, 'policy_mismatch'],
      ['box single role', { ...boxBase, roles: ['main'] }, 'policy_mismatch'],
      ['box swapped roles', { ...boxBase, roles: ['sub', 'main'] }, 'policy_mismatch'],
      ['box empty route', { ...boxBase, route: '' }, 'invalid_route'],
      ['box path route', { ...boxBase, route: 'C:\\secret\\route' }, 'invalid_route'],
      ['box extra key', { ...boxBase, extra: true }, 'invalid_input'],
    ]
    for (const [name, input, code] of rejects) {
      expect(issueKernelRouteEvidence(input), name).toEqual({ ok: false, code })
    }
    const tool = defineTestTool(
      buildKernelModelingOpParameters([], all),
      buildKernelModelingOpOutputSchema([], all),
    )
    const props = asRecord(asRecord(tool.parameters).properties)
    expect(asRecord(props.op).enum).toEqual([...BASE_ENUM, ...FINAL_P_OPS])
    const sample = { length_mm: 2300, width_mm: 1050, height_mm: 360, persistence: 'bake' }
    expect(violations(tool.parameters, { op: BOX_CREATE_OP, modeling: sample })).toEqual([])
    expect(
      violations(tool.parameters, {
        op: BOX_CREATE_OP,
        modeling: { ...sample, x_mm: -250, y_mm: 10, z_mm: 0, name: 'Body' },
      }),
    ).toEqual([])
    for (const bad of [
      { ...sample, persistence: 'keep_live' },
      { ...sample, width_mm: '1050' },
      { ...sample, x_mm: '0' },
      { ...sample, owner: 'main' },
      { ...sample, scope: 'exclusive' },
      { ...sample, target: {} },
      { ...sample, caller: 'self' },
      { length_mm: 2300, width_mm: 1050, persistence: 'bake' },
    ]) {
      expect(
        violations(tool.parameters, { op: BOX_CREATE_OP, modeling: bad }).length,
        JSON.stringify(bad),
      ).toBeGreaterThan(0)
    }
    expect(violations(tool.output.schema, receiptSample(BOX_CREATE_OP, true))).toEqual([])
    expect(violations(tool.output.schema, receiptSample(BOX_CREATE_OP, false))).toEqual([])
    expect(revokeKernelRouteEvidence(box)).toBe(true)
    expect(all.legalOps()).toEqual([...FULL_P_OPS])
    expect(revokeKernelRouteEvidence(box)).toBe(false)
  })

  it('appends twenty-six scene P actions to the controlled kernel surface while keeping six pure-compute C actions outside P evidence', () => {
    expect(SCENE_P_OPS).toHaveLength(26)
    expect(COMPUTE_C_OPS).toHaveLength(6)
    expect(EXPANDED_P_OPS).toHaveLength(48)
    const generatedP = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'P')
    expect(generatedP).toEqual([...EXPANDED_P_OPS])
    expect(generatedP.slice(0, 22)).toEqual([...FINAL_P_OPS])
    expect(generatedP.slice(22)).toEqual([...SCENE_P_OPS])
    const generatedC = MODELING_ACTION_ENUM.filter((op) => descriptors.get(op)?.owner === 'C')
    expect(generatedC).toEqual([...COMPUTE_C_OPS])
    for (const op of SCENE_P_OPS) {
      const descriptor = descriptors.get(op)
      expect(descriptor, op).toMatchObject({
        op,
        owner: 'P',
        tier: 'blender-session',
        effect: op === 'modeling_effect_list' ? 'read' : 'write',
        roles: ['main', 'sub'],
      })
      expect(issueEvidence(op), op).toEqual({
        kind: 'kernel-route',
        op,
        route: 'fixture.kernel.route',
        version: 1,
        owner: 'P',
        tier: 'blender-session',
        effect: descriptor?.effect,
        roles: ['main', 'sub'],
        receiptVersion: 1,
      })
    }
    for (const op of COMPUTE_C_OPS) {
      const descriptor = descriptors.get(op)
      expect(descriptor, op).toMatchObject({
        op,
        owner: 'C',
        tier: 'pure-compute',
        effect: 'read',
        roles: ['main', 'sub'],
      })
      expect(
        issueKernelRouteEvidence({
          op,
          route: 'fixture.kernel.route',
          version: 1,
          owner: 'C',
          tier: 'pure-compute',
          effect: 'read',
          roles: ['main', 'sub'],
          receiptVersion: 1,
        }),
        op,
      ).toEqual({ ok: false, code: 'not_frozen_kernel' })
      expect(
        issueKernelRouteEvidence({
          op,
          route: 'fixture.kernel.route',
          version: 1,
          owner: 'P',
          tier: 'blender-session',
          effect: 'read',
          roles: ['main', 'sub'],
          receiptVersion: 1,
        }),
        op + ' forged P',
      ).toEqual({ ok: false, code: 'not_frozen_kernel' })
    }
    expect(legalModelingOps([...COMPUTE_C_OPS])).toEqual([])
    expect(legalModelingOps([...MODELING_ACTION_ENUM])).toEqual(H_OPS)
    const registry = createOperatorRegistry()
    registerEach(registry, EXPANDED_P_OPS)
    const facts = registryKernelFacts(registry)
    const oldEvidence = FINAL_P_OPS.map((op) => issueEvidence(op))
    expect(createKernelModelingSurface(oldEvidence, facts).legalOps()).toEqual([...FINAL_P_OPS])
    const sceneEvidence = SCENE_P_OPS.map((op) => issueEvidence(op))
    expect(createKernelModelingSurface(sceneEvidence, facts).legalOps()).toEqual([...SCENE_P_OPS])
    const all = createKernelModelingSurface([...oldEvidence, ...sceneEvidence].reverse(), facts)
    expect(all.legalOps()).toEqual([...EXPANDED_P_OPS])
    const forgedScene = sceneEvidence.map((entry) => ({ ...entry }))
    expect(createKernelModelingSurface([...oldEvidence, ...forgedScene], facts).legalOps()).toEqual(
      [...FINAL_P_OPS],
    )
    const forgedCompute = COMPUTE_C_OPS.map((op) => ({
      kind: 'kernel-route',
      op,
      route: 'fixture.kernel.route',
      version: 1,
      owner: 'C',
      tier: 'pure-compute',
      effect: 'read',
      roles: ['main', 'sub'],
      receiptVersion: 1,
    }))
    expect(createKernelModelingSurface(forgedCompute, facts).legalOps()).toEqual([])
    expect(
      createKernelModelingSurface(
        [...oldEvidence, ...sceneEvidence, ...forgedCompute],
        facts,
      ).legalOps(),
    ).toEqual([...EXPANDED_P_OPS])
    const tool = defineTestTool(
      buildKernelModelingOpParameters([], all),
      buildKernelModelingOpOutputSchema([], all),
    )
    const props = asRecord(asRecord(tool.parameters).properties)
    expect(asRecord(props.op).enum).toEqual([...BASE_ENUM, ...EXPANDED_P_OPS])
    const branches = (asRecord(props.modeling).oneOf as unknown[]).map(asRecord)
    const described = new Set<string>()
    for (const branch of branches) {
      expect(branch.type).toBe('object')
      expect(branch.additionalProperties).toBe(false)
      expect(Object.hasOwn(asRecord(branch.properties), 'op')).toBe(false)
      for (const match of String(branch.description).matchAll(/modeling_[a-z_]+/g))
        described.add(match[0])
    }
    expect([...described].sort()).toEqual([...EXPANDED_P_OPS].sort())
    expect([...described].some((op) => (COMPUTE_C_OPS as readonly string[]).includes(op))).toBe(
      false,
    )
    const schemas = MODELING_ACTION_SCHEMAS as unknown as Record<string, JsonSchemaNode>
    for (const op of SCENE_P_OPS) {
      const sample = sampleFor(op)
      expect(violations(schemas[op], sample), op + ' schema sample').toEqual([])
      expect(violations(tool.parameters, { op, modeling: sample }), op + ' tool sample').toEqual([])
      expect(
        violations(tool.parameters, { op, modeling: { ...sample, extra: true } }).length,
        op + ' extra',
      ).toBeGreaterThan(0)
      expect(
        violations(tool.parameters, { op, modeling: { ...sample, owner: 'main' } }).length,
        op + ' owner',
      ).toBeGreaterThan(0)
      expect(violations(tool.output.schema, receiptSample(op, true)), op + ' ok').toEqual([])
      expect(violations(tool.output.schema, receiptSample(op, false)), op + ' fail').toEqual([])
    }
    for (const op of COMPUTE_C_OPS) {
      const sample = sampleFor(op)
      expect(violations(schemas[op], sample), op + ' C schema sample').toEqual([])
      expect(
        violations(tool.parameters, { op, modeling: sample }).length,
        op + ' not exposed in P surface',
      ).toBeGreaterThan(0)
      expect(
        violations(tool.output.schema, receiptSample(op, true)).length,
        op + ' no P receipt',
      ).toBeGreaterThan(0)
    }
    const first = sceneEvidence[0]
    expect(revokeKernelRouteEvidence(first)).toBe(true)
    expect(all.legalOps()).toEqual(EXPANDED_P_OPS.filter((op) => op !== first.op))
    expect(revokeKernelRouteEvidence(first)).toBe(false)
  })

  it('enforces bounded array, record and bounded data object constraints through the real Invoker and never leases pure compute', async () => {
    const registry = createOperatorRegistry()
    const handlers: Record<string, ReturnType<typeof vi.fn>> = {}
    const allOps = [...EXPANDED_P_OPS, ...COMPUTE_C_OPS]
    const DIGEST = 'b'.repeat(64)
    const createdObject = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      kind: 'object',
      revision: 1,
      generation: 0,
    }
    const createdMesh = {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      kind: 'mesh',
      revision: 1,
      generation: 0,
    }
    const joinMesh = {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      kind: 'mesh',
      revision: 1,
      generation: 0,
    }
    const advanced = (ref: JsonRecord): JsonRecord => ({
      ...ref,
      revision: Number(ref.revision) + 1,
    })
    const observationFor = (target: JsonRecord, data: JsonRecord = {}) => ({
      target,
      view: 'evaluated',
      revisions: { [String(target.id)]: Number(target.revision) },
      digest: DIGEST,
      coverage: 'complete',
      data,
    })
    const artifactFor = (target: JsonRecord) => ({
      id: 'obs-' + String(target.id),
      kind: 'observation',
      reference: DIGEST,
    })
    const PURE_PREFIX: Record<string, string> = {
      modeling_surface_spec_normalize: 'surface-spec',
      modeling_surface_mesh_data: 'surface-mesh',
      modeling_shape_plan: 'shape-plan',
      modeling_shape_draft: 'shape-draft',
      modeling_shape_draft_check: 'shape-draft-check',
      modeling_shape_help: 'shape-help',
    }
    for (const op of allOps) {
      const handler = vi.fn(async (input: JsonRecord) => {
        if ((COMPUTE_C_OPS as readonly string[]).includes(op)) {
          return {
            ok: true,
            complete: true,
            targets: [],
            affected: [],
            observations: [],
            artifacts: [
              {
                id: PURE_PREFIX[op] + '-' + DIGEST.slice(0, 12),
                kind: 'artifact',
                reference: DIGEST,
              },
            ],
            failure: null,
            persistence: null,
          }
        }
        if (op === 'modeling_effect_list') {
          const target = asRecord(input.target)
          return {
            ok: true,
            complete: true,
            targets: [target],
            affected: [],
            observations: [],
            artifacts: [],
            failure: null,
            persistence: null,
          }
        }
        if (op === 'modeling_effect_add') {
          const target = asRecord(input.target)
          const advancedTarget = advanced(target)
          return {
            ok: true,
            committed: true,
            complete: true,
            targets: [target],
            affected: [advancedTarget],
            observations: [observationFor(advancedTarget, { space: 'world', empty: false })],
            artifacts: [artifactFor(advancedTarget)],
            failure: null,
            persistence: input.persistence,
          }
        }
        if (op === 'modeling_loft_create') {
          return {
            ok: true,
            committed: true,
            complete: true,
            targets: [],
            affected: [createdObject, createdMesh],
            observations: [
              {
                target: createdObject,
                view: 'evaluated',
                revisions: { [createdObject.id]: 1, [createdMesh.id]: 1 },
                digest: DIGEST,
                coverage: 'complete',
                data: {
                  space: 'world',
                  empty: false,
                  bounds: {
                    min: [0, 0, 0],
                    max: [0.001, 0.001, 0.001],
                    size: [0.001, 0.001, 0.001],
                  },
                  counts: {
                    vertices: 6,
                    edges: 9,
                    faces: 5,
                    triangles: 8,
                    boundary_edges: 0,
                    loose_edges: 0,
                    objects: 1,
                    instances: 0,
                  },
                },
              },
            ],
            artifacts: [artifactFor(createdObject)],
            failure: null,
            persistence: 'bake',
            created: { kind: 'loft', object: createdObject, mesh: createdMesh },
          }
        }
        if (op === 'modeling_join_world_space') {
          const targets = (input.targets as JsonRecord[]).map((entry) => asRecord(entry))
          const base = advanced(targets[0])
          return {
            ok: true,
            committed: true,
            complete: true,
            targets,
            affected: [base, targets[1]],
            observations: [observationFor(base, { space: 'world', empty: false })],
            artifacts: [artifactFor(base)],
            failure: null,
            persistence: 'bake',
            joined: { base, consumed: [targets[1]], mesh: joinMesh, world_space: true },
          }
        }
        throw new Error('unexpected handler op: ' + op)
      })
      handlers[op] = handler
      registry.register(op, handler as unknown as OperatorHandler)
    }
    const coordinator = {
      validate: vi.fn(() => ({ ok: true as const, plan: {} as never })),
      acquire: vi.fn(async () => ({ ok: true as const, release: vi.fn() })),
    }
    const invoker = createOperatorInvoker(registry, { coordination: { coordinator, waitMs: 0 } })
    const ctx = trustedContext()
    const readCtx = { caller: { id: 'agent-main', role: 'main' as const } }
    const rejected: Array<[string, JsonRecord]> = [
      ['modeling_join_world_space', { targets: [RES], consume_sources: true, persistence: 'bake' }],
      [
        'modeling_join_world_space',
        { targets: [RES, { ...RES }], consume_sources: true, persistence: 'bake' },
      ],
      [
        'modeling_join_world_space',
        { targets: [RES, CUT], consume_sources: false, persistence: 'bake' },
      ],
      [
        'modeling_join_world_space',
        { targets: [RES, CUT], consume_sources: true, persistence: 'bake', owner: 'main' },
      ],
      [
        'modeling_loft_create',
        {
          rings_mm: [
            [
              [0, 0, 0],
              [1, 0, 0],
              [1, 1, 0],
            ],
          ],
          persistence: 'bake',
        },
      ],
      [
        'modeling_loft_create',
        {
          rings_mm: [
            [
              [0, 0, 0],
              [1, 0, 0],
            ],
            [
              [0, 0, 1],
              [1, 0, 1],
              [1, 1, 1],
            ],
          ],
          persistence: 'bake',
        },
      ],
      [
        'modeling_loft_create',
        {
          rings_mm: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
            ],
            [
              [0, 0],
              [1, 0],
              [1, 1],
            ],
          ],
          persistence: 'bake',
        },
      ],
      ['modeling_loft_create', { rings_mm: [], persistence: 'bake' }],
      [
        'modeling_loft_create',
        {
          rings_mm: [
            [
              [0, 0, 0],
              [1, 0, 0],
              [1, 1, 0],
            ],
            [
              [0, 0, 1],
              [1, 0, 1],
              [1, 1, 1],
            ],
          ],
          persistence: 'keep_live',
        },
      ],
      ['modeling_sculpt_displace', { target: RES, strokes: [], persistence: 'bake' }],
      [
        'modeling_sculpt_displace',
        { target: RES, strokes: [{ points: [[0, 0, 0]] }], persistence: 'bake' },
      ],
      [
        'modeling_sculpt_displace',
        { target: RES, strokes: [{ points: [], radius: 1 }], persistence: 'bake' },
      ],
      [
        'modeling_sculpt_displace',
        {
          target: RES,
          strokes: [{ points: [[0, 0, 0]], radius: 1, extra: true }],
          persistence: 'bake',
        },
      ],
      [
        'modeling_sculpt_displace',
        {
          target: RES,
          strokes: [{ points: [[0, 0, 0]], radius: 1, brush: 'unknown' }],
          persistence: 'bake',
        },
      ],
      [
        'modeling_effect_add',
        {
          target: RES,
          effect: 'bevel',
          parameters: { width_mm: 1.5, bogus: 1 },
          persistence: 'keep_live',
        },
      ],
      [
        'modeling_effect_add',
        {
          target: RES,
          effect: 'bevel',
          parameters: { axes: ['x', 'x'] },
          persistence: 'keep_live',
        },
      ],
      [
        'modeling_effect_add',
        {
          target: RES,
          effect: 'array',
          parameters: { count: 0 },
          persistence: 'keep_live',
        },
      ],
      [
        'modeling_effect_add',
        { target: RES, effect: 'displace', parameters: {}, persistence: 'keep_live' },
      ],
      ['modeling_mesh_decimate', { target: RES, persistence: 'bake' }],
      ['modeling_shape_help', { extra: true }],
      ['modeling_surface_spec_normalize', { spec: 'x' }],
      ['modeling_surface_spec_normalize', { spec: {}, owner: 'main' }],
    ]
    for (const [op, input] of rejected) {
      const result = await invoker.invoke(op, input, ctx)
      const label = op + ' ' + JSON.stringify(input)
      expect(result.ok, label).toBe(false)
      expect(result.failure?.code, label).toBe('invalid_params')
      expect(handlers[op], label + ' handler').not.toHaveBeenCalled()
    }
    const validEffect = await invoker.invoke(
      'modeling_effect_add',
      sampleFor('modeling_effect_add'),
      ctx,
    )
    expect(validEffect.ok, JSON.stringify(validEffect)).toBe(true)
    expect(handlers.modeling_effect_add).toHaveBeenCalledTimes(1)
    const validList = await invoker.invoke(
      'modeling_effect_list',
      sampleFor('modeling_effect_list'),
      ctx,
    )
    expect(validList.ok, JSON.stringify(validList)).toBe(true)
    expect(handlers.modeling_effect_list).toHaveBeenCalledTimes(1)
    const validLoft = await invoker.invoke(
      'modeling_loft_create',
      sampleFor('modeling_loft_create'),
      ctx,
    )
    expect(handlers.modeling_loft_create).toHaveBeenCalledTimes(1)
    expect(validLoft.ok, JSON.stringify(validLoft)).toBe(true)
    const validJoin = await invoker.invoke(
      'modeling_join_world_space',
      sampleFor('modeling_join_world_space'),
      ctx,
    )
    expect(handlers.modeling_join_world_space).toHaveBeenCalledTimes(1)
    expect(validJoin.ok, JSON.stringify(validJoin)).toBe(true)
    const noSession = await invoker.invoke(
      'modeling_effect_add',
      sampleFor('modeling_effect_add'),
      readCtx,
    )
    expect(noSession.ok).toBe(false)
    expect(noSession.failure?.code).toBe('session_required')
    coordinator.acquire.mockClear()
    coordinator.validate.mockClear()
    for (const op of COMPUTE_C_OPS) {
      const result = await invoker.invoke(op, sampleFor(op), readCtx)
      expect(result.ok, op + ' ' + JSON.stringify(result)).toBe(true)
      expect(handlers[op], op + ' handler').toHaveBeenCalledTimes(1)
      expect(coordinator.acquire, op + ' no lease').not.toHaveBeenCalled()
      expect(coordinator.validate, op + ' no write plan').not.toHaveBeenCalled()
    }
    const noCaller = await invoker.invoke('modeling_shape_help', {}, {} as never)
    expect(noCaller.ok).toBe(false)
    expect(noCaller.failure?.code).toBe('caller_identity_required')
  })
})
