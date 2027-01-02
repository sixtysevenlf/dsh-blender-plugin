/** 迁移动作回执核验：纯计算单 artifact、新建/复制/合并回执与写回执的真实观察与修订；不改变原 box 与既有 22 个 P 动作的回执断言。 */
import { isPlainRecord as isRecord, legalPersistence } from './registry.js'
import {
  isCopyOp,
  isEffectOp,
  isExtendedCreationOp,
  isImmediateEditOp,
  isJoinOp,
  isMeshFixOp,
  isPureComputeOp,
  isSculptOp,
  requiresExclusiveScope,
} from './migration-input.js'
import type { PrimitiveCreationFacts } from './migration-input.js'
import { validReduction } from './section-validation.js'
import type {
  OperatorArtifact,
  OperatorDomainResult,
  OperatorObservation,
  OperatorPersistence,
  OperatorResourceRef,
  OperatorScopeFact,
  OperatorSessionFact,
  OperatorTargetRef,
  OperatorWriteRequest,
} from './types.js'
export interface MigrationReceiptArrays {
  targets: OperatorTargetRef[]
  affected: OperatorTargetRef[]
  observations: OperatorObservation[]
  artifacts: OperatorArtifact[]
}
export interface MigrationReceiptInput {
  readonly op: string
  readonly request: OperatorWriteRequest
  readonly arrays: MigrationReceiptArrays
  readonly domain: OperatorDomainResult
  readonly scope: OperatorScopeFact | null
  readonly session: OperatorSessionFact | null
  readonly persistence: unknown
  readonly primitiveCreation?: PrimitiveCreationFacts | null
}
export interface PureReceiptInput {
  readonly op: string
  readonly arrays: MigrationReceiptArrays
  readonly domain: OperatorDomainResult
}
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const HEX64 = /^[0-9a-f]{64}$/
const RESOURCE_KINDS = new Set('object mesh material modifier node_tree scene_setting'.split(' '))
const COUNT_KEYS =
  'vertices edges faces triangles boundary_edges loose_edges objects instances'.split(' ')
const zeroCounts = { boundary_edges: 0, loose_edges: 0, objects: 1, instances: 0 }
const nonBlank = (value: unknown): boolean => typeof value === 'string' && value.trim().length > 0
const sameIdentity = (left: OperatorResourceRef, right: OperatorResourceRef): boolean =>
  left.id === right.id && left.kind === right.kind && left.generation === right.generation
const sameRef = (left: OperatorResourceRef, right: OperatorResourceRef): boolean =>
  sameIdentity(left, right) && left.revision === right.revision
const sameRefFields = (value: unknown, ref: OperatorResourceRef): boolean =>
  isResourceRef(value) && sameRef(value, ref)
const advancedRef = (ref: OperatorResourceRef): OperatorResourceRef => ({
  ...ref,
  revision: ref.revision + 1,
})
const sameRefList = (left: OperatorResourceRef[], right: OperatorResourceRef[]): boolean =>
  left.length === right.length && left.every((entry, index) => sameRef(entry, right[index]))
const validSession = (session: OperatorSessionFact | null): boolean =>
  session !== null && session.active === true && session.authorized === true
const scopeCovers = (scope: OperatorScopeFact | null, entries: OperatorResourceRef[]): boolean =>
  scope !== null &&
  (scope.kind === 'exclusive' || entries.every((entry) => scope.resources.includes(entry.id)))
const observationCovers = (
  observation: OperatorObservation,
  target: OperatorResourceRef,
): boolean =>
  observation.view === 'evaluated' &&
  observation.coverage === 'complete' &&
  sameRef(observation.target, target) &&
  observation.revisions[target.id] === target.revision
const artifactMatches = (
  artifact: OperatorArtifact,
  target: OperatorResourceRef,
  observation: OperatorObservation,
): boolean =>
  artifact.id === 'obs-' + target.id &&
  artifact.kind === 'observation' &&
  artifact.reference === observation.digest
const REF_KEYS = ['id', 'kind', 'revision', 'generation']
const isSafeInt = (value: unknown, min: number): boolean =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= min
function isResourceRef(value: unknown): value is OperatorResourceRef {
  if (!isRecord(value) || Object.keys(value).length !== 4) return false
  if (!REF_KEYS.every((key) => Object.hasOwn(value, key))) return false
  const { id, kind, revision, generation } = value
  return (
    typeof id === 'string' &&
    UUID_PATTERN.test(id) &&
    typeof kind === 'string' &&
    RESOURCE_KINDS.has(kind) &&
    isSafeInt(revision, 1) &&
    isSafeInt(generation, 0)
  )
}
const resourceList = (entries: OperatorTargetRef[]): OperatorResourceRef[] | null =>
  entries.every(isResourceRef) ? (entries as OperatorResourceRef[]) : null
const near = (actual: number, expected: number, tolerance = 1e-5): boolean =>
  Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected))
type Vec3 = [number, number, number]
const readVec3 = (value: unknown): Vec3 | null => {
  if (!Array.isArray(value) || value.length !== 3) return null
  if (!value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) return null
  return [value[0], value[1], value[2]]
}
interface Bounds {
  min: Vec3
  max: Vec3
  size: Vec3
}
function readBounds(data: Record<string, unknown>): Bounds | null {
  const bounds = isRecord(data.bounds) ? data.bounds : null
  if (!bounds) return null
  const min = readVec3(bounds.min)
  const max = readVec3(bounds.max)
  const size = readVec3(bounds.size)
  if (!min || !max || !size) return null
  for (let axis = 0; axis < 3; axis += 1) {
    if (max[axis] < min[axis] || !near(size[axis], max[axis] - min[axis])) return null
  }
  return { min, max, size }
}
const boundsClose = (actual: Bounds, expected: Bounds, tolerance: number): boolean =>
  [0, 1, 2].every(
    (axis) =>
      near(actual.min[axis], expected.min[axis], tolerance) &&
      near(actual.max[axis], expected.max[axis], tolerance) &&
      near(actual.size[axis], expected.size[axis], tolerance),
  )
interface ExpectedGeometry {
  bounds: Bounds
  counts: Record<string, number>
  tolerance: number
}
function geometryMatches(data: unknown, expected: ExpectedGeometry): boolean {
  if (!isRecord(data) || data.empty !== false || data.space !== 'world') return false
  const bounds = readBounds(data)
  if (!bounds || !boundsClose(bounds, expected.bounds, expected.tolerance)) return false
  const counts = isRecord(data.counts) ? data.counts : null
  if (!counts) return false
  return COUNT_KEYS.every((key) => counts[key] === expected.counts[key])
}
function boundsOf(points: Vec3[]): Bounds {
  const min: Vec3 = [0, 0, 0]
  const max: Vec3 = [0, 0, 0]
  for (let axis = 0; axis < 3; axis += 1) {
    min[axis] = Math.min(...points.map((point) => point[axis]))
    max[axis] = Math.max(...points.map((point) => point[axis]))
  }
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] }
}
const axisIndex = (axis: string): number => (axis === 'X' ? 0 : axis === 'Y' ? 1 : 2)
const perpAxes = (axis: string): [number, number] =>
  axis === 'X' ? [1, 2] : axis === 'Y' ? [0, 2] : [0, 1]
const solidCounts = (
  vertices: number,
  edges: number,
  faces: number,
  triangles: number,
): Record<string, number> => ({ vertices, edges, faces, triangles, ...zeroCounts })
const tubeCounts = (count: number, points: number, cap: boolean): Record<string, number> => ({
  vertices: count * points,
  edges: (2 * count - 1) * points,
  faces: (count - 1) * points + (cap ? 2 : 0),
  triangles: (count - 1) * points * 2 + (cap ? 2 * (points - 2) : 0),
  ...zeroCounts,
  boundary_edges: cap ? 0 : 2 * points,
})
function cylinderExpected(facts: PrimitiveCreationFacts): ExpectedGeometry {
  const p0 = facts.p0 as Vec3
  const p1 = facts.p1 as Vec3
  const radius = facts.radius as number
  const radius2 = facts.radius2 as number
  const segments = facts.segments as number
  const delta = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]]
  const length = Math.hypot(delta[0], delta[1], delta[2])
  const unit = delta.map((value) => value / length)
  const min: Vec3 = [0, 0, 0]
  const max: Vec3 = [0, 0, 0]
  for (let axis = 0; axis < 3; axis += 1) {
    const spread = Math.sqrt(Math.max(0, 1 - unit[axis] * unit[axis]))
    min[axis] = Math.min(p0[axis] - radius * spread, p1[axis] - radius2 * spread)
    max[axis] = Math.max(p0[axis] + radius * spread, p1[axis] + radius2 * spread)
  }
  return {
    bounds: { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] },
    counts: solidCounts(2 * segments, 3 * segments, segments + 2, 4 * segments - 4),
    tolerance: Math.max(radius, radius2) * (1 - Math.cos(Math.PI / segments)) + 1e-5,
  }
}
function prismExpected(facts: PrimitiveCreationFacts): ExpectedGeometry {
  const axis = axisIndex(facts.axis as string)
  const [uAxis, vAxis] = perpAxes(facts.axis as string)
  const profile = facts.profile as Array<[number, number]>
  const min: Vec3 = [0, 0, 0]
  const max: Vec3 = [0, 0, 0]
  const a0 = facts.a0 as number
  const a1 = facts.a1 as number
  min[axis] = Math.min(a0, a1)
  max[axis] = Math.max(a0, a1)
  min[uAxis] = Math.min(...profile.map((point) => point[0]))
  max[uAxis] = Math.max(...profile.map((point) => point[0]))
  min[vAxis] = Math.min(...profile.map((point) => point[1]))
  max[vAxis] = Math.max(...profile.map((point) => point[1]))
  const count = profile.length
  return {
    bounds: { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] },
    counts: solidCounts(2 * count, 3 * count, count + 2, 4 * count - 4),
    tolerance: 1e-5,
  }
}
function loftExpected(facts: PrimitiveCreationFacts): ExpectedGeometry {
  const rings = facts.rings as Array<Vec3[]>
  const cap = facts.cap === true
  return {
    bounds: boundsOf(rings.flat()),
    counts: tubeCounts(rings.length, rings[0].length, cap),
    tolerance: 1e-5,
  }
}
function stackExpected(facts: PrimitiveCreationFacts): ExpectedGeometry {
  const sections = facts.sections as Array<{ at: number; points: Array<[number, number]> }>
  const axis = axisIndex(facts.axis as string)
  const [uAxis, vAxis] = perpAxes(facts.axis as string)
  const min: Vec3 = [0, 0, 0]
  const max: Vec3 = [0, 0, 0]
  min[axis] = Math.min(...sections.map((section) => section.at))
  max[axis] = Math.max(...sections.map((section) => section.at))
  const points = sections.flatMap((section) => section.points)
  min[uAxis] = Math.min(...points.map((point) => point[0]))
  max[uAxis] = Math.max(...points.map((point) => point[0]))
  min[vAxis] = Math.min(...points.map((point) => point[1]))
  max[vAxis] = Math.max(...points.map((point) => point[1]))
  const pointCount = sections[0].points.length
  const cap = facts.cap === true
  return {
    bounds: { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] },
    counts: tubeCounts(sections.length, pointCount, cap),
    tolerance: 1e-5,
  }
}
function creationDataMatches(facts: PrimitiveCreationFacts, data: unknown): boolean {
  if (facts.kind === 'cylinder') return geometryMatches(data, cylinderExpected(facts))
  if (facts.kind === 'prism') return geometryMatches(data, prismExpected(facts))
  if (facts.kind === 'loft') return geometryMatches(data, loftExpected(facts))
  return geometryMatches(data, stackExpected(facts))
}
function pureArtifactPrefix(op: string): string | null {
  if (op === 'modeling_surface_spec_normalize') return 'surface-spec'
  if (op === 'modeling_surface_mesh_data') return 'surface-mesh'
  if (op === 'modeling_shape_plan') return 'shape-plan'
  if (op === 'modeling_shape_draft') return 'shape-draft'
  if (op === 'modeling_shape_draft_check') return 'shape-draft-check'
  if (op === 'modeling_shape_help') return 'shape-help'
  return null
}
export function pureComputeReceiptCovered(input: PureReceiptInput): boolean {
  const { op, arrays, domain } = input
  if (!isPureComputeOp(op)) return false
  const prefix = pureArtifactPrefix(op)
  if (!prefix) return false
  if (domain.ok !== true || domain.complete !== true) return false
  if (domain.failure !== undefined && domain.failure !== null) return false
  if (domain.committed === true) return false
  if (domain.persistence !== null && domain.persistence !== undefined) return false
  if (arrays.targets.length || arrays.affected.length || arrays.observations.length) return false
  if (arrays.artifacts.length !== 1) return false
  const artifact = arrays.artifacts[0]
  if (artifact.kind !== 'artifact' || !HEX64.test(artifact.reference)) return false
  return artifact.id === prefix + '-' + artifact.reference.slice(0, 12)
}
export function primitiveCreationReceiptCovered(input: MigrationReceiptInput): boolean {
  const { op, request, arrays, domain, scope, session, persistence, primitiveCreation } = input
  if (!isExtendedCreationOp(op) || !primitiveCreation) return false
  if (!validSession(session) || !scope || scope.kind !== 'exclusive') return false
  if (persistence !== 'bake' || request.persistence !== 'bake' || domain.complete !== true)
    return false
  if (request.primary || request.modifier || request.cutter || request.consuming) return false
  if (arrays.targets.length !== 0 || arrays.affected.length !== 2) return false
  const refs = resourceList(arrays.affected)
  if (!refs) return false
  const [object, mesh] = refs
  if (object.kind !== 'object' || mesh.kind !== 'mesh' || object.id === mesh.id) return false
  if (
    object.revision !== 1 ||
    object.generation !== 0 ||
    mesh.revision !== 1 ||
    mesh.generation !== 0
  ) {
    return false
  }
  const created = isRecord(domain.created) ? domain.created : null
  if (!created || !sameRefFields(created.object, object) || !sameRefFields(created.mesh, mesh)) {
    return false
  }
  if (created.kind !== primitiveCreation.kind) return false
  if (created.owner !== undefined && created.owner !== null) return false
  if (created.name !== undefined && !nonBlank(created.name)) return false
  if (arrays.observations.length !== 1 || arrays.artifacts.length !== 1) return false
  const observation = arrays.observations[0]
  if (!observationCovers(observation, object)) return false
  const revisions = observation.revisions
  if (
    Object.keys(revisions).length !== 2 ||
    revisions[object.id] !== 1 ||
    revisions[mesh.id] !== 1
  ) {
    return false
  }
  if (!creationDataMatches(primitiveCreation, observation.data)) return false
  return artifactMatches(arrays.artifacts[0], object, observation)
}
function mirrorCovered(
  source: OperatorResourceRef,
  affected: OperatorResourceRef[],
  arrays: MigrationReceiptArrays,
  domain: OperatorDomainResult,
): boolean {
  if (affected.length !== 1) return false
  const object = affected[0]
  if (arrays.observations.length !== 1 || arrays.artifacts.length !== 1) return false
  const observation = arrays.observations[0]
  if (!observationCovers(observation, object)) return false
  if (!artifactMatches(arrays.artifacts[0], object, observation)) return false
  const mirror = isRecord(domain.mirror) ? domain.mirror : null
  if (!mirror) return false
  if (mirror.axis !== 'X' && mirror.axis !== 'Y' && mirror.axis !== 'Z') return false
  if (!nonBlank(mirror.name)) return false
  if (!sameRefFields(mirror.source, source) || !sameRefFields(mirror.object, object)) return false
  const mesh = mirror.mesh
  if (
    !isResourceRef(mesh) ||
    mesh.kind !== 'mesh' ||
    mesh.revision !== 1 ||
    mesh.generation !== 0
  ) {
    return false
  }
  if (mesh.id === object.id || mesh.id === source.id) return false
  return observation.revisions[mesh.id] === mesh.revision
}
function arrayCovered(
  source: OperatorResourceRef,
  affected: OperatorResourceRef[],
  arrays: MigrationReceiptArrays,
  domain: OperatorDomainResult,
): boolean {
  if (
    arrays.observations.length !== affected.length ||
    arrays.artifacts.length !== affected.length
  ) {
    return false
  }
  for (let index = 0; index < affected.length; index += 1) {
    const observation = arrays.observations[index]
    if (!observationCovers(observation, affected[index])) return false
    if (!artifactMatches(arrays.artifacts[index], affected[index], observation)) return false
  }
  const array = isRecord(domain.array) ? domain.array : null
  if (!array) return false
  if (array.count !== affected.length + 1) return false
  if (!sameRefFields(array.source, source)) return false
  if (!readVec3(array.offset)) return false
  if (!Array.isArray(array.created) || array.created.length !== affected.length) return false
  for (let index = 0; index < affected.length; index += 1) {
    const item = array.created[index]
    if (!isRecord(item) || !nonBlank(item.name) || !sameRefFields(item.object, affected[index])) {
      return false
    }
    const mesh = item.mesh
    if (
      !isResourceRef(mesh) ||
      mesh.kind !== 'mesh' ||
      mesh.revision !== 1 ||
      mesh.generation !== 0
    ) {
      return false
    }
    if (mesh.id === affected[index].id || mesh.id === source.id) return false
    if (arrays.observations[index].revisions[mesh.id] !== mesh.revision) return false
  }
  return true
}
export function copyReceiptCovered(input: MigrationReceiptInput): boolean {
  const { op, request, arrays, domain, scope, session, persistence } = input
  if (!isCopyOp(op)) return false
  const source = request.copySource ?? request.primary
  if (
    !source ||
    source.kind !== 'object' ||
    !request.primary ||
    !sameRef(source, request.primary)
  ) {
    return false
  }
  if (!validSession(session) || !scope || scope.kind !== 'exclusive') return false
  if (persistence !== 'bake' || request.persistence !== 'bake' || domain.complete !== true)
    return false
  if (request.modifier || request.cutter || request.consuming) return false
  if (arrays.targets.length !== 1) return false
  const targets = resourceList(arrays.targets)
  if (!targets || !sameRef(targets[0], source)) return false
  const affected = resourceList(arrays.affected)
  if (!affected) return false
  for (const entry of affected) {
    if (entry.kind !== 'object' || entry.revision !== 1 || entry.generation !== 0) return false
    if (entry.id === source.id) return false
  }
  return op === 'modeling_mirror_create'
    ? mirrorCovered(source, affected, arrays, domain)
    : arrayCovered(source, affected, arrays, domain)
}
export function joinReceiptCovered(input: MigrationReceiptInput): boolean {
  const { op, request, arrays, domain, scope, session, persistence } = input
  if (!isJoinOp(op)) return false
  const targets = request.orderedTargets
  if (!request.consumesSources || targets.length < 2) return false
  if (!validSession(session) || !scope || scope.kind !== 'exclusive') return false
  if (persistence !== 'bake' || request.persistence !== 'bake' || domain.complete !== true)
    return false
  if (request.modifier || request.cutter || request.consuming) return false
  const receiptTargets = resourceList(arrays.targets)
  if (!receiptTargets || receiptTargets.length !== targets.length) return false
  for (let index = 0; index < targets.length; index += 1) {
    if (targets[index].kind !== 'object' || !sameRef(receiptTargets[index], targets[index]))
      return false
  }
  const affected = resourceList(arrays.affected)
  if (!affected || affected.length !== targets.length) return false
  const base = advancedRef(targets[0])
  if (!sameRef(affected[0], base)) return false
  for (let index = 1; index < targets.length; index += 1) {
    if (!sameRef(affected[index], targets[index])) return false
  }
  if (arrays.observations.length !== 1 || arrays.artifacts.length !== 1) return false
  const observation = arrays.observations[0]
  if (!observationCovers(observation, base)) return false
  if (!artifactMatches(arrays.artifacts[0], base, observation)) return false
  const joined = isRecord(domain.joined) ? domain.joined : null
  if (!joined || joined.world_space !== true) return false
  if (!sameRefFields(joined.base, base)) return false
  if (!Array.isArray(joined.consumed) || joined.consumed.length !== targets.length - 1) return false
  for (let index = 1; index < targets.length; index += 1) {
    if (!sameRefFields(joined.consumed[index - 1], targets[index])) return false
  }
  const mesh = joined.mesh
  return isResourceRef(mesh) && mesh.kind === 'mesh' && mesh.revision === 1 && mesh.generation === 0
}
function migrationTargetsMatch(
  op: string,
  request: OperatorWriteRequest,
  targets: OperatorResourceRef[],
): boolean {
  const primary = request.primary as OperatorResourceRef
  if (op === 'modeling_effect_add') {
    return sameRefList(targets, request.cutter ? [primary, request.cutter] : [primary])
  }
  if (isEffectOp(op) && op !== 'modeling_effect_add') {
    return !!request.modifier && sameRefList(targets, [primary, request.modifier])
  }
  if (op === 'modeling_boolean_cut') {
    return !!request.cutter && sameRefList(targets, [primary, request.cutter])
  }
  return sameRefList(targets, [primary])
}
function migrationAffectedMatch(
  op: string,
  request: OperatorWriteRequest,
  affected: OperatorResourceRef[],
  advanced: OperatorResourceRef,
): boolean {
  const modifier = request.modifier
  if (op === 'modeling_effect_add') return affected.length === 1 && sameRef(affected[0], advanced)
  if (
    op === 'modeling_effect_set' ||
    op === 'modeling_effect_move' ||
    op === 'modeling_effect_enable'
  ) {
    if (!modifier || affected.length !== 2) return false
    return (
      sameRef(affected[0], advanced) &&
      sameIdentity(affected[1], modifier) &&
      affected[1].revision === modifier.revision + 1
    )
  }
  if (op === 'modeling_effect_remove' || op === 'modeling_effect_bake') {
    if (!modifier || affected.length !== 2) return false
    return sameRef(affected[0], advanced) && sameRef(affected[1], modifier)
  }
  if (isImmediateEditOp(op)) return affected.length === 1 && sameRef(affected[0], advanced)
  if (isSculptOp(op)) {
    if (affected.length !== 2 || !sameRef(affected[0], advanced)) return false
    const created = affected[1]
    if (created.id === advanced.id || created.generation !== advanced.generation) return false
    if (op === 'modeling_sculpt_multires') return created.kind === 'modifier'
    return created.kind === 'mesh'
  }
  return false
}
const sameIds = (value: unknown, expected: string[]): boolean =>
  Array.isArray(value) &&
  value.length === expected.length &&
  expected.every((id, index) => value[index] === id)
function meshFixReceiptCovered(
  op: string,
  primary: OperatorResourceRef,
  affected: OperatorResourceRef[],
  arrays: MigrationReceiptArrays,
  domain: OperatorDomainResult,
): boolean {
  if (affected.length !== 2 || !sameRef(affected[1], primary)) return false
  const mesh = isRecord(domain.mesh) ? domain.mesh : null
  const plan = isRecord(domain.plan) ? domain.plan : null
  if (!mesh || !plan || (op === 'modeling_mesh_decimate' && !validReduction(mesh))) return false
  const previous = mesh.previous
  const ref = mesh.ref
  if (!isResourceRef(previous) || !isResourceRef(ref) || !sameIdentity(previous, ref)) return false
  if (ref.kind !== 'mesh' || ref.revision !== previous.revision + 1) return false
  if (ref.id === primary.id || mesh.revision !== ref.revision || mesh.baked !== true) return false
  if (!sameRef(affected[0], ref)) return false
  if (plan.verb !== op || !sameIds(plan.writes, [ref.id])) return false
  if (!sameIds(plan.affected, [primary.id, ref.id]) || !sameIds(plan.consumes, [])) return false
  if (!sameIds(plan.deletes, [])) return false
  if (
    !Array.isArray(plan.reads) ||
    !plan.reads.includes(primary.id) ||
    !plan.reads.includes(ref.id)
  ) {
    return false
  }
  const scope = isRecord(plan.scope) ? plan.scope : null
  if (!scope || scope.kind !== 'exclusive') return false
  const intent = isRecord(plan.intent) ? plan.intent : null
  if (!intent || intent.verb !== op || intent.persistence !== 'bake') return false
  if (!Array.isArray(intent.targets) || intent.targets.length !== 1) return false
  if (!sameRefFields(intent.targets[0], primary)) return false
  if (arrays.observations.length !== 1 || arrays.artifacts.length !== 1) return false
  const observation = arrays.observations[0]
  if (!observationCovers(observation, primary)) return false
  if (observation.revisions[ref.id] !== ref.revision) return false
  return artifactMatches(arrays.artifacts[0], primary, observation)
}
export function migratedSceneWriteCovered(input: MigrationReceiptInput): boolean {
  if (isExtendedCreationOp(input.op)) return primitiveCreationReceiptCovered(input)
  if (isCopyOp(input.op)) return copyReceiptCovered(input)
  if (isJoinOp(input.op)) return joinReceiptCovered(input)
  return migrationWriteReceiptCovered(input)
}
export function migrationWriteReceiptCovered(input: MigrationReceiptInput): boolean {
  const { op, request, arrays, domain, scope, session } = input
  if (!isEffectOp(op) && !isImmediateEditOp(op) && !isMeshFixOp(op) && !isSculptOp(op)) {
    return false
  }
  if (!validSession(session) || domain.complete !== true) return false
  const legal = legalPersistence(op)
  if (legal.length === 0) {
    if (domain.persistence !== null && domain.persistence !== undefined) return false
  } else if (
    domain.persistence !== request.persistence ||
    !legal.includes(domain.persistence as OperatorPersistence)
  ) {
    return false
  }
  const primary = request.primary
  if (!primary || primary.kind !== 'object' || request.consuming) return false
  const affected = resourceList(arrays.affected)
  if (!affected) return false
  if (requiresExclusiveScope(op)) {
    if (!scope || scope.kind !== 'exclusive') return false
  } else {
    if (!scopeCovers(scope, affected)) return false
    if (scope && scope.kind === 'resources' && request.cutter) {
      if (!scope.resources.includes(request.cutter.id)) return false
    }
  }
  if (
    request.cutter &&
    affected.some((entry) => sameIdentity(entry, request.cutter as OperatorResourceRef))
  ) {
    return false
  }
  const targets = resourceList(arrays.targets)
  if (!targets || !migrationTargetsMatch(op, request, targets)) return false
  if (isMeshFixOp(op)) return meshFixReceiptCovered(op, primary, affected, arrays, domain)
  const advanced = advancedRef(primary)
  if (!migrationAffectedMatch(op, request, affected, advanced)) return false
  if (arrays.observations.length !== 1 || arrays.artifacts.length !== 1) return false
  const observation = arrays.observations[0]
  if (!observationCovers(observation, advanced)) return false
  return artifactMatches(arrays.artifacts[0], advanced, observation)
}
