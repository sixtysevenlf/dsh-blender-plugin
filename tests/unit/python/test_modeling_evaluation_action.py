# -*- coding: utf-8 -*-
"""Unit coverage for the read-only evaluation action domain, evidence bindings and rejections."""

import copy
import json
import re
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import observe, recovery, resources  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import action, assess, assessment_policy  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import evidence as ee  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402

PACK_DIGEST = "fac34faadedf923ec3d4cba327cce904ae5ed1cda804cb6ac50a4be22471510a"
ID_RE = re.compile(r"^[A-Za-z0-9._:-]+$")
DIGEST_RE = re.compile(r"^[0-9a-f]{64}$")
OBSERVATION_KEYS = {"target", "view", "revisions", "digest", "coverage", "data"}
COMPACT_DATA_KEYS = {"space", "counts", "bounds", "empty"}
FAIL_KEYS = {
    "ok",
    "committed",
    "complete",
    "targets",
    "affected",
    "persistence",
    "observations",
    "artifacts",
    "failure",
}
SUCCESS_KEYS = FAIL_KEYS | {"assessment"}
BUNDLE_KEYS = {"type", "version", "role", "digest", "payload_json", "record", "binding"}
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
CUBE_EDGES = [
    (0, 1),
    (1, 2),
    (2, 3),
    (3, 0),
    (4, 5),
    (5, 6),
    (6, 7),
    (7, 4),
    (0, 4),
    (1, 5),
    (2, 6),
    (3, 7),
]
CUBE_FACES = [
    (0, 3, 2, 1),
    (4, 5, 6, 7),
    (0, 1, 5, 4),
    (1, 2, 6, 5),
    (2, 3, 7, 6),
    (3, 0, 4, 7),
]
TARGET = resources.make_ref(resources.new_resource_id(), "object", 1, 0)


def make_ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def raw_cube(target, mesh, *, shift=0.0):
    revisions = {
        target["id"]: {
            "kind": target["kind"],
            "generation": target["generation"],
            "revision": target["revision"],
            "status": "live",
            "name": "Cube",
        },
        mesh["id"]: {
            "kind": mesh["kind"],
            "generation": mesh["generation"],
            "revision": mesh["revision"],
            "status": "live",
            "name": "CubeMesh",
        },
    }
    vertices = [[x + shift, y, z] for x, y, z in CUBE_VERTS]
    facts = {
        "space": "world",
        "vertices": vertices,
        "edges": [list(edge) for edge in CUBE_EDGES],
        "faces": [list(face) for face in CUBE_FACES],
        "material_indices": [0] * len(CUBE_FACES),
        "normals": None,
        "objects": 1,
        "instances": 0,
    }
    coverage = observe.evaluated_coverage([], 0)
    return observe.assemble_observation(target, "evaluated", revisions, facts, coverage, include_normals=False)


def install_fake_read(monkeypatch, raw):
    calls = []
    monkeypatch.setattr(
        resources,
        "resolve",
        lambda ref, *, scene=None, check_revision=True: SimpleNamespace(ref=dict(ref)),
    )
    monkeypatch.setattr(recovery, "assert_resource_observable", lambda ref, *, scene=None: None)

    def fake_observe(ref, view="evaluated", *, scene=None, include_normals=True):
        calls.append({"ref": copy.deepcopy(ref), "view": view, "scene": scene})
        assert view == "evaluated"
        return copy.deepcopy(raw)

    monkeypatch.setattr(observe, "observe", fake_observe)
    return calls


def assert_rejected(result, code, *, targets=None):
    assert FAIL_KEYS <= set(result)
    assert set(result) <= (FAIL_KEYS | {"detail"})
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False
    assert result["affected"] == [] and result["observations"] == [] and result["artifacts"] == []
    assert result["persistence"] is None
    assert set(result["failure"]) == {"code", "scene_changed", "recovery"}
    assert result["failure"] == {
        "code": code,
        "scene_changed": False,
        "recovery": "rejected_before_write",
    }
    assert "assessment" not in result
    if targets is not None:
        assert result["targets"] == targets
    json.dumps(result, allow_nan=False, ensure_ascii=False)


def assert_evidence(bundle_dict, *, role, version, pack):
    assert set(bundle_dict) == BUNDLE_KEYS
    assert bundle_dict["type"] == ee.EVALUATION_EVIDENCE_TYPE
    assert bundle_dict["version"] == ee.EVALUATION_EVIDENCE_VERSION
    assert bundle_dict["role"] == role
    assert DIGEST_RE.fullmatch(bundle_dict["digest"])
    payload = json.loads(bundle_dict["payload_json"])
    assert ev.canonical_json(payload) == bundle_dict["payload_json"]
    assert bundle_dict["record"]["ref"] == ee.evidence_ref(role, bundle_dict["digest"])
    bundle = ee.EvaluationEvidenceBundle.from_dict(bundle_dict)
    assert bundle.to_dict() == bundle_dict
    assert bundle.rule_version == pack.version
    assert bundle.record["ruleVersion"] == pack.version.token
    assert bundle.record["acceptanceVersion"] == version
    assert bundle.record["coverage"] == bundle_dict["binding"]["coverage"]
    assert bundle_dict["record"]["kind"] == ("observation" if role == "observation" else "receipt")
    assert ID_RE.fullmatch(bundle.record["id"])
    assert ("-a%d-" % version) in bundle.record["id"]
    assert pack.version.version in bundle.record["id"]
    assert bundle_dict["binding"]["rule_version"] == pack.version.to_dict()
    return bundle, payload


def assert_success(result, target, *, task_id, version, pack):
    assert set(result) == SUCCESS_KEYS
    assert result["ok"] is True and result["committed"] is False and result["complete"] is True
    assert result["failure"] is None and result["affected"] == [] and result["persistence"] is None
    assert result["targets"] == [target]
    assert len(result["observations"]) == 1
    observation = result["observations"][0]
    assert set(observation) == OBSERVATION_KEYS
    assert observation["target"] == target and observation["view"] == "evaluated"
    assert observation["coverage"] == "complete"
    assert DIGEST_RE.fullmatch(observation["digest"])
    assert observation["revisions"].get(target["id"]) == target["revision"]
    assert set(observation["data"]) == COMPACT_DATA_KEYS
    for key in ("vertices", "edges", "faces", "material_indices", "normals"):
        assert key not in observation["data"]
    assessment = result["assessment"]
    assert set(assessment) == {"task_id", "acceptance_version", "geometry", "verdict", "delivery"}
    assert assessment["task_id"] == task_id and assessment["acceptance_version"] == version
    assert assessment["delivery"] in ("blocked", "deferred", "released")
    geometry, geometry_payload = assert_evidence(
        assessment["geometry"], role="observation", version=version, pack=pack
    )
    verdict, verdict_payload = assert_evidence(
        assessment["verdict"], role="verdict", version=version, pack=pack
    )
    target_ref = ev.ResourceRef.from_dict(target)
    for bundle in (geometry, verdict):
        assert bundle.revisions.get(target["id"]) == target_ref
    assert geometry.extractors == (action.GEOMETRY_EXTRACTOR,)
    assert geometry.coverage.value == "complete"
    assert geometry_payload["target"] == target
    assert geometry_payload["view"] == "evaluated"
    assert geometry_payload["digest"] == observation["digest"]
    assert geometry_payload["observation_id"] == geometry.evidence_id
    assert geometry_payload["extractor"] == action.GEOMETRY_EXTRACTOR.to_dict()
    assert geometry_payload["coverage"]["status"] == "complete"
    assert geometry_payload["data"]["counts"] == observation["data"]["counts"]
    expected_revisions = {entry.id: entry.revision for entry in geometry.revisions.entries}
    assert observation["revisions"] == expected_revisions
    assert verdict.coverage.value in ("partial", "unavailable")
    assert verdict_payload["state"] in ("pass", "fail", "degraded")
    artifacts = result["artifacts"]
    assert len(artifacts) == 2
    by_kind = {}
    for artifact in artifacts:
        assert set(artifact) == {"id", "kind", "reference"}
        assert ID_RE.fullmatch(artifact["id"]) and ID_RE.fullmatch(artifact["reference"])
        assert artifact["kind"] in ("observation", "artifact", "receipt", "image")
        by_kind[artifact["kind"]] = artifact
    assert by_kind["observation"] == {
        "id": geometry.evidence_id,
        "kind": "observation",
        "reference": geometry.digest,
    }
    assert by_kind["receipt"] == {
        "id": verdict.evidence_id,
        "kind": "receipt",
        "reference": verdict.digest,
    }
    return geometry, verdict, geometry_payload, verdict_payload


def invalid_inputs():
    base = {"target": dict(TARGET), "task_id": "task-unit", "acceptance_version": 1}
    cases = [
        ("none", None),
        ("list", []),
        ("string", "evaluation"),
        ("missing_target", {k: v for k, v in base.items() if k != "target"}),
        ("missing_task_id", {k: v for k, v in base.items() if k != "task_id"}),
        ("missing_acceptance_version", {k: v for k, v in base.items() if k != "acceptance_version"}),
        ("extra_purpose", {**base, "purpose": "print"}),
        ("extra_requirements", {**base, "requirements": {"requires_watertight_or_printable": True}}),
        ("extra_verdict", {**base, "verdict": "pass"}),
        ("extra_rule", {**base, "rule_version": "evaluation-rules:v1:0"}),
        ("extra_role", {**base, "role": "main"}),
        ("extra_authorization", {**base, "authorization": True}),
        ("extra_policy", {**base, "policy": {"pack_id": "evaluation-rules"}}),
        ("target_string", {**base, "target": TARGET["id"]}),
        (
            "target_list",
            {
                **base,
                "target": [TARGET["id"], TARGET["kind"], TARGET["revision"], TARGET["generation"]],
            },
        ),
        ("target_extra_key", {**base, "target": {**TARGET, "extra": 1}}),
        ("target_missing_key", {**base, "target": {"id": TARGET["id"], "kind": "object", "revision": 1}}),
        ("target_mesh_kind", {**base, "target": {**TARGET, "kind": "mesh"}}),
        ("target_material_kind", {**base, "target": {**TARGET, "kind": "material"}}),
        ("target_bad_id", {**base, "target": {**TARGET, "id": "not-a-uuid"}}),
        ("target_zero_revision", {**base, "target": {**TARGET, "revision": 0}}),
        ("target_bool_revision", {**base, "target": {**TARGET, "revision": True}}),
        ("target_negative_generation", {**base, "target": {**TARGET, "generation": -1}}),
        ("task_id_empty", {**base, "task_id": ""}),
        ("task_id_space", {**base, "task_id": "task unit"}),
        ("task_id_slash", {**base, "task_id": "task/unit"}),
        ("task_id_backslash", {**base, "task_id": "task\\unit"}),
        ("task_id_int", {**base, "task_id": 7}),
        ("task_id_none", {**base, "task_id": None}),
        ("version_zero", {**base, "acceptance_version": 0}),
        ("version_negative", {**base, "acceptance_version": -1}),
        ("version_bool", {**base, "acceptance_version": True}),
        ("version_float", {**base, "acceptance_version": 1.0}),
        ("version_string", {**base, "acceptance_version": "1"}),
        ("version_too_large", {**base, "acceptance_version": 9007199254740992}),
    ]
    return cases


INVALID_CASES = invalid_inputs()


@pytest.mark.parametrize(("case_id", "value"), INVALID_CASES, ids=[case[0] for case in INVALID_CASES])
def test_invalid_input_is_rejected_before_scene_or_observation(case_id, value):
    result = action.execute_read(value)
    assert_rejected(result, "invalid_params", targets=[])


@pytest.mark.parametrize("case", ["missing", "stale", "recovery", "unapproved"])
def test_resource_recovery_and_rule_rejections_fail_closed_before_observation(monkeypatch, case):
    target = make_ref("object", 1, 0)
    observe_calls = []
    assess_calls = []

    def fake_resolve(ref, *, scene=None, check_revision=True):
        if case == "missing":
            raise resources.ModelingError("modeling_resource_missing", "resource is missing or deleted")
        if case == "stale":
            raise resources.ModelingError("modeling_revision_conflict", "resource revision mismatch")
        return SimpleNamespace(ref=dict(ref))

    def fake_observable(ref, *, scene=None):
        if case == "recovery":
            raise resources.ModelingError(
                "modeling_recovery_required", "resource requires recovery before observation"
            )

    def forbidden_observe(*args, **kwargs):
        observe_calls.append((args, kwargs))
        raise AssertionError("observation must not run for a rejected request")

    def forbidden_assess(*args, **kwargs):
        assess_calls.append((args, kwargs))
        raise AssertionError("assessment must not run for a rejected request")

    monkeypatch.setattr(resources, "resolve", fake_resolve)
    monkeypatch.setattr(recovery, "assert_resource_observable", fake_observable)
    monkeypatch.setattr(observe, "observe", forbidden_observe)
    monkeypatch.setattr(assess, "assess_resource", forbidden_assess)
    if case == "unapproved":
        def deny():
            raise ev.EvaluationValidationError("approval-missing", "packaged_policy.approval", "denied")

        monkeypatch.setattr(assessment_policy, "load_assessment_policy", deny)
    value = {"target": dict(target), "task_id": "task-unit", "acceptance_version": 1}
    result = action.execute_read(value, scene=object())
    expected = {
        "missing": "modeling_resource_missing",
        "stale": "modeling_revision_conflict",
        "recovery": "modeling_recovery_required",
        "unapproved": "unsupported",
    }[case]
    assert_rejected(result, expected, targets=[target])
    assert observe_calls == []
    assert assess_calls == []


def test_success_emits_receipt_safe_domain_and_bound_stable_evidence(monkeypatch):
    target = make_ref("object", 1, 0)
    mesh = make_ref("mesh", 1, 0)
    raw = raw_cube(target, mesh)
    calls = install_fake_read(monkeypatch, raw)
    dummy_scene = object()
    value = {"target": dict(target), "task_id": "task-unit-1", "acceptance_version": 7}
    snapshot = copy.deepcopy(value)
    result = action.execute_read(value, scene=dummy_scene)
    assert value == snapshot
    pack, _policy = assessment_policy.load_assessment_policy()
    assert pack.version.digest == PACK_DIGEST
    geometry, verdict, geometry_payload, verdict_payload = assert_success(
        result, target, task_id="task-unit-1", version=7, pack=pack
    )
    assert len(calls) == 2
    assert all(call["view"] == "evaluated" and call["scene"] is dummy_scene for call in calls)
    assert action.GEOMETRY_EXTRACTOR.token == "observe-evaluated:4.6"
    assert "a7" in geometry.evidence_id and "-a7-" in geometry.evidence_id
    assert "a7" in verdict.evidence_id and "-a7-" in verdict.evidence_id
    assert len(geometry_payload["data"]["vertices"]) == 8
    assert len(geometry_payload["data"]["edges"]) == 12
    assert len(geometry_payload["data"]["faces"]) == 6
    assert geometry_payload["data"]["empty"] is False
    assert geometry_payload["revisions"]["entries"]
    assert geometry_payload["coverage"]["status"] == "complete"
    assert geometry.staleness(current_revisions=geometry.revisions, current_rule_version=pack.version) == ()
    assert verdict.staleness(current_revisions=verdict.revisions, current_rule_version=pack.version) == (
        "coverage-incomplete",
    )
    assert verdict_payload["state"] == "degraded"
    assert verdict_payload["findings"] == []
    gaps = {(gap["domain"], gap["reason"]) for gap in verdict_payload["coverage"]["gaps"]}
    assert ("budget", "budget-requirement-missing") in gaps
    assert ("self-intersection", "not-implemented") in gaps
    assert ("normal-vectors", "not-implemented") in gaps
    assert result["assessment"]["delivery"] == "blocked"
    assert [item.to_dict() for item in verdict.extractors] == [
        {"extractor_id": "topology-advanced", "version": "1"},
        {"extractor_id": "topology-core", "version": "1"},
    ]
    assert geometry.digest != result["observations"][0]["digest"]

    repeated = action.execute_read(
        {"target": dict(target), "task_id": "task-unit-1", "acceptance_version": 7}, scene=dummy_scene
    )
    assert set(repeated) == SUCCESS_KEYS
    assert repeated["assessment"]["geometry"]["digest"] == result["assessment"]["geometry"]["digest"]
    assert repeated["assessment"]["geometry"]["payload_json"] == result["assessment"]["geometry"]["payload_json"]
    assert repeated["assessment"]["geometry"]["record"]["id"] == result["assessment"]["geometry"]["record"]["id"]
    assert repeated["assessment"]["verdict"]["digest"] == result["assessment"]["verdict"]["digest"]
    assert repeated["assessment"]["verdict"]["payload_json"] == result["assessment"]["verdict"]["payload_json"]
    assert repeated["assessment"]["verdict"]["record"]["id"] == result["assessment"]["verdict"]["record"]["id"]
    assert repeated["observations"][0]["digest"] == result["observations"][0]["digest"]

    other_version = action.execute_read(
        {"target": dict(target), "task_id": "task-unit-1", "acceptance_version": 8}, scene=dummy_scene
    )
    geometry_v8 = ee.EvaluationEvidenceBundle.from_dict(other_version["assessment"]["geometry"])
    verdict_v8 = ee.EvaluationEvidenceBundle.from_dict(other_version["assessment"]["verdict"])
    assert geometry_v8.record["acceptanceVersion"] == 8
    assert verdict_v8.record["acceptanceVersion"] == 8
    assert "-a8-" in geometry_v8.evidence_id and geometry_v8.evidence_id != geometry.evidence_id
    assert "-a8-" in verdict_v8.evidence_id and verdict_v8.evidence_id != verdict.evidence_id


def test_modified_revision_invalidates_old_evidence_digest_and_ids(monkeypatch):
    target = make_ref("object", 1, 0)
    mesh = make_ref("mesh", 1, 0)
    install_fake_read(monkeypatch, raw_cube(target, mesh))
    pack, _policy = assessment_policy.load_assessment_policy()
    first = action.execute_read(
        {"target": dict(target), "task_id": "task-mod", "acceptance_version": 1}, scene=object()
    )
    geometry_one, verdict_one, payload_one, _ = assert_success(
        first, target, task_id="task-mod", version=1, pack=pack
    )
    target_two = resources.make_ref(target["id"], "object", 2, 0)
    mesh_two = resources.make_ref(mesh["id"], "mesh", 2, 0)
    raw_two = raw_cube(target_two, mesh_two, shift=2.0)
    monkeypatch.setattr(
        resources,
        "resolve",
        lambda ref, *, scene=None, check_revision=True: SimpleNamespace(ref=dict(ref)),
    )
    monkeypatch.setattr(
        observe,
        "observe",
        lambda ref, view="evaluated", *, scene=None, include_normals=True: copy.deepcopy(raw_two),
    )
    second = action.execute_read(
        {"target": dict(target_two), "task_id": "task-mod", "acceptance_version": 2}, scene=object()
    )
    geometry_two, verdict_two, payload_two, _ = assert_success(
        second, target_two, task_id="task-mod", version=2, pack=pack
    )
    assert payload_two["digest"] != payload_one["digest"]
    assert second["observations"][0]["digest"] != first["observations"][0]["digest"]
    assert geometry_two.digest != geometry_one.digest
    assert geometry_two.evidence_id != geometry_one.evidence_id
    assert "resource-revision" in geometry_one.staleness(
        current_revisions=geometry_two.revisions, current_rule_version=geometry_two.rule_version
    )
    assert "resource-revision" in verdict_one.staleness(
        current_revisions=verdict_two.revisions, current_rule_version=verdict_two.rule_version
    )


def test_incomplete_failed_and_unbindable_observations_are_rejected(monkeypatch):
    target = make_ref("object", 1, 0)
    mesh = make_ref("mesh", 1, 0)
    install_fake_read(monkeypatch, raw_cube(target, mesh))
    assess_calls = []

    def forbidden_assess(*args, **kwargs):
        assess_calls.append((args, kwargs))
        raise AssertionError("assessment must not run for a rejected observation")

    monkeypatch.setattr(assess, "assess_resource", forbidden_assess)
    incomplete = raw_cube(target, mesh)
    incomplete["coverage"] = observe.incomplete_coverage(
        "evaluated", ["evaluated mesh is unavailable"], [], modifiers_applied=True
    )
    monkeypatch.setattr(
        observe,
        "observe",
        lambda ref, view="evaluated", *, scene=None, include_normals=True: copy.deepcopy(incomplete),
    )
    result = action.execute_read(
        {"target": dict(target), "task_id": "task-incomplete", "acceptance_version": 1}, scene=object()
    )
    assert_rejected(result, "modeling_coverage_incomplete", targets=[target])

    def raising(ref, view="evaluated", *, scene=None, include_normals=True):
        raise resources.ModelingError("modeling_coverage_incomplete", "object has no observable mesh geometry")

    monkeypatch.setattr(observe, "observe", raising)
    raised = action.execute_read(
        {"target": dict(target), "task_id": "task-incomplete", "acceptance_version": 1}, scene=object()
    )
    assert_rejected(raised, "modeling_coverage_incomplete", targets=[target])

    non_live = raw_cube(target, mesh)
    non_live["revisions"][mesh["id"]]["status"] = "missing"
    monkeypatch.setattr(
        observe,
        "observe",
        lambda ref, view="evaluated", *, scene=None, include_normals=True: copy.deepcopy(non_live),
    )
    unbindable = action.execute_read(
        {"target": dict(target), "task_id": "task-incomplete", "acceptance_version": 1}, scene=object()
    )
    assert_rejected(unbindable, "unsupported", targets=[target])
    assert assess_calls == []
