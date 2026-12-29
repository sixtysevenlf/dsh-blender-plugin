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

    def __enter__(self):
        def boom(*_args, **_kwargs):
            raise AssertionError("legacy helper must not be called on the new recipe path")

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
    print("PASS first_party_recipes")
