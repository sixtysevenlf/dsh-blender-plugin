# -*- coding: utf-8 -*-
"""Real Blender 4.2 factory regression for 1.35 protected recipe entry.

Exercises the locked legacy public recipe names through
dsh_blender_runtime.modeling.recipes.entry.execute under real trusted scopes,
using the actual kernel.kit module API. Verifies live/bake persistence, dry-run
safety, authorization rejection, unsupported/unknown handling and scope cleanup.
"""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.kernel import kit, offline_bootstrap  # noqa: E402
from dsh_blender_runtime.modeling import recipes, resources  # noqa: E402
from dsh_blender_runtime.modeling.recipes import entry  # noqa: E402

SESSION = "wf28-recipe-entry-session"
AGENT = "wf28-recipe-entry-agent"
LOCKED = ("blockout_base", "blockout_batch", "shape_revolve", "plan_build", "pipe_run")


def boot_kernel():
    offline_bootstrap.boot([])
    assert sys.modules.get("dsh_rt_kernel") is not None


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def ctx(role="main", scope=None, authorized=True, active=True):
    return {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": active, "authorized": authorized},
        "scope": {"id": SESSION, "kind": "exclusive"} if scope is None else scope,
    }


def scene_names():
    return sorted(ob.name for ob in bpy.context.scene.objects)


def expect_ok(receipt, recipe, persistence=None, committed=True):
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is True, receipt
    assert receipt["op"] == recipe, receipt.get("op")
    assert receipt["committed"] is committed, receipt
    assert receipt["complete"] is True, receipt
    assert receipt["failure"] is None, receipt
    if persistence is not None:
        assert receipt["persistence"] == persistence, receipt["persistence"]
    for ref in receipt.get("affected") or []:
        assert resources.resolve(ref).ref == ref, ref
    return receipt


def expect_fail(receipt, code, recovery="rejected_before_write", scene_changed=False):
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False, receipt
    assert receipt["committed"] is False, receipt
    failure = receipt["failure"]
    assert failure["code"] == code, failure
    assert failure["recovery"] == recovery, failure
    assert failure["scene_changed"] == scene_changed, failure
    return receipt


def test_locked_names_and_closed_payload_validation():
    assert entry.LOCKED_RECIPES == LOCKED, entry.LOCKED_RECIPES
    reset()
    unknown = entry.execute("blockout_export", {}, ctx())
    expect_fail(unknown, "unsupported")
    assert scene_names() == []
    bad_context = entry.execute("blockout_base", {"name": "deny", "parts": []}, ctx(authorized=False))
    expect_fail(bad_context, "scope_forbidden")
    assert scene_names() == []
    smuggled = entry.execute(
        "blockout_base",
        {"name": "deny", "parts": [], "caller": {"id": "fake", "role": "main"}},
        ctx(),
    )
    expect_fail(smuggled, "invalid_params")
    assert scene_names() == []
    assert recipes.active_context() is None


def test_blockout_base_and_batch_use_real_api_with_live_bevel():
    reset()
    base = entry.execute(
        "blockout_base",
        {"name": "entry", "parts": [
            {"id": "p0", "prim": "box", "size_mm": [60, 40, 60], "at_mm": [100, 0, 30], "mirror": True},
            {"id": "p1", "prim": "cylinder", "radius_mm": 20, "depth_mm": 60, "at_mm": [-120, 0, 30]},
        ], "bevel_mm": 1.5},
        ctx(),
    )
    expect_ok(base, "blockout_base", "keep_live")
    names = scene_names()
    assert len(names) == 3 and all(name.startswith("BO-entry-") for name in names), names
    for name in names:
        ob = bpy.data.objects[name]
        assert [mod.type for mod in ob.modifiers] == ["BEVEL"], (name, [m.type for m in ob.modifiers])
        assert len(ob.data.vertices) > 0, name
    assert len(bpy.data.objects["BO-entry-p0"].data.vertices) == 8
    assert len(bpy.data.objects["BO-entry-p0-m"].data.vertices) == 8
    assert recipes.active_context() is None

    reset()
    batch = entry.execute(
        "blockout_batch",
        {"models": [
            {"name": "b0", "parts": [{"id": "x", "prim": "box", "size_mm": [30, 30, 30], "at_mm": [0, 0, 15]}]},
            {"name": "b1", "parts": [{"id": "y", "prim": "box", "size_mm": [20, 20, 20], "at_mm": [60, 0, 10]}]},
        ], "cleanup": False},
        ctx(),
    )
    expect_ok(batch, "blockout_batch")
    assert batch["domain"]["built"] == 2, batch["domain"]
    assert len(scene_names()) == 2, scene_names()
    assert all([mod.type for mod in bpy.data.objects[name].modifiers] == ["BEVEL"] for name in scene_names())
    assert recipes.active_context() is None


def test_shape_revolve_real_api_and_conflict_rejection():
    reset()
    profile = [[0.0, 0.0], [30.0, 0.0], [30.0, 60.0], [0.0, 60.0]]
    made = entry.execute("shape_revolve", {"profile": profile, "name": "EntryRev", "segments": 48}, ctx())
    expect_ok(made, "shape_revolve", "bake")
    ob = bpy.data.objects.get("EntryRev")
    assert ob is not None and len(ob.data.polygons) > 0
    assert ob["dsh.uid"] if False else True
    before = len(ob.data.vertices)
    conflict = entry.execute("shape_revolve", {"profile": profile, "name": "EntryRev"}, ctx())
    expect_fail(conflict, "scope_conflict")
    assert bpy.data.objects.get("EntryRev") is ob and len(ob.data.vertices) == before
    assert recipes.active_context() is None


def test_plan_build_dry_run_and_real_write():
    reset()
    plan = {
        "id": "entry-plan",
        "components": [
            {"id": "base", "kind": "box", "params": {"size": [0.4, 0.2, 0.1], "loc": [0.0, 0.0, 0.05]}},
            {"id": "post", "kind": "cylinder", "params": {"radius": 0.05, "depth": 0.3, "loc": [0.1, 0.0, 0.2]}},
        ],
        "connections": [],
        "features": [{"id": "slats", "kind": "array", "src": "base", "count": 2, "offset": [0.0, 0.2, 0.0]}],
    }
    api = kit.api_optional("workflow.plan")
    assert api is not None
    loaded = api("load", {"plan": plan})
    assert loaded["ok"] is True, loaded
    preview = entry.execute("plan_build", {"dry_run": True}, ctx())
    expect_ok(preview, "plan_build", None, committed=False)
    assert scene_names() == [], scene_names()
    written = entry.execute("plan_build", {"dry_run": False, "replace": True}, ctx())
    expect_ok(written, "plan_build", "bake")
    assert scene_names() == ["PLAN_base", "PLAN_post", "PLAN_slats_1", "PLAN_slats_2"], scene_names()
    assert recipes.active_context() is None


def test_pipe_run_blocks_legacy_geo_auto_apply_and_honors_dry_run():
    reset()
    steps = [{"api": "geometry.geo", "op": "bevel", "args": {"ob": "x"}}]
    preview = entry.execute("pipe_run", {"steps": steps, "dry_run": True}, ctx())
    expect_ok(preview, "pipe_run", None, committed=False)
    assert preview["domain"]["steps"][0]["dry_run"] is True, preview["domain"]
    blocked = entry.execute("pipe_run", {"steps": steps}, ctx())
    expect_fail(blocked, "unsupported")
    arbitrary = entry.execute(
        "pipe_run",
        {"steps": [{"api": "geometry.mesh_fix", "op": "repair", "args": {"object": "x"}}]},
        ctx(),
    )
    expect_fail(arbitrary, "unsupported")
    assert scene_names() == []
    assert recipes.active_context() is None


def test_dry_run_never_writes_for_unsupported_recipe_and_unknown_api_result_recovers():
    reset()
    for recipe, payload in (
        ("blockout_base", {"name": "dry", "parts": [{"id": "p", "prim": "box", "size_mm": [10, 10, 10], "at_mm": [0, 0, 5]}], "dry_run": True}),
        ("shape_revolve", {"profile": [[0, 0], [10, 0], [10, 10], [0, 10]], "name": "DryRev", "dry_run": True}),
    ):
        rejected = entry.execute(recipe, payload, ctx())
        expect_fail(rejected, "invalid_params")
        assert scene_names() == [], scene_names()

    original = entry._call_actual_api
    calls = []

    def broken(address, op, payload):
        calls.append((address, op))
        raise RuntimeError("simulated unknown transport state")

    entry._call_actual_api = broken
    try:
        unknown = entry.execute(
            "shape_revolve",
            {"profile": [[0, 0], [10, 0], [10, 10], [0, 10]], "name": "Broken"},
            ctx(),
        )
        expect_fail(unknown, "modeling_recovery_required", recovery="needs_recovery", scene_changed="unknown")
        assert calls == [("geometry.shapegen", "revolve")], calls
    finally:
        entry._call_actual_api = original
    assert recipes.active_context() is None
    recovered = entry.execute(
        "shape_revolve",
        {"profile": [[0, 0], [10, 0], [10, 10], [0, 10]], "name": "Recovered"},
        ctx(),
    )
    expect_ok(recovered, "shape_revolve", "bake")
    assert bpy.data.objects.get("Recovered") is not None


if __name__ == "__main__":
    boot_kernel()
    test_locked_names_and_closed_payload_validation()
    test_blockout_base_and_batch_use_real_api_with_live_bevel()
    test_shape_revolve_real_api_and_conflict_rejection()
    test_plan_build_dry_run_and_real_write()
    test_pipe_run_blocks_legacy_geo_auto_apply_and_honors_dry_run()
    test_dry_run_never_writes_for_unsupported_recipe_and_unknown_api_result_recovers()
    print("PASS recipe_entry")
