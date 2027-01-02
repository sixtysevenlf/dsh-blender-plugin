# -*- coding: utf-8 -*-
"""Locked production entry for first-party modeling recipes (task 1.35/1.39).

The Gateway /act recipe envelope reaches execute(recipe, input, context) with a
closed recipe name and a verified trusted caller/session/exclusive scope. This
module resolves the actual module API through kernel.kit, runs it inside the
recipe context manager so the existing public entry points use the formal
kernel recipes, and normalizes the result into a unified receipt.

Only receipts that prove their claim are forwarded: writes require a matching
inner op, committed/complete flags, declared persistence and complete valid
evidence; previews and read-only pipeline runs must prove dry_run/read-only
steps and never claim committed; structured failures require declared codes and
consistent scene_changed/recovery facts. Anything else stays conservative
(modeling_recovery_required, scene unknown, needs_recovery) and never falls
back to a legacy write path. Importing this module does not import bpy.
"""

import json
import re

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
_GENERATORS = {
    "surface_loft": ("geometry.surface", "loft"),
    "vehicle_base": ("assembly.vehicle", "base"),
    "vehicle_loft": ("assembly.vehicle", "loft"),
    "vehicle_panels": ("assembly.vehicle", "panels"),
    "vehicle_regions": ("assembly.vehicle", "regions"),
    "shape_loft": ("geometry.shapegen", "loft"),
    "shape_panels": ("geometry.shapegen", "panels"),
    "shape_regions": ("geometry.shapegen", "regions"),
    "human_base": ("assembly.human", "base"),
    "human_head": ("assembly.human", "head"),
    "asm_repair": ("assembly.assembly", "repair"),
    "fix_clash": ("assembly.assembly", "fix_clash"),
}
_REPAIRS = ("asm_repair", "fix_clash")
_DRY_RUN_ALLOWED = frozenset(("plan_build", "pipe_run", *_REPAIRS))
_FORBIDDEN_KEYS = frozenset((
    "caller", "session", "scope", "trusted", "trusted_context", "context",
    "authorization", "authorized", "identity", "agent", "agent_id", "role",
    "owner", "callback", "callbacks", "callback_url", "executor", "delegate",
    "handler", "hook", "hooks", "on_complete", "on_error",
    "write_scope", "checkpoint", "decision_grant", "public_key", "user_accepted",
    "grant", "grant_token", "human_decision",
))
_INNER_OPS = {
    "blockout_base": "modeling_recipe_blockout",
    "shape_revolve": "modeling_recipe_revolve",
    "plan_build": "modeling_recipe_plan_build",
}
_FAILURE_OPS = {
    "blockout_base": "modeling_recipe_blockout",
    "blockout_batch": "batch",
    "shape_revolve": "modeling_recipe_revolve",
    "plan_build": "modeling_recipe_plan_build",
    "pipe_run": "pipe_run",
}
_WRITE_PERSISTENCE = {
    "blockout_base": ("keep_live", "bake"),
    "blockout_batch": ("keep_live", "bake"),
    "shape_revolve": ("bake",),
    "plan_build": ("bake",),
}
for _name in _GENERATORS:
    _canonical = "asm_repair" if _name in _REPAIRS else _name.replace("shape_", "vehicle_")
    _INNER_OPS[_name] = _FAILURE_OPS[_name] = _canonical
    _WRITE_PERSISTENCE[_name] = (("bake", "keep_live") if _canonical in (
        "vehicle_loft", "vehicle_regions", "human_head") else ("bake",))
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_EVIDENCE_KEYS = ("targets", "affected", "observations", "artifacts")
_VIEWS = frozenset(("base", "evaluated"))
_COVERAGE = frozenset(("complete", "partial", "unavailable"))
_ARTIFACT_KINDS = frozenset(("observation", "artifact", "receipt", "image"))
_READ_ONLY_PIPE_STEPS = frozenset((
    ("geometry.geo", "bbox_all"),
    ("geometry.geo", "mesh_stats"),
    ("geometry.geo", "tri_count"),
    ("geometry.geo", "help"),
    ("workflow.plan", "status"),
    ("workflow.plan", "diag"),
    ("workflow.plan", "help"),
))
_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_IDENT = re.compile(r"^[a-zA-Z0-9._:-]+$")


def _validate_pipe_steps(payload):
    steps = payload.get("steps")
    if not isinstance(steps, list):
        return
    for step in steps:
        if not isinstance(step, dict):
            raise resources.ModelingError("invalid_params", "pipe_run steps must be objects")
        api_name = step.get("api")
        op_name = step.get("op")
        if not isinstance(api_name, str) or not api_name or not isinstance(op_name, str) or not op_name:
            raise resources.ModelingError("invalid_params", "pipe_run steps require string api and op")
        if (api_name, op_name) not in _READ_ONLY_PIPE_STEPS:
            raise resources.ModelingError(
                "unsupported",
                "pipe_run step is blocked inside the protected recipe scope: %s.%s; no write was performed"
                % (api_name, op_name),
            )


def _validate_batch_resets(payload):
    """A cleanup=false batch must retain every item, including shared collections."""
    models = payload.get("models")
    if not isinstance(models, (list, tuple)):
        return
    base = str(payload.get("collection") or "BLOCKOUT-BATCH").strip() or "BLOCKOUT-BATCH"
    used = set()
    for index, model in enumerate(models):
        if not isinstance(model, dict):
            continue
        # Match the legacy batch's default per-model collection and boolean input.
        raw = str(model.get("name") or ("m%02d" % index)).strip()
        name = re.sub(r"[^\w.-]+", "_", raw).strip("_.-")[:64]
        collection = str(model.get("collection") or (base + "-" + name))
        reset = model.get("reset")
        if isinstance(reset, str):
            reset = reset.strip().lower() in ("1", "true", "yes", "on", "y")
        if reset and collection in used:
            raise resources.ModelingError("invalid_params", "batch reset would remove an earlier model")
        used.add(collection)


def _validate_input(recipe, payload):
    if not isinstance(payload, dict):
        raise resources.ModelingError("invalid_params", "recipe input must be an object")
    if recipe in _GENERATORS and "args" in payload:
        nested = payload["args"]
        if not isinstance(nested, dict) or "args" in nested or set(nested).intersection(payload):
            raise resources.ModelingError("invalid_params", "ambiguous generator arguments")
        payload = {**payload, **nested}
        del payload["args"]
    checked = payload
    if recipe in _REPAIRS and "scope" in payload:
        # Assembly scope is an object/collection selector. It can never supply a trusted write scope.
        scope = payload["scope"]
        names = scope if isinstance(scope, list) else [scope]
        if not names or not all(common.nonblank(item) for item in names):
            raise resources.ModelingError("invalid_params", "assembly scope requires object or collection names")
        checked = {key: value for key, value in payload.items() if key != "scope"}
    _reject_trust_keys(checked, "input")
    if "dry_run" in payload:
        if not isinstance(payload["dry_run"], bool):
            raise resources.ModelingError("invalid_params", "dry_run must be a boolean")
        if payload["dry_run"] and recipe not in _DRY_RUN_ALLOWED:
            raise resources.ModelingError(
                "invalid_params",
                "dry_run is not supported for " + recipe + "; no write was performed",
            )
    if recipe in _GENERATORS and recipe not in _REPAIRS and "dry_run" in payload:
        payload = {key: value for key, value in payload.items() if key != "dry_run"}
    if recipe == "blockout_batch" and payload.get("cleanup") is not False:
        raise resources.ModelingError(
            "invalid_params",
            "blockout_batch requires explicit cleanup=false; cleanup removes built objects "
            "and cannot provide live receipt evidence; no write was performed",
        )
    if recipe == "blockout_batch":
        _validate_batch_resets(payload)
    if recipe == "pipe_run" and payload.get("dry_run") is not True:
        _validate_pipe_steps(payload)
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
    try:
        return fn(**payload)
    except Exception as error:
        raise RuntimeError("recipe API raised " + type(error).__name__) from error


def _as_dict(raw):
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return None
    return raw if isinstance(raw, dict) else None


def _conservative(recipe, result, detail=None):
    receipt = common.failure(
        recipe, "modeling_recovery_required", detail=detail,
        scene_changed="unknown", recovery="needs_recovery",
    )
    if isinstance(result, dict):
        receipt["domain"] = result
    return receipt


def _valid_ref(value):
    try:
        resources.validate_ref(value)
    except resources.ModelingError:
        return False
    return True


def _valid_revisions(value, target):
    if not isinstance(value, dict):
        return False
    for key, revision in value.items():
        if not resources.is_uuid4_lowercase(key):
            return False
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
            return False
    return value.get(target["id"]) == target["revision"]


def _valid_observation(value):
    if not isinstance(value, dict):
        return False
    target = value.get("target")
    if not _valid_ref(target):
        return False
    if not _valid_revisions(value.get("revisions"), target):
        return False
    if value.get("view") not in _VIEWS or value.get("coverage") not in _COVERAGE:
        return False
    digest = value.get("digest")
    if not isinstance(digest, str) or not _SHA256.fullmatch(digest):
        return False
    return isinstance(value.get("data"), dict)


def _valid_artifact(value):
    if not isinstance(value, dict):
        return False
    ident = value.get("id")
    reference = value.get("reference")
    if not isinstance(ident, str) or not _IDENT.fullmatch(ident):
        return False
    if value.get("kind") not in _ARTIFACT_KINDS:
        return False
    return isinstance(reference, str) and bool(_IDENT.fullmatch(reference))


def _ref_key(ref):
    return (ref["id"], ref["kind"], ref["revision"], ref["generation"])


def _valid_artifact_pairing(observations, artifacts):
    if len(artifacts) != len(observations):
        return False
    by_target = {}
    for observation in observations:
        target_id = observation["target"]["id"]
        if target_id in by_target:
            return False
        by_target[target_id] = observation
    matched = set()
    for artifact in artifacts:
        if artifact.get("kind") != "observation":
            return False
        ident = artifact.get("id")
        if not isinstance(ident, str) or not ident.startswith("obs-"):
            return False
        target_id = ident[4:]
        observation = by_target.get(target_id)
        if observation is None or artifact.get("reference") != observation.get("digest"):
            return False
        if target_id in matched:
            return False
        matched.add(target_id)
    return len(matched) == len(observations)


def _valid_evidence(result, require):
    for key in _EVIDENCE_KEYS:
        if not isinstance(result.get(key), list):
            return False
    targets = result["targets"]
    affected = result["affected"]
    observations = result["observations"]
    artifacts = result["artifacts"]
    if not all(_valid_ref(item) for item in targets):
        return False
    if not all(_valid_ref(item) for item in affected):
        return False
    if not all(_valid_observation(item) for item in observations):
        return False
    if not all(_valid_artifact(item) for item in artifacts):
        return False
    if not require:
        return True
    if not affected or not observations or not artifacts:
        return False
    if len(affected) != len(observations):
        return False
    affected_keys = [_ref_key(ref) for ref in affected]
    if len(set(affected_keys)) != len(affected_keys):
        return False
    observed_keys = [_ref_key(item["target"]) for item in observations]
    if len(set(observed_keys)) != len(observed_keys):
        return False
    if set(observed_keys) != set(affected_keys):
        return False
    return _valid_artifact_pairing(observations, artifacts)


def _valid_failure(failure):
    if not isinstance(failure, dict):
        return None
    code = failure.get("code")
    if not isinstance(code, str) or code not in common.RECIPE_ERRORS:
        return None
    scene = failure.get("scene_changed")
    if scene is not True and scene is not False and scene != "unknown":
        return None
    recovery = failure.get("recovery")
    if recovery not in _RECOVERY_STATES:
        return None
    if recovery in ("rejected_before_write", "compensated") and scene is not False:
        return None
    return {"code": code, "scene_changed": scene, "recovery": recovery}


def _structured_failure(recipe, result):
    if result.get("ok") is not False:
        return None
    if result.get("committed") is not False or result.get("complete") is not False:
        return None
    if result.get("op") != _FAILURE_OPS.get(recipe):
        return None
    if result.get("persistence") is not None:
        return None
    if not _valid_evidence(result, False):
        return None
    if result.get("affected") or result.get("observations") or result.get("artifacts"):
        return None
    return _valid_failure(result.get("failure"))


def _write_success(recipe, result):
    if result.get("ok") is not True or result.get("op") != _INNER_OPS.get(recipe):
        return None
    if result.get("committed") is not True or result.get("complete") is not True:
        return None
    if "failure" not in result or result.get("failure") is not None:
        return None
    if result.get("error") not in (None, ""):
        return None
    persistence = result.get("persistence")
    if persistence not in _WRITE_PERSISTENCE[recipe]:
        return None
    if not _valid_evidence(result, True):
        return None
    return {
        "ok": True,
        "committed": True,
        "complete": True,
        "op": recipe,
        "targets": [dict(item) for item in result["targets"]],
        "affected": [dict(item) for item in result["affected"]],
        "persistence": persistence,
        "observations": list(result["observations"]),
        "artifacts": list(result["artifacts"]),
        "failure": None,
        "domain": result,
    }


def _batch_success(result):
    if result.get("ok") is not True or result.get("op") != "batch":
        return None
    if result.get("cleanup") is not False:
        return None
    items = result.get("items")
    if not isinstance(items, list) or not items:
        return None
    if result.get("count") != len(items) or result.get("built") != len(items):
        return None
    if result.get("failed") != [] or result.get("error") not in (None, ""):
        return None
    targets, affected, observations, artifacts = [], [], [], []
    persistence = "bake"
    for item in items:
        normalized = _write_success("blockout_base", item)
        if normalized is None:
            return None
        removed = {target["id"] for target in normalized["targets"]}
        if any(ref["id"] in removed for ref in affected):
            return None
        targets.extend(normalized["targets"])
        affected.extend(normalized["affected"])
        observations.extend(normalized["observations"])
        artifacts.extend(normalized["artifacts"])
        if normalized["persistence"] == "keep_live":
            persistence = "keep_live"
    return {
        "ok": True,
        "committed": True,
        "complete": True,
        "op": "blockout_batch",
        "targets": targets,
        "affected": affected,
        "persistence": persistence,
        "observations": observations,
        "artifacts": artifacts,
        "failure": None,
        "domain": result,
    }


def _empty_success(recipe, result):
    return {
        "ok": True,
        "committed": False,
        "complete": True,
        "op": recipe,
        "targets": [],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": None,
        "domain": result,
    }


def _preview_success(recipe, result):
    if result.get("ok") is not True or result.get("dry_run") is not True:
        return None
    if result.get("failure") is not None or result.get("error") not in (None, ""):
        return None
    if result.get("committed") is True or result.get("persistence") is not None:
        return None
    if result.get("affected") or result.get("observations") or result.get("artifacts"):
        return None
    return _empty_success(recipe, result)


def _plan_success(result, dry_run):
    if dry_run:
        for key in ("would_create", "skipped", "diagnostics"):
            if not isinstance(result.get(key), list):
                return None
        return _preview_success("plan_build", result)
    return _write_success("plan_build", result)


def _pipe_step_ok(step, dry_run):
    if not isinstance(step, dict) or step.get("ok") is not True:
        return False
    if not isinstance(step.get("api"), str) or not isinstance(step.get("op"), str):
        return False
    if dry_run:
        return step.get("dry_run") is True
    if step.get("dry_run") is True:
        return False
    return (step["api"], step["op"]) in _READ_ONLY_PIPE_STEPS


def _pipe_success(result, dry_run):
    if result.get("ok") is not True or result.get("verdict") != "pass":
        return None
    if result.get("failure") is not None or result.get("error") not in (None, ""):
        return None
    steps = result.get("steps")
    if not isinstance(steps, list) or not steps:
        return None
    if result.get("failed_steps") != [] or result.get("step_count") != len(steps):
        return None
    if result.get("committed") is True or result.get("persistence") is not None:
        return None
    if result.get("affected") or result.get("observations"):
        return None
    artifacts = result.get("artifacts")
    if not isinstance(artifacts, list) or any(isinstance(item, dict) for item in artifacts):
        return None
    if not all(_pipe_step_ok(step, dry_run) for step in steps):
        return None
    return _empty_success("pipe_run", result)


def _normalize(recipe, raw, payload):
    result = _as_dict(raw)
    if result is None:
        return _conservative(recipe, None, "recipe API returned an unknown result")
    if result.get("ok") is False:
        failure = _structured_failure(recipe, result)
        if failure is None:
            return _conservative(recipe, result, result.get("error") or result.get("message"))
        receipt = common.failure(
            recipe,
            failure["code"],
            targets=result.get("targets"),
            detail=result.get("detail") or result.get("error"),
            scene_changed=failure["scene_changed"],
            recovery=failure["recovery"],
        )
        receipt["domain"] = result
        return receipt
    if result.get("ok") is not True:
        return _conservative(recipe, result, result.get("error"))
    if recipe in _REPAIRS and result.get("committed") is False:
        domain = result.get("domain")
        if not isinstance(domain, dict):
            return _conservative(recipe, result)
        preview = payload.get("dry_run") is not False or payload.get("policy") == "manual"
        if (result.get("op") == "asm_repair" and result.get("complete") is True
                and result.get("persistence") is None and result.get("failure") is None
                and all(result.get(key) == [] for key in _EVIDENCE_KEYS)
                and domain.get("ok") is True and domain.get("method") == "asm_repair"
                and (domain.get("dry_run") is preview or (preview and domain.get("stage") == "manual_policy"))
                and not domain.get("applied")):
            return _empty_success(recipe, domain)
        return _conservative(recipe, result)
    if recipe in _REPAIRS and (payload.get("dry_run") is not False or payload.get("policy") == "manual"):
        return _conservative(recipe, result)
    if recipe == "blockout_batch":
        normalized = _batch_success(result)
    elif recipe == "plan_build":
        normalized = _plan_success(result, payload.get("dry_run") is not False)
    elif recipe == "pipe_run":
        normalized = _pipe_success(result, payload.get("dry_run") is True)
    else:
        normalized = _write_success(recipe, result)
    if normalized is None:
        return _conservative(recipe, result, result.get("error") or result.get("message"))
    if recipe in _REPAIRS and result.get("verdict") in ("pass", "fail", "degraded"):
        normalized["verdict"] = result["verdict"]
    return normalized


def execute(recipe, payload, context):
    """Execute one locked first-party recipe under a verified trusted context."""
    op = recipe if isinstance(recipe, str) else ""
    if op not in _RECIPES:
        if op not in _GENERATORS:
            return common.failure(op, "unsupported", detail="unknown or unlocked first-party recipe")
    try:
        normalized = common.normalize_context(context)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    try:
        data = _validate_input(op, payload)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    address, api_op = _GENERATORS[op] if op in _GENERATORS else _RECIPES[op]
    try:
        with bound_recipe_call(normalized):
            if op == "surface_loft":
                from .surface import loft
                raw = loft(data, lambda: _call_actual_api(address, api_op, data))
            else:
                raw = _call_actual_api(address, api_op, data)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    except Exception as error:
        return common.failure(
            op, "modeling_recovery_required", detail=str(error),
            scene_changed="unknown", recovery="needs_recovery",
        )
    return _normalize(op, raw, data)
