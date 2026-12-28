# -*- coding: utf-8 -*-
"""Formal modifier effect handlers: six typed families on the shared resource path.

Each handler validates args and trusted facts first, derives a WritePlan, resolves
live resources, mutates only declared Blender properties, commits revisions after
real changes and returns the unified operator receipt with evaluated observation.
Importing this module does not import bpy.
"""

from .. import observe, resources, revisions
from . import args as effect_args
from . import spec

DISPLAY_NAMES = {
    "bevel": "Bevel",
    "boolean": "Boolean",
    "subdivision_surface": "Subdivision Surface",
    "solidify": "Solidify",
    "mirror": "Mirror",
    "array": "Array",
}
BLENDER_TYPE_TO_EFFECT = dict(spec.BLENDER_TYPE_TO_EFFECT)


def _ms():
    from .. import modifier_stack

    return modifier_stack


def _failure(code, *, scene_changed=False, recovery="rejected_before_write", targets=None, detail=None):
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "targets": list(targets or []),
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {"code": code, "scene_changed": scene_changed, "recovery": recovery},
    }
    if detail is not None:
        result["detail"] = detail
    return result


def _failure_for(op, error, *, targets=None, mutated=False):
    if mutated:
        return _failure(
            "modeling_recovery_required",
            scene_changed="unknown",
            recovery="needs_recovery",
            targets=targets,
            detail=error.message,
        )
    declared = spec.EFFECT_DECLARED_ERRORS.get(op, set())
    code = error.code if error.code in declared else "unsupported"
    return _failure(
        code,
        scene_changed=False,
        recovery="rejected_before_write",
        targets=targets,
        detail=error.message,
    )


def _resolve_target(params, scene):
    resolved = resources.resolve(params["target"], scene=scene, check_revision=True)
    if resolved.ref["kind"] != "object":
        raise resources.ModelingError("invalid_params", "target must be an object resource")
    data = getattr(resolved.block, "data", None)
    if data is None or getattr(data, "id_type", None) != "MESH":
        raise resources.ModelingError("unsupported", "target object has no mesh geometry")
    return resolved


def _resolve_cutter(ref, target, scene):
    cutter = resources.resolve(ref, scene=scene, check_revision=True)
    if cutter.ref["kind"] != "object":
        raise resources.ModelingError("invalid_params", "cutter must be an object resource")
    data = getattr(cutter.block, "data", None)
    if data is None or getattr(data, "id_type", None) != "MESH":
        raise resources.ModelingError("unsupported", "cutter object has no mesh geometry")
    if cutter.ref["id"] == target.ref["id"]:
        raise resources.ModelingError("invalid_params", "cutter must differ from target")
    return cutter


def _resolve_modifier(params, scene, target):
    resolved = resources.resolve(params["modifier"], scene=scene, check_revision=True)
    if resolved.ref["kind"] != "modifier":
        raise resources.ModelingError("invalid_params", "modifier reference must have modifier kind")
    if resolved.owner is None or resolved.owner.as_pointer() != target.block.as_pointer():
        raise resources.ModelingError("modeling_resource_missing", "modifier does not belong to target object")
    kind = BLENDER_TYPE_TO_EFFECT.get(resolved.block.type)
    if kind is None:
        raise resources.ModelingError(
            "unsupported", "modifier type is not supported for semantic editing", {"type": resolved.block.type}
        )
    return resolved, kind


def _modifier_index(ob, modifier):
    uid = getattr(modifier, "persistent_uid", None)
    for index, candidate in enumerate(ob.modifiers):
        if candidate == modifier or (uid is not None and getattr(candidate, "persistent_uid", None) == uid):
            return index
    raise resources.ModelingError("modeling_resource_missing", "modifier is no longer in target stack")


def _signed_mm_to_units(value, scale):
    return float(value) / (1000.0 * _ms()._positive_scale(scale))


def _signed_units_to_mm(value, scale):
    return float(value) * 1000.0 * _ms()._positive_scale(scale)


def _cutter_ref(modifier, scene):
    cutter = getattr(modifier, "object", None)
    if cutter is None:
        return None
    try:
        return resources.current_ref(cutter, "object", scene=scene)
    except resources.ModelingError:
        return None


def _modifier_parameters(modifier, scene, scale):
    ms = _ms()
    if modifier.type == "BEVEL":
        return {
            "width_mm": ms.blender_units_to_mm(modifier.width, scale),
            "segments": int(modifier.segments),
            "angle_deg": ms.radians_to_angle_deg(modifier.angle_limit),
        }
    if modifier.type == "BOOLEAN":
        return {
            "operation": ms.blender_operation_to_contract(modifier.operation),
            "cutter": _cutter_ref(modifier, scene),
        }
    if modifier.type == "SUBSURF":
        subdivision = "simple" if modifier.subdivision_type == "SIMPLE" else "catmull_clark"
        return {
            "levels": int(modifier.levels),
            "render_levels": int(modifier.render_levels),
            "subdivision_type": subdivision,
        }
    if modifier.type == "SOLIDIFY":
        return {
            "thickness_mm": ms.blender_units_to_mm(modifier.thickness, scale),
            "offset": float(modifier.offset),
            "use_even_offset": bool(modifier.use_even_offset),
            "use_rim": bool(modifier.use_rim),
        }
    if modifier.type == "MIRROR":
        axes = [axis for index, axis in enumerate(spec.AXIS_VALUES) if bool(modifier.use_axis[index])]
        return {
            "axes": axes,
            "use_clip": bool(modifier.use_clip),
            "use_mirror_merge": bool(modifier.use_mirror_merge),
            "merge_threshold_mm": ms.blender_units_to_mm(modifier.merge_threshold, scale),
        }
    if modifier.type == "ARRAY":
        return {
            "count": int(modifier.count),
            "use_relative_offset": bool(modifier.use_relative_offset),
            "relative_offset": [float(value) for value in modifier.relative_offset_displace],
            "use_constant_offset": bool(modifier.use_constant_offset),
            "constant_offset_mm": [_signed_units_to_mm(value, scale) for value in modifier.constant_offset_displace],
            "use_merge_vertices": bool(modifier.use_merge_vertices),
            "merge_threshold_mm": ms.blender_units_to_mm(modifier.merge_threshold, scale),
        }
    return None


def _stack_entries(ob, scene):
    scale = _ms().scene_scale_length(scene)
    entries = []
    for index, modifier in enumerate(ob.modifiers):
        try:
            ref = resources.current_ref(modifier, "modifier", scene=scene, owner=ob)
        except resources.ModelingError:
            ref = None
        kind = BLENDER_TYPE_TO_EFFECT.get(modifier.type)
        entries.append(
            {
                "index": index,
                "id": ref["id"] if ref else None,
                "modifier": ref,
                "name": modifier.name,
                "type": modifier.type,
                "effect": kind,
                "enabled": bool(modifier.show_viewport),
                "supported": kind is not None,
                "parameters": _modifier_parameters(modifier, scene, scale) if kind is not None else None,
            }
        )
    return entries


def _apply_bevel(modifier, params, scale):
    ms = _ms()
    if "width_mm" in params:
        modifier.width = ms.mm_to_blender_units(params["width_mm"], scale)
    if "segments" in params:
        modifier.segments = params["segments"]
    if "angle_deg" in params:
        modifier.limit_method = ms.BEVEL_LIMIT_METHOD
        modifier.angle_limit = ms.angle_deg_to_radians(params["angle_deg"])
    try:
        modifier.clamp_overlap = True
        modifier.harden_normals = False
    except AttributeError:
        pass


def _apply_parameters(modifier, kind, params, scale, cutter_block=None):
    ms = _ms()
    try:
        if kind == "bevel":
            _apply_bevel(modifier, params, scale)
        elif kind == "boolean":
            if "operation" in params:
                modifier.operation = ms.boolean_operation_to_blender(params["operation"])
            if cutter_block is not None:
                modifier.object = cutter_block
            if "operation" in params or cutter_block is not None:
                try:
                    modifier.solver = ms.BOOLEAN_SOLVER
                except AttributeError:
                    pass
        elif kind == "subdivision_surface":
            if "levels" in params:
                modifier.levels = params["levels"]
            if "render_levels" in params:
                modifier.render_levels = params["render_levels"]
            if "subdivision_type" in params:
                modifier.subdivision_type = "SIMPLE" if params["subdivision_type"] == "simple" else "CATMULL_CLARK"
        elif kind == "solidify":
            if "thickness_mm" in params:
                modifier.thickness = ms.mm_to_blender_units(params["thickness_mm"], scale)
            if "offset" in params:
                modifier.offset = params["offset"]
            if "use_even_offset" in params:
                modifier.use_even_offset = params["use_even_offset"]
            if "use_rim" in params:
                modifier.use_rim = params["use_rim"]
        elif kind == "mirror":
            if "axes" in params:
                for index, axis in enumerate(spec.AXIS_VALUES):
                    modifier.use_axis[index] = axis in params["axes"]
            if "use_clip" in params:
                modifier.use_clip = params["use_clip"]
            if "use_mirror_merge" in params:
                modifier.use_mirror_merge = params["use_mirror_merge"]
            if "merge_threshold_mm" in params:
                modifier.merge_threshold = ms.mm_to_blender_units(params["merge_threshold_mm"], scale)
        elif kind == "array":
            if "count" in params:
                modifier.count = params["count"]
            if "use_relative_offset" in params:
                modifier.use_relative_offset = params["use_relative_offset"]
            if "relative_offset" in params:
                modifier.relative_offset_displace = list(params["relative_offset"])
            if "use_constant_offset" in params:
                modifier.use_constant_offset = params["use_constant_offset"]
            if "constant_offset_mm" in params:
                modifier.constant_offset_displace = [
                    _signed_mm_to_units(value, scale) for value in params["constant_offset_mm"]
                ]
            if "use_merge_vertices" in params:
                modifier.use_merge_vertices = params["use_merge_vertices"]
            if "merge_threshold_mm" in params:
                modifier.merge_threshold = ms.mm_to_blender_units(params["merge_threshold_mm"], scale)
        else:
            raise resources.ModelingError("unsupported", "unsupported modifier effect kind", {"effect": kind})
    except (AttributeError, TypeError) as error:
        raise resources.ModelingError("unsupported", "modifier property is unavailable: " + str(error)) from error


def _values_differ(left, right):
    if isinstance(left, dict) and isinstance(right, dict):
        return left.get("id") != right.get("id")
    if left is None or right is None:
        return left is not right
    if isinstance(left, bool) or isinstance(right, bool):
        return left is not right
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        return abs(float(left) - float(right)) > 1e-9
    if isinstance(left, list) and isinstance(right, list):
        if len(left) != len(right):
            return True
        return any(_values_differ(a, b) for a, b in zip(left, right))
    return left != right


def _changed_keys(modifier, kind, params, scale, scene):
    current = _modifier_parameters(modifier, scene, scale)
    return [key for key in params if _values_differ(params[key], current.get(key))]


def _operator_observation(observation, target_ref):
    return _ms()._operator_observation(observation, target_ref)


def _artifact(operator_observation):
    return _ms()._artifact(operator_observation)


def handle_effect_list(args, context=None, *, scene=None):
    op = spec.EFFECT_LIST
    try:
        params = effect_args.validate_effect_action_args(op, args)
        effect_args.validate_effect_trusted_context(op, params, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    try:
        target = _resolve_target(params, scene_obj)
        stack = _stack_entries(target.block, scene_obj)
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"]])
    except Exception as error:
        return _failure_for(op, resources.ModelingError("unsupported", str(error)), targets=[params["target"]])
    return {
        "ok": True,
        "committed": False,
        "complete": True,
        "targets": [dict(target.ref)],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": None,
        "stack": stack,
        "count": len(stack),
    }


def _add_precheck(op, params, scene_obj):
    target = _resolve_target(params, scene_obj)
    cutter = None
    if params["effect"] == "boolean":
        cutter = _resolve_cutter(params["parameters"]["cutter"], target, scene_obj)
        if params["consume_cutter"] and _ms()._cutter_reference_in_use(scene_obj, cutter.block):
            raise resources.ModelingError("scope_conflict", "cutter is still referenced by other modifiers or children")
    if params["persistence"] == "bake" and len(target.block.modifiers) > 0:
        raise resources.ModelingError("modeling_invalid_order", "baked effect add requires an empty modifier stack")
    return target, cutter


def _add_receipt(
    op, args, params, plan, scene_obj, ob, target, cutter, requested_targets,
    consumed_ref, baked_modifier, kept_modifier, changed_fields,
):
    kind = params["effect"]
    consuming = params["consume_cutter"] is True
    commit = revisions.commit_change(target.ref, changed_fields, scene=scene_obj)
    new_target_ref = commit["target"]
    observation = observe.observe(new_target_ref, "evaluated", scene=scene_obj)
    operator_observation = _operator_observation(observation, new_target_ref)
    affected = [dict(new_target_ref)]
    if consumed_ref is not None:
        affected.append(dict(consumed_ref))
    extra = {
        "baked_modifier": baked_modifier,
        "effect": kind,
        "parameters": dict(params["parameters"]),
        "stack": _stack_entries(ob, scene_obj),
    }
    if kind == "boolean":
        extra.update(
            {
                "cutter": dict(cutter.ref),
                "consumed_cutter": consumed_ref,
                "consume_cutter": consuming,
                "operation": params["parameters"]["operation"],
            }
        )
    return {
        "ok": True,
        "committed": True,
        "complete": True,
        "targets": requested_targets,
        "affected": affected,
        "persistence": params["persistence"],
        "observations": [operator_observation],
        "artifacts": _artifact(operator_observation),
        "failure": None,
        "modifier": kept_modifier,
        "intent": effect_args.build_effect_intent(op, args),
        "plan": plan,
        **extra,
    }


def handle_effect_add(args, context=None, *, scene=None):
    op = spec.EFFECT_ADD
    try:
        params = effect_args.validate_effect_action_args(op, args)
        effect_args.validate_effect_trusted_context(op, params, context)
        plan = effect_args.build_effect_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    kind = params["effect"]
    consuming = params["consume_cutter"] is True
    requested_targets = [params["target"]]
    if kind == "boolean":
        requested_targets.append(params["parameters"]["cutter"])
    try:
        target, cutter = _add_precheck(op, params, scene_obj)
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets)
    scale = _ms().scene_scale_length(scene_obj)
    mutated = False
    try:
        ob = target.block
        modifier = ob.modifiers.new(DISPLAY_NAMES[kind], spec.effect_spec(kind).blender_type)
        mutated = True
        _apply_parameters(modifier, kind, params["parameters"], scale, cutter.block if cutter else None)
        modifier_ref = resources.adopt_modifier(ob, modifier, scene=scene_obj)
        consumed_ref = None
        baked_modifier = None
        kept_modifier = modifier_ref
        if params["persistence"] == "bake":
            _ms()._bake_modifier(scene_obj, target, modifier, modifier_ref)
            baked_modifier = modifier_ref
            kept_modifier = None
            if consuming:
                consumed_ref = resources.delete(cutter.ref, scene=scene_obj)
            changed_fields = ["modifiers", "data"]
        else:
            changed_fields = ["modifiers"]
        return _add_receipt(
            op, args, params, plan, scene_obj, ob, target, cutter, requested_targets,
            consumed_ref, baked_modifier, kept_modifier, changed_fields,
        )
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets, mutated=mutated)
    except Exception as error:
        return _failure_for(
            op, resources.ModelingError("unsupported", str(error)), targets=requested_targets, mutated=mutated
        )


def handle_effect_set(args, context=None, *, scene=None):
    op = spec.EFFECT_SET
    try:
        params = effect_args.validate_effect_action_args(op, args)
        effect_args.validate_effect_trusted_context(op, params, context)
        plan = effect_args.build_effect_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    requested_targets = [params["target"], params["modifier"]]
    try:
        target = _resolve_target(params, scene_obj)
        modifier_res, actual_kind = _resolve_modifier(params, scene_obj, target)
        candidates = spec.set_parameter_kinds(params["parameters"])
        if actual_kind not in candidates:
            raise resources.ModelingError(
                "unsupported", "parameters do not apply to modifier type", {"type": modifier_res.block.type}
            )
        actual_params = spec.validate_parameters(actual_kind, params["parameters"], mode="set")
        cutter = None
        if actual_kind == "boolean" and "cutter" in actual_params:
            cutter = _resolve_cutter(actual_params["cutter"], target, scene_obj)
        scale = _ms().scene_scale_length(scene_obj)
        changes = _changed_keys(modifier_res.block, actual_kind, actual_params, scale, scene_obj)
        if not changes:
            raise resources.ModelingError("invalid_params", "no declared modifier parameter changes")
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets)
    mutated = False
    try:
        subset = {key: actual_params[key] for key in changes}
        _apply_parameters(
            modifier_res.block, actual_kind, subset, scale, cutter.block if cutter is not None else None
        )
        mutated = True
        modifier_commit = revisions.commit_change(modifier_res.ref, sorted(changes), scene=scene_obj)
        new_modifier_ref = modifier_commit["target"]
        target_commit = revisions.commit_change(target.ref, ["modifiers"], scene=scene_obj)
        new_target_ref = target_commit["target"]
        observation = observe.observe(new_target_ref, "evaluated", scene=scene_obj)
        operator_observation = _operator_observation(observation, new_target_ref)
        return {
            "ok": True,
            "committed": True,
            "complete": True,
            "targets": requested_targets,
            "affected": [dict(new_target_ref), dict(new_modifier_ref)],
            "persistence": None,
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": new_modifier_ref,
            "effect": actual_kind,
            "changed": sorted(changes),
            "stack": _stack_entries(target.block, scene_obj),
            "intent": effect_args.build_effect_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets, mutated=mutated)
    except Exception as error:
        return _failure_for(
            op, resources.ModelingError("unsupported", str(error)), targets=requested_targets, mutated=mutated
        )


def handle_effect_move(args, context=None, *, scene=None):
    op = spec.EFFECT_MOVE
    try:
        params = effect_args.validate_effect_action_args(op, args)
        effect_args.validate_effect_trusted_context(op, params, context)
        plan = effect_args.build_effect_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    requested_targets = [params["target"], params["modifier"]]
    try:
        target = _resolve_target(params, scene_obj)
        modifier_res, actual_kind = _resolve_modifier(params, scene_obj, target)
        ob = target.block
        current_index = _modifier_index(ob, modifier_res.block)
        names = [item.name for item in ob.modifiers]
        new_order = _ms().plan_stack_move(names, current_index, params["index"])
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets)
    mutated = False
    try:
        ob.modifiers.move(current_index, params["index"])
        mutated = True
        modifier_commit = revisions.commit_change(modifier_res.ref, ["order"], scene=scene_obj)
        new_modifier_ref = modifier_commit["target"]
        target_commit = revisions.commit_change(target.ref, ["modifiers"], scene=scene_obj)
        new_target_ref = target_commit["target"]
        observation = observe.observe(new_target_ref, "evaluated", scene=scene_obj)
        operator_observation = _operator_observation(observation, new_target_ref)
        return {
            "ok": True,
            "committed": True,
            "complete": True,
            "targets": requested_targets,
            "affected": [dict(new_target_ref), dict(new_modifier_ref)],
            "persistence": None,
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": new_modifier_ref,
            "effect": actual_kind,
            "order": new_order,
            "stack": _stack_entries(ob, scene_obj),
            "intent": effect_args.build_effect_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets, mutated=mutated)
    except Exception as error:
        return _failure_for(
            op, resources.ModelingError("unsupported", str(error)), targets=requested_targets, mutated=mutated
        )


def handle_effect_enable(args, context=None, *, scene=None):
    op = spec.EFFECT_ENABLE
    try:
        params = effect_args.validate_effect_action_args(op, args)
        effect_args.validate_effect_trusted_context(op, params, context)
        plan = effect_args.build_effect_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    requested_targets = [params["target"], params["modifier"]]
    try:
        target = _resolve_target(params, scene_obj)
        modifier_res, actual_kind = _resolve_modifier(params, scene_obj, target)
        if bool(modifier_res.block.show_viewport) == params["enabled"]:
            raise resources.ModelingError("invalid_params", "modifier already has the requested enabled state")
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets)
    mutated = False
    try:
        modifier_res.block.show_viewport = params["enabled"]
        mutated = True
        modifier_commit = revisions.commit_change(modifier_res.ref, ["show_viewport"], scene=scene_obj)
        new_modifier_ref = modifier_commit["target"]
        target_commit = revisions.commit_change(target.ref, ["modifiers"], scene=scene_obj)
        new_target_ref = target_commit["target"]
        observation = observe.observe(new_target_ref, "evaluated", scene=scene_obj)
        operator_observation = _operator_observation(observation, new_target_ref)
        return {
            "ok": True,
            "committed": True,
            "complete": True,
            "targets": requested_targets,
            "affected": [dict(new_target_ref), dict(new_modifier_ref)],
            "persistence": None,
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": new_modifier_ref,
            "effect": actual_kind,
            "enabled": params["enabled"],
            "stack": _stack_entries(target.block, scene_obj),
            "intent": effect_args.build_effect_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets, mutated=mutated)
    except Exception as error:
        return _failure_for(
            op, resources.ModelingError("unsupported", str(error)), targets=requested_targets, mutated=mutated
        )


def handle_effect_remove(args, context=None, *, scene=None):
    op = spec.EFFECT_REMOVE
    try:
        params = effect_args.validate_effect_action_args(op, args)
        effect_args.validate_effect_trusted_context(op, params, context)
        plan = effect_args.build_effect_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    requested_targets = [params["target"], params["modifier"]]
    try:
        target = _resolve_target(params, scene_obj)
        modifier_res, actual_kind = _resolve_modifier(params, scene_obj, target)
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets)
    mutated = False
    try:
        deleted_ref = resources.delete(modifier_res.ref, scene=scene_obj)
        mutated = True
        target_commit = revisions.commit_change(target.ref, ["modifiers"], scene=scene_obj)
        new_target_ref = target_commit["target"]
        observation = observe.observe(new_target_ref, "evaluated", scene=scene_obj)
        operator_observation = _operator_observation(observation, new_target_ref)
        return {
            "ok": True,
            "committed": True,
            "complete": True,
            "targets": requested_targets,
            "affected": [dict(new_target_ref), dict(deleted_ref)],
            "persistence": None,
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": None,
            "effect": actual_kind,
            "removed_modifier": deleted_ref,
            "stack": _stack_entries(target.block, scene_obj),
            "intent": effect_args.build_effect_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets, mutated=mutated)
    except Exception as error:
        return _failure_for(
            op, resources.ModelingError("unsupported", str(error)), targets=requested_targets, mutated=mutated
        )


def handle_effect_bake(args, context=None, *, scene=None):
    op = spec.EFFECT_BAKE
    try:
        params = effect_args.validate_effect_action_args(op, args)
        effect_args.validate_effect_trusted_context(op, params, context)
        plan = effect_args.build_effect_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    requested_targets = [params["target"], params["modifier"]]
    try:
        target = _resolve_target(params, scene_obj)
        modifier_res, actual_kind = _resolve_modifier(params, scene_obj, target)
        index = _modifier_index(target.block, modifier_res.block)
        if index != 0:
            raise resources.ModelingError(
                "modeling_invalid_order",
                "explicit bake requires the modifier to be first in the stack",
                {"index": index},
            )
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets)
    mutated = True
    try:
        baked = _ms()._bake_modifier(scene_obj, target, modifier_res.block, modifier_res.ref)
        target_commit = revisions.commit_change(target.ref, ["modifiers", "data"], scene=scene_obj)
        new_target_ref = target_commit["target"]
        observation = observe.observe(new_target_ref, "evaluated", scene=scene_obj)
        operator_observation = _operator_observation(observation, new_target_ref)
        return {
            "ok": True,
            "committed": True,
            "complete": True,
            "targets": requested_targets,
            "affected": [dict(new_target_ref), dict(modifier_res.ref)],
            "persistence": "bake",
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": None,
            "effect": actual_kind,
            "baked_modifier": modifier_res.ref,
            "baked_mesh": baked["mesh_ref"],
            "stack": _stack_entries(target.block, scene_obj),
            "intent": effect_args.build_effect_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets, mutated=mutated)
    except Exception as error:
        return _failure_for(
            op, resources.ModelingError("unsupported", str(error)), targets=requested_targets, mutated=mutated
        )


ACTION_HANDLERS = {
    spec.EFFECT_LIST: handle_effect_list,
    spec.EFFECT_ADD: handle_effect_add,
    spec.EFFECT_SET: handle_effect_set,
    spec.EFFECT_MOVE: handle_effect_move,
    spec.EFFECT_ENABLE: handle_effect_enable,
    spec.EFFECT_REMOVE: handle_effect_remove,
    spec.EFFECT_BAKE: handle_effect_bake,
}


def dispatch(op, args, context=None, *, scene=None):
    """Dispatch a modeling effect action to its handler; unknown ops fail closed."""
    handler = ACTION_HANDLERS.get(op)
    if handler is None:
        return _failure("unsupported", detail="unknown modeling effect action")
    return handler(args, context, scene=scene)
