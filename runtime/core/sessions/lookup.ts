// Session-map maintenance extracted from the registry so the class stays inside
// its module budget: pruning expired owners/grants and instance disconnects.
import { attached, pruneMembers } from './native-delegation.js'
import { callerKey, NOTICE_TTL_MS, OWNER_TTL_MS } from './types.js'
import type { CallerIdentity, InstanceRef, SessionRecord } from './types.js'

export function pruneSessions(
  sessions: Map<string, SessionRecord>,
  listInstances: () => InstanceRef[],
  now = Date.now(),
): InstanceRef[] {
  const instances = listInstances()
  for (const s of sessions.values()) {
    if (s.owner && now - s.owner.heartbeatAt > OWNER_TTL_MS) {
      s.expiredOwner = s.owner
      s.owner = null
      s.orphanedAt = now
      // Keep activePy: a long-running Python call owns the lock until it ends.
      // Clearing it here let a second agent start Python while the first was
      // still executing in Blender.
      s.grants.clear()
    }
    if (s.notice && now - s.notice.at > NOTICE_TTL_MS) s.notice = null
    for (const [id, g] of s.grants) {
      if (g.expiresAt > now) continue
      // An active blender_py holds its exclusive grant for the whole call;
      // the 30s grant TTL must not expire under a long-running script.
      if (s.activePy && callerKey(g.holder) === callerKey(s.activePy.caller)) continue
      s.grants.delete(id)
    }
    if (s.kind === 'user-gui' && s.instanceId) {
      const inst = instances.find((x) => x.instanceId === s.instanceId)
      if (!inst || !inst.ready) {
        // A disconnected user-gui instance releases ownership immediately; a
        // reconnect claims fresh rather than inheriting a stale writer.
        s.owner = null
        delete s.expiredOwner
        s.agents.clear()
        s.grants.clear()
        s.activePy = null
        s.paused = false
        s.status = inst ? 'starting' : 'stopped'
      }
    }
    pruneMembers(s)
  }
  return instances
}

export function findCallerSession(
  sessions: Map<string, SessionRecord>,
  c: CallerIdentity,
): SessionRecord | null {
  for (const s of sessions.values()) {
    if (s.owner && s.owner.hostId === c.hostId && s.owner.dshSessionId === c.dshSessionId) return s
    if (attached(s, c)) return s
  }
  return null
}
