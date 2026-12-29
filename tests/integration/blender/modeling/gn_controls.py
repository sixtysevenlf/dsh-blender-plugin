"""Real Blender 4.2 semantics for GN interface exposure, seeding and per-instance controls.

Existing modifiers on a shared tree receive explicit initial values the moment a
Float/Int/Vector control is exposed and evaluate immediately. Per-instance values stay
independent while shared structure edits affect both. Interface types and ranges are
queryable. Renaming keeps the persistent identifier, deleting retires the old control
identifier without silently binding a reused bpy id, and disconnecting/reconnecting a
related link neither writes a wrong socket nor loses the control binding.
"""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import dependencies, resources  # noqa: E402
from dsh_blender_runtime.modeling.gn import edit_links, edit_nodes, graph, interface  # noqa: E402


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


def expect_error(code, call, reason=None, **details):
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


def approx(actual, expected, tolerance=1e-5):
    assert abs(actual - expected) <= tolerance, (actual, expected)


def socket_of(g, handle, direction, name=None, socket_id=None):
    sockets = edit_nodes.query_sockets(g, handle, direction=direction)
    if socket_id is not None:
        matches = [sock for sock in sockets if sock["id"] == socket_id]
    else:
        matches = [sock for sock in sockets if sock["name"] == name]
    assert len(matches) == 1, (handle, direction, name, socket_id, sockets)
    return matches[0]


def group_input_output(g, control):
    sockets = graph.node_sockets(g, graph.GROUP_INPUT_HANDLE)["outputs"]
    matches = [sock for sock in sockets if sock["id"] == control["bpy_identifier"]]
    assert len(matches) == 1, (control, sockets)
    return matches[0]["handle"]


def link_control(g, control, node_handle, socket_name):
    source = group_input_output(g, control)
    target = socket_of(g, node_handle, "input", name=socket_name)["handle"]
    return edit_links.connect(g, source, target)


def controls_flow():
    reset()
    a = empty_object("CtlA")
    b = empty_object("CtlB")
    shared = graph.create_shared_graph([a, b], name="ControlsShared")

    grid = edit_nodes.add_node(shared, "GeometryNodeMeshGrid")["handle"]
    setpos = edit_nodes.add_node(shared, "GeometryNodeSetPosition")["handle"]
    output_item = interface.expose_control(shared, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    out_geo = socket_of(shared, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output_item["bpy_identifier"])["handle"]
    grid_mesh = socket_of(shared, grid, "output", socket_id="Mesh")["handle"]
    setpos_in = socket_of(shared, setpos, "input", name="Geometry")["handle"]
    setpos_out = socket_of(shared, setpos, "output", name="Geometry")["handle"]
    edit_links.connect(shared, grid_mesh, setpos_in)
    edit_links.connect(shared, setpos_out, out_geo)

    # Expose Float/Int/Vector controls on the existing instances: explicit seeding + immediate evaluation.
    columns = interface.expose_control(shared, name="Columns", socket_type="NodeSocketInt", default_value=3, min_value=1, max_value=64)
    rows = interface.expose_control(shared, name="Rows", socket_type="NodeSocketInt", default_value=2, min_value=1, max_value=64)
    size = interface.expose_control(shared, name="Size", socket_type="NodeSocketFloat", default_value=1.0, min_value=0.1, max_value=10.0)
    offset = interface.expose_control(shared, name="Offset", socket_type="NodeSocketVector", default_value=(0.0, 0.0, 0.0))
    assert len(columns["seeded"]) == 2 and len(rows["seeded"]) == 2
    assert len(size["seeded"]) == 2 and len(offset["seeded"]) == 2
    link_control(shared, columns, grid, "Vertices X")
    link_control(shared, rows, grid, "Vertices Y")
    link_control(shared, size, grid, "Size X")
    link_control(shared, offset, setpos, "Offset")

    col_id, row_id, size_id, offset_id = columns["identifier"], rows["identifier"], size["identifier"], offset["identifier"]
    expected_initial = {col_id: 3, row_id: 2, size_id: 1.0, offset_id: [0.0, 0.0, 0.0]}
    assert interface.get_controls(shared, a) == expected_initial
    assert interface.get_controls(shared, b) == expected_initial
    modifiers_a = [modifier for modifier in a.modifiers if modifier.type == "NODES"]
    assert modifiers_a[0][columns["bpy_identifier"]] == 3
    assert modifiers_a[0][rows["bpy_identifier"]] == 2
    approx(modifiers_a[0][size["bpy_identifier"]], 1.0)
    assert [float(value) for value in modifiers_a[0][offset["bpy_identifier"]]] == [0.0, 0.0, 0.0]

    obs_a0 = graph.observe_object(a)
    obs_b0 = graph.observe_object(b)
    assert obs_a0["data"]["counts"]["vertices"] == 6
    assert obs_b0["data"]["counts"]["vertices"] == 6
    approx(obs_a0["data"]["bounds"]["size"][0], 1.0)
    approx(obs_a0["data"]["bounds"]["size"][1], 1.0)
    assert obs_a0["digest"] == obs_b0["digest"]

    # Per-instance values differ without affecting the other instance.
    interface.set_control(shared, a, col_id, 5)
    interface.set_control(shared, a, offset_id, (0.0, 0.0, 2.0))
    obs_a1 = graph.observe_object(a)
    obs_b1 = graph.observe_object(b)
    assert obs_a1["data"]["counts"]["vertices"] == 10
    assert obs_b1["data"]["counts"]["vertices"] == 6
    assert obs_b1["digest"] == obs_b0["digest"]
    approx(obs_a1["data"]["bounds"]["min"][2], 2.0)
    approx(obs_a1["data"]["bounds"]["max"][2], 2.0)
    approx(obs_b1["data"]["bounds"]["min"][2], 0.0)
    assert dependencies.staleness(obs_b0["revisions"], obs_b1["revisions"])["stale"] is False

    interface.set_control(shared, b, col_id, 4)
    interface.set_control(shared, b, size_id, 2.0)
    obs_a2 = graph.observe_object(a)
    obs_b2 = graph.observe_object(b)
    assert obs_a2["data"]["counts"]["vertices"] == 10
    assert obs_b2["data"]["counts"]["vertices"] == 8
    approx(obs_a2["data"]["bounds"]["size"][0], 1.0)
    approx(obs_b2["data"]["bounds"]["size"][0], 2.0)
    assert interface.get_controls(shared, a)[size_id] == 1.0
    assert interface.get_controls(shared, b)[size_id] == 2.0

    # Restoring initial instance values returns both to the original evaluation.
    interface.set_control(shared, a, col_id, 3)
    interface.set_control(shared, a, offset_id, (0.0, 0.0, 0.0))
    interface.set_control(shared, b, col_id, 3)
    interface.set_control(shared, b, size_id, 1.0)
    obs_a3 = graph.observe_object(a)
    obs_b3 = graph.observe_object(b)
    assert obs_a3["digest"] == obs_a0["digest"]
    assert obs_b3["digest"] == obs_b0["digest"]

    # Interface types and ranges are queryable.
    described = {item["name"]: item for item in interface.describe_controls(shared)}
    assert described["Geometry"]["in_out"] == "OUTPUT" and described["Geometry"]["type"] == "GEOMETRY"
    assert described["Columns"]["type"] == "INT" and described["Columns"]["min"] == 1 and described["Columns"]["max"] == 64
    assert described["Columns"]["default"] == 3 and described["Columns"]["identifier"] == col_id
    assert described["Size"]["type"] == "FLOAT" and described["Size"]["min"] == 0.1 and described["Size"]["max"] == 10.0
    assert described["Offset"]["type"] == "VECTOR" and described["Offset"]["min"] is None and described["Offset"]["max"] is None
    assert described["Offset"]["default"] == [0.0, 0.0, 0.0]

    # Shared structure edit affects both instances while their controls stay independent.
    transform = edit_nodes.add_node(shared, "GeometryNodeTransform")["handle"]
    transform_geo_in = socket_of(shared, transform, "input", name="Geometry")["handle"]
    transform_geo_out = socket_of(shared, transform, "output", name="Geometry")["handle"]
    edit_links.disconnect(shared, grid_mesh, setpos_in)
    edit_links.connect(shared, grid_mesh, transform_geo_in)
    edit_links.connect(shared, transform_geo_out, setpos_in)
    edit_nodes.set_socket_default(shared, transform, "input", socket_of(shared, transform, "input", name="Translation")["id"], (0.0, 0.0, 1.0))
    obs_a4 = graph.observe_object(a)
    obs_b4 = graph.observe_object(b)
    approx(obs_a4["data"]["bounds"]["min"][2], 1.0)
    approx(obs_b4["data"]["bounds"]["min"][2], 1.0)
    assert obs_a4["digest"] == obs_b4["digest"]
    assert dependencies.staleness(obs_a3["revisions"], obs_a4["revisions"])["stale"] is True
    assert dependencies.staleness(obs_b3["revisions"], obs_b4["revisions"])["stale"] is True
    interface.set_control(shared, a, col_id, 5)
    obs_a5 = graph.observe_object(a)
    obs_b5 = graph.observe_object(b)
    assert obs_a5["data"]["counts"]["vertices"] == 10 and obs_b5["data"]["counts"]["vertices"] == 6
    interface.set_control(shared, a, col_id, 3)

    # Rename keeps the persistent identifier and never resolves the old display name.
    renamed = interface.rename_control(shared, col_id, "Count")
    assert renamed["identifier"] == col_id and renamed["name"] == "Count"
    assert interface.control_descriptor(shared, col_id)["name"] == "Count"
    names = {item["name"] for item in interface.describe_controls(shared)}
    assert "Columns" not in names and "Count" in names
    expect_error("modeling_resource_missing", lambda: interface.set_control(shared, a, "Columns", 4), reason="unknown_identifier")
    interface.set_control(shared, a, col_id, 4)
    assert graph.observe_object(a)["data"]["counts"]["vertices"] == 8

    # Deleting an interface retires its control identifier and removes stored values everywhere.
    removed = interface.remove_control(shared, row_id)
    assert removed["removed"] == row_id and len(removed["affected"]) == 2
    assert row_id not in interface.get_controls(shared, a) and row_id not in interface.get_controls(shared, b)
    expect_error("modeling_resource_missing", lambda: interface.set_control(shared, a, row_id, 3), reason="stale_identifier")
    # Rows was removed -> Grid Vertices Y falls back to its own default 3.
    assert graph.observe_object(a)["data"]["counts"]["vertices"] == 12
    assert graph.observe_object(b)["data"]["counts"]["vertices"] == 9

    # Re-exposing an equivalent control never reuses the retired identifier or silently applies old values.
    new_rows = interface.expose_control(shared, name="NewRows", socket_type="NodeSocketInt", default_value=2, min_value=1, max_value=64)
    assert new_rows["identifier"] != row_id
    assert len(new_rows["seeded"]) == 2
    assert interface.get_controls(shared, a)[new_rows["identifier"]] == 2
    assert row_id not in interface.get_controls(shared, a)
    expect_error("modeling_resource_missing", lambda: interface.set_control(shared, a, row_id, 3), reason="stale_identifier")
    link_control(shared, new_rows, grid, "Vertices Y")
    assert graph.observe_object(a)["data"]["counts"]["vertices"] == 8
    assert graph.observe_object(b)["data"]["counts"]["vertices"] == 6

    # Disconnecting a related link makes the control inert without touching a wrong socket;
    # reconnecting the same link restores the binding.
    size_out_handle = group_input_output(shared, size)
    size_x_handle = socket_of(shared, grid, "input", name="Size X")["handle"]
    obs_a6 = graph.observe_object(a)
    edit_links.disconnect(shared, size_out_handle, size_x_handle)
    interface.set_control(shared, a, size_id, 4.0)
    obs_a7 = graph.observe_object(a)
    approx(obs_a7["data"]["bounds"]["size"][0], 1.0)
    assert dependencies.staleness(obs_a6["revisions"], obs_a7["revisions"])["stale"] is True
    edit_links.connect(shared, size_out_handle, size_x_handle)
    obs_a8 = graph.observe_object(a)
    approx(obs_a8["data"]["bounds"]["size"][0], 4.0)
    interface.set_control(shared, b, size_id, 2.0)
    approx(graph.observe_object(b)["data"]["bounds"]["size"][0], 2.0)
    assert interface.get_controls(shared, a)[size_id] == 4.0
    return {
        "exposed_controls": [item["name"] for item in interface.describe_controls(shared)],
        "independent_instances": True,
        "rename_delete_relink": True,
    }


def main():
    summary = controls_flow()
    print("GN_CONTROLS_SUMMARY " + json.dumps(summary, sort_keys=True))


main()
