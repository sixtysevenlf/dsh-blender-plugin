# -*- coding: utf-8 -*-
"""Pure typed modifier effect contract: specs, strict args, intents, write plans and fail-closed dispatch (no bpy)."""

import copy
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import effects, intents, modifier_stack, resources  # noqa: E402

EXCLUSIVE = {"id": "scope-1", "kind": "exclusive"}
CHECKPOINT = {"id": "cp-1", "verified": True, "identity": "cutter-identity", "digest": "cutter-digest"}
ALL_EFFECTS = ("bevel", "boolean", "subdivision_surface", "solidify", "mirror", "array")
ALL_ACTIONS = (
    effects.EFFECT_LIST,
    effects.EFFECT_ADD,
    effects.EFFECT_SET,
    effects.EFFECT_MOVE,
    effects.EFFECT_ENABLE,
    effects.EFFECT_REMOVE,
    effects.EFFECT_BAKE,
)


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def session(active=True, authorized=True, ident="session-1"):
    return {"id": ident, "active": active, "authorized": authorized}


def context(role="main", caller_id="agent-main", session_fact=None, scope=EXCLUSIVE, checkpoint=None):
    return {
        "caller": {"id": caller_id, "role": role},
        "session": session() if session_fact is None else session_fact,
        "scope": scope,
        "checkpoint": checkpoint,
    }


def resource_scope(*ids):
    return {"id": "scope-2", "kind": "resources", "resources": list(ids)}


def expect_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError " + code)


def add_args(effect="subdivision_surface", parameters=None, persistence="keep_live", **extra):
    if parameters is None:
        parameters = {"levels": 1}
    args = {"target": ref("object"), "effect": effect, "parameters": parameters, "persistence": persistence}
    args.update(extra)
    return args


def set_args(parameters=None):
    return {
        "target": ref("object"),
        "modifier": ref("modifier", 2),
        "parameters": {"levels": 2} if parameters is None else parameters,
    }


def valid_args(op):
    if op == effects.EFFECT_LIST:
        return {"target": ref("object")}
    if op == effects.EFFECT_ADD:
        return add_args()
    if op == effects.EFFECT_SET:
        return set_args()
    if op == effects.EFFECT_MOVE:
        return {"target": ref("object"), "modifier": ref("modifier", 2), "index": 1}
    if op == effects.EFFECT_ENABLE:
        return {"target": ref("object"), "modifier": ref("modifier", 2), "enabled": False}
    if op == effects.EFFECT_REMOVE:
        return {"target": ref("object"), "modifier": ref("modifier", 2)}
    if op == effects.EFFECT_BAKE:
        return {"target": ref("object"), "modifier": ref("modifier", 2), "persistence": "bake"}
    raise AssertionError(op)


def test_effect_registry_declares_six_typed_families_and_json_safe_schema():
    assert effects.EFFECT_KINDS == ALL_EFFECTS
    assert effects.ACTION_NAMES == ALL_ACTIONS
    expected_types = {
        "bevel": "BEVEL",
        "boolean": "BOOLEAN",
        "subdivision_surface": "SUBSURF",
        "solidify": "SOLIDIFY",
        "mirror": "MIRROR",
        "array": "ARRAY",
    }
    for kind in ALL_EFFECTS:
        spec = effects.effect_spec(kind)
        assert spec.kind == kind and spec.blender_type == expected_types[kind]
        assert spec.fields and all(item.key for item in spec.fields)
    expect_error("invalid_params", lambda: effects.effect_spec("displace"))
    schema = effects.action_schema()
    json.dumps(schema, allow_nan=False)
    assert set(schema["actions"]) == set(ALL_ACTIONS)
    assert set(schema["effects"]) == set(ALL_EFFECTS)
    for op in ALL_ACTIONS:
        row = schema["actions"][op]
        assert row["op"] == op
        assert row["effect"] == ("read" if op == effects.EFFECT_LIST else "write")
        assert row["errors"] == sorted(effects.EFFECT_DECLARED_ERRORS[op])
    assert set(schema["actions"][effects.EFFECT_LIST]["errors"]) == set(effects.EFFECT_BASE_ERRORS)
    for op in (effects.EFFECT_ADD, effects.EFFECT_SET, effects.EFFECT_MOVE, effects.EFFECT_ENABLE, effects.EFFECT_REMOVE, effects.EFFECT_BAKE):
        assert {"scope_conflict", "modeling_recovery_required"} <= set(schema["actions"][op]["errors"])
    for op in (effects.EFFECT_ADD, effects.EFFECT_MOVE, effects.EFFECT_BAKE):
        assert "modeling_invalid_order" in schema["actions"][op]["errors"]
    assert schema["effects"]["subdivision_surface"]["fields"]
    assert schema["effects"]["array"]["add_required"] == ["count"]
    assert schema["effects"]["bevel"]["add_required"] == ["width_mm", "segments", "angle_deg"]
    bevel_fields = {row["key"] for row in schema["effects"]["bevel"]["fields"]}
    assert bevel_fields == {"width_mm", "segments", "angle_deg"}


def test_strict_parameter_validation_normalizes_defaults_and_rejects_bad_types():
    assert effects.validate_parameters("bevel", {"width_mm": 100, "segments": 2, "angle_deg": 30}) == {
        "width_mm": 100.0,
        "segments": 2,
        "angle_deg": 30.0,
    }
    cutter = ref("object")
    assert effects.validate_parameters("boolean", {"operation": "difference", "cutter": cutter}) == {
        "operation": "difference",
        "cutter": cutter,
    }
    assert effects.validate_parameters("subdivision_surface", {"levels": 2}) == {
        "levels": 2,
        "render_levels": 2,
        "subdivision_type": "catmull_clark",
    }
    assert effects.validate_parameters(
        "subdivision_surface", {"levels": 1, "render_levels": 3, "subdivision_type": "simple"}
    ) == {"levels": 1, "render_levels": 3, "subdivision_type": "simple"}
    assert effects.validate_parameters("solidify", {"thickness_mm": 100}) == {
        "thickness_mm": 100.0,
        "offset": -1.0,
        "use_even_offset": False,
        "use_rim": True,
    }
    assert effects.validate_parameters("mirror", {"axes": ["y", "x"]}) == {
        "axes": ["x", "y"],
        "use_clip": False,
        "use_mirror_merge": True,
        "merge_threshold_mm": 1.0,
    }
    assert effects.validate_parameters("array", {"count": 3}) == {
        "count": 3,
        "use_relative_offset": True,
        "relative_offset": [1.0, 0.0, 0.0],
        "use_constant_offset": False,
        "constant_offset_mm": [0.0, 0.0, 0.0],
        "use_merge_vertices": False,
        "merge_threshold_mm": 10.0,
    }
    expect_error("invalid_params", lambda: effects.validate_parameters("displace", {}))
    expect_error("invalid_params", lambda: effects.validate_parameters("array", []))
    expect_error("invalid_params", lambda: effects.validate_parameters("array", {"count": 2, "bogus": 1}))
    expect_error("invalid_params", lambda: effects.validate_parameters("array", {}))
    bad_cases = [
        ("bevel", {"width_mm": 100, "segments": 2}),
        ("bevel", {"width_mm": 0, "segments": 2, "angle_deg": 30}),
        ("bevel", {"width_mm": -1, "segments": 2, "angle_deg": 30}),
        ("bevel", {"width_mm": float("nan"), "segments": 2, "angle_deg": 30}),
        ("bevel", {"width_mm": float("inf"), "segments": 2, "angle_deg": 30}),
        ("bevel", {"width_mm": True, "segments": 2, "angle_deg": 30}),
        ("bevel", {"width_mm": "10", "segments": 2, "angle_deg": 30}),
        ("bevel", {"width_mm": 100, "segments": 0, "angle_deg": 30}),
        ("bevel", {"width_mm": 100, "segments": 65, "angle_deg": 30}),
        ("bevel", {"width_mm": 100, "segments": True, "angle_deg": 30}),
        ("bevel", {"width_mm": 100, "segments": 2.5, "angle_deg": 30}),
        ("bevel", {"width_mm": 100, "segments": 2, "angle_deg": -1}),
        ("bevel", {"width_mm": 100, "segments": 2, "angle_deg": 180.1}),
        ("bevel", {"width_mm": 100, "segments": 2, "angle_deg": True}),
        ("boolean", {"operation": "xor", "cutter": cutter}),
        ("boolean", {"operation": "union", "cutter": ref("mesh")}),
        ("boolean", {"operation": "union", "cutter": {"id": cutter["id"]}}),
        ("boolean", {"operation": "union"}),
        ("subdivision_surface", {"levels": True}),
        ("subdivision_surface", {"levels": -1}),
        ("subdivision_surface", {"levels": 7}),
        ("subdivision_surface", {"levels": 1.0}),
        ("subdivision_surface", {"levels": 1, "subdivision_type": "linear"}),
        ("subdivision_surface", {"levels": 1, "render_levels": 7}),
        ("subdivision_surface", {"levels": 1, "render_levels": False}),
        ("solidify", {}),
        ("solidify", {"thickness_mm": 0}),
        ("solidify", {"thickness_mm": 10, "offset": 1.5}),
        ("solidify", {"thickness_mm": 10, "offset": -1.5}),
        ("solidify", {"thickness_mm": 10, "use_rim": 1}),
        ("solidify", {"thickness_mm": 10, "use_even_offset": "yes"}),
        ("mirror", {}),
        ("mirror", {"axes": []}),
        ("mirror", {"axes": "x"}),
        ("mirror", {"axes": ["x", "x"]}),
        ("mirror", {"axes": ["w"]}),
        ("mirror", {"axes": ["x", 1]}),
        ("mirror", {"axes": ["x"], "use_clip": 1}),
        ("mirror", {"axes": ["x"], "merge_threshold_mm": 0}),
        ("array", {"count": 0}),
        ("array", {"count": 101}),
        ("array", {"count": True}),
        ("array", {"count": 2.0}),
        ("array", {"count": 2, "relative_offset": [1, 0]}),
        ("array", {"count": 2, "relative_offset": [1, 0, True]}),
        ("array", {"count": 2, "relative_offset": "1,0,0"}),
        ("array", {"count": 2, "constant_offset_mm": [1, 0, float("inf")]}),
        ("array", {"count": 2, "use_merge_vertices": 0}),
        ("array", {"count": 2, "caller": {"id": "x", "role": "main"}}),
        ("array", {"count": 2, "session": {"id": "s"}}),
    ]
    for effect, params in bad_cases:
        expect_error("invalid_params", lambda effect=effect, params=params: effects.validate_parameters(effect, params))
    assert effects.validate_parameters("array", {"count": 2}, mode="set") == {"count": 2}
    assert effects.validate_parameters("boolean", {"operation": "union"}, mode="set") == {"operation": "union"}
    assert effects.validate_parameters("mirror", {"merge_threshold_mm": 2.5}, mode="set") == {"merge_threshold_mm": 2.5}
    expect_error("invalid_params", lambda: effects.validate_parameters("array", {}, mode="set"))
    expect_error("invalid_params", lambda: effects.validate_parameters("array", {"bogus": 1}, mode="set"))
    expect_error("invalid_params", lambda: effects.validate_parameters("array", {"levels": 1}, mode="set"))


def test_action_args_validation_is_closed_strict_and_never_mutates_input():
    for op in ALL_ACTIONS:
        args = valid_args(op)
        snapshot = copy.deepcopy(args)
        params = effects.validate_effect_action_args(op, args)
        assert args == snapshot, op
        assert params["target"]["kind"] == "object"
        if "modifier" in params:
            assert params["modifier"]["kind"] == "modifier"
    add = effects.validate_effect_action_args(effects.EFFECT_ADD, add_args())
    assert add["parameters"] == {"levels": 1, "render_levels": 1, "subdivision_type": "catmull_clark"}
    assert add["persistence"] == "keep_live" and add["consume_cutter"] is False
    boolean_add = add_args("boolean", {"operation": "difference", "cutter": ref("object")}, "bake", consume_cutter=True)
    normalized = effects.validate_effect_action_args(effects.EFFECT_ADD, boolean_add)
    assert normalized["consume_cutter"] is True and normalized["persistence"] == "bake"
    expect_error("unsupported", lambda: effects.validate_effect_action_args("modeling_effect_unknown", {}))
    target = ref("object")
    modifier = ref("modifier", 2)
    bad_cases = [
        (effects.EFFECT_LIST, {}),
        (effects.EFFECT_LIST, {"target": target, "extra": True}),
        (effects.EFFECT_LIST, {"target": ref("mesh")}),
        (effects.EFFECT_LIST, {"target": {k: v for k, v in target.items() if k != "generation"}}),
        (effects.EFFECT_LIST, {"target": target, "caller": {"id": "x", "role": "main"}}),
        (effects.EFFECT_LIST, {"target": target, "session": {"id": "session-1"}}),
        (effects.EFFECT_LIST, []),
        (effects.EFFECT_ADD, {"target": target, "effect": "displace", "parameters": {}, "persistence": "keep_live"}),
        (effects.EFFECT_ADD, {"target": target, "effect": "array", "parameters": {"count": 2}, "persistence": "live"}),
        (effects.EFFECT_ADD, {"target": target, "effect": "array", "parameters": {"count": 2}, "persistence": None}),
        (effects.EFFECT_ADD, {"target": target, "effect": "array", "parameters": {"count": 2}}),
        (effects.EFFECT_ADD, add_args("array", {"count": 2}, consume_cutter=True)),
        (effects.EFFECT_ADD, add_args("array", {"count": 2}, consume_cutter=1)),
        (effects.EFFECT_ADD, add_args("subdivision_surface", {"levels": 1, "unknown": 1})),
        (effects.EFFECT_ADD, add_args(extra_field="bogus")),
        (effects.EFFECT_ADD, {**add_args(), "caller": {"id": "x", "role": "main"}}),
        (effects.EFFECT_SET, {"target": target, "modifier": modifier}),
        (effects.EFFECT_SET, {"target": target, "modifier": modifier, "parameters": {}}),
        (effects.EFFECT_SET, {"target": target, "modifier": modifier, "parameters": {"bogus": 1}}),
        (effects.EFFECT_SET, {"target": target, "modifier": modifier, "parameters": {"count": 2, "levels": 1}}),
        (effects.EFFECT_SET, {"target": target, "modifier": modifier, "parameters": {"count": 0}}),
        (effects.EFFECT_SET, {"target": target, "modifier": modifier, "parameters": {"levels": 1, "caller": "x"}}),
        (effects.EFFECT_SET, {"target": ref("object"), "modifier": ref("object"), "parameters": {"levels": 1}}),
        (effects.EFFECT_SET, {"target": target, "modifier": modifier, "parameters": {"levels": 1}, "persistence": "bake"}),
        (effects.EFFECT_MOVE, {"target": target, "modifier": modifier, "index": -1}),
        (effects.EFFECT_MOVE, {"target": target, "modifier": modifier, "index": 1.5}),
        (effects.EFFECT_MOVE, {"target": target, "modifier": modifier, "index": True}),
        (effects.EFFECT_MOVE, {"target": target, "modifier": modifier}),
        (effects.EFFECT_ENABLE, {"target": target, "modifier": modifier, "enabled": "yes"}),
        (effects.EFFECT_ENABLE, {"target": target, "modifier": modifier, "enabled": 1}),
        (effects.EFFECT_REMOVE, {"target": target}),
        (effects.EFFECT_REMOVE, {"target": target, "modifier": modifier, "enabled": True}),
        (effects.EFFECT_BAKE, {"target": target, "modifier": modifier, "persistence": "keep_live"}),
        (effects.EFFECT_BAKE, {"target": target, "modifier": modifier}),
        (effects.EFFECT_BAKE, {"target": target, "modifier": modifier, "persistence": "bake", "consume_cutter": True}),
    ]
    for op, args in bad_cases:
        expect_error("invalid_params", lambda op=op, args=args: effects.validate_effect_action_args(op, args))


def test_trusted_context_enforces_identity_session_scope_and_checkpoint():
    list_params = effects.validate_effect_action_args(effects.EFFECT_LIST, valid_args(effects.EFFECT_LIST))
    normalized = effects.validate_effect_trusted_context(effects.EFFECT_LIST, list_params, context(scope=None))
    assert normalized["scope"] is None and normalized["checkpoint"] is None
    expect_error("caller_identity_required", lambda: effects.validate_effect_trusted_context(effects.EFFECT_LIST, list_params, None))
    expect_error("caller_identity_required", lambda: effects.validate_effect_trusted_context(effects.EFFECT_LIST, list_params, {}))
    expect_error(
        "caller_identity_required",
        lambda: effects.validate_effect_trusted_context(effects.EFFECT_LIST, list_params, context(caller_id=" ")),
    )
    expect_error(
        "caller_identity_required",
        lambda: effects.validate_effect_trusted_context(effects.EFFECT_LIST, list_params, context(role="admin")),
    )
    expect_error(
        "session_required",
        lambda: effects.validate_effect_trusted_context(effects.EFFECT_LIST, list_params, context(session_fact={})),
    )
    expect_error(
        "session_not_ready",
        lambda: effects.validate_effect_trusted_context(effects.EFFECT_LIST, list_params, context(session_fact=session(active=False))),
    )
    expect_error(
        "scope_forbidden",
        lambda: effects.validate_effect_trusted_context(effects.EFFECT_LIST, list_params, context(session_fact=session(authorized=False))),
    )
    add_params = effects.validate_effect_action_args(effects.EFFECT_ADD, valid_args(effects.EFFECT_ADD))
    expect_error("scope_forbidden", lambda: effects.validate_effect_trusted_context(effects.EFFECT_ADD, add_params, context(scope=None)))
    expect_error(
        "scope_forbidden",
        lambda: effects.validate_effect_trusted_context(effects.EFFECT_ADD, add_params, context(scope={"id": "s", "kind": "bogus"})),
    )
    expect_error(
        "scope_forbidden",
        lambda: effects.validate_effect_trusted_context(
            effects.EFFECT_ADD, add_params, context(scope=resource_scope(resources.new_resource_id()))
        ),
    )
    assert effects.validate_effect_trusted_context(effects.EFFECT_ADD, add_params, context())["scope"]["kind"] == "exclusive"
    covered = effects.validate_effect_trusted_context(
        effects.EFFECT_ADD, add_params, context(scope=resource_scope(add_params["target"]["id"]))
    )
    assert covered["scope"]["kind"] == "resources"
    set_params = effects.validate_effect_action_args(effects.EFFECT_SET, valid_args(effects.EFFECT_SET))
    expect_error(
        "scope_forbidden",
        lambda: effects.validate_effect_trusted_context(
            effects.EFFECT_SET, set_params, context(scope=resource_scope(set_params["target"]["id"]))
        ),
    )
    both = effects.validate_effect_trusted_context(
        effects.EFFECT_SET,
        set_params,
        context(scope=resource_scope(set_params["target"]["id"], set_params["modifier"]["id"])),
    )
    assert both["scope"]["kind"] == "resources"
    boolean_args = add_args("boolean", {"operation": "difference", "cutter": ref("object")}, "bake", consume_cutter=True)
    boolean_params = effects.validate_effect_action_args(effects.EFFECT_ADD, boolean_args)
    cutter_id = boolean_params["parameters"]["cutter"]["id"]
    both_ids = (boolean_params["target"]["id"], cutter_id)
    expect_error(
        "unsupported",
        lambda: effects.validate_effect_trusted_context(
            effects.EFFECT_ADD, boolean_params, context(scope=EXCLUSIVE, checkpoint=None)
        ),
    )
    for bad_checkpoint in (
        {},
        {"id": "cp", "verified": False, "identity": "i", "digest": "d"},
        {"id": "cp", "verified": True, "identity": "", "digest": "d"},
        {"id": "cp", "verified": True, "identity": "i"},
    ):
        expect_error(
            "unsupported",
            lambda bad_checkpoint=bad_checkpoint: effects.validate_effect_trusted_context(
                effects.EFFECT_ADD, boolean_params, context(scope=EXCLUSIVE, checkpoint=bad_checkpoint)
            ),
        )
    expect_error(
        "scope_forbidden",
        lambda: effects.validate_effect_trusted_context(
            effects.EFFECT_ADD,
            boolean_params,
            context(scope=resource_scope(boolean_params["target"]["id"]), checkpoint=CHECKPOINT),
        ),
    )
    consuming_ctx = effects.validate_effect_trusted_context(
        effects.EFFECT_ADD,
        boolean_params,
        context(scope=resource_scope(*both_ids), checkpoint=CHECKPOINT),
    )
    assert consuming_ctx["checkpoint"]["verified"] is True and consuming_ctx["scope"]["kind"] == "resources"
    keep_live_consuming = add_args(
        "boolean", {"operation": "difference", "cutter": ref("object")}, "keep_live", consume_cutter=True
    )
    keep_params = effects.validate_effect_action_args(effects.EFFECT_ADD, keep_live_consuming)
    expect_error(
        "invalid_params",
        lambda: effects.validate_effect_trusted_context(
            effects.EFFECT_ADD, keep_params, context(scope=EXCLUSIVE, checkpoint=CHECKPOINT)
        ),
    )


def test_intents_and_write_plans_match_existing_shapes_and_writesets_validation():
    from dsh_blender_runtime.modeling import writesets

    args = add_args()
    intent = effects.build_effect_intent(effects.EFFECT_ADD, args)
    assert intent["verb"] == effects.EFFECT_ADD and intent["persistence"] == "keep_live"
    assert intent["targets"] == [args["target"]]
    assert intent["parameters"]["effect"] == "subdivision_surface"
    assert intent["parameters"]["levels"] == 1 and intent["parameters"]["persistence"] == "keep_live"
    assert intent["effects"] == ["create_modifier:subdivision_surface"]
    draft = effects.build_effect_write_plan(effects.EFFECT_ADD, args, context())
    assert draft["verb"] == effects.EFFECT_ADD and draft["persistence"] == "keep_live"
    assert draft["reads"] == [args["target"]["id"]] and draft["writes"] == [args["target"]["id"]]
    assert draft["consumes"] == [] and draft["deletes"] == []
    assert draft["creates_modifier"] is True and draft["requires_checkpoint"] is False
    assert draft["consuming"] is False and draft["exclusive_scope"] is True
    derived = effects.derive_effect_write_plan(effects.EFFECT_ADD, args, context())
    validated = writesets.validate_write_plan(derived)
    assert validated["verb"] == effects.EFFECT_ADD and validated["affected"] == [args["target"]["id"]]
    assert validated["scope"] == {"kind": "exclusive"} and validated["intent"] == intent

    bake_args = add_args("subdivision_surface", {"levels": 1}, "bake")
    assert "bake_modifier" in effects.build_effect_intent(effects.EFFECT_ADD, bake_args)["effects"]
    cutter = ref("object")
    boolean_args = add_args("boolean", {"operation": "difference", "cutter": cutter})
    boolean_intent = effects.build_effect_intent(effects.EFFECT_ADD, boolean_args)
    assert boolean_intent["targets"] == [boolean_args["target"], cutter]
    assert boolean_intent["effects"] == ["create_modifier:boolean", "reference_cutter"]
    boolean_plan = effects.derive_effect_write_plan(effects.EFFECT_ADD, boolean_args, context())
    writesets.validate_write_plan(boolean_plan)
    assert cutter["id"] in boolean_plan["reads"]
    assert cutter["id"] not in boolean_plan["writes"] + boolean_plan["consumes"] + boolean_plan["deletes"]
    assert boolean_plan["affected"] == [boolean_args["target"]["id"]]

    consuming_args = add_args("boolean", {"operation": "union", "cutter": cutter}, "bake", consume_cutter=True)
    consuming_ctx = context(scope=resource_scope(consuming_args["target"]["id"], cutter["id"]), checkpoint=CHECKPOINT)
    consuming_intent = effects.build_effect_intent(effects.EFFECT_ADD, consuming_args)
    assert consuming_intent["effects"] == [
        "create_modifier:boolean",
        "reference_cutter",
        "bake_modifier",
        "consume_cutter",
    ]
    assert consuming_intent["parameters"]["consume_cutter"] is True
    consuming_draft = effects.build_effect_write_plan(effects.EFFECT_ADD, consuming_args, consuming_ctx)
    assert consuming_draft["consumes"] == [cutter["id"]] and consuming_draft["deletes"] == [cutter["id"]]
    assert consuming_draft["requires_checkpoint"] is True and consuming_draft["consuming"] is True
    assert consuming_draft["exclusive_scope"] is False
    consuming_plan = effects.derive_effect_write_plan(effects.EFFECT_ADD, consuming_args, consuming_ctx)
    writesets.validate_write_plan(consuming_plan)
    assert consuming_plan["affected"] == [consuming_args["target"]["id"], cutter["id"]]
    assert set(consuming_plan["scope"]["resources"]) >= {consuming_args["target"]["id"], cutter["id"]}
    assert effects.derive_effect_write_plan(effects.EFFECT_ADD, consuming_args, context(checkpoint=CHECKPOINT))[
        "scope"
    ] == {"kind": "exclusive"}

    set_args_value = {"target": ref("object"), "modifier": ref("modifier", 2), "parameters": {"axes": ["x"]}}
    set_intent = effects.build_effect_intent(effects.EFFECT_SET, set_args_value)
    assert set_intent["effects"] == ["update_modifier_parameters"]
    assert set_intent["parameters"] == {"axes": ["x"]}
    set_draft = effects.build_effect_write_plan(effects.EFFECT_SET, set_args_value, context())
    assert set_draft["writes"] == [set_args_value["target"]["id"], set_args_value["modifier"]["id"]]
    assert set_draft["deletes"] == [] and set_draft["creates_modifier"] is False
    set_plan = effects.derive_effect_write_plan(effects.EFFECT_SET, set_args_value, context())
    writesets.validate_write_plan(set_plan)
    assert set(set_plan["scope"]["resources"]) == set(set_draft["writes"])
    boolean_set = {"target": ref("object"), "modifier": ref("modifier", 2), "parameters": {"operation": "union"}}
    assert effects.build_effect_write_plan(effects.EFFECT_SET, boolean_set, context())["reads"] == [
        boolean_set["target"]["id"],
        boolean_set["modifier"]["id"],
    ]
    cutter_set_args = {
        "target": ref("object"),
        "modifier": ref("modifier", 2),
        "parameters": {"cutter": ref("object")},
    }
    cutter_set_plan = effects.derive_effect_write_plan(
        effects.EFFECT_SET, cutter_set_args, context(scope=resource_scope(cutter_set_args["target"]["id"], cutter_set_args["modifier"]["id"]))
    )
    writesets.validate_write_plan(cutter_set_plan)
    assert cutter_set_args["parameters"]["cutter"]["id"] in cutter_set_plan["reads"]
    assert cutter_set_args["parameters"]["cutter"]["id"] not in cutter_set_plan["writes"]
    assert cutter_set_plan["scope"]["kind"] == "resources"

    move_args = valid_args(effects.EFFECT_MOVE)
    move_intent = effects.build_effect_intent(effects.EFFECT_MOVE, move_args)
    assert move_intent["effects"] == ["reorder_modifier_stack"] and move_intent["parameters"] == {"index": 1}
    move_plan = effects.derive_effect_write_plan(effects.EFFECT_MOVE, move_args, context())
    writesets.validate_write_plan(move_plan)
    enable_args = valid_args(effects.EFFECT_ENABLE)
    assert effects.build_effect_intent(effects.EFFECT_ENABLE, enable_args)["effects"] == ["toggle_modifier"]
    remove_args = valid_args(effects.EFFECT_REMOVE)
    remove_intent = effects.build_effect_intent(effects.EFFECT_REMOVE, remove_args)
    assert remove_intent["effects"] == ["remove_modifier"] and remove_intent["parameters"] == {}
    remove_plan = effects.derive_effect_write_plan(effects.EFFECT_REMOVE, remove_args, context())
    writesets.validate_write_plan(remove_plan)
    assert remove_plan["deletes"] == [remove_args["modifier"]["id"]]
    bake_args_value = valid_args(effects.EFFECT_BAKE)
    bake_intent = effects.build_effect_intent(effects.EFFECT_BAKE, bake_args_value)
    assert bake_intent["effects"] == ["bake_modifier"] and bake_intent["persistence"] == "bake"
    bake_plan = effects.derive_effect_write_plan(effects.EFFECT_BAKE, bake_args_value, context())
    writesets.validate_write_plan(bake_plan)
    assert bake_plan["deletes"] == [bake_args_value["modifier"]["id"]]
    assert bake_plan["intent"]["persistence"] == "bake"
    expect_error("invalid_params", lambda: effects.build_effect_write_plan(effects.EFFECT_LIST, valid_args(effects.EFFECT_LIST), context()))
    list_intent = effects.build_effect_intent(effects.EFFECT_LIST, valid_args(effects.EFFECT_LIST))
    assert list_intent["effects"] == ["read_modifier_stack"] and list_intent["persistence"] is None


def _prewrite_checks():
    for op in ALL_ACTIONS:
        assert op in effects.ACTION_HANDLERS
        assert op in effects.EFFECT_DECLARED_ERRORS
    unknown = effects.dispatch("modeling_effect_unknown", {}, context())
    assert unknown["ok"] is False and unknown["committed"] is False and unknown["complete"] is False
    assert unknown["failure"] == {"code": "unsupported", "scene_changed": False, "recovery": "rejected_before_write"}
    json.dumps(unknown, allow_nan=False)
    no_context = effects.dispatch(effects.EFFECT_ADD, valid_args(effects.EFFECT_ADD), None)
    assert no_context["ok"] is False and no_context["failure"]["code"] == "caller_identity_required"
    assert no_context["failure"]["code"] in effects.EFFECT_DECLARED_ERRORS[effects.EFFECT_ADD]
    assert no_context["committed"] is False and no_context["failure"]["recovery"] == "rejected_before_write"
    bad_args = effects.dispatch(effects.EFFECT_ADD, {"target": ref("object")}, context())
    assert bad_args["ok"] is False and bad_args["failure"]["code"] == "invalid_params"
    assert bad_args["failure"]["code"] in effects.EFFECT_DECLARED_ERRORS[effects.EFFECT_ADD]
    json.dumps(bad_args, allow_nan=False)
    bad_scope = effects.dispatch(
        effects.EFFECT_SET,
        valid_args(effects.EFFECT_SET),
        context(scope=resource_scope(valid_args(effects.EFFECT_SET)["target"]["id"])),
    )
    assert bad_scope["ok"] is False and bad_scope["failure"]["code"] == "scope_forbidden"
    assert bad_scope["failure"]["code"] in effects.EFFECT_DECLARED_ERRORS[effects.EFFECT_SET]
    list_failure = effects.dispatch(effects.EFFECT_LIST, {"target": ref("mesh")}, context())
    assert list_failure["ok"] is False and list_failure["failure"]["code"] == "invalid_params"
    assert modifier_stack.dispatch_effect is effects.dispatch
    legacy_unknown = modifier_stack.dispatch(effects.EFFECT_ADD, valid_args(effects.EFFECT_ADD), context())
    assert legacy_unknown["ok"] is False and legacy_unknown["failure"]["code"] == "unsupported"
    for op in ALL_ACTIONS:
        assert op not in modifier_stack.P_ACTION_HANDLERS
        assert op not in intents.ACTION_NAMES
    assert modifier_stack.SUPPORTED_MODIFIER_TYPES == ("BEVEL", "BOOLEAN")
    assert modifier_stack.mm_to_blender_units(125, 1.0) == 0.125
    assert abs(modifier_stack.blender_units_to_mm(0.125, 1.0) - 125.0) < 1e-9
    assert modifier_stack.boolean_operation_to_blender("difference") == "DIFFERENCE"
    assert modifier_stack.blender_operation_to_contract("UNION") == "union"
    assert modifier_stack.plan_stack_move(["a", "b", "c"], 2, 0) == ["c", "a", "b"]


def test_pure_dispatch_failures_and_boundary_without_bpy():
    _prewrite_checks()
    lines = [
        "import json, runpy, sys",
        "ns = runpy.run_path(%r)" % str(Path(__file__).resolve()),
        "assert 'bpy' not in sys.modules, 'bpy imported before checks'",
        "ns['_prewrite_checks']()",
        "from dsh_blender_runtime.modeling.actions import dispatch as kernel_dispatch",
        "assert 'bpy' not in sys.modules, 'bpy imported by checks'",
        "ctx = {'caller': {'id': 'agent-main', 'role': 'main'}, 'session': {'id': 's1', 'active': True, 'authorized': True}, 'scope': {'id': 's1', 'kind': 'exclusive'}}",
        "target = {'id': '11111111-1111-4111-8111-111111111111', 'kind': 'object', 'revision': 1, 'generation': 0}",
        "with kernel_dispatch.bound_call(ctx):",
        "    result = kernel_dispatch.execute('modeling_effect_add', {'target': target, 'effect': 'array', 'parameters': {'count': 2}, 'persistence': 'keep_live'})",
        "assert result['ok'] is False and result['failure']['code'] == 'unsupported', result",
        "assert result['failure']['recovery'] == 'rejected_before_write' and result['failure']['scene_changed'] is False",
        "assert 'bpy' not in sys.modules, 'bpy imported by kernel dispatch'",
        "print(json.dumps({'ok': True, 'target': target['id']}))",
    ]
    code = "\n".join(lines)
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert json.loads([line for line in result.stdout.splitlines() if line.strip()][-1])["ok"] is True


def test_modules_import_without_bpy_and_keep_legacy_exports():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import effects, intents, modifier_stack",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "for banned in ('bmesh', 'numpy'):",
            "    assert banned not in sys.modules, banned",
            "print(json.dumps({'effects': list(effects.EFFECT_KINDS), 'actions': list(effects.ACTION_NAMES), 'supported': sorted(modifier_stack.SUPPORTED_MODIFIER_TYPES)}))",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=120,
    )
    assert result.returncode == 0, result.stderr
    payload = json.loads([line for line in result.stdout.splitlines() if line.strip()][-1])
    assert payload["effects"] == list(ALL_EFFECTS)
    assert payload["actions"] == list(ALL_ACTIONS)
    assert payload["supported"] == ["BEVEL", "BOOLEAN"]
