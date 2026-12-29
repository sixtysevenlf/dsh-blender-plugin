# -*- coding: utf-8 -*-
"""Advanced structural topology facts: valence/poles, dihedral extremes, non-manifold
neighborhoods, non-planar faces and contextual risk facts.

These metrics are objective facts with locators. Quad ratio, pole count, creases and
other contextual signals never become an automatic aesthetic or overall fail; edge-flow
continuity and subdivision-support heuristics remain explicit coverage gaps instead of
being invented.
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
from dsh_blender_runtime.modeling.evaluation import topology_advanced as adv  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402

RID = "11111111-1111-4111-8111-111111111111"
MESH_RID = "22222222-2222-4222-8222-222222222222"
RULE_VERSION = ev.RulePackVersion("evaluation-rules", "v1", "a" * 64)
FORBIDDEN_JUDGEMENT_KEYS = {"verdict", "fail", "pass", "grade", "score"}


def raw_observation(facts, *, view: str = "evaluated", complete: bool = True, unknown=()):
    target = {"id": RID, "kind": "object", "revision": 1, "generation": 0}
    revisions = {
        RID: {"kind": "object", "revision": 1, "generation": 0, "status": "live", "name": "Object"},
        MESH_RID: {"kind": "mesh", "revision": 1, "generation": 0, "status": "live", "name": "Mesh"},
    }
    return {
        "target": target,
        "view": view,
        "revisions": revisions,
        "digest": geometry_stats.geometry_digest(facts),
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


def grid_facts(nx: int = 3, ny: int = 3):
    def index(x: int, y: int) -> int:
        return y * (nx + 1) + x

    vertices = [[float(x), float(y), 0.0] for y in range(ny + 1) for x in range(nx + 1)]
    edges = []
    for y in range(ny + 1):
        for x in range(nx):
            edges.append([index(x, y), index(x + 1, y)])
    for x in range(nx + 1):
        for y in range(ny):
            edges.append([index(x, y), index(x, y + 1)])
    faces = []
    for y in range(ny):
        for x in range(nx):
            faces.append([index(x, y), index(x + 1, y), index(x + 1, y + 1), index(x, y + 1)])
    return {"space": "world", "vertices": vertices, "edges": edges, "faces": faces}


def folded_sheet_facts():
    return {
        "space": "world",
        "vertices": [
            [0.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [1.0, 1.0, 0.0],
            [1.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, 1.0, 1.0],
        ],
        "edges": [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [4, 5], [5, 1]],
        "faces": [[0, 1, 2, 3], [1, 0, 4, 5]],
    }


def non_manifold_facts():
    return {
        "space": "world",
        "vertices": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0]],
        "edges": [[0, 1], [0, 2], [1, 2], [0, 3], [1, 3], [0, 4], [1, 4]],
        "faces": [[0, 1, 2], [0, 1, 3], [0, 1, 4]],
    }


def non_planar_quad_facts():
    return {
        "space": "world",
        "vertices": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.5], [0.0, 1.0, 0.0]],
        "edges": [[0, 1], [1, 2], [2, 3], [3, 0]],
        "faces": [[0, 1, 2, 3]],
    }


def gap_keys(observation):
    return {(gap.domain, gap.reason) for gap in observation.coverage.gaps}


def assert_no_judgement(data):
    assert not (set(data) & FORBIDDEN_JUDGEMENT_KEYS)
    for fact in data["contextual_facts"]:
        assert not (set(fact) & FORBIDDEN_JUDGEMENT_KEYS)
    assert not hasattr(adv, "auto_fail")


def test_quad_grid_reports_valence_histogram_and_no_automatic_fail():
    observation = adv.advanced_observation(raw_observation(grid_facts()))
    data = ev.thaw_json(observation.data)
    assert data["counts"]["vertices"] == 16
    assert data["counts"]["edges"] == 24
    assert data["counts"]["faces"] == 9
    assert data["valence_histogram"] == {"2": 4, "3": 8, "4": 4}
    assert data["counts"]["non_four_valence_vertices"] == 12
    assert data["counts"]["poles"] == 0
    assert data["poles"] == []
    assert data["counts"]["non_quad_faces"] == 0
    assert data["non_quad_faces"] == []
    assert data["counts"]["non_planar_faces"] == 0
    assert data["non_planar_faces"] == []
    assert data["counts"]["dihedral_edges_measured"] == 12
    assert data["dihedral_angle_degrees"] == {"min": 0.0, "max": 0.0, "mean": 0.0}
    assert data["counts"]["creased_edges"] == 0
    assert data["creased_edges"] == []
    assert data["counts"]["non_manifold_neighborhoods"] == 0
    assert data["contextual_facts"] == []
    assert all(item["boundary"] is True for item in data["non_four_valence_vertices"])
    assert_no_judgement(data)
    assert observation.coverage.status is cov.CoverageStatus.PARTIAL
    assert "topology.advanced.valence" in observation.coverage.covered
    assert "topology.advanced.dihedral" in observation.coverage.covered
    gaps = gap_keys(observation)
    assert ("edge-flow-continuity", "not-implemented") in gaps
    assert ("subdivision-support", "uncalibrated") in gaps


def test_folded_sheet_reports_dihedral_extremes_and_creased_edge_locator():
    data = ev.thaw_json(adv.advanced_observation(raw_observation(folded_sheet_facts())).data)
    assert data["counts"]["dihedral_edges_measured"] == 1
    assert data["dihedral_angle_degrees"] == {"min": 90.0, "max": 90.0, "mean": 90.0}
    edge = data["max_dihedral_edge"]
    assert edge["vertices"] == [0, 1]
    assert edge["faces"] == [0, 1]
    assert edge["angle_degrees"] == pytest.approx(90.0)
    assert edge["positions"] == [[0.0, 0.0, 0.0], [0.0, 1.0, 0.0]]
    assert data["min_dihedral_edge"] == edge
    assert data["counts"]["creased_edges"] == 1
    assert data["creased_edges"][0]["vertices"] == [0, 1]
    assert data["creased_edges"][0]["angle_degrees"] == pytest.approx(90.0)
    assert data["valence_histogram"] == {"2": 4, "3": 2}
    assert data["poles"] == []
    assert all(item["boundary"] is True for item in data["non_four_valence_vertices"])
    assert any(fact["kind"] == "creased-edge" for fact in data["contextual_facts"])
    assert_no_judgement(data)


def test_non_manifold_neighborhood_and_non_planar_quad_have_locators():
    manifold_data = ev.thaw_json(adv.advanced_observation(raw_observation(non_manifold_facts())).data)
    assert manifold_data["counts"]["non_manifold_neighborhoods"] == 1
    neighborhood = manifold_data["non_manifold_neighborhoods"][0]
    assert neighborhood["vertices"] == [0, 1]
    assert neighborhood["faces"] == [0, 1, 2]
    assert neighborhood["endpoint_valences"] == [4, 4]
    assert neighborhood["endpoint_boundary"] == [True, True]
    assert neighborhood["region"] == {
        "min": [0.0, 0.0, 0.0],
        "max": [1.0, 0.0, 0.0],
        "size": [1.0, 0.0, 0.0],
    }
    assert len(manifold_data["non_manifold_vertices"]) == 2
    assert [item["vertex"] for item in manifold_data["non_manifold_vertices"]] == [0, 1]
    assert all(len(item["non_manifold_edges"]) == 1 for item in manifold_data["non_manifold_vertices"])
    assert any(fact["kind"] == "non-manifold-neighborhood" for fact in manifold_data["contextual_facts"])
    non_planar = ev.thaw_json(adv.advanced_observation(raw_observation(non_planar_quad_facts())).data)
    assert non_planar["counts"]["non_planar_faces"] == 1
    face = non_planar["non_planar_faces"][0]
    assert face["face"] == 0
    assert face["vertices"] == [0, 1, 2, 3]
    assert face["deviation"] > 0.1
    assert face["positions"] == [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.5], [0.0, 1.0, 0.0]]
    assert any(fact["kind"] == "non-planar-face" for fact in non_planar["contextual_facts"])
    assert_no_judgement(non_planar)


def test_degenerate_face_skips_dihedral_and_marks_explicit_coverage_gap():
    facts = {
        "space": "world",
        "vertices": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0], [1.0, 1.0, 0.0]],
        "edges": [],
        "faces": [[0, 1, 2], [1, 2, 3]],
    }
    observation = adv.advanced_observation(raw_observation(facts))
    data = ev.thaw_json(observation.data)
    assert data["counts"]["dihedral_edges_measured"] == 0
    assert data["counts"]["dihedral_edges_skipped"] == 1
    assert data["dihedral_angle_degrees"] is None
    assert data["max_dihedral_edge"] is None
    assert data["skipped_dihedral_edges"][0]["vertices"] == [1, 2]
    assert data["skipped_dihedral_edges"][0]["faces"] == [0, 1]
    assert data["skipped_dihedral_edges"][0]["reason"] == "degenerate-face-normal"
    assert ("topology.advanced.dihedral", "degenerate-face-normal") in gap_keys(observation)
    assert_no_judgement(data)


def test_advanced_observation_maps_to_6_1_types_and_degrades_base_or_incomplete():
    raw = raw_observation(grid_facts())
    observation = adv.advanced_observation(raw)
    assert isinstance(observation, ev.Observation)
    assert observation.extractor == adv.ADVANCED_EXTRACTOR
    assert observation.target == ev.ResourceRef(RID, "object", 1, 0)
    assert observation.revisions.get(MESH_RID) == ev.ResourceRef(MESH_RID, "mesh", 1, 0)
    assert observation.coverage.status is cov.CoverageStatus.PARTIAL
    assert "topology.core" in observation.coverage.covered
    assert "topology.advanced.valence" in observation.coverage.covered
    gaps = gap_keys(observation)
    assert ("self-intersection", "not-implemented") in gaps
    assert ("normal-vectors", "not-implemented") in gaps
    assert ("edge-flow-continuity", "not-implemented") in gaps
    assert ("subdivision-support", "uncalibrated") in gaps
    assert ev.Observation.from_dict(observation.to_dict()) == observation
    reference = observation.evidence_ref("ev-advanced", RULE_VERSION)
    assert reference.digest == observation.content_digest()
    from_core = adv.advanced_observation(topology.topology_observation(raw))
    assert from_core == observation
    base = adv.advanced_observation(raw_observation(grid_facts(), view="base"))
    assert base.view is ev.ObservationView.BASE
    assert base.coverage.status is cov.CoverageStatus.UNAVAILABLE
    assert gap_keys(base) == {("topology.advanced", "evaluated-view-required")}
    assert "poles" not in base.data
    incomplete = adv.advanced_observation(
        raw_observation(grid_facts(), complete=False, unknown=["instance traversal failed"])
    )
    assert incomplete.coverage.status is cov.CoverageStatus.UNAVAILABLE
    assert incomplete.coverage.covered == ()
    incomplete_gaps = gap_keys(incomplete)
    assert ("topology.core", "observation-incomplete") in incomplete_gaps
    assert ("edge-flow-continuity", "not-implemented") in incomplete_gaps
