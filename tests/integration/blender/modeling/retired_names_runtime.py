# -*- coding: utf-8 -*-
"""Real Blender 4.2 guard for 1.33/8.10: old names stay untouched, no unapproved retirement, complementary paths work."""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.geometry import geo  # noqa: E402
from dsh_blender_runtime.geometry.blockout.common import _add_bevel  # noqa: E402
from dsh_blender_runtime.generated import registry  # noqa: E402
from dsh_blender_runtime.modeling import effects, resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch as actions_dispatch  # noqa: E402
from dsh_blender_runtime.modeling import declared_capability_names  # noqa: E402

UNIT = (0.0, 1.0)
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


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def write_context():
    return {
        "caller": {"id": "wf28-retired-agent", "role": "main"},
        "session": {"id": "wf28-retired-session", "active": True, "authorized": True},
        "scope": {"id": "wf28-retired-session", "kind": "exclusive"},
    }


def effect_context():
    return {
        "caller": {"id": "wf28-retired-agent", "role": "main"},
        "session": {"id": "wf28-retired-session", "active": True, "authorized": True},
        "scope": {"id": "wf28-retired-session", "kind": "exclusive"},
        "checkpoint": None,
    }


def topology(ob):
    mesh = ob.data
    return (len(mesh.vertices), len(mesh.edges), len(mesh.polygons))


def world_bounds(ob):
    points = [ob.matrix_world @ vertex.co for vertex in ob.data.vertices]
    xs = [point.x for point in points]
    ys = [point.y for point in points]
    zs = [point.z for point in points]
    return {
        "min": [min(xs), min(ys), min(zs)],
        "max": [max(xs), max(ys), max(zs)],
    }


def scene_fingerprint():
    scene = bpy.context.scene
    return {
        "objects": sorted(ob.name for ob in scene.objects),
        "meshes": sorted((mesh.name, len(mesh.vertices), len(mesh.polygons)) for mesh in bpy.data.meshes),
    }


def managed_cube(prefix):
    mesh = bpy.data.meshes.new(prefix + "Mesh")
    mesh.from_pydata(CUBE_VERTS, [], CUBE_FACES)
    mesh.update()
    ob = bpy.data.objects.new(prefix, mesh)
    bpy.context.scene.collection.objects.link(ob)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    return ob, obj_ref


def audit_contract():
    ledger = json.loads((ROOT / "tests/fixtures/modeling/operator-retirement.json").read_text(encoding="utf-8"))
    inventory = json.loads(
        (ROOT / "tests/fixtures/modeling/legacy-operator-inventory.json").read_text(encoding="utf-8")
    )
    audit = ledger.get("migration_audit")
    assert isinstance(audit, dict), "migration_audit missing"
    assert audit["version"] == 1 and audit["task"] == "1.33"
    assert ledger["change_control"]["recorded_approvals"] == []
    assert ledger["change_control"]["recorded_deferrals"] == []
    summary = audit["summary"]
    assert summary["retired"] == 0 and summary["approved"] == 0
    assert summary["deferred"] == 0 and summary["wave1"] == 0
    assert summary["decision_required"] == 22
    assert summary["complementary_retained"] == 10
    assert audit["legacy_retention"]["removed"] == 0
    assert audit["legacy_retention"]["removed_ids"] == []
    assert [entry["id"] for entry in audit["entries"]] == [row["id"] for row in inventory["operators"]]
    assert len(audit["entries"]) == 218
    assert all(entry["legacy_presence"]["present"] for entry in audit["entries"])
    assert all(not entry["review"]["retired"] for entry in audit["entries"])
    assert all(entry["review"]["approval"] is None for entry in audit["entries"])
    assert all(entry["review"]["deferral"] is None for entry in audit["entries"])
    assert all(entry["review"]["approval_status"] == "pending_user" for entry in audit["entries"])
    assert all(not entry["id"].startswith("vision") for entry in audit["entries"])
    assert audit["baseline"]["declaration_actions"] == 62
    catalog = audit["new_action_catalog"]
    wired = [item for item in catalog if item["wired_public"]]
    unwired = [item for item in catalog if not item["wired_public"]]
    assert audit["baseline"]["wired_public_count"] == len(wired)
    assert audit["baseline"]["unwired_declared_count"] == len(unwired)
    assert len(wired) + len(unwired) == 62
    gaps = audit["baseline"]["production_gaps"]
    assert gaps["recipe_adapter_present"] is True
    assert gaps["recipe_tests_present"] is True
    from dsh_blender_runtime.modeling.recipes import entry
    binding = gaps["recipe_production_binding"]
    assert gaps["recipe_production_caller_binding_missing"] is False
    assert gaps["recipe_production_caller_binding_present"] is True
    assert binding["verified"] is True and binding["problems"] == []
    assert binding["runtime_executed"] is False  # The audit itself only reads sources.
    assert tuple(link["link"] for link in binding["chain"]) == (
        "plugin_apply", "compose_operator_surface", "recipe_transport", "recipe_receipt",
        "tool_execute_route", "gateway_modeling_recipe", "gateway_recipe_envelope",
        "python_recipe_entry", "python_bound_context",
    )
    assert all(link["verified"] for link in binding["chain"])
    extra = (
        "surface_loft", "vehicle_base", "vehicle_loft", "vehicle_panels", "vehicle_regions",
        "shape_loft", "shape_panels", "shape_regions", "human_base", "human_head", "asm_repair", "fix_clash",
    )
    assert len(entry.LOCKED_RECIPES) == 5
    assert tuple(entry._RECIPES) == entry.LOCKED_RECIPES and tuple(entry._GENERATORS) == extra
    assert tuple(item["name"] for item in binding["names"]) == entry.LOCKED_RECIPES + extra
    routes = {**entry._RECIPES, **entry._GENERATORS}
    for item in binding["names"]:
        assert item["bound"] and item["entry_locked"] and item["host_locked"]
        assert item["entry_api"] == ".".join(routes[item["name"]])
        assert item["runtime_executed"] is False
        assert item["legacy_id"] == ("route." if item["name"] == "fix_clash" else "plan.") + item["name"]
        before = scene_fingerprint()
        rejected = entry.execute(item["name"], {}, None)
        assert rejected["ok"] is False and rejected["failure"]["scene_changed"] is False
        assert scene_fingerprint() == before
    assert len(wired) == 62 and not unwired
    assert gaps["catalog_usability_test_present"] is True
    assert gaps["catalog_help_smoke_present"] is True
    assert gaps["help_actual_smoke_missing"] is False
    assert (ROOT / "tests/integration/blender/modeling/catalog_help_smoke.py").is_file()
    tool_surface = (ROOT / "shared/protocol/tool-surface.generated.ts").read_text(encoding="utf-8")
    op_policy = (ROOT / "shared/protocol/op-policy.generated.ts").read_text(encoding="utf-8")
    assert "vision_detect" in tool_surface and "vision_infer" in tool_surface
    assert "vision_detect" in op_policy and "vision_infer" in op_policy
    return {
        "entries": len(audit["entries"]),
        "decision_required": summary["decision_required"],
        "complementary_retained": summary["complementary_retained"],
        "retired": summary["retired"],
        "vision_detect_preserved": True,
    }


def legacy_complementary_and_old_names():
    reset()
    box = geo.box("LegacyBox", UNIT, UNIT, UNIT)
    assert topology(box) == (8, 12, 6), topology(box)
    geo.bevel(box, width_mm=50.0, segments=2, angle_deg=30.0)
    assert len(box.modifiers) == 0, "old geo.bevel must still bake immediately"
    baked_topology = topology(box)
    assert baked_topology[0] > 8, baked_topology

    reset()
    live_box = geo.box("LegacyLiveBox", UNIT, UNIT, UNIT)
    _add_bevel(live_box, 0.05)
    assert any(modifier.type == "BEVEL" for modifier in live_box.modifiers), "old live bevel helper must remain"
    assert topology(live_box) == (8, 12, 6), "live bevel must keep base topology"

    reset()
    source = geo.box("MirrorSource", UNIT, UNIT, UNIT)
    mirrored = geo.mirror(source, axis="Y")
    assert mirrored is not None and mirrored.name != source.name
    assert source.name in bpy.context.scene.objects
    assert mirrored.name in bpy.context.scene.objects
    assert mirrored.data is not source.data
    assert len([ob for ob in bpy.context.scene.objects]) == 2

    reset()
    array_source = geo.box("ArraySource", UNIT, UNIT, UNIT)
    copies = geo.linear_array(array_source, 3, (1.0, 0.0, 0.0))
    assert len(copies) == 3 and copies[0] is array_source
    assert len({id(ob.data) for ob in copies}) == 3
    assert len(list(bpy.context.scene.objects)) == 3

    reset()
    join_a = geo.box("JoinA", UNIT, UNIT, UNIT)
    join_b = geo.box("JoinB", UNIT, UNIT, UNIT)
    join_b_name = join_b.name
    join_b.location.x = 3.0
    bpy.context.view_layer.update()
    joined = geo.join([join_a, join_b])
    assert joined is join_a
    bounds = world_bounds(joined)
    assert abs(bounds["min"][0]) <= 1e-6, bounds
    assert abs(bounds["max"][0] - 4.0) <= 1e-6, ("corrected legacy join must keep world-space geometry", bounds)
    matrix = [list(row) for row in joined.matrix_world]
    assert matrix == [[1.0, 0.0, 0.0, 0.0], [0.0, 1.0, 0.0, 0.0], [0.0, 0.0, 1.0, 0.0], [0.0, 0.0, 0.0, 1.0]], matrix
    assert join_b_name not in bpy.context.scene.objects

    reset()
    shade = geo.box("ShadeBox", UNIT, UNIT, UNIT)
    geo.shade_auto(shade, angle_deg=35.0)
    assert topology(shade) == (8, 12, 6), topology(shade)

    return {
        "immediate_bevel_baked_vertices": baked_topology[0],
        "live_bevel_modifier": True,
        "independent_mirror_objects": 2,
        "independent_array_objects": 3,
        "legacy_join_world_space_corrected": True,
    }


def new_public_and_isolated_paths():
    reset()
    assert len(registry.MODELING_ACTIONS) == 48
    assert len(actions_dispatch.DECLARED_ACTIONS) == 48
    assert len(actions_dispatch.SUPPORTED_ACTIONS) == 48
    declared = set(declared_capability_names())
    assert len(declared) == 48
    for op in ("modeling_join_world_space", "modeling_effect_add", "modeling_mirror_create", "modeling_mesh_repair", "modeling_sculpt_remesh"):
        assert op in actions_dispatch.SUPPORTED_ACTIONS, op

    reset()
    ob_a, ref_a = managed_cube("PublicJoinA")
    ob_b, ref_b = managed_cube("PublicJoinB")
    consumed_name = ob_b.name
    ob_b.location.x = 3.0
    bpy.context.view_layer.update()
    with actions_dispatch.bound_call(write_context()):
        joined = actions_dispatch.execute(
            "modeling_join_world_space",
            {
                "targets": [dict(ref_a), dict(ref_b)],
                "persistence": "bake",
                "consume_sources": True,
            },
        )
    assert joined["ok"] is True and joined["committed"] is True, joined
    assert joined["persistence"] == "bake", joined["persistence"]
    assert len(list(bpy.context.scene.objects)) == 1, "public join must consume source objects"
    assert consumed_name not in bpy.context.scene.objects
    joined_bounds = world_bounds(ob_a)
    assert abs(joined_bounds["min"][0]) <= 1e-6, joined_bounds
    assert abs(joined_bounds["max"][0] - 4.0) <= 1e-6, joined_bounds

    reset()
    target, target_ref = managed_cube("PublicBevelTarget")
    with actions_dispatch.bound_call(write_context()):
        added = actions_dispatch.execute(
            "modeling_bevel_add",
            {
                "target": target_ref,
                "width_mm": 50.0,
                "segments": 2,
                "angle_deg": 30.0,
                "persistence": "keep_live",
            },
        )
    assert added["ok"] is True and added["committed"] is True, added
    assert added["persistence"] == "keep_live", added["persistence"]
    assert any(modifier.type == "BEVEL" for modifier in target.modifiers), target.modifiers
    assert topology(target) == (8, 12, 6), "live bevel must keep base geometry"

    reset()
    effect_target, effect_ref = managed_cube("LiveEffectTarget")
    mirrored = effects.dispatch(
        effects.EFFECT_ADD,
        {"target": effect_ref, "effect": "mirror", "parameters": {"axes": ["x"]}, "persistence": "keep_live"},
        effect_context(),
    )
    assert mirrored["ok"] is True and mirrored["persistence"] == "keep_live", mirrored
    effect_ref = mirrored["affected"][0]
    arrayed = effects.dispatch(
        effects.EFFECT_ADD,
        {"target": effect_ref, "effect": "array", "parameters": {"count": 2}, "persistence": "keep_live"},
        effect_context(),
    )
    assert arrayed["ok"] is True and arrayed["persistence"] == "keep_live", arrayed
    assert len(list(bpy.context.scene.objects)) == 1, "live effects must keep a single object"
    types = [modifier.type for modifier in effect_target.modifiers]
    assert "MIRROR" in types and "ARRAY" in types, types

    return {
        "declared_p": len(declared),
        "public_supported": len(actions_dispatch.SUPPORTED_ACTIONS),
        "public_join_world_space": True,
        "public_live_bevel": True,
        "isolated_live_effects_single_object": types,
    }


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    snapshot = {
        "audit": audit_contract(),
        "legacy": legacy_complementary_and_old_names(),
        "paths": new_public_and_isolated_paths(),
    }
    print("RETIRED_NAMES_RUNTIME " + json.dumps(snapshot, sort_keys=True, allow_nan=False), flush=True)


if __name__ == "__main__":
    main()
