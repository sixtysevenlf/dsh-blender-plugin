"""Real Blender 4.2 semantics for base/evaluated observation, digests, coverage and cleanup."""

import json
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import dependencies, observe, resources, revisions  # noqa: E402


CUBE_VERTS = [
    (0.0, 0.0, 0.0),
    (1.0, 0.0, 0.0),
    (1.0, 1.0, 0.0),
    (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0),
    (1.0, 0.0, 1.0),
    (1.0, 1.0, 1.0),
    (0.0, 1.0, 1.0),
]
CUBE_FACES = [
    (0, 3, 2, 1),
    (4, 5, 6, 7),
    (0, 1, 5, 4),
    (1, 2, 6, 5),
    (2, 3, 7, 6),
    (3, 0, 4, 7),
]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def cube_mesh(name):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(CUBE_VERTS, [], CUBE_FACES)
    mesh.update()
    return mesh


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def expect_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError %s" % code)


def assert_close(actual, expected, tolerance=1e-6, label=""):
    assert actual is not None and expected is not None, (label, actual, expected)
    for a, e in zip(actual, expected):
        assert abs(a - e) <= tolerance, (label, actual, expected)


def assert_bounds(actual, expected, tolerance=1e-6):
    if expected is None:
        assert actual is None
        return
    assert actual is not None
    for key in ("min", "max", "size"):
        assert_close(actual[key], expected[key], tolerance, key)


def blender_mesh_truth(ob):
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = ob.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    assert mesh is not None
    try:
        bm = bmesh.new()
        try:
            bm.from_mesh(mesh)
            bm.transform(ob.matrix_world)
            vertices = len(bm.verts)
            edges = len(bm.edges)
            faces = len(bm.faces)
            boundary = sum(1 for edge in bm.edges if len(edge.link_faces) == 1)
            triangles = sum(max(len(face.verts) - 2, 0) for face in bm.faces)
            if vertices:
                xs = [vertex.co.x for vertex in bm.verts]
                ys = [vertex.co.y for vertex in bm.verts]
                zs = [vertex.co.z for vertex in bm.verts]
                bounds = {
                    "min": [min(xs), min(ys), min(zs)],
                    "max": [max(xs), max(ys), max(zs)],
                    "size": [max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)],
                }
            else:
                bounds = None
        finally:
            bm.free()
    finally:
        evaluated.to_mesh_clear()
    return {
        "counts": {
            "vertices": vertices,
            "edges": edges,
            "faces": faces,
            "triangles": triangles,
            "boundary_edges": boundary,
        },
        "bounds": bounds,
    }


def assert_matches_truth(observation, truth):
    counts = observation["data"]["counts"]
    for key, expected in truth["counts"].items():
        assert counts[key] == expected, (key, counts, truth["counts"])
    assert_bounds(observation["data"]["bounds"], truth["bounds"])


def instances_truth(ob):
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    parts = []
    for instance in depsgraph.object_instances:
        if not instance.is_instance:
            continue
        parent = getattr(instance, "parent", None)
        original = getattr(parent, "original", None) if parent is not None else None
        if parent is not ob and original is not ob:
            continue
        parts.append((instance.object, instance.matrix_world.copy()))
    totals = {"vertices": 0, "edges": 0, "faces": 0, "triangles": 0, "boundary_edges": 0}
    minimum = [float("inf"), float("inf"), float("inf")]
    maximum = [float("-inf"), float("-inf"), float("-inf")]
    for instance_object, matrix in parts:
        mesh = instance_object.to_mesh()
        assert mesh is not None
        try:
            bm = bmesh.new()
            try:
                bm.from_mesh(mesh)
                bm.transform(matrix)
                totals["vertices"] += len(bm.verts)
                totals["edges"] += len(bm.edges)
                totals["faces"] += len(bm.faces)
                totals["triangles"] += sum(max(len(face.verts) - 2, 0) for face in bm.faces)
                totals["boundary_edges"] += sum(1 for edge in bm.edges if len(edge.link_faces) == 1)
                for vertex in bm.verts:
                    for axis in range(3):
                        minimum[axis] = min(minimum[axis], vertex.co[axis])
                        maximum[axis] = max(maximum[axis], vertex.co[axis])
            finally:
                bm.free()
        finally:
            instance_object.to_mesh_clear()
    bounds = None
    if totals["vertices"]:
        bounds = {
            "min": minimum,
            "max": maximum,
            "size": [maximum[axis] - minimum[axis] for axis in range(3)],
        }
    return {"instances": len(parts), "counts": totals, "bounds": bounds}


def base_and_live_bevel():
    reset()
    mesh = cube_mesh("BevelMesh")
    ob = link_object("BevelObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")

    base = observe.observe(obj_ref, "base")
    assert base["target"] == obj_ref and base["view"] == "base"
    assert base["coverage"]["view"] == "base" and base["coverage"]["evaluated"] is False
    assert base["coverage"]["complete"] is True and base["coverage"]["unknown"] == []
    assert base["data"]["counts"] == {
        "vertices": 8,
        "edges": 12,
        "faces": 6,
        "triangles": 12,
        "boundary_edges": 0,
        "loose_edges": 0,
        "objects": 1,
        "instances": 0,
    }
    assert_bounds(base["data"]["bounds"], {"min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0], "size": [1.0, 1.0, 1.0]})
    assert base["data"]["empty"] is False
    assert len(base["data"]["vertices"]) == 8 and len(base["data"]["edges"]) == 12 and len(base["data"]["faces"]) == 6
    assert all(len(face) == 4 for face in base["data"]["faces"])
    assert base["data"]["material_indices"] == [0, 0, 0, 0, 0, 0]
    assert len(base["data"]["normals"]["vertex"]) == 8 and len(base["data"]["normals"]["face"]) == 6
    assert obj_ref["id"] in base["revisions"] and mesh_ref["id"] in base["revisions"]

    modifier = ob.modifiers.new("Bevel", "BEVEL")
    modifier.width = 0.1
    modifier.segments = 2
    modifier.limit_method = "ANGLE"
    modifier_ref = resources.adopt_modifier(ob, modifier)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"])["target"]

    base_after = observe.observe(obj_ref, "base")
    assert base_after["digest"] == base["digest"]
    assert base_after["data"]["counts"]["vertices"] == 8 and base_after["data"]["counts"]["faces"] == 6
    assert base_after["coverage"]["modifiers"][0]["type"] == "BEVEL"
    assert base_after["coverage"]["modifiers"][0]["enabled"] is True
    assert base_after["coverage"]["modifiers"][0]["id"] == modifier_ref["id"]

    truth = blender_mesh_truth(ob)
    evaluated = observe.observe(obj_ref, "evaluated")
    assert evaluated["view"] == "evaluated" and evaluated["coverage"]["evaluated"] is True
    assert evaluated["coverage"]["complete"] is True and evaluated["coverage"]["unknown"] == []
    assert evaluated["coverage"]["modifiers"][0]["type"] == "BEVEL"
    assert evaluated["coverage"]["modifiers"][0]["enabled"] is True
    assert evaluated["data"]["counts"]["vertices"] == truth["counts"]["vertices"] == 56
    assert evaluated["data"]["counts"]["faces"] == truth["counts"]["faces"] == 54
    assert evaluated["data"]["counts"]["edges"] == truth["counts"]["edges"] == 108
    assert evaluated["data"]["counts"]["triangles"] == truth["counts"]["triangles"] == 108
    assert evaluated["data"]["counts"]["boundary_edges"] == truth["counts"]["boundary_edges"] == 0
    assert_matches_truth(evaluated, truth)
    assert evaluated["digest"] != base["digest"]
    assert evaluated["revisions"][obj_ref["id"]]["revision"] == obj_ref["revision"]
    assert evaluated["revisions"][modifier_ref["id"]]["revision"] == 1
    assert evaluated["revisions"][mesh_ref["id"]]["revision"] == 1

    index_before = bpy.context.scene.get(resources.INDEX_NAMESPACE)
    namespaces_before = (ob.get(resources.NAMESPACE), mesh.get(resources.NAMESPACE))
    mesh_count_before = len(bpy.data.meshes)
    repeat_one = observe.observe(obj_ref, "evaluated")
    repeat_two = observe.observe(obj_ref, "evaluated")
    assert repeat_one["digest"] == repeat_two["digest"] == evaluated["digest"]
    assert repeat_one["revisions"] == repeat_two["revisions"] == evaluated["revisions"]
    assert repeat_one["target"] == obj_ref and repeat_two["target"] == obj_ref
    assert bpy.context.scene.get(resources.INDEX_NAMESPACE) == index_before
    assert (ob.get(resources.NAMESPACE), mesh.get(resources.NAMESPACE)) == namespaces_before
    assert len(bpy.data.meshes) == mesh_count_before
    assert resources.resolve(obj_ref).ref["revision"] == obj_ref["revision"]
    return {
        "base_counts": base["data"]["counts"],
        "evaluated_counts": evaluated["data"]["counts"],
        "repeated_read_stable": True,
        "revision": obj_ref["revision"],
    }


def disabled_modifier():
    reset()
    mesh = cube_mesh("DisabledMesh")
    ob = link_object("DisabledObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    modifier = ob.modifiers.new("Bevel", "BEVEL")
    modifier.width = 0.1
    modifier.segments = 2
    modifier.show_viewport = False
    modifier_ref = resources.adopt_modifier(ob, modifier)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"])["target"]
    base = observe.observe(obj_ref, "base")
    evaluated = observe.observe(obj_ref, "evaluated")
    truth = blender_mesh_truth(ob)
    assert_matches_truth(evaluated, truth)
    assert evaluated["data"]["counts"]["vertices"] == base["data"]["counts"]["vertices"] == 8
    assert evaluated["data"]["counts"]["faces"] == base["data"]["counts"]["faces"] == 6
    assert evaluated["digest"] == base["digest"]
    assert evaluated["coverage"]["complete"] is True
    assert evaluated["coverage"]["modifiers"][0]["enabled"] is False
    assert evaluated["coverage"]["modifiers"][0]["id"] == modifier_ref["id"]
    assert evaluated["revisions"][modifier_ref["id"]]["revision"] == 1
    assert mesh_ref["id"] in evaluated["revisions"]
    return {"disabled_matches_base": True, "counts": evaluated["data"]["counts"]}


def _gn_cube_tree(name):
    tree = bpy.data.node_groups.new(name, "GeometryNodeTree")
    tree.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    group_out = tree.nodes.new("NodeGroupOutput")
    cube = tree.nodes.new("GeometryNodeMeshCube")
    tree.links.new(cube.outputs["Mesh"], group_out.inputs["Geometry"])
    return tree


def empty_base_gn():
    reset()
    mesh = bpy.data.meshes.new("EmptyMesh")
    ob = link_object("EmptyBaseGN", mesh)
    tree = _gn_cube_tree("GNCubeTree")
    modifier = ob.modifiers.new("GeometryNodes", "NODES")
    modifier.node_group = tree
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    tree_ref = resources.adopt(tree, "node_tree")
    modifier_ref = resources.adopt_modifier(ob, modifier)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"])["target"]

    base = observe.observe(obj_ref, "base")
    assert base["data"]["empty"] is True
    assert base["data"]["bounds"] is None
    assert base["data"]["counts"]["vertices"] == 0
    assert base["data"]["counts"]["faces"] == 0
    assert base["data"]["faces"] == []
    assert base["coverage"]["complete"] is True

    evaluated = observe.observe(obj_ref, "evaluated")
    truth = blender_mesh_truth(ob)
    assert evaluated["data"]["empty"] is False
    assert evaluated["data"]["counts"]["vertices"] == truth["counts"]["vertices"] == 8
    assert evaluated["data"]["counts"]["faces"] == truth["counts"]["faces"] == 6
    assert evaluated["data"]["counts"]["triangles"] == truth["counts"]["triangles"] == 12
    assert_matches_truth(evaluated, truth)
    assert evaluated["digest"] != base["digest"]
    assert evaluated["coverage"]["complete"] is True
    assert evaluated["coverage"]["modifiers"][0]["type"] == "NODES"
    assert evaluated["revisions"][tree_ref["id"]]["revision"] == 1
    assert evaluated["revisions"][modifier_ref["id"]]["revision"] == 1
    assert evaluated["revisions"][mesh_ref["id"]]["revision"] == 1
    return {"base_empty": True, "evaluated_counts": evaluated["data"]["counts"]}


def empty_evaluated_no_output():
    reset()
    mesh = bpy.data.meshes.new("EmptyMesh")
    ob = link_object("EmptyObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    base = observe.observe(obj_ref, "base")
    evaluated = observe.observe(obj_ref, "evaluated")
    for observation in (base, evaluated):
        assert observation["data"]["empty"] is True
        assert observation["data"]["bounds"] is None
        assert observation["data"]["counts"]["vertices"] == 0
        assert observation["data"]["counts"]["faces"] == 0
        assert observation["coverage"]["complete"] is True
        assert observation["coverage"]["unknown"] == []
        assert mesh_ref["id"] in observation["revisions"]
    assert base["digest"] == evaluated["digest"]
    return {"empty": True}


def digest_sensitivity():
    reset()
    mesh = cube_mesh("DigestMesh")
    ob = link_object("DigestObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    baseline = observe.observe(obj_ref, "base")["digest"]

    ob.name = "DigestObjectRenamed"
    mesh.name = "DigestMeshRenamed"
    ob["note"] = "metadata"
    mesh["note"] = "metadata"
    assert observe.observe(obj_ref, "base")["digest"] == baseline

    original = tuple(mesh.vertices[0].co)
    mesh.vertices[0].co.x += 0.5
    moved = observe.observe(obj_ref, "base")
    assert moved["digest"] != baseline
    assert moved["data"]["counts"]["vertices"] == 8
    mesh.vertices[0].co = original
    assert observe.observe(obj_ref, "base")["digest"] == baseline

    mesh.polygons[0].material_index = 1
    assert observe.observe(obj_ref, "base")["digest"] != baseline
    mesh.polygons[0].material_index = 0
    assert observe.observe(obj_ref, "base")["digest"] == baseline

    other_mesh = bpy.data.meshes.new("RetopoMesh")
    other_mesh.from_pydata(CUBE_VERTS, [], [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 6, 5), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)])
    other_mesh.update()
    other = link_object("RetopoObject", other_mesh)
    resources.adopt(other_mesh, "mesh")
    other_ref = resources.adopt(other, "object")
    retopo = observe.observe(other_ref, "base")
    assert retopo["data"]["counts"]["vertices"] == 8
    assert retopo["digest"] != baseline
    assert resources.resolve(mesh_ref).block.as_pointer() == mesh.as_pointer()
    return {"rename_stable": True, "position_changes": True, "topology_changes": True}


def stale_ref_and_revision():
    reset()
    mesh = cube_mesh("RevisionMesh")
    ob = link_object("RevisionObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    old_observation = observe.observe(obj_ref, "base")
    assert old_observation["revisions"][obj_ref["id"]]["revision"] == 1
    ob.location.x = 2.0
    new_ref = revisions.commit_change(obj_ref, ["location"])["target"]
    assert new_ref["revision"] == 2
    expect_error("modeling_revision_conflict", lambda: observe.observe(obj_ref, "base"))
    new_observation = observe.observe(new_ref, "base")
    assert new_observation["target"] == new_ref
    assert new_observation["revisions"][new_ref["id"]]["revision"] == 2
    assert new_observation["digest"] != old_observation["digest"]
    stale = dependencies.staleness(old_observation["revisions"], new_observation["revisions"])
    assert stale["stale"] is True and new_ref["id"] in stale["changed"]
    repeat = observe.observe(new_ref, "base")
    assert repeat["digest"] == new_observation["digest"]
    assert resources.resolve(new_ref).ref["revision"] == 2
    return {"stale_ref_conflict": True, "revision": 2}


def instances_evaluated():
    reset()
    mesh = bpy.data.meshes.new("InstanceBaseMesh")
    ob = link_object("InstanceObject", mesh)
    tree = bpy.data.node_groups.new("GNInstanceTree", "GeometryNodeTree")
    tree.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    group_out = tree.nodes.new("NodeGroupOutput")
    line = tree.nodes.new("GeometryNodeMeshLine")
    line.inputs["Count"].default_value = 3
    line.inputs["Start Location"].default_value = (0.0, 0.0, 0.0)
    line.inputs["Offset"].default_value = (2.0, 0.0, 0.0)
    cube = tree.nodes.new("GeometryNodeMeshCube")
    instance_on_points = tree.nodes.new("GeometryNodeInstanceOnPoints")
    tree.links.new(line.outputs["Mesh"], instance_on_points.inputs["Points"])
    tree.links.new(cube.outputs["Mesh"], instance_on_points.inputs["Instance"])
    tree.links.new(instance_on_points.outputs["Instances"], group_out.inputs["Geometry"])
    modifier = ob.modifiers.new("GeometryNodes", "NODES")
    modifier.node_group = tree
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    resources.adopt(tree, "node_tree")
    resources.adopt_modifier(ob, modifier)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"])["target"]

    base = observe.observe(obj_ref, "base")
    assert base["data"]["empty"] is True
    evaluated = observe.observe(obj_ref, "evaluated")
    truth = instances_truth(ob)
    assert truth["instances"] == 3
    assert evaluated["data"]["counts"]["instances"] == truth["instances"]
    assert evaluated["data"]["counts"]["objects"] == truth["instances"]
    assert evaluated["data"]["counts"]["vertices"] == truth["counts"]["vertices"] == 24
    assert evaluated["data"]["counts"]["faces"] == truth["counts"]["faces"] == 18
    assert evaluated["data"]["counts"]["triangles"] == truth["counts"]["triangles"] == 36
    assert evaluated["data"]["counts"]["edges"] == truth["counts"]["edges"] == 36
    assert evaluated["data"]["counts"]["boundary_edges"] == truth["counts"]["boundary_edges"] == 0
    assert_bounds(evaluated["data"]["bounds"], truth["bounds"])
    assert evaluated["coverage"]["complete"] is True
    assert evaluated["coverage"]["instances"] == {"covered": True, "count": 3}
    assert evaluated["data"]["empty"] is False
    assert evaluated["digest"] != base["digest"]
    return {"instances": truth["instances"], "counts": evaluated["data"]["counts"]}


def mixed_instances_evaluated(use_base=False):
    reset()
    mesh = bpy.data.meshes.new("MixedBase")
    if use_base:
        mesh.from_pydata(CUBE_VERTS[:4], [], [(0, 1, 2, 3)])
        mesh.update()
    ob = link_object("Mixed", mesh)
    ob.location = (10, -3, 2)
    ob.scale = (2, 1, 3)
    tree = bpy.data.node_groups.new("MixedTree", "GeometryNodeTree")
    tree.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    node, link = tree.nodes.new, tree.links.new
    output = node("NodeGroupOutput").inputs["Geometry"]
    if use_base:
        tree.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
        source = node("NodeGroupInput").outputs["Geometry"]
    else:
        source = node("GeometryNodeMeshCube").outputs["Mesh"]
    line = node("GeometryNodeMeshLine")
    line.inputs["Count"].default_value = 2
    line.inputs["Start Location"].default_value = (2, 0, 0)
    line.inputs["Offset"].default_value = (2, 0, 0)
    points = node("GeometryNodeInstanceOnPoints")
    link(line.outputs["Mesh"], points.inputs["Points"])
    link(source, points.inputs["Instance"])
    join = node("GeometryNodeJoinGeometry")
    link(source, join.inputs["Geometry"])
    link(points.outputs["Instances"], join.inputs["Geometry"])
    link(join.outputs["Geometry"], output)
    modifier = ob.modifiers.new("Mixed", "NODES")
    modifier.node_group = tree
    other = ob.copy()
    other.location.x = 100
    bpy.context.scene.collection.objects.link(other)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    tree_ref = resources.adopt(tree, "node_tree")
    resources.adopt_modifier(ob, modifier)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"])["target"]

    base = observe.observe(obj_ref, "base")
    assert base["data"]["counts"]["triangles"] == (2 if use_base else 0)
    primary, live = blender_mesh_truth(ob), instances_truth(ob)
    assert live["instances"] == 2
    expected = {key: value + live["counts"][key] for key, value in primary["counts"].items()}
    expected.update(objects=3, instances=2, loose_edges=0)
    assert expected["triangles"] == (6 if use_base else 36)
    assert expected["boundary_edges"] == (12 if use_base else 0)
    mixed = observe.observe(obj_ref, "evaluated")
    data, coverage = mixed["data"], mixed["coverage"]
    assert data["counts"] == expected, (data["counts"], expected, coverage)
    assert data["space"] == "world" and not data["empty"]
    assert coverage["complete"] and coverage["modifiers_applied"] and not coverage["unknown"]
    assert coverage["instances"] == {"covered": True, "count": 2}
    assert mixed["revisions"][tree_ref["id"]]["revision"] == tree_ref["revision"]
    assert len(data["normals"]["vertex"]) == expected["vertices"]
    assert len(data["normals"]["face"]) == len(data["material_indices"]) == expected["faces"]
    assert observe.observe(obj_ref, "evaluated", include_normals=False)["digest"] == mixed["digest"]

    # Realize the same output in Blender as an independent world-space reference.
    realize = node("GeometryNodeRealizeInstances")
    link(join.outputs["Geometry"], realize.inputs["Geometry"])
    link(realize.outputs["Geometry"], output)
    revisions.commit_change(tree_ref, ["links"])
    truth = blender_mesh_truth(ob)
    assert instances_truth(ob)["instances"] == 0
    assert_matches_truth(mixed, truth)
    realized = observe.observe(obj_ref, "evaluated")
    assert_matches_truth(realized, truth)
    assert realized["data"]["counts"] == dict(expected, objects=1, instances=0)
    assert realized["coverage"]["complete"] and realized["coverage"]["instances"] == {"covered": True, "count": 0}
    assert sorted(data["vertices"]) == sorted(realized["data"]["vertices"])
    return {"mixed": data["counts"], "bounds": data["bounds"], "realized": realized["data"]["counts"]}


def coverage_unknown():
    reset()
    material = bpy.data.materials.new("NoGeometryMaterial")
    material_ref = resources.adopt(material, "material")
    error = expect_error("modeling_coverage_incomplete", lambda: observe.observe(material_ref, "base"))
    coverage = error.details["coverage"]
    assert coverage["complete"] is False and coverage["unknown"]
    assert coverage["view"] == "base"

    empty = bpy.data.objects.new("EmptyNoData", None)
    bpy.context.scene.collection.objects.link(empty)
    empty_ref = resources.adopt(empty, "object")
    for view in ("base", "evaluated"):
        error = expect_error("modeling_coverage_incomplete", lambda view=view: observe.observe(empty_ref, view))
        coverage = error.details["coverage"]
        assert coverage["complete"] is False and coverage["unknown"]
        assert coverage["view"] == view

    mesh = cube_mesh("MeshTarget")
    mesh_ref = resources.adopt(mesh, "mesh")
    observed = observe.observe(mesh_ref, "base")
    assert observed["data"]["counts"]["vertices"] == 8
    assert observed["data"]["counts"]["faces"] == 6
    assert observed["coverage"]["complete"] is True
    return {"incomplete_explicit": True, "mesh_target_ok": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "base_and_live_bevel": base_and_live_bevel,
        "disabled_modifier": disabled_modifier,
        "empty_base_gn": empty_base_gn,
        "empty_evaluated_no_output": empty_evaluated_no_output,
        "digest_sensitivity": digest_sensitivity,
        "stale_ref_and_revision": stale_ref_and_revision,
        "instances_evaluated": instances_evaluated,
        "mixed_generated": mixed_instances_evaluated,
        "mixed_base": lambda: mixed_instances_evaluated(use_base=True),
        "coverage_unknown": coverage_unknown,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("OBSERVE_EVALUATED_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("OBSERVE_EVALUATED " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
