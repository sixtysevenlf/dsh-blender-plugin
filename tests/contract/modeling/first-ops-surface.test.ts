import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  assertSupportedJsonSchema,
  validateJsonSchemaValue,
  type JsonSchemaNode,
} from '@deepseek-ai/dsh-tools'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
  MODELING_ERROR_CATALOG,
  TOOL_ACTION_SETS,
  TOOL_NAMES,
} from '../../../shared/protocol/tool-surface.generated.js'
import {
  MODELING_OP_POLICY,
  PLAN_HOST_LOCAL_OPS,
  PLAN_SESSION_FREE_OPS,
} from '../../../shared/protocol/op-policy.generated.js'
import { MODELING_CATALOG } from '../../../runtime/catalog/data.generated.js'
import { validateModelingRequest } from '../../../runtime/core/dispatcher/modeling.js'
import { DEFAULT_ROOT } from '../../../scripts/gen.mjs'
import { parseModeling } from '../../../scripts/gen/modeling.mjs'
import { render } from '../../../scripts/gen/python-registry.mjs'
import { pkgPath } from '../../helpers/pkg'

type Param = { type: string; required: boolean; const?: unknown; default?: unknown }
type Action = {
  op: string
  owner: 'H' | 'P' | 'C'
  tier: string
  effect: 'read' | 'write'
  roles: string[]
  summary: string
  parameters: Record<string, Param>
  errors: string[]
  requireOneOf?: string[]
  requiresWhenConsuming?: Record<string, unknown>
}
type ModelingSource = {
  version: number
  status: string
  owner: string
  tool: string
  prefix: string
  types: Record<string, unknown>
  actions: Action[]
  errors: {
    existing: string[]
    domain: Record<string, { owner: string; retryable: boolean; description: string }>
  }
}
type JsonRecord = Record<string, unknown>

const readJson = (file: string): JsonRecord =>
  JSON.parse(fs.readFileSync(pkgPath(file), 'utf8')) as JsonRecord

const source = readJson('contracts/source/modeling.json') as unknown as ModelingSource
const opPolicySource = readJson('contracts/source/op-policy.json') as {
  readOnlyOps: string[]
  hostLocalOps: string[]
  sessionReadOps: string[]
  sessionFreeOps: string[]
}
const toolsSource = readJson('contracts/source/tools.json') as {
  tools: Array<{ name: string; actions: string[] }>
}
const capability = readJson('tests/fixtures/capability.lock.json') as {
  tools: string[]
  tools_count: number
}
const publicContract = readJson('tests/fixtures/public-contract.json') as {
  tools: number
  toolNames: string[]
  toolActions: Record<string, string[]>
}
const generation = readJson('tests/fixtures/modeling/contract-generation.json') as {
  source: { sha256: string; tool: string; status: string; counts: Record<string, number> }
  exports: Record<string, string>
}

const FROZEN_H = [
  'modeling_task_read',
  'modeling_task_create',
  'modeling_task_assign',
  'modeling_task_progress',
  'modeling_task_evidence',
  'modeling_task_complete',
  'modeling_task_reopen',
  'modeling_task_revise',
] as const
const FROZEN_P = [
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
const FROZEN = [...FROZEN_H, ...FROZEN_P] as const
const P_READ = ['modeling_observe', 'modeling_modifier_list'] as const
const P_WRITE = FROZEN_P.filter((op) => !(P_READ as readonly string[]).includes(op))
const GRAPH_P = [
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
const ALL_P = [...FROZEN_P, ...GRAPH_P] as const
const UNION = [...FROZEN, ...GRAPH_P] as const
const GRAPH_READ = ['modeling_gn_catalog', 'modeling_gn_inspect', 'modeling_gn_sample'] as const
const ALL_READ = [...P_READ, ...GRAPH_READ] as const
const ALL_WRITE = ALL_P.filter((op) => !(ALL_READ as readonly string[]).includes(op))
const GRAPH_WRITE = GRAPH_P.filter((op) => !(GRAPH_READ as readonly string[]).includes(op))
const EVALUATE = 'modeling_evaluate' as const
const BOX_CREATE = 'modeling_box_create' as const
const FULL_P = [...ALL_P, EVALUATE] as const
const FULL_UNION = [...UNION, EVALUATE] as const
const FULL_READ = [...ALL_READ, EVALUATE] as const
const FULL_WRITE = FULL_P.filter((op) => !(FULL_READ as readonly string[]).includes(op))
const FINAL_P = [...FULL_P, BOX_CREATE] as const
const FINAL_UNION = [...FULL_UNION, BOX_CREATE] as const
const FINAL_WRITE = FINAL_P.filter((op) => !(FULL_READ as readonly string[]).includes(op))
const SCENE_P = [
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
const COMPUTE_C = [
  'modeling_surface_spec_normalize',
  'modeling_surface_mesh_data',
  'modeling_shape_plan',
  'modeling_shape_draft',
  'modeling_shape_draft_check',
  'modeling_shape_help',
] as const
const EXPANDED_P = [...FINAL_P, ...SCENE_P] as const
const EXPANDED_UNION = [...FINAL_UNION, ...SCENE_P, ...COMPUTE_C] as const
const EXPANDED_READ = [...FULL_READ, 'modeling_effect_list'] as const
const EXPANDED_WRITE = EXPANDED_P.filter((op) => !(EXPANDED_READ as readonly string[]).includes(op))
const APPENDED_SIGNATURES: Record<string, string> = {
  modeling_effect_list: 'target:resource',
  modeling_effect_add:
    'target:resource effect:effect_kind parameters:effect_options persistence:persistence',
  modeling_effect_set: 'target:resource modifier:resource parameters:effect_options',
  modeling_effect_move: 'target:resource modifier:resource index:index',
  modeling_effect_enable: 'target:resource modifier:resource enabled:bool',
  modeling_effect_remove: 'target:resource modifier:resource',
  modeling_effect_bake: 'target:resource modifier:resource persistence:persistence',
  modeling_cylinder_create:
    'p0_mm:point_data p1_mm:point_data radius_mm:length_mm radius2_mm?:gn_number segments?:segments name?:text persistence:persistence',
  modeling_prism_create:
    'profile_mm:profile_data axis:upper_axis a0_mm:gn_number a1_mm:gn_number name?:text persistence:persistence',
  modeling_loft_create: 'rings_mm:rings_data cap?:bool name?:text persistence:persistence',
  modeling_stack_create:
    'sections_mm:sections_data axis?:upper_axis cap?:bool name?:text persistence:persistence',
  modeling_boolean_cut:
    'target:resource cutter:resource operation?:boolean_operation solver?:solver_mode persistence:persistence',
  modeling_hole_cut: 'target:resource holes_mm:holes_data persistence:persistence',
  modeling_slots_cut: 'target:resource slots_mm:slots_data persistence:persistence',
  modeling_bevel_bake:
    'target:resource width_mm:length_mm segments?:segments angle_deg?:angle_deg persistence:persistence',
  modeling_shade_auto: 'target:resource angle_deg?:angle_deg persistence:persistence',
  modeling_shade_flat: 'target:resource persistence:persistence',
  modeling_normals_recalc: 'target:resource persistence:persistence',
  modeling_mirror_create: 'target:resource axis?:upper_axis name?:text persistence:persistence',
  modeling_array_create:
    'target:resource count:segments offset_mm:point_data name?:text persistence:persistence',
  modeling_join_world_space:
    'targets:join_targets name?:text consume_sources:bool persistence:persistence',
  modeling_mesh_repair:
    'target:resource actions?:repair_list merge_threshold?:gn_number eps_area?:gn_number max_hole_edges?:index persistence:persistence',
  modeling_mesh_decimate:
    'target:resource ratio?:gn_number target_tris?:segments mode?:decimate_mode persistence:persistence',
  modeling_sculpt_remesh:
    'target:resource mode?:remesh_mode voxel_size?:gn_number max_cells?:segments octree_depth?:index persistence:persistence',
  modeling_sculpt_multires: 'target:resource levels:segments persistence:persistence',
  modeling_sculpt_displace:
    'target:resource strokes:sculpt_strokes use_mask?:bool persistence:persistence',
  modeling_surface_spec_normalize: 'spec:formula_input',
  modeling_surface_mesh_data: 'spec:formula_input',
  modeling_shape_plan: 'object_class?:text family?:text',
  modeling_shape_draft: 'object_class?:text hint?:text',
  modeling_shape_draft_check: 'record:formula_input',
  modeling_shape_help: '',
}
const SIX_TOOLS = [
  'blender_inspect',
  'blender_op',
  'blender_py',
  'blender_run',
  'blender_see',
  'blender_session',
] as const
const UUID = '11111111-2222-4333-8444-555555555555'
const SHA = 'a'.repeat(64)

const descriptors = new Map<string, (typeof MODELING_ACTION_DESCRIPTORS)[number]>(
  MODELING_ACTION_DESCRIPTORS.map((entry) => [entry.op, entry]),
)

function asRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as JsonRecord
}

function schemaOf(map: unknown, op: string): JsonRecord {
  return asRecord(asRecord(map)[op])
}

function requiredParams(action: Action): string[] {
  return Object.entries(action.parameters)
    .filter(([, param]) => param.required)
    .map(([name]) => name)
    .sort()
}

function valueFor(param: Param): unknown {
  if (Object.hasOwn(param, 'const')) return param.const
  switch (param.type) {
    case 'id':
      return 'item-1'
    case 'text':
      return 'text'
    case 'bool':
      return true
    case 'index':
      return 0
    case 'revision':
      return 1
    case 'length_mm':
      return 1.5
    case 'angle_deg':
      return 30
    case 'segments':
      return 2
    case 'view':
      return 'evaluated'
    case 'persistence':
      return 'keep_live'
    case 'resource':
      return { id: UUID, kind: 'object', revision: 1, generation: 0 }
    case 'targets':
      return [{ id: UUID, kind: 'object', revision: 1, generation: 0 }]
    case 'boolean_operation':
      return 'difference'
    case 'task_requirements':
      return {
        goal: 'g',
        constraints: 'c',
        delivery: 'd',
        acceptance: 'a',
        parameters: 'p',
        budgets: [],
      }
    case 'evidence':
      return {
        id: 'ev-1',
        kind: 'observation',
        reference: 'obs-1',
        content_sha256: SHA,
        revision_vector: [{ id: UUID, kind: 'object', revision: 1, generation: 0 }],
        rule_version: 'rules-v1',
        coverage: 'complete',
      }
    case 'evidence_ids':
      return ['ev-1']
    case 'progress':
      return 'in_progress'
    case 'budgets':
      return []
    case 'gn_number':
      return 1.5
    case 'gn_socket':
      return 'NodeSocketFloat'
    case 'gn_direction':
      return 'INPUT'
    case 'effect_kind':
      return 'bevel'
    case 'subdivision_type':
      return 'catmull_clark'
    case 'lower_axis':
      return 'x'
    case 'upper_axis':
      return 'X'
    case 'effect_axes':
      return ['x']
    case 'pair_data':
      return [1, 2]
    case 'point_data':
      return [0, 0, 0]
    case 'effect_options':
      return {}
    case 'profile_data':
      return [
        [0, 0],
        [1, 0],
        [1, 1],
      ]
    case 'ring_data':
      return [
        [0, 0, 0],
        [1, 0, 0],
        [1, 1, 0],
      ]
    case 'rings_data':
      return [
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
      ]
    case 'section_data':
      return {
        at: 0,
        points: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
      }
    case 'sections_data':
      return [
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
      ]
    case 'hole_item':
      return { center: [0, 0, 0], axis: 'X', r: 1.5, length: 10 }
    case 'holes_data':
      return [{ center: [0, 0, 0], axis: 'X', r: 1.5, length: 10 }]
    case 'slot_data':
      return [
        [0, 0],
        [1, 0],
        [1, 1],
      ]
    case 'slots_data':
      return [
        [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
      ]
    case 'solver_mode':
      return 'exact'
    case 'join_targets':
      return [
        { id: UUID, kind: 'object', revision: 1, generation: 0 },
        { id: '22222222-3333-4444-8555-666666666666', kind: 'object', revision: 1, generation: 0 },
      ]
    case 'repair_action':
      return 'merge_doubles'
    case 'repair_list':
      return ['merge_doubles']
    case 'decimate_mode':
      return 'COLLAPSE'
    case 'remesh_mode':
      return 'voxel'
    case 'brush_kind':
      return 'draw'
    case 'brush_falloff':
      return 'smooth'
    case 'stroke_points':
      return [[0, 0, 0]]
    case 'stroke_symmetry':
      return []
    case 'sculpt_stroke':
      return { points: [[0, 0, 0]], radius: 1 }
    case 'sculpt_strokes':
      return [{ points: [[0, 0, 0]], radius: 1 }]
    case 'formula_input':
      return { input: 'bounded' }
    default:
      throw new Error('unmapped parameter type ' + param.type)
  }
}

function sampleFor(action: Action): JsonRecord {
  const sample: JsonRecord = {}
  for (const [name, param] of Object.entries(action.parameters)) {
    if (param.required) sample[name] = valueFor(param)
    else if (action.op === 'modeling_bevel_set' && name === 'width_mm')
      sample[name] = valueFor(param)
    else if (action.op === 'modeling_mesh_decimate' && name === 'ratio')
      sample[name] = valueFor(param)
  }
  return sample
}

function nestedKeys(schema: JsonRecord): string[] {
  return Object.keys(asRecord(schema.properties)).sort()
}

async function pythonModelingActions(): Promise<JsonRecord> {
  const rendered = await render(DEFAULT_ROOT)
  const files = new Map<string, string>(
    rendered.files.map(({ file, content }: { file: string; content: string }) => [file, content]),
  )
  const registry = files.get('blender/python/dsh_blender_runtime/generated/registry.py')
  if (!registry) throw new Error('missing rendered python registry')
  const raw = registry.split('\nMODELING_ACTIONS = ')[1]
  if (!raw) throw new Error('missing MODELING_ACTIONS')
  return asRecord(JSON.parse(raw))
}

describe('4.10 first kernel ops surface', () => {
  it('keeps the 17 initial and 11 graph slices exact while projecting the appended evaluation and base-primitive actions', async () => {
    expect(source.version).toBe(1)
    expect(source.status).toBe('declaration-only')
    expect(source.owner).toBe('I')
    expect(source.tool).toBe('blender_op')
    expect(source.prefix).toBe('modeling_')
    expect(FROZEN).toHaveLength(17)
    expect(GRAPH_P).toHaveLength(11)
    expect(FULL_P).toHaveLength(21)
    expect(FINAL_P).toHaveLength(22)
    expect(SCENE_P).toHaveLength(26)
    expect(COMPUTE_C).toHaveLength(6)
    expect(EXPANDED_P).toHaveLength(48)
    expect(EXPANDED_UNION).toHaveLength(62)
    expect(source.actions.slice(0, 30).map((action) => action.op)).toEqual([...FINAL_UNION])
    expect(source.actions.map((action) => action.op)).toEqual([...EXPANDED_UNION])
    expect(source.actions.slice(0, 17).map((action) => action.op)).toEqual([...FROZEN])
    expect(source.actions.slice(17, 28).map((action) => action.op)).toEqual([...GRAPH_P])
    expect(source.actions.slice(28, 29).map((action) => action.op)).toEqual([EVALUATE])
    expect(source.actions.slice(29, 30).map((action) => action.op)).toEqual([BOX_CREATE])
    expect(source.actions.slice(30, 56).map((action) => action.op)).toEqual([...SCENE_P])
    expect(source.actions.slice(56).map((action) => action.op)).toEqual([...COMPUTE_C])
    expect(generation.source.counts).toEqual({
      total: 62,
      hostLocal: 8,
      blenderSession: 48,
      pureCompute: 6,
    })
    expect(generation.source.status).toBe('declaration-only')
    expect(generation.source.tool).toBe('blender_op')
    expect(generation.exports).toMatchObject({
      actionEnum: 'MODELING_ACTION_ENUM',
      actionSchemas: 'MODELING_ACTION_SCHEMAS',
      validation: 'MODELING_ACTION_VALIDATION',
      errorCatalog: 'MODELING_ERROR_CATALOG',
      catalog: 'MODELING_CATALOG',
      opPolicy: 'MODELING_OP_POLICY',
      pythonActions: 'MODELING_ACTIONS',
    })

    expect([...MODELING_ACTION_ENUM]).toEqual([...EXPANDED_UNION])
    expect(MODELING_ACTION_ENUM.slice(0, 30)).toEqual([...FINAL_UNION])
    expect(MODELING_ACTION_ENUM.slice(0, 17)).toEqual([...FROZEN])
    expect(MODELING_ACTION_ENUM.slice(17, 28)).toEqual([...GRAPH_P])
    expect(MODELING_ACTION_ENUM.slice(28, 29)).toEqual([EVALUATE])
    expect(MODELING_ACTION_ENUM.slice(29, 30)).toEqual([BOX_CREATE])
    expect(MODELING_ACTION_ENUM.slice(30, 56)).toEqual([...SCENE_P])
    expect(MODELING_ACTION_ENUM.slice(56)).toEqual([...COMPUTE_C])
    expect(MODELING_ACTION_DESCRIPTORS.map((entry) => entry.op)).toEqual([...EXPANDED_UNION])
    expect(MODELING_ACTION_DESCRIPTORS.slice(0, 30).map((entry) => entry.op)).toEqual([
      ...FINAL_UNION,
    ])
    expect(MODELING_ACTION_DESCRIPTORS.slice(0, 17).map((entry) => entry.op)).toEqual([...FROZEN])
    expect(MODELING_ACTION_DESCRIPTORS.slice(17, 28).map((entry) => entry.op)).toEqual([...GRAPH_P])
    expect(MODELING_ACTION_DESCRIPTORS.slice(28, 29).map((entry) => entry.op)).toEqual([EVALUATE])
    expect(MODELING_ACTION_DESCRIPTORS.slice(29, 30).map((entry) => entry.op)).toEqual([BOX_CREATE])
    expect(MODELING_ACTION_DESCRIPTORS.slice(30, 56).map((entry) => entry.op)).toEqual([...SCENE_P])
    expect(MODELING_ACTION_DESCRIPTORS.slice(56).map((entry) => entry.op)).toEqual([...COMPUTE_C])
    expect(Object.keys(MODELING_OP_POLICY)).toEqual([...EXPANDED_UNION])
    expect(MODELING_CATALOG.map((entry) => entry.op)).toEqual([...EXPANDED_UNION])
    expect(Object.keys(MODELING_ACTION_SCHEMAS)).toEqual([...EXPANDED_UNION])
    expect(Object.keys(MODELING_ACTION_VALIDATION)).toEqual([...EXPANDED_UNION])

    for (const action of source.actions) {
      const descriptor = descriptors.get(action.op)
      expect(descriptor, action.op).toBeDefined()
      expect(descriptor).toEqual({
        op: action.op,
        owner: action.owner,
        tier: action.tier,
        effect: action.effect,
        roles: action.roles,
        summary: action.summary,
        errors: action.errors,
        status: source.status,
      })
      expect(MODELING_OP_POLICY[action.op as keyof typeof MODELING_OP_POLICY]).toEqual({
        owner: action.owner,
        tier: action.tier,
        effect: action.effect,
        roles: action.roles,
        status: source.status,
        ...(action.requireOneOf ? { requireOneOf: action.requireOneOf } : {}),
        ...(action.requiresWhenConsuming
          ? { requiresWhenConsuming: action.requiresWhenConsuming }
          : {}),
      })
    }
    expect(JSON.stringify(MODELING_CATALOG)).toBe(JSON.stringify(MODELING_ACTION_DESCRIPTORS))

    const host = source.actions.filter((action) => action.owner === 'H')
    const kernel = source.actions.filter((action) => action.owner === 'P')
    const compute = source.actions.filter((action) => action.owner === 'C')
    expect(host.map((action) => action.op)).toEqual([...FROZEN_H])
    expect(kernel.map((action) => action.op)).toEqual([...EXPANDED_P])
    expect(compute.map((action) => action.op)).toEqual([...COMPUTE_C])
    expect(kernel.slice(0, 9).map((action) => action.op)).toEqual([...FROZEN_P])
    expect(kernel.slice(9, 20).map((action) => action.op)).toEqual([...GRAPH_P])
    expect(kernel.slice(20, 21).map((action) => action.op)).toEqual([EVALUATE])
    expect(kernel.slice(21, 22).map((action) => action.op)).toEqual([BOX_CREATE])
    expect(kernel.slice(22).map((action) => action.op)).toEqual([...SCENE_P])
    expect(ALL_WRITE).toEqual([...P_WRITE, ...GRAPH_WRITE])
    expect(FULL_WRITE).toEqual(ALL_WRITE)
    expect(FINAL_WRITE).toEqual([...ALL_WRITE, BOX_CREATE])
    expect(EXPANDED_WRITE).toEqual([
      ...FINAL_WRITE,
      ...SCENE_P.filter((op) => op !== 'modeling_effect_list'),
    ])
    expect(host.every((action) => action.tier === 'host-local')).toBe(true)
    expect(kernel.every((action) => action.tier === 'blender-session')).toBe(true)
    expect(
      compute.every(
        (action) =>
          action.tier === 'pure-compute' &&
          action.effect === 'read' &&
          action.roles.join(',') === 'main,sub',
      ),
    ).toBe(true)
    expect(kernel.filter((action) => action.effect === 'read').map((action) => action.op)).toEqual([
      ...EXPANDED_READ,
    ])
    expect(kernel.filter((action) => action.effect === 'write').map((action) => action.op)).toEqual(
      EXPANDED_WRITE,
    )
    expect(
      kernel.every((action) => action.roles.includes('main') && action.roles.includes('sub')),
    ).toBe(true)

    const pythonActions = await pythonModelingActions()
    expect(Object.keys(pythonActions)).toEqual([...EXPANDED_P])
    expect(Object.keys(pythonActions).slice(0, 9)).toEqual([...FROZEN_P])
    expect(Object.keys(pythonActions).slice(9, 20)).toEqual([...GRAPH_P])
    expect(Object.keys(pythonActions).slice(20, 21)).toEqual([EVALUATE])
    expect(Object.keys(pythonActions).slice(21, 22)).toEqual([BOX_CREATE])
    expect(Object.keys(pythonActions).slice(22)).toEqual([...SCENE_P])
    for (const op of EXPANDED_P) {
      expect(pythonActions[op]).toEqual(descriptors.get(op))
    }
    for (const op of COMPUTE_C) expect(Object.hasOwn(pythonActions, op), op).toBe(false)
    for (const op of [...FROZEN_H, ...EXPANDED_P, ...COMPUTE_C]) {
      expect(PLAN_HOST_LOCAL_OPS).not.toContain(op)
      expect(PLAN_SESSION_FREE_OPS).not.toContain(op)
      expect(opPolicySource.readOnlyOps).not.toContain(op)
      expect(opPolicySource.hostLocalOps).not.toContain(op)
      expect(opPolicySource.sessionReadOps).not.toContain(op)
      expect(opPolicySource.sessionFreeOps).not.toContain(op)
    }
  })

  it('matches every generated schema and validation rule to the source parameter declarations', () => {
    const types = source.types as Record<string, unknown>
    const expectedTypes: Record<string, string> = {
      id: 'string',
      text: 'string',
      bool: 'boolean',
      index: 'integer',
      revision: 'integer',
      length_mm: 'number',
      angle_deg: 'number',
      segments: 'integer',
      view: 'string',
      persistence: 'string',
      resource: 'object',
      targets: 'array',
      boolean_operation: 'string',
      task_requirements: 'object',
      evidence: 'object',
      evidence_ids: 'array',
      progress: 'string',
      budgets: 'array',
      gn_number: 'number',
      gn_socket: 'string',
      gn_direction: 'string',
      effect_kind: 'string',
      subdivision_type: 'string',
      lower_axis: 'string',
      upper_axis: 'string',
      effect_axes: 'array',
      pair_data: 'array',
      point_data: 'array',
      effect_options: 'object',
      profile_data: 'array',
      ring_data: 'array',
      rings_data: 'array',
      section_data: 'object',
      sections_data: 'array',
      hole_item: 'object',
      holes_data: 'array',
      slot_data: 'array',
      slots_data: 'array',
      solver_mode: 'string',
      join_targets: 'array',
      repair_action: 'string',
      repair_list: 'array',
      decimate_mode: 'string',
      remesh_mode: 'string',
      brush_kind: 'string',
      brush_falloff: 'string',
      stroke_points: 'array',
      stroke_symmetry: 'array',
      sculpt_stroke: 'object',
      sculpt_strokes: 'array',
      formula_input: 'object',
    }
    for (const action of source.actions) {
      const sdk = schemaOf(MODELING_ACTION_SCHEMAS, action.op)
      const validation = schemaOf(MODELING_ACTION_VALIDATION, action.op)
      expect(
        () => assertSupportedJsonSchema(sdk as JsonSchemaNode),
        action.op + ' sdk',
      ).not.toThrow()
      expect(sdk.type, action.op).toBe('object')
      expect(validation.type, action.op).toBe('object')
      expect(sdk.additionalProperties, action.op).toBe(false)
      expect(validation.additionalProperties, action.op).toBe(false)
      expect(Object.keys(asRecord(sdk.properties)).sort(), action.op).toEqual(
        Object.keys(action.parameters).sort(),
      )
      expect(Object.keys(asRecord(validation.properties)).sort(), action.op).toEqual(
        Object.keys(action.parameters).sort(),
      )
      expect([...(asRecord(sdk).required as string[])].sort(), action.op).toEqual(
        requiredParams(action),
      )
      expect([...(asRecord(validation).required as string[])].sort(), action.op).toEqual(
        requiredParams(action),
      )

      const sdkProps = asRecord(sdk.properties)
      const validationProps = asRecord(validation.properties)
      for (const [name, param] of Object.entries(action.parameters)) {
        const prop = asRecord(sdkProps[name])
        const strict = asRecord(validationProps[name])
        expect(prop.type, action.op + '.' + name).toBe(expectedTypes[param.type])
        expect(strict.type, action.op + '.' + name).toBe(expectedTypes[param.type])
        if (
          !Object.hasOwn(param, 'const') &&
          [
            'view',
            'persistence',
            'progress',
            'boolean_operation',
            'gn_socket',
            'gn_direction',
            'effect_kind',
            'subdivision_type',
            'lower_axis',
            'upper_axis',
            'solver_mode',
            'repair_action',
            'decimate_mode',
            'remesh_mode',
            'brush_kind',
            'brush_falloff',
          ].includes(param.type)
        ) {
          expect(prop.enum, action.op + '.' + name).toEqual(types[param.type])
          expect(strict.enum, action.op + '.' + name).toEqual(types[param.type])
        }
        if (Object.hasOwn(param, 'const')) {
          expect(prop.const, action.op + '.' + name).toBe(param.const)
          expect(strict.const, action.op + '.' + name).toBe(param.const)
        }
        if (Object.hasOwn(param, 'default')) {
          expect(prop.default, action.op + '.' + name).toBe(param.default)
          expect(strict.default, action.op + '.' + name).toBe(param.default)
        }
        if (param.type === 'resource' || param.type === 'targets') {
          const resource = param.type === 'targets' ? asRecord(asRecord(prop.items)) : prop
          const resourceTypes = types.resource as Record<string, unknown>
          expect(nestedKeys(resource), action.op + '.' + name).toEqual(
            Object.keys(resourceTypes).sort(),
          )
          expect([...(resource.required as string[])].sort()).toEqual(
            Object.keys(resourceTypes).sort(),
          )
          expect(asRecord(asRecord(resource.properties).kind).enum).toEqual(
            resourceTypes.kind as string[],
          )
        }
        if (
          param.type === 'task_requirements' ||
          param.type === 'evidence' ||
          param.type === 'budgets'
        ) {
          const object = param.type === 'budgets' ? asRecord(prop.items) : prop
          const expected = types[param.type] as Record<string, unknown>
          expect(nestedKeys(object), action.op + '.' + name).toEqual(Object.keys(expected).sort())
          expect([...(object.required as string[])].sort()).toEqual(Object.keys(expected).sort())
        }
        const typeDefinition = types[param.type]
        if (param.type === 'formula_input') {
          expect(prop, action.op + '.' + name).toEqual({
            type: 'object',
            additionalProperties: true,
          })
          expect(strict, action.op + '.' + name).toEqual({
            type: 'object',
            additionalProperties: true,
          })
        }
        if (param.type === 'effect_options' || param.type === 'sculpt_stroke') {
          const descriptor = typeDefinition as {
            $fields: Record<string, string>
            required: string[]
          }
          expect(prop.additionalProperties, action.op + '.' + name).toBe(false)
          expect(strict.additionalProperties, action.op + '.' + name).toBe(false)
          expect(nestedKeys(strict), action.op + '.' + name).toEqual(
            Object.keys(descriptor.$fields).sort(),
          )
          expect([...(strict.required as string[])].sort(), action.op + '.' + name).toEqual(
            [...descriptor.required].sort(),
          )
          expect([...(prop.required as string[])].sort(), action.op + '.' + name).toEqual(
            [...descriptor.required].sort(),
          )
          const strictProps = asRecord(strict.properties)
          for (const [field, fieldType] of Object.entries(descriptor.$fields)) {
            expect(asRecord(strictProps[field]).type, action.op + '.' + name + '.' + field).toBe(
              expectedTypes[fieldType],
            )
          }
        }
        if (
          typeDefinition &&
          typeof typeDefinition === 'object' &&
          Object.hasOwn(typeDefinition, '$array')
        ) {
          const descriptor = typeDefinition as {
            $array: string
            minItems: number
            maxItems?: number
            uniqueItems?: boolean
          }
          expect(strict.type, action.op + '.' + name).toBe('array')
          expect(strict.minItems, action.op + '.' + name).toBe(descriptor.minItems)
          if (descriptor.maxItems !== undefined)
            expect(strict.maxItems, action.op + '.' + name).toBe(descriptor.maxItems)
          if (descriptor.uniqueItems) expect(strict.uniqueItems, action.op + '.' + name).toBe(true)
          expect(asRecord(strict.items).type, action.op + '.' + name).toBe(
            expectedTypes[descriptor.$array],
          )
          expect(asRecord(prop.items).type, action.op + '.' + name).toBe(
            expectedTypes[descriptor.$array],
          )
        }
      }

      const sample = sampleFor(action)
      expect(
        validateJsonSchemaValue(sdk as JsonSchemaNode, sample),
        action.op + ' sdk sample',
      ).toEqual([])
      expect(
        validateJsonSchemaValue(validation as JsonSchemaNode, sample),
        action.op + ' strict sample',
      ).toEqual([])
      for (const required of requiredParams(action)) {
        const missing = { ...sample }
        delete missing[required]
        expect(
          validateJsonSchemaValue(sdk as JsonSchemaNode, missing).length,
          action.op + ' missing ' + required,
        ).toBeGreaterThan(0)
      }
      expect(
        validateJsonSchemaValue(sdk as JsonSchemaNode, { ...sample, unexpected: true }).length,
        action.op + ' unknown field',
      ).toBeGreaterThan(0)
    }
    const boundedTypes = Object.entries(types).filter(
      ([, value]) => value === 'bounded data object',
    )
    expect(boundedTypes.map(([name]) => name)).toEqual(['formula_input'])
    const boundedParams = source.actions.flatMap((action) =>
      Object.entries(action.parameters)
        .filter(([, param]) => param.type === 'formula_input')
        .map(([name]) => action.op + '.' + name),
    )
    expect(boundedParams.sort()).toEqual([
      'modeling_shape_draft_check.record',
      'modeling_surface_mesh_data.spec',
      'modeling_surface_spec_normalize.spec',
    ])
  })

  it('aligns the runtime dispatcher registry and error ownership with the frozen policy', () => {
    const existing = new Set<string>(MODELING_ERROR_CATALOG.existing)
    const domain = MODELING_ERROR_CATALOG.domain as Record<string, { owner: string }>
    expect(MODELING_ERROR_CATALOG).toEqual(source.errors)
    expect(Object.keys(domain).sort()).toEqual(Object.keys(source.errors.domain).sort())
    expect(
      Object.keys(domain)
        .filter((code) => !code.startsWith('modeling_'))
        .sort(),
    ).toEqual(['input_is_linked', 'out_of_range'])
    for (const [code, entry] of Object.entries(source.errors.domain)) {
      expect(domain[code], code).toBeDefined()
      expect(domain[code].owner, code).toBe(entry.owner)
    }
    for (const action of source.actions) {
      for (const code of action.errors) {
        expect(
          existing.has(code) || Object.hasOwn(domain, code),
          action.op + ' error ' + code,
        ).toBe(true)
        if (Object.hasOwn(domain, code)) {
          expect(domain[code].owner, action.op + ' error owner ' + code).toBe(action.owner)
        }
      }
    }

    const readPayload = (op: string) => ({
      modeling: { version: 1, op, input: {} },
      sessionId: 'sess-1',
      instanceId: 'inst-1',
    })
    const writePayload = (op: string) => ({
      ...readPayload(op),
      py: true,
      write_scope: 'exclusive',
    })
    for (const op of EXPANDED_P) {
      const effect = descriptors.get(op)?.effect
      const plan = validateModelingRequest(readPayload(op), 'plan')
      const act = validateModelingRequest(writePayload(op), 'act')
      if (effect === 'read') {
        expect(plan, op + ' plan').toMatchObject({ ok: true })
        expect(act, op + ' act').toMatchObject({ ok: false, code: 'unsupported' })
      } else {
        expect(plan, op + ' plan').toMatchObject({ ok: false, code: 'unsupported' })
        expect(act, op + ' act').toMatchObject({ ok: true })
      }
      expect(validateModelingRequest(readPayload(op), 'act'), op + ' read on act').toMatchObject({
        ok: false,
        code: 'invalid_params',
      })
      expect(
        validateModelingRequest(writePayload(op), 'plan'),
        op + ' write on plan',
      ).toMatchObject({
        ok: false,
        code: 'invalid_params',
      })
    }
    for (const op of COMPUTE_C) {
      expect(descriptors.get(op), op).toMatchObject({
        op,
        owner: 'C',
        tier: 'pure-compute',
        effect: 'read',
        roles: ['main', 'sub'],
      })
      expect(validateModelingRequest(readPayload(op), 'plan'), op + ' C plan').toMatchObject({
        ok: false,
        code: 'unsupported',
      })
      expect(validateModelingRequest(writePayload(op), 'act'), op + ' C act').toMatchObject({
        ok: false,
        code: 'unsupported',
      })
      expect(validateModelingRequest(readPayload(op), 'act'), op + ' C read on act').toMatchObject({
        ok: false,
        code: 'invalid_params',
      })
      expect(
        validateModelingRequest(writePayload(op), 'plan'),
        op + ' C write on plan',
      ).toMatchObject({
        ok: false,
        code: 'invalid_params',
      })
    }
    for (const op of FROZEN_H) {
      expect(validateModelingRequest(readPayload(op), 'plan'), op + ' H plan').toMatchObject({
        ok: false,
        code: 'unsupported',
      })
      expect(validateModelingRequest(writePayload(op), 'act'), op + ' H act').toMatchObject({
        ok: false,
        code: 'unsupported',
      })
    }
  })

  it('keeps the six-tool contract count and generated tool surface unchanged', () => {
    expect(TOOL_NAMES).toHaveLength(6)
    expect([...TOOL_NAMES].sort()).toEqual([...SIX_TOOLS])
    expect([...capability.tools].sort()).toEqual([...SIX_TOOLS])
    expect(capability.tools_count).toBe(6)
    expect(publicContract.tools).toBe(6)
    expect([...publicContract.toolNames].sort()).toEqual([...SIX_TOOLS])
    expect(Object.keys(TOOL_ACTION_SETS).sort()).toEqual([...SIX_TOOLS])
    expect(Object.keys(publicContract.toolActions).sort()).toEqual([...SIX_TOOLS])
    expect(toolsSource.tools.map((tool) => tool.name).sort()).toEqual([...SIX_TOOLS])
    expect(toolsSource.tools).toHaveLength(6)
    for (const tool of toolsSource.tools) {
      expect([...TOOL_ACTION_SETS[tool.name as keyof typeof TOOL_ACTION_SETS]]).toEqual(
        tool.actions,
      )
      expect(publicContract.toolActions[tool.name]).toEqual(tool.actions)
    }
  })

  it('projects the exact initial seventeen plus eleven graph actions as one generated union', async () => {
    expect(FROZEN).toHaveLength(17)
    expect(GRAPH_P).toHaveLength(11)
    expect(ALL_P).toHaveLength(20)
    expect(FULL_P).toHaveLength(21)
    expect(FINAL_P).toHaveLength(22)
    expect(UNION).toHaveLength(28)
    expect(FULL_UNION).toHaveLength(29)
    expect(FINAL_UNION).toHaveLength(30)
    expect(SCENE_P).toHaveLength(26)
    expect(COMPUTE_C).toHaveLength(6)
    expect(EXPANDED_P).toHaveLength(48)
    expect(EXPANDED_UNION).toHaveLength(62)
    expect(source.actions.slice(0, 30).map((action) => action.op)).toEqual([...FINAL_UNION])
    expect(source.actions.map((action) => action.op)).toEqual([...EXPANDED_UNION])
    expect(source.actions.slice(0, 17).map((action) => action.op)).toEqual([...FROZEN])
    expect(source.actions.slice(17, 28).map((action) => action.op)).toEqual([...GRAPH_P])
    expect(source.actions.slice(28, 29).map((action) => action.op)).toEqual([EVALUATE])
    expect(source.actions.slice(29, 30).map((action) => action.op)).toEqual([BOX_CREATE])
    expect(source.actions.slice(30, 56).map((action) => action.op)).toEqual([...SCENE_P])
    expect(source.actions.slice(56).map((action) => action.op)).toEqual([...COMPUTE_C])
    expect(generation.source.counts).toEqual({
      total: 62,
      hostLocal: 8,
      blenderSession: 48,
      pureCompute: 6,
    })
    expect([...MODELING_ACTION_ENUM]).toEqual([...EXPANDED_UNION])
    expect(MODELING_ACTION_ENUM.slice(0, 30)).toEqual([...FINAL_UNION])
    expect(MODELING_ACTION_ENUM.slice(0, 17)).toEqual([...FROZEN])
    expect(MODELING_ACTION_ENUM.slice(17, 28)).toEqual([...GRAPH_P])
    expect(MODELING_ACTION_ENUM.slice(28, 29)).toEqual([EVALUATE])
    expect(MODELING_ACTION_ENUM.slice(29, 30)).toEqual([BOX_CREATE])
    expect(MODELING_ACTION_ENUM.slice(30, 56)).toEqual([...SCENE_P])
    expect(MODELING_ACTION_ENUM.slice(56)).toEqual([...COMPUTE_C])
    expect(MODELING_ACTION_DESCRIPTORS.map((entry) => entry.op)).toEqual([...EXPANDED_UNION])
    expect(Object.keys(MODELING_OP_POLICY)).toEqual([...EXPANDED_UNION])
    expect(MODELING_CATALOG.map((entry) => entry.op)).toEqual([...EXPANDED_UNION])
    expect(Object.keys(MODELING_ACTION_SCHEMAS)).toEqual([...EXPANDED_UNION])
    expect(Object.keys(MODELING_ACTION_VALIDATION)).toEqual([...EXPANDED_UNION])
    const graph = source.actions.slice(17, 28)
    expect(graph.every((action) => action.owner === 'P')).toBe(true)
    expect(graph.every((action) => action.tier === 'blender-session')).toBe(true)
    expect(graph.every((action) => action.roles.join(',') === 'main,sub')).toBe(true)
    expect(graph.filter((action) => action.effect === 'read').map((action) => action.op)).toEqual([
      ...GRAPH_READ,
    ])
    expect(graph.filter((action) => action.effect === 'write').map((action) => action.op)).toEqual(
      GRAPH_WRITE,
    )
    const pythonActions = await pythonModelingActions()
    expect(Object.keys(pythonActions)).toEqual([...EXPANDED_P])
    expect(Object.keys(pythonActions).slice(0, 9)).toEqual([...FROZEN_P])
    expect(Object.keys(pythonActions).slice(9, 20)).toEqual([...GRAPH_P])
    expect(Object.keys(pythonActions).slice(20, 21)).toEqual([EVALUATE])
    expect(Object.keys(pythonActions).slice(21, 22)).toEqual([BOX_CREATE])
    expect(Object.keys(pythonActions).slice(22)).toEqual([...SCENE_P])
    for (const op of EXPANDED_P) expect(pythonActions[op]).toEqual(descriptors.get(op))
    for (const op of COMPUTE_C) expect(Object.hasOwn(pythonActions, op), op).toBe(false)
    const resource = { id: UUID, kind: 'object', revision: 1, generation: 0 }
    const tree = { id: UUID, kind: 'node_tree', revision: 1, generation: 0 }
    const samples: Record<string, JsonRecord> = {
      modeling_gn_catalog: { query: 'Grid' },
      modeling_gn_inspect: { target: tree, node: 'n1' },
      modeling_gn_sample: { target: resource, tree },
      modeling_gn_create: { target: resource, name: 'Geometry' },
      modeling_gn_add: { target: tree, node_type: 'GeometryNodeMeshGrid', shared: false },
      modeling_gn_property: {
        target: tree,
        node: 'n1',
        property: 'operation',
        choice: 'ADD',
        shared: true,
      },
      modeling_gn_default: {
        target: tree,
        node: 'n1',
        socket: 'Value',
        value: -0.5,
        shared: false,
      },
      modeling_gn_connect: {
        target: tree,
        source: 'n1:output:Mesh',
        destination: 'n2:input:Geometry',
        shared: false,
      },
      modeling_gn_expose: {
        target: tree,
        name: 'Height',
        socket_type: 'NodeSocketFloat',
        direction: 'INPUT',
        default_value: 0,
        minimum: -1,
        maximum: 2,
        shared: false,
      },
      modeling_gn_attach: { target: resource, tree },
      modeling_gn_value: { target: resource, tree, identifier: 'c1', value: -0.25 },
    }
    for (const op of GRAPH_P) {
      const sample = samples[op]
      expect(
        validateJsonSchemaValue(schemaOf(MODELING_ACTION_SCHEMAS, op) as JsonSchemaNode, sample),
        op,
      ).toEqual([])
      expect(
        validateJsonSchemaValue(schemaOf(MODELING_ACTION_VALIDATION, op) as JsonSchemaNode, sample),
        op,
      ).toEqual([])
      expect(
        validateJsonSchemaValue(schemaOf(MODELING_ACTION_SCHEMAS, op) as JsonSchemaNode, {
          ...sample,
          caller: 'main',
        }).length,
        op + ' caller',
      ).toBeGreaterThan(0)
    }
  })

  it('appends the single read-only evaluation action before the base primitive for 30 total and 22 P actions', async () => {
    expect(FROZEN).toHaveLength(17)
    expect(GRAPH_P).toHaveLength(11)
    expect(ALL_P).toHaveLength(20)
    expect(FULL_P).toHaveLength(21)
    expect(FINAL_P).toHaveLength(22)
    expect(FULL_UNION).toHaveLength(29)
    expect(FINAL_UNION).toHaveLength(30)
    expect(SCENE_P).toHaveLength(26)
    expect(COMPUTE_C).toHaveLength(6)
    expect(EXPANDED_P).toHaveLength(48)
    expect(EXPANDED_UNION).toHaveLength(62)
    expect(source.actions.slice(0, 30).map((action) => action.op)).toEqual([...FINAL_UNION])
    expect(source.actions.map((action) => action.op)).toEqual([...EXPANDED_UNION])
    expect(source.actions.slice(0, 17).map((action) => action.op)).toEqual([...FROZEN])
    expect(source.actions.slice(17, 28).map((action) => action.op)).toEqual([...GRAPH_P])
    expect(source.actions.slice(28, 29).map((action) => action.op)).toEqual([EVALUATE])
    expect(source.actions.slice(29, 30).map((action) => action.op)).toEqual([BOX_CREATE])
    expect(source.actions.slice(30, 56).map((action) => action.op)).toEqual([...SCENE_P])
    expect(source.actions.slice(56).map((action) => action.op)).toEqual([...COMPUTE_C])
    expect(generation.source.counts).toEqual({
      total: 62,
      hostLocal: 8,
      blenderSession: 48,
      pureCompute: 6,
    })
    expect([...MODELING_ACTION_ENUM]).toEqual([...EXPANDED_UNION])
    expect(MODELING_ACTION_ENUM.slice(0, 30)).toEqual([...FINAL_UNION])
    expect(MODELING_ACTION_ENUM.slice(0, 17)).toEqual([...FROZEN])
    expect(MODELING_ACTION_ENUM.slice(17, 28)).toEqual([...GRAPH_P])
    expect(MODELING_ACTION_ENUM.slice(28, 29)).toEqual([EVALUATE])
    expect(MODELING_ACTION_ENUM.slice(29, 30)).toEqual([BOX_CREATE])
    expect(MODELING_ACTION_ENUM.slice(30, 56)).toEqual([...SCENE_P])
    expect(MODELING_ACTION_ENUM.slice(56)).toEqual([...COMPUTE_C])
    expect(MODELING_ACTION_DESCRIPTORS.map((entry) => entry.op)).toEqual([...EXPANDED_UNION])
    expect(Object.keys(MODELING_OP_POLICY)).toEqual([...EXPANDED_UNION])
    expect(MODELING_CATALOG.map((entry) => entry.op)).toEqual([...EXPANDED_UNION])
    expect(Object.keys(MODELING_ACTION_SCHEMAS)).toEqual([...EXPANDED_UNION])
    expect(Object.keys(MODELING_ACTION_VALIDATION)).toEqual([...EXPANDED_UNION])
    const evaluate = source.actions[28]
    expect(evaluate).toMatchObject({
      op: EVALUATE,
      owner: 'P',
      tier: 'blender-session',
      effect: 'read',
      roles: ['main', 'sub'],
    })
    expect(Object.keys(evaluate.parameters)).toEqual(['target', 'task_id', 'acceptance_version'])
    const observe = source.actions.find((action) => action.op === 'modeling_observe')
    expect(observe).toBeDefined()
    expect(evaluate.errors.slice().sort()).toEqual([...(observe?.errors ?? [])].sort())
    const pythonActions = await pythonModelingActions()
    expect(Object.keys(pythonActions)).toEqual([...EXPANDED_P])
    expect(Object.keys(pythonActions).slice(0, 20)).toEqual([...ALL_P])
    expect(Object.keys(pythonActions).slice(20, 21)).toEqual([EVALUATE])
    expect(Object.keys(pythonActions).slice(21, 22)).toEqual([BOX_CREATE])
    expect(Object.keys(pythonActions).slice(22)).toEqual([...SCENE_P])
    expect(pythonActions[EVALUATE]).toEqual(descriptors.get(EVALUATE))
    expect(pythonActions[BOX_CREATE]).toEqual(descriptors.get(BOX_CREATE))
    const target = { id: UUID, kind: 'object', revision: 1, generation: 0 }
    const sample = { target, task_id: 'task-1', acceptance_version: 1 }
    const schema = schemaOf(MODELING_ACTION_SCHEMAS, EVALUATE) as JsonSchemaNode
    const validation = schemaOf(MODELING_ACTION_VALIDATION, EVALUATE) as JsonSchemaNode
    expect(validateJsonSchemaValue(schema, sample)).toEqual([])
    expect(validateJsonSchemaValue(validation, sample)).toEqual([])
    expect(
      validateJsonSchemaValue(schema, { ...sample, conclusion: 'pass' }).length,
      'caller-supplied evaluation outcome',
    ).toBeGreaterThan(0)
    expect(
      validateJsonSchemaValue(schema, { target, task_id: 'task-1' }).length,
      'missing acceptance_version',
    ).toBeGreaterThan(0)
    expect(
      validateJsonSchemaValue(schema, { ...sample, target: { ...target, id: 1 } }).length,
      'invalid resource',
    ).toBeGreaterThan(0)
  })

  it('appends the single base-primitive creation action with ordered parameters, defaults and bevel_add errors', async () => {
    expect(FROZEN).toHaveLength(17)
    expect(GRAPH_P).toHaveLength(11)
    expect(ALL_P).toHaveLength(20)
    expect(FULL_P).toHaveLength(21)
    expect(FINAL_P).toHaveLength(22)
    expect(FINAL_UNION).toHaveLength(30)
    expect(SCENE_P).toHaveLength(26)
    expect(COMPUTE_C).toHaveLength(6)
    expect(EXPANDED_P).toHaveLength(48)
    expect(EXPANDED_UNION).toHaveLength(62)
    expect(source.actions.slice(0, 30).map((action) => action.op)).toEqual([...FINAL_UNION])
    expect(source.actions.slice(30, 56).map((action) => action.op)).toEqual([...SCENE_P])
    expect(source.actions.slice(56).map((action) => action.op)).toEqual([...COMPUTE_C])
    expect(source.actions.map((action) => action.op)).toEqual([...EXPANDED_UNION])
    const box = source.actions[29]
    expect(Object.keys(box)).toEqual([
      'op',
      'owner',
      'tier',
      'effect',
      'roles',
      'summary',
      'parameters',
      'errors',
    ])
    expect(box).toMatchObject({
      op: BOX_CREATE,
      owner: 'P',
      tier: 'blender-session',
      effect: 'write',
      roles: ['main', 'sub'],
    })
    expect(
      Object.entries(box.parameters).map(([name, param]) => {
        return `${name}${param.required ? '' : '?'}:${param.type}`
      }),
    ).toEqual([
      'length_mm:length_mm',
      'width_mm:length_mm',
      'height_mm:length_mm',
      'x_mm?:gn_number',
      'y_mm?:gn_number',
      'z_mm?:gn_number',
      'name?:text',
      'persistence:persistence',
    ])
    expect(box.parameters.length_mm).toEqual({ type: 'length_mm', required: true })
    expect(box.parameters.width_mm).toEqual({ type: 'length_mm', required: true })
    expect(box.parameters.height_mm).toEqual({ type: 'length_mm', required: true })
    for (const name of ['x_mm', 'y_mm', 'z_mm']) {
      expect(box.parameters[name], name).toEqual({ type: 'gn_number', required: false, default: 0 })
    }
    expect(box.parameters.name).toEqual({ type: 'text', required: false })
    expect(box.parameters.persistence).toEqual({
      type: 'persistence',
      required: true,
      const: 'bake',
    })
    const bevel = source.actions.find((action) => action.op === 'modeling_bevel_add')
    expect(bevel).toBeDefined()
    expect(box.errors).toEqual(bevel?.errors)
    expect(descriptors.get(BOX_CREATE)).toEqual({
      op: BOX_CREATE,
      owner: 'P',
      tier: 'blender-session',
      effect: 'write',
      roles: ['main', 'sub'],
      summary: box.summary,
      errors: box.errors,
      status: 'declaration-only',
    })
    expect(MODELING_OP_POLICY[BOX_CREATE]).toEqual({
      owner: 'P',
      tier: 'blender-session',
      effect: 'write',
      roles: ['main', 'sub'],
      status: 'declaration-only',
    })
    const pythonActions = await pythonModelingActions()
    expect(pythonActions[BOX_CREATE]).toEqual(descriptors.get(BOX_CREATE))
    expect(PLAN_HOST_LOCAL_OPS).not.toContain(BOX_CREATE)
    expect(PLAN_SESSION_FREE_OPS).not.toContain(BOX_CREATE)
    expect(opPolicySource.readOnlyOps).not.toContain(BOX_CREATE)
    expect(opPolicySource.hostLocalOps).not.toContain(BOX_CREATE)
    expect(opPolicySource.sessionReadOps).not.toContain(BOX_CREATE)
    expect(opPolicySource.sessionFreeOps).not.toContain(BOX_CREATE)
  })

  it('matches the merged base-primitive schema and rejects incomplete, non-bake or forged payloads', () => {
    const schema = schemaOf(MODELING_ACTION_SCHEMAS, BOX_CREATE) as JsonSchemaNode
    const validation = schemaOf(MODELING_ACTION_VALIDATION, BOX_CREATE) as JsonSchemaNode
    const valid = { length_mm: 2300, width_mm: 1050, height_mm: 360, persistence: 'bake' }
    expect(validateJsonSchemaValue(schema, valid)).toEqual([])
    expect(validateJsonSchemaValue(validation, valid)).toEqual([])
    const placed = { ...valid, x_mm: -250, y_mm: 10, z_mm: 0, name: 'Body' }
    expect(validateJsonSchemaValue(schema, placed)).toEqual([])
    expect(validateJsonSchemaValue(validation, placed)).toEqual([])
    expect(validation).toMatchObject({
      additionalProperties: false,
      required: ['length_mm', 'width_mm', 'height_mm', 'persistence'],
      properties: {
        length_mm: { type: 'number', exclusiveMinimum: 0 },
        width_mm: { type: 'number', exclusiveMinimum: 0 },
        height_mm: { type: 'number', exclusiveMinimum: 0 },
        x_mm: { type: 'number', default: 0 },
        y_mm: { type: 'number', default: 0 },
        z_mm: { type: 'number', default: 0 },
        name: { type: 'string', minLength: 1 },
        persistence: { type: 'string', const: 'bake' },
      },
    })
    for (const key of ['length_mm', 'width_mm', 'height_mm', 'persistence']) {
      const missing: Record<string, unknown> = { ...valid }
      delete missing[key]
      expect(validateJsonSchemaValue(schema, missing).length, key + ' sdk').toBeGreaterThan(0)
      expect(validateJsonSchemaValue(validation, missing).length, key + ' strict').toBeGreaterThan(
        0,
      )
    }
    for (const bad of [
      { ...valid, height_mm: '360' },
      { ...valid, persistence: 'keep_live' },
      { ...valid, x_mm: '1' },
      { ...valid, owner: 'main' },
      { ...valid, scope: 'exclusive' },
      { ...valid, target: {} },
      { ...valid, caller: 'self' },
      { ...valid, extra: true },
    ]) {
      expect(validateJsonSchemaValue(schema, bad).length).toBeGreaterThan(0)
      expect(validateJsonSchemaValue(validation, bad).length).toBeGreaterThan(0)
    }
  })

  it('appends twenty-six scene P and six pure-compute C actions with exact signatures, tiers and read-only computation', () => {
    const actions = source.actions
    expect(actions).toHaveLength(62)
    expect(actions.slice(0, 30).map((action) => action.op)).toEqual([...FINAL_UNION])
    expect(actions.slice(30, 56).map((action) => action.op)).toEqual([...SCENE_P])
    expect(actions.slice(56).map((action) => action.op)).toEqual([...COMPUTE_C])
    const writeBase = [
      'invalid_params',
      'caller_identity_required',
      'scope_forbidden',
      'session_required',
      'session_not_ready',
      'unsupported',
      'scope_conflict',
      'modeling_recovery_required',
      'modeling_resource_missing',
      'modeling_revision_conflict',
    ]
    for (const action of actions.slice(30)) {
      const signature = APPENDED_SIGNATURES[action.op]
      expect(signature, action.op).toBeDefined()
      expect(
        Object.entries(action.parameters).map(([name, param]) => {
          return `${name}${param.required ? '' : '?'}:${param.type}`
        }),
        action.op + ' ordered signature',
      ).toEqual(signature === '' ? [] : signature.split(' '))
      if ((COMPUTE_C as readonly string[]).includes(action.op)) {
        expect(action, action.op).toMatchObject({
          owner: 'C',
          tier: 'pure-compute',
          effect: 'read',
          roles: ['main', 'sub'],
        })
        expect([...action.errors].sort(), action.op).toEqual(
          ['invalid_params', 'caller_identity_required', 'scope_forbidden', 'unsupported'].sort(),
        )
      } else {
        expect(action, action.op).toMatchObject({
          owner: 'P',
          tier: 'blender-session',
          effect: action.op === 'modeling_effect_list' ? 'read' : 'write',
          roles: ['main', 'sub'],
        })
        if (action.op === 'modeling_effect_list') {
          expect([...action.errors].sort(), action.op).toEqual(
            [
              'invalid_params',
              'caller_identity_required',
              'scope_forbidden',
              'session_required',
              'session_not_ready',
              'unsupported',
              'modeling_resource_missing',
              'modeling_revision_conflict',
            ].sort(),
          )
        } else {
          const expected = [
            'modeling_effect_add',
            'modeling_effect_move',
            'modeling_effect_bake',
          ].includes(action.op)
            ? [...writeBase, 'modeling_invalid_order']
            : writeBase
          expect([...action.errors].sort(), action.op).toEqual([...expected].sort())
        }
      }
    }
    expect(descriptors.get('modeling_effect_add')).toMatchObject({
      owner: 'P',
      tier: 'blender-session',
      effect: 'write',
    })
    expect(descriptors.get('modeling_effect_list')).toMatchObject({
      owner: 'P',
      tier: 'blender-session',
      effect: 'read',
    })
    expect(descriptors.get('modeling_surface_spec_normalize')).toMatchObject({
      owner: 'C',
      tier: 'pure-compute',
      effect: 'read',
    })
    expect(descriptors.get('modeling_shape_help')).toMatchObject({
      owner: 'C',
      tier: 'pure-compute',
      effect: 'read',
    })
    expect(MODELING_OP_POLICY.modeling_surface_spec_normalize).toEqual({
      owner: 'C',
      tier: 'pure-compute',
      effect: 'read',
      roles: ['main', 'sub'],
      status: 'declaration-only',
    })
    expect(MODELING_OP_POLICY.modeling_effect_list).toEqual({
      owner: 'P',
      tier: 'blender-session',
      effect: 'read',
      roles: ['main', 'sub'],
      status: 'declaration-only',
    })
  })

  it('rejects pure-compute mutation and invalid bounded descriptors through the generator parser', () => {
    const raw = fs.readFileSync(pkgPath('contracts/source/modeling.json'), 'utf8')
    const allowed = new Set(source.errors.existing)
    const model = parseModeling(raw, allowed)
    expect(model.counts).toEqual({ total: 62, hostLocal: 8, blenderSession: 48, pureCompute: 6 })
    expect(Object.keys(model.pythonActions)).toHaveLength(48)
    expect(model.validation.modeling_effect_add.properties.parameters).toMatchObject({
      additionalProperties: false,
      required: [],
    })
    expect(model.validation.modeling_loft_create.properties.rings_mm.items.items).toMatchObject({
      minItems: 3,
      maxItems: 3,
      items: { type: 'number' },
    })
    expect(model.validation.modeling_join_world_space.properties.targets).toMatchObject({
      minItems: 2,
      maxItems: 256,
      uniqueItems: true,
      items: { type: 'object', additionalProperties: false },
    })
    expect(model.validation.modeling_shape_help).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: [],
      properties: {},
    })
    expect(model.validation.modeling_surface_spec_normalize.properties.spec).toEqual({
      type: 'object',
      additionalProperties: true,
    })
    const parse = (change: (x: typeof source) => void) => {
      const copy = structuredClone(JSON.parse(raw) as typeof source)
      change(copy)
      return parseModeling(JSON.stringify(copy), allowed)
    }
    for (const patch of [
      { effect: 'write' },
      { owner: 'H', tier: 'host-local' },
      { owner: 'P', tier: 'blender-session' },
    ]) {
      const bad = structuredClone(JSON.parse(raw) as typeof source)
      Object.assign(bad.actions.at(-1) as Action, patch)
      expect(() => parseModeling(JSON.stringify(bad), allowed)).toThrow()
    }
    expect(() =>
      parse((x) => {
        const action = x.actions.find((a) => a.op === 'modeling_effect_list') as Action
        action.owner = 'C'
        action.tier = 'pure-compute'
      }),
    ).toThrow()
    expect(() =>
      parse((x) => {
        const action = x.actions.find((a) => a.op === 'modeling_shape_plan') as Action
        action.effect = 'write'
      }),
    ).toThrow()
    expect(() =>
      parse((x) => {
        const action = x.actions.find((a) => a.op === 'modeling_shape_help') as Action
        action.parameters.actor = { type: 'text', required: false }
      }),
    ).toThrow()
    expect(() =>
      parse((x) => {
        const action = x.actions.find((a) => a.op === 'modeling_effect_add') as Action
        action.parameters.parameters.type = 'not_a_type'
      }),
    ).toThrow()
    expect(() =>
      parse((x) => {
        const action = x.actions.find((a) => a.op === 'modeling_effect_add') as Action
        action.parameters.role = { type: 'text', required: false }
      }),
    ).toThrow()
    expect(() =>
      parse((x) => {
        const action = x.actions.find((a) => a.op === 'modeling_join_world_space') as Action
        action.parameters.consume_sources.const = 'yes'
      }),
    ).toThrow()
    for (const descriptor of [
      { $array: 'gn_number', minItems: 3, maxItems: 1 },
      { $array: 'missing', minItems: 1 },
      { $fields: { axis: 'text' }, required: ['owner'] },
      { $fields: { constructor: 'text' }, required: [] },
      { $array: 'gn_number', minItems: 2, open: true },
    ]) {
      expect(() =>
        parse((x) => {
          ;(x.types as Record<string, unknown>).bad_descriptor = descriptor
        }),
      ).toThrow()
    }
  })

  it('rejects forged fields and malformed nested shapes while keeping pure-compute off P routes and leases', () => {
    const strict = (op: string) => schemaOf(MODELING_ACTION_VALIDATION, op) as JsonSchemaNode
    const sdk = (op: string) => schemaOf(MODELING_ACTION_SCHEMAS, op) as JsonSchemaNode
    const resource = { id: UUID, kind: 'object', revision: 1, generation: 0 }
    const other = {
      id: '22222222-3333-4444-8555-666666666666',
      kind: 'object',
      revision: 1,
      generation: 0,
    }
    const join = { targets: [resource, other], consume_sources: true, persistence: 'bake' }
    expect(validateJsonSchemaValue(strict('modeling_join_world_space'), join)).toEqual([])
    expect(validateJsonSchemaValue(sdk('modeling_join_world_space'), join)).toEqual([])
    for (const bad of [
      { ...join, targets: 'bad' },
      { ...join, targets: [{ ...resource, kind: 'unknown' }] },
      { ...join, consume_sources: false },
      { ...join, consume_sources: 'yes' },
      { ...join, persistence: 'keep_live' },
      { ...join, owner: 'main' },
      { ...join, caller: 'self' },
    ]) {
      expect(
        validateJsonSchemaValue(strict('modeling_join_world_space'), bad).length,
      ).toBeGreaterThan(0)
    }
    expect(strict('modeling_join_world_space')).toMatchObject({
      properties: {
        targets: { type: 'array', minItems: 2, maxItems: 256, uniqueItems: true },
        consume_sources: { type: 'boolean', const: true },
        persistence: { type: 'string', const: 'bake' },
      },
    })
    const loft = {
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
    }
    expect(validateJsonSchemaValue(strict('modeling_loft_create'), loft)).toEqual([])
    expect(validateJsonSchemaValue(sdk('modeling_loft_create'), loft)).toEqual([])
    for (const bad of [
      { ...loft, rings_mm: 'bad' },
      { ...loft, persistence: 'keep_live' },
      { ...loft, owner: 'main' },
    ]) {
      expect(validateJsonSchemaValue(strict('modeling_loft_create'), bad).length).toBeGreaterThan(0)
    }
    expect(strict('modeling_loft_create')).toMatchObject({
      properties: {
        rings_mm: {
          type: 'array',
          minItems: 2,
          maxItems: 512,
          items: {
            type: 'array',
            minItems: 3,
            maxItems: 4096,
            items: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number' } },
          },
        },
      },
    })
    const stroke = {
      target: resource,
      strokes: [{ points: [[0, 0, 0]], radius: 1 }],
      persistence: 'bake',
    }
    expect(validateJsonSchemaValue(strict('modeling_sculpt_displace'), stroke)).toEqual([])
    const directed = (direction: unknown) => ({
      ...stroke,
      strokes: [{ ...stroke.strokes[0], direction }],
    })
    expect(
      validateJsonSchemaValue(strict('modeling_sculpt_displace'), directed([1, 0, -0.5])),
    ).toEqual([])
    for (const direction of ['x', true, [0, false, 1], { x: 1 }]) {
      expect(
        validateJsonSchemaValue(strict('modeling_sculpt_displace'), directed(direction)).length,
      ).toBeGreaterThan(0)
    }
    expect(strict('modeling_sculpt_displace')).toMatchObject({
      properties: {
        strokes: {
          items: {
            properties: {
              direction: { type: 'array', minItems: 3, maxItems: 3, items: { type: 'number' } },
            },
          },
        },
      },
    })
    for (const bad of [
      { ...stroke, strokes: 'bad' },
      { ...stroke, strokes: [{ points: [[0, 0, 0]] }] },
      { ...stroke, strokes: [{ points: [[0, 0, 0]], radius: 1, extra: true }] },
      { ...stroke, strokes: [{ points: [[0, 0, 0]], radius: 1, brush: 'unknown' }] },
      { ...stroke, owner: 'main' },
    ]) {
      expect(
        validateJsonSchemaValue(strict('modeling_sculpt_displace'), bad).length,
      ).toBeGreaterThan(0)
    }
    expect(strict('modeling_sculpt_displace')).toMatchObject({
      properties: {
        strokes: {
          type: 'array',
          minItems: 1,
          maxItems: 64,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['points', 'radius'],
            properties: {
              points: { type: 'array', minItems: 1, maxItems: 64 },
              radius: { type: 'number' },
              symmetry: { type: 'array', minItems: 0, maxItems: 3, uniqueItems: true },
            },
          },
        },
      },
    })
    const effectAdd = {
      target: resource,
      effect: 'bevel',
      parameters: { width_mm: 1.5, segments: 2, angle_deg: 30 },
      persistence: 'keep_live',
    }
    expect(validateJsonSchemaValue(strict('modeling_effect_add'), effectAdd)).toEqual([])
    for (const bad of [
      { ...effectAdd, effect: 'displace' },
      { ...effectAdd, parameters: { width_mm: 1.5, bogus: 1 } },
      { ...effectAdd, parameters: { width_mm: '1.5' } },
      { ...effectAdd, parameters: [] },
      { ...effectAdd, persistence: 'live' },
      { ...effectAdd, owner: 'main' },
    ]) {
      expect(validateJsonSchemaValue(strict('modeling_effect_add'), bad).length).toBeGreaterThan(0)
    }
    expect(strict('modeling_effect_add')).toMatchObject({
      properties: {
        parameters: {
          type: 'object',
          additionalProperties: false,
          required: [],
          properties: {
            width_mm: { type: 'number', exclusiveMinimum: 0 },
            axes: { type: 'array', minItems: 1, maxItems: 3, uniqueItems: true },
            count: { type: 'integer', minimum: 1 },
            cutter: { type: 'object', additionalProperties: false },
          },
        },
      },
    })
    const computeSamples: Record<string, JsonRecord> = {
      modeling_surface_spec_normalize: { spec: { formula: 'x' } },
      modeling_surface_mesh_data: { spec: { any: ['bounded', 'data'] } },
      modeling_shape_plan: { object_class: 'organic', family: 'surface' },
      modeling_shape_draft: { object_class: 'hard', hint: 'box' },
      modeling_shape_draft_check: { record: { id: 'draft-1' } },
      modeling_shape_help: {},
    }
    for (const op of COMPUTE_C) {
      expect(validateJsonSchemaValue(strict(op), computeSamples[op]), op).toEqual([])
      expect(validateJsonSchemaValue(sdk(op), computeSamples[op]), op).toEqual([])
      expect(
        validateJsonSchemaValue(strict(op), { ...computeSamples[op], owner: 'main' }).length,
        op + ' owner',
      ).toBeGreaterThan(0)
      expect(
        validateJsonSchemaValue(strict(op), { ...computeSamples[op], session_id: 's' }).length,
        op + ' session',
      ).toBeGreaterThan(0)
    }
    expect(
      validateJsonSchemaValue(strict('modeling_shape_help'), { extra: true }).length,
    ).toBeGreaterThan(0)
    expect(
      validateJsonSchemaValue(strict('modeling_surface_spec_normalize'), { spec: 'x' }).length,
    ).toBeGreaterThan(0)
    const readPayload = (op: string) => ({
      modeling: { version: 1, op, input: {} },
      sessionId: 'sess-1',
      instanceId: 'inst-1',
    })
    const writePayload = (op: string) => ({
      ...readPayload(op),
      py: true,
      write_scope: 'exclusive',
    })
    for (const op of COMPUTE_C) {
      expect(validateModelingRequest(readPayload(op), 'plan'), op).toMatchObject({
        ok: false,
        code: 'unsupported',
      })
      expect(validateModelingRequest(writePayload(op), 'act'), op).toMatchObject({
        ok: false,
        code: 'unsupported',
      })
    }
  })
})
