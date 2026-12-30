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
    affected = receipt.get("affected") or []
    observations = receipt.get("observations") or []
    artifacts = receipt.get("artifacts") or []
    if committed:
        assert receipt.get("persistence") in ("keep_live", "bake"), receipt
        assert affected and observations and artifacts, receipt
        targets = {ref["id"] for ref in affected}
        assert len(affected) == len(observations) == len(artifacts), receipt
        assert {observation["target"]["id"] for observation in observations} == targets
        for ref in affected:
            assert resources.resolve(ref).ref == ref, ref
        for observation, artifact in zip(observations, artifacts):
            assert observation["target"]["id"] in targets, observation
            assert artifact["id"] == "obs-" + observation["target"]["id"], artifact
            assert artifact["reference"] == observation["digest"], artifact
    else:
        assert receipt.get("persistence") is None, receipt
        assert affected == [] and observations == [] and artifacts == [], receipt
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


def expect_conservative(receipt, recipe):
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False, receipt
    assert receipt["op"] == recipe, receipt
    assert receipt["committed"] is False and receipt["complete"] is False, receipt
    assert receipt["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": "unknown",
        "recovery": "needs_recovery",
    }, receipt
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
    assert base["domain"]["op"] == "modeling_recipe_blockout", base["domain"].get("op")
    assert base["domain"]["affected"] == base["affected"]
    assert base["domain"]["observations"] == base["observations"]
    assert base["domain"]["artifacts"] == base["artifacts"]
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
    expect_ok(batch, "blockout_batch", "keep_live")
    items = batch["domain"]["items"]
    assert batch["domain"]["op"] == "batch", batch["domain"].get("op")
    assert batch["domain"]["built"] == 2, batch["domain"]
    assert len(items) == 2 and all(
        item["ok"] is True and item["op"] == "modeling_recipe_blockout" for item in items
    ), items
    assert batch["affected"] == [ref for item in items for ref in item["affected"]]
    assert batch["observations"] == [obs for item in items for obs in item["observations"]]
    assert batch["artifacts"] == [art for item in items for art in item["artifacts"]]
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
    ref = made["affected"][0]
    resolved = resources.resolve(ref)
    assert resolved.block is ob
    assert resolved.ref == ref
    assert made["domain"]["op"] == "modeling_recipe_revolve", made["domain"].get("op")
    assert made["domain"]["affected"] == [ref]
    assert made["domain"]["observations"] == made["observations"]
    assert made["domain"]["artifacts"] == made["artifacts"]
    assert made["domain"]["domain"]["ref"] == ref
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
    assert preview["domain"]["dry_run"] is True, preview["domain"]
    assert preview["domain"]["would_create"], preview["domain"]
    assert scene_names() == [], scene_names()
    default_preview = entry.execute("plan_build", {}, ctx())
    expect_ok(default_preview, "plan_build", None, committed=False)
    assert default_preview["domain"]["dry_run"] is True, default_preview["domain"]
    assert scene_names() == [], scene_names()
    written = entry.execute("plan_build", {"dry_run": False, "replace": True}, ctx())
    expect_ok(written, "plan_build", "bake")
    assert written["domain"]["op"] == "modeling_recipe_plan_build", written["domain"].get("op")
    assert written["domain"]["affected"] == written["affected"]
    assert written["domain"]["observations"] == written["observations"]
    assert written["domain"]["artifacts"] == written["artifacts"]
    assert written["domain"]["created_components"] == 2, written["domain"]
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
    mixed = entry.execute(
        "pipe_run",
        {"steps": [
            {"api": "workflow.plan", "op": "status", "args": {}},
            {"api": "geometry.geo", "op": "bevel", "args": {"ob": "x"}},
        ]},
        ctx(),
    )
    expect_fail(mixed, "unsupported")
    assert scene_names() == []
    original = entry._call_actual_api
    try:
        entry._call_actual_api = lambda address, op, payload: {
            "ok": False,
            "error": "pipe_run cannot forward arbitrary module APIs or legacy geo auto-apply helpers",
        }
        bad_output = entry.execute(
            "pipe_run",
            {"steps": [{"api": "workflow.plan", "op": "status", "args": {}}]},
            ctx(),
        )
        expect_conservative(bad_output, "pipe_run")
    finally:
        entry._call_actual_api = original
    read_only = entry.execute(
        "pipe_run",
        {"steps": [{"api": "workflow.plan", "op": "status", "args": {}}]},
        ctx(),
    )
    expect_ok(read_only, "pipe_run", None, committed=False)
    assert read_only["domain"]["steps"][0]["ok"] is True, read_only["domain"]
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


def _direct(address, op, payload):
    with recipes.bound_recipe_call(ctx()):
        raw = entry._as_dict(entry._call_actual_api(address, op, payload))
    assert raw is not None, (address, op)
    return raw


def test_entry_matches_direct_api_receipts_and_preserves_evidence():
    reset()
    base_payload = {"name": "DirectBase", "parts": [
        {"id": "p", "prim": "box", "size_mm": [40, 30, 20], "at_mm": [0, 0, 10], "mirror": True},
    ], "bevel_mm": 1.0}
    raw_base = _direct("geometry.blockout", "base", base_payload)
    assert raw_base["ok"] is True and raw_base["op"] == "modeling_recipe_blockout", raw_base
    assert raw_base["committed"] is True and raw_base["complete"] is True, raw_base
    assert raw_base["failure"] is None
    for ref in raw_base["affected"]:
        assert resources.resolve(ref).ref == ref
    entry_base = entry.execute(
        "blockout_base",
        {"name": "EntryBase", "parts": [
            {"id": "p", "prim": "box", "size_mm": [40, 30, 20], "at_mm": [0, 0, 10], "mirror": True},
        ], "bevel_mm": 1.0},
        ctx(),
    )
    expect_ok(entry_base, "blockout_base", "keep_live")
    assert {
        "ok", "committed", "complete", "op", "targets", "affected",
        "persistence", "observations", "artifacts", "failure", "domain",
    } <= set(entry_base)
    assert entry_base["domain"]["op"] == raw_base["op"]
    assert len(entry_base["affected"]) == len(raw_base["affected"])
    assert len(entry_base["observations"]) == len(raw_base["observations"])
    assert len(entry_base["artifacts"]) == len(raw_base["artifacts"])

    batch_payload = {"models": [
        {"name": "DirectBatch", "parts": [
            {"id": "x", "prim": "box", "size_mm": [20, 20, 20], "at_mm": [0, 0, 10]},
        ]},
    ], "cleanup": False}
    raw_batch = _direct("geometry.blockout", "batch", batch_payload)
    assert raw_batch["ok"] is True and raw_batch["op"] == "batch", raw_batch
    assert raw_batch["built"] == 1 and len(raw_batch["items"]) == 1, raw_batch
    raw_item = raw_batch["items"][0]
    assert raw_item["ok"] is True and raw_item["op"] == "modeling_recipe_blockout", raw_item
    assert raw_item["affected"] and len(raw_item["observations"]) == len(raw_item["affected"])
    entry_batch = entry.execute(
        "blockout_batch",
        {"models": [
            {"name": "EntryBatch", "parts": [
                {"id": "x", "prim": "box", "size_mm": [20, 20, 20], "at_mm": [0, 0, 10]},
            ]},
        ], "cleanup": False},
        ctx(),
    )
    expect_ok(entry_batch, "blockout_batch", "keep_live")
    assert entry_batch["domain"]["op"] == "batch"
    assert entry_batch["affected"] == [
        ref for item in entry_batch["domain"]["items"] for ref in item["affected"]
    ]
    assert len(entry_batch["affected"]) == len(raw_item["affected"])

    raw_revolve = _direct("geometry.shapegen", "revolve", {
        "profile": [[0, 0], [20, 0], [20, 40], [0, 40]], "name": "DirectRev", "segments": 24,
    })
    assert raw_revolve["ok"] is True and raw_revolve["op"] == "modeling_recipe_revolve", raw_revolve
    assert raw_revolve["persistence"] == "bake" and raw_revolve["affected"], raw_revolve
    entry_revolve = entry.execute("shape_revolve", {
        "profile": [[0, 0], [20, 0], [20, 40], [0, 40]], "name": "EntryRev2", "segments": 24,
    }, ctx())
    expect_ok(entry_revolve, "shape_revolve", "bake")
    assert entry_revolve["domain"]["op"] == raw_revolve["op"]
    assert len(entry_revolve["affected"]) == len(raw_revolve["affected"])

    reset()
    plan = {
        "id": "direct-plan",
        "components": [
            {"id": "base", "kind": "box", "params": {"size": [0.4, 0.2, 0.1], "loc": [0.0, 0.0, 0.05]}},
            {"id": "post", "kind": "cylinder", "params": {"radius": 0.05, "depth": 0.3, "loc": [0.1, 0.0, 0.2]}},
        ],
        "connections": [],
        "features": [],
    }
    loaded = _direct("workflow.plan", "load", {"plan": plan})
    assert loaded["ok"] is True, loaded
    raw_preview = _direct("workflow.plan", "build", {"dry_run": True})
    assert raw_preview["ok"] is True and raw_preview["dry_run"] is True, raw_preview
    assert len(raw_preview["would_create"]) == 2, raw_preview
    entry_preview = entry.execute("plan_build", {"dry_run": True}, ctx())
    expect_ok(entry_preview, "plan_build", None, committed=False)
    assert entry_preview["domain"]["would_create"] == raw_preview["would_create"]
    raw_plan = _direct("workflow.plan", "build", {"dry_run": False, "replace": True})
    assert raw_plan["ok"] is True and raw_plan["op"] == "modeling_recipe_plan_build", raw_plan
    assert raw_plan["committed"] is True and raw_plan["complete"] is True, raw_plan
    assert len(raw_plan["affected"]) == 2, raw_plan
    entry_plan = entry.execute("plan_build", {"dry_run": False, "replace": True}, ctx())
    expect_ok(entry_plan, "plan_build", "bake")
    assert entry_plan["domain"]["op"] == raw_plan["op"]
    assert len(entry_plan["affected"]) == len(raw_plan["affected"])

    raw_pipe = _direct("workflow.pipeline", "run", {
        "steps": [{"api": "workflow.plan", "op": "status", "args": {}}],
    })
    assert raw_pipe["ok"] is True and raw_pipe["verdict"] == "pass", raw_pipe
    entry_pipe = entry.execute("pipe_run", {
        "steps": [{"api": "workflow.plan", "op": "status", "args": {}}],
    }, ctx())
    expect_ok(entry_pipe, "pipe_run", None, committed=False)
    assert entry_pipe["domain"]["verdict"] == raw_pipe["verdict"]
    assert entry_pipe["domain"]["steps"][0]["api"] == raw_pipe["steps"][0]["api"]
    raw_pipe_preview = _direct("workflow.pipeline", "run", {
        "steps": [{"api": "geometry.geo", "op": "bevel", "args": {}}], "dry_run": True,
    })
    assert raw_pipe_preview["ok"] is True and raw_pipe_preview["steps"][0]["dry_run"] is True
    entry_pipe_preview = entry.execute("pipe_run", {
        "steps": [{"api": "geometry.geo", "op": "bevel", "args": {}}], "dry_run": True,
    }, ctx())
    expect_ok(entry_pipe_preview, "pipe_run", None, committed=False)
    assert entry_pipe_preview["domain"]["steps"] == raw_pipe_preview["steps"]
    assert recipes.active_context() is None


def test_batch_requires_explicit_cleanup_false_and_rejects_trust_fields_before_write():
    reset()
    model = {"name": "c0", "parts": [
        {"id": "x", "prim": "box", "size_mm": [10, 10, 10], "at_mm": [0, 0, 5]},
    ]}
    for payload in (
        {"models": [model]},
        {"models": [model], "cleanup": True},
        {"models": [model], "cleanup": "false"},
    ):
        rejected = entry.execute("blockout_batch", payload, ctx())
        expect_fail(rejected, "invalid_params")
        assert scene_names() == [], scene_names()
    for recipe, payload in (
        ("blockout_base", {"name": "t", "parts": [
            {"id": "p", "prim": "box", "size_mm": [10, 10, 10], "at_mm": [0, 0, 5]},
        ], "owner": "agent"}),
        ("shape_revolve", {
            "profile": [[0, 0], [10, 0], [10, 10], [0, 10]], "name": "t", "callback": "run",
        }),
    ):
        rejected = entry.execute(recipe, payload, ctx())
        expect_fail(rejected, "invalid_params")
        assert scene_names() == [], scene_names()
    assert recipes.active_context() is None


if __name__ == "__main__":
    boot_kernel()
    test_locked_names_and_closed_payload_validation()
    test_blockout_base_and_batch_use_real_api_with_live_bevel()
    test_shape_revolve_real_api_and_conflict_rejection()
    test_plan_build_dry_run_and_real_write()
    test_pipe_run_blocks_legacy_geo_auto_apply_and_honors_dry_run()
    test_dry_run_never_writes_for_unsupported_recipe_and_unknown_api_result_recovers()
    test_batch_requires_explicit_cleanup_false_and_rejects_trust_fields_before_write()
    test_entry_matches_direct_api_receipts_and_preserves_evidence()
    print("PASS recipe_entry")
