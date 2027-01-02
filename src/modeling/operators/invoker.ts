/**
 * 建模算子 Invoker：同步单次快照 args 与受信上下文，执行生成 schema 与权限检查，
 * 分派到受控域回调；结果分类、补偿核验与回执组装由 receipt.ts 负责。
 * 资源级协调在调用边界校验已验证 WritePlan、实时可信授权与短租约，不信任模型自报权限。
 */
import {
  creationFactsFromArgs,
  deepFreeze,
  isCopyOp,
  isCreationOp,
  isExtendedCreationOp,
  isJoinOp,
  validateArguments,
  isPlainRecord,
  policyFor,
  resolveRegistered,
  type RegisteredOperator,
} from './registry.js'
import {
  joinTargetRefs,
  migrationScopeError,
  nestedEffectCutter,
  primitiveCreationFactsFromArgs,
} from './migration-input.js'
import {
  classifyOutcome,
  handlerFailureReceipt,
  readResourceRef,
  rejectedReceipt,
  validCheckpoint,
  type OperatorTrustedContext,
  type OutcomeInput,
} from './receipt.js'
import {
  PROTECTED_DECISION_SIDECAR,
  isJsonRecord,
  snapshotContext,
  snapshotInvocation,
  snapshotJson,
  stripProtectedArgs,
  type InvokerTrustedContext,
  type JsonRecord,
} from './invoker-snapshot.js'
export { readProtectedDecisionSidecar, snapshotModelingInput } from './invoker-snapshot.js'
import {
  buildProtectedDecisionSidecar,
  type ProtectedDecisionSidecar,
} from '../tasks/decision-grants.js'
import type { DecisionGrantIssuer } from '../tasks/human-decisions.js'
import { sectionError } from './section-validation.js'
import type { DecisionTransport, ProtectedEvaluation } from '../tasks/decision-transport.js'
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
type HandlerOutcome = { ok: true; value: unknown } | { ok: false }
export interface ResourceWritePlan {
  version: 1
  validated: boolean
  verb: string
  reads: string[]
  writes: string[]
  consumes: string[]
  deletes: string[]
  affected: string[]
  scope: { kind: 'exclusive' } | { kind: 'resources'; resources: string[] }
  exclusive_scope: boolean
}
export interface ResourceCoordinationInput {
  op: string
  request: OperatorWriteRequest
  args: Readonly<Record<string, unknown>>
  context: OperatorContext
  caller: OperatorCaller
}
export type ResourceAuthorizationResult = boolean | { ok: boolean; code?: string }
export type ResourceAuthorizer = (
  input: ResourceCoordinationInput & { plan: unknown },
) => ResourceAuthorizationResult | Promise<ResourceAuthorizationResult>
export interface ResourceLease {
  ok: true
  release(): void
}
export interface ResourceLeaseFailure {
  ok: false
  code: string
}
export interface ResourceCoordinator {
  validate?(
    plan: unknown,
    options?: {
      op?: string
      request?: OperatorWriteRequest
      scope?: OperatorTrustedContext['scope']
    },
  ): { ok: true; plan: ResourceWritePlan } | { ok: false; code: string }
  acquire(
    plan: unknown,
    actorId: string,
    options?: {
      waitMs?: number
      op?: string
      request?: OperatorWriteRequest
      scope?: OperatorTrustedContext['scope']
    },
  ): Promise<ResourceLease | ResourceLeaseFailure>
}
export interface OperatorCoordinationOptions {
  coordinator?: ResourceCoordinator
  plan?: (input: ResourceCoordinationInput) => unknown | Promise<unknown>
  authorize?: ResourceAuthorizer
  waitMs?: number
}
export interface OperatorInvokerOptions {
  decisions?: DecisionGrantIssuer
  evaluationDecisions?: DecisionTransport
  now?: () => number
  coordination?: OperatorCoordinationOptions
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
function analyzeRequest(op: string, args: JsonRecord): OperatorRequestFacts {
  const target = readResourceRef(args.target)
  const taskId = typeof args.task_id === 'string' ? args.task_id : null
  const version = typeof args.acceptance_version === 'number' ? args.acceptance_version : null
  const orderedTargets = isJoinOp(op) ? joinTargetRefs(args) : []
  const nestedCutter = op === 'modeling_effect_add' ? nestedEffectCutter(args) : null
  const write: OperatorWriteRequest = {
    primary: isJoinOp(op) ? (orderedTargets[0] ?? null) : target,
    modifier: readResourceRef(args.modifier),
    cutter: readResourceRef(args.cutter) ?? nestedCutter,
    consuming: args.consume_cutter === true,
    persistence: args.persistence,
    taskId,
    acceptanceVersion: version,
    revises: taskId !== null && isPlainRecord(args.requirements),
    orderedTargets,
    consumesSources: args.consume_sources === true,
    copySource: isCopyOp(op) ? target : null,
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
  const op = descriptor.op
  if (isCreationOp(op)) {
    if (scope.kind !== 'exclusive') return 'scope_forbidden'
    if (request.persistence !== 'bake') return 'invalid_params'
    if (request.primary || request.modifier || request.cutter || request.consuming)
      return 'invalid_params'
    return null
  }
  const migration = migrationScopeError(op, request, scope)
  if (migration !== undefined) return migration
  const ids = writeScopeResourceIds(request)
  if (scope.kind === 'resources' && !ids.every((id) => scope.resources.includes(id)))
    return 'scope_forbidden'
  if (!request.consuming) return null
  const rule = policyFor(op)?.requiresWhenConsuming
  if (!isPlainRecord(rule)) return null
  if (typeof rule.persistence === 'string' && request.persistence !== rule.persistence)
    return 'invalid_params'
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
  if (descriptor.tier === 'pure-compute') {
    if (descriptor.effect !== 'read') return 'unsupported'
    return null
  }
  if (descriptor.tier !== 'blender-session') return null
  const session = context.session
  if (!session) return 'session_required'
  if (!session.active) return 'session_not_ready'
  if (!session.authorized) return 'scope_forbidden'
  return descriptor.effect === 'write' ? checkWriteScope(descriptor, request.write, context) : null
}
const evaluationSidecars = new WeakMap<object, ProtectedEvaluation>()
export function readProtectedEvaluation(context: OperatorContext): ProtectedEvaluation | undefined {
  return evaluationSidecars.get(context)
}
function handlerContext(
  context: InvokerTrustedContext,
  caller: OperatorCaller,
  sidecar: ProtectedDecisionSidecar | null,
  evaluation?: ProtectedEvaluation,
): OperatorContext {
  const base: Record<PropertyKey, unknown> = {
    caller: { id: caller.id, role: caller.role },
    session: context.session,
    scope: context.scope,
    checkpoint: context.checkpoint,
  }
  if (evaluation) evaluationSidecars.set(base, evaluation)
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
async function callHandler(
  entry: RegisteredOperator,
  args: JsonRecord,
  context: OperatorContext,
): Promise<HandlerOutcome> {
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
  if (isPlainRecord(result) && typeof result.code === 'string' && result.code.trim())
    return result.code
  return 'scope_forbidden'
}
type CoordinatedWrite =
  | {
      ok: true
      lease: ResourceLease | null
      context: InvokerTrustedContext
      caller: OperatorCaller
    }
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
  const preCheck = coordinator.validate
    ? coordinator.validate(plan, checkOptions)
    : { ok: true as const }
  if (!preCheck.ok) return { ok: false, code: preCheck.code }
  const preAuth = await authorizeCoordination(coordination, input, plan)
  if (preAuth) return { ok: false, code: preAuth }
  const lease = await coordinator.acquire(plan, caller.id, {
    ...checkOptions,
    waitMs: coordination.waitMs ?? 0,
  })
  if (!lease.ok) return { ok: false, code: lease.code }
  const freshContext = deepFreeze(snapshotContext(originalContext))
  const freshCaller = freshContext.caller
  if (!freshCaller) {
    lease.release()
    return { ok: false, code: 'caller_identity_required' }
  }
  const freshOptions = { op: opName, request: request.write, scope: freshContext.scope }
  const freshCheck = coordinator.validate
    ? coordinator.validate(plan, freshOptions)
    : { ok: true as const }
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
function createHandlerExecutor(
  entry: RegisteredOperator,
  argsSnap: JsonRecord,
  activeContext: InvokerTrustedContext,
  activeCaller: OperatorCaller,
  sidecar: ProtectedDecisionSidecar | null,
  facts: Pick<OutcomeInput, 'op' | 'request' | 'creation' | 'primitiveCreation'>,
) {
  const { op: opName, request, creation, primitiveCreation } = facts
  return async (evaluation?: ProtectedEvaluation) => {
    const outcome = await callHandler(
      entry,
      argsSnap,
      handlerContext(
        activeContext,
        activeCaller,
        evaluation?.attempts[0]?.sidecar ?? sidecar,
        evaluation,
      ),
    )
    if (!outcome.ok)
      return handlerFailureReceipt(opName, entry.descriptor.tier, entry.descriptor.effect)
    const domainResult = snapshotJson(outcome.value)
    const domain =
      domainResult.ok && isJsonRecord(domainResult.value)
        ? (domainResult.value as unknown as OperatorDomainResult)
        : null
    return classifyOutcome({
      op: opName,
      tier: entry.descriptor.tier,
      effect: entry.descriptor.effect,
      request,
      context: activeContext,
      domain,
      creation,
      primitiveCreation,
    })
  }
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
  const { trusted, reportedDecision } = snapshotInvocation(context)
  const contextSnap = deepFreeze(trusted)
  const caller = contextSnap.caller
  if (!caller) return rejectedReceipt(opName, 'caller_identity_required')
  if (!roleAllowed(entry.descriptor, caller.role)) return rejectedReceipt(opName, 'scope_forbidden')
  const argsResult = snapshotJson(stripProtectedArgs(args))
  if (!argsResult.ok || !isJsonRecord(argsResult.value))
    return rejectedReceipt(opName, 'invalid_params')
  const argsSnap = deepFreeze(argsResult.value)
  if (!validateArguments(opName, argsSnap)) {
    const refusal = rejectedReceipt(opName, 'invalid_params')
    const issue = sectionError(opName, argsSnap)
    if (issue)
      refusal.domain = { ok: false, committed: false, complete: false, section_error: issue }
    return refusal
  }
  const creation = isCreationOp(opName) ? creationFactsFromArgs(argsSnap) : null
  if (isCreationOp(opName) && !creation) return rejectedReceipt(opName, 'invalid_params')
  const primitiveCreation = isExtendedCreationOp(opName)
    ? primitiveCreationFactsFromArgs(opName, argsSnap)
    : null
  if (isExtendedCreationOp(opName) && !primitiveCreation)
    return rejectedReceipt(opName, 'invalid_params')
  const request = analyzeRequest(opName, argsSnap)
  const accessError = checkAccess(entry.descriptor, request, contextSnap)
  if (accessError) return rejectedReceipt(opName, accessError)
  if (reportedDecision) options.decisions?.rejectUntrustedContext?.()
  const sidecar = options.decisions ? buildProtectedDecisionSidecar(null, {}) : null
  let lease: ResourceLease | null = null
  let activeContext = contextSnap
  let activeCaller = caller
  if (entry.descriptor.tier === 'blender-session' && entry.descriptor.effect === 'write') {
    const coordinated = await coordinateWrite(
      options,
      entry,
      opName,
      argsSnap,
      request,
      contextSnap,
      caller,
      context,
    )
    if (!coordinated.ok) return rejectedReceipt(opName, coordinated.code)
    lease = coordinated.lease
    activeContext = coordinated.context
    activeCaller = coordinated.caller
  }
  try {
    const execute = createHandlerExecutor(entry, argsSnap, activeContext, activeCaller, sidecar, {
      op: opName,
      request,
      creation,
      primitiveCreation,
    })
    if (
      opName === 'modeling_evaluate' &&
      activeCaller.role === 'main' &&
      options.evaluationDecisions
    ) {
      try {
        return await options.evaluationDecisions.evaluate(activeCaller.id, argsSnap, execute)
      } catch {
        return rejectedReceipt(opName, 'scope_forbidden')
      }
    }
    return await execute()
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
