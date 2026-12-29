# -*- coding: utf-8 -*-
"""Core evaluated topology facts, locators and coverage for modeling evaluation.

Only complete evaluated geometry is accepted as final topology evidence: base-cage
observations and incomplete evaluated observations become explicit coverage gaps and
degrade. Extraction reports objective facts with face/edge/vertex locators and
coordinate regions; it never turns a single boundary edge or other contextual fact
into an automatic fail. Self-intersection and shading-normal vector checks are not
implemented here and are marked as explicit coverage gaps.
"""

from __future__ import annotations

import math
from typing import Any, Mapping

from .coverage import Coverage, CoverageGap, CoverageStatus, fail
from .types import (
    ExtractorVersion,
    Observation,
    ObservationView,
    ResourceRef,
    RevisionVector,
    require_sha256,
)

__all__ = [
    "CORE_COVERED_DOMAINS",
    "CORE_EXTRACTOR",
    "UNIMPLEMENTED_DOMAINS",
    "extract_core_facts",
    "topology_observation",
]

CORE_EXTRACTOR = ExtractorVersion("topology-core", "1")
CORE_COVERED_DOMAINS = ("topology.core",)
UNIMPLEMENTED_DOMAINS = (
    ("self-intersection", "not-implemented", "self-intersection analysis is not implemented"),
    ("normal-vectors", "not-implemented", "shading normal vector analysis is not implemented"),
)
_EDGE_EPS = 1e-12
_AREA_EPS = 1e-12
_VOLUME_EPS = 1e-12
_AXIS_NAMES = ("x", "y", "z")


def _clean_number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(number):
        return None
    return 0.0 if number == 0.0 else number


def _sanitize_position(point: Any) -> list[float | None]:
    values = list(point) if isinstance(point, (list, tuple)) else []
    result = []
    for axis in range(3):
        result.append(_clean_number(values[axis]) if axis < len(values) else None)
    return result


def _position_tuple(position: list[float | None]) -> tuple[float, float, float] | None:
    if len(position) < 3 or any(value is None for value in position[:3]):
        return None
    return (float(position[0]), float(position[1]), float(position[2]))


def _bounds_from_positions(positions: list[list[float | None]]) -> dict[str, list[float]] | None:
    finite = [position for position in positions if _position_tuple(position) is not None]
    if not finite:
        return None
    minimum = [float("inf"), float("inf"), float("inf")]
    maximum = [float("-inf"), float("-inf"), float("-inf")]
    for position in finite:
        for axis in range(3):
            value = float(position[axis])
            if value < minimum[axis]:
                minimum[axis] = value
            if value > maximum[axis]:
                maximum[axis] = value
    return {
        "min": minimum,
        "max": maximum,
        "size": [maximum[axis] - minimum[axis] for axis in range(3)],
    }


def _polygon_area(positions: list[tuple[float, float, float] | None]) -> float | None:
    if len(positions) < 3:
        return 0.0
    if any(position is None for position in positions):
        return None
    nx = 0.0
    ny = 0.0
    nz = 0.0
    count = len(positions)
    for index in range(count):
        current = positions[index]
        following = positions[(index + 1) % count]
        assert current is not None and following is not None
        nx += (current[1] - following[1]) * (current[2] + following[2])
        ny += (current[2] - following[2]) * (current[0] + following[0])
        nz += (current[0] - following[0]) * (current[1] + following[1])
    return round(0.5 * math.sqrt(nx * nx + ny * ny + nz * nz), 9)


def _signed_volume(face_positions: list[list[tuple[float, float, float] | None]]) -> float | None:
    total = 0.0
    for positions in face_positions:
        if len(positions) < 3 or any(position is None for position in positions):
            return None
        p0 = positions[0]
        assert p0 is not None
        for index in range(1, len(positions) - 1):
            p1 = positions[index]
            p2 = positions[index + 1]
            assert p1 is not None and p2 is not None
            cx = p1[1] * p2[2] - p1[2] * p2[1]
            cy = p1[2] * p2[0] - p1[0] * p2[2]
            cz = p1[0] * p2[1] - p1[1] * p2[0]
            total += (p0[0] * cx + p0[1] * cy + p0[2] * cz) / 6.0
    return round(total, 9)


def _parse_geometry_inputs(facts: Any) -> tuple[list[Any], list[list[float | None]], list[list[int]], list[dict[str, Any]]]:
    if not isinstance(facts, Mapping):
        fail("invalid-type", "facts", "expected geometry facts object")
    raw_vertices = facts.get("vertices") or []
    raw_edges = facts.get("edges") or []
    raw_faces = facts.get("faces") or []
    if (
        not isinstance(raw_vertices, (list, tuple))
        or not isinstance(raw_edges, (list, tuple))
        or not isinstance(raw_faces, (list, tuple))
    ):
        fail("invalid-type", "facts", "vertices, edges and faces must be arrays")
    vertices = [_sanitize_position(vertex) for vertex in raw_vertices]
    faces: list[list[int]] = []
    for raw_face in raw_faces:
        if not isinstance(raw_face, (list, tuple)):
            fail("invalid-type", "facts.faces", "face must be an array of vertex indices")
        faces.append([int(index) for index in raw_face])
    non_finite_vertices = []
    for index, position in enumerate(vertices):
        missing = [_AXIS_NAMES[axis] for axis in range(3) if position[axis] is None]
        if missing:
            non_finite_vertices.append({"vertex": index, "components": missing})
    return list(raw_edges), vertices, faces, non_finite_vertices


def _build_edge_graph(
    raw_edges: list[Any], faces: list[list[int]]
) -> tuple[list[list[int]], dict[tuple[int, int], list[tuple[int, int]]]]:
    edges: list[list[int]] = []
    edge_index: dict[tuple[int, int], int] = {}

    def add_edge(a: Any, b: Any) -> tuple[int, int]:
        first = int(a)
        second = int(b)
        key = (first, second) if first <= second else (second, first)
        if key not in edge_index:
            edge_index[key] = len(edges)
            edges.append([key[0], key[1]])
        return key

    for raw_edge in raw_edges:
        if not isinstance(raw_edge, (list, tuple)) or len(raw_edge) < 2:
            fail("invalid-type", "facts.edges", "edge must contain two vertex indices")
        add_edge(raw_edge[0], raw_edge[1])
    edge_faces: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for face_index, face in enumerate(faces):
        count = len(face)
        if count < 2:
            continue
        for position in range(count):
            a = face[position]
            b = face[(position + 1) % count]
            key = add_edge(a, b)
            if a == b:
                direction = 0
            elif a == key[0] and b == key[1]:
                direction = 1
            elif a == key[1] and b == key[0]:
                direction = -1
            else:
                direction = 0
            edge_faces.setdefault(key, []).append((face_index, direction))
    return edges, edge_faces


def _classify_faces(
    vertices: list[list[float | None]], faces: list[list[int]]
) -> tuple[dict[str, int], list[list[list[float | None]]]]:
    face_types = {"triangle": 0, "quad": 0, "ngon": 0}
    face_positions_by_face: list[list[list[float | None]]] = []
    for face in faces:
        count = len(face)
        if count == 3:
            face_types["triangle"] += 1
        elif count == 4:
            face_types["quad"] += 1
        elif count > 4:
            face_types["ngon"] += 1
        face_positions_by_face.append(
            [list(vertices[index]) if 0 <= index < len(vertices) else [None, None, None] for index in face]
        )
    return face_types, face_positions_by_face


def _edge_positions(vertices: list[list[float | None]], key: tuple[int, int]) -> list[list[float | None]]:
    result = []
    for vertex_index in key:
        if 0 <= vertex_index < len(vertices):
            result.append(list(vertices[vertex_index]))
        else:
            result.append([None, None, None])
    return result


def _degenerate_edge_reason(key: tuple[int, int], positions: list[list[float | None]]) -> str | None:
    if key[0] == key[1]:
        return "self-loop"
    p0 = _position_tuple(positions[0])
    p1 = _position_tuple(positions[1])
    if p0 is None or p1 is None:
        return None
    distance_squared = sum((p0[axis] - p1[axis]) ** 2 for axis in range(3))
    if distance_squared <= _EDGE_EPS * _EDGE_EPS:
        return "zero-length"
    return None


def _collect_edge_facts(
    edges: list[list[int]],
    edge_faces: dict[tuple[int, int], list[tuple[int, int]]],
    vertices: list[list[float | None]],
) -> dict[str, list[dict[str, Any]]]:
    boundary_edges: list[dict[str, Any]] = []
    non_manifold_edges: list[dict[str, Any]] = []
    loose_edges: list[dict[str, Any]] = []
    degenerate_edges: list[dict[str, Any]] = []
    winding_inconsistent_edges: list[dict[str, Any]] = []
    for edge_number, edge in enumerate(edges):
        key = (edge[0], edge[1])
        uses = edge_faces.get(key, [])
        face_ids = [face_index for face_index, _direction in uses]
        positions = _edge_positions(vertices, key)
        locator = {"edge": edge_number, "vertices": [key[0], key[1]], "positions": positions}
        if len(uses) == 1:
            boundary_edges.append({**locator, "faces": face_ids})
        elif len(uses) > 2:
            non_manifold_edges.append({**locator, "faces": face_ids})
        elif len(uses) == 0:
            loose_edges.append(locator)
        reason = _degenerate_edge_reason(key, positions)
        if reason is not None:
            degenerate_edges.append({**locator, "reason": reason})
        if len(uses) == 2 and uses[0][1] != 0 and uses[0][1] == uses[1][1]:
            winding_inconsistent_edges.append({**locator, "faces": face_ids})
    return {
        "boundary_edges": boundary_edges,
        "non_manifold_edges": non_manifold_edges,
        "loose_edges": loose_edges,
        "degenerate_edges": degenerate_edges,
        "winding_inconsistent_edges": winding_inconsistent_edges,
    }


def _collect_degenerate_faces(
    faces: list[list[int]], face_positions_by_face: list[list[list[float | None]]]
) -> list[dict[str, Any]]:
    degenerate_faces: list[dict[str, Any]] = []
    for face_index, face in enumerate(faces):
        positions = face_positions_by_face[face_index]
        area = _polygon_area([_position_tuple(position) for position in positions])
        reason = None
        if len(face) < 3:
            reason = "too-few-vertices"
        elif len(set(face)) != len(face):
            reason = "repeated-vertex"
        elif area is not None and area <= _AREA_EPS:
            reason = "zero-area"
        if reason is not None:
            degenerate_faces.append(
                {
                    "face": face_index,
                    "vertices": list(face),
                    "positions": [list(position) for position in positions],
                    "area": float(area if area is not None else 0.0),
                    "reason": reason,
                }
            )
    return degenerate_faces


def _collect_loose_vertices(
    vertices: list[list[float | None]], edges: list[list[int]]
) -> list[dict[str, Any]]:
    used_vertices: set[int] = set()
    for key in edges:
        used_vertices.add(key[0])
        used_vertices.add(key[1])
    return [
        {"vertex": index, "position": list(vertices[index])}
        for index in range(len(vertices))
        if index not in used_vertices
    ]


def _orientation_facts(
    closed_manifold: bool,
    face_positions_by_face: list[list[list[float | None]]],
    winding_inconsistent_edges: list[dict[str, Any]],
) -> tuple[float | None, bool, bool]:
    signed_volume = None
    if closed_manifold:
        signed_volume = _signed_volume(
            [[_position_tuple(position) for position in face_positions] for face_positions in face_positions_by_face]
        )
    inverted_shell = bool(closed_manifold and signed_volume is not None and signed_volume < -_VOLUME_EPS)
    closed_solid_winding_inconsistent = bool(closed_manifold and winding_inconsistent_edges)
    return signed_volume, inverted_shell, closed_solid_winding_inconsistent


def _core_counts(
    vertices: list[list[float | None]],
    edges: list[list[int]],
    faces: list[list[int]],
    non_finite_vertices: list[dict[str, Any]],
    edge_facts: dict[str, list[dict[str, Any]]],
    degenerate_faces: list[dict[str, Any]],
    loose_vertices: list[dict[str, Any]],
) -> dict[str, int]:
    return {
        "vertices": len(vertices),
        "edges": len(edges),
        "faces": len(faces),
        "triangles": sum(max(len(face) - 2, 0) for face in faces),
        "boundary_edges": len(edge_facts["boundary_edges"]),
        "non_manifold_edges": len(edge_facts["non_manifold_edges"]),
        "loose_edges": len(edge_facts["loose_edges"]),
        "loose_vertices": len(loose_vertices),
        "degenerate_edges": len(edge_facts["degenerate_edges"]),
        "degenerate_faces": len(degenerate_faces),
        "winding_inconsistent_edges": len(edge_facts["winding_inconsistent_edges"]),
        "non_finite_vertices": len(non_finite_vertices),
    }


def _locator_positions(items: list[dict[str, Any]]) -> list[list[float | None]]:
    return [position for item in items for position in item["positions"]]


def _core_regions(
    edge_facts: dict[str, list[dict[str, Any]]],
    loose_vertices: list[dict[str, Any]],
    degenerate_faces: list[dict[str, Any]],
) -> dict[str, dict[str, list[float]] | None]:
    return {
        "boundary_edges": _bounds_from_positions(_locator_positions(edge_facts["boundary_edges"])),
        "non_manifold_edges": _bounds_from_positions(_locator_positions(edge_facts["non_manifold_edges"])),
        "loose_edges": _bounds_from_positions(_locator_positions(edge_facts["loose_edges"])),
        "loose_vertices": _bounds_from_positions([item["position"] for item in loose_vertices]),
        "degenerate_edges": _bounds_from_positions(_locator_positions(edge_facts["degenerate_edges"])),
        "degenerate_faces": _bounds_from_positions(_locator_positions(degenerate_faces)),
        "winding_inconsistent_edges": _bounds_from_positions(
            _locator_positions(edge_facts["winding_inconsistent_edges"])
        ),
    }


def extract_core_facts(facts: Any) -> dict[str, Any]:
    """Extract objective core topology facts and locators from evaluated geometry facts."""
    raw_edges, vertices, faces, non_finite_vertices = _parse_geometry_inputs(facts)
    edges, edge_faces = _build_edge_graph(raw_edges, faces)
    face_types, face_positions_by_face = _classify_faces(vertices, faces)
    edge_facts = _collect_edge_facts(edges, edge_faces, vertices)
    degenerate_faces = _collect_degenerate_faces(faces, face_positions_by_face)
    loose_vertices = _collect_loose_vertices(vertices, edges)
    closed_manifold = bool(
        faces
        and not edge_facts["boundary_edges"]
        and not edge_facts["non_manifold_edges"]
        and not edge_facts["loose_edges"]
        and not loose_vertices
    )
    signed_volume, inverted_shell, closed_solid_winding_inconsistent = _orientation_facts(
        closed_manifold, face_positions_by_face, edge_facts["winding_inconsistent_edges"]
    )
    counts = _core_counts(
        vertices, edges, faces, non_finite_vertices, edge_facts, degenerate_faces, loose_vertices
    )
    regions = _core_regions(edge_facts, loose_vertices, degenerate_faces)
    return {
        "space": facts.get("space", "world"),
        "geometry": {
            "vertices": [list(vertex) for vertex in vertices],
            "edges": [list(edge) for edge in edges],
            "faces": [list(face) for face in faces],
        },
        "counts": counts,
        "face_types": face_types,
        "boundary_edges": edge_facts["boundary_edges"],
        "non_manifold_edges": edge_facts["non_manifold_edges"],
        "loose_edges": edge_facts["loose_edges"],
        "loose_vertices": loose_vertices,
        "degenerate_edges": edge_facts["degenerate_edges"],
        "degenerate_faces": degenerate_faces,
        "winding_inconsistent_edges": edge_facts["winding_inconsistent_edges"],
        "non_finite_vertices": non_finite_vertices,
        "closed_manifold": closed_manifold,
        "closed_solid_winding_inconsistent": closed_solid_winding_inconsistent,
        "signed_volume": signed_volume,
        "inverted_shell": inverted_shell,
        "regions": regions,
    }


def _dedup_gaps(gaps: list[CoverageGap]) -> tuple[CoverageGap, ...]:
    unique: dict[tuple[str, str, str], CoverageGap] = {}
    for gap in gaps:
        unique[(gap.domain, gap.reason, gap.detail)] = gap
    return tuple(unique.values())


def _observation_input_from_six_one(
    observed: Observation,
) -> tuple[ResourceRef, ObservationView, RevisionVector, str, Mapping[str, Any], bool, list[str], list[CoverageGap]]:
    geometry_source = (
        observed.data.get("geometry") if isinstance(observed.data.get("geometry"), Mapping) else observed.data
    )
    raw_complete = observed.coverage.status is CoverageStatus.COMPLETE
    raw_unknown = [gap.detail or gap.reason for gap in observed.coverage.gaps]
    return (
        observed.target,
        observed.view,
        observed.revisions,
        observed.digest,
        geometry_source,
        raw_complete,
        raw_unknown,
        [],
    )


def _parse_revision_entries(
    revisions_block: Any, target: ResourceRef
) -> tuple[RevisionVector, list[CoverageGap]]:
    if not isinstance(revisions_block, Mapping):
        fail("invalid-type", "observation.revisions", "expected revision map")
    refs: list[ResourceRef] = []
    dependency_gaps: list[CoverageGap] = []
    for resource_id, entry in revisions_block.items():
        if not isinstance(entry, Mapping):
            dependency_gaps.append(CoverageGap("dependencies", "dependency-not-live", str(resource_id)))
            continue
        revision = entry.get("revision")
        status = entry.get("status", "live")
        if status != "live" or isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
            dependency_gaps.append(CoverageGap("dependencies", "dependency-not-live", str(resource_id)))
            continue
        kind = entry.get("kind")
        generation = entry.get("generation", 0)
        try:
            refs.append(ResourceRef(str(resource_id), kind, revision, generation))
        except Exception:
            dependency_gaps.append(CoverageGap("dependencies", "dependency-not-live", str(resource_id)))
    if target.id not in {ref.id for ref in refs}:
        fail("invalid-value", "observation.revisions", "target revision is missing or not live")
    return RevisionVector(tuple(refs)), dependency_gaps


def _observation_input_from_mapping(
    observed: Mapping[str, Any],
) -> tuple[ResourceRef, ObservationView, RevisionVector, str, Mapping[str, Any], bool, list[str], list[CoverageGap]]:
    if "target" not in observed or "view" not in observed or "revisions" not in observed or "digest" not in observed:
        fail("missing-field", "observation", "target, view, revisions and digest are required")
    target = ResourceRef.from_dict(observed["target"])
    try:
        view = ObservationView(observed["view"])
    except ValueError:
        fail("invalid-value", "observation.view", "unknown observation view")
    digest = require_sha256(observed["digest"], "observation.digest")
    data_block = observed.get("data")
    geometry_source = data_block if isinstance(data_block, Mapping) else {}
    coverage_block = observed.get("coverage")
    coverage_map = coverage_block if isinstance(coverage_block, Mapping) else {}
    raw_complete = coverage_map.get("complete") is True
    raw_unknown_value = coverage_map.get("unknown")
    raw_unknown = [str(item) for item in raw_unknown_value] if isinstance(raw_unknown_value, (list, tuple)) else []
    revisions, dependency_gaps = _parse_revision_entries(observed["revisions"], target)
    return target, view, revisions, digest, geometry_source, raw_complete, raw_unknown, dependency_gaps


def _parse_observation_input(
    observed: Any,
) -> tuple[ResourceRef, ObservationView, RevisionVector, str, Mapping[str, Any], bool, list[str], list[CoverageGap]]:
    if isinstance(observed, Observation):
        return _observation_input_from_six_one(observed)
    if isinstance(observed, Mapping):
        return _observation_input_from_mapping(observed)
    fail("invalid-type", "observation", "expected observation mapping or Observation")


def _core_coverage(
    raw_complete: bool,
    raw_unknown: list[str],
    dependency_gaps: list[CoverageGap],
    facts: Mapping[str, Any],
) -> Coverage:
    gaps: list[CoverageGap] = []
    if not raw_complete:
        covered: tuple[str, ...] = ()
        if raw_unknown:
            for reason in raw_unknown:
                gaps.append(CoverageGap("topology.core", "observation-incomplete", reason))
        else:
            gaps.append(CoverageGap("topology.core", "observation-incomplete", "observation coverage is incomplete"))
    else:
        covered = CORE_COVERED_DOMAINS
        gaps.extend(dependency_gaps)
    for domain, reason, detail in UNIMPLEMENTED_DOMAINS:
        gaps.append(CoverageGap(domain, reason, detail))
    if facts["counts"]["non_finite_vertices"] > 0:
        gaps.append(
            CoverageGap(
                "topology.geometry",
                "non-finite-coordinates",
                "non-finite vertex coordinates detected; geometric measures are incomplete",
            )
        )
    unique_gaps = _dedup_gaps(gaps)
    if covered:
        return Coverage.partial(covered, unique_gaps) if unique_gaps else Coverage.complete(covered)
    return Coverage.unavailable(unique_gaps)


def topology_observation(
    observed: Any,
    *,
    observation_id: str | None = None,
    extractor: ExtractorVersion | None = None,
) -> Observation:
    """Map a 4.6 base/evaluated observation (or 6.1 observation) to core topology facts."""
    target, view, revisions, digest, geometry_source, raw_complete, raw_unknown, dependency_gaps = (
        _parse_observation_input(observed)
    )
    active_extractor = extractor if extractor is not None else CORE_EXTRACTOR
    if not isinstance(active_extractor, ExtractorVersion):
        fail("invalid-type", "extractor", "expected ExtractorVersion")
    active_id = observation_id if observation_id is not None else "topology-core:%s:%s" % (target.id, digest[:16])
    if view is ObservationView.BASE:
        coverage = Coverage.unavailable(
            [CoverageGap("topology.core", "evaluated-view-required", "base observation cannot conclude final topology")]
        )
        data = {"space": geometry_source.get("space", "world"), "base_view": True}
        return Observation(
            observation_id=active_id,
            target=target,
            view=view,
            revisions=revisions,
            digest=digest,
            extractor=active_extractor,
            coverage=coverage,
            data=data,
        )
    facts = extract_core_facts(geometry_source)
    coverage = _core_coverage(raw_complete, raw_unknown, dependency_gaps, facts)
    return Observation(
        observation_id=active_id,
        target=target,
        view=view,
        revisions=revisions,
        digest=digest,
        extractor=active_extractor,
        coverage=coverage,
        data=facts,
    )
