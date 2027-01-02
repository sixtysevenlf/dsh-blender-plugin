# -*- coding: utf-8 -*-
"""Read-only assessment of a live resource into bound 6.9 evidence and metadata.

The only inputs are a resolved stable resource reference, explicit delivery requirements,
a trusted acceptance version and an optional evidence prefix. Rules always come from the
pinned approved policy loader; no caller-supplied verdict, pass flag, rule pack or policy
override is accepted. Evaluation failures and uncovered domains remain fail-closed.
"""

from __future__ import annotations

from typing import Any, Mapping

from .. import dependencies, observe as observe_module, resources
from . import assessment_evidence, assessment_policy, assessment_rules, topology, topology_advanced
from .assessment_result import ASSESSMENT_VERSION, AssessmentResult
from .coverage import Coverage, CoverageGap, fail, opaque_id
from .decision_context import EvaluationContext
from .delivery_policy import DeliveryRequirements, DeliveryStage, evaluate_delivery
from .types import (
    ExtractorVersion,
    Observation,
    ObservationView,
    ResourceRef,
    RevisionVector,
    require_int,
    require_sha256,
    sha256_json,
    thaw_json,
)
from .verdict import judge

__all__ = ["ASSESSMENT_VERSION", "FAILURE_EXTRACTOR", "AssessmentResult", "assess_resource"]

FAILURE_EXTRACTOR = ExtractorVersion("assessment-observe", "1")


def _normalize_ref(ref: Any) -> ResourceRef:
    if isinstance(ref, ResourceRef):
        target = ref
    elif isinstance(ref, Mapping):
        target = ResourceRef.from_dict(dict(ref))
    else:
        fail("invalid-type", "ref", "expected ResourceRef or mapping")
    try:
        resources.validate_ref(target.to_dict())
    except resources.ModelingError:
        fail("invalid-value", "ref", "invalid resource reference")
    return target


def _evidence_prefix(target: ResourceRef, digest: str, acceptance_version: int, prefix: str | None) -> str:
    if prefix is not None:
        return opaque_id(prefix, "evidence_prefix")
    return "assessment-%s-%s-a%d" % (target.id, digest[:12], acceptance_version)


def _revision_vector_from_map(value: Any) -> RevisionVector | None:
    if not isinstance(value, Mapping):
        return None
    entries: list[ResourceRef] = []
    for key, item in value.items():
        if not isinstance(key, str) or not isinstance(item, Mapping):
            continue
        if item.get("status", "live") != "live":
            continue
        try:
            entries.append(ResourceRef(key, item["kind"], item["revision"], item.get("generation", 0)))
        except Exception:
            continue
    if not entries:
        return None
    try:
        return RevisionVector(tuple(entries))
    except Exception:
        return None


def _failure_revisions(target: ResourceRef, scene: Any) -> tuple[RevisionVector, CoverageGap | None]:
    try:
        resolved = resources.resolve(target.to_dict(), scene=scene, check_revision=True)
        vector = dependencies.dependency_vector(resolved.ref, scene=scene)
        revisions = _revision_vector_from_map(vector)
    except Exception:
        revisions = None
    if revisions is not None and revisions.get(target.id) == target:
        return revisions, None
    if revisions is not None and revisions.get(target.id) is None:
        try:
            return RevisionVector((*revisions.entries, target)), None
        except Exception:
            pass
    gap = CoverageGap("dependencies", "dependency-unavailable", "live dependency revisions are unavailable")
    return RevisionVector((target,)), gap


def _failure_coverage(error_code: str, details: Mapping[str, Any]) -> tuple[tuple[CoverageGap, ...], Any]:
    gaps = [CoverageGap("evaluation", "evaluated-stack-failed", error_code)]
    raw_coverage = details.get("coverage") if isinstance(details, Mapping) else None
    if isinstance(raw_coverage, Mapping):
        unknown = raw_coverage.get("unknown")
        if isinstance(unknown, (list, tuple)):
            for reason in unknown:
                text = str(reason)
                if text:
                    gaps.append(CoverageGap("evaluation", "evaluated-stack-failed", text))
    gaps.append(CoverageGap("topology.core", "evaluation-unavailable", error_code))
    unique: dict[tuple[str, str, str], CoverageGap] = {}
    for gap in gaps:
        unique[(gap.domain, gap.reason, gap.detail)] = gap
    return tuple(unique.values()), raw_coverage


def _failure_observation(
    target: ResourceRef,
    error: Exception,
    *,
    scene: Any,
    acceptance_version: int,
    evidence_prefix: str | None,
) -> Observation:
    code = getattr(error, "code", None)
    if not isinstance(code, str) or not code:
        code = "evaluation-failed"
    details = getattr(error, "details", None)
    details = details if isinstance(details, Mapping) else {}
    coverage_gaps, raw_coverage = _failure_coverage(code, details)
    revisions, dependency_gap = _failure_revisions(target, scene)
    if dependency_gap is not None:
        coverage_gaps = (*coverage_gaps, dependency_gap)
    coverage = Coverage.unavailable(coverage_gaps)
    message = (str(error) or code).splitlines()[0][:240]
    data = {
        "failed": True,
        "error_code": code,
        "error_message": message,
        "target": target.to_dict(),
        "coverage": thaw_json(raw_coverage) if raw_coverage is not None else None,
    }
    digest = sha256_json(
        {
            "target": target.to_dict(),
            "error_code": code,
            "error_message": message,
            "revisions": revisions.to_dict(),
            "coverage": coverage.to_dict(),
        }
    )
    prefix = _evidence_prefix(target, digest, acceptance_version, evidence_prefix)
    return Observation(
        observation_id=prefix + "-obs-failed",
        target=target,
        view=ObservationView.EVALUATED,
        revisions=revisions,
        digest=digest,
        extractor=FAILURE_EXTRACTOR,
        coverage=coverage,
        data=data,
    )


def _observe_geometry(
    target: ResourceRef,
    scene: Any,
    acceptance_version: int,
    evidence_prefix: str | None,
) -> tuple[tuple[Observation, ...], Observation | None, str]:
    try:
        raw = observe_module.observe(target.to_dict(), "evaluated", scene=scene)
    except (resources.ModelingError, RuntimeError) as error:
        failure = _failure_observation(
            target,
            error,
            scene=scene,
            acceptance_version=acceptance_version,
            evidence_prefix=evidence_prefix,
        )
        prefix = _evidence_prefix(target, failure.digest, acceptance_version, evidence_prefix)
        return (failure,), failure, prefix
    if not isinstance(raw, Mapping):
        fail("invalid-type", "observe", "expected observation object")
    raw_digest = require_sha256(raw.get("digest"), "observe.digest")
    prefix = _evidence_prefix(target, raw_digest, acceptance_version, evidence_prefix)
    core = topology.topology_observation(raw, observation_id=prefix + "-obs-core")
    advanced = topology_advanced.advanced_observation(core, observation_id=prefix + "-obs-advanced")
    if core.target != target:
        fail("invalid-value", "observe.target", "observation target differs from requested resource")
    return (core, advanced), None, prefix


def assess_resource(
    ref: Any,
    *,
    requirements: DeliveryRequirements | None = None,
    acceptance_version: int = 1,
    scene: Any | None = None,
    evidence_prefix: str | None = None,
) -> AssessmentResult:
    """Assess a live resource without any caller-controlled exception or grant input."""
    return _assess_resource(
        ref, requirements=requirements, acceptance_version=acceptance_version,
        scene=scene, evidence_prefix=evidence_prefix, evaluation_context=None,
    )


def _assess_resource(
    ref: Any,
    *,
    requirements: DeliveryRequirements | None,
    acceptance_version: int,
    scene: Any | None,
    evidence_prefix: str | None,
    evaluation_context: EvaluationContext | None,
) -> AssessmentResult:
    """Only the supervised dispatcher supplies a bound evaluation context."""
    target = _normalize_ref(ref)
    active_requirements = requirements if requirements is not None else DeliveryRequirements()
    if not isinstance(active_requirements, DeliveryRequirements):
        fail("invalid-type", "requirements", "expected DeliveryRequirements")
    if evaluation_context is not None and not isinstance(evaluation_context, EvaluationContext):
        fail("invalid-type", "evaluation_context", "expected protected evaluation context")
    version = require_int(acceptance_version, "acceptance_version", 1)
    if evidence_prefix is not None:
        opaque_id(evidence_prefix, "evidence_prefix")
    pack, policy = assessment_policy.load_assessment_policy()
    observations, failure, prefix = _observe_geometry(target, scene, version, evidence_prefix)
    rule_assessment = assessment_rules.build_rule_assessment(
        pack,
        policy,
        observations,
        requirements=active_requirements,
        target=target,
        failure=failure,
    )
    verdict = judge(
        rule_pack=pack.version,
        observations=observations,
        results=rule_assessment.results,
        required_rules=assessment_rules.REQUIRED_RULES,
        required_coverage=assessment_rules.REQUIRED_COVERAGE,
    )
    geometry_sha = observations[0].digest
    decision = evaluate_delivery(
        verdict,
        geometry_sha256=geometry_sha,
        policy=policy,
        requirements=active_requirements,
        declarations=(),
        stage=DeliveryStage.FINAL,
        decision_source=evaluation_context.source if evaluation_context else None,
        decisions=evaluation_context.for_findings({row.finding_id for row in verdict.findings})
        if evaluation_context else None,
        audit=evaluation_context.audit if evaluation_context else None,
    )
    layer = decision.exceptions
    observation_bundles, verdict_bundle, exceptions_bundle = assessment_evidence.build_evidence_bundles(
        pack,
        observations,
        verdict,
        layer,
        prefix=prefix,
        acceptance_version=version,
    )
    return AssessmentResult(
        target=target,
        requirements=active_requirements,
        acceptance_version=version,
        rule_pack=pack.version,
        high_risk_version=pack.high_risk.rule_version,
        high_risk_content_sha256=pack.high_risk.content_sha256,
        high_risk_classification_sha256=pack.high_risk.classification_sha256,
        observations=observations,
        verdict=verdict,
        exception_layer=layer,
        observation_bundles=observation_bundles,
        verdict_bundle=verdict_bundle,
        exceptions_bundle=exceptions_bundle,
        delivery_decision=decision,
    )
