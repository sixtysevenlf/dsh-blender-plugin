// Presence/observation operations extracted from SessionRegistry so the
// registry class stays inside its module budget. These are observational: they
// never authorize a scene write and never require a grant.
import { presenceRows, setNotice, setSelection, setView } from './presence.js'
import type { PresencePublisher } from './presence-publish.js'
import { attached, callerSessionView, isMember } from './native-delegation.js'
import { callerKey, callerView, fail } from './types.js'
import type { CallerIdentity, SessionRecord, SessionResult, ViewPose } from './types.js'

export interface ObservableHost {
  sessions: Map<string, SessionRecord>
  prune(): void
}

export function observableSession(
  host: ObservableHost,
  c: CallerIdentity,
  sessionId: string,
): SessionResult<{ session: SessionRecord }> {
  host.prune()
  const session = host.sessions.get(String(sessionId))
  if (!session)
    return fail('session_not_found', 'session', 'the session does not exist', 'attach first', {})
  if (!attached(session, c))
    return fail(
      'session_in_use',
      'session',
      'the caller is not attached to this GUI session',
      'attach this agent to the session first',
      {},
    )
  return { ok: true, session }
}

function forCaller(s: SessionRecord, c: CallerIdentity, rows: Record<string, unknown>[]) {
  return isMember(s, c) ? rows.filter((row) => row.id === s.agents.get(callerKey(c))?.id) : rows
}

export function updateViewFor(
  host: ObservableHost,
  c: CallerIdentity,
  sessionId: string,
  view: Omit<ViewPose, 'updatedAt'>,
  publisher: PresencePublisher | null,
): SessionResult<{ presence: Record<string, unknown>[] }> {
  const r = observableSession(host, c, sessionId)
  if (!('session' in r)) return r
  return { ok: true, presence: forCaller(r.session, c, setView(r.session, c, view, publisher)) }
}

export function noticeFor(
  host: ObservableHost,
  c: CallerIdentity,
  sessionId: string,
  text: string,
  publisher: PresencePublisher | null,
): SessionResult<{ presence: Record<string, unknown>[] }> {
  const r = observableSession(host, c, sessionId)
  if (!('session' in r)) return r
  return { ok: true, presence: forCaller(r.session, c, setNotice(r.session, text, publisher)) }
}

export function updateSelectionFor(
  host: ObservableHost,
  c: CallerIdentity,
  sessionId: string,
  selected: string[],
  activity: string | undefined,
  publisher: PresencePublisher | null,
): SessionResult<{ presence: Record<string, unknown>[] }> {
  const r = observableSession(host, c, sessionId)
  if (!('session' in r)) return r
  return {
    ok: true,
    presence: forCaller(r.session, c, setSelection(r.session, c, selected, activity, publisher)),
  }
}

export function doctorFor(
  c: CallerIdentity,
  session: SessionRecord | null,
  instances: { ready: boolean }[],
): {
  readiness: Record<string, unknown>
  session: Record<string, unknown> | null
} {
  const ready = instances.filter((x) => x.ready)
  return {
    readiness: {
      ready:
        !!session &&
        session.status === 'ready' &&
        !!session.owner &&
        (hasOwner(c, session) || isMember(session, c)),
      session_ready: !!session && session.status === 'ready',
      instances: ready.length,
      sessionId: session ? session.id : null,
      owner: session ? session.owner : null,
      paused: session ? session.paused : false,
      activePy: session && session.activePy ? callerView(session.activePy.caller) : null,
    },
    session: session ? callerSessionView(session, c) : null,
  }
}

export function presenceFor(
  host: ObservableHost,
  c: CallerIdentity,
  sessionId?: string,
): SessionResult<{ presence: Record<string, unknown>[] }> {
  host.prune()
  const session = sessionId ? host.sessions.get(String(sessionId)) : findVisible(host, c)
  if (!session)
    return fail(
      'session_not_found',
      'session',
      'the session does not exist',
      'call blender_session list to see live sessions',
      { sessionId: sessionId || null },
    )
  if (!attached(session, c) && !hasOwner(c, session))
    return fail(
      'session_in_use',
      'session',
      'the caller cannot observe this GUI session',
      'attach this agent to the session first',
      {},
    )
  const rows = presenceRows(session)
  return {
    ok: true,
    presence: isMember(session, c)
      ? rows.filter((row) => row.id === session.agents.get(callerKey(c))?.id)
      : rows,
  }
}

function hasOwner(c: CallerIdentity, session: SessionRecord): boolean {
  return (
    !!session.owner &&
    session.owner.hostId === c.hostId &&
    session.owner.dshSessionId === c.dshSessionId
  )
}

function findVisible(host: ObservableHost, c: CallerIdentity): SessionRecord | null {
  for (const session of host.sessions.values()) {
    if (hasOwner(c, session) || attached(session, c)) return session
  }
  return null
}
