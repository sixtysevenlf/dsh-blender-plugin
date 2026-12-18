# Spec Delta

## ADDED Requirements

### Requirement: Gateway default port is 29877

The Gateway, DSH host/runtime, and Blender add-on SHALL default to loopback port 29877 when no explicit port is configured. All shipped defaults MUST agree across those surfaces. Explicit port overrides SHALL remain supported on the host and add-on; the add-on connects only when both resolve the same port, and a conflict on the configured port MUST still fail closed.

#### Scenario: Default startup uses 29877

- **WHEN** no explicit port is configured through plugin config, environment, config file, or add-on preference
- **THEN** the host resolves port 29877, starts Gateway with `--port 29877`, the runtime binds `127.0.0.1:29877`, and the add-on dials `ws://127.0.0.1:29877/addon`

#### Scenario: Explicit add-on override must match the host

- **WHEN** the host effective port and the add-on Gateway port override are both set
- **THEN** the host and Gateway use the host effective port and the add-on connects only when its override resolves to the same port

#### Scenario: Default port binds under mirrored WSL networking

- **WHEN** the Gateway starts with default configuration on a Windows host using WSL2 mirrored networking whose reserved range covers the retired 39877 port
- **THEN** the Gateway binds `127.0.0.1:29877` successfully and reports that port as its endpoint

### Requirement: DSH host owns the effective Gateway port

The DSH host SHALL resolve one effective Gateway port per host profile and MUST pass it to the spawned Gateway and runtime configuration so Gateway services, virtual-gui launches, diagnostics, configuration-page operations, and host-side clients use the same port. The Gateway MUST NOT offer a standalone mode or a Gateway Web UI; the DSH host remains the only lifecycle and configuration control plane.

#### Scenario: Host override propagates to Gateway runtime

- **WHEN** the host plugin config `port` or another host port source resolves an effective port that differs from the Gateway config file or inherited environment default
- **THEN** the spawned Gateway listens on the effective port and the Gateway runtime config, diagnostics, configuration page, and virtual-gui launch environment report that same effective port

#### Scenario: Virtual-gui inherits the host effective port

- **WHEN** the host starts a `virtual-gui` session with an explicit effective Gateway port
- **THEN** the launched Blender receives `DSHBB_GATEWAY_PORT` equal to that effective port and completes its add-on handshake on that Gateway

#### Scenario: No standalone Gateway UI

- **WHEN** a user opens the Blender configuration surfaces or checks the Gateway lifecycle
- **THEN** configuration and lifecycle stay under the DSH host, and no Gateway Web UI or standalone Gateway mode is introduced

### Requirement: Host resolves one per-profile port and honors explicit overrides

The DSH host SHALL resolve the effective Gateway port per profile in this precedence: explicit env, explicit DSH plugin port, explicit DSH_BLENDER_CONFIG, profile host config, package default, then 29877. Explicit plugin port MUST be an integer 1–65535; invalid values MUST NOT be selected or lock editing and fall through to the next valid source. Legacy config inputs MUST NOT contribute port/listener keys, and old layers MUST NOT be read after migration. The plugin schema MUST NOT pin a port.

#### Scenario: Default profile resolves 29877

- **WHEN** the current profile has no port override in plugin config, environment, or host config
- **THEN** the host resolves 29877, reports source `default`, and the configuration page shows an editable port field

#### Scenario: Config-page value persists for the current profile

- **WHEN** the user saves a new port in the configuration page for profile web
- **THEN** profile web's host config stores that port, profile desktop's config is untouched, and only profile web's effective port changes after the switch

#### Scenario: Explicit override locks editing

- **WHEN** the port is explicitly supplied by DSH plugin config, `DSH_BLENDER_GATEWAY_PORT`/`DSH_BLENDER_HTTP_PORT`, or an explicit `DSH_BLENDER_CONFIG` file
- **THEN** the configuration page reports that source and effective port, disables port editing, and rejects write attempts without changing any port

#### Scenario: Invalid explicit plugin port is ignored

- **WHEN** explicit DSH plugin `port` is `0`, `65536`, or a non-integer
- **THEN** the host does not select it as a source or effective port, resolution falls through to the next valid source or default, and the configuration page reports the actual source

#### Scenario: Gateway port environment wins over the legacy HTTP port variable

- **WHEN** both `DSH_BLENDER_GATEWAY_PORT` and `DSH_BLENDER_HTTP_PORT` are set to different valid ports
- **THEN** the host resolves the `DSH_BLENDER_GATEWAY_PORT` value, reports it as the locked source, and uses it for the Gateway and all derived consumers

#### Scenario: Legacy config port keys never supply a port

- **WHEN** the old user or old shared-home config contains `gatewayPort`/`httpPort` when a profile first starts migration
- **THEN** those port keys are not migrated into the profile config, no legacy layer participates in effective-port resolution, and the host resolves 29877 or the profile-authored value with the correct source

#### Scenario: Editing old config after migration does not change the port

- **WHEN** a migrated profile has an effective port from its profile config or the default, and someone edits `gatewayPort` in the old user or old shared-home config
- **THEN** the effective port and the configuration page source remain unchanged

#### Scenario: Schema default does not pin an old port

- **WHEN** the plugin starts with no explicit port but a previous startup resolved a different port from config or environment
- **THEN** the current resolution is recomputed and is not pinned by the plugin schema default to the former value

### Requirement: Port changes stop the old Gateway and release its port

When the effective port changes through the configuration page or plugin reload, the host SHALL stop the previous Gateway supervisor and process, wait for the old listener to close, and only then use the new port. A same-port reload MUST wait for the previous stop; a stale owner record MUST NOT cause reuse of another host Gateway. For a configuration-page switch, the new Gateway MUST stay guarded until activated after profile config and shared owner record commit.

#### Scenario: Reload with a new port releases the old listener

- **WHEN** the host effective port changes and the DSH plugin reloads
- **THEN** the old Gateway stops and its old port becomes free, the new Gateway binds the new port, and host tools, Web RPC proxy, and virtual-gui launches use the new port

#### Scenario: Configuration-page switch releases the old listener

- **WHEN** the host changes the effective port through the configuration page with no active sessions
- **THEN** the old Gateway stops, its old port becomes free, the new Gateway binds the new port, the host activates it with the matching boot guard, and the single shared endpoint/owner record reflects the new port

#### Scenario: Same-port reload waits for the old stop

- **WHEN** the DSH plugin reloads with the same effective port
- **THEN** the replacement Gateway starts only after the previous stop completes, with no two Gateways competing for the port

#### Scenario: Failed switch keeps or restores the old Gateway

- **WHEN** stopping sessions, stopping the old Gateway, starting on the new port, committing profile config or the shared owner record after the new Gateway is ready, or activating the new Gateway with the matching boot guard fails
- **THEN** the host stops any new Gateway it started, restores the old Gateway, profile config and shared owner record when possible, reports `switch_failed` with the failed stage and recovery state, and never claims the new port is active

#### Scenario: Foreign Gateway remains fail-closed

- **WHEN** the port is held by a Gateway owned by a different DSH host identity
- **THEN** the host returns `GATEWAY_IN_USE` and does not attach to, share, or stop that Gateway

### Requirement: Host exit terminates Gateway children and switch state

The DSH host SHALL bind every Gateway child to its own process lifetime. If the host exits unexpectedly, old and replacement Gateways MUST terminate; no guard, listener, or orphan may survive. The next startup MUST use the atomically committed profile config and rebuild shared runtime records.

#### Scenario: Host crash mid-switch leaves no Gateway or guard

- **WHEN** the host process terminates while a switch guard or boot guard is active
- **THEN** the old and replacement Gateway children exit, no guard or listener survives, and the next host can reclaim the stale profile lock

#### Scenario: Restart after a crash uses the committed port

- **WHEN** the host restarts after a crash while the profile config contains either the old or the new committed port
- **THEN** the next Gateway uses that committed port, shared runtime entries are rebuilt for the new host instance, and no session is synthesized

### Requirement: Host confirms with live sessions before switching ports

Before switching, the host MUST query live sessions and confirm stopping active ones. Starting virtual-gui and in-flight activePy MUST block. During a switch it MUST reject new starts, attachments, writes and Python starts, and clean confirmed sessions via host-scoped actions without synthesizing a caller. Success MUST commit profile config and the shared owner record, activate the new Gateway via its boot guard, and only then report success; activation failure uses `activate_new_gateway`.

#### Scenario: No active sessions starts switching

- **WHEN** the user submits a new port and the Gateway reports no active sessions
- **THEN** the host starts the switch immediately without asking for session-stopping confirmation

#### Scenario: Active sessions require confirmation

- **WHEN** the user submits a new port while user-gui or virtual-gui sessions are active
- **THEN** the host stops nothing, keeps the old Gateway running, and returns the categories/summary plus a confirmation requirement

#### Scenario: Confirmation stops sessions and switches

- **WHEN** the user confirms the session-stop prompt
- **THEN** the host stops the listed sessions under the session safety rules, waits for cleanup, switches the Gateway port, commits profile config and the shared owner record, activates the new Gateway with the matching boot guard, and returns success only after activation succeeds

#### Scenario: Switching rejects new sessions, writes, and Python

- **WHEN** a port switch is in progress
- **THEN** new virtual-gui starts, session attachments, write authorizations and Python starts are rejected with `switch_in_progress` and do not start Blender, mutate the old session, or start `activePy`

#### Scenario: Starting virtual-gui cannot be confirmed away

- **WHEN** a virtual-gui start is still in the starting state and the user submits or confirms a port switch
- **THEN** the host returns a blocking error with `canConfirm` false, stops no process, keeps the old Gateway active, and does not offer a confirmation path for that starting attempt

#### Scenario: Active Python operation cannot be confirmed away

- **WHEN** any session has an in-flight activePy operation and the user submits or confirms a port switch
- **THEN** the host refuses the switch even with confirmation, keeps the old Gateway and sessions running, and reports the blocking category

#### Scenario: Active Python appears before a stop

- **WHEN** a confirmed switch starts stopping a session but the latest occupancy or Gateway guard recheck shows an activePy
- **THEN** the host clears the guard, keeps the old Gateway and session, returns `switch_blocked`, and does not release or stop that session

#### Scenario: Background work is disclosed on confirmation

- **WHEN** active headless jobs or vision worker calls exist while only stoppable sessions require confirmation
- **THEN** the host does not count them as session occupancy, but the confirmation response states that stopping the old Gateway will interrupt those background jobs/workers

### Requirement: Gateway host identity is unique per DSH instance

Each DSH host instance MUST have a Gateway owner identity that is stable across plugin reloads and distinct from other DSH instances on the same machine and user. The host MUST use the DSH-injected `DSH_HOST_ID` when provided; otherwise it MUST derive a stable process-period identity from the profile, process id, and process start time. It MUST NOT use a machine-and-user-only or pid-only identity; a different host identity MUST fail closed with `GATEWAY_IN_USE`.

#### Scenario: Two DSH instances stay isolated

- **WHEN** two DSH instances run under the same machine and user account
- **THEN** each has a distinct host identity and neither adopts, shares, nor stops the other instance Gateway

#### Scenario: Plugin reload preserves host identity

- **WHEN** the same DSH instance reloads the plugin
- **THEN** its host identity stays unchanged and it recognizes its own Gateway

#### Scenario: Missing DSH_HOST_ID still produces a stable local identity

- **WHEN** the host runs under a DSH build that does not inject `DSH_HOST_ID` and the plugin reloads in the same process
- **THEN** the host uses the profile/pid/process-start derived identity, it stays stable across the reload, and a second process with the same profile or a reused pid receives a different identity

### Requirement: One active Gateway per profile with cross-profile isolation

The host SHALL enforce at most one active host/Gateway per profile through a profile lock; a second host for the same profile MUST fail closed rather than share the profile's single-writer queue/jobs/state. Different profiles MUST each use their own profile home and port config, may run concurrently on distinct ports, and MUST see cross-profile port occupancy through shared owner records. The default port conflict keeps fail-closed `GATEWAY_IN_USE` behavior.

#### Scenario: Second host for the same profile is rejected

- **WHEN** a second DSH host tries to start for a profile that already has an active Gateway
- **THEN** it fails closed with a structured profile/Gateway-in-use error, does not write the profile's queue/jobs, and does not stop or attach to the active Gateway

#### Scenario: Stale profile lock is reclaimed, live lock fails closed

- **WHEN** a profile lock remains after a crashed process, points at a dead pid, or points at a reused pid whose process start time differs, versus a lock held by a live process with the same pid and start time
- **THEN** the host reclaims only the verified-stale lock and fails closed with `profile_in_use` while the live owner still holds it; if process start time cannot be read, it fails closed rather than guessing

#### Scenario: Explicit and legacy homes do not take a profile lock

- **WHEN** the user sets `DSH_BLENDER_HOME` explicitly or no profile identity is available and the plugin uses the legacy home
- **THEN** the host does not create `.dsh-blender-profile.lock`, keeps its existing single-host behavior, and docs state that concurrently sharing that home across hosts is unsupported; profile mode still enforces the lock

#### Scenario: Different profiles run independently on distinct ports

- **WHEN** profile web and profile desktop both run with different effective ports
- **THEN** each writes only its own profile home, each starts its own Gateway on its port, and neither shares sessions or queue records with the other

#### Scenario: Cross-profile conflict names the occupant

- **WHEN** the port selected by one profile is held by another host's Gateway
- **THEN** the host fails closed with `GATEWAY_IN_USE` and configuration page/doctor reports the occupying host and port from shared runtime state

### Requirement: Blender add-on uses one Gateway endpoint

The Blender add-on SHALL derive both its WebSocket connection and its selection HTTP calls from the same resolved Gateway host and port. Resolution MUST take explicit `DSHBB_GATEWAY_PORT`, then an explicit manual port preference, then the selected bound host endpoint, then the generated default; a selected discovered endpoint MUST update the bound port. The add-on MUST NOT keep a separate default backend URL or scene override that can disagree with the Gateway port.

#### Scenario: Custom add-on port updates both paths

- **WHEN** the add-on Gateway port environment variable or preference is set to a non-default port
- **THEN** the WebSocket URL and the selection POST URL target the same resolved port

#### Scenario: Selected host endpoint supplies both paths

- **WHEN** the user selects a discovered host endpoint in the add-on panel
- **THEN** the WebSocket dial and selection POST use that host's port, and the bound hostId is stored only in add-on preferences

#### Scenario: Selection failure hint names the resolved endpoint

- **WHEN** a selection POST fails
- **THEN** the failure hint names the resolved Gateway endpoint or port rather than a hardcoded legacy default

### Requirement: Shared endpoint registry records active hosts

The host SHALL keep a user-level shared runtime registry outside profile homes, one atomic record per active host, and MUST refresh/remove its own record on stop or port change. The record is the single cross-profile source for endpoint discovery and owner occupancy. The add-on MUST treat the registry as untrusted discovery input, validate it, ignore malformed/stale records, and never use it for port configuration or authentication.

#### Scenario: Active hosts appear in shared registry

- **WHEN** profile web and profile desktop hosts start Gateways on different ports
- **THEN** the shared runtime directory contains one valid record per host, each readable by the add-on without profile-home access

#### Scenario: Shared registry record has a fixed schema

- **WHEN** a host publishes its endpoint record
- **THEN** the record has schemaVersion, hostId, readable profile label, pid, port, loopback address `127.0.0.1`, startedAt and heartbeatAt epoch milliseconds, and optional gatewayId, with no secrets and no profile-private duplicate owner truth

#### Scenario: Stopped or expired host is not discoverable

- **WHEN** a host stops or its heartbeat exceeds TTL and its record is stale or malformed
- **THEN** the host removes its own record when possible and the add-on ignores the stale/malformed record without connecting

#### Scenario: Registry does not override explicit add-on port

- **WHEN** the add-on has `DSHBB_GATEWAY_PORT` or a manual locked preference
- **THEN** discovered registry entries do not change the add-on's resolved port and are not used as an authentication claim
