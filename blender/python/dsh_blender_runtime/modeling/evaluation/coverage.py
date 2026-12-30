# -*- coding: utf-8 -*-
"""建模评估的覆盖纯类型：完整／部分／不可用三态与缺口列表。

覆盖回答“这次评估实际看到了哪些域、哪些域没有看到以及为什么”，不包含任何
pass/fail 判定。缺口不能为空时冒充完整，也不能把完整覆盖凭空补出来。
本模块是评估类型的最低层（仅依赖标准库），供 types.py 与 verdict.py 复用。
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from enum import Enum
from typing import Any, Iterable, Mapping

__all__ = [
    "Coverage",
    "CoverageGap",
    "CoverageStatus",
    "EvaluationValidationError",
    "REQUIRED_COVERAGE_MISSING",
    "fail",
    "merge_coverages",
    "opaque_id",
    "require_object",
    "require_sequence",
]

_OPAQUE_ID_RE = re.compile(r"^[A-Za-z0-9._:-]+$")

REQUIRED_COVERAGE_MISSING = "required_coverage_missing"


class EvaluationValidationError(ValueError):
    """评估类型校验失败；code 是稳定的拒绝标识，path 指向出错字段。"""

    def __init__(self, code: str, path: str, detail: str) -> None:
        self.code = code
        self.path = path
        self.detail = detail
        super().__init__("%s: %s [%s]" % (path, detail, code))


def fail(code: str, path: str, detail: str) -> None:
    raise EvaluationValidationError(code, path, detail)


def require_object(
    value: Any,
    path: str,
    required: Iterable[str],
    optional: Iterable[str] = (),
) -> Mapping[str, Any]:
    """校验闭合对象：必填字段齐全、可选字段合法、未知字段一律拒绝。"""
    if not isinstance(value, Mapping):
        fail("invalid-type", path, "expected object")
    required_keys = tuple(required)
    allowed = set(required_keys) | set(optional)
    for key in value:
        if not isinstance(key, str):
            fail("invalid-type", path, "object keys must be strings")
        if key not in allowed:
            fail("unknown-field", path, "unknown field " + key)
    for key in required_keys:
        if key not in value:
            fail("missing-field", path, "missing field " + key)
    return value


def require_sequence(value: Any, path: str) -> tuple[Any, ...]:
    """只接受列表／元组；字符串不是序列字段。"""
    if isinstance(value, (str, bytes, bytearray)) or not isinstance(value, (tuple, list)):
        fail("invalid-type", path, "expected array")
    return tuple(value)


def opaque_id(value: Any, path: str) -> str:
    if not isinstance(value, str):
        fail("invalid-type", path, "expected string")
    if not _OPAQUE_ID_RE.fullmatch(value):
        fail("invalid-value", path, "expected opaque id matching [A-Za-z0-9._:-]+")
    return value


def _domain_tuple(value: Any, path: str) -> tuple[str, ...]:
    items = require_sequence(value, path)
    domains = tuple(opaque_id(item, "%s[%d]" % (path, index)) for index, item in enumerate(items))
    if len(set(domains)) != len(domains):
        fail("duplicate-item", path, "duplicate domain")
    return tuple(sorted(domains))


class CoverageStatus(str, Enum):
    COMPLETE = "complete"
    PARTIAL = "partial"
    UNAVAILABLE = "unavailable"


@dataclass(frozen=True, slots=True)
class CoverageGap:
    """一项未覆盖的域及原因；detail 是可读补充，不参与判定。"""

    domain: str
    reason: str
    detail: str = ""

    def __post_init__(self) -> None:
        object.__setattr__(self, "domain", opaque_id(self.domain, "coverage.gap.domain"))
        object.__setattr__(self, "reason", opaque_id(self.reason, "coverage.gap.reason"))
        if not isinstance(self.detail, str):
            fail("invalid-type", "coverage.gap.detail", "expected string")

    def to_dict(self) -> dict[str, Any]:
        return {"domain": self.domain, "reason": self.reason, "detail": self.detail}

    @classmethod
    def from_dict(cls, value: Any) -> "CoverageGap":
        obj = require_object(value, "coverage.gap", ("domain", "reason"), ("detail",))
        detail = obj.get("detail", "")
        return cls(obj["domain"], obj["reason"], detail)


@dataclass(frozen=True, slots=True)
class Coverage:
    """三态覆盖：complete 无缺口且有覆盖域；partial 有覆盖也有缺口；unavailable 只有缺口。"""

    status: CoverageStatus
    covered: tuple[str, ...]
    gaps: tuple[CoverageGap, ...]

    def __post_init__(self) -> None:
        status = self.status
        if not isinstance(status, CoverageStatus):
            if isinstance(status, str):
                try:
                    status = CoverageStatus(status)
                except ValueError:
                    fail("invalid-value", "coverage.status", "unknown coverage status")
            else:
                fail("invalid-type", "coverage.status", "expected CoverageStatus")
        covered = _domain_tuple(self.covered, "coverage.covered")
        raw_gaps = require_sequence(self.gaps, "coverage.gaps")
        gaps_list: list[CoverageGap] = []
        for index, gap in enumerate(raw_gaps):
            if not isinstance(gap, CoverageGap):
                fail("invalid-type", "coverage.gaps[%d]" % index, "expected CoverageGap")
            gaps_list.append(gap)
        keys = [(gap.domain, gap.reason, gap.detail) for gap in gaps_list]
        if len(set(keys)) != len(keys):
            fail("duplicate-item", "coverage.gaps", "duplicate coverage gap")
        gaps = tuple(sorted(gaps_list, key=lambda gap: (gap.domain, gap.reason, gap.detail)))
        if status is CoverageStatus.COMPLETE:
            if gaps:
                fail("invalid-value", "coverage.gaps", "complete coverage cannot contain gaps")
            if not covered:
                fail("invalid-value", "coverage.covered", "complete coverage requires a covered domain")
        elif status is CoverageStatus.PARTIAL:
            if not gaps:
                fail("invalid-value", "coverage.gaps", "partial coverage requires at least one gap")
            if not covered:
                fail("invalid-value", "coverage.covered", "partial coverage requires a covered domain")
        else:
            if not gaps:
                fail("invalid-value", "coverage.gaps", "unavailable coverage requires at least one gap")
            if covered:
                fail("invalid-value", "coverage.covered", "unavailable coverage cannot list covered domains")
        object.__setattr__(self, "status", status)
        object.__setattr__(self, "covered", covered)
        object.__setattr__(self, "gaps", gaps)

    @classmethod
    def complete(cls, domains: Iterable[str]) -> "Coverage":
        return cls(CoverageStatus.COMPLETE, tuple(require_sequence(domains, "coverage.covered")), ())

    @classmethod
    def partial(cls, covered: Iterable[str], gaps: Iterable[CoverageGap]) -> "Coverage":
        return cls(
            CoverageStatus.PARTIAL,
            tuple(require_sequence(covered, "coverage.covered")),
            tuple(require_sequence(gaps, "coverage.gaps")),
        )

    @classmethod
    def unavailable(cls, gaps: Iterable[CoverageGap]) -> "Coverage":
        return cls(
            CoverageStatus.UNAVAILABLE,
            (),
            tuple(require_sequence(gaps, "coverage.gaps")),
        )

    def with_gaps(self, gaps: Iterable[CoverageGap]) -> "Coverage":
        """追加缺口并重算三态；不丢弃已有覆盖域或已有缺口。"""
        additions = require_sequence(gaps, "coverage.gaps")
        merged: dict[tuple[str, str, str], CoverageGap] = {}
        for gap in (*self.gaps, *additions):
            if not isinstance(gap, CoverageGap):
                fail("invalid-type", "coverage.gaps", "expected CoverageGap")
            merged[(gap.domain, gap.reason, gap.detail)] = gap
        if len(merged) == len(self.gaps):
            return self
        return _coverage_from_parts(self.covered, tuple(merged.values()))

    def with_required(self, required: Iterable[str]) -> "Coverage":
        """为必需但未覆盖的域补 required_coverage_missing 缺口；已有同域缺口不重复。"""
        domains = _domain_tuple(required, "coverage.required")
        existing_gap_domains = {gap.domain for gap in self.gaps}
        additions = tuple(
            CoverageGap(domain, REQUIRED_COVERAGE_MISSING, "")
            for domain in domains
            if domain not in self.covered and domain not in existing_gap_domains
        )
        if not additions:
            return self
        return self.with_gaps(additions)

    def to_dict(self) -> dict[str, Any]:
        return {
            "status": self.status.value,
            "covered": list(self.covered),
            "gaps": [gap.to_dict() for gap in self.gaps],
        }

    @classmethod
    def from_dict(cls, value: Any) -> "Coverage":
        obj = require_object(value, "coverage", ("status", "covered", "gaps"))
        raw_gaps = require_sequence(obj["gaps"], "coverage.gaps")
        gaps = tuple(CoverageGap.from_dict(gap) for gap in raw_gaps)
        return cls(obj["status"], tuple(require_sequence(obj["covered"], "coverage.covered")), gaps)


def _coverage_from_parts(covered: Iterable[str], gaps: Iterable[CoverageGap]) -> Coverage:
    covered_tuple = _domain_tuple(covered, "coverage.covered")
    gaps_tuple = tuple(require_sequence(gaps, "coverage.gaps"))
    if not gaps_tuple:
        status = CoverageStatus.COMPLETE
    elif covered_tuple:
        status = CoverageStatus.PARTIAL
    else:
        status = CoverageStatus.UNAVAILABLE
    return Coverage(status, covered_tuple, gaps_tuple)


def merge_coverages(coverages: Iterable[Coverage]) -> Coverage:
    """合并多份覆盖：覆盖域取并集、缺口取并集去重，三态由结果推导。"""
    items = require_sequence(coverages, "coverages")
    if not items:
        fail("invalid-value", "coverages", "at least one coverage is required")
    covered: set[str] = set()
    gaps: dict[tuple[str, str, str], CoverageGap] = {}
    for index, item in enumerate(items):
        if not isinstance(item, Coverage):
            fail("invalid-type", "coverages[%d]" % index, "expected Coverage")
        covered.update(item.covered)
        for gap in item.gaps:
            gaps[(gap.domain, gap.reason, gap.detail)] = gap
    return _coverage_from_parts(tuple(covered), tuple(gaps.values()))
