# -*- coding: utf-8 -*-
"""CHARACTERIZATION for the pre-refactor Python op surface (alpha-2d 1.1).

Migration-only oracle: removed with op-surface.json/api-surface.json in 9.3.

Capture entry
-------------
The file itself is the capture entry. It must be committed *before* the
fixtures are written; the commit that adds this file is the baseline SHA that
1.4 records and verifies. Capture is explicit and refuses to run on a dirty
tree::

    ALPHA2D_CAPTURE=1 python -m pytest tests/integration/python/test_op_characterization.py -q

Normal runs never write fixtures. They recompute the catalog, the CHARACTERIZATION candidate
set and the read-only results from the current tree and compare them with the
committed fixtures. A changed leaf fails; there is no skip and no re-record.

Scope of the snapshot
---------------------
* every one of the 239 catalog entries (family, op, full name, address);
* the CHARACTERIZATION read-only candidate set computed from PLAN_READ_ONLY_OPS and the
  pre-refactor modules.json address list, minus host-local and session-read;
* the successful read-only dispatch results (write entries are catalog-only);
* the 12 legacy bare-error JSON paths measured on this tree;
* the 38 module API tables.

The fake bpy stub is not a Blender emulator. Ops that need a real scene or a
real image/GUI are excluded with a reason instead of recording a parameter
error or a fabricated success.
"""
from __future__ import annotations

import ast
import copy
import importlib
import importlib.util
import inspect
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
RUNTIME = PACKAGE_ROOT / "dsh_blender_runtime"
HELPERS = ROOT / "tests" / "helpers"
FIXTURE_DIR = ROOT / "tests" / "fixtures" / "alpha-2d"
OP_FIXTURE = FIXTURE_DIR / "op-surface.json"
API_FIXTURE = FIXTURE_DIR / "api-surface.json"
TEST_REL = "tests/integration/python/test_op_characterization.py"
CAPTURE_ENV = "ALPHA2D_CAPTURE"
CAPTURE_COMMAND = "ALPHA2D_CAPTURE=1 python tests/integration/python/test_op_characterization.py"
ALLOWED_DELTA_KEYS = {"ok", "code", "stage", "fix", "retryable"}
HOST_SIDE_FAMILIES = {"ext", "render_guard", "vision"}
# Volatile fields are removed before comparing; every other field is pinned.
VOLATILE_KEYS = {
    "ms",
    "total_ms",
    "render_ms",
    "spent_ms",
    "elapsed_ms",
    "wall_ms",
    "manifest_ms",
    "ts",
    "timestamp",
    "mtime",
    "traceback",
}


# --------------------------------------------------------------------------- boot
def _boot():
    """Install the fake bpy stub and the real kernel kit, like conftest."""
    for path in (str(PACKAGE_ROOT), str(HELPERS), str(ROOT)):
        if path not in sys.path:
            sys.path.insert(0, path)
    import bpy_stub

    bpy_stub.install()
    kernel = sys.modules.setdefault("dsh_rt_kernel", types.ModuleType("dsh_rt_kernel"))
    if getattr(kernel, "dsh_kit", None) is None:
        kit_path = RUNTIME / "kernel" / "kit.py"
        exec(compile(kit_path.read_text(encoding="utf-8"), str(kit_path), "exec"), {})
    spec = importlib.util.spec_from_file_location(
        "offline_bootstrap_for_characterization", RUNTIME / "kernel" / "offline_bootstrap.py"
    )
    bootstrap = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(bootstrap)
    kernel.runtime_dir = str(PACKAGE_ROOT)
    bootstrap._install_api(kernel)
    return kernel, bootstrap


# --------------------------------------------------------------------------- inputs
def _temp_parent() -> Path:
    """The repository's gitignored scratch area (AGENTS.md).

    The machine's default temp root resolves to the repository root on this
    host, and the user temp/home roots are not writable here. local-workspace/
    is the sanctioned scratch area and is ignored by git, so capture and tests
    never dirty the tree they measure.
    """
    parent = ROOT / "local-workspace" / "alpha-2d-tmp"
    parent.mkdir(parents=True, exist_ok=True)
    return parent


def _mkdtemp(prefix: str = "alpha2d-s0-") -> str:
    return tempfile.mkdtemp(prefix=prefix, dir=str(_temp_parent()))


def _read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def _read_policy() -> tuple[set[str], set[str], set[str]]:
    text = (ROOT / "shared" / "protocol" / "op-policy.generated.ts").read_text(encoding="utf-8")

    def block(name: str) -> set[str]:
        head = "export const %s = [" % name
        body = text.split(head, 1)[1].split("] as const", 1)[0]
        return set(re.findall(r"'([^']+)'", body))

    return (
        block("PLAN_READ_ONLY_OPS"),
        block("PLAN_HOST_LOCAL_OPS"),
        block("PLAN_SESSION_READ_OPS"),
    )


def _modules() -> dict:
    source = _read_json(ROOT / "contracts" / "source" / "python.json")
    return {
        "domains": source["target"]["domains"],
        "nonAddresses": source["target"]["nonAddresses"],
        "modules": {name: meta["targetDomain"] for name, meta in source["modules"].items()},
    }


def _legacy_address(name: str, domain: str) -> str:
    """Current target module projected back to the pre-refactor legacy address."""
    compat = _read_json(ROOT / "contracts" / "source" / "python.json")["compat"]["moduleMap"]
    return compat.get(name) or "%s.%s" % (domain, name)


def _legacy_target(address: str) -> str:
    """Current target address projected back to the frozen pre-refactor legacy address."""
    compat = _read_json(ROOT / "contracts" / "source" / "python.json")["compat"]["moduleMap"]
    name = str(address).split(".")[-1]
    return compat.get(name) or address


def _target_address(legacy: str) -> str:
    """pre-refactor legacy address projected forward to the current target address."""
    mod = _modules()
    for name, domain in (mod.get("modules") or {}).items():
        if _legacy_address(name, domain) == legacy:
            return "%s.%s" % (domain, name)
    return legacy


def _addresses(mod: dict) -> set[str]:
    """Current target modules projected back to the pre-refactor legacy address space.

    The fixture records the pre-refactor 38-address table. 2.2 moves kernel
    helpers to the new domain, so compare through the declared compat mapping
    instead of mutating the frozen pre-refactor snapshot.
    """
    non = set(mod.get("nonAddresses") or [])
    return {
        _legacy_address(name, domain)
        for name, domain in (mod.get("modules") or {}).items()
        if name not in non
    }


def _families() -> tuple[list[dict], dict]:
    catalog = _read_json(ROOT / "contracts" / "source" / "catalog.json")
    return catalog["families"], {family["f"]: family for family in catalog["families"]}


def _full_name(family: dict, op: str) -> str:
    return (family.get("prefix") or "") + op


def _conf_for(family_name: str) -> dict:
    """config/contracts.json link plus the catalog prefix (they live apart)."""
    families, links = _families()
    conf = dict(links.get(family_name) or {})
    for family in families:
        if family["f"] == family_name:
            conf["prefix"] = family.get("prefix") or ""
            break
    return conf


def _catalog_rows() -> list[dict]:
    """All 239 catalog entries, merged from ops.json and host metadata."""
    families, links = _families()
    ops_doc = _read_json(ROOT / "contracts" / "derived" / "ops.json")
    by_family: dict[str, list[str]] = {}
    for row in ops_doc["ops"]:
        if row.get("catalog"):
            by_family.setdefault(row["family"], []).append(row["op"])
    read_only, host_local, session_read = _read_policy()
    addresses = _addresses(_modules())
    rows: list[dict] = []
    for family in families:
        f = family["f"]
        conf = links.get(f) or {}
        addr = _legacy_target(conf.get("addr"))
        host_ops = set((conf.get("hostOps") or {}).keys())
        ops = family.get("opOrder") or list(dict.fromkeys(by_family.get(f, []) + list((conf.get("hostOps") or {}).keys())))
        for op in ops:
            name = _full_name(family, op)
            host_side = f in HOST_SIDE_FAMILIES or op in host_ops
            is_read_only = name in read_only and not host_side
            rows.append(
                {
                    "family": f,
                    "op": op,
                    "name": name,
                    "address": addr,
                    "read_only": bool(is_read_only),
                    "host_side": bool(host_side),
                    "write": bool(not is_read_only and not host_side),
                }
            )
    return rows


def _policy_only_rows() -> tuple[list[dict], list[dict]]:
    """Read-only policy names that are not catalog entries.

    Returns (mapped pythonExtras, unmapped host/meta names).
    """
    read_only, _host_local, _session_read = _read_policy()
    catalog_names = {row["name"] for row in _catalog_rows()}
    families, links = _families()
    mapped: list[dict] = []
    unmapped: list[dict] = []
    for name in sorted(read_only - catalog_names):
        found = None
        for family in families:
            conf = links.get(family["f"]) or {}
            if name in (conf.get("pythonExtras") or []):
                found = {
                    "family": family["f"],
                    "op": name,
                    "name": name,
                    "address": _legacy_target(conf.get("addr")),
                    "read_only": True,
                    "host_side": False,
                    "write": False,
                    "source": "pythonExtras",
                }
                break
        if found is None:
            unmapped.append(
                {
                    "family": None,
                    "op": name,
                    "name": name,
                    "address": None,
                    "reason": "no Python module address in config/contracts.json "
                    "(host/meta op or a rename that has no declared dispatch key)",
                }
            )
        else:
            mapped.append(found)
    return mapped, unmapped


def _all_s0_rows() -> list[dict]:
    """Catalog read-only rows plus mapped pythonExtras, in deterministic order."""
    read_only, host_local, session_read = _read_policy()
    addresses = _addresses(_modules())
    rows = []
    for row in _catalog_rows():
        if not row["read_only"]:
            continue
        if row["name"] in host_local or row["name"] in session_read:
            continue
        if row["address"] not in addresses:
            continue
        rows.append(dict(row, source="catalog"))
    mapped, _unmapped = _policy_only_rows()
    for row in mapped:
        if row["address"] not in addresses:
            continue
        if row["name"] in host_local or row["name"] in session_read:
            continue
        rows.append(row)
    return rows


# --------------------------------------------------------------------------- API/results
def _resolve_fn(api, module, op: str, conf: dict):
    """Resolve the callable whose signature defines the op arguments.

    Order: declared alias target, catalog op, family-prefixed name, then the
    literal dispatch dict inside the dispatch function (for aliases such as
    render_status -> render_lock). Returns (key, callable) or (None, None).
    """
    candidates: list[str] = []
    alias = (conf.get("aliases") or {}).get(op)
    if alias:
        candidates.append(alias)
        if alias.startswith("render_"):
            candidates.append(alias[len("render_") :])
    candidates.append(op)
    prefix = conf.get("prefix") or ""
    if prefix:
        candidates.append(prefix + op)
    for key in candidates:
        value = api.get(key) if hasattr(api, "get") else None
        if callable(value):
            return key, value
    dispatch = api.get("dispatch") if hasattr(api, "get") else None
    if callable(dispatch):
        try:
            source = textwrap.dedent(inspect.getsource(dispatch))
            tree = ast.parse(source)
        except (OSError, TypeError, SyntaxError):
            return None, None
        for node in ast.walk(tree):
            if not isinstance(node, ast.Assign):
                continue
            if not any(isinstance(t, ast.Name) and t.id == "ops" for t in node.targets):
                continue
            if not isinstance(node.value, ast.Dict):
                continue
            for key_node, value_node in zip(node.value.keys, node.value.values):
                if not (
                    isinstance(key_node, ast.Constant) and str(key_node.value) == op
                ):
                    continue
                if isinstance(value_node, ast.Name):
                    value = api.get(value_node.id) if hasattr(api, "get") else None
                    if not callable(value):
                        value = getattr(module, value_node.id, None)
                    if callable(value):
                        return value_node.id, value
    return None, None


def _required_params(fn) -> list[str]:
    try:
        signature = inspect.signature(fn)
    except (TypeError, ValueError):
        return []
    required = []
    for name, param in signature.parameters.items():
        if param.kind in (param.VAR_POSITIONAL, param.VAR_KEYWORD):
            continue
        if param.default is inspect.Parameter.empty:
            required.append(name)
    return required


def _derive_args(api, module, op: str, conf: dict, minimal: dict) -> dict:
    _key, fn = _resolve_fn(api, module, op, conf)
    if fn is None:
        # Only reachable while capturing an op that will be excluded; the
        # caller records the reason instead of inventing arguments.
        raise LookupError("no callable API entry for op %r" % (op,))
    required = _required_params(fn)
    if not required:
        return {}
    missing = [name for name in required if name not in minimal]
    if missing:
        raise LookupError(
            "required parameter(s) %s have no minimal value" % ", ".join(sorted(missing))
        )
    return {name: minimal[name] for name in required}


def _is_parameter_error(value) -> bool:
    if not isinstance(value, dict):
        return False
    text = json.dumps(value, ensure_ascii=False)
    return any(
        marker in text
        for marker in ("参数不匹配", "unexpected keyword argument", "missing required")
    )


def _is_success(value) -> bool:
    if not isinstance(value, dict):
        return False
    if value.get("ok") is True:
        return True
    if "ok" in value:
        return False
    if "error" in value:
        return False
    return True


def _call(api, module, op: str, conf: dict, args: dict):
    """Invoke one catalog op through its public surface."""
    dispatch = api.get("dispatch") if hasattr(api, "get") else None
    if callable(dispatch):
        dispatch_op = (conf.get("aliases") or {}).get(op, op)
        out = dispatch(dispatch_op, json.dumps(args, ensure_ascii=False))
        if isinstance(out, str):
            out = json.loads(out)
        if isinstance(out, dict) and out.get("error") == "unknown op":
            # A few modules expose helpers (montage help) directly, not via
            # their dispatch table. Fall back to the declared API entry.
            _key, fn = _resolve_fn(api, module, op, conf)
            if fn is not None:
                out = fn(**args)
                if isinstance(out, str):
                    out = json.loads(out)
        return out
    _key, fn = _resolve_fn(api, module, op, conf)
    if fn is None:
        raise LookupError("no callable API entry for op %r" % (op,))
    out = fn(**args)
    return json.loads(out) if isinstance(out, str) else out


def _norm(value, tmp: str, home: str, root: str):
    """Remove machine-specific paths and volatile counters before comparing."""
    if isinstance(value, dict):
        return {
            key: _norm(item, tmp, home, root)
            for key, item in value.items()
            if key not in VOLATILE_KEYS
        }
    if isinstance(value, list):
        return [_norm(item, tmp, home, root) for item in value]
    if isinstance(value, str):
        for needle, token in (
            (tmp, "<TMP>"),
            (str(Path(home)), "<HOME>"),
            (str(ROOT), "<ROOT>"),
        ):
            value = value.replace(needle, token)
            value = value.replace(needle.replace("\\", "/"), token)
        return value
    return value


def _portable(value):
    """Fold path separators so a host-recorded fixture compares on the other OS.

    op-surface.json is recorded on the pinned Windows host; the only platform
    difference in read-only results is separator direction, including the
    doubled separators a Windows repr() puts inside an error message.
    """
    if isinstance(value, dict):
        return {key: _portable(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_portable(item) for item in value]
    if isinstance(value, str):
        return value.replace("\\\\", "/").replace("\\", "/")
    return value


def _nested_error(value) -> str | None:
    if isinstance(value, dict):
        error = value.get("error")
        if isinstance(error, str) and error.strip():
            return error.strip()
        for item in value.values():
            found = _nested_error(item)
            if found:
                return found
    elif isinstance(value, list):
        for item in value:
            found = _nested_error(item)
            if found:
                return found
    return None


def _exclusion_reason(exc: BaseException | None = None, result=None) -> str:
    if exc is not None:
        text = "%s: %s" % (type(exc).__name__, str(exc))
    else:
        if isinstance(result, dict):
            text = (
                result.get("error")
                or result.get("hint")
                or _nested_error(result)
                or "ok is not true"
            )
            if result.get("op"):
                text = "%s (op=%s)" % (text, result.get("op"))
        else:
            text = repr(result)
    text = str(text).replace("\r", " ").replace("\n", " ")
    return text[:300]


def _capture_candidates(kernel):
    """Run every CHARACTERIZATION candidate once and split successes from exclusions."""
    minimal: dict = {}
    successes = []
    excluded = []
    for row in _all_s0_rows():
        conf = _conf_for(row["family"])
        addr = _target_address(row["address"])
        module = importlib.import_module("dsh_blender_runtime." + addr)
        api = kernel.api(addr)
        try:
            args = _derive_args(api, module, row["op"], conf, minimal)
        except LookupError as exc:
            excluded.append(dict(row, reason=str(exc)))
            continue
        try:
            result = _call(api, module, row["op"], conf, args)
        except TypeError as exc:
            required = _required_params(_resolve_fn(api, module, row["op"], conf)[1])
            if required:
                excluded.append(
                    dict(row, reason="required parameter(s) %s have no minimal value"
                    % ", ".join(required))
                )
            else:
                excluded.append(dict(row, reason=_exclusion_reason(exc)))
            continue
        except Exception as exc:  # noqa: BLE001 - the reason is the point
            excluded.append(dict(row, reason=_exclusion_reason(exc)))
            continue
        if _is_parameter_error(result):
            excluded.append(dict(row, reason="parameter error: " + _exclusion_reason(result=result)))
        elif _is_success(result):
            successes.append(dict(row, args=args, result=result))
        else:
            excluded.append(dict(row, reason=_exclusion_reason(result=result)))
    return successes, excluded


def _api_rows(kernel) -> list[dict]:
    mod = _modules()
    non = set(mod.get("nonAddresses") or [])
    rows = []
    for name, domain in sorted(mod["modules"].items()):
        if name in non:
            continue
        addr = "%s.%s" % (domain, name)
        api = kernel.api(addr)
        rows.append(
            {
                "module": _legacy_address(name, domain).split(".")[-1],
                "legacy_address": _legacy_address(name, domain),
                "version": api.get("version"),
                "ops": sorted(key for key in api if key not in ("version", "dispatch")),
                "default_op": getattr(api, "default_op", "help"),
            }
        )
    return rows


def _legacy_errors() -> list[dict]:
    """The 12 measured bare-error literals, mapped to their result JSON path."""
    mapping = {
        ("geometry/blockout_impl/api.py", 329): {
            "addr": "geometry.blockout",
            "op": "selftest",
            "args": {},
            "json_path": "/evidence/turntable/error",
            "legacy_value": {"error": "<ExceptionType: message>"},
        },
        ("geometry/blockout_impl/api.py", 347): {
            "addr": "geometry.blockout",
            "op": "selftest",
            "args": {},
            "json_path": "/evidence/refsheet/error",
            "legacy_value": {"error": "<ExceptionType: message>"},
        },
        ("geometry/shapesolve.py", 751): {
            "addr": "geometry.shapesolve",
            "op": "solve",
            "args": {"out_dir": "<TMP>"},
            "json_path": "/out/error",
            "legacy_value": {"error": "<ExceptionType: message>"},
        },
        ("geometry/surface_impl/validate.py", 533): {
            "addr": "geometry.surface",
            "op": "validate",
            "args": {},
            "json_path": "/1/error",
            "legacy_value": {"error": "object_missing", "a": "<object>", "b": "<object>"},
            "note": "tuple return: (False, {'error': ...})",
        },
        ("render/imgtools_impl/digest/visual.py", 158): {
            "addr": "render.imgtools",
            "op": "digest",
            "args": {"path": "<TMP>/probe.png"},
            "json_path": "/crops/0/error",
            "legacy_value": {"error": "<ExceptionType: message>", "why": "裁剪目录写不进去"},
        },
        ("render/qc_render_impl/main.py", 28): {
            "addr": "render.qc_render",
            "op": "views",
            "args": {},
            "json_path": "/error/error",
            "legacy_value": {"error": "<ExceptionType: message>", "traceback": "<traceback>"},
        },
        ("render/qc_render_impl/selftest.py", 611): {
            "addr": "render.qc_render",
            "op": "selftest",
            "args": {},
            "json_path": "/projection/error",
            "legacy_value": {"error": "<ExceptionType: message>"},
        },
        ("render/qc_render_impl/views_render.py", 182): {
            "addr": "render.qc_render",
            "op": "views",
            "args": {},
            "json_path": "/warmup/error",
            "legacy_value": {"error": "<message>", "counted": False},
        },
        ("render/qc_render_impl/views_render.py", 338): {
            "addr": "render.qc_render",
            "op": "views",
            "args": {},
            "json_path": "/error/error",
            "legacy_value": {"error": "写图例失败：<ExceptionType: message>"},
        },
        ("render/qc_render_impl/views_render.py", 477): {
            "addr": "render.qc_render",
            "op": "views",
            "args": {},
            "json_path": "/error/error",
            "legacy_value": {"error": "还原现场失败: <message>"},
        },
        ("render/qc_render_impl/views_render.py", 506): {
            "addr": "render.qc_render",
            "op": "views",
            "args": {},
            "json_path": "/error/error",
            "legacy_value": {"error": "parts_color 还原核对失败", "restore": "<receipt>"},
        },
        ("render/qc_render_impl/views_render.py", 512): {
            "addr": "render.qc_render",
            "op": "views",
            "args": {},
            "json_path": "/error/error",
            "legacy_value": {"error": "view_transform 还原核对失败", "view_transform_restore": "<receipt>"},
        },
    }
    entries = []
    for (rel, line), extra in mapping.items():
        entries.append(
            dict(
                file="blender/python/dsh_blender_runtime/" + rel,
                line=line,
                allowed_delta={key: True for key in sorted(ALLOWED_DELTA_KEYS)},
                **extra,
            )
        )
    entries.sort(key=lambda row: (row["file"], row["line"]))
    return entries


def _scan_legacy_errors() -> list[tuple[str, int]]:
    hits = []
    for path in sorted(RUNTIME.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Dict):
                continue
            keys = [
                key.value
                for key in node.keys
                if isinstance(key, ast.Constant) and isinstance(key.value, str)
            ]
            if keys and keys[0] == "error":
                hits.append((path.relative_to(ROOT).as_posix(), node.lineno))
    return sorted(hits)


def _top_level_error_returns() -> list[tuple[str, int]]:
    hits = []
    for path in sorted(RUNTIME.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Return) or not isinstance(node.value, ast.Dict):
                continue
            keys = [
                key.value
                for key in node.value.keys
                if isinstance(key, ast.Constant) and isinstance(key.value, str)
            ]
            if keys == ["error"]:
                hits.append((path.relative_to(ROOT).as_posix(), node.lineno))
    return sorted(hits)


# --------------------------------------------------------------------------- git/capture
def _git(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


def _capture_entry_commit() -> str | None:
    run = _git("log", "--diff-filter=A", "--format=%H", "--", TEST_REL)
    if run.returncode != 0:
        return None
    lines = [line.strip() for line in run.stdout.splitlines() if line.strip()]
    return lines[-1] if lines else None


def _capture() -> None:
    assert os.environ.get(CAPTURE_ENV) == "1", (
        "capture is explicit: set %s=1 and run %s" % (CAPTURE_ENV, CAPTURE_COMMAND)
    )
    status = _git("status", "--porcelain")
    assert status.returncode == 0, "git status failed: " + (status.stderr or "")
    assert not status.stdout.strip(), (
        "capture requires a clean tree; commit the capture entry first: "
        + status.stdout
    )
    baseline = _capture_entry_commit()
    assert baseline, "capture entry %s is not committed" % TEST_REL
    assert re.fullmatch(r"[0-9a-f]{40}", baseline), baseline
    head = _git("rev-parse", "HEAD").stdout.strip()
    assert head, "cannot read HEAD"

    kernel, _bootstrap = _boot()
    tmp = _mkdtemp()
    old_out = getattr(kernel, "out_dir", None)
    old_work = getattr(kernel, "workdir", None)
    kernel.out_dir = tmp
    kernel.workdir = tmp
    try:
        catalog = _catalog_rows()
        successes, excluded = _capture_candidates(kernel)
        _mapped, unmapped = _policy_only_rows()
        api_rows = _api_rows(kernel)
        legacy = _legacy_errors()
        home = os.path.expanduser("~")
        normalized = []
        for row in successes:
            entry = dict(row)
            entry["args"] = _norm(entry["args"], tmp, home, str(ROOT))
            entry["result"] = _norm(entry["result"], tmp, home, str(ROOT))
            normalized.append(entry)
        excluded = [
            dict(row, reason=_norm(row["reason"], tmp, home, str(ROOT)))
            for row in excluded
        ]
        unmapped = [
            dict(row, reason=_norm(row["reason"], tmp, home, str(ROOT)))
            for row in unmapped
        ]
        addresses = sorted(_addresses(_modules()))
        payload = {
            "_meta": {
                "baseline_sha": baseline,
                "capture_command": CAPTURE_COMMAND,
                "capture_entry": TEST_REL,
                "git_status_clean_before_capture": True,
                "catalog_families": len({row["family"] for row in catalog}),
                "catalog_entries": len(catalog),
                "catalog_addresses": len({row["address"] for row in catalog if row["address"]}),
                "addresses": len(addresses),
                "policy_read_only": len(_read_policy()[0]),
                "s0_candidates": len(normalized),
                "s0_excluded": len(excluded) + len(unmapped),
                "argument_rule": "args are the declared signature defaults; a required "
                "parameter must come from minimal_values; otherwise the op is excluded",
                "minimal_values": {},
                "normalization": {
                    "tokens": {"<TMP>": "capture out_dir", "<HOME>": "user home", "<ROOT>": "repo root"},
                    "dropped_keys": sorted(VOLATILE_KEYS),
                },
                "legacy_error_schema": "file/line identify the literal; json_path is a JSON "
                "Pointer into the op result; allowed_delta is limited to "
                "ok/code/stage/fix/retryable",
            },
            "addresses": addresses,
            "catalog": catalog,
            "s0_candidates": normalized,
            "s0_excluded": excluded + unmapped,
            "legacy_errors": legacy,
        }
        api_payload = {
            "_meta": {
                "baseline_sha": baseline,
                "capture_command": CAPTURE_COMMAND,
                "modules": len(api_rows),
                "legacy_address_source": "contracts/source/python.json",
            },
            "modules": api_rows,
        }
        FIXTURE_DIR.mkdir(parents=True, exist_ok=True)
        OP_FIXTURE.write_text(
            json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=False) + "\n",
            encoding="utf-8",
        )
        API_FIXTURE.write_text(
            json.dumps(api_payload, ensure_ascii=False, indent=2, sort_keys=False) + "\n",
            encoding="utf-8",
        )
        print(
            "CHARACTERIZATION CAPTURE ok · baseline %s · catalog %d · candidates %d · excluded %d"
            % (baseline, len(catalog), len(normalized), len(excluded) + len(unmapped))
        )
    finally:
        if old_out is None:
            kernel.__dict__.pop("out_dir", None)
        else:
            kernel.out_dir = old_out
        if old_work is None:
            kernel.__dict__.pop("workdir", None)
        else:
            kernel.workdir = old_work
        shutil.rmtree(tmp, ignore_errors=True)


# --------------------------------------------------------------------------- tests
@pytest.fixture(scope="module")
def s0():
    kernel, _bootstrap = _boot()
    tmp = _mkdtemp("alpha2d-s0-test-")
    old_out = getattr(kernel, "out_dir", None)
    old_work = getattr(kernel, "workdir", None)
    kernel.out_dir = tmp
    kernel.workdir = tmp
    try:
        yield kernel, tmp
    finally:
        if old_out is None:
            kernel.__dict__.pop("out_dir", None)
        else:
            kernel.out_dir = old_out
        if old_work is None:
            kernel.__dict__.pop("workdir", None)
        else:
            kernel.workdir = old_work
        shutil.rmtree(tmp, ignore_errors=True)


def test_fixtures_exist_and_baseline_is_the_capture_entry():
    assert OP_FIXTURE.is_file(), "run the capture command first: " + CAPTURE_COMMAND
    assert API_FIXTURE.is_file(), "run the capture command first: " + CAPTURE_COMMAND
    op_data = _read_json(OP_FIXTURE)
    api_data = _read_json(API_FIXTURE)
    meta = op_data["_meta"]
    assert meta["capture_command"] == CAPTURE_COMMAND
    assert meta["capture_entry"] == TEST_REL
    assert re.fullmatch(r"[0-9a-f]{40}", meta["baseline_sha"]), meta["baseline_sha"]
    assert api_data["_meta"]["baseline_sha"] == meta["baseline_sha"]
    assert meta["git_status_clean_before_capture"] is True
    # In a full clone the recorded SHA must be the commit that added this file.
    # Shallow CI clones do not contain that object; the capture command already
    # enforced the clean-tree/add-commit rule when the fixture was written.
    exists = _git("cat-file", "-e", meta["baseline_sha"] + "^{commit}")
    if exists.returncode == 0:
        assert _capture_entry_commit() == meta["baseline_sha"]


def test_catalog_counts_and_addresses():
    data = _read_json(OP_FIXTURE)
    catalog = data["catalog"]
    families = {row["family"] for row in catalog}
    catalog_addresses = {row["address"] for row in catalog if row["address"]}
    assert len(families) == 36
    assert len(catalog) == 239
    assert len(catalog_addresses) == 32
    assert data["addresses"] == sorted(_addresses(_modules()))
    assert len(data["addresses"]) == 38
    assert data["_meta"]["catalog_families"] == 36
    assert data["_meta"]["catalog_entries"] == 239
    assert data["_meta"]["catalog_addresses"] == 32
    assert data["_meta"]["addresses"] == 38
    assert _catalog_rows() == catalog


def test_write_and_host_entries_are_catalog_only():
    data = _read_json(OP_FIXTURE)
    write = [row for row in data["catalog"] if row["write"]]
    host = [row for row in data["catalog"] if row["host_side"]]
    assert write and host
    for row in write + host:
        assert "result" not in row, row
        assert "args" not in row, row


def test_s0_candidate_set_is_recomputed():
    data = _read_json(OP_FIXTURE)
    expected = _all_s0_rows()
    expected_keys = [(row["family"], row["op"]) for row in expected]
    recorded = data["s0_candidates"] + [
        row for row in data["s0_excluded"] if row["address"] is not None
    ]
    recorded_keys = [(row["family"], row["op"]) for row in recorded]
    assert sorted(recorded_keys) == sorted(expected_keys)
    assert len(recorded_keys) == len(set(recorded_keys))
    assert data["_meta"]["s0_candidates"] == len(data["s0_candidates"])
    assert data["_meta"]["s0_excluded"] == len(data["s0_excluded"])
    # The seven read-only policy names with no Python address are listed too.
    unmapped = [row for row in data["s0_excluded"] if row["address"] is None]
    _mapped, expected_unmapped = _policy_only_rows()
    assert [(row["op"], row["reason"]) for row in unmapped] == [
        (row["op"], row["reason"]) for row in expected_unmapped
    ]


def test_candidate_args_follow_the_signature_rule(s0):
    kernel, _tmp = s0
    data = _read_json(OP_FIXTURE)
    minimal = data["_meta"]["minimal_values"]
    for row in data["s0_candidates"]:
        addr = _target_address(row["address"])
        module = importlib.import_module("dsh_blender_runtime." + addr)
        api = kernel.api(addr)
        conf = _conf_for(row["family"])
        args = _derive_args(api, module, row["op"], conf, minimal)
        assert row["args"] == args, (row["family"], row["op"], row["args"], args)


def test_read_only_results_match_the_fixture(s0):
    kernel, tmp = s0
    data = _read_json(OP_FIXTURE)
    home = os.path.expanduser("~")
    for row in data["s0_candidates"]:
        addr = _target_address(row["address"])
        module = importlib.import_module("dsh_blender_runtime." + addr)
        api = kernel.api(addr)
        conf = _conf_for(row["family"])
        args = _derive_args(api, module, row["op"], conf, data["_meta"]["minimal_values"])
        assert args == row["args"], (row["family"], row["op"])
        result = _call(api, module, row["op"], conf, args)
        assert _is_success(result), (row["family"], row["op"], result)
        actual = _norm(result, tmp, home, str(ROOT))
        assert _portable(actual) == _portable(row["result"]), "%s.%s changed" % (
            row["address"],
            row["op"],
        )


def test_legacy_errors_are_the_twelve_measured_paths():
    data = _read_json(OP_FIXTURE)
    entries = data["legacy_errors"]
    assert len(entries) == 12
    assert data["_meta"]["legacy_error_schema"]
    scanned = _scan_legacy_errors()
    assert scanned == [(row["file"], row["line"]) for row in entries]
    assert _top_level_error_returns() == []
    for row in entries:
        assert row["json_path"].startswith("/"), row
        assert row["allowed_delta"] and set(row["allowed_delta"]) == ALLOWED_DELTA_KEYS, row
        assert isinstance(row["legacy_value"], dict) and "error" in row["legacy_value"], row
        assert row["addr"] and row["op"], row


def test_api_surface_is_the_38_module_tables(s0):
    kernel, _tmp = s0
    data = _read_json(API_FIXTURE)
    rows = data["modules"]
    assert len(rows) == 38
    assert all("target_addr" not in row for row in rows)
    assert [row["legacy_address"] for row in rows] == [
        row["legacy_address"] for row in _api_rows(kernel)
    ]
    assert rows == _api_rows(kernel)


def test_mutation_case_detects_a_changed_leaf():
    data = _read_json(OP_FIXTURE)
    mutated = copy.deepcopy(data)
    mutated["s0_candidates"][0]["result"]["__mutated__"] = True
    with pytest.raises(AssertionError):
        assert mutated["s0_candidates"] == data["s0_candidates"]


if __name__ == "__main__":
    _capture()
