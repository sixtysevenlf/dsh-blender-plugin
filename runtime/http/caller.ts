// Caller identity carried by the DSH host on every Gateway request.
//
// The Gateway serves one DSH host but may serve several DSH sessions (and
// subagents of each). These headers let it attribute ownership, scope grants,
// job ownership, and presence without trusting payload fields.

import type { IncomingMessage } from 'node:http'
import type { CallerIdentity } from '../core/sessions/types.js'

function rawHeader(req: IncomingMessage, name: string): string | null {
  const raw = req.headers[name]
  if (raw === undefined) return null
  if (Array.isArray(raw)) return String(raw[0] ?? '')
  return String(raw)
}

function header(req: IncomingMessage, name: string): string {
  return rawHeader(req, name) ?? ''
}

/** Raw header values + presence used by the router and caller/switch gates. */
export interface CallerHeaderSnapshot {
  hostId: string
  dshSessionId: string
  agentId: string
  agentRole: string
  parentAgentId: string
  callId: string
  turnId: string
  displayName: string
  hostIdPresent: boolean
  sessionIdPresent: boolean
  agentIdPresent: boolean
  agentRolePresent: boolean
}

export function callerHeaderSnapshot(req: IncomingMessage): CallerHeaderSnapshot {
  const hostId = rawHeader(req, 'x-dsh-host-id')
  const dshSessionId = rawHeader(req, 'x-dsh-session-id')
  const agentId = rawHeader(req, 'x-dsh-agent-id')
  const agentRole = rawHeader(req, 'x-dsh-agent-role')
  return {
    hostId: hostId ?? '',
    dshSessionId: dshSessionId ?? '',
    agentId: agentId ?? '',
    agentRole: agentRole ?? '',
    parentAgentId: rawHeader(req, 'x-dsh-parent-agent-id') ?? '',
    callId: rawHeader(req, 'x-dsh-call-id') ?? '',
    turnId: rawHeader(req, 'x-dsh-turn-id') ?? '',
    displayName: rawHeader(req, 'x-dsh-display-name') ?? '',
    hostIdPresent: hostId !== null,
    sessionIdPresent: dshSessionId !== null,
    agentIdPresent: agentId !== null,
    agentRolePresent: agentRole !== null,
  }
}

export function callerFromRequest(req: IncomingMessage): CallerIdentity | null {
  const h = callerHeaderSnapshot(req)
  const hostId = h.hostId
  const dshSessionId = h.dshSessionId
  const agentId = h.agentId
  if (!hostId || !dshSessionId || !agentId) return null
  return {
    hostId,
    dshSessionId,
    agentId,
    parentAgentId: h.parentAgentId || undefined,
    role: h.agentRole === 'main' ? 'main' : 'subagent',
    callId: h.callId || undefined,
    turnId: h.turnId || undefined,
    displayName: h.displayName || undefined,
  }
}
