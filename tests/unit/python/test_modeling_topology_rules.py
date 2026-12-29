# -*- coding: utf-8 -*-
"""Core evaluated topology facts, locators, coverage and evidence stability.

Facts stay objective: boundary edges, non-manifold edges, degenerate elements,
loose elements, face types and winding/volume orientation are reported with
locators and never turned into an automatic fail for normal open boundaries or
other contextual choices. Missing self-intersection or shading-normal coverage
is explicit and degrades instead of pretending a complete topology pass.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT / "blender" / "python") not in sys.path:
    sys.path.insert(0, str(ROOT / "blender" / "python"))

from dsh_blender_runtime.modeling import geometry_stats  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import coverage as cov  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import topology  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402

RID = "11111111-1111-4111-8111-111111111111"
MESH_RID = "22222222-2222-4222-8222-222222222222"
RULE_VERSION = ev.RulePackVersion("evaluation-rules", "v1", "a" * 64)
CUBE_VERTS = [
    [0.0, 0.0, 0.0],
    [1.0, 0.0, 0.0],
    [1.0, 1.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, 0.0, 1.0],
    [1.0, 0.0, 1.0],
    [1.0, 1.0, 1.0],
    [0.0, 1.0, 1.0],
]
CUBE_EDGES = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [4, 5],
    [5, 6],
    [6, 7],
    [7, 4],
    [0, 4],
    [1, 5],
    [2, 6],
    [3, 7],
]
CUBE_FACES = [
    [0, 3, 2, 1],
    [4, 5, 6, 7],
    [0, 1, 5, 4],
    [1, 2, 6, 5],
    [2, 3, 7, 6],
    [3, 0, 4, 7],
]


def cube_facts():
    return {
        "space": "world",
        "vertices": [list(vertex) for vertex in CUBE_VERTS],
        "edges": [list(edge) for edge in CUBE_EDGES],
        "faces": [list(face) for face in CUBE_FACES],
    }


def sheet_facts():
    return {
        "space": "world",
        "vertices": [[2.0, 3.0, 4.0], [4.0, 3.0, 4.0], [4.0, 4.0, 4.0], [2.0, 4.0, 4.0]],
        "edges": [[0, 1], [1, 2], [2, 3], [3, 0]],
        "faces": [[0, 1, 2, 3]],
    }


def raw_observation(
    facts,
    *,
    view: str = "evaluated",
    complete: bool = True,
    unknown=(),
    revisions=None,
    digest=None,
    target=None,
):
    target = target if target is not None else {"id": RID, "kind": "object", "revision": 1, "generation": 0}
    revs = (
        revisions
        if revisions is not None
        else {
            RID: {"kind": "object", "revision": 1, "generation": 0, "status": "live", "name": "Object"},
            MESH_RID: {"kind": "mesh", "revision": 1, "generation": 0, "status": "live", "name": "Mesh"},
        }
    )
    return {
        "target": target,
        "view": view,
        "revisions": revs,
        "digest": digest if digest is not None else geometry_stats.geometry_digest(facts),
        "coverage": {
            "view": view,
            "evaluated": view == "evaluated",
            "complete": complete,
            "modifiers": [],
            "modifiers_applied": view == "evaluated",
            "instances": {"covered": True, "count": 0},
            "unknown": list(unknown),
        },
        "data": {
            "space": facts.get("space", "world"),
            "counts": {},
            "bounds": geometry_stats.bounds(facts["vertices"]),
            "empty": not facts["vertices"] and not facts["faces"],
            "vertices": [list(vertex) for vertex in facts["vertices"]],
            "edges": [list(edge) for edge in facts["edges"]],
            "faces": [list(face) for face in facts["faces"]],
            "material_indices": [0] * len(facts["faces"]),
            "normals": None,
        },
    }


def gap_keys(observation):
    return {(gap.domain, gap.reason) for gap in observation.coverage.gaps}


def test_closed_box_reports_exact_core_facts_and_partial_coverage():
    observation = topology.topology_observation(raw_observation(cube_facts()))
    assert isinstance(observation, ev.Observation)
    assert observation.view is ev.ObservationView.EVALUATED
    assert observation.target == ev.ResourceRef(RID, "object", 1, 0)
    assert observation.revisions.get(RID) == ev.ResourceRef(RID, "object", 1, 0)
    assert observation.revisions.get(MESH_RID) == ev.ResourceRef(MESH_RID, "mesh", 1, 0)
    assert observation.extractor == topology.CORE_EXTRACTOR
    assert observation.coverage.status is cov.CoverageStatus.PARTIAL
    assert "topology.core" in observation.coverage.covered
    assert ("self-intersection", "not-implemented") in gap_keys(observation)
    assert ("normal-vectors", "not-implemented") in gap_keys(observation)
    data = ev.thaw_json(observation.data)
    assert data["space"] == "world"
    assert data["counts"] == {
        "vertices": 8,
        "edges": 12,
        "faces": 6,
        "triangles": 12,
        "boundary_edges": 0,
        "non_manifold_edges": 0,
        "loose_edges": 0,
        "loose_vertices": 0,
        "degenerate_edges": 0,
        "degenerate_faces": 0,
        "winding_inconsistent_edges": 0,
        "non_finite_vertices": 0,
    }
    assert data["face_types"] == {"triangle": 0, "quad": 6, "ngon": 0}
    assert data["closed_manifold"] is True
    assert data["closed_solid_winding_inconsistent"] is False
    assert data["inverted_shell"] is False
    assert data["signed_volume"] == pytest.approx(1.0)
    assert data["boundary_edges"] == []
    assert data["non_manifold_edges"] == []
    assert data["winding_inconsistent_edges"] == []
    assert data["regions"]["boundary_edges"] is None
    assert data["geometry"]["vertices"][0] == [0.0, 0.0, 0.0]
    assert {tuple(edge) for edge in data["geometry"]["edges"]} == {tuple(sorted(edge)) for edge in CUBE_EDGES}
    assert data["geometry"]["faces"] == CUBE_FACES
    assert ev.Observation.from_dict(observation.to_dict()) == observation
    reference = observation.evidence_ref("ev-topology", RULE_VERSION)
    assert reference.digest == observation.content_digest()
    assert reference.revisions == observation.revisions
    assert reference.coverage is cov.CoverageStatus.PARTIAL


def test_open_sheet_reports_boundary_locators_without_automatic_fail():
    observation = topology.topology_observation(raw_observation(sheet_facts()))
    data = ev.thaw_json(observation.data)
    assert data["counts"]["boundary_edges"] == 4
    assert data["counts"]["non_manifold_edges"] == 0
    assert data["counts"]["degenerate_edges"] == 0
    assert data["face_types"] == {"triangle": 0, "quad": 1, "ngon": 0}
    assert data["closed_manifold"] is False
    assert data["signed_volume"] is None
    assert data["inverted_shell"] is False
    assert len(data["boundary_edges"]) == 4
    locators = {tuple(item["vertices"]): item for item in data["boundary_edges"]}
    assert set(locators) == {(0, 1), (1, 2), (2, 3), (0, 3)}
    first = locators[(0, 1)]
    assert first["positions"] == [[2.0, 3.0, 4.0], [4.0, 3.0, 4.0]]
    assert first["faces"] == [0]
    assert data["regions"]["boundary_edges"] == {
        "min": [2.0, 3.0, 4.0],
        "max": [4.0, 4.0, 4.0],
        "size": [2.0, 1.0, 0.0],
    }
    assert observation.coverage.status is cov.CoverageStatus.PARTIAL
    assert "verdict" not in data and "fail" not in data and "findings" not in data
    assert not hasattr(topology, "auto_fail")


def test_non_manifold_edge_has_incident_faces_and_coordinate_region():
    facts = {
        "space": "world",
        "vertices": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0]],
        "edges": [[0, 1], [0, 2], [1, 2], [0, 3], [1, 3], [0, 4], [1, 4]],
        "faces": [[0, 1, 2], [0, 1, 3], [0, 1, 4]],
    }
    data = ev.thaw_json(topology.topology_observation(raw_observation(facts)).data)
    assert data["counts"]["non_manifold_edges"] == 1
    assert data["counts"]["boundary_edges"] == 6
    assert len(data["non_manifold_edges"]) == 1
    locator = data["non_manifold_edges"][0]
    assert locator["vertices"] == [0, 1]
    assert locator["faces"] == [0, 1, 2]
    assert locator["positions"] == [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]
    assert data["regions"]["non_manifold_edges"] == {
        "min": [0.0, 0.0, 0.0],
        "max": [1.0, 0.0, 0.0],
        "size": [1.0, 0.0, 0.0],
    }


def test_degenerate_edges_faces_and_loose_elements_have_locators():
    facts = {
        "space": "world",
        "vertices": [
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 0.0],
            [5.0, 5.0, 5.0],
            [6.0, 5.0, 5.0],
            [7.0, 7.0, 7.0],
        ],
        "edges": [[0, 1], [1, 2], [2, 0], [0, 3], [4, 5]],
        "faces": [[0, 1, 2], [0, 2, 2], [0, 3, 2]],
    }
    data = ev.thaw_json(topology.topology_observation(raw_observation(facts)).data)
    counts = data["counts"]
    assert counts["vertices"] == 7
    assert counts["degenerate_edges"] == 2
    assert counts["degenerate_faces"] == 2
    assert counts["loose_edges"] == 1
    assert counts["loose_vertices"] == 1
    edge_reasons = {item["reason"] for item in data["degenerate_edges"]}
    assert edge_reasons == {"self-loop", "zero-length"}
    zero = next(item for item in data["degenerate_edges"] if item["reason"] == "zero-length")
    assert zero["vertices"] == [0, 3]
    assert zero["positions"] == [[0.0, 0.0, 0.0], [0.0, 0.0, 0.0]]
    self_loop = next(item for item in data["degenerate_edges"] if item["reason"] == "self-loop")
    assert self_loop["vertices"] == [2, 2]
    face_reasons = {item["reason"] for item in data["degenerate_faces"]}
    assert face_reasons == {"repeated-vertex", "zero-area"}
    repeated = next(item for item in data["degenerate_faces"] if item["reason"] == "repeated-vertex")
    assert repeated["face"] == 1 and repeated["vertices"] == [0, 2, 2]
    zero_area = next(item for item in data["degenerate_faces"] if item["reason"] == "zero-area")
    assert zero_area["face"] == 2 and zero_area["area"] == pytest.approx(0.0)
    assert data["loose_edges"][0]["vertices"] == [4, 5]
    assert data["loose_edges"][0]["positions"] == [[5.0, 5.0, 5.0], [6.0, 5.0, 5.0]]
    assert data["loose_vertices"] == [{"vertex": 6, "position": [7.0, 7.0, 7.0]}]
    assert data["regions"]["loose_vertices"] == {
        "min": [7.0, 7.0, 7.0],
        "max": [7.0, 7.0, 7.0],
        "size": [0.0, 0.0, 0.0],
    }


def test_flipped_face_and_inverted_shell_report_winding_and_volume_facts():
    one_flipped = cube_facts()
    one_flipped["faces"][0] = list(reversed(one_flipped["faces"][0]))
    data = ev.thaw_json(topology.topology_observation(raw_observation(one_flipped)).data)
    assert data["closed_manifold"] is True
    assert data["counts"]["winding_inconsistent_edges"] == 4
    assert len(data["winding_inconsistent_edges"]) == 4
    assert data["closed_solid_winding_inconsistent"] is True
    assert data["inverted_shell"] is False
    assert data["signed_volume"] > 0
    first = data["winding_inconsistent_edges"][0]
    assert len(first["faces"]) == 2 and first["faces"][0] == 0
    assert len(first["positions"]) == 2
    inverted = cube_facts()
    inverted["faces"] = [list(reversed(face)) for face in inverted["faces"]]
    inverted_data = ev.thaw_json(topology.topology_observation(raw_observation(inverted)).data)
    assert inverted_data["closed_manifold"] is True
    assert inverted_data["counts"]["winding_inconsistent_edges"] == 0
    assert inverted_data["signed_volume"] == pytest.approx(-1.0)
    assert inverted_data["inverted_shell"] is True
    assert inverted_data["closed_solid_winding_inconsistent"] is False


def test_base_view_and_incomplete_coverage_are_explicit_degraded():
    base = topology.topology_observation(raw_observation(cube_facts(), view="base"))
    assert base.view is ev.ObservationView.BASE
    assert base.coverage.status is cov.CoverageStatus.UNAVAILABLE
    assert gap_keys(base) == {("topology.core", "evaluated-view-required")}
    assert "boundary_edges" not in base.data and "closed_manifold" not in base.data
    assert base.data["base_view"] is True
    incomplete = topology.topology_observation(
        raw_observation(cube_facts(), complete=False, unknown=["instance traversal failed"])
    )
    assert incomplete.coverage.status is cov.CoverageStatus.UNAVAILABLE
    assert ("topology.core", "observation-incomplete") in gap_keys(incomplete)
    detail = next(gap.detail for gap in incomplete.coverage.gaps if gap.reason == "observation-incomplete")
    assert "instance traversal failed" in detail
    revisions = {
        RID: {"kind": "object", "revision": 1, "generation": 0, "status": "live", "name": "Object"},
        MESH_RID: {"kind": "mesh", "revision": None, "generation": 0, "status": "deleted", "name": "Gone"},
    }
    partial = topology.topology_observation(raw_observation(cube_facts(), revisions=revisions))
    assert partial.coverage.status is cov.CoverageStatus.PARTIAL
    assert ("dependencies", "dependency-not-live") in gap_keys(partial)
    assert partial.revisions.get(MESH_RID) is None
    missing_target = {MESH_RID: revisions[MESH_RID]}
    with pytest.raises(ev.EvaluationValidationError):
        topology.topology_observation(raw_observation(cube_facts(), revisions=missing_target))


def test_world_coordinates_and_non_finite_coordinates_are_reported_honestly():
    translated = sheet_facts()
    translated["vertices"] = [[x + 10.0, y - 2.0, z * 3.0] for x, y, z in translated["vertices"]]
    data = ev.thaw_json(topology.topology_observation(raw_observation(translated)).data)
    assert data["regions"]["boundary_edges"]["min"] == [12.0, 1.0, 12.0]
    assert data["regions"]["boundary_edges"]["max"] == [14.0, 2.0, 12.0]
    non_finite = {
        "space": "world",
        "vertices": [[0.0, 0.0, 0.0], [float("nan"), 0.0, 0.0], [1.0, 0.0, 0.0]],
        "edges": [[0, 1], [1, 2], [2, 0]],
        "faces": [[0, 1, 2]],
    }
    observation = topology.topology_observation(raw_observation(non_finite, digest="b" * 64))
    non_finite_data = ev.thaw_json(observation.data)
    assert non_finite_data["counts"]["non_finite_vertices"] == 1
    assert non_finite_data["non_finite_vertices"] == [{"vertex": 1, "components": ["x"]}]
    assert non_finite_data["geometry"]["vertices"][1] == [None, 0.0, 0.0]
    assert ("topology.geometry", "non-finite-coordinates") in gap_keys(observation)
    assert observation.coverage.status is cov.CoverageStatus.PARTIAL


def test_same_counts_do_not_imply_same_topology_and_rename_keeps_evidence():
    box = topology.topology_observation(raw_observation(cube_facts()))
    flipped_facts = cube_facts()
    flipped_facts["faces"][0] = list(reversed(flipped_facts["faces"][0]))
    flipped = topology.topology_observation(raw_observation(flipped_facts))
    for key in ("vertices", "edges", "faces", "triangles", "boundary_edges"):
        assert box.data["counts"][key] == flipped.data["counts"][key]
    assert box.data["closed_solid_winding_inconsistent"] is False
    assert flipped.data["closed_solid_winding_inconsistent"] is True
    assert box.content_digest() != flipped.content_digest()
    renamed_revisions = {
        RID: {"kind": "object", "revision": 1, "generation": 0, "status": "live", "name": "RenamedObject"},
        MESH_RID: {"kind": "mesh", "revision": 1, "generation": 0, "status": "live", "name": "RenamedMesh"},
    }
    renamed = topology.topology_observation(raw_observation(cube_facts(), revisions=renamed_revisions))
    assert renamed.content_digest() == box.content_digest()
    assert renamed.revisions == box.revisions
    old_ref = box.evidence_ref("ev-rename", RULE_VERSION)
    stale = old_ref.staleness(current_revisions=renamed.revisions, current_rule_version=RULE_VERSION)
    assert "resource-revision" not in stale and "rule-version" not in stale
    assert stale == ("coverage-incomplete",)
