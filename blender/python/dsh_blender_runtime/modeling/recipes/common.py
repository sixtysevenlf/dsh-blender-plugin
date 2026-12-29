# -*- coding: utf-8 -*-
"""Shared trusted-scope binding and receipt helpers for first-party modeling recipes.

Recipes are orchestration over the formal modeling kernel: they validate a real
trusted caller/session/exclusive-scope context, call the fixed kernel actions
through their bound dispatcher and return the unified modeling receipt. Importing
this module does not import bpy or bmesh.
"""

import contextvars

from .. import observe, resources
from ..immediate import common as immediate_common

RECIPE_ERRORS = (
    "invalid_params",
    "caller_identity_required",
    "session_required",
    "session_not_ready",
    "scope_forbidden",
    "scope_conflict",
    "modeling_resource_missing",
    "modeling_revision_conflict",
    "modeling_recovery_required",
    "unsupported",
)
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_CURRENT = contextvars.ContextVar("dsh_modeling_recipe_context", default=None)


def declared_code(code):
    return code if isinstance(code, str) and code in RECIPE_ERRORS else "unsupported"


def normalize_context(context):
    """Validate trusted caller/session/exclusive scope facts; raises ModelingError."""
    return immediate_common.validate_trusted_context(context)


class _BoundRecipeCall:
    """One-shot context manager binding a real trusted recipe scope for legacy entry points."""

    def __init__(self, context):
        self._source = context
        self._context = None
        self._entered = False
        self._active = False
        self._token = None

    def __enter__(self):
        if self._entered:
            raise resources.ModelingError("scope_forbidden", "bound recipe call cannot be reused")
        if _CURRENT.get() is not None:
            raise resources.ModelingError("scope_forbidden", "nested recipe calls are forbidden")
        self._entered = True
        self._context = normalize_context(self._source)
        self._active = True
        self._token = _CURRENT.set(self)
        return dict(self._context)

    def __exit__(self, exc_type, exc, tb):
        self._active = False
        if self._token is not None:
            _CURRENT.reset(self._token)
            self._token = None
        self._context = None
        return False

    def binding_context(self):
        if not self._active or not isinstance(self._context, dict):
            return None
        return dict(self._context)


def bound_recipe_call(context):
    """Bind trusted caller/session/exclusive scope for recipe delegation inside one call."""
    return _BoundRecipeCall(context)


def active_context():
    """Return the normalized trusted context bound to this call, or None."""
    binding = _CURRENT.get()
    if binding is None:
        return None
    return binding.binding_context()


def failure(
    op,
    code,
    *,
    targets=None,
    detail=None,
    scene_changed=False,
    recovery="rejected_before_write",
):
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "op": op if isinstance(op, str) else "",
        "targets": [dict(ref) for ref in (targets or [])],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {
            "code": declared_code(code),
            "scene_changed": scene_changed,
            "recovery": recovery if recovery in _RECOVERY_STATES else "needs_recovery",
        },
    }
    if detail is not None:
        result["detail"] = str(detail)[:300]
    return result


def success(
    op,
    *,
    targets=(),
    affected=(),
    observations=(),
    artifacts=(),
    persistence="bake",
    domain=None,
):
    result = {
        "ok": True,
        "committed": True,
        "complete": True,
        "op": op,
        "targets": [dict(ref) for ref in targets],
        "affected": [dict(ref) for ref in affected],
        "persistence": persistence,
        "observations": list(observations),
        "artifacts": list(artifacts),
        "failure": None,
    }
    if domain is not None:
        result["domain"] = domain
    return result


def observe_ref(ref, scene):
    """Take one compact evaluated observation and its artifact reference."""
    raw = observe.observe(ref, "evaluated", scene=scene)
    observation = immediate_common.operator_observation(raw, ref)
    return observation, immediate_common.artifact_for(observation)


def execute_action(op, value, context):
    """Run one declared modeling action through the formal dispatcher with trusted scope."""
    from ..actions import dispatch as actions_dispatch

    normalized = normalize_context(context)
    with actions_dispatch.bound_call(normalized):
        return actions_dispatch.execute(op, value)


def require_scene(scene=None):
    return resources._scene(scene)


def nonblank(value):
    return isinstance(value, str) and value.strip() != ""


def finite_number(value, label, minimum=None, maximum=None):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise resources.ModelingError("invalid_params", label + " must be a finite number", {label: value})
    number = float(value)
    if number != number or number in (float("inf"), float("-inf")):
        raise resources.ModelingError("invalid_params", label + " must be a finite number", {label: value})
    if minimum is not None and number < minimum:
        raise resources.ModelingError("invalid_params", label + " is below the declared range", {label: value})
    if maximum is not None and number > maximum:
        raise resources.ModelingError("invalid_params", label + " is above the declared range", {label: value})
    return number


def vec3(value, label, default=None):
    if value is None and default is not None:
        return list(default)
    if not isinstance(value, (list, tuple)) or len(value) != 3:
        raise resources.ModelingError("invalid_params", label + " must be a list of three numbers")
    return [finite_number(item, "%s[%d]" % (label, index)) for index, item in enumerate(value)]


def check_keys(args, required=(), optional=()):
    if not isinstance(args, dict):
        raise resources.ModelingError("invalid_params", "recipe arguments must be an object")
    keys = set(args)
    required_set = set(required)
    optional_set = set(optional)
    missing = sorted(required_set - keys)
    extra = sorted(str(key) for key in keys - required_set - optional_set)
    if missing or extra:
        raise resources.ModelingError(
            "invalid_params",
            "arguments do not match the declared recipe schema",
            {"missing": missing, "extra": extra},
        )
    return args
