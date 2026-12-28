"""Real Blender 4.2 semantics for incremental GN node edits and duplicate-name sockets.

Existing bpy nodes are edited in place (never rebuilt): stable handles address Grid,
InstanceOnPoints and Math sockets, the two same-name Math Value inputs connect to
different sources and evaluate per operation, unlinked built-in properties and socket
defaults apply, deleting nodes or changing operation invalidates old handles with no
dangling links, and invalid values or unknown handles leave graph, revision and
evaluation unchanged.
"""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import dependencies, resources  # noqa: E402
from dsh_blender_runtime.modeling.gn import edit_nodes, graph  # noqa: E402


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


def expect_modeling_error(code, call, reason=None, **details):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        if reason is not None:
            assert error.details.get("reason") == reason, error.details
        for key, expected in details.items():
            assert error.details.get(key) == expected, (key, error.details)
        return error
    raise AssertionError("expected ModelingError %s" % code)


def socket_by_name(g, handle, direction, name):
    sockets = edit_nodes.query_sockets(g, handle, direction=direction)
    matches = [sock for sock in sockets if sock["name"] == name]
    assert len(matches) == 1, (name, sockets)
    return matches[0]


def approx(actual, expected, tolerance=1e-5):
    assert abs(actual - expected) <= tolerance, (actual, expected)


def build_graph(g):
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    ico = edit_nodes.add_node(g, "GeometryNodeMeshIcoSphere")["handle"]
    instances = edit_nodes.add_node(g, "GeometryNodeInstanceOnPoints")["handle"]
    math = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY"})["handle"]
    output_item = graph.add_interface_item(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    control_a = graph.add_interface_item(g, name="A", in_out="INPUT", socket_type="NodeSocketFloat", default_value=2.0)
    control_b = graph.add_interface_item(g, name="B", in_out="INPUT", socket_type="NodeSocketFloat", default_value=3.0)
    return {"grid": grid, "ico": ico, "instances": instances, "math": math, "output": output_item, "a": control_a, "b": control_b}


def node_edit_flow():
    reset()
    ob = empty_object("EditObj")
    g = graph.create_private_graph(ob)
    built = build_graph(g)
    grid, ico, instances, math = built["grid"], built["ico"], built["instances"], built["math"]

    grid_node = edit_nodes.resolve_node(g, grid)
    grid_pointer = grid_node.as_pointer()
    grid_name = grid_node.name

    # Stable socket handles expose every input/output identifier, including duplicate names.
    grid_sockets = edit_nodes.query_node(g, grid)
    grid_ids = [sock["id"] for sock in grid_sockets["inputs"]]
    grid_names = [sock["name"] for sock in grid_sockets["inputs"]]
    assert len(grid_ids) == len(set(grid_ids)) == 4
    assert set(grid_names) >= {"Vertices X", "Vertices Y", "Size X", "Size Y"}
    assert all(sock["id"] for sock in grid_sockets["inputs"])
    assert all(sock["handle"] == edit_nodes.socket_address(grid, "input", sock["id"]) for sock in grid_sockets["inputs"])
    assert grid_sockets["outputs"][0]["id"] == "Mesh"
    assert grid_sockets["outputs"][0]["handle"] == edit_nodes.socket_address(grid, "output", "Mesh")

    instance_sockets = edit_nodes.query_node(g, instances)
    assert {"Points", "Instance"} <= {sock["name"] for sock in instance_sockets["inputs"]}
    assert instance_sockets["outputs"][0]["name"] == "Instances"
    math_sockets = edit_nodes.query_node(g, math)
    values = [sock for sock in math_sockets["inputs"] if sock["name"] == "Value"][:2]
    assert len(values) == 2 and values[0]["id"] != values[1]["id"], [(s["id"], s["name"], s["kind"]) for s in math_sockets["inputs"]]
    assert values[0]["handle"] != values[1]["handle"]
    assert math_sockets["outputs"][0]["id"] == "Value"

    # Adding more nodes never rebuilds existing bpy nodes in place.
    assert edit_nodes.resolve_node(g, grid).as_pointer() == grid_pointer
    assert edit_nodes.resolve_node(g, grid).name == grid_name

    # Wire: Grid -> Group Output Geometry; Grid Size X driven by Math(A, B).
    out_sockets = graph.node_sockets(g, graph.GROUP_OUTPUT_HANDLE)
    out_geo = next(sock["handle"] for sock in out_sockets["inputs"] if sock["id"] == built["output"]["bpy_identifier"])
    graph.connect(g, grid_sockets["outputs"][0]["handle"], out_geo)
    group_input = graph.node_sockets(g, graph.GROUP_INPUT_HANDLE)
    a_out = next(sock["handle"] for sock in group_input["outputs"] if sock["id"] == built["a"]["bpy_identifier"])
    b_out = next(sock["handle"] for sock in group_input["outputs"] if sock["id"] == built["b"]["bpy_identifier"])
    graph.connect(g, a_out, values[0]["handle"])
    graph.connect(g, b_out, values[1]["handle"])
    math_out = edit_nodes.query_node(g, math)["outputs"][0]["handle"]
    size_x = socket_by_name(g, grid, "input", "Size X")["handle"]
    graph.connect(g, math_out, size_x)
    assert edit_nodes.resolve_node(g, grid).as_pointer() == grid_pointer

    # MULTIPLY 2*3=6; DIVIDE 6/2=3 proves both same-name inputs are addressed distinctly.
    base_obs = graph.observe_object(ob)
    base_size_x = base_obs["data"]["bounds"]["size"][0]
    approx(base_size_x, 6.0)
    graph.set_instance_control(g, ob, built["a"]["identifier"], 6.0)
    graph.set_instance_control(g, ob, built["b"]["identifier"], 2.0)
    edit_nodes.set_node_prop(g, math, "operation", "DIVIDE")
    divide_obs = graph.observe_object(ob)
    approx(divide_obs["data"]["bounds"]["size"][0], 3.0)
    assert edit_nodes.query_node(g, math)["props"]["operation"] == "DIVIDE"
    # Swap which source feeds the first vs second Value socket.
    graph.disconnect(g, a_out, values[0]["handle"])
    graph.disconnect(g, b_out, values[1]["handle"])
    graph.connect(g, a_out, values[1]["handle"])
    graph.connect(g, b_out, values[0]["handle"])
    swapped_obs = graph.observe_object(ob)
    approx(swapped_obs["data"]["bounds"]["size"][0], 2.0 / 6.0)
    assert edit_nodes.resolve_node(g, grid).as_pointer() == grid_pointer

    # Setting an unlinked built-in socket default changes real evaluation.
    size_y_before = graph.observe_object(ob)["data"]["bounds"]["size"][1]
    size_y = socket_by_name(g, grid, "input", "Size Y")
    edit_nodes.set_socket_default(g, grid, "input", size_y["id"], 2.0)
    size_y_after = graph.observe_object(ob)["data"]["bounds"]["size"][1]
    approx(size_y_after, size_y_before * 2.0)
    assert socket_by_name(g, grid, "input", "Size Y")["default"] == 2.0

    # InstanceOnPoints + IcoSphere stay present and editable with stable handles.
    ico_mesh = edit_nodes.query_node(g, ico)["outputs"][0]["handle"]
    graph.connect(g, ico_mesh, socket_by_name(g, instances, "input", "Instance")["handle"])

    # Removing a node retires its handles with no dangling links.
    temp = edit_nodes.add_node(g, "GeometryNodeMeshLine")["handle"]
    temp_socket = edit_nodes.query_node(g, temp)["outputs"][0]["handle"]
    temp_node = edit_nodes.resolve_node(g, temp)
    assert temp_node.name
    edit_nodes.remove_node(g, temp)
    expect_modeling_error("modeling_resource_missing", lambda: edit_nodes.query_node(g, temp), reason="stale_handle")
    expect_modeling_error("modeling_resource_missing", lambda: edit_nodes.resolve_node(g, temp), reason="stale_handle")
    expect_modeling_error("modeling_resource_missing", lambda: graph.connect(g, temp_socket, out_geo), reason="stale_handle")
    state = graph.inspect_graph(g)["state"]
    live_handles = {node["handle"] for node in state["nodes"]}
    for link in state["links"]:
        assert link["from"][0] in live_handles and link["to"][0] in live_handles, link
    # The required output node cannot be removed.
    expect_modeling_error("invalid_params", lambda: edit_nodes.remove_node(g, graph.GROUP_OUTPUT_HANDLE), reason="output_node_required")

    # Changing operation stales old evaluation; vanished socket handles fail and no link dangles.
    math2 = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY_ADD"})["handle"]
    before_change = edit_nodes.query_node(g, math2)
    before_handles = {sock["handle"] for sock in before_change["inputs"] + before_change["outputs"]}
    before_change_obs = graph.observe_object(ob)
    math2_output = before_change["outputs"][0]["handle"]
    graph.connect(g, math2_output, socket_by_name(g, grid, "input", "Size Y")["handle"])
    edit_nodes.set_node_prop(g, math2, "operation", "SINE")
    after_change = edit_nodes.query_node(g, math2)
    after_handles = {sock["handle"] for sock in after_change["inputs"] + after_change["outputs"]}
    vanished = sorted(before_handles - after_handles)
    for address in vanished:
        _node_handle, vanished_direction, vanished_id = edit_nodes.parse_socket_address(address)
        if vanished_direction == "input":
            expect_modeling_error("invalid_params", lambda sid=vanished_id: edit_nodes.set_socket_default(g, math2, "input", sid, 1.0), reason="unknown_socket")
        else:
            expect_modeling_error("invalid_params", lambda addr=address: graph.connect(g, addr, out_geo), reason="unknown_socket")
    state = graph.inspect_graph(g)["state"]
    live_sockets = set()
    for node_state in state["nodes"]:
        for direction, key in (("input", "inputs"), ("output", "outputs")):
            for sock in node_state[key]:
                live_sockets.add(edit_nodes.socket_address(node_state["handle"], direction, sock["id"]))
    for link in state["links"]:
        assert edit_nodes.socket_address(link["from"][0], "output", link["from"][1]) in live_sockets, link
        assert edit_nodes.socket_address(link["to"][0], "input", link["to"][1]) in live_sockets, link
    assert dependencies.staleness(before_change_obs["revisions"], graph.observe_object(ob)["revisions"])["stale"] is True
    assert after_change["props"]["operation"] == "SINE"

    # Invalid types, linked defaults and unknown handles reject with no partial write.
    before_info = graph.inspect_graph(g)
    before_obs = graph.observe_object(ob)
    vertices_x_id = socket_by_name(g, grid, "input", "Vertices X")["id"]
    expect_modeling_error("invalid_enum", lambda: edit_nodes.set_node_prop(g, math, "operation", "NOT_AN_OP"), input="operation")
    expect_modeling_error("invalid_type", lambda: edit_nodes.set_node_prop(g, math, "operation", 123), input="operation")
    expect_modeling_error("invalid_type", lambda: edit_nodes.set_socket_default(g, grid, "input", vertices_x_id, "wide"))
    expect_modeling_error("non_finite", lambda: edit_nodes.set_socket_default(g, grid, "input", vertices_x_id, float("nan")))
    expect_modeling_error("input_is_linked", lambda: edit_nodes.set_socket_default(g, grid, "input", socket_by_name(g, grid, "input", "Size X")["id"], 1.0))
    expect_modeling_error("modeling_resource_missing", lambda: edit_nodes.set_node_prop(g, "n-missing", "operation", "ADD"), reason="unknown_handle")
    expect_modeling_error("modeling_resource_missing", lambda: edit_nodes.set_socket_default(g, "n-missing", "input", "Value", 1.0), reason="unknown_handle")
    expect_modeling_error("modeling_resource_missing", lambda: edit_nodes.remove_node(g, "n-missing"), reason="unknown_handle")
    expect_modeling_error("invalid_params", lambda: edit_nodes.set_node_prop(g, math, "not_a_property", 1), reason="unknown_node_property")
    after_info = graph.inspect_graph(g)
    after_obs = graph.observe_object(ob)
    assert after_info["fingerprint"] == before_info["fingerprint"]
    assert after_info["revision"] == before_info["revision"]
    assert after_obs["digest"] == before_obs["digest"]
    assert edit_nodes.resolve_node(g, grid).as_pointer() == grid_pointer
    return {
        "grid_sockets": len(grid_sockets["inputs"]),
        "duplicate_value_inputs": 2,
        "multiply_divide_swapped": True,
        "vanished_sockets_after_operation_change": vanished,
        "unchanged_after_reject": True,
    }


def main():
    summary = node_edit_flow()
    print("GN_NODE_EDIT_SUMMARY " + json.dumps(summary, sort_keys=True))


main()
