"""Real Blender 4.2 semantics for evaluated hard/planned budgets, units and degradation."""

import json
import sys
from pathlib import Path

import bmesh
import bpy

ROOT = Path(__file__).resolve().parents[4]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / "blender/python"))

from dsh_blender_runtime.modeling import observe, resources, revisions  # noqa: E402
from dsh_blender_runtime.modeling.evaluation import budgets, rulepacks, types, verdict  # noqa: E402

CUBE_VERTS = [
    (0.0, 0.0, 0.0),
    (1.0, 0.0, 0.0),
    (1.0, 1.0, 0.0),
    (0.0, 1.0, 0.0),
    (0.0, 0.0, 1.0),
    (1.0, 0.0, 1.0),
    (1.0, 1.0, 1.0),
    (0.0, 1.0, 1.0),
]
CUBE_FACES = [
    (0, 3, 2, 1),
    (4, 5, 6, 7),
    (0, 1, 5, 4),
    (1, 2, 6, 5),
    (2, 3, 7, 6),
    (3, 0, 4, 7),
]


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    resources.reset_session_cache()


def rulepack():
    path = ROOT / "tests" / "fixtures" / "modeling" / "evaluation-rules-v1.json"
    return rulepacks.load_rulepack(path, repo_root=ROOT)


def budget(kind="hard", metric="triangle-count", unit="count", scope="Cube", limit=100, source="user:task#budget"):
    return {
        "kind": kind,
        "metric": metric,
        "unit": unit,
        "scope": scope,
        "limit": limit,
        "source": source,
    }


def cube_object(name="Cube"):
    mesh = bpy.data.meshes.new(name + "Mesh")
    mesh.from_pydata(CUBE_VERTS, [], CUBE_FACES)
    mesh.update()
    ob = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(ob)
    resources.adopt(mesh, "mesh")
    return ob, mesh


def evaluated_triangle_truth(ob):
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    evaluated = ob.evaluated_get(depsgraph)
    mesh = evaluated.to_mesh()
    assert mesh is not None
    try:
        bm = bmesh.new()
        try:
            bm.from_mesh(mesh)
            return sum(max(len(face.verts) - 2, 0) for face in bm.faces)
        finally:
            bm.free()
    finally:
        evaluated.to_mesh_clear()


def instance_truth(ob):
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    count = 0
    triangles = 0
    for instance in depsgraph.object_instances:
        if not instance.is_instance:
            continue
        parent = getattr(instance, "parent", None)
        original = getattr(parent, "original", None) if parent is not None else None
        if parent is not ob and original is not ob:
            continue
        count += 1
        mesh = instance.object.to_mesh()
        assert mesh is not None
        try:
            triangles += sum(max(len(poly.vertices) - 2, 0) for poly in mesh.polygons)
        finally:
            instance.object.to_mesh_clear()
    return count, triangles


def expect_error(code, call):
    try:
        call()
    except types.EvaluationValidationError as error:
        assert error.code == code, (error.code, code, error.detail)
        return error
    raise AssertionError("expected EvaluationValidationError %s" % code)


def assert_measurement(result, index, status, measured=None, limit=None, source=None):
    item = result.measurements[index]
    assert item.status is status, (item.status, status, item.detail)
    if measured is not None:
        assert item.measured_value == measured, (item.measured_value, measured)
    if limit is not None:
        assert item.limit == limit
    if source is not None:
        assert item.source == source
    return item


def evaluated_triangle_hard_budget():
    reset()
    pack = rulepack()
    ob, mesh = cube_object("BevelBudget")
    mesh_ref = resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    modifier = ob.modifiers.new("Bevel", "BEVEL")
    modifier.width = 0.1
    modifier.segments = 2
    modifier.limit_method = "ANGLE"
    resources.adopt_modifier(ob, modifier)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"])["target"]
    base = observe.observe(obj_ref, "base")
    evaluated = observe.observe(obj_ref, "evaluated")
    truth = evaluated_triangle_truth(ob)
    assert evaluated["data"]["counts"]["triangles"] == truth == 108
    assert base["data"]["counts"]["triangles"] == 12
    assert evaluated["coverage"]["complete"] is True
    failed = budgets.evaluate_budgets(evaluated, [budget(limit=100, scope=ob.name)], pack)
    item = assert_measurement(failed, 0, budgets.BudgetMeasurementStatus.HARD_EXCEEDED, measured=truth, limit=100)
    assert item.measured_value == evaluated["data"]["counts"]["triangles"]
    assert failed.state is budgets.BudgetEvaluationState.UNMET
    assert failed.verdict.state is verdict.VerdictState.FAIL
    assert failed.rule_result.outcome is verdict.VerdictState.FAIL
    assert failed.verdict.rule_version == pack.version
    finding = failed.findings[0]
    assert finding.code == "hard_budget_exceeded" and finding.rule_id == "hard-budget-limit"
    assert finding.locator.data["measured"] == 108 and finding.locator.data["limit"] == 100
    assert item.tradeoff and "108" in item.tradeoff and "100" in item.tradeoff
    passed = budgets.evaluate_budgets(evaluated, [budget(limit=108, scope=ob.name)], pack)
    assert_measurement(passed, 0, budgets.BudgetMeasurementStatus.WITHIN, measured=108, limit=108)
    assert passed.state is budgets.BudgetEvaluationState.WITHIN
    assert passed.verdict.state is verdict.VerdictState.PASS and not passed.findings
    base_result = budgets.evaluate_budgets(base, [budget(limit=20, scope=ob.name)], pack)
    assert_measurement(base_result, 0, budgets.BudgetMeasurementStatus.UNMEASURED)
    assert base_result.measurements[0].measured_value is None
    assert base_result.state is budgets.BudgetEvaluationState.DEGRADED
    assert base_result.verdict.state is verdict.VerdictState.DEGRADED
    assert any(gap.reason == "evaluated_view_required" for gap in base_result.coverage.gaps)
    assert mesh_ref["id"] in evaluated["revisions"]
    return {
        "evaluated_triangles": truth,
        "base_triangles": base["data"]["counts"]["triangles"],
        "hard_100": failed.state.value,
        "hard_100_verdict": failed.verdict.state.value,
        "hard_108_verdict": passed.verdict.state.value,
        "base_rejected": base_result.state.value,
    }


def _gn_instance_object():
    mesh = bpy.data.meshes.new("InstanceBaseMesh")
    ob = bpy.data.objects.new("InstanceBudget", mesh)
    bpy.context.scene.collection.objects.link(ob)
    tree = bpy.data.node_groups.new("GNBudgetInstanceTree", "GeometryNodeTree")
    tree.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    group_out = tree.nodes.new("NodeGroupOutput")
    line = tree.nodes.new("GeometryNodeMeshLine")
    line.inputs["Count"].default_value = 3
    line.inputs["Start Location"].default_value = (0.0, 0.0, 0.0)
    line.inputs["Offset"].default_value = (2.0, 0.0, 0.0)
    cube = tree.nodes.new("GeometryNodeMeshCube")
    instance_on_points = tree.nodes.new("GeometryNodeInstanceOnPoints")
    tree.links.new(line.outputs["Mesh"], instance_on_points.inputs["Points"])
    tree.links.new(cube.outputs["Mesh"], instance_on_points.inputs["Instance"])
    tree.links.new(instance_on_points.outputs["Instances"], group_out.inputs["Geometry"])
    modifier = ob.modifiers.new("GeometryNodes", "NODES")
    modifier.node_group = tree
    resources.adopt(mesh, "mesh")
    obj_ref = resources.adopt(ob, "object")
    resources.adopt(tree, "node_tree")
    resources.adopt_modifier(ob, modifier)
    obj_ref = revisions.commit_change(obj_ref, ["modifiers"])["target"]
    return ob, obj_ref


def instances_hard_budget():
    reset()
    pack = rulepack()
    ob, obj_ref = _gn_instance_object()
    evaluated = observe.observe(obj_ref, "evaluated")
    instances, triangles = instance_truth(ob)
    assert instances == 3 and triangles == 36
    assert evaluated["data"]["counts"]["instances"] == instances == 3
    assert evaluated["coverage"]["instances"] == {"covered": True, "count": 3}
    failed = budgets.evaluate_budgets(
        evaluated, [budget(metric="instance-count", limit=2, scope=ob.name, source="user:task#instances")], pack
    )
    assert_measurement(failed, 0, budgets.BudgetMeasurementStatus.HARD_EXCEEDED, measured=3, limit=2)
    assert failed.measurements[0].measured_value == evaluated["data"]["counts"]["instances"]
    assert failed.verdict.state is verdict.VerdictState.FAIL
    passed = budgets.evaluate_budgets(
        evaluated, [budget(metric="instance-count", limit=3, scope=ob.name, source="user:task#instances")], pack
    )
    assert_measurement(passed, 0, budgets.BudgetMeasurementStatus.WITHIN, measured=3, limit=3)
    assert passed.verdict.state is verdict.VerdictState.PASS
    return {
        "instances": instances,
        "triangles": triangles,
        "hard_2": failed.state.value,
        "hard_3_verdict": passed.verdict.state.value,
    }


def planned_adjust_and_history():
    reset()
    pack = rulepack()
    ob, _ = cube_object("PlanBudget")
    obj_ref = resources.adopt(ob, "object")
    evaluated = observe.observe(obj_ref, "evaluated")
    assert evaluated["data"]["counts"]["triangles"] == 12
    planned = budgets.parse_budget(budget(kind="planned", limit=5, scope=ob.name, source="plan:initial"))
    result = budgets.evaluate_budgets(evaluated, [planned], pack)
    item = assert_measurement(result, 0, budgets.BudgetMeasurementStatus.PLANNED_EXCEEDED, measured=12, limit=5)
    assert item.can_adjust_planned is True and item.tradeoff is None
    assert result.state is budgets.BudgetEvaluationState.PLANNED_EXCEEDED
    assert result.verdict.state is verdict.VerdictState.PASS and not result.findings
    assert [entry.index for entry in result.planned_exceeded] == [0]
    adjusted = budgets.adjust_planned_budget(
        planned, 20, source="user:plan-v2", reason="approved delivery plan increase"
    )
    rerun = budgets.evaluate_budgets(evaluated, [adjusted], pack)
    assert_measurement(rerun, 0, budgets.BudgetMeasurementStatus.WITHIN, measured=12, limit=20, source="user:plan-v2")
    assert rerun.state is budgets.BudgetEvaluationState.WITHIN
    assert rerun.verdict.state is verdict.VerdictState.PASS
    record = rerun.measurements[0].history[0]
    assert record.previous_limit == 5 and record.new_limit == 20
    assert record.previous_source == "plan:initial" and record.new_source == "user:plan-v2"
    assert record.reason == "approved delivery plan increase"
    hard = budgets.parse_budget(budget(kind="hard", limit=5, scope=ob.name, source="user:hard"))
    error = expect_error(
        "hard-budget-immutable",
        lambda: budgets.adjust_planned_budget(hard, 20, source="agent", reason="relax"),
    )
    assert error.path == "budget.kind" or error.code == "hard-budget-immutable"
    return {
        "planned_before": result.state.value,
        "planned_after": rerun.state.value,
        "history_reason": record.reason,
        "hard_adjust": "hard-budget-immutable",
    }


def degraded_unknown_performance_unit():
    reset()
    pack = rulepack()
    ob, _ = cube_object("DegradeBudget")
    obj_ref = resources.adopt(ob, "object")
    evaluated = observe.observe(obj_ref, "evaluated")
    assert evaluated["data"]["counts"]["triangles"] == 12
    raw = [
        budget(metric="draw-calls", unit="count", limit=10, scope=ob.name, source="user:unknown"),
        budget(metric="render-duration", unit="duration-ms", limit=1000, scope=ob.name, source="user:perf"),
        budget(metric="triangle-count", unit="length-mm", limit=100, scope=ob.name, source="user:unit"),
    ]
    result = budgets.evaluate_budgets(evaluated, raw, pack)
    assert [item.measured_value for item in result.measurements] == [None, None, None]
    assert [item.measured_unit for item in result.measurements] == [None, None, None]
    assert result.measurements[0].status is budgets.BudgetMeasurementStatus.UNMEASURED
    assert result.measurements[1].status is budgets.BudgetMeasurementStatus.UNMEASURED
    assert result.measurements[2].status is budgets.BudgetMeasurementStatus.UNIT_CONFLICT
    assert result.state is budgets.BudgetEvaluationState.DEGRADED
    assert result.verdict.state is verdict.VerdictState.DEGRADED
    reasons = {gap.reason for gap in result.coverage.gaps}
    assert {"unknown_metric", "missing_performance_measurement", "unit_conflict"} <= reasons
    empty = budgets.evaluate_budgets(evaluated, [], pack)
    assert empty.state is budgets.BudgetEvaluationState.NO_BUDGETS
    assert empty.measurements == () and empty.verdict is None
    return {
        "statuses": [item.status.value for item in result.measurements],
        "reasons": sorted(reasons),
        "verdict": result.verdict.state.value,
        "empty": empty.state.value,
    }


def main():
    if not __debug__ or not bpy.app.background or bpy.data.filepath or bpy.app.version[:2] != (4, 2):
        raise RuntimeError("requires a fresh Blender 4.2 background process with assertions enabled")
    cases = {
        "evaluated_triangle_hard_budget": evaluated_triangle_hard_budget,
        "instances_hard_budget": instances_hard_budget,
        "planned_adjust_and_history": planned_adjust_and_history,
        "degraded_unknown_performance_unit": degraded_unknown_performance_unit,
    }
    snapshot = {}
    for case_id, run_case in cases.items():
        snapshot[case_id] = run_case()
        print("EVAL_BUDGET_STACK_CASE " + case_id + " " + json.dumps(snapshot[case_id], sort_keys=True), flush=True)
    print("EVAL_BUDGET_STACK " + json.dumps(snapshot, sort_keys=True), flush=True)


if __name__ == "__main__":
    main()
