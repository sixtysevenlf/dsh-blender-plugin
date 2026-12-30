# -*- coding: utf-8 -*-
"""Local compensation and scoped post-state helpers for protected immediate geometry.

These helpers only clean blocks/resources created by the current call, restore
only declared checkpointed resources, and fail closed to needs_recovery when a
scene change cannot be attributed to the declared write plan. Importing this
module does not import bpy or bmesh.
"""

from .. import resources, revisions
from . import common, cut, finish, primitives

_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_SCENE_CHANGED = (True, False, "unknown")


def snapshot(scene):
    return {"fingerprint": common.scene_fingerprint(scene)}


def unchanged(scene, pre_state):
    try:
        return common.scene_fingerprint(scene) == pre_state["fingerprint"]
    except Exception:
        return False


def _scan_new_names(pre_fp):
    try:
        bpy = common.bpy_module()
        pre_objects = set(pre_fp.get("objects") or [])
        pre_meshes = set(pre_fp.get("meshes") or [])
        object_names = [ob.name for ob in bpy.data.objects if ob.as_pointer() not in pre_objects]
        mesh_names = [mesh.name for mesh in bpy.data.meshes if mesh.as_pointer() not in pre_meshes]
        return object_names, mesh_names
    except Exception:
        return [], []


def _collect_new_refs(scene, pre_state, refs):
    pre_fp = pre_state["fingerprint"]
    pre_objects = set(pre_fp.get("objects") or [])
    pre_meshes = set(pre_fp.get("meshes") or [])
    objects = []
    meshes = []
    for candidate in refs or ():
        try:
            ref = resources.validate_ref(candidate)
            resolved = resources.resolve(ref, scene=scene, check_revision=False)
            pointer = resolved.block.as_pointer()
        except Exception:
            continue
        if ref["kind"] == "object":
            if pointer in pre_objects or any(item[0]["id"] == ref["id"] for item in objects):
                continue
            objects.append((ref, getattr(resolved.block, "name", None)))
        elif ref["kind"] == "mesh":
            if pointer in pre_meshes or any(item[0]["id"] == ref["id"] for item in meshes):
                continue
            meshes.append((ref, getattr(resolved.block, "name", None)))
    return objects, meshes


def cleanup_local(scene, pre_state, refs=()):
    """Delete only new blocks/resources created by this call and restore the scene index."""
    pre_fp = pre_state["fingerprint"]
    objects, meshes = _collect_new_refs(scene, pre_state, refs)
    object_names = [name for _ref, name in objects if isinstance(name, str) and name]
    mesh_names = [name for _ref, name in meshes if isinstance(name, str) and name]
    extra_objects, extra_meshes = _scan_new_names(pre_fp)
    for name in extra_objects:
        if name not in object_names:
            object_names.append(name)
    for name in extra_meshes:
        if name not in mesh_names:
            mesh_names.append(name)
    ordered_refs = list(reversed([ref for ref, _name in objects] + [ref for ref, _name in meshes]))
    changed = bool(ordered_refs or object_names or mesh_names)
    ok = True
    if changed:
        try:
            ok = common.cleanup_blocks(
                scene,
                pre_fp.get("index"),
                refs=ordered_refs,
                object_names=object_names,
                mesh_names=mesh_names,
            )
        except Exception:
            ok = False
    return changed, bool(ok)


def compensate_local(op, scene, pre_state, *, refs=(), detail=None, failure_code="modeling_recovery_required"):
    try:
        changed, cleaned = cleanup_local(scene, pre_state, refs)
        restored = bool(cleaned and unchanged(scene, pre_state))
    except Exception:
        changed, restored = True, False
    if restored:
        recovery = "compensated" if changed else "rejected_before_write"
        return common.failure(op, failure_code, detail=detail, scene_changed=False, recovery=recovery)
    return common.failure(
        op, "modeling_recovery_required", detail=detail, scene_changed="unknown", recovery="needs_recovery"
    )


def domain_failure(op, result, scene, pre_state):
    failure = result.get("failure") if isinstance(result, dict) else None
    failure = failure if isinstance(failure, dict) else {}
    code = failure.get("code")
    code = code if isinstance(code, str) and code.strip() else "unsupported"
    recovery = failure.get("recovery")
    scene_changed = failure.get("scene_changed")
    detail = result.get("detail") if isinstance(result, dict) else None
    if recovery in ("rejected_before_write", "compensated") and scene_changed is False:
        if unchanged(scene, pre_state):
            return common.failure(op, code, detail=detail, scene_changed=False, recovery=recovery)
    return common.failure(
        op, "modeling_recovery_required", detail=detail, scene_changed="unknown", recovery="needs_recovery"
    )


def exception_failure(op, scene, pre_state, code, detail):
    if unchanged(scene, pre_state):
        return common.failure(op, code, detail=detail, scene_changed=False, recovery="rejected_before_write")
    return common.failure(
        op, "modeling_recovery_required", detail=detail, scene_changed="unknown", recovery="needs_recovery"
    )


def resync_baselines(refs, scene):
    if scene is None:
        return
    for ref in refs or ():
        try:
            revisions.remember_observation_baselines(ref, scene=scene)
        except Exception:
            continue


def compensate_tx(
    tx,
    op,
    *,
    detail=None,
    recorded=False,
    scene=None,
    refs=None,
    failure_code="modeling_recovery_required",
    force_unknown=False,
):
    """Compensate one declared scoped transaction; never claim success on unknown state."""
    if not recorded:
        try:
            tx.record_post_write()
        except Exception:
            pass
    try:
        outcome = tx.compensate(failure_code=failure_code)
    except Exception:
        outcome = None
    if not force_unknown and isinstance(outcome, dict) and outcome.get("recovery") == "compensated":
        resync_baselines(refs, scene)
    if force_unknown:
        return common.failure(
            op, "modeling_recovery_required", detail=detail, scene_changed="unknown", recovery="needs_recovery"
        )
    failure = outcome.get("failure") if isinstance(outcome, dict) else None
    if not isinstance(failure, dict):
        return common.failure(
            op, "modeling_recovery_required", detail=detail, scene_changed="unknown", recovery="needs_recovery"
        )
    code = failure.get("code")
    code = code if isinstance(code, str) and code.strip() else "modeling_recovery_required"
    scene_changed = failure.get("scene_changed")
    if scene_changed not in _SCENE_CHANGED:
        scene_changed = "unknown"
    recovery = failure.get("recovery")
    if recovery not in _RECOVERY_STATES:
        recovery = "needs_recovery"
    return common.failure(op, code, detail=detail, scene_changed=scene_changed, recovery=recovery)


def parse_post(post, *, writes=(), deletes=(), read_only=()):
    """Parse a recorded post-write checkpoint into committed refs and expected digests."""
    entries = post.get("resources") if isinstance(post, dict) else None
    if not isinstance(entries, list) or not entries:
        return None
    write_ids = set(writes or ())
    delete_ids = set(deletes or ())
    read_ids = set(read_only or ())
    allowed = write_ids | delete_ids | read_ids
    committed = {}
    expected = {}
    for item in entries:
        if not isinstance(item, dict):
            return None
        pre_ref = item.get("ref")
        if not isinstance(pre_ref, dict) or not isinstance(pre_ref.get("id"), str):
            return None
        resource_id = pre_ref["id"]
        if resource_id not in allowed:
            return None
        status = item.get("post_status", "live")
        if resource_id in delete_ids:
            if status != "missing":
                return None
            continue
        if status != "live":
            return None
        post_ref = item.get("post_ref")
        if not isinstance(post_ref, dict) or post_ref.get("id") != resource_id:
            return None
        if resource_id in write_ids:
            pre_rev = pre_ref.get("revision")
            post_rev = post_ref.get("revision")
            if isinstance(pre_rev, bool) or not isinstance(pre_rev, int):
                return None
            if isinstance(post_rev, bool) or not isinstance(post_rev, int) or post_rev <= pre_rev:
                return None
            if post_ref.get("kind") != pre_ref.get("kind") or post_ref.get("generation") != pre_ref.get("generation"):
                return None
            digest = item.get("post_digest")
            if not isinstance(digest, str):
                return None
            committed[resource_id] = dict(post_ref)
            expected[resource_id] = digest
            continue
        if post_ref != pre_ref:
            return None
        pre_digest = item.get("digest")
        post_digest = item.get("post_digest")
        if not isinstance(pre_digest, str) or pre_digest != post_digest:
            return None
        committed[resource_id] = dict(post_ref)
        expected[resource_id] = pre_digest
    for resource_id in write_ids:
        if resource_id not in committed:
            return None
    return committed, expected


def scope_matches(pre_fp, post_fp, *, added_objects=(), added_meshes=(), removed_objects=(), removed_meshes=()):
    pre_objects = set(pre_fp.get("objects") or [])
    post_objects = set(post_fp.get("objects") or [])
    pre_meshes = set(pre_fp.get("meshes") or [])
    post_meshes = set(post_fp.get("meshes") or [])
    return (
        post_objects - pre_objects == set(added_objects)
        and pre_objects - post_objects == set(removed_objects)
        and post_meshes - pre_meshes == set(added_meshes)
        and pre_meshes - post_meshes == set(removed_meshes)
    )


PERSISTENCE = "bake"
CYLINDER_CREATE = primitives.CYLINDER_CREATE
PRISM_CREATE = primitives.PRISM_CREATE
LOFT_CREATE = primitives.LOFT_CREATE
STACK_CREATE = primitives.STACK_CREATE
BOOLEAN_CUT = cut.BOOLEAN_CUT
HOLE_CUT = cut.HOLE_CUT
SLOTS_CUT = cut.SLOTS_CUT
BEVEL_BAKE = finish.BEVEL_BAKE
SHADE_AUTO = finish.SHADE_AUTO
SHADE_FLAT = finish.SHADE_FLAT
NORMALS_RECALC = finish.NORMALS_RECALC
MIRROR_CREATE = finish.MIRROR_CREATE
ARRAY_CREATE = finish.ARRAY_CREATE
ACTIONS = (
    CYLINDER_CREATE,
    PRISM_CREATE,
    LOFT_CREATE,
    STACK_CREATE,
    BOOLEAN_CUT,
    HOLE_CUT,
    SLOTS_CUT,
    BEVEL_BAKE,
    SHADE_AUTO,
    SHADE_FLAT,
    NORMALS_RECALC,
    MIRROR_CREATE,
    ARRAY_CREATE,
)
ACTION_NAMES = ACTIONS
_PRIMITIVE_CREATE = frozenset((CYLINDER_CREATE, PRISM_CREATE, LOFT_CREATE, STACK_CREATE))
_INDEPENDENT_COPY = frozenset((MIRROR_CREATE, ARRAY_CREATE))

_SPEC = {
    CYLINDER_CREATE: (
        ("p0_mm", "p1_mm", "radius_mm", "persistence"),
        ("radius2_mm", "segments", "name"),
    ),
    PRISM_CREATE: (("profile_mm", "axis", "a0_mm", "a1_mm", "persistence"), ("name",)),
    LOFT_CREATE: (("rings_mm", "persistence"), ("cap", "name")),
    STACK_CREATE: (("sections_mm", "persistence"), ("axis", "cap", "name")),
    BOOLEAN_CUT: (("target", "cutter", "persistence"), ("operation", "solver")),
    HOLE_CUT: (("target", "holes_mm", "persistence"), ()),
    SLOTS_CUT: (("target", "slots_mm", "persistence"), ()),
    BEVEL_BAKE: (("target", "width_mm", "persistence"), ("segments", "angle_deg")),
    SHADE_AUTO: (("target", "persistence"), ("angle_deg",)),
    SHADE_FLAT: (("target", "persistence"), ()),
    NORMALS_RECALC: (("target", "persistence"), ()),
    MIRROR_CREATE: (("target", "persistence"), ("axis", "name")),
    ARRAY_CREATE: (("target", "count", "offset_mm", "persistence"), ("name",)),
}

def _object_ref(value, label):
    ref = resources.validate_ref(value)
    if ref["kind"] != "object":
        raise resources.ModelingError(
            "invalid_params", label + " must be an object resource", {"kind": ref["kind"]}
        )
    return ref


def _optional_name(args):
    if "name" not in args:
        return None
    value = args["name"]
    if not common.nonblank(value):
        raise resources.ModelingError("invalid_params", "name must be a non-empty string")
    return value


def _optional_bool(args, key, default):
    if key not in args:
        return default
    value = args[key]
    if not isinstance(value, bool):
        raise resources.ModelingError("invalid_params", key + " must be a boolean", {key: value})
    return value


def _axis(value, label):
    if not isinstance(value, str) or value not in ("X", "Y", "Z"):
        raise resources.ModelingError("invalid_params", label + " must be X, Y or Z", {label: value})
    return value


def _optional_axis(args, key, default):
    if key not in args:
        return default
    return _axis(args[key], key)


def _profile_mm(value, label):
    if not isinstance(value, (list, tuple)) or len(value) < 3 or len(value) > 4096:
        raise resources.ModelingError("invalid_params", label + " must contain between three and 4096 points")
    points = []
    for index, item in enumerate(value):
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            raise resources.ModelingError("invalid_params", label + " points must be [u, v]", {"index": index})
        points.append(
            [
                common.finite_number(item[0], "%s[%d][0]" % (label, index)),
                common.finite_number(item[1], "%s[%d][1]" % (label, index)),
            ]
        )
    return points


def _rings_mm(value, label):
    if not isinstance(value, (list, tuple)) or len(value) < 2 or len(value) > 512:
        raise resources.ModelingError("invalid_params", label + " must contain between two and 512 rings")
    rings = []
    width = None
    for ring_index, ring in enumerate(value):
        if not isinstance(ring, (list, tuple)) or len(ring) < 3 or len(ring) > 4096:
            raise resources.ModelingError("invalid_params", label + " rings need between three and 4096 points")
        if width is None:
            width = len(ring)
        elif len(ring) != width:
            raise resources.ModelingError(
                "invalid_params", label + " rings must have the same point count", {"ring": ring_index}
            )
        rings.append(
            [
                common.vec3(point, "%s[%d][%d]" % (label, ring_index, point_index))
                for point_index, point in enumerate(ring)
            ]
        )
    return rings


def _sections_mm(value, label):
    if not isinstance(value, (list, tuple)) or len(value) < 2 or len(value) > 512:
        raise resources.ModelingError("invalid_params", label + " must contain between two and 512 sections")
    sections = []
    width = None
    for index, section in enumerate(value):
        item_label = "%s[%d]" % (label, index)
        if not isinstance(section, dict):
            raise resources.ModelingError("invalid_params", item_label + " must be an object with at and points")
        keys = set(section)
        if keys != {"at", "points"}:
            raise resources.ModelingError(
                "invalid_params",
                item_label + " must contain exactly at and points",
                {"missing": sorted({"at", "points"} - keys), "extra": sorted(str(k) for k in keys - {"at", "points"})},
            )
        points = _profile_mm(section["points"], item_label + ".points")
        if width is None:
            width = len(points)
        elif len(points) != width:
            raise resources.ModelingError(
                "invalid_params", label + " sections must have the same point count", {"index": index}
            )
        sections.append({"at": common.finite_number(section["at"], item_label + ".at"), "points": points})
    return sections


def _holes_mm(value, label):
    if not isinstance(value, (list, tuple)) or not value or len(value) > 256:
        raise resources.ModelingError("invalid_params", label + " must contain between one and 256 holes")
    holes = []
    expected = {"center", "axis", "r", "length"}
    for index, item in enumerate(value):
        item_label = "%s[%d]" % (label, index)
        if not isinstance(item, dict):
            raise resources.ModelingError("invalid_params", "hole entries must be spec objects", {"index": index})
        keys = set(item)
        if keys != expected:
            raise resources.ModelingError(
                "invalid_params",
                item_label + " must contain exactly center, axis, r and length",
                {"missing": sorted(expected - keys), "extra": sorted(str(k) for k in keys - expected)},
            )
        holes.append(
            {
                "center": common.vec3(item["center"], item_label + ".center"),
                "axis": _axis(item["axis"], item_label + ".axis"),
                "r": common.positive_number(item["r"], item_label + ".r"),
                "length": common.positive_number(item["length"], item_label + ".length"),
            }
        )
    return holes


def _slots_mm(value, label):
    if not isinstance(value, (list, tuple)) or not value or len(value) > 256:
        raise resources.ModelingError("invalid_params", label + " must contain between one and 256 slots")
    slots = []
    for index, item in enumerate(value):
        item_label = "%s[%d]" % (label, index)
        if not isinstance(item, (list, tuple)) or len(item) != 3:
            raise resources.ModelingError("invalid_params", item_label + " must contain three ranges")
        ranges = []
        for axis_index, pair in enumerate(item):
            if not isinstance(pair, (list, tuple)) or len(pair) != 2:
                raise resources.ModelingError("invalid_params", item_label + " ranges must be pairs")
            low = common.finite_number(pair[0], "%s[%d][0]" % (item_label, axis_index))
            high = common.finite_number(pair[1], "%s[%d][1]" % (item_label, axis_index))
            if low == high:
                raise resources.ModelingError(
                    "invalid_params", item_label + " range must be non-zero", {"axis": axis_index}
                )
            ranges.append([low, high])
        slots.append(ranges)
    return slots


def _validate_cylinder_model(args):
    p0 = common.vec3(args["p0_mm"], "p0_mm")
    p1 = common.vec3(args["p1_mm"], "p1_mm")
    if p0 == p1:
        raise resources.ModelingError("invalid_params", "p0_mm and p1_mm must differ")
    radius2 = common.positive_number(args["radius2_mm"], "radius2_mm") if "radius2_mm" in args else None
    segments = common.integer_in_range(args["segments"], "segments", 3, 256) if "segments" in args else 24
    return {
        "p0_mm": p0,
        "p1_mm": p1,
        "radius_mm": common.positive_number(args["radius_mm"], "radius_mm"),
        "radius2_mm": radius2,
        "segments": segments,
        "name": _optional_name(args),
    }


def _validate_prism_model(args):
    a0 = common.finite_number(args["a0_mm"], "a0_mm")
    a1 = common.finite_number(args["a1_mm"], "a1_mm")
    if a0 == a1:
        raise resources.ModelingError("invalid_params", "a0_mm and a1_mm must differ")
    return {
        "profile_mm": _profile_mm(args["profile_mm"], "profile_mm"),
        "axis": _axis(args["axis"], "axis"),
        "a0_mm": a0,
        "a1_mm": a1,
        "name": _optional_name(args),
    }


def _validate_loft_model(args):
    return {
        "rings_mm": _rings_mm(args["rings_mm"], "rings_mm"),
        "cap": _optional_bool(args, "cap", True),
        "name": _optional_name(args),
    }


def _validate_stack_model(args):
    return {
        "sections_mm": _sections_mm(args["sections_mm"], "sections_mm"),
        "axis": _optional_axis(args, "axis", "X"),
        "cap": _optional_bool(args, "cap", True),
        "name": _optional_name(args),
    }


def _validate_boolean_model(args):
    target = _object_ref(args["target"], "target")
    cutter = _object_ref(args["cutter"], "cutter")
    if target["id"] == cutter["id"]:
        raise resources.ModelingError("invalid_params", "target and cutter must be distinct objects")
    operation = args.get("operation", "difference")
    if not isinstance(operation, str) or operation not in ("difference", "union", "intersect"):
        raise resources.ModelingError("invalid_params", "operation must be difference, union or intersect")
    solver = args.get("solver", "exact")
    if not isinstance(solver, str) or solver not in ("exact", "fast"):
        raise resources.ModelingError("invalid_params", "solver must be exact or fast")
    if "consume_cutter" in args and args["consume_cutter"] is not False:
        raise resources.ModelingError(
            "invalid_params", "consume_cutter is not supported; boolean_cut preserves the cutter"
        )
    return {
        "target": target,
        "cutter": cutter,
        "operation": operation,
        "solver": solver,
    }


def _validate_hole_model(args):
    return {
        "target": _object_ref(args["target"], "target"),
        "holes_mm": _holes_mm(args["holes_mm"], "holes_mm"),
    }


def _validate_slots_model(args):
    return {
        "target": _object_ref(args["target"], "target"),
        "slots_mm": _slots_mm(args["slots_mm"], "slots_mm"),
    }


def _validate_bevel_model(args):
    segments = common.integer_in_range(args["segments"], "segments", 1, 64) if "segments" in args else 2
    angle = common.angle_deg(args["angle_deg"], "angle_deg", 180.0) if "angle_deg" in args else 40.0
    return {
        "target": _object_ref(args["target"], "target"),
        "width_mm": common.positive_number(args["width_mm"], "width_mm"),
        "segments": segments,
        "angle_deg": angle,
    }


def _validate_shade_auto_model(args):
    angle = common.angle_deg(args["angle_deg"], "angle_deg", 180.0) if "angle_deg" in args else 35.0
    return {"target": _object_ref(args["target"], "target"), "angle_deg": angle}


def _validate_target_only_model(args):
    return {"target": _object_ref(args["target"], "target")}


def _validate_mirror_model(args):
    return {
        "target": _object_ref(args["target"], "target"),
        "axis": _optional_axis(args, "axis", "X"),
        "name": _optional_name(args),
    }


def _validate_array_model(args):
    return {
        "target": _object_ref(args["target"], "target"),
        "count": common.integer_in_range(args["count"], "count", 1, 256),
        "offset_mm": common.vec3(args["offset_mm"], "offset_mm"),
        "name": _optional_name(args),
    }


_VALIDATORS = {
    CYLINDER_CREATE: _validate_cylinder_model,
    PRISM_CREATE: _validate_prism_model,
    LOFT_CREATE: _validate_loft_model,
    STACK_CREATE: _validate_stack_model,
    BOOLEAN_CUT: _validate_boolean_model,
    HOLE_CUT: _validate_hole_model,
    SLOTS_CUT: _validate_slots_model,
    BEVEL_BAKE: _validate_bevel_model,
    SHADE_AUTO: _validate_shade_auto_model,
    SHADE_FLAT: _validate_target_only_model,
    NORMALS_RECALC: _validate_target_only_model,
    MIRROR_CREATE: _validate_mirror_model,
    ARRAY_CREATE: _validate_array_model,
}


def _check_envelope(op, value):
    if not isinstance(value, dict):
        raise resources.ModelingError("invalid_params", "modeling input must be an object")
    required, optional = _SPEC[op]
    required_set = set(required)
    allowed = required_set | set(optional)
    keys = set(value)
    missing = sorted(required_set - keys)
    extra = sorted(str(key) for key in keys - allowed)
    if missing or extra:
        raise resources.ModelingError(
            "invalid_params",
            "arguments do not match the declared protected immediate schema",
            {"missing": missing, "extra": extra},
        )
    if value.get("persistence") != PERSISTENCE:
        raise resources.ModelingError("invalid_params", "persistence must be bake")
    return value


def validate_args(op, value):
    """Validate closed millimetre model arguments and return normalized model parameters."""
    if op not in ACTIONS:
        raise resources.ModelingError("unsupported", "unknown protected immediate action", {"op": op})
    _check_envelope(op, value)
    params = _VALIDATORS[op](value)
    params["persistence"] = PERSISTENCE
    return params

def _mm_length(value_mm, scene, label, positive=False):
    value = common.mm_to_units(value_mm, scene)
    if not common.is_finite(value):
        raise resources.ModelingError("invalid_params", label + " millimetres do not convert to finite units")
    if positive and value <= 0.0:
        raise resources.ModelingError(
            "invalid_params", label + " millimetres do not convert to a positive length"
        )
    return value


def _mm_point3(point_mm, scene, label):
    return [_mm_length(item, scene, "%s[%d]" % (label, index)) for index, item in enumerate(point_mm)]


def _mm_point2(point_mm, scene, label):
    return [_mm_length(item, scene, "%s[%d]" % (label, index)) for index, item in enumerate(point_mm)]


def _mm_profile(points, scene, label):
    return [_mm_point2(point, scene, "%s[%d]" % (label, index)) for index, point in enumerate(points)]


def _mm_rings(rings, scene, label):
    return [
        [_mm_point3(point, scene, "%s[%d][%d]" % (label, ring_index, point_index)) for point_index, point in enumerate(ring)]
        for ring_index, ring in enumerate(rings)
    ]


def _mm_sections(sections, scene, label):
    converted = []
    for index, section in enumerate(sections):
        at = _mm_length(section["at"], scene, "%s[%d].at" % (label, index))
        points = _mm_profile(section["points"], scene, "%s[%d].points" % (label, index))
        converted.append([at, points])
    return converted


def _mm_holes(holes, scene, label):
    converted = []
    for index, hole in enumerate(holes):
        item_label = "%s[%d]" % (label, index)
        converted.append(
            {
                "center": _mm_point3(hole["center"], scene, item_label + ".center"),
                "axis": hole["axis"],
                "r": _mm_length(hole["r"], scene, item_label + ".r", True),
                "length": _mm_length(hole["length"], scene, item_label + ".length", True),
            }
        )
    return converted


def _mm_slots(slots, scene, label):
    converted = []
    for index, slot in enumerate(slots):
        item_label = "%s[%d]" % (label, index)
        ranges = []
        for axis_index, pair in enumerate(slot):
            low = _mm_length(pair[0], scene, "%s[%d][0]" % (item_label, axis_index))
            high = _mm_length(pair[1], scene, "%s[%d][1]" % (item_label, axis_index))
            if low == high:
                raise resources.ModelingError(
                    "invalid_params", item_label + " range does not convert to a non-zero span"
                )
            ranges.append([low, high])
        converted.append(ranges)
    return converted


def _to_cylinder_args(params, scene):
    converted = {
        "p0": _mm_point3(params["p0_mm"], scene, "p0_mm"),
        "p1": _mm_point3(params["p1_mm"], scene, "p1_mm"),
        "radius": _mm_length(params["radius_mm"], scene, "radius_mm", True),
        "segments": params["segments"],
    }
    if converted["p0"] == converted["p1"]:
        raise resources.ModelingError("invalid_params", "p0_mm and p1_mm do not convert to distinct points")
    if params["radius2_mm"] is not None:
        converted["radius2"] = _mm_length(params["radius2_mm"], scene, "radius2_mm", True)
    if params["name"] is not None:
        converted["name"] = params["name"]
    return converted


def _to_prism_args(params, scene):
    converted = {
        "profile": _mm_profile(params["profile_mm"], scene, "profile_mm"),
        "axis": params["axis"],
        "a0": _mm_length(params["a0_mm"], scene, "a0_mm"),
        "a1": _mm_length(params["a1_mm"], scene, "a1_mm"),
    }
    if converted["a0"] == converted["a1"]:
        raise resources.ModelingError("invalid_params", "a0_mm and a1_mm do not convert to distinct positions")
    if params["name"] is not None:
        converted["name"] = params["name"]
    return converted


def _to_loft_args(params, scene):
    converted = {"rings": _mm_rings(params["rings_mm"], scene, "rings_mm"), "cap": params["cap"]}
    if params["name"] is not None:
        converted["name"] = params["name"]
    return converted


def _to_stack_args(params, scene):
    converted = {
        "sections": _mm_sections(params["sections_mm"], scene, "sections_mm"),
        "axis": params["axis"],
        "cap": params["cap"],
    }
    if params["name"] is not None:
        converted["name"] = params["name"]
    return converted


def _to_boolean_args(params, scene):
    del scene
    return {
        "target": params["target"],
        "cutter": params["cutter"],
        "operation": params["operation"],
        "solver": params["solver"],
    }


def _to_hole_args(params, scene):
    return {
        "target": params["target"],
        "holes": _mm_holes(params["holes_mm"], scene, "holes_mm"),
    }


def _to_slots_args(params, scene):
    return {
        "target": params["target"],
        "slots": _mm_slots(params["slots_mm"], scene, "slots_mm"),
    }


def _to_bevel_args(params, scene):
    del scene
    return {
        "target": params["target"],
        "width_mm": params["width_mm"],
        "segments": params["segments"],
        "angle_deg": params["angle_deg"],
    }


def _to_shade_auto_args(params, scene):
    del scene
    return {"target": params["target"], "angle_deg": params["angle_deg"]}


def _to_target_only_args(params, scene):
    del scene
    return {"target": params["target"]}


def _to_mirror_args(params, scene):
    del scene
    converted = {"target": params["target"], "axis": params["axis"]}
    if params["name"] is not None:
        converted["name"] = params["name"]
    return converted


def _to_array_args(params, scene):
    converted = {
        "target": params["target"],
        "count": params["count"],
        "offset": _mm_point3(params["offset_mm"], scene, "offset_mm"),
    }
    if params["name"] is not None:
        converted["name"] = params["name"]
    return converted


_CONVERTERS = {
    CYLINDER_CREATE: _to_cylinder_args,
    PRISM_CREATE: _to_prism_args,
    LOFT_CREATE: _to_loft_args,
    STACK_CREATE: _to_stack_args,
    BOOLEAN_CUT: _to_boolean_args,
    HOLE_CUT: _to_hole_args,
    SLOTS_CUT: _to_slots_args,
    BEVEL_BAKE: _to_bevel_args,
    SHADE_AUTO: _to_shade_auto_args,
    SHADE_FLAT: _to_target_only_args,
    NORMALS_RECALC: _to_target_only_args,
    MIRROR_CREATE: _to_mirror_args,
    ARRAY_CREATE: _to_array_args,
}


def convert_args(op, params, scene):
    """Convert only physical model lengths from millimetres to internal Blender units."""
    converter = _CONVERTERS.get(op)
    if converter is None:
        raise resources.ModelingError("unsupported", "unknown protected immediate action", {"op": op})
    return converter(params, scene)

def _check_plan_header(op, plan):
    if not isinstance(plan, dict) or plan.get("verb") != op or plan.get("validated") is not True:
        raise resources.ModelingError("invalid_params", "write plan does not match the protected immediate action")
    if plan.get("exclusive_scope") is not True or plan.get("scope") != {"kind": "exclusive"}:
        raise resources.ModelingError("invalid_params", "protected immediate write requires an exclusive write plan")
    if plan.get("unbounded") is not False:
        raise resources.ModelingError("invalid_params", "protected immediate plan cannot be unbounded")
    if plan.get("global_reads") != [] or plan.get("global_writes") != []:
        raise resources.ModelingError("invalid_params", "protected immediate plan must not guess global resources")
    intent = plan.get("intent")
    if (
        not isinstance(intent, dict)
        or intent.get("verb") != op
        or intent.get("persistence") != PERSISTENCE
        or not isinstance(intent.get("targets"), list)
    ):
        raise resources.ModelingError("invalid_params", "protected immediate intent does not match the action")
    return intent


def check_plan(op, plan, args):
    intent = _check_plan_header(op, plan)
    targets = intent["targets"]
    if op in _PRIMITIVE_CREATE:
        if targets != [] or any(
            plan.get(field) != [] for field in ("reads", "writes", "consumes", "deletes", "affected")
        ):
            raise resources.ModelingError("invalid_params", "creation plan must not guess existing resources")
        return plan
    if op in _INDEPENDENT_COPY:
        source = args["target"]
        if targets != [source]:
            raise resources.ModelingError("invalid_params", "copy intent must preserve the source target")
        if any(plan.get(field) != [] for field in ("writes", "consumes", "deletes", "affected")):
            raise resources.ModelingError("invalid_params", "copy plan must not write existing resources")
        if source["id"] not in (plan.get("reads") or []):
            raise resources.ModelingError("invalid_params", "copy plan must declare the source read")
        return plan
    target = args["target"]
    expected_targets = [target, args["cutter"]] if op == BOOLEAN_CUT else [target]
    if targets != expected_targets:
        raise resources.ModelingError("invalid_params", "mutation intent targets do not match the action")
    reads = plan.get("reads") or []
    if (
        plan.get("writes") != [target["id"]]
        or plan.get("affected") != [target["id"]]
        or plan.get("consumes") != []
    ):
        raise resources.ModelingError("invalid_params", "mutation plan must only replace the target mesh")
    if target["id"] not in reads or (op == BOOLEAN_CUT and args["cutter"]["id"] not in reads):
        raise resources.ModelingError("invalid_params", "mutation plan must declare its real reads")
    if not set(plan.get("deletes") or []).issubset(set(reads)):
        raise resources.ModelingError("invalid_params", "mutation plan deletes undeclared resources")
    return plan