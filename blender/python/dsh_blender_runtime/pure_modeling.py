# -*- coding: utf-8 -*-
"""Restricted pure-computation entry for the six pure modeling actions.

Launched by the host with a known Python interpreter and isolated flags::

    <python> -I -B <absolute path to this file>

Reads one UTF-8 JSON object ``{"op": <name>, "input": <object>}`` from stdin and
writes exactly one JSON object on stdout: the domain result of the existing
modeling adapter (payload and artifacts on success, the standard failure
envelope otherwise). It never imports bpy/bmesh, never starts Blender, never
touches a scene or network, never evaluates or imports user content, and only
loads the fixed geometry modules relative to this file.
"""
from __future__ import annotations

import json
import os
import sys

#: Hard budgets enforced before/after the pure computation.
MAX_INPUT_BYTES = 512 * 1024
MAX_OUTPUT_BYTES = 8 * 1024 * 1024
MAX_MESH_VERTS = 32768
MAX_MESH_TRIS = 65536

SURFACE_OPS = (
    "modeling_surface_spec_normalize",
    "modeling_surface_mesh_data",
)
SHAPE_OPS = (
    "modeling_shape_plan",
    "modeling_shape_draft",
    "modeling_shape_draft_check",
    "modeling_shape_help",
)
ALL_OPS = SURFACE_OPS + SHAPE_OPS


class _Reject(Exception):
    def __init__(self, code, detail, op=""):
        super().__init__(detail)
        self.code = code
        self.detail = str(detail)
        self.op = op if isinstance(op, str) else ""


def _package_root():
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _ensure_package_path():
    root = _package_root()
    if root not in sys.path:
        sys.path.insert(0, root)


def _failure(op, code, detail):
    failure_code = code if code in ("invalid_params", "unsupported") else "unsupported"
    return {
        "ok": False,
        "committed": False,
        "complete": False,
        "op": op if isinstance(op, str) else "",
        "targets": [],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {
            "code": failure_code,
            "scene_changed": False,
            "recovery": "rejected_before_write",
        },
        "detail": str(detail)[:300],
    }


def _reject_constant(token):
    raise ValueError("non-finite JSON number %s" % token)


def _parse_bytes(raw):
    if not isinstance(raw, (bytes, bytearray)):
        raise _Reject("invalid_params", "input must be bytes")
    if len(raw) > MAX_INPUT_BYTES:
        raise _Reject("invalid_params", "input exceeds %d bytes" % MAX_INPUT_BYTES)
    if not bytes(raw).strip():
        raise _Reject("invalid_params", "empty input; expected one JSON object {op,input}")
    try:
        text = bytes(raw).decode("utf-8")
    except UnicodeDecodeError as exc:
        raise _Reject("invalid_params", "input must be UTF-8 JSON: %s" % str(exc)[:120])
    try:
        data = json.loads(text, parse_constant=_reject_constant)
    except (ValueError, TypeError) as exc:
        raise _Reject("invalid_params", "input is not valid JSON: %s" % str(exc)[:160])
    if not isinstance(data, dict):
        raise _Reject("invalid_params", "input must be a JSON object {op,input}")
    raw_op = data.get("op")
    op_hint = raw_op if isinstance(raw_op, str) else ""
    if set(data) != {"op", "input"}:
        raise _Reject("invalid_params", "input must contain exactly op and input", op_hint)
    if not isinstance(raw_op, str) or not raw_op.strip():
        raise _Reject("invalid_params", "op must be a non-empty string", op_hint)
    args = data.get("input")
    if not isinstance(args, dict):
        raise _Reject("invalid_params", "input must be a JSON object", raw_op)
    return raw_op, args


def _load_provider(kind):
    try:
        if kind == "surface":
            import dsh_blender_runtime.geometry.surface as legacy
        else:
            import dsh_blender_runtime.geometry.shapegen as legacy
    except ImportError as exc:
        raise _Reject("unsupported", "%s pure computation dependency missing: %s" % (kind, str(exc)[:160]))
    return legacy


def _dispatch(op, args):
    if op in SURFACE_OPS:
        provider = _load_provider("surface")
        from dsh_blender_runtime.modeling.adapters import surface as adapter

        return adapter.dispatch(op, args, trusted=provider)
    provider = _load_provider("shape")
    from dsh_blender_runtime.modeling.adapters import shape as adapter

    return adapter.dispatch_wire(op, args, trusted=provider)


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _precheck_mesh_budget(args):
    spec = args.get("spec") if isinstance(args, dict) else None
    tess = spec.get("tessellation") if isinstance(spec, dict) else None
    if not isinstance(tess, dict):
        return
    u, v = tess.get("u"), tess.get("v")
    if _is_number(u) and _is_number(v) and float(u) * float(v) > MAX_MESH_VERTS:
        product = int(float(u) * float(v))
        raise _Reject("invalid_params", "mesh budget exceeded: tessellation u*v=%d > %d vertices" % (product, MAX_MESH_VERTS))


def _enforce_result_budget(op, result):
    if not isinstance(result, dict):
        raise _Reject("unsupported", "adapter returned a non-object result")
    if result.get("ok") is not True or op != "modeling_surface_mesh_data":
        return result
    verts, tris = result.get("verts"), result.get("tris")
    valid_counts = all(isinstance(value, int) and not isinstance(value, bool) for value in (verts, tris))
    if not valid_counts:
        raise _Reject("unsupported", "adapter returned invalid mesh counts")
    if verts > MAX_MESH_VERTS or tris > MAX_MESH_TRIS:
        raise _Reject(
            "invalid_params",
            "mesh budget exceeded: verts=%d tris=%d (limits %d/%d)" % (verts, tris, MAX_MESH_VERTS, MAX_MESH_TRIS),
        )
    return result


def _serialize(result, enforce_budget=True):
    try:
        text = json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except (TypeError, ValueError) as exc:
        raise _Reject("unsupported", "result is not JSON serializable: %s" % str(exc)[:160])
    data = text.encode("utf-8")
    if enforce_budget and len(data) > MAX_OUTPUT_BYTES:
        raise _Reject("invalid_params", "output exceeds %d bytes" % MAX_OUTPUT_BYTES)
    return data


def run(raw):
    """Handle one raw UTF-8 request and return the encoded single JSON reply."""
    _ensure_package_path()
    op = ""
    try:
        op, args = _parse_bytes(raw)
        if op not in ALL_OPS:
            return _serialize(_failure(op, "unsupported", "unsupported pure modeling op: %s" % op[:80]), enforce_budget=False)
        if op == "modeling_surface_mesh_data":
            _precheck_mesh_budget(args)
        result = _enforce_result_budget(op, _dispatch(op, args))
        return _serialize(result)
    except _Reject as exc:
        op = exc.op or op
        return _serialize(_failure(op, exc.code, exc.detail), enforce_budget=False)
    except Exception as exc:
        detail = "pure modeling worker error: %s: %s" % (type(exc).__name__, str(exc)[:160])
        return _serialize(_failure(op, "unsupported", detail), enforce_budget=False)


def main():
    raw = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
    sys.stdout.buffer.write(run(raw) + b"\n")
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    sys.exit(main())
