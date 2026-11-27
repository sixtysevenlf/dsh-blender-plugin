// Push presence snapshots to the add-on viewport.
//
// The Gateway is the only writer of presence; the add-on only draws the rows it
// receives. A missing add-on or a stale session is ignored: presence is a
// best-effort visual aid, never a reason to fail a tool call. The publisher is
// owned by one App, so two Apps in one process cannot overwrite each other.
import type { SessionRecord } from './types.js'

export interface PresencePush {
  instanceId: string
  agents: Record<string, unknown>[]
  paused: boolean
  notice?: { seq: number; text: string; at: number } | null
}

export type PresencePublisher = (push: PresencePush) => void

export function publishPresence(
  publisher: PresencePublisher | null,
  session: SessionRecord,
  rows: Record<string, unknown>[],
): void {
  if (!publisher || session.kind !== 'user-gui' || !session.instanceId) return
  publisher({
    instanceId: session.instanceId,
    agents: rows,
    paused: session.paused,
    notice: session.notice,
  })
}
