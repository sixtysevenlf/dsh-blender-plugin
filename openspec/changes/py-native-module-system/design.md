# Design

## Context

See `proposal.md` — Why. Current state that shapes the approach:

- `runtime/py/modules.json` declares **42** public modules; **14** are facade + `<name>_impl/` (`runtime/py/_facade.py`, facade wrappers of 19–20 lines), **28** are single files. Two loaders coexist with no rule for choosing between them: direct source injection (`runtime/core/kernel/api.ts:184-275`, fingerprints size+mtime and probes a `ready` marker) and `_facade.py` root discovery (`runtime/py/_facade.py:26-41`, markers `<root>/runtime/py/<domain>/<name>_impl/__init__.py`).
- Module-to-module calls go through the kernel: **187** `K.dsh_<x>_api` lookups across **95** Python files, with names that already drifted from the modules they address (`dsh_img_api`/`imgtools`, `dsh_eval_api`/`evalharness`, `dsh_shape_api`/`shapesolve`, `dsh_print_api`/`printcheck`).
- `runtime/core/kernel/api.ts:61-75` holds 19 kernel attributes; `:280-315` holds one `ensure*` per module; `runtime/core/kernel/bootstrap.ts:11-24` implements a PEP 562 `__getattr__` whose comment records that four agents were blocked by the bare `AttributeError`.
- About **1460** lines of Python live as string constants in TypeScript: `PATH_HELPERS` (135 lines, `runtime/paths.ts:330-464`), `KIT_SRC` (`runtime/py/core/kit.py`, 465 lines) and `GEO_SRC` (`runtime/py/geometry/geo.py`, 861 lines) read at `runtime/paths.ts:507-522`. The two latter are plain `readFileSync` of real files, i.e. a second copy of a file that also exists on disk.
- `runtime/py/render/view.py` is 998 lines against a 1000-line budget (`scripts/check-structure.mjs:257-259`, comment: "禁止继续膨胀"), 895 → 976 → 998 across three releases, and it already imports from disk: `runtime/py/render/view.py:970-975` derives `_ROOT` and calls `importlib.import_module("runtime.py.render.view_host_impl")`. The "no disk dependency" property is already gone.
- The handshake is addon → Gateway with required fields `instanceId / kind / version / protocol / project / capabilities`, generated from `config/gateway.json` into `runtime/transport/gateway-schema.generated.ts:16` and `extension/dsh_blender_bridge/gateway_schema.py:18`. Validation (`runtime/transport/addon-handshake.ts:53-118`) checks presence and type only — unknown keys are already ignored — but `:71` requires exact protocol equality, so any change today costs a full addon reinstall.
- Three entry points exist: dispatcher `runtime/core/dispatcher/plan-call.ts:190-199`, the pause-safe addon command `get_viewport_screenshot` (`extension/dsh_blender_bridge/commands/core/screenshot.py:22-27`, `kernel_not_loaded` at `:267-269`), and headless `blender -b` (`runtime/core/queue/job-args.ts:145-151` turns `preload` into `--python-expr "import <name>"`).
- Package init files are already import-safe by design: `runtime/py/__init__.py` is 3 lines of `__all__`, `runtime/py/core/__init__.py` states "本包自身 import 安全", `runtime/py/render/__init__.py:12-19` implements lazy PEP 562 access. `runtime/__init__.py` does not exist, so the tree is a namespace package.

## Goals / Non-Goals

**Goals:**

- One way to reach Blender-side Python: import it. One root, announced once, verifiable at connect time.
- Make module dependencies visible to imports, import-linter and pyright instead of hiding them in string lookups.
- Make the pause-safe capture path work in sessions where the host never ran code, and make "cannot work" visible before the first capture instead of during it.
- Remove the Python-inside-TypeScript copies and the budgets they force onto the Python tree.

**Non-Goals:**

- No change to gateway topology, lease semantics, receipt convention (`code`/`stage`/`root_cause`/`fix`/`evidence`), three-state verdicts, catalog-as-truth or the addon command registry.
- No new ops, families, tools, routes or addon commands: counts stay 6 / 36 / 239 / 25 / 29.
- No bundling of the Python tree into the extension zip (see D10).
- No `runtime` package shim, no dual-name window: old kernel attributes and bare `preload` names are removed in the same release they are replaced.
- Session settings are not configuration for the user to hand-edit in Blender; they are facts the host owns (see D9).

## Decisions

### D1 — Import, don't inject

Adopt Python's import machinery; delete the injection layer.

Alternatives: (a) keep injection and add a facade for `view.py` — the smallest change, but keeps a third mechanism alive while `view.py:970-975` already reads from disk; (b) inject only a `sys.path` line and let `_facade.py` resolve the rest — keeps the shadow registry and the `ready` markers. Rejected because both keep two sources of truth for "where is module X".

Evidence that (a)/(b) buy nothing: 14 facades already import from disk through `_ROOT`. Once one module reads the filesystem, the "self-contained payload" argument is over; leaving injection in place only preserves the machinery that #94 had to map paths for.

### D2 — Rename the package root to `dsh_runtime`

`runtime` is a generic, top-level name and the tree is a namespace package (no `runtime/__init__.py`), so any other `runtime` module earlier on `sys.path` silently shadows the whole plugin. The rename is mechanical (Python imports, `modules.json`, route table, headless expression, tests, docs) and is done once, inside 3.1.0, with no alias.

Cost accepted: every `import runtime.py.*` disappears at once, so a stale `.pyc` or an old doc snippet fails loudly rather than silently resolving to a foreign package — the failure mode we want.

### D3 — One accessor replaces nineteen attributes

`K.api("<domain>.<module>")` imports on demand and returns the module's `API` table. `MODULE_ATTR` (`runtime/core/kernel/api.ts:61-75`), the 19 `ensure*` functions (`:280-315`), `preloadChunk`, `injectModule`, the fingerprint cache, the `ready` marker probes and `injectionFailure` are deleted.

Rationale: the host dispatcher needs one generic way to call into Python from a generated route table (`plan-call.ts:190-199`) — that is exactly one accessor, not nineteen attributes. Python callers no longer need the accessor at all (they import).

The PEP 562 help text (`bootstrap.ts:11-24`) moves into `K.api()`: an unknown address names the address, the root and the module file tried, keeping the diagnosis that four agents needed, attached to the new entry point.

Alternative kept on record: keep the 19 attributes as lazy properties. Rejected — they are the thing that hid the dependency graph, and their names already drifted from the modules they address.

### D4 — `preload` values become addresses

Form: `<domain>.<module>`, comma-separated. Applies to `config/routing.json` route values (generated into `routes.generated.ts:84-297`), `plan-call.ts:86` (default `'qc,qc_render'` → `'render.qc,render.qc_render'`), the headless `preload` parameter (`src/tools/run/index.ts:74`), the `runner` preset (`src/tools/op/loop.ts:35`), the `classes.ts:199` help line and the documented recipes.

Bare names are rejected with the address form named. Domain qualification is required because the module namespace is not unique across domains by construction, and because it matches the import path, so one string works in `preload`, in `K.api()` and in `import`.

Headless converts addresses to imports: `--python-expr "sys.path.insert(0, r'<mapped root>'); import dsh_runtime.py.render.qc"`, mapped through `modules.json` so an unknown address fails host-side before Blender starts.

### D5 — Python dependencies become imports; cycles are a build error

187 lookups in 95 files become imports. Where two modules would form an import cycle, the import goes inside the function that needs it, with a comment naming the cycle; the module-level graph must stay acyclic.

Verification: `npm run check:python-imports` (import-linter, `pyproject.toml:35-42`) keeps `containers=["dsh_runtime.py"]` + the six-domain layer contract, and a new contract forbids a module from importing a sibling domain outside the declared layers. A cycle that survives shows up as an `ImportError` at first call — accepted, because it is loud, names both modules, and cannot silently produce wrong geometry.

### D6 — `view.py` becomes `runtime/py/render/view/`

Layout by responsibility, not by line count: `__init__.py` (`__all__`, `__version__`, `API`), `capture.py`, `probe.py`, `matrices.py`, `png.py`, `gui.py`, `diagnostics.py`, `host.py` (absorbs `view_host_impl`). The `_ROOT` + `importlib` wiring at `view.py:970-975` disappears because `view/host.py` is a normal import.

Consequence: the 1000-line cap stops shaping edits, `config/exceptions.json` loses whatever entry the file needed, and the next capture feature adds a module rather than 40 lines to a monolith.

### D7 — Python source leaves TypeScript

`PATH_HELPERS` (135 lines) becomes `dsh_runtime/py/_paths_live.py` reading one injected environment record; `KIT_SRC` and `GEO_SRC` stop being duplicated strings and are imported from `dsh_runtime/py/core/kit.py` and `dsh_runtime/py/geometry/geo.py`.

These files gain ruff, pyright and unit-test coverage for the first time, and a change to them can no longer drift from the file on disk (today two copies of `kit.py` and `geo.py` are kept identical by hand).

`__DSH_NATIVE_POSIX__` and `__DISTRO__` (`runtime/paths.ts:326-341`) are replaced by the session block `env` (D9), so the Python side no longer parses source-substituted placeholders.

### D8 — Reload is an operation, not a timestamp check

`K.reload("<domain>.<module>")` pops the address prefix and its submodules from `sys.modules` and re-imports; without an argument it reloads the whole package tree. `__version__` per package replaces the size+mtime fingerprint as the staleness signal, and mismatch against the handshake manifest is reported in receipts and `doctor`.

`importlib.reload` alone is rejected: it does not reload submodules, so a package split would reload `view/__init__.py` while leaving `view/capture.py` old — precisely the mixed-tree state D9's manifest check exists to prevent.

### D9 — The session block: one channel, additive forever

`handshake_ok` gains `session`; the addon answers with exactly one `session_ack`.

| Block | Fields | Why it belongs to the session |
| --- | --- | --- |
| `runtime` | `root` (already mapped), `form` (`posix`/`drive`/`unc`), `manifest`, `versions` | the only way the addon can import without a prior code execution; `manifest` makes a half-updated tree detectable at connect |
| `env` | `os` (`windows`/`posix`), `distro` | replaces `__DSH_NATIVE_POSIX__`/`__DISTRO__` placeholders; one fact, one source |
| `engine` | `default` (`eevee`/`cycles`/`workbench`) | preference only — the running Blender resolves the identifier, so the version gate stays where the version is known |
| `capture` | `overlays`, `background`, `color_management`, `shading` | the pause-safe path has no per-call parameters, so it must read the session's defaults; the dispatcher must use the same values or the two paths disagree |
| `timeouts` | `command_ms`, `handshake_ms`, `pause_grace_ms` | today hard-coded in the addon's availability schema; a slow UNC root needs a longer handshake budget |
| `logging` | `level` (`error`/`warn`/`info`/`debug`), `modules` (dotted prefixes), `stderr` | the addon has no logging control at all today; the level governs the addon's own records and the `logging` logger tree under `dsh_runtime` |
| `bytecode` | `write` (default `false`), `dir` (optional) | `__pycache__` currently lands inside the plugin directory; applied through `sys.dont_write_bytecode` and `sys.pycache_prefix` |
| `diagnostics` | `readback_probe` (`once`/`always`), `timings` | probe cadence is a real user choice (#98: a flaky driver wants `always`); timings feed the receipt |
| `features` | `string[]` | negotiation so an older addon degrades instead of failing |

Rules, enforced by contract tests:

1. Adding, removing or renaming a *session key* never changes `protocol`. Only an incompatible wire shape does (field removal in the required set, semantic change of an existing field).
2. Unknown keys are ignored and reported in `ignored`; they are never fatal.
3. The host validates values before sending (JSON Schema generated from one source, the same way `config/gateway.json` already generates both sides); the addon only decides whether it can apply them.
4. `runtime` is a prerequisite: dependent keys report `blocked_by: "runtime"` instead of applying against a tree the addon cannot read.
5. Applying is idempotent; `session_update` sends a diff and gets the same ack shape; receipts carry the `session_rev` they ran under.
6. Precedence: `session` > `dsh-blender.config.json` > built-in default. The addon never writes back.
7. Logging never goes to stdout: `execute_code` returns captured stdout inside the result payload, so records go to stderr or to an in-memory ring that `doctor` reads.

**Every declared key is applied in this change.** A key that is accepted and then does nothing is indistinguishable from a bug: the acknowledgement would have to report it `ignored` while the host believes it owns that fact. `logging` and `bytecode` are therefore implemented rather than reserved — both mechanisms already exist in CPython (`logging`, `sys.dont_write_bytecode`, `sys.pycache_prefix`, available since 3.8, so all supported Blenders), and the work is wiring plus one test per key.

The manifest excludes `__pycache__/` and `*.pyc`, and applying a session never deletes anything under the package root. `bytecode.write=false` stops new caches; caches written by earlier versions stay, because CPython validates them against the source's mtime and size, so a cache can only be used when the source it describes is still the source on disk. No purge key is offered: recursive deletion inside a user's install directory (possibly shared by several Blender versions, possibly mid-upgrade) is not worth removing files that cannot cause stale code to run.

Alternative kept on record: send only `runtime` today. Rejected because the same channel is needed for `engine`/`capture` (the pause-safe path cannot see per-call parameters) and because a second bump later costs every user another reinstall.

Explicitly out of scope for the channel: per-call parameters (resolution, frames, camera, samples), host-only policy (ports, exe path, instance selection), anything that executes code or names a callable. The channel carries declared values with defaults, never commands.

### D10 — The addon does not ship the Python tree

Considered: bundle `py/` into `extension/dsh_blender_bridge.zip` so the addon is self-sufficient with no protocol change. Rejected: the tree's contract is with the **host** (239 ops, dispatch keys, receipt fields), so an addon-carried copy would lag behind the host's catalog while the host keeps its own copy for headless — two copies, two versions, and the older one serving the pause-safe path.

Considered: an addon preference field for the root. Rejected: turns a correctness invariant into user configuration and leaves `doctor` unable to verify it.

### D11 — Protocol 13 policy

`ADDON_PROTOCOL_VERSION` becomes 13, addon 2.1.0. The host keeps rejecting a mismatched protocol (that is the mechanism that prevents a 2.0 addon from silently receiving a `session` block it cannot apply), and the existing `UPGRADE_FIX` already tells the user to reinstall.

After this change, adding a session key or a capability is a code change on both sides with no version bump; the next bump is reserved for a genuine wire incompatibility.

### D12 — Five slices, each removing the old path

1. Root handshake + import + `K.api` + `preload` addresses (validate on `render.view` only).
2. `view.py` → `view/` package; delete the `view_host_impl` wiring.
3. `kit` / `geo` / `_paths_live` out of the TypeScript strings; `env` block wired.
4. Remaining 14 facades and 27 single-file modules converted; then delete `_facade.py`, the injection layer and `MODULE_ATTR`.
5. Session channel breadth (`engine`, `capture`, `timeouts`, `logging`, `bytecode`, `diagnostics`) + protocol 13 + addon 2.1.0 + `doctor` rendering.

Each slice is a separate commit and leaves the tree green; a slice may be reverted without unpicking the previous one except where it shares a deleted file, which is why slice 4 (the deletion) comes last.

## Risks / Trade-offs

- **`sys.path` pollution / shadowing** → the package is renamed to `dsh_runtime`, the root is inserted once per session and only if absent, and a contract test asserts a single insertion.
- **Stale `sys.modules` after Blender's "Reload Scripts"** → `K.reload()` is the only supported path; the manifest/version comparison surfaces a mismatch instead of serving mixed modules.
- **`__pycache__` written back into an installed plugin directory** → `bytecode.write=false` by default for installed trees, and the directory is already gitignored.
- **Long first import over a UNC root (WSL + Windows Blender)** → the handshake reports the measured import time; `timeouts.handshake_ms` is session-owned. A slow root is visible at connect instead of appearing as a timeout during a capture.
- **Import cycles that only appear at call time** → module-level graph must stay acyclic (`check:python-imports`); function-local imports are allowed with a comment, and a cycle still fails loudly naming both modules.
- **The session channel grows into a second configuration system** → only declared values with defaults, host validates first, addon never writes back, no callables, and `doctor` prints applied/failed per key so an unread key is visible rather than silent.
- **Python logging pollutes tool results** → the sink is stderr or an in-memory ring, never stdout, because `execute_code` captures stdout into the payload the model reads.
- **Every user must reinstall the addon** → unavoidable and already the established mechanism; the handshake error carries the instruction, MIGRATIONS records it, and the change is one bump rather than one per feature.
- **`K.api()` errors are less discoverable than attributes** → the message keeps the "which modules are available" list that made the current `__getattr__` useful, and a contract test pins that text.

## Migration Plan

- Slices 1–5 land in order on the working branch, each with its own tests and gates; `tools/counts` stay constant except `protocol` and the addon version.
- Rollback is per slice: slice 5 (protocol) can be reverted alone because slices 1–4 do not depend on the session block beyond `runtime`.
- Users: reinstall the addon (2.1.0 / protocol 13); documents, recipes and MIGRATIONS list the renamed surfaces (`K.dsh_*_api` → `K.api(addr)`, `preload="qc"` → `preload="render.qc"`, `import runtime.py.*` → `import dsh_runtime.py.*`).

## Open Questions

- UNC first-import latency on a real WSL host driving Windows Blender: no measurement yet. It only affects `timeouts.handshake_ms` defaults, not the design.
- Whether the manifest should cover only the entry modules or every `.py` file. Entry modules are enough to detect a half-updated tree; hashing all files costs a full directory walk at connect. Either way `__pycache__/` and `*.pyc` are excluded.
- Whether `capture` defaults should also be overridable per call once the session owns them. Nothing in the spec depends on the answer; per-call override can be added additively.
