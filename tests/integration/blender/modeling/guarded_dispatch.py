# -*- coding: utf-8 -*-
"""Real Blender 4.2.23 guarded formal modeling writes, checkpoints, compensation and taint."""

import json
import os
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import (  # noqa: E402
    intents,
    modifier_stack,
    observe,
    recovery,
    resources,
    revisions,
    writesets,
)
from dsh_blender_runtime.modeling.actions import dispatch, guarded_write  # noqa: E402

CALLER_SECRET = "guarded-agent-secret"
SESSION_SECRET = "guarded-session-secret"
EXCLUSIVE = {"id": SESSION_SECRET, "kind": "exclusive"}
CUBE_VERTS = [
    (0.0, 0.0, 0.0),
    (1.0, 0.0, 0.0),
    (1.0, 1.0, 0.0),
    (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0),
    (1.0, 0.0, 1.0),
    (1.0, 1.0, 1.0),
    (0.0, 1.0, 1.0),
]
CUBE_FACES = [
    (0, 3, 2, 1),
    (4, 5, 6, 7),
    (0, 1, 5, 4),
    (1, 2, 6, 5),
    (2, 3, 7, 6),
    (3, 0, 4, 7),
]
LARGE_KEYS = ("vertices", "edges", "faces", "material_indices", "normals")


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def cube_mesh(name):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(CUBE_VERTS, [], CUBE_FACES)
    mesh.update()
    return mesh


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def managed_cube(prefix, offset=None):
    mesh = cube_mesh(prefix + "Mesh")
    ob = link_object(prefix + "Object", mesh)
    if offset is not None:
        ob.location.x = offset
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    return ob, mesh, obj_ref, mesh_ref


def read_context(role="main"):
    return {
        "caller": {"id": CALLER_SECRET, "role": role},
        "session": {"id": SESSION_SECRET, "active": True, "authorized": True},
    }


def write_context(role="main", scope=None, authorized=True, active=True):
    return {
        "caller": {"id": CALLER_SECRET, "role": role},
        "session": {"id": SESSION_SECRET, "active": active, "authorized": authorized},
        "scope": EXCLUSIVE if scope is None else scope,
    }


def bevel_args(target, persistence="keep_live", width=100.0, segments=2):
    return {
        "target": target,
        "width_mm": width,
        "segments": segments,
        "angle_deg": 30.0,
        "persistence": persistence,
    }


def backup_blocks():
    return [block for block in bpy.data.meshes if block.get(resources.CHECKPOINT_NAMESPACE)]


def expect_failure(result, op, code):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, (op, result)
    assert result["committed"] is False, (op, result)
    assert result["complete"] is False, (op, result)
    assert result["failure"]["code"] == code, (op, code, result["failure"])
    return result


def expect_success(result, op, persistence=None):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True, (op, result)
    assert result["committed"] is True, (op, result)
    assert result["complete"] is True, (op, result)
    assert result["failure"] is None, (op, result["failure"])
    assert result["persistence"] == persistence, (op, persistence, result["persistence"])
    assert result["targets"], (op, result)
    assert result["affected"], (op, result)
    assert result["observations"], (op, result)
    observation = result["observations"][0]
    for key in LARGE_KEYS:
        assert key not in observation["data"], key
    assert "counts" in observation["data"]
    return result


def assert_clean(scene):
    assert resources.list_checkpoints(scene=scene) == []
    assert backup_blocks() == []
    state = recovery.list_recovery_states(scene=scene)
    assert state["status"] == "clean", state
    assert state["checkpoints"] == [], state
    assert state["tainted"] == [], state


def user_snapshot(ob, mesh):
    return {
        "name": ob.name,
        "mesh_name": mesh.name,
        "location": list(ob.location),
        "custom": dict(ob.items()),
        "mesh_custom": dict(mesh.items()),
        "vertices": [tuple(round(c, 6) for c in vertex.co) for vertex in mesh.vertices],
        "polygons": [tuple(polygon.vertices) for polygon in mesh.polygons],
        "materials": [material.name if material else None for material in mesh.materials],
        "modifiers": [
            (modifier.name, modifier.type, bool(getattr(modifier, "show_viewport", True)))
            for modifier in ob.modifiers
        ],
    }


def read_and_prewrite_rejections_do_not_pollute():
    reset()
    scene = bpy.context.scene
    target_ob, target_mesh, target_ref, target_mesh_ref = managed_cube("GuardTarget")
    target_ob["user_tag"] = "keep"
    target_mesh["mesh_tag"] = "keep"
    target_ob.location.x = 0.25
    unrelated_ob, unrelated_mesh, unrelated_ref, _ = managed_cube("Unrelated")
    unrelated_ob["user_tag"] = "other"
    cutter_ob, cutter_mesh, cutter_ref, _ = managed_cube("GuardCutter", offset=0.5)
    before_target = user_snapshot(target_ob, target_mesh)
    before_unrelated = user_snapshot(unrelated_ob, unrelated_mesh)
    before_cutter = user_snapshot(cutter_ob, cutter_mesh)
    before_recovery = scene.get(recovery.RECOVERY_NAMESPACE)
    with dispatch.bound_call(read_context(role="sub")):
        observed = dispatch.execute(
            "modeling_observe", {"targets": [target_ref], "view": "base"}
        )
        listed = dispatch.execute("modeling_modifier_list", {"target": target_ref})
    assert observed["ok"] is True and observed["committed"] is False
    assert listed["ok"] is True and listed["committed"] is False
    assert user_snapshot(target_ob, target_mesh) == before_target
    assert user_snapshot(unrelated_ob, unrelated_mesh) == before_unrelated
    assert user_snapshot(cutter_ob, cutter_mesh) == before_cutter
    assert scene.get(recovery.RECOVERY_NAMESPACE) == before_recovery
    assert_clean(scene)

    with dispatch.bound_call(read_context()):
        denied = dispatch.execute("modeling_bevel_add", bevel_args(target_ref))
    expect_failure(denied, "modeling_bevel_add", "scope_forbidden")
    with dispatch.bound_call(write_context(scope={"id": "wrong", "kind": "exclusive"})):
        wrong_scope = dispatch.execute("modeling_bevel_add", bevel_args(target_ref))
    expect_failure(wrong_scope, "modeling_bevel_add", "scope_forbidden")
    with dispatch.bound_call(write_context()):
        pass
    expired = dispatch.execute("modeling_bevel_add", bevel_args(target_ref))
    expect_failure(expired, "modeling_bevel_add", "caller_identity_required")
    with dispatch.bound_call(write_context()):
        consume = dispatch.execute(
            "modeling_boolean_add",
            {
                "target": target_ref,
                "cutter": cutter_ref,
                "operation": "difference",
                "persistence": "bake",
                "consume_cutter": True,
            },
        )
    expect_failure(consume, "modeling_boolean_add", "unsupported")
    unknown_ref = resources.make_ref(resources.new_resource_id(), "object", 1, 0)
    with dispatch.bound_call(write_context()):
        missing = dispatch.execute("modeling_bevel_add", bevel_args(unknown_ref))
    expect_failure(missing, "modeling_bevel_add", "modeling_resource_missing")
    assert user_snapshot(target_ob, target_mesh) == before_target
    assert user_snapshot(unrelated_ob, unrelated_mesh) == before_unrelated
    assert user_snapshot(cutter_ob, cutter_mesh) == before_cutter
    assert resources.resolve(cutter_ref, scene=scene).ref == cutter_ref
    assert_clean(scene)

    target_ob.location.x = 0.75
    current_ref = revisions.commit_change(target_ref, ["location"], scene=scene)["target"]
    after_commit = user_snapshot(target_ob, target_mesh)
    with dispatch.bound_call(write_context()):
        stale = dispatch.execute("modeling_bevel_add", bevel_args(target_ref))
    expect_failure(stale, "modeling_bevel_add", "modeling_revision_conflict")
    assert user_snapshot(target_ob, target_mesh) == after_commit
    assert resources.resolve(current_ref, scene=scene).ref == current_ref
    assert_clean(scene)

    plan = writesets.derive_write_plan(intents.BEVEL_ADD, bevel_args(current_ref), scene=scene)
    held = guarded_write._COORDINATOR.acquire({"id": "other-actor", "role": "main"}, plan)
    assert held["ok"] is True
    try:
        with dispatch.bound_call(write_context()):
            conflict = dispatch.execute("modeling_bevel_add", bevel_args(current_ref))
    finally:
        guarded_write._COORDINATOR.release(held["token"])
    expect_failure(conflict, "modeling_bevel_add", "scope_conflict")
    assert user_snapshot(target_ob, target_mesh) == after_commit
    assert resources.resolve(current_ref, scene=scene).ref == current_ref
    assert_clean(scene)
    return {"read_clean": True, "rejections_clean": True, "conflict_clean": True}


def seven_writes_leave_no_checkpoints_and_preserve_other_data():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = managed_cube("Seven")
    ob["user_tag"] = "keep"
    mesh["mesh_tag"] = "keep"
    other_ob, other_mesh, other_ref, _ = managed_cube("Other")
    other_ob["user_tag"] = "other"
    before_other = user_snapshot(other_ob, other_mesh)
    before_other_ref = other_ref
    with dispatch.bound_call(write_context()):
        added = dispatch.execute("modeling_bevel_add", bevel_args(obj_ref, width=100.0, segments=2))
        assert_success_first = expect_success(added, "modeling_bevel_add", "keep_live")
        obj_ref = assert_success_first["affected"][0]
        modifier_ref = assert_success_first["modifier"]
        assert_clean(scene)
        changed = dispatch.execute(
            "modeling_bevel_set", {"target": obj_ref, "modifier": modifier_ref, "width_mm": 150.0}
        )
        expect_success(changed, "modeling_bevel_set", None)
        obj_ref, modifier_ref = changed["affected"][0], changed["affected"][1]
        assert_clean(scene)
        second = dispatch.execute(
            "modeling_bevel_add", bevel_args(obj_ref, width=50.0, segments=1)
        )
        expect_success(second, "modeling_bevel_add", "keep_live")
        obj_ref, second_ref = second["affected"][0], second["modifier"]
        assert_clean(scene)
        moved = dispatch.execute(
            "modeling_modifier_move", {"target": obj_ref, "modifier": second_ref, "index": 0}
        )
        expect_success(moved, "modeling_modifier_move", None)
        obj_ref, second_ref = moved["affected"][0], moved["affected"][1]
        assert_clean(scene)
        disabled = dispatch.execute(
            "modeling_modifier_enable",
            {"target": obj_ref, "modifier": second_ref, "enabled": False},
        )
        expect_success(disabled, "modeling_modifier_enable", None)
        obj_ref, second_ref = disabled["affected"][0], disabled["affected"][1]
        assert_clean(scene)
        removed = dispatch.execute(
            "modeling_modifier_remove", {"target": obj_ref, "modifier": second_ref}
        )
        expect_success(removed, "modeling_modifier_remove", None)
        obj_ref = removed["affected"][0]
        assert_clean(scene)
        baked = dispatch.execute(
            "modeling_modifier_bake",
            {"target": obj_ref, "modifier": modifier_ref, "persistence": "bake"},
        )
        expect_success(baked, "modeling_modifier_bake", "bake")
        obj_ref = baked["affected"][0]
        assert_clean(scene)
        cutter_ob, cutter_mesh, cutter_ref, _ = managed_cube("Cutter", offset=0.5)
        boolean = dispatch.execute(
            "modeling_boolean_add",
            {
                "target": obj_ref,
                "cutter": cutter_ref,
                "operation": "difference",
                "persistence": "keep_live",
            },
        )
        expect_success(boolean, "modeling_boolean_add", "keep_live")
        obj_ref = boolean["affected"][0]
        assert_clean(scene)
        assert resources.resolve(cutter_ref, scene=scene).ref == cutter_ref
    with dispatch.bound_call(read_context()):
        base = dispatch.execute("modeling_observe", {"targets": [obj_ref], "view": "base"})
    assert base["ok"] is True and base["committed"] is False
    assert base["observations"][0]["data"]["counts"]["vertices"] == 56
    assert base["observations"][0]["data"]["counts"]["faces"] == 54
    assert ob.get("user_tag") == "keep"
    assert user_snapshot(other_ob, other_mesh) == before_other
    assert resources.resolve(before_other_ref, scene=scene).ref == before_other_ref
    assert_clean(scene)
    return {"seven_writes": True, "baked_faces": 54, "other_unchanged": True}


def bake_variants_success_and_cleanup():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = managed_cube("BakeAdd")
    with dispatch.bound_call(write_context()):
        baked = dispatch.execute("modeling_bevel_add", bevel_args(obj_ref, persistence="bake"))
    expect_success(baked, "modeling_bevel_add", "bake")
    baked_ref = baked["affected"][0]
    assert baked_ref["revision"] > obj_ref["revision"]
    assert_clean(scene)
    with dispatch.bound_call(read_context()):
        base = dispatch.execute("modeling_observe", {"targets": [baked_ref], "view": "base"})
    assert base["observations"][0]["data"]["counts"]["vertices"] == 56
    assert base["observations"][0]["data"]["counts"]["faces"] == 54

    reset()
    scene = bpy.context.scene
    target_ob, target_mesh, target_ref, _ = managed_cube("BoolBakeTarget")
    cutter_ob, cutter_mesh, cutter_ref, _ = managed_cube("BoolBakeCutter", offset=0.5)
    with dispatch.bound_call(write_context()):
        boolean = dispatch.execute(
            "modeling_boolean_add",
            {
                "target": target_ref,
                "cutter": cutter_ref,
                "operation": "difference",
                "persistence": "bake",
            },
        )
    expect_success(boolean, "modeling_boolean_add", "bake")
    assert_clean(scene)
    assert resources.resolve(cutter_ref, scene=scene).ref == cutter_ref
    return {"bevel_bake": True, "boolean_bake": True}


def partial_write_exception_compensates_and_restores_mesh():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = managed_cube("CompTarget")
    ob["user_tag"] = "keep"
    mesh["mesh_tag"] = "keep"
    other_ob, other_mesh, other_ref, _ = managed_cube("CompOther")
    other_ob["user_tag"] = "other"
    before_other = user_snapshot(other_ob, other_mesh)
    before_target = user_snapshot(ob, mesh)
    real_dispatch = modifier_stack.dispatch

    def injected_failure(op, args, context=None, *, scene=None):
        real_dispatch(op, args, context, scene=scene)
        raise RuntimeError("injected partial write failure")

    modifier_stack.dispatch = injected_failure
    try:
        with dispatch.bound_call(write_context()):
            result = dispatch.execute(
                "modeling_bevel_add", bevel_args(obj_ref, persistence="bake")
            )
    finally:
        modifier_stack.dispatch = real_dispatch
    expect_failure(result, "modeling_bevel_add", "modeling_recovery_required")
    assert result["failure"]["recovery"] == "compensated", result["failure"]
    assert result["failure"]["scene_changed"] is False, result["failure"]
    assert resources.resolve(obj_ref, scene=scene).ref == obj_ref
    assert resources.resolve(mesh_ref, scene=scene).ref == mesh_ref
    restored_mesh = bpy.data.meshes.get(before_target["mesh_name"])
    assert restored_mesh is not None
    assert user_snapshot(ob, restored_mesh) == before_target
    assert user_snapshot(other_ob, other_mesh) == before_other
    assert resources.resolve(other_ref, scene=scene).ref == other_ref
    assert_clean(scene)
    with dispatch.bound_call(read_context()):
        base = dispatch.execute("modeling_observe", {"targets": [obj_ref], "view": "base"})
    assert base["observations"][0]["data"]["counts"]["vertices"] == 8
    assert base["observations"][0]["data"]["counts"]["faces"] == 6
    with dispatch.bound_call(write_context()):
        recovered = dispatch.execute("modeling_bevel_add", bevel_args(obj_ref))
    expect_success(recovered, "modeling_bevel_add", "keep_live")
    assert_clean(scene)
    return {"compensated": True, "mesh_restored": True, "post_recovery_edit": True}


def compensation_failure_taints_and_survives_reopen():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = managed_cube("TaintTarget")
    ob["user_tag"] = "keep"
    real_dispatch = modifier_stack.dispatch

    def inject_backup_loss(op, args, context=None, *, scene=None):
        real_dispatch(op, args, context, scene=scene)
        for block in list(bpy.data.meshes):
            if block.get(resources.CHECKPOINT_NAMESPACE):
                bpy.data.meshes.remove(block)
        raise RuntimeError("injected backup loss")

    modifier_stack.dispatch = inject_backup_loss
    try:
        with dispatch.bound_call(write_context()):
            result = dispatch.execute(
                "modeling_bevel_add", bevel_args(obj_ref, persistence="bake")
            )
    finally:
        modifier_stack.dispatch = real_dispatch
    expect_failure(result, "modeling_bevel_add", "modeling_recovery_required")
    assert result["failure"]["recovery"] == "needs_recovery", result["failure"]
    assert result["failure"]["scene_changed"] is True, result["failure"]
    assert recovery.is_resource_tainted(obj_ref["id"], scene=scene) is True
    assert recovery.is_resource_tainted(mesh_ref["id"], scene=scene) is True
    listed = recovery.list_recovery_states(scene=scene)
    assert listed["status"] == "needs_recovery"
    try:
        observe.observe(obj_ref, "base", scene=scene)
    except resources.ModelingError as error:
        assert error.code == "modeling_recovery_required"
    else:
        raise AssertionError("tainted resource remained observable")
    with dispatch.bound_call(write_context()):
        blocked = dispatch.execute("modeling_bevel_add", bevel_args(obj_ref))
    expect_failure(blocked, "modeling_bevel_add", "modeling_recovery_required")

    path = os.path.join(os.getcwd(), "guarded_dispatch.blend")
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    resources.reset_session_cache()
    scene = bpy.context.scene
    reopened = recovery.list_recovery_states(scene=scene)
    assert reopened["status"] == "needs_recovery"
    assert obj_ref["id"] in reopened["tainted"]
    ob = bpy.data.objects.get("TaintTargetObject")
    assert ob is not None
    current_ref = resources.current_ref(ob, "object", scene=scene)
    with dispatch.bound_call(write_context()):
        reopened_blocked = dispatch.execute("modeling_bevel_add", bevel_args(current_ref))
    expect_failure(reopened_blocked, "modeling_bevel_add", "modeling_recovery_required")
    try:
        observe.observe(current_ref, "base", scene=scene)
    except resources.ModelingError as error:
        assert error.code == "modeling_recovery_required"
    else:
        raise AssertionError("reopened tainted resource remained observable")
    reset()
    return {"tainted": True, "needs_recovery": True, "reopen_blocked": True}


def taint_isolation_and_other_clean_write():
    reset()
    scene = bpy.context.scene
    a_ob, a_mesh, a_ref, _ = managed_cube("TaintA")
    b_ob, b_mesh, b_ref, _ = managed_cube("CleanB")
    a_ob["user_tag"] = "a-keep"
    b_ob["user_tag"] = "b-keep"
    before_a = user_snapshot(a_ob, a_mesh)
    before_b = user_snapshot(b_ob, b_mesh)
    scope_a = {"actor_id": "actor-a", "task_id": "task-a", "resources": [a_ref["id"]]}
    marked = recovery.mark_resource_needs_recovery(
        scope_a,
        [a_ref],
        reason="forced taint",
        failure_code="modeling_recovery_required",
        scene=scene,
    )
    assert marked["ok"] is False and marked["recovery"] == "needs_recovery"
    with dispatch.bound_call(write_context()):
        denied = dispatch.execute("modeling_bevel_add", bevel_args(a_ref))
    expect_failure(denied, "modeling_bevel_add", "modeling_recovery_required")
    assert user_snapshot(a_ob, a_mesh) == before_a
    with dispatch.bound_call(write_context()):
        allowed = dispatch.execute("modeling_bevel_add", bevel_args(b_ref))
    expect_success(allowed, "modeling_bevel_add", "keep_live")
    assert resources.list_checkpoints(scene=scene) == []
    assert backup_blocks() == []
    assert recovery.is_resource_tainted(a_ref["id"], scene=scene) is True
    assert recovery.is_resource_tainted(b_ref["id"], scene=scene) is False
    assert user_snapshot(a_ob, a_mesh) == before_a
    assert user_snapshot(b_ob, b_mesh)["custom"]["user_tag"] == "b-keep"
    reset()
    return {"taint_blocked": True, "other_write_clean": True, "taint_preserved": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "read_and_prewrite_rejections_do_not_pollute": read_and_prewrite_rejections_do_not_pollute,
        "seven_writes_leave_no_checkpoints_and_preserve_other_data": seven_writes_leave_no_checkpoints_and_preserve_other_data,
        "bake_variants_success_and_cleanup": bake_variants_success_and_cleanup,
        "partial_write_exception_compensates_and_restores_mesh": partial_write_exception_compensates_and_restores_mesh,
        "compensation_failure_taints_and_survives_reopen": compensation_failure_taints_and_survives_reopen,
        "taint_isolation_and_other_clean_write": taint_isolation_and_other_clean_write,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print(
            "GUARDED_DISPATCH_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True),
            flush=True,
        )
    print("GUARDED_DISPATCH " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
