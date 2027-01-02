# -*- coding: utf-8 -*-
"""Real Blender 4.2 regression for 8.8 first-party recipes through formal kernel dispatch.

Positive/negative coverage uses the existing reachable first-party entry points
(geometry.blockout.base, geometry.shapegen.shape_revolve, workflow.plan.p_build)
wrapped in a real trusted recipe scope, compares geometry against the legacy
control group and proves legacy auto-apply helpers are not called on the new path.
"""

import json
import sys
import types
from pathlib import Path
from unittest.mock import patch

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))
if "dsh_rt_kernel" not in sys.modules:
    sys.modules["dsh_rt_kernel"] = types.ModuleType("dsh_rt_kernel")

from dsh_blender_runtime.geometry import geo as legacy_geo  # noqa: E402
from dsh_blender_runtime.geometry import shapegen  # noqa: E402
from dsh_blender_runtime.geometry.blockout import common as blockout_common  # noqa: E402
from dsh_blender_runtime.geometry.blockout import ops as blockout_ops  # noqa: E402
from dsh_blender_runtime.modeling import recipes, resources  # noqa: E402
from dsh_blender_runtime.workflow import pipeline, plan as workflow_plan  # noqa: E402

SESSION = "wf28-recipes-session"
AGENT = "wf28-recipes-agent"


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def ctx(role="main", scope=None, authorized=True, active=True):
    return {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": active, "authorized": authorized},
        "scope": {"id": SESSION, "kind": "exclusive"} if scope is None else scope,
    }


def r6(value):
    return round(float(value), 6)


def evaluated_counts(ob):
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = ob.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    try:
        vertices = [ob.matrix_world @ vertex.co for vertex in mesh.vertices]
        return {
            "vertices": len(mesh.vertices),
            "polygons": len(mesh.polygons),
            "triangles": sum(max(0, len(poly.vertices) - 2) for poly in mesh.polygons),
            "bounds": bounds_of_points(vertices),
        }
    finally:
        evaluated.to_mesh_clear()


def bounds_of_points(points):
    low = [min(p[i] for p in points) for i in range(3)]
    high = [max(p[i] for p in points) for i in range(3)]
    return [r6(v) for v in low], [r6(v) for v in high]


def base_topology(ob):
    mesh = ob.data
    return [len(mesh.vertices), len(mesh.edges), len(mesh.polygons)]


def scene_objects():
    return sorted(ob.name for ob in bpy.context.scene.objects)


def assert_close(actual, expected, label, tol=1e-5):
    if isinstance(expected, (list, tuple)):
        assert len(actual) == len(expected), (label, actual, expected)
        for left, right in zip(actual, expected):
            assert_close(left, right, label, tol)
        return
    if isinstance(expected, (int, float)) and not isinstance(expected, bool):
        assert abs(float(actual) - float(expected)) <= tol, (label, actual, expected)
        return
    assert actual == expected, (label, actual, expected)


def expect_unified_success(receipt, op, persistence):
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is True, receipt
    assert receipt["committed"] is True, receipt
    assert receipt["complete"] is True, receipt
    assert receipt["op"] == op, receipt["op"]
    assert receipt["persistence"] == persistence, receipt["persistence"]
    assert receipt["failure"] is None, receipt["failure"]
    assert receipt["targets"] is not None and receipt["affected"], receipt
    assert receipt["observations"], receipt
    assert receipt["artifacts"], receipt
    for ref in receipt["affected"]:
        assert resources.resolve(ref).ref == ref, ref
    return receipt


def expect_failure(receipt, code):
    json.dumps(receipt, allow_nan=False)
    assert receipt["ok"] is False, receipt
    assert receipt["committed"] is False, receipt
    assert receipt["failure"]["code"] == code, (code, receipt["failure"])
    assert receipt["failure"]["scene_changed"] is False, receipt["failure"]
    assert receipt["failure"]["recovery"] == "rejected_before_write", receipt["failure"]
    return receipt


class forbidden_legacy_helpers:
    """Sentinel proving the new path never reaches old private/auto-apply helpers."""

    def __init__(self):
        self.saved = []
        self.applied = []

    def __enter__(self):
        def boom(*_args, **_kwargs):
            raise AssertionError("legacy helper must not be called on the new recipe path")

        op_type = type(bpy.ops.object.modifier_apply)
        invoke = op_type.__call__

        def trace(op, *args, **kwargs):
            if op.idname_py() == "object.modifier_apply":
                self.applied.append(kwargs)
                raise AssertionError("protected recipe attempted modifier_apply")
            return invoke(op, *args, **kwargs)

        self.saved.append((op_type, "__call__", invoke))
        op_type.__call__ = trace
        for owner, name in (
            (blockout_common, "_add_bevel"),
            (blockout_common, "_mirror_object"),
            (legacy_geo, "apply_mods"),
        ):
            self.saved.append((owner, name, getattr(owner, name)))
            setattr(owner, name, boom)
        return self

    def __exit__(self, *_exc):
        for owner, name, original in reversed(self.saved):
            setattr(owner, name, original)
        assert not self.applied, self.applied
        return False


BLOCKOUT_PARTS = [
    {"id": "p0", "prim": "box", "size_mm": [60, 40, 60], "at_mm": [100, 0, 30], "mirror": True},
    {"id": "p1", "prim": "cylinder", "radius_mm": 20, "depth_mm": 60, "at_mm": [-120, 0, 30], "axis": "z"},
]


def blockout_control():
    reset()
    result = blockout_ops.blockout_base(
        name="ctl", parts=BLOCKOUT_PARTS, bevel_mm=1.5, outdir=str(ROOT / "temp/test-artifacts/recipes"),
        render=None, export=None, audit=False,
    )
    assert result["ok"] is True, result
    rows = []
    for name in result["objects"]:
        ob = bpy.data.objects[name]
        rows.append({
            "name": name,
            "base": base_topology(ob),
            "eval": evaluated_counts(ob),
            "modifiers": [mod.type for mod in ob.modifiers],
            "location": [r6(v) for v in ob.location],
        })
    return result, rows


def blockout_recipe():
    reset()
    with forbidden_legacy_helpers():
        with recipes.bound_recipe_call(ctx()):
            result = blockout_ops.blockout_base(
                name="new", parts=BLOCKOUT_PARTS, bevel_mm=1.5,
                outdir=str(ROOT / "temp/test-artifacts/recipes"), render=None, export=None, audit=False,
            )
    assert result["ok"] is True, result
    assert result["op"] == "modeling_recipe_blockout", result.get("op")
    assert result["committed"] is True and result["complete"] is True, result
    assert result["persistence"] == "keep_live", result["persistence"]
    assert result["failure"] is None, result["failure"]
    assert len(result["affected"]) == 3, result["affected"]
    for ref in result["affected"]:
        assert resources.resolve(ref).ref == ref, ref
    rows = []
    for name in result["objects"]:
        ob = bpy.data.objects[name]
        rows.append({
            "name": name,
            "base": base_topology(ob),
            "eval": evaluated_counts(ob),
            "modifiers": [mod.type for mod in ob.modifiers],
            "location": [r6(v) for v in ob.location],
        })
    return result, rows


def test_blockout_recipe_matches_legacy_and_keeps_bevel_live():
    ctl_result, ctl_rows = blockout_control()
    new_result, new_rows = blockout_recipe()
    assert len(new_rows) == len(ctl_rows) == 3
    for ctl, new in zip(ctl_rows, new_rows):
        assert new["base"] == ctl["base"], (new["base"], ctl["base"])
        assert new["eval"]["vertices"] == ctl["eval"]["vertices"]
        assert new["eval"]["polygons"] == ctl["eval"]["polygons"]
        assert new["eval"]["triangles"] == ctl["eval"]["triangles"]
        assert_close(new["eval"]["bounds"], ctl["eval"]["bounds"], "bounds")
        assert new["location"] == ctl["location"], (new["location"], ctl["location"])
    assert all(row["modifiers"] == ["BEVEL"] for row in new_rows), new_rows
    assert all(row["base"] == ctl["base"] for row, ctl in zip(new_rows, ctl_rows))
    assert new_result["objects"] == [name.replace("ctl", "new") for name in ctl_result["objects"]]
    box = bpy.data.objects[new_result["objects"][0]]
    mirror = bpy.data.objects[new_result["objects"][0] + "-m"]
    assert r6(mirror.location.x) == r6(-box.location.x), (box.location.x, mirror.location.x)
    assert new_result["total_tris_eval"] == ctl_result["total_tris_eval"]
    assert_close(new_result["bbox_mm"]["min"], ctl_result["bbox_mm"]["min"], "bbox min", 1e-3)
    assert_close(new_result["bbox_mm"]["max"], ctl_result["bbox_mm"]["max"], "bbox max", 1e-3)


def test_blockout_recipe_explicit_bake_and_trust_rejections():
    reset()
    spec = {
        "name": "bake",
        "parts": [{"id": "b0", "prim": "box", "size_bu": [0.06, 0.04, 0.06],
                   "at_bu": [0.1, 0.0, 0.03], "rot_deg": [0.0, 0.0, 0.0], "mirror": False}],
        "anchor": "bottom", "bevel_mm": 1.5, "persistence": "bake",
        "collection": "BLOCKOUT", "material": "BO_White",
    }
    with forbidden_legacy_helpers():
        baked = recipes.dispatch("modeling_recipe_blockout", spec, ctx())
    expect_unified_success(baked, "modeling_recipe_blockout", "bake")
    ob = bpy.data.objects[baked["domain"]["objects"][0]]
    assert list(ob.modifiers) == [], [mod.type for mod in ob.modifiers]
    assert base_topology(ob)[0] > 8, base_topology(ob)
    assert ob.data is not None and len(ob.data.polygons) > 6

    reset()
    missing = recipes.dispatch("modeling_recipe_blockout", spec, None)
    expect_failure(missing, "caller_identity_required")
    unauthorized = recipes.dispatch("modeling_recipe_blockout", spec, ctx(authorized=False))
    expect_failure(unauthorized, "scope_forbidden")
    inactive = recipes.dispatch("modeling_recipe_blockout", spec, ctx(active=False))
    expect_failure(inactive, "session_not_ready")
    wrong_scope = recipes.dispatch(
        "modeling_recipe_blockout", spec, ctx(scope={"id": "other", "kind": "exclusive"})
    )
    expect_failure(wrong_scope, "scope_forbidden")
    assert scene_objects() == [], scene_objects()


def test_shape_revolve_recipe_equivalence_and_guards():
    profile = [[0.0, 0.0], [30.0, 0.0], [30.0, 60.0], [0.0, 60.0]]
    reset()
    legacy = json.loads(shapegen.shape_revolve(profile=profile, name="RevCtl", segments=48))
    assert legacy["ok"] is True, legacy
    ctl = bpy.data.objects["RevCtl"]
    ctl_stats = {"base": base_topology(ctl), "eval": evaluated_counts(ctl), "dims": [r6(v) for v in ctl.dimensions]}

    reset()
    with forbidden_legacy_helpers():
        with recipes.bound_recipe_call(ctx()):
            new = json.loads(shapegen.shape_revolve(profile=profile, name="RevNew", segments=48))
    expect_unified_success(new, "modeling_recipe_revolve", "bake")
    ob = bpy.data.objects["RevNew"]
    new_stats = {"base": base_topology(ob), "eval": evaluated_counts(ob), "dims": [r6(v) for v in ob.dimensions]}
    assert new_stats["base"] == ctl_stats["base"], (new_stats["base"], ctl_stats["base"])
    assert new_stats["eval"]["vertices"] == ctl_stats["eval"]["vertices"]
    assert new_stats["eval"]["polygons"] == ctl_stats["eval"]["polygons"]
    assert_close(new_stats["eval"]["bounds"], ctl_stats["eval"]["bounds"], "revolve bounds")
    assert_close(new_stats["dims"], ctl_stats["dims"], "revolve dims")

    reset()
    sentinel = bpy.data.objects.new("RevDup", bpy.data.meshes.new("RevDupMesh"))
    bpy.context.scene.collection.objects.link(sentinel)
    with recipes.bound_recipe_call(ctx()):
        conflict = json.loads(shapegen.shape_revolve(profile=profile, name="RevDup"))
    expect_failure(conflict, "scope_conflict")
    assert bpy.data.objects.get("RevDup") is sentinel and len(bpy.data.objects) == 1
    denied = recipes.dispatch(
        "modeling_recipe_revolve",
        {"profile": profile, "name": "RevDenied", "axis": "Z", "segments": 48, "angle_deg": 360.0, "parts": None},
        ctx(authorized=False),
    )
    expect_failure(denied, "scope_forbidden")
    assert bpy.data.objects.get("RevDenied") is None


def test_plan_build_recipe_equivalence_unsupported_and_guards():
    plan = {
        "id": "wf28-plan",
        "components": [
            {"id": "base", "kind": "box", "params": {"size": [0.4, 0.2, 0.1], "loc": [0.0, 0.0, 0.05]}},
            {"id": "post", "kind": "cylinder", "params": {"radius": 0.05, "depth": 0.3, "loc": [0.1, 0.0, 0.2]}},
        ],
        "connections": [],
        "features": [{"id": "slats", "kind": "array", "src": "base", "count": 2, "offset": [0.0, 0.2, 0.0]}],
    }
    reset()
    assert json.loads(workflow_plan.p_load(plan))["ok"] is True
    legacy = json.loads(workflow_plan.p_build(dry_run=False))
    assert legacy["ok"] is True, legacy
    ctl = {}
    for name in scene_objects():
        ob = bpy.data.objects[name]
        ctl[name] = {"base": base_topology(ob), "eval": evaluated_counts(ob)}

    reset()
    assert json.loads(workflow_plan.p_load(plan))["ok"] is True
    with forbidden_legacy_helpers():
        with recipes.bound_recipe_call(ctx()):
            new = json.loads(workflow_plan.p_build(dry_run=False))
    expect_unified_success(new, "modeling_recipe_plan_build", "bake")
    names = scene_objects()
    assert names == sorted(ctl.keys()), (names, sorted(ctl.keys()))
    for name in names:
        ob = bpy.data.objects[name]
        assert base_topology(ob) == ctl[name]["base"], (name, base_topology(ob), ctl[name]["base"])
        ev = evaluated_counts(ob)
        assert ev["vertices"] == ctl[name]["eval"]["vertices"], (name, ev, ctl[name]["eval"])
        assert ev["polygons"] == ctl[name]["eval"]["polygons"], (name, ev, ctl[name]["eval"])
        assert_close(ev["bounds"], ctl[name]["eval"]["bounds"], "plan bounds " + name)

    reset()
    sphere_plan = {"id": "s", "components": [{"id": "ball", "kind": "sphere", "params": {"radius": 0.1}}]}
    assert json.loads(workflow_plan.p_load(sphere_plan))["ok"] is True
    with recipes.bound_recipe_call(ctx()):
        unsupported = json.loads(workflow_plan.p_build(dry_run=False))
    expect_failure(unsupported, "unsupported")
    assert scene_objects() == [], scene_objects()
    legacy_sphere = json.loads(workflow_plan.p_build(dry_run=False))
    assert legacy_sphere["ok"] is True and scene_objects() == ["PLAN_ball"], legacy_sphere

    reset()
    assert json.loads(workflow_plan.p_load(plan))["ok"] is True
    try:
        with recipes.bound_recipe_call(ctx(authorized=False)):
            raise AssertionError("unauthorized recipe scope must be rejected")
    except resources.ModelingError as error:
        assert error.code == "scope_forbidden", error.code
    assert scene_objects() == [], scene_objects()


def _recipe_state():
    return {
        "blocks": {key: sorted((item.name, item.as_pointer()) for item in getattr(bpy.data, key))
                   for key in ("objects", "meshes", "collections", "materials")},
        "links": sorted((ob.name, sorted(col.name for col in ob.users_collection)) for ob in bpy.data.objects),
        "collections": sorted(col.name for col in bpy.context.scene.collection.children_recursive),
        "index": bpy.context.scene.get(resources.INDEX_NAMESPACE),
    }


def _expect_rollback(receipt, before, originals):
    assert receipt["ok"] is False and receipt["committed"] is False and receipt["complete"] is False, receipt
    assert receipt["failure"]["recovery"] == "compensated" and receipt["failure"]["scene_changed"] is False, receipt
    assert not receipt["affected"] and not receipt["observations"] and not receipt["artifacts"], receipt
    assert _recipe_state() == before, (receipt["failure"], _recipe_state(), before)
    for ref, block in originals:
        resolved = resources.resolve(ref)
        assert resolved.block == block and resolved.ref == ref, ref


def _originals(receipt):
    originals = []
    for ref in receipt["affected"]:
        ob = resources.resolve(ref).block
        originals.extend([(ref, ob), (resources.current_ref(ob.data, "mesh"), ob.data)])
        for mod in ob.modifiers:
            originals.append((resources.current_ref(mod, "modifier", owner=ob), mod))
    return originals


def _expect_recovery(receipt):
    assert receipt["ok"] is False and receipt["committed"] is False and receipt["complete"] is False, receipt
    assert receipt["failure"] == {"code": "modeling_recovery_required", "scene_changed": "unknown",
                                  "recovery": "needs_recovery"}, receipt
    assert not receipt["affected"] and not receipt["observations"] and not receipt["artifacts"], receipt


def test_plan_replace_validates_offsets_and_keeps_originals_until_observed():
    reset()
    plan = {"components": [{"id": "rod"}, {"id": "end"}],
            "connections": [{"id": "joint", "a": "rod", "b": "end", "offset": {"translate": [1, 0, 0]}}]}
    assert json.loads(workflow_plan.p_load(plan))["ok"] is True
    with recipes.bound_recipe_call(ctx()):
        previous = json.loads(workflow_plan.p_build(dry_run=False))
        expect_unified_success(previous, recipes.OP_PLAN_BUILD, "bake")
        originals = _originals(previous)
        holder = bpy.data.objects.new("unchanged", None)
        bpy.context.scene.collection.objects.link(holder)
        holder.parent = originals[0][1]
        before = _recipe_state()
        bad = dict(plan, connections=[{"id": "joint", "a": "rod", "b": "end", "offset": {"translate": [1]}}])
        assert json.loads(workflow_plan.p_load(bad))["ok"] is True
        rejected = json.loads(workflow_plan.p_build(dry_run=False, replace=True))
        assert _recipe_state() == before, (rejected, scene_objects())
        expect_failure(rejected, "invalid_params")
        assert json.loads(workflow_plan.p_load(plan))["ok"] is True
        with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("observation failed")):
            failed = json.loads(workflow_plan.p_build(dry_run=False, replace=True))
        _expect_rollback(failed, before, originals)
        assert holder.parent == originals[0][1]
        built = json.loads(workflow_plan.p_build(dry_run=False, replace=True))
    expect_unified_success(built, recipes.OP_PLAN_BUILD, "bake")
    assert built["removed"] == ["PLAN_rod", "PLAN_end"] and built["objects"] == previous["objects"]
    assert [resources.resolve(ref).block.name for ref in built["affected"]] == built["all_objects"]
    assert sorted(bpy.data.meshes.keys()) == ["PLAN_end", "PLAN_rod"]
    _expect_deleted(originals)


def _expect_deleted(originals):
    index = resources.IdentityIndex.from_json(bpy.context.scene.get(resources.INDEX_NAMESPACE))
    for ref, _ in originals:
        assert index.entry(ref["id"])["status"] == "deleted", ref
        try:
            resources.resolve(ref)
        except resources.ModelingError as error:
            assert error.code == "modeling_resource_missing", error.code
        else:
            raise AssertionError("replaced resource is still live: %r" % ref)


def test_blockout_reset_retains_real_live_resources_and_removes_only_owned_blocks():
    previous, old_rows = blockout_recipe()
    originals = _originals(previous)
    outside = bpy.data.objects.new("BO-other", originals[0][1].data)
    bpy.context.scene.collection.objects.link(outside)
    before = _recipe_state()
    with recipes.bound_recipe_call(ctx()):
        with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("after live bevel")):
            failed = blockout_ops.blockout_base(name="new", parts=BLOCKOUT_PARTS, reset=True, bevel_mm=1.5)
        _expect_rollback(failed, before, originals)
        for row in old_rows:
            assert evaluated_counts(bpy.data.objects[row["name"]]) == row["eval"]
        built = blockout_ops.blockout_base(name="new", parts=BLOCKOUT_PARTS, reset=True, bevel_mm=1.5)
    expect_unified_success(built, recipes.OP_BLOCKOUT, "keep_live")
    assert built["objects"] == previous["objects"] and sorted(built["reset_removed"]) == sorted(previous["objects"])
    assert [resources.resolve(ref).block.name for ref in built["affected"]] == built["objects"]
    assert built["parts"][0]["mirror_object"] == "BO-new-p0-m"
    assert resources.resolve(originals[1][0]).block == outside.data == originals[1][1]
    _expect_deleted(originals[:1] + originals[2:])


def test_blockout_failure_restores_setup_and_preserves_nested_recovery():
    reset()
    spec = {"name": "temp", "parts": [{"id": "part", "prim": "box", "size_bu": [1, 1, 1]}], "reset": True}
    before = _recipe_state()
    with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("after live bevel")):
        failed = recipes.dispatch(recipes.OP_BLOCKOUT, spec, ctx())
    _expect_rollback(failed, before, [])
    detached = bpy.data.collections.new("BLOCKOUT")
    before = _recipe_state()
    execute = recipes.common.execute_action
    applied = []

    def unresolved_effect(op, args, context):
        result = execute(op, args, context)
        if result["ok"]:
            applied.append(resources.resolve(result["affected"][0]).block.modifiers[0].type)
        return recipes.common.failure(op, "modeling_recovery_required", targets=result["affected"],
                                      scene_changed="unknown", recovery="needs_recovery")

    with patch.object(recipes.common, "execute_action", side_effect=unresolved_effect):
        failed = recipes.dispatch(recipes.OP_BLOCKOUT, spec, ctx())
    _expect_recovery(failed)
    assert applied == ["BEVEL"]
    assert _recipe_state() == before and bpy.data.collections["BLOCKOUT"] == detached


def test_plan_partial_removal_stops_and_reports_recovery():
    reset()
    args = {"plan": {"components": [{"id": "first"}, {"id": "second"}]}, "replace": True}
    old = recipes.dispatch(recipes.OP_PLAN_BUILD, args, ctx())
    expect_unified_success(old, recipes.OP_PLAN_BUILD, "bake")
    first, second = old["affected"]
    survivor = resources.resolve(second).block
    delete = resources.delete

    def fault(ref, **kwargs):
        result = delete(ref, **kwargs)
        if result == first:
            raise resources.ModelingError("unsupported", "failed after removing the first old object")
        return result

    with patch.object(resources, "delete", side_effect=fault):
        failed = recipes.dispatch(recipes.OP_PLAN_BUILD, args, ctx())
    _expect_recovery(failed)
    assert first in failed["targets"]
    assert resources.resolve(second).block == survivor and survivor.name == "PLAN_second"
    assert resources.IdentityIndex.from_json(bpy.context.scene.get(resources.INDEX_NAMESPACE)).entry(first["id"])["status"] == "deleted"


def test_bake_failure_restores_previous_mesh_and_revision():
    reset()
    spec = {"name": "baked", "parts": [{"id": "part", "prim": "box", "size_bu": [1, 1, 1]}],
            "reset": True, "persistence": "bake"}
    old = recipes.dispatch(recipes.OP_BLOCKOUT, spec, ctx())
    expect_unified_success(old, recipes.OP_BLOCKOUT, "bake")
    originals = _originals(old)
    before = _recipe_state()
    with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("after explicit bake")):
        failed = recipes.dispatch(recipes.OP_BLOCKOUT, spec, ctx())
    _expect_rollback(failed, before, originals)


def test_replace_rejects_copied_identity_without_invalidating_its_owner():
    reset()
    args = {"plan": {"components": [{"id": "same"}]}, "replace": True}
    old = recipes.dispatch(recipes.OP_PLAN_BUILD, args, ctx())
    expect_unified_success(old, recipes.OP_PLAN_BUILD, "bake")
    original = resources.resolve(old["affected"][0]).block
    clone = original.copy()
    clone.name = "unrelated"
    bpy.context.scene.collection.objects.link(clone)
    before = _recipe_state()
    expect_failure(recipes.dispatch(recipes.OP_PLAN_BUILD, args, ctx()), "scope_conflict")
    assert _recipe_state() == before and resources.resolve(old["affected"][0]).block == original


def test_batch_reset_does_not_discard_earlier_members():
    from dsh_blender_runtime.kernel import offline_bootstrap
    from dsh_blender_runtime.modeling.recipes import entry

    reset()
    offline_bootstrap.boot([])
    payload = {"cleanup": False, "models": [
        {"name": "one", "collection": "shared", "parts": BLOCKOUT_PARTS[:1]},
        {"name": "two", "collection": "shared", "parts": BLOCKOUT_PARTS[1:], "reset": True},
    ]}
    before = _recipe_state()
    result = entry.execute("blockout_batch", payload, ctx())
    expect_failure(result, "invalid_params")
    assert _recipe_state() == before
    payload["models"].reverse()
    result = entry.execute("blockout_batch", payload, ctx())
    expect_unified_success(result, "blockout_batch", "keep_live")
    assert len(result["affected"]) == 3 and len(scene_objects()) == 3
    assert recipes.active_context() is None


def test_recipe_rollback_preserves_unrelated_resource_registration():
    reset()
    other = bpy.data.objects.new("unrelated", None)
    bpy.context.scene.collection.objects.link(other)
    registered = []

    def register_then_fail(ref, scene):
        registered.append(resources.adopt(other, "object", scene=scene))
        raise RuntimeError("unrelated registration during observation")

    args = {"plan": {"components": [{"id": "base"}]}, "replace": True}
    with patch.object(recipes.common, "observe_ref", side_effect=register_then_fail):
        failed = recipes.dispatch(recipes.OP_PLAN_BUILD, args, ctx())
    _expect_recovery(failed)
    assert len(registered) == 1 and resources.resolve(registered[0]).block == other
    assert scene_objects() == ["unrelated"] and not bpy.data.meshes


def _base_plan():
    return recipes.dispatch(recipes.OP_PLAN_BUILD, {"plan": {"components": [{"id": "base"}]}, "replace": True}, ctx())


def test_registration_during_first_rollback_delete_survives():
    reset()
    other = bpy.data.objects.new("late", None)
    bpy.context.scene.collection.objects.link(other)
    registered = []
    delete = resources.delete

    def register_after_delete(ref, **kwargs):
        result = delete(ref, **kwargs)
        if not registered:
            registered.append(resources.adopt(other, "object"))
        return result

    with patch.object(resources, "delete", side_effect=register_after_delete):
        with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("observation failed")):
            failed = _base_plan()
    _expect_recovery(failed)
    assert len(registered) == 1 and resources.resolve(registered[0]).block == other
    assert scene_objects() == ["late"] and not bpy.data.meshes


def test_rollback_does_not_remove_mesh_gained_by_another_user():
    reset()
    other = bpy.data.objects.new("borrower", bpy.data.meshes.new("initial"))
    bpy.context.scene.collection.objects.link(other)
    retained = []

    def share_then_fail(ref, scene):
        other.data = resources.resolve(ref, scene=scene).block.data
        retained.append(resources.current_ref(other.data, "mesh"))
        raise RuntimeError("mesh now shared")

    with patch.object(recipes.common, "observe_ref", side_effect=share_then_fail):
        failed = _base_plan()
    _expect_recovery(failed)
    assert bpy.data.objects.get("borrower") == other and len(retained) == 1
    assert resources.resolve(retained[0]).block == other.data and len(other.data.vertices) == 8
    assert retained[0] in failed["targets"]


def test_replaced_names_survive_duplicate_and_reopen():
    reset()
    expect_unified_success(_base_plan(), recipes.OP_PLAN_BUILD, "bake")
    made = _base_plan()
    expect_unified_success(made, recipes.OP_PLAN_BUILD, "bake")
    ob = bpy.data.objects["PLAN_base"]
    obj_ref = made["affected"][0]
    mesh_ref = resources.current_ref(ob.data, "mesh")
    index = resources.IdentityIndex.from_json(bpy.context.scene.get(resources.INDEX_NAMESPACE))
    names = [index.entry(ref["id"])["name"] for ref in (obj_ref, mesh_ref)]
    clone = ob.copy()
    clone.data = ob.data.copy()
    bpy.context.scene.collection.objects.link(clone)
    path = str(Path(bpy.app.tempdir) / "replacement-identity.blend")
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    resources.reset_session_cache()
    assert resources.reconcile()["reassigned"] == 2
    actual = [resources.resolve(ref).block.name for ref in (obj_ref, mesh_ref)]
    assert names == actual == ["PLAN_base", "PLAN_base"], (names, actual)
    assert bpy.data.objects["PLAN_base"].data == resources.resolve(mesh_ref).block


def test_public_feature_source_never_resolves_a_temporary_suffix():
    reset()
    expect_unified_success(_base_plan(), recipes.OP_PLAN_BUILD, "bake")
    plan = {"components": [{"id": "base"}, {"id": "base.001", "kind": "cylinder"}],
            "features": [{"id": "rail", "kind": "array", "src": "PLAN_base.001", "count": 1}]}
    result = recipes.dispatch(recipes.OP_PLAN_BUILD, {"plan": plan, "replace": True}, ctx())
    expect_unified_success(result, recipes.OP_PLAN_BUILD, "bake")
    blocks = [resources.resolve(ref).block for ref in result["affected"]]
    counts = [len(ob.data.vertices) for ob in blocks]
    assert counts == [8, 64, 64], counts
    assert [ob.name for ob in blocks] == result["domain"]["all_objects"] == ["PLAN_base", "PLAN_base.001", "PLAN_rail_1"]


def test_detached_collection_is_unlinked_before_rollback_verification():
    reset()
    detached = bpy.data.collections.new("BLOCKOUT")
    bystander = bpy.data.objects.new("untouched", None)
    detached.objects.link(bystander)
    before = _recipe_state()
    spec = {"name": "temp", "parts": [{"id": "x", "prim": "box", "size_bu": [1, 1, 1]}], "reset": True}
    with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("after temporary link")):
        failed = recipes.dispatch(recipes.OP_BLOCKOUT, spec, ctx())
    _expect_rollback(failed, before, [])
    assert not scene_objects() and detached.objects.get("untouched") == bystander


def test_reset_rejects_cross_collection_removal_before_writing():
    reset()
    spec = {"name": "temp", "parts": [{"id": "x", "prim": "box", "size_bu": [1, 1, 1]}], "reset": True}
    old = recipes.dispatch(recipes.OP_BLOCKOUT, spec, ctx())
    expect_unified_success(old, recipes.OP_BLOCKOUT, "keep_live")
    ob = resources.resolve(old["affected"][0]).block
    outside = bpy.data.collections.new("other")
    bpy.context.scene.collection.children.link(outside)
    outside.objects.link(ob)
    before = _recipe_state()
    expect_failure(recipes.dispatch(recipes.OP_BLOCKOUT, spec, ctx()), "scope_conflict")
    assert _recipe_state() == before and outside.objects.get(ob.name) == ob
    assert resources.resolve(old["affected"][0]).block == ob


def test_retire_rechecks_collection_links_after_each_delete():
    reset()
    args = {"plan": {"components": [{"id": "first"}, {"id": "second"}]}, "replace": True}
    old = recipes.dispatch(recipes.OP_PLAN_BUILD, args, ctx())
    first, second = old["affected"]
    survivor = resources.resolve(second).block
    outside = bpy.data.collections.new("other")
    bpy.context.scene.collection.children.link(outside)
    delete = resources.delete

    def link_after_delete(ref, **kwargs):
        result = delete(ref, **kwargs)
        if ref == first:
            outside.objects.link(survivor)
        return result

    with patch.object(resources, "delete", side_effect=link_after_delete):
        failed = recipes.dispatch(recipes.OP_PLAN_BUILD, args, ctx())
    _expect_recovery(failed)
    assert outside.objects.get("PLAN_second") == survivor == resources.resolve(second).block


def test_pipeline_blocks_legacy_geo_auto_apply_helper_in_recipe_scope():
    for op in ("apply_mods", "bevel", "boolean", "tube", "hole_cut", "slots_cut"):
        assert pipeline.legacy_geo_step_blocked("geometry.geo", op) is True
        assert pipeline.legacy_geo_step_blocked("geo", op) is True
    assert pipeline.legacy_geo_step_blocked("geometry.geo", "bbox_all") is False
    assert pipeline.legacy_geo_step_blocked("workflow.plan", "p_build") is False
    reset()
    with recipes.bound_recipe_call(ctx()):
        assert pipeline.legacy_geo_step_blocked("geometry.geo", "bevel") is True
    assert pipeline.legacy_geo_step_blocked("geometry.geo", "bevel") is True


def _panel_target(live=True):
    bpy.ops.mesh.primitive_cube_add(size=2)
    ob = bpy.context.object
    ob.name = "Body"
    ob["asset_tag"] = "body-v1"
    resources.adopt(ob.data, "mesh")
    ref = resources.adopt(ob, "object")
    if live:
        mod = ob.modifiers.new("LeaveLive", "BEVEL")
        mod.width, mod.segments = 0.015, 3
        resources.adopt_modifier(ob, mod)
    return ob, ref


def test_panel_cut_preserves_live_identity_and_split_geometry():
    from dsh_blender_runtime.assembly.vehicle.panels import vehicle_panels

    for separate in (False, True):
        args = {"object_name": "Body", "cuts_mm": [-350, 250], "gap_mm": 10, "separate": separate}
        reset()
        _panel_target(False)
        control = json.loads(vehicle_panels(**args))
        assert control["ok"] and control["part_count"] == (3 if separate else 1), control
        expected = sorted(base_topology(bpy.data.objects[name]) for name in control["parts"])
        reset()
        ob, ref = _panel_target()
        originals = _originals({"affected": [ref]})
        live = originals[-1][0]
        pointer = ob.modifiers[0].as_pointer()
        with recipes.bound_recipe_call(ctx()), forbidden_legacy_helpers(), \
                patch.object(recipes.common, "execute_action", wraps=recipes.common.execute_action) as calls:
            result = json.loads(vehicle_panels(**args))
        assert [mod.name for mod in ob.modifiers] == ["LeaveLive"], result
        assert resources.resolve(live).block.as_pointer() == pointer
        assert ob.modifiers[0].segments == 3 and r6(ob.modifiers[0].width) == 0.015
        assert ob["asset_tag"] == "body-v1"
        expect_unified_success(result, "vehicle_panels", "bake")
        assert any(call.args[0] == "modeling_slots_cut" and call.args[1]["persistence"] == "bake"
                   for call in calls.call_args_list), calls.call_args_list
        first = result["affected"][0]
        assert first["id"] == ref["id"] and first["revision"] > ref["revision"]
        assert resources.resolve(first).block == ob and ref in result["targets"]
        _expect_deleted([originals[1]])
        parts = [resources.resolve(item).block for item in result["affected"]]
        assert sorted(base_topology(part) for part in parts) == expected
        assert sorted(part.name for part in parts) == scene_objects() == sorted(result["domain"]["parts"])
        assert len(bpy.data.meshes) == len(parts)
        assert len({resources.current_ref(part.data, "mesh")["id"] for part in parts}) == len(parts)
        assert len({resources.current_ref(part.modifiers[0], "modifier", owner=part)["id"]
                    for part in parts}) == len(parts)
        xs = sorted({r6(v.co.x) for part in parts for v in part.data.vertices})
        assert_close(xs, [-1, -0.355, -0.345, 0.245, 0.255, 1], "panel boundaries")


def test_panel_compensation_and_incompatible_assets():
    from dsh_blender_runtime.assembly.vehicle.panels import vehicle_panels

    reset()
    ob, ref = _panel_target()
    originals = _originals({"affected": [ref]})
    before = _recipe_state()
    args = {"object_name": "Body", "cuts_mm": [0], "separate": True}
    with recipes.bound_recipe_call(ctx()):
        with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("post-cut observation")):
            failed = json.loads(vehicle_panels(**args))
        _expect_rollback(failed, before, originals)
        ob.shape_key_add(name="Basis")
        before = _recipe_state()
        with patch.object(recipes.common, "execute_action", side_effect=AssertionError("must not write")) as run:
            rejected = json.loads(vehicle_panels(**args))
        expect_failure(rejected, "unsupported")
        assert not run.called and _recipe_state() == before and ob.data.shape_keys is not None


STATIONS = [{"x_mm": x, "z_bottom_mm": 80, "z_top_mm": 850, "half_w_mm": 560}
            for x in (100, 400, 700, 1000, 1300, 1600)]


def test_panel_action_failure_and_unmanaged_compensation():
    from dsh_blender_runtime.assembly.vehicle.panels import vehicle_panels

    reset()
    bpy.ops.mesh.primitive_cube_add(size=1)
    ob = bpy.context.object
    ob.modifiers.new("LeaveLive", "BEVEL")
    before = _recipe_state()
    with recipes.bound_recipe_call(ctx()):
        refused = recipes.common.failure("modeling_slots_cut", "scope_conflict", detail="kernel refused edit")
        with patch.object(recipes.common, "execute_action", return_value=refused):
            result = json.loads(vehicle_panels(object_name=ob.name, cuts_mm=[0]))
        _expect_rollback(result, before, [])
        assert result["failure"]["code"] == "scope_conflict"
        with patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("unmanaged target")):
            result = json.loads(vehicle_panels(object_name=ob.name, cuts_mm=[0]))
        _expect_rollback(result, before, [])
        assert resources.NAMESPACE not in ob and resources.NAMESPACE not in ob.data
        success = json.loads(vehicle_panels(object_name=ob.name, cuts_mm=[0], separate=False))
        expect_unified_success(success, "vehicle_panels", "bake")
        assert len(ob.data.polygons) > 6 and ob.modifiers[0].name == "LeaveLive"


def _skin_source_geometry(mesh):
    skin = mesh.skin_vertices[0].data
    return (
        tuple(tuple(v.co) for v in mesh.vertices),
        tuple((tuple(s.radius), s.use_root, s.use_loose) for s in skin),
        sorted(tuple(sorted(e.vertices)) for e in mesh.edges),
        sorted(tuple(p.vertices) for p in mesh.polygons),
    )


def _ordered_human_base(**args):
    """Give the two real generators identical Skin input without changing the production mesh builder."""
    import bmesh
    from dsh_blender_runtime.assembly import human

    build = human._body_source_mesh

    def ordered_mesh(*positional, **kwargs):
        mesh = build(*positional, **kwargs)
        before = _skin_source_geometry(mesh)
        # The native UV sphere emits edges in varying order. Skin follows that order at
        # the head's branch vertices. Reversing only edge order changed 55961 corners to 55967.
        bm = bmesh.new()
        try:
            bm.from_mesh(mesh)
            bm.verts.index_update()
            for items in (bm.edges, bm.faces):
                ordered = sorted(items, key=lambda elem: tuple(sorted(v.index for v in elem.verts)))
                rank = {elem: index for index, elem in enumerate(ordered)}
                items.sort(key=rank.__getitem__)
                items.index_update()
            bm.to_mesh(mesh)
        finally:
            bm.free()
        for edge in mesh.edges:
            a, b = edge.vertices
            if a > b:
                edge.vertices = (b, a)
        mesh.update()
        assert _skin_source_geometry(mesh) == before
        assert [tuple(edge.vertices) for edge in mesh.edges] == before[2]
        return mesh

    with patch.object(human, "_body_source_mesh", ordered_mesh):
        return human.human_base(**args)


def _human_geometry(ob):
    """Capture the actual baked indices, coordinates and all joint transforms before scene reset."""
    from array import array

    def column(items, field, width, kind="i"):
        values = array(kind, [0]) * (len(items) * width)
        items.foreach_get(field, values)
        return values

    def transform(obj):
        return tuple(tuple(row) for row in obj.matrix_world)

    mesh = ob.data
    joints = {obj.name: transform(obj) for obj in bpy.context.scene.objects if obj.type == "EMPTY"}
    assert len(joints) == 19
    return {
        "world": transform(ob),
        "vertices": column(mesh.vertices, "co", 3, "f"),
        "edges": column(mesh.edges, "vertices", 2),
        "face_sizes": column(mesh.polygons, "loop_total", 1),
        "face_vertices": column(mesh.loops, "vertex_index", 1),
        "joints": joints,
    }


def test_protected_generators_against_geometry_controls():
    from dsh_blender_runtime.assembly import human, vehicle

    for op, fn, args, live in (
        ("vehicle_base", vehicle.vehicle_base, {"stations": 16, "section_pts": 12}, False),
        ("vehicle_loft", vehicle.vehicle_loft, {"stations": STATIONS, "subsurf": 1}, True),
        ("vehicle_loft", vehicle.vehicle_loft, {"stations": STATIONS, "subsurf": 0,
                                              "crease_lines": [{"x_mm": 700, "radius_mm": 7}]}, True),
        ("human_base", _ordered_human_base, {"height_mm": 1750}, False),
        ("human_head", human.head_base, {"subsurf": 1}, True),
    ):
        reset()
        control = json.loads(fn(**args))
        assert control["ok"], control
        expected = evaluated_counts(bpy.data.objects[control["object"]])
        if op == "human_base":
            expected_human = _human_geometry(bpy.data.objects[control["object"]])
        expected_names = scene_objects()
        reset()
        with recipes.bound_recipe_call(ctx()), forbidden_legacy_helpers(), \
                patch.object(recipes.common, "execute_action", wraps=recipes.common.execute_action) as calls:
            result = json.loads(fn(**args))
        expect_unified_success(result, op, "keep_live" if live else "bake")
        assert scene_objects() == expected_names and result["domain"]["object"] == control["object"]
        ob = bpy.data.objects[control["object"]]
        assert bool(ob.modifiers) is live and ob == resources.resolve(result["affected"][0]).block
        for obj in bpy.context.scene.objects:
            assert resources.resolve(resources.current_ref(obj, "object")).block == obj
            if obj.type == "MESH":
                assert resources.resolve(resources.current_ref(obj.data, "mesh")).block == obj.data
        for mod in ob.modifiers:
            assert resources.resolve(resources.current_ref(mod, "modifier", owner=ob)).block == mod
        actual = evaluated_counts(ob)
        assert_close(actual["bounds"], expected["bounds"], op + " bounds", 0.0001)
        if op == "human_base":
            # At level one, each Skin face corner creates one quad (two triangles).
            assert actual["triangles"] == expected["triangles"] == 2 * 55961, (actual, expected)
            measured = _human_geometry(ob)
            for field, reference in expected_human.items():
                assert measured[field] == reference, (op, field)
            for counts in (actual, expected):
                assert counts["vertices"] - counts["polygons"] == 2230
                assert counts["triangles"] == 2 * counts["polygons"]
            for key in ("height_mm", "heads_measured", "head_mm", "shoulder_w_mm", "marker_count"):
                assert result["domain"][key] == control[key], (key, result["domain"][key], control[key])
        else:
            assert actual["triangles"] == expected["triangles"], (op, actual, expected)
        if args.get("subsurf") != 0:
            assert calls.called, op
        before = _recipe_state()
        with recipes.bound_recipe_call(ctx()), patch.object(recipes.common, "observe_ref", side_effect=RuntimeError("late")):
            failed = json.loads(fn(**dict(args, name="Scratch")))
        _expect_rollback(failed, before, _originals(result))


def check_existing_production_entries():
    RUNTIME = Path(__file__).resolve().parents[4] / "blender" / "python" / "dsh_blender_runtime"
    blockout = (RUNTIME / "geometry" / "blockout" / "ops.py").read_text(encoding="utf-8")
    shapegen = (RUNTIME / "geometry" / "shapegen.py").read_text(encoding="utf-8")
    plan = (RUNTIME / "workflow" / "plan.py").read_text(encoding="utf-8")
    assert "active_context" in blockout and "OP_BLOCKOUT" in blockout
    assert "active_context" in shapegen and "OP_REVOLVE" in shapegen
    assert "active_context" in plan and "OP_PLAN_BUILD" in plan
    source = (RUNTIME / "workflow" / "pipeline.py").read_text(encoding="utf-8")
    assert "legacy_geo_step_blocked" in source and "active_context" in source


if __name__ == "__main__":
    check_existing_production_entries()
    test_blockout_recipe_matches_legacy_and_keeps_bevel_live()
    test_blockout_recipe_explicit_bake_and_trust_rejections()
    test_shape_revolve_recipe_equivalence_and_guards()
    test_plan_build_recipe_equivalence_unsupported_and_guards()
    test_pipeline_blocks_legacy_geo_auto_apply_helper_in_recipe_scope()
    test_plan_replace_validates_offsets_and_keeps_originals_until_observed()
    test_blockout_reset_retains_real_live_resources_and_removes_only_owned_blocks()
    test_blockout_failure_restores_setup_and_preserves_nested_recovery()
    test_plan_partial_removal_stops_and_reports_recovery()
    test_bake_failure_restores_previous_mesh_and_revision()
    test_replace_rejects_copied_identity_without_invalidating_its_owner()
    test_batch_reset_does_not_discard_earlier_members()
    test_recipe_rollback_preserves_unrelated_resource_registration()
    test_registration_during_first_rollback_delete_survives()
    test_rollback_does_not_remove_mesh_gained_by_another_user()
    test_replaced_names_survive_duplicate_and_reopen()
    test_public_feature_source_never_resolves_a_temporary_suffix()
    test_detached_collection_is_unlinked_before_rollback_verification()
    test_reset_rejects_cross_collection_removal_before_writing()
    test_retire_rechecks_collection_links_after_each_delete()
    test_panel_cut_preserves_live_identity_and_split_geometry()
    test_panel_compensation_and_incompatible_assets()
    test_protected_generators_against_geometry_controls()
    test_panel_action_failure_and_unmanaged_compensation()
    print("PASS first_party_recipes")
