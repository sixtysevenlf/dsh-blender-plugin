"""Real Blender 4.2 semantics for GN graph ownership, explicit sharing, controls and save/reopen.

Uses an isolated factory scene. Private graphs never share trees implicitly; explicit
sharing edits both instances while per-instance modifier inputs stay independent;
direct bpy edits are detected through intents and stale both observations; a saved
and reopened .blend keeps the NODES modifier live over an empty base mesh with the
same handles, interface, controls and evaluated geometry.
"""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import dependencies, resources  # noqa: E402
from dsh_blender_runtime.modeling.gn import graph, intents  # noqa: E402


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def empty_object(name):
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata([], [], [])
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def expect_error(code, call, reason=None):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        if reason is not None:
            assert error.details.get("reason") == reason, error.details
        return error
    raise AssertionError("expected ModelingError %s" % code)


def connect_named(g, from_node, from_socket_id, from_direction, to_node, to_socket_id, to_direction):
    from_sockets = graph.node_sockets(g, from_node)["outputs" if from_direction == "output" else "inputs"]
    to_sockets = graph.node_sockets(g, to_node)["inputs" if to_direction == "input" else "outputs"]
    source = next(sock["handle"] for sock in from_sockets if sock["id"] == from_socket_id)
    target = next(sock["handle"] for sock in to_sockets if sock["id"] == to_socket_id)
    return graph.connect(g, source, target)


def build_grid_output(g, *, with_columns_rows=True, with_size=True):
    grid = graph.add_node(g, "GeometryNodeMeshGrid")["handle"]
    out_item = graph.add_interface_item(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    out_sockets = graph.node_sockets(g, graph.GROUP_OUTPUT_HANDLE)
    out_geo = next(sock["handle"] for sock in out_sockets["inputs"] if sock["id"] == out_item["bpy_identifier"])
    grid_sockets = graph.node_sockets(g, grid)
    mesh_out = next(sock["handle"] for sock in grid_sockets["outputs"] if sock["id"] == "Mesh")
    graph.connect(g, mesh_out, out_geo)
    result = {"grid": grid, "output_item": out_item}
    if with_columns_rows:
        columns = graph.add_interface_item(g, name="Columns", in_out="INPUT", socket_type="NodeSocketInt", default_value=3, min_value=1)
        rows = graph.add_interface_item(g, name="Rows", in_out="INPUT", socket_type="NodeSocketInt", default_value=3, min_value=1)
        group_input = graph.node_sockets(g, graph.GROUP_INPUT_HANDLE)
        grid_sockets = graph.node_sockets(g, grid)
        col_out = next(sock["handle"] for sock in group_input["outputs"] if sock["id"] == columns["bpy_identifier"])
        row_out = next(sock["handle"] for sock in group_input["outputs"] if sock["id"] == rows["bpy_identifier"])
        graph.connect(g, col_out, next(sock["handle"] for sock in grid_sockets["inputs"] if sock["name"] == "Vertices X"))
        graph.connect(g, row_out, next(sock["handle"] for sock in grid_sockets["inputs"] if sock["name"] == "Vertices Y"))
        result["columns"] = columns["identifier"]
        result["rows"] = rows["identifier"]
    if with_size:
        size = graph.add_interface_item(g, name="Size", in_out="INPUT", socket_type="NodeSocketFloat", default_value=1.0, min_value=0.0, max_value=10.0)
        group_input = graph.node_sockets(g, graph.GROUP_INPUT_HANDLE)
        grid_sockets = graph.node_sockets(g, grid)
        size_out = next(sock["handle"] for sock in group_input["outputs"] if sock["id"] == size["bpy_identifier"])
        graph.connect(g, size_out, next(sock["handle"] for sock in grid_sockets["inputs"] if sock["name"] == "Size X"))
        result["size"] = size["identifier"]
    return result


def private_ownership():
    reset()
    a = empty_object("A")
    b = empty_object("B")
    ga = graph.create_private_graph(a)
    gb = graph.create_private_graph(b)
    info_a = graph.inspect_graph(ga)
    info_b = graph.inspect_graph(gb)
    assert info_a["tree_id"] != info_b["tree_id"]
    assert info_a["tree_name"] != info_b["tree_name"]
    assert info_a["revision"] == 1 and info_b["revision"] == 1
    assert len(info_a["users"]) == 1 and len(info_b["users"]) == 1
    assert {user["object_name"] for user in info_a["users"]} == {"A"}
    assert {user["object_name"] for user in info_b["users"]} == {"B"}
    nodes_b_before = len(info_b["state"]["nodes"])
    fingerprint_b_before = info_b["fingerprint"]

    added = graph.add_node(ga, "GeometryNodeMeshGrid")
    info_a2 = graph.inspect_graph(ga)
    info_b2 = graph.inspect_graph(gb)
    assert added["handle"] in {node["handle"] for node in info_a2["state"]["nodes"]}
    assert any(node["type"] == "GeometryNodeMeshGrid" for node in info_a2["state"]["nodes"])
    assert not any(node["type"] == "GeometryNodeMeshGrid" for node in info_b2["state"]["nodes"])
    assert len(info_b2["state"]["nodes"]) == nodes_b_before
    assert info_b2["fingerprint"] == fingerprint_b_before and info_b2["revision"] == 1
    assert info_a2["revision"] == 2
    return {"distinct_trees": True, "a_revision": info_a2["revision"], "b_revision": info_b2["revision"]}


def shared_graph_and_intents():
    reset()
    c = empty_object("C")
    d = empty_object("D")
    shared = graph.create_shared_graph([c, d])
    info = graph.inspect_graph(shared)
    assert info["revision"] == 1 and len(info["users"]) == 2
    assert {user["object_name"] for user in info["users"]} == {"C", "D"}
    assert info["users"][0]["modifier_ref"]["id"] != info["users"][1]["modifier_ref"]["id"]
    assert all(isinstance(user["modifier_uid"], str) and user["modifier_uid"] for user in info["users"])

    built = build_grid_output(shared, with_size=False)
    columns, rows = built["columns"], built["rows"]
    controls_c = graph.instance_controls(shared, c)
    controls_d = graph.instance_controls(shared, d)
    assert controls_c == {columns: 3, rows: 3}, controls_c
    assert controls_d == {columns: 3, rows: 3}, controls_d

    obs_c0 = graph.observe_object(c)
    obs_d0 = graph.observe_object(d)
    assert obs_c0["data"]["counts"]["vertices"] == 9
    assert obs_d0["data"]["counts"]["vertices"] == 9
    assert obs_c0["data"]["bounds"] == obs_d0["data"]["bounds"]

    # Per-instance control change on C does not affect D.
    graph.set_instance_control(shared, c, columns, 5)
    obs_c1 = graph.observe_object(c)
    obs_d1 = graph.observe_object(d)
    assert obs_c1["data"]["counts"]["vertices"] == 15
    assert obs_d1["data"]["counts"]["vertices"] == 9
    assert obs_d1["digest"] == obs_d0["digest"]
    assert graph.instance_controls(shared, c)[columns] == 5
    assert graph.instance_controls(shared, d)[columns] == 3
    assert dependencies.staleness(obs_c0["revisions"], obs_c1["revisions"])["stale"] is True
    assert dependencies.staleness(obs_d0["revisions"], obs_d1["revisions"])["stale"] is False

    # Structure edit on the shared tree (new exposed Size control + link) affects both.
    size_x_before_c = obs_c1["data"]["bounds"]["size"][0]
    size_x_before_d = obs_d1["data"]["bounds"]["size"][0]
    scale = graph.add_interface_item(shared, name="Scale", in_out="INPUT", socket_type="NodeSocketFloat", default_value=2.0, min_value=0.0, max_value=100.0)
    group_input = graph.node_sockets(shared, graph.GROUP_INPUT_HANDLE)
    grid_sockets = graph.node_sockets(shared, built["grid"])
    scale_out = next(sock["handle"] for sock in group_input["outputs"] if sock["id"] == scale["bpy_identifier"])
    graph.connect(shared, scale_out, next(sock["handle"] for sock in grid_sockets["inputs"] if sock["name"] == "Size X"))
    obs_c2 = graph.observe_object(c)
    obs_d2 = graph.observe_object(d)
    assert obs_c2["data"]["counts"]["vertices"] == 15 and obs_d2["data"]["counts"]["vertices"] == 9
    assert obs_c2["data"]["bounds"]["size"][0] > size_x_before_c * 1.9
    assert obs_d2["data"]["bounds"]["size"][0] > size_x_before_d * 1.9
    assert dependencies.staleness(obs_c1["revisions"], obs_c2["revisions"])["stale"] is True
    assert dependencies.staleness(obs_d1["revisions"], obs_d2["revisions"])["stale"] is True

    # Instance inputs stay independent after the structure edit.
    graph.set_instance_control(shared, d, rows, 2)
    obs_c3 = graph.observe_object(c)
    obs_d3 = graph.observe_object(d)
    assert obs_c3["data"]["counts"]["vertices"] == 15
    assert obs_d3["data"]["counts"]["vertices"] == 6
    # Restoring the initial instance values restores both counts.
    graph.set_instance_control(shared, c, columns, 3)
    graph.set_instance_control(shared, d, rows, 3)
    obs_c4 = graph.observe_object(c)
    obs_d4 = graph.observe_object(d)
    assert obs_c4["data"]["counts"]["vertices"] == 9 and obs_d4["data"]["counts"]["vertices"] == 9
    assert obs_c4["digest"] == obs_d4["digest"]

    # Shared writes require an explicit shared intent; rejection leaves the tree unchanged.
    revision_before = graph.inspect_graph(shared)["revision"]
    expect_error("scope_forbidden", lambda: intents.check_write_intent(shared, "add_node", allow_shared=False), reason="shared_scope_required")
    assert graph.inspect_graph(shared)["revision"] == revision_before
    intent = intents.check_write_intent(shared, "add_node", allow_shared=True)
    assert intent["shared"] is True and len(intent["instances"]) == 2
    assert {item["object_name"] for item in intent["instances"]} == {"C", "D"}
    assert intent["external_change"] is None

    # A direct bpy write bypassing the API is detected and stales both observations.
    obs_c5 = graph.observe_object(c)
    obs_d5 = graph.observe_object(d)
    tree, tree_ref, _scene = graph.resolve_graph(shared)
    rogue = tree.nodes.new("GeometryNodeMeshGrid")
    sync = intents.sync_external_change(shared)
    assert sync is not None and sync["external_change_detected"] is True
    assert sync["advanced"] is True and sync["target"]["revision"] == tree_ref["revision"] + 1
    assert dependencies.staleness(obs_c5["revisions"], dependencies.dependency_vector(resources.current_ref(c, "object")))["stale"] is True
    assert dependencies.staleness(obs_d5["revisions"], dependencies.dependency_vector(resources.current_ref(d, "object")))["stale"] is True
    assert intents.sync_external_change(shared) is None
    tree.nodes.remove(rogue)
    sync_remove = intents.sync_external_change(shared)
    assert sync_remove is not None and sync_remove["external_change_detected"] is True
    return {"shared_users": 2, "structure_edit_both": True, "external_change_detected": True}


def save_and_reopen():
    reset()
    a = empty_object("SaveA")
    b = empty_object("SaveB")
    shared = graph.create_shared_graph([a, b], name="SaveShared")
    built = build_grid_output(shared)
    graph.set_instance_control(shared, a, built["columns"], 5)
    graph.set_instance_control(shared, b, built["columns"], 2)
    graph.set_instance_control(shared, a, built["rows"], 2)
    before_info = graph.inspect_graph(shared)
    controls_a_before = graph.instance_controls(shared, a)
    controls_b_before = graph.instance_controls(shared, b)
    obs_a_before = graph.observe_object(a)
    obs_b_before = graph.observe_object(b)
    assert len(a.data.vertices) == 0 and len(b.data.vertices) == 0
    assert obs_a_before["data"]["counts"]["vertices"] == 10, obs_a_before["data"]["counts"]
    assert obs_b_before["data"]["counts"]["vertices"] == 6, obs_b_before["data"]["counts"]

    path = Path.cwd() / "gn_graph_ownership.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(path))
    bpy.ops.wm.open_mainfile(filepath=str(path))
    resources.reset_session_cache()

    a2 = bpy.data.objects["SaveA"]
    b2 = bpy.data.objects["SaveB"]
    assert len(a2.data.vertices) == 0 and len(b2.data.vertices) == 0
    modifiers_a = [modifier for modifier in a2.modifiers if modifier.type == "NODES"]
    modifiers_b = [modifier for modifier in b2.modifiers if modifier.type == "NODES"]
    assert len(modifiers_a) == 1 and modifiers_a[0].node_group is not None
    assert len(modifiers_b) == 1 and modifiers_b[0].node_group is not None
    assert modifiers_a[0].node_group is modifiers_b[0].node_group

    reopened = graph.GraphHandle(tree_ref=before_info["tree_ref"])
    after_info = graph.inspect_graph(reopened)
    assert after_info["tree_id"] == before_info["tree_id"]
    assert after_info["tree_name"] == before_info["tree_name"]
    assert [node["handle"] for node in after_info["state"]["nodes"]] == [node["handle"] for node in before_info["state"]["nodes"]]
    assert [node["type"] for node in after_info["state"]["nodes"]] == [node["type"] for node in before_info["state"]["nodes"]]
    assert after_info["fingerprint"] == before_info["fingerprint"]
    assert [(item["identifier"], item["name"], item["socket_type"], item["default"]) for item in after_info["interfaces"]] == [
        (item["identifier"], item["name"], item["socket_type"], item["default"]) for item in before_info["interfaces"]
    ]
    assert graph.instance_controls(reopened, a2) == controls_a_before
    assert graph.instance_controls(reopened, b2) == controls_b_before

    obs_a_after = graph.observe_object(a2)
    obs_b_after = graph.observe_object(b2)
    assert obs_a_after["data"]["counts"] == obs_a_before["data"]["counts"]
    assert obs_a_after["data"]["bounds"] == obs_a_before["data"]["bounds"]
    assert obs_a_after["digest"] == obs_a_before["digest"]
    assert obs_b_after["digest"] == obs_b_before["digest"]

    # Still live and editable after reopening.
    graph.set_instance_control(reopened, a2, built["columns"], 4)
    obs_a_edit = graph.observe_object(a2)
    assert obs_a_edit["data"]["counts"]["vertices"] == 8
    assert len(a2.data.vertices) == 0
    assert {ob.name for ob in bpy.context.scene.objects} == {"SaveA", "SaveB"}
    assert {tree.name for tree in bpy.data.node_groups} == {before_info["tree_name"]}
    return {
        "reopened_vertices": obs_a_after["data"]["counts"]["vertices"],
        "edited_after_reopen": obs_a_edit["data"]["counts"]["vertices"],
        "base_mesh_empty": True,
    }


def main():
    private = private_ownership()
    shared = shared_graph_and_intents()
    reopened = save_and_reopen()
    print("GN_GRAPH_OWNERSHIP_SUMMARY " + json.dumps({"private": private, "shared": shared, "reopened": reopened}, sort_keys=True))


main()
