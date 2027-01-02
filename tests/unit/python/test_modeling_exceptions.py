# -*- coding: utf-8 -*-
"""Trusted DecisionGrant consumption, exception invalidation and high-risk delivery policy.

Python only verifies the frozen RS256 DecisionGrant contract with stdlib hashlib and
modular exponentiation; it never signs or holds private key material. Only a sidecar
injected by the trusted Host context is accepted, all bindings/time/sidecar fields
must match, and rejections are audited. Exception declarations never rewrite the
original finding or verdict, go stale when the geometry fingerprint or versions
change, and high-risk findings stay blocked unless a valid trusted grant is bound to
the current request.
"""

from __future__ import annotations

import base64
import dataclasses
import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT / "blender" / "python") not in sys.path:
    sys.path.insert(0, str(ROOT / "blender" / "python"))

from dsh_blender_runtime.modeling.evaluation import coverage as cov  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import decision_grants as dg  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import delivery_policy as dp  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import exceptions as ex  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import verdict as vd  # noqa: E402

DECISION_FIXTURE = ROOT / "tests" / "fixtures" / "modeling" / "human-decision-contract.json"
HIGH_RISK_FIXTURE = ROOT / "tests" / "fixtures" / "modeling" / "high-risk-v1.json"
RID = "00000000-0000-4000-8000-000000000001"
DIGEST = "a" * 64
GEOMETRY = "675c7c05e06539a7ebc75ee886dc8afea14ae69c453415f7e7f369c818e2dd7f"
APPROVED_CATEGORY_IDS = [
    "non-finite-coordinates",
    "evaluation-unavailable",
    "watertight-printability-promise-violated",
    "inconsistent-solid-orientation",
    "unusable-evaluated-geometry",
]


def fixture():
    assert DECISION_FIXTURE.is_file(), "missing human-decision-contract fixture"
    return json.loads(DECISION_FIXTURE.read_text(encoding="utf-8"))


def decode_segment(segment: str):
    padded = segment + "=" * (-len(segment) % 4)
    return json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))


def decode_token(token: str):
    head, payload, signature = token.split(".")
    return decode_segment(head), decode_segment(payload), signature


def encode_segment(text: str) -> str:
    return base64.urlsafe_b64encode(text.encode("utf-8")).rstrip(b"=").decode("ascii")


def sidecar_dict_for_token(token: str) -> dict:
    data = fixture()
    header, payload, _signature = decode_token(token)
    return {
        "version": 1,
        "grant": token,
        "public_keys": {data["kid"]: data["publicJwk"]},
        "decision_id": payload.get("decision_id"),
        "request_sha256": payload.get("request_sha256"),
        "kid": header.get("kid"),
    }


def sidecar_for(token: str):
    return dg.ProtectedDecisionSidecar.from_dict(sidecar_dict_for_token(token))


def sidecar_with_grant(token: str, *, decision_id="test-decision", request_sha256=None, kid="test-only-v1"):
    data = fixture()
    return dg.ProtectedDecisionSidecar.from_dict(
        {
            "version": 1,
            "grant": token,
            "public_keys": {data["kid"]: data["publicJwk"]},
            "decision_id": decision_id,
            "request_sha256": request_sha256 or data["expected"]["request_sha256"],
            "kid": kid,
        }
    )


def valid_token() -> str:
    return next(sample["token"] for sample in fixture()["samples"] if sample["id"] == "valid")


def parsed_request():
    return dg.DecisionEvaluationRequest.from_dict(fixture()["request"])


def parsed_reference():
    return dg.HumanDecisionReference.from_dict(fixture()["reference"])


def make_observation(observation_coverage=None):
    target = ev.ResourceRef(RID, "object", 1, 0)
    return ev.Observation(
        observation_id="obs-exception",
        target=target,
        view="evaluated",
        revisions=ev.RevisionVector([target]),
        digest=DIGEST,
        extractor=ev.ExtractorVersion("topology-core", "1"),
        coverage=observation_coverage if observation_coverage is not None else cov.Coverage.complete(["topology"]),
        data={"vertices": 8, "faces": 6},
    )


def make_finding(*, finding_id: str = "test-finding", code: str = "non-finite-coordinates", rule_id: str = "topology.check"):
    return vd.Finding(
        finding_id,
        rule_id,
        code,
        "observable counterexample at a stable locator",
        vd.Locator("region", {"vertices": [1, 2], "faces": [3]}),
    )


def make_verdict(findings=(), *, observation_coverage=None, rule_coverage=None, rule_id: str = "topology.check"):
    observation = make_observation(observation_coverage)
    rule_cov = rule_coverage if rule_coverage is not None else cov.Coverage.complete(["topology"])
    if findings:
        result = vd.RuleResult.failed(rule_id, findings, coverage=rule_cov)
    else:
        result = vd.RuleResult.passed(rule_id, coverage=rule_cov)
    return vd.judge(
        rule_pack=ev.RulePackVersion("evaluation-rules", "v1", DIGEST),
        observations=[observation],
        results=[result],
        required_rules=[rule_id],
        required_coverage=["topology"],
    )


def make_declaration(finding, verdict, *, geometry: str = GEOMETRY, **overrides):
    values = {
        "finding_id": finding.finding_id,
        "locator": finding.locator,
        "reason": "static cloth sheet intentionally keeps an open border",
        "impact": "not watertight; not for printing",
        "stage": "intermediate-review",
        "revisions": verdict.revisions,
        "rule_version": verdict.rule_version,
        "geometry_sha256": geometry,
    }
    values.update(overrides)
    return ex.ExceptionDeclaration(**values)


def test_public_assessor_does_not_accept_a_supervised_decision_context():
    from dsh_blender_runtime.modeling.evaluation import assess

    with pytest.raises(TypeError, match="evaluation_context"):
        assess.assess_resource({}, evaluation_context={"user_accepted": True})


def test_live_evaluation_rejects_replayed_public_vector_before_consumption():
    from dsh_blender_runtime.modeling.evaluation import decision_context

    data = fixture()
    attempt = {
        "sidecar": sidecar_dict_for_token(valid_token()),
        "reference": data["reference"],
        "request": data["request"],
    }
    raw = {"target": "web", "user_id": data["reference"]["user_id"], "attempts": [attempt]}
    value = {"target": {}, "task_id": "test-task", "acceptance_version": 2}
    for candidate in (raw, {**raw, "now": data["now"]}, {**raw, "attempts": [attempt, attempt]}):
        bound = decision_context.bind_evaluation(candidate, "test-session", value)
        assert bound.source.status.value == "unavailable"
        assert not bound.attempts
        assert bound.audit.entries[-1].outcome == "rejected"
        assert bound.audit.entries[-1].reason == "invalid_context"


def test_frozen_vectors_accept_only_valid_sample_and_audit_decisions():
    data = fixture()
    request = parsed_request()
    reference = parsed_reference()
    assert dg.decision_request_digest(request) == data["expected"]["request_sha256"]
    expected_claims = dg.DecisionGrantClaims.from_dict(data["expected"])
    expected_header = dg.DecisionGrantHeader.from_dict(
        {"alg": "RS256", "kid": data["kid"], "typ": "DecisionGrant"}
    )
    expected_jwk = dg.DecisionPublicJwk.from_dict(data["publicJwk"])
    reasons = {}
    for sample in data["samples"]:
        log = dg.DecisionAuditLog()
        result = dg.verify_decision_grant(
            sidecar=sidecar_for(sample["token"]),
            request=request,
            reference=reference,
            now=data["now"],
            audit=log,
        )
        assert result.ok is sample["accept"], sample["id"]
        assert len(log.entries) == 1
        entry = log.entries[0]
        assert entry.action == "verify"
        if result.ok:
            assert result.code is None
            assert result.claims == expected_claims
            assert result.header == expected_header
            assert result.public_key.kid == data["kid"]
            assert result.public_key.public_jwk == expected_jwk
            assert entry.outcome == "accepted"
            assert entry.decision_id == data["expected"]["decision_id"]
        else:
            assert result.code == dg.DECISION_GRANT_INVALID
            assert result.claims is None
            assert result.header is None
            assert result.public_key is None
            assert entry.outcome == "rejected"
            assert entry.reason == result.reason
            reasons[sample["id"]] = result.reason
    assert reasons == {
        "bad-signature": "bad_signature",
        "expired": "outside_validity",
        "not-yet-valid": "outside_validity",
        "wrong-key": "unknown_key",
        "wrong-alg": "invalid_segment",
        "wrong-iss": "invalid_segment",
        "wrong-aud": "invalid_segment",
        "wrong-request_sha256": "request_digest_mismatch",
        "wrong-decision_id": "binding_mismatch",
        "wrong-v": "invalid_segment",
        "wrong-user_id": "binding_mismatch",
        "wrong-session_id": "binding_mismatch",
        "wrong-task_id": "binding_mismatch",
        "wrong-finding_id": "binding_mismatch",
        "wrong-geometry_sha256": "binding_mismatch",
        "wrong-rule_version": "binding_mismatch",
        "wrong-scope": "binding_mismatch",
    }


def test_untrusted_sidecar_and_forged_trust_flags_are_rejected_with_audit():
    data = fixture()
    request = parsed_request()
    reference = parsed_reference()
    token = valid_token()
    raw = sidecar_dict_for_token(token)
    log = dg.DecisionAuditLog()
    result = dg.verify_decision_grant(sidecar=raw, request=request, reference=reference, now=data["now"], audit=log)
    assert result.ok is False
    assert result.code == dg.DECISION_GRANT_INVALID
    assert result.reason == "untrusted_sidecar"
    assert log.entries[-1].outcome == "rejected"
    assert log.entries[-1].reason == "untrusted_sidecar"
    none_log = dg.DecisionAuditLog()
    result = dg.verify_decision_grant(
        sidecar=None, request=request, reference=reference, now=data["now"], audit=none_log
    )
    assert result.code == dg.DECISION_GRANT_UNAVAILABLE
    assert result.reason == "sidecar_unavailable"
    assert none_log.entries[-1].outcome == "rejected"
    empty = dg.ProtectedDecisionSidecar.from_dict(
        {
            "version": 1,
            "grant": None,
            "public_keys": {data["kid"]: data["publicJwk"]},
            "decision_id": None,
            "request_sha256": None,
            "kid": None,
        }
    )
    empty_log = dg.DecisionAuditLog()
    result = dg.verify_decision_grant(
        sidecar=empty, request=request, reference=reference, now=data["now"], audit=empty_log
    )
    assert result.code == dg.DECISION_GRANT_UNAVAILABLE
    assert result.reason == "grant_missing"
    assert empty_log.entries[-1].outcome == "rejected"
    with pytest.raises(ev.EvaluationValidationError):
        dg.ProtectedDecisionSidecar.from_dict({**raw, "user_accepted": True})
    with pytest.raises(ev.EvaluationValidationError):
        dg.ProtectedDecisionSidecar.from_dict({**raw, "signature_valid": True})
    with pytest.raises(ev.EvaluationValidationError):
        dg.ProtectedDecisionSidecar.from_dict({**raw, "version": 2})
    with pytest.raises(ev.EvaluationValidationError):
        dg.ProtectedDecisionSidecar.from_dict({**raw, "decision_id": None})
    with pytest.raises(ev.EvaluationValidationError):
        dg.ProtectedDecisionSidecar.from_dict({**raw, "grant": None})
    with pytest.raises(ev.EvaluationValidationError):
        dg.ProtectedDecisionSidecar.from_dict(
            {**raw, "public_keys": {data["kid"]: {**data["publicJwk"], "d": "private"}}}
        )
    with pytest.raises(ev.EvaluationValidationError):
        dg.ProtectedDecisionSidecar.from_dict(
            {**raw, "public_keys": {data["kid"]: {**data["publicJwk"], "kid": data["kid"]}}}
        )
    with pytest.raises(ev.EvaluationValidationError):
        dg.ProtectedDecisionSidecar.from_dict({**raw, "public_keys": {"__proto__": data["publicJwk"]}})
    for override in ({"decision_id": "other-decision"}, {"request_sha256": "c" * 64}, {"kid": "other-kid"}):
        mismatch_log = dg.DecisionAuditLog()
        sidecar = dg.ProtectedDecisionSidecar.from_dict({**raw, **override})
        result = dg.verify_decision_grant(
            sidecar=sidecar, request=request, reference=reference, now=data["now"], audit=mismatch_log
        )
        assert result.ok is False
        assert result.code == dg.DECISION_GRANT_INVALID
        assert result.reason == "sidecar_mismatch"
        assert mismatch_log.entries[-1].reason == "sidecar_mismatch"
    with pytest.raises(TypeError):
        dg.verify_decision_grant(
            sidecar=sidecar_for(token),
            request=request,
            reference=reference,
            now=data["now"],
            user_accepted=True,
        )
    assert not hasattr(dg, "create_decision_grant")
    assert not hasattr(dg, "DecisionSigningKey")
    assert not hasattr(dg, "sign")


def test_token_canonical_encoding_algorithm_and_expectations_are_enforced():
    data = fixture()
    request = parsed_request()
    reference = parsed_reference()
    token = valid_token()
    head, payload, signature = token.split(".")
    header = decode_segment(head)
    payload_text = decode_segment(payload)

    def rejected(candidate: str, reason: str, **kwargs):
        log = dg.DecisionAuditLog()
        result = dg.verify_decision_grant(
            sidecar=sidecar_with_grant(candidate),
            request=request,
            reference=reference,
            now=data["now"],
            audit=log,
            **kwargs,
        )
        assert result.ok is False
        assert result.code == dg.DECISION_GRANT_INVALID
        assert result.reason == reason
        assert log.entries[-1].reason == reason

    rejected("only.two", "malformed_token")
    rejected(head + "." + payload, "malformed_token")
    extra_header = encode_segment(
        json.dumps({**header, "jwk": data["publicJwk"]}, sort_keys=True, separators=(",", ":"))
    )
    rejected(extra_header + "." + payload + "." + signature, "invalid_segment")
    hs_header = encode_segment(
        json.dumps({**header, "alg": "HS256"}, sort_keys=True, separators=(",", ":"))
    )
    rejected(hs_header + "." + payload + "." + signature, "invalid_segment")
    raw_payload = base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)).decode("utf-8")
    duplicate = raw_payload.replace('{"aud":', '{"aud":"dsh.modeling.evaluation","aud":', 1)
    rejected(head + "." + encode_segment(duplicate) + "." + signature, "invalid_segment")
    spaced = raw_payload.replace(",", ", ", 1)
    rejected(head + "." + encode_segment(spaced) + "." + signature, "invalid_segment")
    short_sig = base64.urlsafe_b64encode(b"\x00" * 16).rstrip(b"=").decode("ascii")
    rejected(head + "." + payload + "." + short_sig, "bad_signature")
    rejected(head + "." + payload + "." + signature + "=", "bad_signature")
    valid_sidecar = sidecar_for(token)
    for kwargs in (
        {"expected_finding_id": "other-finding"},
        {"expected_rule_version": "other-rules"},
        {"expected_scope": "other-scope"},
        {"expected_geometry_sha256": "b" * 64},
    ):
        log = dg.DecisionAuditLog()
        result = dg.verify_decision_grant(
            sidecar=valid_sidecar,
            request=request,
            reference=reference,
            now=data["now"],
            audit=log,
            **kwargs,
        )
        assert result.ok is False
        assert result.reason == "expectation_mismatch"
        assert log.entries[-1].reason == "expectation_mismatch"
    accepted = dg.verify_decision_grant(
        sidecar=valid_sidecar,
        request=request,
        reference=reference,
        now=data["now"],
        expected_finding_id="test-finding",
        expected_rule_version="test-rules-1",
        expected_scope="test-delivery",
        expected_geometry_sha256=data["reference"]["geometry_sha256"],
    )
    assert accepted.ok is True
    boundary_log = dg.DecisionAuditLog()
    boundary = dg.verify_decision_grant(
        sidecar=valid_sidecar,
        request=request,
        reference=reference,
        now=data["expected"]["exp"],
        audit=boundary_log,
    )
    assert boundary.ok is False
    assert boundary.reason == "outside_validity"
    assert payload_text["v"] == 1


def test_exception_layer_preserves_open_cloth_finding_as_pending_not_pass():
    finding = make_finding(
        finding_id="f-open", code="evaluated-boundary-edges-present", rule_id="topology.open-boundary"
    )
    verdict = make_verdict((finding,), rule_id="topology.open-boundary")
    before = verdict.to_dict()
    digest = verdict.content_digest()
    declaration = make_declaration(finding, verdict)
    layer = ex.evaluate_exceptions(verdict, [declaration], geometry_sha256=GEOMETRY)
    assert layer.verdict_state is vd.VerdictState.FAIL
    assert layer.verdict_state is not vd.VerdictState.PASS
    assert layer.verdict_digest == digest
    assert layer.geometry_sha256 == GEOMETRY
    assert layer.findings == verdict.findings == (finding,)
    assert len(layer.exceptions) == 1
    bound = layer.exceptions[0]
    assert bound.declaration == declaration
    assert bound.state is vd.DeclarationState.DECLARED_PENDING
    assert bound.reason == "pending_confirmation"
    assert bound.finding == finding
    assert verdict.to_dict() == before
    assert verdict.content_digest() == digest
    assert ex.ExceptionDeclaration.from_dict(declaration.to_dict()) == declaration
    with pytest.raises(ev.EvaluationValidationError):
        ex.ExceptionDeclaration.from_dict({**declaration.to_dict(), "extra": 1})
    with pytest.raises(dataclasses.FrozenInstanceError):
        declaration.reason = "changed"
    with pytest.raises(dataclasses.FrozenInstanceError):
        layer.verdict_state = vd.VerdictState.PASS


def test_exception_declaration_goes_stale_on_fingerprint_revision_rule_or_locator_change():
    finding = make_finding(
        finding_id="f-open", code="evaluated-boundary-edges-present", rule_id="topology.open-boundary"
    )
    verdict = make_verdict((finding,), rule_id="topology.open-boundary")
    declaration = make_declaration(finding, verdict)

    def bound(candidate, geometry: str = GEOMETRY):
        layer = ex.evaluate_exceptions(verdict, [candidate], geometry_sha256=geometry)
        assert layer.verdict_state is vd.VerdictState.FAIL
        assert layer.findings == verdict.findings
        return layer.exceptions[0]

    fingerprint = bound(declaration, geometry="b" * 64)
    assert fingerprint.state is vd.DeclarationState.STALE
    assert fingerprint.reason == "fingerprint_changed"
    revision_changed = bound(
        dataclasses.replace(declaration, revisions=ev.RevisionVector([ev.ResourceRef(RID, "object", 2, 0)]))
    )
    assert revision_changed.state is vd.DeclarationState.STALE
    assert revision_changed.reason == "revision_changed"
    rule_changed = bound(
        dataclasses.replace(declaration, rule_version=ev.RulePackVersion("evaluation-rules", "v2", "b" * 64))
    )
    assert rule_changed.state is vd.DeclarationState.STALE
    assert rule_changed.reason == "rule_version_changed"
    locator_changed = bound(dataclasses.replace(declaration, locator=vd.Locator("region", {"edges": [9]})))
    assert locator_changed.state is vd.DeclarationState.STALE
    assert locator_changed.reason == "locator_changed"
    missing = bound(dataclasses.replace(declaration, finding_id="f-missing"))
    assert missing.state is vd.DeclarationState.UNMATCHED
    assert missing.reason == "finding_missing"
    assert missing.finding is None
    with pytest.raises(ev.EvaluationValidationError):
        ex.evaluate_exceptions(verdict, [declaration, declaration], geometry_sha256=GEOMETRY)


def test_delivery_policy_loads_approved_high_risk_v1_categories():
    policy = dp.load_delivery_policy()
    approved = json.loads(HIGH_RISK_FIXTURE.read_text(encoding="utf-8"))
    assert policy.rule_version == "high-risk-v1"
    assert policy.content_sha256 == ev.sha256_json(approved)
    assert policy.classification_sha256 == ev.sha256_json(approved["categories"])
    assert [category.id for category in policy.categories] == APPROVED_CATEGORY_IDS
    assert policy.category("non-finite-coordinates") is not None
    assert policy.category_for_code("non-finite-coordinates").id == "non-finite-coordinates"
    assert policy.category_for_code("evaluated-vertex-coordinate-non-finite").id == "non-finite-coordinates"
    assert (
        policy.category_for_code("evaluated-boundary-edges-present").id
        == "watertight-printability-promise-violated"
    )
    assert policy.category_for_code("unknown-code") is None


def test_non_high_risk_declaration_defers_intermediate_but_blocks_final():
    policy = dp.load_delivery_policy()
    finding = make_finding(
        finding_id="f-open", code="evaluated-boundary-edges-present", rule_id="topology.open-boundary"
    )
    verdict = make_verdict((finding,), rule_id="topology.open-boundary")
    before = verdict.to_dict()
    declaration = make_declaration(finding, verdict)
    requirements = dp.DeliveryRequirements()
    intermediate = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        declarations=[declaration],
        stage=dp.DeliveryStage.INTERMEDIATE,
        geometry_sha256=GEOMETRY,
    )
    assert intermediate.status is dp.DeliveryGateStatus.DEFERRED
    assert intermediate.verdict_state is vd.VerdictState.FAIL
    assert intermediate.verdict_digest == verdict.content_digest()
    assert len(intermediate.findings) == 1
    assessment = intermediate.findings[0]
    assert assessment.finding is finding
    assert assessment.risk is dp.FindingRisk.NOT_HIGH_RISK
    assert assessment.category_id == "watertight-printability-promise-violated"
    assert assessment.applicable is False
    assert assessment.exception is not None
    assert assessment.exception.state is vd.DeclarationState.DECLARED_PENDING
    assert assessment.deferred is True
    assert assessment.blocked is False
    assert "declaration-pending" in intermediate.reasons
    final = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        declarations=[declaration],
        stage=dp.DeliveryStage.FINAL,
        geometry_sha256=GEOMETRY,
    )
    assert final.status is dp.DeliveryGateStatus.BLOCKED
    assert final.verdict_state is vd.VerdictState.FAIL
    assert final.findings[0].blocked is True
    assert final.findings[0].deferred is False
    assert final.findings[0].finding is finding
    assert "declaration-pending" in final.reasons
    undeclared = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        stage=dp.DeliveryStage.INTERMEDIATE,
        geometry_sha256=GEOMETRY,
    )
    assert undeclared.status is dp.DeliveryGateStatus.BLOCKED
    assert "finding-unresolved" in undeclared.reasons
    committed = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=dp.DeliveryRequirements(requires_watertight_or_printable=True),
        declarations=[declaration],
        stage=dp.DeliveryStage.INTERMEDIATE,
        geometry_sha256=GEOMETRY,
    )
    assert committed.status is dp.DeliveryGateStatus.BLOCKED
    assert committed.findings[0].risk is dp.FindingRisk.HIGH_RISK
    assert committed.findings[0].applicable is True
    assert committed.findings[0].deferred is False
    assert committed.findings[0].blocked is True
    assert verdict.to_dict() == before


def test_high_risk_requires_available_source_and_valid_bound_grant_with_disclosure():
    policy = dp.load_delivery_policy()
    data = fixture()
    request = parsed_request()
    reference = parsed_reference()
    token = valid_token()
    finding = make_finding(finding_id="test-finding", code="non-finite-coordinates", rule_id="topology.non-finite")
    verdict = make_verdict((finding,), rule_id="topology.non-finite")
    before = verdict.to_dict()
    requirements = dp.DeliveryRequirements(scope="test-delivery")
    attempt = dp.DecisionAttempt(sidecar=sidecar_for(token), request=request, reference=reference, now=data["now"])
    unavailable = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        stage=dp.DeliveryStage.FINAL,
        geometry_sha256=GEOMETRY,
        decisions={"test-finding": attempt},
    )
    assert unavailable.status is dp.DeliveryGateStatus.BLOCKED
    assert unavailable.findings[0].risk is dp.FindingRisk.HIGH_RISK
    assert unavailable.findings[0].accepted is False
    assert "decision-source-unavailable" in unavailable.reasons
    source = dp.DecisionSourceCapability.available("web")
    missing = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        decision_source=source,
        stage=dp.DeliveryStage.FINAL,
        geometry_sha256=GEOMETRY,
    )
    assert missing.status is dp.DeliveryGateStatus.BLOCKED
    assert "decision-unavailable" in missing.reasons
    audit = dg.DecisionAuditLog()
    released = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        decision_source=source,
        stage=dp.DeliveryStage.FINAL,
        geometry_sha256=GEOMETRY,
        decisions={"test-finding": attempt},
        expected_rule_version="test-rules-1",
        audit=audit,
    )
    assert released.status is dp.DeliveryGateStatus.RELEASED
    assert released.verdict_state is vd.VerdictState.FAIL
    assert released.verdict_digest == verdict.content_digest()
    assessment = released.findings[0]
    assert assessment.finding is finding
    assert assessment.risk is dp.FindingRisk.HIGH_RISK
    assert assessment.accepted is True
    assert assessment.blocked is False
    assert assessment.acceptance is not None
    assert assessment.acceptance.decision_id == "test-decision"
    assert assessment.acceptance.scope == "test-delivery"
    assert assessment.acceptance.expires_at == data["reference"]["expires_at"]
    assert assessment.acceptance.result.ok is True
    assert assessment.acceptance.result.claims == dg.DecisionGrantClaims.from_dict(data["expected"])
    assert audit.entries[-1].outcome == "accepted"
    assert verdict.to_dict() == before
    wrong_rule = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        decision_source=source,
        stage=dp.DeliveryStage.FINAL,
        geometry_sha256=GEOMETRY,
        decisions={"test-finding": attempt},
    )
    assert wrong_rule.status is dp.DeliveryGateStatus.BLOCKED
    assert wrong_rule.findings[0].decision_reason == "expectation_mismatch"
    expired_token = next(sample["token"] for sample in data["samples"] if sample["id"] == "expired")
    expired_attempt = dp.DecisionAttempt(
        sidecar=sidecar_for(expired_token), request=request, reference=reference, now=data["now"]
    )
    expired_audit = dg.DecisionAuditLog()
    expired = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        decision_source=source,
        stage=dp.DeliveryStage.FINAL,
        geometry_sha256=GEOMETRY,
        decisions={"test-finding": expired_attempt},
        expected_rule_version="test-rules-1",
        audit=expired_audit,
    )
    assert expired.status is dp.DeliveryGateStatus.BLOCKED
    assert expired.findings[0].accepted is False
    assert expired.findings[0].decision_code == dg.DECISION_GRANT_INVALID
    assert expired.findings[0].decision_reason == "outside_validity"
    assert expired.findings[0].finding is finding
    assert expired_audit.entries[-1].outcome == "rejected"
    assert expired_audit.entries[-1].reason == "outside_validity"
    other_finding = make_finding(
        finding_id="other-finding", code="non-finite-coordinates", rule_id="topology.non-finite"
    )
    other_verdict = make_verdict((other_finding,), rule_id="topology.non-finite")
    other = dp.evaluate_delivery(
        other_verdict,
        policy=policy,
        requirements=requirements,
        decision_source=source,
        stage=dp.DeliveryStage.FINAL,
        geometry_sha256=GEOMETRY,
        decisions={"other-finding": attempt},
        expected_rule_version="test-rules-1",
    )
    assert other.status is dp.DeliveryGateStatus.BLOCKED
    assert other.findings[0].decision_reason == "expectation_mismatch"
    geometry = dp.evaluate_delivery(
        verdict,
        policy=policy,
        requirements=requirements,
        decision_source=source,
        stage=dp.DeliveryStage.FINAL,
        geometry_sha256="b" * 64,
        decisions={"test-finding": attempt},
        expected_rule_version="test-rules-1",
    )
    assert geometry.status is dp.DeliveryGateStatus.BLOCKED
    assert geometry.findings[0].decision_reason == "expectation_mismatch"


def test_degraded_coverage_and_unknown_findings_block_without_waiver():
    policy = dp.load_delivery_policy()
    degraded_verdict = make_verdict(
        (),
        observation_coverage=cov.Coverage.partial(["topology"], [cov.CoverageGap("shading", "missing-extractor")]),
    )
    for stage in (dp.DeliveryStage.INTERMEDIATE, dp.DeliveryStage.FINAL):
        decision = dp.evaluate_delivery(degraded_verdict, policy=policy, stage=stage, geometry_sha256=GEOMETRY)
        assert decision.status is dp.DeliveryGateStatus.BLOCKED
        assert decision.verdict_state is vd.VerdictState.DEGRADED
        assert decision.coverage_gaps == degraded_verdict.coverage.gaps
        assert "coverage-degraded" in decision.reasons
    unknown_finding = make_finding(finding_id="f-unknown", code="custom-unknown-code", rule_id="custom.rule")
    unknown_verdict = make_verdict((unknown_finding,), rule_id="custom.rule")
    declaration = make_declaration(unknown_finding, unknown_verdict)
    unknown = dp.evaluate_delivery(
        unknown_verdict,
        policy=policy,
        declarations=[declaration],
        decision_source=dp.DecisionSourceCapability.available("web"),
        stage=dp.DeliveryStage.INTERMEDIATE,
        geometry_sha256=GEOMETRY,
    )
    assert unknown.status is dp.DeliveryGateStatus.BLOCKED
    assert unknown.findings[0].risk is dp.FindingRisk.UNKNOWN
    assert unknown.findings[0].deferred is False
    assert unknown.findings[0].blocked is True
    assert unknown.findings[0].finding is unknown_finding
    assert unknown.findings[0].exception is not None
    assert unknown.findings[0].exception.state is vd.DeclarationState.DECLARED_PENDING
    assert "classification-unknown" in unknown.reasons
    with pytest.raises(TypeError):
        dp.evaluate_delivery(
            unknown_verdict,
            policy=policy,
            stage=dp.DeliveryStage.FINAL,
            geometry_sha256=GEOMETRY,
            user_accepted=True,
        )
    with pytest.raises(ev.EvaluationValidationError):
        dp.evaluate_delivery(
            unknown_verdict,
            policy=policy,
            stage=dp.DeliveryStage.FINAL,
            geometry_sha256=GEOMETRY,
            decisions={"f-unknown": {"sidecar": None}},
        )
    with pytest.raises(ev.EvaluationValidationError):
        dp.DecisionAttempt(
            sidecar={"grant": valid_token()},
            request=parsed_request(),
            reference=parsed_reference(),
            now=fixture()["now"],
        )


def test_delivery_policy_rejects_missing_or_unapproved_developer_approval(tmp_path):
    source_rules = ROOT / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json"
    source_high = ROOT / "tests" / "fixtures" / "modeling" / "high-risk-v1.json"

    def write_case(name, mutate_high):
        root = tmp_path / name
        fixture_dir = root / "tests" / "fixtures" / "modeling"
        fixture_dir.mkdir(parents=True)
        high = json.loads(source_high.read_text(encoding="utf-8"))
        mutate_high(high)
        (fixture_dir / "high-risk-v1.json").write_text(
            json.dumps(high, ensure_ascii=False, sort_keys=True, separators=(",", ":")), encoding="utf-8"
        )
        rules = json.loads(source_rules.read_text(encoding="utf-8"))
        rules["high_risk_policy"]["content_sha256"] = ev.sha256_json(high)
        rules["high_risk_policy"]["classification_sha256"] = ev.sha256_json(high["categories"])
        (fixture_dir / "evaluation-rules-v1.json").write_text(
            json.dumps(rules, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return root

    missing = write_case("missing-approval", lambda data: data.pop("approval"))
    with pytest.raises(ev.EvaluationValidationError) as missing_error:
        dp.load_delivery_policy(missing)
    assert missing_error.value.code == "approval-missing"
    pending = write_case("pending-approval", lambda data: data["approval"].__setitem__("state", "pending"))
    with pytest.raises(ev.EvaluationValidationError) as pending_error:
        dp.load_delivery_policy(pending)
    assert pending_error.value.code == "approval-missing"
    no_approver = write_case("missing-approver", lambda data: data["approval"].__setitem__("approved_by", " "))
    with pytest.raises(ev.EvaluationValidationError) as approver_error:
        dp.load_delivery_policy(no_approver)
    assert approver_error.value.code == "approval-missing"
    approved = write_case("approved-copy", lambda data: None)
    policy = dp.load_delivery_policy(approved)
    assert policy.rule_version == "high-risk-v1"
    assert [category.id for category in policy.categories] == [
        "non-finite-coordinates",
        "evaluation-unavailable",
        "watertight-printability-promise-violated",
        "inconsistent-solid-orientation",
        "unusable-evaluated-geometry",
    ]
