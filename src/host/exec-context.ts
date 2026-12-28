import { hostIdentity } from './backend/host-id.js'
import type { CallerInfo } from '../contracts/exec-context.js'

export {
  EXEC_CTX,
  attemptRequestIds,
  callerHeaders,
  execCaller,
  execSignal,
  recordAttemptRequestId,
} from '../contracts/exec-context.js'
export type { CallerInfo, ExecContextStore } from '../contracts/exec-context.js'

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}
function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value)
}
function firstText(...values: unknown[]): string {
  for (const value of values) {
    const found = text(value)
    if (found) return found
  }
  return ''
}

/** Derive the durable caller identity from the host's exec/agent objects. */
export function callerFromExec(exec: unknown): CallerInfo {
  const e = record(exec)
  const agent = record(e.agent)
  const session = record(agent.session)
  const parent = record(agent.parent)
  const agentId = firstText(agent.id, agent.agentId, 'unknown-agent')
  const parentAgentId = firstText(
    agent.parentAgentId,
    parent.id,
    parent.agentId,
    session.parentAgentId,
  )
  const dshSessionId = firstText(
    session.id,
    agent.sessionId,
    e.dshSessionId,
    process.env.DSH_SESSION_ID,
    'unknown-session',
  )
  // Same stable identity the Gateway owner record uses (survives plugin reload).
  const hostId = hostIdentity()
  const role =
    agent.role === 'main' || parentAgentId === '' ? 'main' : ('subagent' as 'main' | 'subagent')
  return {
    hostId,
    dshSessionId,
    agentId,
    ...(parentAgentId ? { parentAgentId } : {}),
    role,
    ...(firstText(e.callId) ? { callId: firstText(e.callId) } : {}),
    ...(firstText(agent.turnId, record(agent.turn).id, agent.currentTurnId)
      ? { turnId: firstText(agent.turnId, record(agent.turn).id, agent.currentTurnId) }
      : {}),
    ...(firstText(agent.displayName, agent.name)
      ? { displayName: firstText(agent.displayName, agent.name) }
      : {}),
  }
}
