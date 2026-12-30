# -*- coding: utf-8 -*-
"""Deterministic assessment rules mapped onto the approved high-risk categories.

Observations stay factual; findings are emitted only for applicable approved categories.
Missing coverage, missing budget parameters and unimplemented domains remain degraded
gaps and can never turn into a clean pass.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping

from .coverage import Coverage, CoverageGap, CoverageStatus, fail, merge_coverages
from .delivery_policy import DeliveryPolicy, DeliveryRequirements
from .rulepacks import HighRiskCategory, RulePack
from .types import Observation, ObservationView, ResourceRef, thaw_json
from .verdict import Finding, Locator, RuleResult

__all__ = [
    "REQUIRED_COVERAGE",
    "REQUIRED_RULES",
    "RULE_BUDGET",
    "RULE_COUNTEREXAMPLE",
    "RULE_COVERAGE",
    "RULE_EVALUATED_VIEW",
    "RuleAssessment",
    "build_rule_assessment",
]

RULE_EVALUATED_VIEW = "evaluated-view-required"
RULE_COVERAGE = "coverage-required"
RULE_BUDGET = "hard-budget-limit"
RULE_COUNTEREXAMPLE = "explicit-counterexample-dominates"
REQUIRED_RULES = (RULE_EVALUATED_VIEW, RULE_COVERAGE, RULE_BUDGET, RULE_COUNTEREXAMPLE)
REQUIRED_COVERAGE = (
    "topology.core",
    "topology.advanced.valence",
    "topology.advanced.planarity",
    "topology.advanced.dihedral",
    "topology.advanced.non-manifold-neighborhood",
)
SUPPORTED_FACTS = frozenset(
    {
        "evaluated_vertex_coordinate_non_finite",
        "evaluated_stack_failed",
        "evaluated_boundary_edges_present",
        "evaluated_non_manifold_edges_present",
        "evaluated_closed_solid_winding_inconsistent",
        "evaluated_deliverable_empty",
        "evaluated_faces_all_zero_area",
    }
)
_AREA_EPS = 1e-12


@dataclass(frozen=True, slots=True)
class RuleAssessment:
    results: tuple[RuleResult, ...]
    findings: tuple[Finding, ...]


def _category_applicable(category: HighRiskCategory, requirements: DeliveryRequirements) -> bool:
    if category.requires_explicit_commitment:
        return requirements.requires_watertight_or_printable
    if category.id == "unusable-evaluated-geometry":
        return requirements.requires_nonempty_deliverable
    return requirements.requires_evaluated_geometry


def _observed_fact(
    fact: str,
    category: HighRiskCategory,
    core_data: Mapping[str, Any] | None,
    failure_data: Mapping[str, Any] | None,
    target: ResourceRef,
) -> tuple[str, dict[str, Any]] | None:
    cid = category.id
    if fact == "evaluated_stack_failed":
        if not failure_data or failure_data.get("failed") is not True:
            return None
        data = {"category_id": cid, "error_code": failure_data.get("error_code"), "target": target.to_dict()}
        return "evaluation", data
    if core_data is None:
        return None
    counts = core_data.get("counts") or {}
    if fact == "evaluated_vertex_coordinate_non_finite":
        items = core_data.get("non_finite_vertices") or []
        return ("vertex", {"category_id": cid, "vertices": list(items)}) if items else None
    if fact == "evaluated_boundary_edges_present":
        items = core_data.get("boundary_edges") or []
        return ("edge", {"category_id": cid, "edges": list(items)}) if items else None
    if fact == "evaluated_non_manifold_edges_present":
        items = core_data.get("non_manifold_edges") or []
        return ("edge", {"category_id": cid, "edges": list(items)}) if items else None
    if fact == "evaluated_closed_solid_winding_inconsistent":
        if not core_data.get("closed_solid_winding_inconsistent"):
            return None
        items = core_data.get("winding_inconsistent_edges") or []
        return "edge", {"category_id": cid, "edges": list(items)}
    if fact == "evaluated_deliverable_empty":
        if counts.get("vertices") != 0 and counts.get("faces") != 0:
            return None
        return "mesh", {"category_id": cid, "counts": dict(counts), "target": target.to_dict()}
    if fact == "evaluated_faces_all_zero_area":
        faces = counts.get("faces", 0)
        degenerate = core_data.get("degenerate_faces") or []
        if faces <= 0 or len(degenerate) != faces:
            return None
        if not all(float(item.get("area", 0.0)) <= _AREA_EPS for item in degenerate):
            return None
        data = {"category_id": cid, "counts": dict(counts), "faces": list(degenerate), "target": target.to_dict()}
        return "mesh", data
    return None


def _high_risk_findings(
    core: Observation | None,
    failure: Observation | None,
    policy: DeliveryPolicy,
    requirements: DeliveryRequirements,
    target: ResourceRef,
) -> tuple[tuple[Finding, ...], tuple[CoverageGap, ...]]:
    core_data = thaw_json(core.data) if core is not None else None
    failure_data = thaw_json(failure.data) if failure is not None else None
    findings: list[Finding] = []
    unknown: list[CoverageGap] = []
    for category in policy.categories:
        if not _category_applicable(category, requirements):
            continue
        for fact in category.facts:
            if fact not in SUPPORTED_FACTS:
                unknown.append(CoverageGap("high-risk", "unknown-fact", fact))
                continue
            observed = _observed_fact(fact, category, core_data, failure_data, target)
            if observed is None:
                continue
            kind, data = observed
            findings.append(
                Finding(
                    finding_id="%s:%s" % (category.id, fact),
                    rule_id=RULE_COUNTEREXAMPLE,
                    code=fact,
                    message="approved high-risk fact observed: " + fact,
                    locator=Locator(kind, data),
                )
            )
    findings.sort(key=lambda item: item.finding_id)
    return tuple(findings), tuple(unknown)


def _observations_coverage(observations: tuple[Observation, ...]) -> Coverage:
    return merge_coverages([observation.coverage for observation in observations])


def _evaluated_view_result(observations: tuple[Observation, ...], failure: Observation | None) -> RuleResult:
    if failure is not None:
        return RuleResult.degraded(RULE_EVALUATED_VIEW, coverage=failure.coverage)
    if not observations:
        gap = CoverageGap("observation.evaluated", "evaluated-view-required", "evaluated observation is required")
        return RuleResult.degraded(RULE_EVALUATED_VIEW, coverage=Coverage.unavailable([gap]))
    core = observations[0]
    if core.view is ObservationView.EVALUATED and "topology.core" in core.coverage.covered:
        return RuleResult.passed(RULE_EVALUATED_VIEW, coverage=Coverage.complete(["observation.evaluated"]))
    gap = CoverageGap("observation.evaluated", "evaluated-view-required", "evaluated observation is required")
    return RuleResult.degraded(RULE_EVALUATED_VIEW, coverage=Coverage.unavailable([gap]))


def _coverage_required_result(
    observations: tuple[Observation, ...],
    failure: Observation | None,
    unknown_gaps: tuple[CoverageGap, ...],
) -> RuleResult:
    if failure is not None:
        return RuleResult.degraded(RULE_COVERAGE, coverage=failure.coverage)
    merged = _observations_coverage(observations)
    covered = sorted(merged.covered)
    missing = [domain for domain in REQUIRED_COVERAGE if domain not in merged.covered]
    gaps = list(unknown_gaps)
    gaps.extend(CoverageGap(domain, "required-coverage-missing", "required coverage domain is missing") for domain in missing)
    if not gaps and covered:
        return RuleResult.passed(RULE_COVERAGE, coverage=Coverage.complete(covered))
    if not gaps:
        gaps.append(CoverageGap("topology.core", "required-coverage-missing", "required coverage domain is missing"))
    if covered:
        return RuleResult.degraded(RULE_COVERAGE, coverage=Coverage.partial(covered, gaps))
    return RuleResult.degraded(RULE_COVERAGE, coverage=Coverage.unavailable(gaps))


def _budget_result() -> RuleResult:
    gap = CoverageGap(
        "budget",
        "budget-requirement-missing",
        "no explicit hard budget limit, metric and unit were provided",
    )
    return RuleResult.degraded(RULE_BUDGET, coverage=Coverage.unavailable([gap]))


def _counterexample_result(
    findings: tuple[Finding, ...],
    observations: tuple[Observation, ...],
    failure: Observation | None,
) -> RuleResult:
    coverage = failure.coverage if failure is not None else _observations_coverage(observations)
    if findings:
        return RuleResult.failed(RULE_COUNTEREXAMPLE, findings, coverage=coverage)
    if coverage.status is CoverageStatus.COMPLETE:
        return RuleResult.passed(RULE_COUNTEREXAMPLE, coverage=coverage)
    return RuleResult.degraded(RULE_COUNTEREXAMPLE, coverage=coverage)


def build_rule_assessment(
    pack: RulePack,
    policy: DeliveryPolicy,
    observations: tuple[Observation, ...],
    *,
    requirements: DeliveryRequirements,
    target: ResourceRef,
    failure: Observation | None = None,
) -> RuleAssessment:
    available = {rule.id for rule in pack.rules}
    if any(rule_id not in available for rule_id in REQUIRED_RULES):
        fail("missing-rule", "rule_pack", "approved rule pack is missing a required deterministic rule")
    core = observations[0] if failure is None and observations else None
    findings, unknown_gaps = _high_risk_findings(core, failure, policy, requirements, target)
    results = (
        _evaluated_view_result(observations, failure),
        _coverage_required_result(observations, failure, unknown_gaps),
        _budget_result(),
        _counterexample_result(findings, observations, failure),
    )
    return RuleAssessment(results=results, findings=findings)
