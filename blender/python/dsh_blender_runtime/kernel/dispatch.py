# -*- coding: utf-8 -*-
"""One address resolver and one dispatch entry for Python modules (3.2).

``dispatch(addr, op, args)`` resolves the public address through the generated
registry, imports that module and calls its literal ``API`` table.  Unknown,
non-address, ``_impl`` and retired ``core.*`` addresses are rejected before any
import.  Failures use the single Result envelope from :mod:`kernel.result`.
"""
from __future__ import annotations

import importlib
import json
from typing import Any, Dict, Mapping, Optional

from .result import Failure, failure

_PACKAGE = "dsh_blender_runtime"
_META = frozenset(("version", "dispatch", "default_op"))
_RETIRED = {
    "core.kit": "kernel.kit",
    "core.engine": "kernel.engine",
    "core.runner": "kernel.runner",
    "core.worker": "kernel.worker",
    "core.offline_bootstrap": "kernel.offline_bootstrap",
    "core.txn": "workflow.txn",
    "core.gate": "workflow.gate",
    "core.audit": "workflow.audit",
    "core.contract": "workflow.contract",
    "core.planner": "workflow.plan",
    "core.presets": "workflow.presets",
    "core.pipeline": "workflow.pipeline",
    "core.evalharness": "workflow.evalharness",
    "core.motion": "animation.motion",
    "core.sweep": "geometry.sweep",
    "core.perf": "render.perf",
}


def _registry():
    from dsh_blender_runtime.generated import registry

    return registry


def _invalid(message: str) -> ValueError:
    return ValueError(str(message))


def resolve_address(addr: Any) -> str:
    """Validate and return ``<domain>.<module>``; raise AttributeError on rejection."""
    registry = _registry()
    text = str(addr or "").strip()
    if not text or "." not in text:
        raise AttributeError(
            'module address must be "<domain>.<module>" (example: "render.qc"); got %r' % (addr,)
        )
    domain, _, module = text.partition(".")
    if not domain or not module or "." in module:
        raise AttributeError('module address must contain exactly one dot: %r' % (text,))
    if module.endswith("_impl") or "._impl" in text:
        raise AttributeError("%r is an implementation package, not a public address" % (text,))
    if domain == "core":
        replacement = _RETIRED.get(text)
        if replacement:
            raise AttributeError(
                "%r is a retired core.* address; use %r" % (text, replacement)
            )
        raise AttributeError("%r is a retired core.* address; use the target domain address" % (text,))
    if text in registry.NON_ADDRESSES or module in registry.NON_ADDRESSES:
        raise AttributeError("%r is a non-address loader/guard module" % (text,))
    if text not in registry.MODULES:
        available = ", ".join(sorted(registry.MODULES))
        raise AttributeError("unknown module address %r; available: %s" % (text, available or "(none)"))
    return text


def api_for(addr: Any) -> Mapping[str, Any]:
    """Resolve an address to its public module ``API`` table."""
    address = resolve_address(addr)
    module = importlib.import_module(_PACKAGE + "." + address)
    table = getattr(module, "API", None)
    if table is None:
        raise AttributeError("module dsh_blender_runtime.%s does not export API" % (address,))
    return table


def _accepted(table: Mapping[str, Any]) -> str:
    return ", ".join(sorted(str(key) for key in table if key not in _META))


def dispatch(addr: Any, op: Any, args: Optional[Any] = None) -> Dict[str, Any]:
    """Call ``API[op](**args)`` and return a Result/Failure JSON object."""
    try:
        address = resolve_address(addr)
        table = api_for(address)
    except Exception as exc:
        return failure("invalid_params", str(exc))

    name = str(op or "").strip()
    if not name:
        return failure("invalid_params", "missing op for %s; accepted: %s" % (address, _accepted(table)))
    if name in _META or name not in table or not callable(table[name]):
        return failure(
            "invalid_params",
            "unknown op %r for %s; accepted: %s" % (name, address, _accepted(table)),
        )

    payload: Dict[str, Any] = {}
    if args is not None:
        if isinstance(args, str):
            try:
                decoded = json.loads(args or "{}")
            except Exception as exc:
                return failure("invalid_params", "args must be a JSON object: %s" % (exc,))
            if not isinstance(decoded, dict):
                return failure("invalid_params", "args must be a JSON object, got %s" % type(decoded).__name__)
            payload = decoded
        elif isinstance(args, Mapping):
            payload = dict(args)
        else:
            return failure("invalid_params", "args must be a mapping or JSON object, got %s" % type(args).__name__)

    try:
        result = table[name](**payload)
    except TypeError as exc:
        return failure("invalid_params", "%s: %s" % (name, exc))
    except Exception as exc:
        return failure("internal_error", "%s: %s" % (type(exc).__name__, exc))

    if isinstance(result, Failure):
        return result.to_dict()
    if isinstance(result, str):
        try:
            decoded = json.loads(result)
        except Exception:
            return {"ok": True, "value": result}
        result = decoded
    if isinstance(result, dict):
        return result
    if result is None:
        return {"ok": True}
    return {"ok": True, "value": result}
