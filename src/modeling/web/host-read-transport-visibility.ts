/**
 * 3.9 只读传输可见性：主会话判定与 SessionQuery live/persisted 可见性验证。
 */
import { activeDelegation } from '../../host/native-delegation.js'
import {
  isRecord,
  validId,
  type AgentServices,
  type MainAgent,
} from './host-read-transport-guard.js'

type SessionVisibility = 'live' | 'persisted'
interface VisibilityState {
  disposed: boolean
  services: AgentServices
  authorized: Map<string, { agent: MainAgent; at: number }>
  getService(name: string): unknown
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
function recordMatches(record: unknown, sessionId: string, visibility: SessionVisibility): boolean {
  if (!isRecord(record)) return false
  if (!isMainHeader(record.header, sessionId)) return false
  return visibility === 'live' ? record.live === true : record.persisted === true
}
function recordsVisible(
  records: unknown,
  sessionId: string,
  visibility: SessionVisibility,
): boolean {
  if (!Array.isArray(records)) return false
  return records.some((record) => recordMatches(record, sessionId, visibility))
}
function readSnapshotVisible(
  snapshot: unknown,
  sessionId: string,
  visibility: SessionVisibility,
): boolean {
  if (!isRecord(snapshot) || !isMainHeader(snapshot.session, sessionId)) return false
  if (visibility === 'live' && snapshot.live === false) return false
  if (visibility === 'persisted' && snapshot.persisted === false) return false
  return true
}
export async function isSessionVisible(
  state: VisibilityState,
  sessionId: string,
  visibility: SessionVisibility,
): Promise<boolean> {
  const query = state.getService('sessionQuery')
  if (!isRecord(query)) return visibility === 'live'
  try {
    if (typeof query.filterSessions === 'function') {
      const records = await (query.filterSessions as (filters: unknown[]) => unknown).call(query, [
        { kind: 'id', values: [sessionId] },
      ])
      return recordsVisible(records, sessionId, visibility)
    }
    if (typeof query.listSessions === 'function') {
      const records = await (query.listSessions as () => unknown).call(query)
      return recordsVisible(records, sessionId, visibility)
    }
    if (typeof query.readSession === 'function') {
      const snapshot = await (query.readSession as (id: string) => unknown).call(query, sessionId)
      return readSnapshotVisible(snapshot, sessionId, visibility)
    }
    if (typeof query.readSurface === 'function') {
      const snapshot = await (query.readSurface as (id: string) => unknown).call(query, sessionId)
      return readSnapshotVisible(snapshot, sessionId, visibility)
    }
  } catch {
    return false
  }
  return false
}
export async function resolveSessionAccess(
  state: VisibilityState,
  sessionId: string,
): Promise<{ agent: MainAgent | null } | null> {
  const authorized = state.authorized.get(sessionId)
  if (authorized) {
    if (!isValidMainAgent(state.services, authorized.agent, sessionId)) {
      state.authorized.delete(sessionId)
      return null
    }
    if (!(await isSessionVisible(state, sessionId, 'live'))) return null
    if (state.disposed || !isValidMainAgent(state.services, authorized.agent, sessionId)) {
      return null
    }
    return { agent: authorized.agent }
  }
  const live = safeAgentGet(state.services, sessionId)
  if (live !== undefined) {
    if (!isValidMainAgent(state.services, live, sessionId)) return null
    if (!(await isSessionVisible(state, sessionId, 'live'))) return null
    if (state.disposed || !isValidMainAgent(state.services, live, sessionId)) return null
    return { agent: live }
  }
  if (!(await isSessionVisible(state, sessionId, 'persisted'))) return null
  if (state.disposed) return null
  return { agent: null }
}
