"""Real Blender 4.2 semantics for kernel resource coordination under trusted authority."""

import json
import sys
import threading
import time
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import (  # noqa: E402
    coordination,
    dependencies,
    intents,
    modifier_stack,
    observe,
    resources,
    revisions,
    writesets,
)
from dsh_blender_runtime.modeling.gn import graph  # noqa: E402

FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
CUBE_VERTS = [
    (0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0), (1.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.0, 1.0, 1.0),
]
MAIN = {"id": "agent-main", "role": "main"}
SUB = {"id": "agent-sub", "role": "sub"}
CHECKPOINT = {"id": "cp-1", "verified": True, "identity": "id-fp", "digest": "dg-fp"}


class Authority:
    """Test double for Gateway live authorization; checks mutable grants/pause at call time."""

    def __init__(self):
        self.paused = False
        self.grants = {}
        self.revoked = set()
        self.calls = []

    def grant(self, actor_id, scope):
        self.grants[actor_id] = scope

    def authorize(self, actor, plan):
        self.calls.append((actor["id"], plan["verb"]))
        if self.paused:
            return {"ok": False, "code": "session_not_ready"}
        if actor["id"] in self.revoked:
            return {"ok": False, "code": "scope_forbidden"}
        scope = self.grants.get(actor["id"])
        if scope is None:
            return {"ok": False, "code": "scope_forbidden"}
        return coordination.scope_decision(scope, plan)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def cube_mesh(name):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(CUBE_VERTS, [], FACES)
    mesh.update()
    return mesh


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def scope_for(*ids):
    return {"id": "scope-main", "kind": "resources", "resources": sorted(ids)}


def context_for(actor, scope, *, checkpoint=None, session=None):
    return {
        "caller": dict(actor),
        "session": session if session is not None else {"id": "session-1", "active": True, "authorized": True},
        "scope": scope,
        "checkpoint": checkpoint,
    }


def make_cube_scene(prefix):
    mesh = cube_mesh(prefix + "Mesh")
    ob = link_object(prefix, mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    return {"ob": ob, "mesh": mesh, "mesh_ref": mesh_ref, "obj_ref": obj_ref}


def submit_action(coordinator, op, args, context, *, wait_ms=0):
    plan = writesets.derive_write_plan(op, args, scene=bpy.context.scene)
    return coordinator.submit(
        context["caller"], plan,
        lambda: modifier_stack.dispatch(op, args, context, scene=bpy.context.scene),
        wait_ms=wait_ms,
    )


def submit_plan(coordinator, actor, plan, execute, *, wait_ms=0):
    return coordinator.submit(actor, plan, execute, wait_ms=wait_ms)


def disjoint_resources_sequential_success():
    reset()
    a = make_cube_scene("DisjointA")
    b = make_cube_scene("DisjointB")
    authority = Authority()
    authority.grant(MAIN["id"], scope_for(a["obj_ref"]["id"]))
    authority.grant(SUB["id"], scope_for(b["obj_ref"]["id"]))
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    ctx_a = context_for(MAIN, scope_for(a["obj_ref"]["id"]))
    ctx_b = context_for(SUB, scope_for(b["obj_ref"]["id"]))
    args_a = {"target": a["obj_ref"], "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "keep_live"}
    args_b = {"target": b["obj_ref"], "width_mm": 50.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"}
    result_a = submit_action(coordinator, intents.BEVEL_ADD, args_a, ctx_a)
    result_b = submit_action(coordinator, intents.BEVEL_ADD, args_b, ctx_b)
    assert result_a["ok"] is True and result_b["ok"] is True
    ref_a = result_a["affected"][0]
    ref_b = result_b["affected"][0]
    assert ref_a["revision"] == 2 and ref_b["revision"] == 2
    vector_a = dependencies.dependency_vector(ref_a)
    vector_b = dependencies.dependency_vector(ref_b)
    assert ref_a["id"] in vector_a and ref_b["id"] in vector_b
    assert ref_b["id"] not in vector_a and ref_a["id"] not in vector_b
    obs_a = observe.observe(ref_a, "evaluated")
    obs_b = observe.observe(ref_b, "evaluated")
    assert obs_a["data"]["counts"]["faces"] == 54 and obs_b["data"]["counts"]["faces"] > 6
    assert len(authority.calls) == 4
    return {"a_revision": ref_a["revision"], "b_revision": ref_b["revision"], "authorized_calls": 4}


def read_cutter_allowed_write_delete_requires_grant():
    reset()
    a = make_cube_scene("TargetA")
    c = make_cube_scene("CutterC")
    authority = Authority()
    a_scope = scope_for(a["obj_ref"]["id"])
    authority.grant(MAIN["id"], a_scope)
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    ctx_a = context_for(MAIN, a_scope)
    keep_args = {"target": a["obj_ref"], "cutter": c["obj_ref"], "operation": "difference", "persistence": "keep_live"}
    live = submit_action(coordinator, intents.BOOLEAN_ADD, keep_args, ctx_a)
    assert live["ok"] is True, live
    live_target = live["affected"][0]
    assert "CutterC" in bpy.data.objects
    assert len(live["stack"]) == 1
    plan = writesets.derive_write_plan(intents.BOOLEAN_ADD, keep_args, scene=bpy.context.scene)
    assert c["obj_ref"]["id"] in plan["reads"] and c["obj_ref"]["id"] not in plan["scope"]["resources"]

    a2 = make_cube_scene("TargetA2")
    c2 = make_cube_scene("CutterC2")
    a2_ref = a2["obj_ref"]
    authority.grant(MAIN["id"], scope_for(a2_ref["id"]))
    consume_args = {"target": a2_ref, "cutter": c2["obj_ref"], "operation": "difference",
                    "persistence": "bake", "consume_cutter": True}
    ctx_both = context_for(MAIN, scope_for(a2_ref["id"], c2["obj_ref"]["id"]), checkpoint=CHECKPOINT)
    denied = submit_action(coordinator, intents.BOOLEAN_ADD, consume_args, ctx_both)
    assert denied["ok"] is False and denied["failure"]["code"] == "scope_forbidden"
    assert denied["failure"]["recovery"] == "rejected_before_write"
    assert "CutterC2" in bpy.data.objects and "CutterC" in bpy.data.objects
    assert modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": a2_ref}, ctx_both)["stack"] == []
    assert resources.current_ref(a2["ob"]) == a2_ref

    called = []
    mesh_plan = writesets.derive_write_plan(
        intents.build_internal_intent("mesh_data_write", [c2["mesh_ref"]]), scene=bpy.context.scene)
    denied_mesh = submit_plan(coordinator, MAIN, mesh_plan, lambda: called.append("mesh"))
    assert denied_mesh["ok"] is False and denied_mesh["failure"]["code"] == "scope_forbidden"
    assert called == [] and resources.current_ref(c2["mesh"], "mesh") == c2["mesh_ref"]

    authority.grant(MAIN["id"], scope_for(a2_ref["id"], c2["obj_ref"]["id"]))
    consumed = submit_action(coordinator, intents.BOOLEAN_ADD, consume_args, ctx_both)
    assert consumed["ok"] is True, consumed
    assert "CutterC2" not in bpy.data.objects and "CutterC" in bpy.data.objects
    assert modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": consumed["affected"][0]}, ctx_both)["stack"] == []
    return {"read_cutter_allowed": True, "delete_cutter_denied_then_allowed": True}


def shared_graph_and_instance_permissions():
    reset()
    g1_mesh = bpy.data.meshes.new("G1Mesh")
    g1_mesh.from_pydata([], [], [])
    g1_mesh.update()
    g1 = link_object("G1", g1_mesh)
    g2_mesh = bpy.data.meshes.new("G2Mesh")
    g2_mesh.from_pydata([], [], [])
    g2_mesh.update()
    g2 = link_object("G2", g2_mesh)
    handle = graph.create_shared_graph([g1, g2])
    item = graph.add_interface_item(
        handle, name="Count", in_out="INPUT", socket_type="NodeSocketInt", default_value=2, min_value=1)
    control_id = item["identifier"]
    tree = resources.resolve(handle.tree_ref, check_revision=False).block
    tree_ref = resources.current_ref(tree, "node_tree")
    users = graph.users_of_tree(tree, bpy.context.scene)
    assert len(users) == 2
    g1_ref = resources.current_ref(g1, "object")
    g2_ref = resources.current_ref(g2, "object")
    mod1_ref = resources.current_ref(g1.modifiers[0], "modifier", owner=g1)
    mod2_ref = resources.current_ref(g2.modifiers[0], "modifier", owner=g2)
    authority = Authority()
    partial = scope_for(tree_ref["id"], g1_ref["id"], mod1_ref["id"])
    authority.grant(MAIN["id"], partial)
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    graph_plan = writesets.derive_write_plan(
        intents.build_internal_intent("gn_graph_write", [tree_ref]), scene=bpy.context.scene)
    assert set(graph_plan["scope"]["resources"]) == {tree_ref["id"], g1_ref["id"], g2_ref["id"], mod1_ref["id"], mod2_ref["id"]}
    fingerprint_before = graph.tree_fingerprint(tree)
    denied = submit_plan(coordinator, MAIN, graph_plan,
                         lambda: graph.add_node(handle, "GeometryNodeMeshGrid"), wait_ms=0)
    assert denied["ok"] is False and denied["failure"]["code"] == "scope_forbidden"
    assert graph.tree_fingerprint(tree) == fingerprint_before

    instance_plan = writesets.derive_write_plan(
        intents.build_internal_intent("gn_instance_write", [g1_ref, mod1_ref]), scene=bpy.context.scene)
    assert set(instance_plan["scope"]["resources"]) == {g1_ref["id"], mod1_ref["id"]}
    authority.grant(MAIN["id"], scope_for(g1_ref["id"], mod1_ref["id"]))
    instance_result = submit_plan(
        coordinator, MAIN, instance_plan,
        lambda: graph.set_instance_control(handle, g1, control_id, 5), wait_ms=0)
    assert instance_result.get("value") == 5, instance_result
    assert graph.instance_controls(handle, g1)[control_id] == 5
    assert graph.instance_controls(handle, g2)[control_id] == 2
    assert graph.tree_fingerprint(tree) == fingerprint_before

    authority.grant(MAIN["id"], {"kind": "exclusive"})
    graph_result = submit_plan(coordinator, MAIN, graph_plan,
                               lambda: graph.add_node(handle, "GeometryNodeMeshGrid"), wait_ms=0)
    assert "handle" in graph_result, graph_result
    assert graph.tree_fingerprint(tree) != fingerprint_before
    return {"graph_denied_partial_scope": True, "instance_only_g1": True, "graph_allowed_exclusive": True}


def conflict_wait_and_revocation():
    reset()
    a = make_cube_scene("ConflictA")
    authority = Authority()
    scope = scope_for(a["obj_ref"]["id"])
    authority.grant(MAIN["id"], scope)
    authority.grant(SUB["id"], scope)
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    args = {"target": a["obj_ref"], "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "keep_live"}
    plan = writesets.derive_write_plan(intents.BEVEL_ADD, args, scene=bpy.context.scene)
    ctx_sub = context_for(SUB, scope)
    held = coordinator.acquire(MAIN, plan, wait_ms=0)
    assert held["ok"] is True
    executed = []
    rejected = coordinator.submit(SUB, plan, lambda: executed.append("should-not-run"), wait_ms=0)
    assert rejected["ok"] is False and rejected["failure"]["code"] == "scope_conflict"
    assert rejected["failure"]["recovery"] == "rejected_before_write"
    assert executed == [] and resources.current_ref(a["ob"]) == a["obj_ref"]
    coordinator.release(held["token"])

    held2 = coordinator.acquire(MAIN, plan, wait_ms=0)
    assert held2["ok"] is True
    releaser = threading.Thread(target=release_token_later, args=(coordinator, held2["token"]))
    releaser.start()
    result = submit_action(coordinator, intents.BEVEL_ADD, args, ctx_sub, wait_ms=1000)
    releaser.join()
    assert result["ok"] is True, result
    assert result["affected"][0]["revision"] == 2

    def revoke_and_release():
        time.sleep(0.03)
        authority.paused = True
        time.sleep(0.02)
        coordinator.release(held3["token"])

    plan2 = writesets.derive_write_plan(
        intents.BEVEL_ADD, {"target": result["affected"][0], "width_mm": 50.0, "segments": 1,
                            "angle_deg": 30.0, "persistence": "keep_live"}, scene=bpy.context.scene)
    held3 = coordinator.acquire(MAIN, plan2, wait_ms=0)
    assert held3["ok"] is True
    ctx_sub2 = context_for(SUB, scope)
    mutator = threading.Thread(target=revoke_and_release)
    mutator.start()
    paused = submit_action(
        coordinator, intents.BEVEL_ADD,
        {"target": result["affected"][0], "width_mm": 50.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"},
        ctx_sub2, wait_ms=1000)
    mutator.join()
    assert paused["ok"] is False and paused["failure"]["code"] == "session_not_ready"
    assert len(modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": result["affected"][0]}, ctx_sub2)["stack"]) == 1

    authority.paused = False
    authority.revoked.add(SUB["id"])
    revoked = submit_action(coordinator, intents.BEVEL_ADD, {
        "target": result["affected"][0], "width_mm": 50.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"}, ctx_sub2)
    assert revoked["ok"] is False and revoked["failure"]["code"] == "scope_forbidden"
    authority.revoked.discard(SUB["id"])
    bad_plan = dict(plan2)
    bad_plan["validated"] = False
    invalid = coordinator.submit(SUB, bad_plan, lambda: executed.append("bad-plan"))
    assert invalid["ok"] is False and invalid["failure"]["code"] == "invalid_params"
    assert executed == []
    return {"conflict_rejected": True, "waited_then_committed": True, "paused_and_revoked_rejected": True}


def release_token_later(coordinator, token):
    time.sleep(0.05)
    coordinator.release(token)


def shared_mesh_material_permissions():
    reset()
    mesh = cube_mesh("SharedMesh")
    s1 = link_object("SharedFirst", mesh)
    s2 = link_object("SharedSecond", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    s1_ref = resources.adopt(s1, "object")
    s2_ref = resources.adopt(s2, "object")
    authority = Authority()
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    plan = writesets.derive_write_plan(
        intents.build_internal_intent("mesh_data_write", [mesh_ref]), scene=bpy.context.scene)
    assert set(plan["scope"]["resources"]) == {mesh_ref["id"], s1_ref["id"], s2_ref["id"]}
    authority.grant(MAIN["id"], scope_for(mesh_ref["id"], s1_ref["id"]))
    called = []
    denied = submit_plan(coordinator, MAIN, plan, lambda: called.append("mesh"))
    assert denied["ok"] is False and denied["failure"]["code"] == "scope_forbidden"
    assert called == []
    before = observe.observe(s1_ref, "evaluated")["digest"]

    def write_mesh():
        called.append("mesh")
        mesh.vertices[0].co.x = 0.25
        receipt = revisions.commit_change(mesh_ref, ["vertices"], scene=bpy.context.scene)
        return {"ok": True, "committed": True, "affected": [receipt["target"]]}

    authority.grant(MAIN["id"], scope_for(mesh_ref["id"], s1_ref["id"], s2_ref["id"]))
    allowed = submit_plan(coordinator, MAIN, plan, write_mesh)
    assert allowed["ok"] is True and called == ["mesh"]
    assert observe.observe(s1_ref, "evaluated")["digest"] != before
    assert observe.observe(s2_ref, "evaluated")["digest"] != before
    return {"shared_mesh_requires_all_users": True, "both_objects_invalidated": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "disjoint_resources_sequential_success": disjoint_resources_sequential_success,
        "read_cutter_allowed_write_delete_requires_grant": read_cutter_allowed_write_delete_requires_grant,
        "shared_graph_and_instance_permissions": shared_graph_and_instance_permissions,
        "conflict_wait_and_revocation": conflict_wait_and_revocation,
        "shared_mesh_material_permissions": shared_mesh_material_permissions,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("COORDINATION_SERIALIZED_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("COORDINATION_SERIALIZED " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
