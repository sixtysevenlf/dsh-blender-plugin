"""Real Blender 4.2 GN evaluated coverage report fixture.

Builds Grid -> MeshToPoints -> InstanceOnPoints (Ico and cylinder) unrealized and then
realizes instances, comparing report counts/sources/bounds against independent depsgraph
and evaluated-mesh traversal. Also checks supported empty geometry reports zero, and
curve/volume/point-cloud outputs are marked unsupported/degraded rather than zero/pass.
"""

import json
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.gn import edit_controls, edit_links, edit_nodes, graph, intents, interface, report  # noqa: E402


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


def approx(actual, expected, tolerance=1e-5):
    assert abs(actual - expected) <= tolerance, (actual, expected)


def approx_bounds(actual, expected, tolerance=1e-5):
    if expected is None:
        assert actual is None
        return
    assert actual is not None
    for key in ("min", "max", "size"):
        for axis in range(3):
            approx(actual[key][axis], expected[key][axis], tolerance)


def belongs(instance, ob):
    if not getattr(instance, "is_instance", False):
        return False
    parent = getattr(instance, "parent", None)
    if parent is None:
        return False
    return parent is ob or getattr(parent, "original", None) is ob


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


def instance_truth(ob):
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    parts = []
    sources = {}
    details = []
    for instance in depsgraph.object_instances:
        if not belongs(instance, ob):
            continue
        obj = instance.object
        mesh = obj.to_mesh()
        assert mesh is not None
        try:
            matrix = instance.matrix_world.copy()
            vertices = [tuple(matrix @ vertex.co) for vertex in mesh.vertices]
            source = (len(mesh.vertices), len(mesh.polygons))
            parts.append({"source": source, "vertices": vertices, "faces": len(mesh.polygons), "edges": len(mesh.edges)})
            sources[source] = sources.get(source, 0) + 1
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
        "parts": parts,
        "details": details,
    }


def direct_second_link(g, from_handle, to_handle):
    """Join Geometry accepts multiple links; add the second real bpy link directly and sync."""
    from_node_handle, from_direction, from_socket_id = edit_nodes.parse_socket_address(from_handle)
    to_node_handle, to_direction, to_socket_id = edit_nodes.parse_socket_address(to_handle)
    tree, _ref, _scene = graph.resolve_graph(g)
    source_node = edit_nodes.resolve_node(g, from_node_handle)
    target_node = edit_nodes.resolve_node(g, to_node_handle)
    source = next(sock for sock in (source_node.outputs if from_direction == "output" else source_node.inputs) if sock.identifier == from_socket_id)
    target = next(sock for sock in (target_node.inputs if to_direction == "input" else target_node.outputs) if sock.identifier == to_socket_id)
    link = tree.links.new(source, target)
    assert link is not None
    intents.sync_external_change(g)


def build_instance_graph(ob, name):
    g = graph.create_private_graph(ob, name=name)
    grid = edit_nodes.add_node(g, "GeometryNodeMeshGrid")["handle"]
    points = edit_nodes.add_node(g, "GeometryNodeMeshToPoints")["handle"]
    ico = edit_nodes.add_node(g, "GeometryNodeMeshIcoSphere")["handle"]
    cylinder = edit_nodes.add_node(g, "GeometryNodeMeshCylinder")["handle"]
    inst_ico = edit_nodes.add_node(g, "GeometryNodeInstanceOnPoints")["handle"]
    inst_cyl = edit_nodes.add_node(g, "GeometryNodeInstanceOnPoints")["handle"]
    join = edit_nodes.add_node(g, "GeometryNodeJoinGeometry")["handle"]
    output = interface.expose_control(g, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    out_geo = socket_of(g, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output["bpy_identifier"])["handle"]

    edit_links.connect(g, socket_of(g, grid, "output", socket_id="Mesh")["handle"], socket_of(g, points, "input", name="Mesh")["handle"])
    points_out = socket_of(g, points, "output", name="Points")["handle"]
    edit_links.connect(g, points_out, socket_of(g, inst_ico, "input", name="Points")["handle"])
    edit_links.connect(g, points_out, socket_of(g, inst_cyl, "input", name="Points")["handle"])
    edit_links.connect(g, socket_of(g, ico, "output", socket_id="Mesh")["handle"], socket_of(g, inst_ico, "input", name="Instance")["handle"])
    edit_links.connect(g, socket_of(g, cylinder, "output", socket_id="Mesh")["handle"], socket_of(g, inst_cyl, "input", name="Instance")["handle"])
    join_geo = socket_of(g, join, "input", name="Geometry")["handle"]
    edit_links.connect(g, socket_of(g, inst_ico, "output", name="Instances")["handle"], join_geo)
    direct_second_link(g, socket_of(g, inst_cyl, "output", name="Instances")["handle"], join_geo)
    edit_links.connect(g, socket_of(g, join, "output", name="Geometry")["handle"], out_geo)
    return {"graph": g, "join": join, "output": output, "out_geo": out_geo, "ico": ico, "cylinder": cylinder}


def coverage_flow():
    reset()
    # 1) Unrealized instances: Grid(3x3) -> MeshToPoints -> InstanceOnPoints(Ico) and (Cylinder), joined.
    ob = empty_object("InstObj")
    built = build_instance_graph(ob, "InstanceStudy")
    g = built["graph"]
    rep0 = report.evaluated_report(ob)
    truth0 = instance_truth(ob)
    mesh0 = evaluated_mesh_truth(ob)
    assert truth0["count"] == 18, truth0["count"]
    assert len(truth0["sources"]) == 2 and sorted(truth0["sources"].values()) == [9, 9], truth0["sources"]
    assert rep0["domain"] == "mesh" and rep0["evaluated_type"] == "MESH"
    assert rep0["base"] == {"vertices": 0}
    assert rep0["realized"]["supported"] is True and rep0["realized"]["counts"]["vertices"] == mesh0["vertices"] == 0
    assert rep0["realized"]["empty"] is True
    assert rep0["instances"]["supported"] is True
    assert rep0["instances"]["count"] == truth0["count"] == 18
    assert rep0["instances"]["vertices"] == truth0["vertices"], (rep0["instances"]["vertices"], rep0["instances"]["faces"], rep0["instances"]["sources"], truth0["vertices"], truth0["faces"], truth0["sources"])
    assert rep0["instances"]["faces"] == truth0["faces"], (rep0["instances"]["faces"], truth0["faces"])
    assert rep0["instances"]["empty"] is False
    approx_bounds(rep0["instances"]["bounds"], truth0["bounds"])
    assert len(rep0["instances"]["sources"]) == 2
    assert sorted(item["count"] for item in rep0["instances"]["sources"]) == [9, 9]
    assert len({item["source"] for item in rep0["instances"]["sources"]}) == 2
    for (vertex_count, face_count), count in truth0["sources"].items():
        marker = f":v{vertex_count}f{face_count}:"
        matched = [item for item in rep0["instances"]["sources"] if marker in item["source"]]
        assert len(matched) == 1 and matched[0]["count"] == count, (marker, rep0["instances"]["sources"], truth0["sources"])
    assert rep0["totals"] == {"realized_vertices": 0, "realized_faces": 0, "instance_count": 18, "instance_vertices": truth0["vertices"]}
    assert rep0["coverage"] == {"complete": True, "degraded": False, "gaps": []}
    assert rep0["verdict"] == "pass"
    assert rep0["visual"]["assessed"] is False

    # 2) Realize Instances: realized counts match independent traversal and equal pre-realize instance totals.
    realize = edit_nodes.add_node(g, "GeometryNodeRealizeInstances")["handle"]
    edit_links.disconnect(g, socket_of(g, built["join"], "output", name="Geometry")["handle"], built["out_geo"])
    edit_links.connect(g, socket_of(g, built["join"], "output", name="Geometry")["handle"], socket_of(g, realize, "input", name="Geometry")["handle"])
    edit_links.connect(g, socket_of(g, realize, "output", name="Geometry")["handle"], built["out_geo"])
    rep1 = report.evaluated_report(ob)
    truth1 = instance_truth(ob)
    mesh1 = evaluated_mesh_truth(ob)
    assert truth1["count"] == 0
    assert rep1["realized"]["supported"] is True
    assert rep1["realized"]["counts"]["vertices"] == mesh1["vertices"] == truth0["vertices"]
    assert rep1["realized"]["counts"]["faces"] == mesh1["faces"] == truth0["faces"]
    assert rep1["realized"]["counts"]["edges"] == mesh1["edges"]
    assert rep1["realized"]["empty"] is False
    approx_bounds(rep1["realized"]["bounds"], mesh1["bounds"])
    approx_bounds(rep1["realized"]["bounds"], truth0["bounds"])
    assert rep1["instances"]["count"] == 0 and rep1["instances"]["empty"] is True
    assert rep1["totals"] == {"realized_vertices": mesh1["vertices"], "realized_faces": mesh1["faces"], "instance_count": 0, "instance_vertices": 0}
    assert rep1["coverage"] == {"complete": True, "degraded": False, "gaps": []}
    assert rep1["verdict"] == "pass"

    # 3) Supported empty geometry input: MeshLine(Count=0) -> MeshToPoints -> InstanceOnPoints(Ico) -> Output.
    empty_ob = empty_object("EmptyObj")
    eg = graph.create_private_graph(empty_ob, name="EmptyStudy")
    line = edit_nodes.add_node(eg, "GeometryNodeMeshLine")["handle"]
    line_sockets = edit_nodes.query_node(eg, line)["inputs"]
    count_socket = next(sock for sock in line_sockets if "count" in sock["name"].casefold())
    edit_controls.set_socket_default(eg, line, "input", count_socket["id"], 0)
    epoints = edit_nodes.add_node(eg, "GeometryNodeMeshToPoints")["handle"]
    eico = edit_nodes.add_node(eg, "GeometryNodeMeshIcoSphere")["handle"]
    einst = edit_nodes.add_node(eg, "GeometryNodeInstanceOnPoints")["handle"]
    eout = interface.expose_control(eg, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    eout_geo = socket_of(eg, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=eout["bpy_identifier"])["handle"]
    edit_links.connect(eg, socket_of(eg, line, "output", name="Mesh")["handle"], socket_of(eg, epoints, "input", name="Mesh")["handle"])
    edit_links.connect(eg, socket_of(eg, epoints, "output", name="Points")["handle"], socket_of(eg, einst, "input", name="Points")["handle"])
    edit_links.connect(eg, socket_of(eg, eico, "output", socket_id="Mesh")["handle"], socket_of(eg, einst, "input", name="Instance")["handle"])
    edit_links.connect(eg, socket_of(eg, einst, "output", name="Instances")["handle"], eout_geo)
    rep_empty = report.evaluated_report(empty_ob)
    truth_empty = instance_truth(empty_ob)
    assert truth_empty["count"] == 0
    assert rep_empty["realized"]["supported"] is True and rep_empty["realized"]["counts"]["vertices"] == 0
    assert rep_empty["realized"]["empty"] is True
    assert rep_empty["instances"]["supported"] is True and rep_empty["instances"]["count"] == 0
    assert rep_empty["instances"]["empty"] is True
    assert rep_empty["coverage"] == {"complete": True, "degraded": False, "gaps": []}
    assert rep_empty["verdict"] == "pass"

    # 4) Curve / volume / point-cloud outputs are marked unsupported/degraded, never zero/pass.
    unsupported = {}
    for label, builder, expected_domain in (
        ("CurveObj", "curve", "curve"),
        ("VolumeObj", "volume", "volume"),
        ("PointCloudObj", "pointcloud", "pointcloud"),
    ):
        uob = empty_object(label)
        ug = graph.create_private_graph(uob, name=label + "Study")
        grid = edit_nodes.add_node(ug, "GeometryNodeMeshGrid")["handle"]
        output = interface.expose_control(ug, name="Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
        out_geo = socket_of(ug, graph.GROUP_OUTPUT_HANDLE, "input", socket_id=output["bpy_identifier"])["handle"]
        if builder == "curve":
            source = edit_nodes.add_node(ug, "GeometryNodeCurvePrimitiveLine")["handle"]
            edit_links.connect(ug, socket_of(ug, source, "output", name="Curve")["handle"], out_geo)
        elif builder == "volume":
            source = edit_nodes.add_node(ug, "GeometryNodeMeshToVolume")["handle"]
            edit_links.connect(ug, socket_of(ug, grid, "output", socket_id="Mesh")["handle"], socket_of(ug, source, "input", name="Mesh")["handle"])
            edit_links.connect(ug, socket_of(ug, source, "output", name="Volume")["handle"], out_geo)
        else:
            source = edit_nodes.add_node(ug, "GeometryNodeMeshToPoints")["handle"]
            edit_links.connect(ug, socket_of(ug, grid, "output", socket_id="Mesh")["handle"], socket_of(ug, source, "input", name="Mesh")["handle"])
            edit_links.connect(ug, socket_of(ug, source, "output", name="Points")["handle"], out_geo)
        rep = report.evaluated_report(uob)
        assert rep["domain"] == expected_domain, (label, rep["domain"], rep["evaluated_type"])
        assert rep["realized"]["supported"] is False and rep["realized"]["status"] == "unsupported"
        assert rep["realized"]["counts"] is None and rep["realized"]["bounds"] is None and rep["realized"]["empty"] is None
        assert rep["instances"]["supported"] is False and rep["instances"]["count"] is None
        assert rep["totals"] == {"realized_vertices": None, "realized_faces": None, "instance_count": None, "instance_vertices": None}
        assert rep["domains"][expected_domain]["status"] == "unsupported" and rep["domains"][expected_domain]["supported"] is False
        assert rep["coverage"]["complete"] is False and rep["coverage"]["degraded"] is True
        assert [gap["domain"] for gap in rep["coverage"]["gaps"]] == [expected_domain]
        assert rep["verdict"] == "degraded" and rep["verdict"] != "pass"
        assert rep["visual"]["assessed"] is False
        unsupported[label] = {"domain": rep["domain"], "evaluated_type": rep["evaluated_type"], "verdict": rep["verdict"]}

    return {
        "unrealized": {"count": rep0["instances"]["count"], "vertices": rep0["instances"]["vertices"], "faces": rep0["instances"]["faces"], "sources": rep0["instances"]["sources"], "bounds": rep0["instances"]["bounds"]},
        "realized": {"vertices": rep1["realized"]["counts"]["vertices"], "faces": rep1["realized"]["counts"]["faces"], "edges": rep1["realized"]["counts"]["edges"], "bounds": rep1["realized"]["bounds"]},
        "empty": {"verdict": rep_empty["verdict"], "realized_vertices": rep_empty["realized"]["counts"]["vertices"], "instance_count": rep_empty["instances"]["count"]},
        "unsupported": unsupported,
    }


def main():
    summary = coverage_flow()
    print("GN_EVAL_COVERAGE_SUMMARY " + json.dumps(summary, sort_keys=True))


main()
