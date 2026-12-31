# Remote session providers

The Blender plugin normally starts GUI sessions itself (virtual-gui) or attaches
to a Blender the user opened (user-gui). An orchestrated deployment can also
register a **remote session provider** so a session-bound tool call can start
and own an externally managed Blender session without putting Kubernetes
concepts in the Blender plugin.

The provider is optional. With no provider, the existing behavior is unchanged:
a tool call without a ready GUI session returns `session_required`, and only the
local virtual-gui/user-gui paths are available.

## Service

The plugin provides a cordis service named `blenderRemoteSessions` with a
registry:

```ts
interface RemoteSessionProvider {
  id: string
  ensure(request: { caller: RemoteSessionCaller }): Promise<RemoteEnsureResult>
  stop(request: { targetId: string }): Promise<RemoteStopResult>
  touch?(targetId: string): Promise<void> | void
}

interface RemoteSessionCaller {
  hostId: string
  dshSessionId: string
  agentId: string
  role: 'main' | 'subagent'
}

interface RemoteSessionHandle {
  providerId: string
  name: string
  targetId: string
  instanceId: string
}
```

A provider registers with `registerProvider(provider)` and gets a disposer. The
adapter owns provider-specific lifecycle: create/delete a workload, wait for its
control-plane identity, or map the target to a cluster session. The Blender
plugin only asks for a session and waits for its Blender add-on.

`ensure` returns a handle. `targetId` is the correlation id, and `instanceId` is
the add-on handshake instance id expected for that session. The provider must
make the add-on advertise that instance id. The Kubernetes reference operator
sets `DSHBB_INSTANCE_ID` and `DSHBB_TARGET_ID` to the same value.

## Tool-call integration

A session-bound Blender tool (`blender_py`, `blender_op` execution, `blender_see`,
and the other GUI tools that use the shared session resolver) resolves its
session in this order:

1. an explicitly named ready session;
2. the existing ready GUI session (with ambiguity reported rather than guessed);
3. when there is no ready session, the single registered remote provider.

For step 3 the plugin calls `ensure` with the current caller, waits for the
returned instance id to connect to the local Gateway, and attaches it. The tool
call then continues with that session. A provider refusal (for example a
human-configured start gate) is returned as `session_required` with the
provider's message in the detail. A provider's call should be idempotent for the
same owning DSH session; the plugin may call it again when a tool needs a
session.

The plugin does not call the provider's `stop` when a tool call finishes. The
provider owns session lifetime policy and can stop its workload on an explicit
stop request, its own idle timer, or a DSH lifecycle event. The plugin's
existing local `virtual-gui`/headless process controls are unchanged and never
manage a provider session. The local Gateway still starts and runs on the DSH
host as before.

## Requirements on the adapter

- Register through `ctx.get('blenderRemoteSessions').registerProvider(...)` and
  unregister it on disposal.
- Implement one provider per plugin package; the registry refuses duplicate
  provider ids.
- Return a stable `instanceId` that the add-on will use in its handshake.
- Keep `stop`/`touch` idempotent and safe after the provider's plugin reloads.
- Enforce any human start gate in the provider. The Blender plugin passes no
  "approved" flag and does not know whether a provider may allocate resources.

The DSH Kubernetes session bridge (`dsh-selkies-plugin`) is the reference
implementation: it creates a `BlenderSession` CR, waits for `status.targetId`,
maps add-on instances to that target, and owns turn/session/idle cleanup.
