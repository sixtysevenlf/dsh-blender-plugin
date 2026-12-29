/**
 * Modeling SDK oneOf branch grouping.
 *
 * Identical shapes merge, strict subsets attach to a maximal superset, and
 * remaining overlapping branches merge into one closed union branch (required
 * keys intersected, properties unioned) instead of expanding every optional
 * subset exponentially. Every payload matches exactly one branch; strict
 * per-action rechecks stay in the runtime argument validator.
 */
import { canonicalJson, isRecord, mergeBranchSchemas, type RawSchema } from './modeling-schemas.js'

export type BranchRawSchema = RawSchema

export interface KernelBranchGroup {
  readonly shape: string
  readonly schema: BranchRawSchema
  readonly ops: string[]
}

function rawProperties(schema: BranchRawSchema): Record<string, BranchRawSchema> {
  const raw = schema.properties
  if (!isRecord(raw)) return {}
  const out: Record<string, BranchRawSchema> = {}
  for (const [key, value] of Object.entries(raw)) if (isRecord(value)) out[key] = value
  return out
}

function rawRequired(schema: BranchRawSchema): string[] {
  return Array.isArray(schema.required)
    ? schema.required.filter((key): key is string => typeof key === 'string')
    : []
}

function isStrictSubsetSchema(sub: BranchRawSchema, sup: BranchRawSchema): boolean {
  if (sub.type !== 'object' || sup.type !== 'object') return false
  if (sub.additionalProperties !== false || sup.additionalProperties !== false) return false
  if (canonicalJson(sub) === canonicalJson(sup)) return false
  const subReq = rawRequired(sub)
  if (!rawRequired(sup).every((key) => subReq.includes(key))) return false
  const subProps = rawProperties(sub)
  const supProps = rawProperties(sup)
  return Object.keys(subProps).every(
    (key) =>
      Object.hasOwn(supProps, key) && canonicalJson(subProps[key]) === canonicalJson(supProps[key]),
  )
}

function branchesOverlap(left: BranchRawSchema, right: BranchRawSchema): boolean {
  if (left.type !== 'object' || right.type !== 'object') return false
  if (left.additionalProperties !== false || right.additionalProperties !== false) return false
  const leftProps = rawProperties(left)
  const rightProps = rawProperties(right)
  const unionRequired = new Set([...rawRequired(left), ...rawRequired(right)])
  for (const key of unionRequired) {
    if (!Object.hasOwn(leftProps, key) || !Object.hasOwn(rightProps, key)) return false
    if (canonicalJson(leftProps[key]) !== canonicalJson(rightProps[key])) return false
  }
  return true
}

function uniqueShapeGroups(
  ops: readonly string[],
  schemas: Readonly<Record<string, BranchRawSchema>>,
): KernelBranchGroup[] {
  const groups: KernelBranchGroup[] = []
  const index = new Map<string, number>()
  for (const op of ops) {
    const schema = schemas[op]
    if (!schema) continue
    const shape = canonicalJson(schema)
    const at = index.get(shape)
    if (at === undefined) {
      index.set(shape, groups.length)
      groups.push({ shape, schema, ops: [op] })
    } else groups[at].ops.push(op)
  }
  return groups
}

function assignStrictSubsets(groups: KernelBranchGroup[]): KernelBranchGroup[] {
  const maximal = groups.filter(
    (group) =>
      !groups.some((other) => other !== group && isStrictSubsetSchema(group.schema, other.schema)),
  )
  const assigned = maximal.map((group) => ({
    shape: group.shape,
    schema: group.schema,
    ops: [...group.ops],
  }))
  for (const group of groups) {
    if (maximal.includes(group)) continue
    const target = maximal.find((candidate) => isStrictSubsetSchema(group.schema, candidate.schema))
    if (!target) {
      assigned.push({ shape: group.shape, schema: group.schema, ops: [...group.ops] })
      continue
    }
    const entry = assigned[maximal.indexOf(target)]
    for (const op of group.ops) if (!entry.ops.includes(op)) entry.ops.push(op)
  }
  return assigned
}

function mergeOverlappingGroups(groups: KernelBranchGroup[]): KernelBranchGroup[] {
  const merged = groups.map((group) => ({
    shape: group.shape,
    schema: group.schema,
    ops: [...group.ops],
  }))
  let changed = true
  while (changed) {
    changed = false
    for (let left = 0; left < merged.length && !changed; left += 1) {
      for (let right = left + 1; right < merged.length; right += 1) {
        if (!branchesOverlap(merged[left].schema, merged[right].schema)) continue
        const schema = mergeBranchSchemas([merged[left].schema, merged[right].schema])
        const ops = [...merged[left].ops]
        for (const op of merged[right].ops) if (!ops.includes(op)) ops.push(op)
        merged[left] = { shape: canonicalJson(schema), schema, ops }
        merged.splice(right, 1)
        changed = true
        break
      }
    }
  }
  return merged
}

export function branchGroups(
  ops: readonly string[],
  schemas: Readonly<Record<string, BranchRawSchema>>,
  actionOrder: readonly string[],
): KernelBranchGroup[] {
  const unique = uniqueShapeGroups(ops, schemas)
  const grouped = mergeOverlappingGroups(assignStrictSubsets(unique))
  return grouped.map((group) => ({
    ...group,
    ops: [...group.ops].sort(
      (left, right) => actionOrder.indexOf(left) - actionOrder.indexOf(right),
    ),
  }))
}

/** Backward-compatible alias used by the kernel SDK surface. */
export function kernelGroups(
  ops: readonly string[],
  schemas: Readonly<Record<string, BranchRawSchema>>,
  actionOrder: readonly string[],
): KernelBranchGroup[] {
  return branchGroups(ops, schemas, actionOrder)
}
