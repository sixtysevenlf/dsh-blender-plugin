/**
 * 迁移动作分类、真实新增参数约束与请求事实提取。
 * 原 box 的 isCreationOp 仍只在 registry 表示 modeling_box_create。
 */
import type { OperatorResourceRef, OperatorScopeFact, OperatorWriteRequest } from './types.js'

type JsonRecord = Record<string, unknown>

export const PURE_COMPUTE_OPS = ['modeling_surface_spec_normalize', 'modeling_surface_mesh_data', 'modeling_shape_plan', 'modeling_shape_draft', 'modeling_shape_draft_check', 'modeling_shape_help'] as const
export const EXTENDED_CREATION_OPS = ['modeling_cylinder_create', 'modeling_prism_create', 'modeling_loft_create', 'modeling_stack_create'] as const
export const COPY_OPS = ['modeling_mirror_create', 'modeling_array_create'] as const
export const JOIN_OP = 'modeling_join_world_space'
export const EFFECT_OPS = ['modeling_effect_list', 'modeling_effect_add', 'modeling_effect_set', 'modeling_effect_move', 'modeling_effect_enable', 'modeling_effect_remove', 'modeling_effect_bake'] as const
export const EFFECT_WRITE_OPS = EFFECT_OPS.filter((op) => op !== 'modeling_effect_list')
export const IMMEDIATE_EDIT_OPS = ['modeling_boolean_cut', 'modeling_hole_cut', 'modeling_slots_cut', 'modeling_bevel_bake', 'modeling_shade_auto', 'modeling_shade_flat', 'modeling_normals_recalc'] as const
export const IMMEDIATE_OPS = [...EXTENDED_CREATION_OPS, ...IMMEDIATE_EDIT_OPS, ...COPY_OPS]
export const MESH_FIX_OPS = ['modeling_mesh_repair', 'modeling_mesh_decimate'] as const
export const SCULPT_OPS = ['modeling_sculpt_remesh', 'modeling_sculpt_multires', 'modeling_sculpt_displace'] as const
export const MIGRATED_SCENE_OPS = [...EFFECT_OPS, ...IMMEDIATE_OPS, JOIN_OP, ...MESH_FIX_OPS, ...SCULPT_OPS]

const PURE_SET = new Set<string>(PURE_COMPUTE_OPS)
const EXTENDED_SET = new Set<string>(EXTENDED_CREATION_OPS)
const COPY_SET = new Set<string>(COPY_OPS)
const EFFECT_SET = new Set<string>(EFFECT_OPS)
const EFFECT_WRITE_SET = new Set<string>(EFFECT_WRITE_OPS)
const IMMEDIATE_SET = new Set<string>(IMMEDIATE_OPS)
const IMMEDIATE_EDIT_SET = new Set<string>(IMMEDIATE_EDIT_OPS)
const MESH_FIX_SET = new Set<string>(MESH_FIX_OPS)
const SCULPT_SET = new Set<string>(SCULPT_OPS)
const SCENE_SET = new Set<string>(MIGRATED_SCENE_OPS)

export const isPureComputeOp = (op: string): boolean => PURE_SET.has(op)
export const isExtendedCreationOp = (op: string): boolean => EXTENDED_SET.has(op)
export const isAnyCreationOp = (op: string): boolean => op === 'modeling_box_create' || EXTENDED_SET.has(op)
export const isCopyOp = (op: string): boolean => COPY_SET.has(op)
export const isJoinOp = (op: string): boolean => op === JOIN_OP
export const isEffectOp = (op: string): boolean => EFFECT_SET.has(op)
export const isEffectReadOp = (op: string): boolean => op === 'modeling_effect_list'
export const isEffectWriteOp = (op: string): boolean => EFFECT_WRITE_SET.has(op)
export const isImmediateOp = (op: string): boolean => IMMEDIATE_SET.has(op)
export const isImmediateEditOp = (op: string): boolean => IMMEDIATE_EDIT_SET.has(op)
export const isMeshFixOp = (op: string): boolean => MESH_FIX_SET.has(op)
export const isSculptOp = (op: string): boolean => SCULPT_SET.has(op)
export const isMigratedSceneOp = (op: string): boolean => SCENE_SET.has(op)
export const isMigratedOp = (op: string): boolean => SCENE_SET.has(op) || PURE_SET.has(op)
export const requiresExclusiveScope = (op: string): boolean => op === 'modeling_box_create' || EXTENDED_SET.has(op) || IMMEDIATE_SET.has(op) || op === JOIN_OP

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const RESOURCE_KINDS = new Set(['object', 'mesh', 'material', 'modifier', 'node_tree', 'scene_setting'])
const REF_KEYS = ['id', 'kind', 'revision', 'generation']

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function readRef(value: unknown): OperatorResourceRef | null {
  if (!isRecord(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== 4 || !REF_KEYS.every((key) => Object.hasOwn(value, key))) return null
  const { id, kind, revision, generation } = value
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) return null
  if (typeof kind !== 'string' || !RESOURCE_KINDS.has(kind)) return null
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) return null
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0) return null
  return { id, kind, revision, generation }
}
const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0) && Math.abs(value) <= Number.MAX_SAFE_INTEGER
const positiveNumber = (value: unknown): value is number => finiteNumber(value) && value > 0
const inRange = (value: unknown, min: number, max: number): value is number => finiteNumber(value) && value >= min && value <= max
const intIn = (value: unknown, min: number, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
const nonBlank = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const vec = (value: unknown, length: number): value is number[] => Array.isArray(value) && value.length === length && value.every(finiteNumber)
const optionalName = (args: JsonRecord): boolean => args.name === undefined || nonBlank(args.name)
const hasOwn = (args: JsonRecord, key: string): boolean => Object.hasOwn(args, key) && args[key] !== undefined

function boundedValue(value: unknown, depth: number, state: { nodes: number }): boolean {
  state.nodes += 1
  if (state.nodes > 4096 || depth > 16) return false
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return finiteNumber(value)
  if (typeof value === 'string') return value.length <= 4096
  if (Array.isArray(value)) {
    if (value.length > 1024) return false
    return value.every((entry) => boundedValue(entry, depth + 1, state))
  }
  if (!isRecord(value)) return false
  const keys = Object.keys(value)
  if (keys.length > 256) return false
  return keys.every(
    (key) => key !== '__proto__' && key !== 'constructor' && key !== 'prototype' && boundedValue(value[key], depth + 1, state),
  )
}
const boundedData = (value: unknown): boolean => isRecord(value) && boundedValue(value, 0, { nodes: 0 })

type FieldKind = 'mm_positive' | 'int' | 'angle' | 'float' | 'bool' | 'enum' | 'object_ref' | 'axes' | 'vec3'
interface FieldDef {
  kind: FieldKind
  min?: number
  max?: number
  choices?: readonly string[]
}
const EFFECT_FIELDS: Record<string, FieldDef> = {
  width_mm: { kind: 'mm_positive' },
  segments: { kind: 'int', min: 1, max: 64 },
  angle_deg: { kind: 'angle' },
  operation: { kind: 'enum', choices: ['difference', 'union', 'intersect'] },
  cutter: { kind: 'object_ref' },
  levels: { kind: 'int', min: 0, max: 6 },
  render_levels: { kind: 'int', min: 0, max: 6 },
  subdivision_type: { kind: 'enum', choices: ['catmull_clark', 'simple'] },
  thickness_mm: { kind: 'mm_positive' },
  offset: { kind: 'float', min: -1, max: 1 },
  use_even_offset: { kind: 'bool' },
  use_rim: { kind: 'bool' },
  axes: { kind: 'axes' },
  use_clip: { kind: 'bool' },
  use_mirror_merge: { kind: 'bool' },
  merge_threshold_mm: { kind: 'mm_positive' },
  count: { kind: 'int', min: 1, max: 100 },
  use_relative_offset: { kind: 'bool' },
  relative_offset: { kind: 'vec3' },
  use_constant_offset: { kind: 'bool' },
  constant_offset_mm: { kind: 'vec3' },
  use_merge_vertices: { kind: 'bool' },
}
const EFFECT_SPECS: Record<string, { fields: readonly string[]; required: readonly string[] }> = {
  bevel: { fields: ['width_mm', 'segments', 'angle_deg'], required: ['width_mm', 'segments', 'angle_deg'] },
  boolean: { fields: ['operation', 'cutter'], required: ['operation', 'cutter'] },
  subdivision_surface: { fields: ['levels', 'render_levels', 'subdivision_type'], required: ['levels'] },
  solidify: { fields: ['thickness_mm', 'offset', 'use_even_offset', 'use_rim'], required: ['thickness_mm'] },
  mirror: { fields: ['axes', 'use_clip', 'use_mirror_merge', 'merge_threshold_mm'], required: ['axes'] },
  array: { fields: ['count', 'use_relative_offset', 'relative_offset', 'use_constant_offset', 'constant_offset_mm', 'use_merge_vertices', 'merge_threshold_mm'], required: ['count'] },
}
const EFFECT_KINDS = new Set(Object.keys(EFFECT_SPECS))
const UPPER_AXES = new Set(['X', 'Y', 'Z'])
const LOWER_AXES = new Set(['x', 'y', 'z'])
const BOOLEAN_OPERATIONS = new Set(['difference', 'union', 'intersect'])
const SOLVER_MODES = new Set(['exact', 'fast'])
const REPAIR_ACTIONS = new Set(['merge_doubles', 'dissolve_degenerate', 'delete_loose', 'recalc_normals', 'fill_holes'])
const DECIMATE_MODES = new Set(['COLLAPSE', 'UNSUBDIV', 'DISSOLVE'])
const REMESH_MODES = new Set(['voxel', 'sharp', 'smooth', 'blocks'])
const BRUSH_KINDS = new Set(['draw', 'inflate', 'pinch', 'flatten', 'smooth', 'crease'])
const BRUSH_FALLOFFS = new Set(['smooth', 'linear', 'sphere', 'constant', 'sharp'])

function validEffectField(def: FieldDef, value: unknown, target: OperatorResourceRef): boolean {
  if (def.kind === 'mm_positive') return positiveNumber(value)
  if (def.kind === 'int') return intIn(value, def.min ?? 0, def.max ?? Number.MAX_SAFE_INTEGER)
  if (def.kind === 'angle') return inRange(value, 0, 180)
  if (def.kind === 'float') return finiteNumber(value) && value >= (def.min ?? -Infinity) && value <= (def.max ?? Infinity)
  if (def.kind === 'bool') return typeof value === 'boolean'
  if (def.kind === 'enum') return typeof value === 'string' && (def.choices ?? []).includes(value)
  if (def.kind === 'object_ref') {
    const ref = readRef(value)
    return ref !== null && ref.kind === 'object' && ref.id !== target.id
  }
  if (def.kind === 'axes') {
    return Array.isArray(value) && value.length >= 1 && value.length <= 3 && new Set(value).size === value.length && value.every((entry) => typeof entry === 'string' && LOWER_AXES.has(entry))
  }
  return vec(value, 3)
}
function validEffectAddParameters(kind: string, params: unknown, target: OperatorResourceRef): boolean {
  if (!isRecord(params)) return false
  const spec = EFFECT_SPECS[kind]
  const keys = Object.keys(params)
  if (!keys.every((key) => spec.fields.includes(key))) return false
  if (!spec.required.every((key) => keys.includes(key))) return false
  return keys.every((key) => validEffectField(EFFECT_FIELDS[key], params[key], target))
}
function validEffectSetParameters(params: unknown, target: OperatorResourceRef): boolean {
  if (!isRecord(params)) return false
  const keys = Object.keys(params)
  if (keys.length === 0 || !keys.every((key) => Object.hasOwn(EFFECT_FIELDS, key))) return false
  const covered = Object.values(EFFECT_SPECS).some((spec) => keys.every((key) => spec.fields.includes(key)))
  if (!covered) return false
  return keys.every((key) => validEffectField(EFFECT_FIELDS[key], params[key], target))
}
function validateEffectArgs(op: string, args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object') return false
  if (op === 'modeling_effect_list') return true
  if (op === 'modeling_effect_add') {
    const effect = args.effect
    if (typeof effect !== 'string' || !EFFECT_KINDS.has(effect)) return false
    if (args.persistence !== 'keep_live' && args.persistence !== 'bake') return false
    return validEffectAddParameters(effect, args.parameters, target)
  }
  const modifier = readRef(args.modifier)
  if (!modifier || modifier.kind !== 'modifier') return false
  if (op === 'modeling_effect_set') return validEffectSetParameters(args.parameters, target)
  if (op === 'modeling_effect_move') return intIn(args.index, 0, Number.MAX_SAFE_INTEGER)
  if (op === 'modeling_effect_enable') return typeof args.enabled === 'boolean'
  if (op === 'modeling_effect_remove') return true
  if (op === 'modeling_effect_bake') return args.persistence === 'bake'
  return false
}

const validProfile = (value: unknown): boolean => Array.isArray(value) && value.length >= 3 && value.length <= 4096 && value.every((entry) => vec(entry, 2))
const validRing = (value: unknown): boolean => Array.isArray(value) && value.length >= 3 && value.length <= 4096 && value.every((entry) => vec(entry, 3))
function validCylinderArgs(args: JsonRecord): boolean {
  if (!vec(args.p0_mm, 3) || !vec(args.p1_mm, 3)) return false
  if ((args.p0_mm as number[]).every((value, index) => value === (args.p1_mm as number[])[index])) return false
  if (!positiveNumber(args.radius_mm)) return false
  if (hasOwn(args, 'radius2_mm') && !positiveNumber(args.radius2_mm)) return false
  if (hasOwn(args, 'segments') && !intIn(args.segments, 3, 256)) return false
  return args.persistence === 'bake' && optionalName(args)
}
function validPrismArgs(args: JsonRecord): boolean {
  if (!validProfile(args.profile_mm)) return false
  if (typeof args.axis !== 'string' || !UPPER_AXES.has(args.axis)) return false
  if (!finiteNumber(args.a0_mm) || !finiteNumber(args.a1_mm) || args.a0_mm === args.a1_mm) return false
  return args.persistence === 'bake' && optionalName(args)
}
function validLoftArgs(args: JsonRecord): boolean {
  if (!Array.isArray(args.rings_mm) || args.rings_mm.length < 2 || args.rings_mm.length > 512) return false
  if (!args.rings_mm.every(validRing)) return false
  const width = (args.rings_mm[0] as unknown[]).length
  if (!args.rings_mm.every((ring) => (ring as unknown[]).length === width)) return false
  if (hasOwn(args, 'cap') && typeof args.cap !== 'boolean') return false
  return args.persistence === 'bake' && optionalName(args)
}
function validStackArgs(args: JsonRecord): boolean {
  if (!Array.isArray(args.sections_mm) || args.sections_mm.length < 2 || args.sections_mm.length > 512) return false
  let width: number | null = null
  for (const section of args.sections_mm) {
    if (!isRecord(section)) return false
    const keys = Object.keys(section)
    if (keys.length !== 2 || !Object.hasOwn(section, 'at') || !Object.hasOwn(section, 'points')) return false
    if (!finiteNumber(section.at) || !validProfile(section.points)) return false
    const count = (section.points as unknown[]).length
    if (width === null) width = count
    else if (width !== count) return false
  }
  if (hasOwn(args, 'axis') && (typeof args.axis !== 'string' || !UPPER_AXES.has(args.axis))) return false
  if (hasOwn(args, 'cap') && typeof args.cap !== 'boolean') return false
  return args.persistence === 'bake' && optionalName(args)
}
function validatePrimitiveArgs(op: string, args: JsonRecord): boolean {
  if (op === 'modeling_cylinder_create') return validCylinderArgs(args)
  if (op === 'modeling_prism_create') return validPrismArgs(args)
  if (op === 'modeling_loft_create') return validLoftArgs(args)
  if (op === 'modeling_stack_create') return validStackArgs(args)
  return false
}

function validBooleanCut(args: JsonRecord): boolean {
  const target = readRef(args.target)
  const cutter = readRef(args.cutter)
  if (!target || target.kind !== 'object' || !cutter || cutter.kind !== 'object' || target.id === cutter.id) return false
  if (hasOwn(args, 'operation') && !BOOLEAN_OPERATIONS.has(args.operation as string)) return false
  if (hasOwn(args, 'solver') && !SOLVER_MODES.has(args.solver as string)) return false
  return args.persistence === 'bake'
}
function validHoleCut(args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'bake') return false
  if (!Array.isArray(args.holes_mm) || args.holes_mm.length < 1 || args.holes_mm.length > 256) return false
  return args.holes_mm.every((hole) => {
    if (!isRecord(hole)) return false
    const keys = Object.keys(hole)
    if (keys.length !== 4 || !['center', 'axis', 'r', 'length'].every((key) => keys.includes(key))) return false
    return vec(hole.center, 3) && typeof hole.axis === 'string' && UPPER_AXES.has(hole.axis) && positiveNumber(hole.r) && positiveNumber(hole.length)
  })
}
function validSlotsCut(args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'bake') return false
  if (!Array.isArray(args.slots_mm) || args.slots_mm.length < 1 || args.slots_mm.length > 256) return false
  return args.slots_mm.every((slot) => Array.isArray(slot) && slot.length === 3 && slot.every((pair) => vec(pair, 2) && (pair as number[])[0] !== (pair as number[])[1]))
}
function validTargetOnly(args: JsonRecord, allowAngle: boolean): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'bake') return false
  if (!allowAngle) return true
  return !hasOwn(args, 'angle_deg') || inRange(args.angle_deg, 0, 180)
}
function validBevelBake(args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'bake') return false
  if (!positiveNumber(args.width_mm)) return false
  if (hasOwn(args, 'segments') && !intIn(args.segments, 1, 64)) return false
  return !hasOwn(args, 'angle_deg') || inRange(args.angle_deg, 0, 180)
}
function validMirrorArgs(args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'bake') return false
  if (hasOwn(args, 'axis') && (typeof args.axis !== 'string' || !UPPER_AXES.has(args.axis))) return false
  return optionalName(args)
}
function validArrayArgs(args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'bake') return false
  return intIn(args.count, 1, 256) && vec(args.offset_mm, 3) && optionalName(args)
}
function validateImmediateEditArgs(op: string, args: JsonRecord): boolean {
  if (op === 'modeling_boolean_cut') return validBooleanCut(args)
  if (op === 'modeling_hole_cut') return validHoleCut(args)
  if (op === 'modeling_slots_cut') return validSlotsCut(args)
  if (op === 'modeling_bevel_bake') return validBevelBake(args)
  if (op === 'modeling_shade_auto') return validTargetOnly(args, true)
  if (op === 'modeling_shade_flat' || op === 'modeling_normals_recalc') return validTargetOnly(args, false)
  return false
}
function validateCopyArgs(op: string, args: JsonRecord): boolean {
  if (op === 'modeling_mirror_create') return validMirrorArgs(args)
  if (op === 'modeling_array_create') return validArrayArgs(args)
  return false
}
function validateJoinArgs(args: JsonRecord): boolean {
  if (args.persistence !== 'bake' || args.consume_sources !== true) return false
  if (!Array.isArray(args.targets) || args.targets.length < 2 || args.targets.length > 256) return false
  const ids = new Set<string>()
  for (const entry of args.targets) {
    const ref = readRef(entry)
    if (!ref || ref.kind !== 'object' || ids.has(ref.id)) return false
    ids.add(ref.id)
  }
  return optionalName(args)
}

function validRepairArgs(args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'bake') return false
  if (hasOwn(args, 'actions')) {
    const actions = args.actions
    if (!Array.isArray(actions) || actions.length < 1 || actions.length > 5) return false
    if (new Set(actions).size !== actions.length) return false
    if (!actions.every((entry) => typeof entry === 'string' && REPAIR_ACTIONS.has(entry))) return false
  }
  if (hasOwn(args, 'merge_threshold') && !inRange(args.merge_threshold, 1e-9, 1.0)) return false
  if (hasOwn(args, 'eps_area') && !inRange(args.eps_area, 0.0, 1.0)) return false
  if (hasOwn(args, 'max_hole_edges') && !intIn(args.max_hole_edges, 3, 100000)) return false
  return true
}
function validDecimateArgs(args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'bake') return false
  const hasRatio = hasOwn(args, 'ratio')
  const hasTris = hasOwn(args, 'target_tris')
  if (hasRatio === hasTris) return false
  if (hasRatio && !inRange(args.ratio, 0.01, 1.0)) return false
  if (hasTris && !intIn(args.target_tris, 1, 1_000_000_000)) return false
  return !hasOwn(args, 'mode') || DECIMATE_MODES.has(args.mode as string)
}
function validateMeshArgs(op: string, args: JsonRecord): boolean {
  if (op === 'modeling_mesh_repair') return validRepairArgs(args)
  if (op === 'modeling_mesh_decimate') return validDecimateArgs(args)
  return false
}

function validRemeshArgs(args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'bake') return false
  const mode = hasOwn(args, 'mode') ? args.mode : 'voxel'
  if (typeof mode !== 'string' || !REMESH_MODES.has(mode)) return false
  if (mode === 'voxel') {
    if (hasOwn(args, 'octree_depth')) return false
    if (hasOwn(args, 'voxel_size') && (!finiteNumber(args.voxel_size) || args.voxel_size <= 0 || args.voxel_size > 100)) return false
    return !hasOwn(args, 'max_cells') || intIn(args.max_cells, 1000, 2_000_000_000)
  }
  if (hasOwn(args, 'voxel_size') || hasOwn(args, 'max_cells')) return false
  return !hasOwn(args, 'octree_depth') || intIn(args.octree_depth, 1, 12)
}
function validMultiresArgs(args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'keep_live') return false
  return intIn(args.levels, 1, 6)
}
function validStroke(stroke: unknown): boolean {
  if (!isRecord(stroke)) return false
  const allowed = ['brush', 'points', 'radius', 'strength', 'falloff', 'symmetry', 'invert']
  if (!Object.keys(stroke).every((key) => allowed.includes(key))) return false
  if (!Array.isArray(stroke.points) || stroke.points.length < 1 || stroke.points.length > 64) return false
  if (!stroke.points.every((point) => vec(point, 3))) return false
  if (!finiteNumber(stroke.radius) || stroke.radius <= 0 || stroke.radius > 1e6) return false
  if (hasOwn(stroke, 'brush') && !BRUSH_KINDS.has(stroke.brush as string)) return false
  if (hasOwn(stroke, 'strength') && !inRange(stroke.strength, 0, 10)) return false
  if (hasOwn(stroke, 'falloff') && !BRUSH_FALLOFFS.has(stroke.falloff as string)) return false
  if (hasOwn(stroke, 'invert') && typeof stroke.invert !== 'boolean') return false
  if (hasOwn(stroke, 'symmetry')) {
    const symmetry = stroke.symmetry
    if (!Array.isArray(symmetry) || symmetry.length > 3) return false
    if (new Set(symmetry).size !== symmetry.length) return false
    if (!symmetry.every((entry) => typeof entry === 'string' && LOWER_AXES.has(entry))) return false
  }
  return true
}
function validDisplaceArgs(args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object' || args.persistence !== 'bake') return false
  if (!Array.isArray(args.strokes) || args.strokes.length < 1 || args.strokes.length > 64) return false
  if (!args.strokes.every(validStroke)) return false
  return !hasOwn(args, 'use_mask') || typeof args.use_mask === 'boolean'
}
function validateSculptArgs(op: string, args: JsonRecord): boolean {
  if (op === 'modeling_sculpt_remesh') return validRemeshArgs(args)
  if (op === 'modeling_sculpt_multires') return validMultiresArgs(args)
  if (op === 'modeling_sculpt_displace') return validDisplaceArgs(args)
  return false
}
function validatePureArgs(op: string, args: JsonRecord): boolean {
  if (op === 'modeling_surface_spec_normalize' || op === 'modeling_surface_mesh_data') return boundedData(args.spec)
  if (op === 'modeling_shape_plan') {
    return (args.object_class === undefined || nonBlank(args.object_class)) && (args.family === undefined || nonBlank(args.family))
  }
  if (op === 'modeling_shape_draft') {
    return (args.object_class === undefined || nonBlank(args.object_class)) && (args.hint === undefined || nonBlank(args.hint))
  }
  if (op === 'modeling_shape_draft_check') return boundedData(args.record)
  if (op === 'modeling_shape_help') return Object.keys(args).length === 0
  return false
}

export function migrationScopeError(
  op: string,
  request: OperatorWriteRequest,
  scope: OperatorScopeFact,
): string | null | undefined {
  if (isExtendedCreationOp(op)) {
    if (scope.kind !== 'exclusive') return 'scope_forbidden'
    if (request.persistence !== 'bake') return 'invalid_params'
    if (request.primary || request.modifier || request.cutter || request.consuming) return 'invalid_params'
    if (request.orderedTargets.length > 0 || request.consumesSources) return 'invalid_params'
    return null
  }
  if (isCopyOp(op)) {
    if (scope.kind !== 'exclusive') return 'scope_forbidden'
    if (request.persistence !== 'bake' || !request.primary) return 'invalid_params'
    if (request.modifier || request.cutter || request.consuming) return 'invalid_params'
    return null
  }
  if (isJoinOp(op)) {
    if (scope.kind !== 'exclusive') return 'scope_forbidden'
    if (request.persistence !== 'bake' || !request.consumesSources || request.orderedTargets.length < 2) return 'invalid_params'
    if (request.modifier || request.cutter || request.consuming) return 'invalid_params'
    return null
  }
  if (isImmediateEditOp(op)) {
    if (scope.kind !== 'exclusive') return 'scope_forbidden'
    if (request.persistence !== 'bake' || !request.primary) return 'invalid_params'
    if (request.modifier || request.consuming) return 'invalid_params'
    if (op === 'modeling_boolean_cut' ? !request.cutter : request.cutter !== null) return 'invalid_params'
    return null
  }
  if (isEffectWriteOp(op) || isMeshFixOp(op) || isSculptOp(op)) {
    const ids: string[] = []
    if (request.primary) ids.push(request.primary.id)
    if (request.modifier) ids.push(request.modifier.id)
    if (request.cutter && (request.consuming || op === 'modeling_effect_add')) ids.push(request.cutter.id)
    if (scope.kind === 'resources' && !ids.every((id) => scope.resources.includes(id))) return 'scope_forbidden'
    if (request.consuming) return 'invalid_params'
    if (request.cutter && request.cutter.kind !== 'object') return 'invalid_params'
    return null
  }
  return undefined
}

export function validateMigrationArgs(op: string, args: JsonRecord): boolean {
  if (isPureComputeOp(op)) return validatePureArgs(op, args)
  if (isEffectOp(op)) return validateEffectArgs(op, args)
  if (isExtendedCreationOp(op)) return validatePrimitiveArgs(op, args)
  if (isImmediateEditOp(op)) return validateImmediateEditArgs(op, args)
  if (isCopyOp(op)) return validateCopyArgs(op, args)
  if (isJoinOp(op)) return validateJoinArgs(args)
  if (isMeshFixOp(op)) return validateMeshArgs(op, args)
  if (isSculptOp(op)) return validateSculptArgs(op, args)
  return true
}

export interface PrimitiveCreationFacts {
  readonly kind: 'cylinder' | 'prism' | 'loft' | 'stack'
  readonly p0?: [number, number, number]
  readonly p1?: [number, number, number]
  readonly radius?: number
  readonly radius2?: number
  readonly segments?: number
  readonly profile?: Array<[number, number]>
  readonly axis?: 'X' | 'Y' | 'Z'
  readonly a0?: number
  readonly a1?: number
  readonly rings?: Array<Array<[number, number, number]>>
  readonly sections?: Array<{ at: number; points: Array<[number, number]> }>
  readonly cap?: boolean
}
const toMeters = (value: number): number => value / 1000
const tuple3 = (values: number[]): [number, number, number] => [toMeters(values[0]), toMeters(values[1]), toMeters(values[2])]
const pair2 = (values: number[]): [number, number] => [toMeters(values[0]), toMeters(values[1])]
export function primitiveCreationFactsFromArgs(op: string, args: JsonRecord): PrimitiveCreationFacts | null {
  if (!validatePrimitiveArgs(op, args)) return null
  if (op === 'modeling_cylinder_create') {
    const radius = toMeters(args.radius_mm as number)
    return {
      kind: 'cylinder',
      p0: tuple3(args.p0_mm as number[]),
      p1: tuple3(args.p1_mm as number[]),
      radius,
      radius2: hasOwn(args, 'radius2_mm') ? toMeters(args.radius2_mm as number) : radius,
      segments: hasOwn(args, 'segments') ? (args.segments as number) : 24,
    }
  }
  if (op === 'modeling_prism_create') {
    return {
      kind: 'prism',
      profile: (args.profile_mm as number[][]).map(pair2),
      axis: args.axis as 'X' | 'Y' | 'Z',
      a0: toMeters(args.a0_mm as number),
      a1: toMeters(args.a1_mm as number),
    }
  }
  if (op === 'modeling_loft_create') {
    return { kind: 'loft', rings: (args.rings_mm as number[][][]).map((ring) => ring.map(tuple3)), cap: !hasOwn(args, 'cap') || args.cap === true }
  }
  return {
    kind: 'stack',
    sections: (args.sections_mm as Array<{ at: number; points: number[][] }>).map((section) => ({ at: toMeters(section.at), points: section.points.map(pair2) })),
    axis: (hasOwn(args, 'axis') ? args.axis : 'X') as 'X' | 'Y' | 'Z',
    cap: !hasOwn(args, 'cap') || args.cap === true,
  }
}
export function nestedEffectCutter(args: JsonRecord): OperatorResourceRef | null {
  if (!isRecord(args.parameters)) return null
  return readRef(args.parameters.cutter)
}
export function joinTargetRefs(args: JsonRecord): OperatorResourceRef[] {
  if (!Array.isArray(args.targets)) return []
  const out: OperatorResourceRef[] = []
  for (const entry of args.targets) {
    const ref = readRef(entry)
    if (ref) out.push(ref)
  }
  return out
}
