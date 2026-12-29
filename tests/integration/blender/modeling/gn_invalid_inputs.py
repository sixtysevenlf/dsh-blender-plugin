"""Real Blender 4.2 semantics for invalid GN writes: field errors, no partial state, legal boundaries.

Type errors, non-finite numbers, negative rows/columns, out-of-range enum values and
missing dependencies all raise field-structured errors and leave graph fingerprint,
revisions and evaluated geometry unchanged. Positive minimum grid counts and explicit
zero amplitude pass; Columns=-3 style inputs never return ok:true with empty geometry.
"""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.gn import edit_controls, edit_links, edit_nodes, graph, interface  # noqa: E402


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


def expect_error(code, call, input_name=None, reason=None, **details):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        if input_name is not None:
            assert error.details.get("input") == input_name, error.details
        if reason is not None:
            assert error.details.get("reason") == reason, error.details
        for key, expected in details.items():
            assert error.details.get(key) == expected, (key, error.details)
        return error
    raise AssertionError("expected ModelingError %s" % code)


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
    return next(sock["handle"] for sock in sockets if sock["id"] == control["bpy_identifier"])


def approx(actual, expected, tolerance=1e-5):
    assert abs(actual - expected) <= tolerance, (actual, expected)


def snapshot(g, ob):
    info = graph.inspect_graph(g)
    obs = graph.observe_object(ob)
    return {
        "fingerprint": info["fingerprint"],
        "revision": info["revision"],
        "digest": obs["digest"],
        "counts": obs["data"]["counts"],
        "bounds": obs["data"]["bounds"],
    }


def invalid_flow():
    reset()
    ob = empty_object("ValidObj")
    orphan = empty_object("OrphanObj")
    g = graph.create_private_graph(ob)
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    grid_free = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    math = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY"})["handle"]
    output_item = interface.expose_control(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    out_geo = socket_of(g, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output_item["bpy_identifier"])["handle"]
    grid_mesh = socket_of(g, grid, "output", socket_id="Mesh")["handle"]
    edit_links.connect(g, grid_mesh, out_geo)

    columns = interface.expose_control(g, name="Columns", socket_type="NodeSocketInt", default_value=3, min_value=1, max_value=64)
    rows = interface.expose_control(g, name="Rows", socket_type="NodeSocketInt", default_value=2, min_value=1, max_value=64)
    amplitude = interface.expose_control(g, name="Amplitude", socket_type="NodeSocketFloat", default_value=0.5, min_value=0.0, max_value=10.0)
    edit_links.connect(g, group_input_output(g, columns), socket_of(g, grid, "input", name="Vertices X")["handle"])
    edit_links.connect(g, group_input_output(g, rows), socket_of(g, grid, "input", name="Vertices Y")["handle"])
    edit_links.connect(g, group_input_output(g, amplitude), socket_of(g, grid, "input", name="Size X")["handle"])
    col_id, row_id, amp_id = columns["identifier"], rows["identifier"], amplitude["identifier"]
    free_size_y_id = socket_of(g, grid_free, "input", name="Size Y")["id"]
    free_vx_id = socket_of(g, grid_free, "input", name="Vertices X")["id"]
    free_vy_id = socket_of(g, grid_free, "input", name="Vertices Y")["id"]

    before = snapshot(g, ob)
    assert before["counts"]["vertices"] == 6
    approx(before["bounds"]["size"][0], 0.5)
    approx(before["bounds"]["size"][1], 1.0)

    # Type errors.
    err = expect_error("invalid_type", lambda: edit_controls.set_control(g, ob, col_id, "three"), input_name="Columns", expected="integer")
    assert err.details["value"] == "three"
    expect_error("invalid_type", lambda: edit_controls.set_socket_default(g, grid_free, "input", free_size_y_id, "wide"), input_name="Size Y", expected="finite number")
    expect_error("invalid_type", lambda: edit_controls.set_node_prop(g, math, "operation", 123), input_name="operation", expected="string")
    # Non-finite numbers.
    for bad in (float("nan"), float("inf"), float("-inf")):
        expect_error("non_finite", lambda v=bad: edit_controls.set_control(g, ob, amp_id, v), input_name="Amplitude")
    expect_error("non_finite", lambda: edit_controls.set_socket_default(g, grid_free, "input", free_size_y_id, float("nan")), input_name="Size Y")
    expect_error("non_finite", lambda: edit_controls.set_control(g, ob, col_id, float("nan")), input_name="Columns")
    # Negative / zero rows and columns (never silently empty geometry).
    for bad in (-3, 0):
        err = expect_error("out_of_range", lambda v=bad: edit_controls.set_control(g, ob, col_id, v), input_name="Columns")
        assert err.details["domain"]["minimum"] == 1
        err = expect_error("out_of_range", lambda v=bad: edit_controls.set_control(g, ob, row_id, v), input_name="Rows")
        assert err.details["domain"]["minimum"] == 1
        err = expect_error("out_of_range", lambda v=bad: edit_controls.set_socket_default(g, grid_free, "input", free_vx_id, v), input_name="Vertices X")
        assert err.details["domain"]["minimum"] == 1
        expect_error("out_of_range", lambda v=bad: edit_controls.set_socket_default(g, grid_free, "input", free_vy_id, v), input_name="Vertices Y")
    # Enum out of range.
    err = expect_error("invalid_enum", lambda: edit_controls.set_node_prop(g, math, "operation", "NOT_A_REAL_OP"), input_name="operation")
    assert "MULTIPLY" in err.details["domain"] and "SINE" in err.details["domain"]
    # Missing dependency (object without an instance of this graph).
    err = expect_error("missing_dependency", lambda: edit_controls.set_control(g, orphan, col_id, 2), input_name="instance", reason="missing_dependency")
    assert err.details["dependency"] == "modifier_instance"
    expect_error("modeling_resource_missing", lambda: edit_controls.set_node_prop(g, "n-missing", "operation", "ADD"), reason="unknown_handle")

    # Every rejection left graph fingerprint, revision and evaluation untouched.
    assert snapshot(g, ob) == before
    assert interface.get_controls(g, ob)[col_id] == 3

    # Atomic batch: a later invalid write leaves earlier valid writes unapplied.
    batch_before = snapshot(g, ob)
    err = expect_error(
        "out_of_range",
        lambda: edit_controls.apply_writes(
            g,
            [
                {"kind": "control", "object": ob, "identifier": col_id, "value": 4},
                {"kind": "control", "object": ob, "identifier": row_id, "value": -2},
            ],
        ),
        input_name="writes[1].Rows",
    )
    assert err.details["domain"]["minimum"] == 1
    assert snapshot(g, ob) == batch_before
    assert interface.get_controls(g, ob)[col_id] == 3
    expect_error(
        "missing_dependency",
        lambda: edit_controls.apply_writes(
            g,
            [
                {"kind": "control", "object": ob, "identifier": col_id, "value": 4},
                {"kind": "control", "object": orphan, "identifier": col_id, "value": 2},
            ],
        ),
        input_name="writes[1].instance",
        reason="missing_dependency",
    )
    assert snapshot(g, ob) == batch_before

    # Legal boundaries: positive minimum grid and explicit zero amplitude pass.
    edit_controls.set_control(g, ob, col_id, 1)
    edit_controls.set_control(g, ob, row_id, 1)
    obs_min = graph.observe_object(ob)
    assert obs_min["data"]["counts"]["vertices"] == 1
    assert obs_min["data"]["empty"] is False
    edit_controls.set_control(g, ob, col_id, 3)
    edit_controls.set_control(g, ob, row_id, 2)
    edit_controls.set_control(g, ob, amp_id, 0.0)
    obs_zero = graph.observe_object(ob)
    assert obs_zero["data"]["counts"]["vertices"] == 6
    approx(obs_zero["data"]["bounds"]["size"][0], 0.0)
    assert interface.get_controls(g, ob)[amp_id] == 0.0
    # Restore non-zero amplitude and verify the real geometry comes back.
    edit_controls.set_control(g, ob, amp_id, 0.5)
    assert graph.observe_object(ob)["digest"] == before["digest"]

    # Valid atomic batch applies all writes together.
    result = edit_controls.apply_writes(
        g,
        [
            {"kind": "control", "object": ob, "identifier": col_id, "value": 4},
            {"kind": "control", "object": ob, "identifier": amp_id, "value": 0.0},
            {"kind": "node_prop", "node": math, "prop": "operation", "value": "ADD"},
        ],
    )
    assert result["applied"] == 3
    obs_batch = graph.observe_object(ob)
    assert obs_batch["data"]["counts"]["vertices"] == 8
    approx(obs_batch["data"]["bounds"]["size"][0], 0.0)
    assert edit_nodes.query_node(g, math)["props"]["operation"] == "ADD"
    assert interface.get_controls(g, ob)[col_id] == 4 and interface.get_controls(g, ob)[amp_id] == 0.0
    assert snapshot(g, ob)["fingerprint"] != before["fingerprint"]
    return {
        "rejections_preserved_state": True,
        "min_grid_vertices": obs_min["data"]["counts"]["vertices"],
        "zero_amplitude_accepted": True,
        "batch_applied": result["applied"],
    }


def main():
    summary = invalid_flow()
    print("GN_INVALID_INPUTS_SUMMARY " + json.dumps(summary, sort_keys=True))


main()
