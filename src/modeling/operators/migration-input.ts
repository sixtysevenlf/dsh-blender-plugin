/** 迁移动作分类、真实新增参数约束与请求事实提取；isCreationOp 仍只在 registry 表示 modeling_box_create。 */
import { MODELING_ACTION_DESCRIPTORS } from '#shared/protocol/tool-surface.generated.js'
import type { OperatorResourceRef, OperatorScopeFact, OperatorWriteRequest } from './types.js'
type JsonRecord = Record<string, unknown>
const SESSION_DESCRIPTORS = MODELING_ACTION_DESCRIPTORS.filter(
  (entry) => entry.owner === 'P' && entry.tier === 'blender-session',
)
const SESSION_EFFECT = new Map<string, 'read' | 'write'>(
  SESSION_DESCRIPTORS.map((entry): [string, 'read' | 'write'] => [entry.op, entry.effect]),
)
const SESSION_OPS = new Set(SESSION_EFFECT.keys())
const PURE_OPS = new Set<string>(
  MODELING_ACTION_DESCRIPTORS.filter(
    (entry) => entry.owner === 'C' && entry.tier === 'pure-compute' && entry.effect === 'read',
  ).map((entry) => entry.op),
)
const sessionOp = (op: string): boolean => SESSION_OPS.has(op)
export const isPureComputeOp = (op: string): boolean => PURE_OPS.has(op)
export const isExtendedCreationOp = (op: string): boolean =>
  sessionOp(op) &&
  (op === 'modeling_cylinder_create' ||
    op === 'modeling_prism_create' ||
    op === 'modeling_loft_create' ||
    op === 'modeling_stack_create')
export const isImmediateEditOp = (op: string): boolean =>
  sessionOp(op) &&
  (op === 'modeling_boolean_cut' ||
    op === 'modeling_hole_cut' ||
    op === 'modeling_slots_cut' ||
    op === 'modeling_bevel_bake' ||
    op === 'modeling_shade_auto' ||
    op === 'modeling_shade_flat' ||
    op === 'modeling_normals_recalc')
export const isCopyOp = (op: string): boolean =>
  sessionOp(op) && (op === 'modeling_mirror_create' || op === 'modeling_array_create')
export const isJoinOp = (op: string): boolean => sessionOp(op) && op === 'modeling_join_world_space'
export const isEffectOp = (op: string): boolean =>
  sessionOp(op) && op.startsWith('modeling_effect_')
export const isEffectReadOp = (op: string): boolean =>
  isEffectOp(op) && SESSION_EFFECT.get(op) === 'read'
export const isEffectWriteOp = (op: string): boolean =>
  isEffectOp(op) && SESSION_EFFECT.get(op) === 'write'
export const isImmediateOp = (op: string): boolean =>
  isExtendedCreationOp(op) || isImmediateEditOp(op) || isCopyOp(op)
export const isMeshFixOp = (op: string): boolean => sessionOp(op) && op.startsWith('modeling_mesh_')
export const isSculptOp = (op: string): boolean =>
  sessionOp(op) && op.startsWith('modeling_sculpt_')
export const isAnyCreationOp = (op: string): boolean =>
  op === 'modeling_box_create' || isExtendedCreationOp(op)
export const isMigratedSceneOp = (op: string): boolean =>
  isEffectOp(op) || isImmediateOp(op) || isJoinOp(op) || isMeshFixOp(op) || isSculptOp(op)
export const isMigratedOp = (op: string): boolean => isMigratedSceneOp(op) || isPureComputeOp(op)
export const requiresExclusiveScope = (op: string): boolean =>
  op === 'modeling_box_create' || isExtendedCreationOp(op) || isImmediateOp(op) || isJoinOp(op)
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const RESOURCE_KINDS = new Set('object mesh material modifier node_tree scene_setting'.split(' '))
const REF_KEYS = ['id', 'kind', 'revision', 'generation']
const UPPER_AXES = new Set(['X', 'Y', 'Z'])
const LOWER_AXES = new Set(['x', 'y', 'z'])
const BOOLEAN_OPERATIONS = new Set(['difference', 'union', 'intersect'])
const SOLVER_MODES = new Set(['exact', 'fast'])
const REPAIR_ACTIONS = new Set(
  'merge_doubles dissolve_degenerate delete_loose recalc_normals fill_holes'.split(' '),
)
const DECIMATE_MODES = new Set(['COLLAPSE', 'UNSUBDIV', 'DISSOLVE'])
const REMESH_MODES = new Set(['voxel', 'sharp', 'smooth', 'blocks'])
const BRUSH_KINDS = new Set(['draw', 'inflate', 'pinch', 'flatten', 'smooth', 'crease'])
const BRUSH_FALLOFFS = new Set(['smooth', 'linear', 'sphere', 'constant', 'sharp'])
const BOOL_EFFECT_FIELDS = new Set(
  'use_even_offset use_rim use_clip use_mirror_merge use_relative_offset use_constant_offset use_merge_vertices'.split(
    ' ',
  ),
)
const EFFECT_NUMBER_RULES: Record<string, (value: number) => boolean> = {
  width_mm: (value) => value > 0,
  thickness_mm: (value) => value > 0,
  merge_threshold_mm: (value) => value > 0,
  segments: (value) => Number.isSafeInteger(value) && value >= 1 && value <= 64,
  angle_deg: (value) => value >= 0 && value <= 180,
  levels: (value) => Number.isSafeInteger(value) && value >= 0 && value <= 6,
  render_levels: (value) => Number.isSafeInteger(value) && value >= 0 && value <= 6,
  offset: (value) => value >= -1 && value <= 1,
  count: (value) => Number.isSafeInteger(value) && value >= 1 && value <= 100,
}
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const finiteNumber = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  !Object.is(value, -0) &&
  Math.abs(value) <= Number.MAX_SAFE_INTEGER
const positiveNumber = (value: unknown): value is number => finiteNumber(value) && value > 0
const inRange = (value: unknown, min: number, max: number): value is number =>
  finiteNumber(value) && value >= min && value <= max
const intIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
const nonBlank = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0
const optionalText = (value: unknown): boolean => value === undefined || nonBlank(value)
const vec = (value: unknown, length: number): value is number[] =>
  Array.isArray(value) && value.length === length && value.every(finiteNumber)
const hasOwn = (args: JsonRecord, key: string): boolean =>
  Object.hasOwn(args, key) && args[key] !== undefined
const optionalName = (args: JsonRecord): boolean => args.name === undefined || nonBlank(args.name)
function readRef(value: unknown): OperatorResourceRef | null {
  if (!isRecord(value)) return null
  const keys = Object.keys(value)
  if (keys.length !== 4 || !REF_KEYS.every((key) => Object.hasOwn(value, key))) return null
  const { id, kind, revision, generation } = value
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) return null
  if (typeof kind !== 'string' || !RESOURCE_KINDS.has(kind)) return null
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) return null
  if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < 0)
    return null
  return { id, kind, revision, generation }
}
const validTarget = (args: JsonRecord, persistence: 'bake' | 'keep_live' = 'bake'): boolean => {
  const target = readRef(args.target)
  return target !== null && target.kind === 'object' && args.persistence === persistence
}
function boundedValue(value: unknown, depth: number, state: { nodes: number }): boolean {
  state.nodes += 1
  if (state.nodes > 4096 || depth > 16) return false
  if (value === null || typeof value === 'boolean') return true
  if (typeof value === 'number') return finiteNumber(value)
  if (typeof value === 'string') return value.length <= 4096
  if (Array.isArray(value)) {
    return value.length <= 1024 && value.every((entry) => boundedValue(entry, depth + 1, state))
  }
  if (!isRecord(value)) return false
  const keys = Object.keys(value)
  return (
    keys.length <= 256 &&
    keys.every(
      (key) =>
        key !== '__proto__' &&
        key !== 'constructor' &&
        key !== 'prototype' &&
        boundedValue(value[key], depth + 1, state),
    )
  )
}
const boundedData = (value: unknown): boolean =>
  isRecord(value) && boundedValue(value, 0, { nodes: 0 })
interface EffectSpec {
  fields: string[]
  required: string[]
}
const spec = (fields: string, required = fields): EffectSpec => ({
  fields: fields.split(' '),
  required: required.split(' '),
})
const EFFECT_SPECS: Record<string, EffectSpec> = {
  bevel: spec('width_mm segments angle_deg'),
  boolean: spec('operation cutter'),
  subdivision_surface: spec('levels render_levels subdivision_type', 'levels'),
  solidify: spec('thickness_mm offset use_even_offset use_rim', 'thickness_mm'),
  mirror: spec('axes use_clip use_mirror_merge merge_threshold_mm', 'axes'),
  array: spec(
    'count use_relative_offset relative_offset use_constant_offset constant_offset_mm use_merge_vertices merge_threshold_mm',
    'count',
  ),
}
const EFFECT_KINDS = new Set(Object.keys(EFFECT_SPECS))
const validAxes = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length <= 3 &&
  new Set(value).size === value.length &&
  value.every((entry) => typeof entry === 'string' && LOWER_AXES.has(entry))
function validEffectField(key: string, value: unknown, target: OperatorResourceRef): boolean {
  if (Object.hasOwn(EFFECT_NUMBER_RULES, key)) {
    return finiteNumber(value) && EFFECT_NUMBER_RULES[key](value)
  }
  if (key === 'operation') return typeof value === 'string' && BOOLEAN_OPERATIONS.has(value)
  if (key === 'cutter') {
    const ref = readRef(value)
    return ref !== null && ref.kind === 'object' && ref.id !== target.id
  }
  if (key === 'subdivision_type') return value === 'catmull_clark' || value === 'simple'
  if (key === 'axes') return validAxes(value)
  if (key === 'relative_offset' || key === 'constant_offset_mm') return vec(value, 3)
  return BOOL_EFFECT_FIELDS.has(key) && typeof value === 'boolean'
}
function validEffectParameters(
  kind: string | null,
  params: unknown,
  target: OperatorResourceRef,
): boolean {
  if (!isRecord(params)) return false
  const keys = Object.keys(params)
  if (keys.length === 0) return false
  const specs = kind === null ? Object.values(EFFECT_SPECS) : [EFFECT_SPECS[kind]]
  if (!specs.some((effectSpec) => keys.every((key) => effectSpec.fields.includes(key))))
    return false
  if (kind !== null && !specs[0].required.every((key) => keys.includes(key))) return false
  return keys.every((key) => validEffectField(key, params[key], target))
}
function validateEffectArgs(op: string, args: JsonRecord): boolean {
  const target = readRef(args.target)
  if (!target || target.kind !== 'object') return false
  if (op === 'modeling_effect_list') return true
  if (op === 'modeling_effect_add') {
    const effect = args.effect
    if (typeof effect !== 'string' || !EFFECT_KINDS.has(effect)) return false
    if (args.persistence !== 'keep_live' && args.persistence !== 'bake') return false
    return validEffectParameters(effect, args.parameters, target)
  }
  const modifier = readRef(args.modifier)
  if (!modifier || modifier.kind !== 'modifier') return false
  if (op === 'modeling_effect_set') return validEffectParameters(null, args.parameters, target)
  if (op === 'modeling_effect_move') return intIn(args.index, 0, Number.MAX_SAFE_INTEGER)
  if (op === 'modeling_effect_enable') return typeof args.enabled === 'boolean'
  if (op === 'modeling_effect_remove') return true
  if (op === 'modeling_effect_bake') return args.persistence === 'bake'
  return false
}
const validProfile = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length >= 3 &&
  value.length <= 4096 &&
  value.every((entry) => vec(entry, 2))
const validRing = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length >= 3 &&
  value.length <= 4096 &&
  value.every((entry) => vec(entry, 3))
function validCylinderArgs(args: JsonRecord): boolean {
  const p0 = args.p0_mm
  const p1 = args.p1_mm
  if (!vec(p0, 3) || !vec(p1, 3) || p0.every((value, index) => value === p1[index])) return false
  if (!positiveNumber(args.radius_mm)) return false
  if (hasOwn(args, 'radius2_mm') && !positiveNumber(args.radius2_mm)) return false
  if (hasOwn(args, 'segments') && !intIn(args.segments, 3, 256)) return false
  return args.persistence === 'bake' && optionalName(args)
}
function validPrismArgs(args: JsonRecord): boolean {
  if (!validProfile(args.profile_mm)) return false
  if (typeof args.axis !== 'string' || !UPPER_AXES.has(args.axis)) return false
  if (!finiteNumber(args.a0_mm) || !finiteNumber(args.a1_mm) || args.a0_mm === args.a1_mm)
    return false
  return args.persistence === 'bake' && optionalName(args)
}
function validLoftArgs(args: JsonRecord): boolean {
  const rings = args.rings_mm
  if (!Array.isArray(rings) || rings.length < 2 || rings.length > 512) return false
  if (!rings.every(validRing)) return false
  const width = (rings[0] as unknown[]).length
  if (!rings.every((ring) => (ring as unknown[]).length === width)) return false
  if (hasOwn(args, 'cap') && typeof args.cap !== 'boolean') return false
  return args.persistence === 'bake' && optionalName(args)
}
function validStackArgs(args: JsonRecord): boolean {
  const sections = args.sections_mm
  if (!Array.isArray(sections) || sections.length < 2 || sections.length > 512) return false
  let width: number | null = null
  for (const section of sections) {
    if (!isRecord(section)) return false
    const keys = Object.keys(section)
    if (keys.length !== 2 || !Object.hasOwn(section, 'at') || !Object.hasOwn(section, 'points')) {
      return false
    }
    if (!finiteNumber(section.at) || !validProfile(section.points)) return false
    const count = (section.points as unknown[]).length
    if (width === null) width = count
    else if (width !== count) return false
  }
  if (hasOwn(args, 'axis') && (typeof args.axis !== 'string' || !UPPER_AXES.has(args.axis)))
    return false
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
  if (!target || target.kind !== 'object' || !cutter || cutter.kind !== 'object') return false
  if (target.id === cutter.id || args.persistence !== 'bake') return false
  if (hasOwn(args, 'operation') && !BOOLEAN_OPERATIONS.has(args.operation as string)) return false
  if (hasOwn(args, 'solver') && !SOLVER_MODES.has(args.solver as string)) return false
  return !hasOwn(args, 'consume_cutter') || args.consume_cutter === false
}
const validHole = (hole: unknown): boolean => {
  if (!isRecord(hole)) return false
  const keys = Object.keys(hole)
  if (keys.length !== 4 || !['center', 'axis', 'r', 'length'].every((key) => keys.includes(key))) {
    return false
  }
  return (
    vec(hole.center, 3) &&
    typeof hole.axis === 'string' &&
    UPPER_AXES.has(hole.axis) &&
    positiveNumber(hole.r) &&
    positiveNumber(hole.length)
  )
}
const validSlot = (slot: unknown): boolean =>
  Array.isArray(slot) &&
  slot.length === 3 &&
  slot.every((pair) => vec(pair, 2) && (pair as number[])[0] !== (pair as number[])[1])
const validCutList = (
  args: JsonRecord,
  key: string,
  valid: (value: unknown) => boolean,
): boolean => {
  if (!validTarget(args)) return false
  const items = args[key]
  return Array.isArray(items) && items.length >= 1 && items.length <= 256 && items.every(valid)
}
const validHoleCut = (args: JsonRecord): boolean => validCutList(args, 'holes_mm', validHole)
const validSlotsCut = (args: JsonRecord): boolean => validCutList(args, 'slots_mm', validSlot)
function validTargetOnly(args: JsonRecord, allowAngle: boolean): boolean {
  if (!validTarget(args)) return false
  return !allowAngle || !hasOwn(args, 'angle_deg') || inRange(args.angle_deg, 0, 180)
}
function validBevelBake(args: JsonRecord): boolean {
  if (!validTarget(args) || !positiveNumber(args.width_mm)) return false
  if (hasOwn(args, 'segments') && !intIn(args.segments, 1, 64)) return false
  return !hasOwn(args, 'angle_deg') || inRange(args.angle_deg, 0, 180)
}
function validMirrorArgs(args: JsonRecord): boolean {
  if (!validTarget(args)) return false
  if (hasOwn(args, 'axis') && (typeof args.axis !== 'string' || !UPPER_AXES.has(args.axis)))
    return false
  return optionalName(args)
}
function validArrayArgs(args: JsonRecord): boolean {
  if (!validTarget(args)) return false
  return intIn(args.count, 1, 256) && vec(args.offset_mm, 3) && optionalName(args)
}
function validateImmediateEditArgs(op: string, args: JsonRecord): boolean {
  if (op === 'modeling_boolean_cut') return validBooleanCut(args)
  if (op === 'modeling_hole_cut') return validHoleCut(args)
  if (op === 'modeling_slots_cut') return validSlotsCut(args)
  if (op === 'modeling_bevel_bake') return validBevelBake(args)
  if (op === 'modeling_shade_auto') return validTargetOnly(args, true)
  if (op === 'modeling_shade_flat' || op === 'modeling_normals_recalc')
    return validTargetOnly(args, false)
  return false
}
function validateCopyArgs(op: string, args: JsonRecord): boolean {
  if (op === 'modeling_mirror_create') return validMirrorArgs(args)
  if (op === 'modeling_array_create') return validArrayArgs(args)
  return false
}
function validateJoinArgs(args: JsonRecord): boolean {
  if (args.persistence !== 'bake' || args.consume_sources !== true) return false
  if (!Array.isArray(args.targets) || args.targets.length < 2 || args.targets.length > 256)
    return false
  const ids = new Set<string>()
  for (const entry of args.targets) {
    const ref = readRef(entry)
    if (!ref || ref.kind !== 'object' || ids.has(ref.id)) return false
    ids.add(ref.id)
  }
  return optionalName(args)
}
function validRepairArgs(args: JsonRecord): boolean {
  if (!validTarget(args)) return false
  if (hasOwn(args, 'actions')) {
    const actions = args.actions
    if (!Array.isArray(actions) || actions.length < 1 || actions.length > 5) return false
    if (new Set(actions).size !== actions.length) return false
    if (!actions.every((entry) => typeof entry === 'string' && REPAIR_ACTIONS.has(entry)))
      return false
  }
  if (hasOwn(args, 'merge_threshold') && !inRange(args.merge_threshold, 1e-9, 1.0)) return false
  if (hasOwn(args, 'eps_area') && !inRange(args.eps_area, 0.0, 1.0)) return false
  if (hasOwn(args, 'max_hole_edges') && !intIn(args.max_hole_edges, 3, 100000)) return false
  return true
}
function validDecimateArgs(args: JsonRecord): boolean {
  if (!validTarget(args)) return false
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
  if (!validTarget(args)) return false
  const mode = hasOwn(args, 'mode') ? args.mode : 'voxel'
  if (typeof mode !== 'string' || !REMESH_MODES.has(mode)) return false
  if (mode === 'voxel') {
    if (hasOwn(args, 'octree_depth')) return false
    if (
      hasOwn(args, 'voxel_size') &&
      (!finiteNumber(args.voxel_size) || args.voxel_size <= 0 || args.voxel_size > 100)
    ) {
      return false
    }
    return !hasOwn(args, 'max_cells') || intIn(args.max_cells, 1000, 2_000_000_000)
  }
  if (hasOwn(args, 'voxel_size') || hasOwn(args, 'max_cells')) return false
  return !hasOwn(args, 'octree_depth') || intIn(args.octree_depth, 1, 12)
}
function validMultiresArgs(args: JsonRecord): boolean {
  return validTarget(args, 'keep_live') && intIn(args.levels, 1, 6)
}
function validStroke(stroke: unknown): boolean {
  if (!isRecord(stroke)) return false
  const allowed = ['brush', 'points', 'radius', 'strength', 'falloff', 'symmetry', 'invert']
  if (!Object.keys(stroke).every((key) => allowed.includes(key))) return false
  if (!Array.isArray(stroke.points) || stroke.points.length < 1 || stroke.points.length > 64) {
    return false
  }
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
  if (!validTarget(args)) return false
  if (!Array.isArray(args.strokes) || args.strokes.length < 1 || args.strokes.length > 64) {
    return false
  }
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
  if (op === 'modeling_surface_spec_normalize' || op === 'modeling_surface_mesh_data') {
    return boundedData(args.spec)
  }
  if (op === 'modeling_shape_plan')
    return optionalText(args.object_class) && optionalText(args.family)
  if (op === 'modeling_shape_draft')
    return optionalText(args.object_class) && optionalText(args.hint)
  if (op === 'modeling_shape_draft_check') return isRecord(args.record)
  if (op === 'modeling_shape_help') return Object.keys(args).length === 0
  return false
}
export function migrationScopeError(
  op: string,
  request: OperatorWriteRequest,
  scope: OperatorScopeFact,
): string | null | undefined {
  const exclusive = scope.kind === 'exclusive'
  const extras = Boolean(request.modifier || request.cutter || request.consuming)
  if (isExtendedCreationOp(op)) {
    if (!exclusive) return 'scope_forbidden'
    if (
      request.persistence !== 'bake' ||
      extras ||
      request.primary ||
      request.orderedTargets.length > 0 ||
      request.consumesSources
    ) {
      return 'invalid_params'
    }
    return null
  }
  if (isCopyOp(op)) {
    if (!exclusive) return 'scope_forbidden'
    return request.persistence === 'bake' && request.primary && !extras ? null : 'invalid_params'
  }
  if (isJoinOp(op)) {
    if (!exclusive) return 'scope_forbidden'
    const valid =
      request.persistence === 'bake' &&
      request.consumesSources &&
      request.orderedTargets.length >= 2 &&
      !extras
    return valid ? null : 'invalid_params'
  }
  if (isImmediateEditOp(op)) {
    if (!exclusive) return 'scope_forbidden'
    if (request.persistence !== 'bake' || !request.primary) return 'invalid_params'
    if (request.modifier || request.consuming) return 'invalid_params'
    if (op === 'modeling_boolean_cut' ? !request.cutter : request.cutter !== null)
      return 'invalid_params'
    return null
  }
  if (isEffectWriteOp(op) || isMeshFixOp(op) || isSculptOp(op)) {
    const ids: string[] = []
    if (request.primary) ids.push(request.primary.id)
    if (request.modifier) ids.push(request.modifier.id)
    if (request.cutter && (request.consuming || op === 'modeling_effect_add'))
      ids.push(request.cutter.id)
    if (scope.kind === 'resources' && !ids.every((id) => scope.resources.includes(id))) {
      return 'scope_forbidden'
    }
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
const tuple3 = (values: number[]): [number, number, number] =>
  values.map(toMeters) as [number, number, number]
const pair2 = (values: number[]): [number, number] => [toMeters(values[0]), toMeters(values[1])]
export function primitiveCreationFactsFromArgs(
  op: string,
  args: JsonRecord,
): PrimitiveCreationFacts | null {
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
    return {
      kind: 'loft',
      rings: (args.rings_mm as number[][][]).map((ring) => ring.map(tuple3)),
      cap: !hasOwn(args, 'cap') || args.cap === true,
    }
  }
  return {
    kind: 'stack',
    sections: (args.sections_mm as Array<{ at: number; points: number[][] }>).map((section) => ({
      at: toMeters(section.at),
      points: section.points.map(pair2),
    })),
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
