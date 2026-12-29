# -*- coding: utf-8 -*-
"""Immediate boolean, hole and slot cutting actions for the 8.3 kernel.

Every cut evaluates the boolean on temporary blocks, verifies the reliable
bounds guard, then commits one new mesh through the shared identity, revision,
observation and rollback helpers. Importing this module does not import bpy.
"""

from .. import resources
from . import common, mesh_ops

BOOLEAN_CUT = "modeling_boolean_cut"
HOLE_CUT = "modeling_hole_cut"
SLOTS_CUT = "modeling_slots_cut"
ACTION_NAMES = (BOOLEAN_CUT, HOLE_CUT, SLOTS_CUT)
_OPERATIONS = ("difference", "union", "intersect")
_SOLVERS = ("exact", "fast")


def _object_ref(value, label):
    ref = resources.validate_ref(value)
    if ref["kind"] != "object":
        raise resources.ModelingError(
            "invalid_params", label + " must be an object resource", {"kind": ref["kind"]}
        )
    return ref


def _axis_name(value, label):
    if not isinstance(value, str) or value.upper() not in ("X", "Y", "Z"):
        raise resources.ModelingError("invalid_params", label + " must be X, Y or Z", {label: value})
    return value.upper()


def _validate_boolean(args):
    common.check_keys(args, ("target", "cutter"), ("operation", "solver", "consume_cutter"))
    target = _object_ref(args["target"], "target")
    cutter = _object_ref(args["cutter"], "cutter")
    if target["id"] == cutter["id"]:
        raise resources.ModelingError("invalid_params", "target and cutter must be distinct objects")
    operation = args.get("operation", "difference")
    if not isinstance(operation, str) or operation.lower() not in _OPERATIONS:
        raise resources.ModelingError("invalid_params", "operation must be difference, union or intersect")
    solver = args.get("solver", "exact")
    if not isinstance(solver, str) or solver.lower() not in _SOLVERS:
        raise resources.ModelingError("invalid_params", "solver must be exact or fast")
    consume = args.get("consume_cutter", False)
    if not isinstance(consume, bool):
        raise resources.ModelingError("invalid_params", "consume_cutter must be a boolean")
    return {
        "target": target,
        "cutter": cutter,
        "operation": operation.lower(),
        "solver": solver.lower(),
        "consume_cutter": consume,
    }


def _validate_hole_item(item, index):
    if isinstance(item, dict):
        label = "holes[%d]" % index
        common.check_keys(item, ("center", "axis", "r", "length"))
        center = common.vec3(item["center"], label + ".center")
        axis = _axis_name(item["axis"], label + ".axis")
        radius = common.positive_number(item["r"], label + ".r")
        length = common.positive_number(item["length"], label + ".length")
        half = length * 0.5
        delta = [half if axis == "X" else 0.0, half if axis == "Y" else 0.0, half if axis == "Z" else 0.0]
        p0 = [center[i] - delta[i] for i in range(3)]
        p1 = [center[i] + delta[i] for i in range(3)]
    else:
        if not isinstance(item, (list, tuple)) or len(item) != 3:
            raise resources.ModelingError(
                "invalid_params", "hole entries must be a spec object or (p0, p1, r)", {"index": index}
            )
        p0 = common.vec3(item[0], "holes[%d][0]" % index)
        p1 = common.vec3(item[1], "holes[%d][1]" % index)
        radius = common.positive_number(item[2], "holes[%d][2]" % index)
        if p0 == p1:
            raise resources.ModelingError("invalid_params", "hole endpoints must differ", {"index": index})
    return {"p0": p0, "p1": p1, "r": radius, "segments": 24}


def _validate_holes(args):
    common.check_keys(args, ("target", "holes"))
    target = _object_ref(args["target"], "target")
    raw = args["holes"]
    if not isinstance(raw, (list, tuple)) or not raw:
        raise resources.ModelingError("invalid_params", "holes must be a non-empty list")
    return {"target": target, "holes": [_validate_hole_item(item, i) for i, item in enumerate(raw)]}


def _validate_slot(item, index):
    label = "slots[%d]" % index
    if not isinstance(item, (list, tuple)) or len(item) != 3:
        raise resources.ModelingError("invalid_params", label + " must contain three ranges")
    ranges = []
    for axis_index, pair in enumerate(item):
        if not isinstance(pair, (list, tuple)) or len(pair) != 2:
            raise resources.ModelingError("invalid_params", label + " ranges must be pairs")
        low = common.finite_number(pair[0], "%s[%d][0]" % (label, axis_index))
        high = common.finite_number(pair[1], "%s[%d][1]" % (label, axis_index))
        if low == high:
            raise resources.ModelingError("invalid_params", label + " range must be non-zero", {"axis": axis_index})
        ranges.append([low, high])
    return ranges


def _validate_slots(args):
    common.check_keys(args, ("target", "slots"))
    target = _object_ref(args["target"], "target")
    raw = args["slots"]
    if not isinstance(raw, (list, tuple)) or not raw:
        raise resources.ModelingError("invalid_params", "slots must be a non-empty list")
    return {"target": target, "slots": [_validate_slot(item, i) for i, item in enumerate(raw)]}


_VALIDATORS = {
    BOOLEAN_CUT: _validate_boolean,
    HOLE_CUT: _validate_holes,
    SLOTS_CUT: _validate_slots,
}


def validate_args(op, args):
    validator = _VALIDATORS.get(op)
    if validator is None:
        raise resources.ModelingError("unsupported", "unsupported immediate cut action", {"op": op})
    if not isinstance(args, dict):
        raise resources.ModelingError("invalid_params", "arguments must be an object")
    return validator(args)


def _parameters(op, params):
    if op == BOOLEAN_CUT:
        return {
            "operation": params["operation"],
            "solver": params["solver"],
            "consume_cutter": params["consume_cutter"],
        }
    if op == HOLE_CUT:
        return {"holes": params["holes"]}
    return {"slots": params["slots"]}


def _effects(op, params):
    if op == BOOLEAN_CUT:
        effects = ["boolean_cut", "bake_mesh", "replace_mesh_data", "delete_previous_mesh"]
        if params["consume_cutter"]:
            effects.append("consume_cutter")
        return effects
    if op == HOLE_CUT:
        return ["hole_cut", "bake_mesh", "replace_mesh_data", "delete_previous_mesh"]
    return ["slots_cut", "bake_mesh", "replace_mesh_data", "delete_previous_mesh"]


def build_edit_intent(op, args):
    params = validate_args(op, args)
    targets = [params["target"]]
    if op == BOOLEAN_CUT:
        targets.append(params["cutter"])
    return common.build_intent(
        op,
        targets=targets,
        parameters=_parameters(op, params),
        effects=_effects(op, params),
    )


def _mesh_ref_id(ref, scene):
    if scene is None:
        return None
    try:
        resolved = resources.resolve(ref, scene=scene, check_revision=False)
    except resources.ModelingError:
        return None
    return common.managed_mesh_ref(getattr(resolved.block, "data", None), scene)


def _boolean_plan(op, params, intent, scene):
    target = params["target"]
    cutter = params["cutter"]
    target_mesh = _mesh_ref_id(target, scene)
    cutter_mesh = _mesh_ref_id(cutter, scene)
    reads = [target["id"]]
    if target_mesh is not None:
        reads.append(target_mesh["id"])
    reads.append(cutter["id"])
    if cutter_mesh is not None:
        reads.append(cutter_mesh["id"])
    writes = [target["id"]]
    consumes = []
    deletes = []
    affected = [target["id"]]
    if target_mesh is not None:
        deletes.append(target_mesh["id"])
    if params["consume_cutter"]:
        consumes.append(cutter["id"])
        if cutter_mesh is not None:
            consumes.append(cutter_mesh["id"])
        deletes.extend(consumes)
        affected.append(cutter["id"])
    reasons = ["boolean_into_target_mesh", "replace_previous_mesh"]
    if params["consume_cutter"]:
        reasons.append("consume_cutter")
    return common.build_plan(
        op,
        intent,
        reads=reads,
        writes=writes,
        consumes=consumes,
        deletes=deletes,
        affected=affected,
        reasons=reasons,
    )


def _simple_plan(op, params, intent, scene):
    target = params["target"]
    mesh_ref = _mesh_ref_id(target, scene)
    reads = [target["id"]]
    deletes = []
    if mesh_ref is not None:
        reads.append(mesh_ref["id"])
        deletes.append(mesh_ref["id"])
    return common.build_plan(
        op,
        intent,
        reads=reads,
        writes=[target["id"]],
        deletes=deletes,
        affected=[target["id"]],
        reasons=["cut_into_target_mesh", "replace_previous_mesh"],
    )


def build_write_plan(op, args, context=None, *, scene=None):
    params = validate_args(op, args)
    common.validate_trusted_context(context)
    intent = build_edit_intent(op, args)
    if op == BOOLEAN_CUT:
        return _boolean_plan(op, params, intent, scene)
    return _simple_plan(op, params, intent, scene)


def _remove_raw_mesh(mesh):
    if mesh is None:
        return
    common.remove_raw_meshes([mesh.name])


def _prepare_cut(op, args, context, scene):
    params = validate_args(op, args)
    common.validate_trusted_context(context)
    scene_obj = common.require_scene(scene)
    resolved_target = common.resolve_object(params["target"], scene_obj, role="target", mutable=True)
    resolved_cutter = None
    if op == BOOLEAN_CUT:
        resolved_cutter = common.resolve_object(params["cutter"], scene_obj, role="cutter", mutable=True)
    plan = build_write_plan(op, args, context, scene=scene_obj)
    return params, scene_obj, resolved_target, resolved_cutter, plan


def handle_boolean_cut(args, context=None, *, scene=None):
    op = BOOLEAN_CUT
    try:
        params = validate_args(op, args)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    requested = [dict(params["target"]), dict(params["cutter"])]
    try:
        params, scene_obj, resolved_target, resolved_cutter, plan = _prepare_cut(op, args, context, scene)
    except resources.ModelingError as error:
        return common.failure(op, error.code, targets=requested, detail=error.message)
    except Exception as error:
        return common.failure(op, "unsupported", targets=requested, detail=str(error))
    target_ob = resolved_target.block
    cutter_ob = resolved_cutter.block
    target_mesh = target_ob.data
    cutter_mesh = cutter_ob.data
    new_mesh = None
    try:
        new_mesh = mesh_ops.boolean_result(
            target_mesh,
            target_ob.matrix_world.copy(),
            cutter_mesh,
            cutter_ob.matrix_world.copy(),
            params["operation"],
            params["solver"],
        )
        guard = mesh_ops.boolean_guard(
            target_mesh,
            target_ob.matrix_world.copy(),
            cutter_mesh,
            cutter_ob.matrix_world.copy(),
            new_mesh,
            params["operation"],
        )
    except resources.ModelingError as error:
        _remove_raw_mesh(new_mesh)
        return common.failure(op, error.code, targets=requested, detail=error.message)
    except Exception as error:
        _remove_raw_mesh(new_mesh)
        return common.failure(op, "unsupported", targets=requested, detail=str(error))
    cutter_mesh_ref = common.managed_mesh_ref(cutter_mesh, scene_obj)
    outcome = common.commit_new_mesh(
        scene_obj, resolved_target, new_mesh, guard_info=guard, changed_fields=("data",)
    )
    if not outcome["ok"]:
        return common.replacement_failure(op, outcome["error"], outcome["restored"], targets=requested)
    consumed = []
    if params["consume_cutter"]:
        consumed.append(
            {
                "ref": dict(resolved_cutter.ref),
                "mesh_ref": dict(cutter_mesh_ref) if cutter_mesh_ref is not None else None,
                "mesh": cutter_mesh,
            }
        )
    domain = {
        "operation": params["operation"],
        "solver": params["solver"],
        "cutter_consumed": params["consume_cutter"],
        "consumed_cutter": dict(resolved_cutter.ref) if params["consume_cutter"] else None,
        "cutter": dict(resolved_cutter.ref),
        "guard": guard,
        "mesh": dict(outcome["new_mesh_ref"]),
    }
    return common.complete_replacement(
        op,
        outcome,
        plan=plan,
        targets=requested,
        domain_key="boolean",
        domain=domain,
        consumed=consumed,
    )


def _run_generated_cut(op, args, context, scene, build_cutter):
    try:
        params = validate_args(op, args)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    requested = [dict(params["target"])]
    try:
        params, scene_obj, resolved_target, _cutter, plan = _prepare_cut(op, args, context, scene)
    except resources.ModelingError as error:
        return common.failure(op, error.code, targets=requested, detail=error.message)
    except Exception as error:
        return common.failure(op, "unsupported", targets=requested, detail=str(error))
    target_ob = resolved_target.block
    cutter_mesh = None
    new_mesh = None
    try:
        from mathutils import Matrix

        cutter_mesh = build_cutter(params)
        identity = Matrix.Identity(4)
        new_mesh = mesh_ops.boolean_result(
            target_ob.data,
            target_ob.matrix_world.copy(),
            cutter_mesh,
            identity,
            "difference",
            "exact",
        )
        guard = mesh_ops.boolean_guard(
            target_ob.data,
            target_ob.matrix_world.copy(),
            cutter_mesh,
            identity,
            new_mesh,
            "difference",
        )
    except resources.ModelingError as error:
        _remove_raw_mesh(new_mesh)
        _remove_raw_mesh(cutter_mesh)
        return common.failure(op, error.code, targets=requested, detail=error.message)
    except Exception as error:
        _remove_raw_mesh(new_mesh)
        _remove_raw_mesh(cutter_mesh)
        return common.failure(op, "unsupported", targets=requested, detail=str(error))
    _remove_raw_mesh(cutter_mesh)
    outcome = common.commit_new_mesh(
        scene_obj, resolved_target, new_mesh, guard_info=guard, changed_fields=("data",)
    )
    if not outcome["ok"]:
        return common.replacement_failure(op, outcome["error"], outcome["restored"], targets=requested)
    domain = {
        ("holes" if op == HOLE_CUT else "slots"): len(params["holes"] if op == HOLE_CUT else params["slots"]),
        "operation": "difference",
        "cutter_consumed": True,
        "guard": guard,
        "mesh": dict(outcome["new_mesh_ref"]),
    }
    domain_key = "hole_cut" if op == HOLE_CUT else "slots_cut"
    return common.complete_replacement(
        op,
        outcome,
        plan=plan,
        targets=requested,
        domain_key=domain_key,
        domain=domain,
    )


def handle_hole_cut(args, context=None, *, scene=None):
    return _run_generated_cut(
        HOLE_CUT,
        args,
        context,
        scene,
        lambda params: mesh_ops.holes_cutter_mesh(params["holes"], "__dsh_imm_holes_cutter"),
    )


def handle_slots_cut(args, context=None, *, scene=None):
    return _run_generated_cut(
        SLOTS_CUT,
        args,
        context,
        scene,
        lambda params: mesh_ops.slots_cutter_mesh(params["slots"], "__dsh_imm_slots_cutter"),
    )


def boolean_cut(
    target,
    cutter,
    *,
    operation="difference",
    solver="exact",
    consume_cutter=False,
    context=None,
    scene=None,
):
    args = {
        "target": target,
        "cutter": cutter,
        "operation": operation,
        "solver": solver,
        "consume_cutter": consume_cutter,
    }
    return handle_boolean_cut(args, context, scene=scene)


def hole_cut(target, holes, *, context=None, scene=None):
    return handle_hole_cut({"target": target, "holes": holes}, context, scene=scene)


def slots_cut(target, slots, *, context=None, scene=None):
    return handle_slots_cut({"target": target, "slots": slots}, context, scene=scene)


_HANDLERS = {
    BOOLEAN_CUT: handle_boolean_cut,
    HOLE_CUT: handle_hole_cut,
    SLOTS_CUT: handle_slots_cut,
}


def dispatch(op, args, context=None, *, scene=None):
    handler = _HANDLERS.get(op)
    if handler is None:
        return common.failure(op if isinstance(op, str) else "", "unsupported", detail="unknown immediate cut action")
    return handler(args, context, scene=scene)
