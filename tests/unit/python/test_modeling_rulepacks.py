# -*- coding: utf-8 -*-
"""Versioned evaluation rule pack contract: deterministic rules, calibration slots and high-risk binding.

The v1 fixture must express versions, units, purpose profiles and explicit missing
calibration values without inventing numeric thresholds. Uncalibrated slots resolve
to degraded/general guidance, never to a fabricated number. Unknown fields and
expired/unsupported versions are rejected, and the approved high-risk-v1 fixture is
bound directly by rule version plus canonical content/classification digests.
"""

from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT / "blender" / "python") not in sys.path:
    sys.path.insert(0, str(ROOT / "blender" / "python"))

from dsh_blender_runtime.modeling.evaluation import coverage as cov  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import rulepacks as rp  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import verdict as vd  # noqa: E402

RULEPACK_FIXTURE = ROOT / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json"
HIGH_RISK_FIXTURE = ROOT / "tests" / "fixtures" / "modeling" / "high-risk-v1.json"
APPROVED_CATEGORY_IDS = (
    "non-finite-coordinates",
    "evaluation-unavailable",
    "watertight-printability-promise-violated",
    "inconsistent-solid-orientation",
    "unusable-evaluated-geometry",
)
RID = "00000000-0000-4000-8000-000000000001"
DIGEST = "a" * 64


def raw_fixture():
    assert RULEPACK_FIXTURE.is_file(), "missing evaluation-rules-v1 fixture"
    return json.loads(RULEPACK_FIXTURE.read_text(encoding="utf-8"))


def approved_high_risk():
    assert HIGH_RISK_FIXTURE.is_file(), "missing approved high-risk-v1 fixture"
    return json.loads(HIGH_RISK_FIXTURE.read_text(encoding="utf-8"))


def make_observation():
    target = ev.ResourceRef(RID, "object", 1, 0)
    return ev.Observation(
        observation_id="obs-rulepack",
        target=target,
        view="evaluated",
        revisions=ev.RevisionVector([target]),
        digest=DIGEST,
        extractor=ev.ExtractorVersion("topology-core", "1"),
        coverage=cov.Coverage.complete(["topology"]),
        data={"vertices": 8, "faces": 6},
    )


def test_v1_fixture_declares_versions_units_profiles_rules_and_missing_slots():
    data = raw_fixture()
    pack = rp.load_rulepack(RULEPACK_FIXTURE)
    assert pack.schema_version == 1
    assert pack.status == "active"
    assert pack.version == ev.RulePackVersion("evaluation-rules", "v1", ev.sha256_json(data))
    assert pack.units and {unit.id for unit in pack.units} >= {"count", "length-mm", "duration-ms", "memory-mb"}
    assert len({unit.id for unit in pack.units}) == len(pack.units)
    assert pack.purpose_profiles and len({profile.id for profile in pack.purpose_profiles}) == len(
        pack.purpose_profiles
    )
    for profile in pack.purpose_profiles:
        assert profile.calibration_status == "uncalibrated"
        assert any(slot.purpose_profile == profile.id for slot in pack.calibration_slots)
    assert pack.rules and len({rule.id for rule in pack.rules}) == len(pack.rules)
    for rule in pack.rules:
        assert rule.kind == "deterministic"
        assert rule.requires_calibration is False
        assert rule.version == "v1"
    assert pack.calibration_slots and len({slot.id for slot in pack.calibration_slots}) == len(
        pack.calibration_slots
    )
    for slot in pack.calibration_slots:
        assert pack.profile(slot.purpose_profile) is not None
        assert pack.unit(slot.unit) is not None
        assert slot.status == "uncalibrated"
        assert slot.value is None
        assert slot.evidence_ref is None
        assert isinstance(slot.missing_reason, str) and slot.missing_reason.strip()
        assert slot.fallback in {"degrade", "general_guidance"}
    assert pack.rule("evaluated-view-required") is not None
    assert pack.rule("unknown-rule") is None


def test_fixture_binds_approved_high_risk_v1_by_version_and_canonical_digests():
    pack = rp.load_rulepack(RULEPACK_FIXTURE)
    approved = approved_high_risk()
    assert approved["rule_version"] == "high-risk-v1"
    assert approved["status"] == "approved"
    assert pack.high_risk.rule_version == approved["rule_version"]
    assert pack.high_risk.fixture == "tests/fixtures/modeling/high-risk-v1.json"
    assert pack.high_risk.content_sha256 == ev.sha256_json(approved)
    assert pack.high_risk.classification_sha256 == ev.sha256_json(approved["categories"])
    assert [category.id for category in pack.high_risk.categories] == list(APPROVED_CATEGORY_IDS)
    assert len(pack.high_risk.categories) == 5
    approved_by_id = {item["id"]: item for item in approved["categories"]}
    for category in pack.high_risk.categories:
        source = approved_by_id[category.id]
        assert category.version == "high-risk-v1"
        assert category.disposition == "high_risk_block"
        assert category.requires_explicit_commitment == source["applicability"]["requires_explicit_commitment"]
        assert category.facts == tuple(row["fact"] for row in source["observable_evidence"])
        assert all(row["threshold"] is None for row in source["observable_evidence"])
    with pytest.raises(ev.EvaluationValidationError) as bad_digest:
        tampered = raw_fixture()
        tampered["high_risk_policy"]["content_sha256"] = "0" * 64
        rp.parse_rulepack(tampered, repo_root=ROOT)
    assert bad_digest.value.code == "digest-mismatch"
    with pytest.raises(ev.EvaluationValidationError):
        tampered = raw_fixture()
        tampered["high_risk_policy"]["rule_version"] = "high-risk-v2"
        rp.parse_rulepack(tampered, repo_root=ROOT)


def test_uncalibrated_slots_resolve_to_degraded_or_general_guidance_never_numbers():
    pack = rp.load_rulepack(RULEPACK_FIXTURE)
    for slot in pack.calibration_slots:
        resolution = pack.resolve_calibration(slot.id)
        assert resolution.slot_id == slot.id
        assert resolution.status is not rp.CalibrationResolutionStatus.CALIBRATED
        assert resolution.value is None
        assert resolution.unit == slot.unit
        assert resolution.reason == slot.missing_reason
        expected = (
            rp.CalibrationResolutionStatus.GENERAL_GUIDANCE
            if slot.fallback == "general_guidance"
            else rp.CalibrationResolutionStatus.DEGRADED
        )
        assert resolution.status is expected
        gap = resolution.as_coverage_gap()
        assert gap.domain == slot.id
        assert gap.reason == expected.value
        assert gap.detail == slot.missing_reason
    unknown = pack.resolve_calibration("unknown-slot")
    assert unknown.status is rp.CalibrationResolutionStatus.DEGRADED
    assert unknown.value is None
    assert unknown.unit is None
    assert unknown.reason == rp.UNKNOWN_CALIBRATION_REASON
    assert unknown.as_coverage_gap().reason == "degraded"
    with pytest.raises(ev.EvaluationValidationError):
        pack.resolve_calibration("bad slot!")
    assert pack.unknown_disposition.missing_calibration == "degrade"
    assert pack.unknown_disposition.unknown_metric == "degrade"
    assert pack.unknown_disposition.unknown_rule == "degrade"
    assert pack.unknown_disposition.uncalibrated_shading_signal == "degrade"


def test_unknown_and_missing_fields_are_rejected_at_every_level():
    base = raw_fixture()
    mutations = [
        lambda data: data.__setitem__("extra", 1),
        lambda data: data["pack"].__setitem__("extra", 1),
        lambda data: data["units"][0].__setitem__("extra", 1),
        lambda data: data["purpose_profiles"][0].__setitem__("extra", 1),
        lambda data: data["rules"][0].__setitem__("extra", 1),
        lambda data: data["calibration_slots"][0].__setitem__("extra", 1),
        lambda data: data["high_risk_policy"].__setitem__("extra", 1),
        lambda data: data["unknown_disposition"].__setitem__("extra", 1),
    ]
    for mutate in mutations:
        tampered = copy.deepcopy(base)
        mutate(tampered)
        with pytest.raises(ev.EvaluationValidationError) as unknown:
            rp.parse_rulepack(tampered, repo_root=ROOT)
        assert unknown.value.code == "unknown-field"
    missing_cases = [
        lambda data: data.pop("rules"),
        lambda data: data["pack"].pop("version"),
        lambda data: data["units"][0].pop("dimension"),
        lambda data: data["calibration_slots"][0].pop("missing_reason"),
        lambda data: data["high_risk_policy"].pop("classification_sha256"),
        lambda data: data["unknown_disposition"].pop("unknown_rule"),
    ]
    for mutate in missing_cases:
        tampered = copy.deepcopy(base)
        mutate(tampered)
        with pytest.raises(ev.EvaluationValidationError) as missing:
            rp.parse_rulepack(tampered, repo_root=ROOT)
        assert missing.value.code == "missing-field"


def test_expired_and_unsupported_versions_are_rejected():
    base = raw_fixture()
    for status in ("expired", "deprecated", "retired"):
        tampered = copy.deepcopy(base)
        tampered["status"] = status
        with pytest.raises(ev.EvaluationValidationError) as expired:
            rp.parse_rulepack(tampered, repo_root=ROOT)
        assert expired.value.code == "expired-version"
    for schema_version in (0, 2, "1", True):
        tampered = copy.deepcopy(base)
        tampered["version"] = schema_version
        with pytest.raises(ev.EvaluationValidationError):
            rp.parse_rulepack(tampered, repo_root=ROOT)
    for pack_version in ("v0", "v2", "next"):
        tampered = copy.deepcopy(base)
        tampered["pack"]["version"] = pack_version
        with pytest.raises(ev.EvaluationValidationError) as unsupported:
            rp.parse_rulepack(tampered, repo_root=ROOT)
        assert unsupported.value.code == "unsupported-version"
    with pytest.raises(ev.EvaluationValidationError) as stale:
        rp.parse_rulepack(base, repo_root=ROOT, expected_pack_version="v2")
    assert stale.value.code == "expired-version"
    assert rp.parse_rulepack(base, repo_root=ROOT, expected_pack_version="v1").version.version == "v1"


def test_calibration_slot_integrity_rejects_invented_values_and_bad_references():
    base = raw_fixture()
    bad_mutations = [
        lambda slot: slot.__setitem__("value", 150000),
        lambda slot: slot.__setitem__("missing_reason", ""),
        lambda slot: slot.__setitem__("fallback", "guess"),
        lambda slot: slot.__setitem__("purpose_profile", "missing-profile"),
        lambda slot: slot.__setitem__("unit", "missing-unit"),
        lambda slot: slot.__setitem__("status", "calibrated"),
        lambda slot: slot.__setitem__("evidence_ref", "report:v1"),
    ]
    for mutate in bad_mutations:
        tampered = copy.deepcopy(base)
        mutate(tampered["calibration_slots"][0])
        with pytest.raises(ev.EvaluationValidationError):
            rp.parse_rulepack(tampered, repo_root=ROOT)
    calibrated_no_evidence = copy.deepcopy(base)
    calibrated_no_evidence["calibration_slots"][0].update(
        {"status": "calibrated", "value": 1000, "missing_reason": None, "evidence_ref": None}
    )
    with pytest.raises(ev.EvaluationValidationError):
        rp.parse_rulepack(calibrated_no_evidence, repo_root=ROOT)
    calibrated_negative = copy.deepcopy(base)
    calibrated_negative["calibration_slots"][0].update(
        {"status": "calibrated", "value": -1, "missing_reason": None, "evidence_ref": "report:v1"}
    )
    with pytest.raises(ev.EvaluationValidationError):
        rp.parse_rulepack(calibrated_negative, repo_root=ROOT)
    profile_claim = copy.deepcopy(base)
    profile_claim["purpose_profiles"][0]["calibration_status"] = "calibrated"
    with pytest.raises(ev.EvaluationValidationError):
        rp.parse_rulepack(profile_claim, repo_root=ROOT)
    duplicate_slot = copy.deepcopy(base)
    duplicate_slot["calibration_slots"][1]["id"] = duplicate_slot["calibration_slots"][0]["id"]
    with pytest.raises(ev.EvaluationValidationError):
        rp.parse_rulepack(duplicate_slot, repo_root=ROOT)
    non_deterministic = copy.deepcopy(base)
    non_deterministic["rules"][0]["kind"] = "heuristic"
    with pytest.raises(ev.EvaluationValidationError):
        rp.parse_rulepack(non_deterministic, repo_root=ROOT)
    requires_calibration = copy.deepcopy(base)
    requires_calibration["rules"][0]["requires_calibration"] = True
    with pytest.raises(ev.EvaluationValidationError):
        rp.parse_rulepack(requires_calibration, repo_root=ROOT)
    bad_unknown = copy.deepcopy(base)
    bad_unknown["unknown_disposition"]["unknown_metric"] = "ignore"
    with pytest.raises(ev.EvaluationValidationError):
        rp.parse_rulepack(bad_unknown, repo_root=ROOT)


@pytest.mark.parametrize(
    ("index", "field", "wrong"),
    [
        (0, "unit", "duration-ms"),
        (1, "unit", "length-mm"),
        (2, "unit", "memory-mb"),
        (3, "unit", "count"),
        (4, "unit", "memory-mb"),
        (0, "metric", "instance-count"),
        (1, "purpose_profile", "static-render"),
    ],
)
def test_v1_slot_cannot_rebind_an_existing_key_to_a_different_quantity(index, field, wrong):
    data = raw_fixture()
    data["calibration_slots"][index][field] = wrong
    with pytest.raises(ev.EvaluationValidationError) as error:
        rp.parse_rulepack(data, repo_root=ROOT)
    assert error.value.code == "invalid-value"
    assert error.value.path == f"rulepack.calibration_slots[{index}].{field}"


def test_registered_unit_must_keep_its_dimension():
    data = raw_fixture()
    data["units"][0]["dimension"] = "memory"
    with pytest.raises(ev.EvaluationValidationError) as error:
        rp.parse_rulepack(data, repo_root=ROOT)
    assert error.value.path == "rulepack.units[0].dimension"


def test_count_slot_refuses_fractional_calibration_without_clamping_duration_measurements():
    data = raw_fixture()
    slot = data["calibration_slots"][0]
    slot.update(status="calibrated", value=1.5, missing_reason=None, evidence_ref="test:count")
    with pytest.raises(ev.EvaluationValidationError) as error:
        rp.parse_rulepack(data, repo_root=ROOT)
    assert error.value.path == "rulepack.calibration_slots[0].value"
    slot["value"] = 0
    duration = data["calibration_slots"][2]
    duration.update(status="calibrated", value=1.5, missing_reason=None, evidence_ref="test:time")
    pack = rp.parse_rulepack(data, repo_root=ROOT)
    assert pack.resolve_calibration(slot["id"]).value == 0
    assert pack.resolve_calibration(duration["id"]).value == 1.5
    assert pack.resolve_calibration("future.metric").value is None


def test_rulepack_version_digest_participates_in_verdict():
    pack = rp.load_rulepack(RULEPACK_FIXTURE)
    observation = make_observation()
    result = vd.RuleResult.passed("evaluated-view-required", coverage=cov.Coverage.complete(["topology"]))
    first = vd.judge(
        rule_pack=pack.version,
        observations=[observation],
        results=[result],
        required_rules=["evaluated-view-required"],
        required_coverage=["topology"],
    )
    changed = raw_fixture()
    changed["rules"][0]["description"] = changed["rules"][0]["description"] + "（内容已变更）"
    other_pack = rp.parse_rulepack(changed, repo_root=ROOT)
    assert other_pack.version.version == pack.version.version == "v1"
    assert other_pack.version.digest != pack.version.digest
    second = vd.judge(
        rule_pack=other_pack.version,
        observations=[observation],
        results=[result],
        required_rules=["evaluated-view-required"],
        required_coverage=["topology"],
    )
    assert first.state is vd.VerdictState.PASS
    assert second.state is vd.VerdictState.PASS
    assert first.rule_version == pack.version
    assert second.rule_version == other_pack.version
    assert first.content_digest() != second.content_digest()
    assert first.evidence[0].rule_version == pack.version
    assert second.evidence[0].rule_version == other_pack.version
