# Security Policy

[简体中文](docs/zh/SECURITY.md)

Security fixes are provided for the **latest release only** (see the `version` field in `package.json`).
Upgrade older versions first.

## Reporting a vulnerability

Please **do not** report security issues in public issues. Use GitHub's private channel instead:

1. <https://github.com/sixtysevenlf/dsh-blender-plugin/security/advisories/new>
   (repository -> **Security** -> **Advisories** -> *Report a vulnerability*).
2. If that channel is unavailable, open an issue containing **only** the sentence
   "I would like to report a security issue; please provide a private contact." Do **not** include details.

Please include the affected version, reproduction steps, impact (who can trigger it and what
preconditions are required), and a proof of concept if available. We aim to respond within 7 days.
After a fix is released, we will credit you in the advisory unless you ask to stay anonymous.

## Execution surface (consider it when assessing trust)

This plugin **by design** executes code and starts processes; it is not a read-only data plugin:

| Surface | Description |
|---|---|
| Blender-side Python | `blender_py` (GUI session) and `blender_run(kind="headless")` pass caller-provided Python to Blender's `bpy`; `K` is a persistent kernel inside a GUI session |
| Local processes | Starts the backend `node lib/runtime/gateway.js` (after `npm run build`), headless `blender -b`, and external validators under `runtime/ext/` (glTF-Validator / open3d); uses `SIGTERM` then `SIGKILL` to clean up a residual backend when needed |
| Local network | The Gateway listens only on `127.0.0.1` (default 29877; historical note: retired defaults 39877/9877 appear only in historical records). The Blender add-on dials the Gateway over WebSocket and opens no inbound port. The owner-only `/dsh-blender` RPC includes the port switch (`gateway-port-set`) and failures during a switch return `switch_in_progress`; port switching never exposes the Gateway beyond loopback. The plugin itself makes **no** telemetry calls besides that local control channel |
| Profile isolation and locks | Per-profile private data uses `DSH_BLENDER_PROFILE_HOME` (or the profile-derived home under `$DSH_HOME/dsh-blender/profiles/`); the shared root is `DSH_BLENDER_SHARED_HOME` or the default `$DSH_HOME/dsh-blender`. A profile single-writer lock `.dsh-blender-profile.lock` makes a second live host fail closed with `profile_in_use`; explicit/legacy homes do not take this lock. Shared runtime endpoint records use the file name `host-<sha256(hostId)[:16]>.json` in the shared runtime directory and contain only local host/port metadata; they are written atomically by the owning host and the add-on reads them read-only |
| Handshake-installed code root | `handshake_ok` carries a `settings.runtime` block naming the Python package root under the plugin install; the add-on inserts that root on `sys.path` and imports `dsh_blender_runtime` from it. The sha256 manifest only shows that both sides read the same bytes — it is layout integrity, **not** authentication. Treat the plugin directory as trusted code: whoever can write there can run Python inside Blender |
| File I/O | Persistent data uses profile-private home (`DSH_BLENDER_HOME` → host-injected `DSH_BLENDER_PROFILE_HOME` → `$DSH_HOME/dsh-blender/profiles/<encoded>-<hash8>` → legacy fallback): config, queue/jobs/sessions, logs, render cache, managed asset library `<profile home>/assets`, and per-profile DNN runtime plus selection. Asset saves only create new files atomically (never overwrite), reject the current file as target, sanitize Windows reserved names/illegal characters, and send asset references (never pixels/sourceVersion/thumbnail) through the strict 1–20 `kind=asset` selection store; the managed root is delivered via `settings.assets.root`/`DSH_ASSET_ROOT` (no host `assetLibraryDir` key), while a user-selected external library owns its saved files. Shared runtime records and shared vision assets (models, managed venv, cache, one install lock) live under `DSH_BLENDER_SHARED_HOME` / `$DSH_HOME/dsh-blender` and do not hold profile DNN selections; overriding the shared root never moves the profile home. Old `~/.dsh-blender-rt` directories are read-only compatibility sources and are never deleted; legacy shared-home data is preserved read-only in profile mode. Temporary artifacts can still be redirected with `workDir` / the deprecated `DSH_BLENDER_WORKDIR` |
| Gate expressions | `gate_run`'s `pass_if` / `degrade_if` are **restricted expressions**: first checked against the syntax whitelist in `blender/python/dsh_blender_runtime/workflow/gate/plan.py` (`_check_ast`), then evaluated node by node (`_eval_node`); **no `eval` / `exec`**; underscore attributes are denied; functions are limited to `min` / `max` / `len` / `abs` / `round` / `all` / `any` / `sum` / `float` / `int` / `str` |
| Credentials | The host plugin does **not** read, store, or transmit any API key, token, or credential file. The bundled addon offers optional asset-integration credentials (Hyper3D, Sketchfab, Poly Pizza, Hunyuan3D) and keeps them in Blender add-on preferences as password fields; they can also come from `DSHBB_*` environment variables (legacy `BLENDERMCP_*` names are still read) and are sent only to the partner API you invoke |
| Telemetry | None. The bundled add-on has no telemetry, analytics, consent preference, or manual-edit event buffer; activity state is computed in memory and never persisted or sent off the machine |

## Third-party dependencies / Blender addon

- The Blender side requires the addon bundled with this repository (`DSH Blender Bridge` v2.2.0 / protocol 13),
  shipped as `blender/addon/dsh_blender_bridge.zip` and built from `blender/addon/dsh_blender_bridge/` in this repository.
  The old `MCP for Blender` / category-action implementation is **not** part of this repository and has been
  unsupported since v2.3; do not install it for this plugin.
- The release package is produced by `npm pack` and contains only the files in the `files` whitelist in
  `package.json`. Build dependencies come from the DSH checkout; runtime dependencies are injected by
  the host (`peerDependencies`).
- We recommend enabling Dependabot for this repository (see `.github/dependabot.yml`).
