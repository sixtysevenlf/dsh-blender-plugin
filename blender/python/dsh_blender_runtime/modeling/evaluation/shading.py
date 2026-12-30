# -*- coding: utf-8 -*-
"""Objective shading signals from 4.6 evaluated geometry facts and real Blender attributes.

The extractor reports normals domain coverage, custom-normal / sharp-edge state,
smooth fans, corner/face normal deviations with locators and separate silhouette
facts. It never invents calibrated aesthetic thresholds or a pass/fail grade:
geometric deviations beyond a numeric float tolerance are objective signals;
smooth creases without sharp marks remain uncertain and require calibration.
Render/image evidence hooks are preserved as inputs without claiming image analysis.
Importing this module does not import bpy; only the real-Blender adapter does.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Iterable, Mapping

from .. import observe, resources
from . import coverage as cov
from . import types as ev

__all__ = [
    "CALIBRATION",
    "NORMALS_DOMAIN",
    "NUMERIC_TOLERANCE_DEG",
    "SHADING_EXTRACTOR",
    "ShadingReport",
    "analyze_shading",
    "observe_shading",
    "read_shading_attributes",
]

# Stable observation coverage key. Mesh.normals_domain is a separate Blender fact.
NORMALS_DOMAIN = "normals"
_MESH_NORMALS_DOMAINS = frozenset({"FACE", "POINT", "CORNER"})
SHADING_EXTRACTOR = ev.ExtractorVersion("shading-signals", "2")
# Numeric comparison tolerance for floating-point normals, not an aesthetic threshold.
NUMERIC_TOLERANCE_DEG = 0.25
CALIBRATION = {
    "status": "uncalibrated",
    "thresholds": None,
    "note": "未校准：只输出客观信号或不确定，不给审美 pass/fail grade；阈值由规则包与人工评审另行校准。",
}
_HOOK_KINDS = frozenset({"image", "artifact", "render"})


def _round(value: float, places: int = 6) -> float:
    rounded = round(float(value), places)
    return 0.0 if rounded == 0.0 else rounded


def _norm(vector: Iterable[float]) -> list[float]:
    values = [float(value) for value in vector]
    if len(values) != 3 or any(not math.isfinite(value) for value in values):
        cov.fail("invalid-value", "vector", "expected three finite coordinates")
    length = math.sqrt(sum(value * value for value in values))
    if length <= 1e-12:
        return [0.0, 0.0, 0.0]
    return [value / length for value in values]


def _dot(a: Iterable[float], b: Iterable[float]) -> float:
    return sum(float(x) * float(y) for x, y in zip(a, b))


def _sub(a: Iterable[float], b: Iterable[float]) -> list[float]:
    return [float(x) - float(y) for x, y in zip(a, b)]


def _cross(a: list[float], b: list[float]) -> list[float]:
    return [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]


def _angle_deg(a: Iterable[float], b: Iterable[float]) -> float:
    first = _norm(a)
    second = _norm(b)
    if first == [0.0, 0.0, 0.0] or second == [0.0, 0.0, 0.0]:
        return 180.0
    return math.degrees(math.acos(max(-1.0, min(1.0, _dot(first, second)))))


def _face_normal(vertices: list[list[float]], face: list[int]) -> list[float] | None:
    normal = [0.0, 0.0, 0.0]
    count = len(face)
    for index in range(count):
        current = vertices[face[index]]
        following = vertices[face[(index + 1) % count]]
        normal[0] += (current[1] - following[1]) * (current[2] + following[2])
        normal[1] += (current[2] - following[2]) * (current[0] + following[0])
        normal[2] += (current[0] - following[0]) * (current[1] + following[1])
    normalized = _norm(normal)
    return None if normalized == [0.0, 0.0, 0.0] else normalized


def _corner_angle(vertices: list[list[float]], face: list[int], index: int) -> float:
    count = len(face)
    point = vertices[face[index]]
    first = _sub(vertices[face[(index - 1) % count]], point)
    second = _sub(vertices[face[(index + 1) % count]], point)
    if math.sqrt(_dot(first, first)) <= 1e-12 or math.sqrt(_dot(second, second)) <= 1e-12:
        return 0.0
    return math.acos(max(-1.0, min(1.0, _dot(_norm(first), _norm(second)))))


def _geometric_vertex_normals(
    vertices: list[list[float]], faces: list[list[int]], face_normals: list[list[float] | None]
) -> list[list[float]]:
    result = []
    for vertex in range(len(vertices)):
        acc = [0.0, 0.0, 0.0]
        for face_index, face in enumerate(faces):
            normal = face_normals[face_index]
            if normal is None or vertex not in face:
                continue
            weight = _corner_angle(vertices, face, face.index(vertex))
            for axis in range(3):
                acc[axis] += normal[axis] * weight
        result.append(_norm(acc))
    return result


def _edge_key(a: int, b: int) -> tuple[int, int]:
    return (a, b) if a <= b else (b, a)


def _edge_stats(
    vertices: list[list[float]],
    edges: list[list[int]],
    faces: list[list[int]],
    face_normals: list[list[float] | None],
) -> tuple[dict[tuple[int, int], dict[str, Any]], dict[tuple[int, int], int]]:
    index_by_key = {}
    for index, edge in enumerate(edges):
        if len(edge) != 2:
            cov.fail("invalid-value", "edges[%d]" % index, "expected two vertex indices")
        index_by_key[_edge_key(int(edge[0]), int(edge[1]))] = index
    face_lists: dict[tuple[int, int], list[int]] = {}
    for face_index, face in enumerate(faces):
        count = len(face)
        for position in range(count):
            key = _edge_key(face[position], face[(position + 1) % count])
            face_lists.setdefault(key, []).append(face_index)
    stats: dict[tuple[int, int], dict[str, Any]] = {}
    for key, adjacent in face_lists.items():
        dihedral = 0.0
        if len(adjacent) >= 2:
            first = face_normals[adjacent[0]]
            second = face_normals[adjacent[1]]
            if first is not None and second is not None:
                dihedral = _angle_deg(first, second)
        stats[key] = {
            "index": index_by_key.get(key),
            "vertices": [key[0], key[1]],
            "faces": sorted(adjacent),
            "dihedral_deg": _round(dihedral),
            "boundary": len(adjacent) == 1,
            "curved": len(adjacent) >= 2 and dihedral > NUMERIC_TOLERANCE_DEG,
        }
    return stats, index_by_key


def _normalize_hooks(hooks: Any) -> tuple[dict[str, Any], ...]:
    items = cov.require_sequence(hooks, "evidence_hooks")
    normalized = []
    for index, item in enumerate(items):
        path = "evidence_hooks[%d]" % index
        if isinstance(item, ev.EvidenceRef):
            raw = item.to_dict()
            if raw["kind"] not in {"image", "artifact"}:
                cov.fail("invalid-value", path + ".kind", "render evidence must be image or artifact")
            normalized.append(raw)
            continue
        if not isinstance(item, Mapping):
            cov.fail("invalid-type", path, "expected evidence hook object")
        obj = cov.require_object(item, path, ("kind", "ref"), ("evidence_id",))
        kind = obj["kind"]
        if kind not in _HOOK_KINDS:
            cov.fail("invalid-value", path + ".kind", "expected image, artifact or render")
        entry = {"kind": kind, "ref": ev.require_str(obj["ref"], path + ".ref", non_empty=True)}
        if "evidence_id" in obj:
            entry["evidence_id"] = ev.require_str(obj["evidence_id"], path + ".evidence_id", non_empty=True)
        normalized.append(entry)
    return tuple(normalized)


def _parse_observation(observation: Any) -> tuple[dict[str, Any] | None, str, str | None, dict[str, Any], dict[str, Any]]:
    if isinstance(observation, ev.Observation):
        target = observation.target.to_dict()
        view = observation.view.value
        digest = observation.digest
        data = ev.thaw_json(observation.data)
        raw_coverage = {
            "complete": observation.coverage.status is cov.CoverageStatus.COMPLETE,
            "evaluated": view == "evaluated",
            "unknown": [gap.detail or gap.reason for gap in observation.coverage.gaps],
        }
        return target, view, digest, data, raw_coverage
    if not isinstance(observation, Mapping):
        cov.fail("invalid-type", "observation", "expected Observation or 4.6 observation mapping")
    target = observation.get("target")
    view = observation.get("view", "evaluated")
    digest = observation.get("digest")
    data = observation.get("data")
    raw_coverage = observation.get("coverage")
    raw_coverage = raw_coverage if isinstance(raw_coverage, Mapping) else {}
    if not isinstance(view, str):
        cov.fail("invalid-type", "observation.view", "expected string")
    if digest is not None:
        ev.require_sha256(digest, "observation.digest")
    if not isinstance(data, Mapping):
        cov.fail("invalid-type", "observation.data", "expected JSON object")
    return (dict(target) if isinstance(target, Mapping) else None), view, digest, dict(data), dict(raw_coverage)


def _geometry_lists(data: Mapping[str, Any]) -> tuple[list[list[float]], list[list[int]], list[list[int]], dict[str, Any] | None]:
    vertices = []
    for index, vertex in enumerate(cov.require_sequence(data.get("vertices", []), "data.vertices")):
        item = cov.require_sequence(vertex, "data.vertices[%d]" % index)
        if len(item) != 3:
            cov.fail("invalid-value", "data.vertices[%d]" % index, "expected three coordinates")
        values = []
        for value in item:
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                cov.fail("invalid-value", "data.vertices[%d]" % index, "expected finite number")
            values.append(float(value))
        vertices.append(values)
    edges = []
    for index, edge in enumerate(cov.require_sequence(data.get("edges", []), "data.edges")):
        item = cov.require_sequence(edge, "data.edges[%d]" % index)
        if len(item) != 2 or any(isinstance(value, bool) or not isinstance(value, int) for value in item):
            cov.fail("invalid-value", "data.edges[%d]" % index, "expected two integer indices")
        edges.append([int(item[0]), int(item[1])])
    faces = []
    for index, face in enumerate(cov.require_sequence(data.get("faces", []), "data.faces")):
        item = cov.require_sequence(face, "data.faces[%d]" % index)
        if not item or any(isinstance(value, bool) or not isinstance(value, int) for value in item):
            cov.fail("invalid-value", "data.faces[%d]" % index, "expected non-empty integer face")
        faces.append([int(value) for value in item])
    normals = data.get("normals")
    return vertices, edges, faces, dict(normals) if isinstance(normals, Mapping) else None


def _normal_list(raw: Any, count: int, path: str) -> list[list[float]] | None:
    if raw is None:
        return None
    items = cov.require_sequence(raw, path)
    if len(items) != count:
        cov.fail("invalid-value", path, "expected %d normals" % count)
    return [_norm(cov.require_sequence(item, "%s[%d]" % (path, index))) for index, item in enumerate(items)]


def _attributes_parsed(attributes: Any, faces: list[list[int]]) -> dict[str, Any] | None:
    if attributes is None:
        return None
    obj = cov.require_object(
        attributes,
        "shading_attributes",
        ("corner_normals", "smooth_faces", "sharp_edges", "has_custom_normals"),
        ("mesh_normals_domain",),
    )
    domain = obj.get("mesh_normals_domain")
    if not isinstance(domain, str) or domain not in _MESH_NORMALS_DOMAINS:
        domain = None
    corner_count = sum(len(face) for face in faces)
    corner_raw = cov.require_sequence(obj["corner_normals"], "shading_attributes.corner_normals")
    corner_normals = [_norm(cov.require_sequence(item, "shading_attributes.corner_normals[%d]" % index)) for index, item in enumerate(corner_raw)]
    smooth_raw = cov.require_sequence(obj["smooth_faces"], "shading_attributes.smooth_faces")
    if len(smooth_raw) != len(faces) or any(not isinstance(item, bool) for item in smooth_raw):
        cov.fail("invalid-value", "shading_attributes.smooth_faces", "expected one boolean per face")
    sharp_raw = cov.require_sequence(obj["sharp_edges"], "shading_attributes.sharp_edges")
    sharp_edges = []
    for index, item in enumerate(sharp_raw):
        if isinstance(item, bool) or not isinstance(item, int) or item < 0:
            cov.fail("invalid-value", "shading_attributes.sharp_edges[%d]" % index, "expected edge index")
        sharp_edges.append(int(item))
    has_custom = obj["has_custom_normals"]
    if not isinstance(has_custom, bool):
        cov.fail("invalid-type", "shading_attributes.has_custom_normals", "expected boolean")
    return {
        "mesh_normals_domain": domain,
        "corner_normals": corner_normals,
        "corner_count": corner_count,
        "smooth_faces": [bool(item) for item in smooth_raw],
        "sharp_edges": sorted(set(sharp_edges)),
        "has_custom_normals": has_custom,
    }


def _custom_state(attrs: dict[str, Any] | None) -> dict[str, Any]:
    if attrs is None:
        return {
            "state": "unavailable",
            "has_custom_normals": None,
            "sharp_edge_count": None,
            "smooth_face_count": None,
            "flat_face_count": None,
            "corner_normal_count": 0,
        }
    has_custom = attrs["has_custom_normals"]
    sharp_count = len(attrs["sharp_edges"])
    if has_custom and sharp_count:
        state = "custom_normals_and_sharp_edges"
    elif has_custom:
        state = "custom_normals"
    elif sharp_count:
        state = "sharp_edges"
    else:
        state = "none"
    smooth_count = sum(1 for flag in attrs["smooth_faces"] if flag)
    return {
        "state": state,
        "has_custom_normals": has_custom,
        "sharp_edge_count": sharp_count,
        "smooth_face_count": smooth_count,
        "flat_face_count": len(attrs["smooth_faces"]) - smooth_count,
        "corner_normal_count": attrs["corner_count"],
    }


def _observation_deviations(
    vertices: list[list[float]],
    faces: list[list[int]],
    face_normals: list[list[float] | None],
    obs_face: list[list[float]] | None,
    obs_vertex: list[list[float]] | None,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    locations: list[dict[str, Any]] = []
    signals: list[dict[str, Any]] = []
    if obs_face is not None:
        for face_index, normal in enumerate(face_normals):
            if normal is None:
                continue
            deviation = _angle_deg(obs_face[face_index], normal)
            if deviation > NUMERIC_TOLERANCE_DEG:
                locator = {
                    "kind": "face_normal",
                    "data": {
                        "face": face_index,
                        "deviation_deg": _round(deviation),
                        "observed_normal": obs_face[face_index],
                        "geometric_normal": normal,
                    },
                }
                locations.append(locator)
                signals.append(_signal("face_normal_deviation", locator, "signal", False))
    if obs_vertex is not None:
        geometric = _geometric_vertex_normals(vertices, faces, face_normals)
        for vertex, normal in enumerate(geometric):
            deviation = _angle_deg(obs_vertex[vertex], normal)
            if deviation > NUMERIC_TOLERANCE_DEG:
                locator = {
                    "kind": "vertex_normal",
                    "data": {
                        "vertex": vertex,
                        "deviation_deg": _round(deviation),
                        "observed_normal": obs_vertex[vertex],
                        "geometric_normal": normal,
                    },
                }
                locations.append(locator)
                signals.append(_signal("vertex_normal_deviation", locator, "signal", False))
    return locations, signals


def _signal(code: str, locator: dict[str, Any], status: str, requires_calibration: bool) -> dict[str, Any]:
    return {
        "code": code,
        "status": status,
        "calibration_status": "uncalibrated",
        "requires_calibration": requires_calibration,
        "locator": locator,
    }


def _fan_groups(
    vertex: int,
    faces: list[list[int]],
    smooth_faces: list[bool],
    sharp_keys: set[tuple[int, int]],
    edge_stats: dict[tuple[int, int], dict[str, Any]],
    corners_by_vertex: dict[int, list[tuple[int, int, int]]],
) -> list[tuple[list[int], list[tuple[int, int, int]]]]:
    incident = corners_by_vertex.get(vertex, [])
    incident_faces = {entry[0] for entry in incident}
    parent = {face_index: face_index for face_index in incident_faces}

    def find(item: int) -> int:
        while parent[item] != item:
            parent[item] = parent[parent[item]]
            item = parent[item]
        return item

    def union(first: int, second: int) -> None:
        root_a, root_b = find(first), find(second)
        if root_a != root_b:
            parent[root_b] = root_a

    for key, edge in edge_stats.items():
        if vertex not in edge["vertices"] or len(edge["faces"]) < 2 or key in sharp_keys:
            continue
        adjacent = [face_index for face_index in edge["faces"] if face_index in incident_faces]
        for first, second in zip(adjacent, adjacent[1:]):
            if smooth_faces[first] and smooth_faces[second]:
                union(first, second)
    groups: dict[int, list[int]] = {}
    for face_index in incident_faces:
        groups.setdefault(find(face_index), []).append(face_index)
    result = []
    for face_list in groups.values():
        face_set = set(face_list)
        corners = sorted(
            (entry for entry in incident if entry[0] in face_set), key=lambda entry: entry[1]
        )
        result.append((sorted(face_list), corners))
    return sorted(result, key=lambda item: item[0])


def _analyze_fans(
    vertices: list[list[float]],
    faces: list[list[int]],
    face_normals: list[list[float] | None],
    attrs: dict[str, Any],
    edge_stats: dict[tuple[int, int], dict[str, Any]],
    sharp_keys: set[tuple[int, int]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
    corners_by_vertex: dict[int, list[tuple[int, int, int]]] = {index: [] for index in range(len(vertices))}
    offset = 0
    for face_index, face in enumerate(faces):
        for local_index, vertex in enumerate(face):
            corners_by_vertex[vertex].append((face_index, offset + local_index, local_index))
        offset += len(face)
    fans: list[dict[str, Any]] = []
    suspicious: list[dict[str, Any]] = []
    locations: list[dict[str, Any]] = []
    signals: list[dict[str, Any]] = []
    corner_normals = attrs["corner_normals"]
    smooth_faces = attrs["smooth_faces"]
    for vertex in range(len(vertices)):
        incident_edges = [edge for edge in edge_stats.values() if vertex in edge["vertices"]]
        incident_faces = {entry[0] for entry in corners_by_vertex[vertex]}
        uniform_curved = bool(incident_edges) and all(
            not edge["boundary"] and edge["curved"] for edge in incident_edges
        ) and all(smooth_faces[face_index] for face_index in incident_faces) and not any(
            key in sharp_keys and vertex in edge_stats[key]["vertices"] for key in sharp_keys if key in edge_stats
        )
        for face_list, corners in _fan_groups(
            vertex, faces, smooth_faces, sharp_keys, edge_stats, corners_by_vertex
        ):
            fan = _build_fan(
                vertex, face_list, corners, vertices, faces, face_normals, corner_normals,
                edge_stats, uniform_curved, attrs["has_custom_normals"],
            )
            fans.append(fan["fan"])
            locations.extend(fan["locations"])
            if fan["suspicious"] is not None:
                suspicious.append(fan["suspicious"])
                signals.append(_signal(fan["suspicious"]["reason"], {"kind": "shading_fan", "data": fan["suspicious"]}, fan["suspicious"]["status"], fan["suspicious"]["requires_calibration"]))
    return fans, suspicious, locations, signals


def _fan_expected(
    vertex: int,
    face_list: list[int],
    vertices: list[list[float]],
    faces: list[list[int]],
    face_normals: list[list[float] | None],
) -> list[float] | None:
    acc = [0.0, 0.0, 0.0]
    for face_index in face_list:
        normal = face_normals[face_index]
        if normal is None:
            continue
        face = faces[face_index]
        weight = _corner_angle(vertices, face, face.index(vertex))
        for axis in range(3):
            acc[axis] += normal[axis] * weight
    expected = _norm(acc)
    return None if expected == [0.0, 0.0, 0.0] else expected


def _fan_max_dihedral(face_list: list[int], edge_stats: dict[tuple[int, int], dict[str, Any]]) -> float:
    face_set = set(face_list)
    dihedrals = [
        edge["dihedral_deg"]
        for edge in edge_stats.values()
        if len(edge["faces"]) >= 2 and set(edge["faces"]).issubset(face_set)
    ]
    return max(dihedrals) if dihedrals else 0.0


def _fan_spread(observed: list[list[float]]) -> float:
    spread = 0.0
    for index, first in enumerate(observed):
        for second in observed[index + 1 :]:
            spread = max(spread, _angle_deg(first, second))
    return spread


def _fan_deviations(
    corners: list[tuple[int, int, int]], corner_normals: list[list[float]], expected: list[float] | None
) -> list[float]:
    deviations = []
    for corner in corners:
        vector = corner_normals[corner[1]]
        deviations.append(_angle_deg(vector, expected) if expected is not None else 0.0)
    return deviations


def _fan_status(max_deviation: float, spread: float, max_dihedral: float) -> str:
    if max_deviation > NUMERIC_TOLERANCE_DEG:
        return "deviating"
    if spread > NUMERIC_TOLERANCE_DEG:
        return "discontinuous"
    if max_dihedral > NUMERIC_TOLERANCE_DEG:
        return "curved"
    return "flat"


def _fan_locations(
    vertex: int,
    corners: list[tuple[int, int, int]],
    corner_normals: list[list[float]],
    expected: list[float] | None,
    deviations: list[float],
    has_custom_normals: bool,
) -> list[dict[str, Any]]:
    if expected is None:
        return []
    locations = []
    for corner, deviation in zip(corners, deviations):
        if deviation <= NUMERIC_TOLERANCE_DEG:
            continue
        locations.append(
            {
                "kind": "corner_normal",
                "data": {
                    "face": corner[0],
                    "corner": corner[1],
                    "vertex": vertex,
                    "deviation_deg": _round(deviation),
                    "observed_normal": corner_normals[corner[1]],
                    "expected_normal": expected,
                    "custom_normals": has_custom_normals,
                },
            }
        )
    return locations


def _fan_suspicious(
    vertex: int,
    face_list: list[int],
    status: str,
    uniform_curved: bool,
    max_dihedral: float,
    spread: float,
    max_deviation: float,
) -> dict[str, Any] | None:
    reason = None
    signal_status = "signal"
    requires_calibration = False
    if status == "deviating":
        reason = "corner_normal_deviation"
    elif status == "discontinuous":
        reason = "normal_discontinuity"
    elif status == "curved" and not uniform_curved:
        reason = "smooth_crease_unmarked"
        signal_status = "uncertain"
        requires_calibration = True
    if reason is None:
        return None
    return {
        "vertex": vertex,
        "faces": face_list,
        "reason": reason,
        "status": signal_status,
        "calibration_status": "uncalibrated",
        "requires_calibration": requires_calibration,
        "max_dihedral_deg": _round(max_dihedral),
        "corner_normal_spread_deg": _round(spread),
        "max_deviation_deg": _round(max_deviation),
    }


def _build_fan(
    vertex: int,
    face_list: list[int],
    corners: list[tuple[int, int, int]],
    vertices: list[list[float]],
    faces: list[list[int]],
    face_normals: list[list[float] | None],
    corner_normals: list[list[float]],
    edge_stats: dict[tuple[int, int], dict[str, Any]],
    uniform_curved: bool,
    has_custom_normals: bool,
) -> dict[str, Any]:
    expected = _fan_expected(vertex, face_list, vertices, faces, face_normals)
    max_dihedral = _fan_max_dihedral(face_list, edge_stats)
    observed = [corner_normals[corner[1]] for corner in corners]
    spread = _fan_spread(observed)
    deviations = _fan_deviations(corners, corner_normals, expected)
    max_deviation = max(deviations) if deviations else 0.0
    status = _fan_status(max_deviation, spread, max_dihedral)
    fan = {
        "vertex": vertex,
        "faces": face_list,
        "corner_count": len(corners),
        "max_dihedral_deg": _round(max_dihedral),
        "corner_normal_spread_deg": _round(spread),
        "max_deviation_deg": _round(max_deviation),
        "expected_normal": expected,
        "status": status,
        "uniform_curved_vertex": uniform_curved,
    }
    locations = _fan_locations(
        vertex, corners, corner_normals, expected, deviations, has_custom_normals
    )
    suspicious = _fan_suspicious(
        vertex, face_list, status, uniform_curved, max_dihedral, spread, max_deviation
    )
    return {"fan": fan, "locations": locations, "suspicious": suspicious}


def _sharp_edge_locations(
    edge_stats: dict[tuple[int, int], dict[str, Any]], attrs: dict[str, Any] | None
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    if attrs is None:
        return [], []
    by_index = {edge["index"]: edge for edge in edge_stats.values() if edge["index"] is not None}
    locations = []
    signals = []
    for edge_index in attrs["sharp_edges"]:
        edge = by_index.get(edge_index)
        if edge is None:
            continue
        locator = {
            "kind": "sharp_edge",
            "data": {
                "edge": edge_index,
                "vertices": edge["vertices"],
                "faces": edge["faces"],
                "dihedral_deg": edge["dihedral_deg"],
            },
        }
        locations.append(locator)
        if len(edge["faces"]) >= 2 and edge["dihedral_deg"] <= NUMERIC_TOLERANCE_DEG:
            signals.append(_signal("sharp_edge_without_geometric_crease", locator, "uncertain", True))
    return locations, signals


def _silhouette(
    faces: list[list[int]], edge_stats: dict[tuple[int, int], dict[str, Any]], attrs: dict[str, Any] | None
) -> dict[str, Any]:
    boundary = sum(1 for edge in edge_stats.values() if edge["boundary"])
    curved = sum(1 for edge in edge_stats.values() if edge["curved"])
    planar = sum(1 for edge in edge_stats.values() if not edge["boundary"] and not edge["curved"])
    max_angle = max((edge["dihedral_deg"] for edge in edge_stats.values()), default=0.0)
    closed = bool(faces) and boundary == 0
    smooth = attrs is not None and all(attrs["smooth_faces"])
    sharp_free = attrs is not None and not attrs["sharp_edges"]
    curved_tessellation = bool(closed and curved > 0 and planar == 0 and smooth and sharp_free)
    return {
        "boundary_edge_count": boundary,
        "curved_edge_count": curved,
        "planar_edge_count": planar,
        "closed": closed,
        "curved_tessellation": curved_tessellation,
        "max_adjacent_face_angle_deg": _round(max_angle),
        "kind": "curved_surface_tessellation" if curved_tessellation else "planar_or_mixed_geometry",
        "note": "轮廓与细分步长单列，不等同于着色异常；本模块不输出审美 grade。",
    }


def _coverage(
    view: str,
    raw_coverage: Mapping[str, Any],
    has_geometry: bool,
    has_normals: bool,
    mesh_normals_domain: str | None,
    attrs: dict[str, Any] | None,
    corners_ok: bool,
) -> cov.Coverage:
    covered: list[str] = []
    gaps: list[cov.CoverageGap] = []
    if has_geometry:
        covered.extend(["geometry", "silhouette"])
    else:
        gaps.append(cov.CoverageGap("geometry", "missing_geometry", "vertices or faces are missing"))
    if has_normals:
        covered.append(NORMALS_DOMAIN)
    else:
        gaps.append(cov.CoverageGap(NORMALS_DOMAIN, "missing_normals", "observation normals are missing"))
    if mesh_normals_domain is None:
        gaps.append(cov.CoverageGap(
            "mesh-normals-domain", "unavailable_mesh_normals_domain",
            "evaluated Mesh.normals_domain is missing or unsupported (expected FACE, POINT or CORNER)",
        ))
    else:
        covered.append("mesh-normals-domain")
    if view != "evaluated":
        gaps.append(cov.CoverageGap("evaluated", "evaluated_view_required", "shading extraction expects an evaluated observation"))
    if raw_coverage.get("complete") is False:
        unknown = raw_coverage.get("unknown")
        detail = "; ".join(str(item) for item in unknown) if isinstance(unknown, list) and unknown else "observation is incomplete"
        gaps.append(cov.CoverageGap("observation", "observation_incomplete", detail))
    if attrs is None:
        gaps.append(
            cov.CoverageGap(
                "shading-attributes",
                "missing_shading_attributes",
                "corner normals, smooth flags and sharp edges were not supplied",
            )
        )
    elif not corners_ok:
        gaps.append(cov.CoverageGap("normals", "missing_corner_normals", "corner normals do not match face corners"))
    else:
        covered.append("shading-attributes")
    if gaps:
        return cov.Coverage.partial(covered, gaps) if covered else cov.Coverage.unavailable(gaps)
    return cov.Coverage.complete(covered)


@dataclass(frozen=True, slots=True)
class ShadingReport:
    target: Mapping[str, Any] | None
    view: str
    digest: str | None
    extractor: ev.ExtractorVersion
    normals_domain: str
    custom_normals: Mapping[str, Any]
    smooth_fans: tuple[Mapping[str, Any], ...]
    suspicious_fans: tuple[Mapping[str, Any], ...]
    deviation_locations: tuple[Mapping[str, Any], ...]
    sharp_edge_locations: tuple[Mapping[str, Any], ...]
    signals: tuple[Mapping[str, Any], ...]
    silhouette: Mapping[str, Any]
    coverage: cov.Coverage
    evidence_hooks: tuple[Mapping[str, Any], ...]
    calibration: Mapping[str, Any]
    grade: None = None
    mesh_normals_domain: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return ev.thaw_json(
            ev.freeze_json(
                {
                    "target": self.target,
                    "view": self.view,
                    "digest": self.digest,
                    "extractor": self.extractor.to_dict(),
                    "normals_domain": self.normals_domain,
                    "mesh_normals_domain": self.mesh_normals_domain,
                    "custom_normals": self.custom_normals,
                    "smooth_fans": list(self.smooth_fans),
                    "suspicious_fans": list(self.suspicious_fans),
                    "deviation_locations": list(self.deviation_locations),
                    "sharp_edge_locations": list(self.sharp_edge_locations),
                    "signals": list(self.signals),
                    "silhouette": self.silhouette,
                    "coverage": self.coverage.to_dict(),
                    "evidence_hooks": list(self.evidence_hooks),
                    "calibration": self.calibration,
                    "grade": self.grade,
                },
                "shading_report",
            )
        )


def analyze_shading(
    observation: Any, *, attributes: Any = None, evidence_hooks: Iterable[Any] = ()
) -> ShadingReport:
    target, view, digest, data, raw_coverage = _parse_observation(observation)
    hooks = _normalize_hooks(evidence_hooks)
    vertices, edges, faces, normals = _geometry_lists(data)
    obs_face = _normal_list((normals or {}).get("face"), len(faces), "data.normals.face") if normals is not None else None
    obs_vertex = _normal_list((normals or {}).get("vertex"), len(vertices), "data.normals.vertex") if normals is not None else None
    face_normals = [_face_normal(vertices, face) for face in faces]
    edge_stats, _ = _edge_stats(vertices, edges, faces, face_normals)
    attrs = _attributes_parsed(attributes, faces)
    mesh_normals_domain = attrs["mesh_normals_domain"] if attrs is not None and view == "evaluated" else None
    corners_ok = attrs is not None and len(attrs["corner_normals"]) == attrs["corner_count"]
    if attrs is not None and not corners_ok:
        attrs_for_fans = None
    else:
        attrs_for_fans = attrs
    locations, signals = _observation_deviations(vertices, faces, face_normals, obs_face, obs_vertex)
    fans: list[dict[str, Any]] = []
    suspicious: list[dict[str, Any]] = []
    sharp_locations: list[dict[str, Any]] = []
    if attrs_for_fans is not None:
        sharp_keys = {
            _edge_key(edges[index][0], edges[index][1])
            for index in attrs_for_fans["sharp_edges"]
            if 0 <= index < len(edges)
        }
        fans, suspicious, fan_locations, fan_signals = _analyze_fans(
            vertices, faces, face_normals, attrs_for_fans, edge_stats, sharp_keys
        )
        locations.extend(fan_locations)
        signals.extend(fan_signals)
        sharp_locations, sharp_signals = _sharp_edge_locations(edge_stats, attrs_for_fans)
        signals.extend(sharp_signals)
    silhouette = _silhouette(faces, edge_stats, attrs_for_fans)
    coverage = _coverage(
        view, raw_coverage, bool(vertices or faces), obs_face is not None or obs_vertex is not None,
        mesh_normals_domain, attrs_for_fans, corners_ok,
    )
    signals = _sorted_unique(signals)
    locations = _sorted_unique(locations)
    return ShadingReport(
        target=target,
        view=view,
        digest=digest,
        extractor=SHADING_EXTRACTOR,
        normals_domain=NORMALS_DOMAIN,
        mesh_normals_domain=mesh_normals_domain,
        custom_normals=_custom_state(attrs_for_fans),
        smooth_fans=tuple(sorted(fans, key=lambda fan: (fan["vertex"], fan["faces"]))),
        suspicious_fans=tuple(sorted(suspicious, key=lambda fan: (fan["vertex"], fan["faces"], fan["reason"]))),
        deviation_locations=tuple(locations),
        sharp_edge_locations=tuple(sorted(sharp_locations, key=lambda item: item["data"]["edge"])),
        signals=tuple(signals),
        silhouette=silhouette,
        coverage=coverage,
        evidence_hooks=hooks,
        calibration=dict(CALIBRATION),
        grade=None,
    )


def _sorted_unique(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen = set()
    unique = []
    for item in items:
        key = ev.canonical_json(item)
        if key in seen:
            continue
        seen.add(key)
        unique.append(item)
    return sorted(unique, key=lambda item: (item.get("code", item.get("kind", "")), ev.canonical_json(item)))


def read_shading_attributes(ref: Any, *, scene: Any = None) -> dict[str, Any]:
    import bpy

    resolved = resources.resolve(ref, scene=scene, check_revision=True)
    kind = resolved.ref["kind"]
    matrix = None
    temporary = False
    mesh = None
    ob_eval = None
    try:
        bpy.context.view_layer.update()
        depsgraph = bpy.context.evaluated_depsgraph_get()
        if kind == "mesh":
            mesh = resolved.block.evaluated_get(depsgraph)
        elif kind == "object":
            ob = resolved.block
            ob_eval = ob.evaluated_get(depsgraph)
            mesh = ob_eval.to_mesh()
            matrix = ob.matrix_world
            temporary = True
        else:
            cov.fail("invalid-value", "ref.kind", "expected object or mesh reference")
        if mesh is None:
            raise resources.ModelingError("modeling_coverage_incomplete", "evaluated mesh is unavailable", {})
        normal_matrix = matrix.to_3x3().inverted_safe().transposed() if matrix is not None else None
        corner_normals = []
        for corner in mesh.corner_normals:
            vector = corner.vector
            if normal_matrix is not None:
                vector = normal_matrix @ vector
            corner_normals.append(_norm([vector[0], vector[1], vector[2]]))
        return {
            "mesh_normals_domain": getattr(mesh, "normals_domain", None),
            "corner_normals": corner_normals,
            "smooth_faces": [bool(poly.use_smooth) for poly in mesh.polygons],
            "sharp_edges": [index for index, edge in enumerate(mesh.edges) if bool(getattr(edge, "use_edge_sharp", False))],
            "has_custom_normals": bool(getattr(mesh, "has_custom_normals", False)),
        }
    finally:
        if temporary and mesh is not None and ob_eval is not None:
            ob_eval.to_mesh_clear()


def observe_shading(ref: Any, *, scene: Any = None, evidence_hooks: Iterable[Any] = ()) -> ShadingReport:
    observation = observe.observe(ref, "evaluated", scene=scene)
    attributes = read_shading_attributes(ref, scene=scene)
    return analyze_shading(observation, attributes=attributes, evidence_hooks=evidence_hooks)
