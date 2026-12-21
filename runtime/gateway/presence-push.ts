// Deliver presence snapshots to the add-on.
//
// With the `presence_update` handshake capability the add-on accepts a
// fire-and-forget message (no requestId, no timeout) and applies it on the main
// thread. Without the capability the Gateway keeps the legacy screenshot path:
// presence used to ride execute_code, which the add-on rejects during a human
// pause, so it rides the pause-safe get_viewport_screenshot command instead.
//
// The returned publisher belongs to one App. createApp's start() installs it on
// that App's SessionRegistry and stop() clears it; there is no process-global
// publisher that a second App could overwrite.
import type { PresencePublisher, PresencePush } from '../core/sessions/presence-publish.js'
import type { GatewayAddonClient } from '../transport/addon-ws.js'

function presencePayload(push: PresencePush) {
  return {
    instanceId: push.instanceId,
    paused: push.paused,
    agents: push.agents,
    ...(push.notice ? { notice: push.notice } : {}),
  }
}

export function createPresencePublisher(client: GatewayAddonClient): PresencePublisher {
  return (push) => {
    if (client.supports(push.instanceId, 'presence_update')) {
      try {
        client.notify(
          'presence_update',
          { presence: presencePayload(push) },
          {
            instanceId: push.instanceId,
          },
        )
      } catch {
        /* presence_update is best-effort; never derive state from a screenshot */
      }
      return
    }
    void client
      .send('get_viewport_screenshot', { presence: JSON.stringify(presencePayload(push)) }, 3000, {
        instanceId: push.instanceId,
      })
      .catch(() => {
        /* presence is best-effort; a disconnected add-on is not an error */
      })
  }
}
