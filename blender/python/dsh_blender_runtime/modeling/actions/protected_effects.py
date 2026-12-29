# -*- coding: utf-8 -*-
"""Protected formal modifier effect dispatch over the shared guarded-write path.

execute(op, value, trusted, *, scene=None) serves only the seven modeling_effect_*
actions for the fixed dispatch that calls it. Reads validate caller/session without
a write scope; writes require the trusted exclusive session scope, derive a real
effect WritePlan, share guarded_write.submit_coordinated, capture a scoped local
checkpoint, verify committed state and compensate partial writes. Importing this
module does not import bpy.
"""

import math
import re

from .. import coordination, effects, recovery, resources
from ..effects import args as effect_args
from ..effects import spec as effect_spec
from . import guarded_write

_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_ARTIFACT_ID_RE = re.compile(r"^[a-zA-Z0-9._:-]+$")
_ARTIFACT_KINDS = frozenset(("observation", "artifact", "receipt", "image"))
_COUNT_KEYS = ("vertices", "edges", "faces", "triangles", "boundary_edges", "loose_edges", "objects", "instances")
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_SCENE_CHANGED = (True, False, "unknown")


def _declared_code(op, code):
    declared = effect_spec.EFFECT_DECLARED_ERRORS.get(op, set())
    return code if isinstance(code, str) and code in declared else "unsupported"


def _detail(value):
    if value is None:
        return None
    text = str(value).strip()
    return text[:300] if text else None


def _rejected(op, code, detail=None, targets=None):
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "targets": list(targets or []),
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {
            "code": _declared_code(op, code),
            "scene_changed": False,
            "recovery": "rejected_before_write",
        },
    }
    text = _detail(detail)
    if text:
        result["detail"] = text
    return result


def _safe_refs(items):
    if not isinstance(items, list):
        return []
    refs = []
    seen = set()
    for item in items:
        try:
            ref = resources.validate_ref(item)
        except resources.ModelingError:
            continue
        if ref["id"] in seen:
            continue
        seen.add(ref["id"])
        refs.append(ref)
    return refs


def _finalize_failure(op, payload):
    out = dict(payload) if isinstance(payload, dict) else {}
    out["ok"] = False
    out["committed"] = False
    out["complete"] = False
    out["targets"] = _safe_refs(out.get("targets"))
    out["affected"] = []
    out["observations"] = []
    out["artifacts"] = []
    out.setdefault("persistence", None)
    failure = out.get("failure") if isinstance(out.get("failure"), dict) else {}
    scene_changed = failure.get("scene_changed")
    if scene_changed not in _SCENE_CHANGED:
        scene_changed = "unknown"
    recovery_state = failure.get("recovery")
    if recovery_state not in _RECOVERY_STATES:
        recovery_state = "needs_recovery"
    out["failure"] = {
        "code": _declared_code(op, failure.get("code")),
        "scene_changed": scene_changed,
        "recovery": recovery_state,
    }
    return out


def _finite_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _compact_bounds(bounds):
    if not isinstance(bounds, dict):
        return None
    out = {}
    for key in ("min", "max", "size"):
        raw = bounds.get(key)
        if not isinstance(raw, (list, tuple)) or len(raw) != 3:
            return None
        numbers = [_finite_number(item) for item in raw]
        if any(item is None for item in numbers):
            return None
        out[key] = numbers
    return out


def _compact_data(data):
    counts = {}
    raw_counts = data.get("counts")
    if isinstance(raw_counts, dict):
        for key in _COUNT_KEYS:
            value = raw_counts.get(key)
            if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
                counts[key] = value
    space = data.get("space")
    return {
        "space": space if isinstance(space, str) and len(space) <= 32 else None,
        "counts": counts,
        "bounds": _compact_bounds(data.get("bounds")),
        "empty": data.get("empty") is True,
    }


def _observation(item):
    if not isinstance(item, dict):
        raise ValueError("observation must be an object")
    try:
        target = resources.validate_ref(item.get("target"))
    except resources.ModelingError as error:
        raise ValueError("observation target is invalid") from error
    if item.get("view") not in ("base", "evaluated"):
        raise ValueError("observation view is invalid")
    digest = item.get("digest")
    if not isinstance(digest, str) or not _SHA256_RE.match(digest):
        raise ValueError("observation digest is invalid")
    if item.get("coverage") not in ("complete", "partial", "unavailable"):
        raise ValueError("observation coverage is invalid")
    revisions = item.get("revisions")
    if not isinstance(revisions, dict):
        raise ValueError("observation revisions are invalid")
    normalized_revisions = {}
    for resource_id, revision in revisions.items():
        if not isinstance(resource_id, str) or not _UUID_RE.match(resource_id):
            raise ValueError("observation revision key is invalid")
        if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
            raise ValueError("observation revision value is invalid")
        normalized_revisions[resource_id] = revision
    if normalized_revisions.get(target["id"]) != target["revision"]:
        raise ValueError("observation revisions do not cover target")
    data = item.get("data")
    if not isinstance(data, dict) or not isinstance(data.get("counts"), dict):
        raise ValueError("observation data is invalid")
    return {
        "target": target,
        "view": item["view"],
        "revisions": normalized_revisions,
        "digest": digest,
        "coverage": item["coverage"],
        "data": _compact_data(data),
    }


def _ref_list(items, label):
    if not isinstance(items, list):
        raise ValueError(label + " must be a list")
    refs = []
    seen = set()
    for item in items:
        try:
            ref = resources.validate_ref(item)
        except resources.ModelingError as error:
            raise ValueError(label + " contains an invalid resource ref") from error
        if ref["id"] in seen:
            raise ValueError(label + " contains duplicate resource ids")
        seen.add(ref["id"])
        refs.append(ref)
    return refs


def _artifacts(items):
    if not isinstance(items, list):
        raise ValueError("artifacts must be a list")
    out = []
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("artifact must be an object")
        ident, kind, reference = item.get("id"), item.get("kind"), item.get("reference")
        if not isinstance(ident, str) or not _ARTIFACT_ID_RE.match(ident):
            raise ValueError("artifact id is invalid")
        if kind not in _ARTIFACT_KINDS:
            raise ValueError("artifact kind is invalid")
        if not isinstance(reference, str) or not _ARTIFACT_ID_RE.match(reference):
            raise ValueError("artifact reference is invalid")
        out.append({"id": ident, "kind": kind, "reference": reference})
    return out


def _normalize_success(result):
    if result.get("ok") is not True or result.get("committed") is not True:
        raise ValueError("effect handler did not report a committed success")
    if result.get("complete") is not True or result.get("failure") is not None:
        raise ValueError("effect success receipt is incomplete")
    persistence = result.get("persistence")
    if persistence not in (None, "keep_live", "bake"):
        raise ValueError("effect persistence is invalid")
    targets = _ref_list(result.get("targets"), "targets")
    affected = _ref_list(result.get("affected"), "affected")
    if not targets or not affected:
        raise ValueError("effect write receipt requires targets and affected")
    raw_observations = result.get("observations")
    if not isinstance(raw_observations, list) or not raw_observations:
        raise ValueError("effect write receipt requires an observation")
    observations = [_observation(item) for item in raw_observations]
    artifacts = _artifacts(result.get("artifacts"))
    out = dict(result)
    out["targets"] = targets
    out["affected"] = affected
    out["persistence"] = persistence
    out["observations"] = observations
    out["artifacts"] = artifacts
    out["failure"] = None
    return out


def _finalize_read(op, result):
    if not isinstance(result, dict):
        return _rejected(op, "unsupported", "effect handler returned an invalid result")
    if result.get("ok") is not True:
        return _finalize_failure(op, result)
    try:
        targets = _ref_list(result.get("targets"), "targets")
        affected = _ref_list(result.get("affected"), "affected")
        artifacts = _artifacts(result.get("artifacts"))
        raw_observations = result.get("observations")
        if not isinstance(raw_observations, list):
            raise ValueError("observations must be a list")
        observations = [_observation(item) for item in raw_observations]
    except ValueError as error:
        return _rejected(op, "unsupported", str(error))
    if not targets or affected or result.get("complete") is not True or result.get("failure") is not None:
        return _rejected(op, "unsupported", "effect read result is invalid")
    out = dict(result)
    out["ok"] = True
    out["committed"] = False
    out["complete"] = True
    out["targets"] = targets
    out["affected"] = []
    out["persistence"] = None
    out["observations"] = observations
    out["artifacts"] = artifacts
    out["failure"] = None
    return out


def _execute_read(op, value, params, trusted, scene):
    try:
        effect_args.validate_effect_trusted_context(op, params, trusted)
    except resources.ModelingError as error:
        return _rejected(op, error.code, error.message)
    try:
        scene_obj = resources._scene(scene)
    except Exception:
        return _rejected(op, "unsupported", "Blender scene is unavailable")
    try:
        result = effects.dispatch(op, value, trusted, scene=scene_obj)
    except resources.ModelingError as error:
        return _rejected(op, error.code, error.message)
    except Exception as error:
        return _rejected(op, "unsupported", str(error))
    return _finalize_read(op, result)


def _run_guarded(op, value, trusted, scene, plan, refs, scope, tx_id, bake_mesh_id):
    try:
        tx = recovery.begin_scoped_transaction(scope, refs, scene=scene, transaction_id=tx_id)
    except resources.ModelingError as error:
        return _rejected(op, error.code, error.message)
    except Exception as error:
        return _rejected(op, "unsupported", str(error))
    try:
        result = effects.dispatch(op, value, trusted, scene=scene)
    except Exception:
        return _finalize_failure(op, guarded_write._compensate(tx))
    if not isinstance(result, dict):
        return _finalize_failure(op, guarded_write._compensate(tx))
    if result.get("ok") is True and result.get("committed") is True:
        try:
            normalized = _normalize_success(result)
        except ValueError:
            return _finalize_failure(op, guarded_write._compensate(tx))
        verified = guarded_write._verify_success(tx, plan, normalized, bake_mesh_id)
        if isinstance(verified, dict) and verified.get("ok") is True:
            verified["plan"] = plan
            return verified
        return _finalize_failure(op, verified)
    failure = result.get("failure")
    if (
        isinstance(failure, dict)
        and failure.get("recovery") == "rejected_before_write"
        and failure.get("scene_changed") is False
    ):
        try:
            tx.release()
        except Exception:
            pass
        payload = guarded_write._failure_payload(
            result,
            fallback_code="modeling_recovery_required",
            fallback_recovery="rejected_before_write",
            fallback_scene_changed=False,
        )
        return _finalize_failure(op, payload)
    return _finalize_failure(op, guarded_write._compensate(tx))


def _prepare_write(op, value, params, trusted):
    normalized, error = guarded_write.validate_trusted_context(trusted)
    if error is not None:
        return None, None, _rejected(op, error[0], error[1])
    try:
        effect_args.validate_effect_trusted_context(op, params, normalized)
    except resources.ModelingError as failure:
        return None, None, _rejected(op, failure.code, failure.message)
    if params.get("consume_cutter") is True:
        return None, None, _rejected(op, "unsupported", "consume_cutter requires a verified checkpoint")
    try:
        plan = effect_args.derive_effect_write_plan(op, value, normalized)
    except resources.ModelingError as failure:
        return None, None, _rejected(op, failure.code, failure.message)
    except Exception as failure:
        return None, None, _rejected(op, "unsupported", str(failure))
    if not isinstance(plan, dict) or plan.get("verb") != op or plan.get("validated") is not True:
        return None, None, _rejected(op, "invalid_params", "write plan does not match the action")
    if plan.get("consumes"):
        return None, None, _rejected(op, "unsupported", "consume_cutter requires verified checkpoint consumption")
    decision = coordination.scope_decision(normalized["scope"], plan)
    if not isinstance(decision, dict) or decision.get("ok") is not True:
        code = decision.get("code") if isinstance(decision, dict) else None
        return None, None, _rejected(
            op,
            code if isinstance(code, str) and code.strip() else "scope_forbidden",
            "write scope does not cover the derived plan",
        )
    return normalized, plan, None


def _execute_write(op, value, params, trusted, scene):
    normalized, plan, rejected = _prepare_write(op, value, params, trusted)
    if rejected is not None:
        return rejected
    try:
        scene_obj = resources._scene(scene)
    except Exception:
        return _rejected(op, "unsupported", "Blender scene is unavailable")
    try:
        targets = guarded_write._target_refs(plan)
    except resources.ModelingError as failure:
        return _rejected(op, failure.code, failure.message)
    resolved, health_error = guarded_write._check_health(targets, scene_obj)
    if health_error is not None:
        return _rejected(op, health_error[0], health_error[1])
    tx_id = resources.new_resource_id()
    try:
        refs, scope, bake_mesh_id = guarded_write._build_scope_and_refs(
            plan, targets, resolved, scene_obj, normalized, tx_id
        )
    except resources.ModelingError as failure:
        return _rejected(op, failure.code, failure.message)
    actor = {"id": normalized["caller"]["id"], "role": normalized["caller"]["role"]}
    try:
        outcome = guarded_write.submit_coordinated(
            actor,
            plan,
            normalized,
            lambda: _run_guarded(op, value, normalized, scene_obj, plan, refs, scope, tx_id, bake_mesh_id),
        )
    except Exception:
        return _finalize_failure(op, guarded_write._failure_payload(None, fallback_scene_changed="unknown"))
    if isinstance(outcome, dict) and outcome.get("ok") is True:
        return outcome
    if isinstance(outcome, dict) and isinstance(outcome.get("failure"), dict):
        return _finalize_failure(op, guarded_write._failure_payload(outcome, fallback_scene_changed="unknown"))
    return _finalize_failure(op, guarded_write._failure_payload(None, fallback_scene_changed="unknown"))


def execute(op, value, trusted, *, scene=None):
    """Execute one protected modeling effect action; only the fixed dispatch may call this."""
    if not isinstance(op, str) or op not in effect_spec.ACTION_NAMES:
        return _rejected("", "unsupported", "unknown modeling effect action")
    try:
        params = effect_args.validate_effect_action_args(op, value)
    except resources.ModelingError as error:
        return _rejected(op, error.code, error.message)
    if op == effect_spec.EFFECT_LIST:
        return _execute_read(op, value, params, trusted, scene)
    return _execute_write(op, value, params, trusted, scene)
