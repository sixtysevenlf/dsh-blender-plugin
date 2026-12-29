# -*- coding: utf-8 -*-
"""Budget evaluation contract: hard/planned separation, units, coverage and history."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT / "blender" / "python") not in sys.path:
    sys.path.insert(0, str(ROOT / "blender" / "python"))

from dsh_blender_runtime.modeling.evaluation import budgets as bg  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import coverage as cov  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import rulepacks as rp  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import types as ev  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import verdict as vd  # noqa: E402

RULEPACK = ROOT / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json"
RID = "00000000-0000-4000-8000-000000000001"
DIGEST = "a" * 64


def pack():
    return rp.load_rulepack(RULEPACK, repo_root=ROOT)


def budget(kind="hard", metric="triangle-count", unit="count", scope="Cube", limit=100, source="user:task#budget"):
    return {
        "kind": kind,
        "metric": metric,
        "unit": unit,
        "scope": scope,
        "limit": limit,
        "source": source,
    }


def observe_payload(*, view="evaluated", triangles=108, instances=0, complete=True, instances_covered=True, unknown=None):
    return {
        "target": {"id": RID, "kind": "object", "revision": 1, "generation": 0},
        "view": view,
        "revisions": {
            RID: {"kind": "object", "generation": 0, "revision": 1, "status": "live", "name": "Cube"}
        },
        "digest": DIGEST,
        "coverage": {
            "view": view,
            "evaluated": view == "evaluated",
            "complete": complete,
            "modifiers": [],
            "modifiers_applied": view == "evaluated",
            "instances": {"covered": instances_covered, "count": instances if instances_covered else 0},
            "unknown": list(unknown or []),
        },
        "data": {
            "space": "world",
            "counts": {
                "vertices": 8,
                "edges": 12,
                "faces": 6,
                "triangles": triangles,
                "boundary_edges": 0,
                "loose_edges": 0,
                "objects": 1,
                "instances": instances,
            },
            "bounds": {"min": [0, 0, 0], "max": [1, 1, 1], "size": [1, 1, 1]},
            "empty": False,
            "vertices": [],
            "edges": [],
            "faces": [],
            "material_indices": [],
            "normals": None,
        },
    }


def typed_observation(*, triangles=108, instances=0):
    target = ev.ResourceRef(RID, "object", 1, 0)
    return ev.Observation(
        observation_id="obs-budget",
        target=target,
        view="evaluated",
        revisions=ev.RevisionVector([target]),
        digest=DIGEST,
        extractor=ev.ExtractorVersion("observe", "1"),
        coverage=cov.Coverage.complete(["geometry-evaluated", "instances"]),
        data={"counts": {"triangles": triangles, "instances": instances}},
    )


def test_parse_budget_is_closed_and_validates_kind_limit_and_text():
    parsed = bg.parse_budget(budget(kind="planned", limit=12.5))
    assert parsed.kind is bg.BudgetKind.PLANNED and parsed.is_planned and not parsed.is_hard
    assert parsed.to_dict() == budget(kind="planned", limit=12.5)
    assert parsed.history == ()
    assert bg.parse_budgets([]) == ()
    for bad in (
        {**budget(), "extra": 1},
        {k: v for k, v in budget().items() if k != "source"},
        budget(kind="recommended"),
        budget(metric=""),
        budget(unit=""),
        budget(scope=""),
        budget(source=""),
        budget(limit=-1),
        budget(limit=True),
        budget(limit=float("nan")),
        budget(limit=float("inf")),
        budget(limit="100"),
    ):
        with pytest.raises(ev.EvaluationValidationError):
            bg.parse_budget(bad)
    with pytest.raises(ev.EvaluationValidationError):
        bg.parse_budgets([budget(), "not-a-budget"])


def test_adjust_planned_budget_records_source_and_reason_but_hard_is_immutable():
    planned = bg.parse_budget(budget(kind="planned", limit=50, source="plan:initial"))
    adjusted = bg.adjust_planned_budget(
        planned, 150, source="user:plan-v2", reason="renegotiated delivery target"
    )
    assert adjusted.limit == 150 and adjusted.source == "user:plan-v2"
    assert adjusted.to_dict()["limit"] == 150 and adjusted.to_dict()["source"] == "user:plan-v2"
    assert len(adjusted.history) == 1
    record = adjusted.history[0]
    assert record.previous_limit == 50 and record.new_limit == 150
    assert record.previous_source == "plan:initial" and record.new_source == "user:plan-v2"
    assert record.reason == "renegotiated delivery target"
    assert adjusted.to_record()["history"][0]["reason"] == "renegotiated delivery target"
    again = bg.adjust_planned_budget(adjusted, 200, source="user:plan-v3", reason="second review")
    assert [entry.new_limit for entry in again.history] == [150, 200]
    hard = bg.parse_budget(budget(kind="hard", limit=50, source="user:hard"))
    with pytest.raises(ev.EvaluationValidationError) as blocked:
        bg.adjust_planned_budget(hard, 1000, source="agent", reason="too many triangles")
    assert blocked.value.code == "hard-budget-immutable"
    for bad in (
        lambda: bg.adjust_planned_budget(planned, -1, source="user", reason="r"),
        lambda: bg.adjust_planned_budget(planned, 100, source="", reason="r"),
        lambda: bg.adjust_planned_budget(planned, 100, source="user", reason=" "),
    ):
        with pytest.raises(ev.EvaluationValidationError):
            bad()


def test_hard_triangle_budget_uses_evaluated_counts_and_fails_when_unmet():
    rulepack = pack()
    observation = observe_payload(triangles=108)
    failed = bg.evaluate_budgets(observation, [budget(limit=100)], rulepack)
    measurement = failed.measurements[0]
    assert measurement.status is bg.BudgetMeasurementStatus.HARD_EXCEEDED
    assert measurement.measured_value == 108 and measurement.measured_unit == "count"
    assert failed.state is bg.BudgetEvaluationState.UNMET
    assert failed.verdict.state is vd.VerdictState.FAIL
    assert failed.verdict.rule_version == rulepack.version
    assert failed.rule_result.outcome is vd.VerdictState.FAIL
    assert failed.findings and failed.findings[0].code == "hard_budget_exceeded"
    assert failed.findings[0].rule_id == "hard-budget-limit"
    locator = failed.findings[0].locator.data
    assert locator["metric"] == "triangle-count" and locator["limit"] == 100
    assert locator["measured"] == 108 and locator["unit"] == "count"
    assert measurement.tradeoff and "108" in measurement.tradeoff and "100" in measurement.tradeoff
    passed = bg.evaluate_budgets(observation, [budget(limit=108)], rulepack)
    assert passed.measurements[0].status is bg.BudgetMeasurementStatus.WITHIN
    assert passed.state is bg.BudgetEvaluationState.WITHIN
    assert passed.verdict.state is vd.VerdictState.PASS and not passed.findings
    assert passed.verdict.rule_version == rulepack.version
    assert passed.verdict.evidence and passed.verdict.evidence[0].rule_version == rulepack.version
    typed = bg.evaluate_budgets(typed_observation(triangles=108), [budget(limit=100)], rulepack)
    assert typed.measurements[0].measured_value == 108
    assert typed.verdict.state is vd.VerdictState.FAIL


def test_base_observation_cannot_satisfy_budget_from_base_counts():
    rulepack = pack()
    base = observe_payload(view="base", triangles=12)
    result = bg.evaluate_budgets(base, [budget(limit=20)], rulepack)
    assert result.measurements[0].status is bg.BudgetMeasurementStatus.UNMEASURED
    assert result.measurements[0].measured_value is None
    assert result.state is bg.BudgetEvaluationState.DEGRADED
    assert result.verdict.state is vd.VerdictState.DEGRADED
    assert any(gap.reason == "evaluated_view_required" for gap in result.coverage.gaps)


def test_instance_budget_requires_instance_coverage_and_degrades_when_missing():
    rulepack = pack()
    observation = observe_payload(triangles=36, instances=3)
    failed = bg.evaluate_budgets(
        observation, [budget(metric="instance-count", limit=2, source="user:task#instances")], rulepack
    )
    assert failed.measurements[0].measured_value == 3
    assert failed.measurements[0].status is bg.BudgetMeasurementStatus.HARD_EXCEEDED
    assert failed.verdict.state is vd.VerdictState.FAIL
    passed = bg.evaluate_budgets(
        observation, [budget(metric="instance-count", limit=3, source="user:task#instances")], rulepack
    )
    assert passed.measurements[0].status is bg.BudgetMeasurementStatus.WITHIN
    assert passed.verdict.state is vd.VerdictState.PASS
    missing = observe_payload(triangles=36, instances=3, instances_covered=False)
    degraded = bg.evaluate_budgets(
        missing, [budget(metric="instance-count", limit=10, source="user:task#instances")], rulepack
    )
    assert degraded.measurements[0].status is bg.BudgetMeasurementStatus.UNMEASURED
    assert degraded.measurements[0].measured_value is None
    assert degraded.state is bg.BudgetEvaluationState.DEGRADED
    assert degraded.verdict.state is vd.VerdictState.DEGRADED
    reasons = {gap.reason for gap in degraded.coverage.gaps}
    assert "instance_measurement_unavailable" in reasons


def test_planned_exceeded_is_adjustable_with_history_and_never_a_hard_failure():
    rulepack = pack()
    observation = observe_payload(triangles=108)
    planned = bg.parse_budget(budget(kind="planned", limit=50, source="plan:initial"))
    result = bg.evaluate_budgets(observation, [planned], rulepack)
    measurement = result.measurements[0]
    assert measurement.status is bg.BudgetMeasurementStatus.PLANNED_EXCEEDED
    assert measurement.can_adjust_planned is True and measurement.tradeoff is None
    assert result.state is bg.BudgetEvaluationState.PLANNED_EXCEEDED
    assert result.verdict.state is vd.VerdictState.PASS and not result.findings
    assert [item.index for item in result.planned_exceeded] == [0]
    adjusted = bg.adjust_planned_budget(
        planned, 150, source="user:plan-v2", reason="approved higher plan"
    )
    rerun = bg.evaluate_budgets(observation, [adjusted], rulepack)
    assert rerun.measurements[0].status is bg.BudgetMeasurementStatus.WITHIN
    assert rerun.state is bg.BudgetEvaluationState.WITHIN
    assert rerun.measurements[0].limit == 150 and rerun.measurements[0].source == "user:plan-v2"
    assert rerun.measurements[0].history[0].reason == "approved higher plan"
    assert rerun.verdict.state is vd.VerdictState.PASS
    hard = bg.parse_budget(budget(kind="hard", limit=50, source="user:hard"))
    with pytest.raises(ev.EvaluationValidationError) as blocked:
        bg.adjust_planned_budget(hard, 150, source="agent", reason="relax")
    assert blocked.value.code == "hard-budget-immutable"


def test_unit_conflict_unknown_metric_and_missing_performance_degrade_without_numbers():
    rulepack = pack()
    observation = observe_payload(triangles=108)
    cases = [
        (budget(unit="length-mm"), "unit_conflict"),
        (budget(unit="furlongs"), "unit_conflict"),
        (budget(metric="instance-count", unit="duration-ms"), "unit_conflict"),
        (budget(metric="draw-calls", unit="count"), "unknown_metric"),
        (budget(metric="render-duration", unit="duration-ms", limit=1000), "missing_performance_measurement"),
        (budget(metric="texture-memory", unit="memory-mb", limit=512), "missing_performance_measurement"),
    ]
    for raw, reason in cases:
        result = bg.evaluate_budgets(observation, [raw], rulepack)
        measurement = result.measurements[0]
        assert measurement.measured_value is None, raw
        assert measurement.measured_unit is None, raw
        assert measurement.status in {bg.BudgetMeasurementStatus.UNMEASURED, bg.BudgetMeasurementStatus.UNIT_CONFLICT}
        assert result.state is bg.BudgetEvaluationState.DEGRADED, raw
        assert result.verdict.state is vd.VerdictState.DEGRADED, raw
        assert reason in {gap.reason for gap in result.coverage.gaps}, (raw, result.coverage.gaps)
        if raw["metric"] == "triangle-count" and raw["unit"] != "count":
            assert measurement.status is bg.BudgetMeasurementStatus.UNIT_CONFLICT
            assert measurement.detail and "count" in measurement.detail


def test_hard_unmet_dominates_degraded_and_empty_budgets_infer_no_caps():
    rulepack = pack()
    observation = observe_payload(triangles=108)
    mixed = bg.evaluate_budgets(
        observation,
        [budget(limit=100), budget(metric="draw-calls", unit="count", limit=10)],
        rulepack,
    )
    assert mixed.state is bg.BudgetEvaluationState.UNMET
    assert mixed.verdict.state is vd.VerdictState.FAIL
    assert mixed.findings and mixed.coverage.gaps
    assert mixed.coverage.status is cov.CoverageStatus.PARTIAL
    empty = bg.evaluate_budgets(observation, [], rulepack)
    assert empty.state is bg.BudgetEvaluationState.NO_BUDGETS
    assert empty.measurements == () and empty.verdict is None and empty.findings == ()
    assert empty.planned_exceeded == () and empty.unmet == ()
    with pytest.raises(ev.EvaluationValidationError):
        bg.evaluate_budgets(observation, [budget()], "not-a-rulepack")
