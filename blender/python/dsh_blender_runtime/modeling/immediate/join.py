# -*- coding: utf-8 -*-
"""World-space immediate join kernel (task 8.4, standalone pending wiring).

Every source object's full ``matrix_world`` (translation, rotation, non-uniform
scale and negative-determinant winding) is baked into the result mesh vertices,
so the joined object keeps all source geometry at its true world coordinates and
its own object transform becomes identity. Material slots are merged and face
material indices remapped; the first target keeps its stable resource identity
(revision advances), its ``dsh.owner`` tag unless explicitly overridden, and the
remaining source objects/meshes are consumed and tombstoned.

The legacy ``geometry.geo.join`` helper discards world transforms and its broken
behaviour is frozen by the 1.2 golden fixture, so this kernel is deliberately
standalone and never delegates to or aliases the old helper. The provisional
action name ``modeling_join_world_space`` is not declared in
``contracts/source/modeling.json`` or the generated registry yet; the public
modeling dispatcher rejects it until the integration owner wires declarations,
generators and descriptors. Importing this module does not import bpy or bmesh.
"""

import math

from .. import observe, resources, revisions, writesets

JOIN_WORLD_SPACE = "modeling_join_world_space"
PERSISTENCE = "bake"
ROLES = ("main", "sub")
JOIN_ERRORS = (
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
_OPTIONAL_KEYS = ("name", "owner")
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


def _bpy():
    import bpy

    return bpy


def _bmesh():
    import bmesh

    return bmesh


def _declared_code(code):
    return code if isinstance(code, str) and code in JOIN_ERRORS else "unsupported"


def _nonblank(value):
    return isinstance(value, str) and value.strip() != ""


def validate_join_args(args):
    """Validate the closed join argument schema and return normalized parameters."""
    if not isinstance(args, dict):
        raise resources.ModelingError("invalid_params", "join arguments must be an object")
    keys = set(args)
    required = {"targets"}
    optional = set(_OPTIONAL_KEYS)
    missing = sorted(required - keys)
    extra = sorted(keys - required - optional)
    if missing or extra:
        raise resources.ModelingError(
            "invalid_params",
            "arguments do not match the declared join schema",
            {"missing": missing, "extra": extra},
        )
    targets = args["targets"]
    if not isinstance(targets, list) or not targets:
        raise resources.ModelingError(
            "invalid_params", "targets must be a non-empty ordered list of object references"
        )
    refs = []
    seen = set()
    for item in targets:
        ref = resources.validate_ref(item)
        if ref["kind"] != "object":
            raise resources.ModelingError(
                "invalid_params", "join targets must be object resources", {"kind": ref["kind"]}
            )
        if ref["id"] in seen:
            raise resources.ModelingError("invalid_params", "join targets must be distinct", {"id": ref["id"]})
        seen.add(ref["id"])
        refs.append(ref)
    normalized = {"targets": refs, "name": None, "owner": None}
    for key in _OPTIONAL_KEYS:
        if key in args:
            value = args[key]
            if not _nonblank(value):
                raise resources.ModelingError("invalid_params", key + " must be a non-empty string", {key: value})
            normalized[key] = value
    return normalized


def validate_trusted_context(context):
    """Validate trusted caller/session/exclusive-scope facts independently of model args."""
    if not isinstance(context, dict):
        raise resources.ModelingError("caller_identity_required", "trusted modeling call context is required")
    if set(context) - {"caller", "session", "scope"}:
        raise resources.ModelingError("scope_forbidden", "trusted context contains unexpected fields")
    caller = context.get("caller")
    if not isinstance(caller, dict) or set(caller) - {"id", "role"}:
        raise resources.ModelingError("caller_identity_required", "trusted caller identity is required")
    caller_id = caller.get("id")
    role = caller.get("role")
    if not _nonblank(caller_id) or role not in ROLES:
        raise resources.ModelingError("caller_identity_required", "trusted caller identity is required")
    session = context.get("session")
    if not isinstance(session, dict) or set(session) - {"id", "active", "authorized"}:
        raise resources.ModelingError("session_required", "an active trusted session is required")
    session_id = session.get("id")
    if not _nonblank(session_id):
        raise resources.ModelingError("session_required", "an active trusted session is required")
    if session.get("active") is not True:
        raise resources.ModelingError("session_not_ready", "session is not active")
    if session.get("authorized") is not True:
        raise resources.ModelingError("scope_forbidden", "session is not authorized")
    scope = context.get("scope")
    if not isinstance(scope, dict) or set(scope) != {"id", "kind"}:
        raise resources.ModelingError("scope_forbidden", "exclusive session write scope is required")
    if scope.get("kind") != "exclusive" or scope.get("id") != session_id:
        raise resources.ModelingError("scope_forbidden", "exclusive session write scope is required")
    return {
        "caller": {"id": caller_id, "role": role},
        "session": {"id": session_id, "active": True, "authorized": True},
        "scope": {"id": session_id, "kind": "exclusive"},
    }


def _intent_from_params(params):
    parameters = {}
    for key in _OPTIONAL_KEYS:
        if params.get(key) is not None:
            parameters[key] = params[key]
    effects = ["merge_world_space", "bake_world_transform", "delete_source_objects"]
    if len(params["targets"]) > 1:
        effects.append("consume_source_objects")
    return {
        "verb": JOIN_WORLD_SPACE,
        "targets": [dict(ref) for ref in params["targets"]],
        "parameters": parameters,
        "effects": effects,
        "persistence": PERSISTENCE,
    }


def build_edit_intent(args):
    """Build a reviewable EditIntent for the world-space join."""
    return _intent_from_params(validate_join_args(args))


def _object_mesh_ref(ref, scene):
    resolved = resources.resolve(ref, scene=scene, check_revision=True)
    if resolved.ref["kind"] != "object":
        return None
    data = getattr(resolved.block, "data", None)
    if data is None or getattr(data, "id_type", None) != "MESH":
        return None
    try:
        return resources.current_ref(data, "mesh", scene=scene)
    except resources.ModelingError:
        return None


def _managed_mesh_ref(mesh, scene):
    if mesh is None:
        return None
    try:
        return resources.current_ref(mesh, "mesh", scene=scene)
    except resources.ModelingError:
        return None


def _append_unique(items, value):
    if value is not None and value not in items:
        items.append(value)


def build_write_plan(args, context=None, *, scene=None):
    """Validate args and trusted facts, then return a validated exclusive WritePlan."""
    params = validate_join_args(args)
    trusted = validate_trusted_context(context)
    intent = _intent_from_params(params)
    base_ref = params["targets"][0]
    consumed = params["targets"][1:]
    reads = [base_ref["id"]]
    writes = [base_ref["id"]]
    consumes = []
    deletes = []
    affected = [base_ref["id"]]
    for ref in consumed:
        reads.append(ref["id"])
        consumes.append(ref["id"])
        deletes.append(ref["id"])
        affected.append(ref["id"])
    if scene is not None:
        for ref in params["targets"]:
            mesh_ref = _object_mesh_ref(ref, scene)
            if mesh_ref is None:
                continue
            _append_unique(reads, mesh_ref["id"])
            _append_unique(deletes, mesh_ref["id"])
            _append_unique(affected, mesh_ref["id"])
    plan = {
        "version": writesets.PLAN_VERSION,
        "validated": True,
        "verb": JOIN_WORLD_SPACE,
        "reads": reads,
        "writes": writes,
        "consumes": consumes,
        "deletes": deletes,
        "affected": affected,
        "scope": {"kind": trusted["scope"]["kind"]},
        "exclusive_scope": trusted["scope"]["kind"] == "exclusive",
        "global_reads": [],
        "global_writes": [],
        "dependencies": {},
        "reasons": ["world_space_merge_bakes_transforms", "source_objects_and_meshes_consumed"],
        "unbounded": False,
        "intent": intent,
    }
    return writesets.validate_write_plan(plan)


def _resolved_mesh_ref_of_object(ob, scene):
    return _managed_mesh_ref(getattr(ob, "data", None), scene)


def _precheck_targets(params, scene):
    resolved = []
    for ref in params["targets"]:
        item = resources.resolve(ref, scene=scene, check_revision=True)
        if item.ref["kind"] != "object":
            raise resources.ModelingError("invalid_params", "join targets must be object resources")
        ob = item.block
        if getattr(ob, "type", None) != "MESH":
            raise resources.ModelingError(
                "unsupported", "join target object has no mesh geometry", {"type": getattr(ob, "type", None)}
            )
        data = getattr(ob, "data", None)
        if data is None or getattr(data, "id_type", None) != "MESH":
            raise resources.ModelingError("unsupported", "join target object has no mesh geometry")
        if len(ob.modifiers) > 0:
            raise resources.ModelingError(
                "unsupported", "join sources with modifiers are not supported; bake or remove modifiers first"
            )
        if len(ob.children) > 0:
            raise resources.ModelingError(
                "scope_conflict", "join targets with children must be unparented first"
            )
        if data.users != 1:
            raise resources.ModelingError(
                "scope_conflict", "join source meshes must be used only by their target object"
            )
        resolved.append(item)
    return resolved


def _merge_geometry(scene, resolved_targets):
    bpy = _bpy()
    bmesh = _bmesh()
    bpy.context.view_layer.update()
    bm = bmesh.new()
    materials = []
    slots_by_material = {}
    sources = []
    try:
        for item in resolved_targets:
            ob = item.block
            mesh = ob.data
            matrix = ob.matrix_world.copy()
            slot_map = []
            for material in mesh.materials:
                key = material.as_pointer() if material is not None else None
                if key not in slots_by_material:
                    slots_by_material[key] = len(materials)
                    materials.append(material)
                slot_map.append(slots_by_material[key])
            vert_start = len(bm.verts)
            face_start = len(bm.faces)
            bm.from_mesh(mesh)
            bm.verts.ensure_lookup_table()
            bm.faces.ensure_lookup_table()
            new_verts = [bm.verts[index] for index in range(vert_start, len(bm.verts))]
            if new_verts:
                bmesh.ops.transform(bm, matrix=matrix, verts=new_verts)
            new_faces = [bm.faces[index] for index in range(face_start, len(bm.faces))]
            if new_faces and matrix.determinant() < 0.0:
                bmesh.ops.reverse_faces(bm, faces=new_faces)
            for face in new_faces:
                old_index = int(face.material_index)
                if 0 <= old_index < len(slot_map):
                    face.material_index = slot_map[old_index]
                else:
                    face.material_index = slot_map[0] if slot_map else 0
            sources.append(
                {
                    "id": item.ref["id"],
                    "vertices": len(mesh.vertices),
                    "faces": len(mesh.polygons),
                    "triangles": sum(max(0, len(polygon.vertices) - 2) for polygon in mesh.polygons),
                    "materials": [material.name if material is not None else None for material in mesh.materials],
                }
            )
        return {"bm": bm, "materials": materials, "sources": sources}
    except Exception:
        bm.free()
        raise


def _apply_join(scene, resolved_targets, params, merged, state):
    bpy = _bpy()
    from mathutils import Matrix

    base_item = resolved_targets[0]
    base_ob = base_item.block
    old_base_mesh = base_ob.data
    old_base_mesh_ref = _managed_mesh_ref(old_base_mesh, scene)
    consumed = []
    for item in resolved_targets[1:]:
        ob = item.block
        consumed.append(
            {
                "ref": item.ref,
                "mesh": ob.data,
                "mesh_ref": _managed_mesh_ref(ob.data, scene),
            }
        )
    result_name = params["name"] or base_ob.name
    bm = merged["bm"]
    state["mutated"] = True
    new_mesh = bpy.data.meshes.new(result_name)
    try:
        bm.to_mesh(new_mesh)
    finally:
        bm.free()
        merged["bm"] = None
    for material in merged["materials"]:
        new_mesh.materials.append(material)
    new_mesh.update()
    base_ob.data = new_mesh
    base_ob.matrix_world = Matrix.Identity(4)
    for entry in consumed:
        resources.delete(entry["ref"], scene=scene)
    for entry in consumed:
        mesh = entry["mesh"]
        if entry["mesh_ref"] is not None:
            resources.delete(entry["mesh_ref"], scene=scene)
        elif mesh.users == 0:
            bpy.data.meshes.remove(mesh)
    if old_base_mesh_ref is not None:
        resources.delete(old_base_mesh_ref, scene=scene)
    elif old_base_mesh.users == 0 and old_base_mesh != new_mesh:
        bpy.data.meshes.remove(old_base_mesh)
    if params["name"]:
        base_ob.name = params["name"]
        new_mesh.name = params["name"]
    if params["owner"]:
        base_ob["dsh.owner"] = str(params["owner"])
    new_mesh_ref = resources.adopt(new_mesh, "mesh", scene=scene)
    changed = ["data", "matrix_world"]
    if params["name"]:
        changed.append("name")
    if params["owner"]:
        changed.append("custom_properties")
    commit = revisions.commit_change(base_item.ref, changed, scene=scene)
    return {
        "base_ref": commit["target"],
        "mesh_ref": new_mesh_ref,
        "consumed": consumed,
        "base_ob": base_ob,
        "sources": merged["sources"],
        "material_names": [material.name if material is not None else None for material in merged["materials"]],
    }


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


def _artifact(operator_observation):
    return [
        {
            "id": "obs-" + operator_observation["target"]["id"],
            "kind": "observation",
            "reference": operator_observation["digest"],
        }
    ]


def _failure(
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
        "op": JOIN_WORLD_SPACE,
        "targets": list(targets or []),
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {
            "code": _declared_code(code),
            "scene_changed": scene_changed,
            "recovery": recovery,
        },
    }
    if detail is not None:
        result["detail"] = str(detail)[:300]
    return result


def _prepare_join(args, context, scene):
    params = validate_join_args(args)
    validate_trusted_context(context)
    scene_obj = resources._scene(scene)
    plan = build_write_plan(args, context, scene=scene_obj)
    resolved = _precheck_targets(params, scene_obj)
    merged = _merge_geometry(scene_obj, resolved)
    return params, scene_obj, plan, resolved, merged


def _success_receipt(requested, plan, outcome, operator_observation):
    base_ref = outcome["base_ref"]
    base_ob = outcome["base_ob"]
    consumed_refs = [dict(entry["ref"]) for entry in outcome["consumed"]]
    owner_tag = base_ob.get("dsh.owner")
    return {
        "ok": True,
        "committed": True,
        "complete": True,
        "op": JOIN_WORLD_SPACE,
        "targets": requested,
        "affected": [dict(base_ref)] + consumed_refs,
        "persistence": PERSISTENCE,
        "observations": [operator_observation],
        "artifacts": _artifact(operator_observation),
        "failure": None,
        "intent": plan["intent"],
        "plan": plan,
        "joined": {
            "base": dict(base_ref),
            "mesh": dict(outcome["mesh_ref"]),
            "consumed": consumed_refs,
            "consumed_meshes": [
                dict(entry["mesh_ref"]) if entry["mesh_ref"] is not None else None
                for entry in outcome["consumed"]
            ],
            "name": base_ob.name,
            "owner": owner_tag if isinstance(owner_tag, str) and owner_tag else None,
            "materials": list(outcome["material_names"]),
            "world_space": True,
            "sources": [dict(source) for source in outcome["sources"]],
        },
    }


def handle_join(args, context=None, *, scene=None):
    """Execute one world-space join intent under trusted exclusive write scope."""
    try:
        params = validate_join_args(args)
    except resources.ModelingError as error:
        return _failure(_declared_code(error.code), detail=error.message)
    except Exception as error:
        return _failure("unsupported", detail=str(error))
    requested = [dict(ref) for ref in params["targets"]]
    try:
        params, scene_obj, plan, resolved, merged = _prepare_join(args, context, scene)
    except resources.ModelingError as error:
        return _failure(_declared_code(error.code), targets=requested, detail=error.message)
    except Exception as error:
        return _failure("unsupported", targets=requested, detail=str(error))
    state = {"mutated": False}
    try:
        outcome = _apply_join(scene_obj, resolved, params, merged, state)
    except Exception as error:
        if merged.get("bm") is not None:
            merged["bm"].free()
            merged["bm"] = None
        message = error.message if isinstance(error, resources.ModelingError) else str(error)
        if state["mutated"]:
            return _failure(
                "modeling_recovery_required",
                targets=requested,
                detail=message,
                scene_changed="unknown",
                recovery="needs_recovery",
            )
        code = error.code if isinstance(error, resources.ModelingError) else "unsupported"
        return _failure(_declared_code(code), targets=requested, detail=message)
    base_ref = outcome["base_ref"]
    try:
        raw_observation = observe.observe(base_ref, "evaluated", scene=scene_obj)
        operator_observation = _operator_observation(raw_observation, base_ref)
    except Exception as error:
        return _failure(
            "modeling_recovery_required",
            targets=requested,
            detail=str(error),
            scene_changed=True,
            recovery="needs_recovery",
        )
    return _success_receipt(requested, plan, outcome, operator_observation)


def dispatch(op, args, context=None, *, scene=None):
    """Dispatch the standalone join kernel action; unknown ops fail closed."""
    if op != JOIN_WORLD_SPACE:
        return _failure("unsupported", detail="unknown modeling join action")
    return handle_join(args, context, scene=scene)
