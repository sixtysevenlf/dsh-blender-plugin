# -*- coding: utf-8 -*-
"""Safe modeling actions for existing mesh repair and decimate algorithms (task 8.5, standalone).

Repair and decimate change base topology irreversibly, so both are exposed only
as bake actions under trusted exclusive write scope. This adapter never
reimplements the mature algorithms and never imports the geometry app domain
(the modeling layer may not depend upwards): formal wiring injects a trusted
algorithm callback for each action, for example a thin wrapper around
geometry.mesh_fix.fix_repair / fix_decimate. The callback receives the live
Blender target object and the normalized action parameters, edits the mesh in
place, and returns the legacy-shaped result mapping or JSON string.

Every write derives a validated WritePlan over the real target mesh resource,
runs through the shared coordinator with trusted caller, session and exclusive
scope checks, captures a scoped checkpoint of the target object and mesh,
verifies the post-commit digest and revision and compensates on failure.
Success advances the mesh revision so old topology observations expire; repair
and decimate never leave a live modifier behind.

Provisional action names are not yet declared in contracts/source/modeling.json
or the generated registry; the public modeling dispatcher rejects them until
the integration owner wires declarations, descriptors and generators. Importing
this module does not import bpy or bmesh.
"""

import contextvars
import json
import math
from contextlib import contextmanager

from .. import checkpoint, dependencies, observe, recovery, resources, revisions, writesets
from ..actions import guarded_write

MESH_REPAIR = "modeling_mesh_repair"
MESH_DECIMATE = "modeling_mesh_decimate"
ACTIONS = (MESH_REPAIR, MESH_DECIMATE)
PERSISTENCE = "bake"
REPAIR_ACTIONS = ("merge_doubles", "dissolve_degenerate", "delete_loose", "recalc_normals", "fill_holes")
DEFAULT_REPAIR_ACTIONS = ("merge_doubles", "dissolve_degenerate", "delete_loose", "recalc_normals")
DECIMATE_MODES = ("COLLAPSE", "UNSUBDIV", "DISSOLVE")
MESH_FIX_ERRORS = (
    "invalid_params",
    "caller_identity_required",
    "session_required",
    "session_not_ready",
    "scope_forbidden",
    "modeling_resource_missing",
    "modeling_revision_conflict",
    "scope_conflict",
    "modeling_recovery_required",
    "unsupported",
)
_EFFECTS = {
    MESH_REPAIR: ("mesh_repair", "modify_topology", "bake_mesh_data"),
    MESH_DECIMATE: ("mesh_decimate", "modify_topology", "bake_mesh_data"),
}
_COUNT_KEYS = (
    "vertices",
    "edges",
    "faces",
    "triangles",
    "boundary_edges",
    "loose_edges",
    "objects",
    "instances",
)
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_REPAIR_CAPTURE = contextvars.ContextVar("modeling_repair_capture", default=None)


@contextmanager
def capture_repair_checkpoint():
    """Keep native evidence outside the algorithm result and public write envelope."""
    evidence = {}
    token = _REPAIR_CAPTURE.set(evidence)
    try:
        yield evidence
    finally:
        _REPAIR_CAPTURE.reset(token)


def _record_restoration(tx, post, outcome, refs, before, scene):
    capture = _REPAIR_CAPTURE.get()
    if capture is None or before is None or not isinstance(post, dict):
        return
    if (post.get("checkpoint_id") != tx.checkpoint_id or post.get("post_recorded") is not True
            or post.get("actor_id") != tx.scope["actor_id"] or post.get("task_id") != tx.scope["task_id"]
            or outcome.get("compensated") is not True or outcome.get("checkpoint_removed") is not True
            or outcome.get("committed") is not False or outcome.get("recovery") != "compensated"
            or outcome.get("failure") != {"code": "unsupported", "scene_changed": False, "recovery": "compensated"}):
        return
    entries = [{"ref": item["ref"], "digest": item["digest"]} for item in post["resources"]]
    if [entry["ref"] for entry in entries] != refs or outcome.get("restored") != entries:
        return
    target, mesh = refs
    vector = before["revisions"]
    if (before["target"] != target or before["view"] != "base" or not before["coverage"]["complete"]
            or any(meta.get("status") != "live" for meta in vector.values())
            or any(vector[ref["id"]][key] != ref[key] for ref in refs for key in ("revision", "generation", "kind"))):
        return
    capture.update(id=tx.checkpoint_id, mesh=mesh, before=_operator_observation(before, target),
                   scene=scene.as_pointer(), entries=entries, vector=vector)


def repair_checkpoint_readback(capture, observed):
    """Read the actual live scope again after compensation on a separate protected call."""
    scene = resources._scene(None)
    before = capture["before"]
    target = before["target"]
    if (capture["scene"] != scene.as_pointer() or observed.get("ok") is not True
            or observed.get("targets") != [target] or observed.get("observations") != [before]
            or dependencies.dependency_vector(target, scene=scene) != capture["vector"]):
        return None
    for entry in capture["entries"]:
        if checkpoint.resource_digest(entry["ref"], scene=scene) != entry["digest"]:
            return None
    return {"id": capture["id"], "mesh": capture["mesh"], "before": before}


class _AlgorithmRejected(Exception):
    """The algorithm failed or its observed effect did not satisfy the requested action."""

    def __init__(self, detail, *, decimation=None):
        super().__init__(detail)
        self.detail = detail
        self.decimation = decimation


def _bpy():
    import bpy

    return bpy


def _declared_code(code):
    return code if isinstance(code, str) and code in MESH_FIX_ERRORS else "unsupported"


def _finite_number(value, label, lo, hi):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise resources.ModelingError("invalid_params", label + " must be a finite number")
    try:
        number = float(value)
    except (OverflowError, ValueError) as error:
        raise resources.ModelingError("invalid_params", label + " must be a finite number") from error
    if not math.isfinite(number) or number < lo or number > hi:
        raise resources.ModelingError(
            "invalid_params",
            label + " is outside the declared range",
            {"value": value, "min": lo, "max": hi},
        )
    return number


def _persistence(value, required="bake"):
    if value != required:
        raise resources.ModelingError(
            "invalid_params", "persistence must be " + required, {"persistence": value}
        )
    return required


def _repair_action_list(value):
    if not isinstance(value, list) or not value:
        raise resources.ModelingError("invalid_params", "actions must be a non-empty list of repair action names")
    actions = []
    for item in value:
        if not isinstance(item, str) or item not in REPAIR_ACTIONS:
            raise resources.ModelingError("invalid_params", "unknown mesh repair action", {"action": item})
        if item in actions:
            raise resources.ModelingError("invalid_params", "repair actions must be distinct", {"action": item})
        actions.append(item)
    return actions


def _validate_repair_args(args, keys):
    params = {"target": resources.validate_ref(args["target"])}
    params["persistence"] = _persistence(args.get("persistence"))
    if params["target"]["kind"] != "object":
        raise resources.ModelingError("invalid_params", "mesh repair target must be an object resource")
    if "actions" in keys:
        params["actions"] = _repair_action_list(args["actions"])
    else:
        params["actions"] = list(DEFAULT_REPAIR_ACTIONS)
    params["merge_threshold"] = _finite_number(args.get("merge_threshold", 1e-4), "merge_threshold", 1e-9, 1.0)
    params["eps_area"] = _finite_number(args.get("eps_area", 1e-9), "eps_area", 0.0, 1.0)
    hole_edges = args.get("max_hole_edges", 64)
    if isinstance(hole_edges, bool) or not isinstance(hole_edges, int) or not 3 <= hole_edges <= 100000:
        raise resources.ModelingError("invalid_params", "max_hole_edges must be an integer between 3 and 100000")
    params["max_hole_edges"] = hole_edges
    return params


def _decimate_mode(value):
    if not isinstance(value, str) or value.strip().upper() not in DECIMATE_MODES:
        raise resources.ModelingError(
            "invalid_params", "mode must be COLLAPSE, UNSUBDIV or DISSOLVE", {"mode": value}
        )
    return value.strip().upper()


def _validate_decimate_args(args, keys):
    params = {"target": resources.validate_ref(args["target"])}
    params["persistence"] = _persistence(args.get("persistence"))
    if params["target"]["kind"] != "object":
        raise resources.ModelingError("invalid_params", "mesh decimate target must be an object resource")
    has_ratio = "ratio" in keys
    has_target = "target_tris" in keys
    if has_ratio == has_target:
        raise resources.ModelingError("invalid_params", "provide exactly one of ratio or target_tris")
    if has_ratio:
        params["ratio"] = _finite_number(args["ratio"], "ratio", 0.01, 1.0)
    else:
        params["target_tris"] = _finite_number(args["target_tris"], "target_tris", 1.0, 1e9)
    params["mode"] = _decimate_mode(args.get("mode", "COLLAPSE"))
    return params


def validate_args(op, args):
    """Validate the closed action schema and return normalized parameters."""
    if op not in ACTIONS:
        raise resources.ModelingError("invalid_params", "unknown mesh fix action", {"op": op})
    if not isinstance(args, dict):
        raise resources.ModelingError("invalid_params", "mesh fix arguments must be an object")
    repair_keys = {"actions", "merge_threshold", "eps_area", "max_hole_edges", "persistence"}
    decimate_keys = {"ratio", "target_tris", "mode", "persistence"}
    allowed = {"target"} | (repair_keys if op == MESH_REPAIR else decimate_keys)
    keys = set(args)
    missing = [key for key in ("target", "persistence") if key not in keys]
    extra = sorted(key if isinstance(key, str) else repr(key) for key in keys - allowed)
    if missing or extra:
        raise resources.ModelingError(
            "invalid_params",
            "arguments do not match the declared mesh fix schema",
            {"missing": missing, "extra": extra},
        )
    if op == MESH_REPAIR:
        return _validate_repair_args(args, keys)
    return _validate_decimate_args(args, keys)


def _intent_for(op, params):
    parameters = {
        key: value for key, value in params.items() if key not in ("target", "persistence")
    }
    return {
        "verb": op,
        "targets": [dict(params["target"])],
        "parameters": parameters,
        "effects": list(_EFFECTS[op]),
        "persistence": PERSISTENCE,
    }


def build_edit_intent(op, args):
    """Build a reviewable bake-only EditIntent for one mesh fix action."""
    return _intent_for(op, validate_args(op, args))


def _trusted_context(context):
    normalized, error = guarded_write.validate_trusted_context(context)
    if error is not None:
        raise resources.ModelingError(error[0], error[1])
    return normalized


def _unique(items):
    out = []
    for item in items:
        if item not in out:
            out.append(item)
    return out


def _triangles(mesh):
    return sum(max(0, len(polygon.vertices) - 2) for polygon in mesh.polygons)


def _resolve_target(op, params, scene):
    resolved = resources.resolve(params["target"], scene=scene, check_revision=True)
    if resolved.ref["kind"] != "object":
        raise resources.ModelingError("invalid_params", "mesh fix target must be an object resource")
    ob = resolved.block
    if getattr(ob, "type", None) != "MESH":
        raise resources.ModelingError(
            "unsupported", "mesh fix target object has no mesh geometry", {"type": getattr(ob, "type", None)}
        )
    mesh = getattr(ob, "data", None)
    if mesh is None or getattr(mesh, "id_type", None) != "MESH":
        raise resources.ModelingError("unsupported", "mesh fix target object has no mesh geometry")
    if len(ob.modifiers) > 0:
        raise resources.ModelingError(
            "unsupported", "mesh fix requires an empty modifier stack; bake or remove modifiers first"
        )
    if getattr(mesh, "shape_keys", None) is not None:
        raise resources.ModelingError("unsupported", "mesh fix is not supported on shape-keyed meshes")
    if mesh.users != 1:
        details = {}
        if op == MESH_REPAIR and mesh.users > 1:
            try:
                mesh_ref = resources.current_ref(mesh, "mesh", scene=scene)
                if resources.resolve(mesh_ref, scene=scene, check_revision=True).block is mesh:
                    details["mesh_conflict"] = {
                        "reason": "shared_mesh", "target": dict(resolved.ref), "mesh": mesh_ref, "users": mesh.users,
                    }
            except resources.ModelingError:
                pass  # Still refuse the write, without evidence allowing the batch to continue.
        raise resources.ModelingError(
            "scope_conflict", "mesh fix target mesh must be used only by its target object", details
        )
    try:
        mesh_ref = resources.current_ref(mesh, "mesh", scene=scene)
    except resources.ModelingError as error:
        raise resources.ModelingError(
            "modeling_resource_missing", "target mesh is not a managed resource; adopt it before mesh fix"
        ) from error
    if op == MESH_REPAIR and len(mesh.vertices) == 0:
        raise resources.ModelingError("unsupported", "mesh repair requires a mesh with vertices")
    if op == MESH_DECIMATE and _triangles(mesh) <= 0:
        raise resources.ModelingError("unsupported", "mesh decimate requires a mesh with triangles")
    return resolved, mesh_ref


def _build_plan(op, intent, target_ref, mesh_ref, scene):
    vector = dependencies.dependency_vector(target_ref, scene=scene)
    writes = [mesh_ref["id"]]
    affected = _unique([target_ref["id"], mesh_ref["id"]])
    reads = sorted(_unique([target_ref["id"], mesh_ref["id"]] + list(vector.keys()) + affected))
    decimate = op == MESH_DECIMATE
    plan = {
        "version": writesets.PLAN_VERSION,
        "validated": True,
        "verb": op,
        "reads": reads,
        "writes": writes,
        "consumes": [],
        "deletes": [],
        "affected": affected,
        "scope": {"kind": "exclusive"},
        "exclusive_scope": True,
        "global_reads": ["scene.active_object", "scene.selection"] if decimate else [],
        "global_writes": ["scene.active_object"] if decimate else [],
        "dependencies": vector,
        "reasons": ["topology_change_baked_into_base_mesh", "scoped_checkpoint_before_irreversible_write"],
        "unbounded": False,
        "intent": intent,
    }
    return writesets.validate_write_plan(plan)


def build_write_plan(op, args, context=None, *, scene=None):
    """Validate args and trusted facts, then derive a validated exclusive WritePlan."""
    params = validate_args(op, args)
    _trusted_context(context)
    scene_obj = resources._scene(scene)
    resolved, mesh_ref = _resolve_target(op, params, scene_obj)
    intent = _intent_for(op, params)
    return _build_plan(op, intent, resolved.ref, mesh_ref, scene_obj)


def _compact_bounds(bounds):
    if not isinstance(bounds, dict):
        return None
    out = {}
    for key in ("min", "max", "size"):
        raw = bounds.get(key)
        if not isinstance(raw, (list, tuple)) or len(raw) != 3:
            return None
        numbers = []
        for item in raw:
            if isinstance(item, bool) or not isinstance(item, (int, float)):
                return None
            number = float(item)
            if not math.isfinite(number):
                return None
            numbers.append(number)
        out[key] = numbers
    return out


def _compact_observation_data(data):
    if not isinstance(data, dict):
        return {"space": None, "counts": {}, "bounds": None, "empty": False}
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


def _coverage_string(coverage):
    if isinstance(coverage, dict):
        if coverage.get("complete") is True:
            return "complete"
        if coverage.get("unknown"):
            return "partial"
    return "unavailable"


def _operator_observation(observation, target_ref):
    revisions_map = {}
    for resource_id, entry in observation.get("revisions", {}).items():
        if not isinstance(entry, dict) or entry.get("status", "live") != "live":
            continue
        revision = entry.get("revision")
        if isinstance(revision, int) and not isinstance(revision, bool) and revision >= 1:
            revisions_map[resource_id] = revision
    revisions_map[target_ref["id"]] = target_ref["revision"]
    return {
        "target": dict(target_ref),
        "view": observation["view"],
        "revisions": revisions_map,
        "digest": observation["digest"],
        "coverage": _coverage_string(observation.get("coverage")),
        "data": _compact_observation_data(observation.get("data")),
    }


def _mesh_stats(observation):
    return {"counts": _compact_observation_data(observation.get("data"))["counts"], "digest": observation["digest"]}


def _json_safe(value, depth=0):
    if depth > 6:
        return None
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, str):
        return value[:300]
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {str(key)[:64]: _json_safe(item, depth + 1) for key, item in list(value.items())[:64]}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item, depth + 1) for item in list(value)[:128]]
    return None


def _parse_result(raw):
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except Exception as error:
            raise resources.ModelingError("unsupported", "mesh algorithm returned invalid JSON") from error
    else:
        parsed = raw
    if not isinstance(parsed, dict):
        raise resources.ModelingError("unsupported", "mesh algorithm result must be an object")
    return parsed


def _algorithm_entry(parsed, ob_name):
    objects = parsed.get("objects")
    entry = None
    if isinstance(objects, list):
        for item in objects:
            if isinstance(item, dict) and item.get("name") == ob_name:
                entry = item
                break
    if parsed.get("ok") is not True or (entry is not None and entry.get("ok") is not True):
        reason = parsed.get("error")
        if not isinstance(reason, str) and entry is not None:
            reason = entry.get("error") or entry.get("note")
        raise _AlgorithmRejected(str(reason or "mesh algorithm reported failure")[:300])
    if entry is None:
        raise resources.ModelingError("unsupported", "mesh algorithm result has no entry for the target object")
    return entry


def _active_object():
    bpy = _bpy()
    view_layer = getattr(bpy.context, "view_layer", None)
    return getattr(getattr(view_layer, "objects", None), "active", None)


def _restore_active(previous):
    try:
        bpy = _bpy()
        bpy.context.view_layer.objects.active = previous
    except Exception:
        pass


def _verify_postconditions(ob, original_mesh):
    if getattr(ob, "data", None) is not original_mesh:
        raise resources.ModelingError(
            "unsupported", "mesh algorithm replaced the target mesh instead of editing it in place"
        )
    if len(ob.modifiers) > 0:
        raise resources.ModelingError("unsupported", "mesh algorithm left temporary modifiers on the target")
    if len(original_mesh.vertices) == 0:
        raise resources.ModelingError("unsupported", "mesh algorithm left the target mesh empty")


def _unique_refs(refs):
    out = []
    seen = set()
    for ref in refs:
        if ref["id"] not in seen:
            seen.add(ref["id"])
            out.append(ref)
    return out


def _success_receipt(plan, target_ref, mesh_ref, new_mesh_ref, base_before, base_after, raw_eval, entry, parsed):
    observation = _operator_observation(raw_eval, target_ref)
    affected = _unique_refs([dict(new_mesh_ref), dict(target_ref)])
    receipt = {
        "ok": True,
        "committed": True,
        "complete": True,
        "op": plan["verb"],
        "targets": [dict(plan["intent"]["targets"][0])],
        "affected": affected,
        "persistence": PERSISTENCE,
        "observations": [observation],
        "artifacts": [{"id": "obs-" + target_ref["id"], "kind": "observation", "reference": observation["digest"]}],
        "failure": None,
        "intent": plan["intent"],
        "plan": plan,
        "mesh": {
            "ref": dict(new_mesh_ref),
            "previous": dict(mesh_ref),
            "revision": new_mesh_ref["revision"],
            "baked": True,
            "before": _mesh_stats(base_before),
            "after": _mesh_stats(base_after),
        },
        "result": _json_safe(entry),
    }
    note = parsed.get("note")
    if isinstance(note, str):
        receipt["result_note"] = note[:300]
    return receipt


def _not_reduced(before, after):
    """Report the measured attempt, before any checkpoint restoration."""
    return {"status": "not_reduced", "before_triangles": before, "after_triangles": after}


def _apply_algorithm(op, call_params, apply, scene, resolved, mesh_ref, plan):
    ob = resolved.block
    original_mesh = ob.data
    base_before = observe.observe(mesh_ref, "base", scene=scene)
    previous_active = _active_object() if op == MESH_DECIMATE else None
    try:
        raw = apply(ob, dict(call_params))
    finally:
        if op == MESH_DECIMATE:
            _restore_active(previous_active)
    parsed = _parse_result(raw)
    entry = _algorithm_entry(parsed, ob.name)
    _verify_postconditions(ob, original_mesh)
    base_after_algorithm = observe.observe(mesh_ref, "base", scene=scene)
    if op == MESH_DECIMATE:
        before = _mesh_stats(base_before)["counts"]["triangles"]
        after = _mesh_stats(base_after_algorithm)["counts"]["triangles"]
        if after >= before:
            raise _AlgorithmRejected(
                "mesh decimation did not reduce the base triangle count", decimation=_not_reduced(before, after)
            )
        entry = dict(entry, tris_before=before, tris_after=after)
    if base_after_algorithm["digest"] == base_before["digest"]:
        raise _AlgorithmRejected("mesh algorithm reported success without changing target geometry")
    commit = revisions.commit_change(mesh_ref, ["geometry", "topology"], scene=scene)
    new_mesh_ref = commit["target"]
    base_after = observe.observe(new_mesh_ref, "base", scene=scene)
    raw_eval = observe.observe(resolved.ref, "evaluated", scene=scene)
    return _success_receipt(plan, resolved.ref, mesh_ref, new_mesh_ref, base_before, base_after, raw_eval, entry, parsed)


def _failure(op, code, *, targets=None, detail=None, scene_changed=False, recovery_state="rejected_before_write"):
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "op": op,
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
        result["detail"] = str(detail)[:300]
    return result


def _outcome_failure(op, requested, outcome):
    if not isinstance(outcome, dict):
        return _failure(
            op,
            "modeling_recovery_required",
            targets=requested,
            detail="guarded mesh fix returned an invalid result",
            scene_changed="unknown",
            recovery_state="needs_recovery",
        )
    failure = outcome.get("failure") if isinstance(outcome.get("failure"), dict) else {}
    code = failure.get("code") if isinstance(failure.get("code"), str) and failure["code"].strip() else "modeling_recovery_required"
    scene_changed = failure.get("scene_changed")
    if scene_changed not in (True, False, "unknown"):
        scene_changed = "unknown"
    recovery_state = failure.get("recovery")
    if recovery_state not in _RECOVERY_STATES:
        recovery_state = "needs_recovery"
    result = _failure(
        op,
        code,
        targets=requested,
        detail=outcome.get("detail"),
        scene_changed=scene_changed,
        recovery_state=recovery_state,
    )
    attempt = outcome.get("decimation")
    if (
        op == MESH_DECIMATE
        and failure.get("recovery") in ("compensated", "needs_recovery")
        and isinstance(attempt, dict)
        and attempt.get("status") == "not_reduced"
    ):
        before, after = attempt.get("before_triangles"), attempt.get("after_triangles")
        if type(before) is int and type(after) is int and 0 < before <= after:
            result["decimation"] = _not_reduced(before, after)
    return result


def _resync_baselines(refs, scene):
    for ref in refs:
        try:
            revisions.remember_observation_baselines(ref, scene=scene)
        except Exception:
            pass


def _compensate(
    tx,
    *,
    op,
    targets,
    failure_code="modeling_recovery_required",
    detail=None,
    recorded=False,
    scene=None,
    refs=None,
    before=None,
):
    post = None
    if not recorded:
        try:
            post = tx.record_post_write()
        except Exception:
            pass
    try:
        outcome = tx.compensate(failure_code=failure_code)
    except Exception:
        outcome = None
    if isinstance(outcome, dict) and outcome.get("recovery") == "compensated" and scene is not None and refs:
        _resync_baselines(refs, scene)
        if op == MESH_REPAIR and before is not None:
            _record_restoration(tx, post, outcome, refs, before, scene)
    if not isinstance(outcome, dict) or not isinstance(outcome.get("failure"), dict):
        return _failure(
            op,
            "modeling_recovery_required",
            targets=targets,
            detail=detail,
            scene_changed="unknown",
            recovery_state="needs_recovery",
        )
    failure = outcome["failure"]
    scene_changed = failure.get("scene_changed")
    if scene_changed not in (True, False, "unknown"):
        scene_changed = "unknown"
    recovery_state = failure.get("recovery")
    if recovery_state not in _RECOVERY_STATES:
        recovery_state = "needs_recovery"
    return _failure(
        op,
        failure.get("code") or "modeling_recovery_required",
        targets=targets,
        detail=detail,
        scene_changed=scene_changed,
        recovery_state=recovery_state,
    )


def _post_state(post):
    entries = post.get("resources") if isinstance(post, dict) else None
    if not isinstance(entries, list) or not entries:
        return None
    committed = {}
    expected = {}
    before = {}
    after = {}
    for item in entries:
        pre_ref = item.get("ref") if isinstance(item, dict) else None
        post_ref = item.get("post_ref") if isinstance(item, dict) else None
        if not isinstance(pre_ref, dict) or not isinstance(pre_ref.get("id"), str):
            return None
        if (
            item.get("post_status", "live") != "live"
            or not isinstance(post_ref, dict)
            or post_ref.get("id") != pre_ref["id"]
        ):
            return None
        committed[pre_ref["id"]] = post_ref
        before[pre_ref["id"]] = pre_ref.get("revision")
        after[pre_ref["id"]] = post_ref.get("revision")
        digest = item.get("post_digest")
        if isinstance(digest, str):
            expected[pre_ref["id"]] = digest
    return committed, expected, before, after


def _verify_success(tx, plan, result, op, requested, scene, refs):
    try:
        post = tx.record_post_write()
    except Exception as error:
        return _compensate(
            tx, op=op, targets=requested, detail=str(error), recorded=True, scene=scene, refs=refs
        )
    parsed = _post_state(post)
    if parsed is None:
        return _compensate(
            tx,
            op=op,
            targets=requested,
            detail="post-write state is unavailable",
            recorded=True,
            scene=scene,
            refs=refs,
        )
    committed, expected, before, after = parsed
    for resource_id in plan["writes"]:
        pre_revision = before.get(resource_id)
        post_revision = after.get(resource_id)
        if (
            resource_id not in committed
            or not isinstance(pre_revision, int)
            or not isinstance(post_revision, int)
            or post_revision <= pre_revision
        ):
            return _compensate(
                tx,
                op=op,
                targets=requested,
                detail="write revision did not advance",
                recorded=True,
                scene=scene,
                refs=refs,
            )
    affected_ids = set(plan["affected"])
    result_affected = result.get("affected")
    if (
        not isinstance(result_affected, list)
        or not result_affected
        or any(not isinstance(item, dict) or item.get("id") not in affected_ids for item in result_affected)
    ):
        return _compensate(
            tx,
            op=op,
            targets=requested,
            detail="affected references do not match the plan",
            recorded=True,
            scene=scene,
            refs=refs,
        )
    verified = tx.verify_commit(committed, expected_digests=expected)
    if isinstance(verified, dict) and verified.get("ok") is True:
        return result
    return _outcome_failure(op, requested, verified)


def _run_guarded(op, call_params, apply, scene, resolved, mesh_ref, plan, scope, scope_refs):
    requested = [dict(plan["intent"]["targets"][0])]
    try:
        tx = recovery.begin_scoped_transaction(scope, scope_refs, scene=scene, transaction_id=scope["task_id"])
    except resources.ModelingError as error:
        return _failure(op, error.code, targets=requested, detail=error.message)
    except Exception as error:
        return _failure(op, "unsupported", targets=requested, detail=str(error))
    before = None
    try:
        if op == MESH_REPAIR and _REPAIR_CAPTURE.get() is not None:
            before = observe.observe(resolved.ref, "base", scene=scene)
            before["data"] = _compact_observation_data(before["data"])
        result = _apply_algorithm(op, call_params, apply, scene, resolved, mesh_ref, plan)
    except _AlgorithmRejected as error:
        result = _compensate(
            tx,
            op=op,
            targets=requested,
            failure_code="unsupported",
            detail=error.detail,
            before=before,
            scene=scene,
            refs=scope_refs,
        )
        if error.decimation is not None:
            result["decimation"] = error.decimation
        return result
    except resources.ModelingError as error:
        return _compensate(
            tx,
            op=op,
            targets=requested,
            failure_code=_declared_code(error.code),
            detail=error.message,
            scene=scene,
            refs=scope_refs,
        )
    except Exception as error:
        return _compensate(tx, op=op, targets=requested, detail=str(error), scene=scene, refs=scope_refs)
    return _verify_success(tx, plan, result, op, requested, scene, scope_refs)


def _handle(op, args, context, apply, scene):
    try:
        params = validate_args(op, args)
    except resources.ModelingError as error:
        return _failure(op, error.code, detail=error.message)
    except Exception as error:
        return _failure(op, "unsupported", detail=str(error))
    requested = [dict(params["target"])]
    try:
        trusted = _trusted_context(context)
    except resources.ModelingError as error:
        return _failure(op, error.code, targets=requested, detail=error.message)
    if not callable(apply):
        return _failure(
            op, "unsupported", targets=requested, detail="trusted mesh algorithm callback is required"
        )
    try:
        scene_obj = resources._scene(scene)
    except Exception:
        return _failure(op, "unsupported", targets=requested, detail="Blender scene is unavailable")
    try:
        resolved, mesh_ref = _resolve_target(op, params, scene_obj)
        intent = _intent_for(op, params)
        plan = _build_plan(op, intent, resolved.ref, mesh_ref, scene_obj)
        recovery.assert_resource_writable(resolved.ref, scene=scene_obj)
        recovery.assert_resource_writable(mesh_ref, scene=scene_obj)
    except resources.ModelingError as error:
        result = _failure(op, error.code, targets=requested, detail=error.message)
        if error.code == "scope_conflict" and "mesh_conflict" in error.details:
            result["mesh_conflict"] = error.details["mesh_conflict"]
        return result
    except Exception as error:
        return _failure(op, "unsupported", targets=requested, detail=str(error))
    tx_id = resources.new_resource_id()
    scope = {
        "actor_id": trusted["caller"]["id"],
        "task_id": tx_id,
        "resources": [resolved.ref["id"], mesh_ref["id"]],
    }
    scope_refs = [dict(resolved.ref), dict(mesh_ref)]
    call_params = {key: value for key, value in params.items() if key not in ("target", "persistence")}
    actor = {"id": trusted["caller"]["id"], "role": trusted["caller"]["role"]}
    try:
        outcome = guarded_write.submit_coordinated(
            actor,
            plan,
            trusted,
            lambda: _run_guarded(
                op, call_params, apply, scene_obj, resolved, mesh_ref, plan, scope, scope_refs
            ),
        )
    except Exception as error:
        return _failure(
            op,
            "modeling_recovery_required",
            targets=requested,
            detail=str(error),
            scene_changed="unknown",
            recovery_state="needs_recovery",
        )
    if isinstance(outcome, dict) and outcome.get("ok") is True and outcome.get("committed") is True:
        return outcome
    return _outcome_failure(op, requested, outcome)


def handle_repair(args, context=None, *, apply=None, scene=None):
    """Execute one bake-only mesh repair under trusted exclusive write scope."""
    return _handle(MESH_REPAIR, args, context, apply, scene)


def handle_decimate(args, context=None, *, apply=None, scene=None):
    """Execute one bake-only mesh decimate under trusted exclusive write scope."""
    return _handle(MESH_DECIMATE, args, context, apply, scene)


def dispatch(op, args, context=None, *, apply_repair=None, apply_decimate=None, scene=None):
    """Dispatch a standalone mesh fix action; unknown ops and missing callbacks fail closed."""
    if op == MESH_REPAIR:
        return handle_repair(args, context, apply=apply_repair, scene=scene)
    if op == MESH_DECIMATE:
        return handle_decimate(args, context, apply=apply_decimate, scene=scene)
    return _failure(
        op if isinstance(op, str) else "unsupported",
        "unsupported",
        detail="unknown modeling mesh fix action",
    )
