/**
 * Neutral exec context shared by the host wrapper and the Gateway client.
 *
 * The AsyncLocalStorage itself, caller identity and the header projection are
 * plain data; keeping them in `contracts` lets `gateway-client` read caller
 * headers and the exec signal without importing a host module.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

export interface CallerInfo {
  hostId: string
  dshSessionId: string
  agentId: string
  parentAgentId?: string
  role: 'main' | 'subagent'
  callId?: string
  turnId?: string
  displayName?: string
}

export interface ExecContextStore {
  signal?: AbortSignal
  caller?: CallerInfo
  proof?: (port: number, method: string, path: string, body: string) => string
  /** Trusted modeling proof issuer; set only by withSupervisedModelingCall. */
  modelingProof?: (port: number, method: string, path: string, body: string) => string
  /** Bounded Host→Gateway attempt requestIds for the current tool call (max 20). */
  attemptRequestIds?: string[]
}

export const MAX_ATTEMPT_REQUEST_IDS = 20

/** Append one Host→Gateway attempt requestId to the current tool's store, bounded to 20. */
export function recordAttemptRequestId(requestId: unknown): void {
  if (typeof requestId !== 'string' || !requestId) return
  const store = EXEC_CTX.getStore()
  if (!store) return
  const list = store.attemptRequestIds ?? (store.attemptRequestIds = [])
  if (!list.includes(requestId)) list.push(requestId)
  if (list.length > MAX_ATTEMPT_REQUEST_IDS) list.splice(0, list.length - MAX_ATTEMPT_REQUEST_IDS)
}

/** Copy of the current tool's bounded attempt requestIds; empty outside a tool call. */
export function attemptRequestIds(): string[] {
  const list = EXEC_CTX.getStore()?.attemptRequestIds
  return Array.isArray(list) ? list.slice(-MAX_ATTEMPT_REQUEST_IDS) : []
}

/** Run an internal helper call without attributing its transport attempts to the user tool call. */
export function withoutAttemptRequestIds<T>(run: () => Promise<T>): Promise<T> {
  const store = EXEC_CTX.getStore()
  if (!store) return run()
  return EXEC_CTX.run({ ...store, attemptRequestIds: undefined }, run)
}

export const EXEC_CTX = new AsyncLocalStorage<ExecContextStore>()

const LEGACY_DELEGATION_PATHS = ['/lease', '/act', '/cmd', '/view', '/frame', '/frame.png']

function isModelingEnvelope(path: string, body?: string): boolean {
  const pathname = path.split('?')[0]
  if (pathname !== '/plan' && pathname !== '/act') return false
  if (!body) return false
  try {
    const parsed: unknown = JSON.parse(body)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      Object.prototype.hasOwnProperty.call(parsed, 'modeling')
    )
  } catch {
    return false
  }
}

export function delegationHeader(
  base: string,
  method: string,
  path: string,
  body?: string,
): Record<string, string> {
  const store = EXEC_CTX.getStore()
  const modeling = isModelingEnvelope(path, body)
  const issue = modeling ? store?.modelingProof : store?.proof
  if (!issue) return {}
  if (!modeling && !LEGACY_DELEGATION_PATHS.includes(path.split('?')[0])) return {}
  const url = new URL(base)
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password)
    throw Error('expected a supervised loopback Gateway')
  return { 'x-dsh-delegation': issue(Number(url.port || 80), method, path, body ?? '') }
}

export function execCaller(): CallerInfo | null {
  const s = EXEC_CTX.getStore()
  return s && s.caller ? s.caller : null
}

export function callerHeaders(): Record<string, string> {
  const caller = execCaller()
  if (!caller) return {}
  const headers: Record<string, string> = {
    'x-dsh-host-id': caller.hostId,
    'x-dsh-session-id': caller.dshSessionId,
    'x-dsh-agent-id': caller.agentId,
    'x-dsh-agent-role': caller.role,
  }
  if (caller.parentAgentId) headers['x-dsh-parent-agent-id'] = caller.parentAgentId
  if (caller.callId) headers['x-dsh-call-id'] = caller.callId
  if (caller.turnId) headers['x-dsh-turn-id'] = caller.turnId
  if (caller.displayName) headers['x-dsh-display-name'] = caller.displayName
  return headers
}

/** 当前工具调用对应的宿主 exec.signal（没有则 undefined） */
export function execSignal(): AbortSignal | undefined {
  const s = EXEC_CTX.getStore()
  return s?.signal instanceof AbortSignal ? s.signal : undefined
}
