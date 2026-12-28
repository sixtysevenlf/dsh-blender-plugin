/** 3.7 账本调用桥：受信身份解析、统一分派与按 profile/根会话隔离的账本访问。 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { EXEC_CTX, type CallerInfo } from '../../contracts/exec-context.js'
import type { HostContext } from '../../host/context.js'
import { activeDelegation, type Delegation } from '../../host/native-delegation.js'
import type { ModelingOpBinding } from '../../tools/op/index.js'
import { createOperatorAdapter } from '../operators/adapters.js'
import { registerTaskActions } from '../operators/descriptors.js'
import { createOperatorInvoker, snapshotModelingInput } from '../operators/invoker.js'
import { rejectedReceipt } from '../operators/receipt.js'
import { createOperatorRegistry } from '../operators/registry.js'
import type { OperatorSelectors } from '../rollout.js'
import type {
  OperatorCaller,
  OperatorDomainResult,
  OperatorInvoker,
  OperatorReceipt,
} from '../operators/types.js'
import type { TaskActionSession, WithTaskSession } from './actions.js'
import type { EvaluationEvidenceScope } from './evaluation-evidence.js'
import type { EvaluationProviderResolver } from './evaluation-provider-resolver.js'
import { isValidLedgerHome, resolveLedgerFile } from './ledger-path.js'
import { LedgerServiceError, type LedgerCaller } from './service.js'
import type { RecoveryProvider } from './rollup.js'
import type { LedgerStore } from './store.js'
import type { TaskEvent } from './types.js'

interface HostAgent {
  id: string
  options?: unknown
  session: { id: string; header: Record<string, unknown> }
}
interface HostServices {
  agents: { get(id: string): HostAgent | undefined }
  subagents: { rootOf(agent: HostAgent): HostAgent }
}
interface ServiceScope {
  agents?: { get?: (id: string) => HostAgent | undefined }
  subagents?: { rootOf?: (agent: HostAgent) => HostAgent }
  effect?: (install: () => () => void, label?: string) => unknown
}
type StoreModule = { openLedgerStore(file: string): LedgerStore }
interface Identity {
  agent: HostAgent
  root: HostAgent
  role: 'main' | 'sub'
  caller: OperatorCaller
  ledgerCaller: LedgerCaller
  link: Delegation | null
  profile: 'web' | 'desktop'
  rootId: string
}
type IdentityResult = { ok: true; identity: Identity } | { ok: false; code: string }
interface CallState extends Identity {
  exec: unknown
  storeModule: StoreModule
  storeFile: string
  provider: RecoveryProvider
  serviceAudited: boolean
  canAssign(id: string): boolean
  op: string
  input: Readonly<Record<string, unknown>>
}
type TaskProviderInput = RecoveryProvider | EvaluationProviderResolver
interface BridgeRuntime {
  ctx: HostContext
  profile: 'web' | 'desktop'
  selectors: OperatorSelectors
  provider: RecoveryProvider
  resolver: EvaluationProviderResolver | undefined
  invoker: OperatorInvoker
  callScope: AsyncLocalStorage<CallState>
  services(): HostServices | undefined
  isDisposed(): boolean
  storeFile(rootId: string): string
  loadStore(): Promise<StoreModule>
}
const PLACEHOLDER_IDS = new Set(['unknown-agent', 'unknown-session'])
const ATTEMPT_NAMES: Record<string, string> = {
  modeling_task_read: 'read',
  modeling_task_create: 'createTask',
  modeling_task_assign: 'assign',
  modeling_task_progress: 'reportProgress',
  modeling_task_evidence: 'submitEvidence',
  modeling_task_complete: 'recordCompletion',
  modeling_task_reopen: 'reopen',
  modeling_task_revise: 'reviseAcceptance',
}
const UNAVAILABLE_PROVIDER: RecoveryProvider = Object.freeze({
  resolveEvidence: () => undefined,
  currentResource: () => undefined,
  currentRuleVersion: () => undefined,
})

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
const nonBlank = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
function profileOf(ctx: HostContext): 'web' | 'desktop' | null {
  const name = ctx.profileContext?.name
  return name === 'web' || name === 'desktop' ? name : null
}
function depthIs(agent: HostAgent, expected: number): boolean {
  const header = agent.session.header
  const options = agent.options
  const saved = header.delegationDepth === undefined ? 0 : header.delegationDepth
  const runtime =
    isRecord(options) && options.subagentDepth !== undefined ? options.subagentDepth : 0
  if (typeof saved !== 'number' || typeof runtime !== 'number') return false
  const ints = [saved, runtime].every(
    (value) => Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0),
  )
  return ints && saved === expected && runtime <= expected
}
function isRootAgent(services: HostServices, root: HostAgent): boolean {
  if (!isRecord(root)) return false
  const id = root.id
  if (!nonBlank(id) || PLACEHOLDER_IDS.has(id)) return false
  const session = root.session
  if (!isRecord(session) || !isRecord(session.header)) return false
  const header = session.header
  if (session.id !== id || header.id !== id) return false
  if (header.origin === 'subagent' || header.parentSession !== undefined) return false
  if (!depthIs(root, 0)) return false
  try {
    if (services.agents.get(id) !== root) return false
    if (services.subagents.rootOf(root) !== root) return false
  } catch {
    return false
  }
  return activeDelegation(root) === undefined
}
function readExecAgent(exec: unknown): { agent: HostAgent; signal: AbortSignal | null } | null {
  if (!isRecord(exec)) return null
  const raw = exec.agent
  if (!isRecord(raw)) return null
  const id = raw.id
  const session = raw.session
  if (!nonBlank(id) || PLACEHOLDER_IDS.has(id)) return null
  if (!isRecord(session) || !isRecord(session.header)) return null
  const sessionId = session.id
  const headerId = session.header.id
  if (typeof sessionId !== 'string' || sessionId !== id) return null
  if (typeof headerId !== 'string' || headerId !== id) return null
  if (PLACEHOLDER_IDS.has(sessionId) || PLACEHOLDER_IDS.has(headerId)) return null
  const signal = exec.signal instanceof AbortSignal ? exec.signal : null
  return { agent: raw as unknown as HostAgent, signal }
}
function buildIdentity(
  runtime: BridgeRuntime,
  agent: HostAgent,
  root: HostAgent,
  role: 'main' | 'sub',
  link: Delegation | null,
): Identity {
  const caller: OperatorCaller = { id: agent.id, role }
  const ledgerCaller: LedgerCaller =
    role === 'main' ? { id: agent.id, role } : { id: agent.id, role, parentId: root.id }
  const profile = runtime.profile
  const rootId = root.id
  return { agent, root, role, caller, ledgerCaller, link, profile, rootId }
}
function resolveMain(
  runtime: BridgeRuntime,
  services: HostServices,
  agent: HostAgent,
  caller: CallerInfo,
): IdentityResult {
  if (!isRootAgent(services, agent) || caller.role !== 'main' || caller.parentAgentId) {
    return { ok: false, code: 'caller_identity_required' }
  }
  return { ok: true, identity: buildIdentity(runtime, agent, agent, 'main', null) }
}
function resolveSub(
  runtime: BridgeRuntime,
  services: HostServices,
  agent: HostAgent,
  root: HostAgent,
  caller: CallerInfo,
): IdentityResult {
  const fail: IdentityResult = { ok: false, code: 'scope_forbidden' }
  if (!isRootAgent(services, root) || agent === root) return fail
  const header = agent.session.header
  if (header.origin !== 'subagent' || header.parentSession !== root.id) return fail
  if (!depthIs(agent, 1)) return fail
  if (caller.role !== 'subagent' || caller.parentAgentId !== root.id) return fail
  const link = activeDelegation(agent)
  if (
    !link ||
    !link.live() ||
    link.parentId !== root.id ||
    link.childId !== agent.id ||
    activeDelegation(root, agent.id) !== link
  ) {
    return fail
  }
  return { ok: true, identity: buildIdentity(runtime, agent, root, 'sub', link) }
}
function resolveIdentityEnabled(runtime: BridgeRuntime, exec: unknown): IdentityResult {
  const read = readExecAgent(exec)
  if (!read) return { ok: false, code: 'caller_identity_required' }
  const services = runtime.services()
  if (!services || runtime.isDisposed()) return { ok: false, code: 'caller_identity_required' }
  if (profileOf(runtime.ctx) !== runtime.profile) return { ok: false, code: 'scope_forbidden' }
  const execStore = EXEC_CTX.getStore()
  const caller = execStore?.caller
  if (
    !caller ||
    PLACEHOLDER_IDS.has(caller.agentId) ||
    PLACEHOLDER_IDS.has(caller.dshSessionId) ||
    caller.agentId !== read.agent.id ||
    caller.dshSessionId !== read.agent.session.id
  ) {
    return { ok: false, code: 'caller_identity_required' }
  }
  const contextSignal = execStore?.signal instanceof AbortSignal ? execStore.signal : null
  if (read.signal?.aborted || contextSignal?.aborted) {
    return { ok: false, code: 'invalid_params' }
  }
  let registryAgent: HostAgent | undefined
  let root: HostAgent
  try {
    registryAgent = services.agents.get(read.agent.id)
    root = services.subagents.rootOf(read.agent)
  } catch {
    return { ok: false, code: 'caller_identity_required' }
  }
  if (registryAgent !== read.agent) return { ok: false, code: 'caller_identity_required' }
  if (root === read.agent) return resolveMain(runtime, services, read.agent, caller)
  return resolveSub(runtime, services, read.agent, root, caller)
}
function resolveIdentity(runtime: BridgeRuntime, exec: unknown): IdentityResult {
  return runtime.selectors.taskInvocation(
    (): IdentityResult => ({ ok: false, code: 'unsupported' }),
    () => resolveIdentityEnabled(runtime, exec),
  )
}
function sameIdentity(left: Identity, right: Identity): boolean {
  return (
    left.agent === right.agent &&
    left.root === right.root &&
    left.role === right.role &&
    left.caller.id === right.caller.id &&
    left.caller.role === right.caller.role &&
    left.ledgerCaller.id === right.ledgerCaller.id &&
    left.ledgerCaller.role === right.ledgerCaller.role &&
    left.ledgerCaller.parentId === right.ledgerCaller.parentId &&
    left.profile === right.profile &&
    left.rootId === right.rootId &&
    left.link === right.link
  )
}
function recheckState(runtime: BridgeRuntime, state: CallState): IdentityResult {
  const current = resolveIdentity(runtime, state.exec)
  if (!current.ok) return current
  if (!sameIdentity(current.identity, state)) return { ok: false, code: 'scope_forbidden' }
  return current
}
function isChildOf(services: HostServices, child: HostAgent, root: HostAgent): boolean {
  if (child === root || PLACEHOLDER_IDS.has(child.id)) return false
  const header = child.session.header
  if (header.origin !== 'subagent' || header.parentSession !== root.id) return false
  if (!depthIs(child, 1)) return false
  try {
    return services.subagents.rootOf(child) === root
  } catch {
    return false
  }
}
function canAssignEnabled(runtime: BridgeRuntime, state: CallState, id: string): boolean {
  if (!nonBlank(id) || PLACEHOLDER_IDS.has(id)) return false
  if (id === state.root.id) return true
  const services = runtime.services()
  if (!services || runtime.isDisposed() || profileOf(runtime.ctx) !== runtime.profile) return false
  try {
    const agent = services.agents.get(id)
    if (!agent || agent.id !== id) return false
    if (!isChildOf(services, agent, state.root)) return false
    const link = activeDelegation(agent)
    return (
      !!link &&
      link.live() &&
      link.parentId === state.root.id &&
      link.childId === id &&
      activeDelegation(state.root, id) === link
    )
  } catch {
    return false
  }
}
const DENY_ASSIGN = (): boolean => false
function canAssign(runtime: BridgeRuntime, state: CallState, id: string): boolean {
  return runtime.selectors.taskInvocation(
    () => DENY_ASSIGN(),
    () => canAssignEnabled(runtime, state, id),
  )
}
function domainFailure(code: string): OperatorDomainResult {
  return {
    ok: false,
    committed: false,
    failure: { code, scene_changed: false, recovery: 'rejected_before_write' },
  }
}
function guardServiceCode(code: string): string {
  if (code === 'scope_forbidden') return 'forbidden'
  if (code === 'caller_identity_required') return 'unknown-actor'
  return 'invalid-input'
}
function guardedStore(runtime: BridgeRuntime, state: CallState, store: LedgerStore): LedgerStore {
  return {
    file: store.file,
    schemaVersion: store.schemaVersion,
    read: () => store.read(),
    append: (event) => store.append(event),
    appendMany: (events) => store.appendMany(events),
    transaction: (run) => {
      const check = recheckState(runtime, state)
      if (!check.ok) {
        throw new LedgerServiceError(guardServiceCode(check.code), 'task invocation scope changed')
      }
      return store.transaction(run)
    },
    close: () => store.close(),
  }
}
function countAttempts(events: readonly TaskEvent[]): number {
  return events.reduce((count, event) => count + (event.type === 'attempt/rejected' ? 1 : 0), 0)
}
function closeQuietly(store: LedgerStore | undefined): void {
  try {
    store?.close()
  } catch {}
}
function runWithStore(
  runtime: BridgeRuntime,
  state: CallState,
  run: (session: TaskActionSession) => OperatorDomainResult,
): OperatorDomainResult {
  let store: LedgerStore | undefined
  try {
    mkdirSync(path.dirname(state.storeFile), { recursive: true })
    store = state.storeModule.openLedgerStore(state.storeFile)
    const before = countAttempts(store.read())
    const session: TaskActionSession = {
      store: guardedStore(runtime, state, store),
      caller: state.ledgerCaller,
      provider: state.provider,
      canAssign: (id) => state.canAssign(id),
    }
    const result = run(session)
    state.serviceAudited = countAttempts(store.read()) > before
    return result
  } catch (error) {
    const forbidden = error instanceof LedgerServiceError && error.code === 'forbidden'
    return domainFailure(forbidden ? 'scope_forbidden' : 'invalid_params')
  } finally {
    closeQuietly(store)
  }
}
function freshCreateCode(input: Readonly<Record<string, unknown>>): string | null {
  const req = input.requirements
  const keys = ['goal', 'constraints', 'delivery', 'acceptance', 'parameters']
  if (!isRecord(req) || !keys.every((key) => nonBlank(req[key]))) return 'invalid_params'
  if (!Array.isArray(req.budgets)) return 'invalid_params'
  for (const budget of req.budgets) {
    const ok =
      isRecord(budget) &&
      ['metric', 'unit', 'scope', 'source'].every((key) => nonBlank(budget[key]))
    if (!ok) return 'invalid_params'
  }
  return input.parent_id === undefined ? null : 'modeling_task_missing'
}
function handleWithSession(
  runtime: BridgeRuntime,
  caller: OperatorCaller,
  run: (session: TaskActionSession) => OperatorDomainResult,
): OperatorDomainResult {
  const state = runtime.callScope.getStore()
  if (!state) return domainFailure('caller_identity_required')
  const check = recheckState(runtime, state)
  if (!check.ok) return domainFailure(check.code)
  if (caller.id !== state.caller.id || caller.role !== state.caller.role) {
    return domainFailure('scope_forbidden')
  }
  if (!existsSync(state.storeFile)) {
    const code =
      state.op === 'modeling_task_create'
        ? caller.role === 'main'
          ? freshCreateCode(state.input)
          : 'scope_forbidden'
        : 'modeling_task_missing'
    if (code !== null) return domainFailure(code)
  }
  return runWithStore(runtime, state, run)
}
function taskExists(events: readonly TaskEvent[], taskId: string): boolean {
  return events.some((event) => event.type === 'task/created' && event.taskId === taskId)
}
function createAuditTarget(
  events: readonly TaskEvent[],
  input: Record<string, unknown>,
): string | null {
  const parentId = input.parent_id
  if (typeof parentId === 'string' && taskExists(events, parentId)) return parentId
  const root = events.find((event) => event.type === 'task/created' && event.parentId === null)
  return root ? root.taskId : null
}
function auditRejected(
  runtime: BridgeRuntime,
  state: CallState,
  op: string,
  input: Readonly<Record<string, unknown>>,
): void {
  const taskId = typeof input.task_id === 'string' ? input.task_id : null
  if (taskId === null && op !== 'modeling_task_create') return
  const check = recheckState(runtime, state)
  if (!check.ok) return
  if (!existsSync(state.storeFile)) return
  let store: LedgerStore | undefined
  try {
    mkdirSync(path.dirname(state.storeFile), { recursive: true })
    store = state.storeModule.openLedgerStore(state.storeFile)
    const active = store
    active.transaction(() => {
      const events = active.read()
      const target = taskId ?? createAuditTarget(events, input)
      if (!target || !taskExists(events, target)) return
      active.append({
        seq: events.length,
        id: randomUUID(),
        at: Date.now(),
        actor: { id: state.caller.id, role: state.caller.role },
        type: 'attempt/rejected',
        taskId: target,
        attempted: ATTEMPT_NAMES[op] ?? op,
        reason: 'scope forbidden for ' + op,
      })
    })
  } catch {
    /* audit is best-effort after a rejected call and never leaks errors */
  } finally {
    closeQuietly(store)
  }
}
function needsAudit(receipt: OperatorReceipt): boolean {
  return receipt.ok === false && receipt.failure?.code === 'scope_forbidden'
}
async function invokeEnabled(
  runtime: BridgeRuntime,
  op: string,
  rawInput: unknown,
  exec: unknown,
): Promise<OperatorReceipt> {
  const input = snapshotModelingInput(rawInput)
  if (!input) return rejectedReceipt(op, 'invalid_params')
  const initial = resolveIdentity(runtime, exec)
  if (!initial.ok) return rejectedReceipt(op, initial.code)
  let storeModule: StoreModule
  try {
    storeModule = await runtime.loadStore()
  } catch {
    return rejectedReceipt(op, 'invalid_params')
  }
  const current = resolveIdentity(runtime, exec)
  if (!current.ok) return rejectedReceipt(op, current.code)
  if (!sameIdentity(initial.identity, current.identity)) {
    return rejectedReceipt(op, 'scope_forbidden')
  }
  const state: CallState = {
    ...current.identity,
    exec,
    storeModule,
    storeFile: runtime.storeFile(current.identity.rootId),
    provider: providerForInvocation(runtime, current.identity),
    serviceAudited: false,
    canAssign: (id) => canAssign(runtime, state, id),
    op,
    input,
  }
  const receipt = await runtime.callScope.run(state, () =>
    runtime.invoker.invoke(op, input, { caller: state.caller }),
  )
  if (needsAudit(receipt) && !state.serviceAudited) auditRejected(runtime, state, op, input)
  return receipt
}
function invokeTask(
  runtime: BridgeRuntime,
  op: string,
  input: unknown,
  exec: unknown,
): Promise<OperatorReceipt> {
  return runtime.selectors.taskInvocation(
    () => Promise.resolve(rejectedReceipt(op, 'unsupported')),
    () => invokeEnabled(runtime, op, input, exec),
  )
}
function isRecoveryProvider(candidate: unknown): candidate is RecoveryProvider {
  if (!isRecord(candidate)) return false
  return (
    typeof candidate.resolveEvidence === 'function' &&
    typeof candidate.currentResource === 'function' &&
    typeof candidate.currentRuleVersion === 'function'
  )
}
function isEvaluationResolver(candidate: unknown): candidate is EvaluationProviderResolver {
  if (!isRecord(candidate)) return false
  return (
    typeof candidate.providerFor === 'function' &&
    typeof candidate.recordExecution === 'function' &&
    typeof candidate.clear === 'function'
  )
}
function selectProvider(provider: TaskProviderInput | undefined): {
  recovery: RecoveryProvider
  resolver: EvaluationProviderResolver | undefined
} {
  if (!isRecord(provider)) {
    return { recovery: UNAVAILABLE_PROVIDER, resolver: undefined }
  }
  const resolverLike =
    typeof provider.providerFor === 'function' ||
    typeof provider.recordExecution === 'function' ||
    typeof provider.clear === 'function'
  if (resolverLike) {
    return isEvaluationResolver(provider)
      ? { recovery: UNAVAILABLE_PROVIDER, resolver: provider }
      : { recovery: UNAVAILABLE_PROVIDER, resolver: undefined }
  }
  return {
    recovery: isRecoveryProvider(provider) ? provider : UNAVAILABLE_PROVIDER,
    resolver: undefined,
  }
}
function providerForInvocation(runtime: BridgeRuntime, identity: Identity): RecoveryProvider {
  if (!runtime.resolver) return runtime.provider
  const scope: EvaluationEvidenceScope = {
    profile: identity.profile,
    sessionId: identity.rootId,
    rootId: identity.rootId,
  }
  let resolved: unknown
  try {
    resolved = runtime.resolver.providerFor(scope)
  } catch {
    return UNAVAILABLE_PROVIDER
  }
  return isRecoveryProvider(resolved) ? resolved : UNAVAILABLE_PROVIDER
}
function buildBridge(
  ctx: HostContext,
  home: string,
  selectors: OperatorSelectors,
  provider?: TaskProviderInput,
): ModelingOpBinding | undefined {
  const profile = profileOf(ctx)
  if (!profile || !isValidLedgerHome(home)) return undefined
  let services: HostServices | undefined
  let disposed = false
  if (typeof ctx.inject === 'function') {
    ctx.inject(['agents', 'subagents'], (scope: unknown) => {
      const candidate: ServiceScope = isRecord(scope) ? (scope as unknown as ServiceScope) : {}
      const agents = candidate.agents
      const subagents = candidate.subagents
      if (
        agents &&
        typeof agents.get === 'function' &&
        subagents &&
        typeof subagents.rootOf === 'function'
      ) {
        const getAgent = agents.get.bind(agents)
        const rootOf = subagents.rootOf.bind(subagents)
        services = { agents: { get: getAgent }, subagents: { rootOf } }
      }
      type Effect = (install: () => () => void, label: string) => unknown
      const effect: Effect | null =
        typeof candidate.effect === 'function'
          ? (candidate.effect.bind(candidate) as Effect)
          : typeof ctx.effect === 'function'
            ? (ctx.effect.bind(ctx) as unknown as Effect)
            : null
      if (effect) {
        effect(
          () => () => {
            disposed = true
            services = undefined
          },
          'modeling task invocation',
        )
      }
    })
  }
  const callScope = new AsyncLocalStorage<CallState>()
  const registry = createOperatorRegistry()
  const holder: { runtime?: BridgeRuntime } = {}
  const withSession: WithTaskSession = (caller, run) => {
    const current = holder.runtime
    return current
      ? handleWithSession(current, caller, run)
      : domainFailure('caller_identity_required')
  }
  registerTaskActions(registry, selectors, withSession)
  const invoker = createOperatorInvoker(registry)
  let storePromise: Promise<StoreModule> | undefined
  const selected = selectProvider(provider)
  const active: BridgeRuntime = {
    ctx,
    profile,
    selectors,
    provider: selected.recovery,
    resolver: selected.resolver,
    invoker,
    callScope,
    services: () => services,
    isDisposed: () => disposed,
    storeFile: (rootId) => resolveLedgerFile(home, profile, rootId),
    loadStore: () => (storePromise ??= import('./store.js')),
  }
  holder.runtime = active
  return createOperatorAdapter(selectors, registry, (op, input, exec) =>
    invokeTask(active, op, input, exec),
  )
}
export function createTaskInvokerBridge(
  ctx: HostContext,
  home: string,
  selectors: OperatorSelectors,
  provider?: TaskProviderInput,
): ModelingOpBinding | undefined {
  return selectors.taskInvocation(
    () => undefined,
    () => buildBridge(ctx, home, selectors, provider),
  )
}
