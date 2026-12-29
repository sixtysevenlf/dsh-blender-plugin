# -*- coding: utf-8 -*-
"""World-space immediate join kernel helpers (task 8.4).

Every source object's full ``matrix_world`` (translation, rotation, non-uniform
scale and negative-determinant winding) is baked into the result mesh vertices,
so the joined object keeps all source geometry at its true world coordinates and
its own object transform becomes identity. Material slots are merged and face
material indices remapped; the first target keeps its stable resource identity
(revision advances) and its ``dsh.owner`` tag. The remaining source objects and
their exclusive meshes are consumed and tombstoned.

This module holds validation, WritePlan derivation and the geometry application
helpers only; it exposes no unguarded destructive entry point. The formal
``modeling_join_world_space`` action runs through
``modeling.actions.protected_join.execute`` under the shared guarded-write
coordinator and scoped checkpoint. Importing this module does not import bpy or
bmesh.
"""

import math

from .. import resources, revisions, writesets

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
_ALLOWED_KEYS = frozenset(("targets", "name", "persistence", "consume_sources"))
_REQUIRED_KEYS = frozenset(("targets", "persistence", "consume_sources"))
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


def _nonblank(value):
    return isinstance(value, str) and value.strip() != ""


def validate_join_args(args):
    """Validate the closed join schema and return normalized parameters."""
    if not isinstance(args, dict):
        raise resources.ModelingError("invalid_params", "join arguments must be an object")
    keys = set(args)
    missing = sorted(_REQUIRED_KEYS - keys)
    extra = sorted(keys - _ALLOWED_KEYS)
    if missing or extra:
        raise resources.ModelingError(
            "invalid_params",
            "arguments do not match the declared join schema",
            {"missing": missing, "extra": extra},
        )
    targets = args["targets"]
    if not isinstance(targets, list) or len(targets) < 2:
        raise resources.ModelingError(
            "invalid_params", "targets must be an ordered list of at least two object references"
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
    if args["persistence"] != PERSISTENCE:
        raise resources.ModelingError(
            "invalid_params", "persistence must be bake", {"persistence": args["persistence"]}
        )
    if args["consume_sources"] is not True:
        raise resources.ModelingError(
            "invalid_params",
            "consume_sources must be explicitly true",
            {"consume_sources": args["consume_sources"]},
        )
    normalized = {"targets": refs, "name": None, "persistence": PERSISTENCE, "consume_sources": True}
    if "name" in args:
        if not _nonblank(args["name"]):
            raise resources.ModelingError("invalid_params", "name must be a non-empty string", {"name": args["name"]})
        normalized["name"] = args["name"]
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
    parameters = {"consume_sources": True}
    if params.get("name") is not None:
        parameters["name"] = params["name"]
    return {
        "verb": JOIN_WORLD_SPACE,
        "targets": [dict(ref) for ref in params["targets"]],
        "parameters": parameters,
        "effects": ["merge_world_space", "bake_world_transform", "consume_source_objects"],
        "persistence": PERSISTENCE,
    }


def build_edit_intent(args):
    """Build a reviewable EditIntent for the world-space join."""
    return _intent_from_params(validate_join_args(args))


def object_mesh_ref(ref, scene):
    """Resolve one object target and return its managed mesh reference."""
    resolved = resources.resolve(ref, scene=scene, check_revision=True)
    if resolved.ref["kind"] != "object":
        raise resources.ModelingError("invalid_params", "join targets must be object resources")
    data = getattr(resolved.block, "data", None)
    if data is None or getattr(data, "id_type", None) != "MESH":
        raise resources.ModelingError("unsupported", "join target object has no mesh geometry")
    return resources.current_ref(data, "mesh", scene=scene)


def managed_mesh_ref(mesh, scene):
    """Return the current managed mesh ref for a data-block."""
    if mesh is None:
        return None
    return resources.current_ref(mesh, "mesh", scene=scene)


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
            mesh_ref = object_mesh_ref(ref, scene)
            _append_unique(reads, mesh_ref["id"])
            _append_unique(deletes, mesh_ref["id"])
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


def precheck_targets(params, scene):
    """Resolve targets and reject unsupported, shared, parented or modified sources."""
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
            raise resources.ModelingError("scope_conflict", "join targets with children must be unparented first")
        if getattr(ob, "parent", None) is not None:
            raise resources.ModelingError("scope_conflict", "join targets with parents must be unparented first")
        if data.users != 1:
            raise resources.ModelingError(
                "scope_conflict", "join source meshes must be used only by their target object"
            )
        managed_mesh_ref(data, scene)
        resolved.append(item)
    return resolved


def target_mesh_refs(resolved_targets, scene):
    """Return the managed mesh refs for already resolved target objects."""
    return [managed_mesh_ref(item.block.data, scene) for item in resolved_targets]


def merge_geometry(scene, resolved_targets):
    """Merge source meshes into one bmesh in world space with remapped materials."""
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


def apply_join(scene, resolved_targets, params, merged, state):
    """Apply the prepared world-space merge to the scene and commit the base revision."""
    bpy = _bpy()
    from mathutils import Matrix

    base_item = resolved_targets[0]
    base_ob = base_item.block
    old_base_mesh = base_ob.data
    old_base_mesh_ref = managed_mesh_ref(old_base_mesh, scene)
    consumed = []
    for item in resolved_targets[1:]:
        ob = item.block
        consumed.append(
            {
                "ref": item.ref,
                "mesh": ob.data,
                "mesh_ref": managed_mesh_ref(ob.data, scene),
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
    if params["name"]:
        base_ob.name = params["name"]
        new_mesh.name = params["name"]
    new_mesh_ref = resources.adopt(new_mesh, "mesh", scene=scene)
    changed = ["data", "matrix_world"]
    if params["name"]:
        changed.append("name")
    commit = revisions.commit_change(base_item.ref, changed, scene=scene)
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


def operator_observation(observation, target_ref):
    """Normalize a real observation into the compact operator receipt shape."""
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


def observation_artifact(operator_observation):
    """Build the single observation artifact for a compact operator observation."""
    return [
        {
            "id": "obs-" + operator_observation["target"]["id"],
            "kind": "observation",
            "reference": operator_observation["digest"],
        }
    ]
