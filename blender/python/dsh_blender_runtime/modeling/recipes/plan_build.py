# -*- coding: utf-8 -*-
"""First-party plan build recipe over the formal modeling kernel.

Compiles a loaded object-graph plan (box/cylinder components plus array, grid
and mirror features) through the shared kernel creation batch with stable
references, observations and local rollback. Sphere and mesh_copy components
remain unsupported here and keep their legacy path with recorded evidence.
"""

from .. import resources
from ..immediate import common as immediate_common
from . import common

OP = "modeling_recipe_plan_build"
_SUPPORTED_KINDS = ("box", "cylinder")
_FEATURE_KINDS = ("array", "grid", "mirror")


def _comp_id(raw, index):
    if not isinstance(raw, dict):
        raise resources.ModelingError("invalid_params", "components[%d] must be an object" % index)
    cid = raw.get("id")
    if not common.nonblank(cid):
        raise resources.ModelingError("invalid_params", "components[%d].id is required" % index)
    kind = raw.get("kind", "box")
    if kind not in _SUPPORTED_KINDS:
        raise resources.ModelingError(
            "unsupported",
            "plan recipe supports box and cylinder components only; kind=%s keeps the legacy path" % kind,
            {"component": cid, "kind": kind},
        )
    params = raw.get("params") or {}
    if not isinstance(params, dict):
        raise resources.ModelingError("invalid_params", "components[%d].params must be an object" % index)
    loc = common.vec3(params.get("loc"), "components[%d].loc" % index, default=(0.0, 0.0, 0.0))
    rot = common.vec3(params.get("rot"), "components[%d].rot" % index, default=(0.0, 0.0, 0.0))
    row = {"id": cid, "kind": kind, "loc": loc, "rot": rot, "hidden_when": raw.get("hidden_when")}
    if kind == "box":
        size = params.get("size", [1.0, 1.0, 1.0])
        row["size"] = common.vec3(size, "components[%d].size" % index)
    else:
        row["radius"] = common.finite_number(params.get("radius", 0.1), "components[%d].radius" % index, 0.0)
        row["depth"] = common.finite_number(params.get("depth", 0.5), "components[%d].depth" % index, 0.0)
        if row["radius"] <= 0.0 or row["depth"] <= 0.0:
            raise resources.ModelingError("invalid_params", "components[%d] cylinder must be positive" % index)
    return row


def _feature(raw, index):
    if not isinstance(raw, dict):
        raise resources.ModelingError("invalid_params", "features[%d] must be an object" % index)
    fid = raw.get("id")
    if not common.nonblank(fid):
        raise resources.ModelingError("invalid_params", "features[%d].id is required" % index)
    kind = raw.get("kind")
    if kind not in _FEATURE_KINDS:
        raise resources.ModelingError("unsupported", "unsupported plan feature kind", {"feature": fid, "kind": kind})
    offset = common.vec3(raw.get("offset"), "features[%d].offset" % index, default=(0.0, 0.0, 0.0))
    return {
        "id": fid,
        "kind": kind,
        "src": raw.get("src"),
        "count": int(raw.get("count") or 1),
        "offset": offset,
        "nx": int(raw.get("nx") or raw.get("count") or 1),
        "ny": int(raw.get("ny") or raw.get("count") or 1),
        "axis": int(raw.get("axis") or 0),
    }


def validate_args(args):
    common.check_keys(args, ("plan",), {"replace"})
    plan = args.get("plan")
    if not isinstance(plan, dict):
        raise resources.ModelingError("invalid_params", "plan must be an object")
    replace = args.get("replace", False)
    if not isinstance(replace, bool):
        raise resources.ModelingError("invalid_params", "replace must be a boolean")
    raw_components = plan.get("components") or []
    raw_features = plan.get("features") or []
    raw_connections = plan.get("connections") or {}
    if not isinstance(raw_components, (list, tuple)):
        raise resources.ModelingError("invalid_params", "plan.components must be a list")
    if not isinstance(raw_features, (list, tuple)):
        raise resources.ModelingError("invalid_params", "plan.features must be a list")
    components = [_comp_id(raw, index) for index, raw in enumerate(raw_components)]
    features = [_feature(raw, index) for index, raw in enumerate(raw_features)]
    if isinstance(raw_connections, dict):
        connections = list(raw_connections.values())
    elif isinstance(raw_connections, (list, tuple)):
        connections = list(raw_connections)
    else:
        raise resources.ModelingError("invalid_params", "plan.connections must be an object or list")
    return {
        "components": components,
        "features": features,
        "connections": [item for item in connections if isinstance(item, dict)],
        "replace": replace,
    }


def _rotation_euler(rot):
    from mathutils import Euler

    return Euler([value * 0.017453292519943295 for value in rot], "XYZ")


def _box_mesh(name):
    bmesh = immediate_common.bmesh_module()
    bm = bmesh.new()
    try:
        bmesh.ops.create_cube(bm, size=1.0)
    except Exception:
        bm.free()
        raise
    mesh = immediate_common.bpy_module().data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    return mesh


def _cylinder_mesh(radius, depth, name):
    bmesh = immediate_common.bmesh_module()
    bm = bmesh.new()
    try:
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=32,
                              radius1=float(radius), radius2=float(radius), depth=float(depth))
    except Exception:
        bm.free()
        raise
    mesh = immediate_common.bpy_module().data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    return mesh


def _remove_existing(scene, component_ids):
    bpy = immediate_common.bpy_module()
    removed = []
    for cid in component_ids:
        for suffix in [""] + ["_%d" % index for index in range(1, 33)]:
            ob = bpy.data.objects.get("PLAN_%s%s" % (cid, suffix))
            if ob is None:
                continue
            name = str(ob.name)
            data = ob.data if ob.type == "MESH" else None
            try:
                ref = resources.current_ref(ob, "object", scene=scene)
            except resources.ModelingError:
                ref = None
            if ref is not None:
                resources.delete(ref, scene=scene)
            else:
                bpy.data.objects.remove(ob, do_unlink=True)
            removed.append(name)
            if data is not None and data.users == 0:
                try:
                    bpy.data.meshes.remove(data, do_unlink=True)
                except Exception:
                    pass
    return removed


def _hidden(component, connections):
    hidden_when = component.get("hidden_when")
    if not hidden_when:
        return False
    conn = None
    for item in connections:
        if item.get("id") == hidden_when.get("connection"):
            conn = item
            break
    return (conn or {}).get("candidate") != hidden_when.get("candidate")


def _create_components(scene, spec, batch):
    created = []
    for component in spec["components"]:
        if _hidden(component, spec["connections"]):
            continue
        name = "PLAN_%s" % component["id"]
        if component["kind"] == "box":
            mesh = _box_mesh(name)
        else:
            mesh = _cylinder_mesh(component["radius"], component["depth"], name)
        item = batch.add(mesh, name, owner=None, collection=None)
        ob = item["object"]
        location = list(component["loc"])
        for connection in spec["connections"]:
            if connection.get("b") != component["id"]:
                continue
            translate = (connection.get("offset") or {}).get("translate")
            if translate:
                location = [location[i] + translate[i] for i in range(3)]
        ob.location = tuple(location)
        ob.rotation_mode = "XYZ"
        ob.rotation_euler = _rotation_euler(component["rot"])
        if component["kind"] == "box":
            ob.scale = tuple(component["size"])
        created.append({"component": component["id"], "name": item["name"], "ref": item["object_ref"],
                        "object": ob})
    return created


def _copy_transform(target, source):
    target.rotation_mode = "XYZ"
    target.rotation_euler = source.rotation_euler[:]
    target.scale = source.scale[:]


def _create_feature(scene, feature, source, batch):
    bpy = immediate_common.bpy_module()
    made = []
    kind = feature["kind"]
    offset = feature["offset"]
    if kind == "array":
        for index in range(1, feature["count"] + 1):
            name = "PLAN_%s_%d" % (feature["id"], index)
            item = batch.add(source.data.copy(), name, owner=None, collection=None)
            ob = item["object"]
            _copy_transform(ob, source)
            ob.location = (source.location[0] + offset[0] * index,
                           source.location[1] + offset[1] * index,
                           source.location[2] + offset[2] * index)
            made.append(item)
    elif kind == "grid":
        number = 1
        for ix in range(feature["nx"]):
            for iy in range(feature["ny"]):
                name = "PLAN_%s_%d" % (feature["id"], number)
                number += 1
                item = batch.add(source.data.copy(), name, owner=None, collection=None)
                ob = item["object"]
                _copy_transform(ob, source)
                ob.location = (source.location[0] + offset[0] * ix,
                               source.location[1] + offset[1] * iy,
                               source.location[2])
                made.append(item)
    else:
        axis = max(0, min(2, feature["axis"]))
        name = "PLAN_%s_mirror" % feature["id"]
        item = batch.add(source.data.copy(), name, owner=None, collection=None)
        ob = item["object"]
        _copy_transform(ob, source)
        location = list(source.location)
        location[axis] = -location[axis]
        ob.location = tuple(location)
        scale = list(source.scale)
        scale[axis] = -scale[axis]
        ob.scale = tuple(scale)
        made.append(item)
    return made


def _create_features(scene, spec, batch, component_objects):
    bpy = immediate_common.bpy_module()
    made = []
    for feature in spec["features"]:
        source = component_objects.get(feature["src"]) or bpy.data.objects.get(feature["src"])
        if source is None:
            continue
        made.extend(_create_feature(scene, feature, source, batch))
    return made


def build(args, context, scene=None):
    op = OP
    try:
        spec = validate_args(args)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    try:
        normalized = common.normalize_context(context)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    scene_obj = common.require_scene(scene)
    removed = _remove_existing(scene_obj, [c["id"] for c in spec["components"]]) if spec["replace"] else []
    batch = immediate_common.CreationBatch(scene_obj)
    try:
        components = _create_components(scene_obj, spec, batch)
        component_objects = {item["component"]: item["object"] for item in components}
        feature_items = _create_features(scene_obj, spec, batch, component_objects)
    except Exception as error:
        restored = batch.rollback()
        code = error.code if isinstance(error, resources.ModelingError) else "unsupported"
        return common.failure(op, code, detail=str(error), scene_changed=False if restored else "unknown",
                              recovery="compensated" if restored else "needs_recovery")
    observations = []
    artifacts = []
    affected = [item["ref"] for item in components] + [item["object_ref"] for item in feature_items]
    try:
        for ref in affected:
            observation, artifact = common.observe_ref(ref, scene_obj)
            observations.append(observation)
            artifacts.append(artifact)
    except Exception as error:
        return common.failure(op, "modeling_recovery_required", detail=str(error),
                              scene_changed="unknown", recovery="needs_recovery")
    names = [item["name"] for item in components]
    all_names = names + [item["name"] for item in feature_items]
    domain = {
        "objects": sorted(names),
        "created_components": len(components),
        "created_features": len(feature_items),
        "all_objects": all_names,
        "components": [{"component": item["component"], "name": item["name"], "ref": dict(item["ref"])}
                       for item in components],
        "removed": removed,
        "envelope_check": None,
        "note": "编译产物名字前缀 PLAN_；连接偏移已应用；特征已展开",
    }
    return common.success(
        op,
        affected=affected,
        observations=observations,
        artifacts=artifacts,
        persistence="bake",
        domain=domain,
    )
