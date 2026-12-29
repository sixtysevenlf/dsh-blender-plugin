# -*- coding: utf-8 -*-
"""Protected orchestration for the thirteen unwired 8.3 immediate geometry actions.

Each action requires top-level persistence='bake', accepts only closed millimetre
model arguments (plus optional name, never owner), converts only physical lengths
to internal Blender units, and runs the existing immediate handler under the
shared guarded-write coordinator, a scoped checkpoint for declared targets and
local compensation for newly created resources. Importing this module does not
import bpy or bmesh.
"""


from .. import recovery, resources
from ..immediate import common, compensation, cut, finish, primitives
from ..immediate.compensation import (
    ACTIONS,
    ACTION_NAMES,
    ARRAY_CREATE,
    BEVEL_BAKE,
    BOOLEAN_CUT,
    CYLINDER_CREATE,
    HOLE_CUT,
    LOFT_CREATE,
    MIRROR_CREATE,
    NORMALS_RECALC,
    PERSISTENCE,
    PRISM_CREATE,
    SHADE_AUTO,
    SHADE_FLAT,
    SLOTS_CUT,
    STACK_CREATE,
    convert_args,
    validate_args,
)
from . import guarded_write

__all__ = ("ACTIONS", "ACTION_NAMES", "PERSISTENCE", "convert_args", "execute", "validate_args")
_PRIMITIVE_CREATE = frozenset((CYLINDER_CREATE, PRISM_CREATE, LOFT_CREATE, STACK_CREATE))
_INDEPENDENT_COPY = frozenset((MIRROR_CREATE, ARRAY_CREATE))
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_SCENE_CHANGED = (True, False, "unknown")
_MODULE_FOR = {
    CYLINDER_CREATE: primitives,
    PRISM_CREATE: primitives,
    LOFT_CREATE: primitives,
    STACK_CREATE: primitives,
    BOOLEAN_CUT: cut,
    HOLE_CUT: cut,
    SLOTS_CUT: cut,
    BEVEL_BAKE: finish,
    SHADE_AUTO: finish,
    SHADE_FLAT: finish,
    NORMALS_RECALC: finish,
    MIRROR_CREATE: finish,
    ARRAY_CREATE: finish,
}
_HANDLER_NAME = {
    CYLINDER_CREATE: "handle_cylinder",
    PRISM_CREATE: "handle_prism",
    LOFT_CREATE: "handle_loft",
    STACK_CREATE: "handle_stack",
    BOOLEAN_CUT: "handle_boolean_cut",
    HOLE_CUT: "handle_hole_cut",
    SLOTS_CUT: "handle_slots_cut",
    BEVEL_BAKE: "handle_bevel",
    SHADE_AUTO: "handle_shade_auto",
    SHADE_FLAT: "handle_shade_flat",
    NORMALS_RECALC: "handle_recalc_normals",
    MIRROR_CREATE: "handle_mirror",
    ARRAY_CREATE: "handle_linear_array",
}
_CREATED_KIND = {
    CYLINDER_CREATE: "cylinder",
    PRISM_CREATE: "prism",
    LOFT_CREATE: "loft",
    STACK_CREATE: "stack",
}


class _ScopeViolation(Exception):
    """Scene changes exceeded the resources declared by the write plan."""


def _detail(value):
    if value is None:
        return None
    text = str(value).strip()
    return text[:300] if text else None


def _rejected(op, code, detail=None):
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
            "code": common.declared_code(code),
            "scene_changed": False,
            "recovery": "rejected_before_write",
        },
    }
    text = _detail(detail)
    if text:
        result["detail"] = text
    return result


def _failure_payload(
    op,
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
    out["op"] = op if isinstance(op, str) else ""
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
    recovery_state = failure.get("recovery")
    if recovery_state not in _RECOVERY_STATES:
        recovery_state = fallback_recovery
    out["failure"] = {
        "code": common.declared_code(code),
        "scene_changed": scene_changed,
        "recovery": recovery_state,
    }
    text = _detail(detail)
    if text and "detail" not in out:
        out["detail"] = text
    return out




def _created_refs(result):
    created = result.get("created") if isinstance(result, dict) else None
    if not isinstance(created, dict):
        return []
    refs = []
    for key in ("object", "mesh"):
        try:
            refs.append(resources.validate_ref(created.get(key)))
        except resources.ModelingError:
            continue
    return refs


def _check_result_flags(op, result):
    if not isinstance(result, dict):
        raise ValueError("handler result is invalid")
    if result.get("ok") is not True or result.get("committed") is not True or result.get("complete") is not True:
        raise ValueError("success receipt is incomplete")
    if result.get("op") != op:
        raise ValueError("receipt op does not match")
    if result.get("persistence") != PERSISTENCE or result.get("failure") is not None:
        raise ValueError("receipt persistence or failure is invalid")


def _verify_intent_plan_result(op, result, internal_args):
    plan = result.get("plan")
    compensation.check_plan(op, plan, internal_args)
    if result.get("intent") != plan.get("intent"):
        raise ValueError("receipt intent does not match plan")
    return plan


def _verify_created_scene(scene, object_ref, mesh_ref, pre_state):
    resolved_obj = resources.resolve(object_ref, scene=scene, check_revision=True)
    resolved_mesh = resources.resolve(mesh_ref, scene=scene, check_revision=True)
    if resolved_obj.ref != object_ref or resolved_mesh.ref != mesh_ref:
        raise ValueError("created references are not current")
    ob = resolved_obj.block
    mesh = resolved_mesh.block
    if getattr(ob, "type", None) != "MESH" or getattr(ob, "data", None) is not mesh:
        raise ValueError("created object does not own the created mesh")
    linked = scene.objects.get(ob.name) if hasattr(scene.objects, "get") else None
    if linked is None or linked != ob:
        raise ValueError("created object is not linked in the scene")
    if getattr(ob, "modifiers", None) and len(ob.modifiers) > 0:
        raise ValueError("created object must not carry modifiers")
    if ob.get("dsh.owner") is not None:
        raise ValueError("created object must not carry an owner tag")
    pre_fp = pre_state["fingerprint"]
    if ob.as_pointer() in set(pre_fp.get("objects") or []) or mesh.as_pointer() in set(pre_fp.get("meshes") or []):
        raise ValueError("created references point to pre-existing resources")
    post_fp = common.scene_fingerprint(scene)
    if not compensation.scope_matches(
        pre_fp, post_fp, added_objects=[ob.as_pointer()], added_meshes=[mesh.as_pointer()]
    ):
        raise ValueError("created scene changes exceed the declared resources")
    return ob, mesh


def _loft_counts(ring_count, point_count, cap):
    points = point_count
    rings = ring_count
    vertices = rings * points
    edges = points * (2 * rings - 1)
    if cap:
        faces = points * (rings - 1) + 2
        triangles = 2 * points * (rings - 1) + 2 * (points - 2)
        boundary = 0
    else:
        faces = points * (rings - 1)
        triangles = 2 * points * (rings - 1)
        boundary = 2 * points
    return {
        "vertices": vertices,
        "edges": edges,
        "faces": faces,
        "triangles": triangles,
        "boundary_edges": boundary,
        "loose_edges": 0,
        "objects": 1,
        "instances": 0,
    }


def _expected_creation_counts(op, internal_args):
    if op == CYLINDER_CREATE:
        segments = internal_args["segments"]
        return {
            "vertices": 2 * segments,
            "edges": 3 * segments,
            "faces": segments + 2,
            "triangles": 4 * segments - 4,
            "boundary_edges": 0,
            "loose_edges": 0,
            "objects": 1,
            "instances": 0,
        }
    if op == PRISM_CREATE:
        points = len(internal_args["profile"])
        return {
            "vertices": 2 * points,
            "edges": 3 * points,
            "faces": points + 2,
            "triangles": 4 * points - 4,
            "boundary_edges": 0,
            "loose_edges": 0,
            "objects": 1,
            "instances": 0,
        }
    if op == LOFT_CREATE:
        rings = internal_args["rings"]
        return _loft_counts(len(rings), len(rings[0]), internal_args["cap"])
    sections = internal_args["sections"]
    return _loft_counts(len(sections), len(sections[0][1]), internal_args["cap"])


def _verify_creation(op, result, internal_args, scene, pre_state):
    _check_result_flags(op, result)
    if result.get("targets") != []:
        raise ValueError("creation must not report existing targets")
    created = result.get("created")
    if not isinstance(created, dict):
        raise ValueError("created domain is missing")
    object_ref = resources.validate_ref(created.get("object"))
    mesh_ref = resources.validate_ref(created.get("mesh"))
    if object_ref["kind"] != "object" or mesh_ref["kind"] != "mesh" or object_ref["id"] == mesh_ref["id"]:
        raise ValueError("created references are invalid")
    if (object_ref["revision"], object_ref["generation"], mesh_ref["revision"], mesh_ref["generation"]) != (
        1,
        0,
        1,
        0,
    ):
        raise ValueError("new resources must start at revision 1 generation 0")
    if created.get("kind") != _CREATED_KIND[op] or created.get("owner") is not None:
        raise ValueError("created domain is invalid")
    if not common.nonblank(created.get("name")):
        raise ValueError("created name is invalid")
    affected = result.get("affected")
    if not isinstance(affected, list) or not affected:
        raise ValueError("affected receipt is missing")
    affected_refs = [resources.validate_ref(item) for item in affected]
    if object_ref not in affected_refs or not all(item in (object_ref, mesh_ref) for item in affected_refs):
        raise ValueError("affected receipt does not match created resources")
    ob, _mesh = _verify_created_scene(scene, object_ref, mesh_ref, pre_state)
    plan = _verify_intent_plan_result(op, result, internal_args)
    if created.get("parameters") != plan["intent"].get("parameters"):
        raise ValueError("created parameters do not match intent")
    observations = result.get("observations")
    if not isinstance(observations, list) or len(observations) != 1:
        raise ValueError("creation observation is missing")
    common.verify_observation(observations[0], object_ref, mesh_ref=mesh_ref, require_mesh=True)
    counts = observations[0]["data"]["counts"]
    for key, value in _expected_creation_counts(op, internal_args).items():
        if counts.get(key) != value:
            raise ValueError("created observation counts do not match the requested shape")
    common.verify_mesh_observation(ob, observations[0])
    common.verify_artifacts(result.get("artifacts"), observations)
    return {"object": dict(object_ref), "mesh": dict(mesh_ref)}


def _creation_receipt(result, verified):
    out = dict(result)
    out["targets"] = []
    out["affected"] = [dict(verified["object"]), dict(verified["mesh"])]
    out["persistence"] = PERSISTENCE
    out["ok"] = True
    out["committed"] = True
    out["complete"] = True
    out["failure"] = None
    created = out.get("created")
    if isinstance(created, dict):
        created = dict(created)
        created["owner"] = None
        out["created"] = created
    return out


def _verify_mutation_receipt(op, result, internal_args, plan):
    _check_result_flags(op, result)
    _verify_intent_plan_result(op, result, internal_args)
    target = internal_args["target"]
    targets = result.get("targets")
    if not isinstance(targets, list) or [resources.validate_ref(item) for item in targets] != plan["intent"]["targets"]:
        raise ValueError("receipt targets do not match intent")
    affected = result.get("affected")
    if not isinstance(affected, list) or not affected:
        raise ValueError("affected receipt is missing")
    affected_refs = [resources.validate_ref(item) for item in affected]
    affected_ids = set(plan.get("affected") or [])
    if any(item["id"] not in affected_ids for item in affected_refs):
        raise ValueError("affected receipt does not match plan")
    main = next((item for item in affected_refs if item["id"] == target["id"]), None)
    if (
        main is None
        or main["kind"] != "object"
        or main["generation"] != target["generation"]
        or main["revision"] <= target["revision"]
    ):
        raise ValueError("main target revision did not advance")
    observations = result.get("observations")
    if not isinstance(observations, list) or not observations or len(observations) > len(affected_refs):
        raise ValueError("observation receipt is missing")
    for index, observation in enumerate(observations):
        common.verify_observation(observation, affected_refs[index])
    if main not in [observation["target"] for observation in observations]:
        raise ValueError("main target observation is missing")
    common.verify_artifacts(result.get("artifacts"), observations)
    return main


def _verify_mutation_scope(scene, main_ref, pre_state, old_mesh_pointer):
    post_fp = common.scene_fingerprint(scene)
    try:
        resolved = resources.resolve(main_ref, scene=scene, check_revision=True)
        new_mesh = getattr(resolved.block, "data", None)
        new_pointer = new_mesh.as_pointer()
    except Exception as error:
        raise _ScopeViolation(str(error))
    if old_mesh_pointer is None or new_pointer is None:
        raise _ScopeViolation("target mesh pointer is unavailable")
    if not compensation.scope_matches(
        pre_state["fingerprint"], post_fp, added_meshes=[new_pointer], removed_meshes=[old_mesh_pointer]
    ):
        raise _ScopeViolation("scene changes exceed the declared mutation resources")
    return resolved.block


def _verify_new_copy_object(scene, object_ref, mesh_ref, pre_state, source_owner):
    if object_ref["kind"] != "object" or mesh_ref["kind"] != "mesh" or object_ref["id"] == mesh_ref["id"]:
        raise ValueError("copy references are invalid")
    if (object_ref["revision"], object_ref["generation"], mesh_ref["revision"], mesh_ref["generation"]) != (
        1,
        0,
        1,
        0,
    ):
        raise ValueError("copy resources must start at revision 1 generation 0")
    resolved_obj = resources.resolve(object_ref, scene=scene, check_revision=True)
    resolved_mesh = resources.resolve(mesh_ref, scene=scene, check_revision=True)
    if resolved_obj.ref != object_ref or resolved_mesh.ref != mesh_ref:
        raise ValueError("copy references are not current")
    ob = resolved_obj.block
    mesh = resolved_mesh.block
    if getattr(ob, "type", None) != "MESH" or getattr(ob, "data", None) is not mesh:
        raise ValueError("copy object does not own the copy mesh")
    linked = scene.objects.get(ob.name) if hasattr(scene.objects, "get") else None
    if linked is None or linked != ob:
        raise ValueError("copy object is not linked in the scene")
    if getattr(ob, "modifiers", None) and len(ob.modifiers) > 0:
        raise ValueError("copy object must not carry modifiers")
    owner = ob.get("dsh.owner")
    if owner is not None and owner != source_owner:
        raise ValueError("copy object must not carry an unexpected owner tag")
    pre_fp = pre_state["fingerprint"]
    if ob.as_pointer() in set(pre_fp.get("objects") or []) or mesh.as_pointer() in set(pre_fp.get("meshes") or []):
        raise ValueError("copy references point to pre-existing resources")
    return ob, mesh, ob.as_pointer(), mesh.as_pointer()


def _verify_mirror_copy(op, result, source_ref, source_owner, scene, pre_state):
    domain = result.get("mirror")
    if not isinstance(domain, dict):
        raise ValueError("mirror domain is missing")
    object_ref = resources.validate_ref(domain.get("object"))
    mesh_ref = resources.validate_ref(domain.get("mesh"))
    if domain.get("axis") not in ("X", "Y", "Z") or not common.nonblank(domain.get("name")):
        raise ValueError("mirror domain is invalid")
    if resources.validate_ref(domain.get("source")) != source_ref:
        raise ValueError("mirror source does not match the request")
    affected = result.get("affected")
    if not isinstance(affected, list) or [resources.validate_ref(item) for item in affected] != [object_ref]:
        raise ValueError("mirror affected must contain only the new object")
    observations = result.get("observations")
    if not isinstance(observations, list) or len(observations) != 1:
        raise ValueError("mirror observation is missing")
    common.verify_observation(observations[0], object_ref, mesh_ref=mesh_ref, require_mesh=True)
    common.verify_artifacts(result.get("artifacts"), observations)
    copy_ob, _copy_mesh, object_pointer, mesh_pointer = _verify_new_copy_object(
        scene, object_ref, mesh_ref, pre_state, source_owner
    )
    common.verify_mesh_observation(copy_ob, observations[0])
    post_fp = common.scene_fingerprint(scene)
    if not compensation.scope_matches(
        pre_state["fingerprint"], post_fp, added_objects=[object_pointer], added_meshes=[mesh_pointer]
    ):
        raise _ScopeViolation("mirror scene changes exceed created copies")
    out = dict(result)
    out["targets"] = [dict(source_ref)]
    out["affected"] = [dict(object_ref)]
    out["observations"] = list(observations)
    out["artifacts"] = list(result.get("artifacts"))
    out["persistence"] = PERSISTENCE
    out["failure"] = None
    return out


def _verify_array_copy(op, result, source_ref, source_owner, scene, pre_state, internal_args):
    domain = result.get("array")
    if not isinstance(domain, dict):
        raise ValueError("array domain is missing")
    if domain.get("count") != internal_args["count"] or list(domain.get("offset") or []) != list(
        internal_args["offset"]
    ):
        raise ValueError("array domain does not match the request")
    if resources.validate_ref(domain.get("source")) != source_ref:
        raise ValueError("array source does not match the request")
    created = domain.get("created")
    if not isinstance(created, list) or len(created) != max(0, internal_args["count"] - 1):
        raise ValueError("array created copies do not match count")
    new_objects = []
    new_meshes = []
    for item in created:
        if not isinstance(item, dict) or not common.nonblank(item.get("name")):
            raise ValueError("array created item is invalid")
        new_objects.append(resources.validate_ref(item.get("object")))
        new_meshes.append(resources.validate_ref(item.get("mesh")))
    affected = result.get("affected")
    if not isinstance(affected, list):
        raise ValueError("array affected receipt is missing")
    affected_refs = [resources.validate_ref(item) for item in affected]
    if new_objects and affected_refs != new_objects:
        raise ValueError("array affected must contain only new objects")
    if not new_objects and affected_refs not in ([], [dict(source_ref)]):
        raise ValueError("array affected must not report the source")
    observations = []
    if new_objects:
        raw_observations = result.get("observations")
        if not isinstance(raw_observations, list) or len(raw_observations) != len(new_objects):
            raise ValueError("array observations do not match created copies")
        for index, observation in enumerate(raw_observations):
            common.verify_observation(observation, new_objects[index], mesh_ref=new_meshes[index], require_mesh=True)
        common.verify_artifacts(result.get("artifacts"), raw_observations)
        observations = list(raw_observations)
    object_pointers = []
    mesh_pointers = []
    for index in range(len(new_objects)):
        copy_ob, _copy_mesh, object_pointer, mesh_pointer = _verify_new_copy_object(
            scene, new_objects[index], new_meshes[index], pre_state, source_owner
        )
        if observations:
            common.verify_mesh_observation(copy_ob, observations[index])
        object_pointers.append(object_pointer)
        mesh_pointers.append(mesh_pointer)
    post_fp = common.scene_fingerprint(scene)
    if not compensation.scope_matches(
        pre_state["fingerprint"], post_fp, added_objects=object_pointers, added_meshes=mesh_pointers
    ):
        raise _ScopeViolation("array scene changes exceed created copies")
    out = dict(result)
    out["targets"] = [dict(source_ref)]
    out["affected"] = [dict(ref) for ref in new_objects]
    out["observations"] = observations
    out["artifacts"] = [common.artifact_for(observation) for observation in observations]
    out["persistence"] = PERSISTENCE
    out["failure"] = None
    return out


def _verify_copy_result(op, result, internal_args, scene, pre_state):
    _check_result_flags(op, result)
    _verify_intent_plan_result(op, result, internal_args)
    source_ref = internal_args["target"]
    targets = result.get("targets")
    if not isinstance(targets, list) or [resources.validate_ref(item) for item in targets] != [source_ref]:
        raise ValueError("copy targets must preserve the source")
    resolved_source = resources.resolve(source_ref, scene=scene, check_revision=True)
    source_owner = resolved_source.block.get("dsh.owner")
    if not isinstance(source_owner, str):
        source_owner = None
    if op == MIRROR_CREATE:
        return _verify_mirror_copy(op, result, source_ref, source_owner, scene, pre_state)
    return _verify_array_copy(op, result, source_ref, source_owner, scene, pre_state, internal_args)


def _handler_for(op):
    return getattr(_MODULE_FOR[op], _HANDLER_NAME[op])


def _run_creation(op, args, context, scene, plan):
    del plan
    try:
        pre_state = compensation.snapshot(scene)
    except Exception as error:
        return _rejected(op, "unsupported", error)
    try:
        result = _handler_for(op)(args, context, scene=scene)
    except resources.ModelingError as error:
        return compensation.exception_failure(op, scene, pre_state, error.code, error.message)
    except Exception as error:
        return compensation.exception_failure(op, scene, pre_state, "modeling_recovery_required", error)
    if not isinstance(result, dict):
        return compensation.exception_failure(
            op, scene, pre_state, "modeling_recovery_required", "immediate handler returned an invalid result"
        )
    if result.get("ok") is not True:
        return compensation.domain_failure(op, result, scene, pre_state)
    try:
        verified = _verify_creation(op, result, args, scene, pre_state)
    except Exception as error:
        return compensation.compensate_local(op, scene, pre_state, refs=_created_refs(result), detail=error)
    return _creation_receipt(result, verified)


def _checkpoint_refs(scene, args, op):
    target_ref = args["target"]
    target_resolved = resources.resolve(target_ref, scene=scene, check_revision=True)
    if target_resolved.ref != target_ref:
        raise resources.ModelingError("modeling_revision_conflict", "target reference changed")
    block = target_resolved.block
    old_mesh = getattr(block, "data", None)
    old_pointer = old_mesh.as_pointer() if old_mesh is not None and hasattr(old_mesh, "as_pointer") else None
    refs = [dict(target_resolved.ref)]
    mesh_ref = common.managed_mesh_ref(old_mesh, scene)
    if mesh_ref is not None:
        refs.append(mesh_ref)
    read_only = []
    if op == BOOLEAN_CUT:
        cutter_resolved = resources.resolve(args["cutter"], scene=scene, check_revision=True)
        if cutter_resolved.ref != args["cutter"]:
            raise resources.ModelingError("modeling_revision_conflict", "cutter reference changed")
        refs.append(dict(cutter_resolved.ref))
        read_only.append(cutter_resolved.ref["id"])
        cutter_mesh_ref = common.managed_mesh_ref(getattr(cutter_resolved.block, "data", None), scene)
        if cutter_mesh_ref is not None:
            refs.append(cutter_mesh_ref)
            read_only.append(cutter_mesh_ref["id"])
    return refs, read_only, old_pointer


def _begin_tx(op, scene, refs, normalized):
    scope = {
        "actor_id": normalized["caller"]["id"],
        "task_id": resources.new_resource_id(),
        "resources": [ref["id"] for ref in refs],
    }
    return recovery.begin_scoped_transaction(scope, refs, scene=scene, transaction_id=scope["task_id"])


def _handle_mutation_failure(op, result, tx, scene, pre_state, refs):
    failure = result.get("failure") if isinstance(result, dict) else None
    failure = failure if isinstance(failure, dict) else {}
    code = failure.get("code")
    code = code if isinstance(code, str) and code.strip() else "unsupported"
    recovery_state = failure.get("recovery")
    scene_changed = failure.get("scene_changed")
    detail = result.get("detail") if isinstance(result, dict) else None
    if recovery_state == "rejected_before_write" and scene_changed is False:
        if compensation.unchanged(scene, pre_state):
            try:
                tx.release()
            except Exception as error:
                return compensation.compensate_tx(tx, op, detail=error, scene=scene, refs=refs)
            return common.failure(op, code, detail=detail, scene_changed=False, recovery="rejected_before_write")
        return compensation.compensate_tx(tx, op, detail=detail, scene=scene, refs=refs)
    return compensation.compensate_tx(tx, op, detail=detail, scene=scene, refs=refs, failure_code=code)


def _commit_mutation(tx, op, result, plan, scene, refs, read_only):
    try:
        post = tx.record_post_write()
    except Exception as error:
        return compensation.compensate_tx(tx, op, detail=error, recorded=True, scene=scene, refs=refs)
    parsed = compensation.parse_post(
        post,
        writes=plan.get("writes") or [],
        deletes=plan.get("deletes") or [],
        read_only=read_only,
    )
    if parsed is None:
        return compensation.compensate_tx(
            tx,
            op,
            detail="post-write state does not match the derived plan",
            recorded=True,
            scene=scene,
            refs=refs,
        )
    committed, expected = parsed
    verified = tx.verify_commit(committed, expected_digests=expected)
    if isinstance(verified, dict) and verified.get("ok") is True:
        out = dict(result)
        out["op"] = op
        out["persistence"] = PERSISTENCE
        out["ok"] = True
        out["committed"] = True
        out["complete"] = True
        out["failure"] = None
        return out
    return _failure_payload(
        op,
        verified,
        fallback_code="modeling_recovery_required",
        fallback_recovery="needs_recovery",
        fallback_scene_changed=True,
    )


def _run_mutation(op, args, context, scene, plan, normalized):
    try:
        refs, read_only, old_pointer = _checkpoint_refs(scene, args, op)
    except resources.ModelingError as error:
        return _rejected(op, error.code, error.message)
    except Exception as error:
        return _rejected(op, "unsupported", error)
    try:
        tx = _begin_tx(op, scene, refs, normalized)
    except resources.ModelingError as error:
        return _rejected(op, error.code, error.message)
    except Exception as error:
        return _rejected(op, "unsupported", error)
    try:
        pre_state = compensation.snapshot(scene)
    except Exception as error:
        compensation.compensate_tx(tx, op, detail=error, scene=scene, refs=refs)
        return _rejected(op, "unsupported", error)
    try:
        result = _handler_for(op)(args, context, scene=scene)
    except Exception as error:
        return compensation.compensate_tx(tx, op, detail=error, scene=scene, refs=refs)
    if not isinstance(result, dict):
        return compensation.compensate_tx(
            tx, op, detail="immediate handler returned an invalid result", scene=scene, refs=refs
        )
    if result.get("ok") is not True:
        return _handle_mutation_failure(op, result, tx, scene, pre_state, refs)
    try:
        main_ref = _verify_mutation_receipt(op, result, args, plan)
        main_block = _verify_mutation_scope(scene, main_ref, pre_state, old_pointer)
        main_observation = next(
            (item for item in result.get("observations", []) if item.get("target") == main_ref), None
        )
        if main_observation is None:
            raise ValueError("main target observation is missing")
        common.verify_mesh_observation(main_block, main_observation)
    except _ScopeViolation as error:
        return compensation.compensate_tx(tx, op, detail=error, scene=scene, refs=refs, force_unknown=True)
    except Exception as error:
        return compensation.compensate_tx(tx, op, detail=error, scene=scene, refs=refs)
    return _commit_mutation(tx, op, result, plan, scene, refs, read_only)


def _copy_checkpoint_refs(scene, args):
    source_ref = args["target"]
    resolved = resources.resolve(source_ref, scene=scene, check_revision=True)
    if resolved.ref != source_ref:
        raise resources.ModelingError("modeling_revision_conflict", "source reference changed")
    refs = [dict(resolved.ref)]
    mesh_ref = common.managed_mesh_ref(getattr(resolved.block, "data", None), scene)
    if mesh_ref is not None:
        refs.append(mesh_ref)
    return refs


def _copy_created_refs(op, result):
    if not isinstance(result, dict):
        return []
    if op == MIRROR_CREATE:
        domain = result.get("mirror")
        items = [domain] if isinstance(domain, dict) else []
    else:
        domain = result.get("array")
        items = domain.get("created") if isinstance(domain, dict) and isinstance(domain.get("created"), list) else []
    refs = []
    for item in items:
        if not isinstance(item, dict):
            continue
        for key in ("object", "mesh"):
            try:
                refs.append(resources.validate_ref(item.get(key)))
            except resources.ModelingError:
                continue
    return refs


def _compensate_copy(
    op,
    tx,
    scene,
    pre_state,
    *,
    checkpoint_refs,
    detail=None,
    refs=(),
    failure_code="modeling_recovery_required",
    force_unknown=False,
    recorded=False,
):
    if not recorded:
        try:
            tx.record_post_write()
        except Exception:
            pass
    try:
        outcome = tx.compensate(failure_code=failure_code)
    except Exception:
        outcome = None
    ok = isinstance(outcome, dict) and outcome.get("recovery") == "compensated"
    restored = False
    if ok:
        try:
            _changed, cleaned = compensation.cleanup_local(scene, pre_state, refs)
        except Exception:
            cleaned = False
        try:
            restored_index = common.restore_index(scene, pre_state["fingerprint"].get("index"))
        except Exception:
            restored_index = False
        restored = bool(cleaned and restored_index and compensation.unchanged(scene, pre_state))
        if restored:
            compensation.resync_baselines(checkpoint_refs, scene)
    if force_unknown:
        return common.failure(
            op, "modeling_recovery_required", detail=detail, scene_changed="unknown", recovery="needs_recovery"
        )
    if ok and restored:
        return common.failure(op, failure_code, detail=detail, scene_changed=False, recovery="compensated")
    return common.failure(
        op, "modeling_recovery_required", detail=detail, scene_changed="unknown", recovery="needs_recovery"
    )


def _commit_copy(tx, op, result, plan, scene, checkpoint_refs, pre_state):
    try:
        post = tx.record_post_write()
    except Exception as error:
        return _compensate_copy(
            op,
            tx,
            scene,
            pre_state,
            checkpoint_refs=checkpoint_refs,
            detail=error,
            failure_code="modeling_recovery_required",
            recorded=True,
        )
    parsed = compensation.parse_post(
        post,
        writes=plan.get("writes") or [],
        deletes=plan.get("deletes") or [],
        read_only=[ref["id"] for ref in checkpoint_refs],
    )
    if parsed is None:
        return _compensate_copy(
            op,
            tx,
            scene,
            pre_state,
            checkpoint_refs=checkpoint_refs,
            detail="post-write state does not match the derived plan",
            recorded=True,
        )
    committed, expected = parsed
    verified = tx.verify_commit(committed, expected_digests=expected)
    if isinstance(verified, dict) and verified.get("ok") is True:
        out = dict(result)
        out["op"] = op
        out["persistence"] = PERSISTENCE
        out["ok"] = True
        out["committed"] = True
        out["complete"] = True
        out["failure"] = None
        return out
    return _failure_payload(
        op,
        verified,
        fallback_code="modeling_recovery_required",
        fallback_recovery="needs_recovery",
        fallback_scene_changed=True,
    )


def _run_copy(op, args, context, scene, plan, normalized):
    try:
        checkpoint_refs = _copy_checkpoint_refs(scene, args)
    except resources.ModelingError as error:
        return _rejected(op, error.code, error.message)
    except Exception as error:
        return _rejected(op, "unsupported", error)
    try:
        pre_tx = compensation.snapshot(scene)
    except Exception as error:
        return _rejected(op, "unsupported", error)
    try:
        tx = _begin_tx(op, scene, checkpoint_refs, normalized)
    except resources.ModelingError as error:
        return _rejected(op, error.code, error.message)
    except Exception as error:
        return _rejected(op, "unsupported", error)
    try:
        pre_state = compensation.snapshot(scene)
    except Exception as error:
        compensation.compensate_tx(tx, op, detail=error, scene=scene, refs=checkpoint_refs)
        return _rejected(op, "unsupported", error)
    try:
        result = _handler_for(op)(args, context, scene=scene)
    except Exception as error:
        return _compensate_copy(
            op, tx, scene, pre_tx, checkpoint_refs=checkpoint_refs, detail=error, refs=[]
        )
    if not isinstance(result, dict):
        return _compensate_copy(
            op,
            tx,
            scene,
            pre_tx,
            checkpoint_refs=checkpoint_refs,
            detail="immediate handler returned an invalid result",
            refs=[],
        )
    if result.get("ok") is not True:
        return _handle_copy_failure(op, result, tx, scene, pre_tx, checkpoint_refs)
    created_refs = _copy_created_refs(op, result)
    try:
        normalized_result = _verify_copy_result(op, result, args, scene, pre_state)
    except _ScopeViolation as error:
        return _compensate_copy(
            op,
            tx,
            scene,
            pre_tx,
            checkpoint_refs=checkpoint_refs,
            detail=error,
            refs=created_refs,
            force_unknown=True,
        )
    except Exception as error:
        return _compensate_copy(
            op, tx, scene, pre_tx, checkpoint_refs=checkpoint_refs, detail=error, refs=created_refs
        )
    return _commit_copy(tx, op, normalized_result, plan, scene, checkpoint_refs, pre_tx)


def _handle_copy_failure(op, result, tx, scene, pre_state, checkpoint_refs):
    failure = result.get("failure") if isinstance(result, dict) else None
    failure = failure if isinstance(failure, dict) else {}
    code = failure.get("code")
    code = code if isinstance(code, str) and code.strip() else "unsupported"
    recovery_state = failure.get("recovery")
    scene_changed = failure.get("scene_changed")
    detail = result.get("detail") if isinstance(result, dict) else None
    if recovery_state == "rejected_before_write" and scene_changed is False:
        if compensation.unchanged(scene, pre_state):
            try:
                tx.release()
            except Exception as error:
                return _compensate_copy(
                    op,
                    tx,
                    scene,
                    pre_state,
                    checkpoint_refs=checkpoint_refs,
                    detail=error,
                )
            return common.failure(op, code, detail=detail, scene_changed=False, recovery="rejected_before_write")
        return _compensate_copy(
            op, tx, scene, pre_state, checkpoint_refs=checkpoint_refs, detail=detail
        )
    return _compensate_copy(
        op,
        tx,
        scene,
        pre_state,
        checkpoint_refs=checkpoint_refs,
        detail=detail,
        failure_code=code,
    )


def _run_guarded(op, args, context, scene, plan, normalized):
    if op in _PRIMITIVE_CREATE:
        return _run_creation(op, args, context, scene, plan)
    if op in _INDEPENDENT_COPY:
        return _run_copy(op, args, context, scene, plan, normalized)
    return _run_mutation(op, args, context, scene, plan, normalized)


def execute(op, value, trusted, *, scene=None):
    """Guard one trusted protected immediate action and return a bake-only receipt."""
    if op not in ACTIONS:
        return _rejected(op, "unsupported", "unsupported protected immediate action")
    normalized, error = guarded_write.validate_trusted_context(trusted)
    if error is not None:
        return _rejected(op, error[0], error[1])
    try:
        params = validate_args(op, value)
    except resources.ModelingError as failure:
        return _rejected(op, failure.code, failure.message)
    try:
        scene_obj = resources._scene(scene)
    except Exception:
        return _rejected(op, "unsupported", "Blender scene is unavailable")
    context = {
        "caller": normalized["caller"],
        "session": normalized["session"],
        "scope": normalized["scope"],
    }
    try:
        internal_args = convert_args(op, params, scene_obj)
        plan = _MODULE_FOR[op].build_write_plan(op, internal_args, context, scene=scene_obj)
        compensation.check_plan(op, plan, internal_args)
    except resources.ModelingError as failure:
        return _rejected(op, failure.code, failure.message)
    except Exception as failure:
        return _rejected(op, "unsupported", failure)
    actor = {"id": normalized["caller"]["id"], "role": normalized["caller"]["role"]}
    try:
        outcome = guarded_write.submit_coordinated(
            actor,
            plan,
            normalized,
            lambda: _run_guarded(op, internal_args, context, scene_obj, plan, normalized),
        )
    except Exception as failure:
        return _failure_payload(op, None, fallback_scene_changed="unknown", detail=failure)
    if isinstance(outcome, dict) and outcome.get("ok") is True:
        return outcome
    if isinstance(outcome, dict) and isinstance(outcome.get("failure"), dict):
        return _failure_payload(
            op,
            outcome,
            fallback_code="modeling_recovery_required",
            fallback_recovery="needs_recovery",
            fallback_scene_changed=True,
        )
    return _failure_payload(op, None, fallback_scene_changed="unknown")
