# -*- coding: utf-8 -*-
"""Hard and planned budget evaluation over 4.6 evaluated observations and 6.8 rule packs.

User hard limits are never relaxed by the evaluator: an exceeded hard budget emits an
unmet finding with an explicit tradeoff and the verdict fails even when coverage gaps
exist. Planned values are advisory plans; exceeding one is reported and may be adjusted
explicitly with source and reason history, without turning it into a hard requirement.
Unknown metrics, missing performance measurements, unit conflicts, base-only views and
missing instance coverage produce coverage gaps and degrade instead of fabricating a
number or a pass. No generic triangle or instance cap is hardcoded.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from enum import Enum
from typing import Any, Iterable, Mapping

from . import coverage as cov
from . import rulepacks as rp
from . import types as ev
from . import verdict as vd

__all__ = [
    "BUDGET_DOMAIN",
    "Budget",
    "BudgetAdjustment",
    "BudgetEvaluation",
    "BudgetEvaluationState",
    "BudgetKind",
    "BudgetMeasurement",
    "BudgetMeasurementStatus",
    "HARD_BUDGET_RULE",
    "OBSERVE_EXTRACTOR",
    "SUPPORTED_METRICS",
    "adjust_planned_budget",
    "evaluate_budgets",
    "parse_budget",
    "parse_budgets",
]

BUDGET_DOMAIN = "budget"
HARD_BUDGET_RULE = "hard-budget-limit"
OBSERVE_EXTRACTOR = ev.ExtractorVersion("observe", "1")
SUPPORTED_METRICS = {
    "triangle-count": "count",
    "instance-count": "count",
}
_MEASURED_STATUSES = frozenset({"within", "hard_exceeded", "planned_exceeded"})


class BudgetKind(str, Enum):
    HARD = "hard"
    PLANNED = "planned"


class BudgetMeasurementStatus(str, Enum):
    WITHIN = "within"
    HARD_EXCEEDED = "hard_exceeded"
    PLANNED_EXCEEDED = "planned_exceeded"
    UNMEASURED = "unmeasured"
    UNIT_CONFLICT = "unit_conflict"


class BudgetEvaluationState(str, Enum):
    NO_BUDGETS = "no_budgets"
    WITHIN = "within"
    PLANNED_EXCEEDED = "planned_exceeded"
    UNMET = "unmet"
    DEGRADED = "degraded"


def _number(value: Any, path: str) -> int | float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        cov.fail("invalid-type", path, "expected non-negative finite number")
    if isinstance(value, int):
        if value < 0:
            cov.fail("invalid-value", path, "expected non-negative number")
        return value
    if not math.isfinite(value) or value < 0 or (value == 0 and math.copysign(1.0, value) < 0):
        cov.fail("invalid-value", path, "expected finite non-negative number")
    return value


def _text(value: Any, path: str) -> str:
    return ev.require_str(value, path, non_empty=True)


@dataclass(frozen=True, slots=True)
class BudgetAdjustment:
    previous_limit: int | float
    new_limit: int | float
    previous_source: str
    new_source: str
    reason: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "previous_limit", _number(self.previous_limit, "adjustment.previous_limit"))
        object.__setattr__(self, "new_limit", _number(self.new_limit, "adjustment.new_limit"))
        object.__setattr__(self, "previous_source", _text(self.previous_source, "adjustment.previous_source"))
        object.__setattr__(self, "new_source", _text(self.new_source, "adjustment.new_source"))
        object.__setattr__(self, "reason", _text(self.reason, "adjustment.reason"))

    def to_dict(self) -> dict[str, Any]:
        return {
            "previous_limit": self.previous_limit,
            "new_limit": self.new_limit,
            "previous_source": self.previous_source,
            "new_source": self.new_source,
            "reason": self.reason,
        }


@dataclass(frozen=True, slots=True)
class Budget:
    kind: BudgetKind
    metric: str
    unit: str
    scope: str
    limit: int | float
    source: str
    history: tuple[BudgetAdjustment, ...] = ()

    def __post_init__(self) -> None:
        object.__setattr__(self, "kind", ev.require_enum(self.kind, BudgetKind, "budget.kind"))
        object.__setattr__(self, "metric", _text(self.metric, "budget.metric"))
        object.__setattr__(self, "unit", _text(self.unit, "budget.unit"))
        object.__setattr__(self, "scope", _text(self.scope, "budget.scope"))
        object.__setattr__(self, "limit", _number(self.limit, "budget.limit"))
        object.__setattr__(self, "source", _text(self.source, "budget.source"))
        history = tuple(cov.require_sequence(self.history, "budget.history"))
        if any(not isinstance(item, BudgetAdjustment) for item in history):
            cov.fail("invalid-type", "budget.history", "expected BudgetAdjustment entries")
        object.__setattr__(self, "history", history)

    @property
    def is_hard(self) -> bool:
        return self.kind is BudgetKind.HARD

    @property
    def is_planned(self) -> bool:
        return self.kind is BudgetKind.PLANNED

    def to_dict(self) -> dict[str, Any]:
        return {
            "kind": self.kind.value,
            "metric": self.metric,
            "unit": self.unit,
            "scope": self.scope,
            "limit": self.limit,
            "source": self.source,
        }

    def to_record(self) -> dict[str, Any]:
        return {**self.to_dict(), "history": [item.to_dict() for item in self.history]}

    @classmethod
    def from_dict(cls, value: Any) -> "Budget":
        obj = cov.require_object(
            value, "budget", ("kind", "metric", "unit", "scope", "limit", "source")
        )
        return cls(obj["kind"], obj["metric"], obj["unit"], obj["scope"], obj["limit"], obj["source"])


@dataclass(frozen=True, slots=True)
class BudgetMeasurement:
    index: int
    kind: BudgetKind
    metric: str
    unit: str
    scope: str
    limit: int | float
    source: str
    history: tuple[BudgetAdjustment, ...]
    status: BudgetMeasurementStatus
    measured_value: int | float | None
    measured_unit: str | None
    detail: str
    tradeoff: str | None
    can_adjust_planned: bool
    gaps: tuple[cov.CoverageGap, ...]

    def __post_init__(self) -> None:
        object.__setattr__(self, "kind", ev.require_enum(self.kind, BudgetKind, "measurement.kind"))
        object.__setattr__(self, "status", ev.require_enum(self.status, BudgetMeasurementStatus, "measurement.status"))
        object.__setattr__(self, "history", tuple(cov.require_sequence(self.history, "measurement.history")))
        object.__setattr__(self, "gaps", tuple(cov.require_sequence(self.gaps, "measurement.gaps")))
        object.__setattr__(self, "detail", _text(self.detail, "measurement.detail"))

    def to_dict(self) -> dict[str, Any]:
        return {
            "index": self.index,
            "kind": self.kind.value,
            "metric": self.metric,
            "unit": self.unit,
            "scope": self.scope,
            "limit": self.limit,
            "source": self.source,
            "history": [item.to_dict() for item in self.history],
            "status": self.status.value,
            "measured_value": self.measured_value,
            "measured_unit": self.measured_unit,
            "detail": self.detail,
            "tradeoff": self.tradeoff,
            "can_adjust_planned": self.can_adjust_planned,
            "gaps": [gap.to_dict() for gap in self.gaps],
        }


@dataclass(frozen=True, slots=True)
class BudgetEvaluation:
    rule_pack: ev.RulePackVersion
    observation_view: str
    observation_digest: str
    target: Mapping[str, Any]
    measurements: tuple[BudgetMeasurement, ...]
    planned_exceeded: tuple[BudgetMeasurement, ...]
    unmet: tuple[BudgetMeasurement, ...]
    findings: tuple[vd.Finding, ...]
    coverage: cov.Coverage
    rule_result: vd.RuleResult | None
    verdict: vd.Verdict | None
    state: BudgetEvaluationState

    def __post_init__(self) -> None:
        object.__setattr__(self, "state", ev.require_enum(self.state, BudgetEvaluationState, "budget_evaluation.state"))
        object.__setattr__(self, "measurements", tuple(cov.require_sequence(self.measurements, "budget_evaluation.measurements")))
        object.__setattr__(self, "planned_exceeded", tuple(cov.require_sequence(self.planned_exceeded, "budget_evaluation.planned_exceeded")))
        object.__setattr__(self, "unmet", tuple(cov.require_sequence(self.unmet, "budget_evaluation.unmet")))
        object.__setattr__(self, "findings", tuple(cov.require_sequence(self.findings, "budget_evaluation.findings")))
        object.__setattr__(self, "target", ev.freeze_json(self.target, "budget_evaluation.target"))

    def to_dict(self) -> dict[str, Any]:
        return ev.thaw_json(
            ev.freeze_json(
                {
                    "rule_pack": self.rule_pack.to_dict(),
                    "observation_view": self.observation_view,
                    "observation_digest": self.observation_digest,
                    "target": self.target,
                    "measurements": [item.to_dict() for item in self.measurements],
                    "planned_exceeded": [item.index for item in self.planned_exceeded],
                    "unmet": [item.index for item in self.unmet],
                    "findings": [finding.to_dict() for finding in self.findings],
                    "coverage": self.coverage.to_dict(),
                    "rule_result": self.rule_result.to_dict() if self.rule_result is not None else None,
                    "verdict": self.verdict.to_dict() if self.verdict is not None else None,
                    "state": self.state.value,
                },
                "budget_evaluation",
            )
        )


def parse_budget(raw: Any) -> Budget:
    if isinstance(raw, Budget):
        return raw
    if not isinstance(raw, Mapping):
        cov.fail("invalid-type", "budget", "expected object")
    return Budget.from_dict(raw)


def parse_budgets(raw_budgets: Any) -> tuple[Budget, ...]:
    items = cov.require_sequence(raw_budgets, "budgets")
    return tuple(parse_budget(item) for item in items)


def adjust_planned_budget(
    budget: Budget,
    new_limit: int | float,
    *,
    source: str,
    reason: str,
) -> Budget:
    if not isinstance(budget, Budget):
        cov.fail("invalid-type", "budget", "expected Budget")
    if budget.kind is not BudgetKind.PLANNED:
        cov.fail("hard-budget-immutable", "budget.kind", "hard budgets cannot be adjusted or relaxed")
    limit = _number(new_limit, "budget.limit")
    new_source = _text(source, "budget.source")
    why = _text(reason, "budget.reason")
    record = BudgetAdjustment(budget.limit, limit, budget.source, new_source, why)
    return Budget(
        BudgetKind.PLANNED,
        budget.metric,
        budget.unit,
        budget.scope,
        limit,
        new_source,
        budget.history + (record,),
    )


def _coverage_from_observe(payload: Mapping[str, Any]) -> cov.Coverage:
    raw = payload.get("coverage")
    raw = raw if isinstance(raw, Mapping) else {}
    view = payload.get("view")
    covered: list[str] = []
    gaps: list[cov.CoverageGap] = []
    if view == "evaluated":
        if raw.get("evaluated") is True and raw.get("complete") is True:
            covered.append("geometry-evaluated")
        else:
            unknown = raw.get("unknown")
            detail = "; ".join(str(item) for item in unknown) if isinstance(unknown, list) and unknown else "evaluated observation is incomplete"
            gaps.append(cov.CoverageGap("evaluated-observation", "observation_incomplete", detail))
        instances = raw.get("instances")
        instances = instances if isinstance(instances, Mapping) else {}
        if instances.get("covered") is True:
            covered.append("instances")
        else:
            gaps.append(
                cov.CoverageGap(
                    "instance-count",
                    "instance_measurement_unavailable",
                    "instance coverage is unavailable in this observation",
                )
            )
    else:
        gaps.append(
            cov.CoverageGap(
                "evaluated-observation",
                "evaluated_view_required",
                "budget measurement requires an evaluated observation",
            )
        )
    if gaps:
        return cov.Coverage.partial(covered, gaps) if covered else cov.Coverage.unavailable(gaps)
    return cov.Coverage.complete(covered)


def _revision_vector_from_observe(payload: Mapping[str, Any], target: ev.ResourceRef) -> ev.RevisionVector:
    raw = payload.get("revisions")
    if isinstance(raw, ev.RevisionVector):
        refs = {entry.id: entry for entry in raw.entries}
    else:
        refs = {}
        if isinstance(raw, Mapping):
            for resource_id, entry in raw.items():
                if not isinstance(entry, Mapping) or entry.get("status", "live") != "live":
                    continue
                revision = entry.get("revision")
                kind = entry.get("kind")
                generation = entry.get("generation", 0)
                if isinstance(revision, bool) or not isinstance(revision, int) or revision < 1:
                    continue
                if not isinstance(kind, str):
                    continue
                if isinstance(generation, bool) or not isinstance(generation, int) or generation < 0:
                    generation = 0
                try:
                    refs[str(resource_id)] = ev.ResourceRef(str(resource_id), kind, revision, generation)
                except ev.EvaluationValidationError:
                    continue
    if target.id not in refs:
        cov.fail("invalid-value", "observation.revisions", "target revision is missing or not live")
    if refs[target.id] != target:
        cov.fail("invalid-value", "observation.revisions", "target revision does not match target")
    return ev.RevisionVector(tuple(refs.values()))


def _observation_from_mapping(payload: Mapping[str, Any]) -> ev.Observation:
    obj = cov.require_object(
        payload,
        "observation",
        ("target", "view", "revisions", "digest", "coverage", "data"),
        ("observation_id",),
    )
    target = ev.ResourceRef.from_dict(obj["target"])
    revisions = _revision_vector_from_observe(obj, target)
    data = obj["data"]
    if not isinstance(data, Mapping):
        cov.fail("invalid-type", "observation.data", "expected JSON object")
    observation_id = obj.get("observation_id") or "observe:" + target.id
    return ev.Observation(
        observation_id=observation_id,
        target=target,
        view=obj["view"],
        revisions=revisions,
        digest=obj["digest"],
        extractor=OBSERVE_EXTRACTOR,
        coverage=_coverage_from_observe(obj),
        data=data,
    )


def _normalize_observation(observation: Any) -> ev.Observation:
    if isinstance(observation, ev.Observation):
        return observation
    if isinstance(observation, Mapping):
        return _observation_from_mapping(observation)
    cov.fail("invalid-type", "observation", "expected Observation or 4.6 observation mapping")


def _rulepack_metric_units(rulepack: rp.RulePack) -> dict[str, set[str]]:
    mapping: dict[str, set[str]] = {}
    for slot in rulepack.calibration_slots:
        mapping.setdefault(slot.metric, set()).add(slot.unit)
    return mapping


def _gap(index: int, reason: str, detail: str) -> cov.CoverageGap:
    return cov.CoverageGap(BUDGET_DOMAIN, reason, "budget[%d]: %s" % (index, detail))


def _unmeasured(
    budget: Budget,
    index: int,
    status: BudgetMeasurementStatus,
    detail: str,
    gap_reason: str,
) -> BudgetMeasurement:
    return BudgetMeasurement(
        index=index,
        kind=budget.kind,
        metric=budget.metric,
        unit=budget.unit,
        scope=budget.scope,
        limit=budget.limit,
        source=budget.source,
        history=budget.history,
        status=status,
        measured_value=None,
        measured_unit=None,
        detail=detail,
        tradeoff=None,
        can_adjust_planned=budget.is_planned,
        gaps=(_gap(index, gap_reason, detail),),
    )


def _unit_conflict(budget: Budget, index: int, expected: str) -> BudgetMeasurement:
    detail = "metric %s requires unit %s, got %s" % (budget.metric, expected, budget.unit)
    return _unmeasured(budget, index, BudgetMeasurementStatus.UNIT_CONFLICT, detail, "unit_conflict")


def _measure_supported(
    observation: ev.Observation,
    budget: Budget,
    index: int,
) -> BudgetMeasurement:
    if observation.view.value != "evaluated" or "geometry-evaluated" not in observation.coverage.covered:
        reason = "evaluated_view_required" if observation.view.value != "evaluated" else "observation_incomplete"
        detail = "evaluated geometry observation is required for %s" % budget.metric
        return _unmeasured(budget, index, BudgetMeasurementStatus.UNMEASURED, detail, reason)
    if budget.metric == "instance-count" and "instances" not in observation.coverage.covered:
        detail = "instance measurement is missing from observation coverage"
        return _unmeasured(
            budget, index, BudgetMeasurementStatus.UNMEASURED, detail, "instance_measurement_unavailable"
        )
    counts = observation.data.get("counts")
    field = "triangles" if budget.metric == "triangle-count" else "instances"
    value = counts.get(field) if isinstance(counts, Mapping) else None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        detail = "observation data.counts.%s is unavailable" % field
        return _unmeasured(budget, index, BudgetMeasurementStatus.UNMEASURED, detail, "missing_metric_measurement")
    measured = _number(value, "measurement.measured_value")
    expected_unit = SUPPORTED_METRICS[budget.metric]
    if budget.kind is BudgetKind.HARD:
        if measured <= budget.limit:
            status = BudgetMeasurementStatus.WITHIN
            detail = "measured %s %s <= hard limit %s" % (measured, expected_unit, budget.limit)
            tradeoff = None
        else:
            status = BudgetMeasurementStatus.HARD_EXCEEDED
            detail = "measured %s %s > hard limit %s" % (measured, expected_unit, budget.limit)
            tradeoff = (
                "hard budget unmet: %s measured %s %s > hard limit %s (scope=%s, source=%s); "
                "reduce the resource or obtain explicit user-approved change; agent cannot relax hard limits"
                % (budget.metric, measured, expected_unit, budget.limit, budget.scope, budget.source)
            )
    else:
        if measured <= budget.limit:
            status = BudgetMeasurementStatus.WITHIN
            detail = "measured %s %s <= planned limit %s" % (measured, expected_unit, budget.limit)
        else:
            status = BudgetMeasurementStatus.PLANNED_EXCEEDED
            detail = "planned budget exceeded: measured %s %s > planned limit %s; adjust explicitly with source and reason" % (
                measured,
                expected_unit,
                budget.limit,
            )
        tradeoff = None
    return BudgetMeasurement(
        index=index,
        kind=budget.kind,
        metric=budget.metric,
        unit=budget.unit,
        scope=budget.scope,
        limit=budget.limit,
        source=budget.source,
        history=budget.history,
        status=status,
        measured_value=measured,
        measured_unit=expected_unit,
        detail=detail,
        tradeoff=tradeoff,
        can_adjust_planned=budget.is_planned,
        gaps=(),
    )


def _measure_one(
    observation: ev.Observation,
    budget: Budget,
    index: int,
    rulepack: rp.RulePack,
    slot_units: Mapping[str, set[str]],
) -> BudgetMeasurement:
    known_units = {unit.id for unit in rulepack.units}
    if budget.unit not in known_units:
        return _unit_conflict(budget, index, "a unit defined in rulepack")
    if budget.metric in SUPPORTED_METRICS:
        expected = SUPPORTED_METRICS[budget.metric]
        if expected not in known_units:
            return _unit_conflict(budget, index, expected)
        if budget.unit != expected:
            return _unit_conflict(budget, index, expected)
        return _measure_supported(observation, budget, index)
    if budget.metric in slot_units:
        units = slot_units[budget.metric]
        expected = ",".join(sorted(units))
        if budget.unit not in units:
            return _unit_conflict(budget, index, expected)
        detail = "metric %s requires measured performance data not present in evaluated geometry observation" % budget.metric
        return _unmeasured(
            budget, index, BudgetMeasurementStatus.UNMEASURED, detail, "missing_performance_measurement"
        )
    disposition = rulepack.unknown_disposition.unknown_metric
    detail = "metric %s is not a supported evaluated-geometry metric (disposition=%s)" % (
        budget.metric,
        disposition,
    )
    return _unmeasured(budget, index, BudgetMeasurementStatus.UNMEASURED, detail, "unknown_metric")


def _result_coverage(measurements: Iterable[BudgetMeasurement]) -> cov.Coverage:
    gaps: list[cov.CoverageGap] = []
    measured = False
    for item in measurements:
        gaps.extend(item.gaps)
        if item.status.value in _MEASURED_STATUSES:
            measured = True
    if gaps:
        return cov.Coverage.partial([BUDGET_DOMAIN], gaps) if measured else cov.Coverage.unavailable(gaps)
    return cov.Coverage.complete([BUDGET_DOMAIN])


def _findings(measurements: Iterable[BudgetMeasurement]) -> tuple[vd.Finding, ...]:
    findings: list[vd.Finding] = []
    for item in measurements:
        if item.status is not BudgetMeasurementStatus.HARD_EXCEEDED:
            continue
        locator = vd.Locator(
            "budget",
            {
                "index": item.index,
                "kind": item.kind.value,
                "metric": item.metric,
                "unit": item.unit,
                "scope": item.scope,
                "limit": item.limit,
                "measured": item.measured_value,
                "source": item.source,
            },
        )
        findings.append(
            vd.Finding(
                finding_id="budget-hard-%d" % item.index,
                rule_id=HARD_BUDGET_RULE,
                code="hard_budget_exceeded",
                message=item.tradeoff or item.detail,
                locator=locator,
            )
        )
    return tuple(sorted(findings, key=lambda finding: finding.finding_id))


def _empty_evaluation(rulepack: rp.RulePack, observation: ev.Observation) -> BudgetEvaluation:
    return BudgetEvaluation(
        rule_pack=rulepack.version,
        observation_view=observation.view.value,
        observation_digest=observation.digest,
        target=observation.target.to_dict(),
        measurements=(),
        planned_exceeded=(),
        unmet=(),
        findings=(),
        coverage=cov.Coverage.complete([BUDGET_DOMAIN]),
        rule_result=None,
        verdict=None,
        state=BudgetEvaluationState.NO_BUDGETS,
    )


def evaluate_budgets(observation: Any, budgets: Any, rulepack: Any) -> BudgetEvaluation:
    if not isinstance(rulepack, rp.RulePack):
        cov.fail("invalid-type", "rulepack", "expected RulePack")
    if rulepack.rule(HARD_BUDGET_RULE) is None:
        cov.fail("invalid-value", "rulepack.rules", "missing hard-budget-limit rule")
    obs = _normalize_observation(observation)
    parsed = parse_budgets(budgets)
    if not parsed:
        return _empty_evaluation(rulepack, obs)
    slot_units = _rulepack_metric_units(rulepack)
    measurements = tuple(
        _measure_one(obs, item, index, rulepack, slot_units) for index, item in enumerate(parsed)
    )
    coverage = _result_coverage(measurements)
    findings = _findings(measurements)
    if findings:
        rule_result = vd.RuleResult.failed(HARD_BUDGET_RULE, findings, coverage=coverage)
    elif coverage.gaps:
        rule_result = vd.RuleResult.degraded(HARD_BUDGET_RULE, coverage=coverage)
    else:
        rule_result = vd.RuleResult.passed(HARD_BUDGET_RULE, coverage=coverage)
    verdict = vd.judge(
        rule_pack=rulepack.version,
        observations=[obs],
        results=[rule_result],
        required_rules=[HARD_BUDGET_RULE],
        required_coverage=[BUDGET_DOMAIN],
    )
    planned_exceeded = tuple(
        item for item in measurements if item.status is BudgetMeasurementStatus.PLANNED_EXCEEDED
    )
    unmet = tuple(item for item in measurements if item.status is BudgetMeasurementStatus.HARD_EXCEEDED)
    if findings:
        state = BudgetEvaluationState.UNMET
    elif any(item.status in {BudgetMeasurementStatus.UNMEASURED, BudgetMeasurementStatus.UNIT_CONFLICT} for item in measurements) or verdict.state is vd.VerdictState.DEGRADED:
        state = BudgetEvaluationState.DEGRADED
    elif planned_exceeded:
        state = BudgetEvaluationState.PLANNED_EXCEEDED
    else:
        state = BudgetEvaluationState.WITHIN
    return BudgetEvaluation(
        rule_pack=rulepack.version,
        observation_view=obs.view.value,
        observation_digest=obs.digest,
        target=obs.target.to_dict(),
        measurements=measurements,
        planned_exceeded=planned_exceeded,
        unmet=unmet,
        findings=findings,
        coverage=coverage,
        rule_result=rule_result,
        verdict=verdict,
        state=state,
    )
