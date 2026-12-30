# -*- coding: utf-8 -*-
"""Immutable assessment result: bound 6.9 bundles plus host-consumable metadata."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from .coverage import fail
from .delivery_policy import DeliveryDecision, DeliveryRequirements
from .evidence import EvaluationEvidenceBundle
from .exceptions import ExceptionLayer
from .types import Observation, ResourceRef, RulePackVersion, require_int
from .verdict import Verdict

__all__ = ["ASSESSMENT_VERSION", "AssessmentResult"]

ASSESSMENT_VERSION = 1


def _finding_rows(decision: DeliveryDecision) -> list[dict[str, Any]]:
    return [
        {
            "finding_id": item.finding.finding_id,
            "code": item.finding.code,
            "message": item.finding.message,
            "locator": item.finding.locator.to_dict(),
            "category_id": item.category_id,
            "risk": item.risk.value,
            "applicable": item.applicable,
            "blocked": item.blocked,
            "deferred": item.deferred,
            "accepted": item.accepted,
            "reasons": list(item.reasons),
        }
        for item in decision.findings
    ]


@dataclass(frozen=True, slots=True)
class AssessmentResult:
    target: ResourceRef
    requirements: DeliveryRequirements
    acceptance_version: int
    rule_pack: RulePackVersion
    high_risk_version: str
    high_risk_content_sha256: str
    high_risk_classification_sha256: str
    observations: tuple[Observation, ...]
    verdict: Verdict
    exception_layer: ExceptionLayer
    observation_bundles: tuple[EvaluationEvidenceBundle, ...]
    verdict_bundle: EvaluationEvidenceBundle
    exceptions_bundle: EvaluationEvidenceBundle
    delivery_decision: DeliveryDecision

    def __post_init__(self) -> None:
        if not isinstance(self.target, ResourceRef):
            fail("invalid-type", "assessment.target", "expected ResourceRef")
        if not isinstance(self.requirements, DeliveryRequirements):
            fail("invalid-type", "assessment.requirements", "expected DeliveryRequirements")
        require_int(self.acceptance_version, "assessment.acceptance_version", 1)
        if not isinstance(self.rule_pack, RulePackVersion):
            fail("invalid-type", "assessment.rule_pack", "expected RulePackVersion")
        if not isinstance(self.verdict, Verdict):
            fail("invalid-type", "assessment.verdict", "expected Verdict")
        if not isinstance(self.exception_layer, ExceptionLayer):
            fail("invalid-type", "assessment.exception_layer", "expected ExceptionLayer")
        if not isinstance(self.delivery_decision, DeliveryDecision):
            fail("invalid-type", "assessment.delivery_decision", "expected DeliveryDecision")
        if not self.observations:
            fail("invalid-value", "assessment.observations", "at least one observation is required")
        if not all(isinstance(item, Observation) for item in self.observations):
            fail("invalid-type", "assessment.observations", "expected Observation items")
        if not all(isinstance(item, EvaluationEvidenceBundle) for item in self.observation_bundles):
            fail("invalid-type", "assessment.observation_bundles", "expected evidence bundles")
        if not isinstance(self.verdict_bundle, EvaluationEvidenceBundle) or self.verdict_bundle.role != "verdict":
            fail("invalid-type", "assessment.verdict_bundle", "expected verdict evidence bundle")
        if not isinstance(self.exceptions_bundle, EvaluationEvidenceBundle) or self.exceptions_bundle.role != "exceptions":
            fail("invalid-type", "assessment.exceptions_bundle", "expected exceptions evidence bundle")
        if len(self.observation_bundles) != len(self.observations):
            fail("invalid-value", "assessment.observation_bundles", "observation bundles must match observations")
        if any(bundle.role != "observation" for bundle in self.observation_bundles):
            fail("invalid-value", "assessment.observation_bundles", "expected observation role bundles")
        if tuple(bundle.evidence_id for bundle in self.observation_bundles) != tuple(
            observation.observation_id for observation in self.observations
        ):
            fail("invalid-value", "assessment.observation_bundles", "observation evidence ids must match observations")
        if self.exception_layer.verdict_digest != self.verdict.content_digest():
            fail("invalid-value", "assessment.exception_layer", "exception layer must bind the verdict digest")
        if self.delivery_decision.verdict_digest != self.verdict.content_digest():
            fail("invalid-value", "assessment.delivery_decision", "delivery decision must bind the verdict digest")
        if self.delivery_decision.exceptions != self.exception_layer:
            fail("invalid-value", "assessment.delivery_decision", "delivery decision must reuse the exception layer")

    @property
    def bundles(self) -> tuple[EvaluationEvidenceBundle, ...]:
        return (*self.observation_bundles, self.verdict_bundle, self.exceptions_bundle)

    def to_ledger_bundles(self) -> tuple[dict[str, Any], ...]:
        return tuple(bundle.to_dict() for bundle in self.bundles)

    def to_metadata(self) -> dict[str, Any]:
        decision = self.delivery_decision
        return {
            "assessment_version": ASSESSMENT_VERSION,
            "target": self.target.to_dict(),
            "acceptance_version": self.acceptance_version,
            "requirements": {
                "requires_evaluated_geometry": self.requirements.requires_evaluated_geometry,
                "requires_watertight_or_printable": self.requirements.requires_watertight_or_printable,
                "requires_nonempty_deliverable": self.requirements.requires_nonempty_deliverable,
                "scope": self.requirements.scope,
            },
            "rule_pack": self.rule_pack.to_dict(),
            "high_risk_policy": {
                "rule_version": self.high_risk_version,
                "content_sha256": self.high_risk_content_sha256,
                "classification_sha256": self.high_risk_classification_sha256,
            },
            "verdict": {
                "state": self.verdict.state.value,
                "digest": self.verdict.content_digest(),
                "coverage": self.verdict.coverage.to_dict(),
                "finding_ids": [finding.finding_id for finding in self.verdict.findings],
            },
            "delivery": {
                "status": decision.status.value,
                "stage": decision.stage.value,
                "verdict_state": decision.verdict_state.value,
                "verdict_digest": decision.verdict_digest,
                "reasons": list(decision.reasons),
                "decision_source": {
                    "status": decision.decision_source.status.value,
                    "target": decision.decision_source.target,
                    "reason": decision.decision_source.reason,
                },
                "findings": _finding_rows(decision),
            },
            "evidence": {
                "observations": [
                    {
                        "evidence_id": observation.observation_id,
                        "digest": observation.digest,
                        "extractor": observation.extractor.to_dict(),
                        "coverage": observation.coverage.status.value,
                    }
                    for observation in self.observations
                ],
                "verdict": {
                    "evidence_id": self.verdict_bundle.evidence_id,
                    "digest": self.verdict_bundle.digest,
                },
                "exceptions": {
                    "evidence_id": self.exceptions_bundle.evidence_id,
                    "digest": self.exceptions_bundle.digest,
                },
            },
            "uncovered_domains": sorted({gap.domain for gap in self.verdict.coverage.gaps}),
            "coverage_gaps": [gap.to_dict() for gap in self.verdict.coverage.gaps],
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "metadata": self.to_metadata(),
            "bundles": [bundle.to_dict() for bundle in self.bundles],
        }
