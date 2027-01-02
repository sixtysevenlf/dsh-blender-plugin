# -*- coding: utf-8 -*-
"""Sculpt/retopology modeling adapters: voxel remesh, multires and displace.

Trusted callbacks reuse the mature geometry.sculpt implementation without this
module importing application domains or bpy. Destructive actions always run
under exclusive scope, real write-set planning, coordination, a scoped
checkpoint, post-commit verification or compensation. Importing this module
does not import bpy.
"""
import json
import math
import re
from .. import checkpoint, coordination, dependencies, observe, recovery, resources, revisions, writesets
from ..actions import guarded_write

SCULPT_REMESH = "modeling_sculpt_remesh"
SCULPT_MULTIRES = "modeling_sculpt_multires"
SCULPT_DISPLACE = "modeling_sculpt_displace"
SCULPT_ACTIONS = (SCULPT_REMESH, SCULPT_MULTIRES, SCULPT_DISPLACE)
SCULPT_READ_ACTIONS = ()
SCULPT_WRITE_ACTIONS = SCULPT_ACTIONS
SCULPT_PERSISTENCE = {SCULPT_REMESH: "bake", SCULPT_MULTIRES: "keep_live", SCULPT_DISPLACE: "bake"}
SCULPT_ERRORS = (
    "invalid_params", "caller_identity_required", "session_required", "session_not_ready",
    "scope_forbidden", "modeling_resource_missing", "modeling_revision_conflict",
    "scope_conflict", "modeling_recovery_required", "unsupported",
)
_REMESH_MODES = ("voxel", "sharp", "smooth", "blocks")
_BRUSHES = ("draw", "inflate", "pinch", "flatten", "smooth", "crease")
_FALLOFFS = ("smooth", "linear", "sphere", "constant", "sharp")
_SYMMETRY_AXES = ("x", "y", "z")
_ALGORITHM_METHODS = {SCULPT_REMESH: "sculpt_remesh", SCULPT_MULTIRES: "sculpt_setup", SCULPT_DISPLACE: "sculpt_apply"}
_ALGORITHM_METHOD_NAMES = ("sculpt_remesh", "sculpt_setup", "sculpt_apply")
_HEX_DIGEST = re.compile(r"^[0-9a-f]{64}$")
_COUNT_KEYS = ("vertices", "edges", "faces", "triangles", "boundary_edges", "loose_edges", "objects", "instances")
_VOXEL_SIZE_MAX = 100.0
_MAX_CELLS_MIN, _MAX_CELLS_MAX = 1000, 2_000_000_000
_OCTREE_MIN, _OCTREE_MAX = 1, 12
_LEVELS_MIN, _LEVELS_MAX = 1, 6
_STROKE_POINTS_MAX = 64
_STRENGTH_MAX = 10.0
_MAX_SAFE_INTEGER = 2**53 - 1
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_TRUSTED_KEYS = frozenset(("caller", "session", "scope", "checkpoint"))
_CALLER_KEYS = frozenset(("id", "role"))
_SESSION_KEYS = frozenset(("id", "active", "authorized"))
_SCOPE_KEYS = frozenset(("id", "kind"))


def _invalid(message, **details):
    raise resources.ModelingError("invalid_params", message, details or None)


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(float(value))


def _is_int(value, minimum, maximum):
    return isinstance(value, int) and not isinstance(value, bool) and minimum <= value <= maximum


def _require_dict(value, label="args"):
    if not isinstance(value, dict):
        _invalid(label + " must be an object")
    return value


def _check_keys(args, required, optional=()):
    allowed = set(required) | set(optional)
    unknown = sorted(set(args) - allowed)
    if unknown:
        _invalid("unknown argument(s): " + ", ".join(unknown), unknown=unknown)
    missing = sorted(set(required) - set(args))
    if missing:
        _invalid("missing argument(s): " + ", ".join(missing), missing=missing)


def _validate_target(args):
    target = args.get("target")
    if target is None:
        _invalid("target is required")
    ref = resources.validate_ref(target)
    if ref["kind"] != "object":
        _invalid("sculpt target must be an object ref", kind=ref["kind"])
    return ref


def _validate_persistence(value, required):
    if value != required:
        _invalid("persistence must be " + required, persistence=value)
    return required


def _validate_voxel_size(value):
    if isinstance(value, str):
        if value.lower() != "auto":
            _invalid("voxel_size must be 'auto' or a finite number in (0, 100]")
        return "auto"
    if not _is_number(value):
        _invalid("voxel_size must be 'auto' or a finite number in (0, 100]")
    number = float(value)
    if number <= 0.0 or number > _VOXEL_SIZE_MAX:
        _invalid("voxel_size must be in (0, 100]")
    return number


def _validate_remesh(args):
    _check_keys(args, ("target", "persistence"), ("mode", "voxel_size", "max_cells", "octree_depth"))
    target = _validate_target(args)
    persistence = _validate_persistence(args.get("persistence"), SCULPT_PERSISTENCE[SCULPT_REMESH])
    mode = args.get("mode", "voxel")
    if not isinstance(mode, str) or mode.lower() not in _REMESH_MODES:
        _invalid("mode must be voxel, sharp, smooth or blocks")
    mode = mode.lower()
    if mode == "voxel":
        if "octree_depth" in args:
            _invalid("octree_depth is only valid for sharp/smooth/blocks remesh")
        voxel_size = _validate_voxel_size(args.get("voxel_size", "auto"))
        max_cells = args.get("max_cells")
        if max_cells is not None and not _is_int(max_cells, _MAX_CELLS_MIN, _MAX_CELLS_MAX):
            _invalid("max_cells must be an integer between 1000 and 2000000000")
        return {
            "target": target, "persistence": persistence, "mode": mode,
            "voxel_size": voxel_size, "max_cells": max_cells, "octree_depth": None,
        }
    if "voxel_size" in args or "max_cells" in args:
        _invalid("voxel_size and max_cells are only valid for voxel remesh")
    octree_depth = args.get("octree_depth", 6)
    if not _is_int(octree_depth, _OCTREE_MIN, _OCTREE_MAX):
        _invalid("octree_depth must be an integer between 1 and 12")
    return {
        "target": target, "persistence": persistence, "mode": mode,
        "voxel_size": None, "max_cells": None, "octree_depth": octree_depth,
    }


def _validate_multires(args):
    _check_keys(args, ("target", "levels", "persistence"))
    target = _validate_target(args)
    persistence = _validate_persistence(args.get("persistence"), SCULPT_PERSISTENCE[SCULPT_MULTIRES])
    levels = args.get("levels")
    if not _is_int(levels, _LEVELS_MIN, _LEVELS_MAX):
        _invalid("levels must be an integer between 1 and 6")
    return {"target": target, "persistence": persistence, "levels": levels}


def _validate_points(points):
    if not isinstance(points, list) or not points:
        _invalid("stroke points must be a non-empty list")
    if len(points) > _STROKE_POINTS_MAX:
        _invalid("stroke points must contain at most 64 points")
    out = []
    for point in points:
        if not isinstance(point, (list, tuple)) or len(point) != 3:
            _invalid("each stroke point must be [x, y, z]")
        if not all(_is_number(value) for value in point):
            _invalid("stroke point coordinates must be finite numbers")
        out.append([float(value) for value in point])
    return out


def _validate_symmetry(symmetry):
    if not isinstance(symmetry, list):
        _invalid("stroke symmetry must be a list of axes")
    out = []
    for axis in symmetry:
        if not isinstance(axis, str) or axis.lower() not in _SYMMETRY_AXES:
            _invalid("stroke symmetry axes must be x, y or z")
        normalized = axis.lower()
        if normalized in out:
            _invalid("stroke symmetry axes must be distinct")
        out.append(normalized)
    return out


def _validate_direction(value):
    if not isinstance(value, (list, tuple)) or len(value) != 3 or not any(value):
        _invalid("stroke direction must be a nonzero [x, y, z] vector")
    for item in value:
        if (type(item) not in (int, float) or not -_MAX_SAFE_INTEGER <= item <= _MAX_SAFE_INTEGER
                or (item == 0 and math.copysign(1, item) < 0)):
            _invalid("stroke direction requires finite, safe numbers without negative zero")
    return [float(item) for item in value]


def _validate_stroke(stroke, allow_direction):
    if not isinstance(stroke, dict):
        _invalid("each stroke must be an object")
    allowed = ("brush", "points", "radius", "strength", "falloff", "symmetry", "invert")
    if allow_direction:
        allowed += ("direction",)
    unknown = sorted(set(stroke) - set(allowed))
    if unknown:
        _invalid("unknown stroke argument(s): " + ", ".join(unknown), unknown=unknown)
    brush = stroke.get("brush", "draw")
    if not isinstance(brush, str) or brush.lower() not in _BRUSHES:
        _invalid("brush must be draw, inflate, pinch, flatten, smooth or crease")
    radius = stroke.get("radius")
    if not _is_number(radius) or not 1e-6 <= radius <= 1e6:
        _invalid("stroke radius must be a finite number in [1e-6, 1e6]")
    strength = stroke.get("strength", 0.5)
    if not _is_number(strength) or float(strength) < 0.0 or float(strength) > _STRENGTH_MAX:
        _invalid("stroke strength must be a finite number in [0, 10]")
    falloff = stroke.get("falloff", "smooth")
    if not isinstance(falloff, str) or falloff.lower() not in _FALLOFFS:
        _invalid("stroke falloff must be smooth, linear, sphere, constant or sharp")
    invert = stroke.get("invert", False)
    if not isinstance(invert, bool):
        _invalid("stroke invert must be a boolean")
    normalized = {
        "brush": brush.lower(), "radius": float(radius), "strength": float(strength), "invert": invert,
        "falloff": falloff.lower(), "symmetry": _validate_symmetry(stroke.get("symmetry", [])),
        "points": _validate_points(stroke.get("points")),
    }
    if "direction" in stroke:
        normalized["direction"] = _validate_direction(stroke["direction"])
    return normalized


def _validate_displace(args, allow_direction):
    _check_keys(args, ("target", "strokes", "persistence"), ("use_mask",))
    target = _validate_target(args)
    persistence = _validate_persistence(args.get("persistence"), SCULPT_PERSISTENCE[SCULPT_DISPLACE])
    use_mask = args.get("use_mask", True)
    if not isinstance(use_mask, bool):
        _invalid("use_mask must be a boolean")
    raw_strokes = args.get("strokes")
    if not isinstance(raw_strokes, list) or not 1 <= len(raw_strokes) <= 64:
        _invalid("strokes must contain between 1 and 64 strokes")
    strokes = [_validate_stroke(stroke, allow_direction) for stroke in raw_strokes]
    return {"target": target, "persistence": persistence, "use_mask": use_mask, "strokes": strokes}


def validate_sculpt_args(op, args, *, allow_direction=False):
    """Keep the legacy closed schema by default. Protected writes opt into direction."""
    if op not in SCULPT_ACTIONS:
        raise resources.ModelingError("unsupported", "unsupported sculpt action", {"op": op})
    args = _require_dict(args)
    if op == SCULPT_REMESH:
        return _validate_remesh(args)
    if op == SCULPT_MULTIRES:
        return _validate_multires(args)
    return _validate_displace(args, allow_direction)


def _intent_from_params(op, params):
    if op == SCULPT_REMESH:
        effects = ["replace_topology", "voxel_remesh" if params["mode"] == "voxel" else "bake_remesh_modifier"]
        parameters = {
            "mode": params["mode"], "voxel_size": params["voxel_size"],
            "max_cells": params["max_cells"], "octree_depth": params["octree_depth"],
        }
    elif op == SCULPT_MULTIRES:
        effects = ["create_modifier:multires", "subdivide_multires"]
        parameters = {"levels": params["levels"]}
    else:
        effects = ["preserve_topology", "displace_vertices"]
        parameters = {"use_mask": params["use_mask"], "strokes": params["strokes"]}
    return {
        "verb": op, "targets": [params["target"]], "parameters": parameters,
        "effects": effects, "persistence": SCULPT_PERSISTENCE[op],
    }


def build_edit_intent(op, args):
    """Build a truthful EditIntent declaring persistence and topology effects."""
    return _intent_from_params(op, validate_sculpt_args(op, args, allow_direction=True))


def _trusted_facts(context):
    if not isinstance(context, dict):
        return None, ("caller_identity_required", "trusted modeling call context is required")
    if set(context) - _TRUSTED_KEYS:
        return None, ("scope_forbidden", "trusted context contains unexpected fields")
    caller = context.get("caller")
    if not isinstance(caller, dict):
        return None, ("caller_identity_required", "trusted caller identity is required")
    if set(caller) - _CALLER_KEYS:
        return None, ("scope_forbidden", "caller contains unexpected fields")
    caller_id, role = caller.get("id"), caller.get("role")
    if not isinstance(caller_id, str) or not caller_id.strip() or role not in ("main", "sub"):
        return None, ("caller_identity_required", "trusted caller identity is required")
    session = context.get("session")
    if not isinstance(session, dict):
        return None, ("session_required", "an active trusted session is required")
    if set(session) - _SESSION_KEYS:
        return None, ("scope_forbidden", "session contains unexpected fields")
    session_id = session.get("id")
    if not isinstance(session_id, str) or not session_id.strip():
        return None, ("session_required", "an active trusted session is required")
    if session.get("active") is not True:
        return None, ("session_not_ready", "session is not active")
    if session.get("authorized") is not True:
        return None, ("scope_forbidden", "session is not authorized")
    scope = context.get("scope")
    if (not isinstance(scope, dict) or set(scope) != _SCOPE_KEYS
            or scope.get("kind") != "exclusive" or scope.get("id") != session_id):
        return None, ("scope_forbidden", "exclusive session write scope is required")
    if context.get("checkpoint") is not None:
        return None, ("scope_forbidden", "unexpected checkpoint fact")
    return {
        "caller": {"id": caller_id, "role": role},
        "session": {"id": session_id, "active": True, "authorized": True},
        "scope": {"id": session_id, "kind": "exclusive"},
        "checkpoint": None,
    }, None


def _require_trusted(context):
    normalized, error = _trusted_facts(context)
    if error is not None:
        raise resources.ModelingError(error[0], error[1])
    return normalized


def _base_stats(mesh):
    polygons = getattr(mesh, "polygons", None) or []
    vertices = getattr(mesh, "vertices", None) or []
    edges = getattr(mesh, "edges", None) or []
    triangles = 0
    for polygon in polygons:
        triangles += max(0, len(getattr(polygon, "vertices", []) or []) - 2)
    return {"vertices": len(vertices), "edges": len(edges), "faces": len(polygons), "triangles": triangles}


def _precheck_target(op, block):
    if getattr(block, "type", None) != "MESH":
        raise resources.ModelingError("unsupported", "sculpt target must be a mesh object")
    mesh = getattr(block, "data", None)
    if mesh is None:
        raise resources.ModelingError("unsupported", "sculpt target has no mesh data")
    users = getattr(mesh, "users", 1)
    if isinstance(users, int) and not isinstance(users, bool) and users > 1:
        raise resources.ModelingError("scope_conflict", "mesh data is shared by multiple users")
    stats = _base_stats(mesh)
    if stats["vertices"] <= 0 or stats["faces"] <= 0:
        raise resources.ModelingError("unsupported", "sculpt target mesh is empty")
    modifiers = list(getattr(block, "modifiers", []) or [])
    if op == SCULPT_REMESH and modifiers:
        raise resources.ModelingError("unsupported", "remesh requires an object without modifiers")
    if op == SCULPT_MULTIRES and any(getattr(modifier, "type", None) == "MULTIRES" for modifier in modifiers):
        raise resources.ModelingError("unsupported", "object already has a multires modifier")


def _live_entry(ref):
    return {"kind": ref["kind"], "generation": ref["generation"], "revision": ref["revision"], "status": "live"}


def build_write_plan(op, args, context, *, scene=None):
    """Derive a validated exclusive WritePlan with the real object/mesh write set."""
    if op not in SCULPT_ACTIONS:
        raise resources.ModelingError("invalid_params", "write plan requires a sculpt action", {"op": op})
    trusted = _require_trusted(context)
    params = validate_sculpt_args(op, args, allow_direction=True)
    return _plan_from_params(op, params, trusted, resources._scene(scene))


def _plan_from_params(op, params, trusted, scene_obj):
    resolved = resources.resolve(params["target"], scene=scene_obj, check_revision=True)
    _precheck_target(op, resolved.block)
    mesh_ref = resources.current_ref(resolved.block.data, "mesh", scene=scene_obj)
    vector = dict(dependencies.dependency_vector(resolved.ref, scene=scene_obj))
    if resolved.ref["id"] not in vector:
        vector[resolved.ref["id"]] = _live_entry(resolved.ref)
    if mesh_ref["id"] not in vector:
        vector[mesh_ref["id"]] = _live_entry(mesh_ref)
    intent = _intent_from_params(op, params)
    writes = [resolved.ref["id"]] if op == SCULPT_MULTIRES else [resolved.ref["id"], mesh_ref["id"]]
    plan = {
        "version": writesets.PLAN_VERSION, "validated": True, "verb": op,
        "reads": sorted(set([resolved.ref["id"], mesh_ref["id"]] + list(vector))),
        "writes": list(writes), "consumes": [], "deletes": [], "affected": list(writes),
        "scope": {"kind": "exclusive"}, "exclusive_scope": True, "global_reads": [], "global_writes": [],
        "dependencies": vector, "reasons": ["sculpt_" + op.rsplit("_", 1)[-1] + "_write"], "unbounded": False,
        "intent": intent, "requires_checkpoint": True, "creates_modifier": op == SCULPT_MULTIRES,
    }
    validated = writesets.validate_write_plan(plan)
    decision = coordination.scope_decision(trusted["scope"], validated)
    if not isinstance(decision, dict) or decision.get("ok") is not True:
        code = decision.get("code") if isinstance(decision, dict) else None
        raise resources.ModelingError(
            code if isinstance(code, str) and code.strip() else "scope_forbidden",
            "write scope does not cover the derived sculpt plan",
        )
    return validated


def _capture_prestate(resolved, params, *, scene=None):
    scene = resources._scene(scene)
    obj = resolved.block
    mesh = getattr(obj, "data", None)
    mesh_ref = resources.current_ref(mesh, "mesh", scene=scene)
    try:
        digest = checkpoint.resource_digest(mesh_ref, scene=scene)
    except Exception:
        digest = None
    modifiers = [
        {"name": getattr(modifier, "name", ""), "type": getattr(modifier, "type", "")}
        for modifier in list(getattr(obj, "modifiers", []) or [])
    ]
    return {
        "object_ref": dict(resolved.ref), "mesh_ref": dict(mesh_ref), "base": _base_stats(mesh),
        "mesh_digest": digest, "modifiers": modifiers,
    }


def _context_snapshot():
    import bpy
    view_layer = getattr(bpy.context, "view_layer", None)
    active = getattr(getattr(view_layer, "objects", None), "active", None)
    selected = list(getattr(bpy.context, "selected_objects", []) or [])
    return {"active": active, "selected": selected, "mode": getattr(active, "mode", None)}


def _context_activate(ob):
    import bpy
    if getattr(ob, "mode", "OBJECT") != "OBJECT":
        try:
            bpy.ops.object.mode_set(mode="OBJECT")
        except Exception:
            pass
    for other in list(getattr(bpy.context, "selected_objects", []) or []):
        try:
            other.select_set(False)
        except Exception:
            pass
    try:
        ob.select_set(True)
    except Exception:
        pass
    bpy.context.view_layer.objects.active = ob


def _context_restore(snapshot):
    import bpy
    if not isinstance(snapshot, dict):
        return
    try:
        for other in list(getattr(bpy.context, "selected_objects", []) or []):
            other.select_set(False)
        for other in snapshot.get("selected") or []:
            try:
                other.select_set(True)
            except Exception:
                pass
        active = snapshot.get("active")
        bpy.context.view_layer.objects.active = active
        mode = snapshot.get("mode")
        if active is not None and mode and getattr(active, "mode", None) != mode:
            bpy.ops.object.mode_set(mode=mode)
    except Exception:
        pass


def _algorithm_ready(algorithm):
    return algorithm is not None and all(callable(getattr(algorithm, name, None)) for name in _ALGORITHM_METHOD_NAMES)


def _algorithm_kwargs(op, params, block):
    kwargs = {"object": getattr(block, "name", "")}
    if op == SCULPT_REMESH:
        kwargs["mode"] = str(params.get("mode", "voxel")).upper()
        if params.get("mode") == "voxel":
            kwargs["voxel_size"] = params.get("voxel_size", "auto")
            if params.get("max_cells") is not None:
                kwargs["max_cells"] = params["max_cells"]
        elif params.get("octree_depth") is not None:
            kwargs["octree_depth"] = params["octree_depth"]
    elif op == SCULPT_MULTIRES:
        kwargs["mode"] = "MULTIRES"
        kwargs["levels"] = params["levels"]
    else:
        kwargs["strokes"] = params["strokes"]
        kwargs["use_mask"] = params.get("use_mask", True)
    return kwargs


def _parse_algorithm_result(raw):
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError) as error:
            raise resources.ModelingError("unsupported", "sculpt algorithm returned invalid JSON") from error
    elif isinstance(raw, dict):
        parsed = raw
    else:
        raise resources.ModelingError("unsupported", "sculpt algorithm returned no result")
    if not isinstance(parsed, dict) or parsed.get("ok") is not True:
        detail = parsed.get("error") if isinstance(parsed, dict) else None
        raise resources.ModelingError("unsupported", str(detail or "sculpt algorithm failed")[:300])
    return parsed


def _call_algorithm(algorithm, op, params, block):
    method_name = _ALGORITHM_METHODS.get(op)
    method = getattr(algorithm, method_name, None) if method_name else None
    if not callable(method):
        raise resources.ModelingError("unsupported", "trusted sculpt algorithm is missing " + str(method_name))
    kwargs = _algorithm_kwargs(op, params, block)
    snapshot = _context_snapshot()
    try:
        _context_activate(block)
        try:
            raw = method(**kwargs)
        except resources.ModelingError:
            raise
        except (ValueError, TypeError) as error:
            raise resources.ModelingError("invalid_params", str(error)[:300]) from error
    finally:
        _context_restore(snapshot)
    return _parse_algorithm_result(raw)


def _first_result(raw, key, label):
    values = raw.get(key)
    if not isinstance(values, list) or not values or not isinstance(values[0], dict):
        raise resources.ModelingError("unsupported", "sculpt " + label + " returned no results")
    return values[0]


def _apply_remesh(params, algorithm, scene, prestate, resolved):
    obj = resolved.block
    raw = _call_algorithm(algorithm, SCULPT_REMESH, params, obj)
    entry = _first_result(raw, "objects", "remesh")
    before = dict(prestate["base"])
    after = _base_stats(obj.data)
    if after == before:
        raise RuntimeError("remesh did not change base topology")
    mesh_ref = resources.current_ref(obj.data, "mesh", scene=scene)
    mesh_new = revisions.commit_change(mesh_ref, ["vertices"], scene=scene)["target"]
    obj_new = revisions.commit_change(resolved.ref, ["data"], scene=scene)["target"]
    info = {
        "operation": "remesh", "mode": params["mode"], "topology_replaced": True, "topology_preserved": False,
        "before": before, "after": after, "object_ref": obj_new, "mesh_ref": mesh_new,
        "created_refs": [], "primary": [resolved.ref["id"], mesh_ref["id"]],
    }
    for key in ("voxel_size", "auto", "op"):
        if key in entry:
            info[key] = entry[key]
    return info


def _locate_multires(obj, entry):
    name = entry.get("modifier") if isinstance(entry, dict) else None
    modifiers = [
        modifier for modifier in list(getattr(obj, "modifiers", []) or [])
        if getattr(modifier, "type", None) == "MULTIRES"
    ]
    if isinstance(name, str) and name:
        for modifier in modifiers:
            if getattr(modifier, "name", None) == name:
                return modifier
    return modifiers[0] if modifiers else None


def _apply_multires(params, algorithm, scene, prestate, resolved):
    obj = resolved.block
    before = dict(prestate["base"])
    raw = _call_algorithm(algorithm, SCULPT_MULTIRES, params, obj)
    entry = _first_result(raw, "objects", "multires")
    modifier = _locate_multires(obj, entry)
    if modifier is None:
        raise RuntimeError("multires modifier was not created")
    modifier_ref = resources.adopt_modifier(obj, modifier, scene=scene)
    obj_new = revisions.commit_change(resolved.ref, ["modifiers"], scene=scene)["target"]
    return {
        "operation": "multires", "levels": params["levels"], "topology_replaced": False,
        "topology_preserved": False, "live_modifier": True, "before": before,
        "after": _base_stats(obj.data), "object_ref": obj_new, "mesh_ref": dict(prestate["mesh_ref"]),
        "created_refs": [modifier_ref], "primary": [resolved.ref["id"]],
    }


def _displace_stats(raw):
    result = _first_result(raw, "results", "apply")
    strokes = result.get("strokes")
    if not isinstance(strokes, list):
        raise resources.ModelingError("unsupported", "sculpt apply returned no strokes")
    changed, max_delta = 0, 0.0
    for stroke in strokes:
        if not isinstance(stroke, dict):
            continue
        affected = stroke.get("affected_verts")
        if isinstance(affected, int) and not isinstance(affected, bool):
            changed += affected
        delta = stroke.get("max_delta")
        if _is_number(delta):
            max_delta = max(max_delta, float(delta))
    return changed, max_delta


def _apply_displace(params, algorithm, scene, prestate, resolved):
    obj = resolved.block
    before = dict(prestate["base"])
    raw = _call_algorithm(algorithm, SCULPT_DISPLACE, params, obj)
    changed, max_delta = _displace_stats(raw)
    if changed <= 0 or max_delta <= 0.0:
        raise resources.ModelingError("invalid_params", "stroke affected no vertices")
    after = _base_stats(obj.data)
    if after != before:
        raise RuntimeError("displace changed topology")
    mesh_ref = resources.current_ref(obj.data, "mesh", scene=scene)
    mesh_new = revisions.commit_change(mesh_ref, ["vertices"], scene=scene)["target"]
    obj_new = revisions.commit_change(resolved.ref, ["data"], scene=scene)["target"]
    return {
        "operation": "displace", "topology_replaced": False, "topology_preserved": True,
        "max_delta": max_delta, "changed_vertices": changed, "before": before, "after": after,
        "object_ref": obj_new, "mesh_ref": mesh_new, "created_refs": [],
        "primary": [resolved.ref["id"], mesh_ref["id"]],
    }


def _apply_sculpt(op, params, algorithm, scene, prestate, resolved):
    if op == SCULPT_REMESH:
        return _apply_remesh(params, algorithm, scene, prestate, resolved)
    if op == SCULPT_MULTIRES:
        return _apply_multires(params, algorithm, scene, prestate, resolved)
    return _apply_displace(params, algorithm, scene, prestate, resolved)


def _rejected(code, detail=None, *, targets=None):
    result = {
        "ok": False, "committed": False, "complete": False,
        "targets": [dict(item) for item in (targets or [])], "affected": [], "persistence": None,
        "observations": [], "artifacts": [],
        "failure": {"code": code, "scene_changed": False, "recovery": "rejected_before_write"},
    }
    if detail:
        result["detail"] = str(detail)[:300]
    return result


def _failure_payload(outcome, *, targets, persistence=None, fallback_recovery="needs_recovery", fallback_scene_changed=True):
    source = dict(outcome) if isinstance(outcome, dict) else {}
    failure = source.get("failure") if isinstance(source.get("failure"), dict) else {}
    code = failure.get("code")
    if not isinstance(code, str) or not code.strip():
        code = "modeling_recovery_required"
    scene_changed = failure.get("scene_changed")
    if scene_changed not in (True, False, "unknown"):
        scene_changed = fallback_scene_changed
    recovery_state = failure.get("recovery")
    if recovery_state not in _RECOVERY_STATES:
        recovery_state = fallback_recovery
    return {
        "ok": False, "committed": False, "complete": False,
        "targets": [dict(item) for item in (targets or [])], "affected": [], "persistence": persistence,
        "observations": [], "artifacts": [],
        "failure": {"code": code, "scene_changed": scene_changed, "recovery": recovery_state},
    }


def _compensate(tx, *, targets, persistence=None):
    try:
        tx.record_post_write()
    except Exception:
        pass
    try:
        outcome = tx.compensate(failure_code="modeling_recovery_required")
    except Exception:
        outcome = None
    return _failure_payload(outcome, targets=targets, persistence=persistence)


def _progress_conflict(plan, entries):
    by_id = {}
    for entry in entries:
        if isinstance(entry, dict) and isinstance(entry.get("ref"), dict):
            by_id[entry["ref"].get("id")] = entry
    for resource_id in plan.get("writes") or []:
        entry = by_id.get(resource_id)
        if entry is None:
            return {"reason": "checkpoint_missing", "resource_id": resource_id}
        if entry.get("post_status", "live") != "live":
            return {"reason": "resource_missing", "resource_id": resource_id}
        pre_ref = entry.get("ref") if isinstance(entry.get("ref"), dict) else {}
        post_ref = entry.get("post_ref") if isinstance(entry.get("post_ref"), dict) else {}
        pre_revision, post_revision = pre_ref.get("revision"), post_ref.get("revision")
        if (not _is_int(pre_revision, 1, 2**63) or not _is_int(post_revision, 1, 2**63)
                or post_revision <= pre_revision or post_ref.get("id") != resource_id
                or post_ref.get("kind") != pre_ref.get("kind")
                or post_ref.get("generation") != pre_ref.get("generation")):
            return {"reason": "revision_not_advanced", "resource_id": resource_id}
    return None


def _post_commits(post, plan):
    entries = post.get("resources") if isinstance(post, dict) else None
    if not isinstance(entries, list) or not entries:
        return None, None, {"reason": "checkpoint_missing"}
    committed, expected = {}, {}
    for entry in entries:
        if not isinstance(entry, dict):
            return None, None, {"reason": "invalid_entry"}
        ref = entry.get("ref")
        if not isinstance(ref, dict) or not isinstance(ref.get("id"), str):
            return None, None, {"reason": "invalid_ref"}
        resource_id = ref["id"]
        if entry.get("post_status", "live") != "live":
            return None, None, {"reason": "resource_missing", "resource_id": resource_id}
        post_ref = entry.get("post_ref")
        if not isinstance(post_ref, dict) or post_ref.get("id") != resource_id:
            return None, None, {"reason": "invalid_post_ref", "resource_id": resource_id}
        try:
            committed[resource_id] = resources.validate_ref(post_ref)
        except resources.ModelingError:
            return None, None, {"reason": "invalid_post_ref", "resource_id": resource_id}
        digest = entry.get("post_digest")
        if isinstance(digest, str):
            expected[resource_id] = digest
    conflict = _progress_conflict(plan, entries)
    if conflict is not None:
        return None, None, conflict
    return committed, expected, None


def _compact_revisions(raw, target):
    out = {}
    if isinstance(raw, dict):
        for resource_id, entry in raw.items():
            if not isinstance(resource_id, str) or not resources.is_uuid4_lowercase(resource_id):
                continue
            if not isinstance(entry, dict) or entry.get("status", "live") != "live":
                continue
            kind, generation, revision = entry.get("kind"), entry.get("generation"), entry.get("revision")
            if kind not in resources.KINDS:
                continue
            if not _is_int(generation, 0, 2**63) or not _is_int(revision, 1, 2**63):
                continue
            out[resource_id] = {"kind": kind, "generation": generation, "revision": revision, "status": "live"}
    out[target["id"]] = {
        "kind": target["kind"], "generation": target["generation"],
        "revision": target["revision"], "status": "live",
    }
    return out


def _compact_bounds(raw):
    if not isinstance(raw, dict):
        return None
    out = {}
    for key in ("min", "max", "size"):
        values = raw.get(key)
        if not isinstance(values, (list, tuple)) or len(values) != 3:
            return None
        if not all(_is_number(item) for item in values):
            return None
        out[key] = [float(item) for item in values]
    return out


def _compact_counts(raw):
    out = {}
    if isinstance(raw, dict):
        for key in _COUNT_KEYS:
            value = raw.get(key)
            if _is_int(value, 0, 2**63):
                out[key] = value
    return out


def _compact_observation(raw, expected_target):
    if not isinstance(raw, dict):
        raise resources.ModelingError("unsupported", "sculpt observation shape is invalid")
    target = resources.validate_ref(raw.get("target"))
    if target != expected_target:
        raise resources.ModelingError("invalid_params", "observation target does not match committed object")
    if raw.get("view") not in observe.VIEWS:
        raise resources.ModelingError("invalid_params", "observation view is invalid")
    digest = raw.get("digest")
    if not isinstance(digest, str) or not _HEX_DIGEST.match(digest):
        raise resources.ModelingError("unsupported", "observation digest is invalid")
    coverage = raw.get("coverage")
    if isinstance(coverage, dict):
        coverage = "complete" if coverage.get("complete") is True else ("partial" if coverage.get("unknown") else "unavailable")
    elif coverage not in ("complete", "partial", "unavailable"):
        coverage = "unavailable"
    data = raw.get("data") if isinstance(raw.get("data"), dict) else {}
    return {
        "target": target, "view": raw["view"], "revisions": _compact_revisions(raw.get("revisions"), target),
        "digest": digest, "coverage": coverage,
        "data": {
            "space": data.get("space") if isinstance(data.get("space"), str) else None,
            "counts": _compact_counts(data.get("counts")), "bounds": _compact_bounds(data.get("bounds")),
            "empty": data.get("empty") is True,
        },
    }


def _affected_refs(info):
    by_id = {}
    for key in ("object_ref", "mesh_ref"):
        value = info.get(key)
        if isinstance(value, dict):
            try:
                ref = resources.validate_ref(value)
            except resources.ModelingError:
                continue
            by_id[ref["id"]] = ref
    result = []
    primary = info.get("primary")
    if isinstance(primary, list):
        for resource_id in primary:
            ref = by_id.get(resource_id)
            if ref is not None and ref not in result:
                result.append(ref)
    for value in info.get("created_refs") or []:
        if not isinstance(value, dict):
            continue
        try:
            ref = resources.validate_ref(value)
        except resources.ModelingError:
            continue
        if ref not in result:
            result.append(ref)
    return result


def _json_safe(value, depth=0):
    if depth > 12:
        return None
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str):
        return value[:512]
    if isinstance(value, dict):
        return {str(key): _json_safe(item, depth + 1) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item, depth + 1) for item in value]
    return str(value)[:512]


def _verification_receipt(verified):
    if not isinstance(verified, dict):
        return {"ok": False, "verified": False, "committed": False, "recovery": None,
                "conflicts": [], "released": False, "checkpoint_removed": False}
    recovery_state = verified.get("recovery")
    return {
        "ok": verified.get("ok") is True, "verified": verified.get("verified") is True,
        "committed": verified.get("committed") is True,
        "recovery": recovery_state if recovery_state in _RECOVERY_STATES else None,
        "conflicts": _json_safe(verified.get("conflicts") if isinstance(verified.get("conflicts"), list) else []),
        "released": verified.get("released") is True,
        "checkpoint_removed": verified.get("checkpoint_removed") is True,
    }


def _success_result(plan, info, observation, verified, targets):
    target = observation["target"]
    return {
        "ok": True, "committed": True, "complete": True,
        "targets": [dict(item) for item in targets], "affected": _affected_refs(info),
        "persistence": plan["intent"].get("persistence"), "observations": [observation],
        "artifacts": [{"id": "obs-" + target["id"], "kind": "observation", "reference": observation["digest"]}],
        "failure": None, "intent": _json_safe(plan["intent"]), "plan": plan,
        "sculpt": _json_safe(info), "verification": _verification_receipt(verified),
    }


def _finish_write(tx, plan, info, scene, targets):
    persistence = plan["intent"].get("persistence")
    try:
        post = tx.record_post_write()
    except Exception:
        return _compensate(tx, targets=targets, persistence=persistence)
    committed, expected, conflict = _post_commits(post, plan)
    if conflict is not None or committed is None:
        return _compensate(tx, targets=targets, persistence=persistence)
    try:
        target = resources.validate_ref(info.get("object_ref"))
        observation = _compact_observation(observe.observe(target, "evaluated", scene=scene), target)
    except Exception:
        return _compensate(tx, targets=targets, persistence=persistence)
    try:
        verified = tx.verify_commit(committed, expected_digests=expected)
    except Exception:
        verified = None
    if isinstance(verified, dict) and verified.get("ok") is True:
        return _success_result(plan, info, observation, verified, targets)
    return _failure_payload(verified, targets=targets, persistence=persistence)


def _scope_and_refs(params, trusted, scene):
    resolved = resources.resolve(params["target"], scene=scene, check_revision=True)
    mesh_ref = resources.current_ref(resolved.block.data, "mesh", scene=scene)
    refs = [resolved.ref]
    if mesh_ref["id"] != resolved.ref["id"]:
        refs.append(mesh_ref)
    tx_id = resources.new_resource_id()
    scope = {"actor_id": trusted["caller"]["id"], "task_id": tx_id, "resources": [ref["id"] for ref in refs]}
    return resolved, refs, scope, tx_id


def _run_sculpt_write(op, params, algorithm, trusted, plan, scene):
    targets = [dict(item) for item in plan["intent"]["targets"]]
    persistence = plan["intent"].get("persistence")
    try:
        resolved, refs, scope, tx_id = _scope_and_refs(params, trusted, scene)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message, targets=targets)
    except Exception as failure:
        return _rejected("unsupported", str(failure), targets=targets)
    try:
        for ref in refs:
            recovery.assert_resource_writable(ref, scene=scene)
        prestate = _capture_prestate(resolved, params, scene=scene)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message, targets=targets)
    except Exception as failure:
        return _rejected("unsupported", str(failure), targets=targets)
    try:
        tx = recovery.begin_scoped_transaction(scope, refs, scene=scene, transaction_id=tx_id)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message, targets=targets)
    except Exception as failure:
        return _rejected("unsupported", str(failure), targets=targets)
    try:
        info = _apply_sculpt(op, params, algorithm, scene, prestate, resolved)
    except resources.ModelingError as failure:
        try:
            tx.release()
        except Exception:
            pass
        return _rejected(failure.code, failure.message, targets=targets)
    except Exception:
        return _compensate(tx, targets=targets, persistence=persistence)
    if not isinstance(info, dict):
        return _compensate(tx, targets=targets, persistence=persistence)
    return _finish_write(tx, plan, info, scene, targets)


def _targets_hint(params):
    if isinstance(params, dict) and isinstance(params.get("target"), dict):
        return [params["target"]]
    return []


def _normalize_outcome(outcome, targets):
    if not isinstance(outcome, dict):
        return _failure_payload(None, targets=targets)
    if outcome.get("ok") is True:
        return outcome
    if not isinstance(outcome.get("failure"), dict):
        return _failure_payload(outcome, targets=targets)
    out = dict(outcome)
    out["ok"] = False
    out.setdefault("committed", False)
    out.setdefault("complete", False)
    if not out.get("targets"):
        out["targets"] = [dict(item) for item in targets]
    for key in ("affected", "observations", "artifacts"):
        if not isinstance(out.get(key), list):
            out[key] = []
    out.setdefault("persistence", None)
    return out


def execute_write(op, value, trusted, *, scene=None, algorithm=None):
    """Execute one sculpt write under trusted scope, plan, checkpoint and recovery."""
    if not isinstance(op, str) or op not in SCULPT_ACTIONS:
        return _rejected("invalid_params", "unsupported sculpt action")
    normalized, error = _trusted_facts(trusted)
    if error is not None:
        return _rejected(error[0], error[1])
    try:
        params = validate_sculpt_args(op, value, allow_direction=True)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message)
    if not _algorithm_ready(algorithm):
        return _rejected("unsupported", "trusted sculpt algorithm callback is required")
    try:
        scene_obj = resources._scene(scene)
    except Exception:
        return _rejected("unsupported", "Blender scene is unavailable")
    try:
        plan = _plan_from_params(op, params, normalized, scene_obj)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message, targets=_targets_hint(params))
    except Exception as failure:
        return _rejected("unsupported", str(failure), targets=_targets_hint(params))
    targets = [dict(item) for item in plan["intent"]["targets"]]
    actor = {"id": normalized["caller"]["id"], "role": normalized["caller"]["role"]}
    try:
        outcome = guarded_write.submit_coordinated(
            actor, plan, normalized,
            lambda: _run_sculpt_write(op, params, algorithm, normalized, plan, scene_obj),
        )
    except Exception:
        return _failure_payload(None, targets=targets, persistence=plan["intent"].get("persistence"))
    return _normalize_outcome(outcome, targets)


def dispatch(op, value, trusted, *, scene=None, algorithm=None):
    """Dispatch one sculpt action; unknown actions fail closed as unsupported."""
    if not isinstance(op, str) or op not in SCULPT_ACTIONS:
        return _rejected("unsupported", "unsupported sculpt action")
    return execute_write(op, value, trusted, scene=scene, algorithm=algorithm)
