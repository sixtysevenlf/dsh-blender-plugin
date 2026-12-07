// Deliver presence snapshots to the add-on through the pause-safe internal
// get_viewport_screenshot command. Presence used to ride execute_code, which the
// add-on rejects during a human pause: presence must stay available then.
//
// The returned publisher belongs to one App. createApp's start() installs it on
// that App's SessionRegistry and stop() clears it; there is no process-global
// publisher that a second App could overwrite.
import type { PresencePublisher, PresencePush } from '../core/sessions/presence-publish.js'
import type { GatewayAddonClient } from '../transport/addon-ws.js'

function presencePayload(push: PresencePush): string {
  return JSON.stringify({
    instanceId: push.instanceId,
    paused: push.paused,
    agents: push.agents,
    ...(push.notice ? { notice: push.notice } : {}),
  })
}

export function createPresencePublisher(client: GatewayAddonClient): PresencePublisher {
  return (push) => {
    const legacy = () =>
      client
        .send('get_viewport_screenshot', { presence: presencePayload(push) }, 3000, {
          instanceId: push.instanceId,
        })
        .catch(() => {
          /* presence is best-effort; a disconnected add-on is not an error */
        })
    if (client.supports(push.instanceId, 'presence_update')) {
      void client
        .send('presence_update', { presence: JSON.parse(presencePayload(push)) }, 3000, {
          instanceId: push.instanceId,
        })
        .catch(() => {
          /* presence_update is best-effort; never derive state from a screenshot */
        })
      return
    }
    void legacy()
  }
}
