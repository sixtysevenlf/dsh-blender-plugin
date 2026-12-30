"""Real Blender 4.2 RippleStudy invalidation and numeric verification fixture.

Builds an editable z = A * sin(F * (x + y)) graph on a Grid and independently checks
evaluated mesh vertices against the formula (max absolute error <= 1e-5). Each edit
kind (unconnected Ico property, exposed instance value, graph connection, upstream
node operation, grid columns/rows/span) must stale the previous observation and make
the next observation read the real new geometry without a caller-side hidden refresh.
Zero amplitude zeroes z bounds and restoring returns the prior digest; failed atomic
batches leave no half-visible state.
"""

import json
import math
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.gn import edit_controls, edit_links, edit_nodes, evaluate, graph, interface  # noqa: E402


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


def independent_vertices(ob):
    """Traverse the evaluated mesh independently of the observation/report helpers."""
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    ob_eval = ob.evaluated_get(depsgraph)
    mesh = ob_eval.to_mesh()
    assert mesh is not None
    try:
        matrix = ob.matrix_world
        vertices = [tuple(matrix @ vertex.co) for vertex in mesh.vertices]
        return vertices, len(mesh.edges), len(mesh.polygons)
    finally:
        ob_eval.to_mesh_clear()


def formula_error(vertices, amplitude, frequency, y_sign=1.0):
    if not vertices:
        return 0.0
    return max(abs(z - amplitude * math.sin(frequency * (x + y_sign * y))) for x, y, z in vertices)


def bounds_of(vertices):
    xs = [v[0] for v in vertices]
    ys = [v[1] for v in vertices]
    zs = [v[2] for v in vertices]
    return {
        "min": [min(xs), min(ys), min(zs)],
        "max": [max(xs), max(ys), max(zs)],
        "size": [max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)],
    }


def assert_consistent(result):
    obs = result["observation"]
    vertices = obs["data"]["vertices"]
    assert obs["data"]["counts"]["vertices"] == len(vertices)
    assert obs["data"]["counts"]["edges"] == len(obs["data"]["edges"])
    assert obs["data"]["counts"]["faces"] == len(obs["data"]["faces"])
    expected_bounds = bounds_of(vertices)
    for key in ("min", "max", "size"):
        for axis in range(3):
            approx(obs["data"]["bounds"][key][axis], expected_bounds[key][axis], 1e-9)
    return vertices


def check_ripple(result, ob, amplitude, frequency, y_sign=1.0):
    obs = result["observation"]
    vertices, _edges, _faces = independent_vertices(ob)
    assert len(vertices) == obs["data"]["counts"]["vertices"] == len(obs["data"]["vertices"])
    error = formula_error(vertices, amplitude, frequency, y_sign)
    assert error <= evaluate.RIPPLE_THRESHOLD, (error, amplitude, frequency, y_sign)
    if y_sign == 1.0:
        report = evaluate.ripple_report(obs, amplitude=amplitude, frequency=frequency)
        assert report["within_threshold"] is True
        assert report["threshold"] == 1e-5
        assert report["vertex_count"] == len(vertices)
        approx(report["max_abs_error"], error, 1e-9)
    assert_consistent(result)
    return error


def build_ripple_study(g):
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    setpos = edit_nodes.add_node(g, "GeometryNodeSetPosition")["handle"]
    position = edit_nodes.add_node(g, "GeometryNodeInputPosition")["handle"]
    separate = edit_nodes.add_node(g, "ShaderNodeSeparateXYZ")["handle"]
    add = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "ADD"})["handle"]
    mul_f = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY"})["handle"]
    sine = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "SINE"})["handle"]
    mul_a = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY"})["handle"]
    combine = edit_nodes.add_node(g, "ShaderNodeCombineXYZ")["handle"]
    ico = edit_nodes.add_node(g, "GeometryNodeMeshIcoSphere")["handle"]
    output = interface.expose_control(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    columns = interface.expose_control(g, name="Columns", socket_type="NodeSocketInt", default_value=4, min_value=1, max_value=64)
    rows = interface.expose_control(g, name="Rows", socket_type="NodeSocketInt", default_value=3, min_value=1, max_value=64)
    span = interface.expose_control(g, name="Span", socket_type="NodeSocketFloat", default_value=2.0, min_value=0.01, max_value=100.0)
    amplitude = interface.expose_control(g, name="Amplitude", socket_type="NodeSocketFloat", default_value=0.5, min_value=0.0, max_value=10.0)
    frequency = interface.expose_control(g, name="Frequency", socket_type="NodeSocketFloat", default_value=1.0, min_value=0.0, max_value=100.0)

    grid_mesh = socket_of(g, grid, "output", socket_id="Mesh")["handle"]
    setpos_geo_in = socket_of(g, setpos, "input", name="Geometry")["handle"]
    setpos_geo_out = socket_of(g, setpos, "output", name="Geometry")["handle"]
    out_geo = socket_of(g, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output["bpy_identifier"])["handle"]
    edit_links.connect(g, grid_mesh, setpos_geo_in)
    edit_links.connect(g, setpos_geo_out, out_geo)
    edit_links.connect(g, socket_of(g, position, "output", name="Position")["handle"], socket_of(g, separate, "input", name="Vector")["handle"])
    edit_links.connect(g, socket_of(g, separate, "output", name="X")["handle"], socket_of(g, add, "input", socket_id="Value")["handle"])
    edit_links.connect(g, socket_of(g, separate, "output", name="Y")["handle"], socket_of(g, add, "input", socket_id="Value_001")["handle"])
    edit_links.connect(g, socket_of(g, add, "output", socket_id="Value")["handle"], socket_of(g, mul_f, "input", socket_id="Value")["handle"])
    edit_links.connect(g, group_input_output(g, frequency), socket_of(g, mul_f, "input", socket_id="Value_001")["handle"])
    edit_links.connect(g, socket_of(g, mul_f, "output", socket_id="Value")["handle"], socket_of(g, sine, "input", socket_id="Value")["handle"])
    edit_links.connect(g, socket_of(g, sine, "output", socket_id="Value")["handle"], socket_of(g, mul_a, "input", socket_id="Value")["handle"])
    edit_links.connect(g, group_input_output(g, amplitude), socket_of(g, mul_a, "input", socket_id="Value_001")["handle"])
    edit_links.connect(g, socket_of(g, mul_a, "output", socket_id="Value")["handle"], socket_of(g, combine, "input", name="Z")["handle"])
    edit_links.connect(g, socket_of(g, combine, "output", name="Vector")["handle"], socket_of(g, setpos, "input", name="Offset")["handle"])
    edit_links.connect(g, group_input_output(g, columns), socket_of(g, grid, "input", name="Vertices X")["handle"])
    edit_links.connect(g, group_input_output(g, rows), socket_of(g, grid, "input", name="Vertices Y")["handle"])
    edit_links.connect(g, group_input_output(g, span), socket_of(g, grid, "input", name="Size X")["handle"])
    edit_links.connect(g, group_input_output(g, span), socket_of(g, grid, "input", name="Size Y")["handle"])
    return {
        "grid": grid,
        "setpos": setpos,
        "add": add,
        "sine": sine,
        "mul_a": mul_a,
        "combine": combine,
        "ico": ico,
        "columns": columns["identifier"],
        "rows": rows["identifier"],
        "span": span["identifier"],
        "amplitude": amplitude["identifier"],
        "frequency": frequency["identifier"],
        "sine_to_mul": (socket_of(g, sine, "output", socket_id="Value")["handle"], socket_of(g, mul_a, "input", socket_id="Value")["handle"]),
    }


def ripple_flow():
    reset()
    ob = empty_object("RippleObj")
    g = graph.create_private_graph(ob, name="RippleStudy")
    built = build_ripple_study(g)
    amp_id, freq_id = built["amplitude"], built["frequency"]

    r0 = evaluate.evaluate(g, ob)
    err0 = check_ripple(r0, ob, 0.5, 1.0)
    obs0 = r0["observation"]
    assert obs0["data"]["counts"]["vertices"] == 12
    assert obs0["data"]["counts"]["edges"] == 17
    assert obs0["data"]["counts"]["faces"] == 6
    assert obs0["data"]["counts"]["triangles"] == 12
    approx(obs0["data"]["bounds"]["size"][0], 2.0)
    approx(obs0["data"]["bounds"]["size"][1], 2.0)
    vertices0, _e, _f = independent_vertices(ob)
    expected_zs = [0.5 * math.sin(x + y) for x, y, _z in vertices0]
    approx(obs0["data"]["bounds"]["min"][2], min(expected_zs), 1e-5)
    approx(obs0["data"]["bounds"]["max"][2], max(expected_zs), 1e-5)

    # 1) Change an unconnected IcoSphere built-in property: revision advances, old obs stale, output unchanged.
    radius = socket_of(g, built["ico"], "input", name="Radius")
    edit_nodes.set_socket_default(g, built["ico"], "input", radius["id"], 2.5)
    assert socket_of(g, built["ico"], "input", name="Radius")["default"] == 2.5
    r1 = evaluate.evaluate(g, ob)
    assert evaluate.is_stale(r0["observation"], r1["observation"])["stale"] is True
    assert r1["graph_revision"] > r0["graph_revision"]
    assert r1["observation"]["data"]["counts"]["vertices"] == 12
    assert r1["observation"]["digest"] == r0["observation"]["digest"]
    check_ripple(r1, ob, 0.5, 1.0)

    # 2) Change an exposed instance value (Amplitude): next observation reads the real new geometry.
    edit_controls.set_control(g, ob, amp_id, 0.2)
    r2 = evaluate.evaluate(g, ob)
    assert evaluate.is_stale(r1["observation"], r2["observation"])["stale"] is True
    err2 = check_ripple(r2, ob, 0.2, 1.0)
    assert formula_error(independent_vertices(ob)[0], 0.5, 1.0) > 1e-2
    assert r2["observation"]["data"]["counts"]["vertices"] == 12

    # 3) Change a graph connection: z collapses to 0; reconnecting restores the formula digest.
    sine_out, mul_a_value = built["sine_to_mul"]
    edit_links.disconnect(g, sine_out, mul_a_value)
    r3 = evaluate.evaluate(g, ob)
    assert evaluate.is_stale(r2["observation"], r3["observation"])["stale"] is True
    vertices3, _e, _f = independent_vertices(ob)
    # The unlinked Math Value input falls back to its real default 0.5, so z = 0.5 * Amplitude = 0.1.
    assert max(abs(z - 0.1) for _x, _y, z in vertices3) <= 1e-6, vertices3[:3]
    approx(r3["observation"]["data"]["bounds"]["min"][2], 0.1, 1e-6)
    approx(r3["observation"]["data"]["bounds"]["max"][2], 0.1, 1e-6)
    approx(r3["observation"]["data"]["bounds"]["size"][2], 0.0, 1e-6)
    assert r3["observation"]["data"]["counts"]["vertices"] == 12
    assert formula_error(vertices3, 0.2, 1.0) > 1e-2
    edit_links.connect(g, sine_out, mul_a_value)
    r4 = evaluate.evaluate(g, ob)
    assert evaluate.is_stale(r3["observation"], r4["observation"])["stale"] is True
    check_ripple(r4, ob, 0.2, 1.0)
    assert r4["observation"]["digest"] == r2["observation"]["digest"]

    # 4) Amplitude to zero zeroes z bounds; restoring returns the previous digest.
    edit_controls.set_control(g, ob, amp_id, 0.0)
    r5 = evaluate.evaluate(g, ob)
    assert evaluate.is_stale(r4["observation"], r5["observation"])["stale"] is True
    assert r5["observation"]["data"]["counts"]["vertices"] == 12
    approx(r5["observation"]["data"]["bounds"]["min"][2], 0.0, 1e-6)
    approx(r5["observation"]["data"]["bounds"]["max"][2], 0.0, 1e-6)
    approx(r5["observation"]["data"]["bounds"]["size"][2], 0.0, 1e-6)
    err5 = check_ripple(r5, ob, 0.0, 1.0)
    assert err5 <= 1e-6
    edit_controls.set_control(g, ob, amp_id, 0.2)
    r6 = evaluate.evaluate(g, ob)
    assert evaluate.is_stale(r5["observation"], r6["observation"])["stale"] is True
    check_ripple(r6, ob, 0.2, 1.0)
    assert r6["observation"]["digest"] == r4["observation"]["digest"]

    # 5) Upstream dependency change: ADD -> SUBTRACT changes x+y to x-y; restore returns prior digest.
    edit_nodes.set_node_prop(g, built["add"], "operation", "SUBTRACT")
    r7 = evaluate.evaluate(g, ob)
    assert evaluate.is_stale(r6["observation"], r7["observation"])["stale"] is True
    check_ripple(r7, ob, 0.2, 1.0, y_sign=-1.0)
    assert formula_error(independent_vertices(ob)[0], 0.2, 1.0, y_sign=1.0) > 1e-2
    assert r7["observation"]["digest"] != r6["observation"]["digest"]
    edit_nodes.set_node_prop(g, built["add"], "operation", "ADD")
    r8 = evaluate.evaluate(g, ob)
    assert evaluate.is_stale(r7["observation"], r8["observation"])["stale"] is True
    check_ripple(r8, ob, 0.2, 1.0)
    assert r8["observation"]["digest"] == r6["observation"]["digest"]

    # 6) Columns/Rows/Span changes match counts and bounds.
    edit_controls.set_control(g, ob, built["columns"], 5)
    edit_controls.set_control(g, ob, built["rows"], 4)
    edit_controls.set_control(g, ob, built["span"], 3.0)
    r9 = evaluate.evaluate(g, ob)
    assert evaluate.is_stale(r8["observation"], r9["observation"])["stale"] is True
    obs9 = r9["observation"]
    assert obs9["data"]["counts"]["vertices"] == 20
    assert obs9["data"]["counts"]["edges"] == 31
    assert obs9["data"]["counts"]["faces"] == 12
    assert obs9["data"]["counts"]["triangles"] == 24
    approx(obs9["data"]["bounds"]["size"][0], 3.0)
    approx(obs9["data"]["bounds"]["size"][1], 3.0)
    check_ripple(r9, ob, 0.2, 1.0)
    vertices9, _e, _f = independent_vertices(ob)
    expected_zs9 = [0.2 * math.sin(x + y) for x, y, _z in vertices9]
    approx(obs9["data"]["bounds"]["min"][2], min(expected_zs9), 1e-5)
    approx(obs9["data"]["bounds"]["max"][2], max(expected_zs9), 1e-5)

    # 7) Atomic batch: both new values are visible together; a failed batch leaves no half-visible state.
    edit_controls.apply_writes(
        g,
        [
            {"kind": "control", "object": ob, "identifier": amp_id, "value": 0.3},
            {"kind": "control", "object": ob, "identifier": freq_id, "value": 1.5},
        ],
    )
    r10 = evaluate.evaluate(g, ob)
    assert evaluate.is_stale(r9["observation"], r10["observation"])["stale"] is True
    check_ripple(r10, ob, 0.3, 1.5)
    assert formula_error(independent_vertices(ob)[0], 0.2, 1.0) > 1e-2
    try:
        edit_controls.apply_writes(
            g,
            [
                {"kind": "control", "object": ob, "identifier": amp_id, "value": 0.4},
                {"kind": "control", "object": ob, "identifier": freq_id, "value": "fast"},
            ],
        )
    except resources.ModelingError as error:
        assert error.code == "invalid_type" and error.details.get("input") == "writes[1].Frequency", error.details
    else:
        raise AssertionError("expected invalid_type for failed batch")
    r11 = evaluate.evaluate(g, ob)
    assert r11["observation"]["digest"] == r10["observation"]["digest"]
    assert r11["graph_revision"] == r10["graph_revision"]
    check_ripple(r11, ob, 0.3, 1.5)
    assert interface.get_controls(g, ob)[amp_id] == 0.3
    assert interface.get_controls(g, ob)[freq_id] == 1.5
    # Repeated evaluation without writes is stable.
    r12 = evaluate.evaluate(g, ob)
    assert r12["observation"]["digest"] == r11["observation"]["digest"]
    assert r12["observation"]["revisions"] == r11["observation"]["revisions"]
    return {
        "initial_vertices": obs0["data"]["counts"]["vertices"],
        "max_abs_error_initial": err0,
        "max_abs_error_after_amplitude": err2,
        "threshold": evaluate.RIPPLE_THRESHOLD,
        "zero_amplitude_error": err5,
        "grid_20_counts": obs9["data"]["counts"],
        "grid_20_bounds_size": obs9["data"]["bounds"]["size"],
        "atomic_batch": True,
    }


def pending_external_move(g, ob, grid, current):
    commit = graph.revisions.commit_change
    change = {"kind": "socket_default", "node": grid, "socket": "Vertices X", "value": 7}
    for after_commit in (False, True):
        old = current["observation"]
        target = old["target"]
        before = graph.revisions.external_fence_state()
        ob.location.x += 2.0

        def fail_socket(ref, fields, *, scene, publish=after_commit):
            assert "socket_default" in fields and edit_nodes.resolve_node(g, grid).inputs["Vertices X"].default_value == 7
            if publish:
                commit(ref, fields, scene=scene)
            raise resources.ModelingError("invalid_params", "injected socket commit failure")

        graph.revisions.commit_change = fail_socket
        try:
            edit_controls.apply_writes(g, [change])
        except resources.ModelingError as error:
            assert error.code == "invalid_params" and error.details["recovery"] == "compensated", error.details
        else:
            raise AssertionError("expected socket commit failure")
        finally:
            graph.revisions.commit_change = commit

        # An observation here would overwrite the fence and mask a lost external change.
        restored = graph.revisions.external_fence_state()
        sync = graph.revisions.sync_external_changes()
        assert sync["changed"] == [target["id"]], (after_commit, sync)
        assert restored == before
        current = evaluate.evaluate(g, ob)
        assert current["graph_revision"] == current["tree_ref"]["revision"] == before["fingerprints"][current["tree_ref"]["id"]]["revision"]
        assert current["observation"]["target"]["revision"] == target["revision"] + 1
        assert evaluate.is_stale(old, current["observation"])["stale"] is True
        assert len(assert_consistent(current)) == 15
        approx(current["observation"]["data"]["bounds"]["min"][0], old["data"]["bounds"]["min"][0] + 2.0)
    print("GN_PENDING_MOVE detected before and after commit")


def mixed_batch_invalidation():
    reset()
    ob = empty_object("BatchGrid")
    g = graph.create_private_graph(ob)
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    output = interface.expose_control(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    mesh = socket_of(g, grid, "output", socket_id="Mesh")
    target = socket_of(g, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output["bpy_identifier"])
    edit_links.connect(g, mesh["handle"], target["handle"])
    initial = evaluate.evaluate(g, ob)
    assert len(assert_consistent(initial)) == 9
    change = {"kind": "socket_default", "node": grid, "socket": "Vertices X", "value": 5}
    readonly = {"kind": "node_prop", "node": grid, "prop": "dimensions", "value": 1.0}
    try:
        edit_controls.apply_writes(g, [change, readonly])
    except resources.ModelingError as error:
        assert error.code == "invalid_params" and error.details["reason"] == "invalid_node_property"
    else:
        raise AssertionError("read-only dimensions accepted")

    # The first public observation after rejection must precede any independent depsgraph update.
    unchanged = evaluate.evaluate(g, ob)
    count = len(assert_consistent(unchanged))
    assert count == 9, (count, initial["graph_revision"], unchanged["graph_revision"])
    assert unchanged["external_change"] is None
    assert unchanged["graph_revision"] == initial["graph_revision"]
    assert unchanged["fingerprint"] == initial["fingerprint"]
    assert unchanged["dependencies"] == initial["dependencies"]
    assert unchanged["observation"]["digest"] == initial["observation"]["digest"]
    assert evaluate.is_stale(initial["observation"], unchanged["observation"])["stale"] is False
    assert len(independent_vertices(ob)[0]) == 9

    edit_controls.apply_writes(g, [change])
    updated = evaluate.evaluate(g, ob)
    assert len(assert_consistent(updated)) == len(independent_vertices(ob)[0]) == 15
    assert updated["graph_revision"] == initial["graph_revision"] + 1
    assert updated["fingerprint"] != initial["fingerprint"]
    assert updated["observation"]["digest"] != initial["observation"]["digest"]
    assert evaluate.is_stale(unchanged["observation"], updated["observation"])["stale"] is True
    pending_external_move(g, ob, grid, updated)
    return [count, len(updated["observation"]["data"]["vertices"])]


def main():
    summary = ripple_flow()
    summary["mixed_batch_vertices"] = mixed_batch_invalidation()
    print("GN_INVALIDATION_MATH_SUMMARY " + json.dumps(summary, sort_keys=True))


main()
