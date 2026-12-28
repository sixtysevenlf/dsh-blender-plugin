# -*- coding: utf-8 -*-
"""Build 6.9 evidence bundles for an assessment result without accepting forged inputs."""

from __future__ import annotations

from . import evidence as evidence_module
from .exceptions import ExceptionLayer
from .rulepacks import RulePack
from .types import Observation
from .verdict import Verdict

__all__ = ["build_evidence_bundles"]


def build_evidence_bundles(
    pack: RulePack,
    observations: tuple[Observation, ...],
    verdict: Verdict,
    layer: ExceptionLayer,
    *,
    prefix: str,
    acceptance_version: int,
) -> tuple[tuple[evidence_module.EvaluationEvidenceBundle, ...], evidence_module.EvaluationEvidenceBundle, evidence_module.EvaluationEvidenceBundle]:
    observation_bundles = tuple(
        evidence_module.observation_evidence(
            observation,
            pack.version,
            evidence_id=observation.observation_id,
            acceptance_version=acceptance_version,
        )
        for observation in observations
    )
    verdict_bundle = evidence_module.verdict_evidence(
        verdict,
        evidence_id=prefix + "-verdict",
        acceptance_version=acceptance_version,
    )
    exceptions_bundle = evidence_module.exceptions_evidence(
        layer,
        verdict,
        evidence_id=prefix + "-exceptions",
        acceptance_version=acceptance_version,
    )
    return observation_bundles, verdict_bundle, exceptions_bundle
