# -*- coding: utf-8 -*-
"""Real Blender 4.2 scoped checkpoint, compensation, rebind and post-commit verification."""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import (  # noqa: E402
    checkpoint,
    dependencies,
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


def backup_blocks():
    return [block for block in bpy.data.meshes if block.get(resources.CHECKPOINT_NAMESPACE)]


def modifier_state(ob):
    state = []
    for modifier in ob.modifiers:
        item = {"name": modifier.name, "type": modifier.type}
        for key in ("width", "segments", "levels", "render_levels"):
            if hasattr(modifier, key):
                value = getattr(modifier, key)
                item[key] = round(float(value), 6) if key == "width" else int(value)
        state.append(item)
    return state


def apply_all_modifiers(ob):
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    with bpy.context.temp_override(object=ob, active_object=ob, selected_objects=[ob]):
        while ob.modifiers:
            bpy.ops.object.modifier_apply(modifier=ob.modifiers[0].name)


def digest_map(refs, scene):
    return {ref["id"]: checkpoint.resource_digest(ref, scene=scene) for ref in refs}


def scoped_compensation_preserves_other_actor():
    reset()
    scene = bpy.context.scene
    a_mesh = cube_mesh("ActorAMesh")
    a_ob = link_object("ActorA", a_mesh)
    a_mesh_ref = resources.adopt(a_mesh, "mesh", scene=scene)
    a_obj_ref = resources.adopt(a_ob, "object", scene=scene)
    bevel = a_ob.modifiers.new("Bevel", "BEVEL")
    bevel.width = 0.05
    bevel.segments = 2
    subsurf = a_ob.modifiers.new("Subsurf", "SUBSURF")
    subsurf.levels = 2
    subsurf.render_levels = 2
    bevel_ref = resources.adopt_modifier(a_ob, bevel, scene=scene)
    sub_ref = resources.adopt_modifier(a_ob, subsurf, scene=scene)
    a_obj_ref = revisions.commit_change(a_obj_ref, ["modifiers"], scene=scene)["target"]
    a_refs = [a_obj_ref, a_mesh_ref, bevel_ref, sub_ref]
    a_pre = {
        "digests": digest_map(a_refs, scene),
        "vector": dependencies.dependency_vector(a_obj_ref, scene=scene),
        "modifiers": modifier_state(a_ob),
        "vertices": len(a_mesh.vertices),
        "pointer": [a_ob.as_pointer(), a_mesh.as_pointer()],
    }
    assert a_pre["vertices"] == 8 and len(a_pre["modifiers"]) == 2

    b_mesh = cube_mesh("ActorBMesh")
    b_ob = link_object("ActorB", b_mesh)
    b_mesh_ref = resources.adopt(b_mesh, "mesh", scene=scene)
    b_obj_ref = resources.adopt(b_ob, "object", scene=scene)

    scope_a = scope_for("actor-a", "task-a", a_refs)
    tx = recovery.ScopedTransaction.begin(
        scope_a, a_refs, scene=scene, transaction_id="tx-a"
    )
    listed = resources.list_checkpoints(scene=scene)
    backups = backup_blocks()
    assert len(listed) == 1 and listed[0]["source_id"] == a_mesh_ref["id"]
    assert len(backups) == 1 and backups[0].get(resources.NAMESPACE) is None
    index = resources.IdentityIndex.from_json(scene.get(resources.INDEX_NAMESPACE))
    assert listed[0]["checkpoint_id"] not in index.live_ids()

    apply_all_modifiers(a_ob)
    high_poly = len(a_mesh.vertices)
    assert high_poly > 8 and len(a_ob.modifiers) == 0
    post_mesh_digest = checkpoint.resource_digest(a_mesh_ref, scene=scene)
    assert post_mesh_digest != a_pre["digests"][a_mesh_ref["id"]]
    tx.record_post_write()

    b_ob.location.x = 4.0
    co = b_mesh.vertices[0].co
    b_mesh.vertices[0].co = (co.x + 0.25, co.y, co.z)
    b_mesh.update()
    b_obj_after = revisions.commit_change(b_obj_ref, ["location"], scene=scene)["target"]
    b_mesh_after = revisions.commit_change(b_mesh_ref, ["vertices"], scene=scene)["target"]
    b_refs_after = [b_obj_after, b_mesh_after]
    b_after = {
        "refs": b_refs_after,
        "digests": digest_map(b_refs_after, scene),
        "vector": dependencies.dependency_vector(b_obj_after, scene=scene),
        "pointer": [b_ob.as_pointer(), b_mesh.as_pointer()],
        "location": list(b_ob.location),
    }
    assert b_obj_after["revision"] == b_obj_ref["revision"] + 1
    assert b_mesh_after["revision"] == b_mesh_ref["revision"] + 1

    result = tx.compensate(failure_code="modeling_invalid_order")
    assert result["ok"] is False and result["committed"] is False
    assert result["recovery"] == "compensated"
    assert result["failure"] == {
        "code": "modeling_invalid_order",
        "scene_changed": False,
        "recovery": "compensated",
    }
    assert [a_ob.as_pointer(), a_mesh.as_pointer()] == a_pre["pointer"]
    assert len(a_mesh.vertices) == a_pre["vertices"] and modifier_state(a_ob) == a_pre["modifiers"]
    for ref in a_refs:
        assert resources.resolve(ref, scene=scene).ref == ref
        assert checkpoint.resource_digest(ref, scene=scene) == a_pre["digests"][ref["id"]]
    assert dependencies.dependency_vector(a_obj_ref, scene=scene) == a_pre["vector"]

    assert [b_ob.as_pointer(), b_mesh.as_pointer()] == b_after["pointer"]
    assert list(b_ob.location) == b_after["location"]
    for ref in b_refs_after:
        assert resources.resolve(ref, scene=scene).ref == ref
        assert checkpoint.resource_digest(ref, scene=scene) == b_after["digests"][ref["id"]]
    assert dependencies.dependency_vector(b_obj_after, scene=scene) == b_after["vector"]

    assert resources.list_checkpoints(scene=scene) == []
    assert backup_blocks() == []
    assert recovery.list_scoped_transactions(scope_a, scene=scene) == []

    a_ob.location.x = 2.0
    edited_obj = revisions.commit_change(a_obj_ref, ["location"], scene=scene)["target"]
    restored_bevel = resources.resolve(bevel_ref, scene=scene).block
    restored_bevel.width = 0.03
    edited_bevel = revisions.commit_change(bevel_ref, ["width"], scene=scene)["target"]
    vector_after = dependencies.dependency_vector(edited_obj, scene=scene)
    assert edited_obj["revision"] == a_obj_ref["revision"] + 1
    assert edited_bevel["revision"] == bevel_ref["revision"] + 1
    assert vector_after[edited_obj["id"]]["revision"] == edited_obj["revision"]
    assert vector_after[edited_bevel["id"]]["revision"] == edited_bevel["revision"]
    assert checkpoint.resource_digest(edited_obj, scene=scene) != a_pre["digests"][a_obj_ref["id"]]

    return {
        "original_vertices": a_pre["vertices"],
        "baked_vertices": high_poly,
        "restored_digest_match": True,
        "modifiers_restored": len(a_ob.modifiers),
        "b_revision": b_obj_after["revision"],
        "b_mesh_revision": b_mesh_after["revision"],
        "post_edit_revision": edited_obj["revision"],
        "backups_left": len(backup_blocks()),
    }


def refuses_blind_overwrite_after_legal_advance():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("AdvancedMesh")
    ob = link_object("Advanced", mesh)
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    bevel = ob.modifiers.new("Bevel", "BEVEL")
    bevel.width = 0.04
    bevel.segments = 2
    bevel_ref = resources.adopt_modifier(ob, bevel, scene=scene)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"], scene=scene)["target"]
    refs = [obj_ref, mesh_ref, bevel_ref]
    scope = scope_for("actor-a", "task-a", refs)
    pre_digest = checkpoint.resource_digest(mesh_ref, scene=scene)
    tx = recovery.ScopedTransaction.begin(scope, refs, scene=scene, transaction_id="tx-advance")

    apply_all_modifiers(ob)
    high_poly = len(mesh.vertices)
    assert high_poly > 8 and len(ob.modifiers) == 0
    tx.record_post_write()

    co = mesh.vertices[0].co
    mesh.vertices[0].co = (co.x + 0.5, co.y, co.z)
    mesh.update()
    advanced = revisions.commit_change(mesh_ref, ["vertices"], scene=scene)["target"]
    assert advanced["revision"] == mesh_ref["revision"] + 1
    advanced_digest = checkpoint.resource_digest(advanced, scene=scene)
    assert advanced_digest != pre_digest

    result = tx.compensate(failure_code="modeling_invalid_order")
    assert result["ok"] is False and result["recovery"] == "needs_recovery"
    assert result["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": True,
        "recovery": "needs_recovery",
    }
    assert any(
        conflict["resource_id"] == mesh_ref["id"] and conflict["reason"] == "revision_advanced"
        for conflict in result["conflicts"]
    )
    assert len(mesh.vertices) > 8
    assert resources.resolve(advanced, scene=scene).ref == advanced
    assert checkpoint.resource_digest(advanced, scene=scene) == advanced_digest
    expect_error(
        "modeling_revision_conflict",
        lambda: resources.resolve(mesh_ref, scene=scene, check_revision=True),
    )

    listed = recovery.list_scoped_transactions(scope, scene=scene)
    assert len(listed) == 1 and listed[0]["status"] == "needs_recovery"
    assert len(backup_blocks()) == 1
    other_scope = scope_for("actor-b", "task-b", refs)
    expect_error(
        "scope_forbidden",
        lambda: recovery.compensate_scoped_transaction(
            tx.checkpoint_id, other_scope, failure_code="modeling_invalid_order", scene=scene
        ),
    )
    released = tx.release()
    assert released["released"] is True
    assert resources.list_checkpoints(scene=scene) == []
    assert backup_blocks() == []
    assert recovery.list_scoped_transactions(scope, scene=scene) == []
    return {
        "baked_vertices": high_poly,
        "advanced_revision": advanced["revision"],
        "conflict_reason": "revision_advanced",
        "needs_recovery": True,
        "backups_after_release": len(backup_blocks()),
    }


def post_commit_verification_and_failure():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("CommitMesh")
    ob = link_object("Commit", mesh)
    resources.adopt(mesh, "mesh", scene=scene)
    obj_ref = resources.adopt(ob, "object", scene=scene)
    scope = scope_for("actor-a", "task-a", [obj_ref])

    tx = recovery.ScopedTransaction.begin(scope, [obj_ref], scene=scene, transaction_id="tx-commit")
    ob.location.x = 1.5
    committed = revisions.commit_change(obj_ref, ["location"], scene=scene)["target"]
    digest = checkpoint.resource_digest(committed, scene=scene)
    vector = dependencies.dependency_vector(committed, scene=scene)
    verified = tx.verify_commit(
        {obj_ref["id"]: committed},
        expected_digests={obj_ref["id"]: digest},
        dependencies_by_id={obj_ref["id"]: vector},
    )
    assert verified["ok"] is True and verified["verified"] is True
    assert verified["recovery"] is None
    assert recovery.list_scoped_transactions(scope, scene=scene) == []

    tx2 = recovery.ScopedTransaction.begin(
        scope, [committed], scene=scene, transaction_id="tx-commit-fail"
    )
    ob.location.y = 2.5
    committed2 = revisions.commit_change(committed, ["location"], scene=scene)["target"]
    failed = tx2.verify_commit(
        {committed["id"]: committed2}, expected_digests={committed["id"]: "0" * 64}
    )
    assert failed["ok"] is False and failed["recovery"] == "needs_recovery"
    assert failed["failure"]["code"] == "modeling_recovery_required"
    assert failed["conflicts"][0]["reason"] == "digest_changed"
    assert len(recovery.list_scoped_transactions(scope, scene=scene)) == 1
    tx2.release()
    assert recovery.list_scoped_transactions(scope, scene=scene) == []
    assert resources.list_checkpoints(scene=scene) == []
    return {
        "verified_revision": committed["revision"],
        "failure_conflict": "digest_changed",
        "backups_left": len(backup_blocks()),
    }


def untrusted_scope_rejected():
    reset()
    scene = bpy.context.scene
    mesh = cube_mesh("ScopeMesh")
    ob = link_object("ScopeObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh", scene=scene)
    resources.adopt(ob, "object", scene=scene)
    expect_error(
        "scope_forbidden",
        lambda: recovery.ScopedTransaction.begin(None, [mesh_ref], scene=scene),
    )
    expect_error(
        "scope_forbidden",
        lambda: recovery.ScopedTransaction.begin({}, [mesh_ref], scene=scene),
    )
    expect_error(
        "scope_forbidden",
        lambda: recovery.ScopedTransaction.begin(
            {"actor_id": "actor-a", "task_id": "task-a", "resources": []},
            [mesh_ref],
            scene=scene,
        ),
    )
    outside = scope_for(
        "actor-a", "task-a", [{"id": resources.new_resource_id()}]
    )
    expect_error(
        "scope_forbidden",
        lambda: recovery.ScopedTransaction.begin(outside, [mesh_ref], scene=scene),
    )
    valid = scope_for("actor-a", "task-a", [mesh_ref])
    assert recovery.list_scoped_transactions(valid, scene=scene) == []
    assert resources.list_checkpoints(scene=scene) == []
    assert backup_blocks() == []
    expect_error(
        "modeling_resource_missing",
        lambda: recovery.compensate_scoped_transaction(
            resources.new_resource_id(), valid, failure_code="modeling_invalid_order", scene=scene
        ),
    )
    return {"rejected_scopes": 4, "backups_left": len(backup_blocks())}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "scoped_compensation_preserves_other_actor": scoped_compensation_preserves_other_actor,
        "refuses_blind_overwrite_after_legal_advance": refuses_blind_overwrite_after_legal_advance,
        "post_commit_verification_and_failure": post_commit_verification_and_failure,
        "untrusted_scope_rejected": untrusted_scope_rejected,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print(
            "SCOPED_COMPENSATION_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True),
            flush=True,
        )
    print("SCOPED_COMPENSATION " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
