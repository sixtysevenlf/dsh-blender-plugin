/**
 * 建模算子注册表：启动时克隆并深冻结 4.0 生成声明，不维护第二份动作表。
 * 只发现实际注册的动作；失败注册不留半条记录；内部解析返回冻结条目。
 */
import { isDeepStrictEqual } from 'node:util'
import { failureCodeSpec } from '#shared/protocol/failure-codes.generated.js'
import { MODELING_OP_POLICY } from '#shared/protocol/op-policy.generated.js'
import {
  MODELING_ACTION_DESCRIPTORS,
  MODELING_ACTION_ENUM,
  MODELING_ACTION_SCHEMAS,
  MODELING_ACTION_VALIDATION,
  MODELING_ERROR_CATALOG,
} from '#shared/protocol/tool-surface.generated.js'
import type {
  OperatorDescription,
  OperatorDiscoveryFilter,
  OperatorErrorDescription,
  OperatorHandler,
  OperatorOwner,
  OperatorPersistence,
  OperatorRegisterOptions,
  OperatorRegistrationErrorCode,
  OperatorRegistry,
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
