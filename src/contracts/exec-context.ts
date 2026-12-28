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

export const EXEC_CTX = new AsyncLocalStorage<ExecContextStore>()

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
