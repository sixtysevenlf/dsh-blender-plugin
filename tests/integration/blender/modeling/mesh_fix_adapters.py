# -*- coding: utf-8 -*-
"""Real Blender 4.2.23 validation for 8.5 mesh repair and decimate adapters."""

import json
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.geometry import mesh_fix as legacy_mesh_fix  # noqa: E402
from dsh_blender_runtime.modeling import observe, recovery, resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch  # noqa: E402
from dsh_blender_runtime.modeling.adapters import mesh_fix as mesh_fix_kernel  # noqa: E402

SESSION = "wf28-meshfix-session"
AGENT = "wf28-meshfix-agent"
REPAIR_TRACE = ["merge_doubles", "dissolve_degenerate", "delete_loose", "recalc_normals"]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def context(role="main", authorized=True, active=True, scope=None):
    return {
        "caller": {"id": AGENT, "role": role},
        "session": {"id": SESSION, "active": active, "authorized": authorized},
        "scope": {"id": SESSION, "kind": "exclusive"} if scope is None else scope,
    }


def apply_repair(ob, params):
    return legacy_mesh_fix.fix_repair(objects=[ob.name], **params)


def apply_decimate(ob, params):
    return legacy_mesh_fix.fix_decimate(objects=[ob.name], **params)


def spy_callback(calls):
    def callback(ob, params):
        calls.append(getattr(ob, "name", None))
        raise AssertionError("algorithm callback must not run for rejected calls")

    return callback


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def adopt(ob, mesh, scene):
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    return obj_ref, mesh_ref


def make_ico(prefix, scene=None, subdivisions=3):
    scene = bpy.context.scene if scene is None else scene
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


def make_empty_mesh(prefix, scene):
    mesh = bpy.data.meshes.new(prefix + "Mesh")
    ob = link_object(prefix, mesh)
    obj_ref, mesh_ref = adopt(ob, mesh, scene)
    return ob, mesh, obj_ref, mesh_ref


def make_modifier_object(prefix, scene):
    mesh = bpy.data.meshes.new(prefix + "Mesh")
    mesh.from_pydata(
        [(0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1)],
        [],
        [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)],
    )
    mesh.update()
    ob = link_object(prefix, mesh)
    ob.modifiers.new("Bevel", "BEVEL")
    obj_ref, mesh_ref = adopt(ob, mesh, scene)
    return ob, mesh, obj_ref, mesh_ref


def triangles(mesh):
    return sum(max(0, len(polygon.vertices) - 2) for polygon in mesh.polygons)


def mesh_snapshot(mesh):
    return {
        "name": mesh.name,
        "vertices": [tuple(round(float(c), 6) for c in vertex.co) for vertex in mesh.vertices],
        "edges": sorted(tuple(sorted(int(i) for i in edge.vertices)) for edge in mesh.edges),
        "polygons": [tuple(int(i) for i in polygon.vertices) for polygon in mesh.polygons],
        "materials": [material.name if material else None for material in mesh.materials],
        "custom": dict(mesh.items()),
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
    assert state["checkpoints"] == [], state
    assert state["tainted"] == [], state


def expect_success(result, op):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True, (op, result)
    assert result["committed"] is True, (op, result)
    assert result["complete"] is True, (op, result)
    assert result["op"] == op, (op, result)
    assert result["failure"] is None, (op, result["failure"])
    assert result["persistence"] == "bake", (op, result["persistence"])
    assert result["targets"] and result["affected"] and result["observations"], (op, result)
    observation = result["observations"][0]
    assert "vertices" not in observation["data"] and "faces" not in observation["data"], observation
    assert "counts" in observation["data"], observation
    assert result["mesh"]["baked"] is True, result["mesh"]
    return result


def expect_failure(result, op, code, recovery_state="rejected_before_write"):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, (op, result)
    assert result["committed"] is False, (op, result)
    assert result["complete"] is False, (op, result)
    assert result["op"] == op, (op, result)
    assert result["persistence"] is None, (op, result)
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["recovery"] == recovery_state, (recovery_state, result["failure"])
    return result


def assert_revision_conflict(ref, scene):
    try:
        resources.resolve(ref, scene=scene, check_revision=True)
    except resources.ModelingError as error:
        assert error.code == "modeling_revision_conflict", (error.code, error.details)
        return
    raise AssertionError("expected stale revision for %r" % (ref,))


def assert_stale(old_observation, scene):
    check = observe.revalidate_observation(old_observation, scene=scene)
    assert check["ok"] is False and check["current"] is False, check
    assert check["stale"] is True, check
    assert check["reasons"] == ["dependency-stale"], check
    assert check["staleness"]["stale"] is True, check["staleness"]
    return check


def assert_fresh(obj_ref, old_observation, scene):
    fresh = observe.observe(obj_ref, "evaluated", scene=scene)
    assert fresh["digest"] != old_observation["digest"], (fresh["digest"], old_observation["digest"])
    check = observe.revalidate_observation(fresh, scene=scene)
    assert check["ok"] is True and check["current"] is True and check["stale"] is False, check
    return fresh


def decimate_bakes_new_revision_and_expires_evidence():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_ico("Dense", scene)
    assert triangles(mesh) == 320
    old_evidence = observe.observe(obj_ref, "evaluated", scene=scene)
    assert observe.revalidate_observation(old_evidence, scene=scene)["ok"] is True
    result = mesh_fix_kernel.handle_decimate(
        {"target": obj_ref, "ratio": 0.25, "persistence": "bake"}, context(), apply=apply_decimate, scene=scene
    )
    expect_success(result, mesh_fix_kernel.MESH_DECIMATE)
    new_mesh_ref = result["mesh"]["ref"]
    assert new_mesh_ref["id"] == mesh_ref["id"] and new_mesh_ref["revision"] == 2, new_mesh_ref
    assert result["mesh"]["revision"] == 2 and result["mesh"]["previous"] == mesh_ref
    assert new_mesh_ref in result["affected"] and obj_ref in result["affected"], result["affected"]
    assert ob.data is mesh and len(ob.modifiers) == 0, "decimate must bake and leave no live modifier"
    entry = result["result"]
    assert entry["ok"] is True and entry["mode"] == "COLLAPSE", entry
    assert entry["tris_before"] == 320 and entry["tris_after"] == triangles(mesh), entry
    assert 0 < triangles(mesh) <= 100, triangles(mesh)
    assert result["mesh"]["before"]["counts"]["triangles"] == 320
    assert result["mesh"]["after"]["counts"]["triangles"] == triangles(mesh)
    observation = result["observations"][0]
    assert observation["target"] == obj_ref and observation["view"] == "evaluated"
    assert observation["revisions"][new_mesh_ref["id"]] == 2
    assert observation["data"]["counts"]["triangles"] == triangles(mesh)
    assert resources.resolve(obj_ref, scene=scene, check_revision=True).ref == obj_ref
    assert_revision_conflict(mesh_ref, scene)
    assert_stale(old_evidence, scene)
    fresh1 = assert_fresh(obj_ref, old_evidence, scene)
    assert_clean(scene)

    tris_before = triangles(mesh)
    second = mesh_fix_kernel.handle_decimate(
        {"target": obj_ref, "target_tris": 40, "persistence": "bake"}, context(), apply=apply_decimate, scene=scene
    )
    expect_success(second, mesh_fix_kernel.MESH_DECIMATE)
    second_mesh_ref = second["mesh"]["ref"]
    assert second_mesh_ref["id"] == mesh_ref["id"] and second_mesh_ref["revision"] == 3, second_mesh_ref
    assert second["result"]["tris_before"] == tris_before
    assert second["result"]["tris_after"] == triangles(mesh) < tris_before
    assert second["result"]["ratio"] == round(40.0 / tris_before, 6), second["result"]
    assert_revision_conflict(new_mesh_ref, scene)
    assert_stale(fresh1, scene)
    assert_fresh(obj_ref, fresh1, scene)
    assert len(ob.modifiers) == 0
    assert_clean(scene)


def changed_decimation_requires_fewer_triangles(*, add_cube=False, lose_backup=False):
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_ico("Unreduced", scene)
    before = mesh_snapshot(mesh)
    before_digest = base_digest(mesh_ref, scene)
    evidence = observe.observe(obj_ref, "evaluated", scene=scene)
    attempted = []

    def misleading_decimate(target, params):
        if add_cube:
            bm = bmesh.new()
            try:
                bm.from_mesh(target.data)
                bmesh.ops.create_cube(bm, size=1.0)
                bm.to_mesh(target.data)
            finally:
                bm.free()
        else:
            target.data.vertices[0].co.x += 0.5
        target.data.update()
        attempted.append((triangles(target.data), base_digest(mesh_ref, scene), mesh_snapshot(target.data)))
        if lose_backup:
            backup, = backup_blocks()
            bpy.data.meshes.remove(backup)
        return {"ok": True, "objects": [{"name": target.name, "ok": True, "tris_before": 999, "tris_after": 1}]}

    result = mesh_fix_kernel.handle_decimate(
        {"target": obj_ref, "ratio": 0.25, "persistence": "bake"}, context(), apply=misleading_decimate, scene=scene
    )
    expected = 332 if add_cube else 320
    assert len(attempted) == 1 and attempted[0][0] == expected and attempted[0][1] != before_digest, attempted
    code, state = ("modeling_recovery_required", "needs_recovery") if lose_backup else ("unsupported", "compensated")
    expect_failure(result, mesh_fix_kernel.MESH_DECIMATE, code, state)
    assert result["targets"] == [obj_ref] and result["affected"] == []
    assert result["observations"] == [] and result["artifacts"] == []
    assert result["decimation"] == {"status": "not_reduced", "before_triangles": 320, "after_triangles": expected}
    assert result["failure"]["scene_changed"] is lose_backup
    assert ob.data is mesh and len(ob.modifiers) == 0
    if lose_backup:
        assert mesh_snapshot(mesh) == attempted[0][2] != before
        try:
            base_digest(mesh_ref, scene)
        except resources.ModelingError as error:
            assert error.code == "modeling_recovery_required"
        else:
            raise AssertionError("a tainted mesh must block observations until recovery")
        assert recovery.is_resource_tainted(mesh_ref["id"], scene=scene) is True
        assert recovery.list_recovery_states(scene=scene)["status"] == "needs_recovery"
        return
    assert mesh_snapshot(mesh) == before and base_digest(mesh_ref, scene) == before_digest
    assert resources.resolve(mesh_ref, scene=scene, check_revision=True).ref == mesh_ref
    assert observe.revalidate_observation(evidence, scene=scene)["current"] is True
    assert_clean(scene)


def noop_decimate_is_rejected_without_advancing_revision():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_ico("NoopDense", scene)
    before = mesh_snapshot(mesh)
    before_digest = base_digest(mesh_ref, scene)
    old_evidence = observe.observe(obj_ref, "evaluated", scene=scene)
    assert triangles(mesh) == 320
    for args in ({"ratio": 1.0}, {"target_tris": 320}, {"target_tris": 10000}):
        result = mesh_fix_kernel.handle_decimate(
            {"target": obj_ref, "persistence": "bake", **args}, context(), apply=apply_decimate, scene=scene
        )
        expect_failure(result, mesh_fix_kernel.MESH_DECIMATE, "unsupported", "compensated")
        assert result["decimation"] == {"status": "not_reduced", "before_triangles": 320, "after_triangles": 320}
        assert result["failure"]["scene_changed"] is False, result["failure"]
        assert mesh_snapshot(mesh) == before
        assert base_digest(mesh_ref, scene) == before_digest
        assert resources.resolve(mesh_ref, scene=scene, check_revision=True).ref == mesh_ref
        check = observe.revalidate_observation(old_evidence, scene=scene)
        assert check["ok"] is True and check["current"] is True and check["stale"] is False, check
        assert len(ob.modifiers) == 0
        assert_clean(scene)


def repair_actions_commit_and_noop_compensates():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_broken("Broken", scene)
    assert triangles(mesh) == 11
    old_evidence = observe.observe(obj_ref, "evaluated", scene=scene)
    result = mesh_fix_kernel.handle_repair(
        {"target": obj_ref, "actions": list(REPAIR_TRACE), "persistence": "bake"},
        context(),
        apply=apply_repair,
        scene=scene,
    )
    expect_success(result, mesh_fix_kernel.MESH_REPAIR)
    new_mesh_ref = result["mesh"]["ref"]
    assert new_mesh_ref["id"] == mesh_ref["id"] and new_mesh_ref["revision"] == 2, new_mesh_ref
    entry = result["result"]
    assert entry["ok"] is True and entry["improved"] is True and entry["residual"] is False, entry
    assert entry["before"]["degenerate_faces"] == 1 and entry["before"]["loose_verts"] == 2, entry["before"]
    assert entry["after"]["degenerate_faces"] == 0 and entry["after"]["loose_verts"] == 0, entry["after"]
    assert entry["real_nonmanifold"] == 0, entry
    assert [step["action"] for step in entry["steps"]] == REPAIR_TRACE, entry["steps"]
    assert triangles(mesh) == 10 and entry["tris_after"] == 10
    assert result["mesh"]["after"]["counts"] == {
        "vertices": 8,
        "edges": 12,
        "faces": 5,
        "triangles": 10,
        "boundary_edges": 4,
        "loose_edges": 0,
        "objects": 1,
        "instances": 0,
    }, result["mesh"]["after"]["counts"]
    assert len(ob.modifiers) == 0
    assert_stale(old_evidence, scene)
    fresh1 = assert_fresh(obj_ref, old_evidence, scene)
    assert_clean(scene)

    filled = mesh_fix_kernel.handle_repair(
        {"target": obj_ref, "actions": ["fill_holes"], "persistence": "bake"},
        context(),
        apply=apply_repair,
        scene=scene,
    )
    expect_success(filled, mesh_fix_kernel.MESH_REPAIR)
    filled_mesh_ref = filled["mesh"]["ref"]
    assert filled_mesh_ref["revision"] == 3
    fill_entry = filled["result"]
    assert fill_entry["before"]["boundary_edges"] == 4 and fill_entry["after"]["boundary_edges"] == 0
    assert fill_entry["after"]["nonmanifold_edges"] == 0 and fill_entry["open_shell"] is False
    assert fill_entry["real_nonmanifold"] == 0 and triangles(mesh) == 12
    assert_stale(fresh1, scene)
    fresh2 = assert_fresh(obj_ref, fresh1, scene)
    assert_clean(scene)

    before_noop = mesh_snapshot(mesh)
    before_digest = base_digest(filled_mesh_ref, scene)
    noop = mesh_fix_kernel.handle_repair(
        {"target": obj_ref, "persistence": "bake"}, context(), apply=apply_repair, scene=scene
    )
    expect_failure(noop, mesh_fix_kernel.MESH_REPAIR, "unsupported", "compensated")
    assert noop["failure"]["scene_changed"] is False, noop["failure"]
    assert mesh_snapshot(mesh) == before_noop
    assert base_digest(filled_mesh_ref, scene) == before_digest
    assert resources.resolve(filled_mesh_ref, scene=scene, check_revision=True).ref == filled_mesh_ref
    check = observe.revalidate_observation(fresh2, scene=scene)
    assert check["ok"] is True and check["current"] is True, check
    assert len(ob.modifiers) == 0
    assert_clean(scene)


def later_noop_repair_preserves_earlier_commit():
    reset()
    scene = bpy.context.scene
    a, a_mesh, a_ref, a_before = make_broken("RepairA", scene)
    b, b_mesh, b_ref, b_before = make_ico("RepairB", scene)
    b_snapshot = mesh_snapshot(b_mesh)
    b_evidence = observe.observe(b_ref, "evaluated", scene=scene)
    assert triangles(a_mesh) == 11
    first = mesh_fix_kernel.handle_repair(
        {"target": a_ref, "persistence": "bake"}, context(), apply=apply_repair, scene=scene
    )
    expect_success(first, mesh_fix_kernel.MESH_REPAIR)
    assert first["targets"] == [a_ref] and first["result"]["improved"] is True
    a_after = first["mesh"]["ref"]
    assert a_after == dict(a_before, revision=a_before["revision"] + 1)
    assert first["affected"] == [a_after, a_ref] and triangles(a_mesh) == 10
    a_snapshot = mesh_snapshot(a_mesh)
    a_evidence = observe.observe(a_ref, "evaluated", scene=scene)

    second = mesh_fix_kernel.handle_repair(
        {"target": b_ref, "persistence": "bake"}, context(), apply=apply_repair, scene=scene
    )
    expect_failure(second, mesh_fix_kernel.MESH_REPAIR, "unsupported", "compensated")
    assert second["targets"] == [b_ref] and second["affected"] == []
    assert second["failure"]["scene_changed"] is False and "decimation" not in second
    assert a.data is a_mesh and mesh_snapshot(a_mesh) == a_snapshot
    assert b.data is b_mesh and mesh_snapshot(b_mesh) == b_snapshot
    assert_revision_conflict(a_before, scene)
    for ref in (a_ref, a_after, b_ref, b_before):
        assert resources.resolve(ref, scene=scene, check_revision=True).ref == ref
    for evidence in (a_evidence, b_evidence):
        assert observe.revalidate_observation(evidence, scene=scene)["current"] is True
    assert_clean(scene)


def protected_repair_checkpoint_requires_fresh_readback():
    from unittest.mock import patch

    reset()
    scene = bpy.context.scene
    _, mesh, target, mesh_ref = make_ico("Readback", scene)
    original = mesh_snapshot(mesh)
    ids = []
    begin = recovery.begin_scoped_transaction

    def capture(*args, **kwargs):
        tx = begin(*args, **kwargs)
        ids.append(tx.checkpoint_id)
        return tx

    def read(**overrides):
        trusted = dict(context(), **overrides)
        del trusted["scope"]
        with dispatch.bound_call(trusted):
            result = dispatch.execute("modeling_observe", {"targets": [target], "view": "base"})
        assert result["ok"] is True and result["committed"] is False, result
        return result

    def repair():
        with patch.object(recovery, "begin_scoped_transaction", capture), dispatch.bound_call(context()):
            result = dispatch.execute(mesh_fix_kernel.MESH_REPAIR, {"target": target, "persistence": "bake"})
        expect_failure(result, mesh_fix_kernel.MESH_REPAIR, "unsupported", "compensated")
        assert result["compensation"] == {
            "checkpoint_id": ids[-1], "identity": target["id"], "digest": before["digest"],
        }
        assert "repair_checkpoint" not in result
        assert mesh_snapshot(mesh) == original
        assert_clean(scene)

    before = read()["observations"][0]
    repair()
    restored = read()
    assert restored["repair_checkpoint"] == {"id": ids[-1], "mesh": mesh_ref, "before": before}
    assert restored["observations"] == [before]
    assert "repair_checkpoint" not in read(), "native evidence must not be reusable"
    for different in (
        {"caller": {"id": "other", "role": "main"}},
        {"caller": {"id": AGENT, "role": "sub"}},
        {"session": dict(context()["session"], id="other")},
    ):
        repair()
        assert "repair_checkpoint" not in read(**different)
        assert "repair_checkpoint" not in read()
    repair()
    mesh.vertices[0].co.x += 0.25
    mesh.update()
    altered = read()
    assert altered["observations"][0]["digest"] != before["digest"]
    assert "repair_checkpoint" not in altered
    assert len(set(ids)) == len(ids) == 5
    assert_clean(scene)


def exception_compensation_restores_mesh_and_modifiers():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_ico("FailDense", scene)
    before = mesh_snapshot(mesh)
    before_digest = base_digest(mesh_ref, scene)
    old_evidence = observe.observe(obj_ref, "evaluated", scene=scene)
    assert observe.revalidate_observation(old_evidence, scene=scene)["ok"] is True

    def failing_decimate(target_ob, params):
        apply_decimate(target_ob, params)
        assert triangles(target_ob.data) < 320, "real legacy decimate must have mutated the mesh"
        leftover = target_ob.modifiers.new("Decimate", "DECIMATE")
        leftover.ratio = 0.5
        raise RuntimeError("injected post-write failure")

    result = mesh_fix_kernel.handle_decimate(
        {"target": obj_ref, "ratio": 0.25, "persistence": "bake"}, context(), apply=failing_decimate, scene=scene
    )
    expect_failure(result, mesh_fix_kernel.MESH_DECIMATE, "modeling_recovery_required", "compensated")
    assert result["failure"]["scene_changed"] is False, result["failure"]
    assert "injected post-write failure" in result.get("detail", ""), result.get("detail")
    assert len(ob.modifiers) == 0, [modifier.name for modifier in ob.modifiers]
    assert triangles(mesh) == 320 and mesh_snapshot(mesh) == before
    assert base_digest(mesh_ref, scene) == before_digest
    assert resources.resolve(mesh_ref, scene=scene, check_revision=True).ref == mesh_ref
    assert resources.resolve(obj_ref, scene=scene, check_revision=True).ref == obj_ref
    check = observe.revalidate_observation(old_evidence, scene=scene)
    assert check["ok"] is True and check["current"] is True, check
    assert observe.observe(obj_ref, "evaluated", scene=scene)["digest"] == old_evidence["digest"]
    assert_clean(scene)

    reset()
    scene = bpy.context.scene
    broken_ob, broken_mesh, broken_obj_ref, broken_mesh_ref = make_broken("FailBroken", scene)
    broken_before = mesh_snapshot(broken_mesh)
    broken_digest = base_digest(broken_mesh_ref, scene)
    broken_evidence = observe.observe(broken_obj_ref, "evaluated", scene=scene)

    def failing_repair(target_ob, params):
        apply_repair(target_ob, params)
        assert triangles(target_ob.data) == 10, "real legacy repair must have mutated the mesh"
        raise RuntimeError("injected post-repair failure")

    repair_result = mesh_fix_kernel.handle_repair(
        {"target": broken_obj_ref, "persistence": "bake"}, context(), apply=failing_repair, scene=scene
    )
    expect_failure(repair_result, mesh_fix_kernel.MESH_REPAIR, "modeling_recovery_required", "compensated")
    assert repair_result["failure"]["scene_changed"] is False
    assert mesh_snapshot(broken_mesh) == broken_before
    assert base_digest(broken_mesh_ref, scene) == broken_digest
    assert resources.resolve(broken_mesh_ref, scene=scene, check_revision=True).ref == broken_mesh_ref
    check = observe.revalidate_observation(broken_evidence, scene=scene)
    assert check["ok"] is True and check["current"] is True, check
    assert broken_ob.data is broken_mesh and len(broken_ob.modifiers) == 0
    assert_clean(scene)


def write_plan_shape_and_shared_mesh_rejection():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_ico("Planned", scene)
    plan = mesh_fix_kernel.build_write_plan(
        mesh_fix_kernel.MESH_DECIMATE,
        {"target": obj_ref, "ratio": 0.25, "persistence": "bake"},
        context(),
        scene=scene,
    )
    assert plan["validated"] is True and plan["verb"] == mesh_fix_kernel.MESH_DECIMATE
    assert plan["writes"] == [mesh_ref["id"]] and plan["consumes"] == [] and plan["deletes"] == []
    assert set(plan["affected"]) == {obj_ref["id"], mesh_ref["id"]}, plan["affected"]
    assert plan["scope"] == {"kind": "exclusive"} and plan["exclusive_scope"] is True
    assert plan["global_writes"] == ["scene.active_object"], plan["global_writes"]
    assert plan["global_reads"] == ["scene.active_object", "scene.selection"], plan["global_reads"]
    assert plan["unbounded"] is False and plan["reasons"]
    assert plan["intent"]["verb"] == mesh_fix_kernel.MESH_DECIMATE
    assert plan["intent"]["persistence"] == "bake"
    assert plan["intent"]["targets"] == [obj_ref]
    assert plan["intent"]["parameters"] == {"mode": "COLLAPSE", "ratio": 0.25}
    assert obj_ref["id"] in plan["dependencies"] and mesh_ref["id"] in plan["dependencies"]
    assert {obj_ref["id"], mesh_ref["id"]} <= set(plan["reads"])
    repair_plan = mesh_fix_kernel.build_write_plan(
        mesh_fix_kernel.MESH_REPAIR,
        {"target": obj_ref, "actions": ["recalc_normals"], "persistence": "bake"},
        context(),
        scene=scene,
    )
    assert repair_plan["writes"] == [mesh_ref["id"]] and repair_plan["global_writes"] == []
    assert repair_plan["global_reads"] == [] and repair_plan["exclusive_scope"] is True
    assert repair_plan["intent"]["persistence"] == "bake" and repair_plan["intent"]["verb"] == mesh_fix_kernel.MESH_REPAIR
    assert_clean(scene)

    reset()
    scene = bpy.context.scene
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1.0)
    shared_mesh = bpy.data.meshes.new("SharedMesh")
    bm.to_mesh(shared_mesh)
    bm.free()
    shared_mesh.update()
    ob_a = link_object("SharedA", shared_mesh)
    ob_b = link_object("SharedB", shared_mesh)
    mesh_ref = resources.adopt(shared_mesh, "mesh", scene=scene)
    a_ref = resources.adopt(ob_a, "object", scene=scene)
    b_ref = resources.adopt(ob_b, "object", scene=scene)
    assert shared_mesh.users == 2
    before = mesh_snapshot(shared_mesh)
    before_digest = base_digest(mesh_ref, scene)
    calls = []
    for op, args in (
        (mesh_fix_kernel.MESH_DECIMATE, {"target": a_ref, "ratio": 0.25, "persistence": "bake"}),
        (mesh_fix_kernel.MESH_REPAIR, {"target": a_ref, "actions": ["delete_loose"], "persistence": "bake"}),
    ):
        if op == mesh_fix_kernel.MESH_DECIMATE:
            rejected = mesh_fix_kernel.handle_decimate(args, context(), apply=spy_callback(calls), scene=scene)
        else:
            rejected = mesh_fix_kernel.handle_repair(args, context(), apply=spy_callback(calls), scene=scene)
        expect_failure(rejected, op, "scope_conflict")
        assert rejected["targets"] == [a_ref]
        if op == mesh_fix_kernel.MESH_REPAIR:
            assert rejected["mesh_conflict"] == {
                "reason": "shared_mesh", "target": a_ref, "mesh": mesh_ref, "users": 2,
            }
            assert "compensation" not in rejected
    assert calls == []
    assert shared_mesh.users == 2 and mesh_snapshot(shared_mesh) == before
    assert base_digest(mesh_ref, scene) == before_digest
    assert resources.resolve(a_ref, scene=scene, check_revision=True).ref == a_ref
    assert resources.resolve(b_ref, scene=scene, check_revision=True).ref == b_ref
    assert resources.resolve(mesh_ref, scene=scene, check_revision=True).ref == mesh_ref
    assert_clean(scene)


def unauthorized_and_inapplicable_rejections_keep_scene_intact():
    reset()
    scene = bpy.context.scene
    ob, mesh, obj_ref, mesh_ref = make_ico("Guarded", scene)
    empty_ob, empty_mesh, empty_ref, empty_mesh_ref = make_empty_mesh("EmptyData", scene)
    wrong = bpy.data.objects.new("EmptyObject", None)
    scene.collection.objects.link(wrong)
    wrong_ref = resources.adopt(wrong, "object", scene=scene)
    mod_ob, mod_mesh, mod_ref, mod_mesh_ref = make_modifier_object("Modified", scene)
    before = mesh_snapshot(mesh)
    before_digest = base_digest(mesh_ref, scene)
    empty_before = mesh_snapshot(empty_mesh)
    mod_before = mesh_snapshot(mod_mesh)
    active_before = bpy.context.view_layer.objects.active
    calls = []
    spy = spy_callback(calls)
    ratio_args = {"target": obj_ref, "ratio": 0.25, "persistence": "bake"}

    contexts = [
        (None, "caller_identity_required"),
        (context(role="guest"), "caller_identity_required"),
        ({"caller": {"id": AGENT, "role": "main"}, "scope": {"id": SESSION, "kind": "exclusive"}}, "session_required"),
        (context(active=False), "session_not_ready"),
        (context(authorized=False), "scope_forbidden"),
        (context(scope={"id": SESSION, "kind": "resources", "resources": [obj_ref["id"]]}), "scope_forbidden"),
        (context(scope={"id": "other-session", "kind": "exclusive"}), "scope_forbidden"),
        ({**context(), "authorized": True}, "scope_forbidden"),
    ]
    for bad_context, code in contexts:
        rejected = mesh_fix_kernel.handle_decimate(ratio_args, bad_context, apply=spy, scene=scene)
        expect_failure(rejected, mesh_fix_kernel.MESH_DECIMATE, code)
        assert rejected["targets"] == [obj_ref]

    cases = [
        (mesh_fix_kernel.MESH_DECIMATE, {**ratio_args, "authorized": True}, "invalid_params", "apply_decimate"),
        (mesh_fix_kernel.MESH_DECIMATE, {**ratio_args, "scope": {"kind": "exclusive"}}, "invalid_params", "apply_decimate"),
        (mesh_fix_kernel.MESH_DECIMATE, {"target": wrong_ref, "ratio": 0.25, "persistence": "bake"}, "unsupported", "apply_decimate"),
        (mesh_fix_kernel.MESH_REPAIR, {"target": wrong_ref, "persistence": "bake"}, "unsupported", "apply_repair"),
        (mesh_fix_kernel.MESH_DECIMATE, {"target": empty_ref, "ratio": 0.25, "persistence": "bake"}, "unsupported", "apply_decimate"),
        (mesh_fix_kernel.MESH_REPAIR, {"target": empty_ref, "persistence": "bake"}, "unsupported", "apply_repair"),
        (mesh_fix_kernel.MESH_REPAIR, {"target": mod_ref, "actions": ["delete_loose"], "persistence": "bake"},
         "unsupported", "apply_repair"),
        (mesh_fix_kernel.MESH_REPAIR, {"target": obj_ref, "actions": ["bogus"], "persistence": "bake"},
         "invalid_params", "apply_repair"),
        (mesh_fix_kernel.MESH_DECIMATE, {"target": obj_ref, "ratio": 2.0, "persistence": "bake"},
         "invalid_params", "apply_decimate"),
        (mesh_fix_kernel.MESH_DECIMATE,
         {"target": obj_ref, "ratio": 0.5, "target_tris": 10, "persistence": "bake"},
         "invalid_params", "apply_decimate"),
        (mesh_fix_kernel.MESH_DECIMATE, {"target": obj_ref, "ratio": 0.5, "mode": "BAD", "persistence": "bake"},
         "invalid_params", "apply_decimate"),
        (mesh_fix_kernel.MESH_DECIMATE, {**ratio_args, "target": dict(obj_ref, revision=99)},
         "modeling_revision_conflict", "apply_decimate"),
        (mesh_fix_kernel.MESH_DECIMATE, {**ratio_args, "target": resources.make_ref(resources.new_resource_id(),
         "object", 1, 0)}, "modeling_resource_missing", "apply_decimate"),
    ]
    for op, args, code, key in cases:
        callback = spy if key == "apply_decimate" else spy
        if op == mesh_fix_kernel.MESH_DECIMATE:
            rejected = mesh_fix_kernel.handle_decimate(args, context(), apply=callback, scene=scene)
        else:
            rejected = mesh_fix_kernel.handle_repair(args, context(), apply=callback, scene=scene)
        expect_failure(rejected, op, code)
    missing_callback = mesh_fix_kernel.handle_decimate(ratio_args, context(), apply=None, scene=scene)
    expect_failure(missing_callback, mesh_fix_kernel.MESH_DECIMATE, "unsupported")
    unknown = mesh_fix_kernel.dispatch(
        "modeling_mesh_unknown", ratio_args, context(), apply_repair=spy, apply_decimate=spy, scene=scene
    )
    expect_failure(unknown, "modeling_mesh_unknown", "unsupported")
    assert calls == []
    assert mesh_snapshot(mesh) == before and base_digest(mesh_ref, scene) == before_digest
    assert mesh_snapshot(empty_mesh) == empty_before and mesh_snapshot(mod_mesh) == mod_before
    assert bpy.context.view_layer.objects.active == active_before
    for ref in (obj_ref, mesh_ref, empty_ref, empty_mesh_ref, wrong_ref, mod_ref, mod_mesh_ref):
        assert resources.resolve(ref, scene=scene, check_revision=True).ref == ref
    assert len(ob.modifiers) == 0 and len(mod_ob.modifiers) == 1
    assert_clean(scene)

    check_stale_decimation_after_commit(ob, mesh, obj_ref, ratio_args, scene)


def check_stale_decimation_after_commit(ob, mesh, obj_ref, ratio_args, scene):
    positive = mesh_fix_kernel.handle_decimate(ratio_args, context(), apply=apply_decimate, scene=scene)
    expect_success(positive, mesh_fix_kernel.MESH_DECIMATE)
    assert positive["mesh"]["ref"]["revision"] == 2 and triangles(mesh) < 320
    assert len(ob.modifiers) == 0
    assert_clean(scene)
    after = mesh_snapshot(mesh)
    late_calls = []
    stale = mesh_fix_kernel.handle_decimate(
        {"target": dict(obj_ref, revision=99), "ratio": 0.5, "persistence": "bake"},
        context(),
        apply=spy_callback(late_calls),
        scene=scene,
    )
    expect_failure(stale, mesh_fix_kernel.MESH_DECIMATE, "modeling_revision_conflict")
    assert late_calls == [] and mesh_snapshot(mesh) == after
    assert_clean(scene)


def verify_source_contracts():
    import ast

    mesh_fix = mesh_fix_kernel
    assert legacy_mesh_fix.ACTIONS == mesh_fix.REPAIR_ACTIONS
    source = Path(legacy_mesh_fix.__file__).read_text(encoding="utf-8")
    tree = ast.parse(source)
    legacy_actions = None
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == "ACTIONS" for target in node.targets
        ):
            legacy_actions = ast.literal_eval(node.value)
    assert legacy_actions == mesh_fix.REPAIR_ACTIONS
    for mode in mesh_fix.DECIMATE_MODES:
        assert mode in source
    source_path = Path(mesh_fix.__file__)
    source = source_path.read_text(encoding="utf-8")
    assert len(source.splitlines()) < 1000
    tree = ast.parse(source)
    for node in tree.body:
        if isinstance(node, ast.Import):
            for alias in node.names:
                assert alias.name.split(".")[0] not in {"bpy", "bmesh", "numpy"}
        if isinstance(node, ast.ImportFrom):
            assert (node.module or "").split(".")[0] not in {"bpy", "bmesh", "numpy"}
    for node in ast.walk(tree):
        if not isinstance(node, ast.ImportFrom) or node.level != 0 or not node.module:
            continue
        parts = node.module.split(".")
        if len(parts) > 1 and parts[0] == "dsh_blender_runtime":
            assert parts[1] not in {"geometry", "assembly", "render", "export", "animation"}, node.module


def main():
    verify_source_contracts()
    decimate_bakes_new_revision_and_expires_evidence()
    print("PASS decimate_bakes_new_revision_and_expires_evidence")
    later_noop_repair_preserves_earlier_commit()
    print("PASS later_noop_repair_preserves_earlier_commit")
    protected_repair_checkpoint_requires_fresh_readback()
    print("PASS protected_repair_checkpoint_requires_fresh_readback")
    changed_decimation_requires_fewer_triangles()
    changed_decimation_requires_fewer_triangles(add_cube=True)
    changed_decimation_requires_fewer_triangles(lose_backup=True)
    print("PASS changed_decimation_requires_fewer_triangles")
    noop_decimate_is_rejected_without_advancing_revision()
    print("PASS noop_decimate_is_rejected_without_advancing_revision")
    repair_actions_commit_and_noop_compensates()
    print("PASS repair_actions_commit_and_noop_compensates")
    exception_compensation_restores_mesh_and_modifiers()
    print("PASS exception_compensation_restores_mesh_and_modifiers")
    write_plan_shape_and_shared_mesh_rejection()
    print("PASS write_plan_shape_and_shared_mesh_rejection")
    unauthorized_and_inapplicable_rejections_keep_scene_intact()
    print("PASS unauthorized_and_inapplicable_rejections_keep_scene_intact")


if __name__ == "__main__":
    main()
