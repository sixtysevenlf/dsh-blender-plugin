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
  const legal = legalModelingOps(ops)
  const base = clone(TOOL_PARAM_SCHEMAS.blender_op) as Record<string, unknown>
  const currentOp = isRecord(base.op) ? base.op : {}
  const oldEnum = Array.isArray(currentOp.enum)
    ? currentOp.enum.filter((name): name is string => typeof name === 'string')
    : []
  const merged = [...oldEnum]
  for (const op of legal) if (!merged.includes(op)) merged.push(op)
  base.op = { ...currentOp, enum: merged }
  const branches = modelingBranches(legal)
  if (branches.length === 1) base.modeling = branches[0]
  else if (branches.length > 1) {
    base.modeling = { description: MODELING_DESCRIPTION, oneOf: branches }
  }
  return base as unknown as ParameterSchemaSpec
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
  const legal = legalModelingOps(ops)
  const base = clone(TOOL_OUTPUT_SCHEMAS.blender_op) as unknown as { oneOf?: ValueSchemaSpec[] }
  const branches = Array.isArray(base.oneOf) ? [...base.oneOf] : []
  if (legal.length === 0) return union(branches)
  branches.push(receiptSchema(legal, true), receiptSchema(legal, false))
  return union(branches)
}
