/**
 * 3.9 只读传输状态与授权：owner peer、主会话可见性、tools/post-execute 授权集合与能力令牌。
 * 服务端模块；客户端只 import host-read-transport-contract.ts。
 */
import { randomBytes } from 'node:crypto'
import type { HostContext } from '../../host/context.js'
import { activeDelegation } from '../../host/native-delegation.js'
import type { WorkflowSelectors } from '../rollout.js'
import type { RevisionProvider } from '../tasks/freshness.js'
import { isValidLedgerHome } from '../tasks/ledger-path.js'
import {
  MODELING_READ_CAPABILITY_TTL_MS,
  MODELING_READ_MAX_WAIT_MS,
  type ModelingReadFailure,
  type ModelingReadFailureCode,
  type ModelingReadResult,
} from './host-read-transport-contract.js'

const PLACEHOLDER_IDS = new Set(['unknown-agent', 'unknown-session'])
const HOST_OPS = new Set([
  'modeling_task_read',
  'modeling_task_create',
  'modeling_task_assign',
  'modeling_task_progress',
  'modeling_task_evidence',
  'modeling_task_complete',
  'modeling_task_reopen',
  'modeling_task_revise',
])
const MAX_CAPABILITIES = 256

export interface ModelingReadTransportOptions {
  profile: string
  home: string
  selectors: Pick<WorkflowSelectors, 'taskProjection' | 'taskTransport' | 'taskPanel'>
  provider?: RevisionProvider
  now?: () => number
  capabilityTtlMs?: number
  maxWaitMs?: number
  pollIntervalMs?: number
}
export interface ModelingReadTransportRegistration {
  dispose(): void
}
export type RpcHandler = (
  endpoint: string,
  payload: unknown,
  signal?: unknown,
  peer?: unknown,
) => Promise<unknown>
export interface MainAgent {
  id: string
  session: { id: string; header: Record<string, unknown> }
  options?: unknown
}
export interface AgentServices {
  agents: { get(id: string): unknown }
  subagents: { rootOf(agent: unknown): unknown }
}
export interface InjectedServices extends AgentServices {
  connection?: { rpc?: { handle?: (channel: string, handler: RpcHandler) => unknown } }
  webServer?: unknown
  on?: (name: string, listener: (...args: unknown[]) => unknown) => unknown
  effect?: (install: () => unknown) => unknown
  get?: (name: string) => unknown
}
export interface Capability {
  token: string
  profile: string
  sessionId: string
  taskId: string | null
  agent: MainAgent | null
  peerKey: string
  expiresAt: number
  createdAt: number
  invalidated: boolean
  detach(): void
}
export interface TransportState {
  ctx: HostContext
  services: AgentServices
  options: ModelingReadTransportOptions
  now: () => number
  ttlMs: number
  maxWaitMs: number
  pollIntervalMs: number
  disposed: boolean
  capabilities: Map<string, Capability>
  authorized: Map<string, { agent: MainAgent; at: number }>
  waiters: Map<string, Set<() => void>>
  getService(name: string): unknown
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function hasControl(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}
export function validId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  if (value.length === 0 || value.length > 256 || value.trim() !== value) return false
  if (PLACEHOLDER_IDS.has(value) || hasControl(value)) return false
  if (value === '.' || value === '..' || value.includes('/') || value.includes('\\')) return false
  return true
}
export function isAbortSignal(value: unknown): value is AbortSignal {
  return typeof AbortSignal !== 'undefined' && value instanceof AbortSignal
}
export function isAbortedSignal(signal: unknown): boolean {
  return isAbortSignal(signal) && signal.aborted
}
export function isAbortedPeer(peer: unknown): boolean {
  return isRecord(peer) && isAbortSignal(peer.signal) && peer.signal.aborted
}
export function isOwnerPeer(peer: unknown): boolean {
  if (!isRecord(peer)) return false
  if (isRecord(peer.principal) && peer.principal.kind === 'owner') return true
  return (
    isRecord(peer.auth) && isRecord(peer.auth.principal) && peer.auth.principal.kind === 'owner'
  )
}
export function peerKey(peer: unknown): string {
  if (isRecord(peer) && typeof peer.id === 'string' && peer.id.trim() !== '') {
    return 'id:' + peer.id
  }
  return 'owner'
}
export function success<T>(value: T): ModelingReadResult<T> {
  return { ok: true, value }
}
export function failure(code: ModelingReadFailureCode, message: string): ModelingReadFailure {
  return { ok: false, error: { code, message, details: {} } }
}
export function callDisposer(value: unknown): void {
  if (typeof value !== 'function') return
  try {
    const result = (value as () => unknown)()
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(result).catch(() => {})
    }
  } catch {}
}
export function isValidTransportOptions(options: unknown): options is ModelingReadTransportOptions {
  if (!isRecord(options)) return false
  if (options.profile !== 'web' && options.profile !== 'desktop') return false
  if (!isValidLedgerHome(options.home)) return false
  const selectors = options.selectors
  if (!isRecord(selectors)) return false
  return ['taskProjection', 'taskTransport', 'taskPanel'].every(
    (key) => typeof selectors[key] === 'function',
  )
}
function positiveNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}
type LazySelector = <A, B>(legacy: () => A, candidate: () => B) => A | B

function selectorSelected(select: LazySelector): boolean {
  return (
    select(
      () => 'legacy',
      () => 'candidate',
    ) === 'candidate'
  )
}

export function selectorCapabilities(state: TransportState): {
  projection: boolean
  transport: boolean
  panel: boolean
} {
  const selectors = state.options.selectors
  return {
    projection: selectorSelected(selectors.taskProjection),
    transport: selectorSelected(selectors.taskTransport),
    panel: selectorSelected(selectors.taskPanel),
  }
}
export function createState(
  ctx: HostContext,
  scope: unknown,
  services: InjectedServices,
  options: ModelingReadTransportOptions,
): TransportState {
  const injected = scope as unknown as Record<string, unknown>
  const get = (name: string): unknown => {
    const scopeGet = injected.get
    if (typeof scopeGet === 'function') {
      try {
        return (scopeGet as (key: string) => unknown).call(scope, name)
      } catch {}
    }
    const ctxGet = (ctx as unknown as Record<string, unknown>).get
    if (typeof ctxGet === 'function') {
      try {
        return (ctxGet as (key: string) => unknown).call(ctx, name)
      } catch {}
    }
    const scopeValue = injected[name]
    if (scopeValue !== undefined) return scopeValue
    const ctxValue = (ctx as unknown as Record<string, unknown>)[name]
    return ctxValue
  }
  return {
    ctx,
    services: { agents: services.agents, subagents: services.subagents },
    options,
    now: typeof options.now === 'function' ? options.now : Date.now,
    ttlMs: positiveNumber(options.capabilityTtlMs, MODELING_READ_CAPABILITY_TTL_MS),
    maxWaitMs: positiveNumber(options.maxWaitMs, MODELING_READ_MAX_WAIT_MS),
    pollIntervalMs: positiveNumber(options.pollIntervalMs, 50),
    disposed: false,
    capabilities: new Map(),
    authorized: new Map(),
    waiters: new Map(),
    getService: get,
  }
}

function isMainHeader(header: unknown, sessionId: string): boolean {
  if (!isRecord(header) || header.id !== sessionId || !validId(sessionId)) return false
  const origin = header.origin
  if (origin !== undefined && origin !== 'main') return false
  if (header.parentSession !== undefined) return false
  const depth = header.delegationDepth
  if (depth !== undefined && depth !== 0) return false
  return true
}
function isZeroDepth(options: unknown): boolean {
  if (options === undefined) return true
  if (!isRecord(options)) return false
  const depth = options.subagentDepth
  return depth === undefined || depth === 0
}
export function isValidMainAgent(
  services: AgentServices,
  candidate: unknown,
  sessionId: string,
): candidate is MainAgent {
  if (!isRecord(candidate)) return false
  const id = candidate.id
  const session = candidate.session
  if (typeof id !== 'string' || id !== sessionId || !validId(id)) return false
  if (!isRecord(session) || !isRecord(session.header) || session.id !== id) return false
  if (!isMainHeader(session.header, id)) return false
  if (!isZeroDepth(candidate.options)) return false
  if (activeDelegation(candidate) !== undefined) return false
  try {
    if (services.agents.get(id) !== candidate) return false
    if (services.subagents.rootOf(candidate) !== candidate) return false
  } catch {
    return false
  }
  return true
}
function safeAgentGet(services: AgentServices, sessionId: string): unknown {
  try {
    return services.agents.get(sessionId)
  } catch {
    return undefined
  }
}
async function isPersistedMainSession(state: TransportState, sessionId: string): Promise<boolean> {
  const query = state.getService('sessionQuery')
  if (!isRecord(query)) return false
  try {
    if (typeof query.filterSessions === 'function') {
      const records = await (query.filterSessions as (filters: unknown[]) => unknown).call(query, [
        { kind: 'id', values: [sessionId] },
      ])
      if (!Array.isArray(records)) return false
      return records.some((record) => isRecord(record) && isMainHeader(record.header, sessionId))
    }
    if (typeof query.readSession === 'function') {
      const snapshot = await (query.readSession as (id: string) => unknown).call(query, sessionId)
      return isRecord(snapshot) && isMainHeader(snapshot.session, sessionId)
    }
    if (typeof query.readSurface === 'function') {
      const snapshot = await (query.readSurface as (id: string) => unknown).call(query, sessionId)
      return isRecord(snapshot) && isMainHeader(snapshot.session, sessionId)
    }
    if (typeof query.listSessions === 'function') {
      const records = await (query.listSessions as () => unknown).call(query)
      if (!Array.isArray(records)) return false
      return records.some((record) => isRecord(record) && isMainHeader(record.header, sessionId))
    }
  } catch {}
  return false
}
export async function resolveSessionAccess(
  state: TransportState,
  sessionId: string,
): Promise<{ agent: MainAgent | null } | null> {
  const authorized = state.authorized.get(sessionId)
  if (authorized) {
    if (isValidMainAgent(state.services, authorized.agent, sessionId)) {
      return { agent: authorized.agent }
    }
    state.authorized.delete(sessionId)
    return null
  }
  const live = safeAgentGet(state.services, sessionId)
  if (live !== undefined) {
    return isValidMainAgent(state.services, live, sessionId) ? { agent: live } : null
  }
  return (await isPersistedMainSession(state, sessionId)) ? { agent: null } : null
}

export function addWaiter(state: TransportState, sessionId: string, wake: () => void): void {
  const set = state.waiters.get(sessionId) ?? new Set()
  set.add(wake)
  state.waiters.set(sessionId, set)
}
export function removeWaiter(state: TransportState, sessionId: string, wake: () => void): void {
  const set = state.waiters.get(sessionId)
  if (!set) return
  set.delete(wake)
  if (set.size === 0) state.waiters.delete(sessionId)
}
export function wakeWaiters(state: TransportState, sessionId: string): void {
  const set = state.waiters.get(sessionId)
  if (!set) return
  for (const wake of [...set]) wake()
}
export function wakeAll(state: TransportState): void {
  for (const sessionId of [...state.waiters.keys()]) wakeWaiters(state, sessionId)
}

function pruneCapabilities(state: TransportState): void {
  const now = state.now()
  for (const capability of [...state.capabilities.values()]) {
    if (now >= capability.expiresAt) invalidateCapability(state, capability)
  }
}
export function invalidateCapability(state: TransportState, capability: Capability): void {
  if (capability.invalidated) return
  capability.invalidated = true
  capability.detach()
  wakeWaiters(state, capability.sessionId)
}
function evictOldestCapability(state: TransportState): void {
  let oldest: Capability | null = null
  for (const capability of state.capabilities.values()) {
    if (oldest === null || capability.createdAt < oldest.createdAt) oldest = capability
  }
  if (oldest) {
    oldest.invalidated = true
    oldest.detach()
    state.capabilities.delete(oldest.token)
  }
}
export function issueCapability(
  state: TransportState,
  sessionId: string,
  taskId: string | null,
  agent: MainAgent | null,
  peer: unknown,
): Capability {
  pruneCapabilities(state)
  if (state.capabilities.size >= MAX_CAPABILITIES) evictOldestCapability(state)
  const token = randomBytes(32).toString('base64url')
  const createdAt = state.now()
  const capability: Capability = {
    token,
    profile: state.options.profile,
    sessionId,
    taskId,
    agent,
    peerKey: peerKey(peer),
    expiresAt: createdAt + state.ttlMs,
    createdAt,
    invalidated: false,
    detach: () => {},
  }
  if (isRecord(peer) && isAbortSignal(peer.signal)) {
    const signal = peer.signal
    const onAbort = () => invalidateCapability(state, capability)
    signal.addEventListener('abort', onAbort, { once: true })
    capability.detach = () => signal.removeEventListener('abort', onAbort)
  }
  state.capabilities.set(token, capability)
  return capability
}
export async function resolveCapability(
  state: TransportState,
  token: string,
  peer: unknown,
): Promise<{ ok: true; capability: Capability } | ModelingReadFailure> {
  if (state.disposed || isAbortedPeer(peer)) {
    return failure('unavailable', 'modeling read transport is unavailable')
  }
  const capability = state.capabilities.get(token)
  if (!capability) return failure('capability_invalid', 'read capability is not valid')
  if (capability.invalidated || state.now() >= capability.expiresAt) {
    invalidateCapability(state, capability)
    return failure('capability_expired', 'read capability is no longer valid')
  }
  if (capability.profile !== state.options.profile || capability.peerKey !== peerKey(peer)) {
    return failure('capability_invalid', 'read capability is not valid')
  }
  const visible =
    capability.agent !== null
      ? isValidMainAgent(state.services, capability.agent, capability.sessionId)
      : await isPersistedMainSession(state, capability.sessionId)
  if (!visible) {
    invalidateCapability(state, capability)
    return failure('capability_expired', 'read capability is no longer valid')
  }
  return { ok: true, capability }
}

function isRegisteredBlenderOp(state: TransportState, agent: MainAgent): boolean {
  const tools = state.ctx.tools as unknown
  if (!isRecord(tools) || typeof tools.get !== 'function') return true
  try {
    const definition = (tools.get as (name: string, scope: unknown) => unknown).call(
      tools,
      'blender_op',
      agent,
    )
    return definition !== undefined
  } catch {
    return false
  }
}
function recordSuccessfulLedgerOp(state: TransportState, exec: unknown, result: unknown): void {
  if (!isRecord(exec) || !isRecord(result)) return
  if (exec.name !== 'blender_op' || result.isError !== false) return
  const args = exec.arguments
  if (!isRecord(args)) return
  const op = args.op
  if (typeof op !== 'string' || !HOST_OPS.has(op) || !isRecord(args.modeling)) return
  const value = result.value
  if (!isRecord(value) || value.version !== 1 || value.ok !== true || value.op !== op) return
  const agent = exec.agent
  if (!isRecord(agent) || typeof agent.id !== 'string') return
  const sessionId = agent.id
  if (!isValidMainAgent(state.services, agent, sessionId)) return
  if (!isRegisteredBlenderOp(state, agent)) return
  state.authorized.set(sessionId, { agent, at: state.now() })
  wakeWaiters(state, sessionId)
}
export function createPostExecuteListener(state: TransportState) {
  return async (exec: unknown, result: unknown, next?: unknown): Promise<unknown> => {
    const decision =
      typeof next === 'function' ? await (next as () => unknown)() : { kind: 'accept' }
    if (isRecord(decision) && decision.kind === 'block') return decision
    try {
      recordSuccessfulLedgerOp(state, exec, result)
    } catch {}
    return decision
  }
}
export function createAgentDisposedListener(state: TransportState) {
  return (event: unknown): void => {
    const agent = isRecord(event) ? event.agent : undefined
    if (!isRecord(agent)) return
    const id = typeof agent.id === 'string' ? agent.id : null
    if (id !== null) {
      state.authorized.delete(id)
      for (const capability of [...state.capabilities.values()]) {
        if (capability.sessionId === id) invalidateCapability(state, capability)
      }
      wakeWaiters(state, id)
      return
    }
    for (const [sessionId, entry] of [...state.authorized]) {
      if ((entry.agent as unknown) === agent) {
        state.authorized.delete(sessionId)
        wakeWaiters(state, sessionId)
      }
    }
    for (const capability of [...state.capabilities.values()]) {
      if ((capability.agent as unknown) === agent) invalidateCapability(state, capability)
    }
  }
}
export function registerListener(
  scope: unknown,
  ctx: HostContext,
  name: string,
  listener: (...args: unknown[]) => unknown,
): () => void {
  const injected = scope as unknown as Record<string, unknown>
  const scopeOn = injected.on
  const ctxOn = (ctx as unknown as Record<string, unknown>).on
  const target =
    typeof scopeOn === 'function'
      ? { fn: scopeOn, owner: scope }
      : typeof ctxOn === 'function'
        ? { fn: ctxOn, owner: ctx }
        : null
  if (!target) return () => {}
  try {
    const disposer = (target.fn as (name: string, listener: unknown) => unknown).call(
      target.owner,
      name,
      listener,
    )
    return () => callDisposer(disposer)
  } catch {
    return () => {}
  }
}
