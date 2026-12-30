"""Real Blender 4.2 semantics for dependency-derived WritePlans over real intents and resources."""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import coordination, intents, modifier_stack, resources, writesets  # noqa: E402
from dsh_blender_runtime.modeling.gn import graph  # noqa: E402

FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
CUBE_VERTS = [
    (0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0), (1.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.0, 1.0, 1.0),
]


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


def trusted():
    return {
        "caller": {"id": "agent-main", "role": "main"},
        "session": {"id": "session-1", "active": True, "authorized": True},
        "scope": {"id": "scope-1", "kind": "exclusive"},
        "checkpoint": None,
    }


def expect_error_code(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError " + code)


def single_object_live_bevel_plans():
    reset()
    mesh = cube_mesh("PlanMesh")
    ob = link_object("PlanObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    add_args = {"target": obj_ref, "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "keep_live"}
    plan = writesets.derive_write_plan(intents.BEVEL_ADD, add_args, scene=bpy.context.scene)
    assert plan["validated"] is True and plan["exclusive_scope"] is False
    assert plan["writes"] == [obj_ref["id"]]
    assert plan["consumes"] == [] and plan["deletes"] == []
    assert plan["affected"] == [obj_ref["id"]]
    assert plan["scope"] == {"kind": "resources", "resources": [obj_ref["id"]]}
    assert set(plan["reads"]) == {obj_ref["id"], mesh_ref["id"]}
    json.dumps(plan, allow_nan=False)

    added = modifier_stack.dispatch(intents.BEVEL_ADD, add_args, trusted())
    assert added["ok"] is True, added
    new_obj_ref = added["affected"][0]
    modifier_ref = added["modifier"]
    set_plan = writesets.derive_write_plan(
        intents.BEVEL_SET, {"target": new_obj_ref, "modifier": modifier_ref, "width_mm": 50.0}, scene=bpy.context.scene)
    assert set_plan["writes"] == [new_obj_ref["id"], modifier_ref["id"]]
    assert set_plan["deletes"] == [] and set_plan["consumes"] == []
    assert set(set_plan["scope"]["resources"]) == {new_obj_ref["id"], modifier_ref["id"]}
    assert set(set_plan["reads"]) >= {new_obj_ref["id"], modifier_ref["id"]}
    remove_plan = writesets.derive_write_plan(
        intents.MODIFIER_REMOVE, {"target": new_obj_ref, "modifier": modifier_ref}, scene=bpy.context.scene)
    assert remove_plan["deletes"] == [modifier_ref["id"]] and remove_plan["consumes"] == []
    assert set(remove_plan["writes"]) == {new_obj_ref["id"], modifier_ref["id"]}
    return {"writes": set_plan["writes"], "scope": set_plan["scope"]}


def boolean_read_vs_consume_plans():
    reset()
    target_mesh = cube_mesh("TargetMesh")
    target = link_object("TargetA", target_mesh)
    cutter_mesh = cube_mesh("CutterMesh")
    cutter = link_object("CutterB", cutter_mesh)
    target_mesh_ref = resources.adopt(target_mesh, "mesh")
    target_ref = resources.adopt(target, "object")
    cutter_mesh_ref = resources.adopt(cutter_mesh, "mesh")
    cutter_ref = resources.adopt(cutter, "object")
    keep = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target_ref, "cutter": cutter_ref, "operation": "difference", "persistence": "keep_live"},
        scene=bpy.context.scene)
    assert keep["writes"] == [target_ref["id"]]
    assert keep["consumes"] == [] and keep["deletes"] == []
    assert keep["affected"] == [target_ref["id"]]
    assert keep["scope"] == {"kind": "resources", "resources": [target_ref["id"]]}
    assert set(keep["reads"]) == {target_ref["id"], target_mesh_ref["id"], cutter_ref["id"], cutter_mesh_ref["id"]}
    assert cutter_ref["id"] not in keep["scope"]["resources"]
    json.dumps(keep, allow_nan=False)

    consume = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target_ref, "cutter": cutter_ref, "operation": "difference",
        "persistence": "bake", "consume_cutter": True}, scene=bpy.context.scene)
    assert consume["writes"] == [target_ref["id"]]
    assert consume["consumes"] == [cutter_ref["id"]] and consume["deletes"] == [cutter_ref["id"]]
    assert cutter_ref["id"] in consume["affected"]
    assert set(consume["scope"]["resources"]) == {target_ref["id"], cutter_ref["id"]}
    assert cutter_ref["id"] in consume["reads"]
    json.dumps(consume, allow_nan=False)

    bad_args = {"target": target_ref, "cutter": cutter_ref, "operation": "difference",
                "persistence": "keep_live", "scope": {"kind": "exclusive"}}
    rejected = modifier_stack.dispatch(intents.BOOLEAN_ADD, bad_args, trusted())
    assert rejected["ok"] is False and rejected["failure"]["code"] == "invalid_params"
    assert resources.current_ref(target) == target_ref
    listed = modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": target_ref}, trusted())
    assert listed["stack"] == []
    return {"reads": sorted(keep["reads"]), "consume_scope": consume["scope"]}


def shared_mesh_material_plans():
    reset()
    shared_mesh = cube_mesh("SharedMesh")
    s1 = link_object("SharedFirst", shared_mesh)
    s2 = link_object("SharedSecond", shared_mesh)
    shared_mesh_ref = resources.adopt(shared_mesh, "mesh")
    s1_ref = resources.adopt(s1, "object")
    s2_ref = resources.adopt(s2, "object")
    unrelated_mesh = cube_mesh("UnrelatedMesh")
    unrelated = link_object("Unrelated", unrelated_mesh)
    unrelated_ref = resources.adopt(unrelated, "object")
    resources.adopt(unrelated_mesh, "mesh")

    mesh_plan = writesets.derive_write_plan(
        intents.build_internal_intent("mesh_data_write", [shared_mesh_ref]), scene=bpy.context.scene)
    assert mesh_plan["writes"] == [shared_mesh_ref["id"]]
    assert set(mesh_plan["affected"]) == {s1_ref["id"], s2_ref["id"]}
    assert set(mesh_plan["scope"]["resources"]) == {shared_mesh_ref["id"], s1_ref["id"], s2_ref["id"]}
    assert unrelated_ref["id"] not in mesh_plan["affected"] and unrelated_ref["id"] not in mesh_plan["scope"]["resources"]
    assert mesh_plan["exclusive_scope"] is False
    denied = coordination.scope_decision({"kind": "resources", "resources": [s1_ref["id"], shared_mesh_ref["id"]]}, mesh_plan)
    assert denied["ok"] is False and denied["missing"] == [s2_ref["id"]]
    assert coordination.scope_decision(
        {"kind": "resources", "resources": [shared_mesh_ref["id"], s1_ref["id"], s2_ref["id"]]}, mesh_plan)["ok"] is True

    material = bpy.data.materials.new("SharedMaterial")
    material_ref = resources.adopt(material, "material")
    o1_mesh = cube_mesh("O1Mesh")
    o1_mesh.materials.append(material)
    o1 = link_object("O1", o1_mesh)
    o2_mesh = cube_mesh("O2Mesh")
    o2_mesh.materials.append(material)
    o2 = link_object("O2", o2_mesh)
    o1_ref = resources.adopt(o1, "object")
    o2_ref = resources.adopt(o2, "object")
    material_plan = writesets.derive_write_plan(
        intents.build_internal_intent("material_write", [material_ref]), scene=bpy.context.scene)
    assert material_plan["writes"] == [material_ref["id"]]
    assert set(material_plan["affected"]) == {o1_ref["id"], o2_ref["id"]}
    assert set(material_plan["scope"]["resources"]) == {material_ref["id"], o1_ref["id"], o2_ref["id"]}
    assert unrelated_ref["id"] not in material_plan["scope"]["resources"]
    json.dumps(material_plan, allow_nan=False)
    return {"mesh_scope": mesh_plan["scope"], "material_scope": material_plan["scope"]}


def shared_graph_and_instance_plans():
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
    tree_ref = handle.tree_ref
    tree = resources.resolve(tree_ref).block
    users = graph.users_of_tree(tree, bpy.context.scene)
    assert len(users) == 2
    user_ids = sorted({user["object_ref"]["id"] for user in users})
    modifier_ids = sorted({user["modifier_ref"]["id"] for user in users})
    graph_plan = writesets.derive_write_plan(
        intents.build_internal_intent("gn_graph_write", [tree_ref]), scene=bpy.context.scene)
    assert graph_plan["writes"] == [tree_ref["id"]]
    assert set(graph_plan["affected"]) == set(user_ids) | set(modifier_ids)
    assert set(graph_plan["scope"]["resources"]) == set([tree_ref["id"]] + user_ids + modifier_ids)
    assert graph_plan["exclusive_scope"] is False

    g1_ref = resources.current_ref(g1, "object")
    g1_modifier = next(user for user in users if user["object_ref"]["id"] == g1_ref["id"])
    g1_modifier_ref = g1_modifier["modifier_ref"]
    instance_plan = writesets.derive_write_plan(
        intents.build_internal_intent("gn_instance_write", [g1_ref, g1_modifier_ref]), scene=bpy.context.scene)
    assert instance_plan["writes"] == [g1_ref["id"], g1_modifier_ref["id"]]
    assert set(instance_plan["affected"]) == {g1_ref["id"], g1_modifier_ref["id"]}
    assert set(instance_plan["scope"]["resources"]) == {g1_ref["id"], g1_modifier_ref["id"]}
    assert tree_ref["id"] in instance_plan["reads"]
    assert tree_ref["id"] not in instance_plan["writes"] and tree_ref["id"] not in instance_plan["scope"]["resources"]
    other_ids = (set(user_ids) | set(modifier_ids)) - {g1_ref["id"], g1_modifier_ref["id"]}
    assert other_ids.isdisjoint(set(instance_plan["scope"]["resources"]))
    assert instance_plan["exclusive_scope"] is False
    json.dumps(instance_plan, allow_nan=False)
    return {"graph_scope_count": len(graph_plan["scope"]["resources"]), "instance_scope": instance_plan["scope"]}


def unbounded_collisions_require_exclusive():
    reset()
    scene = bpy.context.scene
    ob = link_object("CustomInstance", cube_mesh("CustomMesh"))
    handle = graph.create_private_graph(ob)
    targets = [resources.current_ref(ob, "object"), handle.modifier_ref]
    grant = {"kind": "resources", "resources": [item["id"] for item in targets]}
    coordinator = coordination.ResourceCoordinator(authorize=lambda actor, plan: coordination.scope_decision(grant, plan))
    actor = trusted()["caller"]
    calls = []
    bounded = writesets.derive_write_plan(intents.build_internal_intent("gn_instance_write", targets), scene=scene)
    coordinator.submit(actor, bounded, lambda: calls.append("bounded"))
    assert calls == ["bounded"] and not bounded["exclusive_scope"]
    outcomes = {}
    for verb in ("gn_instance_write", "global_state_write"):
        custom = intents.build_custom_intent(verb, targets=targets, parameters={"key": "scene.selection"})
        plan = writesets.derive_write_plan(custom, scene=scene)
        result = coordinator.submit(actor, plan, lambda: calls.append(verb))
        outcomes[verb] = (plan["unbounded"], plan["scope"]["kind"], bool(plan["writes"] or plan["global_writes"]))
        if result is not None:
            assert result["failure"] == {"code": "scope_forbidden", "scene_changed": False, "recovery": "rejected_before_write"}
    assert calls == ["bounded"] and all(row == (True, "exclusive", False) for row in outcomes.values()), (calls, outcomes)
    assert resources.current_ref(ob, "object") == targets[0] and resources.list_checkpoints(scene=scene) == []
    return outcomes


def active_is_independent_of_selection():
    reset()
    scene = bpy.context.scene
    active = link_object("ActiveOnly", cube_mesh("ActiveMesh"))
    selected = link_object("SelectedOnly", cube_mesh("SelectedMesh"))
    unrelated = link_object("Neither", cube_mesh("OtherMesh"))
    active_id = resources.adopt(active, "object")["id"]
    selected_id = resources.adopt(selected, "object")["id"]
    resources.adopt(unrelated, "object")
    layer = bpy.context.view_layer
    layer.objects.active = active
    active.select_set(False)
    selected.select_set(True)
    layer.update()
    assert layer.objects.active == active and not active.select_get() and selected.select_get()
    for effect in intents.GLOBAL_STATE_EFFECTS:
        plan = writesets.derive_write_plan(intents.build_internal_intent("global_state_write", effect=effect), scene=scene)
        assert set(plan["reads"]) == {active_id, selected_id}, (effect, active_id, selected_id, plan["reads"])
        assert plan["scope"] == {"kind": "exclusive"} and plan["global_writes"] == [effect]
    selected.select_set(False)
    layer.update()
    plan = writesets.derive_write_plan(
        intents.build_internal_intent("global_state_write", effect="scene.selection"), scene=scene)
    assert plan["reads"] == [active_id]
    assert layer.objects.active == active and not active.select_get() and not selected.select_get()
    return {"unselected_active": True, "empty_selection": True}


def global_state_and_custom_plans():
    reset()
    mesh = cube_mesh("GlobalMesh")
    ob = link_object("GlobalObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    other_mesh = cube_mesh("OtherGlobalMesh")
    other = link_object("OtherGlobal", other_mesh)
    resources.adopt(other_mesh, "mesh")
    other_ref = resources.adopt(other, "object")
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    other.select_set(True)
    bpy.context.view_layer.update()

    for effect in intents.GLOBAL_STATE_EFFECTS:
        plan = writesets.derive_write_plan(
            intents.build_internal_intent("global_state_write", effect=effect), scene=bpy.context.scene)
        assert plan["exclusive_scope"] is True and plan["scope"] == {"kind": "exclusive"}
        assert plan["global_writes"] == [effect]
        assert "scene.active_object" in plan["global_reads"] and "scene.selection" in plan["global_reads"]
        assert obj_ref["id"] in plan["reads"] and other_ref["id"] in plan["reads"]
        assert plan["writes"] == [] and plan["consumes"] == [] and plan["deletes"] == []
        assert coordination.scope_decision({"kind": "resources", "resources": [obj_ref["id"], other_ref["id"]]}, plan)["ok"] is False
        assert coordination.scope_decision({"kind": "exclusive"}, plan)["ok"] is True
        json.dumps(plan, allow_nan=False)

    custom = intents.build_custom_intent("raw_bpy_script", targets=[obj_ref])
    plan = writesets.derive_write_plan(custom, scene=bpy.context.scene)
    assert plan["exclusive_scope"] is True and plan["unbounded"] is True
    assert plan["scope"] == {"kind": "exclusive"}
    assert plan["writes"] == [] and plan["consumes"] == [] and plan["deletes"] == []
    assert plan["reads"] == [obj_ref["id"]]
    assert "unclassified_intent" in plan["reasons"]
    assert coordination.scope_decision({"kind": "resources", "resources": [obj_ref["id"]]}, plan)["ok"] is False
    assert coordination.scope_decision({"kind": "exclusive"}, plan)["ok"] is True
    return {"global_effects": list(intents.GLOBAL_STATE_EFFECTS), "implicit_reads": sorted(plan["reads"])}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "single_object_live_bevel_plans": single_object_live_bevel_plans,
        "boolean_read_vs_consume_plans": boolean_read_vs_consume_plans,
        "shared_mesh_material_plans": shared_mesh_material_plans,
        "shared_graph_and_instance_plans": shared_graph_and_instance_plans,
        "global_state_and_custom_plans": global_state_and_custom_plans,
        "active_is_independent_of_selection": active_is_independent_of_selection,
        "unbounded_collisions_require_exclusive": unbounded_collisions_require_exclusive,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("WRITEPLAN_INTENTS_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True, default=str), flush=True)
    print("WRITEPLAN_INTENTS " + json.dumps(snapshot, sort_keys=True, default=str), flush=True)


if __name__ == "__main__":
    main()
