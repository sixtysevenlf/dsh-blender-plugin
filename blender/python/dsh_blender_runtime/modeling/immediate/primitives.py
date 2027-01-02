# -*- coding: utf-8 -*-
"""Primitive creation slices for the 8.3 immediate geometry family kernel.

Creates managed objects/meshes from an empty or populated scene with controllable
dimensions and position. Importing this module does not import bpy or bmesh.
"""

from .. import resources
from . import common

BOX_CREATE = "modeling_box_create"
CYLINDER_CREATE = "modeling_cylinder_create"
PRISM_CREATE = "modeling_prism_create"
LOFT_CREATE = "modeling_loft_create"
STACK_CREATE = "modeling_stack_create"
ACTION_NAMES = (BOX_CREATE, CYLINDER_CREATE, PRISM_CREATE, LOFT_CREATE, STACK_CREATE)
_KINDS = {
    BOX_CREATE: "box",
    CYLINDER_CREATE: "cylinder",
    PRISM_CREATE: "prism",
    LOFT_CREATE: "loft",
    STACK_CREATE: "stack",
}
_FALLBACK_NAMES = {
    "box": "ImmediateBox",
    "cylinder": "ImmediateCylinder",
    "prism": "ImmediatePrism",
    "loft": "ImmediateLoft",
    "stack": "ImmediateStack",
}


def _optional_text(args, key):
    if key not in args or args[key] is None:
        return None
    value = args[key]
    if not common.nonblank(value):
        raise resources.ModelingError("invalid_params", key + " must be a non-empty string", {key: value})
    return value


def _optional_bool(args, key, default):
    if key not in args:
        return default
    value = args[key]
    if not isinstance(value, bool):
        raise resources.ModelingError("invalid_params", key + " must be a boolean", {key: value})
    return value


def _validate_box(args):
    common.check_keys(args, ("length", "width", "height"), ("location", "name", "owner"))
    return {
        "length": common.positive_number(args["length"], "length"),
        "width": common.positive_number(args["width"], "width"),
        "height": common.positive_number(args["height"], "height"),
        "location": common.vec3(args["location"], "location") if "location" in args else [0.0, 0.0, 0.0],
        "name": _optional_text(args, "name"),
        "owner": _optional_text(args, "owner"),
    }


def _validate_cylinder(args):
    common.check_keys(args, ("p0", "p1", "radius"), ("radius2", "segments", "name", "owner"))
    p0 = common.vec3(args["p0"], "p0")
    p1 = common.vec3(args["p1"], "p1")
    if p0 == p1:
        raise resources.ModelingError("invalid_params", "p0 and p1 must differ")
    radius2 = common.positive_number(args["radius2"], "radius2") if "radius2" in args else None
    segments = common.integer_in_range(args["segments"], "segments", 3, 256) if "segments" in args else 24
    return {
        "p0": p0,
        "p1": p1,
        "radius": common.positive_number(args["radius"], "radius"),
        "radius2": radius2,
        "segments": segments,
        "name": _optional_text(args, "name"),
        "owner": _optional_text(args, "owner"),
    }


def _profile_2d(value, label):
    if not isinstance(value, (list, tuple)) or len(value) < 3:
        raise resources.ModelingError("invalid_params", label + " must contain at least three points")
    points = []
    for index, item in enumerate(value):
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            raise resources.ModelingError("invalid_params", label + " points must be [u, v]", {"index": index})
        points.append(
            [
                common.finite_number(item[0], label + "[%d][0]" % index),
                common.finite_number(item[1], label + "[%d][1]" % index),
            ]
        )
    return points


def _axis_name(value, label):
    if not isinstance(value, str) or value.upper() not in ("X", "Y", "Z"):
        raise resources.ModelingError("invalid_params", label + " must be X, Y or Z", {label: value})
    return value.upper()


def _validate_prism(args):
    common.check_keys(args, ("profile", "axis", "a0", "a1"), ("name", "owner"))
    axis = _axis_name(args["axis"], "axis")
    a0 = common.finite_number(args["a0"], "a0")
    a1 = common.finite_number(args["a1"], "a1")
    if a0 == a1:
        raise resources.ModelingError("invalid_params", "a0 and a1 must differ")
    return {
        "profile": _profile_2d(args["profile"], "profile"),
        "axis": axis,
        "a0": a0,
        "a1": a1,
        "name": _optional_text(args, "name"),
        "owner": _optional_text(args, "owner"),
    }


def _same_ring(first, other):
    """Compare equal-width rings exactly, allowing a different start and winding."""
    if first == other:
        return True
    if first[0] not in other:
        return False
    # KMP on a doubled cycle checks every offset in linear time, even with repeated points.
    prefix = [0] * len(first)

    def advance(matched, point):
        while matched and first[matched] != point:
            matched = prefix[matched - 1]
        return matched + 1 if first[matched] == point else 0

    for index in range(1, len(first)):
        prefix[index] = advance(prefix[index - 1], first[index])
    cycle = other + other[:-1]
    for points in (cycle, reversed(cycle)):
        matched = 0
        for point in points:
            matched = advance(matched, point)
            if matched == len(first):
                return True
    return False


def check_adjacent_rings(rings, label):
    for index in range(1, len(rings)):
        if _same_ring(rings[index - 1], rings[index]):
            raise resources.ModelingError(
                "invalid_params",
                f"{label}[{index - 1}] and {label}[{index}] are duplicate consecutive rings",
                {"indices": [index - 1, index]},
            )


def _rings_3d(value, label):
    if not isinstance(value, (list, tuple)) or len(value) < 2:
        raise resources.ModelingError("invalid_params", label + " must contain at least two rings")
    rings = []
    width = None
    for ring_index, ring in enumerate(value):
        if not isinstance(ring, (list, tuple)) or len(ring) < 3:
            raise resources.ModelingError("invalid_params", label + " rings need at least three points")
        if width is None:
            width = len(ring)
        elif len(ring) != width:
            raise resources.ModelingError(
                "invalid_params", label + " rings must have the same point count", {"ring": ring_index}
            )
        rings.append(
            [common.vec3(point, label + "[%d][%d]" % (ring_index, point_index)) for point_index, point in enumerate(ring)]
        )
    check_adjacent_rings(rings, label)
    return rings


def _validate_loft(args):
    common.check_keys(args, ("rings",), ("cap", "name", "owner"))
    return {
        "rings": _rings_3d(args["rings"], "rings"),
        "cap": _optional_bool(args, "cap", True),
        "name": _optional_text(args, "name"),
        "owner": _optional_text(args, "owner"),
    }


def check_stack_size(sections, label):
    if not isinstance(sections, (list, tuple)) or not 2 <= len(sections) <= 512:
        raise resources.ModelingError("invalid_params", label + " must contain between two and 512 sections")


def check_stack_order(positions, label):
    increasing = positions[1] > positions[0]
    for index in range(1, len(positions)):
        previous, current = positions[index - 1], positions[index]
        if current == previous or (current > previous) != increasing:
            raise resources.ModelingError(
                "invalid_params",
                f"{label}[{index - 1}] and {label}[{index}] violate strictly increasing or decreasing section order",
                {"indices": [index - 1, index]},
            )


def _validate_stack(args):
    common.check_keys(args, ("sections",), ("axis", "cap", "name", "owner"))
    raw = args["sections"]
    check_stack_size(raw, "sections")
    sections = []
    width = None
    for index, section in enumerate(raw):
        if not isinstance(section, (list, tuple)) or len(section) != 2:
            raise resources.ModelingError("invalid_params", "each section must be [a, points]", {"index": index})
        points = _profile_2d(section[1], "sections[%d]" % index)
        if width is None:
            width = len(points)
        elif len(points) != width:
            raise resources.ModelingError(
                "invalid_params", "sections must have the same point count", {"index": index}
            )
        sections.append([common.finite_number(section[0], "sections[%d][0]" % index), points])
    check_stack_order([section[0] for section in sections], "sections")
    return {
        "sections": sections,
        "axis": _axis_name(args["axis"], "axis") if "axis" in args else "X",
        "cap": _optional_bool(args, "cap", True),
        "name": _optional_text(args, "name"),
        "owner": _optional_text(args, "owner"),
    }


_VALIDATORS = {
    BOX_CREATE: _validate_box,
    CYLINDER_CREATE: _validate_cylinder,
    PRISM_CREATE: _validate_prism,
    LOFT_CREATE: _validate_loft,
    STACK_CREATE: _validate_stack,
}


def validate_args(op, args):
    validator = _VALIDATORS.get(op)
    if validator is None:
        raise resources.ModelingError("unsupported", "unsupported immediate primitive action", {"op": op})
    if not isinstance(args, dict):
        raise resources.ModelingError("invalid_params", "arguments must be an object")
    return validator(args)


def _parameters(op, params):
    optional = {}
    for key in ("name", "owner"):
        if params.get(key) is not None:
            optional[key] = params[key]
    if op == BOX_CREATE:
        base = {
            "length": params["length"],
            "width": params["width"],
            "height": params["height"],
            "location": list(params["location"]),
        }
    elif op == CYLINDER_CREATE:
        base = {
            "p0": list(params["p0"]),
            "p1": list(params["p1"]),
            "radius": params["radius"],
            "radius2": params["radius2"],
            "segments": params["segments"],
        }
    elif op == PRISM_CREATE:
        base = {
            "profile": [list(point) for point in params["profile"]],
            "axis": params["axis"],
            "a0": params["a0"],
            "a1": params["a1"],
        }
    elif op == LOFT_CREATE:
        base = {"rings": [[list(point) for point in ring] for ring in params["rings"]], "cap": params["cap"]}
    else:
        base = {
            "sections": [[section[0], [list(point) for point in section[1]]] for section in params["sections"]],
            "axis": params["axis"],
            "cap": params["cap"],
        }
    base.update(optional)
    return base


def build_edit_intent(op, args):
    params = validate_args(op, args)
    kind = _KINDS[op]
    return common.build_intent(
        op,
        targets=[],
        parameters=_parameters(op, params),
        effects=["create_object", "create_mesh", "register_resources", kind],
    )


def build_write_plan(op, args, context=None, *, scene=None):
    params = validate_args(op, args)
    common.validate_trusted_context(context)
    intent = build_edit_intent(op, args)
    return common.build_plan(op, intent, reasons=["create_new_resources"])


def _mesh_from_bmesh(bm, name):
    bpy = common.bpy_module()
    bmesh = common.bmesh_module()
    mesh = bpy.data.meshes.new(name)
    try:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(mesh)
    except Exception:
        bpy.data.meshes.remove(mesh)
        raise
    finally:
        bm.free()
    mesh.update()
    return mesh


def _box_mesh(params, name):
    bmesh = common.bmesh_module()
    x0 = params["location"][0] - params["length"] * 0.5
    x1 = params["location"][0] + params["length"] * 0.5
    y0 = params["location"][1] - params["width"] * 0.5
    y1 = params["location"][1] + params["width"] * 0.5
    z0 = params["location"][2] - params["height"] * 0.5
    z1 = params["location"][2] + params["height"] * 0.5
    bm = bmesh.new()
    try:
        bmesh.ops.create_cube(bm, size=1.0)
        for vertex in bm.verts:
            vertex.co.x = x0 + (vertex.co.x + 0.5) * (x1 - x0)
            vertex.co.y = y0 + (vertex.co.y + 0.5) * (y1 - y0)
            vertex.co.z = z0 + (vertex.co.z + 0.5) * (z1 - z0)
    except Exception:
        bm.free()
        raise
    return _mesh_from_bmesh(bm, name)


def _cylinder_mesh(params, name):
    bmesh = common.bmesh_module()
    from mathutils import Matrix, Vector

    start = Vector(params["p0"])
    end = Vector(params["p1"])
    direction = end - start
    length = direction.length
    rotation = Vector((0.0, 0.0, 1.0)).rotation_difference(direction.normalized())
    matrix = Matrix.Translation((start + end) * 0.5) @ rotation.to_matrix().to_4x4()
    radius_b = float(params["radius"] if params["radius2"] is None else params["radius2"])
    keywords = dict(cap_ends=True, cap_tris=False, segments=int(params["segments"]), depth=length)
    bm = bmesh.new()
    try:
        try:
            bmesh.ops.create_cone(bm, radius1=float(params["radius"]), radius2=radius_b, **keywords)
        except TypeError:
            bmesh.ops.create_cone(
                bm, diameter1=float(params["radius"]) * 2.0, diameter2=radius_b * 2.0, **keywords
            )
        bmesh.ops.transform(bm, matrix=matrix, verts=bm.verts)
    except Exception:
        bm.free()
        raise
    return _mesh_from_bmesh(bm, name)


def _axis_point(axis, u, v, a):
    if axis == "X":
        return (a, u, v)
    if axis == "Y":
        return (u, a, v)
    return (u, v, a)


def _prism_mesh(params, name):
    bmesh = common.bmesh_module()
    from mathutils import Vector

    axis = params["axis"]
    a0, a1 = params["a0"], params["a1"]
    bm = bmesh.new()
    try:
        vertices = [bm.verts.new(_axis_point(axis, u, v, a0)) for u, v in params["profile"]]
        face = bm.faces.new(vertices)
        result = bmesh.ops.extrude_face_region(bm, geom=[face])
        extruded = [item for item in result["geom"] if isinstance(item, bmesh.types.BMVert)]
        delta = Vector(_axis_point(axis, 0.0, 0.0, a1)) - Vector(_axis_point(axis, 0.0, 0.0, a0))
        bmesh.ops.translate(bm, vec=delta, verts=extruded)
    except Exception:
        bm.free()
        raise
    return _mesh_from_bmesh(bm, name)


def _loft_mesh(rings, name, cap=True):
    bmesh = common.bmesh_module()
    from mathutils import Vector

    bm = bmesh.new()
    try:
        created = [[bm.verts.new(Vector(point)) for point in ring] for ring in rings]
        count = len(rings[0])
        for left, right in zip(created[:-1], created[1:]):
            for index in range(count):
                following = (index + 1) % count
                try:
                    bm.faces.new((left[index], left[following], right[following], right[index]))
                except ValueError:
                    pass
        if cap:
            for ring, reverse in ((created[0], True), (created[-1], False)):
                vertices = list(reversed(ring)) if reverse else list(ring)
                try:
                    bm.faces.new(vertices)
                except ValueError:
                    pass
    except Exception:
        bm.free()
        raise
    return _mesh_from_bmesh(bm, name)


def _stack_rings(params):
    rings = []
    for a, points in params["sections"]:
        rings.append([_axis_point(params["axis"], u, v, a) for u, v in points])
    return rings


def _handle_create(op, args, context, scene, builder, kind):
    try:
        params = validate_args(op, args)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    try:
        common.validate_trusted_context(context)
        scene_obj = common.require_scene(scene)
        intent = build_edit_intent(op, args)
        plan = common.build_plan(op, intent, reasons=["create_new_resources"])
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    name = params["name"] or _FALLBACK_NAMES[kind]
    try:
        mesh = builder(params, name)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    except Exception as error:
        return common.failure(op, "unsupported", detail=str(error))
    created = common.create_single_object(scene_obj, mesh, name, owner=params.get("owner"))
    if not created["ok"]:
        return common.replacement_failure(op, created["error"], created["restored"], targets=[])
    domain = {
        "kind": kind,
        "object": dict(created["object_ref"]),
        "mesh": dict(created["mesh_ref"]),
        "name": created["name"],
        "owner": params.get("owner"),
        "parameters": _parameters(op, params),
    }
    observation = created["observation"]
    return common.success(
        op,
        targets=[],
        affected=[created["object_ref"]],
        observations=[observation],
        artifacts=[common.artifact_for(observation)],
        extra={"intent": intent, "plan": plan, "created": domain},
    )


def handle_box(args, context=None, *, scene=None):
    return _handle_create(BOX_CREATE, args, context, scene, _box_mesh, "box")


def handle_cylinder(args, context=None, *, scene=None):
    return _handle_create(CYLINDER_CREATE, args, context, scene, _cylinder_mesh, "cylinder")


def handle_prism(args, context=None, *, scene=None):
    return _handle_create(PRISM_CREATE, args, context, scene, _prism_mesh, "prism")


def handle_loft(args, context=None, *, scene=None):
    return _handle_create(
        LOFT_CREATE, args, context, scene, lambda params, name: _loft_mesh(params["rings"], name, params["cap"]), "loft"
    )


def handle_stack(args, context=None, *, scene=None):
    return _handle_create(
        STACK_CREATE,
        args,
        context,
        scene,
        lambda params, name: _loft_mesh(_stack_rings(params), name, params["cap"]),
        "stack",
    )


_HANDLERS = {
    BOX_CREATE: handle_box,
    CYLINDER_CREATE: handle_cylinder,
    PRISM_CREATE: handle_prism,
    LOFT_CREATE: handle_loft,
    STACK_CREATE: handle_stack,
}


def dispatch(op, args, context=None, *, scene=None):
    handler = _HANDLERS.get(op)
    if handler is None:
        return common.failure(op if isinstance(op, str) else "", "unsupported", detail="unknown immediate primitive action")
    return handler(args, context, scene=scene)


def create_box(length, width, height, location=(0.0, 0.0, 0.0), *, name=None, owner=None, context=None, scene=None):
    args = {"length": length, "width": width, "height": height, "location": location}
    if name is not None:
        args["name"] = name
    if owner is not None:
        args["owner"] = owner
    return handle_box(args, context, scene=scene)


def create_cylinder(p0, p1, radius, radius2=None, *, segments=24, name=None, owner=None, context=None, scene=None):
    args = {"p0": p0, "p1": p1, "radius": radius, "segments": segments}
    if radius2 is not None:
        args["radius2"] = radius2
    if name is not None:
        args["name"] = name
    if owner is not None:
        args["owner"] = owner
    return handle_cylinder(args, context, scene=scene)


def create_prism(profile, axis, a0, a1, *, name=None, owner=None, context=None, scene=None):
    args = {"profile": profile, "axis": axis, "a0": a0, "a1": a1}
    if name is not None:
        args["name"] = name
    if owner is not None:
        args["owner"] = owner
    return handle_prism(args, context, scene=scene)


def create_loft(rings, *, cap=True, name=None, owner=None, context=None, scene=None):
    args = {"rings": rings, "cap": cap}
    if name is not None:
        args["name"] = name
    if owner is not None:
        args["owner"] = owner
    return handle_loft(args, context, scene=scene)


def create_stack(sections, axis="X", *, cap=True, name=None, owner=None, context=None, scene=None):
    args = {"sections": sections, "axis": axis, "cap": cap}
    if name is not None:
        args["name"] = name
    if owner is not None:
        args["owner"] = owner
    return handle_stack(args, context, scene=scene)
