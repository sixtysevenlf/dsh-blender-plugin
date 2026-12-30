# -*- coding: utf-8 -*-
"""Advanced structural topology facts with locators and contextual coverage.

Builds on core evaluated topology facts: vertex valence and interior poles, dihedral
angle extremes and creased edges, non-manifold neighborhoods, non-planar faces and
non-quad faces. All outputs are objective facts with locators; nothing here grades
aesthetics or emits an overall fail. Edge-flow continuity and subdivision-support
heuristics are not invented: they remain explicit coverage gaps.
"""

from __future__ import annotations

import math
from typing import Any, Mapping

from . import topology as core_topology
from .coverage import Coverage, CoverageGap, fail
from .types import ExtractorVersion, Observation, ObservationView

__all__ = [
    "ADVANCED_COVERED_DOMAINS",
    "ADVANCED_EXTRACTOR",
    "ADVANCED_UNIMPLEMENTED_DOMAINS",
    "advanced_observation",
    "extract_advanced_facts",
]

ADVANCED_EXTRACTOR = ExtractorVersion("topology-advanced", "1")
ADVANCED_COVERED_DOMAINS = (
    "topology.advanced.valence",
    "topology.advanced.planarity",
    "topology.advanced.dihedral",
    "topology.advanced.non-manifold-neighborhood",
)
ADVANCED_UNIMPLEMENTED_DOMAINS = (
    ("edge-flow-continuity", "not-implemented", "loop continuity algorithm is not implemented"),
    (
        "subdivision-support",
        "uncalibrated",
        "support-loop heuristics are not calibrated; sharp and pole facts are reported without verdict",
    ),
)
_PLANARITY_EPS = 1e-6
_CREASE_EPS_DEGREES = 1e-6


def _face_normal_and_area(positions: list[list[float | None]]) -> tuple[tuple[float, float, float] | None, float | None]:
    if len(positions) < 3:
        return None, 0.0
    tuples = [core_topology._position_tuple(position) for position in positions]
    if any(position is None for position in tuples):
        return None, None
    nx = 0.0
    ny = 0.0
    nz = 0.0
    count = len(tuples)
    for index in range(count):
        current = tuples[index]
        following = tuples[(index + 1) % count]
        assert current is not None and following is not None
        nx += (current[1] - following[1]) * (current[2] + following[2])
        ny += (current[2] - following[2]) * (current[0] + following[0])
        nz += (current[0] - following[0]) * (current[1] + following[1])
    length = math.sqrt(nx * nx + ny * ny + nz * nz)
    area = round(0.5 * length, 9)
    if length <= 1e-12:
        return None, area
    return (nx / length, ny / length, nz / length), area


def _planarity_deviation(
    positions: list[list[float | None]],
    normal: tuple[float, float, float] | None,
) -> float | None:
    if normal is None:
        return None
    tuples = [core_topology._position_tuple(position) for position in positions]
    if any(position is None for position in tuples):
        return None
    points = [position for position in tuples if position is not None]
    if not points:
        return None
    count = float(len(points))
    centroid = (
        sum(point[0] for point in points) / count,
        sum(point[1] for point in points) / count,
        sum(point[2] for point in points) / count,
    )
    deviation = 0.0
    for point in points:
        distance = abs(
            (point[0] - centroid[0]) * normal[0]
            + (point[1] - centroid[1]) * normal[1]
            + (point[2] - centroid[2]) * normal[2]
        )
        if distance > deviation:
            deviation = distance
    return deviation


def _edge_uses(faces: list[list[int]]) -> dict[tuple[int, int], list[tuple[int, int]]]:
    uses: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for face_index, face in enumerate(faces):
        count = len(face)
        if count < 2:
            continue
        for position in range(count):
            a = face[position]
            b = face[(position + 1) % count]
            key = (a, b) if a <= b else (b, a)
            if a == b:
                direction = 0
            elif a == key[0] and b == key[1]:
                direction = 1
            else:
                direction = -1
            uses.setdefault(key, []).append((face_index, direction))
    return uses


def _edge_position(vertices: list[list[float | None]], vertex_index: int) -> list[float | None]:
    if 0 <= vertex_index < len(vertices):
        return list(vertices[vertex_index])
    return [None, None, None]


def _build_vertex_edges(edges: list[list[int]]) -> dict[int, set[int]]:
    vertex_edges: dict[int, set[int]] = {}
    for edge_index, edge in enumerate(edges):
        a, b = edge[0], edge[1]
        vertex_edges.setdefault(a, set()).add(edge_index)
        vertex_edges.setdefault(b, set()).add(edge_index)
    return vertex_edges


def _boundary_vertices(core: Mapping[str, Any]) -> set[int]:
    boundary_vertices: set[int] = set()
    for locator in core["boundary_edges"]:
        for vertex_index in locator["vertices"]:
            boundary_vertices.add(vertex_index)
    return boundary_vertices


def _collect_valence_facts(
    vertices: list[list[float | None]],
    vertex_edges: dict[int, set[int]],
    boundary_vertices: set[int],
) -> tuple[dict[str, int], list[dict[str, Any]], list[dict[str, Any]]]:
    valence_histogram: dict[str, int] = {}
    non_four_valence_vertices: list[dict[str, Any]] = []
    poles: list[dict[str, Any]] = []
    for vertex_index in range(len(vertices)):
        valence = len(vertex_edges.get(vertex_index, set()))
        key = str(valence)
        valence_histogram[key] = valence_histogram.get(key, 0) + 1
        is_boundary = vertex_index in boundary_vertices
        if valence != 4:
            non_four_valence_vertices.append(
                {
                    "vertex": vertex_index,
                    "valence": valence,
                    "boundary": is_boundary,
                    "position": list(vertices[vertex_index]),
                }
            )
            if not is_boundary:
                poles.append(
                    {
                        "vertex": vertex_index,
                        "valence": valence,
                        "position": list(vertices[vertex_index]),
                    }
                )
    return valence_histogram, non_four_valence_vertices, poles


def _collect_face_facts(
    vertices: list[list[float | None]], faces: list[list[int]]
) -> tuple[list[tuple[float, float, float] | None], list[dict[str, Any]], list[dict[str, Any]]]:
    face_positions = [
        [list(vertices[index]) if 0 <= index < len(vertices) else [None, None, None] for index in face]
        for face in faces
    ]
    face_normals: list[tuple[float, float, float] | None] = []
    non_planar_faces: list[dict[str, Any]] = []
    non_quad_faces: list[dict[str, Any]] = []
    for face_index, face in enumerate(faces):
        positions = face_positions[face_index]
        normal, area = _face_normal_and_area(positions)
        face_normals.append(normal)
        deviation = _planarity_deviation(positions, normal)
        if deviation is not None and deviation > _PLANARITY_EPS:
            non_planar_faces.append(
                {
                    "face": face_index,
                    "vertices": list(face),
                    "positions": [list(position) for position in positions],
                    "deviation": round(deviation, 9),
                    "area": area,
                }
            )
        if len(face) != 4:
            non_quad_faces.append(
                {
                    "face": face_index,
                    "vertices": list(face),
                    "vertex_count": len(face),
                    "positions": [list(position) for position in positions],
                    "region": core_topology._bounds_from_positions([list(position) for position in positions]),
                }
            )
    return face_normals, non_planar_faces, non_quad_faces


def _dihedral_angle_degrees(
    first_normal: tuple[float, float, float], second_normal: tuple[float, float, float]
) -> float:
    dot = (
        first_normal[0] * second_normal[0]
        + first_normal[1] * second_normal[1]
        + first_normal[2] * second_normal[2]
    )
    dot = max(-1.0, min(1.0, dot))
    return round(math.degrees(math.acos(dot)), 9)


def _collect_dihedral_facts(
    edges: list[list[int]],
    edge_uses: dict[tuple[int, int], list[tuple[int, int]]],
    face_normals: list[tuple[float, float, float] | None],
    vertices: list[list[float | None]],
) -> tuple[
    list[dict[str, Any]],
    list[dict[str, Any]],
    dict[str, float] | None,
    dict[str, Any] | None,
    dict[str, Any] | None,
    list[dict[str, Any]],
]:
    measured: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    for edge_index, edge in enumerate(edges):
        key = (edge[0], edge[1])
        uses = edge_uses.get(key, [])
        if len(uses) != 2:
            continue
        first_face, second_face = uses[0][0], uses[1][0]
        locator = {
            "edge": edge_index,
            "vertices": [key[0], key[1]],
            "faces": [first_face, second_face],
            "positions": [_edge_position(vertices, key[0]), _edge_position(vertices, key[1])],
        }
        first_normal = face_normals[first_face]
        second_normal = face_normals[second_face]
        if first_normal is None or second_normal is None:
            skipped.append({**locator, "reason": "degenerate-face-normal"})
            continue
        measured.append({**locator, "angle_degrees": _dihedral_angle_degrees(first_normal, second_normal)})
    if measured:
        angles = [item["angle_degrees"] for item in measured]
        summary = {"min": min(angles), "max": max(angles), "mean": round(sum(angles) / len(angles), 9)}
        min_edge = min(measured, key=lambda item: (item["angle_degrees"], item["edge"]))
        max_edge = max(measured, key=lambda item: (item["angle_degrees"], -item["edge"]))
    else:
        summary = None
        min_edge = None
        max_edge = None
    creased = [item for item in measured if item["angle_degrees"] > _CREASE_EPS_DEGREES]
    return measured, skipped, summary, min_edge, max_edge, creased


def _collect_non_manifold_facts(
    core: Mapping[str, Any],
    vertices: list[list[float | None]],
    vertex_edges: dict[int, set[int]],
    boundary_vertices: set[int],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    neighborhoods: list[dict[str, Any]] = []
    vertex_edges_by_non_manifold: dict[int, set[int]] = {}
    for locator in core["non_manifold_edges"]:
        a, b = locator["vertices"][0], locator["vertices"][1]
        positions = [list(position) for position in locator["positions"]]
        neighborhoods.append(
            {
                "edge": locator["edge"],
                "vertices": [a, b],
                "faces": list(locator["faces"]),
                "positions": positions,
                "endpoint_valences": [len(vertex_edges.get(a, set())), len(vertex_edges.get(b, set()))],
                "endpoint_boundary": [a in boundary_vertices, b in boundary_vertices],
                "region": core_topology._bounds_from_positions(positions),
            }
        )
        for vertex_index in (a, b):
            vertex_edges_by_non_manifold.setdefault(vertex_index, set()).add(locator["edge"])
    non_manifold_vertices = [
        {
            "vertex": vertex_index,
            "position": list(vertices[vertex_index]) if 0 <= vertex_index < len(vertices) else [None, None, None],
            "valence": len(vertex_edges.get(vertex_index, set())),
            "non_manifold_edges": sorted(vertex_edges_by_non_manifold[vertex_index]),
        }
        for vertex_index in sorted(vertex_edges_by_non_manifold)
    ]
    return neighborhoods, non_manifold_vertices


def _collect_contextual_facts(
    poles: list[dict[str, Any]],
    non_quad_faces: list[dict[str, Any]],
    non_planar_faces: list[dict[str, Any]],
    creased_edges: list[dict[str, Any]],
    non_manifold_neighborhoods: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    contextual_facts: list[dict[str, Any]] = []
    for item in poles:
        contextual_facts.append(
            {"kind": "pole", "vertex": item["vertex"], "valence": item["valence"], "position": item["position"]}
        )
    for item in non_quad_faces:
        contextual_facts.append(
            {
                "kind": "non-quad-face",
                "face": item["face"],
                "vertex_count": item["vertex_count"],
                "region": item["region"],
            }
        )
    for item in non_planar_faces:
        contextual_facts.append(
            {
                "kind": "non-planar-face",
                "face": item["face"],
                "deviation": item["deviation"],
                "region": core_topology._bounds_from_positions(item["positions"]),
            }
        )
    for item in creased_edges:
        contextual_facts.append(
            {
                "kind": "creased-edge",
                "edge": item["edge"],
                "angle_degrees": item["angle_degrees"],
                "region": core_topology._bounds_from_positions(item["positions"]),
            }
        )
    for item in non_manifold_neighborhoods:
        contextual_facts.append(
            {
                "kind": "non-manifold-neighborhood",
                "edge": item["edge"],
                "faces": item["faces"],
                "region": item["region"],
            }
        )
    return contextual_facts


def _advanced_counts(
    vertices: list[list[float | None]],
    edges: list[list[int]],
    faces: list[list[int]],
    non_four_valence_vertices: list[dict[str, Any]],
    poles: list[dict[str, Any]],
    non_quad_faces: list[dict[str, Any]],
    non_planar_faces: list[dict[str, Any]],
    measured: list[dict[str, Any]],
    skipped: list[dict[str, Any]],
    creased_edges: list[dict[str, Any]],
    non_manifold_neighborhoods: list[dict[str, Any]],
) -> dict[str, int]:
    return {
        "vertices": len(vertices),
        "edges": len(edges),
        "faces": len(faces),
        "non_four_valence_vertices": len(non_four_valence_vertices),
        "poles": len(poles),
        "non_quad_faces": len(non_quad_faces),
        "non_planar_faces": len(non_planar_faces),
        "dihedral_edges_measured": len(measured),
        "dihedral_edges_skipped": len(skipped),
        "creased_edges": len(creased_edges),
        "non_manifold_neighborhoods": len(non_manifold_neighborhoods),
    }


def _advanced_regions(
    poles: list[dict[str, Any]],
    non_quad_faces: list[dict[str, Any]],
    non_planar_faces: list[dict[str, Any]],
    creased_edges: list[dict[str, Any]],
    non_manifold_neighborhoods: list[dict[str, Any]],
) -> dict[str, dict[str, list[float]] | None]:
    def positions_of(items: list[dict[str, Any]]) -> list[list[float | None]]:
        return [position for item in items for position in item["positions"]]

    return {
        "poles": core_topology._bounds_from_positions([item["position"] for item in poles]),
        "non_quad_faces": core_topology._bounds_from_positions(positions_of(non_quad_faces)),
        "non_planar_faces": core_topology._bounds_from_positions(positions_of(non_planar_faces)),
        "creased_edges": core_topology._bounds_from_positions(positions_of(creased_edges)),
        "non_manifold_neighborhoods": core_topology._bounds_from_positions(
            positions_of(non_manifold_neighborhoods)
        ),
    }


def extract_advanced_facts(facts: Any) -> dict[str, Any]:
    """Extract objective advanced structural facts from evaluated geometry facts."""
    core = core_topology.extract_core_facts(facts)
    geometry = core["geometry"]
    vertices = [list(vertex) for vertex in geometry["vertices"]]
    edges = [list(edge) for edge in geometry["edges"]]
    faces = [list(face) for face in geometry["faces"]]
    vertex_edges = _build_vertex_edges(edges)
    boundary_vertices = _boundary_vertices(core)
    valence_histogram, non_four_valence_vertices, poles = _collect_valence_facts(
        vertices, vertex_edges, boundary_vertices
    )
    face_normals, non_planar_faces, non_quad_faces = _collect_face_facts(vertices, faces)
    measured, skipped, dihedral_summary, min_edge, max_edge, creased_edges = _collect_dihedral_facts(
        edges, _edge_uses(faces), face_normals, vertices
    )
    non_manifold_neighborhoods, non_manifold_vertices = _collect_non_manifold_facts(
        core, vertices, vertex_edges, boundary_vertices
    )
    contextual_facts = _collect_contextual_facts(
        poles, non_quad_faces, non_planar_faces, creased_edges, non_manifold_neighborhoods
    )
    counts = _advanced_counts(
        vertices,
        edges,
        faces,
        non_four_valence_vertices,
        poles,
        non_quad_faces,
        non_planar_faces,
        measured,
        skipped,
        creased_edges,
        non_manifold_neighborhoods,
    )
    regions = _advanced_regions(poles, non_quad_faces, non_planar_faces, creased_edges, non_manifold_neighborhoods)
    return {
        "space": core.get("space", "world"),
        "geometry": {
            "vertices": [list(vertex) for vertex in vertices],
            "edges": [list(edge) for edge in edges],
            "faces": [list(face) for face in faces],
        },
        "face_types": dict(core["face_types"]),
        "counts": counts,
        "valence_histogram": dict(sorted(valence_histogram.items(), key=lambda item: int(item[0]))),
        "non_four_valence_vertices": non_four_valence_vertices,
        "poles": poles,
        "non_quad_faces": non_quad_faces,
        "non_planar_faces": non_planar_faces,
        "dihedral_angle_degrees": dihedral_summary,
        "min_dihedral_edge": min_edge,
        "max_dihedral_edge": max_edge,
        "creased_edges": creased_edges,
        "skipped_dihedral_edges": skipped,
        "non_manifold_neighborhoods": non_manifold_neighborhoods,
        "non_manifold_vertices": non_manifold_vertices,
        "contextual_facts": contextual_facts,
        "regions": regions,
    }


def _dedup_gaps(gaps: list[CoverageGap]) -> tuple[CoverageGap, ...]:
    unique: dict[tuple[str, str, str], CoverageGap] = {}
    for gap in gaps:
        unique[(gap.domain, gap.reason, gap.detail)] = gap
    return tuple(unique.values())


def advanced_observation(
    source: Any,
    *,
    observation_id: str | None = None,
    extractor: ExtractorVersion | None = None,
) -> Observation:
    """Map a 4.6 observation or 6.2 core observation to advanced structural facts."""
    if isinstance(source, Observation):
        source_observation = source
    elif isinstance(source, Mapping):
        source_observation = core_topology.topology_observation(source)
    else:
        fail("invalid-type", "source", "expected observation mapping or Observation")
    active_extractor = extractor if extractor is not None else ADVANCED_EXTRACTOR
    if not isinstance(active_extractor, ExtractorVersion):
        fail("invalid-type", "extractor", "expected ExtractorVersion")
    active_id = (
        observation_id
        if observation_id is not None
        else "topology-advanced:%s:%s" % (source_observation.target.id, source_observation.digest[:16])
    )
    if source_observation.view is ObservationView.BASE:
        space = source_observation.data.get("space", "world") if isinstance(source_observation.data, Mapping) else "world"
        coverage = Coverage.unavailable(
            [CoverageGap("topology.advanced", "evaluated-view-required", "base observation cannot conclude advanced topology")]
        )
        return Observation(
            observation_id=active_id,
            target=source_observation.target,
            view=source_observation.view,
            revisions=source_observation.revisions,
            digest=source_observation.digest,
            extractor=active_extractor,
            coverage=coverage,
            data={"space": space, "base_view": True},
        )
    geometry = source_observation.data.get("geometry") if isinstance(source_observation.data, Mapping) else None
    if not isinstance(geometry, Mapping):
        fail("invalid-value", "observation.data.geometry", "advanced topology requires core geometry facts")
    facts = extract_advanced_facts(geometry)
    gaps = list(source_observation.coverage.gaps)
    for domain, reason, detail in ADVANCED_UNIMPLEMENTED_DOMAINS:
        gaps.append(CoverageGap(domain, reason, detail))
    skipped = facts["counts"]["dihedral_edges_skipped"]
    if skipped:
        gaps.append(
            CoverageGap(
                "topology.advanced.dihedral",
                "degenerate-face-normal",
                "dihedral angle skipped on %d edges adjacent to degenerate faces" % skipped,
            )
        )
    unique_gaps = _dedup_gaps(gaps)
    covered: tuple[str, ...] = ()
    if source_observation.coverage.covered:
        covered = tuple(source_observation.coverage.covered) + ADVANCED_COVERED_DOMAINS
    if covered:
        coverage = Coverage.partial(covered, unique_gaps) if unique_gaps else Coverage.complete(covered)
    else:
        coverage = Coverage.unavailable(unique_gaps)
    return Observation(
        observation_id=active_id,
        target=source_observation.target,
        view=source_observation.view,
        revisions=source_observation.revisions,
        digest=source_observation.digest,
        extractor=active_extractor,
        coverage=coverage,
        data=facts,
    )
