"""Real Blender 4.2 assessment: approved rules over evaluated geometry and 6.9 evidence."""

import hashlib
import json
import math
import sys
from pathlib import Path

import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import assess  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import delivery_policy as dp  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import evidence as ee  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import topology  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import topology_advanced as adv  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import verdict as vd  # noqa: E402

PACK_DIGEST = "fac34faadedf923ec3d4cba327cce904ae5ed1cda804cb6ac50a4be22471510a"
HIGH_RISK_DIGEST = "3c99e22f55777c8f3f2586f157f8ac9ac3f532635eeffd374cdf74caa1223cce"
CLASSIFICATION_DIGEST = "76790be809adbff35b438dbb488c6a0bbba1586f8c7ec0350117f18c790215d4"
CUBE_VERTS = [
    (0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0), (1.0, 0.0, 1.0), (1.0, 1.0, 1.0), (0.0, 1.0, 1.0),
]
CUBE_FACES = [
    (0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4),
    (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7),
]
SHEET_VERTS = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0)]
SHEET_FACES = [(0, 1, 2, 3)]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def mesh_object(name, vertices, faces):
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    return ob, obj_ref, mesh_ref


def assert_bundle(bundle):
    assert isinstance(bundle, ee.EvaluationEvidenceBundle)
    assert ee.EvaluationEvidenceBundle.from_dict(bundle.to_dict()) == bundle
    assert bundle.digest == hashlib.sha256(bundle.payload_json.encode("utf-8")).hexdigest()
    payload = json.loads(bundle.payload_json)
    assert ev.canonical_json(payload) == bundle.payload_json
    assert bundle.record["ref"] == ee.evidence_ref(bundle.role, bundle.digest)
    assert bundle.record["ruleVersion"] == bundle.rule_version.token


def assert_result(result):
    for bundle in result.bundles:
        assert_bundle(bundle)
    assert result.rule_pack.digest == PACK_DIGEST
    assert result.high_risk_content_sha256 == HIGH_RISK_DIGEST
    assert result.high_risk_classification_sha256 == CLASSIFICATION_DIGEST
    assert {ref.evidence_id for ref in result.verdict.evidence} == {
        bundle.evidence_id for bundle in result.observation_bundles
    }
    assert result.exceptions_bundle.binding["geometry_sha256"] == result.observations[0].digest
    assert result.exceptions_bundle.binding["verdict_digest"] == result.verdict.content_digest()
    assert result.delivery_decision.verdict_digest == result.verdict.content_digest()


def finding_rows(result):
    return {
        row["code"]: row["category_id"]
        for row in result.to_metadata()["delivery"]["findings"]
    }


def closed_cube_case():
    reset()
    ob, obj_ref, mesh_ref = mesh_object("ClosedCube", CUBE_VERTS, CUBE_FACES)
    before = resources.resolve(obj_ref, check_revision=True).ref
    result = assess.assess_resource(obj_ref, acceptance_version=1)
    after = resources.resolve(obj_ref, check_revision=True).ref
    assert before == after == obj_ref
    assert ob.location.x == 0.0
    assert result.verdict.state is vd.VerdictState.DEGRADED
    assert result.verdict.findings == ()
    assert [obs.extractor for obs in result.observations] == [
        topology.CORE_EXTRACTOR,
        adv.ADVANCED_EXTRACTOR,
    ]
    assert result.observations[0].revisions.get(obj_ref["id"]) == ev.ResourceRef.from_dict(obj_ref)
    assert result.observations[0].revisions.get(mesh_ref["id"]) == ev.ResourceRef.from_dict(mesh_ref)
    gaps = {(gap.domain, gap.reason) for gap in result.verdict.coverage.gaps}
    assert ("self-intersection", "not-implemented") in gaps
    assert ("normal-vectors", "not-implemented") in gaps
    assert ("edge-flow-continuity", "not-implemented") in gaps
    assert ("subdivision-support", "uncalibrated") in gaps
    assert ("budget", "budget-requirement-missing") in gaps
    assert_result(result)
    metadata = result.to_metadata()
    assert metadata["delivery"]["status"] == "blocked"
    assert "coverage-degraded" in metadata["delivery"]["reasons"]
    assert {"self-intersection", "normal-vectors", "edge-flow-continuity", "subdivision-support"} <= set(
        metadata["uncovered_domains"]
    )
    return {
        "state": result.verdict.state.value,
        "gaps": sorted(metadata["uncovered_domains"]),
        "digest": result.observations[0].digest,
    }


def open_sheet_case():
    reset()
    _, sheet_ref, _ = mesh_object("OpenSheet", SHEET_VERTS, SHEET_FACES)
    display = assess.assess_resource(sheet_ref)
    assert display.verdict.state is vd.VerdictState.DEGRADED
    assert display.verdict.findings == ()
    assert display.observations[0].data["counts"]["boundary_edges"] == 4
    requirements = dp.DeliveryRequirements(requires_watertight_or_printable=True)
    printed = assess.assess_resource(sheet_ref, requirements=requirements)
    assert printed.verdict.state is vd.VerdictState.FAIL
    assert finding_rows(printed) == {
        "evaluated_boundary_edges_present": "watertight-printability-promise-violated"
    }
    assert len(printed.verdict.findings[0].locator.data["edges"]) == 4
    assert printed.delivery_decision.status is dp.DeliveryGateStatus.BLOCKED
    rows = printed.to_metadata()["delivery"]["findings"]
    assert rows[0]["risk"] == "high_risk" and rows[0]["blocked"] is True
    assert_result(printed)
    return {
        "display_state": display.verdict.state.value,
        "print_state": printed.verdict.state.value,
        "boundary_edges": display.observations[0].data["counts"]["boundary_edges"],
    }


def orientation_case():
    reset()
    flipped = [list(face) for face in CUBE_FACES]
    flipped[0] = list(reversed(flipped[0]))
    _, ref, _ = mesh_object("FlippedCube", CUBE_VERTS, flipped)
    display = assess.assess_resource(ref)
    assert display.verdict.state is vd.VerdictState.DEGRADED
    assert display.verdict.findings == ()
    printed = assess.assess_resource(
        ref, requirements=dp.DeliveryRequirements(requires_watertight_or_printable=True)
    )
    assert printed.verdict.state is vd.VerdictState.FAIL
    assert finding_rows(printed) == {
        "evaluated_closed_solid_winding_inconsistent": "inconsistent-solid-orientation"
    }
    assert len(printed.verdict.findings[0].locator.data["edges"]) == 4
    assert_result(printed)
    return {"display_state": display.verdict.state.value, "print_state": printed.verdict.state.value}


def empty_and_degenerate_case():
    reset()
    _, empty_ref, _ = mesh_object("EmptyMesh", [], [])
    empty = assess.assess_resource(empty_ref)
    assert empty.verdict.state is vd.VerdictState.FAIL
    assert finding_rows(empty) == {"evaluated_deliverable_empty": "unusable-evaluated-geometry"}
    assert_result(empty)
    reset()
    _, degenerate_ref, _ = mesh_object(
        "DegenerateMesh",
        [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (2.0, 0.0, 0.0)],
        [(0, 1, 2)],
    )
    degenerate = assess.assess_resource(degenerate_ref)
    assert degenerate.verdict.state is vd.VerdictState.FAIL
    assert finding_rows(degenerate) == {
        "evaluated_faces_all_zero_area": "unusable-evaluated-geometry"
    }
    assert_result(degenerate)
    return {"empty_state": empty.verdict.state.value, "degenerate_state": degenerate.verdict.state.value}


def non_finite_case():
    reset()
    _, ref, _ = mesh_object(
        "NonFiniteMesh",
        [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (float("nan"), 1.0, 0.0)],
        [(0, 1, 2)],
    )
    result = assess.assess_resource(ref)
    assert result.verdict.state is vd.VerdictState.FAIL
    assert finding_rows(result) == {
        "evaluated_vertex_coordinate_non_finite": "non-finite-coordinates"
    }
    gaps = {(gap.domain, gap.reason) for gap in result.verdict.coverage.gaps}
    assert ("topology.geometry", "non-finite-coordinates") in gaps
    for bundle in result.bundles:
        assert "NaN" not in bundle.payload_json
        assert "Infinity" not in bundle.payload_json
    assert_result(result)
    return {"state": result.verdict.state.value, "digest": result.observations[0].digest}


def evaluation_failure_case():
    reset()
    empty_object = bpy.data.objects.new("NoGeometry", None)
    bpy.context.scene.collection.objects.link(empty_object)
    ref = resources.adopt(empty_object, "object")
    result = assess.assess_resource(ref)
    assert result.verdict.state is vd.VerdictState.FAIL
    assert finding_rows(result) == {"evaluated_stack_failed": "evaluation-unavailable"}
    observation = result.observations[0]
    assert observation.extractor == assess.FAILURE_EXTRACTOR
    assert observation.coverage.status.value == "unavailable"
    assert observation.data["failed"] is True
    assert observation.data["error_code"] == "modeling_coverage_incomplete"
    assert observation.revisions.get(ref["id"]) == ev.ResourceRef.from_dict(ref)
    assert result.delivery_decision.status is dp.DeliveryGateStatus.BLOCKED
    assert_result(result)
    return {
        "state": result.verdict.state.value,
        "extractor": observation.extractor.to_dict(),
        "error_code": observation.data["error_code"],
    }


def modification_invalidation_case():
    reset()
    ob, obj_ref, _ = mesh_object("MutableCube", CUBE_VERTS, CUBE_FACES)
    old = assess.assess_resource(obj_ref, acceptance_version=1)
    ob.location.x = 2.0
    new_ref = revisions.commit_change(obj_ref, ["location"])["target"]
    assert new_ref != obj_ref
    new = assess.assess_resource(new_ref, acceptance_version=2)
    assert new.observations[0].digest != old.observations[0].digest
    assert new.verdict.content_digest() != old.verdict.content_digest()
    assert new.verdict_bundle.digest != old.verdict_bundle.digest
    reasons = old.observation_bundles[0].staleness(
        current_revisions=new.observations[0].revisions,
        current_rule_version=new.rule_pack,
    )
    assert "resource-revision" in reasons
    verdict_reasons = old.verdict_bundle.staleness(
        current_revisions=new.observations[0].revisions,
        current_rule_version=new.rule_pack,
    )
    assert "resource-revision" in verdict_reasons
    assert_result(new)
    return {
        "old_digest": old.observations[0].digest,
        "new_digest": new.observations[0].digest,
        "old_staleness": list(reasons),
    }


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "closed_cube": closed_cube_case,
        "open_sheet": open_sheet_case,
        "orientation": orientation_case,
        "empty_and_degenerate": empty_and_degenerate_case,
        "non_finite": non_finite_case,
        "evaluation_failure": evaluation_failure_case,
        "modification_invalidation": modification_invalidation_case,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("EVAL_ASSESSMENT_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("EVAL_ASSESSMENT " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
