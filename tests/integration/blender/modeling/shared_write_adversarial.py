"""Real Blender 4.2 adversarial write protection for shared mesh/material/GN graph/global state."""

import json
import sys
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
    recovery,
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
CHECKPOINT = {"id": "cp-1", "verified": True, "identity": "id-fp", "digest": "dg-fp"}


class Authority:
    def __init__(self):
        self.paused = False
        self.grants = {}

    def grant(self, scope):
        self.grants[MAIN["id"]] = scope

    def authorize(self, actor, plan):
        if self.paused:
            return {"ok": False, "code": "session_not_ready"}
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


def scope_for(*ids, exclusive=False):
    if exclusive:
        return {"id": "scope-x", "kind": "exclusive"}
    return {"id": "scope-r", "kind": "resources", "resources": sorted(ids)}


def context_for(scope, *, checkpoint=None):
    return {
        "caller": dict(MAIN),
        "session": {"id": "session-1", "active": True, "authorized": True},
        "scope": scope,
        "checkpoint": checkpoint,
    }


def make_cube(prefix):
    mesh = cube_mesh(prefix + "Mesh")
    ob = link_object(prefix, mesh)
    return {"ob": ob, "mesh": mesh, "mesh_ref": resources.adopt(mesh, "mesh"), "obj_ref": resources.adopt(ob, "object")}


def expect_failure(result, code):
    assert result["ok"] is False, result
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["recovery"] == "rejected_before_write"
    assert result["failure"]["scene_changed"] is False
    json.dumps(result, allow_nan=False)


def legacy_delete_cutter_with_target_only_scope_rejected():
    reset()
    a = make_cube("AdversarialA")
    c = make_cube("AdversarialC")
    args = {"target": a["obj_ref"], "cutter": c["obj_ref"], "operation": "difference",
            "persistence": "bake", "consume_cutter": True}
    ctx = context_for(scope_for(a["obj_ref"]["id"]), checkpoint=CHECKPOINT)
    rejected = modifier_stack.dispatch(intents.BOOLEAN_ADD, args, ctx)
    expect_failure(rejected, "scope_forbidden")
    assert "AdversarialC" in bpy.data.objects
    assert resources.current_ref(a["ob"]) == a["obj_ref"]
    assert modifier_stack.dispatch(intents.MODIFIER_LIST, {"target": a["obj_ref"]}, ctx)["stack"] == []

    plan = writesets.derive_write_plan(intents.BOOLEAN_ADD, args, scene=bpy.context.scene)
    assert plan["consumes"] == [c["obj_ref"]["id"]] and plan["deletes"] == [c["obj_ref"]["id"]]
    assert set(plan["scope"]["resources"]) == {a["obj_ref"]["id"], c["obj_ref"]["id"]}
    authority = Authority()
    authority.grant(scope_for(a["obj_ref"]["id"]))
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    called = []
    denied = coordinator.submit(MAIN, plan, lambda: called.append("consume"))
    expect_failure(denied, "scope_forbidden")
    assert called == [] and "AdversarialC" in bpy.data.objects

    for extra in ({"scope": {"kind": "exclusive"}}, {"authorized": True}):
        bad = modifier_stack.dispatch(
            intents.BOOLEAN_ADD,
            {"target": a["obj_ref"], "cutter": c["obj_ref"], "operation": "difference",
             "persistence": "keep_live", **extra},
            context_for(scope_for(exclusive=True)),
        )
        expect_failure(bad, "invalid_params")
    assert "AdversarialC" in bpy.data.objects and resources.current_ref(a["ob"]) == a["obj_ref"]
    return {"target_only_delete_rejected": True, "cutter_preserved": True, "wrong_scope_fields_rejected": True}


def shared_mesh_material_affected_scope_or_exclusive():
    reset()
    mesh = cube_mesh("SharedMesh")
    s1 = link_object("SharedFirst", mesh)
    s2 = link_object("SharedSecond", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    s1_ref = resources.adopt(s1, "object")
    s2_ref = resources.adopt(s2, "object")
    authority = Authority()
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    mesh_plan = writesets.derive_write_plan(
        intents.build_internal_intent("mesh_data_write", [mesh_ref]), scene=bpy.context.scene)
    before_s1 = observe.observe(s1_ref, "evaluated")["digest"]
    before_s2 = observe.observe(s2_ref, "evaluated")["digest"]
    authority.grant(scope_for(mesh_ref["id"], s1_ref["id"]))
    called = []
    denied = coordinator.submit(MAIN, mesh_plan, lambda: called.append("mesh"))
    expect_failure(denied, "scope_forbidden")
    assert called == [] and observe.observe(s1_ref, "evaluated")["digest"] == before_s1

    def write_mesh():
        called.append("mesh")
        mesh.vertices[0].co.x = 0.25
        receipt = revisions.commit_change(mesh_ref, ["vertices"], scene=bpy.context.scene)
        return {"ok": True, "committed": True, "affected": [receipt["target"]]}

    authority.grant(scope_for(mesh_ref["id"], s1_ref["id"], s2_ref["id"]))
    allowed = coordinator.submit(MAIN, mesh_plan, write_mesh)
    assert allowed["ok"] is True and called == ["mesh"]
    assert observe.observe(s1_ref, "evaluated")["digest"] != before_s1
    assert observe.observe(s2_ref, "evaluated")["digest"] != before_s2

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
    authority.grant(scope_for(material_ref["id"], o1_ref["id"]))
    called_material = []
    denied_material = coordinator.submit(MAIN, material_plan, lambda: called_material.append("mat"))
    expect_failure(denied_material, "scope_forbidden")
    assert called_material == []

    o1_before = dependencies.dependency_vector(o1_ref)
    o2_before = dependencies.dependency_vector(o2_ref)

    def write_material():
        called_material.append("mat")
        material.diffuse_color = (1.0, 0.0, 0.0, 1.0)
        receipt = revisions.commit_change(material_ref, ["diffuse_color"], scene=bpy.context.scene)
        return {"ok": True, "committed": True, "affected": [receipt["target"]]}

    authority.grant(scope_for(exclusive=True))
    allowed_material = coordinator.submit(MAIN, material_plan, write_material)
    assert allowed_material["ok"] is True and called_material == ["mat"]
    assert dependencies.staleness(o1_before, dependencies.dependency_vector(o1_ref))["stale"] is True
    assert dependencies.staleness(o2_before, dependencies.dependency_vector(o2_ref))["stale"] is True
    return {"shared_mesh_requires_both": True, "shared_material_requires_both": True, "exclusive_allows": True}


def shared_graph_all_users_instance_only_self():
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
    g1_ref = resources.current_ref(g1, "object")
    g2_ref = resources.current_ref(g2, "object")
    mod1_ref = resources.current_ref(g1.modifiers[0], "modifier", owner=g1)
    mod2_ref = resources.current_ref(g2.modifiers[0], "modifier", owner=g2)
    authority = Authority()
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    graph_plan = writesets.derive_write_plan(
        intents.build_internal_intent("gn_graph_write", [tree_ref]), scene=bpy.context.scene)
    assert set(graph_plan["scope"]["resources"]) == {
        tree_ref["id"], g1_ref["id"], g2_ref["id"], mod1_ref["id"], mod2_ref["id"]}
    fingerprint_before = graph.tree_fingerprint(tree)
    authority.grant(scope_for(tree_ref["id"], g1_ref["id"], mod1_ref["id"]))
    denied = coordinator.submit(MAIN, graph_plan, lambda: graph.add_node(handle, "GeometryNodeMeshGrid"))
    expect_failure(denied, "scope_forbidden")
    assert graph.tree_fingerprint(tree) == fingerprint_before

    tampered_graph = dict(graph_plan)
    tampered_graph["scope"] = {"kind": "resources", "resources": sorted([tree_ref["id"], g1_ref["id"], mod1_ref["id"]])}
    try:
        writesets.validate_write_plan(tampered_graph)
    except resources.ModelingError as error:
        assert error.code == "invalid_params"
    else:
        raise AssertionError("tampered shared graph scope accepted")

    g1_vector_before = dependencies.dependency_vector(g1_ref)
    g2_vector_before = dependencies.dependency_vector(g2_ref)
    authority.grant(scope_for(tree_ref["id"], g1_ref["id"], g2_ref["id"], mod1_ref["id"], mod2_ref["id"]))
    allowed_graph = coordinator.submit(MAIN, graph_plan, lambda: graph.add_node(handle, "GeometryNodeMeshGrid"))
    assert "handle" in allowed_graph
    assert graph.tree_fingerprint(tree) != fingerprint_before
    assert dependencies.staleness(g1_vector_before, dependencies.dependency_vector(g1_ref))["stale"] is True
    assert dependencies.staleness(g2_vector_before, dependencies.dependency_vector(g2_ref))["stale"] is True

    fingerprint_after_graph = graph.tree_fingerprint(tree)
    instance_plan = writesets.derive_write_plan(
        intents.build_internal_intent("gn_instance_write", [g1_ref, mod1_ref]), scene=bpy.context.scene)
    assert set(instance_plan["scope"]["resources"]) == {g1_ref["id"], mod1_ref["id"]}
    g2_before = dependencies.dependency_vector(g2_ref)
    authority.grant(scope_for(g1_ref["id"], mod1_ref["id"]))
    instance_result = coordinator.submit(
        MAIN, instance_plan, lambda: graph.set_instance_control(handle, g1, control_id, 7))
    assert instance_result.get("value") == 7, instance_result
    assert graph.instance_controls(handle, g1)[control_id] == 7
    assert graph.instance_controls(handle, g2)[control_id] == 2
    assert graph.tree_fingerprint(tree) == fingerprint_after_graph
    assert dependencies.staleness(g2_before, dependencies.dependency_vector(g2_ref))["stale"] is False
    return {"graph_requires_all_users": True, "instance_only_g1": True, "tampered_scope_rejected": True}


def incomplete_user_result(intent, grant, args=None):
    try:
        plan = writesets.derive_write_plan(intent, args, scene=bpy.context.scene)
    except resources.ModelingError as error:
        assert error.code == "scope_forbidden" and error.details["reason"] == "incomplete_shared_users", error.details
        return "refused"
    authority = Authority()
    authority.grant(grant)
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    called = []
    result = coordinator.submit(MAIN, plan, lambda: called.append(plan["verb"]))
    if called:
        return "allowed"
    expect_failure(result, "scope_forbidden")
    assert plan["exclusive_scope"] and plan["scope"] == {"kind": "exclusive"}
    return "exclusive"


def incomplete_data_and_graph_users():
    reset()
    scene = bpy.context.scene
    a = make_cube("Managed")
    other = link_object("Unmanaged", a["mesh"])
    material = bpy.data.materials.new("SharedMaterial")
    a["mesh"].materials.append(material)
    material_ref = resources.adopt(material, "material")
    handle = graph.create_private_graph(a["ob"])
    tree = resources.resolve(handle.tree_ref).block
    modifier = other.modifiers.new("UnmanagedInstance", "NODES")
    modifier.node_group = tree
    bpy.context.view_layer.update()
    assert len(scene.objects) == 2 and a["mesh"].users == 2 and material.users == 1
    assert len(graph.users_of_tree(tree, scene)) == 2
    assert resources.NAMESPACE not in other
    managed_id = a["obj_ref"]["id"]
    tree_id = handle.tree_ref["id"]
    mod_id = handle.modifier_ref["id"]
    grant = scope_for(tree_id, managed_id, mod_id)
    graph_args = {"target": handle.tree_ref, "node_type": "GeometryNodeMeshGrid", "shared": True}
    tree_before = graph.tree_fingerprint(tree)
    index_before = scene[resources.INDEX_NAMESPACE]
    results = {}
    for verb, target in (("mesh_data_write", a["mesh_ref"]), ("material_write", material_ref),
                         ("gn_graph_write", handle.tree_ref)):
        intent = intents.build_internal_intent(verb, [target], parameters={"affected_ids": [managed_id]})
        results[verb] = incomplete_user_result(intent, scope_for(target["id"], managed_id, mod_id))
    results["gn_action"] = incomplete_user_result(intents.GN_ADD, grant, graph_args)
    assert resources.NAMESPACE not in other and scene[resources.INDEX_NAMESPACE] == index_before
    instance = writesets.derive_write_plan(intents.GN_VALUE, {
        "target": resources.current_ref(a["ob"]), "tree": handle.tree_ref, "identifier": "count", "value": 3}, scene=scene)
    assert set(instance["scope"]["resources"]) == {managed_id, mod_id} and tree_id in instance["reads"]
    assert coordination.scope_decision(scope_for(managed_id, mod_id), instance)["ok"] is True
    other_ref = resources.adopt(other, "object")
    results["unmanaged_modifier"] = incomplete_user_result(
        intents.GN_ADD, scope_for(tree_id, managed_id, mod_id, other_ref["id"]), graph_args)
    assert graph.tree_fingerprint(tree) == tree_before
    assert set(results.values()) <= {"exclusive", "refused"}, results

    from dsh_blender_runtime.modeling.gn import guard

    trusted = context_for({"id": "session-1", "kind": "exclusive"})
    rejected = guard.execute_write(intents.GN_ADD, graph_args, trusted, scene=scene)
    expect_failure(rejected, "scope_forbidden")
    assert graph.tree_fingerprint(tree) == tree_before and resources.current_ref(tree) == handle.tree_ref
    assert resources.list_checkpoints(scene=scene) == []
    state = recovery.list_recovery_states(scene=scene)
    assert state["status"] == "clean" and not state["checkpoints"] and not state["tainted"]
    mod_ref = resources.adopt_modifier(other, modifier)
    complete = writesets.derive_write_plan(intents.GN_ADD, graph_args, scene=scene)
    assert set(complete["affected"]) == {managed_id, mod_id, other_ref["id"], mod_ref["id"]}
    assert complete["exclusive_scope"] is False
    for verb, target in (("mesh_data_write", a["mesh_ref"]), ("material_write", material_ref)):
        intent = intents.build_internal_intent(verb, [target], parameters={"affected_ids": [managed_id]})
        plan = writesets.derive_write_plan(intent, scene=scene)
        assert set(plan["affected"]) == {managed_id, other_ref["id"]}
        assert set(plan["scope"]["resources"]) == {target["id"], managed_id, other_ref["id"]}
    return results


def material_bound_by_geometry_nodes():
    reset()
    scene = bpy.context.scene
    a, b, slot_user = make_cube("GraphA"), make_cube("GraphB"), make_cube("SlotUser")
    material = bpy.data.materials.new("GNMaterial")
    material_ref = resources.adopt(material, "material")
    intent = intents.build_internal_intent("material_write", [material_ref])
    tree = bpy.data.node_groups.new("SetMaterialTree", "GeometryNodeTree")
    tree.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    output = tree.nodes.new("NodeGroupOutput")
    cube = tree.nodes.new("GeometryNodeMeshCube")
    assign = tree.nodes.new("GeometryNodeSetMaterial")
    assign.inputs["Material"].default_value = material
    tree.links.new(cube.outputs["Mesh"], assign.inputs["Geometry"])
    tree.links.new(assign.outputs["Geometry"], output.inputs["Geometry"])
    first = a["ob"].modifiers.new("First", "NODES")
    first.node_group = tree
    first_ref = resources.adopt_modifier(a["ob"], first)
    assert incomplete_user_result(intent, scope_for(exclusive=True)) == "refused"
    assert resources.NAMESPACE not in tree
    tree_ref = resources.adopt(tree, "node_tree")
    second = b["ob"].modifiers.new("Second", "NODES")
    second.node_group = tree
    assert incomplete_user_result(intent, scope_for(exclusive=True)) == "refused"
    second_ref = resources.adopt_modifier(b["ob"], second)
    bpy.context.view_layer.update()
    affected = {tree_ref["id"], a["obj_ref"]["id"], b["obj_ref"]["id"], first_ref["id"], second_ref["id"]}
    assert material.users == 1 and tree.users == 2
    assert {ref["id"] for ref in dependencies.dependents_of(material_ref)} == affected
    plan = writesets.derive_write_plan(intent, scene=scene)
    required = affected | {material_ref["id"]}
    assert plan["writes"] == [material_ref["id"]] and set(plan["affected"]) == affected
    assert set(plan["reads"]) == required and plan["scope"] == {"kind": "resources", "resources": sorted(required)}
    assert not plan["exclusive_scope"] and not plan["consumes"] and not plan["deletes"]
    authority = Authority()
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    called = []
    for missing in required:
        authority.grant(scope_for(*(required - {missing})))
        expect_failure(coordinator.submit(MAIN, plan, lambda: called.append("partial")), "scope_forbidden")
    assert not called
    authority.grant(scope_for(*required))
    coordinator.submit(MAIN, plan, lambda: called.append("complete"))
    assert called == ["complete"]

    slot_user["mesh"].materials.append(material)
    tree.nodes.new("GeometryNodeSetMaterial").inputs["Material"].default_value = material
    assert material.users == 3
    mixed = writesets.derive_write_plan(intent, scene=scene)
    assert set(mixed["scope"]["resources"]) == required | {slot_user["obj_ref"]["id"]}
    extra = bpy.data.scenes.new("Outside")
    extra.collection.objects.link(a["ob"])
    assert incomplete_user_result(intent, scope_for(exclusive=True)) == "refused"
    extra.collection.objects.unlink(a["ob"])
    outside = bpy.data.objects.new("ForeignUser", cube_mesh("ForeignMesh"))
    extra.collection.objects.link(outside)
    outside.modifiers.new("Foreign", "NODES").node_group = tree
    assert incomplete_user_result(intent, scope_for(exclusive=True)) == "refused"
    outside.modifiers.clear()
    external = bpy.data.node_groups.new("UnattachedTree", "GeometryNodeTree")
    external.nodes.new("GeometryNodeSetMaterial").inputs["Material"].default_value = material
    assert incomplete_user_result(intent, scope_for(exclusive=True)) == "refused"
    assert resources.current_ref(material) == material_ref and resources.NAMESPACE not in external
    return {"direct_users": 1, "instances": 2, "scope_count": len(required), "mixed_references": 3}


def users_outside_direct_scene_links():
    reset()
    a = make_cube("Original")
    duplicate = a["ob"].copy()
    bpy.context.scene.collection.objects.link(duplicate)
    assert resources.current_ref(duplicate) == a["obj_ref"]
    grant = scope_for(a["obj_ref"]["id"], a["mesh_ref"]["id"])
    intent = intents.build_internal_intent("mesh_data_write", [a["mesh_ref"]])
    results = {"copied_identity": incomplete_user_result(intent, grant)}
    bpy.context.scene.collection.objects.unlink(duplicate)
    extra_scene = bpy.data.scenes.new("OtherScene")
    extra_scene.collection.objects.link(duplicate)
    results["other_scene_mesh"] = incomplete_user_result(intent, grant)
    material = bpy.data.materials.new("OtherSceneMaterial")
    a["mesh"].materials.append(material)
    material_ref = resources.adopt(material, "material")
    results["other_scene_material"] = incomplete_user_result(
        intents.build_internal_intent("material_write", [material_ref]), scope_for(a["obj_ref"]["id"], material_ref["id"]))
    handle = graph.create_private_graph(a["ob"])
    tree = resources.resolve(handle.tree_ref).block
    parent = bpy.data.node_groups.new("ParentTree", "GeometryNodeTree")
    parent.nodes.new("GeometryNodeGroup").node_tree = tree
    assert tree.users == 2 and len(graph.users_of_tree(tree, bpy.context.scene)) == 1
    results["nested_graph"] = incomplete_user_result(
        intents.build_internal_intent("gn_graph_write", [handle.tree_ref]),
        scope_for(handle.tree_ref["id"], a["obj_ref"]["id"], handle.modifier_ref["id"]))
    assert set(results.values()) <= {"exclusive", "refused"}, results
    return results


def global_active_selection_exclusive_and_implicit_reads():
    reset()
    a = make_cube("GlobalA")
    b = make_cube("GlobalB")
    bpy.context.view_layer.objects.active = a["ob"]
    a["ob"].select_set(True)
    b["ob"].select_set(True)
    bpy.context.view_layer.update()
    authority = Authority()
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    resolution_before = bpy.context.scene.render.resolution_x

    for effect in intents.GLOBAL_STATE_EFFECTS:
        plan = writesets.derive_write_plan(
            intents.build_internal_intent("global_state_write", effect=effect), scene=bpy.context.scene)
        assert plan["exclusive_scope"] is True and plan["scope"] == {"kind": "exclusive"}
        assert plan["global_writes"] == [effect]
        assert a["obj_ref"]["id"] in plan["reads"] and b["obj_ref"]["id"] in plan["reads"]
        authority.grant(scope_for(a["obj_ref"]["id"], b["obj_ref"]["id"]))
        called = []
        denied = coordinator.submit(MAIN, plan, lambda: called.append(effect))
        expect_failure(denied, "scope_forbidden")
        assert called == []
        assert bpy.context.view_layer.objects.active == a["ob"]
        assert bpy.context.scene.render.resolution_x == resolution_before

    authority.grant(scope_for(exclusive=True))
    active_plan = writesets.derive_write_plan(
        intents.build_internal_intent("global_state_write", effect="scene.active_object"),
        scene=bpy.context.scene)

    def change_active():
        bpy.context.view_layer.objects.active = b["ob"]
        return {"ok": True, "committed": True}

    assert coordinator.submit(MAIN, active_plan, change_active)["ok"] is True
    assert bpy.context.view_layer.objects.active == b["ob"]
    render_plan = writesets.derive_write_plan(
        intents.build_internal_intent("global_state_write", effect="scene.render_settings"),
        scene=bpy.context.scene)

    def change_render():
        bpy.context.scene.render.resolution_x = 640
        return {"ok": True, "committed": True}

    assert coordinator.submit(MAIN, render_plan, change_render)["ok"] is True
    assert bpy.context.scene.render.resolution_x == 640
    refreshed = writesets.derive_write_plan(
        intents.build_internal_intent("global_state_write", effect="scene.selection"), scene=bpy.context.scene)
    assert b["obj_ref"]["id"] in refreshed["reads"]

    bad = modifier_stack.dispatch(
        intents.BEVEL_ADD,
        {"target": a["obj_ref"], "width_mm": 10.0, "segments": 1, "angle_deg": 30.0,
         "persistence": "keep_live", "scope": {"kind": "exclusive"}},
        context_for(scope_for(exclusive=True)),
    )
    expect_failure(bad, "invalid_params")
    return {"global_requires_exclusive": True, "implicit_active_selection_reads": True, "render_changed": 640}


def read_dependency_allowed_write_denied():
    reset()
    a = make_cube("ReadA")
    c = make_cube("ReadC")
    authority = Authority()
    authority.grant(scope_for(a["obj_ref"]["id"]))
    coordinator = coordination.ResourceCoordinator(authorize=authority.authorize)
    args = {"target": a["obj_ref"], "cutter": c["obj_ref"], "operation": "difference", "persistence": "keep_live"}
    plan = writesets.derive_write_plan(intents.BOOLEAN_ADD, args, scene=bpy.context.scene)
    assert c["obj_ref"]["id"] in plan["reads"] and c["obj_ref"]["id"] not in plan["scope"]["resources"]
    result = coordinator.submit(
        MAIN, plan, lambda: modifier_stack.dispatch(intents.BOOLEAN_ADD, args, context_for(scope_for(a["obj_ref"]["id"]))))
    assert result["ok"] is True, result
    assert "ReadC" in bpy.data.objects
    mesh_plan = writesets.derive_write_plan(
        intents.build_internal_intent("mesh_data_write", [c["mesh_ref"]]), scene=bpy.context.scene)
    denied = coordinator.submit(MAIN, mesh_plan, lambda: None)
    expect_failure(denied, "scope_forbidden")
    assert resources.current_ref(c["mesh"], "mesh") == c["mesh_ref"]
    return {"read_cutter_allowed": True, "write_cutter_denied": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "legacy_delete_cutter_with_target_only_scope_rejected": legacy_delete_cutter_with_target_only_scope_rejected,
        "shared_mesh_material_affected_scope_or_exclusive": shared_mesh_material_affected_scope_or_exclusive,
        "shared_graph_all_users_instance_only_self": shared_graph_all_users_instance_only_self,
        "global_active_selection_exclusive_and_implicit_reads": global_active_selection_exclusive_and_implicit_reads,
        "read_dependency_allowed_write_denied": read_dependency_allowed_write_denied,
        "users_outside_direct_scene_links": users_outside_direct_scene_links,
        "incomplete_data_and_graph_users": incomplete_data_and_graph_users,
        "material_bound_by_geometry_nodes": material_bound_by_geometry_nodes,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("SHARED_WRITE_ADVERSARIAL_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("SHARED_WRITE_ADVERSARIAL " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
