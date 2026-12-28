# -*- coding: utf-8 -*-
"""Pure-computation adapters for the legacy surface spec and mesh formulas.

The mature pure algorithms live in the geometry application domain
(``surface_spec_normalize`` and ``surface_mesh_data``). The import-linter layer
contract puts ``modeling`` below the application domains, so this module never
imports that domain, bpy, bmesh or numpy. The owning domain injects the trusted
pure callables per call (``trusted=``) or through ``register_trusted``; missing
or malformed implementations fail closed with ``unsupported``.

Both actions are pure read-only computation: no session, no write lease, no
scene mutation, no observations and no resource revisions. Receipts keep the
unified modeling envelope with empty targets/affected, persistence null,
committed false and one content-addressed artifact reference.
"""
from collections.abc import Mapping
import hashlib
import json
import math

EFFECT = "read"
REQUIRES_SESSION = False
REQUIRES_WRITE_SCOPE = False
PERSISTENCE = ()
OP_SPEC_NORMALIZE = "modeling_surface_spec_normalize"
OP_MESH_DATA = "modeling_surface_mesh_data"
TRUSTED_FUNCTIONS = ("surface_spec_normalize", "surface_mesh_data")
OPERATIONS = {
    OP_SPEC_NORMALIZE: {
        "effect": "read",
        "requires_session": False,
        "requires_write_scope": False,
        "persistence": (),
        "trusted": ("surface_spec_normalize",),
        "summary": "校验并归一化纯计算曲面规格，返回规范与 spec_hash（不创建对象）",
    },
    OP_MESH_DATA: {
        "effect": "read",
        "requires_session": False,
        "requires_write_scope": False,
        "persistence": (),
        "trusted": TRUSTED_FUNCTIONS,
        "summary": "按既有纯曲面公式输出内存网格数据（毫米顶点、面索引、meta），不创建对象",
    },
}
_RESERVED = frozenset(
    (
        "ok",
        "committed",
        "complete",
        "op",
        "targets",
        "affected",
        "persistence",
        "observations",
        "artifacts",
        "failure",
        "detail",
    )
)
_HEX = frozenset("0123456789abcdef")
_REGISTERED = None


class _Reject(Exception):
    def __init__(self, code, message, details=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.details = dict(details or {})


def _json_ready(value):
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("non-finite number in pure result")
        return float(value)
    if isinstance(value, dict):
        return {str(key): _json_ready(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_ready(item) for item in value]
    tolist = getattr(value, "tolist", None)
    if callable(tolist):
        return _json_ready(tolist())
    item = getattr(value, "item", None)
    if callable(item):
        return _json_ready(item())
    raise TypeError("unsupported value in pure result: %s" % type(value).__name__)


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def _digest(value):
    return hashlib.sha256(_canonical(value).encode("utf-8")).hexdigest()


def _failure(op, code, detail=None, details=None):
    code = code if code in ("invalid_params", "unsupported") else "unsupported"
    result = {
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
            "code": code,
            "scene_changed": False,
            "recovery": "rejected_before_write",
        },
    }
    if detail:
        result["detail"] = str(detail)[:300]
    for key, value in (details or {}).items():
        if key not in _RESERVED:
            result[str(key)] = value
    return result


def _success(op, payload, artifact_id, reference):
    result = {
        "ok": True,
        "committed": False,
        "complete": True,
        "op": op,
        "targets": [],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [{"id": artifact_id, "kind": "artifact", "reference": reference}],
        "failure": None,
    }
    for key, value in payload.items():
        if key not in _RESERVED:
            result[str(key)] = value
    return result


def _provider_callable(name, trusted):
    source = _REGISTERED if trusted is None else trusted
    if source is None:
        raise _Reject("unsupported", "trusted surface implementation is not registered: " + name)
    if isinstance(source, Mapping):
        fn = source.get(name)
    else:
        fn = getattr(source, name, None)
    if not callable(fn):
        raise _Reject("unsupported", "trusted surface implementation is missing callable " + name)
    return fn


def register_trusted(provider):
    """Register trusted pure legacy callables supplied by the owning domain."""
    global _REGISTERED
    functions = {}
    for name in TRUSTED_FUNCTIONS:
        value = provider.get(name) if isinstance(provider, Mapping) else getattr(provider, name, None)
        if not callable(value):
            raise ValueError("trusted surface provider must expose callable " + name)
        functions[name] = value
    _REGISTERED = functions


def clear_trusted():
    """Remove the registered trusted provider (wiring rollback and test cleanup)."""
    global _REGISTERED
    _REGISTERED = None


def _spec_args(args):
    if not isinstance(args, dict) or set(args) != {"spec"}:
        raise _Reject("invalid_params", "arguments must be an object with exactly spec")
    spec = args["spec"]
    if not isinstance(spec, dict):
        raise _Reject("invalid_params", "spec must be a JSON object")
    return spec


def _hash_ok(value):
    return isinstance(value, str) and len(value) == 64 and all(ch in _HEX for ch in value)


def _normalize(spec, trusted):
    fn = _provider_callable("surface_spec_normalize", trusted)
    try:
        out = fn(spec)
    except Exception as exc:
        raise _Reject("unsupported", "trusted surface_spec_normalize failed: %s" % type(exc).__name__)
    if not isinstance(out, (tuple, list)) or len(out) != 2:
        raise _Reject("unsupported", "trusted surface_spec_normalize must return (norm, errors)")
    norm, errors = out
    if errors:
        if not isinstance(errors, (list, tuple)):
            raise _Reject("unsupported", "trusted surface_spec_normalize returned malformed errors")
        raise _Reject("invalid_params", "surface spec validation failed", {"errors": _json_ready(list(errors))})
    if not isinstance(norm, dict):
        raise _Reject("unsupported", "trusted surface_spec_normalize returned no normalized spec")
    return norm


def _normalized(spec, trusted):
    norm = _normalize(spec, trusted)
    safe = _json_ready(norm)
    spec_hash = safe.get("spec_hash") if isinstance(safe, dict) else None
    if not _hash_ok(spec_hash):
        raise _Reject("unsupported", "trusted surface_spec_normalize returned no spec_hash")
    return norm, safe, spec_hash


def _run_normalize(args, trusted):
    spec = _spec_args(args)
    _norm, safe, spec_hash = _normalized(spec, trusted)
    payload = {"spec": safe, "spec_hash": spec_hash, "kind": safe.get("kind")}
    return _success(OP_SPEC_NORMALIZE, payload, "surface-spec-" + spec_hash[:12], spec_hash)


def _run_mesh(args, trusted):
    spec = _spec_args(args)
    norm, safe, spec_hash = _normalized(spec, trusted)
    fn = _provider_callable("surface_mesh_data", trusted)
    try:
        raw = fn(norm)
    except (ValueError, TypeError) as exc:
        raise _Reject("invalid_params", "surface mesh generation rejected: %s" % str(exc)[:200])
    except Exception as exc:
        raise _Reject("unsupported", "trusted surface_mesh_data failed: %s" % type(exc).__name__)
    if not isinstance(raw, dict):
        raise _Reject("unsupported", "trusted surface_mesh_data must return a dict")
    data = _json_ready(raw)
    missing = [key for key in ("verts_mm", "faces", "meta", "verts", "tris") if key not in data]
    if missing:
        raise _Reject("unsupported", "trusted surface_mesh_data missing " + ",".join(missing))
    counts_ok = all(isinstance(data[key], int) and not isinstance(data[key], bool) for key in ("verts", "tris"))
    if not counts_ok:
        raise _Reject("unsupported", "trusted surface_mesh_data returned invalid counts")
    payload = {
        "spec": safe,
        "spec_hash": spec_hash,
        "kind": safe.get("kind"),
        "verts": data["verts"],
        "tris": data["tris"],
        "verts_mm": data["verts_mm"],
        "faces": data["faces"],
        "meta": data["meta"],
    }
    digest = _digest({key: payload[key] for key in ("spec_hash", "verts_mm", "faces", "meta")})
    return _success(OP_MESH_DATA, payload, "surface-mesh-" + digest[:12], digest)


def dispatch(op, args, *, trusted=None):
    """Run one pure surface action; unknown ops and missing implementations fail closed."""
    if not isinstance(op, str) or op not in OPERATIONS:
        return _failure(op, "unsupported", "unknown pure surface action")
    try:
        if op == OP_SPEC_NORMALIZE:
            return _run_normalize(args, trusted)
        return _run_mesh(args, trusted)
    except _Reject as exc:
        return _failure(op, exc.code, exc.message, exc.details)
    except Exception as exc:
        return _failure(op, "unsupported", "%s: %s" % (type(exc).__name__, str(exc)[:200]))


execute = dispatch
