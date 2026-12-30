# -*- coding: utf-8 -*-
"""Shading signal extraction: smooth fans, sharp/custom normals, deviation and coverage."""

from __future__ import annotations

import json
import math
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling.evaluation import shading as sh  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402

RID = "00000000-0000-4000-8000-000000000001"
DIGEST = "a" * 64
TOL = 0.25


def norm(vector):
    length = math.sqrt(sum(float(value) ** 2 for value in vector))
    if length <= 1e-12:
        return [0.0, 0.0, 0.0]
    return [float(value) / length for value in vector]


def cross(a, b):
    return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]


def sub(a, b):
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]


def dot(a, b):
    return sum(x * y for x, y in zip(a, b))


def angle_deg(a, b):
    value = max(-1.0, min(1.0, dot(norm(a), norm(b))))
    return math.degrees(math.acos(value))


def face_normal(vertices, face):
    normal = [0.0, 0.0, 0.0]
    count = len(face)
    for index in range(count):
        current = vertices[face[index]]
        following = vertices[face[(index + 1) % count]]
        normal[0] += (current[1] - following[1]) * (current[2] + following[2])
        normal[1] += (current[2] - following[2]) * (current[0] + following[0])
        normal[2] += (current[0] - following[0]) * (current[1] + following[1])
    return norm(normal)


def corner_angle(vertices, face, index):
    count = len(face)
    point = vertices[face[index]]
    first = sub(vertices[face[(index - 1) % count]], point)
    second = sub(vertices[face[(index + 1) % count]], point)
    if math.sqrt(dot(first, first)) <= 1e-12 or math.sqrt(dot(second, second)) <= 1e-12:
        return 0.0
    return math.acos(max(-1.0, min(1.0, dot(norm(first), norm(second)))))


def vertex_normals(vertices, faces):
    result = []
    for vertex_index in range(len(vertices)):
        acc = [0.0, 0.0, 0.0]
        for face in faces:
            if vertex_index in face:
                normal = face_normal(vertices, face)
                weight = corner_angle(vertices, face, face.index(vertex_index))
                for axis in range(3):
                    acc[axis] += normal[axis] * weight
        result.append(norm(acc))
    return result


def unique_edges(faces):
    edges = []
    seen = set()
    for face in faces:
        for index in range(len(face)):
            a, b = face[index], face[(index + 1) % len(face)]
            key = (a, b) if a <= b else (b, a)
            if key not in seen:
                seen.add(key)
                edges.append([key[0], key[1]])
    return edges


def observation(vertices, faces, face_normals, vertex_normals, *, view="evaluated", complete=True, unknown=None):
    edges = unique_edges(faces)
    return {
        "target": {"id": RID, "kind": "object", "revision": 1, "generation": 0},
        "view": view,
        "revisions": {
            RID: {"kind": "object", "generation": 0, "revision": 1, "status": "live", "name": "Mesh"}
        },
        "digest": DIGEST,
        "coverage": {
            "view": view,
            "evaluated": view == "evaluated",
            "complete": complete,
            "modifiers": [],
            "modifiers_applied": view == "evaluated",
            "instances": {"covered": True, "count": 0},
            "unknown": list(unknown or []),
        },
        "data": {
            "space": "world",
            "counts": {
                "vertices": len(vertices),
                "edges": len(edges),
                "faces": len(faces),
                "triangles": sum(max(len(face) - 2, 0) for face in faces),
                "boundary_edges": 0,
                "loose_edges": 0,
                "objects": 1,
                "instances": 0,
            },
            "bounds": {"min": [0, 0, 0], "max": [1, 1, 1], "size": [1, 1, 1]},
            "empty": False,
            "vertices": [list(vertex) for vertex in vertices],
            "edges": edges,
            "faces": [list(face) for face in faces],
            "material_indices": [0] * len(faces),
            "normals": {"vertex": vertex_normals, "face": face_normals},
        },
    }


def smooth_attributes(
    faces, vertices, *, mesh_normals_domain="POINT", sharp_edges=(), has_custom_normals=False, corner_override=None
):
    corner_normals = []
    per_vertex = vertex_normals(vertices, faces)
    for face in faces:
        for vertex_index in face:
            corner_normals.append(per_vertex[vertex_index])
    if corner_override is not None:
        corner_normals = corner_override
    return {
        "mesh_normals_domain": mesh_normals_domain,
        "corner_normals": [list(vector) for vector in corner_normals],
        "smooth_faces": [True] * len(faces),
        "sharp_edges": list(sharp_edges),
        "has_custom_normals": has_custom_normals,
    }


def plane_geometry():
    vertices = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]]
    faces = [[0, 1, 2, 3]]
    normals = [face_normal(vertices, face) for face in faces]
    verts = vertex_normals(vertices, faces)
    return vertices, faces, normals, verts


def crease_geometry():
    vertices = [
        [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0],
        [0.0, 1.0, 0.0], [0.0, 1.0, 1.0], [1.0, 1.0, 1.0],
    ]
    faces = [[0, 1, 2, 3], [3, 2, 5, 4]]
    normals = [face_normal(vertices, face) for face in faces]
    verts = vertex_normals(vertices, faces)
    return vertices, faces, normals, verts


def octahedron_geometry():
    vertices = [
        [1.0, 0.0, 0.0], [-1.0, 0.0, 0.0], [0.0, 1.0, 0.0],
        [0.0, -1.0, 0.0], [0.0, 0.0, 1.0], [0.0, 0.0, -1.0],
    ]
    faces = [
        [0, 2, 4], [2, 1, 4], [1, 3, 4], [3, 0, 4],
        [2, 0, 5], [1, 2, 5], [3, 1, 5], [0, 3, 5],
    ]
    normals = [face_normal(vertices, face) for face in faces]
    verts = vertex_normals(vertices, faces)
    return vertices, faces, normals, verts


def test_controlled_plane_reports_normals_domain_and_complete_coverage():
    vertices, faces, face_normals, verts = plane_geometry()
    obs = observation(vertices, faces, face_normals, verts)
    attrs = smooth_attributes(faces, vertices)
    report = sh.analyze_shading(obs, attributes=attrs)
    data = report.to_dict()
    assert data["normals_domain"] == "normals"
    assert data["view"] == "evaluated" and data["target"]["id"] == RID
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


@pytest.mark.parametrize("domain", ["FACE", "POINT", "CORNER"])
def test_mesh_normals_domain_is_an_observed_fact_separate_from_coverage(domain):
    vertices, faces, face_normals, verts = plane_geometry()
    obs = observation(vertices, faces, face_normals, verts)
    attrs = smooth_attributes(faces, vertices, mesh_normals_domain=domain)
    report = sh.analyze_shading(obs, attributes=attrs)
    data = report.to_dict()
    assert report.mesh_normals_domain == data["mesh_normals_domain"] == domain
    assert data["normals_domain"] == "normals"
    assert data["coverage"]["status"] == "complete"
    assert {"normals", "mesh-normals-domain"} <= set(data["coverage"]["covered"])
    assert data["grade"] is None


@pytest.mark.parametrize("extra", [{}, {"mesh_normals_domain": None}, {"mesh_normals_domain": "EDGE"},
                                   {"mesh_normals_domain": ["POINT"]}])
def test_unavailable_mesh_normals_domain_preserves_other_facts_without_guessing(extra):
    vertices, faces, face_normals, verts = plane_geometry()
    obs = observation(vertices, faces, face_normals, verts)
    attrs = smooth_attributes(faces, vertices)
    del attrs["mesh_normals_domain"]
    attrs.update(extra)
    data = sh.analyze_shading(obs, attributes=attrs).to_dict()
    assert data["coverage"]["status"] == "partial"
    assert data["mesh_normals_domain"] is None and data["normals_domain"] == "normals"
    assert "mesh-normals-domain" not in data["coverage"]["covered"]
    assert any(gap["domain"] == "mesh-normals-domain" and gap["reason"] for gap in data["coverage"]["gaps"])
    assert {"normals", "shading-attributes"} <= set(data["coverage"]["covered"])
    assert len(data["smooth_fans"]) == 4 and data["custom_normals"]["state"] == "none"
    assert data["grade"] is None


def test_missing_support_crease_is_uncalibrated_signal_not_grade():
    vertices, faces, face_normals, verts = crease_geometry()
    obs = observation(vertices, faces, face_normals, verts)
    attrs = smooth_attributes(faces, vertices)
    report = sh.analyze_shading(obs, attributes=attrs)
    data = report.to_dict()
    assert data["coverage"]["status"] == "complete"
    assert data["custom_normals"]["state"] == "none"
    assert data["deviation_locations"] == []
    suspicious = data["suspicious_fans"]
    assert suspicious and any(item["reason"] == "smooth_crease_unmarked" for item in suspicious)
    crease_fan = next(item for item in suspicious if item["reason"] == "smooth_crease_unmarked")
    assert crease_fan["max_dihedral_deg"] == pytest.approx(90.0, abs=TOL)
    assert crease_fan["status"] == "uncertain" and crease_fan["requires_calibration"] is True
    assert any(signal["code"] == "smooth_crease_unmarked" for signal in data["signals"])
    assert all(signal["status"] in {"signal", "uncertain"} for signal in data["signals"])
    assert data["grade"] is None
    assert data["calibration"]["status"] == "uncalibrated" and data["calibration"]["thresholds"] is None
    serialized = json.dumps(data, ensure_ascii=False)
    assert '"grade": "pass"' not in serialized and '"grade": "fail"' not in serialized


def test_custom_or_wrong_normals_report_deviation_locations():
    vertices, faces, face_normals, verts = plane_geometry()
    obs = observation(vertices, faces, face_normals, verts)
    tilted = [0.0, 0.5, math.sqrt(3.0) / 2.0]
    attrs = smooth_attributes(
        faces, vertices, mesh_normals_domain="CORNER", has_custom_normals=True, corner_override=[tilted] * 4
    )
    report = sh.analyze_shading(obs, attributes=attrs)
    data = report.to_dict()
    assert data["custom_normals"]["state"] == "custom_normals"
    assert data["custom_normals"]["has_custom_normals"] is True
    assert data["suspicious_fans"] and data["suspicious_fans"][0]["reason"] == "corner_normal_deviation"
    assert len(data["deviation_locations"]) == 4
    for location in data["deviation_locations"]:
        assert location["kind"] == "corner_normal"
        assert location["data"]["face"] == 0 and location["data"]["vertex"] in {0, 1, 2, 3}
        assert location["data"]["deviation_deg"] == pytest.approx(30.0, abs=TOL)
    signal = next(item for item in data["signals"] if item["code"] == "corner_normal_deviation")
    assert signal["status"] == "signal" and signal["calibration_status"] == "uncalibrated"
    assert data["grade"] is None


def test_sharp_edge_splits_fans_and_is_reported_without_deviation():
    vertices, faces, face_normals, verts = crease_geometry()
    obs = observation(vertices, faces, face_normals, verts)
    edges = unique_edges(faces)
    shared = edges.index([2, 3])
    corner_normals = []
    for face in faces:
        normal = face_normal(vertices, face)
        corner_normals.extend([list(normal) for _ in face])
    attrs = smooth_attributes(
        faces, vertices, mesh_normals_domain="CORNER", sharp_edges=[shared], corner_override=corner_normals
    )
    report = sh.analyze_shading(obs, attributes=attrs)
    data = report.to_dict()
    assert data["coverage"]["status"] == "complete"
    assert data["custom_normals"]["state"] == "sharp_edges"
    assert data["custom_normals"]["sharp_edge_count"] == 1
    assert len(data["sharp_edge_locations"]) == 1
    sharp = data["sharp_edge_locations"][0]
    assert sharp["kind"] == "sharp_edge"
    assert sharp["data"]["vertices"] == [2, 3]
    assert sharp["data"]["faces"] == [0, 1]
    assert sharp["data"]["dihedral_deg"] == pytest.approx(90.0, abs=TOL)
    assert all(not (set(fan["faces"]) == {0, 1}) for fan in data["smooth_fans"])
    assert data["deviation_locations"] == [] and data["suspicious_fans"] == [] and data["signals"] == []
    assert data["grade"] is None


def test_low_segment_closed_curved_mesh_is_silhouette_not_shading_anomaly():
    vertices, faces, face_normals, verts = octahedron_geometry()
    obs = observation(vertices, faces, face_normals, verts)
    attrs = smooth_attributes(faces, vertices)
    report = sh.analyze_shading(obs, attributes=attrs)
    data = report.to_dict()
    assert data["coverage"]["status"] == "complete"
    assert data["custom_normals"]["state"] == "none"
    assert data["deviation_locations"] == []
    assert data["suspicious_fans"] == [] and data["signals"] == []
    silhouette = data["silhouette"]
    assert silhouette["closed"] is True and silhouette["curved_tessellation"] is True
    assert silhouette["kind"] == "curved_surface_tessellation"
    assert silhouette["max_adjacent_face_angle_deg"] > TOL
    assert silhouette["boundary_edge_count"] == 0
    assert data["grade"] is None


def test_missing_attributes_degrade_coverage_and_observation_face_deviation_is_visible():
    vertices, faces, face_normals, verts = plane_geometry()
    flipped = [[0.0, 0.0, -1.0]]
    obs = observation(vertices, faces, flipped, verts)
    report = sh.analyze_shading(obs, attributes=None)
    data = report.to_dict()
    assert data["coverage"]["status"] == "partial"
    gaps = {(gap["domain"], gap["reason"]) for gap in data["coverage"]["gaps"]}
    assert ("shading-attributes", "missing_shading_attributes") in gaps
    assert data["mesh_normals_domain"] is None
    assert data["custom_normals"]["state"] == "unavailable"
    assert data["smooth_fans"] == [] and data["suspicious_fans"] == []
    locations = data["deviation_locations"]
    assert any(loc["kind"] == "face_normal" and loc["data"]["face"] == 0 for loc in locations)
    assert any(loc["kind"] == "face_normal" and loc["data"]["deviation_deg"] == pytest.approx(180.0, abs=TOL) for loc in locations)
    assert data["grade"] is None


def test_render_evidence_hooks_are_preserved_and_validated():
    vertices, faces, face_normals, verts = plane_geometry()
    obs = observation(vertices, faces, face_normals, verts)
    attrs = smooth_attributes(faces, vertices)
    hook = {"kind": "image", "ref": "render:front", "evidence_id": "ev-1"}
    artifact = {"kind": "artifact", "ref": "render/front.png"}
    report = sh.analyze_shading(obs, attributes=attrs, evidence_hooks=[hook, artifact])
    data = report.to_dict()
    assert data["evidence_hooks"] == [hook, artifact]
    assert data["grade"] is None
    for bad in (
        {"kind": "observation", "ref": "obs-1"},
        {"kind": "image", "ref": ""},
        {"kind": "image"},
        {"ref": "render:front"},
        "render:front",
    ):
        with pytest.raises(ev.EvaluationValidationError):
            sh.analyze_shading(obs, attributes=attrs, evidence_hooks=[bad])


def test_shading_module_imports_without_bpy_and_analyzes_pure_facts():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling.evaluation import shading",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "print(json.dumps({'domain': shading.NORMALS_DOMAIN, 'grade': shading.analyze_shading({'target': {'id': '00000000-0000-4000-8000-000000000001', 'kind': 'object', 'revision': 1, 'generation': 0}, 'view': 'evaluated', 'revisions': {'00000000-0000-4000-8000-000000000001': {'kind': 'object', 'generation': 0, 'revision': 1, 'status': 'live'}}, 'digest': 'a'*64, 'coverage': {'complete': True, 'evaluated': True, 'instances': {'covered': True, 'count': 0}, 'unknown': []}, 'data': {'vertices': [[0,0,0],[1,0,0],[1,1,0]], 'edges': [[0,1],[1,2],[2,0]], 'faces': [[0,1,2]], 'normals': {'face': [[0,0,1]], 'vertex': [[0,0,1]]*3}}}).grade}))",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", code], cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8"
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads([line for line in result.stdout.splitlines() if line.strip()][-1])
    assert payload == {"domain": "normals", "grade": None}
