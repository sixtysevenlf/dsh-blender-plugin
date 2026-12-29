# -*- coding: utf-8 -*-
"""First-party blockout recipe over the formal modeling kernel.

Creates declared white-model primitives in the target collection, keeps Bevel
live through the declared modeling_bevel_add action (explicit persistence="bake"
is the only way to solidify) and creates independent mirror copies through the
shared kernel creation batch. Importing this module does not import bpy/bmesh.
"""

from .. import resources
from ..immediate import common as immediate_common
from . import common

OP = "modeling_recipe_blockout"
_PART_KEYS = {
    "id", "prim", "at_bu", "rot_deg", "mirror", "axis",
    "size_bu", "radius_bu", "depth_bu", "size_mm", "radius_mm", "depth_mm",
}
_SPEC_KEYS = {
    "name", "parts", "collection", "material", "anchor",
    "bevel_mm", "persistence", "reset", "owner",
}
_RAD = 0.017453292519943295


class _RecipeFailure(Exception):
    def __init__(self, receipt):
        super().__init__("blockout recipe step failed")
        self.receipt = receipt


def _validate_part(raw, index):
    if not isinstance(raw, dict):
        raise resources.ModelingError("invalid_params", "parts[%d] must be an object" % index)
    extra = sorted(str(key) for key in set(raw) - _PART_KEYS)
    if extra:
        raise resources.ModelingError("invalid_params", "unknown part keys", {"extra": extra, "index": index})
    pid = raw.get("id")
    if not common.nonblank(pid):
        raise resources.ModelingError("invalid_params", "parts[%d].id is required" % index)
    prim = raw.get("prim")
    if prim not in ("box", "cylinder", "uv_sphere"):
        raise resources.ModelingError("invalid_params", "parts[%d].prim must be box/cylinder/uv_sphere" % index)
    axis = raw.get("axis", "z")
    if axis not in ("x", "y", "z"):
        raise resources.ModelingError("invalid_params", "parts[%d].axis must be x/y/z" % index)
    mirror = raw.get("mirror", False)
    if not isinstance(mirror, bool):
        raise resources.ModelingError("invalid_params", "parts[%d].mirror must be a boolean" % index)
    part = {
        "id": pid,
        "prim": prim,
        "at_bu": common.vec3(raw.get("at_bu"), "parts[%d].at_bu" % index, default=(0.0, 0.0, 0.0)),
        "rot_deg": common.vec3(raw.get("rot_deg"), "parts[%d].rot_deg" % index, default=(0.0, 0.0, 0.0)),
        "mirror": mirror,
        "axis": axis,
        "size_mm": raw.get("size_mm"),
        "radius_mm": raw.get("radius_mm"),
        "depth_mm": raw.get("depth_mm"),
    }
    if prim == "box":
        size = raw.get("size_bu")
        if not isinstance(size, (list, tuple)) or len(size) != 3:
            raise resources.ModelingError("invalid_params", "parts[%d].size_bu must be [x,y,z]" % index)
        part["size_bu"] = [common.finite_number(v, "parts[%d].size_bu" % index) for v in size]
        if any(v <= 0 for v in part["size_bu"]):
            raise resources.ModelingError("invalid_params", "parts[%d].size_bu must be positive" % index)
    elif prim == "cylinder":
        radius = common.finite_number(raw.get("radius_bu"), "parts[%d].radius_bu" % index)
        depth = common.finite_number(raw.get("depth_bu"), "parts[%d].depth_bu" % index)
        if radius <= 0 or depth <= 0:
            raise resources.ModelingError("invalid_params", "parts[%d] cylinder size must be positive" % index)
        part["radius_bu"], part["depth_bu"] = radius, depth
    else:
        radius = common.finite_number(raw.get("radius_bu"), "parts[%d].radius_bu" % index)
        if radius <= 0:
            raise resources.ModelingError("invalid_params", "parts[%d] sphere radius must be positive" % index)
        part["radius_bu"] = radius
    return part


def validate_args(args):
    common.check_keys(args, ("name", "parts"), _SPEC_KEYS - {"name", "parts"})
    if not common.nonblank(args.get("name")):
        raise resources.ModelingError("invalid_params", "name must be a non-empty string")
    raw_parts = args.get("parts")
    if not isinstance(raw_parts, (list, tuple)) or not raw_parts:
        raise resources.ModelingError("invalid_params", "parts must be a non-empty list")
    parts = [_validate_part(item, index) for index, item in enumerate(raw_parts)]
    anchor = args.get("anchor", "bottom")
    if anchor not in ("bottom", "center", "origin"):
        raise resources.ModelingError("invalid_params", "anchor must be bottom, center or origin")
    persistence = args.get("persistence", "keep_live")
    if persistence not in ("keep_live", "bake"):
        raise resources.ModelingError("invalid_params", "persistence must be keep_live or bake")
    reset = args.get("reset", False)
    if not isinstance(reset, bool):
        raise resources.ModelingError("invalid_params", "reset must be a boolean")
    owner = args.get("owner")
    if owner is not None and not common.nonblank(owner):
        raise resources.ModelingError("invalid_params", "owner must be a non-empty string")
    return {
        "name": args["name"],
        "parts": parts,
        "collection": str(args.get("collection") or "BLOCKOUT"),
        "material": str(args.get("material") or "BO_White"),
        "anchor": anchor,
        "bevel_mm": common.finite_number(args.get("bevel_mm", 1.5), "bevel_mm", 0.0, 20.0),
        "persistence": persistence,
        "reset": reset,
        "owner": owner,
    }


def _rotation_matrix(rot_deg):
    from mathutils import Euler

    return Euler([rot_deg[0] * _RAD, rot_deg[1] * _RAD, rot_deg[2] * _RAD], "XYZ").to_matrix()


def _part_extent_z(part):
    row = list(_rotation_matrix(part["rot_deg"])[2])
    if part["prim"] == "box":
        half = [value * 0.5 for value in part["size_bu"]]
        return sum(abs(row[index]) * half[index] for index in range(3))
    if part["prim"] == "cylinder":
        axis_index = "xyz".index(part["axis"])
        half_depth = part["depth_bu"] * 0.5
        perpendicular = max(0.0, 1.0 - row[axis_index] * row[axis_index]) ** 0.5
        return abs(row[axis_index]) * half_depth + part["radius_bu"] * perpendicular
    return part["radius_bu"]


def _anchor_dz(parts, anchor):
    if anchor == "origin":
        return 0.0
    lows = [part["at_bu"][2] - _part_extent_z(part) for part in parts]
    highs = [part["at_bu"][2] + _part_extent_z(part) for part in parts]
    low, high = min(lows), max(highs)
    return -low if anchor == "bottom" else -(low + high) * 0.5


def _mesh_from_bmesh(bm, name):
    bpy = immediate_common.bpy_module()
    mesh = bpy.data.meshes.new(str(name))
    try:
        bm.to_mesh(mesh)
    finally:
        bm.free()
    try:
        mesh.validate(verbose=False)
        mesh.update()
    except Exception:
        pass
    return mesh


def _build_mesh(part, name):
    bmesh = immediate_common.bmesh_module()
    from mathutils import Matrix

    bm = bmesh.new()
    try:
        if part["prim"] == "box":
            bmesh.ops.create_cube(bm, size=1.0)
            bmesh.ops.scale(bm, vec=tuple(part["size_bu"]), verts=list(bm.verts))
        elif part["prim"] == "cylinder":
            bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=24,
                                  radius1=part["radius_bu"], radius2=part["radius_bu"],
                                  depth=part["depth_bu"])
            if part["axis"] == "x":
                bmesh.ops.rotate(bm, cent=(0.0, 0.0, 0.0),
                                 matrix=Matrix.Rotation(1.5707963267948966, 3, "Y"), verts=list(bm.verts))
            elif part["axis"] == "y":
                bmesh.ops.rotate(bm, cent=(0.0, 0.0, 0.0),
                                 matrix=Matrix.Rotation(1.5707963267948966, 3, "X"), verts=list(bm.verts))
        else:
            bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=12, radius=part["radius_bu"])
    except Exception:
        bm.free()
        raise
    return _mesh_from_bmesh(bm, name)


def _mirror_mesh(source_mesh, name):
    bmesh = immediate_common.bmesh_module()
    mesh = source_mesh.copy()
    mesh.name = name
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        for vertex in bm.verts:
            vertex.co.x = -vertex.co.x
        bmesh.ops.reverse_faces(bm, faces=list(bm.faces))
        bm.to_mesh(mesh)
    finally:
        bm.free()
    try:
        mesh.validate(verbose=False)
        mesh.update()
    except Exception:
        pass
    return mesh


def _ensure_collection(scene, name):
    bpy = immediate_common.bpy_module()
    col = bpy.data.collections.get(name)
    if col is not None:
        try:
            linked = any(item == col for item in scene.collection.children_recursive)
        except Exception:
            linked = True
        if not linked:
            scene.collection.children.link(col)
        return col
    col = bpy.data.collections.new(name)
    scene.collection.children.link(col)
    return col


def _ensure_material(name):
    bpy = immediate_common.bpy_module()
    mat = bpy.data.materials.get(name)
    if mat is not None:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    try:
        for node in mat.node_tree.nodes:
            if node.type == "BSDF_PRINCIPLED":
                node.inputs["Base Color"].default_value = (0.82, 0.82, 0.82, 1.0)
                node.inputs["Roughness"].default_value = 0.6
                node.inputs["Metallic"].default_value = 0.0
                break
    except Exception:
        pass
    mat.diffuse_color = (0.82, 0.82, 0.82, 1.0)
    return mat


def _clear_bo(scene, collection):
    bpy = immediate_common.bpy_module()
    removed = []
    for ob in list(collection.objects):
        if not str(ob.name).startswith("BO-"):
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


def _place_object(ob, part, dz):
    from mathutils import Euler

    ob.location = (part["at_bu"][0], part["at_bu"][1], part["at_bu"][2] + dz)
    ob.rotation_mode = "XYZ"
    ob.rotation_euler = Euler([value * _RAD for value in part["rot_deg"]], "XYZ")


def _apply_bevel(ref, spec, context):
    receipt = common.execute_action(
        "modeling_effect_add",
        {
            "target": ref,
            "effect": "bevel",
            "parameters": {
                "width_mm": spec["bevel_mm"],
                "segments": 2,
                "angle_deg": 30.0,
            },
            "persistence": spec["persistence"],
        },
        context,
    )
    if not receipt.get("ok"):
        raise _RecipeFailure(receipt)
    return receipt["affected"][0]


def _mm_per_unit(scene):
    try:
        value = float(scene.unit_settings.scale_length)
        return value * 1000.0 if value > 0.0 else 1000.0
    except Exception:
        return 1000.0


def _part_record(part, item, dz, scale):
    return {
        "id": part["id"],
        "object": item["name"],
        "prim": part["prim"],
        "at_mm": [round(value * scale, 4) for value in
                  (part["at_bu"][0], part["at_bu"][1], part["at_bu"][2] + dz)],
        "size_mm": part.get("size_mm"),
        "radius_mm": part.get("radius_mm"),
        "depth_mm": part.get("depth_mm"),
        "axis": part["axis"] if part["prim"] == "cylinder" else None,
        "rot_deg": list(part["rot_deg"]),
        "mirror": bool(part["mirror"]),
        "mirror_object": None,
        "modifiers": [],
    }


def _create_bases(scene, spec, normalized, batch, collection, material, dz, scale):
    records = []
    refs = []
    live = spec["persistence"] == "keep_live"
    for part in spec["parts"]:
        stem = "BO-%s-%s" % (spec["name"], part["id"])
        mesh = _build_mesh(part, stem)
        mesh.materials.append(material)
        item = batch.add(mesh, stem, owner=spec["owner"], collection=collection)
        _place_object(item["object"], part, dz)
        ref = item["object_ref"]
        record = _part_record(part, item, dz, scale)
        if spec["bevel_mm"] > 0:
            ref = _apply_bevel(ref, spec, normalized)
            if live:
                record["modifiers"] = ["Bevel"]
        record["ref"] = dict(ref)
        records.append(record)
        refs.append(dict(ref))
    return records, refs


def _create_mirrors(scene, spec, normalized, batch, collection, material, records, refs):
    from mathutils import Matrix

    live = spec["persistence"] == "keep_live"
    bpy = immediate_common.bpy_module()
    for index, part in enumerate(spec["parts"]):
        if not part["mirror"]:
            continue
        source = records[index]
        source_ob = bpy.data.objects.get(source["object"])
        mirror_name = source["object"] + "-m"
        mesh = _mirror_mesh(source_ob.data, mirror_name)
        mesh.materials.clear()
        mesh.materials.append(material)
        item = batch.add(mesh, mirror_name, owner=spec["owner"], collection=collection)
        flip = Matrix.Diagonal((-1.0, 1.0, 1.0, 1.0))
        item["object"].matrix_world = flip @ source_ob.matrix_world @ flip
        ref = item["object_ref"]
        if spec["bevel_mm"] > 0 and live:
            ref = _apply_bevel(ref, spec, normalized)
        source["mirror_object"] = item["name"]
        source["mirror_ref"] = dict(ref)
        refs.append(dict(ref))
    return refs


def _observe_all(refs, scene):
    observations = []
    artifacts = []
    for ref in refs:
        observation, artifact = common.observe_ref(ref, scene)
        observations.append(observation)
        artifacts.append(artifact)
    return observations, artifacts


def build(args, context, scene=None):
    op = OP
    try:
        spec = validate_args(args)
        normalized = common.normalize_context(context)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    scene_obj = common.require_scene(scene)
    try:
        collection = _ensure_collection(scene_obj, spec["collection"])
        material = _ensure_material(spec["material"])
    except Exception as error:
        return common.failure(op, "unsupported", detail=str(error))
    removed = _clear_bo(scene_obj, collection) if spec["reset"] else []
    dz = _anchor_dz(spec["parts"], spec["anchor"])
    scale = _mm_per_unit(scene_obj)
    batch = immediate_common.CreationBatch(scene_obj)
    persistence = spec["persistence"] if spec["bevel_mm"] > 0 else "bake"
    try:
        records, refs = _create_bases(scene_obj, spec, normalized, batch, collection, material, dz, scale)
        refs = _create_mirrors(scene_obj, spec, normalized, batch, collection, material, records, refs)
        observations, artifacts = _observe_all(refs, scene_obj)
    except _RecipeFailure as failed:
        restored = batch.rollback()
        failure_info = failed.receipt.get("failure") or {}
        return common.failure(
            op,
            failure_info.get("code") or "modeling_recovery_required",
            detail=failed.receipt.get("detail"),
            scene_changed=False if restored else "unknown",
            recovery="compensated" if restored else "needs_recovery",
        )
    except Exception as error:
        restored = batch.rollback()
        code = error.code if isinstance(error, resources.ModelingError) else "unsupported"
        return common.failure(
            op,
            code,
            detail=str(error),
            scene_changed=False if restored else "unknown",
            recovery="compensated" if restored else "needs_recovery",
        )
    objects = [record["object"] for record in records]
    objects += [record["mirror_object"] for record in records if record["mirror_object"]]
    domain = {
        "name": spec["name"],
        "collection": collection.name,
        "material": material.name,
        "anchor": spec["anchor"],
        "anchor_dz": dz,
        "objects": objects,
        "parts": records,
        "bevel_mm": spec["bevel_mm"],
        "persistence": persistence,
        "reset_removed": removed,
    }
    return common.success(
        op,
        affected=refs,
        observations=observations,
        artifacts=artifacts,
        persistence=persistence,
        domain=domain,
    )
