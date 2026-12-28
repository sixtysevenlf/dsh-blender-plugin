# -*- coding: utf-8 -*-
"""Approved evaluation assessment: deterministic facts, high-risk mapping and 6.9 evidence."""

from __future__ import annotations

import copy
import hashlib
import inspect
import json
import math
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT / "blender" / "python") not in sys.path:
    sys.path.insert(0, str(ROOT / "blender" / "python"))

from dsh_blender_runtime.modeling import geometry_stats, resources  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import assess  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import delivery_policy as dp  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import evidence as ee  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import exceptions as ex  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import topology  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import topology_advanced as adv  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import verdict as vd  # noqa: E402

RID = "11111111-1111-4111-8111-111111111111"
MESH_RID = "22222222-2222-4222-8222-222222222222"
PACK_DIGEST = "fac34faadedf923ec3d4cba327cce904ae5ed1cda804cb6ac50a4be22471510a"
HIGH_RISK_DIGEST = "3c99e22f55777c8f3f2586f157f8ac9ac3f532635eeffd374cdf74caa1223cce"
CLASSIFICATION_DIGEST = "76790be809adbff35b438dbb488c6a0bbba1586f8c7ec0350117f18c790215d4"
CUBE_VERTS = [
    [0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0],
    [0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [1.0, 1.0, 1.0], [0.0, 1.0, 1.0],
]
CUBE_EDGES = [
    [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4],
    [0, 4], [1, 5], [2, 6], [3, 7],
]
CUBE_FACES = [
    [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4],
    [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
]
SHEET_FACTS = {
    "space": "world",
    "vertices": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 0.0]],
    "edges": [[0, 1], [1, 2], [2, 3], [3, 0]],
    "faces": [[0, 1, 2, 3]],
}
EMPTY_FACTS = {"space": "world", "vertices": [], "edges": [], "faces": []}
DEGENERATE_FACTS = {
    "space": "world",
    "vertices": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]],
    "edges": [[0, 1], [1, 2], [2, 0]],
    "faces": [[0, 1, 2]],
}
NON_FINITE_FACTS = {
    "space": "world",
    "vertices": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [float("nan"), 1.0, 0.0]],
    "edges": [[0, 1], [1, 2], [2, 0]],
    "faces": [[0, 1, 2]],
}


def cube_facts(flipped=False, revision=1, offset=0.0):
    faces = [list(face) for face in CUBE_FACES]
    if flipped:
        faces[0] = list(reversed(faces[0]))
    vertices = [[vertex[0] + offset, vertex[1], vertex[2]] for vertex in CUBE_VERTS]
    return {"space": "world", "vertices": vertices, "edges": [list(edge) for edge in CUBE_EDGES], "faces": faces}


def raw_observation(facts, *, complete=True, unknown=(), revision=1, digest=None, target=None):
    target = target if target is not None else {"id": RID, "kind": "object", "revision": revision, "generation": 0}
    revisions = {
        RID: {"kind": "object", "revision": revision, "generation": 0, "status": "live", "name": "Object"},
        MESH_RID: {"kind": "mesh", "revision": 1, "generation": 0, "status": "live", "name": "Mesh"},
    }
    finite = all(math.isfinite(value) for vertex in facts["vertices"] for value in vertex)
    bounds = geometry_stats.bounds(facts["vertices"]) if finite else None
    data = {
        "space": facts.get("space", "world"),
        "counts": {},
        "bounds": bounds,
        "empty": not facts["vertices"] and not facts["faces"],
        "vertices": [list(vertex) for vertex in facts["vertices"]],
        "edges": [list(edge) for edge in facts["edges"]],
        "faces": [list(face) for face in facts["faces"]],
        "material_indices": [0] * len(facts["faces"]),
        "normals": None,
    }
    return {
        "target": target,
        "view": "evaluated",
        "revisions": revisions,
        "digest": digest if digest is not None else geometry_stats.geometry_digest(facts),
        "coverage": {
            "view": "evaluated",
            "evaluated": True,
            "complete": complete,
            "modifiers": [],
            "modifiers_applied": True,
            "instances": {"covered": True, "count": 0},
            "unknown": list(unknown),
        },
        "data": data,
    }


def assess_raw(monkeypatch, raw, **kwargs):
    monkeypatch.setattr(assess.observe_module, "observe", lambda *args, **options: raw)
    return assess.assess_resource(raw["target"], **kwargs)


def assert_bundle(bundle):
    assert isinstance(bundle, ee.EvaluationEvidenceBundle)
    assert ee.EvaluationEvidenceBundle.from_dict(bundle.to_dict()) == bundle
    assert bundle.digest == hashlib.sha256(bundle.payload_json.encode("utf-8")).hexdigest()
    payload = json.loads(bundle.payload_json)
    assert ev.canonical_json(payload) == bundle.payload_json
    assert bundle.record["digest"] == bundle.digest
    assert bundle.record["ref"] == ee.evidence_ref(bundle.role, bundle.digest)
    assert bundle.record["ruleVersion"] == bundle.rule_version.token


def assert_result_bundles(result):
    for bundle in result.bundles:
        assert_bundle(bundle)
    observation_ids = {bundle.evidence_id for bundle in result.observation_bundles}
    assert {ref.evidence_id for ref in result.verdict.evidence} == observation_ids
    assert result.verdict_bundle.binding["verdict_digest"] == result.verdict.content_digest()
    assert result.exceptions_bundle.binding["geometry_sha256"] == result.observations[0].digest
    assert result.exceptions_bundle.binding["verdict_digest"] == result.verdict.content_digest()
    assert result.exception_layer.verdict_digest == result.verdict.content_digest()
    assert result.exception_layer.findings == result.verdict.findings


def finding_categories(result):
    return {row["code"]: row["category_id"] for row in result.to_metadata()["delivery"]["findings"]}


def test_closed_cube_is_bound_degraded_evidence_never_clean_pass(monkeypatch):
    raw = raw_observation(cube_facts())
    before = copy.deepcopy(raw)
    result = assess_raw(monkeypatch, raw, acceptance_version=1)
    assert raw == before
    assert result.verdict.state is vd.VerdictState.DEGRADED
    assert result.verdict.findings == ()
    assert result.verdict.coverage.status.value == "partial"
    gap_keys = {(gap.domain, gap.reason) for gap in result.verdict.coverage.gaps}
    assert ("self-intersection", "not-implemented") in gap_keys
    assert ("normal-vectors", "not-implemented") in gap_keys
    assert ("edge-flow-continuity", "not-implemented") in gap_keys
    assert ("subdivision-support", "uncalibrated") in gap_keys
    assert ("budget", "budget-requirement-missing") in gap_keys
    assert [obs.extractor for obs in result.observations] == [
        topology.CORE_EXTRACTOR,
        adv.ADVANCED_EXTRACTOR,
    ]
    assert result.rule_pack.digest == PACK_DIGEST
    assert result.high_risk_content_sha256 == HIGH_RISK_DIGEST
    assert result.high_risk_classification_sha256 == CLASSIFICATION_DIGEST
    assert result.target == ev.ResourceRef.from_dict(raw["target"])
    assert result.observations[0].revisions.get(RID) is not None
    assert result.observations[0].revisions.get(MESH_RID) is not None
    assert_result_bundles(result)
    metadata = result.to_metadata()
    assert metadata["verdict"]["state"] == "degraded"
    assert metadata["delivery"]["status"] == "blocked"
    assert "coverage-degraded" in metadata["delivery"]["reasons"]
    assert "self-intersection" in metadata["uncovered_domains"]
    assert metadata["high_risk_policy"] == {
        "rule_version": "high-risk-v1",
        "content_sha256": HIGH_RISK_DIGEST,
        "classification_sha256": CLASSIFICATION_DIGEST,
    }


def test_open_display_sheet_does_not_trigger_print_high_risk(monkeypatch):
    raw = raw_observation(SHEET_FACTS)
    result = assess_raw(monkeypatch, raw)
    assert result.verdict.state is vd.VerdictState.DEGRADED
    assert result.verdict.findings == ()
    assert "watertight-printability-promise-violated" not in finding_categories(result).values()
    assert result.observations[0].data["counts"]["boundary_edges"] == 4
    assert result.delivery_decision.status is dp.DeliveryGateStatus.BLOCKED
    assert "coverage-degraded" in result.delivery_decision.reasons


def test_open_sheet_with_explicit_print_requirement_fails_high_risk(monkeypatch):
    raw = raw_observation(SHEET_FACTS)
    requirements = dp.DeliveryRequirements(requires_watertight_or_printable=True)
    result = assess_raw(monkeypatch, raw, requirements=requirements)
    assert result.verdict.state is vd.VerdictState.FAIL
    assert finding_categories(result) == {
        "evaluated_boundary_edges_present": "watertight-printability-promise-violated"
    }
    finding = result.verdict.findings[0]
    assert finding.finding_id == "watertight-printability-promise-violated:evaluated_boundary_edges_present"
    assert len(finding.locator.data["edges"]) == 4
    assert result.delivery_decision.status is dp.DeliveryGateStatus.BLOCKED
    rows = result.to_metadata()["delivery"]["findings"]
    assert rows[0]["risk"] == "high_risk"
    assert rows[0]["blocked"] is True
    assert rows[0]["category_id"] == "watertight-printability-promise-violated"
    assert_result_bundles(result)


def test_face_orientation_high_risk_only_with_closed_solid_requirement(monkeypatch):
    raw = raw_observation(cube_facts(flipped=True))
    display = assess_raw(monkeypatch, raw)
    assert display.verdict.state is vd.VerdictState.DEGRADED
    assert display.verdict.findings == ()
    print_required = assess_raw(
        monkeypatch,
        raw,
        requirements=dp.DeliveryRequirements(requires_watertight_or_printable=True),
    )
    assert print_required.verdict.state is vd.VerdictState.FAIL
    assert finding_categories(print_required) == {
        "evaluated_closed_solid_winding_inconsistent": "inconsistent-solid-orientation"
    }
    assert len(print_required.verdict.findings[0].locator.data["edges"]) == 4


def test_empty_and_all_degenerate_geometry_fail_unusable_high_risk(monkeypatch):
    empty = assess_raw(monkeypatch, raw_observation(EMPTY_FACTS))
    assert empty.verdict.state is vd.VerdictState.FAIL
    assert finding_categories(empty) == {"evaluated_deliverable_empty": "unusable-evaluated-geometry"}
    no_nonempty_requirement = assess_raw(
        monkeypatch,
        raw_observation(EMPTY_FACTS),
        requirements=dp.DeliveryRequirements(requires_nonempty_deliverable=False),
    )
    assert no_nonempty_requirement.verdict.findings == ()
    assert no_nonempty_requirement.verdict.state is vd.VerdictState.DEGRADED
    degenerate = assess_raw(monkeypatch, raw_observation(DEGENERATE_FACTS))
    assert degenerate.verdict.state is vd.VerdictState.FAIL
    assert finding_categories(degenerate) == {
        "evaluated_faces_all_zero_area": "unusable-evaluated-geometry"
    }


def test_non_finite_coordinates_are_sanitized_and_fail_closed(monkeypatch):
    raw = raw_observation(NON_FINITE_FACTS)
    result = assess_raw(monkeypatch, raw)
    assert result.verdict.state is vd.VerdictState.FAIL
    assert finding_categories(result) == {
        "evaluated_vertex_coordinate_non_finite": "non-finite-coordinates"
    }
    gap_keys = {(gap.domain, gap.reason) for gap in result.verdict.coverage.gaps}
    assert ("topology.geometry", "non-finite-coordinates") in gap_keys
    for bundle in result.bundles:
        assert "NaN" not in bundle.payload_json
        assert "Infinity" not in bundle.payload_json


def test_evaluation_failure_produces_unavailable_high_risk_not_clean_pass(monkeypatch):
    raw = raw_observation(cube_facts())
    error = resources.ModelingError(
        "modeling_coverage_incomplete",
        "object has no observable mesh geometry",
        {
            "coverage": {
                "view": "evaluated",
                "evaluated": True,
                "complete": False,
                "modifiers": [],
                "modifiers_applied": True,
                "instances": {"covered": False, "count": 0},
                "unknown": ["object data type NoneType is not a mesh"],
            },
            "target": raw["target"],
        },
    )

    def fail(*args, **kwargs):
        raise error

    monkeypatch.setattr(assess.observe_module, "observe", fail)
    monkeypatch.setattr(
        assess.resources,
        "resolve",
        lambda *args, **kwargs: (_ for _ in ()).throw(resources.ModelingError("modeling_resource_missing")),
    )
    result = assess.assess_resource(raw["target"])
    assert result.verdict.state is vd.VerdictState.FAIL
    assert finding_categories(result) == {"evaluated_stack_failed": "evaluation-unavailable"}
    observation = result.observations[0]
    assert observation.extractor == assess.FAILURE_EXTRACTOR
    assert observation.coverage.status.value == "unavailable"
    assert observation.data["failed"] is True
    assert observation.data["error_code"] == "modeling_coverage_incomplete"
    assert observation.revisions.get(RID) == ev.ResourceRef.from_dict(raw["target"])
    assert result.delivery_decision.status is dp.DeliveryGateStatus.BLOCKED
    assert_result_bundles(result)


def test_incomplete_observation_preserves_gaps_and_degrades(monkeypatch):
    raw = raw_observation(SHEET_FACTS, complete=False, unknown=["synthetic uncovered domain"])
    result = assess_raw(monkeypatch, raw)
    assert result.verdict.state is vd.VerdictState.DEGRADED
    assert result.verdict.findings == ()
    gaps = {(gap.domain, gap.reason, gap.detail) for gap in result.verdict.coverage.gaps}
    assert ("topology.core", "observation-incomplete", "synthetic uncovered domain") in gaps
    assert "synthetic uncovered domain" in json.dumps(result.to_metadata(), ensure_ascii=False)


def test_inputs_reject_self_reported_or_replaced_rules(monkeypatch):
    raw = raw_observation(cube_facts())
    parameters = set(inspect.signature(assess.assess_resource).parameters)
    assert parameters == {"ref", "requirements", "acceptance_version", "scene", "evidence_prefix"}
    for keyword in ("rule_pack", "policy", "rules", "verdict", "pass_", "pass", "decisions"):
        with pytest.raises(TypeError):
            assess.assess_resource(raw["target"], **{keyword: object()})
    with pytest.raises(ev.EvaluationValidationError) as bad_requirements:
        assess.assess_resource(raw["target"], requirements={"pass": True})
    assert bad_requirements.value.code == "invalid-type"
    for version in (0, True, "1"):
        with pytest.raises(ev.EvaluationValidationError):
            assess.assess_resource(raw["target"], acceptance_version=version)
    with pytest.raises(ev.EvaluationValidationError):
        assess.assess_resource(raw["target"], evidence_prefix="bad prefix")
    with pytest.raises(ev.EvaluationValidationError):
        assess.assess_resource({"id": "not-a-ref"})


def test_modified_observation_invalidates_old_bundles_and_metadata(monkeypatch):
    first = assess_raw(monkeypatch, raw_observation(cube_facts()))
    second_raw = raw_observation(cube_facts(revision=2, offset=2.0), revision=2)
    second = assess_raw(monkeypatch, second_raw, acceptance_version=2)
    assert first.observations[0].digest != second.observations[0].digest
    assert first.verdict.content_digest() != second.verdict.content_digest()
    assert first.verdict_bundle.digest != second.verdict_bundle.digest
    assert first.observation_bundles[0].digest != second.observation_bundles[0].digest
    reasons = first.observation_bundles[0].staleness(
        current_revisions=second.observations[0].revisions,
        current_rule_version=second.rule_pack,
    )
    assert "resource-revision" in reasons
    verdict_reasons = first.verdict_bundle.staleness(
        current_revisions=second.observations[0].revisions,
        current_rule_version=second.rule_pack,
    )
    assert "resource-revision" in verdict_reasons
    assert first.to_metadata()["verdict"]["digest"] != second.to_metadata()["verdict"]["digest"]
