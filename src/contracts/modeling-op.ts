/**
 * 建模算子工具的纯契约层：把生成的建模动作声明转换为 SDK 作者 DSL 的闭合参数与
 * OperatorReceipt v1 输出分支，并按生成顺序与受信注册集合求交。
 * 本模块不 import src/modeling；动作集合、参数与摘要都来自生成表，不维护第二份权威表。
 */
import type { ParameterSchemaSpec, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  TOOL_OUTPUT_SCHEMAS,
  TOOL_PARAM_SCHEMAS,
} from '#shared/protocol/tool-surface.generated.js'

type RawSchema = Record<string, unknown>
type Property = ValueSchemaSpec & { required?: true }

/** 建模工具作者契约：由 vModelingOpTool 注入受控参数/输出 schema。 */
export interface ModelingOpToolSpec {
  description: string
  execute(args: Record<string, unknown>, exec?: unknown): Promise<unknown> | unknown
  render(args: unknown, value: unknown): unknown
  isConcurrencySafe?: () => boolean
  timeoutMs?: number
}

interface ActionDescriptor {
  readonly op: string
  readonly owner: string
  readonly tier: string
  readonly effect: string
  readonly roles: readonly string[]
  readonly summary: string
}

const DESCRIPTORS = new Map<string, ActionDescriptor>(
  (MODELING_ACTION_DESCRIPTORS as unknown as readonly ActionDescriptor[]).map((entry) => [
    entry.op,
    entry,
  ]),
)
const SCHEMAS = MODELING_ACTION_SCHEMAS as unknown as Record<string, RawSchema>
const ACTION_ORDER = MODELING_ACTION_ENUM as readonly string[]
const RESOURCE_KINDS = ['object', 'mesh', 'material', 'modifier', 'node_tree', 'scene_setting']
const ARTIFACT_KINDS = ['observation', 'artifact', 'receipt', 'image']
const PERSISTENCE = ['keep_live', 'bake']
const RECOVERIES = ['rejected_before_write', 'compensated', 'needs_recovery']
const MODELING_DESCRIPTION = '建模算子参数：顶层 op 唯一标识动作，按生成表逐动作闭合校验。'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** 与生成 H host-local 声明求交：未知、P 类与重复名不扩大集合，结果保持生成顺序。 */
export function legalModelingOps(ops: readonly string[]): string[] {
  const requested = new Set<string>(
    Array.isArray(ops) ? ops.filter((name): name is string => typeof name === 'string') : [],
  )
  const legal: string[] = []
  for (const op of ACTION_ORDER) {
    if (!requested.has(op)) continue
    const descriptor = DESCRIPTORS.get(op)
    if (!descriptor || descriptor.owner !== 'H' || descriptor.tier !== 'host-local') continue
    if (!Object.hasOwn(SCHEMAS, op)) continue
    legal.push(op)
  }
  return legal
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

function required<T extends ValueSchemaSpec>(schema: T): T & { required: true } {
  return { ...schema, required: true }
}

function union(branches: ValueSchemaSpec[]): ValueSchemaSpec {
  if (branches.length < 2) throw new Error('modeling schema oneOf needs at least two branches')
  return { oneOf: branches as [ValueSchemaSpec, ValueSchemaSpec, ...ValueSchemaSpec[]] }
}

function nullable(inner: ValueSchemaSpec): ValueSchemaSpec {
  return union([inner, { type: 'null' }])
}

function stringEnum(values: readonly string[]): ValueSchemaSpec {
  return { type: 'string', enum: [...values] }
}

function closedObject(properties: Record<string, Property>): ValueSchemaSpec {
  return { type: 'object', additionalProperties: false, properties }
}

function openObject(properties: Record<string, Property> = {}): ValueSchemaSpec {
  if (Object.keys(properties).length === 0) return { type: 'object', additionalProperties: true }
  return { type: 'object', additionalProperties: true, properties }
}

function assertNodeKeys(node: RawSchema, allowed: readonly string[]): void {
  for (const key of Object.keys(node)) {
    if (!allowed.includes(key)) throw new Error('unsupported modeling parameter schema key: ' + key)
  }
}

function copyAnnotations(source: RawSchema, target: Record<string, unknown>): void {
  for (const key of ['description', 'title', 'default'] as const) {
    if (Object.hasOwn(source, key)) target[key] = source[key]
  }
}

function convertPropertyMap(node: RawSchema): ParameterSchemaSpec {
  const rawProperties = node.properties
  if (rawProperties === undefined) return {}
  if (!isRecord(rawProperties)) throw new Error('modeling parameter properties must be an object')
  const rawRequired = new Set(
    Array.isArray(node.required)
      ? node.required.filter((name): name is string => typeof name === 'string')
      : [],
  )
  const properties: Record<string, Property> = {}
  for (const [key, child] of Object.entries(rawProperties)) {
    if (!isRecord(child)) throw new Error('modeling parameter property must be an object: ' + key)
    const converted = convertValueSchema(child)
    properties[key] = rawRequired.has(key) ? required(converted) : converted
  }
  return properties as ParameterSchemaSpec
}

function convertScalar(node: RawSchema, type: string): ValueSchemaSpec {
  assertNodeKeys(node, ['type', 'enum', 'const', 'description', 'title', 'default'])
  const out: Record<string, unknown> = { type }
  if (Array.isArray(node.enum)) out.enum = [...node.enum]
  if (Object.hasOwn(node, 'const')) out.const = node.const
  copyAnnotations(node, out)
  return out as unknown as ValueSchemaSpec
}

function convertObject(node: RawSchema): ValueSchemaSpec {
  assertNodeKeys(node, [
    'type',
    'properties',
    'required',
    'additionalProperties',
    'description',
    'title',
    'default',
  ])
  if (node.additionalProperties !== false && node.additionalProperties !== true) {
    throw new Error('modeling parameter object must declare additionalProperties')
  }
  const out: Record<string, unknown> = {
    type: 'object',
    additionalProperties: node.additionalProperties,
  }
  const properties = convertPropertyMap(node)
  if (Object.keys(properties).length > 0) out.properties = properties
  copyAnnotations(node, out)
  return out as unknown as ValueSchemaSpec
}

function convertArray(node: RawSchema): ValueSchemaSpec {
  assertNodeKeys(node, ['type', 'items', 'description', 'title', 'default'])
  const out: Record<string, unknown> = { type: 'array' }
  if (Object.hasOwn(node, 'items')) {
    if (!isRecord(node.items)) throw new Error('modeling parameter array items must be an object')
    out.items = convertValueSchema(node.items)
  }
  copyAnnotations(node, out)
  return out as unknown as ValueSchemaSpec
}

function convertValueSchema(node: RawSchema): ValueSchemaSpec {
  const type = node.type
  if (type === 'object') return convertObject(node)
  if (type === 'array') return convertArray(node)
  if (
    type === 'string' ||
    type === 'number' ||
    type === 'integer' ||
    type === 'boolean' ||
    type === 'null'
  ) {
    return convertScalar(node, type)
  }
  throw new Error('unsupported modeling parameter schema type: ' + String(type))
}

function branchDescription(ops: readonly string[]): string {
  return ops.map((op) => op + '：' + (DESCRIPTORS.get(op)?.summary ?? '')).join('；')
}

function modelingBranches(ops: readonly string[]): ValueSchemaSpec[] {
  const groups: Array<{ shape: string; schema: RawSchema; ops: string[] }> = []
  const seen = new Map<string, number>()
  for (const op of ops) {
    const schema = SCHEMAS[op]
    if (!schema) continue
    const shape = canonicalJson(schema)
    const at = seen.get(shape)
    if (at === undefined) {
      seen.set(shape, groups.length)
      groups.push({ shape, schema, ops: [op] })
    } else {
      groups[at].ops.push(op)
    }
  }
  return groups.map((group) => {
    const converted = convertObject(group.schema) as unknown as Record<string, unknown>
    return {
      ...converted,
      description: branchDescription(group.ops),
    } as unknown as ValueSchemaSpec
  })
}

/** 构造 blender_op 的新参数表：旧参数与枚举原样保留，追加受控 op 与闭合 modeling 字段。 */
export function buildModelingOpParameters(ops: readonly string[]): ParameterSchemaSpec {
  return controlledParameters(legalModelingOps(ops), [])
}

function resourceRefSchema(): ValueSchemaSpec {
  return closedObject({
    id: required({ type: 'string' }),
    kind: required(stringEnum(RESOURCE_KINDS)),
    revision: required({ type: 'integer' }),
    generation: required({ type: 'integer' }),
  })
}

function taskRefSchema(): ValueSchemaSpec {
  return closedObject({
    task_id: required({ type: 'string' }),
    acceptance_version: required({ type: 'integer' }),
  })
}

function targetRefSchema(): ValueSchemaSpec {
  return union([resourceRefSchema(), taskRefSchema()])
}

function observationSchema(): ValueSchemaSpec {
  return closedObject({
    target: required(resourceRefSchema()),
    view: required(stringEnum(['base', 'evaluated'])),
    revisions: required({ type: 'object', additionalProperties: true }),
    digest: required({ type: 'string' }),
    coverage: required(stringEnum(['complete', 'partial', 'unavailable'])),
    data: required({ type: 'json' }),
  })
}

function artifactSchema(): ValueSchemaSpec {
  return openObject({
    id: required({ type: 'string' }),
    kind: required(stringEnum(ARTIFACT_KINDS)),
    reference: required({ type: 'string' }),
  })
}

function sceneChangedSchema(): ValueSchemaSpec {
  return union([{ type: 'boolean' }, { type: 'string', const: 'unknown' }])
}

function failureSchema(): ValueSchemaSpec {
  return closedObject({
    code: required({ type: 'string' }),
    scene_changed: required(sceneChangedSchema()),
    recovery: required(stringEnum(RECOVERIES)),
  })
}

function domainFailureSchema(): ValueSchemaSpec {
  return openObject({
    code: { type: 'string' },
    scene_changed: sceneChangedSchema(),
    recovery: stringEnum(RECOVERIES),
  })
}

function domainSchema(): ValueSchemaSpec {
  return union([
    openObject({
      ok: { type: 'boolean' },
      committed: { type: 'boolean' },
      complete: { type: 'boolean' },
      persistence: nullable(stringEnum(PERSISTENCE)),
      targets: { type: 'array', items: targetRefSchema() },
      affected: { type: 'array', items: targetRefSchema() },
      observations: { type: 'array', items: observationSchema() },
      artifacts: { type: 'array', items: artifactSchema() },
      failure: nullable(domainFailureSchema()),
      compensation: closedObject({
        checkpoint_id: required({ type: 'string' }),
        identity: required({ type: 'string' }),
        digest: required({ type: 'string' }),
      }),
    }),
    { type: 'null' },
  ])
}

function summarySchema(legal: readonly string[], ok: boolean): ValueSchemaSpec {
  return closedObject({
    ok: required({ type: 'boolean', const: ok }),
    op: required(stringEnum(legal)),
    persistence: required(ok ? nullable(stringEnum(PERSISTENCE)) : { type: 'null' }),
    targets: required({ type: 'integer' }),
    affected: required({ type: 'integer' }),
    observations: required({ type: 'integer' }),
    artifacts: required({ type: 'integer' }),
    failure: required(ok ? { type: 'null' } : failureSchema()),
  })
}

function receiptSchema(legal: readonly string[], ok: boolean): ValueSchemaSpec {
  return closedObject({
    version: required({ type: 'integer', const: 1 }),
    ok: required({ type: 'boolean', const: ok }),
    op: required(stringEnum(legal)),
    targets: required({ type: 'array', items: targetRefSchema() }),
    affected: required({ type: 'array', items: targetRefSchema() }),
    persistence: required(ok ? nullable(stringEnum(PERSISTENCE)) : { type: 'null' }),
    observations: required({ type: 'array', items: observationSchema() }),
    artifacts: required({ type: 'array', items: artifactSchema() }),
    failure: required(ok ? { type: 'null' } : failureSchema()),
    domain: required(domainSchema()),
    summary: required(summarySchema(legal, ok)),
  })
}

/** 旧输出分支原样保留，并在外层追加成功/失败两个闭合 OperatorReceipt v1 根。 */
export function buildModelingOpOutputSchema(ops: readonly string[]): ValueSchemaSpec {
  return controlledOutput(legalModelingOps(ops), [])
}
export type KernelRouteErrorCode =
  | 'invalid_input'
  | 'not_frozen_kernel'
  | 'unsupported_version'
  | 'invalid_route'
  | 'policy_mismatch'
export interface KernelRouteEvidence {
  readonly kind: 'kernel-route'
  readonly op: string
  readonly route: string
  readonly version: 1
  readonly owner: string
  readonly tier: string
  readonly effect: string
  readonly roles: readonly string[]
  readonly receiptVersion: 1
}
export type KernelRouteEvidenceResult =
  | { readonly ok: true; readonly evidence: KernelRouteEvidence }
  | { readonly ok: false; readonly code: KernelRouteErrorCode }
export interface KernelRuntimeRegistration {
  readonly owner: string
  readonly tier: string
  readonly effect: string
  readonly roles: readonly string[]
  readonly schemaVersion: number
}
export interface KernelRuntimeFacts {
  registered(op: string): KernelRuntimeRegistration | undefined
}
export interface KernelModelingSurface {
  legalOps(): string[]
  parameters(hostOps?: readonly string[]): ParameterSchemaSpec
  outputSchema(hostOps?: readonly string[]): ValueSchemaSpec
}
type KernelFactsSource = KernelRuntimeFacts | (() => KernelRuntimeFacts | undefined) | undefined
type KernelEvidenceSource = readonly unknown[] | (() => readonly unknown[] | undefined) | undefined
const KERNEL_ROUTE_KEYS = 'op route version owner tier effect roles receiptVersion'.split(' ')
const KERNEL_ROUTE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/
const ISSUED_KERNEL_EVIDENCE = new WeakSet<object>()
function sameRoles(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}
function isFrozenKernelDescriptor(op: string): ActionDescriptor | undefined {
  const descriptor = DESCRIPTORS.get(op)
  if (!descriptor || descriptor.owner !== 'P' || descriptor.tier !== 'blender-session')
    return undefined
  if (!ACTION_ORDER.includes(op) || !Object.hasOwn(SCHEMAS, op)) return undefined
  return descriptor
}
function kernelInputRecord(input: unknown): Record<string, unknown> | null {
  if (!isRecord(input)) return null
  const keys = Object.keys(input)
  if (keys.length !== KERNEL_ROUTE_KEYS.length) return null
  return keys.every((key) => (KERNEL_ROUTE_KEYS as readonly string[]).includes(key)) ? input : null
}
/** 受信宿主签发 P 路由证据；模型不可调用。签发时逐项对照冻结 v1 声明。 */
export function issueKernelRouteEvidence(input: unknown): KernelRouteEvidenceResult {
  const record = kernelInputRecord(input)
  if (!record) return { ok: false, code: 'invalid_input' }
  const op = record.op
  const descriptor = typeof op === 'string' ? isFrozenKernelDescriptor(op) : undefined
  if (!descriptor) return { ok: false, code: 'not_frozen_kernel' }
  if (record.version !== 1 || record.receiptVersion !== 1) {
    return { ok: false, code: 'unsupported_version' }
  }
  const route = record.route
  if (typeof route !== 'string' || !KERNEL_ROUTE_PATTERN.test(route)) {
    return { ok: false, code: 'invalid_route' }
  }
  if (!policyMatches(descriptor, record)) return { ok: false, code: 'policy_mismatch' }
  const evidence = Object.freeze({
    kind: 'kernel-route',
    op,
    route,
    version: 1,
    owner: descriptor.owner,
    tier: descriptor.tier,
    effect: descriptor.effect,
    roles: Object.freeze([...descriptor.roles]),
    receiptVersion: 1,
  }) as KernelRouteEvidence
  ISSUED_KERNEL_EVIDENCE.add(evidence)
  return { ok: true, evidence }
}
export function revokeKernelRouteEvidence(evidence: unknown): boolean {
  return (
    typeof evidence === 'object' && evidence !== null && ISSUED_KERNEL_EVIDENCE.delete(evidence)
  )
}
function trustedKernelEvidence(value: unknown): value is KernelRouteEvidence {
  return typeof value === 'object' && value !== null && ISSUED_KERNEL_EVIDENCE.has(value)
}
const FROZEN_KERNEL_OPS = Object.freeze(
  ACTION_ORDER.filter((op) => isFrozenKernelDescriptor(op) !== undefined),
)
function resolveFacts(source: KernelFactsSource): KernelRuntimeFacts | undefined {
  return typeof source === 'function' ? source() : source
}
function resolveEvidence(source: KernelEvidenceSource): readonly unknown[] {
  const value = typeof source === 'function' ? source() : source
  return Array.isArray(value) ? value : []
}
function policyMatches(
  descriptor: ActionDescriptor,
  value: { owner?: unknown; tier?: unknown; effect?: unknown; roles?: unknown },
): boolean {
  return (
    value.owner === descriptor.owner &&
    value.tier === descriptor.tier &&
    value.effect === descriptor.effect &&
    Array.isArray(value.roles) &&
    value.roles.every((role) => typeof role === 'string') &&
    sameRoles(value.roles as readonly string[], descriptor.roles)
  )
}
function kernelOpAuthorized(
  op: string,
  descriptor: ActionDescriptor,
  evidence: readonly unknown[],
  facts: KernelRuntimeFacts | undefined,
): boolean {
  const evidenced = evidence.some(
    (entry) =>
      trustedKernelEvidence(entry) &&
      entry.op === op &&
      entry.version === 1 &&
      entry.receiptVersion === 1 &&
      policyMatches(descriptor, entry),
  )
  if (!evidenced) return false
  const registration = facts?.registered(op)
  return (
    registration !== undefined &&
    registration.schemaVersion === 1 &&
    policyMatches(descriptor, registration)
  )
}
/** 惰性闭包：每次调用重算证据、运行时注册与 v1 对照，支持动态撤销。 */
export function createKernelModelingSurface(
  evidence: KernelEvidenceSource,
  facts: KernelFactsSource,
): KernelModelingSurface {
  const legalOps = (): string[] => {
    const list = resolveEvidence(evidence)
    const current = resolveFacts(facts)
    return FROZEN_KERNEL_OPS.filter((op) => {
      const descriptor = isFrozenKernelDescriptor(op)
      return descriptor !== undefined && kernelOpAuthorized(op, descriptor, list, current)
    })
  }
  return Object.freeze({
    legalOps,
    parameters: (hostOps: readonly string[] = []) =>
      controlledParameters(legalModelingOps(hostOps), legalOps()),
    outputSchema: (hostOps: readonly string[] = []) =>
      controlledOutput(legalModelingOps(hostOps), legalOps()),
  })
}
function isStrictSubsetSchema(sub: RawSchema, sup: RawSchema): boolean {
  if (sub.type !== 'object' || sup.type !== 'object') return false
  if (sub.additionalProperties !== false || sup.additionalProperties !== false) return false
  if (canonicalJson(sub) === canonicalJson(sup)) return false
  const req = (schema: RawSchema) =>
    Array.isArray(schema.required)
      ? schema.required.filter((key): key is string => typeof key === 'string')
      : []
  const subReq = req(sub)
  if (!req(sup).every((key) => subReq.includes(key))) return false
  const subProps = isRecord(sub.properties) ? sub.properties : {}
  const supProps = isRecord(sup.properties) ? sup.properties : {}
  return Object.keys(subProps).every(
    (key) =>
      Object.hasOwn(supProps, key) && canonicalJson(subProps[key]) === canonicalJson(supProps[key]),
  )
}
interface KernelBranchGroup {
  readonly shape: string
  readonly schema: RawSchema
  readonly ops: string[]
}
function kernelGroups(ops: readonly string[]): KernelBranchGroup[] {
  const groups: KernelBranchGroup[] = []
  const index = new Map<string, number>()
  for (const op of ops) {
    const schema = SCHEMAS[op]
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
    combined.sort((left, right) => ACTION_ORDER.indexOf(left) - ACTION_ORDER.indexOf(right))
    merged.push({ ...group, ops: combined })
  }
  return merged
}
function kernelBranches(ops: readonly string[]): ValueSchemaSpec[] {
  return kernelGroups(ops).map((group) => {
    const converted = convertObject(group.schema) as unknown as Record<string, unknown>
    return { ...converted, description: branchDescription(group.ops) } as unknown as ValueSchemaSpec
  })
}
function controlledParameters(
  hostOps: readonly string[],
  kernelOps: readonly string[],
): ParameterSchemaSpec {
  const base = clone(TOOL_PARAM_SCHEMAS.blender_op) as Record<string, unknown>
  const currentOp = isRecord(base.op) ? base.op : {}
  const oldEnum = Array.isArray(currentOp.enum)
    ? currentOp.enum.filter((name): name is string => typeof name === 'string')
    : []
  const merged = [...oldEnum]
  for (const op of [...hostOps, ...kernelOps]) if (!merged.includes(op)) merged.push(op)
  base.op = { ...currentOp, enum: merged }
  const branches = [...modelingBranches(hostOps), ...kernelBranches(kernelOps)]
  if (branches.length === 1) base.modeling = branches[0]
  else if (branches.length > 1)
    base.modeling = { description: MODELING_DESCRIPTION, oneOf: branches }
  return base as unknown as ParameterSchemaSpec
}
function controlledOutput(
  hostOps: readonly string[],
  kernelOps: readonly string[],
): ValueSchemaSpec {
  const legal = [...hostOps, ...kernelOps]
  const base = clone(TOOL_OUTPUT_SCHEMAS.blender_op) as unknown as { oneOf?: ValueSchemaSpec[] }
  const branches = Array.isArray(base.oneOf) ? [...base.oneOf] : []
  if (legal.length === 0) return union(branches)
  branches.push(receiptSchema(legal, true), receiptSchema(legal, false))
  return union(branches)
}
/** 独立受控组合：H 仍只来自 legalModelingOps；P 只能来自已签发证据闭包。 */
export function buildKernelModelingOpParameters(
  hostOps: readonly string[],
  kernel: KernelModelingSurface,
): ParameterSchemaSpec {
  return controlledParameters(legalModelingOps(hostOps), kernel.legalOps())
}
export function buildKernelModelingOpOutputSchema(
  hostOps: readonly string[],
  kernel: KernelModelingSurface,
): ValueSchemaSpec {
  return controlledOutput(legalModelingOps(hostOps), kernel.legalOps())
}
