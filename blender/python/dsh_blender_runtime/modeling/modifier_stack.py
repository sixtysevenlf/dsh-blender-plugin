# -*- coding: utf-8 -*-
"""Minimal ModifierStack semantic editing: live Bevel lifecycle and explicit bake.

Handlers accept frozen 1.5 action arguments plus a trusted host context (caller,
session, scope, checkpoint), validate before writing, advance committed revisions
only after real changes, return 4.1-compatible domain results and never report an
uncommitted or partially mutated state as success. Importing this module does not
import bpy.
"""

import math

from . import intents, observe, resources, revisions

SUPPORTED_MODIFIER_TYPES = ("BEVEL", "BOOLEAN")
BEVEL_LIMIT_METHOD = "ANGLE"
BOOLEAN_OPERATION_TO_BLENDER = {
    "difference": "DIFFERENCE",
    "union": "UNION",
    "intersect": "INTERSECT",
}
BLENDER_TO_BOOLEAN_OPERATION = {
    value: key for key, value in BOOLEAN_OPERATION_TO_BLENDER.items()
}
BOOLEAN_SOLVER = "EXACT"
BASE_ERRORS = (
    "invalid_params",
    "caller_identity_required",
    "scope_forbidden",
    "session_required",
    "session_not_ready",
    "unsupported",
    "modeling_resource_missing",
    "modeling_revision_conflict",
)
WRITE_ERRORS = BASE_ERRORS + ("scope_conflict", "modeling_recovery_required")
DECLARED_ERRORS = {
    intents.MODIFIER_LIST: set(BASE_ERRORS),
    intents.BEVEL_ADD: set(WRITE_ERRORS),
    intents.BEVEL_SET: set(WRITE_ERRORS),
    intents.MODIFIER_MOVE: set(WRITE_ERRORS) | {"modeling_invalid_order"},
    intents.MODIFIER_ENABLE: set(WRITE_ERRORS),
    intents.MODIFIER_REMOVE: set(WRITE_ERRORS),
    intents.MODIFIER_BAKE: set(WRITE_ERRORS) | {"modeling_invalid_order"},
    intents.BOOLEAN_ADD: set(WRITE_ERRORS) | {"modeling_invalid_order"},
}


def _positive_scale(scale_length):
    if (
        isinstance(scale_length, (int, float))
        and not isinstance(scale_length, bool)
        and math.isfinite(float(scale_length))
        and float(scale_length) > 0.0
    ):
        return float(scale_length)
    return 1.0


def scene_scale_length(scene):
    """Scene unit scale length (1.0 means one Blender unit is 1000 mm)."""
    if scene is None:
        return 1.0
    try:
        return _positive_scale(scene.unit_settings.scale_length)
    except (AttributeError, TypeError):
        return 1.0


def mm_to_blender_units(width_mm, scale_length=1.0):
    if (
        not isinstance(width_mm, (int, float))
        or isinstance(width_mm, bool)
        or not math.isfinite(float(width_mm))
        or float(width_mm) <= 0.0
    ):
        raise resources.ModelingError("invalid_params", "width_mm must be a finite number > 0", {"width_mm": width_mm})
    return float(width_mm) / (1000.0 * _positive_scale(scale_length))


def blender_units_to_mm(width, scale_length=1.0):
    return float(width) * 1000.0 * _positive_scale(scale_length)


def angle_deg_to_radians(angle_deg):
    if (
        not isinstance(angle_deg, (int, float))
        or isinstance(angle_deg, bool)
        or not math.isfinite(float(angle_deg))
        or not (0.0 <= float(angle_deg) <= 180.0)
    ):
        raise resources.ModelingError("invalid_params", "angle_deg must be a finite number in [0, 180]", {"angle_deg": angle_deg})
    return math.radians(float(angle_deg))


def radians_to_angle_deg(radians):
    return math.degrees(float(radians))


def boolean_operation_to_blender(operation):
    if operation not in BOOLEAN_OPERATION_TO_BLENDER:
        raise resources.ModelingError("invalid_params", "unsupported boolean operation", {"operation": operation})
    return BOOLEAN_OPERATION_TO_BLENDER[operation]


def blender_operation_to_contract(value):
    if value not in BLENDER_TO_BOOLEAN_OPERATION:
        raise resources.ModelingError("invalid_params", "unsupported Blender boolean operation", {"operation": value})
    return BLENDER_TO_BOOLEAN_OPERATION[value]


def validate_stack_index(index, length):
    if isinstance(index, bool) or not isinstance(index, int) or index < 0 or index >= length:
        raise resources.ModelingError(
            "modeling_invalid_order",
            "modifier stack index is out of range",
            {"index": index, "length": length},
        )
    return index


def plan_stack_move(names, from_index, to_index):
    ordered = list(names)
    validate_stack_index(from_index, len(ordered))
    validate_stack_index(to_index, len(ordered))
    if from_index == to_index:
        raise resources.ModelingError(
            "modeling_invalid_order",
            "modifier is already at the requested index",
            {"index": to_index},
        )
    item = ordered.pop(from_index)
    ordered.insert(to_index, item)
    return ordered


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
    declared = DECLARED_ERRORS.get(op, set())
    code = error.code if error.code in declared else "unsupported"
    return _failure(
        code,
        scene_changed=False,
        recovery="rejected_before_write",
        targets=targets,
        detail=error.message,
    )


def _operator_observation(observation, target_ref):
    revisions_map = {}
    for resource_id, entry in observation.get("revisions", {}).items():
        if (
            isinstance(entry, dict)
            and entry.get("status", "live") == "live"
            and isinstance(entry.get("revision"), int)
            and not isinstance(entry.get("revision"), bool)
            and entry["revision"] >= 1
        ):
            revisions_map[resource_id] = entry["revision"]
    revisions_map[target_ref["id"]] = target_ref["revision"]
    coverage_block = observation.get("coverage", {})
    if coverage_block.get("complete") is True:
        coverage = "complete"
    elif coverage_block.get("unknown"):
        coverage = "partial"
    else:
        coverage = "unavailable"
    return {
        "target": dict(target_ref),
        "view": observation["view"],
        "revisions": revisions_map,
        "digest": observation["digest"],
        "coverage": coverage,
        "data": observation["data"],
    }


def _artifact(operator_observation):
    return [
        {
            "id": "obs-" + operator_observation["target"]["id"],
            "kind": "observation",
            "reference": operator_observation["digest"],
        }
    ]


def _resolve_target(params, scene):
    resolved = resources.resolve(params["target"], scene=scene, check_revision=True)
    if resolved.ref["kind"] != "object":
        raise resources.ModelingError("invalid_params", "target must be an object resource")
    data = getattr(resolved.block, "data", None)
    if data is None or getattr(data, "id_type", None) != "MESH":
        raise resources.ModelingError("unsupported", "target object has no mesh geometry")
    return resolved


def _resolve_modifier(params, scene, target_resolved):
    resolved = resources.resolve(params["modifier"], scene=scene, check_revision=True)
    if resolved.ref["kind"] != "modifier":
        raise resources.ModelingError("invalid_params", "modifier reference must have modifier kind")
    if resolved.owner is None or resolved.owner.as_pointer() != target_resolved.block.as_pointer():
        raise resources.ModelingError("modeling_resource_missing", "modifier does not belong to target object")
    if resolved.block.type not in SUPPORTED_MODIFIER_TYPES:
        raise resources.ModelingError(
            "unsupported",
            "modifier type is not supported for semantic editing",
            {"type": resolved.block.type},
        )
    return resolved


def _modifier_index(ob, modifier):
    uid = getattr(modifier, "persistent_uid", None)
    for index, candidate in enumerate(ob.modifiers):
        if candidate == modifier or (uid is not None and getattr(candidate, "persistent_uid", None) == uid):
            return index
    raise resources.ModelingError("modeling_resource_missing", "modifier is no longer in target stack")


def _get_pointer(struct, identifier):
    try:
        return getattr(struct, identifier, None)
    except (AttributeError, ReferenceError, TypeError):
        return None


def _cutter_reference_in_use(scene, cutter_block):
    try:
        if len(cutter_block.children) > 0:
            return True
    except (AttributeError, ReferenceError, TypeError):
        pass
    for ob in scene.objects:
        for modifier in ob.modifiers:
            for prop in modifier.bl_rna.properties:
                if prop.type != "POINTER" or prop.fixed_type is None:
                    continue
                kind = prop.fixed_type.identifier
                if kind not in ("Object", "Collection"):
                    continue
                value = _get_pointer(modifier, prop.identifier)
                if value is None:
                    continue
                if kind == "Object":
                    try:
                        if value.as_pointer() == cutter_block.as_pointer():
                            return True
                    except ReferenceError:
                        continue
                else:
                    try:
                        if cutter_block.name in value.objects:
                            return True
                    except (AttributeError, KeyError, ReferenceError, TypeError):
                        continue
    return False


def _cutter_ref(modifier, scene):
    cutter = getattr(modifier, "object", None)
    if cutter is None:
        return None
    try:
        return resources.current_ref(cutter, "object", scene=scene)
    except resources.ModelingError:
        return None


def _modifier_parameters(modifier, scene, scale):
    if modifier.type == "BEVEL":
        return {
            "width_mm": blender_units_to_mm(modifier.width, scale),
            "segments": int(modifier.segments),
            "angle_deg": radians_to_angle_deg(modifier.angle_limit),
        }
    if modifier.type == "BOOLEAN":
        return {
            "operation": blender_operation_to_contract(modifier.operation),
            "cutter": _cutter_ref(modifier, scene),
            "solver": getattr(modifier, "solver", None),
        }
    return None


def _stack_entries(ob, scene):
    scale = scene_scale_length(scene)
    entries = []
    for index, modifier in enumerate(ob.modifiers):
        ref = None
        try:
            ref = resources.current_ref(modifier, "modifier", scene=scene, owner=ob)
        except resources.ModelingError:
            ref = None
        entries.append(
            {
                "index": index,
                "id": ref["id"] if ref else None,
                "modifier": ref,
                "name": modifier.name,
                "type": modifier.type,
                "enabled": bool(modifier.show_viewport),
                "supported": modifier.type in SUPPORTED_MODIFIER_TYPES,
                "parameters": _modifier_parameters(modifier, scene, scale),
            }
        )
    return entries


def _apply_bevel_params(modifier, params, scale):
    modifier.width = mm_to_blender_units(params["width_mm"], scale)
    modifier.segments = params["segments"]
    modifier.limit_method = BEVEL_LIMIT_METHOD
    modifier.angle_limit = angle_deg_to_radians(params["angle_deg"])
    try:
        modifier.clamp_overlap = True
    except AttributeError:
        pass
    try:
        modifier.harden_normals = False
    except AttributeError:
        pass


def _retire_modifier_identity(scene, owner_block, uid, modifier_ref, reason):
    mapping = resources._read_modifier_map(owner_block)
    if uid in mapping:
        mapping.pop(uid, None)
        resources._write_modifier_map(owner_block, mapping)
    index = resources._load_index(scene)
    index.tombstone(modifier_ref["id"], reason=reason)
    resources._save_index(scene, index)
    resources._session_forget(scene, modifier_ref["id"])


def _cleanup_old_mesh(old_mesh, scene):
    if old_mesh is None:
        return
    try:
        if old_mesh.users != 0:
            return
    except ReferenceError:
        return
    record = resources._read_namespace(old_mesh)
    if record is None:
        return
    try:
        resources.delete(
            resources.make_ref(record["id"], record["kind"], record["revision"], record["generation"]),
            scene=scene,
        )
    except resources.ModelingError:
        return


def _bake_modifier(scene, target_resolved, modifier, modifier_ref):
    ob = target_resolved.block
    index = _modifier_index(ob, modifier)
    if index != 0:
        raise resources.ModelingError(
            "modeling_invalid_order",
            "explicit bake requires the modifier to be first in the stack",
            {"index": index},
        )
    uid = str(getattr(modifier, "persistent_uid", None))
    bpy = resources._bpy()
    old_mesh = ob.data
    previous = []
    try:
        for other in ob.modifiers:
            if other == modifier:
                continue
            previous.append((other, bool(other.show_viewport)))
            if other.show_viewport:
                other.show_viewport = False
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        evaluated = ob.evaluated_get(depsgraph)
        baked_mesh = bpy.data.meshes.new_from_object(evaluated)
        if baked_mesh is None:
            raise resources.ModelingError("unsupported", "bake produced no mesh")
        if len(baked_mesh.materials) == 0 and len(old_mesh.materials) > 0:
            for material in old_mesh.materials:
                if material is not None:
                    baked_mesh.materials.append(material)
        for other, state in previous:
            other.show_viewport = state
        previous = []
        ob.modifiers.remove(modifier)
        ob.data = baked_mesh
        _retire_modifier_identity(scene, ob, uid, modifier_ref, "baked")
        baked_ref = resources.adopt(baked_mesh, "mesh", scene=scene)
        _cleanup_old_mesh(old_mesh, scene)
        bpy.context.view_layer.update()
        return {"mesh": baked_mesh, "mesh_ref": baked_ref, "old_mesh": old_mesh}
    except Exception:
        for other, state in previous:
            try:
                other.show_viewport = state
            except Exception:
                pass
        raise


def handle_modifier_list(args, context=None, *, scene=None):
    op = intents.MODIFIER_LIST
    try:
        params = intents.validate_action_args(op, args)
        intents.validate_trusted_context(op, params, context)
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


def handle_bevel_add(args, context=None, *, scene=None):
    op = intents.BEVEL_ADD
    try:
        params = intents.validate_action_args(op, args)
        intents.validate_trusted_context(op, params, context)
        plan = intents.build_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    try:
        target = _resolve_target(params, scene_obj)
        if params["persistence"] == "bake" and len(target.block.modifiers) > 0:
            raise resources.ModelingError(
                "unsupported",
                "baked bevel add requires an empty modifier stack",
            )
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"]])
    scale = scene_scale_length(scene_obj)
    mutated = False
    try:
        ob = target.block
        modifier = ob.modifiers.new("Bevel", "BEVEL")
        mutated = True
        _apply_bevel_params(modifier, params, scale)
        modifier_ref = resources.adopt_modifier(ob, modifier, scene=scene_obj)
        baked_modifier = None
        if params["persistence"] == "bake":
            _bake_modifier(scene_obj, target, modifier, modifier_ref)
            baked_modifier = modifier_ref
            kept_modifier = None
            changed_fields = ["modifiers", "data"]
        else:
            kept_modifier = modifier_ref
            changed_fields = ["modifiers"]
        commit = revisions.commit_change(target.ref, changed_fields, scene=scene_obj)
        new_target_ref = commit["target"]
        observation = observe.observe(new_target_ref, "evaluated", scene=scene_obj)
        operator_observation = _operator_observation(observation, new_target_ref)
        return {
            "ok": True,
            "committed": True,
            "targets": [dict(params["target"])],
            "affected": [dict(new_target_ref)],
            "persistence": params["persistence"],
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": kept_modifier,
            "baked_modifier": baked_modifier,
            "stack": _stack_entries(ob, scene_obj),
            "intent": intents.build_edit_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"]], mutated=mutated)
    except Exception as error:
        return _failure_for(
            op,
            resources.ModelingError("unsupported", str(error)),
            targets=[params["target"]],
            mutated=mutated,
        )


def handle_bevel_set(args, context=None, *, scene=None):
    op = intents.BEVEL_SET
    try:
        params = intents.validate_action_args(op, args)
        intents.validate_trusted_context(op, params, context)
        plan = intents.build_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    try:
        target = _resolve_target(params, scene_obj)
        modifier_res = _resolve_modifier(params, scene_obj, target)
        if modifier_res.block.type != "BEVEL":
            raise resources.ModelingError("unsupported", "bevel_set requires a BEVEL modifier")
        scale = scene_scale_length(scene_obj)
        changes = {}
        if "width_mm" in params:
            current_mm = blender_units_to_mm(modifier_res.block.width, scale)
            if abs(params["width_mm"] - current_mm) > 1e-9:
                changes["width"] = params["width_mm"]
        if "segments" in params and params["segments"] != int(modifier_res.block.segments):
            changes["segments"] = params["segments"]
        if "angle_deg" in params:
            current_deg = radians_to_angle_deg(modifier_res.block.angle_limit)
            if abs(params["angle_deg"] - current_deg) > 1e-9:
                changes["angle_limit"] = params["angle_deg"]
        if not changes:
            raise resources.ModelingError("invalid_params", "no declared bevel parameter changes")
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"], params["modifier"]])
    mutated = False
    try:
        modifier = modifier_res.block
        if "width" in changes:
            modifier.width = mm_to_blender_units(changes["width"], scale)
        if "segments" in changes:
            modifier.segments = changes["segments"]
        if "angle_limit" in changes:
            modifier.angle_limit = angle_deg_to_radians(changes["angle_limit"])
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
            "targets": [dict(params["target"]), dict(params["modifier"])],
            "affected": [dict(new_target_ref), dict(new_modifier_ref)],
            "persistence": None,
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": new_modifier_ref,
            "changed": sorted(changes),
            "stack": _stack_entries(target.block, scene_obj),
            "intent": intents.build_edit_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"], params["modifier"]], mutated=mutated)
    except Exception as error:
        return _failure_for(
            op,
            resources.ModelingError("unsupported", str(error)),
            targets=[params["target"], params["modifier"]],
            mutated=mutated,
        )


def handle_modifier_move(args, context=None, *, scene=None):
    op = intents.MODIFIER_MOVE
    try:
        params = intents.validate_action_args(op, args)
        intents.validate_trusted_context(op, params, context)
        plan = intents.build_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    try:
        target = _resolve_target(params, scene_obj)
        modifier_res = _resolve_modifier(params, scene_obj, target)
        ob = target.block
        current_index = _modifier_index(ob, modifier_res.block)
        names = [item.name for item in ob.modifiers]
        new_order = plan_stack_move(names, current_index, params["index"])
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"], params["modifier"]])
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
            "targets": [dict(params["target"]), dict(params["modifier"])],
            "affected": [dict(new_target_ref), dict(new_modifier_ref)],
            "persistence": None,
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": new_modifier_ref,
            "order": new_order,
            "stack": _stack_entries(ob, scene_obj),
            "intent": intents.build_edit_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"], params["modifier"]], mutated=mutated)
    except Exception as error:
        return _failure_for(
            op,
            resources.ModelingError("unsupported", str(error)),
            targets=[params["target"], params["modifier"]],
            mutated=mutated,
        )


def handle_modifier_enable(args, context=None, *, scene=None):
    op = intents.MODIFIER_ENABLE
    try:
        params = intents.validate_action_args(op, args)
        intents.validate_trusted_context(op, params, context)
        plan = intents.build_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    try:
        target = _resolve_target(params, scene_obj)
        modifier_res = _resolve_modifier(params, scene_obj, target)
        if bool(modifier_res.block.show_viewport) == params["enabled"]:
            raise resources.ModelingError("invalid_params", "modifier already has the requested enabled state")
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"], params["modifier"]])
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
            "targets": [dict(params["target"]), dict(params["modifier"])],
            "affected": [dict(new_target_ref), dict(new_modifier_ref)],
            "persistence": None,
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": new_modifier_ref,
            "enabled": params["enabled"],
            "stack": _stack_entries(target.block, scene_obj),
            "intent": intents.build_edit_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"], params["modifier"]], mutated=mutated)
    except Exception as error:
        return _failure_for(
            op,
            resources.ModelingError("unsupported", str(error)),
            targets=[params["target"], params["modifier"]],
            mutated=mutated,
        )


def handle_modifier_remove(args, context=None, *, scene=None):
    op = intents.MODIFIER_REMOVE
    try:
        params = intents.validate_action_args(op, args)
        intents.validate_trusted_context(op, params, context)
        plan = intents.build_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    try:
        target = _resolve_target(params, scene_obj)
        modifier_res = _resolve_modifier(params, scene_obj, target)
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"], params["modifier"]])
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
            "targets": [dict(params["target"]), dict(params["modifier"])],
            "affected": [dict(new_target_ref), dict(deleted_ref)],
            "persistence": None,
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": None,
            "removed_modifier": deleted_ref,
            "stack": _stack_entries(target.block, scene_obj),
            "intent": intents.build_edit_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"], params["modifier"]], mutated=mutated)
    except Exception as error:
        return _failure_for(
            op,
            resources.ModelingError("unsupported", str(error)),
            targets=[params["target"], params["modifier"]],
            mutated=mutated,
        )


def handle_modifier_bake(args, context=None, *, scene=None):
    op = intents.MODIFIER_BAKE
    try:
        params = intents.validate_action_args(op, args)
        intents.validate_trusted_context(op, params, context)
        plan = intents.build_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    try:
        target = _resolve_target(params, scene_obj)
        modifier_res = _resolve_modifier(params, scene_obj, target)
        index = _modifier_index(target.block, modifier_res.block)
        if index != 0:
            raise resources.ModelingError(
                "modeling_invalid_order",
                "explicit bake requires the modifier to be first in the stack",
                {"index": index},
            )
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"], params["modifier"]])
    mutated = True
    try:
        baked = _bake_modifier(scene_obj, target, modifier_res.block, modifier_res.ref)
        target_commit = revisions.commit_change(target.ref, ["modifiers", "data"], scene=scene_obj)
        new_target_ref = target_commit["target"]
        observation = observe.observe(new_target_ref, "evaluated", scene=scene_obj)
        operator_observation = _operator_observation(observation, new_target_ref)
        return {
            "ok": True,
            "committed": True,
            "targets": [dict(params["target"]), dict(params["modifier"])],
            "affected": [dict(new_target_ref), dict(modifier_res.ref)],
            "persistence": "bake",
            "observations": [operator_observation],
            "artifacts": _artifact(operator_observation),
            "failure": None,
            "modifier": None,
            "baked_modifier": modifier_res.ref,
            "baked_mesh": baked["mesh_ref"],
            "stack": _stack_entries(target.block, scene_obj),
            "intent": intents.build_edit_intent(op, args),
            "plan": plan,
        }
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=[params["target"], params["modifier"]], mutated=mutated)
    except Exception as error:
        return _failure_for(
            op,
            resources.ModelingError("unsupported", str(error)),
            targets=[params["target"], params["modifier"]],
            mutated=mutated,
        )


def _boolean_precheck(scene_obj, params, consuming):
    target = _resolve_target(params, scene_obj)
    cutter = resources.resolve(params["cutter"], scene=scene_obj, check_revision=True)
    if cutter.ref["kind"] != "object":
        raise resources.ModelingError("invalid_params", "cutter must be an object resource")
    cutter_data = getattr(cutter.block, "data", None)
    if cutter_data is None or getattr(cutter_data, "id_type", None) != "MESH":
        raise resources.ModelingError("unsupported", "cutter object has no mesh geometry")
    if cutter.ref["id"] == target.ref["id"]:
        raise resources.ModelingError("invalid_params", "cutter must differ from target")
    if params["persistence"] == "bake" and len(target.block.modifiers) > 0:
        raise resources.ModelingError(
            "modeling_invalid_order",
            "baked boolean add requires an empty modifier stack",
        )
    if consuming and _cutter_reference_in_use(scene_obj, cutter.block):
        raise resources.ModelingError(
            "scope_conflict",
            "cutter is still referenced by other modifiers or children",
        )
    return target, cutter


def _boolean_success(
    scene_obj, op, args, params, plan, target, cutter, consuming,
    consumed_ref, baked_modifier, kept_modifier,
):
    changed_fields = ["modifiers", "data"] if params["persistence"] == "bake" else ["modifiers"]
    target_commit = revisions.commit_change(target.ref, changed_fields, scene=scene_obj)
    new_target_ref = target_commit["target"]
    observation = observe.observe(new_target_ref, "evaluated", scene=scene_obj)
    operator_observation = _operator_observation(observation, new_target_ref)
    affected = [dict(new_target_ref)]
    if consumed_ref is not None:
        affected.append(dict(consumed_ref))
    return {
        "ok": True,
        "committed": True,
        "targets": [dict(params["target"]), dict(params["cutter"])],
        "affected": affected,
        "persistence": params["persistence"],
        "observations": [operator_observation],
        "artifacts": _artifact(operator_observation),
        "failure": None,
        "modifier": kept_modifier,
        "baked_modifier": baked_modifier,
        "cutter": dict(cutter.ref),
        "consumed_cutter": consumed_ref,
        "consume_cutter": consuming,
        "operation": params["operation"],
        "stack": _stack_entries(target.block, scene_obj),
        "intent": intents.build_edit_intent(op, args),
        "plan": plan,
    }


def handle_boolean_add(args, context=None, *, scene=None):
    op = intents.BOOLEAN_ADD
    try:
        params = intents.validate_action_args(op, args)
        intents.validate_trusted_context(op, params, context)
        plan = intents.build_write_plan(op, args, context)
    except resources.ModelingError as error:
        return _failure_for(op, error)
    scene_obj = resources._scene(scene)
    consuming = params["consume_cutter"] is True
    requested_targets = [params["target"], params["cutter"]]
    try:
        target, cutter = _boolean_precheck(scene_obj, params, consuming)
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets)
    mutated = False
    try:
        ob = target.block
        modifier = ob.modifiers.new("Boolean", "BOOLEAN")
        mutated = True
        modifier.operation = boolean_operation_to_blender(params["operation"])
        modifier.object = cutter.block
        try:
            modifier.solver = BOOLEAN_SOLVER
        except AttributeError:
            pass
        modifier_ref = resources.adopt_modifier(ob, modifier, scene=scene_obj)
        consumed_ref = None
        baked_modifier = None
        kept_modifier = modifier_ref
        if params["persistence"] == "bake":
            _bake_modifier(scene_obj, target, modifier, modifier_ref)
            baked_modifier = modifier_ref
            kept_modifier = None
            if consuming:
                consumed_ref = resources.delete(cutter.ref, scene=scene_obj)
        return _boolean_success(
            scene_obj, op, args, params, plan, target, cutter, consuming,
            consumed_ref, baked_modifier, kept_modifier,
        )
    except resources.ModelingError as error:
        return _failure_for(op, error, targets=requested_targets, mutated=mutated)
    except Exception as error:
        return _failure_for(
            op,
            resources.ModelingError("unsupported", str(error)),
            targets=requested_targets,
            mutated=mutated,
        )


P_ACTION_HANDLERS = {
    intents.MODIFIER_LIST: handle_modifier_list,
    intents.BEVEL_ADD: handle_bevel_add,
    intents.BEVEL_SET: handle_bevel_set,
    intents.MODIFIER_MOVE: handle_modifier_move,
    intents.MODIFIER_ENABLE: handle_modifier_enable,
    intents.MODIFIER_REMOVE: handle_modifier_remove,
    intents.MODIFIER_BAKE: handle_modifier_bake,
    intents.BOOLEAN_ADD: handle_boolean_add,
}


def dispatch(op, args, context=None, *, scene=None):
    """Dispatch a modeling modifier action to its P handler; unknown ops fail closed."""
    handler = P_ACTION_HANDLERS.get(op)
    if handler is None:
        return _failure("unsupported", detail="unknown modeling action")
    return handler(args, context, scene=scene)


from . import effects as _effects  # noqa: E402

dispatch_effect = _effects.dispatch
