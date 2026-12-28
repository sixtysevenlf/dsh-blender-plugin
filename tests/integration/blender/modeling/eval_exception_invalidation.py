"""Real Blender 4.2 exception declaration invalidation, high-risk gating and fingerprint refresh."""

import json
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import intents, modifier_stack, observe, resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import coverage as cov  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import delivery_policy as dp  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import exceptions as ex  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import topology, topology_advanced  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import verdict as vd  # noqa: E402

RULE_VERSION = ev.RulePackVersion("evaluation-rules", "v1", "a" * 64)
CUBE_VERTS = [
    (0.0, 0.0, 0.0),
    (1.0, 0.0, 0.0),
    (1.0, 1.0, 0.0),
    (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0),
    (1.0, 0.0, 1.0),
    (1.0, 1.0, 1.0),
    (0.0, 1.0, 1.0),
]
CUBE_FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def mesh_from_pydata(name, vertices, faces):
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    return mesh


def link_object(name, mesh):
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def trusted(scope_ids=None, *, exclusive=True, checkpoint=None):
    scope = (
        {"id": "scope-1", "kind": "exclusive"}
        if exclusive
        else {"id": "scope-2", "kind": "resources", "resources": list(scope_ids or [])}
    )
    return {
        "caller": {"id": "agent-main", "role": "main"},
        "session": {"id": "session-1", "active": True, "authorized": True},
        "scope": scope,
        "checkpoint": checkpoint,
    }


def resource_scope(*ids):
    return trusted(ids, exclusive=False)


def box_mesh(name, low, high):
    x0, y0, z0 = low
    x1, y1, z1 = high
    vertices = [
        (x0, y0, z0),
        (x1, y0, z0),
        (x1, y1, z0),
        (x0, y1, z0),
        (x0, y0, z1),
        (x1, y0, z1),
        (x1, y1, z1),
        (x0, y1, z1),
    ]
    return mesh_from_pydata(name, vertices, CUBE_FACES)


def expect_validation_error(code, call):
    try:
        call()
    except ev.EvaluationValidationError as error:
        assert error.code == code, (error.code, code, error.message)
        return error
    raise AssertionError("expected EvaluationValidationError " + code)


def expect_type_error(call):
    try:
        call()
    except TypeError:
        return
    raise AssertionError("expected TypeError")


def scope_observation(raw):
    core = topology.topology_observation(raw)
    assert core.view is ev.ObservationView.EVALUATED
    return ev.Observation(
        observation_id="scope:" + core.observation_id,
        target=core.target,
        view=core.view,
        revisions=core.revisions,
        digest=core.digest,
        extractor=core.extractor,
        coverage=cov.Coverage.complete(["topology.core"]),
        data=ev.thaw_json(core.data),
    )


def make_verdict(raw, finding, rule_id):
    observation = scope_observation(raw)
    return vd.judge(
        rule_pack=RULE_VERSION,
        observations=[observation],
        results=[
            vd.RuleResult.failed(rule_id, [finding], coverage=cov.Coverage.complete(["topology.core"]))
        ],
        required_rules=[rule_id],
        required_coverage=["topology.core"],
    )


def make_declaration(finding, verdict, fingerprint, stage="intermediate-review"):
    return ex.ExceptionDeclaration(
        finding_id=finding.finding_id,
        locator=finding.locator,
        reason="static cloth sheet intentionally keeps an open border",
        impact="not watertight; not for printing",
        stage=stage,
        revisions=verdict.revisions,
        rule_version=verdict.rule_version,
        geometry_sha256=fingerprint,
    )


def open_cloth_sheet_exception_pending():
    reset()
    sheet_verts = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0)]
    mesh = mesh_from_pydata("ClothSheet", sheet_verts, [(0, 1, 2, 3)])
    ob = link_object("ClothSheetObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    raw = observe.observe(obj_ref, "evaluated")
    fingerprint = raw["digest"]
    assert len(fingerprint) == 64 and fingerprint == fingerprint.lower()
    core = topology.topology_observation(raw)
    data = ev.thaw_json(core.data)
    boundary = data["boundary_edges"]
    assert len(boundary) == 4
    first = boundary[0]
    region = data["regions"]["boundary_edges"]
    finding = vd.Finding(
        "f-sheet-boundary",
        "topology.open-boundary",
        "evaluated-boundary-edges-present",
        "open boundary loop on the cloth sheet edge",
        vd.Locator(
            "region",
            {
                "boundary_edges": 4,
                "edge": first["edge"],
                "vertices": first["vertices"],
                "positions": first["positions"],
                "region": region,
            },
        ),
    )
    verdict = make_verdict(raw, finding, "topology.open-boundary")
    before = verdict.to_dict()
    verdict_digest = verdict.content_digest()
    assert verdict.state is vd.VerdictState.FAIL
    declaration = make_declaration(finding, verdict, fingerprint)
    layer = ex.evaluate_exceptions(verdict, [declaration], geometry_sha256=fingerprint)
    assert layer.verdict_state is vd.VerdictState.FAIL
    assert layer.verdict_state is not vd.VerdictState.PASS
    assert layer.verdict_digest == verdict_digest
    assert layer.findings == verdict.findings == (finding,)
    bound = layer.exceptions[0]
    assert bound.declaration == declaration
    assert bound.state is vd.DeclarationState.DECLARED_PENDING
    assert bound.reason == "pending_confirmation"
    assert bound.finding == finding
    assert declaration.reason and declaration.impact and declaration.stage and declaration.locator == finding.locator
    assert verdict.to_dict() == before
    policy = dp.load_delivery_policy()
    requirements = dp.DeliveryRequirements()
    intermediate = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        declarations=[declaration],
        stage=dp.DeliveryStage.INTERMEDIATE,
        geometry_sha256=fingerprint,
    )
    assert intermediate.status is dp.DeliveryGateStatus.DEFERRED
    assert intermediate.status is not dp.DeliveryGateStatus.RELEASED
    assert intermediate.verdict_state is vd.VerdictState.FAIL
    assert intermediate.verdict_digest == verdict_digest
    assessment = intermediate.findings[0]
    assert assessment.finding is finding
    assert assessment.risk is dp.FindingRisk.NOT_HIGH_RISK
    assert assessment.category_id == "watertight-printability-promise-violated"
    assert assessment.applicable is False
    assert assessment.exception is not None
    assert assessment.exception.state is vd.DeclarationState.DECLARED_PENDING
    assert assessment.deferred is True and assessment.blocked is False
    assert "declaration-pending" in intermediate.reasons
    final = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        declarations=[declaration],
        stage=dp.DeliveryStage.FINAL,
        geometry_sha256=fingerprint,
    )
    assert final.status is dp.DeliveryGateStatus.BLOCKED
    assert final.verdict_state is vd.VerdictState.FAIL
    assert final.findings[0].blocked is True and final.findings[0].deferred is False
    assert final.findings[0].finding is finding
    assert final.findings[0].exception.state is vd.DeclarationState.DECLARED_PENDING
    assert "declaration-pending" in final.reasons
    committed = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=dp.DeliveryRequirements(requires_watertight_or_printable=True),
        declarations=[declaration],
        stage=dp.DeliveryStage.INTERMEDIATE,
        geometry_sha256=fingerprint,
    )
    assert committed.status is dp.DeliveryGateStatus.BLOCKED
    assert committed.findings[0].risk is dp.FindingRisk.HIGH_RISK
    assert committed.findings[0].applicable is True
    assert committed.findings[0].deferred is False
    assert committed.findings[0].blocked is True
    assert "decision-source-unavailable" in committed.reasons
    return {
        "boundary_edges": 4,
        "intermediate": intermediate.status.value,
        "final": final.status.value,
        "committed": committed.status.value,
        "finding_preserved": True,
    }


def high_risk_without_trusted_source_blocked():
    reset()
    mesh = bpy.data.meshes.new("EmptyEvaluatedMesh")
    ob = link_object("EmptyEvaluatedObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    raw = observe.observe(obj_ref, "evaluated")
    fingerprint = raw["digest"]
    core = topology.topology_observation(raw)
    data = ev.thaw_json(core.data)
    assert data["counts"]["vertices"] == 0 and data["counts"]["faces"] == 0
    finding = vd.Finding(
        "f-empty-deliverable",
        "topology.unusable",
        "evaluated-deliverable-empty",
        "evaluated deliverable has no faces or vertices",
        vd.Locator("object", {"counts": {"vertices": 0, "faces": 0}}),
    )
    verdict = make_verdict(raw, finding, "topology.unusable")
    declaration = make_declaration(finding, verdict, fingerprint)
    policy = dp.load_delivery_policy()
    blocked = dp.evaluate_delivery(
        verdict,
        policy=policy,
        declarations=[declaration],
        stage=dp.DeliveryStage.INTERMEDIATE,
        geometry_sha256=fingerprint,
    )
    assert blocked.status is dp.DeliveryGateStatus.BLOCKED
    assert blocked.verdict_state is vd.VerdictState.FAIL
    assessment = blocked.findings[0]
    assert assessment.finding is finding
    assert assessment.risk is dp.FindingRisk.HIGH_RISK
    assert assessment.category_id == "unusable-evaluated-geometry"
    assert assessment.accepted is False and assessment.blocked is True
    assert assessment.exception is not None
    assert assessment.exception.state is vd.DeclarationState.DECLARED_PENDING
    assert "decision-source-unavailable" in blocked.reasons
    available = dp.evaluate_delivery(
        verdict,
        policy=policy,
        decision_source=dp.DecisionSourceCapability.available("web"),
        declarations=[declaration],
        stage=dp.DeliveryStage.FINAL,
        geometry_sha256=fingerprint,
    )
    assert available.status is dp.DeliveryGateStatus.BLOCKED
    assert available.findings[0].risk is dp.FindingRisk.HIGH_RISK
    assert available.findings[0].accepted is False
    assert "decision-unavailable" in available.reasons
    expect_type_error(
        lambda: dp.evaluate_delivery(
            verdict,
            policy=policy,
            stage=dp.DeliveryStage.FINAL,
            geometry_sha256=fingerprint,
            user_accepted=True,
        )
    )
    expect_validation_error(
        "invalid-type",
        lambda: dp.evaluate_delivery(
            verdict,
            policy=policy,
            stage=dp.DeliveryStage.FINAL,
            geometry_sha256=fingerprint,
            decisions={"f-empty-deliverable": {"sidecar": None}},
        ),
    )
    return {
        "blocked": blocked.status.value,
        "available_without_grant": available.status.value,
        "risk": assessment.risk.value,
    }


def cube_finding_and_verdict(raw):
    advanced = topology_advanced.advanced_observation(raw)
    data = ev.thaw_json(advanced.data)
    assert data["poles"], "cube corners are objective valence-3 poles"
    pole = data["poles"][0]
    finding = vd.Finding(
        "f-cube-pole",
        "topology.advanced.pole",
        "pole",
        "cube corner valence-3 pole fact",
        vd.Locator(
            "vertex",
            {"vertex": pole["vertex"], "valence": pole["valence"], "position": pole["position"]},
        ),
    )
    verdict = make_verdict(raw, finding, "topology.advanced.pole")
    declaration = make_declaration(finding, verdict, raw["digest"], stage="modeling-review")
    layer = ex.evaluate_exceptions(verdict, [declaration], geometry_sha256=raw["digest"])
    assert layer.exceptions[0].state is vd.DeclarationState.DECLARED_PENDING
    return finding, verdict, declaration


def assert_stale_and_redeclared(operation, old_raw, old_verdict, old_declaration, new_raw):
    old_before = old_verdict.to_dict()
    old_digest = old_verdict.content_digest()
    new_fingerprint = new_raw["digest"]
    assert new_fingerprint != old_declaration.geometry_sha256, operation
    same_verdict = ex.evaluate_exceptions(old_verdict, [old_declaration], geometry_sha256=new_fingerprint)
    assert same_verdict.verdict_state is vd.VerdictState.FAIL, operation
    assert same_verdict.verdict_digest == old_digest, operation
    assert same_verdict.findings == old_verdict.findings, operation
    stale_bound = same_verdict.exceptions[0]
    assert stale_bound.state is vd.DeclarationState.STALE, operation
    assert stale_bound.reason == "fingerprint_changed", (operation, stale_bound.reason)
    assert old_verdict.to_dict() == old_before, operation
    new_finding, new_verdict, new_declaration = cube_finding_and_verdict(new_raw)
    new_layer = ex.evaluate_exceptions(new_verdict, [old_declaration], geometry_sha256=new_fingerprint)
    assert new_layer.exceptions[0].state is vd.DeclarationState.STALE, operation
    assert new_layer.exceptions[0].reason == "fingerprint_changed", operation
    assert new_verdict.findings == (new_finding,), operation
    assert old_verdict.to_dict() == old_before, operation
    redeclared = ex.evaluate_exceptions(new_verdict, [new_declaration], geometry_sha256=new_fingerprint)
    assert redeclared.verdict_state is vd.VerdictState.FAIL, operation
    assert redeclared.exceptions[0].state is vd.DeclarationState.DECLARED_PENDING, operation
    assert redeclared.exceptions[0].reason == "pending_confirmation", operation
    return {
        "old_fingerprint": old_declaration.geometry_sha256,
        "new_fingerprint": new_fingerprint,
        "old_declaration": stale_bound.state.value,
        "redeclared": redeclared.exceptions[0].state.value,
        "original_verdict_preserved": old_verdict.to_dict() == old_before,
    }


def boolean_invalidates_old_fingerprint():
    reset()
    target_mesh = box_mesh("BoolTargetMesh", (0.0, 0.0, 0.0), (1.0, 1.0, 1.0))
    target = link_object("BoolTarget", target_mesh)
    cutter_mesh = box_mesh("BoolCutterMesh", (0.5, -0.5, -0.5), (1.5, 1.5, 1.5))
    cutter = link_object("BoolCutter", cutter_mesh)
    resources.adopt(target_mesh, "mesh")
    target_ref = resources.adopt(target, "object")
    resources.adopt(cutter_mesh, "mesh")
    cutter_ref = resources.adopt(cutter, "object")
    old_raw = observe.observe(target_ref, "evaluated")
    _finding, old_verdict, old_declaration = cube_finding_and_verdict(old_raw)
    added = modifier_stack.dispatch(
        intents.BOOLEAN_ADD,
        {"target": target_ref, "cutter": cutter_ref, "operation": "difference", "persistence": "keep_live"},
        resource_scope(target_ref["id"]),
    )
    assert added["ok"] is True and added["committed"] is True, added
    new_target_ref = added["affected"][0]
    assert new_target_ref["revision"] > target_ref["revision"]
    assert "BoolCutter" in bpy.data.objects
    new_raw = observe.observe(new_target_ref, "evaluated")
    summary = assert_stale_and_redeclared("boolean", old_raw, old_verdict, old_declaration, new_raw)
    summary["cutter_preserved"] = "BoolCutter" in bpy.data.objects
    return summary


def remesh_invalidates_old_fingerprint():
    reset()
    mesh = box_mesh("RemeshMesh", (0.0, 0.0, 0.0), (1.0, 1.0, 1.0))
    ob = link_object("RemeshObject", mesh)
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    old_raw = observe.observe(obj_ref, "evaluated")
    _finding, old_verdict, old_declaration = cube_finding_and_verdict(old_raw)
    modifier = ob.modifiers.new("Remesh", "REMESH")
    modifier.mode = "VOXEL"
    modifier.voxel_size = 0.25
    resources.adopt_modifier(ob, modifier)
    new_ref = revisions.commit_change(obj_ref, ["modifiers"])["target"]
    assert new_ref["revision"] > obj_ref["revision"]
    new_raw = observe.observe(new_ref, "evaluated")
    return assert_stale_and_redeclared("remesh", old_raw, old_verdict, old_declaration, new_raw)


def direct_repair_invalidates_old_fingerprint():
    reset()
    mesh = box_mesh("RepairMesh", (0.0, 0.0, 0.0), (1.0, 1.0, 1.0))
    ob = link_object("RepairObject", mesh)
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    old_raw = observe.observe(obj_ref, "evaluated")
    _finding, old_verdict, old_declaration = cube_finding_and_verdict(old_raw)
    bm = bmesh.new()
    try:
        bm.from_mesh(mesh)
        bm.verts.ensure_lookup_table()
        bm.verts[0].co.x -= 0.25
        bm.to_mesh(mesh)
    finally:
        bm.free()
    mesh.update()
    new_mesh_ref = revisions.commit_change(mesh_ref, ["data"])["target"]
    assert new_mesh_ref["revision"] > mesh_ref["revision"]
    new_raw = observe.observe(obj_ref, "evaluated")
    assert new_raw["revisions"][new_mesh_ref["id"]]["revision"] == new_mesh_ref["revision"]
    return assert_stale_and_redeclared("direct_repair", old_raw, old_verdict, old_declaration, new_raw)


def approval_missing_rejected():
    root = Path.cwd() / "approval-missing-repo"
    fixture_dir = root / "tests" / "fixtures" / "modeling"
    fixture_dir.mkdir(parents=True, exist_ok=True)
    high = json.loads((ROOT / "tests/fixtures/modeling/high-risk-v1.json").read_text(encoding="utf-8"))
    high.pop("approval")
    (fixture_dir / "high-risk-v1.json").write_text(
        json.dumps(high, ensure_ascii=False, sort_keys=True, separators=(",", ":")), encoding="utf-8"
    )
    rules = json.loads((ROOT / "tests/fixtures/modeling/evaluation-rules-v1.json").read_text(encoding="utf-8"))
    rules["high_risk_policy"]["content_sha256"] = ev.sha256_json(high)
    rules["high_risk_policy"]["classification_sha256"] = ev.sha256_json(high["categories"])
    (fixture_dir / "evaluation-rules-v1.json").write_text(
        json.dumps(rules, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    error = expect_validation_error("approval-missing", lambda: dp.load_delivery_policy(root))
    policy = dp.load_delivery_policy()
    assert policy.rule_version == "high-risk-v1"
    return {"rejected": error.code, "approved_rule_version": policy.rule_version}


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "open_cloth_sheet_exception_pending": open_cloth_sheet_exception_pending,
        "high_risk_without_trusted_source_blocked": high_risk_without_trusted_source_blocked,
        "boolean_invalidates_old_fingerprint": boolean_invalidates_old_fingerprint,
        "remesh_invalidates_old_fingerprint": remesh_invalidates_old_fingerprint,
        "direct_repair_invalidates_old_fingerprint": direct_repair_invalidates_old_fingerprint,
        "approval_missing_rejected": approval_missing_rejected,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("EVAL_EXCEPTION_INVALIDATION_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("EVAL_EXCEPTION_INVALIDATION " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
