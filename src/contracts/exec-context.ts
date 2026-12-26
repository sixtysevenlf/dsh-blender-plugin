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
}

export const EXEC_CTX = new AsyncLocalStorage<ExecContextStore>()

export function delegationHeader(
  base: string,
  method: string,
  path: string,
  body?: string,
): Record<string, string> {
  const issue = EXEC_CTX.getStore()?.proof
  if (
    !issue ||
    !['/lease', '/act', '/cmd', '/view', '/frame', '/frame.png'].includes(path.split('?')[0])
  )
    return {}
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
