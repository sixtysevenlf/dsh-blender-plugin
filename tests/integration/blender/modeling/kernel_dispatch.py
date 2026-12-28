# -*- coding: utf-8 -*-
"""Real Blender 4.2.23 checks for fixed modeling action dispatch, binding and receipt-safe domains."""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.generated import registry  # noqa: E402
from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch  # noqa: E402

DECLARED = {op: set(row["errors"]) for op, row in registry.MODELING_ACTIONS.items()}
CALLER_SECRET = "agent-secret-real"
SESSION_SECRET = "session-secret-real"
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
OBS_KEYS = {"target", "view", "revisions", "digest", "coverage", "data"}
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
    resources.adopt(mesh, "mesh")
    ref = resources.adopt(ob, "object")
    return ob, mesh, ref


def read_context(role="main"):
    return {
        "caller": {"id": CALLER_SECRET, "role": role},
        "session": {"id": SESSION_SECRET, "active": True, "authorized": True},
    }


def write_context(role="main", scope=None, session_fact=None):
    session = (
        {"id": SESSION_SECRET, "active": True, "authorized": True}
        if session_fact is None
        else session_fact
    )
    return {
        "caller": {"id": CALLER_SECRET, "role": role},
        "session": session,
        "scope": EXCLUSIVE if scope is None else scope,
    }


def json_safe(result):
    text = json.dumps(result, allow_nan=False, ensure_ascii=False)
    for secret in (CALLER_SECRET, SESSION_SECRET):
        assert secret not in text, "trusted context leaked into domain result"
    assert len(text) < 8000, "domain result stdout is too large"
    return text


def expect_failure(result, op, code):
    json_safe(result)
    assert result["ok"] is False, (op, result)
    assert result["committed"] is False, (op, result)
    assert result["complete"] is False, (op, result)
    assert result["affected"] == [], (op, result)
    assert result["failure"]["code"] == code, (op, code, result["failure"])
    if op in DECLARED:
        assert result["failure"]["code"] in DECLARED[op], (op, result["failure"])
    return result


def assert_compact_observation(observation, expected_counts=None):
    assert set(observation) == OBS_KEYS, observation
    target = observation["target"]
    assert observation["view"] in ("base", "evaluated")
    assert observation["coverage"] in ("complete", "partial", "unavailable")
    digest = observation["digest"]
    assert isinstance(digest, str) and len(digest) == 64 and digest == digest.lower()
    revisions = observation["revisions"]
    assert revisions.get(target["id"]) == target["revision"], (revisions, target)
    assert all(isinstance(v, int) and not isinstance(v, bool) and v >= 1 for v in revisions.values())
    data = observation["data"]
    for key in LARGE_KEYS:
        assert key not in data, "large geometry leaked: " + key
    assert isinstance(data.get("counts"), dict)
    assert isinstance(data["counts"].get("vertices"), int)
    if expected_counts:
        for key, value in expected_counts.items():
            assert data["counts"].get(key) == value, (key, data["counts"], expected_counts)


def assert_success(result, op, *, persistence=None, committed=True, complete=True):
    json_safe(result)
    assert result["ok"] is True, (op, result)
    assert result["committed"] is committed, (op, result)
    assert result["complete"] is complete, (op, result)
    assert result["failure"] is None, (op, result["failure"])
    assert result["persistence"] == persistence, (op, persistence, result["persistence"])
    assert isinstance(result["targets"], list) and result["targets"], (op, result)
    assert isinstance(result["affected"], list), (op, result)
    assert isinstance(result["observations"], list), (op, result)
    assert isinstance(result["artifacts"], list), (op, result)
    for observation in result["observations"]:
        assert_compact_observation(observation)
    return result


def user_snapshot(ob, mesh):
    return {
        "name": ob.name,
        "mesh_name": mesh.name,
        "location": list(ob.location),
        "scale": list(ob.scale),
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


def read_does_not_adopt_or_mutate():
    reset()
    ob, mesh, obj_ref = managed_cube("Read")
    ob["user_tag"] = "keep"
    mesh["mesh_tag"] = "keep"
    ob.location.x = 0.25
    raw_mesh = cube_mesh("RawMesh")
    raw_ob = link_object("RawObject", raw_mesh)
    raw_ob["user_tag"] = "raw-keep"
    raw_mesh["mesh_tag"] = "raw-keep"
    raw_ref = resources.make_ref(resources.new_resource_id(), "object", 1, 0)
    before_user = user_snapshot(ob, mesh)
    before_raw = user_snapshot(raw_ob, raw_mesh)
    before_counts = (len(bpy.data.objects), len(bpy.data.meshes))
    before_index = bpy.context.scene.get(resources.INDEX_NAMESPACE)
    before_scene = dict(bpy.context.scene.items())
    with dispatch.bound_call(read_context(role="sub")):
        observed = dispatch.execute(
            "modeling_observe", {"targets": [obj_ref], "view": "base"}
        )
        listed = dispatch.execute("modeling_modifier_list", {"target": obj_ref})
        missing_obs = dispatch.execute(
            "modeling_observe", {"targets": [raw_ref], "view": "base"}
        )
        missing_list = dispatch.execute("modeling_modifier_list", {"target": raw_ref})
        unknown = dispatch.execute("modeling_unknown", {})
        host_op = dispatch.execute("modeling_task_read", {})
    assert_success(observed, "modeling_observe", committed=False, complete=True)
    assert observed["targets"] == [obj_ref] and observed["affected"] == []
    assert_compact_observation(
        observed["observations"][0], {"vertices": 8, "edges": 12, "faces": 6}
    )
    assert observed["observations"][0]["view"] == "base"
    assert observed["observations"][0]["coverage"] == "complete"
    assert observed["artifacts"][0]["reference"] == observed["observations"][0]["digest"]
    assert_success(listed, "modeling_modifier_list", committed=False, complete=True)
    assert listed["targets"] == [obj_ref] and listed["affected"] == []
    assert listed["stack"] == [] and listed["count"] == 0
    expect_failure(missing_obs, "modeling_observe", "modeling_resource_missing")
    expect_failure(missing_list, "modeling_modifier_list", "modeling_resource_missing")
    expect_failure(unknown, "modeling_unknown", "unsupported")
    expect_failure(host_op, "modeling_task_read", "unsupported")
    assert user_snapshot(ob, mesh) == before_user
    assert user_snapshot(raw_ob, raw_mesh) == before_raw
    assert (len(bpy.data.objects), len(bpy.data.meshes)) == before_counts
    assert bpy.context.scene.get(resources.INDEX_NAMESPACE) == before_index
    assert dict(bpy.context.scene.items()) == before_scene
    assert raw_ob.get(resources.NAMESPACE) is None
    assert raw_mesh.get(resources.NAMESPACE) is None
    assert raw_ob.get(resources.NAMESPACE_QUARANTINE) is None
    assert resources._load_index(bpy.context.scene).entry(raw_ref["id"]) is None
    assert resources.resolve(obj_ref).ref == obj_ref
    assert dispatch.execute(
        "modeling_modifier_list", {"target": obj_ref}
    )["failure"]["code"] == "caller_identity_required"
    with dispatch.bound_call(write_context()):
        scoped_read = dispatch.execute(
            "modeling_observe", {"targets": [obj_ref], "view": "base"}
        )
    expect_failure(scoped_read, "modeling_observe", "scope_forbidden")
    assert user_snapshot(ob, mesh) == before_user
    return {"observed": True, "no_adopt": True, "user_data_unchanged": True}


def write_scope_and_input_rejections():
    reset()
    ob, mesh, obj_ref = managed_cube("Reject")
    before = user_snapshot(ob, mesh)
    args = {
        "target": obj_ref,
        "width_mm": 100.0,
        "segments": 2,
        "angle_deg": 30.0,
        "persistence": "keep_live",
    }
    with dispatch.bound_call(read_context()):
        denied = dispatch.execute("modeling_bevel_add", args)
    expect_failure(denied, "modeling_bevel_add", "scope_forbidden")
    for bad_scope in (
        {"id": "other-scope", "kind": "exclusive"},
        {"id": SESSION_SECRET, "kind": "resources"},
    ):
        with dispatch.bound_call(write_context(scope=bad_scope)):
            rejected = dispatch.execute("modeling_bevel_add", args)
        expect_failure(rejected, "modeling_bevel_add", "scope_forbidden")
    with dispatch.bound_call(
        write_context(session_fact={"id": SESSION_SECRET, "active": False, "authorized": True})
    ):
        inactive = dispatch.execute("modeling_bevel_add", args)
    expect_failure(inactive, "modeling_bevel_add", "session_not_ready")
    with dispatch.bound_call(
        write_context(session_fact={"id": SESSION_SECRET, "active": True, "authorized": False})
    ):
        unauthorized = dispatch.execute("modeling_bevel_add", args)
    expect_failure(unauthorized, "modeling_bevel_add", "scope_forbidden")
    with dispatch.bound_call(write_context()):
        invalid = dispatch.execute("modeling_bevel_add", {**args, "width_mm": 0})
        self_report = dispatch.execute(
            "modeling_bevel_add", {**args, "scope": EXCLUSIVE, "checkpoint": None}
        )
        unknown = dispatch.execute("modeling_unknown", {})
    expect_failure(invalid, "modeling_bevel_add", "invalid_params")
    expect_failure(self_report, "modeling_bevel_add", "invalid_params")
    expect_failure(unknown, "modeling_unknown", "unsupported")
    assert user_snapshot(ob, mesh) == before
    assert resources.resolve(obj_ref).ref == obj_ref
    return {"rejected_before_write": True}


def live_write_readback_bake_and_stack():
    reset()
    ob, mesh, obj_ref = managed_cube("Write")
    with dispatch.bound_call(write_context()):
        added = dispatch.execute(
            "modeling_bevel_add",
            {
                "target": obj_ref,
                "width_mm": 100.0,
                "segments": 2,
                "angle_deg": 30.0,
                "persistence": "keep_live",
            },
        )
    assert_success(added, "modeling_bevel_add", persistence="keep_live")
    assert added["targets"] == [obj_ref]
    new_ref = added["affected"][0]
    modifier_ref = added["modifier"] if "modifier" in added else added["modifier"]
    assert new_ref["id"] == obj_ref["id"] and new_ref["revision"] > obj_ref["revision"]
    assert modifier_ref["kind"] == "modifier"
    assert_compact_observation(
        added["observations"][0], {"vertices": 56, "faces": 54}
    )
    digest = added["observations"][0]["digest"]
    with dispatch.bound_call(read_context()):
        observed = dispatch.execute(
            "modeling_observe", {"targets": [new_ref], "view": "evaluated"}
        )
        listed = dispatch.execute("modeling_modifier_list", {"target": new_ref})
    assert_success(observed, "modeling_observe", committed=False, complete=True)
    assert_compact_observation(
        observed["observations"][0], {"vertices": 56, "faces": 54}
    )
    assert observed["observations"][0]["digest"] == digest
    assert_success(listed, "modeling_modifier_list", committed=False, complete=True)
    assert len(listed["stack"]) == 1 and listed["stack"][0]["modifier"] == modifier_ref
    with dispatch.bound_call(write_context()):
        changed = dispatch.execute(
            "modeling_bevel_set",
            {"target": new_ref, "modifier": modifier_ref, "width_mm": 200.0},
        )
    assert_success(changed, "modeling_bevel_set", persistence=None)
    assert changed["affected"][0]["revision"] > new_ref["revision"]
    changed_ref = changed["affected"][0]
    changed_modifier_ref = changed["affected"][1]
    with dispatch.bound_call(write_context()):
        baked = dispatch.execute(
            "modeling_modifier_bake",
            {"target": changed_ref, "modifier": changed_modifier_ref, "persistence": "bake"},
        )
    assert_success(baked, "modeling_modifier_bake", persistence="bake")
    assert baked["baked_modifier"] == changed_modifier_ref and baked["modifier"] is None
    baked_ref = baked["affected"][0]
    assert baked_ref["revision"] > changed_ref["revision"]
    assert_compact_observation(
        baked["observations"][0], {"vertices": 56, "faces": 54}
    )
    try:
        resources.resolve(changed_modifier_ref)
    except resources.ModelingError as error:
        assert error.code == "modeling_resource_missing"
    else:
        raise AssertionError("baked modifier still resolves")
    with dispatch.bound_call(read_context()):
        base_after = dispatch.execute(
            "modeling_observe", {"targets": [baked_ref], "view": "base"}
        )
    assert_success(base_after, "modeling_observe", committed=False, complete=True)
    assert_compact_observation(
        base_after["observations"][0], {"vertices": 56, "faces": 54}
    )
    return {"beveled": True, "read_after_write": True, "baked": True}


def stack_move_enable_remove_and_boolean():
    reset()
    ob, mesh, obj_ref = managed_cube("Stack")
    with dispatch.bound_call(write_context()):
        first = dispatch.execute(
            "modeling_bevel_add",
            {
                "target": obj_ref,
                "width_mm": 100.0,
                "segments": 2,
                "angle_deg": 30.0,
                "persistence": "keep_live",
            },
        )
        ref1 = first["affected"][0]
        mod1 = first["modifier"]
        second = dispatch.execute(
            "modeling_bevel_add",
            {
                "target": ref1,
                "width_mm": 50.0,
                "segments": 1,
                "angle_deg": 30.0,
                "persistence": "keep_live",
            },
        )
        ref2 = second["affected"][0]
        mod2 = second["modifier"]
    with dispatch.bound_call(read_context()):
        listed = dispatch.execute("modeling_modifier_list", {"target": ref2})
    assert [item["modifier"] for item in listed["stack"]] == [mod1, mod2]
    with dispatch.bound_call(write_context()):
        moved = dispatch.execute(
            "modeling_modifier_move",
            {"target": ref2, "modifier": mod2, "index": 0},
        )
        ref3 = moved["affected"][0]
        mod2 = moved["affected"][1]
        disabled = dispatch.execute(
            "modeling_modifier_enable",
            {"target": ref3, "modifier": mod2, "enabled": False},
        )
        ref4 = disabled["affected"][0]
        mod2 = disabled["affected"][1]
        removed = dispatch.execute(
            "modeling_modifier_remove", {"target": ref4, "modifier": mod2}
        )
    assert_success(first, "modeling_bevel_add", persistence="keep_live")
    assert_success(second, "modeling_bevel_add", persistence="keep_live")
    assert_success(moved, "modeling_modifier_move", persistence=None)
    assert_success(disabled, "modeling_modifier_enable", persistence=None)
    assert_success(removed, "modeling_modifier_remove", persistence=None)
    assert removed["modifier"] is None and removed["removed_modifier"] == mod2
    assert [item["modifier"] for item in removed["stack"]] == [mod1]

    reset()
    target_ob, target_mesh, target_ref = managed_cube("BoolTarget")
    cutter_ob, cutter_mesh, cutter_ref = managed_cube("BoolCutter", offset=0.5)
    before_target = user_snapshot(target_ob, target_mesh)
    with dispatch.bound_call(write_context()):
        denied = dispatch.execute(
            "modeling_boolean_add",
            {
                "target": target_ref,
                "cutter": cutter_ref,
                "operation": "difference",
                "persistence": "bake",
                "consume_cutter": True,
            },
        )
    expect_failure(denied, "modeling_boolean_add", "unsupported")
    assert user_snapshot(target_ob, target_mesh) == before_target
    assert resources.resolve(target_ref).ref == target_ref
    assert resources.resolve(cutter_ref).ref == cutter_ref
    with dispatch.bound_call(write_context()):
        boolean = dispatch.execute(
            "modeling_boolean_add",
            {
                "target": target_ref,
                "cutter": cutter_ref,
                "operation": "difference",
                "persistence": "keep_live",
            },
        )
    assert_success(boolean, "modeling_boolean_add", persistence="keep_live")
    assert boolean["targets"] == [target_ref, cutter_ref]
    assert boolean["affected"][0]["id"] == target_ref["id"]
    assert all(entry["id"] != cutter_ref["id"] for entry in boolean["affected"])
    assert_compact_observation(boolean["observations"][0])
    assert resources.resolve(cutter_ref).ref == cutter_ref
    return {"stack_ops": True, "boolean_live": True, "consume_rejected": True}


def context_lifecycle_and_exception_cleanup():
    reset()
    ob, mesh, obj_ref = managed_cube("Context")
    with dispatch.bound_call(read_context()):
        try:
            with dispatch.bound_call(write_context()):
                raise AssertionError("nested bound call must be rejected")
        except resources.ModelingError as error:
            assert error.code == "scope_forbidden"
        listed = dispatch.execute("modeling_modifier_list", {"target": obj_ref})
    assert_success(listed, "modeling_modifier_list", committed=False, complete=True)
    try:
        with dispatch.bound_call(read_context()):
            raise RuntimeError("boom")
    except RuntimeError:
        pass
    after = dispatch.execute("modeling_modifier_list", {"target": obj_ref})
    expect_failure(after, "modeling_modifier_list", "caller_identity_required")
    return {"nested_rejected": True, "exception_cleared": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "read_does_not_adopt_or_mutate": read_does_not_adopt_or_mutate,
        "write_scope_and_input_rejections": write_scope_and_input_rejections,
        "live_write_readback_bake_and_stack": live_write_readback_bake_and_stack,
        "stack_move_enable_remove_and_boolean": stack_move_enable_remove_and_boolean,
        "context_lifecycle_and_exception_cleanup": context_lifecycle_and_exception_cleanup,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print(
            "KERNEL_DISPATCH_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True),
            flush=True,
        )
    print("KERNEL_DISPATCH " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
