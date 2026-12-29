# -*- coding: utf-8 -*-
"""Shared helpers for the 8.3 immediate geometry family kernel.

The kernel is standalone and not wired into generated declarations or public
dispatch yet. Importing this module does not import bpy or bmesh; concrete
Blender calls live inside function bodies so validation, intents and write plans
stay pure and testable.
"""

import json
import math
import re

from .. import checkpoint, observe, resources, revisions, writesets

PERSISTENCE = "bake"
IMMEDIATE_ERRORS = (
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
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_ROLES = ("main", "sub")
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")


def bpy_module():
    import bpy

    return bpy


def bmesh_module():
    import bmesh

    return bmesh


def declared_code(code):
    return code if isinstance(code, str) and code in IMMEDIATE_ERRORS else "unsupported"


def nonblank(value):
    return isinstance(value, str) and value.strip() != ""


def is_finite(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def finite_number(value, label):
    if not is_finite(value):
        raise resources.ModelingError("invalid_params", label + " must be a finite number", {label: value})
    return float(value)


def positive_number(value, label):
    number = finite_number(value, label)
    if number <= 0.0:
        raise resources.ModelingError("invalid_params", label + " must be > 0", {label: value})
    return number


def angle_deg(value, label, maximum=180.0):
    number = finite_number(value, label)
    if number < 0.0 or number > maximum:
        raise resources.ModelingError(
            "invalid_params", label + " must be in [0, %g]" % maximum, {label: value}
        )
    return number


def vec3(value, label):
    if not isinstance(value, (list, tuple)) or len(value) != 3:
        raise resources.ModelingError("invalid_params", label + " must be a list of three numbers")
    return [finite_number(item, label + "[%d]" % index) for index, item in enumerate(value)]


def integer_in_range(value, label, minimum, maximum):
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum or value > maximum:
        raise resources.ModelingError(
            "invalid_params",
            label + " must be an integer in [%d, %d]" % (minimum, maximum),
            {label: value},
        )
    return value


def check_keys(args, required=(), optional=()):
    if not isinstance(args, dict):
        raise resources.ModelingError("invalid_params", "arguments must be an object")
    keys = set(args)
    required_set = set(required)
    optional_set = set(optional)
    missing = sorted(required_set - keys)
    extra = sorted(keys - required_set - optional_set)
    if missing or extra:
        raise resources.ModelingError(
            "invalid_params",
            "arguments do not match the declared immediate geometry schema",
            {"missing": missing, "extra": extra},
        )
    return args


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
    if not nonblank(caller_id) or role not in _ROLES:
        raise resources.ModelingError("caller_identity_required", "trusted caller identity is required")
    session = context.get("session")
    if not isinstance(session, dict) or set(session) - {"id", "active", "authorized"}:
        raise resources.ModelingError("session_required", "an active trusted session is required")
    session_id = session.get("id")
    if not nonblank(session_id):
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


def require_scene(scene=None):
    return resources._scene(scene)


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
            if not is_finite(item):
                return None
            numbers.append(float(item))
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


def _revision_map(raw, target_ref):
    revisions_map = {}
    if isinstance(raw, dict):
        for resource_id, entry in raw.items():
            if not isinstance(resource_id, str):
                continue
            if isinstance(entry, dict):
                if entry.get("status", "live") != "live":
                    continue
                revision = entry.get("revision")
            else:
                revision = entry
            if isinstance(revision, int) and not isinstance(revision, bool) and revision >= 1:
                revisions_map[resource_id] = revision
    revisions_map[target_ref["id"]] = target_ref["revision"]
    return revisions_map


def operator_observation(observation, target_ref):
    return {
        "target": dict(target_ref),
        "view": observation["view"],
        "revisions": _revision_map(observation.get("revisions"), target_ref),
        "digest": observation["digest"],
        "coverage": _coverage_string(observation.get("coverage")),
        "data": _compact_observation_data(observation.get("data")),
    }


def artifact_for(operator_observation):
    return {
        "id": "obs-" + operator_observation["target"]["id"],
        "kind": "observation",
        "reference": operator_observation["digest"],
    }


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
        "op": op,
        "targets": list(targets or []),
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


def success(op, *, targets, affected, observations, artifacts, extra, persistence=PERSISTENCE):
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
    result.update(extra)
    return result


def build_intent(verb, *, targets=(), parameters=None, effects=(), persistence=PERSISTENCE):
    return {
        "verb": verb,
        "targets": [dict(ref) for ref in targets],
        "parameters": dict(parameters or {}),
        "effects": list(effects),
        "persistence": persistence,
    }


def build_plan(
    verb,
    intent,
    *,
    reads=(),
    writes=(),
    consumes=(),
    deletes=(),
    affected=(),
    reasons=(),
    dependencies=None,
):
    plan = {
        "version": writesets.PLAN_VERSION,
        "validated": True,
        "verb": verb,
        "reads": list(reads),
        "writes": list(writes),
        "consumes": list(consumes),
        "deletes": list(deletes),
        "affected": list(affected),
        "scope": {"kind": "exclusive"},
        "exclusive_scope": True,
        "global_reads": [],
        "global_writes": [],
        "dependencies": dict(dependencies or {}),
        "reasons": list(reasons),
        "unbounded": False,
        "intent": intent,
    }
    return writesets.validate_write_plan(plan)


def managed_mesh_ref(mesh, scene):
    if mesh is None:
        return None
    try:
        return resources.current_ref(mesh, "mesh", scene=scene)
    except resources.ModelingError:
        return None


def plan_ids(ref, scene):
    ids = [ref["id"]]
    if scene is None:
        return ids
    try:
        resolved = resources.resolve(ref, scene=scene, check_revision=False)
    except resources.ModelingError:
        return ids
    mesh_ref = managed_mesh_ref(getattr(resolved.block, "data", None), scene)
    if mesh_ref is not None and mesh_ref["id"] not in ids:
        ids.append(mesh_ref["id"])
    return ids


def resolve_object(ref, scene, *, role="target", mutable=False):
    if ref["kind"] != "object":
        raise resources.ModelingError("invalid_params", role + " must be an object resource", {"kind": ref["kind"]})
    resolved = resources.resolve(ref, scene=scene, check_revision=True)
    ob = resolved.block
    data = getattr(ob, "data", None)
    if getattr(ob, "type", None) != "MESH" or data is None or getattr(data, "id_type", None) != "MESH":
        raise resources.ModelingError(
            "unsupported", role + " object has no mesh geometry", {"type": getattr(ob, "type", None)}
        )
    if mutable:
        if len(ob.modifiers) > 0:
            raise resources.ModelingError(
                "unsupported",
                role + " object with modifiers is not supported; bake or remove modifiers first",
            )
        if data.users != 1:
            raise resources.ModelingError(
                "scope_conflict", role + " mesh must be used only by its target object"
            )
    return resolved


def mm_to_units(width_mm, scene):
    scale = 1.0
    try:
        raw = scene.unit_settings.scale_length
        if is_finite(raw) and float(raw) > 0.0:
            scale = float(raw)
    except (AttributeError, TypeError):
        scale = 1.0
    return float(width_mm) / (1000.0 * scale)


def index_raw(scene):
    try:
        return scene.get(resources.INDEX_NAMESPACE)
    except Exception:
        return None


def restore_index(scene, raw):
    try:
        if raw is None:
            if resources.INDEX_NAMESPACE in scene.keys():
                del scene[resources.INDEX_NAMESPACE]
        else:
            scene[resources.INDEX_NAMESPACE] = raw
        return scene.get(resources.INDEX_NAMESPACE) == raw
    except Exception:
        return False


def scene_fingerprint(scene):
    bpy = bpy_module()
    return {
        "objects": sorted(ob.as_pointer() for ob in bpy.data.objects),
        "scene_objects": sorted(ob.as_pointer() for ob in scene.objects),
        "meshes": sorted(mesh.as_pointer() for mesh in bpy.data.meshes),
        "index": index_raw(scene),
    }


def fingerprint_restored(scene, before):
    try:
        return scene_fingerprint(scene) == before
    except Exception:
        return False


def remove_raw_objects(names):
    bpy = bpy_module()
    ok = True
    for name in reversed(list(names or ())):
        ob = bpy.data.objects.get(name)
        if ob is None:
            continue
        try:
            bpy.data.objects.remove(ob, do_unlink=True)
        except Exception:
            ok = False
    return ok


def remove_raw_meshes(names):
    bpy = bpy_module()
    ok = True
    for name in reversed(list(names or ())):
        mesh = bpy.data.meshes.get(name)
        if mesh is None or mesh.users != 0:
            continue
        try:
            bpy.data.meshes.remove(mesh)
        except Exception:
            ok = False
    return ok


def cleanup_blocks(scene, index_before, *, refs=(), object_names=(), mesh_names=()):
    """Delete only locally created resources/blocks and restore the scene index snapshot."""
    ok = True
    for ref in reversed(list(refs or ())):
        try:
            resources.delete(ref, scene=scene)
        except Exception:
            ok = False
    if not remove_raw_objects(object_names):
        ok = False
    if not remove_raw_meshes(mesh_names):
        ok = False
    if not restore_index(scene, index_before):
        ok = False
    return ok


def clone_mesh(source, name):
    """Create a fresh unmanaged mesh copy with geometry flags and material slots preserved."""
    bpy = bpy_module()
    bmesh = bmesh_module()
    mesh = bpy.data.meshes.new(name)
    bm = bmesh.new()
    try:
        bm.from_mesh(source)
        bm.to_mesh(mesh)
    finally:
        bm.free()
    for material in source.materials:
        mesh.materials.append(material)
    mesh.update()
    return mesh


def copy_materials(source, target):
    if len(target.materials) == 0:
        for material in source.materials:
            target.materials.append(material)


def remove_scratch_objects(names, mesh_names):
    remove_raw_objects(names)
    remove_raw_meshes(mesh_names)


def snapshot_target(resolved, scene, *, pending_meshes=()):
    """Snapshot the visible target state needed for local rollback and verification."""
    ob = resolved.block
    ref = resolved.ref
    old_mesh = ob.data
    old_mesh_ref = managed_mesh_ref(old_mesh, scene)
    fingerprint = scene_fingerprint(scene)
    pending = [mesh for mesh in pending_meshes if mesh is not None]
    if pending:
        pointers = {mesh.as_pointer() for mesh in pending}
        fingerprint["meshes"] = [pointer for pointer in fingerprint["meshes"] if pointer not in pointers]
    return {
        "scene": scene,
        "ref": dict(ref),
        "ob": ob,
        "data": old_mesh,
        "data_ref": dict(old_mesh_ref) if old_mesh_ref is not None else None,
        "record": ob.get(resources.NAMESPACE),
        "had_guard": "dsh_boolean_guard" in ob.keys(),
        "guard": ob.get("dsh_boolean_guard"),
        "fingerprint": fingerprint,
        "target_digest": checkpoint.resource_digest(ref, scene=scene),
        "mesh_digest": checkpoint._mesh_digest(old_mesh),
    }


def rollback_replacement(state, new_mesh_ref, new_mesh_name):
    """Restore the target object/mesh identity locally after a failed replacement."""
    scene = state["scene"]
    ob = state["ob"]
    ok = True
    try:
        ob.data = state["data"]
        if state["had_guard"]:
            ob["dsh_boolean_guard"] = state["guard"]
        elif "dsh_boolean_guard" in ob.keys():
            del ob["dsh_boolean_guard"]
        if state["record"] is not None:
            ob[resources.NAMESPACE] = state["record"]
    except Exception:
        ok = False
    if new_mesh_ref is not None:
        try:
            resources.delete(new_mesh_ref, scene=scene)
        except Exception:
            ok = False
    if not remove_raw_meshes([new_mesh_name]):
        ok = False
    if not restore_index(scene, state["fingerprint"]["index"]):
        ok = False
    try:
        revisions.remember_observation_baselines(state["ref"], scene=scene)
    except Exception:
        ok = False
    return bool(ok and verify_replacement_restored(state))


def verify_replacement_restored(state):
    scene = state["scene"]
    ob = state["ob"]
    try:
        if scene_fingerprint(scene) != state["fingerprint"]:
            return False
        if ob.data is not state["data"]:
            return False
        if state["had_guard"]:
            if ob.get("dsh_boolean_guard") != state["guard"]:
                return False
        elif "dsh_boolean_guard" in ob.keys():
            return False
        if ob.get(resources.NAMESPACE) != state["record"]:
            return False
        ref = state["ref"]
        if resources.resolve(ref, scene=scene, check_revision=True).ref != ref:
            return False
        if checkpoint.resource_digest(ref, scene=scene) != state["target_digest"]:
            return False
        if state["data_ref"] is not None:
            if resources.resolve(state["data_ref"], scene=scene, check_revision=True).ref != state["data_ref"]:
                return False
        if checkpoint._mesh_digest(ob.data) != state["mesh_digest"]:
            return False
    except Exception:
        return False
    return True


def finalize_replacement(state, consumed=()):
    """Delete the replaced old mesh and any explicitly consumed cutter resources."""
    scene = state["scene"]
    bpy = bpy_module()
    if state["data_ref"] is not None:
        resources.delete(state["data_ref"], scene=scene)
    else:
        old_mesh = state["data"]
        if old_mesh.users == 0:
            bpy.data.meshes.remove(old_mesh)
    for entry in consumed:
        resources.delete(entry["ref"], scene=scene)
        mesh_ref = entry.get("mesh_ref")
        if mesh_ref is not None:
            resources.delete(mesh_ref, scene=scene)
        else:
            mesh = entry.get("mesh")
            if mesh is not None and mesh.users == 0:
                bpy.data.meshes.remove(mesh)


def complete_replacement(op, outcome, *, plan, targets, domain_key, domain, consumed=()):
    """Finalize a committed replacement mesh and build its success receipt."""
    try:
        finalize_replacement(outcome["state"], consumed=consumed)
    except Exception as error:
        return failure(
            op,
            "modeling_recovery_required",
            targets=targets,
            detail=str(error),
            scene_changed="unknown",
            recovery="needs_recovery",
        )
    observation = outcome["observation"]
    affected = [outcome["new_target_ref"]] + [dict(entry["ref"]) for entry in consumed]
    extra = {"intent": plan["intent"], "plan": plan, domain_key: domain}
    return success(
        op,
        targets=targets,
        affected=affected,
        observations=[observation],
        artifacts=[artifact_for(observation)],
        extra=extra,
    )


def commit_new_mesh(scene, resolved, new_mesh, *, guard_info=None, changed_fields=("data",)):
    """Assign new_mesh to the target, adopt it, advance the revision and observe.

    On any exception the target is restored locally and verified; the caller
    turns the outcome into a compensated or needs_recovery failure receipt.
    """
    try:
        state = snapshot_target(resolved, scene, pending_meshes=[new_mesh])
    except Exception as error:
        remove_raw_meshes([new_mesh.name])
        return {"ok": False, "error": error, "restored": True, "state": None}
    ob = state["ob"]
    new_mesh_name = new_mesh.name
    new_mesh_ref = None
    try:
        ob.data = new_mesh
        if guard_info is not None:
            ob["dsh_boolean_guard"] = json.dumps(guard_info, sort_keys=True)
        elif "dsh_boolean_guard" in ob.keys():
            del ob["dsh_boolean_guard"]
        new_mesh_ref = resources.adopt(new_mesh, "mesh", scene=scene)
        commit = revisions.commit_change(state["ref"], list(changed_fields or ("data",)), scene=scene)
        new_target_ref = commit["target"]
        raw_observation = observe.observe(new_target_ref, "evaluated", scene=scene)
        observation = operator_observation(raw_observation, new_target_ref)
        return {
            "ok": True,
            "state": state,
            "new_target_ref": new_target_ref,
            "new_mesh_ref": new_mesh_ref,
            "observation": observation,
        }
    except Exception as error:
        restored = rollback_replacement(state, new_mesh_ref, new_mesh_name)
        return {"ok": False, "error": error, "restored": restored, "state": state}


def replacement_failure(op, error, restored, *, targets):
    code = error.code if isinstance(error, resources.ModelingError) else "unsupported"
    message = error.message if isinstance(error, resources.ModelingError) else str(error)
    if restored:
        return failure(op, code, targets=targets, detail=message, scene_changed=False, recovery="compensated")
    return failure(
        op,
        "modeling_recovery_required",
        targets=targets,
        detail=message,
        scene_changed="unknown",
        recovery="needs_recovery",
    )


class CreationBatch:
    """Track locally created resources/blocks so a failed call rolls back only them."""

    def __init__(self, scene, preexisting_meshes=()):
        self.scene = scene
        self.fingerprint = scene_fingerprint(scene)
        preexisting = [mesh for mesh in preexisting_meshes if mesh is not None]
        if preexisting:
            pointers = {mesh.as_pointer() for mesh in preexisting}
            self.fingerprint["meshes"] = [
                pointer for pointer in self.fingerprint["meshes"] if pointer not in pointers
            ]
        self.index_before = index_raw(scene)
        self.refs = []
        self.object_names = []
        self.mesh_names = [mesh.name for mesh in preexisting]

    def add(self, mesh, name, owner=None, collection=None):
        bpy = bpy_module()
        if mesh.name not in self.mesh_names:
            self.mesh_names.append(mesh.name)
        ob = bpy.data.objects.new(name, mesh)
        self.object_names.append(ob.name)
        target_collection = collection if collection is not None else self.scene.collection
        target_collection.objects.link(ob)
        if owner is not None:
            ob["dsh.owner"] = str(owner)
        mesh_ref = resources.adopt(mesh, "mesh", scene=self.scene)
        self.refs.append(mesh_ref)
        object_ref = resources.adopt(ob, "object", scene=self.scene)
        self.refs.append(object_ref)
        return {"object": ob, "object_ref": object_ref, "mesh_ref": mesh_ref, "name": ob.name}

    def rollback(self):
        ok = cleanup_blocks(
            self.scene,
            self.index_before,
            refs=self.refs,
            object_names=self.object_names,
            mesh_names=self.mesh_names,
        )
        return bool(ok and fingerprint_restored(self.scene, self.fingerprint))


def create_single_object(scene, mesh, name, owner=None, collection=None):
    """Register one new object/mesh pair and take its evaluated observation."""
    batch = CreationBatch(scene, preexisting_meshes=[mesh])
    try:
        item = batch.add(mesh, name, owner=owner, collection=collection)
        raw_observation = observe.observe(item["object_ref"], "evaluated", scene=scene)
        item["observation"] = operator_observation(raw_observation, item["object_ref"])
        return {"ok": True, "batch": batch, **item}
    except Exception as error:
        restored = batch.rollback()
        return {"ok": False, "error": error, "restored": restored}


def valid_vec3(value):
    return (
        isinstance(value, (list, tuple))
        and len(value) == 3
        and all(is_finite(item) for item in value)
    )


def valid_bounds(bounds):
    if not isinstance(bounds, dict):
        return False
    for key in ("min", "max", "size"):
        if not valid_vec3(bounds.get(key)):
            return False
    low, high, size = bounds["min"], bounds["max"], bounds["size"]
    for index in range(3):
        if float(high[index]) < float(low[index]) - 1e-9:
            return False
        expected = float(high[index]) - float(low[index])
        if abs(float(size[index]) - expected) > max(1e-6, abs(expected) * 1e-5):
            return False
    return True


def valid_counts(counts):
    if not isinstance(counts, dict):
        return False
    for key in _COUNT_KEYS:
        if key in counts:
            value = counts[key]
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                return False
    if counts.get("objects") != 1 or counts.get("instances") != 0:
        return False
    for key in ("vertices", "edges", "faces", "triangles"):
        value = counts.get(key)
        if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
            return False
    return True


def verify_observation(value, target_ref, *, mesh_ref=None, require_mesh=False):
    if not isinstance(value, dict):
        raise ValueError("observation is invalid")
    if resources.validate_ref(value.get("target")) != target_ref:
        raise ValueError("observation target does not match")
    if value.get("view") != "evaluated" or value.get("coverage") != "complete":
        raise ValueError("observation view or coverage is incomplete")
    digest = value.get("digest")
    if not isinstance(digest, str) or not _SHA256_RE.match(digest):
        raise ValueError("observation digest is invalid")
    revisions = value.get("revisions")
    if not isinstance(revisions, dict) or revisions.get(target_ref["id"]) != target_ref["revision"]:
        raise ValueError("observation revisions do not cover the target")
    if require_mesh:
        if mesh_ref is None or resources.validate_ref(mesh_ref)["kind"] != "mesh":
            raise ValueError("observation mesh reference is invalid")
        if revisions.get(mesh_ref["id"]) != mesh_ref["revision"]:
            raise ValueError("observation revisions do not cover the mesh")
    data = value.get("data")
    if not isinstance(data, dict) or data.get("space") != "world" or data.get("empty") is not False:
        raise ValueError("observation data is incomplete")
    if not valid_counts(data.get("counts")):
        raise ValueError("observation counts are invalid")
    if not valid_bounds(data.get("bounds")):
        raise ValueError("observation bounds are invalid")
    for raw_key in ("vertices", "edges", "faces", "material_indices", "normals"):
        if raw_key in data:
            raise ValueError("observation data leaks raw arrays")
    return value


def verify_artifacts(artifacts, observations):
    if not isinstance(artifacts, list) or len(artifacts) != len(observations):
        raise ValueError("observation artifacts are missing")
    for artifact, observation in zip(artifacts, observations):
        target = observation["target"]
        expected = {"id": "obs-" + target["id"], "kind": "observation", "reference": observation["digest"]}
        if not isinstance(artifact, dict) or artifact != expected:
            raise ValueError("observation artifact does not match")


def mesh_geometry_counts(ob):
    mesh = getattr(ob, "data", None)
    vertices = getattr(mesh, "vertices", None)
    edges = getattr(mesh, "edges", None)
    polygons = getattr(mesh, "polygons", None)
    if vertices is None or edges is None or polygons is None:
        return None
    triangles = 0
    for polygon in polygons:
        triangles += max(0, len(getattr(polygon, "vertices", ())) - 2)
    return {
        "vertices": len(vertices),
        "edges": len(edges),
        "faces": len(polygons),
        "triangles": triangles,
        "objects": 1,
        "instances": 0,
    }


def mesh_world_bounds(ob):
    mesh = getattr(ob, "data", None)
    matrix = getattr(ob, "matrix_world", None)
    vertices = getattr(mesh, "vertices", None)
    if matrix is None or vertices is None or len(vertices) == 0:
        return None
    points = [matrix @ vertex.co for vertex in vertices]
    low = [min(float(point[index]) for point in points) for index in range(3)]
    high = [max(float(point[index]) for point in points) for index in range(3)]
    return {"min": low, "max": high, "size": [high[index] - low[index] for index in range(3)]}


def verify_mesh_observation(ob, observation):
    counts = mesh_geometry_counts(ob)
    bounds = mesh_world_bounds(ob)
    if counts is None or bounds is None:
        raise ValueError("resolved mesh geometry is unavailable")
    observed_counts = observation["data"]["counts"]
    for key, value in counts.items():
        if observed_counts.get(key) != value:
            raise ValueError("observation counts do not match the resolved mesh")
    observed_bounds = observation["data"]["bounds"]
    for key in ("min", "max", "size"):
        actual = observed_bounds[key]
        expected = bounds[key]
        for index in range(3):
            tolerance = max(1e-5, abs(expected[index]) * 1e-5)
            if abs(float(actual[index]) - expected[index]) > tolerance:
                raise ValueError("observation bounds do not match the resolved mesh")