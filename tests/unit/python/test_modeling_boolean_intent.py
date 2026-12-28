# -*- coding: utf-8 -*-
"""Pure-logic boolean intent, trusted consumption rules and write plans (no bpy)."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import intents, modifier_stack, resources  # noqa: E402

EXCLUSIVE = {"id": "scope-1", "kind": "exclusive"}
CHECKPOINT = {"id": "cp-1", "verified": True, "identity": "identity-fp", "digest": "digest-fp"}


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


def valid_boolean_args(**overrides):
    args = {
        "target": ref("object"),
        "cutter": ref("object"),
        "operation": "difference",
        "persistence": "keep_live",
    }
    args.update(overrides)
    return args


def expect_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError " + code)


def test_validate_boolean_args_defaults_and_rejects_invalid_shapes():
    params = intents.validate_action_args(intents.BOOLEAN_ADD, valid_boolean_args())
    assert params["operation"] == "difference"
    assert params["persistence"] == "keep_live"
    assert params["consume_cutter"] is False
    assert params["target"]["kind"] == "object" and params["cutter"]["kind"] == "object"
    for operation in ("difference", "union", "intersect"):
        assert (
            intents.validate_action_args(intents.BOOLEAN_ADD, valid_boolean_args(operation=operation))["operation"]
            == operation
        )
    assert (
        intents.validate_action_args(intents.BOOLEAN_ADD, valid_boolean_args(persistence="bake", consume_cutter=True))[
            "consume_cutter"
        ]
        is True
    )

    args = valid_boolean_args()
    same_id = args["target"]["id"]
    bad_cases = [
        {},
        {k: v for k, v in args.items() if k != "cutter"},
        {k: v for k, v in args.items() if k != "operation"},
        {k: v for k, v in args.items() if k != "persistence"},
        {**args, "extra": True},
        {**args, "operation": "xor"},
        {**args, "persistence": "live"},
        {**args, "consume_cutter": 1},
        {**args, "consume_cutter": "true"},
        {**args, "consume_cutter": None},
        {**args, "target": ref("mesh")},
        {**args, "cutter": ref("modifier", 2)},
        {**args, "cutter": {**args["cutter"], "id": args["cutter"]["id"].upper()}},
        {**args, "target": {k: v for k, v in args["target"].items() if k != "generation"}},
        {**args, "cutter": {**args["cutter"], "id": same_id}},
        {**args, "caller": {"id": "agent-main", "role": "main"}},
        {**args, "scope": EXCLUSIVE},
        {**args, "checkpoint": CHECKPOINT},
    ]
    for candidate in bad_cases:
        expect_error(
            "invalid_params", lambda candidate=candidate: intents.validate_action_args(intents.BOOLEAN_ADD, candidate)
        )


def test_boolean_trusted_context_scope_and_checkpoint_rules():
    keep_live = intents.validate_action_args(intents.BOOLEAN_ADD, valid_boolean_args())
    assert (
        intents.validate_trusted_context(
            intents.BOOLEAN_ADD, keep_live, context(scope=resource_scope(keep_live["target"]["id"]))
        )["scope"]["kind"]
        == "resources"
    )
    assert (
        intents.validate_trusted_context(intents.BOOLEAN_ADD, keep_live, context(scope=EXCLUSIVE))["scope"]["kind"]
        == "exclusive"
    )
    expect_error(
        "scope_forbidden",
        lambda: intents.validate_trusted_context(
            intents.BOOLEAN_ADD, keep_live, context(scope=resource_scope(keep_live["cutter"]["id"]))
        ),
    )
    expect_error(
        "caller_identity_required", lambda: intents.validate_trusted_context(intents.BOOLEAN_ADD, keep_live, None)
    )
    expect_error(
        "session_required",
        lambda: intents.validate_trusted_context(
            intents.BOOLEAN_ADD, keep_live, context(scope=EXCLUSIVE, session_fact={})
        ),
    )
    expect_error(
        "session_not_ready",
        lambda: intents.validate_trusted_context(
            intents.BOOLEAN_ADD, keep_live, context(scope=EXCLUSIVE, session_fact=session(active=False))
        ),
    )
    expect_error(
        "scope_forbidden",
        lambda: intents.validate_trusted_context(
            intents.BOOLEAN_ADD, keep_live, context(scope=EXCLUSIVE, session_fact=session(authorized=False))
        ),
    )

    bake = intents.validate_action_args(
        intents.BOOLEAN_ADD, valid_boolean_args(persistence="bake", consume_cutter=True)
    )
    both_scope = resource_scope(bake["target"]["id"], bake["cutter"]["id"])
    target_only_scope = resource_scope(bake["target"]["id"])

    keep_live_consuming = intents.validate_action_args(
        intents.BOOLEAN_ADD, valid_boolean_args(persistence="keep_live", consume_cutter=True)
    )
    expect_error(
        "invalid_params",
        lambda: intents.validate_trusted_context(
            intents.BOOLEAN_ADD,
            keep_live_consuming,
            context(
                scope=resource_scope(keep_live_consuming["target"]["id"], keep_live_consuming["cutter"]["id"]),
                checkpoint=CHECKPOINT,
            ),
        ),
    )

    expect_error(
        "scope_forbidden",
        lambda: intents.validate_trusted_context(
            intents.BOOLEAN_ADD, bake, context(scope=target_only_scope, checkpoint=CHECKPOINT)
        ),
    )
    for bad_checkpoint in (
        None,
        {},
        {"id": "cp-1", "verified": False, "identity": "i", "digest": "d"},
        {"id": "cp-1", "verified": True, "identity": "", "digest": "d"},
        {"id": "cp-1", "verified": True, "identity": "i", "digest": " "},
        {"id": "", "verified": True, "identity": "i", "digest": "d"},
    ):
        expect_error(
            "unsupported",
            lambda bad=bad_checkpoint: intents.validate_trusted_context(
                intents.BOOLEAN_ADD, bake, context(scope=both_scope, checkpoint=bad)
            ),
        )
    normalized = intents.validate_trusted_context(
        intents.BOOLEAN_ADD, bake, context(scope=both_scope, checkpoint=CHECKPOINT)
    )
    assert normalized["scope"] == {
        "id": "scope-2",
        "kind": "resources",
        "resources": [bake["target"]["id"], bake["cutter"]["id"]],
    }
    assert normalized["checkpoint"] == CHECKPOINT

    non_consuming_bake = intents.validate_action_args(
        intents.BOOLEAN_ADD,
        {"target": bake["target"], "cutter": bake["cutter"], "operation": "difference", "persistence": "bake"},
    )
    normalized = intents.validate_trusted_context(
        intents.BOOLEAN_ADD, non_consuming_bake, context(scope=target_only_scope)
    )
    assert normalized["checkpoint"] is None


def test_boolean_intent_plan_and_consumption_requirements():
    args = valid_boolean_args()
    intent = intents.build_edit_intent(intents.BOOLEAN_ADD, args)
    assert intent["verb"] == intents.BOOLEAN_ADD
    assert intent["targets"] == [args["target"], args["cutter"]]
    assert intent["parameters"]["operation"] == "difference"
    assert intent["parameters"]["consume_cutter"] is False
    assert intent["persistence"] == "keep_live"
    assert "create_modifier:boolean" in intent["effects"] and "reference_cutter" in intent["effects"]
    assert "bake_modifier" not in intent["effects"] and "consume_cutter" not in intent["effects"]

    keep_live_plan = intents.build_write_plan(
        intents.BOOLEAN_ADD, args, context(scope=resource_scope(args["target"]["id"]))
    )
    assert keep_live_plan["writes"] == [args["target"]["id"]]
    assert keep_live_plan["reads"] == [args["target"]["id"], args["cutter"]["id"]]
    assert keep_live_plan["consumes"] == [] and keep_live_plan["deletes"] == []
    assert keep_live_plan["requires_checkpoint"] is False and keep_live_plan["consuming"] is False
    assert keep_live_plan["creates_modifier"] is True

    bake_args = valid_boolean_args(persistence="bake")
    bake_intent = intents.build_edit_intent(intents.BOOLEAN_ADD, bake_args)
    assert "bake_modifier" in bake_intent["effects"] and "consume_cutter" not in bake_intent["effects"]
    bake_plan = intents.build_write_plan(
        intents.BOOLEAN_ADD, bake_args, context(scope=resource_scope(bake_args["target"]["id"]))
    )
    assert bake_plan["persistence"] == "bake"
    assert bake_plan["consumes"] == [] and bake_plan["deletes"] == []
    assert bake_plan["requires_checkpoint"] is False and bake_plan["consuming"] is False

    consume_args = valid_boolean_args(persistence="bake", consume_cutter=True)
    consume_intent = intents.build_edit_intent(intents.BOOLEAN_ADD, consume_args)
    assert "consume_cutter" in consume_intent["effects"] and "bake_modifier" in consume_intent["effects"]
    consume_plan = intents.build_write_plan(
        intents.BOOLEAN_ADD,
        consume_args,
        context(
            scope=resource_scope(consume_args["target"]["id"], consume_args["cutter"]["id"]), checkpoint=CHECKPOINT
        ),
    )
    assert consume_plan["consumes"] == [consume_args["cutter"]["id"]]
    assert consume_plan["deletes"] == [consume_args["cutter"]["id"]]
    assert consume_plan["requires_checkpoint"] is True and consume_plan["consuming"] is True
    assert consume_plan["writes"] == [consume_args["target"]["id"]]

    keep_params = intents.validate_action_args(intents.BOOLEAN_ADD, args)
    requirements = intents.boolean_consumption_requirements(intents.BOOLEAN_ADD, keep_params)
    assert requirements == {
        "consuming": False,
        "persistence_required": None,
        "requires_checkpoint": False,
        "required_scope_ids": [args["target"]["id"]],
        "consumes": [],
    }
    consume_params = intents.validate_action_args(intents.BOOLEAN_ADD, consume_args)
    requirements = intents.boolean_consumption_requirements(intents.BOOLEAN_ADD, consume_params)
    assert requirements == {
        "consuming": True,
        "persistence_required": "bake",
        "requires_checkpoint": True,
        "required_scope_ids": [consume_args["target"]["id"], consume_args["cutter"]["id"]],
        "consumes": [consume_args["cutter"]["id"]],
    }
    expect_error(
        "invalid_params",
        lambda: intents.boolean_consumption_requirements(
            intents.BEVEL_ADD,
            intents.validate_action_args(
                intents.BEVEL_ADD,
                {"target": ref("object"), "width_mm": 10, "segments": 1, "angle_deg": 30, "persistence": "keep_live"},
            ),
        ),
    )


def _boolean_prewrite_checks():
    assert intents.BOOLEAN_ADD in intents.ACTION_NAMES
    assert intents.BOOLEAN_ADD in intents.WRITE_ACTIONS
    assert intents.BOOLEAN_ADD in modifier_stack.P_ACTION_HANDLERS
    assert "modeling_invalid_order" in modifier_stack.DECLARED_ERRORS[intents.BOOLEAN_ADD]
    assert "scope_conflict" in modifier_stack.DECLARED_ERRORS[intents.BOOLEAN_ADD]
    assert "modeling_recovery_required" in modifier_stack.DECLARED_ERRORS[intents.BOOLEAN_ADD]

    args = valid_boolean_args()
    no_context = modifier_stack.dispatch(intents.BOOLEAN_ADD, args, None)
    assert no_context["ok"] is False and no_context["failure"]["code"] == "caller_identity_required"
    assert no_context["failure"]["code"] in modifier_stack.DECLARED_ERRORS[intents.BOOLEAN_ADD]
    json.dumps(no_context, allow_nan=False)

    consuming = valid_boolean_args(persistence="bake", consume_cutter=True)
    scope_both = resource_scope(consuming["target"]["id"], consuming["cutter"]["id"])
    keep_live_consuming = valid_boolean_args(persistence="keep_live", consume_cutter=True)
    invalid = modifier_stack.dispatch(
        intents.BOOLEAN_ADD,
        keep_live_consuming,
        context(
            scope=resource_scope(keep_live_consuming["target"]["id"], keep_live_consuming["cutter"]["id"]),
            checkpoint=CHECKPOINT,
        ),
    )
    assert invalid["ok"] is False and invalid["failure"]["code"] == "invalid_params"
    assert invalid["failure"]["code"] in modifier_stack.DECLARED_ERRORS[intents.BOOLEAN_ADD]

    missing_checkpoint = modifier_stack.dispatch(
        intents.BOOLEAN_ADD, consuming, context(scope=scope_both, checkpoint=None)
    )
    assert missing_checkpoint["ok"] is False and missing_checkpoint["failure"]["code"] == "unsupported"
    assert missing_checkpoint["failure"]["code"] in modifier_stack.DECLARED_ERRORS[intents.BOOLEAN_ADD]

    missing_cutter_scope = modifier_stack.dispatch(
        intents.BOOLEAN_ADD, consuming, context(scope=resource_scope(consuming["target"]["id"]), checkpoint=CHECKPOINT)
    )
    assert missing_cutter_scope["ok"] is False and missing_cutter_scope["failure"]["code"] == "scope_forbidden"
    assert missing_cutter_scope["failure"]["code"] in modifier_stack.DECLARED_ERRORS[intents.BOOLEAN_ADD]
    for result in (invalid, missing_checkpoint, missing_cutter_scope):
        json.dumps(result, allow_nan=False)
        assert result["committed"] is False and result["failure"]["recovery"] == "rejected_before_write"
        assert result["failure"]["scene_changed"] is False


def test_boolean_handler_registration_and_prewrite_failures_without_bpy():
    _boolean_prewrite_checks()
    code = "\n".join(
        [
            "import runpy, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "module = runpy.run_path(%r)" % str(Path(__file__).resolve()),
            "assert 'bpy' not in sys.modules, 'bpy imported before checks'",
            "module['_boolean_prewrite_checks']()",
            "assert 'bpy' not in sys.modules, 'bpy imported by checks'",
        ]
    )
    result = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120)
    assert result.returncode == 0, result.stdout + result.stderr


def test_boolean_modules_import_without_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import intents, modifier_stack",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "print(json.dumps({'boolean': intents.BOOLEAN_ADD in intents.ACTION_NAMES, 'handler': intents.BOOLEAN_ADD in modifier_stack.P_ACTION_HANDLERS}))",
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
    assert payload == {"boolean": True, "handler": True}
