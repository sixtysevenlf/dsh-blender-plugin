"""Real Blender 4.2 GN golden tasks: regular lattice instances and field-driven displacement.

Both graphs are built from an empty GeometryNodeTree through the public Python
incremental GN interface (5.3-5.9), verified with real geometry numbers, modified by
one ordinary structural edit and one ordinary parameter edit, then saved and reopened
to confirm reproducible, still-editable live results. This is Python-level acceptance
evidence only: it is not a PTC session result or an independent model success claim.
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
from dsh_blender_runtime.modeling.gn import edit_controls, edit_links, edit_nodes, evaluate, graph, interface, report  # noqa: E402

THRESHOLD = 1e-5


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


def approx(actual, expected, tolerance=THRESHOLD):
    assert abs(actual - expected) <= tolerance, (actual, expected)


def approx_bounds(actual, expected, tolerance=THRESHOLD):
    if expected is None:
        assert actual is None
        return
    assert actual is not None
    for key in ("min", "max", "size"):
        for axis in range(3):
            approx(actual[key][axis], expected[key][axis], tolerance)


def bounds_of(vertices):
    if not vertices:
        return None
    xs = [v[0] for v in vertices]
    ys = [v[1] for v in vertices]
    zs = [v[2] for v in vertices]
    return {
        "min": [min(xs), min(ys), min(zs)],
        "max": [max(xs), max(ys), max(zs)],
        "size": [max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)],
    }


def evaluated_mesh_truth(ob):
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    ob_eval = ob.evaluated_get(depsgraph)
    mesh = ob_eval.to_mesh()
    assert mesh is not None
    try:
        matrix = ob.matrix_world
        vertices = [tuple(matrix @ vertex.co) for vertex in mesh.vertices]
        return {
            "vertices": len(mesh.vertices),
            "edges": len(mesh.edges),
            "faces": len(mesh.polygons),
            "bounds": bounds_of(vertices),
            "vertex_positions": vertices,
        }
    finally:
        ob_eval.to_mesh_clear()


def belongs(instance, ob):
    if not getattr(instance, "is_instance", False):
        return False
    parent = getattr(instance, "parent", None)
    if parent is None:
        return False
    return parent is ob or getattr(parent, "original", None) is ob


def instance_truth(ob):
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    parts = []
    sources = {}
    for instance in depsgraph.object_instances:
        if not belongs(instance, ob):
            continue
        obj = instance.object
        mesh = obj.to_mesh()
        assert mesh is not None
        try:
            matrix = instance.matrix_world.copy()
            vertices = [tuple(matrix @ vertex.co) for vertex in mesh.vertices]
            key = (len(mesh.vertices), len(mesh.polygons))
            parts.append({"vertices": vertices, "faces": len(mesh.polygons), "edges": len(mesh.edges)})
            sources[key] = sources.get(key, 0) + 1
        finally:
            obj.to_mesh_clear()
    all_vertices = [vertex for part in parts for vertex in part["vertices"]]
    return {
        "count": len(parts),
        "vertices": sum(len(part["vertices"]) for part in parts),
        "edges": sum(part["edges"] for part in parts),
        "faces": sum(part["faces"] for part in parts),
        "bounds": bounds_of(all_vertices),
        "sources": sources,
    }


def assert_empty_user_graph(g):
    state = graph.inspect_graph(g)["state"]
    user_nodes = [node for node in state["nodes"] if node["handle"] not in (graph.GROUP_INPUT_HANDLE, graph.GROUP_OUTPUT_HANDLE)]
    assert user_nodes == [], user_nodes
    assert state["links"] == [], state["links"]


def build_lattice_study(g):
    assert_empty_user_graph(g)
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    points = edit_nodes.add_node(g, "GeometryNodeMeshToPoints")["handle"]
    ico = edit_nodes.add_node(g, "GeometryNodeMeshIcoSphere")["handle"]
    instances = edit_nodes.add_node(g, "GeometryNodeInstanceOnPoints")["handle"]
    output = interface.expose_control(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    columns = interface.expose_control(g, name="Columns", socket_type="NodeSocketInt", default_value=4, min_value=1, max_value=64)
    rows = interface.expose_control(g, name="Rows", socket_type="NodeSocketInt", default_value=3, min_value=1, max_value=64)
    spacing = interface.expose_control(g, name="Spacing", socket_type="NodeSocketFloat", default_value=2.0, min_value=0.01, max_value=100.0)
    radius = interface.expose_control(g, name="Radius", socket_type="NodeSocketFloat", default_value=0.25, min_value=0.0, max_value=10.0)
    subdivisions = interface.expose_control(g, name="Subdivisions", socket_type="NodeSocketInt", default_value=2, min_value=1, max_value=4)
    out_geo = socket_of(g, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output["bpy_identifier"])["handle"]

    edit_links.connect(g, socket_of(g, grid, "output", socket_id="Mesh")["handle"], socket_of(g, points, "input", name="Mesh")["handle"])
    edit_links.connect(g, socket_of(g, points, "output", name="Points")["handle"], socket_of(g, instances, "input", name="Points")["handle"])
    edit_links.connect(g, socket_of(g, ico, "output", socket_id="Mesh")["handle"], socket_of(g, instances, "input", name="Instance")["handle"])
    edit_links.connect(g, socket_of(g, instances, "output", name="Instances")["handle"], out_geo)
    edit_links.connect(g, group_input_output(g, columns), socket_of(g, grid, "input", name="Vertices X")["handle"])
    edit_links.connect(g, group_input_output(g, rows), socket_of(g, grid, "input", name="Vertices Y")["handle"])
    edit_links.connect(g, group_input_output(g, spacing), socket_of(g, grid, "input", name="Size X")["handle"])
    edit_links.connect(g, group_input_output(g, spacing), socket_of(g, grid, "input", name="Size Y")["handle"])
    ico_sockets = edit_nodes.query_node(g, ico)["inputs"]
    radius_sock = next(sock for sock in ico_sockets if "radius" in sock["name"].casefold())
    subdiv_sock = next(sock for sock in ico_sockets if "subdiv" in sock["name"].casefold())
    edit_links.connect(g, group_input_output(g, radius), radius_sock["handle"])
    edit_links.connect(g, group_input_output(g, subdivisions), subdiv_sock["handle"])
    return {
        "grid": grid,
        "points": points,
        "ico": ico,
        "instances": instances,
        "output": output,
        "out_geo": out_geo,
        "columns": columns["identifier"],
        "rows": rows["identifier"],
        "spacing": spacing["identifier"],
        "radius": radius["identifier"],
        "subdivisions": subdivisions["identifier"],
    }


def lattice_initial(g, ob, built):
    rep0 = report.evaluated_report(ob)
    truth0 = instance_truth(ob)
    assert rep0["realized"]["supported"] is True and rep0["realized"]["counts"]["vertices"] == 0
    assert rep0["realized"]["empty"] is True
    assert rep0["instances"]["count"] == truth0["count"] == 12
    assert len(rep0["instances"]["sources"]) == 1 and rep0["instances"]["sources"][0]["count"] == 12
    assert len(truth0["sources"]) == 1
    ico_verts, ico_faces = next(iter(truth0["sources"]))
    assert truth0["sources"][(ico_verts, ico_faces)] == 12
    assert rep0["instances"]["vertices"] == truth0["vertices"] == 12 * ico_verts
    assert rep0["instances"]["faces"] == truth0["faces"] == 12 * ico_faces
    approx_bounds(rep0["instances"]["bounds"], truth0["bounds"])
    assert rep0["verdict"] == "pass" and rep0["coverage"]["complete"] is True
    obs0 = evaluate.evaluate(g, ob)["observation"]
    assert obs0["data"]["counts"]["vertices"] == 12 * ico_verts
    return {
        "ico_verts": ico_verts,
        "ico_faces": ico_faces,
        "initial_bounds": rep0["instances"]["bounds"],
        "grid_pointer": edit_nodes.resolve_node(g, built["grid"]).as_pointer(),
        "unrealized_count": rep0["instances"]["count"],
    }


def lattice_structure_and_parameter(g, ob, built, initial):
    realize = edit_nodes.add_node(g, "GeometryNodeRealizeInstances")["handle"]
    inst_out = socket_of(g, built["instances"], "output", name="Instances")["handle"]
    edit_links.disconnect(g, inst_out, built["out_geo"])
    edit_links.connect(g, inst_out, socket_of(g, realize, "input", name="Geometry")["handle"])
    edit_links.connect(g, socket_of(g, realize, "output", name="Geometry")["handle"], built["out_geo"])
    assert edit_nodes.resolve_node(g, built["grid"]).as_pointer() == initial["grid_pointer"]
    rep1 = report.evaluated_report(ob)
    truth1 = evaluated_mesh_truth(ob)
    ico_verts, ico_faces = initial["ico_verts"], initial["ico_faces"]
    assert rep1["realized"]["supported"] is True
    assert rep1["realized"]["counts"]["vertices"] == truth1["vertices"] == 12 * ico_verts
    assert rep1["realized"]["counts"]["faces"] == truth1["faces"] == 12 * ico_faces
    assert rep1["realized"]["counts"]["edges"] == truth1["edges"]
    approx_bounds(rep1["realized"]["bounds"], truth1["bounds"])
    approx_bounds(rep1["realized"]["bounds"], initial["initial_bounds"])
    assert rep1["instances"]["count"] == 0 and rep1["instances"]["empty"] is True
    assert rep1["verdict"] == "pass"
    digest_realized = evaluate.evaluate(g, ob)["observation"]["digest"]

    edit_controls.set_control(g, ob, built["columns"], 6)
    rep2 = report.evaluated_report(ob)
    truth2 = evaluated_mesh_truth(ob)
    assert rep2["realized"]["counts"]["vertices"] == truth2["vertices"] == 18 * ico_verts
    assert rep2["realized"]["counts"]["faces"] == truth2["faces"] == 18 * ico_faces
    assert rep2["realized"]["counts"]["edges"] == truth2["edges"]
    approx_bounds(rep2["realized"]["bounds"], truth2["bounds"])
    approx_bounds(rep2["realized"]["bounds"], initial["initial_bounds"])
    obs2 = evaluate.evaluate(g, ob)["observation"]
    assert obs2["digest"] != digest_realized
    assert rep2["verdict"] == "pass" and rep2["coverage"]["complete"] is True
    return {
        "realize": realize,
        "realized_12_vertices": rep1["realized"]["counts"]["vertices"],
        "saved": {
            "vertices": rep2["realized"]["counts"]["vertices"],
            "faces": rep2["realized"]["counts"]["faces"],
            "edges": rep2["realized"]["counts"]["edges"],
            "bounds": rep2["realized"]["bounds"],
            "digest": obs2["digest"],
        },
        "tree_ref": graph.inspect_graph(g)["tree_ref"],
        "controls_before": interface.get_controls(g, ob),
    }


def lattice_reopen(edit, built, initial):
    path = Path.cwd() / "gn_golden_lattice.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(path))
    bpy.ops.wm.open_mainfile(filepath=str(path))
    resources.reset_session_cache()
    saved = edit["saved"]
    ob2 = bpy.data.objects["LatticeObj"]
    reopened = graph.GraphHandle(tree_ref=edit["tree_ref"])
    assert interface.get_controls(reopened, ob2) == edit["controls_before"]
    assert interface.get_controls(reopened, ob2)[built["columns"]] == 6
    assert edit_nodes.query_node(reopened, built["grid"])["type"] == "GeometryNodeMeshGrid"
    assert edit_nodes.query_node(reopened, edit["realize"])["type"] == "GeometryNodeRealizeInstances"
    rep3 = report.evaluated_report(ob2)
    truth3 = evaluated_mesh_truth(ob2)
    assert rep3["realized"]["counts"]["vertices"] == saved["vertices"] == truth3["vertices"]
    assert rep3["realized"]["counts"]["faces"] == saved["faces"] == truth3["faces"]
    assert rep3["realized"]["counts"]["edges"] == saved["edges"] == truth3["edges"]
    approx_bounds(rep3["realized"]["bounds"], saved["bounds"])
    approx_bounds(rep3["realized"]["bounds"], truth3["bounds"])
    assert evaluate.evaluate(reopened, ob2)["observation"]["digest"] == saved["digest"]
    assert rep3["verdict"] == "pass"
    edit_controls.set_control(reopened, ob2, built["columns"], 4)
    rep4 = report.evaluated_report(ob2)
    assert rep4["realized"]["counts"]["vertices"] == 12 * initial["ico_verts"]
    edit_controls.set_control(reopened, ob2, built["columns"], 6)
    assert evaluate.evaluate(reopened, ob2)["observation"]["digest"] == saved["digest"]
    return {"reopened_vertices": rep3["realized"]["counts"]["vertices"], "reopened_faces": rep3["realized"]["counts"]["faces"]}


def lattice_task():
    reset()
    ob = empty_object("LatticeObj")
    g = graph.create_private_graph(ob, name="LatticeStudy")
    built = build_lattice_study(g)
    initial = lattice_initial(g, ob, built)
    edit = lattice_structure_and_parameter(g, ob, built, initial)
    reopened = lattice_reopen(edit, built, initial)
    return {
        "unrealized_instances": initial["unrealized_count"],
        "ico_vertices_per_instance": initial["ico_verts"],
        "ico_faces_per_instance": initial["ico_faces"],
        "realized_12_vertices": edit["realized_12_vertices"],
        "realized_18_vertices": edit["saved"]["vertices"],
        "realized_18_faces": edit["saved"]["faces"],
        "bounds_size": edit["saved"]["bounds"]["size"],
        "reopened_vertices": reopened["reopened_vertices"],
    }


def build_field_study(g):
    assert_empty_user_graph(g)
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    setpos = edit_nodes.add_node(g, "GeometryNodeSetPosition")["handle"]
    position = edit_nodes.add_node(g, "GeometryNodeInputPosition")["handle"]
    separate = edit_nodes.add_node(g, "ShaderNodeSeparateXYZ")["handle"]
    square_x = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY"})["handle"]
    square_y = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY"})["handle"]
    add = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "ADD"})["handle"]
    times_f = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY"})["handle"]
    sine = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "SINE"})["handle"]
    times_a = edit_nodes.add_node(g, "ShaderNodeMath", props={"operation": "MULTIPLY"})["handle"]
    combine = edit_nodes.add_node(g, "ShaderNodeCombineXYZ")["handle"]
    output = interface.expose_control(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    columns = interface.expose_control(g, name="Columns", socket_type="NodeSocketInt", default_value=5, min_value=1, max_value=64)
    rows = interface.expose_control(g, name="Rows", socket_type="NodeSocketInt", default_value=5, min_value=1, max_value=64)
    span = interface.expose_control(g, name="Span", socket_type="NodeSocketFloat", default_value=2.0, min_value=0.01, max_value=100.0)
    amplitude = interface.expose_control(g, name="Amplitude", socket_type="NodeSocketFloat", default_value=0.5, min_value=0.0, max_value=10.0)
    frequency = interface.expose_control(g, name="Frequency", socket_type="NodeSocketFloat", default_value=2.0, min_value=0.0, max_value=100.0)
    out_geo = socket_of(g, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output["bpy_identifier"])["handle"]

    edit_links.connect(g, socket_of(g, grid, "output", socket_id="Mesh")["handle"], socket_of(g, setpos, "input", name="Geometry")["handle"])
    edit_links.connect(g, socket_of(g, setpos, "output", name="Geometry")["handle"], out_geo)
    edit_links.connect(g, socket_of(g, position, "output", name="Position")["handle"], socket_of(g, separate, "input", name="Vector")["handle"])
    x_out = socket_of(g, separate, "output", name="X")["handle"]
    y_out = socket_of(g, separate, "output", name="Y")["handle"]
    edit_links.connect(g, x_out, socket_of(g, square_x, "input", socket_id="Value")["handle"])
    edit_links.connect(g, x_out, socket_of(g, square_x, "input", socket_id="Value_001")["handle"])
    edit_links.connect(g, y_out, socket_of(g, square_y, "input", socket_id="Value")["handle"])
    edit_links.connect(g, y_out, socket_of(g, square_y, "input", socket_id="Value_001")["handle"])
    square_x_out = socket_of(g, square_x, "output", socket_id="Value")["handle"]
    square_y_out = socket_of(g, square_y, "output", socket_id="Value")["handle"]
    sum_value_001 = socket_of(g, add, "input", socket_id="Value_001")["handle"]
    edit_links.connect(g, square_x_out, socket_of(g, add, "input", socket_id="Value")["handle"])
    edit_links.connect(g, square_y_out, sum_value_001)
    edit_links.connect(g, socket_of(g, add, "output", socket_id="Value")["handle"], socket_of(g, times_f, "input", socket_id="Value")["handle"])
    edit_links.connect(g, group_input_output(g, frequency), socket_of(g, times_f, "input", socket_id="Value_001")["handle"])
    edit_links.connect(g, socket_of(g, times_f, "output", socket_id="Value")["handle"], socket_of(g, sine, "input", socket_id="Value")["handle"])
    edit_links.connect(g, socket_of(g, sine, "output", socket_id="Value")["handle"], socket_of(g, times_a, "input", socket_id="Value")["handle"])
    edit_links.connect(g, group_input_output(g, amplitude), socket_of(g, times_a, "input", socket_id="Value_001")["handle"])
    edit_links.connect(g, socket_of(g, times_a, "output", socket_id="Value")["handle"], socket_of(g, combine, "input", name="Z")["handle"])
    edit_links.connect(g, socket_of(g, combine, "output", name="Vector")["handle"], socket_of(g, setpos, "input", name="Offset")["handle"])
    edit_links.connect(g, group_input_output(g, columns), socket_of(g, grid, "input", name="Vertices X")["handle"])
    edit_links.connect(g, group_input_output(g, rows), socket_of(g, grid, "input", name="Vertices Y")["handle"])
    edit_links.connect(g, group_input_output(g, span), socket_of(g, grid, "input", name="Size X")["handle"])
    edit_links.connect(g, group_input_output(g, span), socket_of(g, grid, "input", name="Size Y")["handle"])
    return {
        "grid": grid,
        "setpos": setpos,
        "add": add,
        "square_x": square_x,
        "square_y": square_y,
        "square_x_out": square_x_out,
        "square_y_out": square_y_out,
        "sum_value_001": sum_value_001,
        "columns": columns["identifier"],
        "rows": rows["identifier"],
        "span": span["identifier"],
        "amplitude": amplitude["identifier"],
        "frequency": frequency["identifier"],
    }


def field_error(vertices, amplitude, frequency, mode):
    if mode == "xy":
        return max(abs(z - amplitude * math.sin(frequency * (x * x + y * y))) for x, y, z in vertices)
    return max(abs(z - amplitude * math.sin(frequency * (2.0 * x * x))) for x, y, z in vertices)


def field_initial(g, ob, built):
    r0 = evaluate.evaluate(g, ob)
    obs0 = r0["observation"]
    mesh0 = evaluated_mesh_truth(ob)
    rep0 = report.evaluated_report(ob)
    assert obs0["data"]["counts"]["vertices"] == mesh0["vertices"] == rep0["realized"]["counts"]["vertices"] == 25
    assert obs0["data"]["counts"]["edges"] == mesh0["edges"] == 40
    assert obs0["data"]["counts"]["faces"] == mesh0["faces"] == 16
    approx(obs0["data"]["bounds"]["size"][0], 2.0)
    approx(obs0["data"]["bounds"]["size"][1], 2.0)
    approx_bounds(rep0["realized"]["bounds"], obs0["data"]["bounds"])
    err0 = field_error(mesh0["vertex_positions"], 0.5, 2.0, "xy")
    assert err0 <= THRESHOLD, err0
    assert rep0["verdict"] == "pass" and rep0["coverage"]["complete"] is True
    return {
        "digest0": obs0["digest"],
        "err0": err0,
        "vertices": obs0["data"]["counts"]["vertices"],
        "grid_pointer": edit_nodes.resolve_node(g, built["grid"]).as_pointer(),
    }


def field_edit(g, ob, built, initial):
    edit_links.disconnect(g, built["square_y_out"], built["sum_value_001"])
    edit_links.connect(g, built["square_x_out"], built["sum_value_001"])
    assert edit_nodes.resolve_node(g, built["grid"]).as_pointer() == initial["grid_pointer"]
    r1 = evaluate.evaluate(g, ob)
    obs1 = r1["observation"]
    mesh1 = evaluated_mesh_truth(ob)
    err1 = field_error(mesh1["vertex_positions"], 0.5, 2.0, "xx")
    assert err1 <= THRESHOLD, err1
    assert field_error(mesh1["vertex_positions"], 0.5, 2.0, "xy") > 1e-2
    assert obs1["digest"] != initial["digest0"]
    assert obs1["data"]["counts"]["vertices"] == 25

    edit_controls.set_control(g, ob, built["amplitude"], 0.25)
    r2 = evaluate.evaluate(g, ob)
    obs2 = r2["observation"]
    mesh2 = evaluated_mesh_truth(ob)
    err2 = field_error(mesh2["vertex_positions"], 0.25, 2.0, "xx")
    assert err2 <= THRESHOLD, err2
    assert field_error(mesh2["vertex_positions"], 0.5, 2.0, "xx") > 1e-2
    assert obs2["digest"] != obs1["digest"]
    approx(obs2["data"]["bounds"]["size"][2], obs1["data"]["bounds"]["size"][2] * 0.5)
    assert obs2["data"]["counts"]["vertices"] == 25
    rep2 = report.evaluated_report(ob)
    assert rep2["realized"]["counts"]["vertices"] == 25 and rep2["realized"]["counts"]["faces"] == 16
    assert rep2["verdict"] == "pass"
    return {
        "err1": err1,
        "err2": err2,
        "saved": {"digest": obs2["digest"], "counts": obs2["data"]["counts"], "bounds": obs2["data"]["bounds"], "z_size": obs2["data"]["bounds"]["size"][2]},
        "tree_ref": graph.inspect_graph(g)["tree_ref"],
        "controls_before": interface.get_controls(g, ob),
    }


def field_reopen(edit, built):
    path = Path.cwd() / "gn_golden_field.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(path))
    bpy.ops.wm.open_mainfile(filepath=str(path))
    resources.reset_session_cache()
    saved = edit["saved"]
    ob2 = bpy.data.objects["FieldObj"]
    reopened = graph.GraphHandle(tree_ref=edit["tree_ref"])
    assert interface.get_controls(reopened, ob2) == edit["controls_before"]
    assert interface.get_controls(reopened, ob2)[built["amplitude"]] == 0.25
    state = graph.inspect_graph(reopened)["state"]
    assert {"from": [built["square_x"], "Value"], "to": [built["add"], "Value_001"]} in state["links"]
    assert not any(link["from"][0] == built["square_y"] and link["to"] == [built["add"], "Value_001"] for link in state["links"])
    r3 = evaluate.evaluate(reopened, ob2)
    obs3 = r3["observation"]
    mesh3 = evaluated_mesh_truth(ob2)
    assert obs3["digest"] == saved["digest"]
    assert obs3["data"]["counts"] == saved["counts"]
    approx_bounds(obs3["data"]["bounds"], saved["bounds"])
    approx_bounds(obs3["data"]["bounds"], mesh3["bounds"])
    err3 = field_error(mesh3["vertex_positions"], 0.25, 2.0, "xx")
    assert err3 <= THRESHOLD, err3
    rep3 = report.evaluated_report(ob2)
    assert rep3["realized"]["counts"]["vertices"] == 25 and rep3["realized"]["counts"]["faces"] == 16
    assert rep3["verdict"] == "pass"
    edit_controls.set_control(reopened, ob2, built["amplitude"], 0.5)
    r4 = evaluate.evaluate(reopened, ob2)
    mesh4 = evaluated_mesh_truth(ob2)
    assert field_error(mesh4["vertex_positions"], 0.5, 2.0, "xx") <= THRESHOLD
    approx(r4["observation"]["data"]["bounds"]["size"][2], saved["z_size"] * 2.0)
    edit_controls.set_control(reopened, ob2, built["amplitude"], 0.25)
    assert evaluate.evaluate(reopened, ob2)["observation"]["digest"] == saved["digest"]
    return {"err3": err3, "reopened_vertices": obs3["data"]["counts"]["vertices"], "z_size": saved["z_size"]}


def field_task():
    reset()
    ob = empty_object("FieldObj")
    g = graph.create_private_graph(ob, name="FieldStudy")
    built = build_field_study(g)
    initial = field_initial(g, ob, built)
    edit = field_edit(g, ob, built, initial)
    reopened = field_reopen(edit, built)
    return {
        "initial_vertices": initial["vertices"],
        "initial_max_abs_error": initial["err0"],
        "rewired_max_abs_error": edit["err1"],
        "amplitude_025_max_abs_error": edit["err2"],
        "reopened_max_abs_error": reopened["err3"],
        "reopened_vertices": reopened["reopened_vertices"],
        "reopened_z_size": reopened["z_size"],
        "threshold": THRESHOLD,
    }


def main():
    lattice = lattice_task()
    field = field_task()
    summary = {"lattice": lattice, "field": field, "scope_note": "Python incremental acceptance only; not PTC or independent model success"}
    print("GN_GOLDEN_TASKS_SUMMARY " + json.dumps(summary, sort_keys=True))


main()
