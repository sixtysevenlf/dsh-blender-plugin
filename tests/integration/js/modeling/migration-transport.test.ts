/**
 * 1.30 migrated scene-action transport fixture tests.
 *
 * Exercises the real rollout selectors, real packaged-readiness gate, generated
 * descriptors, real dsh-tools defineTool/validateJsonSchemaValue validation,
 * real OperatorRegistry/Invoker and the existing adapter/kernel transport
 * wiring with a fake gateway client. It does not start Blender or a real
 * Gateway and is not real dual-end or real Blender evidence.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  defineTool,
  validateJsonSchemaValue,
  type JsonSchemaNode,
  type ParameterSchemaSpec,
  type ValueSchemaSpec,
} from '@deepseek-ai/dsh-tools'
import { EXEC_CTX } from '../../../../src/contracts/exec-context.js'
import type { GatewayBinding } from '../../../../src/host/gateway-binding.js'
import { issueKernelRouteEvidence } from '../../../../src/contracts/modeling-op.js'
import {
  createOperatorAdapter,
  type KernelOperatorContextProvider,
} from '../../../../src/modeling/operators/adapters.js'
import { createOperatorInvoker } from '../../../../src/modeling/operators/invoker.js'
import { composeOperatorSurface } from '../../../../src/modeling/operators/discovery.js'
import { createOperatorRegistry } from '../../../../src/modeling/operators/registry.js'
import {
  createKernelTransportBinding,
  kernelDispatchPath,
  resolveKernelReadiness,
  type KernelReadinessOptions,
} from '../../../../src/modeling/operators/kernel-transport.js'
import { migrationCategoryOf } from '../../../../src/modeling/operators/migration-readiness.js'
import type { OperatorContext, OperatorHandler } from '../../../../src/modeling/operators/types.js'
import { operatorSelectors, workflowSelectors } from '../../../../src/modeling/rollout.js'
import { MODELING_ACTION_DESCRIPTORS } from '../../../../shared/protocol/tool-surface.generated.js'

type JsonRecord = Record<string, unknown>

interface ToolView {
  parameters: JsonSchemaNode
  output: { schema: JsonSchemaNode; render(args: unknown, value: unknown): unknown }
  execute(args: unknown, exec?: unknown): Promise<unknown>
}

const KEY = 'DSH_BLENDER_MODELING_ROLLOUT'
const ALPHA2 = '0.4.0-alpha.2'
const BOX_OP = 'modeling_box_create'
const ID1 = '11111111-2222-4333-8444-555555555555'
const ID2 = '22222222-3333-4444-8555-666666666666'
const ID3 = '33333333-4444-4555-8666-777777777777'
const ID4 = '44444444-4444-4444-8444-444444444444'
const ID5 = '55555555-5555-4555-8555-555555555555'
const ID6 = '66666666-6666-4666-8666-666666666666'
const RES = { id: ID1, kind: 'object', revision: 3, generation: 0 }
const MOD = { id: ID2, kind: 'modifier', revision: 2, generation: 0 }
const CUT = { id: ID3, kind: 'object', revision: 1, generation: 0 }
const NEW_OBJECT = { id: ID4, kind: 'object', revision: 1, generation: 0 }
const NEW_MESH = { id: ID5, kind: 'mesh', revision: 1, generation: 0 }
const NEW_MODIFIER = { id: ID6, kind: 'modifier', revision: 1, generation: 0 }
const SHA = 'a'.repeat(64)
const SECRET = 'sk-live-secret-1234567890'
const RAW_PATH = 'C:\\Users\\secret\\car.blend'
const SESSION_ID = 'user-gui:inst-1'
const INSTANCE_ID = 'inst-1'
const KERNEL_ENABLE = ['4.1', '4.2', '4.9', '4.10'] as const

const descriptors = MODELING_ACTION_DESCRIPTORS as readonly {
  op: string
  owner: string
  tier: string
  effect: string
  roles: readonly string[]
}[]
const descriptorMap = new Map(descriptors.map((entry) => [entry.op, entry]))
const P_OPS = descriptors
  .filter(
    (entry) =>
      entry.owner === 'P' &&
      entry.tier === 'blender-session' &&
      (entry.effect === 'read' || entry.effect === 'write'),
  )
  .map((entry) => entry.op)
const BASE_OPS = [
  'modeling_observe',
  'modeling_modifier_list',
  'modeling_bevel_add',
  'modeling_bevel_set',
  'modeling_modifier_move',
  'modeling_modifier_enable',
  'modeling_modifier_remove',
  'modeling_modifier_bake',
  'modeling_boolean_add',
].filter((op) => P_OPS.includes(op))
const GRAPH_OPS = P_OPS.filter((op) => op.startsWith('modeling_gn_'))
const EFFECT_OPS = P_OPS.filter((op) => op.startsWith('modeling_effect_'))
const JOIN_OPS = ['modeling_join_world_space'].filter((op) => P_OPS.includes(op))
const MESH_OPS = P_OPS.filter((op) => op.startsWith('modeling_mesh_'))
const SCULPT_OPS = P_OPS.filter((op) => op.startsWith('modeling_sculpt_'))
const IMMEDIATE_OPS = [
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
].filter((op) => P_OPS.includes(op))
const NEW_SCENE_OPS = [...EFFECT_OPS, ...IMMEDIATE_OPS, ...JOIN_OPS, ...MESH_OPS, ...SCULPT_OPS]
const PRIMITIVE_OPS = [BOX_OP, ...IMMEDIATE_OPS]
const PURE_OPS = descriptors
  .filter((entry) => entry.owner === 'C' && entry.tier === 'pure-compute')
  .map((entry) => entry.op)

function asRecord(value: unknown): JsonRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('expected object')
  }
  return value as JsonRecord
}

function violations(schema: unknown, value: unknown): string[] {
  return validateJsonSchemaValue(schema as JsonSchemaNode, value)
}

function envFor(
  profile: 'web' | 'desktop',
  enable: readonly string[],
  version: unknown = ALPHA2,
): NodeJS.ProcessEnv {
  return {
    [KEY]: JSON.stringify({ [profile]: { version, enable: [...enable] } }),
  }
}

function defineTestTool(
  parameters: ParameterSchemaSpec,
  schema: ValueSchemaSpec,
  execute: (args: unknown, exec?: unknown) => Promise<unknown> | unknown,
): ToolView {
  return defineTool({
    name: 'blender_op',
    description: 'migration transport fixture tool',
    parameters,
    output: { schema, render: () => [] },
    execute: async (args: unknown, exec?: unknown) => execute(args, exec),
  } as never) as unknown as ToolView
}

const GATEWAY_MARKERS: Array<[string, string]> = [
  ['delegation-channel.js', 'verifyModeling'],
  ['modeling.js', 'bound_call'],
  ['middleware.js', 'verifiedModelingCall'],
  ['router.js', 'checkModelingProof'],
]

const MIGRATION_DEFAULT = `from . import protected_effects, protected_immediate, protected_join, protected_adapters

def execute(op, value, trusted, *, scene=None):
    if op.startswith("modeling_effect_"):
        return protected_effects.execute(op, value, trusted, scene=scene)
    if op.startswith("modeling_join_"):
        return protected_join.execute(op, value, trusted, scene=scene)
    if op.startswith("modeling_mesh_") or op.startswith("modeling_sculpt_"):
        return protected_adapters.execute(op, value, trusted, scene=scene)
    return protected_immediate.execute(op, value, trusted, scene=scene)
`
const PROTECTED_DEFAULT = `def execute(op, value, trusted, *, scene=None):
    return {}
`
const KIT_DEFAULT = `def api_optional(address):
    return None

def api(value, *args, **kwargs):
    return None
`
const MIGRATION_FILES = [
  'actions/migration.py',
  'actions/protected_effects.py',
  'actions/protected_immediate.py',
  'actions/protected_join.py',
  'actions/protected_adapters.py',
  'effects/__init__.py',
  'effects/spec.py',
  'effects/args.py',
  'effects/handlers.py',
  'immediate/__init__.py',
  'immediate/common.py',
  'immediate/primitives.py',
  'immediate/cut.py',
  'immediate/finish.py',
  'immediate/mesh_ops.py',
  'immediate/compensation.py',
  'immediate/join.py',
  'adapters/mesh_fix.py',
  'adapters/sculpt.py',
  '../kernel/kit.py',
] as const

interface FakeKernelOptions {
  readonly missing?: readonly string[]
  readonly implemented?: readonly string[]
  readonly effects?: Record<string, string>
  readonly quote?: '"' | "'"
  readonly includeMigrationRoute?: boolean
  readonly includeMigrationComment?: boolean
  readonly migrationSource?: string
  readonly sources?: Record<string, string>
}

function defaultEffects(ops: readonly string[]): Record<string, string> {
  return Object.fromEntries(ops.map((op) => [op, descriptorMap.get(op)?.effect ?? 'read']))
}

function sampleDispatch(options: FakeKernelOptions = {}): string {
  const implemented = options.implemented ?? P_OPS
  const effects = options.effects ?? defaultEffects(P_OPS)
  const quote = options.quote ?? '"'
  const tuple = implemented.map((op) => '    ' + quote + op + quote + ',').join('\n')
  const entries = Object.entries(effects)
    .map(([op, effect]) => '    ' + quote + op + quote + ': ' + quote + effect + quote + ',')
    .join('\n')
  const lines = [
    '"""Migration dispatch fixture."""',
    'from .. import intents, modifier_stack, observe, resources',
    'from . import guarded_write',
  ]
  if (options.includeMigrationComment) {
    lines.push('# from . import migration')
    lines.push('# result = migration.execute(op, value, trusted)')
  }
  if (options.includeMigrationRoute !== false) lines.push('from . import migration')
  lines.push(
    'IMPLEMENTED_ACTIONS = (',
    tuple,
    ')',
    'EXPECTED_EFFECTS = {',
    entries,
    '}',
    'def bound_call(context):',
    '    pass',
    'def execute(op, value):',
  )
  if (options.includeMigrationRoute !== false) {
    lines.push('    result = migration.execute(op, value, trusted)')
  }
  lines.push('    return value')
  return lines.join('\n')
}

function normalizePath(file: string): string {
  return file.replace(/\\/g, '/')
}

function fakeReadiness(options: FakeKernelOptions = {}): KernelReadinessOptions {
  const missing = (options.missing ?? []).map((entry) =>
    normalizePath(entry)
      .replace(/^\/+/, '')
      .replace(/^(?:\.\.\/)+/, ''),
  )
  const dispatch = sampleDispatch(options)
  const isMissing = (file: string): boolean => {
    const normalized = normalizePath(file)
    return missing.some((entry) => normalized.endsWith('/' + entry) || normalized.endsWith(entry))
  }
  return {
    gatewayPath: '/fake/runtime/gateway.js',
    kernelPath: '/fake/modeling/actions/dispatch.py',
    exists: (file: string) => !isMissing(file),
    readText: (file: string) => {
      const normalized = normalizePath(file)
      for (const [suffix, marker] of GATEWAY_MARKERS) {
        if (normalized.endsWith(suffix)) return marker
      }
      if (normalized.endsWith('actions/dispatch.py')) return dispatch
      if (normalized.endsWith('actions/migration.py')) {
        return options.migrationSource ?? MIGRATION_DEFAULT
      }
      for (const [suffix, source] of Object.entries(options.sources ?? {})) {
        if (normalized.endsWith(suffix)) return source
      }
      if (normalized.includes('actions/protected_')) return PROTECTED_DEFAULT
      if (normalized.endsWith('kernel/kit.py')) return KIT_DEFAULT
      return '# dependency\n'
    },
  }
}

function issueEvidence(op: string) {
  const descriptor = descriptorMap.get(op)
  if (!descriptor) throw new Error('missing descriptor ' + op)
  const issued = issueKernelRouteEvidence({
    op,
    route: 'fixture.migration.route',
    version: 1,
    owner: descriptor.owner,
    tier: descriptor.tier,
    effect: descriptor.effect,
    roles: [...descriptor.roles],
    receiptVersion: 1,
  })
  if (!issued.ok) throw new Error('evidence rejected: ' + op + ' ' + issued.code)
  return issued.evidence
}

function contextFor(role: 'main' | 'sub' = 'main'): OperatorContext {
  return {
    caller: { id: role === 'main' ? 'agent-main' : 'agent-sub', role },
    session: { id: 'sess-1', active: true, authorized: true },
    scope: { id: 'sess-1', kind: 'exclusive' },
    checkpoint: null,
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function advance(ref: JsonRecord): JsonRecord {
  return { ...ref, revision: Number(ref.revision) + 1 }
}

function defaultData(): JsonRecord {
  return {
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
  }
}

function geometryData(min: number[], max: number[], counts: JsonRecord): JsonRecord {
  const size = [0, 1, 2].map((axis) => max[axis] - min[axis])
  return {
    space: 'world',
    counts: {
      ...counts,
      boundary_edges: 0,
      loose_edges: 0,
      objects: 1,
      instances: 0,
    },
    bounds: { min, max, size },
    empty: false,
  }
}

function observation(
  target: JsonRecord,
  extra: Record<string, number> = {},
  data: JsonRecord = defaultData(),
): JsonRecord {
  return {
    target,
    view: 'evaluated',
    revisions: { [String(target.id)]: Number(target.revision), ...extra },
    digest: SHA,
    coverage: 'complete',
    data,
  }
}

function artifact(target: JsonRecord, digest = SHA): JsonRecord {
  return { id: 'obs-' + String(target.id), kind: 'observation', reference: digest }
}

function creationData(op: string, input: JsonRecord): JsonRecord {
  const toMeters = (value: unknown): number => Number(value) / 1000
  if (op === 'modeling_cylinder_create') {
    const p0 = (input.p0_mm as number[]).map(toMeters)
    const p1 = (input.p1_mm as number[]).map(toMeters)
    const radius = toMeters(input.radius_mm)
    const radius2 = input.radius2_mm === undefined ? radius : toMeters(input.radius2_mm)
    const segments = typeof input.segments === 'number' ? input.segments : 24
    const delta = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]
    const length = Math.hypot(delta[0], delta[1], delta[2])
    const unit = delta.map((value) => value / length)
    const min = [0, 0, 0]
    const max = [0, 0, 0]
    for (let axis = 0; axis < 3; axis += 1) {
      const spread = Math.sqrt(Math.max(0, 1 - unit[axis] * unit[axis]))
      min[axis] = Math.min(p0[axis] - radius * spread, p1[axis] - radius2 * spread)
      max[axis] = Math.max(p0[axis] + radius * spread, p1[axis] + radius2 * spread)
    }
    return geometryData(min, max, {
      vertices: 2 * segments,
      edges: 3 * segments,
      faces: segments + 2,
      triangles: 4 * segments - 4,
    })
  }
  if (op === 'modeling_prism_create') {
    const profile = (input.profile_mm as number[][]).map((point) => point.map(toMeters))
    const axis = input.axis === 'X' ? 0 : input.axis === 'Y' ? 1 : 2
    const [uAxis, vAxis] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1]
    const a0 = toMeters(input.a0_mm)
    const a1 = toMeters(input.a1_mm)
    const min = [0, 0, 0]
    const max = [0, 0, 0]
    min[axis] = Math.min(a0, a1)
    max[axis] = Math.max(a0, a1)
    min[uAxis] = Math.min(...profile.map((point) => point[0]))
    max[uAxis] = Math.max(...profile.map((point) => point[0]))
    min[vAxis] = Math.min(...profile.map((point) => point[1]))
    max[vAxis] = Math.max(...profile.map((point) => point[1]))
    const count = profile.length
    return geometryData(min, max, {
      vertices: 2 * count,
      edges: 3 * count,
      faces: count + 2,
      triangles: 4 * count - 4,
    })
  }
  if (op === 'modeling_loft_create') {
    const rings = (input.rings_mm as number[][][]).map((ring) =>
      ring.map((point) => point.map(toMeters)),
    )
    const ringCount = rings.length
    const pointCount = rings[0].length
    const cap = input.cap === undefined || input.cap === true
    const points = rings.flat()
    const min = [0, 1, 2].map((axis) => Math.min(...points.map((point) => point[axis])))
    const max = [0, 1, 2].map((axis) => Math.max(...points.map((point) => point[axis])))
    return geometryData(min, max, {
      vertices: ringCount * pointCount,
      edges: (2 * ringCount - 1) * pointCount,
      faces: (ringCount - 1) * pointCount + (cap ? 2 : 0),
      triangles: (ringCount - 1) * pointCount * 2 + (cap ? 2 * (pointCount - 2) : 0),
    })
  }
  const sections = input.sections_mm as Array<{ at: number; points: number[][] }>
  const axis = input.axis === 'Y' ? 1 : input.axis === 'Z' ? 2 : 0
  const [uAxis, vAxis] = axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1]
  const cap = input.cap === undefined || input.cap === true
  const ats = sections.map((section) => toMeters(section.at))
  const points = sections.flatMap((section) => section.points.map((point) => point.map(toMeters)))
  const min = [0, 0, 0]
  const max = [0, 0, 0]
  min[axis] = Math.min(...ats)
  max[axis] = Math.max(...ats)
  min[uAxis] = Math.min(...points.map((point) => point[0]))
  max[uAxis] = Math.max(...points.map((point) => point[0]))
  min[vAxis] = Math.min(...points.map((point) => point[1]))
  max[vAxis] = Math.max(...points.map((point) => point[1]))
  const count = sections.length
  const pointCount = sections[0].points.length
  return geometryData(min, max, {
    vertices: count * pointCount,
    edges: (2 * count - 1) * pointCount,
    faces: (count - 1) * pointCount + (cap ? 2 : 0),
    triangles: (count - 1) * pointCount * 2 + (cap ? 2 * (pointCount - 2) : 0),
  })
}

function sampleArgsFor(op: string): JsonRecord {
  const samples: Record<string, JsonRecord> = {
    modeling_effect_list: { target: RES },
    modeling_effect_add: {
      target: RES,
      effect: 'bevel',
      parameters: { width_mm: 2.5, segments: 2, angle_deg: 30 },
      persistence: 'keep_live',
    },
    modeling_effect_set: { target: RES, modifier: MOD, parameters: { width_mm: 1.5 } },
    modeling_effect_move: { target: RES, modifier: MOD, index: 0 },
    modeling_effect_enable: { target: RES, modifier: MOD, enabled: true },
    modeling_effect_remove: { target: RES, modifier: MOD },
    modeling_effect_bake: { target: RES, modifier: MOD, persistence: 'bake' },
    modeling_cylinder_create: {
      p0_mm: [0, 0, 0],
      p1_mm: [0, 0, 1000],
      radius_mm: 500,
      segments: 8,
      persistence: 'bake',
    },
    modeling_prism_create: {
      profile_mm: [
        [0, 0],
        [1000, 0],
        [0, 1000],
      ],
      axis: 'Z',
      a0_mm: 0,
      a1_mm: 1000,
      persistence: 'bake',
    },
    modeling_loft_create: {
      rings_mm: [
        [
          [0, 0, 0],
          [1000, 0, 0],
          [0, 1000, 0],
        ],
        [
          [0, 0, 1000],
          [1000, 0, 1000],
          [0, 1000, 1000],
        ],
      ],
      cap: true,
      persistence: 'bake',
    },
    modeling_stack_create: {
      sections_mm: [
        {
          at: 0,
          points: [
            [0, 0],
            [1000, 0],
            [0, 1000],
          ],
        },
        {
          at: 1000,
          points: [
            [0, 0],
            [1000, 0],
            [0, 1000],
          ],
        },
      ],
      axis: 'X',
      cap: true,
      persistence: 'bake',
    },
    modeling_boolean_cut: {
      target: RES,
      cutter: CUT,
      operation: 'difference',
      solver: 'exact',
      persistence: 'bake',
    },
    modeling_hole_cut: {
      target: RES,
      holes_mm: [{ center: [0, 0, 0], axis: 'Z', r: 100, length: 2000 }],
      persistence: 'bake',
    },
    modeling_slots_cut: {
      target: RES,
      slots_mm: [
        [
          [-100, 100],
          [-100, 100],
          [-100, 100],
        ],
      ],
      persistence: 'bake',
    },
    modeling_bevel_bake: { target: RES, width_mm: 2.5, persistence: 'bake' },
    modeling_shade_auto: { target: RES, angle_deg: 35, persistence: 'bake' },
    modeling_shade_flat: { target: RES, persistence: 'bake' },
    modeling_normals_recalc: { target: RES, persistence: 'bake' },
    modeling_mirror_create: { target: RES, axis: 'X', name: 'Mirror', persistence: 'bake' },
    modeling_array_create: {
      target: RES,
      count: 2,
      offset_mm: [3000, 0, 0],
      name: 'Array',
      persistence: 'bake',
    },
    modeling_join_world_space: {
      targets: [RES, CUT],
      name: 'Joined',
      consume_sources: true,
      persistence: 'bake',
    },
    modeling_mesh_repair: {
      target: RES,
      actions: ['merge_doubles', 'recalc_normals'],
      merge_threshold: 0.0001,
      eps_area: 1e-9,
      max_hole_edges: 64,
      persistence: 'bake',
    },
    modeling_mesh_decimate: {
      target: RES,
      ratio: 0.5,
      mode: 'COLLAPSE',
      persistence: 'bake',
    },
    modeling_sculpt_remesh: {
      target: RES,
      mode: 'voxel',
      voxel_size: 0.5,
      max_cells: 10000,
      persistence: 'bake',
    },
    modeling_sculpt_multires: { target: RES, levels: 2, persistence: 'keep_live' },
    modeling_sculpt_displace: {
      target: RES,
      strokes: [{ brush: 'draw', points: [[0, 0, 0]], radius: 0.1, strength: 0.5 }],
      use_mask: true,
      persistence: 'bake',
    },
  }
  const sample = samples[op]
  if (!sample) throw new Error('missing sample args for ' + op)
  return JSON.parse(JSON.stringify(sample)) as JsonRecord
}

function domainFor(op: string, input: JsonRecord): JsonRecord {
  if (op === 'modeling_effect_list') {
    const target = asRecord(input.target)
    return {
      ok: true,
      committed: false,
      complete: true,
      op,
      targets: [target],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [],
      failure: null,
      stack: [],
      count: 0,
    }
  }
  if (
    op === 'modeling_cylinder_create' ||
    op === 'modeling_prism_create' ||
    op === 'modeling_loft_create' ||
    op === 'modeling_stack_create'
  ) {
    const data = creationData(op, input)
    const obs = observation(NEW_OBJECT, { [ID5]: 1 }, data)
    return {
      ok: true,
      committed: true,
      complete: true,
      op,
      targets: [],
      affected: [NEW_OBJECT, NEW_MESH],
      persistence: 'bake',
      observations: [obs],
      artifacts: [artifact(NEW_OBJECT)],
      failure: null,
      created: {
        kind: op.replace('modeling_', '').replace('_create', ''),
        object: NEW_OBJECT,
        mesh: NEW_MESH,
        name: typeof input.name === 'string' ? input.name : 'Created',
        owner: null,
        parameters: {},
      },
    }
  }
  if (op === 'modeling_mirror_create') {
    const source = asRecord(input.target)
    const obs = observation(NEW_OBJECT, { [ID5]: 1 })
    const intent = { verb: op, targets: [source], persistence: 'bake' }
    return {
      ok: true,
      committed: true,
      complete: true,
      op,
      targets: [source],
      affected: [NEW_OBJECT],
      persistence: 'bake',
      observations: [obs],
      artifacts: [artifact(NEW_OBJECT)],
      failure: null,
      intent,
      plan: { verb: op, validated: true, exclusive_scope: true, intent },
      mirror: {
        source,
        object: NEW_OBJECT,
        mesh: NEW_MESH,
        axis: typeof input.axis === 'string' ? input.axis : 'X',
        name: typeof input.name === 'string' ? input.name : 'Mirror',
      },
    }
  }
  if (op === 'modeling_array_create') {
    const source = asRecord(input.target)
    const count = Number(input.count)
    const offset = Array.isArray(input.offset_mm)
      ? input.offset_mm.map((value) => Number(value) / 1000)
      : [0, 0, 0]
    const created: JsonRecord[] = []
    const affected: JsonRecord[] = []
    const observations: JsonRecord[] = []
    const artifacts: JsonRecord[] = []
    for (let index = 1; index < count; index += 1) {
      const object = {
        id: 'dddddddd-dddd-4ddd-8ddd-' + String(index).padStart(12, '0'),
        kind: 'object',
        revision: 1,
        generation: 0,
      }
      const mesh = {
        id: 'eeeeeeee-eeee-4eee-8eee-' + String(index).padStart(12, '0'),
        kind: 'mesh',
        revision: 1,
        generation: 0,
      }
      created.push({ object, mesh, name: 'Array' + String(index) })
      affected.push(object)
      observations.push(observation(object, { [mesh.id]: 1 }))
      artifacts.push(artifact(object))
    }
    const intent = { verb: op, targets: [source], persistence: 'bake' }
    return {
      ok: true,
      committed: true,
      complete: true,
      op,
      targets: [source],
      affected,
      persistence: 'bake',
      observations,
      artifacts,
      failure: null,
      intent,
      plan: { verb: op, validated: true, exclusive_scope: true, intent },
      array: { count, offset, source, created },
    }
  }
  if (op === 'modeling_join_world_space') {
    const targets = (input.targets as unknown[]).map((entry) => asRecord(entry))
    const base = advance(targets[0])
    const consumed = targets.slice(1)
    const obs = observation(base, { [ID5]: 1 })
    const intent = { verb: op, targets, persistence: 'bake' }
    return {
      ok: true,
      committed: true,
      complete: true,
      op,
      targets,
      affected: [base, ...consumed],
      persistence: 'bake',
      observations: [obs],
      artifacts: [artifact(base)],
      failure: null,
      intent,
      plan: { verb: op, validated: true, exclusive_scope: true, intent },
      joined: {
        base,
        mesh: NEW_MESH,
        consumed,
        consumed_meshes: consumed.map(() => null),
        name: typeof input.name === 'string' ? input.name : null,
        owner: null,
        materials: [],
        world_space: true,
        sources: targets.map((ref) => ({ target: ref })),
      },
    }
  }
  const target = isRecord(input.target) ? input.target : null
  if (!target) {
    return {
      ok: false,
      committed: false,
      complete: false,
      targets: [],
      affected: [],
      observations: [],
      artifacts: [],
      persistence: null,
      failure: { code: 'unsupported', scene_changed: false, recovery: 'rejected_before_write' },
    }
  }
  const advanced = advance(target)
  if (op.startsWith('modeling_effect_')) {
    if (op === 'modeling_effect_add') {
      const persistence = input.persistence as string
      const parameters = isRecord(input.parameters) ? input.parameters : {}
      const cutter = isRecord(parameters.cutter) ? parameters.cutter : null
      const targets = cutter ? [target, cutter] : [target]
      const obs = observation(advanced)
      return {
        ok: true,
        committed: true,
        complete: true,
        op,
        targets,
        affected: [advanced],
        persistence,
        observations: [obs],
        artifacts: [artifact(advanced)],
        failure: null,
        effect: input.effect,
        modifier: NEW_MODIFIER,
        stack: [
          {
            modifier: NEW_MODIFIER,
            effect: input.effect,
            type: String(input.effect).toUpperCase(),
            enabled: true,
            supported: true,
          },
        ],
        count: 1,
      }
    }
    const modifier = asRecord(input.modifier)
    const obs = observation(advanced)
    if (op === 'modeling_effect_remove' || op === 'modeling_effect_bake') {
      const persistence = op === 'modeling_effect_bake' ? 'bake' : null
      return {
        ok: true,
        committed: true,
        complete: true,
        op,
        targets: [target, modifier],
        affected: [advanced, modifier],
        persistence,
        observations: [obs],
        artifacts: [artifact(advanced)],
        failure: null,
        modifier: null,
        ...(op === 'modeling_effect_remove'
          ? { removed_modifier: modifier }
          : { baked_modifier: modifier }),
        stack: [],
      }
    }
    const changed = advance(modifier)
    return {
      ok: true,
      committed: true,
      complete: true,
      op,
      targets: [target, modifier],
      affected: [advanced, changed],
      persistence: null,
      observations: [obs],
      artifacts: [artifact(advanced)],
      failure: null,
      modifier: changed,
      ...(op === 'modeling_effect_move' ? { order: [Number(input.index)] } : {}),
    }
  }
  if (op.startsWith('modeling_mesh_')) {
    const changedMesh = { ...NEW_MESH, revision: 2 }
    const obs = observation(target, { [ID5]: 2 })
    const intent = { verb: op, targets: [target], persistence: 'bake' }
    return {
      ok: true,
      committed: true,
      complete: true,
      op,
      targets: [target],
      affected: [changedMesh, target],
      persistence: 'bake',
      observations: [obs],
      artifacts: [artifact(target)],
      failure: null,
      intent,
      plan: {
        verb: op,
        validated: true,
        exclusive_scope: true,
        intent,
        scope: { kind: 'exclusive' },
        reads: [target.id, ID5],
        writes: [ID5],
        affected: [target.id, ID5],
        consumes: [],
        deletes: [],
      },
      mesh: {
        ref: changedMesh,
        previous: NEW_MESH,
        revision: 2,
        baked: true,
        before: { vertices: 8, edges: 12, faces: 6 },
        after: { vertices: 8, edges: 12, faces: 6 },
      },
      result: { ok: true },
    }
  }
  if (op.startsWith('modeling_sculpt_')) {
    const multires = op === 'modeling_sculpt_multires'
    const extra = multires ? NEW_MODIFIER : NEW_MESH
    const persistence = multires ? 'keep_live' : 'bake'
    const obs = observation(advanced, { [String(extra.id)]: 1 })
    const intent = { verb: op, targets: [target], persistence }
    return {
      ok: true,
      committed: true,
      complete: true,
      op,
      targets: [target],
      affected: [advanced, extra],
      persistence,
      observations: [obs],
      artifacts: [artifact(advanced)],
      failure: null,
      intent,
      plan: { verb: op, validated: true, exclusive_scope: true, intent },
      sculpt: { op, persistence },
      verification: { ok: true },
    }
  }
  const targets =
    op === 'modeling_boolean_cut' && isRecord(input.cutter) ? [target, input.cutter] : [target]
  const obs = observation(advanced)
  const intent = { verb: op, targets, persistence: 'bake' }
  return {
    ok: true,
    committed: true,
    complete: true,
    op,
    targets,
    affected: [advanced],
    persistence: 'bake',
    observations: [obs],
    artifacts: [artifact(advanced)],
    failure: null,
    intent,
    plan: { verb: op, validated: true, exclusive_scope: true, intent },
    ...(op === 'modeling_boolean_cut'
      ? {
          boolean: {
            operation: typeof input.operation === 'string' ? input.operation : 'difference',
            solver: typeof input.solver === 'string' ? input.solver : 'exact',
          },
        }
      : {}),
  }
}

function buildAdapter(environment: NodeJS.ProcessEnv, profile: 'web' | 'desktop' = 'web') {
  const registry = createOperatorRegistry()
  const handlers: Record<string, ReturnType<typeof vi.fn>> = {}
  for (const op of P_OPS) {
    const spy = vi.fn(async (input: JsonRecord) => domainFor(op, input))
    handlers[op] = spy
    registry.register(op, spy as unknown as OperatorHandler)
  }
  const evidence = P_OPS.map(issueEvidence)
  const invoker = createOperatorInvoker(registry)
  const provider = (() => contextFor()) as KernelOperatorContextProvider
  const adapter = createOperatorAdapter(
    operatorSelectors(profile, environment),
    registry,
    vi.fn(async () => {
      throw new Error('host-local bridge should not run')
    }),
    {
      workflow: workflowSelectors(profile, environment),
      evidence,
      context: provider,
      invoke: (op, input, context) => invoker.invoke(op, input, context),
    },
  )
  return { adapter, registry, handlers, invoker }
}

function execMain(): JsonRecord {
  return {
    agent: {
      id: 'root',
      options: { subagentDepth: 0 },
      session: { id: 'root', header: { id: 'root', origin: 'main', delegationDepth: 0 } },
    },
    signal: new AbortController().signal,
    callId: 'call-main',
  }
}

function fakeGatewayBinding(replyFor: (path: string, body: JsonRecord) => JsonRecord) {
  const calls: Array<{ path: string; body: unknown }> = []
  const binding = {
    client: {
      async requestJson(request: { path: string; body?: unknown }) {
        const pathText = request.path
        calls.push({ path: pathText, body: request.body })
        if (pathText === '/lease') {
          return {
            ok: true,
            value: {
              ok: true,
              sessions: [
                { id: SESSION_ID, kind: 'user-gui', status: 'ready', instanceId: INSTANCE_ID },
              ],
            },
          }
        }
        if (pathText === '/plan' || pathText === '/act') {
          const body = asRecord(request.body)
          const modeling = asRecord(body.modeling)
          const op = String(modeling.op)
          return { ok: true, value: { ok: true, op, result: replyFor(pathText, body) } }
        }
        return { ok: false, failure: { code: 'unexpected_path' } }
      },
    },
    ensureReady: async () => ({ ok: true }),
    endpoint: () => ({
      port: 29877,
      host: '127.0.0.1',
      baseUrl: 'http://127.0.0.1:29877',
      protocol: 'http:',
    }),
    supervisor: {} as never,
  } as unknown as GatewayBinding
  return { binding, calls }
}

describe('protected multi-object edits', () => {
  const brush = 'modeling_sculpt_displace'
  const repair = 'modeling_mesh_repair'
  const decimate = 'modeling_mesh_decimate'
  const stroke = { points: [[0, 0, 0]], radius: 1, direction: [0, 1, -1] }
  const brushes = { targets: [RES, CUT], strokes: [stroke], persistence: 'bake' }
  const fix = { targets: [RES, CUT], actions: ['delete_loose'], persistence: 'bake' }
  function mount(
    profile: 'web' | 'desktop',
    respond?: (op: string, input: JsonRecord, index: number) => JsonRecord,
  ) {
    const env = envFor(profile, [...KERNEL_ENABLE, '8.5', '8.6'])
    const seen: JsonRecord[] = []
    const gateway = fakeGatewayBinding((endpoint, body) => {
      expect(endpoint).toBe('/act')
      expect(body).toMatchObject({
        sessionId: SESSION_ID,
        instanceId: INSTANCE_ID,
        py: true,
        write_scope: 'exclusive',
      })
      const { op, input } = asRecord(body.modeling)
      const arg = asRecord(input)
      seen.push(arg)
      if (respond) return respond(String(op), arg, seen.length)
      const raw = domainFor(String(op), arg)
      return seen.length === 1
        ? raw
        : (JSON.parse(JSON.stringify(raw).replaceAll(ID5, ID6)) as JsonRecord)
    })
    const selectors = operatorSelectors(profile, env)
    const binding = createKernelTransportBinding({
      binding: gateway.binding,
      selectors,
      workflow: workflowSelectors(profile, env),
    })!
    const composed = composeOperatorSurface(binding, undefined, selectors)!
    const invoke = (op: string, modeling: JsonRecord, extra: JsonRecord = {}) =>
      EXEC_CTX.run(
        { caller: { hostId: 'host', agentId: 'root', dshSessionId: 'root', role: 'main' } },
        async () =>
          asRecord(
            await composed.invoke({ op, modeling, session_id: SESSION_ID, ...extra }, execMain()),
          ),
      )
    const tool = defineTestTool(
      composed.kernel!.parameters(),
      composed.kernel!.outputSchema(),
      () => ({}),
    )
    const render = (value: unknown) =>
      JSON.parse((composed.render(value) as { text: string }[])[0].text) as JsonRecord
    return { seen, gateway, invoke, render, tool, env }
  }
  it.each(['web', 'desktop'] as const)(
    'dispatches independent ordered directed writes on %s and never sends a raw batch to Blender',
    async (profile) => {
      const { seen, invoke, render, tool } = mount(profile)
      for (const [op, modeling] of [
        [brush, brushes],
        [repair, fix],
      ] as const)
        expect(violations(tool.parameters, { op, modeling, session_id: SESSION_ID })).toEqual([])
      const result = await invoke(brush, brushes)
      expect(result).toMatchObject({
        version: 1,
        ok: true,
        op: brush,
        persistence: 'bake',
        failure: null,
        summary: { targets: 2, affected: 4, observations: 2, artifacts: 2 },
      })
      expect(violations(tool.output.schema, result)).toEqual([])
      expect(seen).toEqual(
        [RES, CUT].map((target) => ({ target, strokes: [stroke], persistence: 'bake' })),
      )
      const items = [
        { target: RES, ok: true, state: 'applied' },
        { target: CUT, ok: true, state: 'applied' },
      ]
      expect(result.domain).toMatchObject({ batch: { items } })
      expect(render(result)).toMatchObject({ batch: { items } })
    },
  )
  it('preserves successful repairs and exposes each failed or completed item, with no hidden retry', async () => {
    const { seen, invoke, render, tool } = mount('web', (op, input, index) =>
      index === 2
        ? {
            ok: false,
            committed: false,
            complete: false,
            op,
            targets: [],
            affected: [],
            observations: [],
            artifacts: [],
            persistence: null,
            failure: {
              code: 'unsupported',
              scene_changed: false,
              recovery: 'rejected_before_write',
            },
            detail: RAW_PATH,
          }
        : domainFor(op, input),
    )
    const receipt = await invoke(repair, fix)
    expect(seen).toHaveLength(2)
    expect(violations(tool.output.schema, receipt)).toEqual([])
    expect(receipt).toMatchObject({
      ok: false,
      op: repair,
      persistence: null,
      failure: { scene_changed: true, recovery: 'needs_recovery' },
    })
    const batch = {
      items: [
        { target: RES, ok: true, state: 'applied', affected: [{ id: ID5, revision: 2 }, RES] },
        { target: CUT, ok: false, state: 'rejected', code: 'unsupported' },
      ],
    }
    expect(receipt.domain).toMatchObject({ batch })
    expect(render(receipt)).toMatchObject({ batch })
    expect(JSON.stringify(render(receipt))).not.toContain('secret')
  })
  it('halts further writes on uncertain results and reports every outstanding object', async () => {
    const { invoke, seen, render } = mount('desktop', (op, input, i) =>
      i === 1 ? domainFor(op, input) : { ok: true, committed: true, op },
    )
    const receipt = await invoke(repair, { ...fix, targets: [RES, CUT, NEW_OBJECT] })
    expect(seen).toHaveLength(2)
    expect(receipt).toMatchObject({ ok: false, failure: { recovery: 'needs_recovery' } })
    expect(render(receipt)).toMatchObject({
      batch: {
        items: [
          { target: RES, state: 'applied' },
          { target: CUT, state: 'needs_recovery' },
          { target: NEW_OBJECT, state: 'not_attempted', ok: false },
        ],
      },
    })
  })
  it('validates the whole batch before the first write and keeps unrelated actions closed', async () => {
    const { invoke, seen } = mount('web')
    for (const direction of [
      [0, 0, 0],
      [1, 2],
      [true, 0, 1],
      [0, Number.NaN, 1],
      [0, 1, 0, 1],
      [],
    ]) {
      const receipt = await invoke(brush, {
        ...brushes,
        strokes: [stroke, { ...stroke, direction }],
      })
      expect(receipt).toMatchObject({
        ok: false,
        failure: { code: 'invalid_params', scene_changed: false },
      })
    }
    for (const targets of [
      [],
      [RES, RES],
      [RES, { ...RES, revision: 8 }],
      [RES, MOD],
      [RES, { ...CUT, role: 'main' }],
      [RES, { ...CUT, generation: -1 }],
      Array.from({ length: 33 }, (_, i) => ({
        ...RES,
        id: ID1.slice(0, -2) + i.toString(16).padStart(2, '0'),
      })),
    ]) {
      expect(await invoke(repair, { ...fix, targets })).toMatchObject({
        ok: false,
        failure: { code: 'invalid_params', scene_changed: false },
      })
    }
    expect(await invoke(repair, { ...fix, target: RES })).toMatchObject({ ok: false })
    expect(await invoke(brush, brushes, { args: {} })).toMatchObject({ ok: false })
    expect(await invoke(repair, fix, { session_id: '' })).toMatchObject({ ok: false })
    expect(
      await invoke(decimate, { targets: [RES, CUT], ratio: 0.5, persistence: 'bake' }),
    ).toMatchObject({ ok: false })
    expect(seen).toEqual([])
  })
  it('identifies consecutive duplicate loft rings before any write, including changed start and winding', async () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.3'])
    const { adapter, handlers } = buildAdapter(env)
    const op = 'modeling_loft_create'
    const first = [
      [0, 0, 0],
      [10, 0, 0],
      [0, 10, 0],
    ]
    const second = first.map(([x, y]) => [x, y, 1])
    for (const repeated of [second, [second[1], second[2], second[0]], [...second].reverse()]) {
      const result = asRecord(
        await adapter!.invoke(
          {
            op,
            session_id: SESSION_ID,
            modeling: { rings_mm: [first, second, repeated], persistence: 'bake' },
          },
          execMain(),
        ),
      )
      const issue = { field: 'rings_mm', reason: 'duplicate_section', indices: [1, 2] }
      expect(result).toMatchObject({
        ok: false,
        failure: {
          code: 'invalid_params',
          scene_changed: false,
          recovery: 'rejected_before_write',
        },
        domain: { section_error: issue },
      })
      const blocks = adapter!.render(result) as { text: string }[]
      expect(JSON.parse(blocks[0].text)).toMatchObject({ migration: { section_error: issue } })
    }
    expect(handlers[op]).not.toHaveBeenCalled()
    const ok = await adapter!.invoke(
      {
        op,
        session_id: SESSION_ID,
        modeling: {
          rings_mm: [first, second, second.map(([x, y]) => [x, y, 1.001])],
          persistence: 'bake',
        },
      },
      execMain(),
    )
    expect(asRecord(ok).ok).toBe(true)
    expect(handlers[op]).toHaveBeenCalledTimes(1)
  })
  it('enforces strictly ordered stack stations with either direction up to 512 entries', async () => {
    const op = 'modeling_stack_create'
    const { adapter, handlers } = buildAdapter(
      envFor('desktop', [...KERNEL_ENABLE, '8.3']),
      'desktop',
    )
    const send = async (values: number[]) =>
      asRecord(
        await adapter!.invoke(
          {
            op,
            session_id: SESSION_ID,
            modeling: {
              sections_mm: values.map((at) => ({
                at,
                points: [
                  [0, 0],
                  [10, 0],
                  [0, 10],
                ],
              })),
              persistence: 'bake',
            },
          },
          execMain(),
        ),
      )
    for (const values of [
      [0, 1, 1],
      [4, 3, 5],
      [0, 3, 2],
      Array.from({ length: 513 }, (_, i) => i),
    ]) {
      expect(await send(values)).toMatchObject({
        ok: false,
        failure: { code: 'invalid_params', scene_changed: false },
      })
    }
    expect(handlers[op]).not.toHaveBeenCalled()
    expect((await send([30, 20, 0])).ok).toBe(true)
    expect((await send(Array.from({ length: 512 }, (_, i) => i))).ok).toBe(true)
    expect(handlers[op]).toHaveBeenCalledTimes(2)
  })
  it('projects only a consistent no-reduction measurement from the attempted decimation', async () => {
    const decimation = { status: 'not_reduced', before_triangles: 320, after_triangles: 320 }
    const { invoke, render } = mount('desktop', (op) => ({
      op,
      ok: false,
      committed: false,
      complete: false,
      targets: [RES],
      affected: [],
      observations: [],
      artifacts: [],
      persistence: null,
      decimation: { ...decimation, path: RAW_PATH },
      failure: { code: 'unsupported', scene_changed: false, recovery: 'compensated' },
    }))
    const value = await invoke(decimate, sampleArgsFor(decimate))
    expect(value.ok).toBe(false)
    expect(render(value).decimation).toStrictEqual(decimation)
    expect(JSON.stringify(render(value))).not.toContain('secret')
  })
})

describe('migrated scene descriptors and independent selectors', () => {
  it('groups generated descriptors into 7 effects, 13 immediate, 1 join, 2 mesh and 3 sculpt plus 6 pure compute', () => {
    expect(BASE_OPS).toHaveLength(9)
    expect(GRAPH_OPS).toHaveLength(11)
    expect(P_OPS).toHaveLength(48)
    expect(EFFECT_OPS).toHaveLength(7)
    expect(IMMEDIATE_OPS).toHaveLength(13)
    expect(JOIN_OPS).toEqual(['modeling_join_world_space'])
    expect(MESH_OPS).toHaveLength(2)
    expect(SCULPT_OPS).toHaveLength(3)
    expect(NEW_SCENE_OPS).toHaveLength(26)
    expect(PURE_OPS).toHaveLength(6)
    for (const op of NEW_SCENE_OPS) {
      expect(descriptorMap.get(op)?.owner, op).toBe('P')
      expect(descriptorMap.get(op)?.tier, op).toBe('blender-session')
    }
    for (const op of PURE_OPS) {
      expect(descriptorMap.get(op)?.owner, op).toBe('C')
      expect(descriptorMap.get(op)?.tier, op).toBe('pure-compute')
      expect(descriptorMap.get(op)?.effect, op).toBe('read')
    }
  })

  it('derives semantic categories from generated descriptors without positional guessing', () => {
    expect(migrationCategoryOf('modeling_unknown')).toBeNull()
    expect(migrationCategoryOf('modeling_effect_unknown')).toBeNull()
    expect(migrationCategoryOf('modeling_immediate_unknown')).toBeNull()
    for (const op of [BOX_OP, 'modeling_observe', 'modeling_evaluate', 'modeling_gn_catalog']) {
      expect(migrationCategoryOf(op), op).toBeNull()
    }
    for (const op of PURE_OPS) expect(migrationCategoryOf(op), op).toBeNull()
    for (const op of EFFECT_OPS) expect(migrationCategoryOf(op), op).toBe('effect')
    for (const op of IMMEDIATE_OPS) expect(migrationCategoryOf(op), op).toBe('immediate')
    for (const op of JOIN_OPS) expect(migrationCategoryOf(op), op).toBe('join')
    for (const op of MESH_OPS) expect(migrationCategoryOf(op), op).toBe('mesh')
    for (const op of SCULPT_OPS) expect(migrationCategoryOf(op), op).toBe('sculpt')
    expect(new Set(NEW_SCENE_OPS)).toEqual(
      new Set([...EFFECT_OPS, ...IMMEDIATE_OPS, ...JOIN_OPS, ...MESH_OPS, ...SCULPT_OPS]),
    )
  })
})

describe('migrated scene adapter gating', () => {
  const selected = (enable: readonly string[]) => {
    const enabled = new Set<string>([...BASE_OPS, ...enable])
    return P_OPS.filter((op) => enabled.has(op))
  }

  it.each(['web', 'desktop'] as const)(
    'exposes each migrated slice only when its own switch and kernel prerequisites are enabled on %s',
    (profile) => {
      const other = profile === 'web' ? 'desktop' : 'web'
      const cases: Array<[string[], string[]]> = [
        [[...KERNEL_ENABLE], [...BASE_OPS]],
        [[...KERNEL_ENABLE, '8.2'], selected([...EFFECT_OPS])],
        [[...KERNEL_ENABLE, '8.3'], selected([...PRIMITIVE_OPS])],
        [[...KERNEL_ENABLE, '8.4'], selected([...JOIN_OPS])],
        [[...KERNEL_ENABLE, '8.5'], selected([...MESH_OPS])],
        [[...KERNEL_ENABLE, '8.6'], selected([...SCULPT_OPS])],
        [
          [...KERNEL_ENABLE, '8.2', '8.4', '8.6'],
          selected([...EFFECT_OPS, ...JOIN_OPS, ...SCULPT_OPS]),
        ],
        [
          [...KERNEL_ENABLE, '8.2', '8.3', '8.4', '8.5', '8.6'],
          selected([...EFFECT_OPS, ...PRIMITIVE_OPS, ...JOIN_OPS, ...MESH_OPS, ...SCULPT_OPS]),
        ],
      ]
      for (const [enable, expected] of cases) {
        const env = envFor(profile, enable)
        const { adapter, handlers } = buildAdapter(env, profile)
        expect(adapter?.ops, enable.join(',')).toEqual(expected)
        expect(adapter?.kernel?.legalOps(), enable.join(',')).toEqual(expected)
        const parameters = JSON.stringify(adapter?.kernel?.parameters())
        for (const op of NEW_SCENE_OPS) {
          expect(parameters.includes('"' + op + '"'), op).toBe(expected.includes(op))
        }
        for (const op of P_OPS) expect(handlers[op], op).not.toHaveBeenCalled()
        const otherAdapter = buildAdapter(env, other).adapter
        expect(otherAdapter, enable.join(',')).toBeUndefined()
      }
      for (const slice of ['8.2', '8.4', '8.5', '8.6']) {
        for (const omitted of KERNEL_ENABLE) {
          const partial = envFor(
            profile,
            [...KERNEL_ENABLE, slice].filter((id) => id !== omitted),
          )
          expect(buildAdapter(partial, profile).adapter, slice + '/' + omitted).toBeUndefined()
        }
      }
      for (const version of ['0.4.0-alpha.1', '0.4.0-alpha.3', '0.4.0-alpha.2+local']) {
        expect(
          buildAdapter(envFor(profile, [...KERNEL_ENABLE, '8.2'], version), profile).adapter,
          version,
        ).toBeUndefined()
      }
      expect(
        buildAdapter(envFor(profile, [...KERNEL_ENABLE, '8.2', '3.1']), profile).adapter,
      ).toBeUndefined()
    },
  )

  it('rechecks every migrated slice on the next call and revokes without replay', async () => {
    const cases: Array<{ slice: string; op: string }> = [
      { slice: '8.2', op: 'modeling_effect_list' },
      { slice: '8.3', op: 'modeling_shade_flat' },
      { slice: '8.4', op: 'modeling_join_world_space' },
      { slice: '8.5', op: 'modeling_mesh_repair' },
      { slice: '8.6', op: 'modeling_sculpt_multires' },
    ]
    for (const entry of cases) {
      const env = envFor('web', [...KERNEL_ENABLE, entry.slice])
      const { adapter, handlers } = buildAdapter(env)
      const tool = defineTestTool(
        adapter!.kernel!.parameters(),
        adapter!.kernel!.outputSchema(),
        (args, exec) => adapter!.invoke(asRecord(args), exec),
      )
      const input = sampleArgsFor(entry.op)
      const expected = domainFor(entry.op, input)
      const args = { op: entry.op, modeling: input, session_id: 'sess-1' }
      expect(violations(tool.parameters, { op: entry.op, modeling: input }), entry.op).toEqual([])
      const first = asRecord(await tool.execute(args, {}))
      expect(first.ok, entry.op).toBe(true)
      expect(first.op, entry.op).toBe(entry.op)
      expect(first.failure, entry.op).toBeNull()
      expect(first.persistence, entry.op).toBe(expected.persistence ?? null)
      expect(first.targets, entry.op).toEqual(expected.targets ?? [])
      expect(first.affected, entry.op).toEqual(expected.affected ?? [])
      expect(violations(tool.output.schema, first), entry.op).toEqual([])
      expect(handlers[entry.op], entry.op).toHaveBeenCalledTimes(1)
      const before = handlers[entry.op].mock.calls.length
      env[KEY] = JSON.stringify({ web: { version: ALPHA2, enable: [...KERNEL_ENABLE] } })
      expect(adapter!.kernel!.legalOps(), entry.op).not.toContain(entry.op)
      const closed = asRecord(await tool.execute(args, {}))
      expect(closed.ok, entry.op).toBe(false)
      expect(asRecord(closed.failure).code, entry.op).toBe('unsupported')
      expect(handlers[entry.op], entry.op).toHaveBeenCalledTimes(before)
      env[KEY] = JSON.stringify({
        web: { version: ALPHA2, enable: [...KERNEL_ENABLE, entry.slice] },
      })
      const restored = asRecord(await tool.execute(args, {}))
      expect(restored.ok, entry.op).toBe(true)
      expect(restored.op, entry.op).toBe(entry.op)
      expect(restored.failure, entry.op).toBeNull()
      expect(violations(tool.output.schema, restored), entry.op).toEqual([])
      expect(handlers[entry.op], entry.op).toHaveBeenCalledTimes(before + 1)
    }
  })

  it('accepts every migrated scene action through real SDK validation and strict receipts', async () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.2', '8.3', '8.4', '8.5', '8.6'])
    const { adapter, handlers } = buildAdapter(env)
    const tool = defineTestTool(
      adapter!.kernel!.parameters(),
      adapter!.kernel!.outputSchema(),
      (args, exec) => adapter!.invoke(asRecord(args), exec),
    )
    const props = asRecord(asRecord(tool.parameters).properties)
    const enumOps = asRecord(props.op).enum as string[]
    for (const op of NEW_SCENE_OPS) {
      expect(enumOps, op).toContain(op)
      const input = sampleArgsFor(op)
      expect(violations(tool.parameters, { op, modeling: input }), op).toEqual([])
      const result = asRecord(await tool.execute({ op, modeling: input, session_id: 'sess-1' }, {}))
      const expected = domainFor(op, input)
      expect(result.ok, op).toBe(true)
      expect(result.op, op).toBe(op)
      expect(result.failure, op).toBeNull()
      expect(result.persistence, op).toBe(expected.persistence ?? null)
      expect(result.targets, op).toEqual(expected.targets ?? [])
      expect(result.affected, op).toEqual(expected.affected ?? [])
      expect(result.observations, op).toEqual(expected.observations ?? [])
      expect(result.artifacts, op).toEqual(expected.artifacts ?? [])
      expect(violations(tool.output.schema, result), op).toEqual([])
      expect(handlers[op], op).toHaveBeenCalledTimes(1)
    }
  })
})

describe('migrated scene readiness', () => {
  it('exposes every migrated action from the real installed python modules and fails closed when a real dependency is missing', () => {
    const readiness = resolveKernelReadiness()
    expect(readiness.gateway).toBe(true)
    expect(readiness.kernel).toBe(true)
    expect(readiness.ready).toBe(true)
    expect(readiness.ops).toEqual(P_OPS)
    const domain = path.dirname(path.dirname(kernelDispatchPath()))
    for (const op of MIGRATION_FILES) {
      expect(existsSync(path.resolve(domain, op)), op).toBe(true)
    }
    const normalized = (file: string) => file.replace(/\\/g, '/')
    const missingAdapters = resolveKernelReadiness({
      exists: (file) =>
        existsSync(file) && !normalized(file).endsWith('actions/protected_adapters.py'),
    })
    expect(missingAdapters.kernel).toBe(true)
    expect(missingAdapters.ready).toBe(true)
    for (const op of BASE_OPS) expect(missingAdapters.ops, op).toContain(op)
    for (const op of [...MESH_OPS, ...SCULPT_OPS]) {
      expect(missingAdapters.ops, op).not.toContain(op)
    }
    for (const op of [...EFFECT_OPS, ...IMMEDIATE_OPS, ...JOIN_OPS]) {
      expect(missingAdapters.ops, op).toContain(op)
    }
    const missingCompensation = resolveKernelReadiness({
      exists: (file) => existsSync(file) && !normalized(file).endsWith('immediate/compensation.py'),
    })
    for (const op of IMMEDIATE_OPS) expect(missingCompensation.ops, op).not.toContain(op)
    for (const op of [...EFFECT_OPS, ...JOIN_OPS, ...MESH_OPS, ...SCULPT_OPS]) {
      expect(missingCompensation.ops, op).toContain(op)
    }
    const commentedRoute = resolveKernelReadiness({
      readText: (file) =>
        normalized(file).endsWith('actions/dispatch.py')
          ? readFileSync(file, 'utf8').replace(
              'from . import migration',
              '# from . import migration',
            )
          : readFileSync(file, 'utf8'),
    })
    for (const op of NEW_SCENE_OPS) expect(commentedRoute.ops, op).not.toContain(op)
    for (const op of BASE_OPS) expect(commentedRoute.ops, op).toContain(op)
  })

  it('includes all migrated categories only when dispatch, migration routing, protected modules and dependencies exist', () => {
    const ready = resolveKernelReadiness(fakeReadiness())
    expect(ready.gateway).toBe(true)
    expect(ready.kernel).toBe(true)
    expect(ready.ready).toBe(true)
    expect(ready.ops).toEqual([...BASE_OPS, BOX_OP, ...NEW_SCENE_OPS])
    for (const op of NEW_SCENE_OPS) expect(ready.ops).toContain(op)
  })

  it('hides only the category whose module or dependency is missing while keeping base and other categories', () => {
    const cases: Array<[string, string[]]> = [
      ['actions/protected_effects.py', EFFECT_OPS],
      ['effects/spec.py', EFFECT_OPS],
      ['effects/handlers.py', EFFECT_OPS],
      ['actions/protected_immediate.py', IMMEDIATE_OPS],
      ['immediate/compensation.py', IMMEDIATE_OPS],
      ['immediate/primitives.py', IMMEDIATE_OPS],
      ['actions/protected_join.py', JOIN_OPS],
      ['immediate/join.py', JOIN_OPS],
      ['actions/protected_adapters.py', [...MESH_OPS, ...SCULPT_OPS]],
      ['adapters/mesh_fix.py', [...MESH_OPS, ...SCULPT_OPS]],
      ['../kernel/kit.py', [...MESH_OPS, ...SCULPT_OPS]],
      ['actions/migration.py', NEW_SCENE_OPS],
    ]
    for (const [missing, hidden] of cases) {
      const partial = resolveKernelReadiness(fakeReadiness({ missing: [missing] }))
      expect(partial.kernel, missing).toBe(true)
      expect(partial.ready, missing).toBe(true)
      for (const op of BASE_OPS) expect(partial.ops, missing + '/' + op).toContain(op)
      for (const op of hidden) expect(partial.ops, missing + '/' + op).not.toContain(op)
      for (const op of NEW_SCENE_OPS.filter((entry) => !hidden.includes(entry))) {
        expect(partial.ops, missing + '/' + op).toContain(op)
      }
    }
  })

  it('rejects single-quoted or commented dispatch entries and spoofed migration routes conservatively', () => {
    const singleQuoted = resolveKernelReadiness(fakeReadiness({ quote: "'" }))
    expect(singleQuoted.kernel).toBe(true)
    expect(singleQuoted.ops).toEqual(BASE_OPS)

    const commentedRoute = resolveKernelReadiness(
      fakeReadiness({ includeMigrationRoute: false, includeMigrationComment: true }),
    )
    expect(commentedRoute.kernel).toBe(true)
    expect(commentedRoute.ops).not.toContain(EFFECT_OPS[0])
    expect(commentedRoute.ops).not.toContain(IMMEDIATE_OPS[0])
    for (const op of BASE_OPS) expect(commentedRoute.ops, op).toContain(op)

    const missingRoute = resolveKernelReadiness(fakeReadiness({ includeMigrationRoute: false }))
    expect(missingRoute.ops.filter((op) => NEW_SCENE_OPS.includes(op))).toEqual([])
    expect(missingRoute.ops).toContain(BASE_OPS[0])

    const commentOnlyImpl = resolveKernelReadiness(
      fakeReadiness({
        implemented: P_OPS.filter((op) => !EFFECT_OPS.includes(op)),
        effects: defaultEffects(P_OPS.filter((op) => !EFFECT_OPS.includes(op))),
      }),
    )
    for (const op of EFFECT_OPS) expect(commentOnlyImpl.ops, op).not.toContain(op)
    for (const op of IMMEDIATE_OPS) expect(commentOnlyImpl.ops, op).toContain(op)

    const tampered = {
      ...defaultEffects(P_OPS),
      modeling_effect_add: 'read',
    }
    const tamperedReady = resolveKernelReadiness(fakeReadiness({ effects: tampered }))
    expect(tamperedReady.ops).not.toContain('modeling_effect_add')
    expect(tamperedReady.ops).toContain('modeling_effect_list')
  })

  it('requires real execute signatures, migration category routing and a non-stub provider', () => {
    const commentedExecute = resolveKernelReadiness(
      fakeReadiness({
        sources: {
          'actions/protected_effects.py':
            '# def execute(op, value, trusted, *, scene=None):\n"""def execute(op, value, trusted, *, scene=None):"""\n',
        },
      }),
    )
    expect(commentedExecute.ops).not.toContain('modeling_effect_list')
    expect(commentedExecute.ops).toContain('modeling_shade_flat')

    const wrongSignature = resolveKernelReadiness(
      fakeReadiness({
        sources: {
          'actions/protected_immediate.py': 'def execute(op, value, trusted):\n    return {}\n',
        },
      }),
    )
    expect(wrongSignature.ops).not.toContain('modeling_shade_flat')
    expect(wrongSignature.ops).toContain('modeling_effect_list')

    const commentedRouting = resolveKernelReadiness(
      fakeReadiness({
        migrationSource: `from . import protected_effects, protected_immediate, protected_join, protected_adapters

def execute(op, value, trusted, *, scene=None):
    # return protected_effects.execute(op, value, trusted, scene=scene)
    if op.startswith("modeling_join_"):
        return protected_join.execute(op, value, trusted, scene=scene)
    if op.startswith("modeling_mesh_") or op.startswith("modeling_sculpt_"):
        return protected_adapters.execute(op, value, trusted, scene=scene)
    return protected_immediate.execute(op, value, trusted, scene=scene)
`,
      }),
    )
    expect(commentedRouting.ops).not.toContain('modeling_effect_list')
    expect(commentedRouting.ops).toContain('modeling_join_world_space')
    expect(commentedRouting.ops).toContain('modeling_shade_flat')

    const stubProvider = resolveKernelReadiness(
      fakeReadiness({
        sources: { 'kernel/kit.py': '"""stub"""\n' },
      }),
    )
    const noFixedApi = resolveKernelReadiness(
      fakeReadiness({
        sources: { 'kernel/kit.py': 'def helper():\n    pass\n' },
      }),
    )
    for (const op of [...MESH_OPS, ...SCULPT_OPS]) {
      expect(noFixedApi.ops, op).not.toContain(op)
    }
    expect(noFixedApi.ops).toContain('modeling_effect_list')
    for (const op of [...MESH_OPS, ...SCULPT_OPS]) expect(stubProvider.ops, op).not.toContain(op)
    for (const op of [...EFFECT_OPS, ...IMMEDIATE_OPS, ...JOIN_OPS]) {
      expect(stubProvider.ops, op).toContain(op)
    }
    for (const op of BASE_OPS) expect(stubProvider.ops, op).toContain(op)
  })
})

describe('migrated scene kernel transport wiring', () => {
  it('routes enabled migrated reads and writes through the trusted gateway contract and revokes dynamically', async () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.2', '8.3', '8.4', '8.5', '8.6'])
    const gateway = fakeGatewayBinding((_path, body) => {
      const modeling = asRecord(body.modeling)
      return domainFor(String(modeling.op), asRecord(modeling.input))
    })
    const binding = createKernelTransportBinding({
      binding: gateway.binding,
      selectors: operatorSelectors('web', env),
      workflow: workflowSelectors('web', env),
      readiness: fakeReadiness(),
    })
    expect(binding?.ops).toEqual([...BASE_OPS, BOX_OP, ...NEW_SCENE_OPS])
    expect(binding?.kernel?.legalOps()).toEqual([...BASE_OPS, BOX_OP, ...NEW_SCENE_OPS])
    const exec = execMain()
    const run = (args: JsonRecord) =>
      EXEC_CTX.run(
        {
          caller: { hostId: 'host-a', dshSessionId: 'root', agentId: 'root', role: 'main' },
          signal: new AbortController().signal,
        },
        () => binding!.invoke(args, exec),
      )
    const listed = asRecord(
      await run({ op: 'modeling_effect_list', modeling: { target: RES }, session_id: SESSION_ID }),
    )
    expect(listed.ok).toBe(true)
    expect(listed.op).toBe('modeling_effect_list')
    const planCall = gateway.calls.find((entry) => entry.path === '/plan')
    expect(planCall?.body).toEqual({
      modeling: { version: 1, op: 'modeling_effect_list', input: { target: RES } },
      sessionId: SESSION_ID,
      instanceId: INSTANCE_ID,
    })
    const shaded = asRecord(
      await run({
        op: 'modeling_shade_flat',
        modeling: { target: RES, persistence: 'bake' },
        session_id: SESSION_ID,
      }),
    )
    expect(shaded.ok).toBe(true)
    expect(shaded.persistence).toBe('bake')
    const actCall = gateway.calls.find((entry) => entry.path === '/act')
    expect(actCall?.body).toEqual({
      modeling: {
        version: 1,
        op: 'modeling_shade_flat',
        input: { target: RES, persistence: 'bake' },
      },
      sessionId: SESSION_ID,
      instanceId: INSTANCE_ID,
      py: true,
      write_scope: 'exclusive',
    })
    env[KEY] = JSON.stringify({
      web: { version: ALPHA2, enable: [...KERNEL_ENABLE, '8.3'] },
    })
    const before = gateway.calls.length
    const withdrawn = asRecord(
      await run({ op: 'modeling_effect_list', modeling: { target: RES }, session_id: SESSION_ID }),
    )
    expect(withdrawn.ok).toBe(false)
    expect(asRecord(withdrawn.failure).code).toBe('unsupported')
    expect(gateway.calls.length).toBe(before)
    const stillWorks = asRecord(
      await run({
        op: 'modeling_shade_flat',
        modeling: { target: RES, persistence: 'bake' },
        session_id: SESSION_ID,
      }),
    )
    expect(stillWorks.ok).toBe(true)
  })

  it('wires the real installed readiness through the kernel transport and rejects missing real modules', async () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.2', '8.3', '8.4', '8.5', '8.6'])
    const gateway = fakeGatewayBinding((_path, body) => {
      const modeling = asRecord(body.modeling)
      return domainFor(String(modeling.op), asRecord(modeling.input))
    })
    const binding = createKernelTransportBinding({
      binding: gateway.binding,
      selectors: operatorSelectors('web', env),
      workflow: workflowSelectors('web', env),
    })
    const expected = P_OPS.filter(
      (op) => BASE_OPS.includes(op) || op === BOX_OP || NEW_SCENE_OPS.includes(op),
    )
    expect(binding?.ops).toEqual(expected)
    expect(binding?.kernel?.legalOps()).toEqual(expected)
    const exec = execMain()
    const run = (op: string) =>
      EXEC_CTX.run(
        {
          caller: { hostId: 'host-a', dshSessionId: 'root', agentId: 'root', role: 'main' },
          signal: new AbortController().signal,
        },
        () => binding!.invoke({ op, modeling: sampleArgsFor(op), session_id: SESSION_ID }, exec),
      )
    for (const op of NEW_SCENE_OPS) {
      const expectedDomain = domainFor(op, sampleArgsFor(op))
      const before = gateway.calls.length
      const result = asRecord(await run(op))
      expect(result.ok, op).toBe(true)
      expect(result.op, op).toBe(op)
      expect(result.failure, op).toBeNull()
      expect(result.persistence, op).toBe(expectedDomain.persistence ?? null)
      expect(result.targets, op).toEqual(expectedDomain.targets ?? [])
      expect(result.affected, op).toEqual(expectedDomain.affected ?? [])
      const calls = gateway.calls.slice(before)
      const transportCall = calls.find((entry) => entry.path === '/plan' || entry.path === '/act')
      expect(transportCall?.path, op).toBe(
        descriptorMap.get(op)?.effect === 'read' ? '/plan' : '/act',
      )
      if (descriptorMap.get(op)?.effect === 'write') {
        expect(asRecord(transportCall?.body).write_scope, op).toBe('exclusive')
        expect(asRecord(transportCall?.body).py, op).toBe(true)
      }
    }
    const partialGateway = fakeGatewayBinding((_path, body) => {
      const modeling = asRecord(body.modeling)
      return domainFor(String(modeling.op), asRecord(modeling.input))
    })
    const partial = createKernelTransportBinding({
      binding: partialGateway.binding,
      selectors: operatorSelectors('web', env),
      workflow: workflowSelectors('web', env),
      readiness: {
        exists: (file) =>
          existsSync(file) && !file.replace(/\\/g, '/').endsWith('actions/protected_adapters.py'),
      },
    })
    expect(partial?.ops).not.toContain('modeling_mesh_repair')
    expect(partial?.ops).not.toContain('modeling_sculpt_multires')
    expect(partial?.ops).toContain('modeling_effect_list')
    const denied = asRecord(
      await EXEC_CTX.run(
        {
          caller: { hostId: 'host-a', dshSessionId: 'root', agentId: 'root', role: 'main' },
          signal: new AbortController().signal,
        },
        () =>
          partial!.invoke(
            {
              op: 'modeling_mesh_repair',
              modeling: sampleArgsFor('modeling_mesh_repair'),
              session_id: SESSION_ID,
            },
            exec,
          ),
      ),
    )
    expect(denied.ok).toBe(false)
    expect(
      partialGateway.calls.filter((entry) => entry.path === '/plan' || entry.path === '/act'),
    ).toHaveLength(0)
    const allowed = asRecord(
      await EXEC_CTX.run(
        {
          caller: { hostId: 'host-a', dshSessionId: 'root', agentId: 'root', role: 'main' },
          signal: new AbortController().signal,
        },
        () =>
          partial!.invoke(
            {
              op: 'modeling_effect_list',
              modeling: sampleArgsFor('modeling_effect_list'),
              session_id: SESSION_ID,
            },
            exec,
          ),
      ),
    )
    expect(allowed.ok).toBe(true)
  })

  it('keeps base transport working when migration modules are absent', async () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.2', '8.3'])
    const gateway = fakeGatewayBinding((_path, body) => {
      const modeling = asRecord(body.modeling)
      return domainFor(String(modeling.op), asRecord(modeling.input))
    })
    const binding = createKernelTransportBinding({
      binding: gateway.binding,
      selectors: operatorSelectors('web', env),
      workflow: workflowSelectors('web', env),
      readiness: fakeReadiness({ missing: ['actions/migration.py'] }),
    })
    expect(binding?.ops).toEqual([...BASE_OPS, BOX_OP])
    expect(binding?.ops).not.toContain('modeling_effect_list')
    const exec = execMain()
    const result = asRecord(
      await EXEC_CTX.run(
        {
          caller: { hostId: 'host-a', dshSessionId: 'root', agentId: 'root', role: 'main' },
          signal: new AbortController().signal,
        },
        () =>
          binding!.invoke(
            { op: 'modeling_effect_list', modeling: { target: RES }, session_id: SESSION_ID },
            exec,
          ),
      ),
    )
    expect(result.ok).toBe(false)
    expect(['invalid_params', 'unsupported']).toContain(asRecord(result.failure).code)
    expect(
      gateway.calls.filter((entry) => entry.path === '/plan' || entry.path === '/act'),
    ).toHaveLength(0)
  })
})

describe('migrated scene safe presentation', () => {
  function receipt(domain: JsonRecord, op = 'modeling_effect_list'): JsonRecord {
    return {
      version: 1,
      ok: true,
      op,
      targets: [RES],
      affected: [],
      persistence: null,
      observations: [],
      artifacts: [],
      failure: null,
      domain,
      summary: {
        ok: true,
        op,
        persistence: null,
        targets: 1,
        affected: 0,
        observations: 0,
        artifacts: 0,
        failure: null,
      },
    }
  }

  it('projects only bounded safe migration facts and never echoes secrets, paths or raw blobs', () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.2'])
    const { adapter } = buildAdapter(env)
    const domain: JsonRecord = {
      ok: true,
      committed: false,
      complete: true,
      targets: [RES],
      affected: [],
      observations: [],
      artifacts: [],
      failure: null,
      effect: 'bevel',
      count: 1,
      modifier: MOD,
      stack: [
        {
          modifier: MOD,
          effect: 'bevel',
          type: 'BEVEL',
          enabled: true,
          supported: true,
          parameters: { secret: SECRET, raw_path: RAW_PATH },
          bad_path: RAW_PATH,
          bad_secret: SECRET,
          bad_control: 'bad\nvalue',
        },
        {
          modifier: { id: 'bad', kind: 'object', revision: 1, generation: 0 },
          effect: 'x'.repeat(300),
        },
      ],
      private_blob: { secret: SECRET, raw_path: RAW_PATH },
      bad_path: RAW_PATH,
      bad_secret: SECRET,
    }
    const blocks = adapter!.render(receipt(domain)) as Array<{ type: string; text?: string }>
    const payload = JSON.parse(blocks[0]?.text ?? '{}') as JsonRecord
    const migration = asRecord(payload.migration)
    expect(migration.effect).toBe('bevel')
    expect(migration.count).toBe(1)
    expect(asRecord(migration.modifier)).toEqual(MOD)
    const stack = migration.stack as JsonRecord[]
    expect(stack).toHaveLength(1)
    expect(stack[0]).toMatchObject({
      modifier: MOD,
      effect: 'bevel',
      type: 'BEVEL',
      enabled: true,
      supported: true,
    })
    const text = JSON.stringify(payload)
    for (const forbidden of [
      SECRET,
      'sk-live-secret',
      RAW_PATH,
      'Users',
      'private_blob',
      'bad_path',
      'bad_secret',
      'bad_control',
      'parameters',
      'bad\nvalue',
    ]) {
      expect(text, forbidden).not.toContain(forbidden)
    }
    expect(text.length).toBeLessThan(4000)
  })

  it('leaves non-migration and malformed receipts unchanged without throwing', () => {
    const env = envFor('web', [...KERNEL_ENABLE, '8.2'])
    const { adapter } = buildAdapter(env)
    const domain: JsonRecord = {
      ok: true,
      stack: [{ modifier: MOD, effect: 'bevel', enabled: true }],
      private_blob: { secret: SECRET },
    }
    const observeBlocks = adapter!.render(receipt(domain, 'modeling_observe')) as Array<{
      text?: string
    }>
    const observe = JSON.parse(observeBlocks[0]?.text ?? '{}') as JsonRecord
    expect(observe.migration).toBeUndefined()

    const boxBlocks = adapter!.render(
      receipt({ ...domain, created: { object: RES } }, BOX_OP),
    ) as Array<{ text?: string }>
    expect((JSON.parse(boxBlocks[0]?.text ?? '{}') as JsonRecord).migration).toBeUndefined()

    for (const bad of [null, 'text', [], { ok: false, stack: [MOD] }, { ok: true, stack: 'bad' }]) {
      const rendered = adapter!.render(receipt(bad as unknown as JsonRecord)) as Array<{
        text?: string
      }>
      const payload = JSON.parse(rendered[0]?.text ?? '{}') as JsonRecord
      expect(payload.migration === undefined || typeof payload.migration === 'object').toBe(true)
      expect(JSON.stringify(payload)).not.toContain(SECRET)
    }
  })
})
