# -*- coding: utf-8 -*-
"""Protected entry for migrated modeling adapters (task 1.28).

Exposes one closed ``execute(op, value, trusted, *, scene=None)`` entry for the
five declared modeling adapter actions. Trusted caller/session/exclusive-scope
facts are validated before any work; the fixed provider bound by the outermost
assembly layer (``modeling_providers.install()``) supplies the mature geometry
algorithms and model input can never select or inject them. Every action keeps
the existing real write set, scoped checkpoint, verification/compensation and
unified receipt shape. Importing this module does not import bpy.
"""

from ...kernel import kit
from .. import resources
from ..actions import guarded_write
from ..adapters import mesh_fix, sculpt

MESH_REPAIR = mesh_fix.MESH_REPAIR
MESH_DECIMATE = mesh_fix.MESH_DECIMATE
SCULPT_REMESH = sculpt.SCULPT_REMESH
SCULPT_MULTIRES = sculpt.SCULPT_MULTIRES
SCULPT_DISPLACE = sculpt.SCULPT_DISPLACE
ACTIONS = (MESH_REPAIR, MESH_DECIMATE, SCULPT_REMESH, SCULPT_MULTIRES, SCULPT_DISPLACE)
PERSISTENCE = {
    MESH_REPAIR: "bake",
    MESH_DECIMATE: "bake",
    SCULPT_REMESH: "bake",
    SCULPT_MULTIRES: "keep_live",
    SCULPT_DISPLACE: "bake",
}
ERROR_CODES = tuple(dict.fromkeys(tuple(mesh_fix.MESH_FIX_ERRORS) + tuple(sculpt.SCULPT_ERRORS)))
_PROVIDER_METHODS = ("mesh_repair", "mesh_decimate", "sculpt_remesh", "sculpt_setup", "sculpt_apply")
_MESH_FIX_ADDRESS = "geometry.mesh_fix"
_SCULPT_ADDRESS = "geometry.sculpt"
_MESH_FIX_METHODS = ("repair", "decimate")
_SCULPT_METHODS = ("remesh", "setup", "apply")
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_SCENE_CHANGED = (True, False, "unknown")
_PROVIDER = None


class _GeometryProvider:
    """Fixed callbacks resolved through the kernel.kit provider lookup."""

    def __init__(self, mesh_api, sculpt_api):
        self._mesh_api = dict(mesh_api)
        self._sculpt_api = dict(sculpt_api)

    def _object_name(self, ob):
        name = getattr(ob, "name", None)
        if not isinstance(name, str) or not name:
            raise RuntimeError("trusted mesh algorithm requires a named live object")
        return name

    def mesh_repair(self, ob, params):
        return self._mesh_api["repair"](objects=[self._object_name(ob)], **params)

    def mesh_decimate(self, ob, params):
        return self._mesh_api["decimate"](objects=[self._object_name(ob)], **params)

    def sculpt_remesh(self, **kwargs):
        return self._sculpt_api["remesh"](**kwargs)

    def sculpt_setup(self, **kwargs):
        return self._sculpt_api["setup"](**kwargs)

    def sculpt_apply(self, **kwargs):
        return self._sculpt_api["apply"](**kwargs)


def _resolve_api(address, methods):
    api = kit.api_optional(address)
    if api is None:
        return None
    resolved = {}
    for method in methods:
        fn = api.get(method) if hasattr(api, "get") else getattr(api, method, None)
        if not callable(fn):
            return None
        resolved[method] = fn
    return resolved


def _default_provider():
    mesh_api = _resolve_api(_MESH_FIX_ADDRESS, _MESH_FIX_METHODS)
    sculpt_api = _resolve_api(_SCULPT_ADDRESS, _SCULPT_METHODS)
    if mesh_api is None or sculpt_api is None:
        return None
    return _GeometryProvider(mesh_api, sculpt_api)


def install_providers(provider):
    """Bind one fixed trusted provider; reject partial or missing providers."""
    global _PROVIDER
    if provider is None:
        raise ValueError("trusted modeling provider is required")
    for name in _PROVIDER_METHODS:
        if not callable(getattr(provider, name, None)):
            raise ValueError("trusted modeling provider must expose callable " + name)
    _PROVIDER = provider
    return provider


def clear_providers():
    """Remove the bound provider (assembly rollback and test cleanup)."""
    global _PROVIDER
    _PROVIDER = None


def provider_installed():
    """Report whether a fixed trusted provider is currently bound."""
    return _PROVIDER is not None


def _declared_code(code):
    return code if isinstance(code, str) and code in ERROR_CODES else "unsupported"


def _failure(op, code, detail=None, *, targets=None, scene_changed=False, recovery_state="rejected_before_write"):
    if scene_changed not in _SCENE_CHANGED:
        scene_changed = False
    if recovery_state not in _RECOVERY_STATES:
        recovery_state = "needs_recovery" if scene_changed else "rejected_before_write"
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "op": op if isinstance(op, str) else "",
        "targets": [dict(item) for item in (targets or ())],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {
            "code": _declared_code(code),
            "scene_changed": scene_changed,
            "recovery": recovery_state,
        },
    }
    if detail is not None:
        text = str(detail).strip()
        if text:
            result["detail"] = text[:300]
    return result


def _validate_args(op, value):
    if op in (MESH_REPAIR, MESH_DECIMATE):
        return mesh_fix.validate_args(op, value)
    return sculpt.validate_sculpt_args(op, value, allow_direction=True)


def _normalize_result(op, result, params):
    targets = [dict(params["target"])]
    if not isinstance(result, dict):
        return _failure(
            op,
            "modeling_recovery_required",
            "adapter returned an invalid result",
            targets=targets,
            scene_changed="unknown",
            recovery_state="needs_recovery",
        )
    out = dict(result)
    out["op"] = op
    for key in ("targets", "affected", "observations", "artifacts"):
        if not isinstance(out.get(key), list):
            out[key] = []
    if not out["targets"]:
        out["targets"] = [dict(item) for item in targets]
    if out.get("ok") is True:
        if out.get("persistence") != PERSISTENCE[op]:
            return _failure(
                op,
                "modeling_recovery_required",
                "adapter reported an inconsistent persistence",
                targets=targets,
                scene_changed="unknown",
                recovery_state="needs_recovery",
            )
        out["committed"] = True
        out["complete"] = True
        out["failure"] = None
        return out
    failure = out.get("failure") if isinstance(out.get("failure"), dict) else {}
    scene_changed = failure.get("scene_changed")
    if scene_changed not in _SCENE_CHANGED:
        scene_changed = False
    recovery_state = failure.get("recovery")
    if recovery_state not in _RECOVERY_STATES:
        recovery_state = "needs_recovery" if scene_changed else "rejected_before_write"
    out["ok"] = False
    out["committed"] = False
    out["complete"] = False
    out["persistence"] = None
    out["failure"] = {
        "code": _declared_code(failure.get("code")),
        "scene_changed": scene_changed,
        "recovery": recovery_state,
    }
    return out


def execute(op, value, trusted, *, scene=None):
    """Execute one declared modeling adapter action under the bound provider."""
    op_name = op if isinstance(op, str) else ""
    if op_name not in ACTIONS:
        return _failure(op_name, "unsupported", "unsupported modeling adapter action")
    normalized, error = guarded_write.validate_trusted_context(trusted)
    if error is not None:
        return _failure(op_name, error[0], error[1])
    try:
        params = _validate_args(op_name, value)
    except resources.ModelingError as failure:
        return _failure(op_name, failure.code, failure.message)
    except Exception as failure:
        return _failure(op_name, "unsupported", str(failure)[:300])
    targets = [dict(params["target"])]
    provider = _PROVIDER if _PROVIDER is not None else _default_provider()
    if provider is None:
        return _failure(op_name, "unsupported", "trusted modeling provider is unavailable", targets=targets)
    try:
        if op_name == MESH_REPAIR:
            result = mesh_fix.handle_repair(value, normalized, apply=provider.mesh_repair, scene=scene)
        elif op_name == MESH_DECIMATE:
            result = mesh_fix.handle_decimate(value, normalized, apply=provider.mesh_decimate, scene=scene)
        else:
            result = sculpt.execute_write(op_name, value, normalized, scene=scene, algorithm=provider)
    except Exception as failure:
        return _failure(
            op_name,
            "modeling_recovery_required",
            str(failure)[:300],
            targets=targets,
            scene_changed="unknown",
            recovery_state="needs_recovery",
        )
    return _normalize_result(op_name, result, params)
