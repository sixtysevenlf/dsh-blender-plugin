/**
 * Kernel modeling SDK oneOf branch grouping.
 *
 * Non-overlapping branches keep the legacy compact shape. When closed object
 * branches overlap (for example two actions that both accept only a target),
 * the overlapping branches expand into exact key-set branches so every valid
 * modeling payload matches exactly one SDK branch; post-validation still checks
 * the exact per-action generated schema.
 */
export type BranchRawSchema = Record<string, unknown>

export interface KernelBranchGroup {
  readonly shape: string
  readonly schema: BranchRawSchema
  readonly ops: string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (isRecord(value)) {
    const keys = Object.keys(value).sort()
    const body = keys.map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',')
    return '{' + body + '}'
  }
  return JSON.stringify(value)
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

function legacyKernelGroups(
  ops: readonly string[],
  schemas: Readonly<Record<string, BranchRawSchema>>,
  actionOrder: readonly string[],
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
  const merged: KernelBranchGroup[] = []
  for (const group of groups) {
    if (groups.some((other) => other !== group && isStrictSubsetSchema(group.schema, other.schema)))
      continue
    const combined = groups
      .filter((other) => other === group || isStrictSubsetSchema(other.schema, group.schema))
      .flatMap((other) => other.ops)
    combined.sort((left, right) => actionOrder.indexOf(left) - actionOrder.indexOf(right))
    merged.push({ ...group, ops: combined })
  }
  return merged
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

function exactSchemaKey(properties: Record<string, BranchRawSchema>): string {
  return JSON.stringify(
    Object.keys(properties)
      .sort()
      .map((key) => [key, canonicalJson(properties[key])]),
  )
}

function exactBranchSchema(schema: BranchRawSchema, keys: readonly string[]): BranchRawSchema {
  const props = rawProperties(schema)
  const chosen: Record<string, BranchRawSchema> = {}
  for (const key of Object.keys(props)) if (keys.includes(key)) chosen[key] = props[key]
  return {
    type: 'object',
    properties: chosen,
    required: [...keys].sort(),
    additionalProperties: false,
  }
}

function exactSubsets(schema: BranchRawSchema): string[][] {
  const propKeys = Object.keys(rawProperties(schema))
  const required = new Set(rawRequired(schema))
  const optional = propKeys.filter((key) => !required.has(key))
  const out: string[][] = []
  for (let mask = 0; mask < 1 << Math.min(optional.length, 10); mask += 1) {
    const selected = new Set(required)
    for (let index = 0; index < optional.length && index < 10; index += 1) {
      if (mask & (1 << index)) selected.add(optional[index])
    }
    out.push(propKeys.filter((key) => selected.has(key)))
  }
  return out
}

interface ExpandedBranch {
  readonly branch: KernelBranchGroup
  readonly ops: Set<string>
}

export function kernelGroups(
  ops: readonly string[],
  schemas: Readonly<Record<string, BranchRawSchema>>,
  actionOrder: readonly string[],
): KernelBranchGroup[] {
  const legacy = legacyKernelGroups(ops, schemas, actionOrder)
  const overlapping = new Set(
    legacy.filter((group, index) =>
      legacy.some(
        (other, otherIndex) => otherIndex !== index && branchesOverlap(group.schema, other.schema),
      ),
    ),
  )
  if (overlapping.size === 0) return legacy
  const compactOps = new Set<string>()
  for (const group of legacy) {
    if (!overlapping.has(group)) for (const op of group.ops) compactOps.add(op)
  }
  const expanded: ExpandedBranch[] = []
  const byShape = new Map<string, ExpandedBranch>()
  const addBranch = (schema: BranchRawSchema): ExpandedBranch => {
    const shape = canonicalJson(schema)
    let entry = byShape.get(shape)
    if (!entry) {
      entry = { branch: { shape, schema, ops: [] }, ops: new Set() }
      byShape.set(shape, entry)
      expanded.push(entry)
    }
    return entry
  }
  for (const group of legacy) {
    if (!overlapping.has(group)) continue
    for (const keys of exactSubsets(group.schema)) addBranch(exactBranchSchema(group.schema, keys))
  }
  const assign = (op: string): void => {
    if (compactOps.has(op)) return
    const schema = schemas[op]
    if (!schema) return
    const key = exactSchemaKey(rawProperties(schema))
    const match = expanded.find(
      (entry) => exactSchemaKey(rawProperties(entry.branch.schema)) === key,
    )
    if (match) match.ops.add(op)
  }
  for (const group of legacy) {
    if (!overlapping.has(group)) continue
    for (const op of group.ops) assign(op)
  }
  const result: KernelBranchGroup[] = []
  const pushed = new Set<ExpandedBranch>()
  for (const group of legacy) {
    if (!overlapping.has(group)) {
      result.push(group)
      continue
    }
    for (const keys of exactSubsets(group.schema)) {
      const entry = byShape.get(canonicalJson(exactBranchSchema(group.schema, keys)))
      if (!entry || pushed.has(entry)) continue
      pushed.add(entry)
      const ordered = [...entry.ops].sort(
        (left, right) => actionOrder.indexOf(left) - actionOrder.indexOf(right),
      )
      result.push({ ...entry.branch, ops: ordered })
    }
  }
  return result
}
