/**
 * 建模算子注册表：启动时克隆并深冻结 4.0 生成声明，不维护第二份动作表。
 * 只发现实际注册的动作；失败注册不留半条记录；内部解析返回冻结条目。
 */
import { isDeepStrictEqual } from 'node:util'
import * as dshTools from '@deepseek-ai/dsh-tools'
import type { JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import { failureCodeSpec } from '#shared/protocol/failure-codes.generated.js'
import { MODELING_OP_POLICY } from '#shared/protocol/op-policy.generated.js'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
  MODELING_ERROR_CATALOG,
} from '#shared/protocol/tool-surface.generated.js'
import { validateMigrationArgs } from './migration-input.js'
import type {
  OperatorArtifact,
  OperatorDescription,
  OperatorDiscoveryFilter,
  OperatorDomainResult,
  OperatorErrorDescription,
  OperatorHandler,
  OperatorObservation,
  OperatorOwner,
  OperatorPersistence,
  OperatorRegisterOptions,
  OperatorRegistrationErrorCode,
  OperatorRegistry,
  OperatorResourceRef,
  OperatorScopeFact,
  OperatorSessionFact,
} from './types.js'

type ActionDescriptor = (typeof MODELING_ACTION_DESCRIPTORS)[number]
interface ValidationSchema {
  properties?: Record<string, { const?: unknown; enum?: unknown }>
  [key: string]: unknown
}
interface ErrorCatalog {
  existing: readonly string[]
  domain: Record<string, { owner: OperatorOwner; retryable: boolean; description: string }>
}
export interface RegisteredOperator {
  op: string
  descriptor: ActionDescriptor
  handler: OperatorHandler
  tags: readonly string[]
}

export function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null) return value
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor && 'value' in descriptor) deepFreeze(descriptor.value)
  }
  return Object.freeze(value)
}

function deepCloneFreeze<T>(value: T): T {
  return deepFreeze(JSON.parse(JSON.stringify(value)) as T)
}

const ENUM_ORDER = deepCloneFreeze([...MODELING_ACTION_ENUM])
const ACTION_SET = new Set<string>(ENUM_ORDER)
const DESCRIPTORS = new Map<string, ActionDescriptor>(
  deepCloneFreeze(MODELING_ACTION_DESCRIPTORS).map((entry): [string, ActionDescriptor] => [
    entry.op,
    entry,
  ]),
)
const POLICIES = deepCloneFreeze(MODELING_OP_POLICY) as unknown as Record<
  string,
  Record<string, unknown>
>
const SCHEMAS = deepCloneFreeze(MODELING_ACTION_SCHEMAS) as unknown as Record<
  string,
  Record<string, unknown>
>
const VALIDATIONS = deepCloneFreeze(MODELING_ACTION_VALIDATION) as unknown as Record<
  string,
  ValidationSchema
>
const CATALOG = deepCloneFreeze(MODELING_ERROR_CATALOG) as unknown as ErrorCatalog
const REGISTERED = new WeakMap<OperatorRegistry, Map<string, RegisteredOperator>>()

export class OperatorRegistrationError extends Error {
  readonly code: OperatorRegistrationErrorCode

  constructor(code: OperatorRegistrationErrorCode, message: string) {
    super(message)
    this.name = 'OperatorRegistrationError'
    this.code = code
  }
}

function failRegistration(code: OperatorRegistrationErrorCode, message: string): never {
  throw new OperatorRegistrationError(code, message)
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function familyOf(op: string): string {
  return op.slice('modeling_'.length).split('_')[0]
}

function normalizeTags(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) failRegistration('invalid_registration', 'tags must be an array')
  const tags: string[] = []
  const seen = new Set<string>()
  for (const tag of value) {
    if (typeof tag !== 'string' || tag.trim().length === 0) {
      failRegistration('invalid_registration', 'tags must be non-blank strings')
    }
    if (seen.has(tag)) failRegistration('invalid_registration', 'duplicate tag: ' + tag)
    seen.add(tag)
    tags.push(tag)
  }
  return tags
}

function registerOperator(
  entries: Map<string, RegisteredOperator>,
  op: string,
  handler: OperatorHandler,
  options?: OperatorRegisterOptions,
): void {
  const descriptor = typeof op === 'string' ? DESCRIPTORS.get(op) : undefined
  if (!descriptor || !ACTION_SET.has(op)) {
    failRegistration('unknown_operator', 'unknown operator: ' + String(op))
  }
  if (entries.has(op)) failRegistration('duplicate_operator', 'operator already registered: ' + op)
  if (typeof handler !== 'function') {
    failRegistration('invalid_registration', 'handler must be a function')
  }
  if (options !== undefined && !isPlainRecord(options)) {
    failRegistration('invalid_registration', 'options must be a plain object')
  }
  const tags = normalizeTags(options?.tags)
  const schema = options?.schema
  if (schema !== undefined && !isDeepStrictEqual(schema, VALIDATIONS[op])) {
    failRegistration(
      'schema_mismatch',
      'declared schema does not match generated validation: ' + op,
    )
  }
  const entry: RegisteredOperator = Object.freeze({
    op,
    descriptor,
    handler,
    tags: Object.freeze([...tags]),
  })
  entries.set(op, entry)
}

function describeErrors(op: string): OperatorErrorDescription[] {
  const descriptor = DESCRIPTORS.get(op)
  if (!descriptor) return []
  return (descriptor.errors as readonly string[]).map((code): OperatorErrorDescription => {
    const domain = CATALOG.domain[code]
    if (domain) {
      return {
        code,
        source: 'domain',
        owner: domain.owner,
        retryable: domain.retryable,
        description: domain.description,
      }
    }
    const shared = failureCodeSpec(code)
    return shared
      ? { code, source: 'shared', retryable: shared.retryable, description: shared.fix }
      : { code, source: 'shared' }
  })
}

/** 从生成声明派生合法持久性：无 persistence 参数时为空列表。 */
export function legalPersistence(op: string): OperatorPersistence[] {
  const prop = VALIDATIONS[op]?.properties?.persistence
  if (!prop) return []
  if (typeof prop.const === 'string') return [prop.const as OperatorPersistence]
  if (!Array.isArray(prop.enum)) return []
  return prop.enum.filter(
    (value): value is OperatorPersistence => value === 'keep_live' || value === 'bake',
  )
}

function describeOperator(entry: RegisteredOperator): OperatorDescription {
  const descriptor = entry.descriptor
  return {
    op: entry.op,
    summary: descriptor.summary,
    owner: descriptor.owner,
    tier: descriptor.tier,
    effect: descriptor.effect,
    roles: [...descriptor.roles],
    family: familyOf(entry.op),
    tags: [...entry.tags],
    policy: cloneJson(POLICIES[entry.op]),
    input: {
      sdk: cloneJson(SCHEMAS[entry.op]),
      validation: cloneJson(VALIDATIONS[entry.op] as Record<string, unknown>),
    },
    persistence: legalPersistence(entry.op),
    errors: describeErrors(entry.op),
  }
}

function matchesFilter(entry: RegisteredOperator, filter?: OperatorDiscoveryFilter): boolean {
  if (!filter) return true
  const descriptor = entry.descriptor
  if (filter.tag !== undefined && !entry.tags.includes(filter.tag)) return false
  if (filter.tier !== undefined && descriptor.tier !== filter.tier) return false
  if (filter.effect !== undefined && descriptor.effect !== filter.effect) return false
  if (filter.family !== undefined && familyOf(entry.op) !== filter.family) return false
  if (filter.owner !== undefined && descriptor.owner !== filter.owner) return false
  return true
}

export function createOperatorRegistry(): OperatorRegistry {
  const entries = new Map<string, RegisteredOperator>()
  const registry: OperatorRegistry = {
    register(op, handler, options) {
      registerOperator(entries, op, handler, options)
    },
    describe(op) {
      const entry = entries.get(op)
      return entry ? describeOperator(entry) : undefined
    },
    discover(filter) {
      const found: OperatorDescription[] = []
      for (const op of ENUM_ORDER) {
        const entry = entries.get(op)
        if (entry && matchesFilter(entry, filter)) found.push(describeOperator(entry))
      }
      return found
    },
  }
  REGISTERED.set(registry, entries)
  return registry
}

/** 内部解析：返回冻结条目，不暴露可改内部表；仅供 Invoker 使用。 */
export function resolveRegistered(
  registry: OperatorRegistry,
  op: string,
): RegisteredOperator | undefined {
  return REGISTERED.get(registry)?.get(op)
}

export function actionDescriptor(op: string): ActionDescriptor | undefined {
  return DESCRIPTORS.get(op)
}

export function fullSchema(op: string): Readonly<Record<string, unknown>> | undefined {
  return VALIDATIONS[op] as Record<string, unknown> | undefined
}

export function sdkSchema(op: string): Readonly<Record<string, unknown>> | undefined {
  return SCHEMAS[op]
}

export function policyFor(op: string): Readonly<Record<string, unknown>> | undefined {
  return POLICIES[op]
}

export function isCatalogCode(code: unknown): code is string {
  return (
    typeof code === 'string' &&
    (CATALOG.existing.includes(code) || Object.hasOwn(CATALOG.domain, code))
  )
}

export function isDeclaredFailure(op: string, code: unknown): code is string {
  if (!isCatalogCode(code)) return false
  const descriptor = DESCRIPTORS.get(op)
  return !!descriptor && (descriptor.errors as readonly string[]).includes(code)
}

export function fallbackFailureCode(
  op: string,
  kind: 'write' | 'read-incomplete' | 'read',
): string {
  const errors = (DESCRIPTORS.get(op)?.errors ?? []) as readonly string[]
  const candidates =
    kind === 'write'
      ? ['modeling_recovery_required', 'unsupported', 'invalid_params']
      : kind === 'read-incomplete'
        ? ['modeling_coverage_incomplete', 'unsupported', 'invalid_params']
        : ['unsupported', 'invalid_params']
  return candidates.find((code) => errors.includes(code)) ?? 'invalid_params'
}

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
type JsonRecord = { [key: string]: JsonValue }
type SchemaNode = { [key: string]: unknown }
function isJsonRecord(value: JsonValue): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function isSchemaNode(value: unknown): value is SchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function matchesRequired(schema: SchemaNode, value: JsonRecord): boolean {
  if (!Array.isArray(schema.required)) return true
  return schema.required.every((key) => typeof key === 'string' && Object.hasOwn(value, key))
}
function matchesObject(schema: SchemaNode, value: JsonValue): boolean {
  if (!isJsonRecord(value) || !matchesRequired(schema, value)) return false
  const properties = isSchemaNode(schema.properties) ? schema.properties : {}
  for (const key of Object.keys(properties)) {
    if (!Object.hasOwn(value, key)) continue
    const child = properties[key]
    if (!isSchemaNode(child) || !matchesSchema(child, value[key])) return false
  }
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(value)) if (!Object.hasOwn(properties, key)) return false
  }
  return true
}
function canonicalKey(value: JsonValue): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return 's:' + JSON.stringify(value)
  if (typeof value === 'number') return 'n:' + String(value)
  if (typeof value === 'boolean') return 'b:' + String(value)
  if (Array.isArray(value)) return '[' + value.map(canonicalKey).join(',') + ']'
  const keys = Object.keys(value).sort()
  return (
    '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalKey(value[key])).join(',') + '}'
  )
}
function uniqueItemKey(value: JsonValue): string {
  if (isJsonRecord(value)) {
    if (
      typeof value.id === 'string' &&
      typeof value.kind === 'string' &&
      typeof value.revision === 'number' &&
      typeof value.generation === 'number'
    ) {
      return 'resource:' + value.id
    }
    if (typeof value.task_id === 'string' && typeof value.acceptance_version === 'number')
      return 'task:' + value.task_id
  }
  return 'json:' + canonicalKey(value)
}
function hasUniqueItems(items: JsonValue[]): boolean {
  const seen = new Set<string>()
  for (const item of items) {
    const key = uniqueItemKey(item)
    if (seen.has(key)) return false
    seen.add(key)
  }
  return true
}
function matchesArray(schema: SchemaNode, value: JsonValue): boolean {
  if (!Array.isArray(value)) return false
  if (typeof schema.minItems === 'number' && value.length < schema.minItems) return false
  if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return false
  if (schema.uniqueItems === true && !hasUniqueItems(value)) return false
  if (isSchemaNode(schema.items))
    return value.every((entry) => matchesSchema(schema.items as SchemaNode, entry))
  return true
}
function matchesString(schema: SchemaNode, value: JsonValue): boolean {
  if (typeof value !== 'string') return false
  if (typeof schema.minLength === 'number' && value.length < schema.minLength) return false
  if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) return false
  if (typeof schema.pattern !== 'string') return true
  try {
    return new RegExp(schema.pattern).test(value)
  } catch {
    return false
  }
}
function matchesNumber(schema: SchemaNode, value: JsonValue, integer: boolean): boolean {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    Object.is(value, -0) ||
    Math.abs(value) > Number.MAX_SAFE_INTEGER
  ) {
    return false
  }
  if (integer && !Number.isSafeInteger(value)) return false
  if (typeof schema.minimum === 'number' && value < schema.minimum) return false
  if (typeof schema.maximum === 'number' && value > schema.maximum) return false
  if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) return false
  if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) return false
  return true
}
function matchesSchema(schema: SchemaNode, value: JsonValue): boolean {
  if (Object.hasOwn(schema, 'const') && !isDeepStrictEqual(schema.const, value)) return false
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => isDeepStrictEqual(entry, value)))
    return false
  if (
    Array.isArray(schema.anyOf) &&
    !schema.anyOf.some((branch) => isSchemaNode(branch) && matchesSchema(branch, value))
  ) {
    return false
  }
  if (
    Array.isArray(schema.oneOf) &&
    schema.oneOf.filter((branch) => isSchemaNode(branch) && matchesSchema(branch, value)).length !== 1
  ) {
    return false
  }
  switch (schema.type) {
    case 'object':
      return matchesObject(schema, value)
    case 'array':
      return matchesArray(schema, value)
    case 'string':
      return matchesString(schema, value)
    case 'number':
      return matchesNumber(schema, value, false)
    case 'integer':
      return matchesNumber(schema, value, true)
    case 'boolean':
      return typeof value === 'boolean'
    case 'null':
      return value === null
    case undefined:
      return isJsonRecord(value) ? matchesRequired(schema, value) : true
    default:
      return false
  }
}
type JsonValidator = (schema: JsonSchemaNode, value: unknown) => string[]
/** 旧版宿主只提供 defineTool 时不能因缺失 named export 阻断导入；缺校验器必须失败关闭。 */
function sdkValidator(): JsonValidator | null {
  const candidate = (dshTools as unknown as { validateJsonSchemaValue?: unknown })
    .validateJsonSchemaValue
  return typeof candidate === 'function' ? (candidate as JsonValidator) : null
}
/** 校验器与生成的 SDK、完整参数 schema 共用同一份注册表。 */
export function validateArguments(op: string, value: JsonRecord): boolean {
  const sdk = sdkSchema(op)
  const full = fullSchema(op)
  if (!sdk || !full) return false
  const validate = sdkValidator()
  if (!validate) return false
  if (validate(sdk as unknown as JsonSchemaNode, value).length > 0) return false
  if (!matchesSchema(full as SchemaNode, value)) return false
  return validateMigrationArgs(op, value)
}

export const CREATION_OP = 'modeling_box_create'
export function isCreationOp(op: string): boolean {
  return op === CREATION_OP
}
export interface CreationFacts {
  readonly lengthMm: number
  readonly widthMm: number
  readonly heightMm: number
  readonly xMm: number
  readonly yMm: number
  readonly zMm: number
}
function finiteArg(value: unknown, fallback?: number): number | null {
  if (value === undefined && fallback !== undefined) return fallback
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
function positiveArg(value: unknown): number | null {
  const number = finiteArg(value)
  return number !== null && number > 0 ? number : null
}
export function creationFactsFromArgs(
  args: Readonly<Record<string, unknown>>,
): CreationFacts | null {
  if (args.persistence !== 'bake') return null
  for (const key of ['target', 'modifier', 'cutter', 'consume_cutter']) {
    if (Object.hasOwn(args, key)) return null
  }
  const lengthMm = positiveArg(args.length_mm)
  const widthMm = positiveArg(args.width_mm)
  const heightMm = positiveArg(args.height_mm)
  const xMm = finiteArg(args.x_mm, 0)
  const yMm = finiteArg(args.y_mm, 0)
  const zMm = finiteArg(args.z_mm, 0)
  if (
    lengthMm === null ||
    widthMm === null ||
    heightMm === null ||
    xMm === null ||
    yMm === null ||
    zMm === null
  ) {
    return null
  }
  return { lengthMm, widthMm, heightMm, xMm, yMm, zMm }
}
function vec3(value: unknown): [number, number, number] | null {
  if (!Array.isArray(value) || value.length !== 3) return null
  const out = value.map((item) => (typeof item === 'number' && Number.isFinite(item) ? item : NaN))
  return out.every((item) => Number.isFinite(item)) ? (out as [number, number, number]) : null
}
function near(actual: number, expected: number): boolean {
  return Math.abs(actual - expected) <= 1e-5 * Math.max(1, Math.abs(expected))
}
function creationGeometryMatches(data: unknown, creation: CreationFacts): boolean {
  if (!isPlainRecord(data) || data.empty !== false) return false
  const bounds = isPlainRecord(data.bounds) ? data.bounds : null
  const counts = isPlainRecord(data.counts) ? data.counts : null
  if (!bounds || !counts) return false
  const min = vec3(bounds.min)
  const max = vec3(bounds.max)
  const size = vec3(bounds.size)
  if (!min || !max || !size) return false
  const expectedSize = [creation.lengthMm / 1000, creation.widthMm / 1000, creation.heightMm / 1000]
  const expectedCenter = [creation.xMm / 1000, creation.yMm / 1000, creation.zMm / 1000]
  for (let axis = 0; axis < 3; axis += 1) {
    if (!near(size[axis], expectedSize[axis])) return false
    if (!near(max[axis] - min[axis], expectedSize[axis])) return false
    if (!near((min[axis] + max[axis]) / 2, expectedCenter[axis])) return false
  }
  if (counts.vertices !== 8 || counts.edges !== 12 || counts.faces !== 6) return false
  if (counts.triangles !== undefined && counts.triangles !== 12) return false
  if (counts.boundary_edges !== undefined && counts.boundary_edges !== 0) return false
  if (counts.loose_edges !== undefined && counts.loose_edges !== 0) return false
  return true
}
function sameRefFields(value: unknown, ref: OperatorResourceRef): boolean {
  return (
    isPlainRecord(value) &&
    value.id === ref.id &&
    value.kind === ref.kind &&
    value.revision === ref.revision &&
    value.generation === ref.generation
  )
}
export interface CreationReceiptInput {
  readonly op: string
  readonly persistence: unknown
  readonly targets: readonly unknown[]
  readonly affected: readonly OperatorResourceRef[]
  readonly observations: readonly OperatorObservation[]
  readonly artifacts: readonly OperatorArtifact[]
  readonly domain: OperatorDomainResult
  readonly creation: CreationFacts | null
  readonly scope: OperatorScopeFact | null
  readonly session: OperatorSessionFact | null
}
export function creationReceiptCovered(input: CreationReceiptInput): boolean {
  const { op, persistence, targets, affected, observations, artifacts, domain, creation } = input
  if (!isCreationOp(op) || creation === null) return false
  const session = input.session
  if (!session || session.active !== true || session.authorized !== true) return false
  const scope = input.scope
  if (!scope || scope.kind !== 'exclusive') return false
  if (persistence !== 'bake' || domain.complete !== true) return false
  if (targets.length !== 0 || affected.length !== 2) return false
  const [object, mesh] = affected
  if (object.kind !== 'object' || mesh.kind !== 'mesh' || object.id === mesh.id) return false
  for (const ref of [object, mesh]) if (ref.revision !== 1 || ref.generation !== 0) return false
  const created = isPlainRecord(domain.created) ? domain.created : null
  if (!created || !sameRefFields(created.object, object) || !sameRefFields(created.mesh, mesh)) {
    return false
  }
  if (observations.length !== 1 || artifacts.length !== 1) return false
  const observation = observations[0]
  if (observation.view !== 'evaluated' || observation.coverage !== 'complete') return false
  if (!sameRefFields(observation.target, object)) return false
  const revisions = observation.revisions
  if (
    Object.keys(revisions).length !== 2 ||
    revisions[object.id] !== 1 ||
    revisions[mesh.id] !== 1
  ) {
    return false
  }
  if (!creationGeometryMatches(observation.data, creation)) return false
  const artifact = artifacts[0]
  return (
    artifact.id === 'obs-' + object.id &&
    artifact.kind === 'observation' &&
    artifact.reference === observation.digest
  )
}

export {
  isAnyCreationOp, isCopyOp, isEffectOp, isEffectReadOp, isEffectWriteOp, isExtendedCreationOp,
  isImmediateEditOp, isImmediateOp, isJoinOp, isMeshFixOp, isMigratedOp, isMigratedSceneOp,
  isPureComputeOp, isSculptOp, requiresExclusiveScope,
} from './migration-input.js'
