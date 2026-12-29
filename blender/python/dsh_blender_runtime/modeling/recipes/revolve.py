# -*- coding: utf-8 -*-
"""First-party revolve recipe over the formal modeling kernel.

Builds the existing axisymmetric profile mesh and commits it through the shared
kernel creation batch (stable object/mesh refs, revisions, observation, local
rollback). It refuses to silently replace an existing same-name object; the
legacy direct path stays available only outside a bound recipe scope.
"""

from .. import resources
from ..immediate import common as immediate_common
from . import common

OP = "modeling_recipe_revolve"
_SINGLE_KEYS = {"profile", "name", "axis", "segments", "angle_deg"}
_PART_KEYS = {"profile", "at_mm", "name", "segments", "axis", "angle_deg"}


def _profile(value):
    if not isinstance(value, (list, tuple)) or len(value) < 2:
        raise resources.ModelingError("invalid_params", "profile must contain at least two [r_mm, z_mm] points")
    points = []
    for index, item in enumerate(value):
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            raise resources.ModelingError("invalid_params", "profile points must be [r_mm, z_mm]", {"index": index})
        points.append([common.finite_number(item[0], "profile[%d][0]" % index),
                       common.finite_number(item[1], "profile[%d][1]" % index)])
    return points


def _segments(value):
    if isinstance(value, bool) or not isinstance(value, int) or value < 6 or value > 512:
        raise resources.ModelingError("invalid_params", "segments must be an integer in [6, 512]")
    return value


def _angle(value):
    number = common.finite_number(value, "angle_deg", 0.0, 360.0)
    if number <= 0.0:
        raise resources.ModelingError("invalid_params", "angle_deg must be > 0")
    return number


def _axis(value):
    axis = str(value or "Z").upper()
    if axis != "Z":
        raise resources.ModelingError("unsupported", "revolve recipe supports the Z axis only")
    return axis


def _single_args(raw):
    if not isinstance(raw, dict):
        raise resources.ModelingError("invalid_params", "revolve arguments must be an object")
    common.check_keys(raw, ("profile",), _SINGLE_KEYS - {"profile"})
    name = raw.get("name", "Revolved")
    if not common.nonblank(name):
        raise resources.ModelingError("invalid_params", "name must be a non-empty string")
    return {
        "profile": _profile(raw.get("profile")),
        "name": name,
        "axis": _axis(raw.get("axis", "Z")),
        "segments": _segments(raw.get("segments", 48)),
        "angle_deg": _angle(raw.get("angle_deg", 360.0)),
    }


def _validate_part(raw, index):
    if not isinstance(raw, dict):
        raise resources.ModelingError("invalid_params", "parts[%d] must be an object" % index)
    extra = sorted(str(key) for key in set(raw) - _PART_KEYS)
    if extra:
        raise resources.ModelingError("invalid_params", "unknown part keys", {"extra": extra, "index": index})
    base = _single_args({key: value for key, value in raw.items() if key != "at_mm"})
    if "name" not in raw:
        base["name"] = "Revolved_%d" % index
    base["at_mm"] = common.vec3(raw.get("at_mm"), "parts[%d].at_mm" % index, default=(0.0, 0.0, 0.0))
    return base


def validate_args(args):
    if isinstance(args, dict) and "parts" in args and args["parts"] is None:
        args = {key: value for key, value in args.items() if key != "parts"}
    if isinstance(args, dict) and args.get("parts"):
        common.check_keys(args, ("parts",), {"parts"})
        raw_parts = args.get("parts")
        if not isinstance(raw_parts, (list, tuple)):
            raise resources.ModelingError("invalid_params", "parts must be a list")
        return {"parts": [_validate_part(item, index) for index, item in enumerate(raw_parts)]}
    return {"single": _single_args(args)}


def _revolve_mesh(spec):
    bmesh = immediate_common.bmesh_module()
    import math

    points = [[float(item[0]) / 1000.0, float(item[1]) / 1000.0] for item in spec["profile"]]
    segments = max(6, int(spec["segments"]))
    sweep = max(1e-6, math.radians(float(spec["angle_deg"])))
    closed = abs(float(spec["angle_deg"]) - 360.0) < 1e-6
    bm = bmesh.new()
    rings = []
    try:
        for index in range(segments if closed else segments + 1):
            theta = sweep * index / float(segments)
            ring = []
            for radius, height in points:
                if radius <= 1e-9:
                    ring.append(bm.verts.new((0.0, 0.0, height)))
                else:
                    ring.append(bm.verts.new((radius * math.cos(theta), radius * math.sin(theta), height)))
            rings.append(ring)
        count = len(rings) if closed else len(rings) - 1
        for index in range(count):
            left = rings[index]
            right = rings[(index + 1) % len(rings)]
            for position in range(len(left) - 1):
                try:
                    bm.faces.new((left[position], left[position + 1], right[position + 1], right[position]))
                except Exception:
                    pass
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    except Exception:
        bm.free()
        raise
    mesh = immediate_common.bpy_module().data.meshes.new(spec["name"])
    try:
        bm.to_mesh(mesh)
    finally:
        bm.free()
    mesh.update()
    return mesh


def _create_one(scene, spec, batch, at_mm=None):
    bpy = immediate_common.bpy_module()
    if bpy.data.objects.get(spec["name"]) is not None:
        raise resources.ModelingError(
            "scope_conflict",
            "revolve recipe does not replace an existing same-name object",
            {"name": spec["name"]},
        )
    mesh = _revolve_mesh(spec)
    item = batch.add(mesh, spec["name"], owner=None, collection=None)
    if at_mm is not None:
        item["object"].location = (at_mm[0] / 1000.0, at_mm[1] / 1000.0, at_mm[2] / 1000.0)
    observation, artifact = common.observe_ref(item["object_ref"], scene)
    dimensions = [round(float(value) * 1000.0, 1) for value in item["object"].dimensions]
    record = {
        "ok": True,
        "name": item["name"],
        "object": item["name"],
        "ref": dict(item["object_ref"]),
        "mesh": dict(item["mesh_ref"]),
        "segments": spec["segments"],
        "profile_pts": len(spec["profile"]),
        "size_mm": {"x": dimensions[0], "y": dimensions[1], "h": dimensions[2]},
        "vertices": len(item["object"].data.vertices),
        "note": "旋转体通路：母线来自 reference 轮廓（逐行宽度的一半 = 半径）",
    }
    if at_mm is not None:
        record["at_mm"] = [round(float(value), 2) for value in at_mm]
    return item, observation, artifact, record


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
    batch = immediate_common.CreationBatch(scene_obj)
    created = []
    observations = []
    artifacts = []
    records = []
    try:
        if "parts" in spec:
            for part in spec["parts"]:
                item, observation, artifact, record = _create_one(scene_obj, part, batch, part["at_mm"])
                created.append(dict(item["object_ref"]))
                observations.append(observation)
                artifacts.append(artifact)
                records.append(record)
        else:
            single = spec["single"]
            item, observation, artifact, record = _create_one(scene_obj, single, batch)
            created.append(dict(item["object_ref"]))
            observations.append(observation)
            artifacts.append(artifact)
            records.append(record)
    except resources.ModelingError as error:
        had_writes = bool(batch.refs)
        restored = batch.rollback()
        return common.failure(
            op, error.code, detail=error.message, scene_changed=False if restored else "unknown",
            recovery=("compensated" if had_writes else "rejected_before_write") if restored else "needs_recovery",
        )
    except Exception as error:
        had_writes = bool(batch.refs)
        restored = batch.rollback()
        return common.failure(
            op, "unsupported", detail=str(error), scene_changed=False if restored else "unknown",
            recovery=("compensated" if had_writes else "rejected_before_write") if restored else "needs_recovery",
        )
    if "parts" in spec:
        domain = {
            "parts": records,
            "count": len(records),
            "ok": all(True for _ in records),
            "note": "多体量旋转件：每件独立对象 + 独立落点；装配后再用 clear_check 验间隙",
        }
    else:
        domain = dict(records[0])
    return common.success(
        op,
        affected=created,
        observations=observations,
        artifacts=artifacts,
        persistence="bake",
        domain=domain,
    )
