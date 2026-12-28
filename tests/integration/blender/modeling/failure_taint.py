# -*- coding: utf-8 -*-
"""Real Blender 4.2 persistent failure taint, no failed revision, reopen and explicit recovery."""

import json
import os
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import (  # noqa: E402
    checkpoint,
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


def scope_for(actor, task, refs):
    return {"actor_id": actor, "task_id": task, "resources": [ref["id"] for ref in refs]}


def apply_all_modifiers(ob):
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    with bpy.context.temp_override(object=ob, active_object=ob, selected_objects=[ob]):
        while ob.modifiers:
            bpy.ops.object.modifier_apply(modifier=ob.modifiers[0].name)


def forced_compensation_failure_persists_across_reopen():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("TaintMesh")
    ob = link_object("TaintObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    bevel = ob.modifiers.new("Bevel", "BEVEL")
    bevel.width = 0.05
    bevel.segments = 2
    bevel_ref = resources.adopt_modifier(ob, bevel, scene=scene)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"], scene=scene)["target"]
    refs = [obj_ref, mesh_ref, bevel_ref]
    scope = scope_for("actor-a", "task-a", refs)
    old_obs = observe.observe(obj_ref, "evaluated", scene=scene)
    old_revision = obj_ref["revision"]
    tx = recovery.ScopedTransaction.begin(scope, refs, scene=scene, transaction_id="tx-taint")

    apply_all_modifiers(ob)
    assert len(ob.modifiers) == 0 and len(mesh.vertices) > 8
    tx.record_post_write()
    backups = [block for block in bpy.data.meshes if block.get(resources.CHECKPOINT_NAMESPACE)]
    assert len(backups) == 1
    bpy.data.meshes.remove(backups[0])

    result = tx.compensate(failure_code="modeling_invalid_order")
    assert result["ok"] is False and result["recovery"] == "needs_recovery"
    assert result["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": True,
        "recovery": "needs_recovery",
    }
    for ref in refs:
        assert ref["id"] in result["resources"]
        assert ref["id"] in result["affected"]
    assert resources.resolve(mesh_ref, scene=scene, check_revision=True).ref == mesh_ref
    assert resources.resolve(obj_ref, scene=scene, check_revision=True).ref == obj_ref
    assert old_obs["revisions"][obj_ref["id"]]["revision"] == old_revision

    assert recovery.is_resource_tainted(mesh_ref["id"], scene=scene) is True
    assert recovery.is_resource_tainted(obj_ref["id"], scene=scene) is True
    state = recovery.resource_recovery_state(mesh_ref["id"], scene=scene)
    assert state is not None and state["status"] == "needs_recovery"
    assert obj_ref["id"] in state["affected"]
    listed = recovery.list_recovery_states(scene=scene)
    assert listed["status"] == "needs_recovery"
    assert mesh_ref["id"] in listed["tainted"]

    expect_error("modeling_recovery_required", lambda: observe.observe(obj_ref, "evaluated", scene=scene))
    expect_error("modeling_recovery_required", lambda: observe.observe(mesh_ref, "base", scene=scene))
    expect_error("modeling_recovery_required", lambda: revisions.commit_change(obj_ref, ["location"], scene=scene))
    assert resources.resolve(obj_ref, scene=scene, check_revision=True).ref == obj_ref

    other_scope = scope_for("actor-b", "task-b", refs)
    expect_error(
        "scope_forbidden",
        lambda: recovery.resolve_recovery(other_scope, refs, mode="rebound", scene=scene),
    )
    expect_error(
        "scope_forbidden",
        lambda: recovery.resolve_recovery(None, refs, mode="reevidenced", scene=scene),
    )
    assert recovery.is_resource_tainted(mesh_ref["id"], scene=scene) is True

    path = os.path.join(os.getcwd(), "failure_taint.blend")
    bpy.ops.wm.save_as_mainfile(filepath=path)
    bpy.ops.wm.open_mainfile(filepath=path)
    resources.reset_session_cache()
    scene = bpy.context.scene
    assert scene.get(recovery.RECOVERY_NAMESPACE) is not None
    reopened = recovery.list_recovery_states(scene=scene)
    assert reopened["status"] == "needs_recovery"
    assert mesh_ref["id"] in reopened["tainted"]
    assert recovery.is_resource_tainted(obj_ref["id"], scene=scene) is True
    expect_error("modeling_recovery_required", lambda: observe.observe(obj_ref, "evaluated", scene=scene))
    expect_error("modeling_recovery_required", lambda: revisions.commit_change(obj_ref, ["location"], scene=scene))
    assert resources.resolve(obj_ref, scene=scene, check_revision=True).ref == obj_ref
    assert resources.resolve(mesh_ref, scene=scene, check_revision=True).ref == mesh_ref
    assert len(resources.resolve(mesh_ref, scene=scene).block.vertices) > 8
    reopened_tx = recovery.ScopedTransaction.resume(tx.checkpoint_id, scope, scene=scene)
    assert reopened_tx.checkpoint_id == tx.checkpoint_id

    rebound_obj = checkpoint.rebind_identity(obj_ref, scene=scene)
    rebound_mesh = checkpoint.rebind_identity(mesh_ref, scene=scene)
    assert rebound_obj["ref"]["generation"] == obj_ref["generation"] + 1
    assert rebound_mesh["ref"]["generation"] == mesh_ref["generation"] + 1
    resolved = recovery.resolve_recovery(scope, refs, mode="rebound", reason="rebuilt identity", scene=scene)
    assert resolved["ok"] is True and resolved["remaining"] == []
    assert recovery.tainted_resources(scene=scene) == []
    history = recovery.list_recovery_states(scene=scene)["history"]
    assert any(entry.get("event") == "needs_recovery" for entry in history)
    assert any(entry.get("event") == "resolved" and entry.get("mode") == "rebound" for entry in history)
    assert resources.list_checkpoints(scene=scene) == []
    assert recovery.list_scoped_transactions(scope, scene=scene) == []

    new_obj_ref = rebound_obj["ref"]
    edited = revisions.commit_change(new_obj_ref, ["location"], scene=scene)["target"]
    assert edited["revision"] == new_obj_ref["revision"] + 1
    observed = observe.observe(edited, "evaluated", scene=scene)
    assert observed["coverage"]["complete"] is True
    return {
        "baked_vertices": len(resources.resolve(rebound_mesh["ref"], scene=scene).block.vertices),
        "tainted_after_reopen": reopened["status"],
        "history_entries": len(history),
        "resolved_mode": "rebound",
        "post_recovery_revision": edited["revision"],
        "backups_left": len([b for b in bpy.data.meshes if b.get(resources.CHECKPOINT_NAMESPACE)]),
    }


def post_commit_verification_taint_explicit_evidence_recovery():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("VerifyMesh")
    ob = link_object("VerifyObject", mesh)
    resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    scope = scope_for("actor-a", "task-a", [obj_ref])
    tx = recovery.ScopedTransaction.begin(scope, [obj_ref], scene=scene, transaction_id="tx-verify-taint")
    ob.location.x = 1.5
    committed = revisions.commit_change(obj_ref, ["location"], scene=scene)["target"]
    result = tx.verify_commit(
        {obj_ref["id"]: committed}, expected_digests={obj_ref["id"]: "0" * 64}
    )
    assert result["ok"] is False and result["recovery"] == "needs_recovery"
    assert result["failure"]["code"] == "modeling_recovery_required"
    assert obj_ref["id"] in result["resources"] and obj_ref["id"] in result["affected"]
    assert recovery.is_resource_tainted(obj_ref["id"], scene=scene) is True
    assert resources.resolve(committed, scene=scene, check_revision=True).ref == committed

    expect_error("modeling_recovery_required", lambda: observe.observe(committed, "evaluated", scene=scene))
    expect_error("modeling_recovery_required", lambda: revisions.commit_change(committed, ["location"], scene=scene))
    expect_error(
        "modeling_recovery_required",
        lambda: recovery.resolve_recovery(
            scope,
            [committed],
            mode="reevidenced",
            evidence_digests={obj_ref["id"]: "0" * 64},
            scene=scene,
        ),
    )
    assert recovery.is_resource_tainted(obj_ref["id"], scene=scene) is True

    digest = checkpoint.resource_digest(committed, scene=scene)
    resolved = recovery.resolve_recovery(
        scope,
        [committed],
        mode="reevidenced",
        evidence_digests={obj_ref["id"]: digest},
        reason="fresh observation",
        scene=scene,
    )
    assert resolved["ok"] is True and resolved["remaining"] == []
    assert recovery.is_resource_tainted(obj_ref["id"], scene=scene) is False
    assert recovery.list_scoped_transactions(scope, scene=scene) == []
    history = recovery.list_recovery_states(scene=scene)["history"]
    assert any(entry.get("event") == "needs_recovery" for entry in history)
    assert any(entry.get("event") == "resolved" and entry.get("mode") == "reevidenced" for entry in history)

    edited = revisions.commit_change(committed, ["location"], scene=scene)["target"]
    observed = observe.observe(edited, "evaluated", scene=scene)
    assert observed["coverage"]["complete"] is True
    assert edited["revision"] == committed["revision"] + 1
    return {
        "tainted_commit_revision": committed["revision"],
        "resolved_mode": "reevidenced",
        "post_recovery_revision": edited["revision"],
        "history_entries": len(history),
    }


def dependency_closure_taint_and_unauthorized_clear():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("SharedTaintMesh")
    ob1 = link_object("Dep1", mesh)
    ob2 = link_object("Dep2", mesh)
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    obj1_ref = resources.adopt(ob1, "object", scene=scene)
    obj2_ref = resources.adopt(ob2, "object", scene=scene)
    refs = [mesh_ref, obj1_ref, obj2_ref]
    scope = scope_for("actor-a", "task-a", refs)
    result = recovery.mark_resource_needs_recovery(
        scope,
        [mesh_ref],
        reason="forced failure",
        failure_code="modeling_recovery_required",
        scene=scene,
    )
    assert result["ok"] is False and result["recovery"] == "needs_recovery"
    assert result["resources"] == [mesh_ref["id"]]
    assert obj1_ref["id"] in result["affected"] and obj2_ref["id"] in result["affected"]
    assert recovery.tainted_resources(scene=scene) == sorted(
        [mesh_ref["id"], obj1_ref["id"], obj2_ref["id"]]
    )
    expect_error("modeling_recovery_required", lambda: observe.observe(obj1_ref, "base", scene=scene))
    expect_error("modeling_recovery_required", lambda: revisions.commit_change(obj2_ref, ["location"], scene=scene))
    assert resources.resolve(obj2_ref, scene=scene, check_revision=True).ref == obj2_ref

    digest = checkpoint.resource_digest(mesh_ref, scene=scene)
    expect_error(
        "scope_forbidden",
        lambda: recovery.resolve_recovery(
            None, [mesh_ref], mode="reevidenced", evidence_digests={mesh_ref["id"]: digest}, scene=scene
        ),
    )
    other = scope_for("actor-b", "task-b", refs)
    expect_error(
        "scope_forbidden",
        lambda: recovery.resolve_recovery(
            other, [mesh_ref], mode="reevidenced", evidence_digests={mesh_ref["id"]: digest}, scene=scene
        ),
    )
    assert recovery.is_resource_tainted(mesh_ref["id"], scene=scene) is True

    resolved = recovery.resolve_recovery(
        scope, [mesh_ref], mode="reevidenced", evidence_digests={mesh_ref["id"]: digest}, scene=scene
    )
    assert resolved["ok"] is True and resolved["remaining"] == []
    assert recovery.tainted_resources(scene=scene) == []
    observed = observe.observe(obj1_ref, "base", scene=scene)
    assert observed["coverage"]["complete"] is True
    edited = revisions.commit_change(obj2_ref, ["location"], scene=scene)["target"]
    assert edited["revision"] == obj2_ref["revision"] + 1
    return {
        "affected_dependents": 2,
        "resolved_mode": "reevidenced",
        "post_recovery_revision": edited["revision"],
    }


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "forced_compensation_failure_persists_across_reopen": forced_compensation_failure_persists_across_reopen,
        "post_commit_verification_taint_explicit_evidence_recovery": post_commit_verification_taint_explicit_evidence_recovery,
        "dependency_closure_taint_and_unauthorized_clear": dependency_closure_taint_and_unauthorized_clear,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("FAILURE_TAINT_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("FAILURE_TAINT " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
