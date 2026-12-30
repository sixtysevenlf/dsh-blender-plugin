"""Real Blender 4.2 core topology facts: live Bevel/GN, world space, synthetic cases, rename stability."""

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import observe, resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import coverage as cov  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import topology  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402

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
CUBE_EDGES = [
    (0, 1),
    (1, 2),
    (2, 3),
    (3, 0),
    (4, 5),
    (5, 6),
    (6, 7),
    (7, 4),
    (0, 4),
    (1, 5),
    (2, 6),
    (3, 7),
]
CUBE_FACES = [
    (0, 3, 2, 1),
    (4, 5, 6, 7),
    (0, 1, 5, 4),
    (1, 2, 6, 5),
    (2, 3, 7, 6),
    (3, 0, 4, 7),
]
RULE_VERSION = ev.RulePackVersion("evaluation-rules", "v1", "a" * 64)


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def mesh_from_pydata(name, vertices, edges, faces):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, edges, faces)
    mesh.update()
    return mesh


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def assert_close(actual, expected, tolerance=1e-6, label=""):
    assert actual is not None and expected is not None, (label, actual, expected)
    for a, e in zip(actual, expected):
        assert abs(a - e) <= tolerance, (label, actual, expected)


def assert_bounds(actual, expected, tolerance=1e-6, label=""):
    if expected is None:
        assert actual is None
        return
    assert actual is not None, label
    for key in ("min", "max", "size"):
        assert_close(actual[key], expected[key], tolerance, label + "." + key)


def independent_truth(ob):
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
            bm.verts.ensure_lookup_table()
            bm.edges.ensure_lookup_table()
            bm.faces.ensure_lookup_table()
            face_types = {"triangle": 0, "quad": 0, "ngon": 0}
            for face in bm.faces:
                count = len(face.verts)
                if count == 3:
                    face_types["triangle"] += 1
                elif count == 4:
                    face_types["quad"] += 1
                else:
                    face_types["ngon"] += 1
            boundary = sum(1 for edge in bm.edges if len(edge.link_faces) == 1)
            non_manifold = sum(1 for edge in bm.edges if len(edge.link_faces) > 2)
            loose_edges = sum(1 for edge in bm.edges if len(edge.link_faces) == 0)
            loose_vertices = sum(1 for vertex in bm.verts if len(vertex.link_edges) == 0 and len(vertex.link_faces) == 0)
            degenerate_edges = sum(
                1
                for edge in bm.edges
                if edge.verts[0] == edge.verts[1] or (edge.verts[0].co - edge.verts[1].co).length <= 1e-12
            )
            degenerate_faces = sum(1 for face in bm.faces if face.calc_area() <= 1e-12)
            winding_inconsistent = 0
            for edge in bm.edges:
                loops = list(edge.link_loops)
                if len(loops) != 2:
                    continue
                first = 1 if loops[0].vert == edge.verts[0] else -1
                second = 1 if loops[1].vert == edge.verts[0] else -1
                if first == second:
                    winding_inconsistent += 1
            closed_manifold = (
                len(bm.faces) > 0
                and boundary == 0
                and non_manifold == 0
                and loose_edges == 0
                and loose_vertices == 0
            )
            signed_volume = None
            if closed_manifold:
                volume = 0.0
                for face in bm.faces:
                    points = [vertex.co for vertex in face.verts]
                    p0 = points[0]
                    for index in range(1, len(points) - 1):
                        volume += p0.dot(points[index].cross(points[index + 1])) / 6.0
                signed_volume = volume
            bounds = None
            if len(bm.verts):
                xs = [vertex.co.x for vertex in bm.verts]
                ys = [vertex.co.y for vertex in bm.verts]
                zs = [vertex.co.z for vertex in bm.verts]
                bounds = {
                    "min": [min(xs), min(ys), min(zs)],
                    "max": [max(xs), max(ys), max(zs)],
                    "size": [max(xs) - min(xs), max(ys) - min(ys), max(zs) - min(zs)],
                }
            counts = {
                "vertices": len(bm.verts),
                "edges": len(bm.edges),
                "faces": len(bm.faces),
                "triangles": sum(max(len(face.verts) - 2, 0) for face in bm.faces),
                "boundary_edges": boundary,
                "non_manifold_edges": non_manifold,
                "loose_edges": loose_edges,
                "loose_vertices": loose_vertices,
                "degenerate_edges": degenerate_edges,
                "degenerate_faces": degenerate_faces,
                "winding_inconsistent_edges": winding_inconsistent,
            }
        finally:
            bm.free()
    finally:
        evaluated.to_mesh_clear()
    return {
        "counts": counts,
        "face_types": face_types,
        "closed_manifold": closed_manifold,
        "signed_volume": signed_volume,
        "bounds": bounds,
    }


def compare_with_truth(observation, truth, label):
    data = observation.data
    counts = data["counts"]
    for key, expected in truth["counts"].items():
        assert counts[key] == expected, (label, key, counts[key], expected)
    assert data["face_types"] == truth["face_types"], (label, data["face_types"], truth["face_types"])
    assert data["closed_manifold"] == truth["closed_manifold"], label
    if truth["signed_volume"] is None:
        assert data["signed_volume"] is None, label
    else:
        assert abs(data["signed_volume"] - truth["signed_volume"]) <= 1e-5, (label, data["signed_volume"], truth["signed_volume"])
    for key in (
        "boundary_edges",
        "non_manifold_edges",
        "loose_edges",
        "loose_vertices",
        "degenerate_edges",
        "degenerate_faces",
        "winding_inconsistent_edges",
    ):
        assert len(data[key]) == counts[key], (label, key, len(data[key]), counts[key])
    assert observation.coverage.status is cov.CoverageStatus.PARTIAL, label
    assert "topology.core" in observation.coverage.covered
    gaps = {(gap.domain, gap.reason) for gap in observation.coverage.gaps}
    assert ("self-intersection", "not-implemented") in gaps
    assert ("normal-vectors", "not-implemented") in gaps
    return {
        "counts": dict(counts),
        "face_types": dict(data["face_types"]),
        "closed_manifold": bool(data["closed_manifold"]),
    }


def live_bevel_object():
    reset()
    mesh = mesh_from_pydata("BevelMesh", CUBE_VERTS, CUBE_EDGES, CUBE_FACES)
    ob = link_object("BevelObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    modifier = ob.modifiers.new("Bevel", "BEVEL")
    modifier.width = 0.1
    modifier.segments = 2
    modifier.limit_method = "ANGLE"
    resources.adopt_modifier(ob, modifier)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"])["target"]
    base_observation = topology.topology_observation(observe.observe(obj_ref, "base"))
    assert base_observation.view is ev.ObservationView.BASE
    assert base_observation.coverage.status is cov.CoverageStatus.UNAVAILABLE
    assert ("topology.core", "evaluated-view-required") in {
        (gap.domain, gap.reason) for gap in base_observation.coverage.gaps
    }
    raw = observe.observe(obj_ref, "evaluated")
    observation = topology.topology_observation(raw)
    truth = independent_truth(ob)
    summary = compare_with_truth(observation, truth, "live_bevel")
    assert observation.target == ev.ResourceRef.from_dict(obj_ref)
    assert observation.digest == raw["digest"]
    assert observation.data["counts"]["vertices"] == 56
    assert observation.data["counts"]["faces"] == 54
    assert observation.data["counts"]["boundary_edges"] == 0
    assert observation.data["counts"]["degenerate_faces"] == 0
    return summary


def gn_object():
    reset()
    mesh = bpy.data.meshes.new("EmptyGNMesh")
    ob = link_object("GNObject", mesh)
    tree = bpy.data.node_groups.new("TopologyCubeTree", "GeometryNodeTree")
    tree.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    group_out = tree.nodes.new("NodeGroupOutput")
    cube = tree.nodes.new("GeometryNodeMeshCube")
    tree.links.new(cube.outputs["Mesh"], group_out.inputs["Geometry"])
    modifier = ob.modifiers.new("GeometryNodes", "NODES")
    modifier.node_group = tree
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    resources.adopt(tree, "node_tree")
    resources.adopt_modifier(ob, modifier)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"])["target"]
    base = topology.topology_observation(observe.observe(obj_ref, "base"))
    assert base.coverage.status is cov.CoverageStatus.UNAVAILABLE
    raw = observe.observe(obj_ref, "evaluated")
    observation = topology.topology_observation(raw)
    truth = independent_truth(ob)
    summary = compare_with_truth(observation, truth, "gn_object")
    assert observation.data["counts"]["vertices"] == 8
    assert observation.data["counts"]["faces"] == 6
    assert observation.data["face_types"] == {"triangle": 0, "quad": 6, "ngon": 0}
    assert observation.data["closed_manifold"] is True
    return summary


def synthetic_cases():
    reset()
    box_mesh = mesh_from_pydata("ClosedBox", CUBE_VERTS, CUBE_EDGES, CUBE_FACES)
    box = link_object("ClosedBoxObject", box_mesh)
    resources.adopt(box_mesh, "mesh")
    box_ref = resources.adopt(box, "object")
    box_obs = topology.topology_observation(observe.observe(box_ref, "evaluated"))
    box_truth = independent_truth(box)
    box_summary = compare_with_truth(box_obs, box_truth, "closed_box")
    assert box_obs.data["counts"]["boundary_edges"] == 0
    assert box_obs.data["closed_manifold"] is True
    assert box_obs.data["inverted_shell"] is False
    assert abs(box_obs.data["signed_volume"] - 1.0) <= 1e-5

    sheet_verts = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0)]
    sheet_mesh = mesh_from_pydata("OpenSheet", sheet_verts, [(0, 1), (1, 2), (2, 3), (3, 0)], [(0, 1, 2, 3)])
    sheet = link_object("OpenSheetObject", sheet_mesh)
    sheet.location = (2.0, 3.0, 4.0)
    sheet.rotation_euler = (0.0, 0.0, math.radians(90.0))
    sheet.scale = (2.0, 1.0, 1.0)
    resources.adopt(sheet_mesh, "mesh")
    sheet_ref = resources.adopt(sheet, "object")
    sheet_obs = topology.topology_observation(observe.observe(sheet_ref, "evaluated"))
    sheet_truth = independent_truth(sheet)
    sheet_summary = compare_with_truth(sheet_obs, sheet_truth, "open_sheet")
    assert sheet_obs.data["counts"]["boundary_edges"] == 4
    assert sheet_obs.data["closed_manifold"] is False
    assert sheet_obs.data["signed_volume"] is None
    assert len(sheet_obs.data["boundary_edges"]) == 4
    assert_bounds(sheet_obs.data["regions"]["boundary_edges"], sheet_truth["bounds"], 1e-5, "sheet")
    assert sheet_obs.data["regions"]["boundary_edges"]["min"][0] > 0.5
    assert sheet_obs.data["regions"]["boundary_edges"]["max"][1] > 4.0
    for locator in sheet_obs.data["boundary_edges"]:
        assert len(locator["positions"]) == 2
        assert any(value not in (0.0, 1.0) for position in locator["positions"] for value in position)

    degenerate_verts = [
        (0.0, 0.0, 0.0),
        (1.0, 0.0, 0.0),
        (0.0, 1.0, 0.0),
        (0.0, 0.0, 0.0),
        (5.0, 5.0, 5.0),
        (6.0, 5.0, 5.0),
        (7.0, 7.0, 7.0),
    ]
    degenerate_edges = [(0, 1), (1, 2), (2, 0), (0, 3), (4, 5)]
    degenerate_mesh = mesh_from_pydata("Degenerate", degenerate_verts, degenerate_edges, [(0, 1, 2)])
    degenerate = link_object("DegenerateObject", degenerate_mesh)
    resources.adopt(degenerate_mesh, "mesh")
    degenerate_ref = resources.adopt(degenerate, "object")
    degenerate_obs = topology.topology_observation(observe.observe(degenerate_ref, "evaluated"))
    degenerate_truth = independent_truth(degenerate)
    degenerate_summary = compare_with_truth(degenerate_obs, degenerate_truth, "degenerate")
    assert degenerate_obs.data["counts"]["degenerate_edges"] == 1
    assert degenerate_obs.data["degenerate_edges"][0]["reason"] == "zero-length"
    assert degenerate_obs.data["counts"]["loose_vertices"] == 1
    assert degenerate_obs.data["loose_vertices"][0]["vertex"] == 6
    assert any(tuple(item["vertices"]) == (4, 5) for item in degenerate_obs.data["loose_edges"])

    flipped_faces = [list(face) for face in CUBE_FACES]
    flipped_faces[0] = list(reversed(flipped_faces[0]))
    flipped_mesh = mesh_from_pydata("FlippedFace", CUBE_VERTS, CUBE_EDGES, flipped_faces)
    flipped = link_object("FlippedFaceObject", flipped_mesh)
    resources.adopt(flipped_mesh, "mesh")
    flipped_ref = resources.adopt(flipped, "object")
    flipped_obs = topology.topology_observation(observe.observe(flipped_ref, "evaluated"))
    flipped_truth = independent_truth(flipped)
    flipped_summary = compare_with_truth(flipped_obs, flipped_truth, "flipped_face")
    assert flipped_obs.data["closed_manifold"] is True
    assert flipped_obs.data["counts"]["winding_inconsistent_edges"] == 4
    assert flipped_obs.data["closed_solid_winding_inconsistent"] is True
    assert flipped_obs.data["inverted_shell"] is False

    inverted_faces = [tuple(reversed(face)) for face in CUBE_FACES]
    inverted_mesh = mesh_from_pydata("InvertedShell", CUBE_VERTS, CUBE_EDGES, inverted_faces)
    inverted = link_object("InvertedShellObject", inverted_mesh)
    resources.adopt(inverted_mesh, "mesh")
    inverted_ref = resources.adopt(inverted, "object")
    inverted_obs = topology.topology_observation(observe.observe(inverted_ref, "evaluated"))
    inverted_truth = independent_truth(inverted)
    inverted_summary = compare_with_truth(inverted_obs, inverted_truth, "inverted_shell")
    assert inverted_obs.data["closed_manifold"] is True
    assert inverted_obs.data["counts"]["winding_inconsistent_edges"] == 0
    assert inverted_obs.data["signed_volume"] < 0
    assert inverted_obs.data["inverted_shell"] is True
    return {
        "closed_box": box_summary,
        "open_sheet": sheet_summary,
        "degenerate": degenerate_summary,
        "flipped_face": flipped_summary,
        "inverted_shell": inverted_summary,
    }


def rename_stability():
    reset()
    mesh = mesh_from_pydata("RenameMesh", CUBE_VERTS, CUBE_EDGES, CUBE_FACES)
    ob = link_object("RenameObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    first_raw = observe.observe(obj_ref, "evaluated")
    first = topology.topology_observation(first_raw)
    ob.name = "RenamedObject"
    mesh.name = "RenamedMesh"
    ob["note"] = "display metadata only"
    mesh["note"] = "display metadata only"
    second_raw = observe.observe(obj_ref, "evaluated")
    second = topology.topology_observation(second_raw)
    assert second_raw["digest"] == first_raw["digest"]
    assert second.digest == first.digest
    assert second.content_digest() == first.content_digest()
    assert second.revisions == first.revisions
    reference = first.evidence_ref("ev-rename", RULE_VERSION)
    stale = reference.staleness(current_revisions=second.revisions, current_rule_version=RULE_VERSION)
    assert "resource-revision" not in stale and "rule-version" not in stale
    assert stale == ("coverage-incomplete",)
    assert reference.digest == second.content_digest()
    return {"digest": second.digest, "content_digest": second.content_digest(), "rename_stable": True}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "live_bevel_object": live_bevel_object,
        "gn_object": gn_object,
        "synthetic_cases": synthetic_cases,
        "rename_stability": rename_stability,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("EVAL_TOPOLOGY_CORE_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("EVAL_TOPOLOGY_CORE " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
