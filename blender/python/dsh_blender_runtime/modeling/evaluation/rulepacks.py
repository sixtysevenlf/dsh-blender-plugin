# -*- coding: utf-8 -*-
"""版本化评估规则包与预算校准空位的纯加载器。

v1 规则包只登记已验证的确定性规则、单位、用途档与显式待校准空位；未校准值必须
保持 null，解析为 degraded 或 general_guidance，绝不生成看似精确的数字。规则包
直接以规则版本与规范内容／分类摘要绑定 6.0 已批准的 high-risk-v1 fixture，不在
本文件复制或改写五类分类。未知字段、缺失字段、过期／不支持版本与摘要不符一律
拒绝加载。
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import Any, Iterable, Mapping

from .coverage import (
    CoverageGap,
    EvaluationValidationError,
    fail,
    opaque_id,
    require_object,
    require_sequence,
)
from .types import (
    RulePackVersion,
    parse_json_strict,
    require_int,
    require_sha256,
    require_str,
    sha256_json,
)

__all__ = [
    "CalibrationResolution",
    "CalibrationResolutionStatus",
    "CalibrationSlot",
    "DeterministicRule",
    "EvaluationValidationError",
    "HighRiskCategory",
    "HighRiskPolicy",
    "PurposeProfile",
    "RULEPACK_SCHEMA_VERSION",
    "RulePack",
    "SUPPORTED_PACK_VERSIONS",
    "UNKNOWN_CALIBRATION_REASON",
    "UnitDef",
    "UnknownDisposition",
    "load_rulepack",
    "parse_rulepack",
]

RULEPACK_SCHEMA_VERSION = 1
SUPPORTED_PACK_VERSIONS = ("v1",)
UNKNOWN_CALIBRATION_REASON = "unknown-calibration-slot"
_EXPIRED_STATUSES = frozenset({"expired", "deprecated", "retired"})
# V1 quantity identities are stable even when a measurement is unavailable.
# No numeric budget or user-specified limit is inferred from this metadata.
_UNIT_DIMENSIONS = {"count": "count", "duration-ms": "time", "memory-mb": "memory", "length-mm": "length"}
_METRIC_UNITS = {
    "triangle-count": "count", "instance-count": "count",
    "render-duration": "duration-ms", "texture-memory": "memory-mb",
}
_V1_SLOTS = frozenset({
    "realtime-prop.triangle-count", "realtime-prop.instance-count", "static-render.render-duration",
    "static-render.texture-memory", "print-manufacture.triangle-count",
})
_FACT_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")
_WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:")


def _non_empty_str(value: Any, path: str) -> str:
    return require_str(value, path, non_empty=True)


def _bool(value: Any, path: str) -> bool:
    if not isinstance(value, bool):
        fail("invalid-type", path, "expected boolean")
    return value


def _non_negative_number(value: Any, path: str) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        fail("invalid-type", path, "expected non-negative number")
    if isinstance(value, int):
        return require_int(value, path, 0)
    if not math.isfinite(value) or value < 0 or (value == 0 and math.copysign(1.0, value) < 0):
        fail("invalid-value", path, "expected finite non-negative number")
    return value


def _relative_fixture_path(value: Any, path: str) -> str:
    text = _non_empty_str(value, path)
    if (
        "\\" in text
        or text.startswith("/")
        or _WINDOWS_DRIVE_RE.match(text)
        or any(part in ("", ".", "..") for part in text.split("/"))
    ):
        fail("invalid-value", path, "expected a normalized repository-relative path")
    return text


def _unique(items: Iterable[Any], path: str, key: Any = None) -> None:
    keys = [key(item) if key is not None else item for item in items]
    if len(set(keys)) != len(keys):
        fail("duplicate-item", path, "duplicate item")


@dataclass(frozen=True, slots=True)
class UnitDef:
    id: str
    dimension: str
    description: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "id", opaque_id(self.id, "unit.id"))
        object.__setattr__(self, "dimension", opaque_id(self.dimension, "unit.dimension"))
        object.__setattr__(self, "description", _non_empty_str(self.description, "unit.description"))


@dataclass(frozen=True, slots=True)
class PurposeProfile:
    id: str
    title: str
    description: str
    calibration_status: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "id", opaque_id(self.id, "purpose_profile.id"))
        object.__setattr__(self, "title", _non_empty_str(self.title, "purpose_profile.title"))
        object.__setattr__(self, "description", _non_empty_str(self.description, "purpose_profile.description"))
        status = _non_empty_str(self.calibration_status, "purpose_profile.calibration_status")
        if status not in {"calibrated", "uncalibrated"}:
            fail("invalid-value", "purpose_profile.calibration_status", "expected calibrated or uncalibrated")
        object.__setattr__(self, "calibration_status", status)


@dataclass(frozen=True, slots=True)
class DeterministicRule:
    id: str
    version: str
    kind: str
    description: str
    requires_calibration: bool
    parameters: tuple[str, ...]

    def __post_init__(self) -> None:
        object.__setattr__(self, "id", opaque_id(self.id, "rule.id"))
        object.__setattr__(self, "version", opaque_id(self.version, "rule.version"))
        kind = _non_empty_str(self.kind, "rule.kind")
        if kind != "deterministic":
            fail("invalid-value", "rule.kind", "v1 rule packs only accept deterministic rules")
        object.__setattr__(self, "kind", kind)
        object.__setattr__(self, "description", _non_empty_str(self.description, "rule.description"))
        if self.requires_calibration is not False:
            fail("invalid-value", "rule.requires_calibration", "deterministic rules cannot require calibration")
        raw_parameters = require_sequence(self.parameters, "rule.parameters")
        parameters = tuple(opaque_id(item, "rule.parameters[%d]" % index) for index, item in enumerate(raw_parameters))
        _unique(parameters, "rule.parameters")
        object.__setattr__(self, "parameters", tuple(sorted(parameters)))


@dataclass(frozen=True, slots=True)
class CalibrationSlot:
    id: str
    purpose_profile: str
    metric: str
    unit: str
    status: str
    value: int | float | None
    missing_reason: str | None
    fallback: str
    evidence_ref: str | None

    def __post_init__(self) -> None:
        object.__setattr__(self, "id", opaque_id(self.id, "calibration_slot.id"))
        object.__setattr__(self, "purpose_profile", opaque_id(self.purpose_profile, "calibration_slot.purpose_profile"))
        object.__setattr__(self, "metric", opaque_id(self.metric, "calibration_slot.metric"))
        object.__setattr__(self, "unit", opaque_id(self.unit, "calibration_slot.unit"))
        status = _non_empty_str(self.status, "calibration_slot.status")
        if status not in {"calibrated", "uncalibrated"}:
            fail("invalid-value", "calibration_slot.status", "expected calibrated or uncalibrated")
        fallback = _non_empty_str(self.fallback, "calibration_slot.fallback")
        if fallback not in {"degrade", "general_guidance"}:
            fail("invalid-value", "calibration_slot.fallback", "expected degrade or general_guidance")
        if status == "uncalibrated":
            if self.value is not None:
                fail("invalid-value", "calibration_slot.value", "uncalibrated slot must keep value null")
            if not isinstance(self.missing_reason, str) or not self.missing_reason.strip():
                fail("invalid-value", "calibration_slot.missing_reason", "uncalibrated slot requires a reason")
            if self.evidence_ref is not None:
                fail("invalid-value", "calibration_slot.evidence_ref", "uncalibrated slot cannot claim evidence")
        else:
            if self.value is None:
                fail("invalid-value", "calibration_slot.value", "calibrated slot requires a measured value")
            _non_negative_number(self.value, "calibration_slot.value")
            if self.missing_reason is not None:
                fail("invalid-value", "calibration_slot.missing_reason", "calibrated slot cannot carry a missing reason")
            if not isinstance(self.evidence_ref, str) or not self.evidence_ref.strip():
                fail("invalid-value", "calibration_slot.evidence_ref", "calibrated slot requires an evidence reference")
        object.__setattr__(self, "status", status)
        object.__setattr__(self, "fallback", fallback)


@dataclass(frozen=True, slots=True)
class HighRiskCategory:
    id: str
    version: str
    title: str
    disposition: str
    requires_explicit_commitment: bool
    facts: tuple[str, ...]

    def __post_init__(self) -> None:
        object.__setattr__(self, "id", opaque_id(self.id, "high_risk.category.id"))
        object.__setattr__(self, "version", opaque_id(self.version, "high_risk.category.version"))
        object.__setattr__(self, "title", _non_empty_str(self.title, "high_risk.category.title"))
        disposition = _non_empty_str(self.disposition, "high_risk.category.disposition")
        if disposition != "high_risk_block":
            fail("invalid-value", "high_risk.category.disposition", "approved categories must block high risk")
        object.__setattr__(self, "disposition", disposition)
        _bool(self.requires_explicit_commitment, "high_risk.category.requires_explicit_commitment")
        facts = require_sequence(self.facts, "high_risk.category.facts")
        if not facts:
            fail("invalid-value", "high_risk.category.facts", "at least one observable fact is required")
        normalized = tuple(_non_empty_str(item, "high_risk.category.facts[%d]" % index) for index, item in enumerate(facts))
        for fact in normalized:
            if not _FACT_RE.fullmatch(fact):
                fail("invalid-value", "high_risk.category.facts", "invalid fact identifier " + fact)
        _unique(normalized, "high_risk.category.facts")
        object.__setattr__(self, "facts", normalized)


@dataclass(frozen=True, slots=True)
class HighRiskPolicy:
    rule_version: str
    fixture: str
    content_sha256: str
    classification_sha256: str
    categories: tuple[HighRiskCategory, ...]

    def __post_init__(self) -> None:
        object.__setattr__(self, "rule_version", opaque_id(self.rule_version, "high_risk.rule_version"))
        object.__setattr__(self, "fixture", _relative_fixture_path(self.fixture, "high_risk.fixture"))
        object.__setattr__(self, "content_sha256", require_sha256(self.content_sha256, "high_risk.content_sha256"))
        object.__setattr__(
            self,
            "classification_sha256",
            require_sha256(self.classification_sha256, "high_risk.classification_sha256"),
        )
        raw_categories = require_sequence(self.categories, "high_risk.categories")
        if not raw_categories:
            fail("invalid-value", "high_risk.categories", "at least one approved category is required")
        categories = tuple(raw_categories)
        for index, category in enumerate(categories):
            if not isinstance(category, HighRiskCategory):
                fail("invalid-type", "high_risk.categories[%d]" % index, "expected HighRiskCategory")
            if category.version != self.rule_version:
                fail("invalid-value", "high_risk.categories[%d]" % index, "category version must match policy version")
        _unique(categories, "high_risk.categories", key=lambda category: category.id)
        object.__setattr__(self, "categories", categories)

    def category(self, category_id: str) -> HighRiskCategory | None:
        key = opaque_id(category_id, "category_id")
        for category in self.categories:
            if category.id == key:
                return category
        return None


@dataclass(frozen=True, slots=True)
class UnknownDisposition:
    missing_calibration: str
    unknown_metric: str
    unknown_rule: str
    uncalibrated_shading_signal: str

    def __post_init__(self) -> None:
        for field_name in ("missing_calibration", "unknown_metric", "unknown_rule", "uncalibrated_shading_signal"):
            value = _non_empty_str(getattr(self, field_name), "unknown_disposition." + field_name)
            if value != "degrade":
                fail("invalid-value", "unknown_disposition." + field_name, "unknown items must degrade, never pass or guess")
            object.__setattr__(self, field_name, value)


class CalibrationResolutionStatus(str, Enum):
    CALIBRATED = "calibrated"
    DEGRADED = "degraded"
    GENERAL_GUIDANCE = "general_guidance"


@dataclass(frozen=True, slots=True)
class CalibrationResolution:
    slot_id: str
    status: CalibrationResolutionStatus
    value: int | float | None
    unit: str | None
    reason: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "slot_id", opaque_id(self.slot_id, "resolution.slot_id"))
        status = self.status
        if not isinstance(status, CalibrationResolutionStatus):
            if isinstance(status, str):
                try:
                    status = CalibrationResolutionStatus(status)
                except ValueError:
                    fail("invalid-value", "resolution.status", "unknown calibration resolution status")
            else:
                fail("invalid-type", "resolution.status", "expected CalibrationResolutionStatus")
        object.__setattr__(self, "status", status)
        if status is CalibrationResolutionStatus.CALIBRATED:
            if self.value is None:
                fail("invalid-value", "resolution.value", "calibrated resolution requires a value")
            _non_negative_number(self.value, "resolution.value")
            if self.unit is None:
                fail("invalid-value", "resolution.unit", "calibrated resolution requires a unit")
            object.__setattr__(self, "unit", opaque_id(self.unit, "resolution.unit"))
            object.__setattr__(self, "reason", require_str(self.reason, "resolution.reason"))
        else:
            if self.value is not None:
                fail("invalid-value", "resolution.value", "uncalibrated resolution cannot fabricate a value")
            if self.unit is not None:
                object.__setattr__(self, "unit", opaque_id(self.unit, "resolution.unit"))
            object.__setattr__(self, "reason", _non_empty_str(self.reason, "resolution.reason"))

    def as_coverage_gap(self, domain: str | None = None) -> CoverageGap:
        if self.status is CalibrationResolutionStatus.CALIBRATED:
            fail("invalid-value", "resolution", "calibrated resolution has no coverage gap")
        gap_domain = self.slot_id if domain is None else opaque_id(domain, "domain")
        return CoverageGap(gap_domain, self.status.value, self.reason)

    def to_dict(self) -> dict[str, Any]:
        return {
            "slot_id": self.slot_id,
            "status": self.status.value,
            "value": self.value,
            "unit": self.unit,
            "reason": self.reason,
        }


@dataclass(frozen=True, slots=True)
class RulePack:
    schema_version: int
    status: str
    version: RulePackVersion
    units: tuple[UnitDef, ...]
    purpose_profiles: tuple[PurposeProfile, ...]
    rules: tuple[DeterministicRule, ...]
    calibration_slots: tuple[CalibrationSlot, ...]
    high_risk: HighRiskPolicy
    unknown_disposition: UnknownDisposition

    def unit(self, unit_id: str) -> UnitDef | None:
        key = opaque_id(unit_id, "unit_id")
        return next((unit for unit in self.units if unit.id == key), None)

    def profile(self, profile_id: str) -> PurposeProfile | None:
        key = opaque_id(profile_id, "profile_id")
        return next((profile for profile in self.purpose_profiles if profile.id == key), None)

    def rule(self, rule_id: str) -> DeterministicRule | None:
        key = opaque_id(rule_id, "rule_id")
        return next((rule for rule in self.rules if rule.id == key), None)

    def slot(self, slot_id: str) -> CalibrationSlot | None:
        key = opaque_id(slot_id, "slot_id")
        return next((slot for slot in self.calibration_slots if slot.id == key), None)

    def resolve_calibration(self, slot_id: str) -> CalibrationResolution:
        key = opaque_id(slot_id, "slot_id")
        slot = self.slot(key)
        if slot is None:
            return CalibrationResolution(
                slot_id=key,
                status=CalibrationResolutionStatus.DEGRADED,
                value=None,
                unit=None,
                reason=UNKNOWN_CALIBRATION_REASON,
            )
        if slot.status == "calibrated":
            return CalibrationResolution(
                slot_id=slot.id,
                status=CalibrationResolutionStatus.CALIBRATED,
                value=slot.value,
                unit=slot.unit,
                reason="",
            )
        status = (
            CalibrationResolutionStatus.GENERAL_GUIDANCE
            if slot.fallback == "general_guidance"
            else CalibrationResolutionStatus.DEGRADED
        )
        return CalibrationResolution(
            slot_id=slot.id,
            status=status,
            value=None,
            unit=slot.unit,
            reason=slot.missing_reason if slot.missing_reason is not None else "",
        )


def _parse_unit(value: Any, path: str) -> UnitDef:
    obj = require_object(value, path, ("id", "dimension", "description"))
    unit = UnitDef(obj["id"], obj["dimension"], obj["description"])
    expected = _UNIT_DIMENSIONS.get(unit.id)
    if expected is not None and expected != unit.dimension:
        fail("invalid-value", path + ".dimension", f"unit {unit.id} requires dimension {expected}")
    return unit


def _parse_profile(value: Any, path: str) -> PurposeProfile:
    obj = require_object(value, path, ("id", "title", "description", "calibration_status"))
    return PurposeProfile(obj["id"], obj["title"], obj["description"], obj["calibration_status"])


def _parse_rule(value: Any, path: str) -> DeterministicRule:
    obj = require_object(
        value,
        path,
        ("id", "version", "kind", "description", "requires_calibration", "parameters"),
    )
    requires_calibration = _bool(obj["requires_calibration"], path + ".requires_calibration")
    parameters = require_sequence(obj["parameters"], path + ".parameters")
    return DeterministicRule(
        id=obj["id"],
        version=obj["version"],
        kind=obj["kind"],
        description=obj["description"],
        requires_calibration=requires_calibration,
        parameters=tuple(parameters),
    )


def _parse_slot(value: Any, path: str, profiles: Mapping[str, PurposeProfile], units: Mapping[str, UnitDef]) -> CalibrationSlot:
    obj = require_object(
        value,
        path,
        (
            "id",
            "purpose_profile",
            "metric",
            "unit",
            "status",
            "value",
            "missing_reason",
            "fallback",
            "evidence_ref",
        ),
    )
    slot = CalibrationSlot(
        id=obj["id"],
        purpose_profile=obj["purpose_profile"],
        metric=obj["metric"],
        unit=obj["unit"],
        status=obj["status"],
        value=obj["value"],
        missing_reason=obj["missing_reason"],
        fallback=obj["fallback"],
        evidence_ref=obj["evidence_ref"],
    )
    if slot.purpose_profile not in profiles:
        fail("invalid-value", path + ".purpose_profile", "unknown purpose profile " + slot.purpose_profile)
    if slot.unit not in units:
        fail("invalid-value", path + ".unit", "unknown unit " + slot.unit)
    if slot.id in _V1_SLOTS:
        purpose, metric = slot.id.split(".", 1)
        if slot.purpose_profile != purpose:
            fail("invalid-value", path + ".purpose_profile", f"slot {slot.id} belongs to {purpose}")
        if slot.metric != metric:
            fail("invalid-value", path + ".metric", f"slot {slot.id} measures {metric}")
    expected_unit = _METRIC_UNITS.get(slot.metric)
    if expected_unit is not None and slot.unit != expected_unit:
        fail("invalid-value", path + ".unit", f"metric {slot.metric} requires unit {expected_unit}")
    if units[slot.unit].dimension == "count" and isinstance(slot.value, float) and not slot.value.is_integer():
        fail("invalid-value", path + ".value", "a count cannot have a fractional part")
    return slot


def _load_high_risk_fixture(
    fixture: str,
    rule_version: str,
    content_sha256: str,
    classification_sha256: str,
    repo_root: Path,
) -> list[Any]:
    fixture_path = (repo_root / fixture).resolve()
    try:
        inside = fixture_path.is_relative_to(repo_root)
    except AttributeError:
        inside = str(fixture_path).startswith(str(repo_root))
    if not inside:
        fail("invalid-value", "rulepack.high_risk_policy.fixture", "fixture escapes repository root")
    if not fixture_path.is_file():
        fail("missing-high-risk-fixture", "rulepack.high_risk_policy.fixture", "missing " + str(fixture_path))
    approved = parse_json_strict(fixture_path.read_text(encoding="utf-8"))
    if not isinstance(approved, Mapping):
        fail("invalid-type", "high_risk.fixture", "expected object")
    if approved.get("version") != 1 or isinstance(approved.get("version"), bool):
        fail("invalid-value", "high_risk.fixture.version", "expected version 1")
    if approved.get("rule_version") != rule_version:
        fail("high-risk-version-mismatch", "rulepack.high_risk_policy.rule_version", "fixture version differs")
    if approved.get("status") != "approved":
        fail("invalid-value", "high_risk.fixture.status", "only approved high-risk policy may be loaded")
    if sha256_json(approved) != content_sha256:
        fail("digest-mismatch", "rulepack.high_risk_policy.content_sha256", "approved fixture content changed")
    raw_categories = approved.get("categories")
    if not isinstance(raw_categories, list) or not raw_categories:
        fail("invalid-value", "high_risk.fixture.categories", "expected non-empty categories")
    if sha256_json(raw_categories) != classification_sha256:
        fail(
            "digest-mismatch",
            "rulepack.high_risk_policy.classification_sha256",
            "approved classification digest mismatch",
        )
    return raw_categories


def _parse_high_risk_category(raw: Any, path: str) -> HighRiskCategory:
    if not isinstance(raw, Mapping):
        fail("invalid-type", path, "expected object")
    for key in ("id", "version", "title", "disposition", "applicability", "observable_evidence"):
        if key not in raw:
            fail("missing-field", path, "missing field " + key)
    applicability = raw["applicability"]
    if not isinstance(applicability, Mapping) or "requires_explicit_commitment" not in applicability:
        fail("invalid-value", path + ".applicability", "missing requires_explicit_commitment")
    evidence = raw["observable_evidence"]
    if not isinstance(evidence, list) or not evidence:
        fail("invalid-value", path + ".observable_evidence", "expected non-empty list")
    facts: list[str] = []
    for evidence_index, row in enumerate(evidence):
        row_path = "%s.observable_evidence[%d]" % (path, evidence_index)
        if not isinstance(row, Mapping):
            fail("invalid-type", row_path, "expected object")
        if "fact" not in row or "threshold" not in row:
            fail("missing-field", row_path, "missing fact or threshold")
        if row["threshold"] is not None:
            fail("invalid-value", row_path + ".threshold", "approved v1 facts cannot invent thresholds")
        fact = _non_empty_str(row["fact"], row_path + ".fact")
        if not _FACT_RE.fullmatch(fact):
            fail("invalid-value", row_path + ".fact", "invalid fact identifier " + fact)
        facts.append(fact)
    return HighRiskCategory(
        id=raw["id"],
        version=raw["version"],
        title=raw["title"],
        disposition=raw["disposition"],
        requires_explicit_commitment=_bool(
            applicability["requires_explicit_commitment"], path + ".applicability.requires_explicit_commitment"
        ),
        facts=tuple(facts),
    )


def _parse_high_risk_policy(
    value: Any,
    repo_root: Path,
    embedded_high_risk_categories: Any | None = None,
) -> HighRiskPolicy:
    obj = require_object(
        value,
        "rulepack.high_risk_policy",
        ("rule_version", "fixture", "content_sha256", "classification_sha256"),
    )
    rule_version = opaque_id(obj["rule_version"], "rulepack.high_risk_policy.rule_version")
    fixture = _relative_fixture_path(obj["fixture"], "rulepack.high_risk_policy.fixture")
    content_sha256 = require_sha256(obj["content_sha256"], "rulepack.high_risk_policy.content_sha256")
    classification_sha256 = require_sha256(
        obj["classification_sha256"], "rulepack.high_risk_policy.classification_sha256"
    )
    if embedded_high_risk_categories is None:
        raw_categories = _load_high_risk_fixture(
            fixture, rule_version, content_sha256, classification_sha256, repo_root
        )
    else:
        raw_categories = list(require_sequence(embedded_high_risk_categories, "packaged_policy.high_risk_categories"))
        if not raw_categories:
            fail("invalid-value", "packaged_policy.high_risk_categories", "expected non-empty categories")
        if sha256_json(raw_categories) != classification_sha256:
            fail(
                "digest-mismatch",
                "packaged_policy.high_risk_categories",
                "approved classification digest mismatch",
            )
    categories = tuple(
        _parse_high_risk_category(raw, "high_risk.categories[%d]" % index)
        for index, raw in enumerate(raw_categories)
    )
    return HighRiskPolicy(
        rule_version=rule_version,
        fixture=fixture,
        content_sha256=content_sha256,
        classification_sha256=classification_sha256,
        categories=categories,
    )


def _parse_unknown_disposition(value: Any) -> UnknownDisposition:
    obj = require_object(
        value,
        "rulepack.unknown_disposition",
        ("missing_calibration", "unknown_metric", "unknown_rule", "uncalibrated_shading_signal"),
    )
    return UnknownDisposition(
        missing_calibration=obj["missing_calibration"],
        unknown_metric=obj["unknown_metric"],
        unknown_rule=obj["unknown_rule"],
        uncalibrated_shading_signal=obj["uncalibrated_shading_signal"],
    )


def _parse_rulepack_identity(
    obj: Mapping[str, Any],
    expected_pack_version: str | None,
) -> tuple[int, str, str, str]:
    schema_version = obj["version"]
    if isinstance(schema_version, bool) or not isinstance(schema_version, int):
        fail("invalid-type", "rulepack.version", "expected integer schema version")
    if schema_version != RULEPACK_SCHEMA_VERSION:
        fail("unsupported-version", "rulepack.version", "unsupported schema version %r" % schema_version)
    status = _non_empty_str(obj["status"], "rulepack.status")
    if status in _EXPIRED_STATUSES:
        fail("expired-version", "rulepack.status", "rule pack is " + status)
    if status != "active":
        fail("invalid-value", "rulepack.status", "expected active status")
    pack_obj = require_object(obj["pack"], "rulepack.pack", ("id", "version"))
    pack_id = opaque_id(pack_obj["id"], "rulepack.pack.id")
    pack_version = opaque_id(pack_obj["version"], "rulepack.pack.version")
    if pack_version not in SUPPORTED_PACK_VERSIONS:
        fail("unsupported-version", "rulepack.pack.version", "unsupported pack version " + pack_version)
    if expected_pack_version is not None:
        expected = opaque_id(expected_pack_version, "expected_pack_version")
        if pack_version != expected:
            fail(
                "expired-version",
                "rulepack.pack.version",
                "pack version %s does not match expected %s" % (pack_version, expected),
            )
    return schema_version, status, pack_id, pack_version


def _parse_rulepack_units(obj: Mapping[str, Any]) -> tuple[tuple[UnitDef, ...], dict[str, UnitDef]]:
    raw_units = require_sequence(obj["units"], "rulepack.units")
    if not raw_units:
        fail("invalid-value", "rulepack.units", "at least one unit is required")
    units = tuple(_parse_unit(item, "rulepack.units[%d]" % index) for index, item in enumerate(raw_units))
    _unique(units, "rulepack.units", key=lambda unit: unit.id)
    return units, {unit.id: unit for unit in units}


def _parse_rulepack_profiles(
    obj: Mapping[str, Any],
) -> tuple[tuple[PurposeProfile, ...], dict[str, PurposeProfile]]:
    raw_profiles = require_sequence(obj["purpose_profiles"], "rulepack.purpose_profiles")
    if not raw_profiles:
        fail("invalid-value", "rulepack.purpose_profiles", "at least one purpose profile is required")
    profiles = tuple(
        _parse_profile(item, "rulepack.purpose_profiles[%d]" % index) for index, item in enumerate(raw_profiles)
    )
    _unique(profiles, "rulepack.purpose_profiles", key=lambda profile: profile.id)
    return profiles, {profile.id: profile for profile in profiles}


def _parse_rulepack_rules(obj: Mapping[str, Any]) -> tuple[DeterministicRule, ...]:
    raw_rules = require_sequence(obj["rules"], "rulepack.rules")
    if not raw_rules:
        fail("invalid-value", "rulepack.rules", "at least one deterministic rule is required")
    rules = tuple(_parse_rule(item, "rulepack.rules[%d]" % index) for index, item in enumerate(raw_rules))
    _unique(rules, "rulepack.rules", key=lambda rule: rule.id)
    return rules


def _parse_rulepack_slots(
    obj: Mapping[str, Any],
    profile_map: Mapping[str, PurposeProfile],
    unit_map: Mapping[str, UnitDef],
) -> tuple[CalibrationSlot, ...]:
    raw_slots = require_sequence(obj["calibration_slots"], "rulepack.calibration_slots")
    if not raw_slots:
        fail("invalid-value", "rulepack.calibration_slots", "at least one calibration slot is required")
    slots = tuple(
        _parse_slot(item, "rulepack.calibration_slots[%d]" % index, profile_map, unit_map)
        for index, item in enumerate(raw_slots)
    )
    _unique(slots, "rulepack.calibration_slots", key=lambda slot: slot.id)
    return slots


def _check_profile_calibration(
    profiles: tuple[PurposeProfile, ...],
    slots: tuple[CalibrationSlot, ...],
) -> None:
    for profile in profiles:
        profile_slots = [slot for slot in slots if slot.purpose_profile == profile.id]
        if not profile_slots:
            fail("invalid-value", "rulepack.purpose_profiles", "profile %s has no calibration slot" % profile.id)
        expected_status = "calibrated" if all(slot.status == "calibrated" for slot in profile_slots) else "uncalibrated"
        if profile.calibration_status != expected_status:
            fail(
                "invalid-value",
                "rulepack.purpose_profiles",
                "profile %s calibration_status must be %s" % (profile.id, expected_status),
            )


def _parse_rulepack(
    data: Any,
    *,
    repo_root: Path | str | None = None,
    expected_pack_version: str | None = "v1",
    embedded_high_risk_categories: Any | None = None,
) -> RulePack:
    """内部解析入口；内嵌分类只供包内已批准策略加载器使用。"""
    if not isinstance(data, Mapping):
        fail("invalid-type", "rulepack", "expected object")
    obj = require_object(
        data,
        "rulepack",
        (
            "version",
            "status",
            "pack",
            "units",
            "purpose_profiles",
            "rules",
            "calibration_slots",
            "high_risk_policy",
            "unknown_disposition",
        ),
    )
    schema_version, status, pack_id, pack_version = _parse_rulepack_identity(obj, expected_pack_version)
    units, unit_map = _parse_rulepack_units(obj)
    profiles, profile_map = _parse_rulepack_profiles(obj)
    rules = _parse_rulepack_rules(obj)
    slots = _parse_rulepack_slots(obj, profile_map, unit_map)
    _check_profile_calibration(profiles, slots)
    root = Path(repo_root).resolve() if repo_root is not None else Path(__file__).resolve().parents[5]
    high_risk = _parse_high_risk_policy(obj["high_risk_policy"], root, embedded_high_risk_categories)
    unknown_disposition = _parse_unknown_disposition(obj["unknown_disposition"])
    digest = sha256_json(obj)
    version = RulePackVersion(pack_id, pack_version, digest)
    return RulePack(
        schema_version=schema_version,
        status=status,
        version=version,
        units=units,
        purpose_profiles=profiles,
        rules=rules,
        calibration_slots=slots,
        high_risk=high_risk,
        unknown_disposition=unknown_disposition,
    )


def parse_rulepack(
    data: Any,
    *,
    repo_root: Path | str | None = None,
    expected_pack_version: str | None = "v1",
) -> RulePack:
    """严格解析规则包；未知字段、过期／不支持版本、引用或摘要不符均拒绝。"""
    return _parse_rulepack(data, repo_root=repo_root, expected_pack_version=expected_pack_version)


def load_rulepack(
    path: Path | str,
    *,
    repo_root: Path | str | None = None,
    expected_pack_version: str | None = "v1",
) -> RulePack:
    file_path = Path(path)
    if not file_path.is_file():
        fail("missing-rulepack", "path", "missing rule pack fixture")
    data = parse_json_strict(file_path.read_text(encoding="utf-8"))
    return parse_rulepack(data, repo_root=repo_root, expected_pack_version=expected_pack_version)
