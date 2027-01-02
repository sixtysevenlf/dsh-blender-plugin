/**
 * 建模算子工具的纯契约层：把生成的建模动作声明转换为 SDK 作者 DSL 的闭合参数与
 * OperatorReceipt v1 输出分支，并按生成顺序与受信注册集合求交。
 * 本模块不 import src/modeling；动作集合、参数与摘要都来自生成表，不维护第二份权威表。
 */
import type { ParameterSchemaSpec, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import { branchGroups } from './modeling-op-branches.js'
import {
  isFrozenKernelAction,
  isLegalHostLocalOp,
  isPureComputeReadDescriptor,
  orderModelingOps,
  registeredModelingDescriptor,
  type ModelingActionDescriptor,
} from './modeling-migration.js'
import {
  clone,
  closedObject,
  convertObjectSchema,
  isRecord,
  nullable,
  openObject,
  required,
  stringEnum,
  union,
} from './modeling-schemas.js'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  TOOL_OUTPUT_SCHEMAS,
  TOOL_PARAM_SCHEMAS,
} from '#shared/protocol/tool-surface.generated.js'

type RawSchema = Record<string, unknown>

/** 建模工具作者契约：由 vModelingOpTool 注入受控参数/输出 schema。 */
export interface ModelingOpToolSpec {
  description: string
  execute(args: Record<string, unknown>, exec?: unknown): Promise<unknown> | unknown
  render(args: unknown, value: unknown): unknown
  isConcurrencySafe?: () => boolean
  timeoutMs?: number
}

const DESCRIPTORS = new Map<string, ModelingActionDescriptor>(
  (MODELING_ACTION_DESCRIPTORS as unknown as readonly ModelingActionDescriptor[]).map((entry) => [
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

/** 与生成 H host-local 声明求交：C 只能经注册内核面进入，未知/P 类与重复名不扩大集合。 */
export function legalModelingOps(ops: readonly string[]): string[] {
  const requested = new Set<string>(
    Array.isArray(ops) ? ops.filter((name): name is string => typeof name === 'string') : [],
  )
  const legal: string[] = []
  for (const op of ACTION_ORDER) {
    if (!requested.has(op)) continue
    if (isLegalHostLocalOp(op, DESCRIPTORS, SCHEMAS, ACTION_ORDER)) legal.push(op)
  }
  return legal
}

/** 仅真实登记为 C / pure-compute / read 的动作返回 true。 */
export function isPureComputeReadOp(op: string): boolean {
  const descriptor = registeredModelingDescriptor(op, DESCRIPTORS, SCHEMAS, ACTION_ORDER)
  return descriptor !== undefined && isPureComputeReadDescriptor(descriptor)
}

function branchDescription(ops: readonly string[]): string {
  if (ops.length === 0) return '共享最小参数形'
  return ops.map((op) => op + '：' + (DESCRIPTORS.get(op)?.summary ?? '')).join('；')
}

export interface ModelingInputEncoding {
  readonly op: string
  readonly field: string
  readonly alternative?: 'number' | 'string'
  readonly note: string
}

// Apply external encodings only after partitioning overlapping key sets. The canonical
// descriptor and runtime policy still apply to the decoded arguments for the selected op.
function wireSchema(schema: RawSchema, formats: readonly ModelingInputEncoding[]): RawSchema {
  if (!formats.length || !isRecord(schema.properties)) return schema
  const props = { ...schema.properties }
  for (const { op, field, alternative, note } of formats) {
    const declared = SCHEMAS[op]?.properties
    if (!isRecord(declared) || !Object.hasOwn(props, field)) continue
    if (!Object.keys(props).every((name) => Object.hasOwn(declared, name))) continue
    const canonical = props[field]
    if (!isRecord(canonical)) continue
    const description = [canonical.description, op + '：' + note].filter(Boolean).join(' ')
    props[field] = alternative
      ? { oneOf: [canonical, { type: alternative }], description }
      : { ...canonical, description }
  }
  return { ...schema, properties: props }
}

export interface ObjectBatchFormat {
  readonly ops: readonly string[]
  readonly limit: number
}

// Replace only the required single target in the generated input. Other properties, required
// fields and closed-object checks are identical to the selected single-item operation.
function batchBranches(ops: readonly string[], batch?: ObjectBatchFormat): ValueSchemaSpec[] {
  if (!batch) return []
  const branches: ValueSchemaSpec[] = []
  for (const op of ops) {
    const schema = SCHEMAS[op]
    if (
      !batch.ops.includes(op) ||
      DESCRIPTORS.get(op)?.owner !== 'P' ||
      !isRecord(schema?.properties)
    )
      continue
    const { target, ...rest } = schema.properties
    if (!isRecord(target) || !Array.isArray(schema.required) || !schema.required.includes('target'))
      continue
    const group = {
      ...schema,
      properties: { ...rest, targets: { type: 'array', items: target } },
      required: schema.required.map((key) => (key === 'target' ? 'targets' : key)),
      description:
        op +
        ' 批量模式，显式传 session_id，按输入顺序处理 1 至 ' +
        batch.limit +
        ' 个不同对象，查看 batch.items。',
    }
    branches.push(convertObjectSchema(group))
  }
  return branches
}

function modelingBranches(
  ops: readonly string[],
  encodings: readonly ModelingInputEncoding[],
): ValueSchemaSpec[] {
  const formats = encodings.filter((e) => ops.includes(e.op) && isPureComputeReadOp(e.op))
  return branchGroups(ops, SCHEMAS, ACTION_ORDER).map((group) => {
    const converted = convertObjectSchema(wireSchema(group.schema, formats)) as unknown as Record<
      string,
      unknown
    >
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
  readonly inputEncodings?: readonly ModelingInputEncoding[]
  readonly objectBatch?: ObjectBatchFormat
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
function isFrozenKernelDescriptor(op: string): ModelingActionDescriptor | undefined {
  if (!isFrozenKernelAction(op, DESCRIPTORS, SCHEMAS, ACTION_ORDER)) return undefined
  return DESCRIPTORS.get(op)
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
const GRAPH_KERNEL_PREFIX = 'modeling_gn_'
/** Only generated P blender-session descriptors with the GN prefix are graph actions. */
export function isGraphModelingOp(op: string): boolean {
  return op.startsWith(GRAPH_KERNEL_PREFIX) && isFrozenKernelDescriptor(op) !== undefined
}
function pureComputeDescriptor(op: string): ModelingActionDescriptor | undefined {
  const descriptor = registeredModelingDescriptor(op, DESCRIPTORS, SCHEMAS, ACTION_ORDER)
  return descriptor !== undefined && isPureComputeReadDescriptor(descriptor)
    ? descriptor
    : undefined
}
const SURFACE_KERNEL_OPS = Object.freeze(
  ACTION_ORDER.filter(
    (op) => isFrozenKernelDescriptor(op) !== undefined || pureComputeDescriptor(op) !== undefined,
  ),
)
function resolveFacts(source: KernelFactsSource): KernelRuntimeFacts | undefined {
  return typeof source === 'function' ? source() : source
}
function resolveEvidence(source: KernelEvidenceSource): readonly unknown[] {
  const value = typeof source === 'function' ? source() : source
  return Array.isArray(value) ? value : []
}
function policyMatches(
  descriptor: ModelingActionDescriptor,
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
  descriptor: ModelingActionDescriptor,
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
function pureComputeOpAuthorized(
  op: string,
  descriptor: ModelingActionDescriptor,
  facts: KernelRuntimeFacts | undefined,
): boolean {
  const registration = facts?.registered(op)
  return (
    registration !== undefined &&
    registration.schemaVersion === 1 &&
    policyMatches(descriptor, registration)
  )
}
/** 惰性闭包：P 每次重算证据、运行时注册与 v1 对照；C 仅凭真实 pure 注册事实，支持动态撤销。 */
export function createKernelModelingSurface(
  evidence: KernelEvidenceSource,
  facts: KernelFactsSource,
): KernelModelingSurface {
  const legalOps = (): string[] => {
    const list = resolveEvidence(evidence)
    const current = resolveFacts(facts)
    return SURFACE_KERNEL_OPS.filter((op) => {
      const descriptor = DESCRIPTORS.get(op)
      if (!descriptor) return false
      if (isPureComputeReadDescriptor(descriptor)) {
        return pureComputeOpAuthorized(op, descriptor, current)
      }
      return kernelOpAuthorized(op, descriptor, list, current)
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
function controlledParameters(
  hostOps: readonly string[],
  kernelOps: readonly string[],
  encodings: readonly ModelingInputEncoding[] = [],
  batch?: ObjectBatchFormat,
): ParameterSchemaSpec {
  const base = clone(TOOL_PARAM_SCHEMAS.blender_op) as Record<string, unknown>
  const currentOp = isRecord(base.op) ? base.op : {}
  const oldEnum = Array.isArray(currentOp.enum)
    ? currentOp.enum.filter((name): name is string => typeof name === 'string')
    : []
  const ordered = orderModelingOps([...hostOps, ...kernelOps], ACTION_ORDER)
  const merged = [...oldEnum]
  for (const op of ordered) if (!merged.includes(op)) merged.push(op)
  base.op = { ...currentOp, enum: merged }
  const branches = [...modelingBranches(ordered, encodings), ...batchBranches(ordered, batch)]
  if (branches.length === 1) base.modeling = branches[0]
  else if (branches.length > 1)
    base.modeling = { description: MODELING_DESCRIPTION, oneOf: branches }
  return base as unknown as ParameterSchemaSpec
}
function controlledOutput(
  hostOps: readonly string[],
  kernelOps: readonly string[],
): ValueSchemaSpec {
  const legal = orderModelingOps([...hostOps, ...kernelOps], ACTION_ORDER)
  const base = clone(TOOL_OUTPUT_SCHEMAS.blender_op) as unknown as { oneOf?: ValueSchemaSpec[] }
  const branches = Array.isArray(base.oneOf) ? [...base.oneOf] : []
  if (legal.length === 0) return union(branches)
  branches.push(receiptSchema(legal, true), receiptSchema(legal, false))
  return union(branches)
}
/** 独立受控组合：H/C 仍只来自 legalModelingOps；P 只能来自已签发证据闭包。 */
export function buildKernelModelingOpParameters(
  hostOps: readonly string[],
  kernel: KernelModelingSurface,
): ParameterSchemaSpec {
  return controlledParameters(
    legalModelingOps(hostOps),
    kernel.legalOps(),
    kernel.inputEncodings,
    kernel.objectBatch,
  )
}
export function buildKernelModelingOpOutputSchema(
  hostOps: readonly string[],
  kernel: KernelModelingSurface,
): ValueSchemaSpec {
  return controlledOutput(legalModelingOps(hostOps), kernel.legalOps())
}
