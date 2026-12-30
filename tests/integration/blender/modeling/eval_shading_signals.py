"""Real Blender 4.2.23 shading signals from 4.6 evaluated observations."""

import json
import math
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import observe, resources  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import shading, types  # noqa: E402

TOL = 0.25
PLANE_VERTS = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0)]
CUBE_VERTS = [
    (0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0), (1.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.0, 1.0, 1.0),
]
CUBE_FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
CREASE_VERTS = [
    (0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0),
    (0.0, 1.0, 0.0), (0.0, 1.0, 1.0), (1.0, 1.0, 1.0),
]
CREASE_FACES = [(0, 1, 2, 3), (3, 2, 5, 4)]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def mesh_object(name, verts, faces, *, smooth=True):
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    for poly in mesh.polygons:
        poly.use_smooth = smooth
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    resources.adopt(mesh, "mesh")
    return ob, mesh


def shading_report(ob, *, evidence_hooks=()):
    obj_ref = resources.adopt(ob, "object")
    observation = observe.observe(obj_ref, "evaluated")
    report = shading.observe_shading(obj_ref, evidence_hooks=evidence_hooks)
    data = report.to_dict()
    assert data["view"] == "evaluated"
    assert data["target"]["id"] == obj_ref["id"]
    assert data["digest"] == observation["digest"]
    return obj_ref, observation, report, data


def find_fan(data, faces):
    wanted = set(faces)
    return next((fan for fan in data["smooth_fans"] if set(fan["faces"]) == wanted), None)


def controlled_plane():
    reset()
    ob, _ = mesh_object("ShadePlane", PLANE_VERTS, [(0, 1, 2, 3)])
    _, _, report, data = shading_report(ob)
    assert data["normals_domain"] == "normals"
    assert data["coverage"]["status"] == "complete"
    assert {"normals", "geometry", "shading-attributes", "silhouette"} <= set(data["coverage"]["covered"])
    assert data["custom_normals"]["state"] == "none"
    assert data["custom_normals"]["has_custom_normals"] is False
    assert data["custom_normals"]["sharp_edge_count"] == 0
    assert data["custom_normals"]["smooth_face_count"] == 1
    assert data["suspicious_fans"] == [] and data["deviation_locations"] == [] and data["signals"] == []
    assert len(data["smooth_fans"]) == 4
    assert all(fan["status"] == "flat" for fan in data["smooth_fans"])
    assert data["silhouette"]["boundary_edge_count"] == 4
    assert data["silhouette"]["closed"] is False
    assert data["silhouette"]["curved_tessellation"] is False
    assert data["grade"] is None and data["calibration"]["status"] == "uncalibrated"
    assert report.grade is None
    return {
        "coverage": data["coverage"]["status"],
        "custom_state": data["custom_normals"]["state"],
        "fans": len(data["smooth_fans"]),
        "boundary": data["silhouette"]["boundary_edge_count"],
    }


def evaluated_normals_domains():
    reset()
    flat, _ = mesh_object("FlatPlane", PLANE_VERTS, [(0, 1, 2, 3)], smooth=False)
    smooth, _ = mesh_object("SmoothPlane", PLANE_VERTS, [(0, 1, 2, 3)])
    sharp, mesh = mesh_object("SharpCrease", CREASE_VERTS, CREASE_FACES)
    next(edge for edge in mesh.edges if set(edge.vertices) == {2, 3}).use_edge_sharp = True
    mesh.update()
    weighted, base = mesh_object("WeightedCube", CUBE_VERTS, CUBE_FACES)
    modifier = weighted.modifiers.new("Weighted", "WEIGHTED_NORMAL")
    resources.adopt_modifier(weighted, modifier)
    native = {}
    reported = {}
    for ob in (flat, smooth, sharp, weighted):
        _, _, _, data = shading_report(ob)
        native[ob.name] = ob.evaluated_get(bpy.context.evaluated_depsgraph_get()).data.normals_domain
        reported[ob.name] = data.get("mesh_normals_domain")
        assert data["normals_domain"] == "normals"
        assert data["coverage"]["status"] == "complete" and data["grade"] is None
    assert base.normals_domain == "POINT"
    assert native == {"FlatPlane": "FACE", "SmoothPlane": "POINT", "SharpCrease": "CORNER", "WeightedCube": "CORNER"}, native
    assert reported == native, (reported, native)
    return reported


def support_edges():
    reset()
    ob, _ = mesh_object("SupportCube", CUBE_VERTS, CUBE_FACES)
    modifier = ob.modifiers.new("Bevel", "BEVEL")
    modifier.width = 0.1
    modifier.segments = 2
    modifier.limit_method = "ANGLE"
    resources.adopt_modifier(ob, modifier)
    _, observation, _, data = shading_report(ob)
    assert observation["data"]["counts"]["faces"] == 54
    assert data["coverage"]["status"] == "complete"
    assert data["custom_normals"]["state"] == "none"
    assert data["custom_normals"]["has_custom_normals"] is False
    assert data["custom_normals"]["sharp_edge_count"] == 0
    assert data["custom_normals"]["smooth_face_count"] == 54
    assert data["deviation_locations"] == []
    assert data["suspicious_fans"] == [] and data["signals"] == []
    silhouette = data["silhouette"]
    assert silhouette["closed"] is True and silhouette["curved_tessellation"] is True
    assert silhouette["kind"] == "curved_surface_tessellation"
    assert silhouette["max_adjacent_face_angle_deg"] > TOL
    assert data["grade"] is None
    return {
        "faces": observation["data"]["counts"]["faces"],
        "fans": len(data["smooth_fans"]),
        "max_adjacent_face_angle_deg": silhouette["max_adjacent_face_angle_deg"],
        "deviation_locations": len(data["deviation_locations"]),
    }


def missing_support_crease():
    reset()
    ob, _ = mesh_object("CreaseL", CREASE_VERTS, CREASE_FACES)
    _, _, _, data = shading_report(ob)
    assert data["coverage"]["status"] == "complete"
    assert data["custom_normals"]["state"] == "none"
    assert data["custom_normals"]["sharp_edge_count"] == 0
    assert data["deviation_locations"] == []
    fan = find_fan(data, [0, 1])
    assert fan is not None
    assert fan["max_dihedral_deg"] == pytest_approx(90.0)
    assert fan["status"] == "curved"
    suspicious = data["suspicious_fans"]
    assert suspicious and any(item["reason"] == "smooth_crease_unmarked" for item in suspicious)
    crease = next(item for item in suspicious if item["reason"] == "smooth_crease_unmarked")
    assert crease["max_dihedral_deg"] == pytest_approx(90.0)
    assert crease["status"] == "uncertain" and crease["requires_calibration"] is True
    assert any(signal["code"] == "smooth_crease_unmarked" for signal in data["signals"])
    assert all(signal["status"] in {"signal", "uncertain"} for signal in data["signals"])
    assert data["grade"] is None
    assert data["calibration"]["status"] == "uncalibrated" and data["calibration"]["thresholds"] is None
    silhouette = data["silhouette"]
    assert silhouette["boundary_edge_count"] == 6
    assert silhouette["curved_edge_count"] == 1
    assert silhouette["closed"] is False
    return {
        "fan_dihedral_deg": fan["max_dihedral_deg"],
        "suspicious": [item["reason"] for item in suspicious],
        "signals": [item["code"] for item in data["signals"]],
        "boundary": silhouette["boundary_edge_count"],
    }


def sharp_edge_split():
    reset()
    ob, mesh = mesh_object("SharpL", CREASE_VERTS, CREASE_FACES)
    shared = None
    for edge in mesh.edges:
        if set(edge.vertices) == {2, 3}:
            edge.use_edge_sharp = True
            shared = edge.index
    assert shared is not None
    mesh.update()
    _, _, _, data = shading_report(ob)
    assert data["coverage"]["status"] == "complete"
    assert data["custom_normals"]["state"] == "sharp_edges"
    assert data["custom_normals"]["sharp_edge_count"] == 1
    assert len(data["sharp_edge_locations"]) == 1
    sharp = data["sharp_edge_locations"][0]
    assert sharp["kind"] == "sharp_edge"
    assert sharp["data"]["vertices"] == [2, 3]
    assert sharp["data"]["faces"] == [0, 1]
    assert sharp["data"]["dihedral_deg"] == pytest_approx(90.0)
    assert find_fan(data, [0, 1]) is None
    assert data["deviation_locations"] == []
    assert data["suspicious_fans"] == [] and data["signals"] == []
    assert data["grade"] is None
    return {
        "custom_state": data["custom_normals"]["state"],
        "sharp_edge": sharp["data"],
        "fans": len(data["smooth_fans"]),
        "suspicious": len(data["suspicious_fans"]),
    }


def custom_normals_deviation():
    reset()
    ob, mesh = mesh_object("CustomPlane", PLANE_VERTS, [(0, 1, 2, 3)])
    tilted = (0.0, 0.5, math.sqrt(3.0) / 2.0)
    mesh.normals_split_custom_set([tilted] * len(mesh.loops))
    mesh.update()
    assert mesh.has_custom_normals is True
    _, _, _, data = shading_report(ob)
    assert data["coverage"]["status"] == "complete"
    assert data["custom_normals"]["state"] == "custom_normals"
    assert data["custom_normals"]["has_custom_normals"] is True
    assert data["suspicious_fans"] and data["suspicious_fans"][0]["reason"] == "corner_normal_deviation"
    assert len(data["deviation_locations"]) == 4
    for location in data["deviation_locations"]:
        assert location["kind"] == "corner_normal"
        assert location["data"]["face"] == 0
        assert abs(location["data"]["deviation_deg"] - 30.0) <= TOL
    signal = next(item for item in data["signals"] if item["code"] == "corner_normal_deviation")
    assert signal["status"] == "signal" and signal["calibration_status"] == "uncalibrated"
    assert data["grade"] is None
    return {
        "custom_state": data["custom_normals"]["state"],
        "deviations": [round(item["data"]["deviation_deg"], 3) for item in data["deviation_locations"]],
        "signals": [item["code"] for item in data["signals"]],
    }


def low_segment_sphere():
    reset()
    bpy.ops.mesh.primitive_uv_sphere_add(segments=8, ring_count=4, radius=1.0)
    ob = bpy.context.active_object
    assert ob is not None and ob.type == "MESH"
    for poly in ob.data.polygons:
        poly.use_smooth = True
    ob.data.update()
    resources.adopt(ob.data, "mesh")
    _, _, _, data = shading_report(ob)
    assert data["coverage"]["status"] == "complete"
    assert data["custom_normals"]["state"] == "none"
    assert data["custom_normals"]["has_custom_normals"] is False
    assert data["custom_normals"]["sharp_edge_count"] == 0
    assert data["deviation_locations"] == []
    assert data["suspicious_fans"] == [] and data["signals"] == []
    silhouette = data["silhouette"]
    assert silhouette["closed"] is True and silhouette["curved_tessellation"] is True
    assert silhouette["kind"] == "curved_surface_tessellation"
    assert silhouette["boundary_edge_count"] == 0
    assert silhouette["max_adjacent_face_angle_deg"] > TOL
    assert data["grade"] is None
    return {
        "silhouette_kind": silhouette["kind"],
        "max_adjacent_face_angle_deg": silhouette["max_adjacent_face_angle_deg"],
        "deviation_locations": len(data["deviation_locations"]),
        "suspicious": len(data["suspicious_fans"]),
    }


def render_evidence_hook():
    reset()
    ob, _ = mesh_object("HookPlane", PLANE_VERTS, [(0, 1, 2, 3)])
    hook = {"kind": "image", "ref": "render:front", "evidence_id": "ev-1"}
    _, _, _, data = shading_report(ob, evidence_hooks=[hook])
    assert data["evidence_hooks"] == [hook]
    assert data["grade"] is None
    for bad in (
        {"kind": "observation", "ref": "obs-1"},
        {"kind": "image", "ref": ""},
        {"ref": "render:front"},
    ):
        try:
            shading.observe_shading(resources.adopt(ob, "object"), evidence_hooks=[bad])
        except types.EvaluationValidationError as error:
            assert error.code in {"invalid-value", "invalid-type", "missing-field"}
        else:
            raise AssertionError("invalid evidence hook accepted: %r" % (bad,))
    return {"hooks": data["evidence_hooks"]}


def pytest_approx(value):
    class Approx:
        def __eq__(self, other):
            return abs(float(other) - float(value)) <= TOL

    return Approx()


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "controlled_plane": controlled_plane,
        "support_edges": support_edges,
        "missing_support_crease": missing_support_crease,
        "sharp_edge_split": sharp_edge_split,
        "custom_normals_deviation": custom_normals_deviation,
        "low_segment_sphere": low_segment_sphere,
        "render_evidence_hook": render_evidence_hook,
        "evaluated_normals_domains": evaluated_normals_domains,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("EVAL_SHADING_SIGNALS_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("EVAL_SHADING_SIGNALS " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
