# -*- coding: utf-8 -*-
"""Real Blender 4.2 smoke for public modeling help examples (8.9 / 1.32).

Runs only the public modeling entry points through dispatch.bound_call +
dispatch.execute on a fresh factory scene. It walks the documented help
example chain (box -> effect_add -> effect_set -> observe -> effect_bake),
checks that baking one effect preserves the remaining stack, and executes the
documented failure boundaries for real. It never depends on a user project.
"""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import recovery, resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch  # noqa: E402

SESSION = "catalog-help-smoke-session"
AGENT = "catalog-help-smoke-agent"
LARGE_KEYS = ("vertices", "edges", "faces", "material_indices", "normals")


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def read_context(role="main"):
    return {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": True, "authorized": True},
        "scope": None,
    }


def write_context(role="main", *, scope="exclusive", active=True, authorized=True):
    value = {"id": SESSION, "kind": "exclusive"} if scope == "exclusive" else scope
    return {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": active, "authorized": authorized},
        "scope": value,
    }


def call(op, value, context):
    with dispatch.bound_call(context):
        return dispatch.execute(op, value)


def assert_json(value):
    json.dumps(value, allow_nan=False)


def assert_success(result, op, *, persistence, committed=True):
    assert_json(result)
    assert result["ok"] is True and result["failure"] is None, (op, result)
    assert result["committed"] is committed, (op, result)
    assert result["complete"] is True, (op, result)
    assert result["persistence"] == persistence, (op, persistence, result["persistence"])
    return result


def assert_failure(result, op, code, *, recovery_state="rejected_before_write", scene_changed=False):
    assert_json(result)
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False, (op, result)
    assert result["failure"] == {
        "code": code,
        "scene_changed": scene_changed,
        "recovery": recovery_state,
    }, (op, result["failure"])
    assert result["affected"] == [] and result["observations"] == [] and result["artifacts"] == [], (op, result)
    return result


def counts(observation):
    for key in LARGE_KEYS:
        assert key not in observation["data"], key
    return observation["data"]["counts"]


def stack_types(result):
    return [entry["type"] for entry in result["stack"]]


def scene_snapshot():
    scene = bpy.context.scene
    return {
        "objects": sorted(ob.name for ob in scene.objects),
        "meshes": sorted(mesh.name for mesh in bpy.data.meshes),
        "modifiers": {
            ob.name: [(mod.name, mod.type) for mod in ob.modifiers] for ob in scene.objects
        },
    }


def observe(target_ref, view, context):
    return assert_success(
        call("modeling_observe", {"targets": [target_ref], "view": view}, context),
        "modeling_observe",
        persistence=None,
        committed=False,
    )


def help_example_chain():
    reset()
    assert recovery.list_recovery_states()["status"] == "clean"

    created = assert_success(
        call(
            "modeling_box_create",
            {
                "length_mm": 100.0,
                "width_mm": 100.0,
                "height_mm": 100.0,
                "x_mm": 0.0,
                "y_mm": 0.0,
                "z_mm": 0.0,
                "name": "HelpSmokeBox",
                "persistence": "bake",
            },
            write_context(),
        ),
        "modeling_box_create",
        persistence="bake",
    )
    object_ref = created["created"]["object"]
    mesh_ref = created["created"]["mesh"]
    assert object_ref["kind"] == "object" and object_ref["revision"] == 1
    assert mesh_ref["kind"] == "mesh" and mesh_ref["revision"] == 1
    assert created["affected"] == [object_ref, mesh_ref]
    assert created["targets"] == []
    box_obs = created["observations"][0]
    assert box_obs["view"] == "evaluated" and box_obs["coverage"] == "complete"
    assert counts(box_obs) == {
        "vertices": 8,
        "edges": 12,
        "faces": 6,
        "triangles": 12,
        "boundary_edges": 0,
        "loose_edges": 0,
        "objects": 1,
        "instances": 0,
    }, counts(box_obs)
    bounds = box_obs["data"]["bounds"]
    for key, expected in (
        ("min", [-0.05, -0.05, -0.05]),
        ("max", [0.05, 0.05, 0.05]),
        ("size", [0.1, 0.1, 0.1]),
    ):
        assert all(abs(actual - want) < 1e-6 for actual, want in zip(bounds[key], expected)), (
            key,
            bounds[key],
        )

    bevel_added = assert_success(
        call(
            "modeling_effect_add",
            {
                "target": object_ref,
                "effect": "bevel",
                "parameters": {"width_mm": 10.0, "segments": 2, "angle_deg": 30.0},
                "persistence": "keep_live",
            },
            write_context(),
        ),
        "modeling_effect_add",
        persistence="keep_live",
    )
    object_ref = bevel_added["affected"][0]
    bevel_ref = bevel_added["modifier"]
    assert object_ref["revision"] == 2 and bevel_ref["revision"] == 1
    assert bevel_ref["kind"] == "modifier"
    assert stack_types(bevel_added) == ["BEVEL"]
    bevel_only_obs = bevel_added["observations"][0]
    assert bevel_only_obs["view"] == "evaluated" and bevel_only_obs["coverage"] == "complete"
    assert counts(bevel_only_obs)["faces"] > 6
    base_live = observe(object_ref, "base", read_context())
    assert counts(base_live["observations"][0])["faces"] == 6

    changed = assert_success(
        call(
            "modeling_effect_set",
            {"target": object_ref, "modifier": bevel_ref, "parameters": {"width_mm": 20.0}},
            write_context(),
        ),
        "modeling_effect_set",
        persistence=None,
    )
    object_ref = changed["affected"][0]
    bevel_ref = changed["affected"][1]
    assert object_ref["revision"] == 3 and bevel_ref["revision"] == 2
    assert changed["changed"] == ["width_mm"], changed.get("changed")
    assert stack_types(changed) == ["BEVEL"]
    assert changed["observations"][0]["digest"] != bevel_only_obs["digest"]

    observed = observe(object_ref, "evaluated", read_context())
    assert observed["targets"] == [object_ref] and observed["affected"] == []
    assert observed["observations"][0]["digest"] == changed["observations"][0]["digest"]
    revisions = observed["observations"][0]["revisions"]
    assert revisions[object_ref["id"]] == object_ref["revision"]
    assert revisions[mesh_ref["id"]] == mesh_ref["revision"]
    assert revisions[bevel_ref["id"]] == bevel_ref["revision"]

    solidify_added = assert_success(
        call(
            "modeling_effect_add",
            {
                "target": object_ref,
                "effect": "solidify",
                "parameters": {"thickness_mm": 10.0},
                "persistence": "keep_live",
            },
            write_context(),
        ),
        "modeling_effect_add",
        persistence="keep_live",
    )
    object_ref = solidify_added["affected"][0]
    solidify_ref = solidify_added["modifier"]
    assert object_ref["revision"] == 4 and solidify_ref["revision"] == 1
    assert stack_types(solidify_added) == ["BEVEL", "SOLIDIFY"]
    two_stack_obs = solidify_added["observations"][0]
    assert counts(two_stack_obs)["faces"] > counts(observed["observations"][0])["faces"]

    baked = assert_success(
        call(
            "modeling_effect_bake",
            {"target": object_ref, "modifier": bevel_ref, "persistence": "bake"},
            write_context(),
        ),
        "modeling_effect_bake",
        persistence="bake",
    )
    object_ref = baked["affected"][0]
    assert object_ref["revision"] == 5
    assert baked["baked_modifier"] == bevel_ref and baked["modifier"] is None
    assert stack_types(baked) == ["SOLIDIFY"]
    assert baked["stack"][0]["modifier"] == solidify_ref
    assert baked["baked_mesh"]["kind"] == "mesh" and baked["baked_mesh"]["revision"] == 1
    assert baked["baked_mesh"]["id"] != mesh_ref["id"]
    assert counts(baked["observations"][0]) == counts(two_stack_obs)

    base_after = observe(object_ref, "base", read_context())
    assert counts(base_after["observations"][0])["faces"] == counts(observed["observations"][0])["faces"]
    assert base_after["observations"][0]["digest"] == observed["observations"][0]["digest"]
    assert resources.resolve(solidify_ref).ref == solidify_ref
    try:
        resources.resolve(bevel_ref)
    except resources.ModelingError as error:
        assert error.code == "modeling_resource_missing", error.code
    else:
        raise AssertionError("baked modifier reference remained resolvable")
    assert recovery.list_recovery_states()["status"] == "clean"
    return {
        "box_faces": counts(box_obs)["faces"],
        "bevel_add_faces": counts(bevel_only_obs)["faces"],
        "bevel_set_faces": counts(observed["observations"][0])["faces"],
        "two_stack_faces": counts(two_stack_obs)["faces"],
        "baked_faces": counts(baked["observations"][0])["faces"],
        "remaining_stack": stack_types(baked),
    }


def failure_boundaries():
    reset()
    created = assert_success(
        call(
            "modeling_box_create",
            {
                "length_mm": 50.0,
                "width_mm": 50.0,
                "height_mm": 50.0,
                "persistence": "bake",
            },
            write_context(),
        ),
        "modeling_box_create",
        persistence="bake",
    )
    object_ref = created["created"]["object"]
    before = scene_snapshot()

    unbound = dispatch.execute("modeling_observe", {"targets": [object_ref], "view": "base"})
    assert_failure(unbound, "modeling_observe", "caller_identity_required")

    read_with_scope = call(
        "modeling_observe", {"targets": [object_ref], "view": "base"}, write_context()
    )
    assert_failure(read_with_scope, "modeling_observe", "scope_forbidden")

    bevel_args = {
        "target": object_ref,
        "effect": "bevel",
        "parameters": {"width_mm": 5.0, "segments": 2, "angle_deg": 30.0},
        "persistence": "keep_live",
    }
    no_scope = write_context()
    no_scope["scope"] = None
    assert_failure(call("modeling_effect_add", bevel_args, no_scope), "modeling_effect_add", "scope_forbidden")
    wrong_scope = write_context(scope={"id": "other-session", "kind": "exclusive"})
    assert_failure(call("modeling_effect_add", bevel_args, wrong_scope), "modeling_effect_add", "scope_forbidden")

    bad_kind = call(
        "modeling_effect_add",
        {"target": object_ref, "effect": "displace", "parameters": {}, "persistence": "keep_live"},
        write_context(),
    )
    assert_failure(bad_kind, "modeling_effect_add", "invalid_params")
    bad_field = call(
        "modeling_effect_add",
        {
            "target": object_ref,
            "effect": "bevel",
            "parameters": {"width_mm": 5.0, "segments": 2, "angle_deg": 30.0, "bogus": 1},
            "persistence": "keep_live",
        },
        write_context(),
    )
    assert_failure(bad_field, "modeling_effect_add", "invalid_params")

    added = assert_success(
        call("modeling_effect_add", bevel_args, write_context()),
        "modeling_effect_add",
        persistence="keep_live",
    )
    object_ref = added["affected"][0]
    bevel_ref = added["modifier"]
    before = scene_snapshot()

    stale = call("modeling_effect_list", {"target": created["created"]["object"]}, read_context())
    assert_failure(stale, "modeling_effect_list", "modeling_revision_conflict")

    added2 = assert_success(
        call(
            "modeling_effect_add",
            {
                "target": object_ref,
                "effect": "solidify",
                "parameters": {"thickness_mm": 5.0},
                "persistence": "keep_live",
            },
            write_context(),
        ),
        "modeling_effect_add",
        persistence="keep_live",
    )
    object_ref = added2["affected"][0]
    solidify_ref = added2["modifier"]
    before = scene_snapshot()

    out_of_order = call(
        "modeling_effect_bake",
        {"target": object_ref, "modifier": solidify_ref, "persistence": "bake"},
        write_context(),
    )
    assert_failure(out_of_order, "modeling_effect_bake", "modeling_invalid_order")
    bake_with_stack = call(
        "modeling_effect_add",
        {
            "target": object_ref,
            "effect": "bevel",
            "parameters": {"width_mm": 5.0, "segments": 1, "angle_deg": 30.0},
            "persistence": "bake",
        },
        write_context(),
    )
    assert_failure(bake_with_stack, "modeling_effect_add", "modeling_invalid_order")
    wrong_persistence = call(
        "modeling_effect_bake",
        {"target": object_ref, "modifier": bevel_ref, "persistence": "keep_live"},
        write_context(),
    )
    assert_failure(wrong_persistence, "modeling_effect_bake", "invalid_params")

    old_alias = call(
        "modeling_join",
        {"targets": [object_ref, object_ref], "persistence": "bake", "consume_sources": True},
        write_context(),
    )
    assert_failure(old_alias, "modeling_join", "unsupported")

    assert scene_snapshot() == before
    assert recovery.list_recovery_states()["status"] == "clean"
    return {
        "rejected": [
            "caller_identity_required",
            "scope_forbidden",
            "invalid_params",
            "modeling_revision_conflict",
            "modeling_invalid_order",
            "unsupported",
        ],
        "scene_unchanged": True,
    }


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    summary = {
        "help_example_chain": help_example_chain(),
        "failure_boundaries": failure_boundaries(),
    }
    print("CATALOG_HELP_SMOKE " + json.dumps(summary, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
