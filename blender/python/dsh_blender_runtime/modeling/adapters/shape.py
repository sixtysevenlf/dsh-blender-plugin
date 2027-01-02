# -*- coding: utf-8 -*-
"""Pure-computation adapters for the legacy shape protocol and draft formulas.

The mature pure functions live in the geometry application domain
(``shape_plan``, ``shape_draft``, ``shape_draft_check`` and ``shape_help``). The
import-linter layer contract puts ``modeling`` below the application domains, so
this module never imports that domain, bpy, bmesh or numpy. The owning domain
injects the trusted pure callables per call (``trusted=``) or through
``register_trusted``; missing implementations fail closed with ``unsupported``.

All actions are pure read-only computation: no session, no write lease, no
scene mutation, no observations and no resource revisions. They never create or
edit Blender geometry; the legacy ``shape_revolve`` write path stays outside this
pure channel. Receipts keep the unified modeling envelope with empty
targets/affected, persistence null, committed false and one content-addressed
artifact reference.
"""
from collections.abc import Mapping
import hashlib
import json
import math

EFFECT = "read"
REQUIRES_SESSION = False
REQUIRES_WRITE_SCOPE = False
PERSISTENCE = ()
OP_PLAN = "modeling_shape_plan"
OP_DRAFT = "modeling_shape_draft"
OP_DRAFT_CHECK = "modeling_shape_draft_check"
OP_HELP = "modeling_shape_help"
TRUSTED_FUNCTIONS = ("shape_plan", "shape_draft", "shape_draft_check", "shape_help")
OPERATIONS = {
    OP_PLAN: {
        "effect": "read",
        "requires_session": False,
        "requires_write_scope": False,
        "persistence": (),
        "trusted": ("shape_plan",),
        "summary": "返回形状类别还原协议（视图/比例/算子/验收/坑），不创建几何",
    },
    OP_DRAFT: {
        "effect": "read",
        "requires_session": False,
        "requires_write_scope": False,
        "persistence": (),
        "trusted": ("shape_draft",),
        "summary": "返回初始草稿评估表结构与可填骨架，不返回测量值",
    },
    OP_DRAFT_CHECK: {
        "effect": "read",
        "requires_session": False,
        "requires_write_scope": False,
        "persistence": (),
        "trusted": ("shape_draft_check",),
        "summary": "校验初始草稿记录，返回 errors/warnings/stats，不修改场景",
    },
    OP_HELP: {
        "effect": "read",
        "requires_session": False,
        "requires_write_scope": False,
        "persistence": (),
        "trusted": ("shape_help",),
        "summary": "返回纯计算形状方法层说明",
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
        "error",
        "hint",
    )
)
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
        raise _Reject("unsupported", "trusted shape implementation is not registered: " + name)
    if isinstance(source, Mapping):
        fn = source.get(name)
    else:
        fn = getattr(source, name, None)
    if not callable(fn):
        raise _Reject("unsupported", "trusted shape implementation is missing callable " + name)
    return fn


def register_trusted(provider):
    """Register trusted pure legacy callables supplied by the owning domain."""
    global _REGISTERED
    functions = {}
    for name in TRUSTED_FUNCTIONS:
        value = provider.get(name) if isinstance(provider, Mapping) else getattr(provider, name, None)
        if not callable(value):
            raise ValueError("trusted shape provider must expose callable " + name)
        functions[name] = value
    _REGISTERED = functions


def clear_trusted():
    """Remove the registered trusted provider (wiring rollback and test cleanup)."""
    global _REGISTERED
    _REGISTERED = None


def _payload(result):
    return {str(key): value for key, value in result.items() if str(key) not in _RESERVED}


def _invoke(name, kwargs, trusted):
    fn = _provider_callable(name, trusted)
    try:
        raw = fn(**kwargs)
    except Exception as exc:
        raise _Reject("unsupported", "trusted %s failed: %s" % (name, type(exc).__name__))
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            raise _Reject("unsupported", "trusted %s returned invalid JSON" % name)
    if not isinstance(raw, dict):
        raise _Reject("unsupported", "trusted %s must return an object" % name)
    return _json_ready(raw)


def _rejected(safe, fallback):
    message = safe.get("error")
    if not isinstance(message, str) or not message.strip():
        errors = safe.get("errors")
        message = errors[0] if isinstance(errors, list) and errors else fallback
    raise _Reject("invalid_params", str(message), _payload(safe))


def _success_for(op, safe, prefix):
    payload = _payload(safe)
    digest = _digest(payload)
    return _success(op, payload, prefix + "-" + digest[:12], digest)


def _args_object(args):
    if not isinstance(args, dict):
        raise _Reject("invalid_params", "arguments must be an object")
    return args


def _text_arg(args, key):
    value = args.get(key)
    if value is not None and not isinstance(value, str):
        raise _Reject("invalid_params", key + " must be a string")
    return value


def _kwargs(args, allowed):
    extra = [key for key in args if key not in allowed]
    if extra:
        raise _Reject("invalid_params", "unexpected arguments: " + ",".join(sorted(str(key) for key in extra)))
    out = {}
    for key in allowed:
        value = _text_arg(args, key)
        if value is not None:
            out[key] = value
    return out


def _run_plan(args, trusted):
    data = _args_object(args)
    safe = _invoke("shape_plan", _kwargs(data, ("object_class", "family")), trusted)
    if safe.get("ok") is False:
        _rejected(safe, "shape plan rejected")
    if safe.get("ok") is not True:
        raise _Reject("unsupported", "trusted shape_plan returned no ok flag")
    return _success_for(OP_PLAN, safe, "shape-plan")


def _run_draft(args, trusted):
    data = _args_object(args)
    return _draft_payload(_kwargs(data, ("object_class", "hint")), trusted)


def _draft_payload(kwargs, trusted):
    safe = _invoke("shape_draft", kwargs, trusted)
    if safe.get("ok") is False:
        _rejected(safe, "shape draft rejected")
    if safe.get("ok") is not True:
        raise _Reject("unsupported", "trusted shape_draft returned no ok flag")
    return _success_for(OP_DRAFT, safe, "shape-draft")


def _run_draft_check(args, trusted):
    data = _args_object(args)
    if set(data) != {"record"}:
        raise _Reject("invalid_params", "arguments must be an object with exactly record")
    record = data["record"]
    if not isinstance(record, (dict, str)):
        raise _Reject("invalid_params", "record must be a JSON object or JSON string")
    safe = _invoke("shape_draft_check", {"record": record}, trusted)
    if safe.get("ok") is True:
        return _success_for(OP_DRAFT_CHECK, safe, "shape-draft-check")
    if safe.get("ok") is False:
        _rejected(safe, "shape draft record rejected")
    raise _Reject("unsupported", "trusted shape_draft_check returned no ok flag")


def _run_help(args, trusted):
    data = _args_object(args)
    if data:
        raise _Reject("invalid_params", "help takes no arguments")
    safe = _invoke("shape_help", {}, trusted)
    if safe.get("ok") is False:
        _rejected(safe, "shape help rejected")
    return _success_for(OP_HELP, safe, "shape-help")


_RUNNERS = {
    OP_PLAN: _run_plan,
    OP_DRAFT: _run_draft,
    OP_DRAFT_CHECK: _run_draft_check,
    OP_HELP: _run_help,
}


def dispatch(op, args, *, trusted=None):
    """Run one pure shape action; unknown ops and missing implementations fail closed."""
    runner = _RUNNERS.get(op) if isinstance(op, str) else None
    if runner is None:
        return _failure(op, "unsupported", "unknown pure shape action")
    try:
        return runner(args, trusted)
    except _Reject as exc:
        return _failure(op, exc.code, exc.message, exc.details)
    except Exception as exc:
        return _failure(op, "unsupported", "%s: %s" % (type(exc).__name__, str(exc)[:200]))


def dispatch_wire(op, args, *, trusted):
    """Decode numeric draft categories at the public worker boundary only."""
    category = args.get("object_class") if isinstance(args, dict) else None
    if op != OP_DRAFT or type(category) not in (int, float):
        return dispatch(op, args, trusted=trusted)
    if abs(category) > 2**53 - 1 or not math.isfinite(category) or (category == 0 and math.copysign(1, category) < 0):
        return _failure(op, "invalid_params", "draft category must be a lossless JSON number")
    try:
        rest = {k: v for k, v in args.items() if k != "object_class"}
        kwargs = _kwargs(rest, ("hint",))
        return _draft_payload({**kwargs, "object_class": category}, trusted)
    except _Reject as exc:
        return _failure(op, exc.code, exc.message, exc.details)


execute = dispatch
