# -*- coding: utf-8 -*-
"""Supervised first-resource creation for the declared modeling_box_create action.

Runs the 8.3 immediate box kernel under the shared guarded-write coordinator,
validating trusted caller/session/exclusive-scope facts and closed millimetre
arguments, converting real millimetres to Blender metres, and verifying the new
object/mesh pair and its evaluated observation before reporting success. Importing
this module does not import bpy.
"""

import re

from .. import resources
from ..immediate import common, primitives
from . import guarded_write

BOX_CREATE = primitives.BOX_CREATE
_ALLOWED_KEYS = frozenset(("length_mm", "width_mm", "height_mm", "x_mm", "y_mm", "z_mm", "name", "persistence"))
_REQUIRED_KEYS = frozenset(("length_mm", "width_mm", "height_mm", "persistence"))
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_SCENE_CHANGED = (True, False, "unknown")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_BOX_COUNTS = {
    "vertices": 8,
    "edges": 12,
    "faces": 6,
    "triangles": 12,
    "boundary_edges": 0,
    "loose_edges": 0,
    "objects": 1,
    "instances": 0,
}
_BOUNDS_TOLERANCE = 1e-5


def _detail(value):
    if value is None:
        return None
    text = str(value).strip()
    return text[:300] if text else None


def _rejected(code, detail=None):
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "targets": [],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {"code": code, "scene_changed": False, "recovery": "rejected_before_write"},
    }
    text = _detail(detail)
    if text:
        result["detail"] = text
    return result


def _failure_payload(
    payload,
    *,
    fallback_code="modeling_recovery_required",
    fallback_recovery="needs_recovery",
    fallback_scene_changed=True,
    detail=None,
):
    out = dict(payload) if isinstance(payload, dict) else {}
    out["ok"] = False
    out["committed"] = False
    out.setdefault("complete", False)
    for key in ("targets", "affected", "observations", "artifacts"):
        if not isinstance(out.get(key), list):
            out[key] = []
    out.setdefault("persistence", None)
    failure = out.get("failure") if isinstance(out.get("failure"), dict) else {}
    code = failure.get("code")
    if not isinstance(code, str) or not code.strip():
        code = fallback_code
    scene_changed = failure.get("scene_changed")
    if scene_changed not in _SCENE_CHANGED:
        scene_changed = fallback_scene_changed
    recovery = failure.get("recovery")
    if recovery not in _RECOVERY_STATES:
        recovery = fallback_recovery
    out["failure"] = {"code": code, "scene_changed": scene_changed, "recovery": recovery}
    text = _detail(detail)
    if text and "detail" not in out:
        out["detail"] = text
    return out


def _validate_args(value):
    if not isinstance(value, dict):
        raise resources.ModelingError("invalid_params", "modeling input must be an object")
    keys = set(value)
    missing = sorted(_REQUIRED_KEYS - keys)
    extra = sorted(keys - _ALLOWED_KEYS)
    if missing or extra:
        raise resources.ModelingError(
            "invalid_params",
            "arguments do not match the declared box schema",
            {"missing": missing, "extra": extra},
        )
    if value.get("persistence") != "bake":
        raise resources.ModelingError("invalid_params", "persistence must be bake")
    params = {
        "length_mm": common.positive_number(value["length_mm"], "length_mm"),
        "width_mm": common.positive_number(value["width_mm"], "width_mm"),
        "height_mm": common.positive_number(value["height_mm"], "height_mm"),
        "location_mm": [
            common.finite_number(value[key], key) if key in value else 0.0
            for key in ("x_mm", "y_mm", "z_mm")
        ],
        "name": None,
        "persistence": "bake",
    }
    if "name" in value:
        if not common.nonblank(value["name"]):
            raise resources.ModelingError("invalid_params", "name must be a non-empty string")
        params["name"] = value["name"]
    return params


def _to_box_args(params, scene):
    converted = {
        "length": common.mm_to_units(params["length_mm"], scene),
        "width": common.mm_to_units(params["width_mm"], scene),
        "height": common.mm_to_units(params["height_mm"], scene),
        "location": [common.mm_to_units(item, scene) for item in params["location_mm"]],
    }
    for key in ("length", "width", "height"):
        if not common.is_finite(converted[key]) or converted[key] <= 0.0:
            raise resources.ModelingError("invalid_params", key + " millimetres do not convert to a positive length")
    if not all(common.is_finite(item) for item in converted["location"]):
        raise resources.ModelingError("invalid_params", "location millimetres do not convert to finite units")
    if params["name"] is not None:
        converted["name"] = params["name"]
    return converted


def _build_plan(op, box_args, context, scene):
    plan = primitives.build_write_plan(op, box_args, context, scene=scene)
    if not isinstance(plan, dict) or plan.get("verb") != op or plan.get("validated") is not True:
        raise resources.ModelingError("invalid_params", "write plan does not match the box creation action")
    if plan.get("exclusive_scope") is not True or plan.get("scope") != {"kind": "exclusive"}:
        raise resources.ModelingError("invalid_params", "box creation requires an exclusive write plan")
    if plan.get("unbounded") is not False:
        raise resources.ModelingError("invalid_params", "box creation plan cannot be unbounded")
    for field in ("reads", "writes", "consumes", "deletes", "affected", "global_reads", "global_writes"):
        if plan.get(field) != []:
            raise resources.ModelingError("invalid_params", "box creation plan must not guess existing resources")
    intent = plan.get("intent")
    if (
        not isinstance(intent, dict)
        or intent.get("verb") != op
        or intent.get("targets") != []
        or intent.get("persistence") != "bake"
    ):
        raise resources.ModelingError("invalid_params", "box creation intent does not match the action")
    return plan


def _snapshot_scene(scene):
    return {"fingerprint": common.scene_fingerprint(scene)}


def _scene_unchanged(scene, pre_state):
    try:
        return common.scene_fingerprint(scene) == pre_state["fingerprint"]
    except Exception:
        return False


def _expected_bounds(box_args):
    center = box_args["location"]
    size = [box_args["length"], box_args["width"], box_args["height"]]
    return {
        "min": [center[index] - size[index] * 0.5 for index in range(3)],
        "max": [center[index] + size[index] * 0.5 for index in range(3)],
        "size": size,
    }


def _require_vec3_close(actual, expected, label):
    if not isinstance(actual, (list, tuple)) or len(actual) != 3:
        raise ValueError("box observation bounds " + label + " are invalid")
    for left, right in zip(actual, expected):
        if not common.is_finite(left) or abs(float(left) - float(right)) > _BOUNDS_TOLERANCE:
            raise ValueError("box observation bounds " + label + " do not match requested millimetres")


def _verify_observation(value, object_ref, mesh_ref, box_args):
    if not isinstance(value, dict):
        raise ValueError("box observation is invalid")
    if resources.validate_ref(value.get("target")) != object_ref:
        raise ValueError("box observation target is not the new object")
    if value.get("view") != "evaluated" or value.get("coverage") != "complete":
        raise ValueError("box observation view or coverage is incomplete")
    digest = value.get("digest")
    if not isinstance(digest, str) or not _SHA256_RE.match(digest):
        raise ValueError("box observation digest is invalid")
    revisions = value.get("revisions")
    if not isinstance(revisions, dict):
        raise ValueError("box observation revisions are missing")
    if (
        revisions.get(object_ref["id"]) != object_ref["revision"]
        or revisions.get(mesh_ref["id"]) != mesh_ref["revision"]
    ):
        raise ValueError("box observation revisions do not cover both resources")
    data = value.get("data")
    if not isinstance(data, dict) or data.get("space") != "world" or data.get("empty") is not False:
        raise ValueError("box observation data is incomplete")
    counts = data.get("counts")
    if not isinstance(counts, dict) or any(counts.get(key) != count for key, count in _BOX_COUNTS.items()):
        raise ValueError("box observation counts are invalid")
    bounds = data.get("bounds")
    if not isinstance(bounds, dict):
        raise ValueError("box observation bounds are missing")
    expected = _expected_bounds(box_args)
    for key in ("min", "max", "size"):
        _require_vec3_close(bounds.get(key), expected[key], key)
    return value


def _verify_artifacts(artifacts, observation, object_ref):
    if not isinstance(artifacts, list) or len(artifacts) != 1:
        raise ValueError("box observation artifact is missing")
    expected = {"id": "obs-" + object_ref["id"], "kind": "observation", "reference": observation["digest"]}
    if not isinstance(artifacts[0], dict) or artifacts[0] != expected:
        raise ValueError("box observation artifact does not match the observation")


def _verify_intent_plan(result, box_args):
    intent = result.get("intent")
    plan = result.get("plan")
    if (
        not isinstance(intent, dict)
        or intent.get("verb") != BOX_CREATE
        or intent.get("targets") != []
        or intent.get("persistence") != "bake"
    ):
        raise ValueError("box intent is invalid")
    parameters = intent.get("parameters")
    if not isinstance(parameters, dict) or parameters.get("location") != box_args["location"]:
        raise ValueError("box intent location does not match converted location")
    if (
        not isinstance(plan, dict)
        or plan.get("verb") != BOX_CREATE
        or plan.get("validated") is not True
        or plan.get("exclusive_scope") is not True
        or plan.get("writes") != []
        or plan.get("affected") != []
    ):
        raise ValueError("box plan is invalid")
    created = result.get("created") if isinstance(result.get("created"), dict) else {}
    if created.get("parameters") != parameters:
        raise ValueError("box created parameters do not match intent")


def _verify_scene_resources(scene, object_ref, mesh_ref, pre_state):
    obj_resolved = resources.resolve(object_ref, scene=scene, check_revision=True)
    mesh_resolved = resources.resolve(mesh_ref, scene=scene, check_revision=True)
    if obj_resolved.ref != object_ref or mesh_resolved.ref != mesh_ref:
        raise ValueError("box resource references are not current")
    ob = obj_resolved.block
    mesh = mesh_resolved.block
    if getattr(ob, "type", None) != "MESH" or getattr(ob, "data", None) is not mesh:
        raise ValueError("box object does not own the created mesh")
    linked = scene.objects.get(ob.name) if hasattr(scene.objects, "get") else None
    if linked is None or linked != ob:
        raise ValueError("box object is not linked in the scene")
    if getattr(ob, "modifiers", None) and len(ob.modifiers) > 0:
        raise ValueError("new box must not carry modifiers")
    if ob.get("dsh.owner") is not None:
        raise ValueError("new box must not carry an owner tag")
    fingerprint = pre_state["fingerprint"]
    if ob.as_pointer() in set(fingerprint.get("objects") or []) or mesh.as_pointer() in set(fingerprint.get("meshes") or []):
        raise ValueError("box references pre-existing resources")
    return ob, mesh


def _verify_created(result, box_args, scene, pre_state):
    if not isinstance(result, dict) or result.get("ok") is not True:
        raise ValueError("box handler did not report success")
    if result.get("committed") is not True or result.get("complete") is not True:
        raise ValueError("box success receipt is incomplete")
    if result.get("persistence") != "bake" or result.get("failure") is not None:
        raise ValueError("box persistence or failure is invalid")
    if result.get("targets") != []:
        raise ValueError("box creation must not report existing targets")
    created = result.get("created")
    if not isinstance(created, dict):
        raise ValueError("box created domain is missing")
    object_ref = resources.validate_ref(created.get("object"))
    mesh_ref = resources.validate_ref(created.get("mesh"))
    if object_ref["kind"] != "object" or mesh_ref["kind"] != "mesh" or object_ref["id"] == mesh_ref["id"]:
        raise ValueError("box created references are invalid")
    if (
        object_ref["revision"] != 1
        or object_ref["generation"] != 0
        or mesh_ref["revision"] != 1
        or mesh_ref["generation"] != 0
    ):
        raise ValueError("new box resources must start at revision 1 generation 0")
    if created.get("kind") != "box" or created.get("owner") is not None:
        raise ValueError("box created domain is invalid")
    affected = result.get("affected")
    if not isinstance(affected, list) or not affected:
        raise ValueError("box affected receipt is missing")
    affected_refs = [resources.validate_ref(item) for item in affected]
    if object_ref not in affected_refs or not all(item in (object_ref, mesh_ref) for item in affected_refs):
        raise ValueError("box affected receipt does not match created resources")
    _verify_scene_resources(scene, object_ref, mesh_ref, pre_state)
    observations = result.get("observations")
    if not isinstance(observations, list) or len(observations) != 1:
        raise ValueError("box observation is missing")
    observation = _verify_observation(observations[0], object_ref, mesh_ref, box_args)
    _verify_artifacts(result.get("artifacts"), observation, object_ref)
    _verify_intent_plan(result, box_args)
    return {"object": dict(object_ref), "mesh": dict(mesh_ref)}


def _success_receipt(result, verified):
    out = dict(result)
    out["targets"] = []
    out["affected"] = [dict(verified["object"]), dict(verified["mesh"])]
    out["persistence"] = "bake"
    out["ok"] = True
    out["committed"] = True
    out["complete"] = True
    out["failure"] = None
    return out


def _created_refs(result):
    created = result.get("created") if isinstance(result, dict) else None
    if not isinstance(created, dict):
        return None, None
    try:
        object_ref = resources.validate_ref(created.get("object"))
        mesh_ref = resources.validate_ref(created.get("mesh"))
    except resources.ModelingError:
        return None, None
    if object_ref["kind"] != "object" or mesh_ref["kind"] != "mesh":
        return None, None
    return object_ref, mesh_ref


def _new_blocks(scene, object_ref, mesh_ref, pre_state):
    pre_objects = set(pre_state["fingerprint"].get("objects") or [])
    pre_meshes = set(pre_state["fingerprint"].get("meshes") or [])
    refs = []
    object_names = []
    mesh_names = []
    for candidate, pre, names in (
        (object_ref, pre_objects, object_names),
        (mesh_ref, pre_meshes, mesh_names),
    ):
        if candidate is None:
            continue
        try:
            resolved = resources.resolve(candidate, scene=scene, check_revision=False)
        except Exception:
            continue
        block = resolved.block
        if block.as_pointer() in pre:
            continue
        refs.append(candidate)
        names.append(block.name)
    return list(reversed(refs)), object_names, mesh_names


def _compensate_created(scene, pre_state, result, detail=None):
    object_ref, mesh_ref = _created_refs(result)
    try:
        refs, object_names, mesh_names = _new_blocks(scene, object_ref, mesh_ref, pre_state)
    except Exception:
        refs, object_names, mesh_names = [], [], []
    changed = bool(refs or object_names or mesh_names)
    ok = True
    if changed:
        try:
            ok = common.cleanup_blocks(
                scene,
                pre_state["fingerprint"].get("index"),
                refs=refs,
                object_names=object_names,
                mesh_names=mesh_names,
            )
        except Exception:
            ok = False
    restored = bool(ok and _scene_unchanged(scene, pre_state))
    if restored:
        recovery = "compensated" if changed else "rejected_before_write"
        return _failure_payload(
            {
                "ok": False,
                "failure": {
                    "code": "modeling_recovery_required",
                    "scene_changed": False,
                    "recovery": recovery,
                },
            },
            detail=detail,
        )
    return _failure_payload(
        {
            "ok": False,
            "failure": {
                "code": "modeling_recovery_required",
                "scene_changed": "unknown",
                "recovery": "needs_recovery",
            },
        },
        detail=detail,
    )


def _handle_domain_failure(result, scene, pre_state):
    failure = result.get("failure") if isinstance(result.get("failure"), dict) else {}
    code = failure.get("code")
    recovery = failure.get("recovery")
    scene_changed = failure.get("scene_changed")
    if recovery in ("rejected_before_write", "compensated") and scene_changed is False:
        if _scene_unchanged(scene, pre_state):
            out = dict(result)
            out["ok"] = False
            out["committed"] = False
            out["complete"] = False
            out["targets"] = []
            out["affected"] = []
            out["persistence"] = None
            out["observations"] = []
            out["artifacts"] = []
            out["failure"] = {
                "code": code if isinstance(code, str) and code.strip() else "unsupported",
                "scene_changed": False,
                "recovery": recovery,
            }
            return out
        return _failure_payload(None, fallback_scene_changed="unknown", detail=result.get("detail"))
    return _failure_payload(
        result,
        fallback_code="modeling_recovery_required",
        fallback_recovery="needs_recovery",
        fallback_scene_changed="unknown",
    )


def _exception_failure(scene, pre_state, code, detail):
    if _scene_unchanged(scene, pre_state):
        return _failure_payload(
            {"ok": False, "failure": {"code": code, "scene_changed": False, "recovery": "rejected_before_write"}},
            fallback_code=code,
            fallback_recovery="rejected_before_write",
            fallback_scene_changed=False,
            detail=detail,
        )
    return _failure_payload(
        {
            "ok": False,
            "failure": {
                "code": "modeling_recovery_required",
                "scene_changed": "unknown",
                "recovery": "needs_recovery",
            },
        },
        detail=detail,
    )


def _run_guarded(op, box_args, context, scene):
    try:
        pre_state = _snapshot_scene(scene)
    except Exception as error:
        return _rejected("unsupported", error)
    try:
        result = primitives.handle_box(box_args, context, scene=scene)
    except resources.ModelingError as error:
        return _exception_failure(scene, pre_state, error.code, error.message)
    except Exception as error:
        return _exception_failure(scene, pre_state, "modeling_recovery_required", error)
    if not isinstance(result, dict):
        return _exception_failure(scene, pre_state, "modeling_recovery_required", "box handler returned an invalid result")
    if result.get("ok") is not True:
        return _handle_domain_failure(result, scene, pre_state)
    try:
        verified = _verify_created(result, box_args, scene, pre_state)
    except Exception as error:
        return _compensate_created(scene, pre_state, result, error)
    return _success_receipt(result, verified)


def execute_write(op, value, trusted, *, scene=None):
    """Guard one trusted box creation through the shared coordinator and local compensation."""
    if op != BOX_CREATE:
        return _rejected("invalid_params", "write plan requires the box creation action")
    normalized, error = guarded_write.validate_trusted_context(trusted)
    if error is not None:
        return _rejected(error[0], error[1])
    try:
        params = _validate_args(value)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message)
    try:
        scene_obj = resources._scene(scene)
    except Exception:
        return _rejected("unsupported", "Blender scene is unavailable")
    context = {
        "caller": normalized["caller"],
        "session": normalized["session"],
        "scope": normalized["scope"],
    }
    try:
        box_args = _to_box_args(params, scene_obj)
        plan = _build_plan(op, box_args, context, scene_obj)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message)
    except Exception as failure:
        return _rejected("unsupported", failure)
    actor = {"id": normalized["caller"]["id"], "role": normalized["caller"]["role"]}
    try:
        outcome = guarded_write.submit_coordinated(
            actor,
            plan,
            normalized,
            lambda: _run_guarded(op, box_args, context, scene_obj),
        )
    except Exception as error:
        return _failure_payload(None, fallback_scene_changed="unknown", detail=error)
    if isinstance(outcome, dict) and outcome.get("ok") is True:
        return outcome
    if isinstance(outcome, dict) and isinstance(outcome.get("failure"), dict):
        return _failure_payload(
            outcome,
            fallback_code="modeling_recovery_required",
            fallback_recovery="needs_recovery",
            fallback_scene_changed=True,
        )
    return _failure_payload(None, fallback_scene_changed="unknown")
