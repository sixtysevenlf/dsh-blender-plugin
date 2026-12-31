# `dsh_blender_bridge` — the Blender-side extension bundled with this repository

The Blender-side add-on for the [`dsh-blender-plugin`](../README.md) host plugin.

**English** | [中文](README.zh.md)

> **Since 3.1 the Blender side is a Blender 4.2 Extension package.** The zip has a single top-level
> `dsh_blender_bridge/` directory containing `blender_manifest.toml`; the legacy single-file
> `dsh_blender_bridge.py` installer is gone. Stop and remove any legacy copy in Blender first, then
> install `dsh_blender_bridge.zip` (see [`../MIGRATIONS.md`](../MIGRATIONS.md)). Upstream
> `MCP for Blender` (module `blender_mcp`) and `blender_mcp_addon` are not supported either.

## What this package is

| Item | Value |
|---|---|
| Package / module | `dsh_blender_bridge.zip` (package root `dsh_blender_bridge/`, with `blender_manifest.toml`) / `dsh_blender_bridge` |
| Source directory | `blender/addon/dsh_blender_bridge/` (`__init__.py` is the entry; subpackages `commands/`, `recorders/`, `assets/`, `integrations/`, `ui/`) |
| Display name | **DSH Blender Bridge** |
| Version / protocol | extension **v2.1.1 / protocol 13** |
| Identifier prefix | `dshbb_` (registered type `bpy.types.dshbb_server`, five `dshbb_use_*` integration switches) |
| Transport | Gateway `127.0.0.1:29877` by default; the extension dials the Gateway and never listens for inbound connections. `DSHBB_GATEWAY_URL` selects an explicit local or remote endpoint |
| Command surface | 25 registered commands (18 always-on + 7 integration-gated); see MIGRATIONS for the 3.0 -> 3.1 breaking changes |

## Source and license (GPL-3.0-or-later, upstream MIT)

This package is a **renamed derivative** of [ahujasid/blender-mcp](https://github.com/ahujasid/blender-mcp)
(upstream MIT). Only the display name, module name and identifier prefix changed; the upstream copyright
and MIT notice are preserved. The package as a whole is distributed under **GPL-3.0-or-later** (see the
`license` field in `blender_manifest.toml`, [`LICENSE`](LICENSE), and [`NOTICE`](NOTICE)).

```
# Code created by Siddharth Ahuja: www.github.com/ahujasid © 2025
```

The upstream MIT license requires keeping that copyright line. Both the full GPL text
(`blender/addon/LICENSE`) and the upstream MIT notice (`blender/addon/NOTICE`) are copied into the extension
zip at its package root; the DSH host plugin itself remains BSD-3-Clause (root `LICENSE`).

## Build the zip

The repository commits `blender/addon/dsh_blender_bridge.zip`; rebuild it after changing the sources:

```bash
node scripts/build-extension.mjs          # write blender/addon/dsh_blender_bridge.zip
node scripts/build-extension.mjs --check  # verify the existing zip manifest and versions only
```

The zip contains one package root (`dsh_blender_bridge/`) with `blender_manifest.toml`, `LICENSE`,
`NOTICE` and every `.py` module; it contains no `__pycache__` / `.pyc` files and uses fixed timestamps
so the bytes are reproducible. The build also checks that the manifest, `gateway_schema.py` and
`config/gateway.json` versions agree.

## Install

1. In Blender open `Edit ▸ Preferences ▸ Extensions ▸ Install from Disk...` and choose
   `blender/addon/dsh_blender_bridge.zip` (an extension package, not the directory and not a single `.py`).
   - If an older copy is listed — the legacy single-file add-on with the same module name, or
     `MCP for Blender` / `blender_mcp` / `blender_mcp_addon` — disable and remove it first.
2. Enable **DSH Blender Bridge**.
3. In the 3D Viewport press `N` and find the **DSH Blender Bridge** panel, then connect to the local
   Gateway (`127.0.0.1:29877`).

> The user and the host manage Blender and the Gateway lifecycle: the model surface has no launch tool.
> Start Blender, enable this extension, then use the panel's Connect action; the DSH host starts the Gateway.

## Verify

```bash
blender_inspect(command="get_addon_info")     # addon_version should be [2, 1, 0], protocol_version 13
blender_inspect(command="get_activity_state") # idle / human / agent / both
```

After installing, selecting an object in Blender and pressing `N` shows the **Selection -> DSH** control;
sending puts the selection into the **current DSH session draft** (it does not auto-send). Edit-mode
vertex/edge/face, pose-mode bone and curve/lattice control-point selections are included under
`selection.sub`. The object/member lists start collapsed and scroll when expanded.

The activity panel is pinned on top (a red warning appears while the agent operates) with a
**Pause AI operations** button. The environment/model-generation parent panels
(Poly Haven / Sketchfab / Poly Pizza; Hyper3D / Hunyuan3D) start collapsed. While paused, the socket only
lets read-only commands through.

## Gateway endpoint, host binding, and reconnect

The default Gateway port is **29877**. Add-on preferences hold `gateway_port` (0 = unset, non-zero = manual port), `bound_host_id` / `bound_port`, `auto_follow` (default off), and optional `shared_home`. Resolution priority is `DSHBB_GATEWAY_PORT` (locked) → manual `gateway_port` > 0 (locked) → `bound_host_id`/`bound_port` → default 29877. Selecting a discovered host clears the manual port; setting a manual port clears the binding; an old non-zero manual port stays manual.

For a container/orchestrated deployment, set `DSHBB_GATEWAY_URL` to the full `ws://` or `wss://` URL (path ending `/addon`, optionally behind a reversed-proxy prefix). It bypasses local discovery and port preferences. `DSHBB_GATEWAY_CA` supplies an optional CA for `wss://`; the server certificate is always verified. `DSHBB_GATEWAY_CERT` and `DSHBB_GATEWAY_KEY` optionally provide a client certificate/key for mutual TLS at the TLS terminator. Set `DSHBB_RUNTIME_ROOT` to the image's `dsh_blender_runtime` package root so the add-on does not depend on a DSH host path. Set `DSHBB_TARGET_ID` to an optional external desktop/session identifier; the handshake reports it as `targetId` so DSH can correlate the Blender session with its desktop session. The host Gateway still binds loopback by default; expose it through your mesh or authenticated reverse proxy, and restrict who can reach it. The transport authenticates the server with TLS and can authenticate the add-on with mTLS; the deployment must terminate and enforce that TLS path. There is no separate add-on bearer token in this mode, and the desktop transport itself is independent of the Blender remote bridge.

The add-on reads active hosts read-only from `<shared root>/runtime/host-<sha256(hostId)[:16]>.json` (shared root from `DSH_BLENDER_SHARED_HOME`, else `$DSH_HOME/dsh-blender`, else `~/.dsh/dsh-blender`; the env overrides the `shared_home` preference). Records are validated for schema, loopback address, port, size and TTL; the N-panel lists multiple hosts with Bind actions. When a bound host's port changes, the panel offers Confirm/Reject unless `auto_follow` is enabled; explicit env/manual locks never prompt and unbound connections do not prompt. Preferences are written on Blender's main thread as an immutable snapshot; the connection thread only reads the snapshot and reports changes through a callback. Discovery/reconnect does not change the add-on protocol (still 25 registered commands / protocol 13).

## Environment variables (legacy names still work)

New names win, old names fall back: `DSHBB_HYPER3D_API_KEY` -> `BLENDERMCP_HYPER3D_API_KEY`, and the
same for `SKETCHFAB` / `POLYPIZZA` / `HUNYUAN3D_*`. Existing legacy variables keep working (key-name
compatibility only; legacy add-ons are still unsupported).
