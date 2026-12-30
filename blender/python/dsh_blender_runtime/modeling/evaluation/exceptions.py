# -*- coding: utf-8 -*-
"""“已声明、待确认”例外叠加层与几何指纹失效。

例外声明只附加在原 finding 与 verdict 之外，永不改写原始事实或判定，也不产生
新的 pass。声明绑定几何指纹、资源修订、规则版本与可定位选择器；任一项变化或
finding 消失时旧声明标为 stale／unmatched，必须重新说明与复核。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable

from .coverage import EvaluationValidationError, fail, opaque_id, require_object, require_sequence
from .types import RevisionVector, RulePackVersion, require_enum, require_sha256, require_str
from .verdict import DeclarationState, Finding, Locator, Verdict, VerdictState

__all__ = [
    "BoundException",
    "DeclarationState",
    "EvaluationValidationError",
    "ExceptionDeclaration",
    "ExceptionLayer",
    "evaluate_exceptions",
]


@dataclass(frozen=True, slots=True)
class ExceptionDeclaration:
    """Agent 对某个 finding 的待确认声明；保留位置、理由、影响、阶段与版本指纹。"""

    finding_id: str
    locator: Locator
    reason: str
    impact: str
    stage: str
    revisions: RevisionVector
    rule_version: RulePackVersion
    geometry_sha256: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "finding_id", opaque_id(self.finding_id, "exception.finding_id"))
        if not isinstance(self.locator, Locator):
            fail("invalid-type", "exception.locator", "expected Locator")
        object.__setattr__(self, "reason", require_str(self.reason, "exception.reason", non_empty=True))
        object.__setattr__(self, "impact", require_str(self.impact, "exception.impact", non_empty=True))
        object.__setattr__(self, "stage", opaque_id(self.stage, "exception.stage"))
        if not isinstance(self.revisions, RevisionVector):
            fail("invalid-type", "exception.revisions", "expected RevisionVector")
        if not isinstance(self.rule_version, RulePackVersion):
            fail("invalid-type", "exception.rule_version", "expected RulePackVersion")
        object.__setattr__(
            self, "geometry_sha256", require_sha256(self.geometry_sha256, "exception.geometry_sha256")
        )

    def to_dict(self) -> dict[str, Any]:
        return {
            "finding_id": self.finding_id,
            "locator": self.locator.to_dict(),
            "reason": self.reason,
            "impact": self.impact,
            "stage": self.stage,
            "revisions": self.revisions.to_dict(),
            "rule_version": self.rule_version.to_dict(),
            "geometry_sha256": self.geometry_sha256,
        }

    @classmethod
    def from_dict(cls, value: Any) -> "ExceptionDeclaration":
        obj = require_object(
            value,
            "exception",
            (
                "finding_id",
                "locator",
                "reason",
                "impact",
                "stage",
                "revisions",
                "rule_version",
                "geometry_sha256",
            ),
        )
        return cls(
            finding_id=obj["finding_id"],
            locator=Locator.from_dict(obj["locator"]),
            reason=obj["reason"],
            impact=obj["impact"],
            stage=obj["stage"],
            revisions=RevisionVector.from_dict(obj["revisions"]),
            rule_version=RulePackVersion.from_dict(obj["rule_version"]),
            geometry_sha256=obj["geometry_sha256"],
        )


@dataclass(frozen=True, slots=True)
class BoundException:
    declaration: ExceptionDeclaration
    state: DeclarationState
    reason: str
    finding: Finding | None

    def __post_init__(self) -> None:
        if not isinstance(self.declaration, ExceptionDeclaration):
            fail("invalid-type", "bound_exception.declaration", "expected ExceptionDeclaration")
        state = require_enum(self.state, DeclarationState, "bound_exception.state")
        object.__setattr__(self, "state", state)
        object.__setattr__(self, "reason", require_str(self.reason, "bound_exception.reason", non_empty=True))
        if self.finding is not None and not isinstance(self.finding, Finding):
            fail("invalid-type", "bound_exception.finding", "expected Finding or null")
        if state is DeclarationState.UNMATCHED:
            if self.finding is not None:
                fail("invalid-value", "bound_exception.finding", "unmatched declaration cannot bind a finding")
        elif self.finding is None:
            fail("invalid-value", "bound_exception.finding", "matched declaration requires its finding")

    def to_dict(self) -> dict[str, Any]:
        return {
            "declaration": self.declaration.to_dict(),
            "state": self.state.value,
            "reason": self.reason,
            "finding": self.finding.to_dict() if self.finding is not None else None,
        }


@dataclass(frozen=True, slots=True)
class ExceptionLayer:
    """例外报告：原 verdict 状态、摘要与全部原 finding 持续可见，不转换出 pass。"""

    verdict_state: VerdictState
    verdict_digest: str
    geometry_sha256: str
    findings: tuple[Finding, ...]
    exceptions: tuple[BoundException, ...]

    def __post_init__(self) -> None:
        state = require_enum(self.verdict_state, VerdictState, "exception_layer.verdict_state")
        object.__setattr__(self, "verdict_state", state)
        object.__setattr__(self, "verdict_digest", require_sha256(self.verdict_digest, "exception_layer.verdict_digest"))
        object.__setattr__(
            self, "geometry_sha256", require_sha256(self.geometry_sha256, "exception_layer.geometry_sha256")
        )
        raw_findings = require_sequence(self.findings, "exception_layer.findings")
        findings_list: list[Finding] = []
        seen: set[str] = set()
        for index, finding in enumerate(raw_findings):
            if not isinstance(finding, Finding):
                fail("invalid-type", "exception_layer.findings[%d]" % index, "expected Finding")
            if finding.finding_id in seen:
                fail("duplicate-item", "exception_layer.findings", "duplicate finding id " + finding.finding_id)
            seen.add(finding.finding_id)
            findings_list.append(finding)
        findings = tuple(sorted(findings_list, key=lambda finding: finding.finding_id))
        raw_exceptions = require_sequence(self.exceptions, "exception_layer.exceptions")
        bound_list: list[BoundException] = []
        seen_declarations: set[str] = set()
        for index, bound in enumerate(raw_exceptions):
            if not isinstance(bound, BoundException):
                fail("invalid-type", "exception_layer.exceptions[%d]" % index, "expected BoundException")
            finding_id = bound.declaration.finding_id
            if finding_id in seen_declarations:
                fail("duplicate-item", "exception_layer.exceptions", "duplicate declaration for " + finding_id)
            seen_declarations.add(finding_id)
            bound_list.append(bound)
        exceptions = tuple(sorted(bound_list, key=lambda bound: bound.declaration.finding_id))
        if state is VerdictState.FAIL:
            if not findings:
                fail("invalid-value", "exception_layer.findings", "fail verdict requires its original findings")
        elif findings:
            fail("invalid-value", "exception_layer.findings", "only fail verdicts carry findings")
        object.__setattr__(self, "findings", findings)
        object.__setattr__(self, "exceptions", exceptions)

    def exception_for(self, finding_id: str) -> BoundException | None:
        key = opaque_id(finding_id, "finding_id")
        return next(
            (bound for bound in self.exceptions if bound.declaration.finding_id == key),
            None,
        )


def evaluate_exceptions(
    verdict: Verdict,
    declarations: Iterable[ExceptionDeclaration],
    *,
    geometry_sha256: str,
) -> ExceptionLayer:
    """绑定声明到当前判定与几何指纹；失效或未匹配只标记，不改原 verdict。"""
    if not isinstance(verdict, Verdict):
        fail("invalid-type", "verdict", "expected Verdict")
    current_geometry = require_sha256(geometry_sha256, "geometry_sha256")
    raw_declarations = require_sequence(declarations, "declarations")
    findings_by_id = {finding.finding_id: finding for finding in verdict.findings}
    seen: set[str] = set()
    bound: list[BoundException] = []
    for index, declaration in enumerate(raw_declarations):
        if not isinstance(declaration, ExceptionDeclaration):
            fail("invalid-type", "declarations[%d]" % index, "expected ExceptionDeclaration")
        finding_id = declaration.finding_id
        if finding_id in seen:
            fail("duplicate-item", "declarations[%d]" % index, "duplicate declaration for " + finding_id)
        seen.add(finding_id)
        finding = findings_by_id.get(finding_id)
        if finding is None:
            state = DeclarationState.UNMATCHED
            reason = "finding_missing"
        elif declaration.geometry_sha256 != current_geometry:
            state = DeclarationState.STALE
            reason = "fingerprint_changed"
        elif declaration.revisions != verdict.revisions:
            state = DeclarationState.STALE
            reason = "revision_changed"
        elif declaration.rule_version != verdict.rule_version:
            state = DeclarationState.STALE
            reason = "rule_version_changed"
        elif declaration.locator != finding.locator:
            state = DeclarationState.STALE
            reason = "locator_changed"
        else:
            state = DeclarationState.DECLARED_PENDING
            reason = "pending_confirmation"
        bound.append(BoundException(declaration, state, reason, finding))
    return ExceptionLayer(
        verdict_state=verdict.state,
        verdict_digest=verdict.content_digest(),
        geometry_sha256=current_geometry,
        findings=verdict.findings,
        exceptions=tuple(bound),
    )
