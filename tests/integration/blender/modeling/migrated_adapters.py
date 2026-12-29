# -*- coding: utf-8 -*-
"""Real Blender 4.2 validation for 1.28 protected modeling adapter entry."""

import json
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import observe, recovery, resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import protected_adapters  # noqa: E402

SESSION = "wf28-migrated-session"
AGENT = "wf28-migrated-agent"
REPAIR_TRACE = ["merge_doubles", "dissolve_degenerate", "delete_loose", "recalc_normals"]


def reset():
    protected_adapters.clear_providers()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def trusted(role="main", authorized=True, active=True, scope=None):
    return {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": active, "authorized": authorized},
        "scope": {"id": SESSION, "kind": "exclusive"} if scope is None else scope,
    }


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def adopt(ob, mesh, scene):
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    return obj_ref, mesh_ref


def make_ico(prefix, scene, subdivisions=3):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdivisions, radius=1.0)
    mesh = bpy.data.meshes.new(prefix + "Mesh")
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    ob = link_object(prefix, mesh)
    obj_ref, mesh_ref = adopt(ob, mesh, scene)
    return ob, mesh, obj_ref, mesh_ref


def make_broken(prefix, scene):
    bm = bmesh.new()
    raw = [
        (-0.5, -0.5, -0.5), (0.5, -0.5, -0.5), (0.5, 0.5, -0.5), (-0.5, 0.5, -0.5),
        (-0.5, -0.5, 0.5), (0.5, -0.5, 0.5), (0.5, 0.5, 0.5), (-0.5, 0.5, 0.5),
    ]
    verts = [bm.verts.new(co) for co in raw]
    for face in [(0, 1, 2, 3), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]:
        bm.faces.new([verts[index] for index in face])
    bm.verts.new((-0.5, -0.5, -0.5))
    bm.verts.new((5.0, 5.0, 5.0))
    a = bm.verts.new((2.0, 0.0, 0.0))
    b = bm.verts.new((2.0, 0.0, 0.0))
    c = bm.verts.new((3.0, 0.5, 0.0))
    bm.faces.new((a, b, c))
    mesh = bpy.data.meshes.new(prefix + "Mesh")
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    ob = link_object(prefix, mesh)
    obj_ref, mesh_ref = adopt(ob, mesh, scene)
    return ob, mesh, obj_ref, mesh_ref


def make_cube(prefix, scene):
    mesh = bpy.data.meshes.new(prefix + "Mesh")
    mesh.from_pydata(
        [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1)],
        [],
        [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)],
    )
    mesh.update()
    ob = link_object(prefix, mesh)
    obj_ref, mesh_ref = adopt(ob, mesh, scene)
    return ob, mesh, obj_ref, mesh_ref


def triangles(mesh):
    return sum(max(0, len(polygon.vertices) - 2) for polygon in mesh.polygons)


def mesh_snapshot(mesh):
    return {
        "vertices": [tuple(round(float(c), 6) for c in vertex.co) for vertex in mesh.vertices],
        "edges": sorted(tuple(sorted(int(i) for i in edge.vertices)) for edge in mesh.edges),
        "polygons": [tuple(int(i) for i in polygon.vertices) for polygon in mesh.polygons],
    }


def base_digest(mesh_ref, scene):
    return observe.observe(mesh_ref, "base", scene=scene)["digest"]


def backup_blocks():
    return [block for block in bpy.data.meshes if block.get(resources.CHECKPOINT_NAMESPACE)]


def assert_clean(scene):
    assert resources.list_checkpoints(scene=scene) == []
    assert backup_blocks() == []
    state = recovery.list_recovery_states(scene=scene)
    assert state["status"] == "clean", state
    assert state["checkpoints"] == [] and state["tainted"] == [], state


def assert_stale(old_observation, scene):
    check = observe.revalidate_observation(old_observation, scene=scene)
    assert check["ok"] is False and check["current"] is False and check["stale"] is True, check


def expect_success(result, op, persistence):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True, (op, result)
    assert result["op"] == op and result["failure"] is None, (op, result)
    assert result["persistence"] == persistence, (op, result)
    assert result["targets"] and result["affected"] and result["observations"], (op, result)
    observation = result["observations"][0]
    assert "counts" in observation["data"] and "vertices" not in observation["data"], observation
    return result


def expect_failure(result, op, code, recovery_state="rejected_before_write", scene_changed=False):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False, (op, result)
    assert result["op"] == op and result["persistence"] is None, (op, result)
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["recovery"] == recovery_state, (recovery_state, result["failure"])
    assert result["failure"]["scene_changed"] == scene_changed, result["failure"]
    return result


def decimate_commits_and_expires_evidence():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_ico("Dense", scene)
    assert triangles(mesh) == 320
    old = observe.observe(obj_ref, "evaluated", scene=scene)
    result = protected_adapters.execute(
        "modeling_mesh_decimate",
        {"target": obj_ref, "ratio": 0.25, "persistence": "bake"},
        trusted(),
        scene=scene,
    )
    expect_success(result, "modeling_mesh_decimate", "bake")
    new_mesh_ref = result["mesh"]["ref"]
    assert new_mesh_ref["id"] == mesh_ref["id"] and new_mesh_ref["revision"] == 2, new_mesh_ref
    assert len(ob.modifiers) == 0 and 0 < triangles(mesh) <= 100, triangles(mesh)
    assert result["mesh"]["after"]["counts"]["triangles"] == triangles(mesh)
    assert result["observations"][0]["data"]["counts"]["triangles"] == triangles(mesh)
    assert_stale(old, scene)
    assert_clean(scene)
    return {"triangles_before": 320, "triangles_after": triangles(mesh), "mesh_revision": new_mesh_ref["revision"]}


def repair_commits_and_rejects_noop():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_broken("Broken", scene)
    old = observe.observe(obj_ref, "evaluated", scene=scene)
    result = protected_adapters.execute(
        "modeling_mesh_repair",
        {"target": obj_ref, "actions": list(REPAIR_TRACE), "persistence": "bake"},
        trusted(),
        scene=scene,
    )
    expect_success(result, "modeling_mesh_repair", "bake")
    assert result["mesh"]["ref"]["revision"] == 2
    assert result["result"]["improved"] is True and result["result"]["residual"] is False
    assert triangles(mesh) == 10 and len(ob.modifiers) == 0
    assert_stale(old, scene)
    assert_clean(scene)
    before = mesh_snapshot(mesh)
    repaired_mesh_ref = result["mesh"]["ref"]
    before_digest = base_digest(repaired_mesh_ref, scene)
    noop = protected_adapters.execute(
        "modeling_mesh_repair", {"target": obj_ref, "persistence": "bake"}, trusted(), scene=scene
    )
    expect_failure(noop, "modeling_mesh_repair", "unsupported", "compensated", False)
    assert mesh_snapshot(mesh) == before and base_digest(repaired_mesh_ref, scene) == before_digest
    assert_clean(scene)
    return {"triangles_after_repair": triangles(mesh), "noop_compensated": True}


def sculpt_remesh_auto_and_explicit_voxel():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_cube("Remesh", scene)
    old = observe.observe(obj_ref, "evaluated", scene=scene)
    auto = protected_adapters.execute(
        "modeling_sculpt_remesh",
        {"target": obj_ref, "max_cells": 8000, "persistence": "bake"},
        trusted(),
        scene=scene,
    )
    expect_success(auto, "modeling_sculpt_remesh", "bake")
    assert auto["sculpt"]["topology_replaced"] is True and auto["sculpt"]["topology_preserved"] is False
    assert len(mesh.vertices) > 8 and len(ob.modifiers) == 0
    assert auto["sculpt"]["auto"] is True and auto["sculpt"]["voxel_size"] > 0, auto["sculpt"]
    assert_stale(old, scene)
    assert_clean(scene)
    live_obj = resources.resolve(obj_ref, scene=scene, check_revision=False).ref
    live_mesh = resources.resolve(mesh_ref, scene=scene, check_revision=False).ref
    explicit = protected_adapters.execute(
        "modeling_sculpt_remesh",
        {"target": live_obj, "voxel_size": 0.25, "persistence": "bake"},
        trusted(),
        scene=scene,
    )
    expect_success(explicit, "modeling_sculpt_remesh", "bake")
    assert explicit["sculpt"]["auto"] is False and explicit["sculpt"]["voxel_size"] == 0.25
    assert explicit["sculpt"]["before"] != explicit["sculpt"]["after"]
    affected = {item["id"]: item for item in explicit["affected"]}
    assert affected[obj_ref["id"]]["revision"] == 3 and affected[mesh_ref["id"]]["revision"] == 3
    assert live_mesh["revision"] == 2
    assert_clean(scene)
    return {"auto_voxel": auto["sculpt"]["voxel_size"], "explicit_voxel": explicit["sculpt"]["voxel_size"]}


def sculpt_multires_keeps_live_modifier_and_expires_evidence():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_cube("Multires", scene)
    old = observe.observe(obj_ref, "evaluated", scene=scene)
    result = protected_adapters.execute(
        "modeling_sculpt_multires",
        {"target": obj_ref, "levels": 2, "persistence": "keep_live"},
        trusted(),
        scene=scene,
    )
    expect_success(result, "modeling_sculpt_multires", "keep_live")
    assert len(ob.modifiers) == 1 and ob.modifiers[0].type == "MULTIRES"
    assert int(ob.modifiers[0].levels) == 2 and int(ob.modifiers[0].sculpt_levels) == 2
    affected = {item["id"]: item for item in result["affected"]}
    assert affected[obj_ref["id"]]["revision"] == obj_ref["revision"] + 1
    assert mesh_ref["id"] not in affected
    assert resources.resolve(mesh_ref, scene=scene, check_revision=True).ref == mesh_ref
    assert result["sculpt"]["live_modifier"] is True and result["sculpt"]["topology_replaced"] is False
    assert_stale(old, scene)
    assert_clean(scene)
    return {"levels": int(ob.modifiers[0].levels), "object_revision": affected[obj_ref["id"]]["revision"]}


def sculpt_displace_bakes_vertices_and_expires_evidence():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_cube("Displace", scene)
    old = observe.observe(obj_ref, "evaluated", scene=scene)
    result = protected_adapters.execute(
        "modeling_sculpt_displace",
        {
            "target": obj_ref,
            "persistence": "bake",
            "strokes": [{"points": [[0, 0, 0]], "radius": 0.5, "strength": 0.8}],
        },
        trusted(),
        scene=scene,
    )
    expect_success(result, "modeling_sculpt_displace", "bake")
    assert result["sculpt"]["topology_preserved"] is True and result["sculpt"]["topology_replaced"] is False
    assert result["sculpt"]["max_delta"] > 0 and result["sculpt"]["changed_vertices"] >= 1
    assert len(mesh.vertices) == 8 and len(mesh.polygons) == 6
    affected = {item["id"]: item for item in result["affected"]}
    assert affected[obj_ref["id"]]["revision"] == 2 and affected[mesh_ref["id"]]["revision"] == 2
    assert_stale(old, scene)
    assert_clean(scene)
    return {"max_delta": result["sculpt"]["max_delta"], "changed_vertices": result["sculpt"]["changed_vertices"]}


def rejects_untrusted_unknown_injected_and_stale_inputs():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_cube("Reject", scene)
    before = mesh_snapshot(mesh)
    digest = base_digest(mesh_ref, scene)
    base = {"target": obj_ref, "ratio": 0.5, "persistence": "bake"}
    rejected = protected_adapters.execute("modeling_mesh_decimate", base, None, scene=scene)
    expect_failure(rejected, "modeling_mesh_decimate", "caller_identity_required")
    inactive = protected_adapters.execute("modeling_mesh_decimate", base, trusted(active=False), scene=scene)
    expect_failure(inactive, "modeling_mesh_decimate", "session_not_ready")
    bad_scope = {"id": SESSION, "kind": "resources", "resources": [obj_ref["id"], mesh_ref["id"]]}
    forbidden = protected_adapters.execute("modeling_mesh_decimate", base, trusted(scope=bad_scope), scene=scene)
    expect_failure(forbidden, "modeling_mesh_decimate", "scope_forbidden")
    injected = protected_adapters.execute(
        "modeling_mesh_decimate", {**base, "algorithm": "model"}, trusted(), scene=scene
    )
    expect_failure(injected, "modeling_mesh_decimate", "invalid_params")
    missing_persistence = protected_adapters.execute(
        "modeling_mesh_decimate", {"target": obj_ref, "ratio": 0.5}, trusted(), scene=scene
    )
    expect_failure(missing_persistence, "modeling_mesh_decimate", "invalid_params")
    wrong_persistence = protected_adapters.execute(
        "modeling_sculpt_remesh", {"target": obj_ref, "persistence": "keep_live"}, trusted(), scene=scene
    )
    expect_failure(wrong_persistence, "modeling_sculpt_remesh", "invalid_params")
    stale = protected_adapters.execute(
        "modeling_mesh_decimate", {**base, "target": {**obj_ref, "revision": 9}}, trusted(), scene=scene
    )
    expect_failure(stale, "modeling_mesh_decimate", "modeling_revision_conflict")
    unknown = protected_adapters.execute("modeling_unknown", base, trusted(), scene=scene)
    expect_failure(unknown, "modeling_unknown", "unsupported")
    real_api_optional = protected_adapters.kit.api_optional
    protected_adapters.kit.api_optional = lambda address: None
    try:
        unbound = protected_adapters.execute("modeling_mesh_decimate", base, trusted(), scene=scene)
    finally:
        protected_adapters.kit.api_optional = real_api_optional
    expect_failure(unbound, "modeling_mesh_decimate", "unsupported")
    assert mesh_snapshot(mesh) == before and base_digest(mesh_ref, scene) == digest
    assert len(ob.modifiers) == 0 and len(mesh.vertices) == 8
    assert_clean(scene)
    return {"rejections": 10, "scene_unchanged": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "decimate_commits_and_expires_evidence": decimate_commits_and_expires_evidence,
        "repair_commits_and_rejects_noop": repair_commits_and_rejects_noop,
        "sculpt_remesh_auto_and_explicit_voxel": sculpt_remesh_auto_and_explicit_voxel,
        "sculpt_multires_keeps_live_modifier_and_expires_evidence": sculpt_multires_keeps_live_modifier_and_expires_evidence,
        "sculpt_displace_bakes_vertices_and_expires_evidence": sculpt_displace_bakes_vertices_and_expires_evidence,
        "rejects_untrusted_unknown_injected_and_stale_inputs": rejects_untrusted_unknown_injected_and_stale_inputs,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("MIGRATED_ADAPTERS_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("MIGRATED_ADAPTERS " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
