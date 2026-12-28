# -*- coding: utf-8 -*-
"""基于已批准 high-risk-v1 的交付策略与例外／可信决定门。

策略只消费 6.8 规则包按版本与内容摘要装载的五类高风险分类，不私改分类或新增
豁免。声明与可信决定都只作为叠加层：原 finding、原 verdict 状态与摘要持续
保留；高风险须有可用受信来源且通过完整绑定的 DecisionGrant 才可在该范围放行并
持续披露；非高风险待确认声明只可暂缓中间阶段，最终交付仍阻断；覆盖降级、未知
分类、过期／错绑／不可信来源一律阻断。
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Any, Iterable, Mapping

from .approved_policy import (
    _APPROVAL_CONFIG_RELATIVE_PATH,
    _load_approval_config,
    _require_approved_rulepack,
    load_packaged_policy,
)
from .coverage import CoverageGap, fail, opaque_id, require_sequence
from .decision_grants import (
    DECISION_GRANT_INVALID,
    DECISION_GRANT_UNAVAILABLE,
    DecisionAuditLog,
    DecisionEvaluationRequest,
    DecisionGrantResult,
    HumanDecisionReference,
    ProtectedDecisionSidecar,
    verify_decision_grant,
)
from .exceptions import BoundException, ExceptionDeclaration, ExceptionLayer, evaluate_exceptions
from .rulepacks import HighRiskCategory, RulePack, load_rulepack
from .types import parse_json_strict, require_enum, require_int, require_sha256, require_str, sha256_json
from .verdict import DeclarationState, Finding, Verdict, VerdictState

__all__ = [
    "DecisionAcceptance",
    "DecisionAttempt",
    "DecisionSourceCapability",
    "DecisionSourceStatus",
    "DeliveryDecision",
    "DeliveryGateStatus",
    "DeliveryPolicy",
    "DeliveryRequirements",
    "DeliveryStage",
    "FindingAssessment",
    "FindingRisk",
    "evaluate_delivery",
    "load_delivery_policy",
    "load_policy_pack",
]

_RULEPACK_RELATIVE_PATH = "tests/fixtures/modeling/evaluation-rules-v1.json"


def _bool(value: Any, path: str) -> bool:
    if not isinstance(value, bool):
        fail("invalid-type", path, "expected boolean")
    return value


class DecisionSourceStatus(str, Enum):
    AVAILABLE = "available"
    UNAVAILABLE = "unavailable"


@dataclass(frozen=True, slots=True)
class DecisionSourceCapability:
    """Host 受信用户决定来源能力；未验证来源保持 unavailable，不假装真机。"""

    status: DecisionSourceStatus
    target: str | None
    reason: str

    def __post_init__(self) -> None:
        status = require_enum(self.status, DecisionSourceStatus, "decision_source.status")
        object.__setattr__(self, "status", status)
        if self.target is not None:
            object.__setattr__(self, "target", opaque_id(self.target, "decision_source.target"))
        object.__setattr__(self, "reason", require_str(self.reason, "decision_source.reason", non_empty=True))

    @classmethod
    def available(cls, target: str = "web") -> "DecisionSourceCapability":
        return cls(DecisionSourceStatus.AVAILABLE, target, "verified-host-source")

    @classmethod
    def unavailable(cls, reason: str = "unverified-host-source") -> "DecisionSourceCapability":
        return cls(DecisionSourceStatus.UNAVAILABLE, None, reason)


class DeliveryStage(str, Enum):
    INTERMEDIATE = "intermediate"
    FINAL = "final"


class DeliveryGateStatus(str, Enum):
    BLOCKED = "blocked"
    DEFERRED = "deferred"
    RELEASED = "released"


class FindingRisk(str, Enum):
    HIGH_RISK = "high_risk"
    NOT_HIGH_RISK = "not_high_risk"
    UNKNOWN = "unknown"


@dataclass(frozen=True, slots=True)
class DeliveryRequirements:
    """任务明确承诺；默认不承诺水密／打印，故承诺型高风险类别不自动适用。"""

    requires_evaluated_geometry: bool = True
    requires_watertight_or_printable: bool = False
    requires_nonempty_deliverable: bool = True
    scope: str | None = None

    def __post_init__(self) -> None:
        _bool(self.requires_evaluated_geometry, "requirements.requires_evaluated_geometry")
        _bool(self.requires_watertight_or_printable, "requirements.requires_watertight_or_printable")
        _bool(self.requires_nonempty_deliverable, "requirements.requires_nonempty_deliverable")
        if self.scope is not None:
            object.__setattr__(self, "scope", require_str(self.scope, "requirements.scope", non_empty=True))


def _category_codes(category: HighRiskCategory) -> tuple[str, ...]:
    codes = [category.id]
    for fact in category.facts:
        codes.append(fact)
        codes.append(fact.replace("_", "-"))
    return tuple(dict.fromkeys(codes))


@dataclass(frozen=True, slots=True)
class DeliveryPolicy:
    rule_version: str
    content_sha256: str
    classification_sha256: str
    categories: tuple[HighRiskCategory, ...]

    def __post_init__(self) -> None:
        object.__setattr__(self, "rule_version", opaque_id(self.rule_version, "policy.rule_version"))
        object.__setattr__(self, "content_sha256", require_sha256(self.content_sha256, "policy.content_sha256"))
        object.__setattr__(
            self, "classification_sha256", require_sha256(self.classification_sha256, "policy.classification_sha256")
        )
        raw_categories = require_sequence(self.categories, "policy.categories")
        if not raw_categories:
            fail("invalid-value", "policy.categories", "at least one approved category is required")
        categories = tuple(raw_categories)
        seen_ids: set[str] = set()
        code_map: dict[str, str] = {}
        for index, category in enumerate(categories):
            if not isinstance(category, HighRiskCategory):
                fail("invalid-type", "policy.categories[%d]" % index, "expected HighRiskCategory")
            if category.version != self.rule_version:
                fail("invalid-value", "policy.categories[%d]" % index, "category version differs from policy")
            if category.id in seen_ids:
                fail("duplicate-item", "policy.categories", "duplicate category id " + category.id)
            seen_ids.add(category.id)
            for code in _category_codes(category):
                existing = code_map.get(code)
                if existing is not None and existing != category.id:
                    fail("invalid-value", "policy.categories", "ambiguous finding code " + code)
                code_map[code] = category.id
        object.__setattr__(self, "categories", categories)

    @classmethod
    def from_rulepack(cls, pack: RulePack) -> "DeliveryPolicy":
        if not isinstance(pack, RulePack):
            fail("invalid-type", "pack", "expected RulePack")
        high_risk = pack.high_risk
        return cls(
            rule_version=high_risk.rule_version,
            content_sha256=high_risk.content_sha256,
            classification_sha256=high_risk.classification_sha256,
            categories=high_risk.categories,
        )

    def category(self, category_id: str) -> HighRiskCategory | None:
        key = opaque_id(category_id, "category_id")
        return next((category for category in self.categories if category.id == key), None)

    def category_for_code(self, code: str) -> HighRiskCategory | None:
        key = opaque_id(code, "code")
        for category in self.categories:
            if key in _category_codes(category):
                return category
        return None


def _require_approved_high_risk_record(root: Path, pack: RulePack) -> None:
    fixture_path = (root / pack.high_risk.fixture).resolve()
    try:
        inside = fixture_path.is_relative_to(root)
    except AttributeError:
        inside = str(fixture_path).startswith(str(root))
    if not inside:
        fail("invalid-value", "high_risk.fixture", "fixture escapes repository root")
    if not fixture_path.is_file():
        fail("missing-high-risk-fixture", "high_risk.fixture", "missing approved high-risk fixture")
    raw = parse_json_strict(fixture_path.read_text(encoding="utf-8"))
    if not isinstance(raw, Mapping):
        fail("invalid-type", "high_risk.fixture", "expected object")
    if raw.get("rule_version") != pack.high_risk.rule_version or raw.get("status") != "approved":
        fail("approval-missing", "high_risk.fixture", "approved policy record is required")
    if sha256_json(raw) != pack.high_risk.content_sha256:
        fail("digest-mismatch", "high_risk.fixture", "approved fixture content changed")
    approval = raw.get("approval")
    if not isinstance(approval, Mapping):
        fail("approval-missing", "high_risk.fixture.approval", "developer approval record is required")
    if approval.get("state") != "approved" or approval.get("origin") != "developer_explicit_content_acceptance":
        fail(
            "approval-missing",
            "high_risk.fixture.approval",
            "approval must come from explicit developer content acceptance",
        )
    for field in ("approved_by", "approved_at", "decision_ref", "decision_quote"):
        value = approval.get(field)
        if not isinstance(value, str) or not value.strip():
            fail("approval-missing", "high_risk.fixture.approval." + field, "approval field is required")
    if (
        approval.get("includes_exemptions") is not False
        or approval.get("is_individual_waiver") is not False
        or approval.get("self_report_replaces_record") is not False
    ):
        fail(
            "approval-missing",
            "high_risk.fixture.approval",
            "approval cannot include exemptions or be self-reported",
        )


def load_policy_pack(repo_root: Path | str | None = None) -> RulePack:
    """加载已批准规则包：开发树与显式根都钉住已批准内容，安装态只读包内策略。"""
    root = Path(repo_root).resolve() if repo_root is not None else Path(__file__).resolve().parents[5]
    dev_tree = (root / "pyproject.toml").is_file()
    if repo_root is not None or dev_tree:
        pack = load_rulepack(root / _RULEPACK_RELATIVE_PATH, repo_root=root)
        _require_approved_high_risk_record(root, pack)
        if dev_tree or (root / _APPROVAL_CONFIG_RELATIVE_PATH).is_file():
            _load_approval_config(root)
        _require_approved_rulepack(pack)
        return pack
    return load_packaged_policy()


def load_delivery_policy(repo_root: Path | str | None = None) -> DeliveryPolicy:
    return DeliveryPolicy.from_rulepack(load_policy_pack(repo_root))


@dataclass(frozen=True, slots=True)
class DecisionAttempt:
    """当前评估请求对应的受保护决定尝试；sidecar 必须是已解析的受信对象。"""

    sidecar: ProtectedDecisionSidecar
    request: DecisionEvaluationRequest
    reference: HumanDecisionReference
    now: int

    def __post_init__(self) -> None:
        if not isinstance(self.sidecar, ProtectedDecisionSidecar):
            fail("invalid-type", "decision_attempt.sidecar", "expected trusted ProtectedDecisionSidecar")
        if not isinstance(self.request, DecisionEvaluationRequest):
            fail("invalid-type", "decision_attempt.request", "expected DecisionEvaluationRequest")
        if not isinstance(self.reference, HumanDecisionReference):
            fail("invalid-type", "decision_attempt.reference", "expected HumanDecisionReference")
        require_int(self.now, "decision_attempt.now", 0)


@dataclass(frozen=True, slots=True)
class DecisionAcceptance:
    decision_id: str
    scope: str
    expires_at: int
    result: DecisionGrantResult

    def __post_init__(self) -> None:
        if not isinstance(self.result, DecisionGrantResult) or not self.result.ok or self.result.claims is None:
            fail("invalid-value", "acceptance.result", "acceptance requires a verified grant result")
        claims = self.result.claims
        if self.decision_id != claims.decision_id:
            fail("invalid-value", "acceptance.decision_id", "decision id must match verified claims")
        if self.scope != claims.scope:
            fail("invalid-value", "acceptance.scope", "scope must match verified claims")
        require_int(self.expires_at, "acceptance.expires_at", 0)
        if self.expires_at < claims.exp:
            fail("invalid-value", "acceptance.expires_at", "decision expiry cannot precede grant expiry")


@dataclass(frozen=True, slots=True)
class FindingAssessment:
    finding: Finding
    risk: FindingRisk
    category_id: str | None
    applicable: bool
    exception: BoundException | None
    accepted: bool
    acceptance: DecisionAcceptance | None
    decision_code: str | None
    decision_reason: str | None
    blocked: bool
    deferred: bool
    reasons: tuple[str, ...]

    def __post_init__(self) -> None:
        if not isinstance(self.finding, Finding):
            fail("invalid-type", "assessment.finding", "expected Finding")
        risk = require_enum(self.risk, FindingRisk, "assessment.risk")
        object.__setattr__(self, "risk", risk)
        if self.category_id is not None:
            object.__setattr__(self, "category_id", opaque_id(self.category_id, "assessment.category_id"))
        _bool(self.applicable, "assessment.applicable")
        if self.exception is not None and not isinstance(self.exception, BoundException):
            fail("invalid-type", "assessment.exception", "expected BoundException or null")
        _bool(self.accepted, "assessment.accepted")
        _bool(self.blocked, "assessment.blocked")
        _bool(self.deferred, "assessment.deferred")
        if self.accepted:
            if risk is not FindingRisk.HIGH_RISK:
                fail("invalid-value", "assessment.risk", "only applicable high-risk findings can be accepted")
            if not isinstance(self.acceptance, DecisionAcceptance):
                fail("invalid-value", "assessment.acceptance", "accepted finding requires a verified acceptance")
            if self.blocked:
                fail("invalid-value", "assessment.blocked", "accepted finding cannot remain blocked")
            if self.decision_code is not None or self.decision_reason is not None:
                fail("invalid-value", "assessment.decision_code", "accepted finding cannot carry a failure")
        else:
            if self.acceptance is not None:
                fail("invalid-value", "assessment.acceptance", "unaccepted finding cannot carry an acceptance")
        if self.decision_code is not None:
            if self.decision_code not in (DECISION_GRANT_INVALID, DECISION_GRANT_UNAVAILABLE):
                fail("invalid-value", "assessment.decision_code", "unknown decision failure code")
            if not isinstance(self.decision_reason, str) or not self.decision_reason:
                fail("invalid-value", "assessment.decision_reason", "failure code requires a reason")
        elif self.decision_reason is not None:
            fail("invalid-value", "assessment.decision_reason", "reason requires a failure code")
        if self.deferred:
            if self.blocked:
                fail("invalid-value", "assessment.deferred", "deferred finding cannot be blocked")
            if risk is not FindingRisk.NOT_HIGH_RISK:
                fail("invalid-value", "assessment.deferred", "only non-high-risk findings can defer")
        raw_reasons = require_sequence(self.reasons, "assessment.reasons")
        if not raw_reasons:
            fail("invalid-value", "assessment.reasons", "at least one reason is required")
        reasons = tuple(sorted(set(require_str(item, "assessment.reasons", non_empty=True) for item in raw_reasons)))
        object.__setattr__(self, "reasons", reasons)


@dataclass(frozen=True, slots=True)
class DeliveryDecision:
    """交付策略结果；verdict_state／digest 为原始值，不因接受或声明改写。"""

    status: DeliveryGateStatus
    stage: DeliveryStage
    verdict_state: VerdictState
    verdict_digest: str
    findings: tuple[FindingAssessment, ...]
    coverage_gaps: tuple[CoverageGap, ...]
    reasons: tuple[str, ...]
    decision_source: DecisionSourceCapability
    exceptions: ExceptionLayer

    def __post_init__(self) -> None:
        status = require_enum(self.status, DeliveryGateStatus, "decision.status")
        stage = require_enum(self.stage, DeliveryStage, "decision.stage")
        verdict_state = require_enum(self.verdict_state, VerdictState, "decision.verdict_state")
        object.__setattr__(self, "status", status)
        object.__setattr__(self, "stage", stage)
        object.__setattr__(self, "verdict_state", verdict_state)
        digest = require_sha256(self.verdict_digest, "decision.verdict_digest")
        object.__setattr__(self, "verdict_digest", digest)
        raw_findings = require_sequence(self.findings, "decision.findings")
        assessments: list[FindingAssessment] = []
        seen: set[str] = set()
        for index, assessment in enumerate(raw_findings):
            if not isinstance(assessment, FindingAssessment):
                fail("invalid-type", "decision.findings[%d]" % index, "expected FindingAssessment")
            finding_id = assessment.finding.finding_id
            if finding_id in seen:
                fail("duplicate-item", "decision.findings", "duplicate finding id " + finding_id)
            seen.add(finding_id)
            assessments.append(assessment)
        findings = tuple(sorted(assessments, key=lambda item: item.finding.finding_id))
        raw_gaps = require_sequence(self.coverage_gaps, "decision.coverage_gaps")
        gap_list: list[CoverageGap] = []
        for index, gap in enumerate(raw_gaps):
            if not isinstance(gap, CoverageGap):
                fail("invalid-type", "decision.coverage_gaps[%d]" % index, "expected CoverageGap")
            gap_list.append(gap)
        gaps = tuple(sorted(gap_list, key=lambda gap: (gap.domain, gap.reason, gap.detail)))
        raw_reasons = require_sequence(self.reasons, "decision.reasons")
        reasons = tuple(sorted(set(require_str(item, "decision.reasons", non_empty=True) for item in raw_reasons)))
        if not isinstance(self.decision_source, DecisionSourceCapability):
            fail("invalid-type", "decision.decision_source", "expected DecisionSourceCapability")
        if not isinstance(self.exceptions, ExceptionLayer):
            fail("invalid-type", "decision.exceptions", "expected ExceptionLayer")
        if self.exceptions.verdict_state is not verdict_state or self.exceptions.verdict_digest != digest:
            fail("invalid-value", "decision.exceptions", "exception layer must preserve original verdict binding")
        if self.exceptions.findings != tuple(item.finding for item in findings):
            fail("invalid-value", "decision.exceptions", "exception layer must list every original finding")
        if verdict_state is VerdictState.PASS and findings:
            fail("invalid-value", "decision.findings", "pass verdict cannot carry findings")
        if gaps and status is not DeliveryGateStatus.BLOCKED:
            fail("invalid-value", "decision.status", "coverage gaps must block delivery")
        if status is DeliveryGateStatus.BLOCKED:
            if not reasons:
                fail("invalid-value", "decision.reasons", "blocked delivery requires reasons")
        elif status is DeliveryGateStatus.DEFERRED:
            if not reasons:
                fail("invalid-value", "decision.reasons", "deferred delivery requires reasons")
            if gaps or any(item.blocked for item in findings) or not any(item.deferred for item in findings):
                fail("invalid-value", "decision.status", "deferred delivery requires only pending deferrals")
        else:
            if gaps or any(item.blocked or item.deferred for item in findings):
                fail("invalid-value", "decision.status", "released delivery cannot hide blocked or deferred findings")
        object.__setattr__(self, "findings", findings)
        object.__setattr__(self, "coverage_gaps", gaps)
        object.__setattr__(self, "reasons", reasons)


def _applicable(category: HighRiskCategory, requirements: DeliveryRequirements) -> bool:
    if category.requires_explicit_commitment:
        return requirements.requires_watertight_or_printable
    if category.id == "unusable-evaluated-geometry":
        return requirements.requires_nonempty_deliverable
    return requirements.requires_evaluated_geometry


def _decision_attempts(decisions: Mapping[str, DecisionAttempt] | None) -> dict[str, DecisionAttempt]:
    if decisions is None:
        return {}
    if not isinstance(decisions, Mapping):
        fail("invalid-type", "decisions", "expected object mapping finding id to DecisionAttempt")
    decision_map: dict[str, DecisionAttempt] = {}
    for key, attempt in decisions.items():
        finding_key = opaque_id(key, "decisions key")
        if not isinstance(attempt, DecisionAttempt):
            fail("invalid-type", "decisions." + finding_key, "expected DecisionAttempt")
        decision_map[finding_key] = attempt
    return decision_map


def _classify_finding(
    finding: Finding,
    policy: DeliveryPolicy,
    requirements: DeliveryRequirements,
) -> tuple[FindingRisk, bool, str | None]:
    category = policy.category_for_code(finding.code)
    if category is None:
        return FindingRisk.UNKNOWN, False, None
    applicable = _applicable(category, requirements)
    risk = FindingRisk.HIGH_RISK if applicable else FindingRisk.NOT_HIGH_RISK
    return risk, applicable, category.id


def _assess_high_risk(
    finding: Finding,
    *,
    source: DecisionSourceCapability,
    decision_map: Mapping[str, DecisionAttempt],
    rule_version: str,
    scope: str | None,
    geometry: str,
    audit: DecisionAuditLog | None,
) -> tuple[bool, DecisionAcceptance | None, str | None, str | None, bool, list[str]]:
    accepted = False
    acceptance: DecisionAcceptance | None = None
    decision_code: str | None = None
    decision_reason: str | None = None
    blocked = False
    reasons: list[str] = []
    if source.status is not DecisionSourceStatus.AVAILABLE:
        blocked = True
        reasons.append("decision-source-unavailable")
        return accepted, acceptance, decision_code, decision_reason, blocked, reasons
    attempt = decision_map.get(finding.finding_id)
    if attempt is None:
        blocked = True
        reasons.append("decision-unavailable")
        return accepted, acceptance, decision_code, decision_reason, blocked, reasons
    result = verify_decision_grant(
        sidecar=attempt.sidecar,
        request=attempt.request,
        reference=attempt.reference,
        now=attempt.now,
        expected_finding_id=finding.finding_id,
        expected_rule_version=rule_version,
        expected_scope=scope,
        expected_geometry_sha256=geometry,
        audit=audit,
    )
    if result.ok and result.claims is not None:
        accepted = True
        acceptance = DecisionAcceptance(
            decision_id=result.claims.decision_id,
            scope=result.claims.scope,
            expires_at=attempt.reference.expires_at,
            result=result,
        )
        reasons.append("high-risk-accepted")
    else:
        blocked = True
        decision_code = result.code
        decision_reason = result.reason
        reasons.append("high-risk-unaccepted")
    return accepted, acceptance, decision_code, decision_reason, blocked, reasons


def _assess_other_risk(
    risk: FindingRisk,
    bound: BoundException | None,
    stage: DeliveryStage,
) -> tuple[bool, bool, list[str]]:
    blocked = False
    deferred = False
    reasons: list[str] = []
    if risk is FindingRisk.UNKNOWN:
        blocked = True
        reasons.append("classification-unknown")
        return blocked, deferred, reasons
    if bound is not None and bound.state is DeclarationState.DECLARED_PENDING:
        if stage is DeliveryStage.INTERMEDIATE:
            deferred = True
            reasons.append("declaration-pending")
        else:
            blocked = True
            reasons.append("declaration-pending")
    elif bound is not None and bound.state is DeclarationState.STALE:
        blocked = True
        reasons.append("exception-stale")
    elif bound is not None and bound.state is DeclarationState.UNMATCHED:
        blocked = True
        reasons.append("exception-unmatched")
    else:
        blocked = True
        reasons.append("finding-unresolved")
    return blocked, deferred, reasons


def _assess_finding(
    finding: Finding,
    *,
    policy: DeliveryPolicy,
    requirements: DeliveryRequirements,
    source: DecisionSourceCapability,
    decision_map: Mapping[str, DecisionAttempt],
    rule_version: str,
    stage: DeliveryStage,
    geometry: str,
    audit: DecisionAuditLog | None,
    exceptions_by_finding: Mapping[str, BoundException],
) -> FindingAssessment:
    risk, applicable, category_id = _classify_finding(finding, policy, requirements)
    bound = exceptions_by_finding.get(finding.finding_id)
    if risk is FindingRisk.HIGH_RISK:
        accepted, acceptance, decision_code, decision_reason, blocked, reasons = _assess_high_risk(
            finding,
            source=source,
            decision_map=decision_map,
            rule_version=rule_version,
            scope=requirements.scope,
            geometry=geometry,
            audit=audit,
        )
        deferred = False
    else:
        accepted = False
        acceptance = None
        decision_code = None
        decision_reason = None
        blocked, deferred, reasons = _assess_other_risk(risk, bound, stage)
    return FindingAssessment(
        finding=finding,
        risk=risk,
        category_id=category_id,
        applicable=applicable,
        exception=bound,
        accepted=accepted,
        acceptance=acceptance,
        decision_code=decision_code,
        decision_reason=decision_reason,
        blocked=blocked,
        deferred=deferred,
        reasons=tuple(reasons),
    )


def _delivery_outcome(
    assessments: list[FindingAssessment],
    coverage_gaps: tuple[CoverageGap, ...],
) -> tuple[DeliveryGateStatus, tuple[str, ...]]:
    top_reasons: set[str] = set()
    for assessment in assessments:
        top_reasons.update(assessment.reasons)
    if coverage_gaps:
        top_reasons.add("coverage-degraded")
    if coverage_gaps or any(assessment.blocked for assessment in assessments):
        status = DeliveryGateStatus.BLOCKED
    elif any(assessment.deferred for assessment in assessments):
        status = DeliveryGateStatus.DEFERRED
    else:
        status = DeliveryGateStatus.RELEASED
    return status, tuple(sorted(top_reasons))


def evaluate_delivery(
    verdict: Verdict,
    *,
    geometry_sha256: str,
    policy: DeliveryPolicy | None = None,
    requirements: DeliveryRequirements | None = None,
    declarations: Iterable[ExceptionDeclaration] = (),
    stage: DeliveryStage = DeliveryStage.FINAL,
    decision_source: DecisionSourceCapability | None = None,
    decisions: Mapping[str, DecisionAttempt] | None = None,
    expected_rule_version: str | None = None,
    audit: DecisionAuditLog | None = None,
) -> DeliveryDecision:
    """按已批准高风险分类、例外层与可信决定核对交付门。"""
    if not isinstance(verdict, Verdict):
        fail("invalid-type", "verdict", "expected Verdict")
    geometry = require_sha256(geometry_sha256, "geometry_sha256")
    active_policy = policy if policy is not None else load_delivery_policy()
    if not isinstance(active_policy, DeliveryPolicy):
        fail("invalid-type", "policy", "expected DeliveryPolicy")
    active_requirements = requirements if requirements is not None else DeliveryRequirements()
    if not isinstance(active_requirements, DeliveryRequirements):
        fail("invalid-type", "requirements", "expected DeliveryRequirements")
    active_stage = require_enum(stage, DeliveryStage, "stage")
    active_source = decision_source if decision_source is not None else DecisionSourceCapability.unavailable()
    if not isinstance(active_source, DecisionSourceCapability):
        fail("invalid-type", "decision_source", "expected DecisionSourceCapability")
    active_rule_version = (
        active_policy.rule_version
        if expected_rule_version is None
        else opaque_id(expected_rule_version, "expected_rule_version")
    )
    decision_map = _decision_attempts(decisions)
    layer = evaluate_exceptions(verdict, declarations, geometry_sha256=geometry)
    exceptions_by_finding = {bound.declaration.finding_id: bound for bound in layer.exceptions}
    assessments = [
        _assess_finding(
            finding,
            policy=active_policy,
            requirements=active_requirements,
            source=active_source,
            decision_map=decision_map,
            rule_version=active_rule_version,
            stage=active_stage,
            geometry=geometry,
            audit=audit,
            exceptions_by_finding=exceptions_by_finding,
        )
        for finding in verdict.findings
    ]
    coverage_gaps = verdict.coverage.gaps
    status, reasons = _delivery_outcome(assessments, coverage_gaps)
    return DeliveryDecision(
        status=status,
        stage=active_stage,
        verdict_state=verdict.state,
        verdict_digest=verdict.content_digest(),
        findings=tuple(assessments),
        coverage_gaps=coverage_gaps,
        reasons=reasons,
        decision_source=active_source,
        exceptions=layer,
    )
