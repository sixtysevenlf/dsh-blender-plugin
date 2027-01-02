# -*- coding: utf-8 -*-
"""Base and full evaluated geometry observation with explicit coverage.

Base view reads the data-block's base mesh; evaluated view builds a fresh
depsgraph, uses evaluated_get plus to_mesh (always cleared in finally), traverses
applicable instances through depsgraph.object_instances and never falls back to
ob.data as the final result. Observations carry the target ref, real dependency
revisions, canonical digest, explicit coverage and independently consumable
geometry facts (world-space vertices, edges, face indices, material indices and
optional normals). Repeated reads never write revisions or index state.
"""

import math

from . import dependencies, geometry_stats, resources

VIEWS = ("base", "evaluated")


def base_coverage(modifiers):
    """Coverage for a base-data observation: modifiers are listed but not applied."""
    return {
        "view": "base",
        "evaluated": False,
        "complete": True,
        "modifiers": list(modifiers),
        "modifiers_applied": False,
        "instances": {"covered": True, "count": 0},
        "unknown": [],
    }


def evaluated_coverage(modifiers, instances_count=0, *, modifiers_applied=True):
    """Coverage for a complete evaluated observation."""
    return {
        "view": "evaluated",
        "evaluated": True,
        "complete": True,
        "modifiers": list(modifiers),
        "modifiers_applied": bool(modifiers_applied),
        "instances": {"covered": True, "count": int(instances_count)},
        "unknown": [],
    }


def incomplete_coverage(view, unknown, modifiers=None, instances=None, *, modifiers_applied=False):
    """Explicit coverage for an uncovered domain; unknown reasons are never dropped."""
    return {
        "view": view,
        "evaluated": view == "evaluated",
        "complete": False,
        "modifiers": list(modifiers or []),
        "modifiers_applied": bool(modifiers_applied),
        "instances": dict(instances) if isinstance(instances, dict) else {"covered": False, "count": 0},
        "unknown": list(unknown or []),
    }


def assemble_observation(target_ref, view, revisions, facts, coverage, include_normals=True):
    """Build the frozen observation shape from geometry facts without touching bpy."""
    if view not in VIEWS:
        raise resources.ModelingError("invalid_params", "view must be base or evaluated", {"view": view})
    target = resources.validate_ref(target_ref)
    summary = geometry_stats.summarize_geometry(facts)
    digest = geometry_stats.geometry_digest(facts)
    vertices = [list(vertex) for vertex in facts.get("vertices") or []]
    edges = [list(edge) for edge in facts.get("edges") or []]
    faces = [list(face) for face in facts.get("faces") or []]
    material_indices = facts.get("material_indices")
    if not isinstance(material_indices, list) or len(material_indices) != len(faces):
        material_indices = [0] * len(faces)
    data = {
        "space": facts.get("space", "world"),
        "counts": summary["counts"],
        "bounds": summary["bounds"],
        "empty": summary["empty"],
        "vertices": vertices,
        "edges": edges,
        "faces": faces,
        "material_indices": [int(index) for index in material_indices],
        "normals": facts.get("normals") if include_normals else None,
    }
    return {
        "target": target,
        "view": view,
        "revisions": revisions,
        "digest": digest,
        "coverage": coverage,
        "data": data,
    }


def _bpy():
    import bpy

    return bpy


def _modifier_entries(ob, scene):
    entries = []
    for modifier in ob.modifiers:
        identifier = None
        try:
            identifier = resources.current_ref(modifier, "modifier", scene=scene, owner=ob)["id"]
        except resources.ModelingError:
            identifier = None
        entries.append(
            {
                "id": identifier,
                "name": modifier.name,
                "type": modifier.type,
                "enabled": bool(modifier.show_viewport),
            }
        )
    return entries


def _normal_matrix(matrix):
    if matrix is None:
        return None
    return matrix.to_3x3().inverted_safe().transposed()


def _transform_point(co, matrix):
    if matrix is None:
        return [float(co[0]), float(co[1]), float(co[2])]
    world = matrix @ co
    return [float(world[0]), float(world[1]), float(world[2])]


def _transform_normal(vector, normal_matrix):
    if normal_matrix is None:
        x, y, z = float(vector[0]), float(vector[1]), float(vector[2])
    else:
        transformed = normal_matrix @ vector
        x, y, z = float(transformed[0]), float(transformed[1]), float(transformed[2])
    length = math.sqrt(x * x + y * y + z * z)
    if length <= 1e-12:
        return [0.0, 0.0, 0.0]
    return [x / length, y / length, z / length]


def _mesh_facts(mesh, matrix, *, space, include_normals, objects=1, instances=0):
    vertices = [_transform_point(vertex.co, matrix) for vertex in mesh.vertices]
    edges = [[int(edge.vertices[0]), int(edge.vertices[1])] for edge in mesh.edges]
    faces = [[int(index) for index in polygon.vertices] for polygon in mesh.polygons]
    material_indices = [int(polygon.material_index) for polygon in mesh.polygons]
    normals = None
    if include_normals:
        normal_matrix = _normal_matrix(matrix)
        vertex_normals = [
            _transform_normal(mesh.vertex_normals[index].vector, normal_matrix)
            for index in range(len(mesh.vertices))
        ]
        face_normals = [_transform_normal(polygon.normal, normal_matrix) for polygon in mesh.polygons]
        normals = {"vertex": vertex_normals, "face": face_normals}
    return {
        "space": space,
        "vertices": vertices,
        "edges": edges,
        "faces": faces,
        "material_indices": material_indices,
        "normals": normals,
        "objects": objects,
        "instances": instances,
    }


def _instance_belongs(instance, ob):
    if not getattr(instance, "is_instance", False):
        return False
    parent = getattr(instance, "parent", None)
    if parent is None:
        return False
    if parent is ob:
        return True
    return getattr(parent, "original", None) is ob


def _evaluated_single_mesh(ob_eval, ob, include_normals, modifiers):
    mesh = None
    try:
        mesh = ob_eval.to_mesh()
        if mesh is None:
            raise resources.ModelingError(
                "modeling_coverage_incomplete",
                "evaluated mesh is unavailable",
                {
                    "coverage": incomplete_coverage(
                        "evaluated",
                        ["evaluated mesh is unavailable"],
                        modifiers,
                        modifiers_applied=True,
                    )
                },
            )
        return _mesh_facts(mesh, ob.matrix_world, space="world", include_normals=include_normals)
    finally:
        if mesh is not None:
            ob_eval.to_mesh_clear()


def _collect_instance_parts(depsgraph, ob, modifiers):
    instance_parts = []
    try:
        for instance in depsgraph.object_instances:
            if not _instance_belongs(instance, ob):
                continue
            instance_parts.append((instance.object, instance.matrix_world.copy()))
    except Exception as error:
        raise resources.ModelingError(
            "modeling_coverage_incomplete",
            "instance traversal failed",
            {
                "coverage": incomplete_coverage(
                    "evaluated",
                    ["instance traversal failed: %s" % error],
                    modifiers,
                    modifiers_applied=True,
                )
            },
        ) from error
    return instance_parts


def _instance_geometry_facts(instance_parts, include_normals, modifiers):
    parts = []
    try:
        for instance_object, matrix in instance_parts:
            instance_mesh = None
            try:
                instance_mesh = instance_object.to_mesh()
                if instance_mesh is None:
                    raise RuntimeError("instance mesh is unavailable")
                parts.append(
                    _mesh_facts(instance_mesh, matrix, space="world", include_normals=include_normals)
                )
            finally:
                if instance_mesh is not None:
                    instance_object.to_mesh_clear()
    except Exception as error:
        raise resources.ModelingError(
            "modeling_coverage_incomplete",
            "instance geometry is unavailable",
            {
                "coverage": incomplete_coverage(
                    "evaluated",
                    ["instance geometry failed: %s" % error],
                    modifiers,
                    instances={"covered": False, "count": len(instance_parts)},
                    modifiers_applied=True,
                )
            },
        ) from error
    return parts


def _evaluated_object_facts(ob, include_normals, modifiers):
    bpy = _bpy()
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    ob_eval = ob.evaluated_get(depsgraph)
    single = _evaluated_single_mesh(ob_eval, ob, include_normals, modifiers)
    instance_parts = _collect_instance_parts(depsgraph, ob, modifiers)
    if not instance_parts:
        return single, evaluated_coverage(modifiers, 0)
    parts = _instance_geometry_facts(instance_parts, include_normals, modifiers)
    # A realized mesh and live instances can coexist in the same evaluated output.
    if single["vertices"] or single["edges"] or single["faces"]:
        parts.insert(0, single)
    merged = geometry_stats.merge_facts(parts, instances=len(instance_parts))
    return merged, evaluated_coverage(modifiers, len(instance_parts))


def _bind_recovery(observation, scene):
    # A verified repair can leave both the mesh digest and the revision unchanged.
    from . import recovery

    resolved = recovery.evaluation_recovery(
        observation["target"], scene=scene, revisions=observation["revisions"]
    )["resolved"]
    if resolved:
        observation["data"]["recovery_receipt"] = resolved[-1]["receipt_id"]
    return observation


def observe(ref, view="evaluated", *, scene=None, include_normals=True):
    """Observe base or fully evaluated geometry facts for a live resource reference."""
    if view not in VIEWS:
        raise resources.ModelingError("invalid_params", "view must be base or evaluated", {"view": view})
    scene = resources._scene(scene)
    from . import recovery, revisions as revisions_module

    recovery.assert_resource_observable(ref, scene=scene)
    resolved = resources.resolve(ref, scene=scene, check_revision=True)
    kind = resolved.ref["kind"]
    if kind not in ("object", "mesh"):
        coverage = incomplete_coverage(view, ["resource kind %s has no geometry domain" % kind])
        raise resources.ModelingError(
            "modeling_coverage_incomplete",
            "target resource kind has no geometry domain",
            {"coverage": coverage, "target": dict(resolved.ref)},
        )
    if kind == "mesh":
        facts = _mesh_facts(resolved.block, None, space="local", include_normals=include_normals)
        coverage = (
            base_coverage([])
            if view == "base"
            else evaluated_coverage([], 0, modifiers_applied=False)
        )
        revisions = dependencies.dependency_vector(resolved.ref, scene=scene)
        observation = assemble_observation(
            resolved.ref, view, revisions, facts, coverage, include_normals=include_normals
        )
        revisions_module.remember_observation_baselines(resolved.ref, scene=scene)
        return _bind_recovery(observation, scene)
    ob = resolved.block
    _bpy().context.view_layer.update()
    data = getattr(ob, "data", None)
    modifiers = _modifier_entries(ob, scene)
    if data is None or getattr(data, "id_type", None) != "MESH":
        data_type = type(data).__name__ if data is not None else "NoneType"
        coverage = incomplete_coverage(
            view,
            ["object data type %s is not a mesh" % data_type],
            modifiers,
            modifiers_applied=(view == "evaluated"),
        )
        raise resources.ModelingError(
            "modeling_coverage_incomplete",
            "object has no observable mesh geometry",
            {"coverage": coverage, "target": dict(resolved.ref)},
        )
    if view == "base":
        facts = _mesh_facts(data, ob.matrix_world, space="world", include_normals=include_normals)
        coverage = base_coverage(modifiers)
    else:
        facts, coverage = _evaluated_object_facts(ob, include_normals, modifiers)
    revisions = dependencies.dependency_vector(resolved.ref, scene=scene)
    observation = assemble_observation(
        resolved.ref, view, revisions, facts, coverage, include_normals=include_normals
    )
    revisions_module.remember_observation_baselines(resolved.ref, scene=scene)
    return _bind_recovery(observation, scene)


def _observation_request(observation):
    if not isinstance(observation, dict):
        raise resources.ModelingError("invalid_params", "observation must be a mapping")
    target = resources.validate_ref(observation.get("target"))
    view = observation.get("view")
    if view not in VIEWS:
        raise resources.ModelingError(
            "invalid_params", "observation view must be base or evaluated", {"view": view}
        )
    recorded = observation.get("revisions")
    if not isinstance(recorded, dict):
        raise resources.ModelingError("invalid_params", "observation revisions must be a mapping")
    digest = observation.get("digest")
    if not isinstance(digest, str) or len(digest) != 64:
        raise resources.ModelingError("invalid_params", "observation digest is invalid")
    return target, view, recorded, digest


def _revalidate_failure(reason, code, fence, *, staleness=None):
    return {
        "ok": False,
        "current": False,
        "stale": True,
        "reasons": [reason],
        "code": code,
        "staleness": staleness,
        "fence": fence,
        "observation": None,
    }


def revalidate_observation(observation, *, scene=None):
    """Revalidate an old observation by fence/dependency check and safe recompute."""
    target, view, recorded, digest = _observation_request(observation)
    scene = resources._scene(scene)
    from . import revisions as revisions_module

    fence = revisions_module.sync_external_changes(scene=scene, source="revalidate")
    try:
        resolved = resources.resolve(target, scene=scene, check_revision=False)
    except resources.ModelingError as error:
        return _revalidate_failure("target-unavailable", error.code, fence)
    current = dependencies.dependency_vector(resolved.ref, scene=scene)
    stale = dependencies.staleness(recorded, current)
    if stale["stale"]:
        return _revalidate_failure("dependency-stale", None, fence, staleness=stale)
    try:
        fresh = observe(resolved.ref, view, scene=scene)
    except resources.ModelingError as error:
        return _revalidate_failure("observation-unavailable", error.code, fence)
    data = observation.get("data")
    previous_receipt = data.get("recovery_receipt") if isinstance(data, dict) else None
    if previous_receipt != fresh["data"].get("recovery_receipt"):
        return _revalidate_failure("recovery-changed", None, fence)
    if fresh["digest"] != digest:
        return _revalidate_failure("digest-mismatch", None, fence)
    return {
        "ok": True,
        "current": True,
        "stale": False,
        "reasons": [],
        "code": None,
        "staleness": stale,
        "fence": fence,
        "observation": fresh,
    }
