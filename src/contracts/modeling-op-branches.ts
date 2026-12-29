/**
 * Modeling SDK oneOf branch grouping.
 *
 * Identical shapes merge, strict subsets attach to one maximal superset (legacy
 * compact shape), and remaining overlapping components partition into exact
 * key-set closed branches. Exact key sets make every legal payload match
 * exactly one branch and reject cross-operation mixes such as gn_inspect's
 * node mixed with gn_create's name. Per-action strict validation still runs in
 * the runtime argument validator.
 */
import { canonicalJson, isRecord, mergeSchemaValue, type RawSchema } from './modeling-schemas.js'

export type BranchRawSchema = RawSchema

export interface KernelBranchGroup {
  readonly shape: string
  readonly schema: BranchRawSchema
  readonly ops: string[]
}

const MAX_EXACT_OPTIONAL = 10
const MAX_DISJOINT_BRANCHES = 256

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

function finiteValues(schema: BranchRawSchema): readonly unknown[] | undefined {
  if (Object.hasOwn(schema, 'const')) return [schema.const]
  return Array.isArray(schema.enum) ? schema.enum : undefined
}

function branchesOverlap(left: BranchRawSchema, right: BranchRawSchema): boolean {
  if (left.type !== 'object' || right.type !== 'object') return false
  if (left.additionalProperties !== false || right.additionalProperties !== false) return false
  const leftProps = rawProperties(left)
  const rightProps = rawProperties(right)
  const unionRequired = new Set([...rawRequired(left), ...rawRequired(right)])
  for (const key of unionRequired) {
    if (!Object.hasOwn(leftProps, key) || !Object.hasOwn(rightProps, key)) return false
    // Different schemas may still accept the same value (a const contained in an enum).
    // Split by exact key set unless the required field proves the two domains disjoint.
    const a = finiteValues(leftProps[key])
    const b = finiteValues(rightProps[key])
    if (a && b && !a.some((item) => b.includes(item))) return false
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

function overlapComponents(groups: KernelBranchGroup[]): KernelBranchGroup[][] {
  const seen = new Set<number>()
  const components: KernelBranchGroup[][] = []
  for (let start = 0; start < groups.length; start += 1) {
    if (seen.has(start)) continue
    const stack = [start]
    seen.add(start)
    const component: KernelBranchGroup[] = []
    while (stack.length > 0) {
      const current = stack.pop() as number
      component.push(groups[current])
      for (let next = 0; next < groups.length; next += 1) {
        if (seen.has(next)) continue
        if (!branchesOverlap(groups[current].schema, groups[next].schema)) continue
        seen.add(next)
        stack.push(next)
      }
    }
    components.push(component)
  }
  return components
}

function exactKeySets(schema: BranchRawSchema): string[][] {
  const keys = Object.keys(rawProperties(schema)).sort()
  const required = new Set(rawRequired(schema))
  const optional = keys.filter((key) => !required.has(key))
  if (optional.length > MAX_EXACT_OPTIONAL) {
    throw new Error('modeling branch exact partition exceeds optional field limit')
  }
  const sets: string[][] = []
  for (let mask = 0; mask < 1 << optional.length; mask += 1) {
    const chosen = new Set(required)
    for (let index = 0; index < optional.length; index += 1) {
      if (mask & (1 << index)) chosen.add(optional[index])
    }
    sets.push(keys.filter((key) => chosen.has(key)))
  }
  return sets
}

function exactBranchSchema(
  keys: readonly string[],
  properties: Record<string, BranchRawSchema>,
): BranchRawSchema {
  const selected: Record<string, BranchRawSchema> = {}
  for (const key of keys) selected[key] = properties[key]
  const schema: BranchRawSchema = { type: 'object', additionalProperties: false }
  if (keys.length > 0) {
    schema.properties = selected
    schema.required = [...keys]
  }
  return schema
}

function exactComponentBranches(
  component: KernelBranchGroup[],
  schemas: Readonly<Record<string, BranchRawSchema>>,
  actionOrder: readonly string[],
): KernelBranchGroup[] {
  const keyed = new Map<string, { keys: string[]; properties: Record<string, BranchRawSchema> }>()
  for (const group of component) {
    const groupProps = rawProperties(group.schema)
    for (const keys of exactKeySets(group.schema)) {
      const key = JSON.stringify(keys)
      const entry = keyed.get(key) ?? { keys, properties: {} }
      for (const field of keys) {
        const prop = groupProps[field]
        entry.properties[field] = Object.hasOwn(entry.properties, field)
          ? mergeSchemaValue(entry.properties[field], prop)
          : prop
      }
      keyed.set(key, entry)
    }
  }
  const componentOps = component.flatMap((group) => group.ops)
  const branches: KernelBranchGroup[] = []
  for (const entry of keyed.values()) {
    const schema = exactBranchSchema(entry.keys, entry.properties)
    const ops = componentOps.filter((op) => {
      const source = schemas[op]
      if (!source) return false
      const fullKeys = Object.keys(rawProperties(source)).sort()
      return JSON.stringify(fullKeys) === JSON.stringify(entry.keys)
    })
    branches.push({
      shape: canonicalJson(schema),
      schema,
      ops: [...ops].sort((left, right) => actionOrder.indexOf(left) - actionOrder.indexOf(right)),
    })
  }
  return branches
}

export function branchGroups(
  ops: readonly string[],
  schemas: Readonly<Record<string, BranchRawSchema>>,
  actionOrder: readonly string[],
): KernelBranchGroup[] {
  const assigned = assignStrictSubsets(uniqueShapeGroups(ops, schemas))
  const result: KernelBranchGroup[] = []
  for (const component of overlapComponents(assigned)) {
    if (component.length === 1) {
      const group = component[0]
      result.push({
        shape: canonicalJson(group.schema),
        schema: group.schema,
        ops: [...group.ops].sort(
          (left, right) => actionOrder.indexOf(left) - actionOrder.indexOf(right),
        ),
      })
      continue
    }
    result.push(...exactComponentBranches(component, schemas, actionOrder))
  }
  if (result.length > MAX_DISJOINT_BRANCHES) {
    throw new Error('modeling branch partition exceeds bounded branch limit')
  }
  return result
}

/** Backward-compatible alias used by the kernel SDK surface. */
export function kernelGroups(
  ops: readonly string[],
  schemas: Readonly<Record<string, BranchRawSchema>>,
  actionOrder: readonly string[],
): KernelBranchGroup[] {
  return branchGroups(ops, schemas, actionOrder)
}
