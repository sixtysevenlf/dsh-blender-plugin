# -*- coding: utf-8 -*-
"""Locked production entry for first-party modeling recipes (task 1.35).

The Gateway /act recipe envelope reaches execute(recipe, input, context) with a
closed recipe name and a verified trusted caller/session/exclusive scope. This
module resolves the actual module API through kernel.kit, runs it inside the
recipe context manager so the existing public entry points use the formal
kernel recipes, and normalizes the result into a unified receipt. Unknown or
disconnected API outcomes stay conservative (needs_recovery, scene unknown) and
never fall back to a legacy write path. Importing this module does not import
bpy.
"""

import json

from .. import resources
from . import common
from .common import bound_recipe_call

LOCKED_RECIPES = (
    "blockout_base",
    "blockout_batch",
    "shape_revolve",
    "plan_build",
    "pipe_run",
)
_RECIPES = {
    "blockout_base": ("geometry.blockout", "base"),
    "blockout_batch": ("geometry.blockout", "batch"),
    "shape_revolve": ("geometry.shapegen", "revolve"),
    "plan_build": ("workflow.plan", "build"),
    "pipe_run": ("workflow.pipeline", "run"),
}
_DRY_RUN_ALLOWED = frozenset(("plan_build", "pipe_run"))
_FORBIDDEN_KEYS = frozenset((
    "caller", "session", "scope", "trusted", "trusted_context", "context",
    "authorization", "authorized", "identity", "agent", "agent_id", "role",
    "write_scope", "checkpoint", "decision_grant", "public_key", "user_accepted",
    "grant", "grant_token", "human_decision",
))


def _validate_input(recipe, payload):
    if not isinstance(payload, dict):
        raise resources.ModelingError("invalid_params", "recipe input must be an object")
    _reject_trust_keys(payload, "input")
    if "dry_run" in payload:
        if not isinstance(payload["dry_run"], bool):
            raise resources.ModelingError("invalid_params", "dry_run must be a boolean")
        if payload["dry_run"] and recipe not in _DRY_RUN_ALLOWED:
            raise resources.ModelingError(
                "invalid_params",
                "dry_run is not supported for " + recipe + "; no write was performed",
            )
    return payload


def _reject_trust_keys(value, path):
    if isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str):
                raise resources.ModelingError("invalid_params", "recipe input keys must be strings")
            if key in _FORBIDDEN_KEYS:
                raise resources.ModelingError(
                    "invalid_params",
                    "recipe input must not carry trust fields: " + path + "." + key,
                )
            _reject_trust_keys(item, path + "." + key)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _reject_trust_keys(item, "%s[%d]" % (path, index))


def _call_actual_api(address, api_op, payload):
    """Resolve the actual module API through kernel.kit and call its dispatch."""
    from dsh_blender_runtime.kernel import kit as _kit

    table = _kit.api_optional(address)
    if table is None:
        raise resources.ModelingError("unsupported", "recipe module API is unavailable: " + address)
    dispatch = table.get("dispatch")
    if callable(dispatch):
        return dispatch(api_op, json.dumps(payload, ensure_ascii=False))
    fn = table.get(api_op)
    if not callable(fn):
        raise resources.ModelingError("unsupported", "recipe API operation is unavailable")
    return fn(**payload)


def _as_dict(raw):
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return None
    return raw if isinstance(raw, dict) else None


def _default_persistence(recipe, result):
    if recipe == "blockout_base":
        return "keep_live" if result.get("bevel_mm") else "bake"
    if recipe == "blockout_batch":
        items = result.get("items") or []
        if any(isinstance(item, dict) and item.get("persistence") == "keep_live" for item in items):
            return "keep_live"
        if any(isinstance(item, dict) and item.get("bevel_mm") for item in items):
            return "keep_live"
        return "bake"
    if recipe in ("shape_revolve", "plan_build"):
        return "bake"
    return None


def _structured_failure(result):
    failure = result.get("failure")
    if not isinstance(failure, dict):
        return None
    code = failure.get("code")
    if not isinstance(code, str) or code not in common.RECIPE_ERRORS:
        return None
    scene = failure.get("scene_changed")
    if scene not in (True, False, "unknown"):
        scene = False
    recovery = failure.get("recovery")
    if recovery not in ("rejected_before_write", "compensated", "needs_recovery"):
        recovery = "rejected_before_write"
    return {"code": code, "scene_changed": scene, "recovery": recovery}


def _legacy_failure(result):
    texts = [str(result.get("error") or ""), str(result.get("message") or "")]
    steps = result.get("steps")
    if isinstance(steps, list):
        texts.extend(str(step.get("error") or "") for step in steps if isinstance(step, dict))
    blocked = ("legacy geo auto-apply", "pipe_run cannot forward arbitrary module APIs")
    if any(marker in text for text in texts for marker in blocked):
        return {"code": "unsupported", "scene_changed": False, "recovery": "rejected_before_write"}
    return {
        "code": "modeling_recovery_required",
        "scene_changed": "unknown",
        "recovery": "needs_recovery",
    }


def _normalize(recipe, raw, payload):
    result = _as_dict(raw)
    if result is None:
        return common.failure(
            recipe, "modeling_recovery_required", detail="recipe API returned an unknown result",
            scene_changed="unknown", recovery="needs_recovery",
        )
    if result.get("ok") is False:
        failure = _structured_failure(result) or _legacy_failure(result)
        receipt = common.failure(
            recipe,
            failure["code"],
            targets=result.get("targets") if isinstance(result.get("targets"), list) else None,
            detail=result.get("detail") or result.get("error"),
            scene_changed=failure["scene_changed"],
            recovery=failure["recovery"],
        )
        receipt["domain"] = result
        return receipt
    committed = result.get("committed")
    if not isinstance(committed, bool):
        committed = not (result.get("dry_run") is True or payload.get("dry_run") is True)
    complete = result.get("complete")
    if not isinstance(complete, bool):
        complete = True
    persistence = result.get("persistence")
    if persistence not in ("keep_live", "bake"):
        persistence = _default_persistence(recipe, result) if committed else None
    return {
        "ok": True,
        "committed": committed,
        "complete": complete,
        "op": recipe,
        "targets": result.get("targets") if isinstance(result.get("targets"), list) else [],
        "affected": result.get("affected") if isinstance(result.get("affected"), list) else [],
        "persistence": persistence,
        "observations": result.get("observations") if isinstance(result.get("observations"), list) else [],
        "artifacts": result.get("artifacts") if isinstance(result.get("artifacts"), list) else [],
        "failure": None,
        "domain": result,
    }


def execute(recipe, payload, context):
    """Execute one locked first-party recipe under a verified trusted context."""
    op = recipe if isinstance(recipe, str) else ""
    if op not in _RECIPES:
        return common.failure(op, "unsupported", detail="unknown or unlocked first-party recipe")
    try:
        normalized = common.normalize_context(context)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    try:
        data = _validate_input(op, payload)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    address, api_op = _RECIPES[op]
    try:
        with bound_recipe_call(normalized):
            raw = _call_actual_api(address, api_op, data)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    except Exception as error:
        return common.failure(
            op, "modeling_recovery_required", detail=str(error),
            scene_changed="unknown", recovery="needs_recovery",
        )
    return _normalize(op, raw, data)
