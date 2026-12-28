# -*- coding: utf-8 -*-
"""Pure-logic intent validation, write plans and modifier-stack helpers (no bpy)."""

import json
import math
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import intents, modifier_stack, resources  # noqa: E402

EXCLUSIVE = {"id": "scope-1", "kind": "exclusive"}


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def session(active=True, authorized=True, ident="session-1"):
    return {"id": ident, "active": active, "authorized": authorized}


def context(role="main", caller_id="agent-main", session_fact=None, scope=None, checkpoint=None):
    return {
        "caller": {"id": caller_id, "role": role},
        "session": session() if session_fact is None else session_fact,
        "scope": scope,
        "checkpoint": checkpoint,
    }


def resource_scope(*ids):
    return {"id": "scope-2", "kind": "resources", "resources": list(ids)}


def valid_args(op):
    target = ref("object")
    modifier = ref("modifier", 2)
    if op == intents.MODIFIER_LIST:
        return {"target": target}
    if op == intents.BEVEL_ADD:
        return {"target": target, "width_mm": 100.0, "segments": 2, "angle_deg": 30.0, "persistence": "keep_live"}
    if op == intents.BEVEL_SET:
        return {"target": target, "modifier": modifier, "width_mm": 50.0}
    if op == intents.MODIFIER_MOVE:
        return {"target": target, "modifier": modifier, "index": 0}
    if op == intents.MODIFIER_ENABLE:
        return {"target": target, "modifier": modifier, "enabled": True}
    if op == intents.MODIFIER_REMOVE:
        return {"target": target, "modifier": modifier}
    if op == intents.MODIFIER_BAKE:
        return {"target": target, "modifier": modifier, "persistence": "bake"}
    raise AssertionError(op)


def expect_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError " + code)


def test_validate_action_args_accepts_declared_shapes_for_all_modifier_ops():
    for op in (
        intents.MODIFIER_LIST,
        intents.BEVEL_ADD,
        intents.BEVEL_SET,
        intents.MODIFIER_MOVE,
        intents.MODIFIER_ENABLE,
        intents.MODIFIER_REMOVE,
        intents.MODIFIER_BAKE,
    ):
        params = intents.validate_action_args(op, valid_args(op))
        assert params["target"]["kind"] == "object"
        if op not in (intents.MODIFIER_LIST, intents.BEVEL_ADD):
            assert params["modifier"]["kind"] == "modifier"
    bake_add = valid_args(intents.BEVEL_ADD)
    bake_add["persistence"] = "bake"
    assert intents.validate_action_args(intents.BEVEL_ADD, bake_add)["persistence"] == "bake"
    bevel_set = {
        "target": ref("object"),
        "modifier": ref("modifier", 2),
        "width_mm": 25,
        "segments": 1,
        "angle_deg": 180,
    }
    normalized = intents.validate_action_args(intents.BEVEL_SET, bevel_set)
    assert normalized["width_mm"] == 25.0 and normalized["segments"] == 1 and normalized["angle_deg"] == 180.0
    assert (
        intents.validate_action_args(
            intents.MODIFIER_ENABLE, {"target": ref("object"), "modifier": ref("modifier", 2), "enabled": False}
        )["enabled"]
        is False
    )
    assert (
        intents.validate_action_args(
            intents.MODIFIER_MOVE, {"target": ref("object"), "modifier": ref("modifier", 2), "index": 3}
        )["index"]
        == 3
    )
    assert intents.validate_action_args(
        intents.BEVEL_ADD,
        {"target": ref("object"), "width_mm": 0.001, "segments": 64, "angle_deg": 0, "persistence": "keep_live"},
    )


def test_validate_action_args_rejects_invalid_parameters_and_self_reported_context():
    expect_error("unsupported", lambda: intents.validate_action_args("modeling_unknown", {}))
    expect_error("invalid_params", lambda: intents.validate_action_args(intents.MODIFIER_LIST, []))
    target = ref("object")
    modifier = ref("modifier", 2)
    bad_cases = [
        (intents.MODIFIER_LIST, {}),
        (intents.MODIFIER_LIST, {"target": target, "extra": True}),
        (intents.MODIFIER_LIST, {"target": ref("mesh")}),
        (intents.MODIFIER_LIST, {"target": {**target, "id": target["id"].upper()}}),
        (intents.MODIFIER_LIST, {"target": {k: v for k, v in target.items() if k != "generation"}}),
        (intents.MODIFIER_LIST, {"target": target, "caller": {"id": "x", "role": "main"}}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "width_mm": 0}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "width_mm": -1}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "width_mm": float("nan")}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "width_mm": float("inf")}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "width_mm": True}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "width_mm": "10"}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "segments": 0}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "segments": 65}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "segments": True}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "segments": 2.5}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "angle_deg": -1}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "angle_deg": 180.1}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "angle_deg": float("nan")}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "angle_deg": True}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "persistence": "live"}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "persistence": None}),
        (intents.BEVEL_ADD, {**valid_args(intents.BEVEL_ADD), "consume_cutter": True}),
        (intents.BEVEL_SET, {"target": target, "modifier": modifier}),
        (intents.BEVEL_SET, {"target": target, "modifier": modifier, "width_mm": 0}),
        (intents.BEVEL_SET, {"target": target, "modifier": modifier, "width_mm": 10, "bogus": 1}),
        (intents.MODIFIER_MOVE, {"target": target, "modifier": modifier, "index": -1}),
        (intents.MODIFIER_MOVE, {"target": target, "modifier": modifier, "index": 1.5}),
        (intents.MODIFIER_MOVE, {"target": target, "modifier": modifier, "index": True}),
        (intents.MODIFIER_ENABLE, {"target": target, "modifier": modifier, "enabled": "yes"}),
        (intents.MODIFIER_ENABLE, {"target": target, "modifier": modifier, "enabled": 1}),
        (intents.MODIFIER_BAKE, {"target": target, "modifier": modifier, "persistence": "keep_live"}),
        (
            intents.MODIFIER_BAKE,
            {"target": target, "modifier": modifier, "persistence": "bake", "consume_cutter": True},
        ),
    ]
    for op, args in bad_cases:
        expect_error("invalid_params", lambda op=op, args=args: intents.validate_action_args(op, args))


def test_trusted_context_enforces_identity_session_and_resource_scope():
    params = intents.validate_action_args(intents.MODIFIER_LIST, valid_args(intents.MODIFIER_LIST))
    expect_error(
        "caller_identity_required", lambda: intents.validate_trusted_context(intents.MODIFIER_LIST, params, None)
    )
    expect_error(
        "caller_identity_required", lambda: intents.validate_trusted_context(intents.MODIFIER_LIST, params, {})
    )
    expect_error(
        "caller_identity_required",
        lambda: intents.validate_trusted_context(intents.MODIFIER_LIST, params, context(caller_id=" ")),
    )
    expect_error(
        "caller_identity_required",
        lambda: intents.validate_trusted_context(intents.MODIFIER_LIST, params, context(role="admin")),
    )
    assert intents.validate_trusted_context(intents.MODIFIER_LIST, params, context())["caller"]["role"] == "main"
    assert (
        intents.validate_trusted_context(intents.MODIFIER_LIST, params, context(role="sub"))["caller"]["role"] == "sub"
    )
    expect_error(
        "session_required",
        lambda: intents.validate_trusted_context(intents.MODIFIER_LIST, params, context(session_fact={})),
    )
    expect_error(
        "session_not_ready",
        lambda: intents.validate_trusted_context(
            intents.MODIFIER_LIST, params, context(session_fact=session(active=False))
        ),
    )
    expect_error(
        "scope_forbidden",
        lambda: intents.validate_trusted_context(
            intents.MODIFIER_LIST, params, context(session_fact=session(authorized=False))
        ),
    )

    bevel_add = intents.validate_action_args(intents.BEVEL_ADD, valid_args(intents.BEVEL_ADD))
    expect_error(
        "scope_forbidden", lambda: intents.validate_trusted_context(intents.BEVEL_ADD, bevel_add, context(scope=None))
    )
    expect_error(
        "scope_forbidden",
        lambda: intents.validate_trusted_context(
            intents.BEVEL_ADD, bevel_add, context(scope=resource_scope(ref("object")["id"]))
        ),
    )
    assert (
        intents.validate_trusted_context(intents.BEVEL_ADD, bevel_add, context(scope=EXCLUSIVE))["scope"]["kind"]
        == "exclusive"
    )
    covered = context(scope=resource_scope(bevel_add["target"]["id"]))
    assert intents.validate_trusted_context(intents.BEVEL_ADD, bevel_add, covered)["scope"]["kind"] == "resources"

    bevel_set = intents.validate_action_args(intents.BEVEL_SET, valid_args(intents.BEVEL_SET))
    expect_error(
        "scope_forbidden",
        lambda: intents.validate_trusted_context(
            intents.BEVEL_SET, bevel_set, context(scope=resource_scope(bevel_set["target"]["id"]))
        ),
    )
    both = context(scope=resource_scope(bevel_set["target"]["id"], bevel_set["modifier"]["id"]))
    assert intents.validate_trusted_context(intents.BEVEL_SET, bevel_set, both)["scope"]["kind"] == "resources"


def test_edit_intent_and_write_plan_shapes_for_modifier_actions():
    args = valid_args(intents.BEVEL_ADD)
    intent = intents.build_edit_intent(intents.BEVEL_ADD, args)
    assert intent["verb"] == intents.BEVEL_ADD
    assert intent["targets"] == [args["target"]]
    assert intent["persistence"] == "keep_live"
    assert intent["parameters"]["width_mm"] == 100.0
    assert "create_modifier:bevel" in intent["effects"]
    plan = intents.build_write_plan(intents.BEVEL_ADD, args, context(scope=EXCLUSIVE))
    assert plan["verb"] == intents.BEVEL_ADD and plan["persistence"] == "keep_live"
    assert plan["reads"] == [args["target"]["id"]]
    assert plan["writes"] == [args["target"]["id"]]
    assert plan["consumes"] == [] and plan["deletes"] == []
    assert plan["creates_modifier"] is True and plan["requires_checkpoint"] is False
    assert plan["exclusive_scope"] is True

    bake_add = {**args, "persistence": "bake"}
    bake_intent = intents.build_edit_intent(intents.BEVEL_ADD, bake_add)
    assert "bake_modifier" in bake_intent["effects"]
    bake_plan = intents.build_write_plan(intents.BEVEL_ADD, bake_add, context(scope=EXCLUSIVE))
    assert bake_plan["persistence"] == "bake"

    bevel_set = valid_args(intents.BEVEL_SET)
    set_plan = intents.build_write_plan(intents.BEVEL_SET, bevel_set, context(scope=EXCLUSIVE))
    assert set_plan["writes"] == [bevel_set["target"]["id"], bevel_set["modifier"]["id"]]
    assert set_plan["deletes"] == [] and set_plan["consumes"] == []

    move_args = valid_args(intents.MODIFIER_MOVE)
    move_plan = intents.build_write_plan(intents.MODIFIER_MOVE, move_args, context(scope=EXCLUSIVE))
    assert "reorder_modifier_stack" in move_plan["effects"]
    enable_args = valid_args(intents.MODIFIER_ENABLE)
    enable_plan = intents.build_write_plan(intents.MODIFIER_ENABLE, enable_args, context(scope=EXCLUSIVE))
    assert "toggle_modifier" in enable_plan["effects"]
    remove_args = valid_args(intents.MODIFIER_REMOVE)
    remove_plan = intents.build_write_plan(intents.MODIFIER_REMOVE, remove_args, context(scope=EXCLUSIVE))
    assert remove_plan["deletes"] == [remove_args["modifier"]["id"]]
    assert remove_plan["consumes"] == []
    bake_args = valid_args(intents.MODIFIER_BAKE)
    bake_plan = intents.build_write_plan(intents.MODIFIER_BAKE, bake_args, context(scope=EXCLUSIVE))
    assert bake_plan["persistence"] == "bake" and bake_plan["deletes"] == [bake_args["modifier"]["id"]]
    resource_plan = intents.build_write_plan(
        intents.BEVEL_ADD, args, context(scope=resource_scope(args["target"]["id"]))
    )
    assert resource_plan["exclusive_scope"] is False
    expect_error(
        "invalid_params",
        lambda: intents.build_write_plan(
            intents.MODIFIER_LIST, valid_args(intents.MODIFIER_LIST), context(scope=EXCLUSIVE)
        ),
    )


def test_modifier_stack_pure_conversions_and_order_planning():
    assert modifier_stack.mm_to_blender_units(125, 1.0) == 0.125
    assert modifier_stack.mm_to_blender_units(125, 0.001) == 125.0
    assert abs(modifier_stack.blender_units_to_mm(0.125, 1.0) - 125.0) < 1e-9
    assert abs(modifier_stack.radians_to_angle_deg(modifier_stack.angle_deg_to_radians(37.5)) - 37.5) < 1e-9
    assert abs(modifier_stack.angle_deg_to_radians(180.0) - math.pi) < 1e-12
    for bad_width in (0, -1, float("nan"), float("inf"), True, "1"):
        expect_error("invalid_params", lambda value=bad_width: modifier_stack.mm_to_blender_units(value, 1.0))
    assert modifier_stack.boolean_operation_to_blender("difference") == "DIFFERENCE"
    assert modifier_stack.boolean_operation_to_blender("union") == "UNION"
    assert modifier_stack.boolean_operation_to_blender("intersect") == "INTERSECT"
    expect_error("invalid_params", lambda: modifier_stack.boolean_operation_to_blender("xor"))
    assert modifier_stack.blender_operation_to_contract("DIFFERENCE") == "difference"
    assert modifier_stack.blender_operation_to_contract("INTERSECT") == "intersect"
    expect_error("invalid_params", lambda: modifier_stack.blender_operation_to_contract("BOGUS"))
    assert modifier_stack.validate_stack_index(0, 3) == 0
    assert modifier_stack.validate_stack_index(2, 3) == 2
    for bad_index in (-1, 3, True, 1.5):
        expect_error("modeling_invalid_order", lambda value=bad_index: modifier_stack.validate_stack_index(value, 3))
    assert modifier_stack.plan_stack_move(["a", "b", "c"], 2, 0) == ["c", "a", "b"]
    assert modifier_stack.plan_stack_move(["a", "b", "c"], 0, 2) == ["b", "c", "a"]
    expect_error("modeling_invalid_order", lambda: modifier_stack.plan_stack_move(["a", "b"], 0, 0))
    expect_error("modeling_invalid_order", lambda: modifier_stack.plan_stack_move(["a", "b"], 0, 5))
    assert modifier_stack.scene_scale_length(None) == 1.0

    class UnitSettings:
        scale_length = 0.001

    class Scene:
        unit_settings = UnitSettings()

    assert modifier_stack.scene_scale_length(Scene()) == 0.001


def _modifier_prewrite_checks():
    for op in (
        intents.MODIFIER_LIST,
        intents.BEVEL_ADD,
        intents.BEVEL_SET,
        intents.MODIFIER_MOVE,
        intents.MODIFIER_ENABLE,
        intents.MODIFIER_REMOVE,
        intents.MODIFIER_BAKE,
    ):
        assert op in modifier_stack.P_ACTION_HANDLERS
        assert op in modifier_stack.DECLARED_ERRORS

    unknown = modifier_stack.dispatch("modeling_unknown", {}, context())
    assert unknown["ok"] is False and unknown["committed"] is False and unknown["complete"] is False
    assert unknown["failure"]["code"] == "unsupported"
    assert unknown["failure"]["scene_changed"] is False
    assert unknown["failure"]["recovery"] == "rejected_before_write"
    json.dumps(unknown, allow_nan=False)

    no_context = modifier_stack.dispatch(intents.BEVEL_ADD, valid_args(intents.BEVEL_ADD), None)
    assert no_context["ok"] is False and no_context["failure"]["code"] == "caller_identity_required"
    assert no_context["failure"]["code"] in modifier_stack.DECLARED_ERRORS[intents.BEVEL_ADD]
    assert no_context["committed"] is False and no_context["failure"]["recovery"] == "rejected_before_write"

    bad_args = modifier_stack.dispatch(intents.BEVEL_ADD, {"target": ref("object")}, context(scope=EXCLUSIVE))
    assert bad_args["ok"] is False and bad_args["failure"]["code"] == "invalid_params"
    assert bad_args["failure"]["code"] in modifier_stack.DECLARED_ERRORS[intents.BEVEL_ADD]
    json.dumps(bad_args, allow_nan=False)

    bad_scope = modifier_stack.dispatch(
        intents.BEVEL_SET,
        valid_args(intents.BEVEL_SET),
        context(scope=resource_scope(valid_args(intents.BEVEL_SET)["target"]["id"])),
    )
    assert bad_scope["ok"] is False and bad_scope["failure"]["code"] == "scope_forbidden"
    assert bad_scope["failure"]["code"] in modifier_stack.DECLARED_ERRORS[intents.BEVEL_SET]


def test_dispatch_failures_are_structured_and_use_declared_codes_without_bpy():
    _modifier_prewrite_checks()
    code = "\n".join(
        [
            "import runpy, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "module = runpy.run_path(%r)" % str(Path(__file__).resolve()),
            "assert 'bpy' not in sys.modules, 'bpy imported before checks'",
            "module['_modifier_prewrite_checks']()",
            "assert 'bpy' not in sys.modules, 'bpy imported by checks'",
        ]
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stdout + result.stderr


def test_modules_import_without_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import intents, modifier_stack",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "print(json.dumps({'actions': sorted(intents.ACTION_NAMES), 'supported': sorted(modifier_stack.SUPPORTED_MODIFIER_TYPES)}))",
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
    for op in (
        intents.MODIFIER_LIST,
        intents.BEVEL_ADD,
        intents.BEVEL_SET,
        intents.MODIFIER_MOVE,
        intents.MODIFIER_ENABLE,
        intents.MODIFIER_REMOVE,
        intents.MODIFIER_BAKE,
    ):
        assert op in payload["actions"]
    assert payload["supported"] == ["BEVEL", "BOOLEAN"]
