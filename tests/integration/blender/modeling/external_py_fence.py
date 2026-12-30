# -*- coding: utf-8 -*-
"""Real Blender 4.2 external-change fence for direct script edits (4.9)."""

import json
import os
import runpy
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import (  # noqa: E402
    dependencies,
    observe,
    recovery,
    resources,
    revisions,
)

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


def cube_mesh(name):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(CUBE_VERTS, [], CUBE_FACES)
    mesh.update()
    return mesh


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def expect_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError %s" % code)


def current_ref(ref, scene):
    return resources.resolve(ref, scene=scene, check_revision=False).ref


def assert_stale(observation, ref, scene, expected_id=None):
    vector = dependencies.dependency_vector(current_ref(ref, scene), scene=scene)
    stale = dependencies.staleness(observation["revisions"], vector)
    assert stale["stale"] is True, stale
    if expected_id is not None:
        assert expected_id in stale["changed"], stale
    reval = observe.revalidate_observation(observation, scene=scene)
    assert reval["current"] is False and reval["stale"] is True, reval
    assert reval["observation"] is None and "dependency-stale" in reval["reasons"], reval
    return stale


def direct_managed_edit_invalidates_old_observation():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("FenceMesh")
    ob = link_object("FenceObject", mesh)
    other_mesh = cube_mesh("OtherMesh")
    other = link_object("OtherObject", other_mesh)
    resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    resources.adopt(other_mesh, "mesh", scene=scene)
    other_ref = resources.adopt(other, "object", scene=scene)
    old_obs = observe.observe(obj_ref, "evaluated", scene=scene)
    old_other = observe.observe(other_ref, "evaluated", scene=scene)
    assert old_obs["revisions"][obj_ref["id"]]["revision"] == 1

    ob.location.x = 2.0
    summary = revisions.publish_external_fence(scene=scene, source="blender_py")
    assert summary["ok"] is True and summary["external_change_detected"] is True
    assert summary["read_only"] is False and summary["source"] == "blender_py"
    assert obj_ref["id"] in summary["changed"] and obj_ref["id"] in summary["affected"]
    assert summary["checked"] >= 2
    new_ref = current_ref(obj_ref, scene)
    assert new_ref["revision"] == obj_ref["revision"] + 1
    assert new_ref["generation"] == obj_ref["generation"]
    assert current_ref(other_ref, scene)["revision"] == other_ref["revision"]

    assert_stale(old_obs, obj_ref, scene, obj_ref["id"])
    expect_error(
        "modeling_revision_conflict",
        lambda: observe.observe(obj_ref, "evaluated", scene=scene),
    )
    fresh = observe.observe(new_ref, "evaluated", scene=scene)
    assert fresh["digest"] != old_obs["digest"]
    assert fresh["revisions"][obj_ref["id"]]["revision"] == new_ref["revision"]
    assert fresh["coverage"]["complete"] is True
    reval_fresh = observe.revalidate_observation(fresh, scene=scene)
    assert reval_fresh["current"] is True and reval_fresh["stale"] is False, reval_fresh
    assert reval_fresh["observation"]["digest"] == fresh["digest"]
    reval_other = observe.revalidate_observation(old_other, scene=scene)
    assert reval_other["current"] is True and reval_other["stale"] is False, reval_other
    assert reval_other["observation"]["digest"] == old_other["digest"]

    state = revisions.external_fence_state(scene=scene)
    assert state["version"] == revisions.FENCE_VERSION
    assert any(
        entry.get("event") == "external_fence"
        and entry.get("source") == "blender_py"
        and entry.get("read_only") is False
        for entry in state["history"]
    ), state["history"]
    return {
        "changed": len(summary["changed"]),
        "revision": new_ref["revision"],
        "stale": True,
        "read_only_other": True,
    }


def shared_dependency_read_only_metadata_and_lazy_observe():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("SharedMesh")
    ob_a = link_object("SharedA", mesh)
    ob_b = link_object("SharedB", mesh)
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    a_ref = resources.adopt(ob_a, "object", scene=scene)
    b_ref = resources.adopt(ob_b, "object", scene=scene)
    old_a = observe.observe(a_ref, "evaluated", scene=scene)
    old_b = observe.observe(b_ref, "evaluated", scene=scene)

    read_only = revisions.publish_external_fence(scene=scene, source="blender_py")
    assert read_only["external_change_detected"] is False and read_only["read_only"] is True
    assert read_only["changed"] == [] and read_only["affected"] == []
    assert current_ref(mesh_ref, scene)["revision"] == mesh_ref["revision"]
    assert observe.revalidate_observation(old_a, scene=scene)["current"] is True

    ob_a.name = "SharedARenamed"
    mesh.name = "SharedMeshRenamed"
    meta = revisions.publish_external_fence(scene=scene, source="blender_py")
    assert meta["external_change_detected"] is False and meta["read_only"] is True
    assert current_ref(mesh_ref, scene)["revision"] == mesh_ref["revision"]
    assert observe.revalidate_observation(old_a, scene=scene)["current"] is True
    assert observe.revalidate_observation(old_b, scene=scene)["current"] is True

    mesh.vertices[0].co.x += 0.25
    mesh.update()
    fenced = revisions.publish_external_fence(scene=scene, source="blender_py")
    assert fenced["external_change_detected"] is True
    assert mesh_ref["id"] in fenced["changed"]
    assert a_ref["id"] in fenced["affected"] and b_ref["id"] in fenced["affected"]
    assert current_ref(mesh_ref, scene)["revision"] == mesh_ref["revision"] + 1
    assert current_ref(a_ref, scene)["revision"] == a_ref["revision"]
    assert current_ref(b_ref, scene)["revision"] == b_ref["revision"]
    assert_stale(old_a, a_ref, scene, mesh_ref["id"])
    assert_stale(old_b, b_ref, scene, mesh_ref["id"])
    fresh_a = observe.observe(a_ref, "evaluated", scene=scene)
    fresh_b = observe.observe(b_ref, "evaluated", scene=scene)
    assert fresh_a["digest"] != old_a["digest"] and fresh_b["digest"] != old_b["digest"]
    assert fresh_a["revisions"][mesh_ref["id"]]["revision"] == mesh_ref["revision"] + 1
    assert observe.revalidate_observation(fresh_a, scene=scene)["current"] is True
    assert observe.revalidate_observation(fresh_b, scene=scene)["current"] is True

    mesh.vertices[1].co.y += 0.25
    mesh.update()
    lazy = observe.observe(a_ref, "evaluated", scene=scene)
    assert lazy["digest"] != fresh_a["digest"]
    assert lazy["revisions"][mesh_ref["id"]]["revision"] == mesh_ref["revision"] + 1
    assert current_ref(mesh_ref, scene)["revision"] == mesh_ref["revision"] + 1
    lazy_stale = observe.revalidate_observation(fresh_a, scene=scene)
    assert lazy_stale["current"] is False and lazy_stale["stale"] is True
    assert "digest-mismatch" in lazy_stale["reasons"], lazy_stale
    fresh_b2 = observe.observe(b_ref, "evaluated", scene=scene)
    assert fresh_b2["digest"] != fresh_b["digest"]
    assert observe.revalidate_observation(fresh_b2, scene=scene)["current"] is True
    return {
        "read_only": read_only["read_only"],
        "metadata_stable": True,
        "mesh_revision": current_ref(mesh_ref, scene)["revision"],
        "dependents_stale": 2,
    }


def boolean_cutter_dependency_direct_edit():
    reset()
    scene = bpy.context.scene
    target_mesh = cube_mesh("TargetMesh")
    target = link_object("Target", target_mesh)
    cutter_mesh = cube_mesh("CutterMesh")
    cutter = link_object("Cutter", cutter_mesh)
    cutter.location = (0.5, 0.5, 0.5)
    resources.adopt(target_mesh, "mesh", scene=scene)
    target_ref = resources.adopt(target, "object", scene=scene)
    resources.adopt(cutter_mesh, "mesh", scene=scene)
    cutter_ref = resources.adopt(cutter, "object", scene=scene)
    modifier = target.modifiers.new("Boolean", "BOOLEAN")
    modifier.operation = "DIFFERENCE"
    modifier.solver = "EXACT"
    modifier.object = cutter
    resources.adopt_modifier(target, modifier, scene=scene)
    target_ref = revisions.commit_change(target_ref, ["modifiers"], scene=scene)["target"]
    old_obs = observe.observe(target_ref, "evaluated", scene=scene)
    assert cutter_ref["id"] in old_obs["revisions"]

    cutter.location.x += 1.5
    summary = revisions.publish_external_fence(scene=scene, source="blender_py")
    assert summary["external_change_detected"] is True
    assert cutter_ref["id"] in summary["changed"]
    assert target_ref["id"] in summary["affected"]
    assert current_ref(cutter_ref, scene)["revision"] == cutter_ref["revision"] + 1
    assert current_ref(target_ref, scene)["revision"] == target_ref["revision"]
    assert_stale(old_obs, target_ref, scene, cutter_ref["id"])
    fresh = observe.observe(target_ref, "evaluated", scene=scene)
    assert fresh["digest"] != old_obs["digest"]
    assert fresh["revisions"][cutter_ref["id"]]["revision"] == cutter_ref["revision"] + 1
    assert fresh["coverage"]["complete"] is True
    assert observe.revalidate_observation(fresh, scene=scene)["current"] is True
    return {
        "cutter_revision": fresh["revisions"][cutter_ref["id"]]["revision"],
        "target_revision": target_ref["revision"],
        "affected_target": True,
    }


def exception_partial_edit_file_script_and_no_compensation():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("PartialMesh")
    ob = link_object("PartialObject", mesh)
    resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    old_obs = observe.observe(obj_ref, "evaluated", scene=scene)

    script_path = os.path.join(os.getcwd(), "external_py_partial_script.py")
    with open(script_path, "w", encoding="utf-8") as handle:
        handle.write(
            "import bpy\n"
            "_ob = bpy.data.objects.get('PartialObject')\n"
            "_ob.location.x = 3.5\n"
            "raise RuntimeError('boom after partial edit')\n"
        )
    caught = None
    try:
        runpy.run_path(script_path)
    except RuntimeError as error:
        caught = str(error)
    assert caught == "boom after partial edit"
    assert abs(ob.location.x - 3.5) < 1e-9

    summary = revisions.publish_external_fence(scene=scene, source="blender_py")
    assert summary["external_change_detected"] is True and summary["read_only"] is False
    assert obj_ref["id"] in summary["changed"]
    assert abs(ob.location.x - 3.5) < 1e-9, "fence must not compensate partial edits"
    assert resources.list_checkpoints(scene=scene) == []
    assert [b for b in bpy.data.meshes if b.get(resources.CHECKPOINT_NAMESPACE)] == []
    assert recovery.list_recovery_states(scene=scene)["status"] == "clean"
    assert recovery.tainted_resources(scene=scene) == []
    assert_stale(old_obs, obj_ref, scene, obj_ref["id"])
    fresh = observe.observe(current_ref(obj_ref, scene), "evaluated", scene=scene)
    assert fresh["digest"] != old_obs["digest"]
    assert fresh["revisions"][obj_ref["id"]]["revision"] == obj_ref["revision"] + 1
    try:
        os.remove(script_path)
    except OSError:
        pass
    return {
        "exception": caught,
        "partial_edit_kept": True,
        "changed": summary["changed"],
        "checkpoints_left": 0,
    }


def no_baseline_resource_is_not_false_positive():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("NewMesh")
    ob = link_object("NewObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    ob.location.x = 1.0
    first = revisions.publish_external_fence(scene=scene, source="blender_py")
    assert first["external_change_detected"] is False and first["read_only"] is True
    assert current_ref(obj_ref, scene)["revision"] == obj_ref["revision"]
    observe.observe(obj_ref, "evaluated", scene=scene)
    ob.location.x = 2.0
    second = revisions.publish_external_fence(scene=scene, source="blender_py")
    assert second["external_change_detected"] is True
    assert obj_ref["id"] in second["changed"]
    assert current_ref(obj_ref, scene)["revision"] == obj_ref["revision"] + 1
    assert current_ref(mesh_ref, scene)["revision"] == mesh_ref["revision"]
    return {"first_read_only": first["read_only"], "second_changed": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "direct_managed_edit_invalidates_old_observation": direct_managed_edit_invalidates_old_observation,
        "shared_dependency_read_only_metadata_and_lazy_observe": shared_dependency_read_only_metadata_and_lazy_observe,
        "boolean_cutter_dependency_direct_edit": boolean_cutter_dependency_direct_edit,
        "exception_partial_edit_file_script_and_no_compensation": exception_partial_edit_file_script_and_no_compensation,
        "no_baseline_resource_is_not_false_positive": no_baseline_resource_is_not_false_positive,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("EXTERNAL_PY_FENCE_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("EXTERNAL_PY_FENCE " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
