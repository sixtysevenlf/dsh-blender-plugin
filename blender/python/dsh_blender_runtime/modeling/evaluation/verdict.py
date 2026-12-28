# -*- coding: utf-8 -*-
"""建模评估的判定纯类型：finding、规则结果、三态 verdict 与例外叠加层。

判定只解释观察事实，不修改 Observation。聚合规则固定：
- 任一规则有可观察反例（finding）即 fail，覆盖不足不能压过反例；
- 否则缺必需规则／必需覆盖、规则 degraded 或任一覆盖缺口即 degraded 并列出缺口；
- 只有全部必需规则 pass、覆盖完整且所有必需域被覆盖才 pass。
degraded 永不当作 pass；例外声明只作为独立叠加层展示，不改写原 finding、
原 verdict、资源修订或规则版本。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Any, Iterable, Mapping

from .coverage import (
    Coverage,
    CoverageGap,
    CoverageStatus,
    EvaluationValidationError,
    fail,
    merge_coverages,
    opaque_id,
    require_object,
    require_sequence,
)
from .types import (
    EvidenceRef,
    ExtractorVersion,
    Observation,
    RevisionVector,
    RulePackVersion,
    freeze_json,
    merge_revision_vectors,
    require_enum,
    require_sha256,
    require_str,
    sha256_json,
    thaw_json,
)

__all__ = [
    "BoundDeclaration",
    "DeclarationState",
    "EvaluationValidationError",
    "ExceptionOverlay",
    "Finding",
    "FindingDeclaration",
    "Locator",
    "RuleResult",
    "Verdict",
    "VerdictState",
    "judge",
    "overlay_declarations",
]


class VerdictState(str, Enum):
    PASS = "pass"
    FAIL = "fail"
    DEGRADED = "degraded"


@dataclass(frozen=True, slots=True)
class Locator:
    """可定位信息的稳定形状：kind + 冻结 JSON 数据（面／边／区域／选择器等）。"""

    kind: str
    data: Mapping[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        object.__setattr__(self, "kind", opaque_id(self.kind, "locator.kind"))
        if not isinstance(self.data, Mapping):
            fail("invalid-type", "locator.data", "expected JSON object")
        object.__setattr__(self, "data", freeze_json(self.data, "locator.data"))

    def to_dict(self) -> dict[str, Any]:
        return {"kind": self.kind, "data": thaw_json(self.data)}

    @classmethod
    def from_dict(cls, value: Any) -> "Locator":
        obj = require_object(value, "locator", ("kind", "data"))
        return cls(obj["kind"], obj["data"])


@dataclass(frozen=True, slots=True)
class Finding:
    """规则给出的明确缺陷／反例；保留稳定标识与可复查位置，不携带豁免。"""

    finding_id: str
    rule_id: str
    code: str
    message: str
    locator: Locator

    def __post_init__(self) -> None:
        object.__setattr__(self, "finding_id", opaque_id(self.finding_id, "finding.finding_id"))
        object.__setattr__(self, "rule_id", opaque_id(self.rule_id, "finding.rule_id"))
        object.__setattr__(self, "code", opaque_id(self.code, "finding.code"))
        object.__setattr__(self, "message", require_str(self.message, "finding.message", non_empty=True))
        if not isinstance(self.locator, Locator):
            fail("invalid-type", "finding.locator", "expected Locator")

    def to_dict(self) -> dict[str, Any]:
        return {
            "finding_id": self.finding_id,
            "rule_id": self.rule_id,
            "code": self.code,
            "message": self.message,
            "locator": self.locator.to_dict(),
        }

    @classmethod
    def from_dict(cls, value: Any) -> "Finding":
        obj = require_object(value, "finding", ("finding_id", "rule_id", "code", "message", "locator"))
        return cls(
            obj["finding_id"],
            obj["rule_id"],
            obj["code"],
            obj["message"],
            Locator.from_dict(obj["locator"]),
        )


@dataclass(frozen=True, slots=True)
class RuleResult:
    """单条规则的判定；outcome 与 findings/coverage 的闭合不变量在此强制。"""

    rule_id: str
    outcome: VerdictState
    coverage: Coverage
    findings: tuple[Finding, ...] = ()

    def __post_init__(self) -> None:
        rule_id = opaque_id(self.rule_id, "rule_result.rule_id")
        outcome = require_enum(self.outcome, VerdictState, "rule_result.outcome")
        if not isinstance(self.coverage, Coverage):
            fail("invalid-type", "rule_result.coverage", "expected Coverage")
        raw_findings = require_sequence(self.findings, "rule_result.findings")
        findings_list: list[Finding] = []
        seen: set[str] = set()
        for index, finding in enumerate(raw_findings):
            if not isinstance(finding, Finding):
                fail("invalid-type", "rule_result.findings[%d]" % index, "expected Finding")
            if finding.rule_id != rule_id:
                fail("invalid-value", "rule_result.findings[%d]" % index, "finding belongs to another rule")
            if finding.finding_id in seen:
                fail("duplicate-item", "rule_result.findings", "duplicate finding id " + finding.finding_id)
            seen.add(finding.finding_id)
            findings_list.append(finding)
        findings = tuple(sorted(findings_list, key=lambda finding: finding.finding_id))
        if outcome is VerdictState.PASS:
            if findings:
                fail("invalid-value", "rule_result.findings", "pass result cannot carry findings")
            if self.coverage.status is not CoverageStatus.COMPLETE:
                fail("invalid-value", "rule_result.coverage", "pass result requires complete coverage")
        elif outcome is VerdictState.FAIL:
            if not findings:
                fail("invalid-value", "rule_result.findings", "fail result requires at least one finding")
        else:
            if findings:
                fail("invalid-value", "rule_result.findings", "degraded result cannot carry fail findings")
            if self.coverage.status is CoverageStatus.COMPLETE:
                fail("invalid-value", "rule_result.coverage", "degraded result requires at least one coverage gap")
        object.__setattr__(self, "rule_id", rule_id)
        object.__setattr__(self, "outcome", outcome)
        object.__setattr__(self, "findings", findings)

    @classmethod
    def passed(cls, rule_id: str, *, coverage: Coverage) -> "RuleResult":
        return cls(rule_id, VerdictState.PASS, coverage, ())

    @classmethod
    def failed(cls, rule_id: str, findings: Iterable[Finding], *, coverage: Coverage) -> "RuleResult":
        return cls(rule_id, VerdictState.FAIL, coverage, tuple(findings))

    @classmethod
    def degraded(cls, rule_id: str, *, coverage: Coverage) -> "RuleResult":
        return cls(rule_id, VerdictState.DEGRADED, coverage, ())

    def to_dict(self) -> dict[str, Any]:
        return {
            "rule_id": self.rule_id,
            "outcome": self.outcome.value,
            "coverage": self.coverage.to_dict(),
            "findings": [finding.to_dict() for finding in self.findings],
        }

    @classmethod
    def from_dict(cls, value: Any) -> "RuleResult":
        obj = require_object(value, "rule_result", ("rule_id", "outcome", "coverage", "findings"))
        findings = tuple(
            Finding.from_dict(item) for item in require_sequence(obj["findings"], "rule_result.findings")
        )
        return cls(obj["rule_id"], obj["outcome"], Coverage.from_dict(obj["coverage"]), findings)


@dataclass(frozen=True, slots=True)
class Verdict:
    """三态判定及其规则／提取器版本、资源修订、覆盖与证据引用。"""

    state: VerdictState
    rule_version: RulePackVersion
    extractor_versions: tuple[ExtractorVersion, ...]
    revisions: RevisionVector
    coverage: Coverage
    results: tuple[RuleResult, ...]
    findings: tuple[Finding, ...]
    evidence: tuple[EvidenceRef, ...]
    required_rules: tuple[str, ...]
    required_coverage: tuple[str, ...]

    def __post_init__(self) -> None:
        state = require_enum(self.state, VerdictState, "verdict.state")
        if not isinstance(self.rule_version, RulePackVersion):
            fail("invalid-type", "verdict.rule_version", "expected RulePackVersion")
        raw_extractors = require_sequence(self.extractor_versions, "verdict.extractor_versions")
        if not raw_extractors:
            fail("invalid-value", "verdict.extractor_versions", "at least one extractor version is required")
        extractor_map: dict[tuple[str, str], ExtractorVersion] = {}
        for index, item in enumerate(raw_extractors):
            if not isinstance(item, ExtractorVersion):
                fail("invalid-type", "verdict.extractor_versions[%d]" % index, "expected ExtractorVersion")
            key = (item.extractor_id, item.version)
            if key in extractor_map:
                fail("duplicate-item", "verdict.extractor_versions", "duplicate extractor version")
            extractor_map[key] = item
        extractor_versions = tuple(extractor_map[key] for key in sorted(extractor_map))
        if not isinstance(self.revisions, RevisionVector):
            fail("invalid-type", "verdict.revisions", "expected RevisionVector")
        if not isinstance(self.coverage, Coverage):
            fail("invalid-type", "verdict.coverage", "expected Coverage")
        raw_results = require_sequence(self.results, "verdict.results")
        result_map: dict[str, RuleResult] = {}
        for index, result in enumerate(raw_results):
            if not isinstance(result, RuleResult):
                fail("invalid-type", "verdict.results[%d]" % index, "expected RuleResult")
            if result.rule_id in result_map:
                fail("duplicate-item", "verdict.results", "duplicate rule id " + result.rule_id)
            result_map[result.rule_id] = result
        results = tuple(result_map[key] for key in sorted(result_map))
        raw_findings = require_sequence(self.findings, "verdict.findings")
        findings_list: list[Finding] = []
        seen_findings: set[str] = set()
        for index, finding in enumerate(raw_findings):
            if not isinstance(finding, Finding):
                fail("invalid-type", "verdict.findings[%d]" % index, "expected Finding")
            if finding.finding_id in seen_findings:
                fail("duplicate-item", "verdict.findings", "duplicate finding id " + finding.finding_id)
            seen_findings.add(finding.finding_id)
            findings_list.append(finding)
        findings = tuple(sorted(findings_list, key=lambda finding: finding.finding_id))
        union_findings = [finding for result in results for finding in result.findings]
        union_ids = [finding.finding_id for finding in union_findings]
        if len(set(union_ids)) != len(union_ids):
            fail("duplicate-item", "verdict.findings", "duplicate finding id across rules")
        expected_findings = tuple(sorted(union_findings, key=lambda finding: finding.finding_id))
        if findings != expected_findings:
            fail("invalid-value", "verdict.findings", "findings must equal the union of failing rule findings")
        raw_evidence = require_sequence(self.evidence, "verdict.evidence")
        if not raw_evidence:
            fail("invalid-value", "verdict.evidence", "at least one evidence reference is required")
        evidence_list: list[EvidenceRef] = []
        seen_evidence: set[str] = set()
        for index, ref in enumerate(raw_evidence):
            if not isinstance(ref, EvidenceRef):
                fail("invalid-type", "verdict.evidence[%d]" % index, "expected EvidenceRef")
            if ref.evidence_id in seen_evidence:
                fail("duplicate-item", "verdict.evidence", "duplicate evidence id " + ref.evidence_id)
            if ref.rule_version != self.rule_version:
                fail("invalid-value", "verdict.evidence[%d]" % index, "evidence rule version must match verdict")
            for entry in ref.revisions.entries:
                if self.revisions.get(entry.id) != entry:
                    fail("invalid-value", "verdict.evidence[%d]" % index, "evidence revisions must match verdict")
            for item in ref.extractor_versions:
                if (item.extractor_id, item.version) not in extractor_map:
                    fail("invalid-value", "verdict.evidence[%d]" % index, "evidence extractor must be listed in verdict")
            seen_evidence.add(ref.evidence_id)
            evidence_list.append(ref)
        evidence = tuple(sorted(evidence_list, key=lambda ref: (ref.kind.value, ref.evidence_id)))
        raw_required = require_sequence(self.required_rules, "verdict.required_rules")
        if not raw_required:
            fail("invalid-value", "verdict.required_rules", "at least one required rule is required")
        required_rules_list = [
            opaque_id(item, "verdict.required_rules[%d]" % index) for index, item in enumerate(raw_required)
        ]
        if len(set(required_rules_list)) != len(required_rules_list):
            fail("duplicate-item", "verdict.required_rules", "duplicate required rule")
        required_rules = tuple(sorted(required_rules_list))
        raw_required_coverage = require_sequence(self.required_coverage, "verdict.required_coverage")
        required_coverage_list = [
            opaque_id(item, "verdict.required_coverage[%d]" % index)
            for index, item in enumerate(raw_required_coverage)
        ]
        if len(set(required_coverage_list)) != len(required_coverage_list):
            fail("duplicate-item", "verdict.required_coverage", "duplicate required coverage")
        required_coverage = tuple(sorted(required_coverage_list))
        result_ids = set(result_map)
        if state is VerdictState.PASS:
            if findings:
                fail("invalid-value", "verdict.findings", "pass verdict cannot carry findings")
            if self.coverage.status is not CoverageStatus.COMPLETE:
                fail("invalid-value", "verdict.coverage", "pass verdict requires complete coverage")
            if not results or any(result.outcome is not VerdictState.PASS for result in results):
                fail("invalid-value", "verdict.results", "pass verdict requires every rule result to pass")
            if any(rule_id not in result_ids for rule_id in required_rules):
                fail("invalid-value", "verdict.required_rules", "pass verdict requires every required rule result")
            if any(domain not in self.coverage.covered for domain in required_coverage):
                fail("invalid-value", "verdict.required_coverage", "pass verdict requires every required coverage domain")
        elif state is VerdictState.FAIL:
            if not findings:
                fail("invalid-value", "verdict.findings", "fail verdict requires at least one finding")
            if not any(result.outcome is VerdictState.FAIL for result in results):
                fail("invalid-value", "verdict.results", "fail verdict requires a failing rule result")
        else:
            if findings:
                fail("invalid-value", "verdict.findings", "degraded verdict cannot carry fail findings")
            if self.coverage.status is CoverageStatus.COMPLETE:
                fail("invalid-value", "verdict.coverage", "degraded verdict requires at least one coverage gap")
            if any(result.outcome is VerdictState.FAIL for result in results):
                fail("invalid-value", "verdict.results", "degraded verdict cannot hide a failing rule result")
        object.__setattr__(self, "state", state)
        object.__setattr__(self, "extractor_versions", extractor_versions)
        object.__setattr__(self, "results", results)
        object.__setattr__(self, "findings", findings)
        object.__setattr__(self, "evidence", evidence)
        object.__setattr__(self, "required_rules", required_rules)
        object.__setattr__(self, "required_coverage", required_coverage)

    def content_digest(self) -> str:
        return sha256_json(self.to_dict())

    def to_dict(self) -> dict[str, Any]:
        return {
            "state": self.state.value,
            "rule_version": self.rule_version.to_dict(),
            "extractor_versions": [item.to_dict() for item in self.extractor_versions],
            "revisions": self.revisions.to_dict(),
            "coverage": self.coverage.to_dict(),
            "results": [result.to_dict() for result in self.results],
            "findings": [finding.to_dict() for finding in self.findings],
            "evidence": [ref.to_dict() for ref in self.evidence],
            "required_rules": list(self.required_rules),
            "required_coverage": list(self.required_coverage),
        }

    @classmethod
    def from_dict(cls, value: Any) -> "Verdict":
        obj = require_object(
            value,
            "verdict",
            (
                "state",
                "rule_version",
                "extractor_versions",
                "revisions",
                "coverage",
                "results",
                "findings",
                "evidence",
                "required_rules",
                "required_coverage",
            ),
        )
        extractors = tuple(
            ExtractorVersion.from_dict(item)
            for item in require_sequence(obj["extractor_versions"], "verdict.extractor_versions")
        )
        results = tuple(
            RuleResult.from_dict(item) for item in require_sequence(obj["results"], "verdict.results")
        )
        findings = tuple(
            Finding.from_dict(item) for item in require_sequence(obj["findings"], "verdict.findings")
        )
        evidence = tuple(
            EvidenceRef.from_dict(item) for item in require_sequence(obj["evidence"], "verdict.evidence")
        )
        return cls(
            state=obj["state"],
            rule_version=RulePackVersion.from_dict(obj["rule_version"]),
            extractor_versions=extractors,
            revisions=RevisionVector.from_dict(obj["revisions"]),
            coverage=Coverage.from_dict(obj["coverage"]),
            results=results,
            findings=findings,
            evidence=evidence,
            required_rules=tuple(require_sequence(obj["required_rules"], "verdict.required_rules")),
            required_coverage=tuple(require_sequence(obj["required_coverage"], "verdict.required_coverage")),
        )


@dataclass(frozen=True, slots=True)
class FindingDeclaration:
    """“已声明、待确认”例外：绑定 finding、位置、理由、影响、阶段、修订与规则版本。"""

    finding_id: str
    locator: Locator
    reason: str
    impact: str
    stage: str
    revisions: RevisionVector
    rule_version: RulePackVersion

    def __post_init__(self) -> None:
        object.__setattr__(self, "finding_id", opaque_id(self.finding_id, "declaration.finding_id"))
        if not isinstance(self.locator, Locator):
            fail("invalid-type", "declaration.locator", "expected Locator")
        object.__setattr__(self, "reason", require_str(self.reason, "declaration.reason", non_empty=True))
        object.__setattr__(self, "impact", require_str(self.impact, "declaration.impact", non_empty=True))
        object.__setattr__(self, "stage", opaque_id(self.stage, "declaration.stage"))
        if not isinstance(self.revisions, RevisionVector):
            fail("invalid-type", "declaration.revisions", "expected RevisionVector")
        if not isinstance(self.rule_version, RulePackVersion):
            fail("invalid-type", "declaration.rule_version", "expected RulePackVersion")

    def to_dict(self) -> dict[str, Any]:
        return {
            "finding_id": self.finding_id,
            "locator": self.locator.to_dict(),
            "reason": self.reason,
            "impact": self.impact,
            "stage": self.stage,
            "revisions": self.revisions.to_dict(),
            "rule_version": self.rule_version.to_dict(),
        }

    @classmethod
    def from_dict(cls, value: Any) -> "FindingDeclaration":
        obj = require_object(
            value,
            "declaration",
            ("finding_id", "locator", "reason", "impact", "stage", "revisions", "rule_version"),
        )
        return cls(
            finding_id=obj["finding_id"],
            locator=Locator.from_dict(obj["locator"]),
            reason=obj["reason"],
            impact=obj["impact"],
            stage=obj["stage"],
            revisions=RevisionVector.from_dict(obj["revisions"]),
            rule_version=RulePackVersion.from_dict(obj["rule_version"]),
        )


class DeclarationState(str, Enum):
    DECLARED_PENDING = "declared_pending"
    STALE = "stale"
    UNMATCHED = "unmatched"


@dataclass(frozen=True, slots=True)
class BoundDeclaration:
    declaration: FindingDeclaration
    state: DeclarationState

    def __post_init__(self) -> None:
        if not isinstance(self.declaration, FindingDeclaration):
            fail("invalid-type", "bound_declaration.declaration", "expected FindingDeclaration")
        object.__setattr__(self, "state", require_enum(self.state, DeclarationState, "bound_declaration.state"))

    def to_dict(self) -> dict[str, Any]:
        return {"declaration": self.declaration.to_dict(), "state": self.state.value}

    @classmethod
    def from_dict(cls, value: Any) -> "BoundDeclaration":
        obj = require_object(value, "bound_declaration", ("declaration", "state"))
        return cls(FindingDeclaration.from_dict(obj["declaration"]), obj["state"])


@dataclass(frozen=True, slots=True)
class ExceptionOverlay:
    """例外叠加层：永远保留原 verdict 状态与全部原 finding，不产生新的 pass。"""

    verdict_state: VerdictState
    verdict_digest: str
    findings: tuple[Finding, ...]
    declarations: tuple[BoundDeclaration, ...]

    def __post_init__(self) -> None:
        state = require_enum(self.verdict_state, VerdictState, "overlay.verdict_state")
        digest = require_sha256(self.verdict_digest, "overlay.verdict_digest")
        raw_findings = require_sequence(self.findings, "overlay.findings")
        findings_list: list[Finding] = []
        seen: set[str] = set()
        for index, finding in enumerate(raw_findings):
            if not isinstance(finding, Finding):
                fail("invalid-type", "overlay.findings[%d]" % index, "expected Finding")
            if finding.finding_id in seen:
                fail("duplicate-item", "overlay.findings", "duplicate finding id " + finding.finding_id)
            seen.add(finding.finding_id)
            findings_list.append(finding)
        findings = tuple(sorted(findings_list, key=lambda finding: finding.finding_id))
        raw_declarations = require_sequence(self.declarations, "overlay.declarations")
        bound_list: list[BoundDeclaration] = []
        seen_findings: set[str] = set()
        for index, item in enumerate(raw_declarations):
            if not isinstance(item, BoundDeclaration):
                fail("invalid-type", "overlay.declarations[%d]" % index, "expected BoundDeclaration")
            finding_id = item.declaration.finding_id
            if finding_id in seen_findings:
                fail("duplicate-item", "overlay.declarations", "duplicate declaration for finding " + finding_id)
            seen_findings.add(finding_id)
            bound_list.append(item)
        declarations = tuple(
            sorted(bound_list, key=lambda item: (item.declaration.finding_id, item.state.value))
        )
        if state is VerdictState.FAIL:
            if not findings:
                fail("invalid-value", "overlay.findings", "fail overlay requires the original findings")
        elif findings:
            fail("invalid-value", "overlay.findings", "only fail verdicts carry findings")
        object.__setattr__(self, "verdict_state", state)
        object.__setattr__(self, "verdict_digest", digest)
        object.__setattr__(self, "findings", findings)
        object.__setattr__(self, "declarations", declarations)

    def to_dict(self) -> dict[str, Any]:
        return {
            "verdict_state": self.verdict_state.value,
            "verdict_digest": self.verdict_digest,
            "findings": [finding.to_dict() for finding in self.findings],
            "declarations": [item.to_dict() for item in self.declarations],
        }

    @classmethod
    def from_dict(cls, value: Any) -> "ExceptionOverlay":
        obj = require_object(value, "overlay", ("verdict_state", "verdict_digest", "findings", "declarations"))
        findings = tuple(
            Finding.from_dict(item) for item in require_sequence(obj["findings"], "overlay.findings")
        )
        declarations = tuple(
            BoundDeclaration.from_dict(item)
            for item in require_sequence(obj["declarations"], "overlay.declarations")
        )
        return cls(obj["verdict_state"], obj["verdict_digest"], findings, declarations)


def overlay_declarations(verdict: Verdict, declarations: Iterable[FindingDeclaration]) -> ExceptionOverlay:
    """把声明叠加到判定上：只标记待确认／失效／未匹配，绝不改原 verdict 或 finding。"""
    if not isinstance(verdict, Verdict):
        fail("invalid-type", "verdict", "expected Verdict")
    raw_declarations = require_sequence(declarations, "declarations")
    findings_by_id = {finding.finding_id: finding for finding in verdict.findings}
    seen: set[str] = set()
    bound: list[BoundDeclaration] = []
    for index, declaration in enumerate(raw_declarations):
        if not isinstance(declaration, FindingDeclaration):
            fail("invalid-type", "declarations[%d]" % index, "expected FindingDeclaration")
        if declaration.finding_id in seen:
            fail(
                "duplicate-item",
                "declarations[%d]" % index,
                "duplicate declaration for finding " + declaration.finding_id,
            )
        seen.add(declaration.finding_id)
        finding = findings_by_id.get(declaration.finding_id)
        if finding is None:
            state = DeclarationState.UNMATCHED
        elif (
            declaration.revisions != verdict.revisions
            or declaration.rule_version != verdict.rule_version
            or declaration.locator != finding.locator
        ):
            state = DeclarationState.STALE
        else:
            state = DeclarationState.DECLARED_PENDING
        bound.append(BoundDeclaration(declaration, state))
    return ExceptionOverlay(
        verdict_state=verdict.state,
        verdict_digest=verdict.content_digest(),
        findings=verdict.findings,
        declarations=tuple(bound),
    )


def judge(
    *,
    rule_pack: RulePackVersion,
    observations: Iterable[Observation],
    results: Iterable[RuleResult],
    required_rules: Iterable[str],
    required_coverage: Iterable[str] = (),
) -> Verdict:
    """按固定顺序聚合观察、规则结果与覆盖，生成三态判定及证据绑定。"""
    if not isinstance(rule_pack, RulePackVersion):
        fail("invalid-type", "rule_pack", "expected RulePackVersion")
    obs = require_sequence(observations, "observations")
    if not obs:
        fail("invalid-value", "observations", "at least one observation is required")
    obs_ids: set[str] = set()
    for index, observation in enumerate(obs):
        if not isinstance(observation, Observation):
            fail("invalid-type", "observations[%d]" % index, "expected Observation")
        if observation.observation_id in obs_ids:
            fail("duplicate-item", "observations", "duplicate observation id " + observation.observation_id)
        obs_ids.add(observation.observation_id)
    raw_results = require_sequence(results, "results")
    rule_ids: set[str] = set()
    for index, result in enumerate(raw_results):
        if not isinstance(result, RuleResult):
            fail("invalid-type", "results[%d]" % index, "expected RuleResult")
        if result.rule_id in rule_ids:
            fail("duplicate-item", "results", "duplicate rule id " + result.rule_id)
        rule_ids.add(result.rule_id)
    raw_required_rules = require_sequence(required_rules, "required_rules")
    if not raw_required_rules:
        fail("invalid-value", "required_rules", "at least one required rule is required")
    required_rule_ids: list[str] = []
    for index, item in enumerate(raw_required_rules):
        required_rule_ids.append(opaque_id(item, "required_rules[%d]" % index))
    if len(set(required_rule_ids)) != len(required_rule_ids):
        fail("duplicate-item", "required_rules", "duplicate required rule")
    raw_required_coverage = require_sequence(required_coverage, "required_coverage")
    required_domains: list[str] = []
    for index, item in enumerate(raw_required_coverage):
        required_domains.append(opaque_id(item, "required_coverage[%d]" % index))
    if len(set(required_domains)) != len(required_domains):
        fail("duplicate-item", "required_coverage", "duplicate required coverage domain")
    revisions = merge_revision_vectors([observation.revisions for observation in obs])
    extractor_map: dict[tuple[str, str], ExtractorVersion] = {}
    for observation in obs:
        key = (observation.extractor.extractor_id, observation.extractor.version)
        extractor_map[key] = observation.extractor
    extractor_versions = tuple(extractor_map[key] for key in sorted(extractor_map))
    evidence = tuple(
        sorted(
            (observation.evidence_ref(observation.observation_id, rule_pack) for observation in obs),
            key=lambda ref: (ref.kind.value, ref.evidence_id),
        )
    )
    coverage = merge_coverages([observation.coverage for observation in obs] + [result.coverage for result in raw_results])
    missing_rule_gaps = tuple(
        CoverageGap(rule_id, "missing_rule", "required rule result is missing")
        for rule_id in sorted(required_rule_ids)
        if rule_id not in rule_ids
    )
    if missing_rule_gaps:
        coverage = coverage.with_gaps(missing_rule_gaps)
    coverage = coverage.with_required(required_domains)
    all_findings = [finding for result in raw_results for finding in result.findings]
    finding_ids = [finding.finding_id for finding in all_findings]
    if len(set(finding_ids)) != len(finding_ids):
        fail("duplicate-item", "findings", "duplicate finding id across rules")
    findings = tuple(sorted(all_findings, key=lambda finding: finding.finding_id))
    sorted_results = tuple(sorted(raw_results, key=lambda result: result.rule_id))
    if any(result.outcome is VerdictState.FAIL for result in sorted_results):
        state = VerdictState.FAIL
    elif (
        missing_rule_gaps
        or any(result.outcome is VerdictState.DEGRADED for result in sorted_results)
        or coverage.status is not CoverageStatus.COMPLETE
    ):
        state = VerdictState.DEGRADED
    else:
        state = VerdictState.PASS
    return Verdict(
        state=state,
        rule_version=rule_pack,
        extractor_versions=extractor_versions,
        revisions=revisions,
        coverage=coverage,
        results=sorted_results,
        findings=findings,
        evidence=evidence,
        required_rules=tuple(sorted(required_rule_ids)),
        required_coverage=tuple(sorted(required_domains)),
    )
