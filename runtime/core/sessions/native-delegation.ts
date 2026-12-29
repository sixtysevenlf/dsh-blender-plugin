import { callerKey, fail, isMain, ownerMatches, sessionView } from './types.js'
import type { CallerIdentity, Owner, SessionRecord } from './types.js'

export interface NativeRelation {
  readonly parentId: string
  readonly childId: string
  readonly runId: string
  live: boolean
}
// Binding is attached only to the request object verified by this App, not to HTTP fields.
const proof = Symbol('active native delegation')
export function bindNativeRelation(caller: CallerIdentity, relation: NativeRelation) {
  Object.defineProperty(caller, proof, { value: relation, enumerable: false })
}
export function nativeRelation(caller: CallerIdentity): NativeRelation | undefined {
  const relation = (caller as CallerIdentity & { [proof]?: NativeRelation })[proof]
  return relation?.live ? relation : undefined
}

interface Membership {
  link: NativeRelation
  owner: Owner
  instance: string
}
// Kept off the shared identity and never inherited by copies, jobs or historical claimants.
const membership = Symbol('native user-gui membership')
type SessionWithMembers = SessionRecord & { [membership]?: Map<string, Membership> }
export function isNativeRequest(c: CallerIdentity) {
  return Object.hasOwn(c, proof) && c.role === 'subagent'
}
function canJoin(s: SessionRecord, c: CallerIdentity, link: NativeRelation) {
  return (
    link.live &&
    s.kind === 'user-gui' &&
    s.instanceId &&
    s.status === 'ready' &&
    s.owner &&
    c.hostId === s.owner.hostId &&
    s.owner.dshSessionId === link.parentId &&
    s.owner.agentId === link.parentId &&
    c.agentId === link.childId &&
    c.dshSessionId === link.childId &&
    c.role === 'subagent' &&
    c.parentAgentId === link.parentId
  )
}
export function enroll(s: SessionWithMembers, c: CallerIdentity) {
  const link = nativeRelation(c)
  if (!link || !canJoin(s, c, link) || !s.owner || !s.instanceId) return false
  const map = (s[membership] ??= new Map<string, Membership>())
  const existing = map.get(callerKey(c))
  if (existing && existing.link !== link) return false
  map.set(callerKey(c), { link, owner: s.owner, instance: s.instanceId })
  return true
}
export function isMember(s: SessionWithMembers, c: CallerIdentity) {
  const entry = s[membership]?.get(callerKey(c))
  return (
    !!entry &&
    entry.link === nativeRelation(c) &&
    entry.owner === s.owner &&
    entry.instance === s.instanceId &&
    !!canJoin(s, c, entry.link) &&
    s.agents.has(callerKey(c))
  )
}
export function attached(s: SessionWithMembers, c: CallerIdentity) {
  if (s[membership]?.has(callerKey(c)) || isNativeRequest(c)) return isMember(s, c)
  return (!s.owner || ownerMatches(s.owner, c)) && s.agents.has(callerKey(c))
}
export function pinNativeGrant(s: SessionWithMembers | undefined, c: CallerIdentity) {
  if (!isNativeRequest(c)) return undefined
  const key = callerKey(c),
    entry = s?.[membership]?.get(key),
    grant = s && [...s.grants.values()].find((g) => callerKey(g.holder) === key)
  return (session: SessionWithMembers) =>
    !!grant &&
    session === s &&
    !!entry &&
    entry === session[membership]?.get(key) &&
    session.owner === entry.owner &&
    session.grants.get(grant.id) === grant &&
    isMember(session, c)
}
export function leave(s: SessionWithMembers, c: CallerIdentity) {
  const key = callerKey(c)
  if (s[membership]?.has(key) && !isMember(s, c)) return false
  if (s[membership]?.delete(key)) s.claimants.delete(key)
  return true
}
export function pruneMembers(s: SessionWithMembers) {
  const members = s[membership]
  if (!members) return
  for (const [key, m] of members) {
    if (
      m.link.live &&
      s.owner === m.owner &&
      s.instanceId === m.instance &&
      s.status === 'ready' &&
      s.agents.has(key)
    )
      continue
    members.delete(key)
    s.agents.delete(key)
    s.claimants.delete(key)
    for (const [id, g] of s.grants) if (callerKey(g.holder) === key) s.grants.delete(id)
  }
}
export function canGrant(s: SessionWithMembers, c: CallerIdentity, target: CallerIdentity) {
  const link = nativeRelation(c),
    record = s[membership]?.get(callerKey(target))
  return (
    !!link &&
    record?.link === link &&
    record.owner === s.owner &&
    record.instance === s.instanceId &&
    isMain(s, c) &&
    !!canJoin(s, target, link) &&
    s.agents.has(callerKey(target))
  )
}
export function callerSessionView(s: SessionRecord, c: CallerIdentity) {
  const result = sessionView(s)
  if (isMember(s, c))
    result.grants = (result.grants as Array<{ holder: CallerIdentity }>).filter(
      (g) => callerKey(g.holder) === callerKey(c),
    )
  return result
}
export function writeMemberFailure(s: SessionRecord, c: CallerIdentity) {
  if (isMember(s, c)) return null
  if (
    ownerMatches(s.owner, c) &&
    !isNativeRequest(c) &&
    (attached(s, c) || s.owner?.agentId === c.agentId)
  )
    return null
  if (!s.owner && c.role === 'main' && attached(s, c)) return null
  return fail(
    'session_in_use',
    'session',
    ownerMatches(s.owner, c)
      ? 'this agent is not attached to the GUI session (a detached agent cannot write)'
      : 'another DSH session owns this GUI session',
    ownerMatches(s.owner, c)
      ? 'call blender_session action=attach for this session first'
      : 'wait for the owner to release it',
    { sessionId: s.id, owner: s.owner },
  )
}
