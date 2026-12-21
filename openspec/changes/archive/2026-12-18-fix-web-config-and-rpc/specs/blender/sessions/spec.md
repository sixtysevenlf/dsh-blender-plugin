# Spec Delta

## MODIFIED Requirements

### Requirement: Session resolution never silently starts a virtual-gui

Session-bound calls (`op` executing, `py`, `see`) SHALL NOT run without a ready GUI session (`user-gui`, or a `virtual-gui` owned by the same DSH session). Gateway SHALL return a decision-required response and MUST NOT start a `virtual-gui`, spawn a headless Blender, or dispatch elsewhere. The response SHALL name the capability, state Blender is not attached, and offer two choices: launch Blender and attach, or start `virtual-gui` after user consent. An existing virtual-gui does not ask again.

#### Scenario: First call without a visible Blender stops

- **WHEN** the first session-bound call in a session finds no ready GUI session
- **THEN** it returns `stage=session` stating that Blender is not attached, starts no process and no provider, and lists the two explicit choices

#### Scenario: Catalog lookup works without Blender

- **WHEN** `op` is called with a catalog or dry-run only
- **THEN** it returns the catalog or validation result without requiring a session, starting Blender, or returning `stage=session`

#### Scenario: virtual-gui start requires host permission

- **WHEN** an agent calls `session start kind=virtual-gui` while the host permission switch is off
- **THEN** it returns `virtual_gui_not_allowed` with `stage=session` and creates no session; a human enables the switch in the Blender configuration page opened from the installed plugin row or Settings → Blender (or the Blender Presence panel) after the dependency check; declining the install keeps the switch off, and the next start may create the session

#### Scenario: Refusal is not a fallback

- **WHEN** the user declines virtual-gui
- **THEN** subsequent session-bound calls keep failing with the same decision-required response and never spawn a headless Blender

## ADDED Requirements

### Requirement: Port switch checks live sessions before interrupting

Gateway port switches MUST query live Gateway session state. Occupancy SHALL ignore stopped/terminal sessions and include active user-gui ownership/agents/grants/activePy/ready connections and virtual-gui ready sessions with a live provider/display/helper (including ownerless grace); virtual-gui starting attempts count as non-confirmable blockers. Starting/activePy MUST block; other active sessions need confirmation. Occupancy/guard requests MUST be host-scoped and reject non-owner callers.

#### Scenario: Active user-gui blocks an unconfirmed switch

- **WHEN** a user-gui session has an owner or active grant and a port switch is requested without confirmation
- **THEN** the switch is refused, the session remains attached, and the response names the active session category/count

#### Scenario: Stopped records do not count as active

- **WHEN** Gateway still lists stopped or terminal session records but no live connection/owner/grant/provider exists
- **THEN** the occupancy check ignores those records and allows the switch without prompting to stop them

#### Scenario: Virtual-gui in ownerless grace still blocks

- **WHEN** a virtual-gui session's owner has expired within the grace period and its provider/display/helper is still alive
- **THEN** the session counts as active and the switch requires confirmation rather than treating the owner as gone

#### Scenario: Active py operation blocks switching

- **WHEN** a session has an in-flight activePy operation
- **THEN** the switch is refused by default even if the user tries to confirm stopping sessions

#### Scenario: Stale revision or active guard rejects switch begin

- **WHEN** the host requests a host-scoped switch begin with a stale occupancy revision or while another switch guard is active
- **THEN** Gateway returns `confirmation_stale` with the new snapshot or `switch_in_progress`, changes no guard state, and only a matching guardId can end or clean up the guard

#### Scenario: Starting virtual-gui blocks without a confirmation path

- **WHEN** a virtual-gui start is in the starting state and a port switch is requested or confirmed
- **THEN** the switch is refused as non-confirmable, the starting attempt is not treated as a ready session, and the old Gateway remains active

#### Scenario: Dead provider does not keep a ready session active

- **WHEN** a ready virtual-gui session's provider/display/helper is confirmed dead by the provider health check
- **THEN** that session is excluded from active occupancy, while an unknown health result is conservatively treated as active

#### Scenario: Background work is not session occupancy

- **WHEN** headless jobs or vision worker calls are in flight but no user-gui or virtual-gui session is active
- **THEN** the switch is not blocked by those jobs, and the confirmation/result states that stopping the old Gateway interrupts them

#### Scenario: Non-owner occupancy or guard request is rejected

- **WHEN** a caller without the Gateway owner host identity requests occupancy or switch guard operations
- **THEN** Gateway rejects the request without exposing session details or changing the guard state

### Requirement: Port switch stops sessions safely and completely

After confirmation, stopping user-gui MUST release its session/lease at Gateway without closing Blender; stopping virtual-gui MUST verify provider/display/helper cleanup. Host-scoped cleanup MUST stop ownerless sessions without synthesizing a caller. During a switch new starts, attachments, writes and Python starts MUST be rejected, and each stop MUST recheck activePy. Cleanup failure MUST abort and retain the old Gateway and port, with no new HTTP route or global stop API.

#### Scenario: User-gui stop releases without closing Blender

- **WHEN** the user confirms stopping a user-gui session for a port switch
- **THEN** Gateway marks the session stopped and releases ownership/grants, while Blender keeps running and is not terminated by the host

#### Scenario: Virtual-gui stop requires verified cleanup

- **WHEN** the user confirms stopping a virtual-gui session
- **THEN** the host stops the provider and waits for its display/helper/Blender process cleanup, and only proceeds after cleanup succeeds

#### Scenario: Cleanup failure preserves old Gateway

- **WHEN** a virtual-gui provider fails to stop or its process tree cannot be confirmed gone
- **THEN** the port switch aborts, the old Gateway/port remains active, and a structured failure reports the cleanup problem

#### Scenario: Provider stop must confirm process exit

- **WHEN** a virtual-gui provider stop returns while a helper or display process is still alive
- **THEN** the provider reports a structured stop failure instead of reporting cleanup success, and the port switch aborts

#### Scenario: Switching rejects new sessions

- **WHEN** a session start, attach, write authorization or Python start is requested while a port switch is in progress
- **THEN** it is rejected with `switch_in_progress`, no new virtual-gui process or attachment is created, and no new activePy starts

#### Scenario: Target Gateway stays guarded before commit

- **WHEN** the host starts the target-port Gateway before profile config and the shared record are committed
- **THEN** that Gateway rejects attaches, starts, write authorizations and Python starts with `switch_in_progress` until the host activates it, and a failed commit or activation stops it without accepting a session

#### Scenario: Ownerless sessions stop under the host guard

- **WHEN** a confirmed switch must stop a user-gui session whose owner expired or a virtual-gui session in ownerless grace with no main agent
- **THEN** Gateway stops it through the guarded `switch_release` or `switch_stop` action without requiring or synthesizing a caller, releasing user-gui without closing Blender and verifying virtual-gui cleanup

#### Scenario: Active Python appears before a stop

- **WHEN** guard is active and the latest check before release/stop shows an activePy
- **THEN** the switch aborts with `switch_blocked`, the session is not released or stopped, and the guard is cleared while the old Gateway stays active

#### Scenario: Failure after stopping sessions reports them

- **WHEN** a confirmed switch has stopped one or more sessions and a later stop, start, commit or activation stage fails
- **THEN** the failure reports the stopped session IDs and follow-up actions, does not claim those sessions were restored, and does not stop additional sessions
