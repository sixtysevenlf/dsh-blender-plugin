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


def save_reopen(name):
    path = os.path.join(os.getcwd(), name + ".blend")
    assert bpy.ops.wm.save_as_mainfile(filepath=path) == {"FINISHED"}
    assert bpy.ops.wm.open_mainfile(filepath=path) == {"FINISHED"}
    resources.reset_session_cache()
    return bpy.context.scene


def failed_mesh_verification():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("FailedMesh")
    ob = link_object("Dependent", mesh)
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    scope = scope_for("actor-a", "task-a", [mesh_ref, obj_ref])
    tx = recovery.ScopedTransaction.begin(scope, [mesh_ref], scene=scene)
    mesh.vertices[0].co.x = -1.0
    mesh.update()
    tx.record_post_write()
    result = tx.verify_commit([mesh_ref], expected_digests={mesh_ref["id"]: "0" * 64})
    assert not result["ok"] and result["recovery"] == "needs_recovery"
    return mesh_ref, obj_ref, scope, tx.checkpoint_id


def repeated_failure_survives_partial_resolution():
    mesh_ref, obj_ref, first, checkpoint_id = failed_mesh_verification()
    scene = bpy.context.scene
    second = scope_for("actor-a", "task-b", [mesh_ref])
    recovery.mark_resource_needs_recovery(second, [mesh_ref], reason="second failure", scene=scene)
    scene = save_reopen("both_pending")
    evidence = {mesh_ref["id"]: checkpoint.resource_digest(mesh_ref, scene=scene)}
    result = recovery.resolve_recovery(second, [mesh_ref], mode="reevidenced", evidence_digests=evidence, scene=scene)
    assert result["remaining"] == sorted([mesh_ref["id"], obj_ref["id"]]), result["remaining"]
    scene = save_reopen("first_pending")
    pending = recovery.resource_recovery_state(mesh_ref["id"], scene=scene)
    assert pending["checkpoint_id"] == checkpoint_id and pending["task_id"] == "task-a"
    expect_error("modeling_recovery_required", lambda: observe.observe(obj_ref, scene=scene))
    resolved = recovery.resolve_recovery(first, [mesh_ref], mode="reevidenced", evidence_digests=evidence, scene=scene)
    assert resolved["remaining"] == []
    scene = save_reopen("both_resolved")
    state = recovery.list_recovery_states(scene=scene)
    assert state["status"] == "clean" and state["checkpoints"] == [] and not resources.list_checkpoints(scene=scene)
    assert [(event["event"], event["task_id"]) for event in state["history"]] == [
        ("needs_recovery", "task-a"), ("needs_recovery", "task-b"), ("resolved", "task-b"), ("resolved", "task-a")
    ]
    assert observe.observe(obj_ref, scene=scene)["revisions"][mesh_ref["id"]]["revision"] == mesh_ref["revision"]
    return {"history_entries": len(state["history"]), "after_reopen": state["status"]}


def failed_release_preserves_recovery():
    mesh_ref, obj_ref, full, checkpoint_id = failed_mesh_verification()
    scene = bpy.context.scene
    narrow = scope_for("actor-a", "task-a", [mesh_ref])
    evidence = {mesh_ref["id"]: checkpoint.resource_digest(mesh_ref, scene=scene)}
    before = recovery.list_recovery_states(scene=scene)
    expect_error(
        "scope_forbidden",
        lambda: recovery.resolve_recovery(narrow, [mesh_ref], mode="reevidenced", evidence_digests=evidence, scene=scene),
    )
    scene = save_reopen("denied_release")
    state = recovery.list_recovery_states(scene=scene)
    assert state == before, (state["status"], state["checkpoints"])
    assert state["checkpoints"][0]["checkpoint_id"] == checkpoint_id and len(resources.list_checkpoints(scene=scene)) == 1
    expect_error("modeling_recovery_required", lambda: observe.observe(obj_ref, scene=scene))
    resolved = recovery.resolve_recovery(full, [mesh_ref], mode="reevidenced", evidence_digests=evidence, scene=scene)
    assert resolved["remaining"] == [] and not resources.list_checkpoints(scene=scene)
    return {"after_denial": state["status"], "history_entries": len(resolved["history"])}


def unverified_compensation_stays_pending():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("UnverifiedMesh")
    link_object("Unverified", mesh)
    ref = resources.adopt(mesh, "mesh", scene=scene)
    scope = scope_for("actor-a", "task-a", [ref])
    mesh.vertices[0].co.z = 2.0
    mesh.update()
    recovery.mark_resource_needs_recovery(scope, [ref], reason="failed restoration", scene=scene)
    expect_error(
        "modeling_recovery_required",
        lambda: recovery.resolve_recovery(scope, [ref], mode="compensated", scene=scene),
    )
    assert recovery.is_resource_tainted(ref["id"], scene=scene)
    return {"pending": True}


def revalidation_does_not_publish_failed_changes():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("PendingMesh")
    ob = link_object("Dependent", mesh)
    other = link_object("Independent", cube_mesh("IndependentMesh"))
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    other_ref = resources.adopt(other, "object", scene=scene)
    old = observe.observe(obj_ref, scene=scene)
    observe.observe(other_ref, scene=scene)
    mesh.vertices[0].co.x = -2.0
    mesh.update()
    other.location.y = 3.0
    scope = scope_for("actor-a", "task-a", [mesh_ref])
    recovery.mark_resource_needs_recovery(scope, [mesh_ref], reason="failed mesh write", scene=scene)
    checked = observe.revalidate_observation(old, scene=scene)
    assert checked["stale"] and not checked["current"] and not checked["ok"]
    assert checked["fence"]["changed"] == [other_ref["id"]], checked["fence"]
    assert checked["code"] == "modeling_recovery_required"
    assert resources.resolve(mesh_ref, scene=scene, check_revision=True).ref == mesh_ref
    assert resources.resolve(other_ref, scene=scene, check_revision=False).ref["revision"] == other_ref["revision"] + 1
    return {"stale": checked["stale"], "unrelated_changes": len(checked["fence"]["changed"])}


def stale_proof_cannot_resolve_a_new_failure():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("RebuiltMesh")
    link_object("Rebuilt", mesh)
    old = resources.adopt(mesh, "mesh", scene=scene)
    scope = scope_for("actor-a", "task-a", [old])
    evidence = {old["id"]: checkpoint.resource_digest(old, scene=scene)}
    recovery.mark_resource_needs_recovery(scope, [old], reason="first failure", scene=scene)
    current = checkpoint.rebind_identity(old, scene=scene)["ref"]
    recovery.resolve_recovery(scope, [old], mode="rebound", scene=scene)
    scene = save_reopen("first_resolved")
    assert recovery.tainted_resources(scene=scene) == []
    recovery.mark_resource_needs_recovery(scope, [current], reason="second failure", scene=scene)
    scene = save_reopen("second_pending")
    assert current["generation"] > old["generation"] and evidence[old["id"]] == checkpoint.resource_digest(current, scene=scene)
    expect_error(
        "modeling_recovery_required",
        lambda: recovery.resolve_recovery(scope, [old], mode="reevidenced", evidence_digests=evidence, scene=scene),
    )
    assert recovery.resource_recovery_state(current["id"], scene=scene)["ref"] == current
    resolved = recovery.resolve_recovery(scope, [current], mode="reevidenced", evidence_digests=evidence, scene=scene)
    assert resolved["remaining"] == [] and len(resolved["history"]) == 4
    return {"generation": current["generation"], "history_entries": len(resolved["history"])}


def missing_object_is_not_a_rebound_identity():
    reset()
    scene = bpy.context.scene
    ob = link_object("Lost", cube_mesh("LostMesh"))
    ref = resources.adopt(ob, "object", scene=scene)
    scope = scope_for("actor-a", "task-a", [ref])
    recovery.mark_resource_needs_recovery(scope, [ref], reason="restoration interrupted", scene=scene)
    bpy.data.objects.remove(ob, do_unlink=True)
    scene = save_reopen("missing_object")
    expect_error(
        "modeling_recovery_required",
        lambda: recovery.resolve_recovery(scope, [ref], mode="rebound", scene=scene),
    )
    assert recovery.is_resource_tainted(ref["id"], scene=scene)
    return {"pending": True}


def same_checkpoint_label_keeps_each_task_pending():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("SharedLabelMesh")
    ob = link_object("SharedLabelDependent", mesh)
    ref = resources.adopt(mesh, "mesh", scene=scene)
    dependent = resources.adopt(ob, "object", scene=scene)
    first = scope_for("actor-a", "task-a", [ref])
    second = scope_for("actor-a", "task-b", [ref])
    for scope in (first, second):
        marked = recovery.mark_resource_needs_recovery(scope, [ref], reason="failed", checkpoint_id="x", scene=scene)
        assert not marked["ok"] and marked["recovery"] == "needs_recovery"
    assert recovery.list_recovery_states(scene=scene)["checkpoints"] == []
    evidence = {ref["id"]: checkpoint.resource_digest(ref, scene=scene)}
    result = recovery.resolve_recovery(second, [ref], mode="reevidenced", evidence_digests=evidence, scene=scene)
    assert result["remaining"] == sorted([ref["id"], dependent["id"]]), result["remaining"]
    scene = save_reopen("shared_label_pending")
    pending = recovery.resource_recovery_state(ref["id"], scene=scene)
    assert pending["task_id"] == "task-a" and pending["checkpoint_id"] == "x"
    expect_error("modeling_recovery_required", lambda: observe.observe(dependent, scene=scene))
    expect_error(
        "scope_forbidden",
        lambda: recovery.resolve_recovery(second, [ref], mode="reevidenced", evidence_digests=evidence, scene=scene),
    )
    result = recovery.resolve_recovery(first, [ref], mode="reevidenced", evidence_digests=evidence, scene=scene)
    assert result["remaining"] == [] and [e["task_id"] for e in result["history"]] == ["task-a", "task-b", "task-b", "task-a"]
    return {"pending_after_reopen": pending["task_id"], "history_entries": len(result["history"])}


def registered_checkpoint_reports_stay_with_the_owner():
    ref, dependent, owner, checkpoint_id = failed_mesh_verification()
    scene = save_reopen("registered_owner")
    recovery.mark_resource_needs_recovery(owner, [ref], reason="same failure", checkpoint_id=checkpoint_id, scene=scene)
    before = recovery.list_recovery_states(scene=scene)
    assert len(before["history"]) == 2 and before["tainted"] == [ref["id"]]
    for scope, target in (
        (scope_for("actor-a", "task-b", [ref, dependent]), ref),
        (scope_for("actor-b", "task-a", [ref, dependent]), ref),
        (owner, dependent),
    ):
        expect_error(
            "scope_forbidden",
            lambda scope=scope, target=target: recovery.mark_resource_needs_recovery(
                scope, [target], reason="unrelated", checkpoint_id=checkpoint_id, scene=scene
            ),
        )
        assert recovery.list_recovery_states(scene=scene) == before
    assert len(resources.list_checkpoints(scene=scene)) == 1
    result = recovery.compensate_scoped_transaction(checkpoint_id, owner, scene=scene)
    assert not result["ok"] and result["recovery"] == "compensated"
    state = recovery.list_recovery_states(scene=scene)
    assert state["status"] == "clean" and state["checkpoints"] == [] and not resources.list_checkpoints(scene=scene)
    assert [event["event"] for event in state["history"]] == ["needs_recovery", "needs_recovery", "resolved"]
    return {"reports": 2, "resolutions": 1, "after_compensation": state["status"]}


def supervised_recovery():
    from dsh_blender_runtime.modeling.actions import dispatch

    mesh, target, owner, checkpoint_id = failed_mesh_verification()
    scene = save_reopen("supervised_pending")
    other = link_object("Independent", cube_mesh("IndependentMesh"))
    resources.adopt(other.data, "mesh", scene=scene)
    unrelated = resources.adopt(other, "object", scene=scene)
    trusted = {
        "caller": {"id": "reader", "role": "main"},
        "session": {"id": "scene-1", "active": True, "authorized": True},
    }

    def read(ref, session="scene-1"):
        trusted["session"]["id"] = session
        with dispatch.bound_call(trusted):
            return dispatch.execute("modeling_evaluate", {"target": ref, "task_id": "wheel", "acceptance_version": 1})

    failed = read(target)
    assert not failed["ok"] and failed["failure"]["recovery"] == "needs_recovery", failed
    pending = failed["recovery_state"]
    assert pending["target"] == target and pending["session_id"] == "scene-1"
    assert pending.get("scene_id"), "missing persisted recovery origin"
    assert len(pending["pending"]) == 1 and pending["pending"][0]["source"] == mesh
    assert "details" not in json.dumps(pending) and "actor-a" not in json.dumps(pending)
    other_read = read(unrelated)
    assert other_read["ok"] and "recovery_state" not in other_read
    assert read(target)["recovery_state"] == pending
    outcome = recovery.compensate_scoped_transaction(checkpoint_id, owner, scene=scene)
    assert outcome["recovery"] == "compensated" and not outcome["ok"]
    save_reopen("supervised_repaired")
    restored = read(target)
    assert restored["ok"] and not restored["recovery_state"]["pending"]
    proof, = restored["recovery_state"]["resolved"]
    assert proof["failure_id"] == pending["pending"][0]["failure_id"] and proof["receipt_id"]
    assert proof["source"] == mesh and read(target)["recovery_state"] == restored["recovery_state"]
    assert "recovery_state" not in read(unrelated)
    transferred = read(target, "scene-2")["recovery_state"]
    assert transferred["session_id"] == "scene-2" and transferred["scene_id"] == pending["scene_id"]
    assert transferred["resolved"] == [proof]
    _, other_target, _, _ = failed_mesh_verification()
    assert read(other_target)["recovery_state"]["scene_id"] != pending["scene_id"]
    return {"pending": 1, "resolved": 1, "unrelated": "clean"}


def multi_target_recovery():
    """Capture actual dispatch domains for the two-process ledger check (including identical shared incidents)."""
    from dsh_blender_runtime.modeling.actions import dispatch

    reset()
    shared = cube_mesh("AB")
    mesh = resources.adopt(shared, "mesh")
    independent = cube_mesh("Independent")
    resources.adopt(independent, "mesh")
    targets = {key: resources.adopt(link_object(key, shared if key != "C" else independent), "object") for key in "ABC"}
    wire = {}

    def take(tag, name, session="scene-A", task="wheel", version=1):
        ctx = {"caller": {"id": "root", "role": "main"}, "session": {"id": session, "active": True, "authorized": True}}
        with dispatch.bound_call(ctx):
            wire[tag] = dispatch.execute("modeling_evaluate", {
                "target": targets[name], "task_id": task, "acceptance_version": version,
            })
        return wire[tag]

    def mark(ref, label):
        result = recovery.mark_resource_needs_recovery(scope_for("actor", label, [ref]), [ref], reason=label)
        assert not result["ok"] and result["recovery"] == "needs_recovery"

    def fix(ref, label):
        digest = checkpoint.resource_digest(ref)
        recovery.resolve_recovery(scope_for("actor", label, [ref]), [ref], mode="reevidenced", evidence_digests={ref["id"]: digest})

    for key in targets:
        assert take("clean" + key, key)["ok"]
    assert take("spare", "B", task="spare")["ok"]
    assert take("otherVersion", "A", version=2)["ok"]
    save_reopen("ledger_clean")
    shared = resources.resolve(mesh).block
    shared.vertices[0].co.x = -0.025
    shared.update()
    advanced = revisions.commit_change(mesh, ["vertices"])["target"]
    assert take("advanced", "A")["ok"] and advanced["revision"] > mesh["revision"]
    mark(advanced, "advanced")
    assert not take("advancedFail", "A")["ok"]
    assert bpy.ops.wm.open_mainfile(filepath=os.path.abspath("ledger_clean.blend")) == {"FINISHED"}
    resources.reset_session_cache()
    mark(mesh, "shared")
    for key in "AB":
        assert not take("shared" + key, key)["ok"]
    assert wire["sharedA"]["recovery_state"]["pending"] == wire["sharedB"]["recovery_state"]["pending"]
    save_reopen("ledger_shared")
    fix(mesh, "shared")
    for key in "AB":
        assert take("fixed" + key, key, "scene-B")["ok"]
    assert take("fixedSpare", "B", "scene-B", task="spare")["ok"]
    assert wire["fixedA"]["recovery_state"]["resolved"] == wire["fixedB"]["recovery_state"]["resolved"]
    assert bpy.ops.wm.open_mainfile(filepath=os.path.abspath("ledger_clean.blend")) == {"FINISHED"}
    resources.reset_session_cache()
    for key in "AC":
        mark(targets[key], key)
    for key in "AC":
        assert not take("split" + key, key)["ok"]
    fix(targets["C"], "C")
    assert take("repairC", "C", "scene-B")["ok"] and not take("stillA", "A", "scene-B")["ok"]
    fix(targets["A"], "A")
    assert take("repairA", "A", "scene-B")["ok"]
    if os.environ.get("MODELING_RECOVERY_WIRE") == "1":
        print("RECOVERY_WIRE " + json.dumps(wire, allow_nan=False), flush=True)
    return {"domains": len(wire), "shared": 1, "independent": 2}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "supervised_recovery": supervised_recovery,
        "multi_target_recovery": multi_target_recovery,
        "forced_compensation_failure_persists_across_reopen": forced_compensation_failure_persists_across_reopen,
        "post_commit_verification_taint_explicit_evidence_recovery": post_commit_verification_taint_explicit_evidence_recovery,
        "dependency_closure_taint_and_unauthorized_clear": dependency_closure_taint_and_unauthorized_clear,
        "repeated_failure_survives_partial_resolution": repeated_failure_survives_partial_resolution,
        "failed_release_preserves_recovery": failed_release_preserves_recovery,
        "unverified_compensation_stays_pending": unverified_compensation_stays_pending,
        "revalidation_does_not_publish_failed_changes": revalidation_does_not_publish_failed_changes,
        "stale_proof_cannot_resolve_a_new_failure": stale_proof_cannot_resolve_a_new_failure,
        "missing_object_is_not_a_rebound_identity": missing_object_is_not_a_rebound_identity,
        "same_checkpoint_label_keeps_each_task_pending": same_checkpoint_label_keeps_each_task_pending,
        "registered_checkpoint_reports_stay_with_the_owner": registered_checkpoint_reports_stay_with_the_owner,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("FAILURE_TAINT_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("FAILURE_TAINT " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
