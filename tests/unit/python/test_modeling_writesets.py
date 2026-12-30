# -*- coding: utf-8 -*-
"""Pure-logic WritePlan derivation, validation and scope policy (no bpy)."""

import copy
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import coordination, intents, resources, writesets  # noqa: E402


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def expect_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError " + code)


def bevel_add_args(target):
    return {"target": target, "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "keep_live"}


def test_declared_modifier_plans_have_accurate_sets_and_scope():
    target = ref("object")
    modifier = ref("modifier", 2)
    plan = writesets.derive_write_plan(intents.BEVEL_ADD, bevel_add_args(target))
    assert plan["validated"] is True and plan["version"] == 1
    assert plan["verb"] == intents.BEVEL_ADD
    assert plan["reads"] == [target["id"]]
    assert plan["writes"] == [target["id"]]
    assert plan["consumes"] == [] and plan["deletes"] == [] and plan["affected"] == [target["id"]]
    assert plan["scope"] == {"kind": "resources", "resources": [target["id"]]}
    assert plan["exclusive_scope"] is False and plan["unbounded"] is False
    assert plan["global_reads"] == [] and plan["global_writes"] == []

    bake_plan = writesets.derive_write_plan(intents.BEVEL_ADD, {**bevel_add_args(target), "persistence": "bake"})
    assert bake_plan["scope"] == {"kind": "resources", "resources": [target["id"]]}
    assert bake_plan["consumes"] == [] and bake_plan["deletes"] == []

    set_args = {"target": target, "modifier": modifier, "width_mm": 50.0}
    set_plan = writesets.derive_write_plan(intents.BEVEL_SET, set_args)
    assert set( set_plan["reads"]) == {target["id"], modifier["id"]}
    assert set_plan["writes"] == [target["id"], modifier["id"]]
    assert set_plan["consumes"] == [] and set_plan["deletes"] == []
    assert set(set_plan["scope"]["resources"]) == {target["id"], modifier["id"]}

    move_plan = writesets.derive_write_plan(intents.MODIFIER_MOVE, {"target": target, "modifier": modifier, "index": 0})
    assert set(move_plan["writes"]) == {target["id"], modifier["id"]} and move_plan["deletes"] == []
    enable_plan = writesets.derive_write_plan(intents.MODIFIER_ENABLE, {"target": target, "modifier": modifier, "enabled": False})
    assert set(enable_plan["writes"]) == {target["id"], modifier["id"]}
    remove_plan = writesets.derive_write_plan(intents.MODIFIER_REMOVE, {"target": target, "modifier": modifier})
    assert set(remove_plan["writes"]) == {target["id"], modifier["id"]}
    assert remove_plan["deletes"] == [modifier["id"]] and remove_plan["consumes"] == []
    bake_modifier_plan = writesets.derive_write_plan(intents.MODIFIER_BAKE, {
        "target": target, "modifier": modifier, "persistence": "bake"})
    assert bake_modifier_plan["deletes"] == [modifier["id"]]
    assert set(bake_modifier_plan["scope"]["resources"]) == {target["id"], modifier["id"]}


def test_boolean_plans_separate_read_dependency_from_explicit_consumption():
    target = ref("object")
    cutter = ref("object", 2)
    keep_live = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target, "cutter": cutter, "operation": "difference", "persistence": "keep_live"})
    assert set(keep_live["reads"]) == {target["id"], cutter["id"]}
    assert keep_live["writes"] == [target["id"]]
    assert keep_live["consumes"] == [] and keep_live["deletes"] == []
    assert keep_live["affected"] == [target["id"]]
    assert keep_live["scope"] == {"kind": "resources", "resources": [target["id"]]}
    assert keep_live["exclusive_scope"] is False
    assert cutter["id"] not in keep_live["scope"]["resources"]

    bake = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target, "cutter": cutter, "operation": "union", "persistence": "bake"})
    assert bake["consumes"] == [] and bake["deletes"] == []
    assert bake["scope"] == {"kind": "resources", "resources": [target["id"]]}

    consume = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target, "cutter": cutter, "operation": "difference",
        "persistence": "bake", "consume_cutter": True})
    assert consume["writes"] == [target["id"]]
    assert consume["consumes"] == [cutter["id"]] and consume["deletes"] == [cutter["id"]]
    assert cutter["id"] in consume["affected"]
    assert set(consume["scope"]["resources"]) == {target["id"], cutter["id"]}
    assert set(consume["reads"]) == {target["id"], cutter["id"]}


def test_internal_intents_and_unbounded_custom_intent_mark_exclusive():
    mesh = ref("mesh")
    material = ref("material")
    tree = ref("node_tree")
    obj = ref("object")
    modifier = ref("modifier", 2)
    for verb, target, kind in (
        ("mesh_data_write", mesh, "mesh"),
        ("material_write", material, "material"),
        ("gn_graph_write", tree, "node_tree"),
    ):
        intent = intents.build_internal_intent(verb, [target])
        plan = writesets.derive_write_plan(intent)
        assert plan["verb"] == verb and plan["writes"] == [target["id"]]
        assert plan["consumes"] == [] and plan["deletes"] == []
        assert plan["scope"] == {"kind": "resources", "resources": [target["id"]]}
        assert plan["exclusive_scope"] is False and plan["unbounded"] is False
        assert target["kind"] == kind

    instance = intents.build_internal_intent("gn_instance_write", [obj, modifier])
    instance_plan = writesets.derive_write_plan(instance)
    assert instance_plan["writes"] == [obj["id"], modifier["id"]]
    assert set(instance_plan["scope"]["resources"]) == {obj["id"], modifier["id"]}
    assert instance_plan["exclusive_scope"] is False

    for effect in intents.GLOBAL_STATE_EFFECTS:
        global_intent = intents.build_internal_intent("global_state_write", effect=effect)
        plan = writesets.derive_write_plan(global_intent)
        assert plan["exclusive_scope"] is True
        assert plan["scope"] == {"kind": "exclusive"}
        assert plan["global_writes"] == [effect]
        assert "scene.active_object" in plan["global_reads"] and "scene.selection" in plan["global_reads"]
        assert plan["writes"] == [] and plan["consumes"] == [] and plan["deletes"] == []
        assert coordination.scope_decision({"kind": "resources", "resources": [obj["id"]]}, plan)["ok"] is False
        assert coordination.scope_decision({"kind": "exclusive"}, plan)["ok"] is True

    custom = intents.build_custom_intent("raw_bpy_script", targets=[obj])
    plan = writesets.derive_write_plan(custom)
    assert plan["exclusive_scope"] is True and plan["unbounded"] is True
    assert plan["scope"] == {"kind": "exclusive"}
    assert plan["writes"] == [] and plan["consumes"] == [] and plan["deletes"] == []
    assert plan["reads"] == [obj["id"]]
    assert "unclassified_intent" in plan["reasons"]
    assert coordination.scope_decision({"kind": "resources", "resources": [obj["id"]]}, plan)["ok"] is False
    assert coordination.scope_decision({"kind": "exclusive"}, plan)["ok"] is True

    expect_error("invalid_params", lambda: intents.build_internal_intent("mesh_data_write", [obj]))
    expect_error("invalid_params", lambda: intents.build_internal_intent("unknown_write", [obj]))
    expect_error("invalid_params", lambda: intents.build_internal_intent("global_state_write", effect="scene.bogus"))
    expect_error("invalid_params", lambda: intents.build_custom_intent(""))


def test_custom_intent_names_never_select_bounded_planners():
    obj, modifier, tree = ref(), ref("modifier"), ref("node_tree")
    collisions = {
        "gn_instance_write": [obj, modifier], "global_state_write": [obj], "mesh_data_write": [ref("mesh")],
        "material_write": [ref("material")], "gn_graph_write": [tree], "gn_create": [obj], "gn_attach": [obj, tree],
        intents.BOOLEAN_ADD: [obj, ref()], intents.GN_ADD: [tree],
    }
    for verb, targets in collisions.items():
        custom = intents.build_custom_intent(verb, targets=targets, parameters={"key": "scene.selection"})
        plan = writesets.derive_write_plan(custom)
        assert plan["intent"] == custom and plan["verb"] == verb
        assert plan["unbounded"] and plan["exclusive_scope"] and plan["scope"] == {"kind": "exclusive"}, verb
        assert plan["reads"] == sorted(item["id"] for item in targets)
        assert not any(plan[key] for key in ("writes", "consumes", "deletes", "affected", "global_writes"))
        assert not coordination.scope_decision({"kind": "resources", "resources": plan["reads"]}, plan)["ok"]
        assert coordination.scope_decision({"kind": "exclusive"}, plan)["ok"]


def test_unbounded_intent_cannot_be_validated_as_a_bounded_plan():
    targets = [ref(), ref("modifier")]
    bounded = intents.build_internal_intent("gn_instance_write", targets)
    limited = writesets.derive_write_plan(bounded)
    custom = intents.build_custom_intent("gn_instance_write", targets=targets)
    forged = {**limited, "intent": custom}
    expect_error("invalid_params", lambda: writesets.validate_write_plan(forged))
    assert not coordination.scope_decision(limited["scope"], forged)["ok"]
    expect_error("invalid_params", lambda: writesets.derive_write_plan({**custom, "unbounded": False}))
    assert coordination.scope_decision(limited["scope"], limited)["ok"]


def test_validate_write_plan_rejects_malformed_and_tampered_plans():
    target = ref("object")
    cutter = ref("object", 2)
    modifier = ref("modifier", 2)
    valid = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target, "cutter": cutter, "operation": "difference",
        "persistence": "bake", "consume_cutter": True})
    assert writesets.validate_write_plan(valid) == valid

    bad_plans = [
        "not-a-plan",
        {**valid, "version": 2},
        {**valid, "validated": False},
        {**valid, "verb": ""},
        {**valid, "reads": "not-list"},
        {**valid, "writes": [1]},
        {**valid, "scope": {"kind": "bogus"}},
        {**valid, "scope": {"kind": "resources", "resources": [target["id"]]}},
        {**valid, "exclusive_scope": True},
        {**valid, "global_writes": [""]},
        {**valid, "intent": None},
    ]
    for plan in bad_plans:
        expect_error("invalid_params", lambda plan=plan: writesets.validate_write_plan(plan))

    tampered_consume = copy.deepcopy(valid)
    tampered_consume["consumes"] = []
    tampered_consume["deletes"] = []
    tampered_consume["affected"] = [target["id"]]
    tampered_consume["scope"] = {"kind": "resources", "resources": [target["id"]]}
    expect_error("invalid_params", lambda: writesets.validate_write_plan(tampered_consume))

    keep = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target, "cutter": cutter, "operation": "difference", "persistence": "keep_live"})
    tampered_keep = copy.deepcopy(keep)
    tampered_keep["consumes"] = [cutter["id"]]
    tampered_keep["deletes"] = [cutter["id"]]
    tampered_keep["scope"] = {"kind": "resources", "resources": [target["id"], cutter["id"]]}
    expect_error("invalid_params", lambda: writesets.validate_write_plan(tampered_keep))

    set_plan = writesets.derive_write_plan(intents.BEVEL_SET, {
        "target": target, "modifier": modifier, "width_mm": 10.0})
    tampered_set = copy.deepcopy(set_plan)
    tampered_set["writes"] = [target["id"]]
    tampered_set["affected"] = [target["id"]]
    tampered_set["scope"] = {"kind": "resources", "resources": [target["id"]]}
    expect_error("invalid_params", lambda: writesets.validate_write_plan(tampered_set))


def test_scope_decisions_reject_unverified_or_incomplete_plans():
    target, cutter = ref(), ref()
    plan = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target, "cutter": cutter, "operation": "difference", "persistence": "keep_live"})
    for invalid in (None, {}, {**plan, "validated": False}, {**plan, "reads": [target["id"]]},
                    {**plan, "verb": intents.BEVEL_ADD}, {**plan, "writes": [], "affected": []}):
        for scope in ({"kind": "exclusive"}, {"kind": "resources", "resources": [target["id"]]}):
            decision = coordination.scope_decision(scope, invalid)
            assert decision["ok"] is False and decision["code"] == "invalid_params", (invalid, decision)


def test_global_plan_validation_binds_implicit_reads_and_actual_effect():
    plan = writesets.derive_write_plan(intents.build_internal_intent("global_state_write", effect="scene.selection"))
    for tampered in ({**plan, "global_reads": ["scene.selection"]},
                     {**plan, "global_writes": ["scene.render_settings"]}):
        expect_error("invalid_params", lambda tampered=tampered: writesets.validate_write_plan(tampered))


def test_scope_decision_and_plan_conflict_keys():
    target = ref("object")
    cutter = ref("object", 2)
    other = ref("object", 3)
    keep = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target, "cutter": cutter, "operation": "difference", "persistence": "keep_live"})
    assert coordination.required_ids(keep) == [target["id"]]
    ok = coordination.scope_decision({"kind": "resources", "resources": [target["id"]]}, keep)
    assert ok["ok"] is True and ok["missing"] == []
    denied = coordination.scope_decision({"kind": "resources", "resources": [cutter["id"]]}, keep)
    assert denied["ok"] is False and denied["code"] == "scope_forbidden" and denied["missing"] == [target["id"]]
    assert coordination.scope_decision({"kind": "exclusive"}, keep)["ok"] is True
    assert coordination.scope_decision(None, keep)["ok"] is False
    assert coordination.scope_decision({"kind": "resources", "resources": "bad"}, keep)["ok"] is False

    consume = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target, "cutter": cutter, "operation": "difference",
        "persistence": "bake", "consume_cutter": True})
    assert coordination.required_ids(consume) == sorted([target["id"], cutter["id"]])
    denied_cutter = coordination.scope_decision({"kind": "resources", "resources": [target["id"]]}, consume)
    assert denied_cutter["ok"] is False and denied_cutter["missing"] == [cutter["id"]]

    other_plan = writesets.derive_write_plan(intents.BEVEL_ADD, bevel_add_args(other))
    assert coordination.plans_conflict(keep, other_plan) is False
    assert coordination.plans_conflict(keep, consume) is True
    assert coordination.plans_conflict(keep, other_plan | {"exclusive_scope": True, "scope": {"kind": "exclusive"}}) is True
    assert coordination.required_ids({"exclusive_scope": True, "scope": {"kind": "exclusive"}}) is None


def test_writesets_import_without_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import coordination, intents, writesets",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "plan = writesets.derive_write_plan(intents.build_custom_intent('raw_bpy'))",
            "print(json.dumps({'exclusive': plan['exclusive_scope'], 'validated': plan['validated']}))",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads([line for line in result.stdout.splitlines() if line.strip()][-1])
    assert payload == {"exclusive": True, "validated": True}
