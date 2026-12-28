# -*- coding: utf-8 -*-
"""Immediate bake finish actions for the 8.3 geometry family kernel.

Implements immediate bevel baking, shading, normals recalculation, mirror and
linear array creation. Every mutation replaces mesh data through the shared
resource/revision/observation helpers and keeps persistence as "bake" (never
live modifiers). Importing this module does not import bpy or bmesh.
"""

from .. import observe, resources
from . import common, mesh_ops

BEVEL_BAKE = "modeling_bevel_bake"
SHADE_AUTO = "modeling_shade_auto"
SHADE_FLAT = "modeling_shade_flat"
NORMALS_RECALC = "modeling_normals_recalc"
MIRROR_CREATE = "modeling_mirror_create"
ARRAY_CREATE = "modeling_array_create"
ACTION_NAMES = (BEVEL_BAKE, SHADE_AUTO, SHADE_FLAT, NORMALS_RECALC, MIRROR_CREATE, ARRAY_CREATE)


def _target_ref(args, key="target"):
    ref = resources.validate_ref(args[key])
    if ref["kind"] != "object":
        raise resources.ModelingError(
            "invalid_params", key + " must be an object resource", {"kind": ref["kind"]}
        )
    return ref


def _optional_text(args, key):
    if key not in args or args[key] is None:
        return None
    value = args[key]
    if not common.nonblank(value):
        raise resources.ModelingError("invalid_params", key + " must be a non-empty string", {key: value})
    return value


def _validate_bevel(args):
    common.check_keys(args, ("target", "width_mm"), ("segments", "angle_deg", "persistence"))
    target = _target_ref(args)
    width_mm = common.positive_number(args["width_mm"], "width_mm")
    segments = (
        common.integer_in_range(args["segments"], "segments", 1, 64) if "segments" in args else 2
    )
    angle = common.angle_deg(args["angle_deg"], "angle_deg", 180.0) if "angle_deg" in args else 40.0
    persistence = args.get("persistence", "bake")
    if persistence != "bake":
        raise resources.ModelingError("invalid_params", "immediate bevel persistence must be bake")
    return {
        "target": target,
        "width_mm": width_mm,
        "segments": segments,
        "angle_deg": angle,
        "persistence": "bake",
    }


def _validate_shade_auto(args):
    common.check_keys(args, ("target",), ("angle_deg",))
    angle = common.angle_deg(args["angle_deg"], "angle_deg", 180.0) if "angle_deg" in args else 35.0
    return {"target": _target_ref(args), "angle_deg": angle}


def _validate_shade_flat(args):
    common.check_keys(args, ("target",))
    return {"target": _target_ref(args)}


def _validate_recalc(args):
    common.check_keys(args, ("target",))
    return {"target": _target_ref(args)}


def _validate_mirror(args):
    common.check_keys(args, ("target",), ("axis", "name", "owner"))
    axis = args.get("axis", "X")
    if not isinstance(axis, str) or axis.upper() not in ("X", "Y", "Z"):
        raise resources.ModelingError("invalid_params", "axis must be X, Y or Z", {"axis": axis})
    return {
        "target": _target_ref(args),
        "axis": axis.upper(),
        "name": _optional_text(args, "name"),
        "owner": _optional_text(args, "owner"),
    }


def _validate_array(args):
    common.check_keys(args, ("target", "count", "offset"), ("name", "owner"))
    count = common.integer_in_range(args["count"], "count", 1, 256)
    return {
        "target": _target_ref(args),
        "count": count,
        "offset": common.vec3(args["offset"], "offset"),
        "name": _optional_text(args, "name"),
        "owner": _optional_text(args, "owner"),
    }


_VALIDATORS = {
    BEVEL_BAKE: _validate_bevel,
    SHADE_AUTO: _validate_shade_auto,
    SHADE_FLAT: _validate_shade_flat,
    NORMALS_RECALC: _validate_recalc,
    MIRROR_CREATE: _validate_mirror,
    ARRAY_CREATE: _validate_array,
}

def validate_args(op, args):
    validator = _VALIDATORS.get(op)
    if validator is None:
        raise resources.ModelingError("unsupported", "unsupported immediate finish action", {"op": op})
    if not isinstance(args, dict):
        raise resources.ModelingError("invalid_params", "arguments must be an object")
    return validator(args)


def _parameters(op, params):
    base = {}
    for key in ("name", "owner", "axis", "segments", "angle_deg", "width_mm", "count", "offset"):
        if key in params and params[key] is not None:
            base[key] = list(params[key]) if key == "offset" else params[key]
    if op == BEVEL_BAKE:
        base["persistence"] = "bake"
    return base


def _effects(op):
    if op == BEVEL_BAKE:
        return ["bake_bevel", "replace_mesh_data", "delete_previous_mesh"]
    if op in (SHADE_AUTO, SHADE_FLAT):
        return ["bake_shading", "replace_mesh_data", "delete_previous_mesh"]
    if op == NORMALS_RECALC:
        return ["bake_normals", "replace_mesh_data", "delete_previous_mesh"]
    if op == MIRROR_CREATE:
        return ["create_object", "create_mesh", "mirror_geometry", "register_resources"]
    return ["create_object", "create_mesh", "linear_array", "register_resources"]


def build_edit_intent(op, args):
    params = validate_args(op, args)
    return common.build_intent(
        op,
        targets=[params["target"]],
        parameters=_parameters(op, params),
        effects=_effects(op),
    )


def _mesh_ref_id(ref, scene):
    if scene is None:
        return None
    try:
        resolved = resources.resolve(ref, scene=scene, check_revision=False)
    except resources.ModelingError:
        return None
    return common.managed_mesh_ref(getattr(resolved.block, "data", None), scene)


def _replacement_plan(op, params, intent, scene):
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
        reasons=["bake_into_mesh_data", "replace_previous_mesh"],
    )


def _creation_plan(op, params, intent, scene):
    source = params["target"]
    mesh_ref = _mesh_ref_id(source, scene)
    reads = [source["id"]]
    if mesh_ref is not None:
        reads.append(mesh_ref["id"])
    return common.build_plan(
        op,
        intent,
        reads=reads,
        reasons=["create_new_resources"],
    )


def build_write_plan(op, args, context=None, *, scene=None):
    params = validate_args(op, args)
    common.validate_trusted_context(context)
    intent = build_edit_intent(op, args)
    if op in (MIRROR_CREATE, ARRAY_CREATE):
        return _creation_plan(op, params, intent, scene)
    return _replacement_plan(op, params, intent, scene)


def _run_replacement(op, args, context, scene, transform, domain_builder, domain_key):
    try:
        params = validate_args(op, args)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    requested = [dict(params["target"])]
    try:
        common.validate_trusted_context(context)
        scene_obj = common.require_scene(scene)
        resolved = common.resolve_object(params["target"], scene_obj, role="target", mutable=True)
        plan = build_write_plan(op, args, context, scene=scene_obj)
    except resources.ModelingError as error:
        return common.failure(op, error.code, targets=requested, detail=error.message)
    except Exception as error:
        return common.failure(op, "unsupported", targets=requested, detail=str(error))
    try:
        new_mesh = transform(resolved.block, params, scene_obj)
    except resources.ModelingError as error:
        return common.failure(op, error.code, targets=requested, detail=error.message)
    except Exception as error:
        return common.failure(op, "unsupported", targets=requested, detail=str(error))
    outcome = common.commit_new_mesh(scene_obj, resolved, new_mesh, changed_fields=("data",))
    if not outcome["ok"]:
        return common.replacement_failure(op, outcome["error"], outcome["restored"], targets=requested)
    domain = domain_builder(resolved.block, params, outcome)
    return common.complete_replacement(
        op, outcome, plan=plan, targets=requested, domain_key=domain_key, domain=domain
    )


def _bevel_domain(ob, params, outcome):
    return {
        "width_mm": params["width_mm"],
        "segments": params["segments"],
        "angle_deg": params["angle_deg"],
        "mesh": dict(outcome["new_mesh_ref"]),
    }


def _shading_domain(mode):
    def build(ob, params, outcome):
        angle_deg = params.get("angle_deg") if mode == "auto" else None
        return {
            "mode": mode,
            "angle_deg": angle_deg,
            "smooth_faces": sum(1 for polygon in ob.data.polygons if polygon.use_smooth),
            "sharp_edges": sum(1 for edge in ob.data.edges if edge.use_edge_sharp),
            "mesh": dict(outcome["new_mesh_ref"]),
        }

    return build


def _normals_domain(ob, params, outcome):
    return {"recalculated": True, "mesh": dict(outcome["new_mesh_ref"])}


def handle_bevel(args, context=None, *, scene=None):
    def transform(ob, params, scene_obj):
        width = common.mm_to_units(params["width_mm"], scene_obj)
        return mesh_ops.bevel_mesh(
            ob.data, ob.matrix_world.copy(), width, params["segments"], params["angle_deg"]
        )

    return _run_replacement(BEVEL_BAKE, args, context, scene, transform, _bevel_domain, "bevel")


def handle_shade_auto(args, context=None, *, scene=None):
    def transform(ob, params, _scene):
        return mesh_ops.shade_mesh(ob.data, "auto", params["angle_deg"])

    return _run_replacement(
        SHADE_AUTO,
        args,
        context,
        scene,
        transform,
        _shading_domain("auto"),
        "shading",
    )


def handle_shade_flat(args, context=None, *, scene=None):
    def transform(ob, params, _scene):
        return mesh_ops.shade_mesh(ob.data, "flat")

    return _run_replacement(
        SHADE_FLAT,
        args,
        context,
        scene,
        transform,
        _shading_domain("flat"),
        "shading",
    )


def handle_recalc_normals(args, context=None, *, scene=None):
    def transform(ob, params, _scene):
        return mesh_ops.recalc_mesh(ob.data)

    return _run_replacement(
        NORMALS_RECALC, args, context, scene, transform, _normals_domain, "normals"
    )


def _source_owner(ob, params):
    if params.get("owner") is not None:
        return params["owner"]
    owner = ob.get("dsh.owner")
    return owner if isinstance(owner, str) and owner else None


def handle_mirror(args, context=None, *, scene=None):
    op = MIRROR_CREATE
    try:
        params = validate_args(op, args)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    requested = [dict(params["target"])]
    try:
        common.validate_trusted_context(context)
        scene_obj = common.require_scene(scene)
        resolved = common.resolve_object(params["target"], scene_obj, role="source")
        plan = build_write_plan(op, args, context, scene=scene_obj)
    except resources.ModelingError as error:
        return common.failure(op, error.code, targets=requested, detail=error.message)
    except Exception as error:
        return common.failure(op, "unsupported", targets=requested, detail=str(error))
    source_ob = resolved.block
    name = params["name"] or (source_ob.name + "_mir")
    try:
        new_mesh = mesh_ops.mirror_mesh(source_ob.data, params["axis"], name)
    except Exception as error:
        return common.failure(op, "unsupported", targets=requested, detail=str(error))
    created = common.create_single_object(
        scene_obj, new_mesh, name, owner=_source_owner(source_ob, params)
    )
    if not created["ok"]:
        return common.replacement_failure(op, created["error"], created["restored"], targets=requested)
    observation = created["observation"]
    domain = {
        "axis": params["axis"],
        "source": dict(resolved.ref),
        "object": dict(created["object_ref"]),
        "mesh": dict(created["mesh_ref"]),
        "name": created["name"],
    }
    return common.success(
        op,
        targets=requested,
        affected=[created["object_ref"]],
        observations=[observation],
        artifacts=[common.artifact_for(observation)],
        extra={"intent": plan["intent"], "plan": plan, "mirror": domain},
    )


def _array_one_copy(source_ob, params, index):
    prefix = params["name"] or (source_ob.name + "_arr")
    name = "%s_%02d" % (prefix, index)
    mesh = common.clone_mesh(source_ob.data, name)
    return name, mesh


def handle_linear_array(args, context=None, *, scene=None):
    op = ARRAY_CREATE
    try:
        params = validate_args(op, args)
    except resources.ModelingError as error:
        return common.failure(op, error.code, detail=error.message)
    requested = [dict(params["target"])]
    try:
        common.validate_trusted_context(context)
        scene_obj = common.require_scene(scene)
        resolved = common.resolve_object(params["target"], scene_obj, role="source")
        plan = build_write_plan(op, args, context, scene=scene_obj)
    except resources.ModelingError as error:
        return common.failure(op, error.code, targets=requested, detail=error.message)
    except Exception as error:
        return common.failure(op, "unsupported", targets=requested, detail=str(error))
    source_ob = resolved.block
    owner = _source_owner(source_ob, params)
    if params["count"] == 1:
        try:
            raw = observe.observe(resolved.ref, "evaluated", scene=scene_obj)
            observation = common.operator_observation(raw, resolved.ref)
        except Exception as error:
            return common.failure(op, "unsupported", targets=requested, detail=str(error))
        domain = {
            "count": 1,
            "offset": list(params["offset"]),
            "source": dict(resolved.ref),
            "created": [],
        }
        return common.success(
            op,
            targets=requested,
            affected=[resolved.ref],
            observations=[observation],
            artifacts=[common.artifact_for(observation)],
            extra={"intent": plan["intent"], "plan": plan, "array": domain},
        )
    from mathutils import Matrix, Vector

    batch = common.CreationBatch(scene_obj)
    created = []
    observations = []
    try:
        offset = Vector(params["offset"])
        for index in range(1, params["count"]):
            name, mesh = _array_one_copy(source_ob, params, index)
            item = batch.add(mesh, name, owner=owner)
            item["object"].matrix_world = Matrix.Translation(offset * index) @ source_ob.matrix_world
            raw = observe.observe(item["object_ref"], "evaluated", scene=scene_obj)
            observation = common.operator_observation(raw, item["object_ref"])
            created.append(
                {
                    "name": item["name"],
                    "object": dict(item["object_ref"]),
                    "mesh": dict(item["mesh_ref"]),
                }
            )
            observations.append(observation)
    except Exception as error:
        restored = batch.rollback()
        return common.replacement_failure(op, error, restored, targets=requested)
    affected = [item["object"] for item in created]
    artifacts = [common.artifact_for(observation) for observation in observations]
    domain = {
        "count": params["count"],
        "offset": list(params["offset"]),
        "source": dict(resolved.ref),
        "created": created,
    }
    return common.success(
        op,
        targets=requested,
        affected=affected,
        observations=observations,
        artifacts=artifacts,
        extra={"intent": plan["intent"], "plan": plan, "array": domain},
    )


def bevel(target, width_mm, *, segments=2, angle_deg=40.0, persistence="bake", context=None, scene=None):
    args = {
        "target": target,
        "width_mm": width_mm,
        "segments": segments,
        "angle_deg": angle_deg,
        "persistence": persistence,
    }
    return handle_bevel(args, context, scene=scene)


def shade_auto(target, *, angle_deg=35.0, context=None, scene=None):
    args = {"target": target}
    if angle_deg is not None:
        args["angle_deg"] = angle_deg
    return handle_shade_auto(args, context, scene=scene)


def shade_flat(target, *, context=None, scene=None):
    return handle_shade_flat({"target": target}, context, scene=scene)


def recalc_normals(target, *, context=None, scene=None):
    return handle_recalc_normals({"target": target}, context, scene=scene)


def mirror(target, *, axis="X", name=None, owner=None, context=None, scene=None):
    args = {"target": target, "axis": axis}
    if name is not None:
        args["name"] = name
    if owner is not None:
        args["owner"] = owner
    return handle_mirror(args, context, scene=scene)


def linear_array(target, *, count, offset, name=None, owner=None, context=None, scene=None):
    args = {"target": target, "count": count, "offset": offset}
    if name is not None:
        args["name"] = name
    if owner is not None:
        args["owner"] = owner
    return handle_linear_array(args, context, scene=scene)


_HANDLERS = {
    BEVEL_BAKE: handle_bevel,
    SHADE_AUTO: handle_shade_auto,
    SHADE_FLAT: handle_shade_flat,
    NORMALS_RECALC: handle_recalc_normals,
    MIRROR_CREATE: handle_mirror,
    ARRAY_CREATE: handle_linear_array,
}


def dispatch(op, args, context=None, *, scene=None):
    handler = _HANDLERS.get(op)
    if handler is None:
        return common.failure(op if isinstance(op, str) else "", "unsupported", detail="unknown immediate finish action")
    return handler(args, context, scene=scene)
