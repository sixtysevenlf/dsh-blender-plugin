/**
 * 建模算子 Invoker：同步单次快照 args 与受信上下文，执行生成 schema 与权限检查，
 * 分派到受控域回调；结果分类、补偿核验与回执组装由 receipt.ts 负责。
 * 资源级协调在调用边界校验已验证 WritePlan、实时可信授权与短租约，不信任模型自报权限。
 */
import { isDeepStrictEqual } from 'node:util'
import * as dshTools from '@deepseek-ai/dsh-tools'
import type { JsonSchemaNode } from '@deepseek-ai/dsh-tools'
import {
  deepFreeze,
  fullSchema,
  isPlainRecord,
  policyFor,
  resolveRegistered,
  sdkSchema,
  type RegisteredOperator,
} from './registry.js'
import {
  classifyOutcome,
  handlerFailureReceipt,
  isNonBlank,
  readResourceRef,
  rejectedReceipt,
  validCheckpoint,
  type OperatorTrustedContext,
} from './receipt.js'
import {
  buildProtectedDecisionSidecar,
  type DecisionGrantFailure,
  type DecisionGrantIssued,
  type ProtectedDecisionSidecar,
} from '../tasks/decision-grants.js'
import type { DecisionGrantIssuer } from '../tasks/human-decisions.js'
import type {
  OperatorCaller,
  OperatorContext,
  OperatorDomainResult,
  OperatorInvoker,
  OperatorReadRequest,
  OperatorReceipt,
  OperatorRegistry,
  OperatorRequestFacts,
  OperatorResourceRef,
  OperatorWriteRequest,
} from './types.js'
type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }
type JsonRecord = { [key: string]: JsonValue }
type SchemaNode = { [key: string]: unknown }
type SnapshotResult = { ok: true; value: JsonValue } | { ok: false }
type HandlerOutcome = { ok: true; value: unknown } | { ok: false }
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const MAX_DEPTH = 64
const PROTECTED_DECISION_SIDECAR = Symbol.for('dsh.modeling.protectedDecisionSidecar')
const PROTECTED_ARG_KEYS = new Set(
  (
    'decision_grant decisionGrant grant grant_token grantToken human_decision humanDecision ' +
    'decision decision_id request_sha256 public_key publicKey public_keys publicKeys ' +
    'verification_key verificationKey verification_keys verificationKeys alg kid typ iss aud ' +
    'sidecar decision_sidecar decisionSidecar trusted_context trustedContext user_accepted ' +
    'userAccepted'
  ).split(' '),
)
export interface ResourceWritePlan {
  version: 1; validated: boolean; verb: string; reads: string[]; writes: string[]; consumes: string[]
  deletes: string[]; affected: string[]; scope: { kind: 'exclusive' } | { kind: 'resources'; resources: string[] }; exclusive_scope: boolean
}
export interface ResourceCoordinationInput {
  op: string; request: OperatorWriteRequest; args: Readonly<Record<string, unknown>>; context: OperatorContext; caller: OperatorCaller
}
export type ResourceAuthorizationResult = boolean | { ok: boolean; code?: string }
export type ResourceAuthorizer = (input: ResourceCoordinationInput & { plan: unknown }) => ResourceAuthorizationResult | Promise<ResourceAuthorizationResult>
export interface ResourceLease { ok: true; release(): void }
export interface ResourceLeaseFailure { ok: false; code: string }
export interface ResourceCoordinator {
  validate?(plan: unknown, options?: { op?: string; request?: OperatorWriteRequest; scope?: OperatorTrustedContext['scope'] }): { ok: true; plan: ResourceWritePlan } | { ok: false; code: string }
  acquire(plan: unknown, actorId: string, options?: { waitMs?: number; op?: string; request?: OperatorWriteRequest; scope?: OperatorTrustedContext['scope'] }): Promise<ResourceLease | ResourceLeaseFailure>
}
export interface OperatorCoordinationOptions { coordinator?: ResourceCoordinator; plan?: (input: ResourceCoordinationInput) => unknown | Promise<unknown>; authorize?: ResourceAuthorizer; waitMs?: number }
export interface OperatorInvokerOptions { decisions?: DecisionGrantIssuer; now?: () => number; coordination?: OperatorCoordinationOptions }
interface InvokerTrustedContext extends OperatorTrustedContext {
  decision: unknown | null
}
export function readProtectedDecisionSidecar(context: unknown): ProtectedDecisionSidecar | null {
  if (typeof context !== 'object' || context === null) return null
  const descriptor = Object.getOwnPropertyDescriptor(context, PROTECTED_DECISION_SIDECAR)
  return descriptor && 'value' in descriptor ? (descriptor.value as ProtectedDecisionSidecar) : null
}
function isJsonRecord(value: JsonValue): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function isSchemaNode(value: unknown): value is SchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function snapshotJson(value: unknown, stack = new Set<object>(), depth = 0): SnapshotResult {
  if (depth > MAX_DEPTH) return { ok: false }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return { ok: true, value }
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? { ok: true, value } : { ok: false }
  if (typeof value !== 'object' || stack.has(value)) return { ok: false }
  stack.add(value)
  try {
    return Array.isArray(value) ? snapshotArray(value, stack, depth) : snapshotRecord(value, stack, depth)
  } catch {
    return { ok: false }
  } finally {
    stack.delete(value)
  }
}
function snapshotArray(value: unknown[], stack: Set<object>, depth: number): SnapshotResult {
  if (Object.getPrototypeOf(value) !== Array.prototype) return { ok: false }
  if (Reflect.ownKeys(value).length !== value.length + 1) return { ok: false }
  const out: JsonValue[] = []
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index)
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return { ok: false }
    const item = snapshotJson(descriptor.value, stack, depth + 1)
    if (!item.ok) return { ok: false }
    out.push(item.value)
  }
  return { ok: true, value: out }
}
function snapshotRecord(value: object, stack: Set<object>, depth: number): SnapshotResult {
  if (!isPlainRecord(value)) return { ok: false }
  if (Object.getPrototypeOf(value) !== Object.prototype) return { ok: false }
  if (Object.getOwnPropertySymbols(value).length > 0) return { ok: false }
  if (Object.getOwnPropertyNames(value).length !== Object.keys(value).length) return { ok: false }
  const out: JsonRecord = {}
  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) return { ok: false }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return { ok: false }
    const child = snapshotJson(descriptor.value, stack, depth + 1)
    if (!child.ok) return { ok: false }
    out[key] = child.value
  }
  return { ok: true, value: out }
}
/** 受限助手：await 前捕获并冻结建模输入，复用严格 JSON 快照，不做静默消毒。 */
export function snapshotModelingInput(value: unknown): Readonly<Record<string, unknown>> | null {
  const snapshot = snapshotJson(value)
  if (!snapshot.ok || !isJsonRecord(snapshot.value)) return null
  return deepFreeze(snapshot.value) as unknown as Readonly<Record<string, unknown>>
}
function snapshotCaller(value: unknown): OperatorTrustedContext['caller'] {
  if (!isPlainRecord(value)) return null
  const id = value.id
  const role = value.role
  return isNonBlank(id) && (role === 'main' || role === 'sub') ? { id, role } : null
}
function snapshotSession(value: unknown): OperatorTrustedContext['session'] {
  if (!isPlainRecord(value) || !isNonBlank(value.id)) return null
  return { id: value.id, active: value.active === true, authorized: value.authorized === true }
}
function snapshotScope(value: unknown): OperatorTrustedContext['scope'] {
  if (!isPlainRecord(value) || !isNonBlank(value.id)) return null
  if (value.kind === 'exclusive') return { id: value.id, kind: 'exclusive' }
  if (value.kind !== 'resources' || !Array.isArray(value.resources)) return null
  const resources: string[] = []
  for (const entry of value.resources) {
    if (!isNonBlank(entry)) return null
    resources.push(entry)
  }
  return { id: value.id, kind: 'resources', resources }
}
function snapshotCheckpoint(value: unknown): OperatorTrustedContext['checkpoint'] {
  if (!isPlainRecord(value)) return null
  const { id, identity, digest, verified } = value
  if (!isNonBlank(id) || !isNonBlank(identity) || !isNonBlank(digest)) return null
  return typeof verified === 'boolean' ? { id, verified, identity, digest } : null
}
function snapshotVerifier(value: unknown): OperatorTrustedContext['verifyRestoration'] {
  return typeof value === 'function' ? (value as NonNullable<OperatorTrustedContext['verifyRestoration']>) : null
}
function snapshotDecisionContext(value: unknown): unknown | null {
  if (!isPlainRecord(value)) return null
  const snapshot = snapshotJson(value)
  if (!snapshot.ok || !isJsonRecord(snapshot.value)) return null
  const keys = Object.keys(snapshot.value)
  if (keys.length !== 2 || !Object.hasOwn(snapshot.value, 'request') || !Object.hasOwn(snapshot.value, 'observation')) {
    return null
  }
  return snapshot.value
}
function stripProtectedArgs(value: unknown): unknown {
  if (!isPlainRecord(value)) return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value)) {
    if (PROTECTED_ARG_KEYS.has(key)) continue
    const child = value[key]
    out[key] = key === 'modeling' ? stripProtectedArgs(child) : child
  }
  return out
}
function snapshotContext(context: unknown): InvokerTrustedContext {
  const empty: InvokerTrustedContext = {
    caller: null,
    session: null,
    scope: null,
    checkpoint: null,
    verifyRestoration: null,
    decision: null,
  }
  try {
    if (!isPlainRecord(context)) return empty
    return {
      caller: snapshotCaller(context.caller),
      session: snapshotSession(context.session),
      scope: snapshotScope(context.scope),
      checkpoint: snapshotCheckpoint(context.checkpoint),
      verifyRestoration: snapshotVerifier(context.verifyRestoration),
      decision: snapshotDecisionContext(context.decision),
    }
  } catch {
    return empty
  }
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
  return '{' + keys.map((key) => JSON.stringify(key) + ':' + canonicalKey(value[key])).join(',') + '}'
}
function uniqueItemKey(value: JsonValue): string {
  if (isJsonRecord(value)) {
    if (typeof value.id === 'string' && typeof value.kind === 'string' && typeof value.revision === 'number' && typeof value.generation === 'number') {
      return 'resource:' + value.id
    }
    if (typeof value.task_id === 'string' && typeof value.acceptance_version === 'number') return 'task:' + value.task_id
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
  if (isSchemaNode(schema.items)) return value.every((entry) => matchesSchema(schema.items as SchemaNode, entry))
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
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  if (integer && !Number.isSafeInteger(value)) return false
  if (typeof schema.minimum === 'number' && value < schema.minimum) return false
  if (typeof schema.maximum === 'number' && value > schema.maximum) return false
  if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) return false
  if (typeof schema.exclusiveMaximum === 'number' && value >= schema.exclusiveMaximum) return false
  return true
}
function matchesSchema(schema: SchemaNode, value: JsonValue): boolean {
  if (Object.hasOwn(schema, 'const') && !isDeepStrictEqual(schema.const, value)) return false
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => isDeepStrictEqual(entry, value))) return false
  if (Array.isArray(schema.anyOf) && !schema.anyOf.some((branch) => isSchemaNode(branch) && matchesSchema(branch, value))) {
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
  const candidate = (dshTools as unknown as { validateJsonSchemaValue?: unknown }).validateJsonSchemaValue
  return typeof candidate === 'function' ? (candidate as JsonValidator) : null
}
function validateArguments(op: string, value: JsonRecord): boolean {
  const sdk = sdkSchema(op)
  const full = fullSchema(op)
  if (!sdk || !full) return false
  const validate = sdkValidator()
  if (!validate) return false
  if (validate(sdk as unknown as JsonSchemaNode, value).length > 0) return false
  return matchesSchema(full as SchemaNode, value)
}
function parseReadTargets(args: JsonRecord): OperatorResourceRef[] {
  if (Array.isArray(args.targets)) {
    const out: OperatorResourceRef[] = []
    for (const entry of args.targets) {
      const ref = readResourceRef(entry)
      if (ref) out.push(ref)
    }
    return out
  }
  const target = readResourceRef(args.target)
  return target ? [target] : []
}
function analyzeRequest(args: JsonRecord): OperatorRequestFacts {
  const target = readResourceRef(args.target)
  const taskId = typeof args.task_id === 'string' ? args.task_id : null
  const version = typeof args.acceptance_version === 'number' ? args.acceptance_version : null
  const write: OperatorWriteRequest = {
    primary: target,
    modifier: readResourceRef(args.modifier),
    cutter: readResourceRef(args.cutter),
    consuming: args.consume_cutter === true,
    persistence: args.persistence,
    taskId,
    acceptanceVersion: version,
    revises: taskId !== null && isPlainRecord(args.requirements),
  }
  const read: OperatorReadRequest = {
    targets: parseReadTargets(args),
    view: args.view === 'base' || args.view === 'evaluated' ? args.view : null,
    taskId,
  }
  return { write, read }
}
function writeScopeResourceIds(request: OperatorWriteRequest): string[] {
  const ids: string[] = []
  if (request.primary) ids.push(request.primary.id)
  if (request.modifier) ids.push(request.modifier.id)
  if (request.consuming && request.cutter) ids.push(request.cutter.id)
  return ids
}
function checkWriteScope(
  descriptor: RegisteredOperator['descriptor'],
  request: OperatorWriteRequest,
  context: OperatorTrustedContext,
): string | null {
  const scope = context.scope
  if (!scope) return 'scope_forbidden'
  const ids = writeScopeResourceIds(request)
  if (scope.kind === 'resources' && !ids.every((id) => scope.resources.includes(id))) return 'scope_forbidden'
  if (!request.consuming) return null
  const rule = policyFor(descriptor.op)?.requiresWhenConsuming
  if (!isPlainRecord(rule)) return null
  if (typeof rule.persistence === 'string' && request.persistence !== rule.persistence) return 'invalid_params'
  if (rule.requiresCheckpoint === true && !validCheckpoint(context.checkpoint)) return 'unsupported'
  return null
}
function roleAllowed(descriptor: RegisteredOperator['descriptor'], role: string): boolean {
  return (descriptor.roles as readonly string[]).includes(role)
}
function checkAccess(
  descriptor: RegisteredOperator['descriptor'],
  request: OperatorRequestFacts,
  context: OperatorTrustedContext,
): string | null {
  if (descriptor.tier !== 'blender-session') return null
  const session = context.session
  if (!session) return 'session_required'
  if (!session.active) return 'session_not_ready'
  if (!session.authorized) return 'scope_forbidden'
  return descriptor.effect === 'write' ? checkWriteScope(descriptor, request.write, context) : null
}
function buildInvocationSidecar(options: OperatorInvokerOptions, decision: unknown | null): ProtectedDecisionSidecar | null {
  const service = options.decisions
  if (!service) return null
  let keys: unknown
  try {
    keys = service.publicKeys()
  } catch {
    keys = {}
  }
  if (decision === null) return buildProtectedDecisionSidecar(null, keys)
  const now = options.now ? options.now() : Math.floor(Date.now() / 1000)
  let issued: DecisionGrantIssued | DecisionGrantFailure
  try {
    const raw = decision as { request: unknown; observation: unknown }
    issued = service.issueGrant({ request: raw.request, observation: raw.observation, now })
  } catch {
    issued = { ok: false, code: 'modeling_decision_unavailable', reason: 'decision_service_failed' }
  }
  return buildProtectedDecisionSidecar(issued.ok ? issued : null, keys)
}
function handlerContext(
  context: InvokerTrustedContext,
  caller: OperatorCaller,
  sidecar: ProtectedDecisionSidecar | null,
): OperatorContext {
  const base: Record<PropertyKey, unknown> = {
    caller: { id: caller.id, role: caller.role },
    session: context.session,
    scope: context.scope,
    checkpoint: context.checkpoint,
  }
  if (sidecar) {
    Object.defineProperty(base, PROTECTED_DECISION_SIDECAR, {
      value: sidecar,
      enumerable: false,
      writable: false,
      configurable: false,
    })
  }
  return deepFreeze(base) as unknown as OperatorContext
}
async function callHandler(entry: RegisteredOperator, args: JsonRecord, context: OperatorContext): Promise<HandlerOutcome> {
  try {
    return { ok: true, value: await entry.handler(args, context) }
  } catch {
    return { ok: false }
  }
}
async function authorizeCoordination(
  coordination: OperatorCoordinationOptions,
  input: ResourceCoordinationInput,
  plan: unknown,
): Promise<string | null> {
  const authorize = coordination.authorize
  if (!authorize) return null
  let result: ResourceAuthorizationResult
  try {
    result = await authorize({ ...input, plan })
  } catch {
    return 'scope_forbidden'
  }
  if (result === true) return null
  if (result === false) return 'scope_forbidden'
  if (isPlainRecord(result) && result.ok === true) return null
  if (isPlainRecord(result) && typeof result.code === 'string' && result.code.trim()) return result.code
  return 'scope_forbidden'
}
type CoordinatedWrite =
  | { ok: true; lease: ResourceLease | null; context: InvokerTrustedContext; caller: OperatorCaller }
  | { ok: false; code: string }
async function coordinateWrite(
  options: OperatorInvokerOptions,
  entry: RegisteredOperator,
  opName: string,
  argsSnap: Readonly<Record<string, unknown>>,
  request: OperatorRequestFacts,
  contextSnap: InvokerTrustedContext,
  caller: OperatorCaller,
  originalContext: OperatorContext,
): Promise<CoordinatedWrite> {
  const coordination = options.coordination
  if (!coordination) return { ok: true, lease: null, context: contextSnap, caller }
  const coordinator = coordination.coordinator
  if (!coordinator) return { ok: false, code: 'session_required' }
  const input: ResourceCoordinationInput = {
    op: opName,
    request: request.write,
    args: argsSnap,
    context: contextSnap as unknown as OperatorContext,
    caller,
  }
  let plan: unknown
  try {
    plan = coordination.plan ? await coordination.plan(input) : null
  } catch {
    return { ok: false, code: 'invalid_params' }
  }
  const checkOptions = { op: opName, request: request.write, scope: contextSnap.scope }
  const preCheck = coordinator.validate ? coordinator.validate(plan, checkOptions) : { ok: true as const }
  if (!preCheck.ok) return { ok: false, code: preCheck.code }
  const preAuth = await authorizeCoordination(coordination, input, plan)
  if (preAuth) return { ok: false, code: preAuth }
  const lease = await coordinator.acquire(plan, caller.id, { ...checkOptions, waitMs: coordination.waitMs ?? 0 })
  if (!lease.ok) return { ok: false, code: lease.code }
  const freshContext = deepFreeze(snapshotContext(originalContext))
  const freshCaller = freshContext.caller
  if (!freshCaller) {
    lease.release()
    return { ok: false, code: 'caller_identity_required' }
  }
  const freshOptions = { op: opName, request: request.write, scope: freshContext.scope }
  const freshCheck = coordinator.validate ? coordinator.validate(plan, freshOptions) : { ok: true as const }
  if (!freshCheck.ok) {
    lease.release()
    return { ok: false, code: freshCheck.code }
  }
  const accessError = checkAccess(entry.descriptor, request, freshContext)
  if (accessError) {
    lease.release()
    return { ok: false, code: accessError }
  }
  const freshInput: ResourceCoordinationInput = {
    ...input,
    context: freshContext as unknown as OperatorContext,
    caller: freshCaller,
  }
  const postAuth = await authorizeCoordination(coordination, freshInput, plan)
  if (postAuth) {
    lease.release()
    return { ok: false, code: postAuth }
  }
  return { ok: true, lease, context: freshContext, caller: freshCaller }
}
async function dispatch(
  registry: OperatorRegistry,
  options: OperatorInvokerOptions,
  op: string,
  args: unknown,
  context: OperatorContext,
): Promise<OperatorReceipt> {
  const opName = typeof op === 'string' ? op : ''
  const entry = typeof op === 'string' ? resolveRegistered(registry, opName) : undefined
  if (!entry) return rejectedReceipt(opName, 'unsupported')
  const contextSnap = deepFreeze(snapshotContext(context))
  const caller = contextSnap.caller
  if (!caller) return rejectedReceipt(opName, 'caller_identity_required')
  if (!roleAllowed(entry.descriptor, caller.role)) return rejectedReceipt(opName, 'scope_forbidden')
  const argsResult = snapshotJson(stripProtectedArgs(args))
  if (!argsResult.ok || !isJsonRecord(argsResult.value)) return rejectedReceipt(opName, 'invalid_params')
  const argsSnap = deepFreeze(argsResult.value)
  if (!validateArguments(opName, argsSnap)) return rejectedReceipt(opName, 'invalid_params')
  const request = analyzeRequest(argsSnap)
  const accessError = checkAccess(entry.descriptor, request, contextSnap)
  if (accessError) return rejectedReceipt(opName, accessError)
  const sidecar = buildInvocationSidecar(options, contextSnap.decision)
  let lease: ResourceLease | null = null
  let activeContext = contextSnap
  let activeCaller = caller
  if (entry.descriptor.tier === 'blender-session' && entry.descriptor.effect === 'write') {
    const coordinated = await coordinateWrite(options, entry, opName, argsSnap, request, contextSnap, caller, context)
    if (!coordinated.ok) return rejectedReceipt(opName, coordinated.code)
    lease = coordinated.lease
    activeContext = coordinated.context
    activeCaller = coordinated.caller
  }
  try {
    const outcome = await callHandler(entry, argsSnap, handlerContext(activeContext, activeCaller, sidecar))
    if (!outcome.ok) return handlerFailureReceipt(opName, entry.descriptor.tier, entry.descriptor.effect)
    const domainResult = snapshotJson(outcome.value)
    const domain = domainResult.ok && isJsonRecord(domainResult.value)
      ? (domainResult.value as unknown as OperatorDomainResult)
      : null
    return classifyOutcome({
      op: opName,
      tier: entry.descriptor.tier,
      effect: entry.descriptor.effect,
      request,
      context: activeContext,
      domain,
    })
  } finally {
    if (lease) lease.release()
  }
}
export function createOperatorInvoker(
  registry: OperatorRegistry,
  options: OperatorInvokerOptions = {},
): OperatorInvoker {
  return {
    invoke(op, args, context) {
      return dispatch(registry, options, op, args, context)
    },
  }
}
