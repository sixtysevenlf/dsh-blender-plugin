"""Real Blender 4.2 advanced structural topology facts: valence/poles, dihedral extremes, non-manifold neighborhoods."""

import json
import math
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import observe, resources  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import coverage as cov  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import topology_advanced as adv  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402

FORBIDDEN_JUDGEMENT_KEYS = {"verdict", "fail", "pass", "grade", "score"}


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def edges_from_faces(faces):
    seen = {}
    for face in faces:
        count = len(face)
        for index in range(count):
            a = int(face[index])
            b = int(face[(index + 1) % count])
            key = (a, b) if a <= b else (b, a)
            seen[key] = [key[0], key[1]]
    return list(seen.values())


def make_object(name, vertices, faces):
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata(vertices, edges_from_faces(faces), faces)
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    resources.adopt(mesh, "mesh")
    ref = resources.adopt(ob, "object")
    return ob, ref


def grid_geometry(nx=3, ny=3):
    def index(x, y):
        return y * (nx + 1) + x

    vertices = [(float(x), float(y), 0.0) for y in range(ny + 1) for x in range(nx + 1)]
    faces = []
    for y in range(ny):
        for x in range(nx):
            faces.append([index(x, y), index(x + 1, y), index(x + 1, y + 1), index(x, y + 1)])
    return vertices, faces


def sphere_geometry(u=8, rings=4):
    vertices = [(0.0, 0.0, 1.0)]
    for ring in range(1, rings + 1):
        theta = math.pi * ring / (rings + 1)
        z = math.cos(theta)
        radius = math.sin(theta)
        for segment in range(u):
            phi = 2.0 * math.pi * segment / u
            vertices.append((radius * math.cos(phi), radius * math.sin(phi), z))
    bottom = len(vertices)
    vertices.append((0.0, 0.0, -1.0))

    def ring_index(ring, segment):
        return 1 + (ring - 1) * u + (segment % u)

    faces = []
    for segment in range(u):
        faces.append([0, ring_index(1, segment + 1), ring_index(1, segment)])
    for ring in range(1, rings):
        for segment in range(u):
            faces.append(
                [
                    ring_index(ring, segment),
                    ring_index(ring, segment + 1),
                    ring_index(ring + 1, segment + 1),
                    ring_index(ring + 1, segment),
                ]
            )
    for segment in range(u):
        faces.append([bottom, ring_index(rings, segment), ring_index(rings, segment + 1)])
    return vertices, faces


def cylinder_geometry(u=8):
    vertices = []
    for z in (-1.0, 1.0):
        for segment in range(u):
            phi = 2.0 * math.pi * segment / u
            vertices.append((math.cos(phi), math.sin(phi), z))
    faces = []
    for segment in range(u):
        following = (segment + 1) % u
        faces.append([segment, following, u + following, u + segment])
    faces.append([u + segment for segment in range(u)])
    faces.append([segment for segment in reversed(range(u))])
    return vertices, faces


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
            bm.verts.index_update()
            bm.edges.index_update()
            bm.faces.index_update()
            valences = {vertex.index: len(vertex.link_edges) for vertex in bm.verts}
            boundary_vertices = set()
            for edge in bm.edges:
                if len(edge.link_faces) == 1:
                    for vertex in edge.verts:
                        boundary_vertices.add(vertex.index)
            histogram = {}
            for valence in valences.values():
                key = str(valence)
                histogram[key] = histogram.get(key, 0) + 1
            non_four = sorted(index for index, valence in valences.items() if valence != 4)
            poles = sorted(index for index in non_four if index not in boundary_vertices)
            pole_positions = sorted(
                tuple(round(float(component), 5) for component in bm.verts[index].co) for index in poles
            )
            dihedral_angles = []
            for edge in bm.edges:
                if len(edge.link_faces) == 2:
                    dihedral_angles.append(math.degrees(edge.calc_face_angle(0.0)))
            creased = [angle for angle in dihedral_angles if angle > 1e-6]
            non_manifold = []
            for edge in bm.edges:
                if len(edge.link_faces) > 2:
                    vertex_indices = sorted(vertex.index for vertex in edge.verts)
                    non_manifold.append(
                        {
                            "vertices": vertex_indices,
                            "faces": sorted(face.index for face in edge.link_faces),
                            "endpoint_valences": [valences[index] for index in vertex_indices],
                        }
                    )
            non_quad = sorted(face.index for face in bm.faces if len(face.verts) != 4)
            return {
                "valence_histogram": histogram,
                "non_four_count": len(non_four),
                "poles_count": len(poles),
                "pole_positions": pole_positions,
                "dihedral_angles": dihedral_angles,
                "creased_count": len(creased),
                "non_manifold": non_manifold,
                "non_quad": non_quad,
            }
        finally:
            bm.free()
    finally:
        evaluated.to_mesh_clear()


def assert_no_judgement(data):
    assert not (set(data) & FORBIDDEN_JUDGEMENT_KEYS)
    for fact in data["contextual_facts"]:
        assert not (set(fact) & FORBIDDEN_JUDGEMENT_KEYS)


def compare_with_truth(observation, truth, label):
    data = ev.thaw_json(observation.data)
    assert data["valence_histogram"] == truth["valence_histogram"], (label, data["valence_histogram"], truth["valence_histogram"])
    assert data["counts"]["non_four_valence_vertices"] == truth["non_four_count"], label
    assert data["counts"]["poles"] == truth["poles_count"], label
    assert (
        sorted(tuple(round(float(component), 5) for component in item["position"]) for item in data["poles"])
        == truth["pole_positions"]
    ), label
    assert data["counts"]["dihedral_edges_measured"] == len(truth["dihedral_angles"]), label
    if truth["dihedral_angles"]:
        summary = data["dihedral_angle_degrees"]
        assert summary is not None, label
        assert abs(summary["max"] - max(truth["dihedral_angles"])) <= 1e-3, (label, summary, max(truth["dihedral_angles"]))
        assert abs(summary["min"] - min(truth["dihedral_angles"])) <= 1e-3, (label, summary, min(truth["dihedral_angles"]))
        mean = sum(truth["dihedral_angles"]) / len(truth["dihedral_angles"])
        assert abs(summary["mean"] - mean) <= 1e-3, (label, summary, mean)
    else:
        assert data["dihedral_angle_degrees"] is None, label
    assert data["counts"]["creased_edges"] == truth["creased_count"], label
    assert data["counts"]["non_manifold_neighborhoods"] == len(truth["non_manifold"]), label
    for item, expected in zip(data["non_manifold_neighborhoods"], truth["non_manifold"]):
        assert item["vertices"] == expected["vertices"], label
        assert item["faces"] == expected["faces"], label
        assert item["endpoint_valences"] == expected["endpoint_valences"], label
    assert data["counts"]["non_quad_faces"] == len(truth["non_quad"]), label
    assert sorted(item["face"] for item in data["non_quad_faces"]) == truth["non_quad"], label
    assert_no_judgement(data)
    assert observation.coverage.status is cov.CoverageStatus.PARTIAL, label
    assert "topology.advanced.valence" in observation.coverage.covered, label
    gaps = {(gap.domain, gap.reason) for gap in observation.coverage.gaps}
    assert ("edge-flow-continuity", "not-implemented") in gaps, label
    assert ("subdivision-support", "uncalibrated") in gaps, label
    return {
        "valence_histogram": dict(data["valence_histogram"]),
        "poles": data["counts"]["poles"],
        "dihedral_measured": data["counts"]["dihedral_edges_measured"],
        "creased_edges": data["counts"]["creased_edges"],
        "non_quad_faces": data["counts"]["non_quad_faces"],
        "non_manifold": data["counts"]["non_manifold_neighborhoods"],
    }


def quad_grid_case():
    reset()
    vertices, faces = grid_geometry()
    ob, ref = make_object("QuadGrid", vertices, faces)
    raw = observe.observe(ref, "evaluated")
    observation = adv.advanced_observation(raw)
    truth = independent_truth(ob)
    summary = compare_with_truth(observation, truth, "quad_grid")
    data = ev.thaw_json(observation.data)
    assert data["counts"]["poles"] == 0
    assert data["dihedral_angle_degrees"] == {"min": 0.0, "max": 0.0, "mean": 0.0}
    assert data["counts"]["creased_edges"] == 0
    return summary


def sphere_case():
    reset()
    vertices, faces = sphere_geometry()
    ob, ref = make_object("SphereSubdivision", vertices, faces)
    raw = observe.observe(ref, "evaluated")
    observation = adv.advanced_observation(raw)
    truth = independent_truth(ob)
    summary = compare_with_truth(observation, truth, "sphere")
    data = ev.thaw_json(observation.data)
    assert data["counts"]["poles"] == 2
    pole_z = sorted(round(float(item["position"][2]), 3) for item in data["poles"])
    assert pole_z == [-1.0, 1.0]
    assert data["counts"]["non_quad_faces"] == 16
    assert data["counts"]["dihedral_edges_measured"] > 0
    assert data["dihedral_angle_degrees"]["max"] > 0.0
    return summary


def cylinder_case():
    reset()
    vertices, faces = cylinder_geometry()
    ob, ref = make_object("CylinderSubdivision", vertices, faces)
    raw = observe.observe(ref, "evaluated")
    observation = adv.advanced_observation(raw)
    truth = independent_truth(ob)
    summary = compare_with_truth(observation, truth, "cylinder")
    data = ev.thaw_json(observation.data)
    assert data["counts"]["non_quad_faces"] == 2
    assert data["counts"]["dihedral_edges_measured"] > 0
    assert data["counts"]["non_planar_faces"] == 0
    return summary


def folded_sheet_case():
    reset()
    vertices = [
        (0.0, 0.0, 0.0),
        (0.0, 1.0, 0.0),
        (1.0, 1.0, 0.0),
        (1.0, 0.0, 0.0),
        (0.0, 0.0, 1.0),
        (0.0, 1.0, 1.0),
    ]
    faces = [[0, 1, 2, 3], [1, 0, 4, 5]]
    ob, ref = make_object("FoldedSheet", vertices, faces)
    raw = observe.observe(ref, "evaluated")
    observation = adv.advanced_observation(raw)
    truth = independent_truth(ob)
    summary = compare_with_truth(observation, truth, "folded_sheet")
    data = ev.thaw_json(observation.data)
    assert data["counts"]["dihedral_edges_measured"] == 1
    assert abs(data["dihedral_angle_degrees"]["min"] - 90.0) <= 1e-3
    assert abs(data["dihedral_angle_degrees"]["max"] - 90.0) <= 1e-3
    assert data["counts"]["creased_edges"] == 1
    edge = data["max_dihedral_edge"]
    assert edge["vertices"] == [0, 1]
    assert edge["faces"] == [0, 1]
    assert abs(edge["angle_degrees"] - 90.0) <= 1e-3
    assert data["counts"]["non_planar_faces"] == 0
    return summary


def non_planar_and_non_manifold_case():
    reset()
    vertices = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.5), (0.0, 1.0, 0.0)]
    ob, ref = make_object("NonPlanarQuad", vertices, [[0, 1, 2, 3]])
    observation = adv.advanced_observation(observe.observe(ref, "evaluated"))
    data = ev.thaw_json(observation.data)
    assert data["counts"]["non_planar_faces"] == 1
    face = data["non_planar_faces"][0]
    assert face["face"] == 0
    assert face["vertices"] == [0, 1, 2, 3]
    assert face["deviation"] > 0.1
    assert_no_judgement(data)

    reset()
    vertices = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0), (0.0, -1.0, 0.0)]
    faces = [[0, 1, 2], [0, 1, 3], [0, 1, 4]]
    ob, ref = make_object("NonManifoldFan", vertices, faces)
    observation = adv.advanced_observation(observe.observe(ref, "evaluated"))
    truth = independent_truth(ob)
    summary = compare_with_truth(observation, truth, "non_manifold")
    data = ev.thaw_json(observation.data)
    assert data["counts"]["non_manifold_neighborhoods"] == 1
    neighborhood = data["non_manifold_neighborhoods"][0]
    assert neighborhood["vertices"] == [0, 1]
    assert neighborhood["faces"] == [0, 1, 2]
    assert len(data["non_manifold_vertices"]) == 2
    return {"non_planar_deviation": face["deviation"], "non_manifold": summary}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "quad_grid": quad_grid_case,
        "sphere": sphere_case,
        "cylinder": cylinder_case,
        "folded_sheet": folded_sheet_case,
        "non_planar_and_non_manifold": non_planar_and_non_manifold_case,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("EVAL_TOPOLOGY_ADVANCED_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("EVAL_TOPOLOGY_ADVANCED " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
