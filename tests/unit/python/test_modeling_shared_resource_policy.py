# -*- coding: utf-8 -*-
"""Pure-logic shared mesh/material/GN graph/global-state write protection policy (no bpy)."""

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


def make_plan(verb, *, reads, writes, consumes, deletes, affected, scope, exclusive_scope, intent, global_reads=None, global_writes=None):
    return writesets.validate_write_plan({
        "version": 1,
        "validated": True,
        "verb": verb,
        "reads": list(reads),
        "writes": list(writes),
        "consumes": list(consumes),
        "deletes": list(deletes),
        "affected": list(affected),
        "scope": scope,
        "exclusive_scope": exclusive_scope,
        "global_reads": list(global_reads or []),
        "global_writes": list(global_writes or []),
        "dependencies": {},
        "reasons": [],
        "unbounded": False,
        "intent": intent,
    })


def test_shared_mesh_and_material_require_all_affected_scope_or_exclusive():
    mesh = ref("mesh")
    s1, s2, other = ref("object"), ref("object"), ref("object")
    mesh_plan = make_plan(
        "mesh_data_write",
        reads=[mesh["id"], s1["id"], s2["id"]],
        writes=[mesh["id"]],
        consumes=[],
        deletes=[],
        affected=[s1["id"], s2["id"]],
        scope={"kind": "resources", "resources": sorted([mesh["id"], s1["id"], s2["id"]])},
        exclusive_scope=False,
        intent=intents.build_internal_intent("mesh_data_write", [mesh], parameters={"affected_ids": sorted([s1["id"], s2["id"]])}),
    )
    assert coordination.required_ids(mesh_plan) == sorted([mesh["id"], s1["id"], s2["id"]])
    denied = coordination.scope_decision({"kind": "resources", "resources": [mesh["id"], s1["id"]]}, mesh_plan)
    assert denied["ok"] is False and denied["missing"] == [s2["id"]]
    assert coordination.scope_decision(
        {"kind": "resources", "resources": [mesh["id"], s1["id"], s2["id"]]}, mesh_plan)["ok"] is True
    assert coordination.scope_decision({"kind": "exclusive"}, mesh_plan)["ok"] is True
    object_plan = writesets.derive_write_plan(intents.BEVEL_ADD, {
        "target": s2, "width_mm": 10.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"})
    unrelated_plan = writesets.derive_write_plan(intents.BEVEL_ADD, {
        "target": other, "width_mm": 10.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"})
    assert coordination.plans_conflict(mesh_plan, object_plan) is True
    assert coordination.plans_conflict(mesh_plan, unrelated_plan) is False

    material = ref("material")
    o1, o2 = ref("object"), ref("object")
    material_plan = make_plan(
        "material_write",
        reads=[material["id"], o1["id"], o2["id"]],
        writes=[material["id"]],
        consumes=[],
        deletes=[],
        affected=[o1["id"], o2["id"]],
        scope={"kind": "resources", "resources": sorted([material["id"], o1["id"], o2["id"]])},
        exclusive_scope=False,
        intent=intents.build_internal_intent("material_write", [material], parameters={"affected_ids": sorted([o1["id"], o2["id"]])}),
    )
    denied_material = coordination.scope_decision(
        {"kind": "resources", "resources": [material["id"], o1["id"]]}, material_plan)
    assert denied_material["ok"] is False and denied_material["missing"] == [o2["id"]]
    assert coordination.scope_decision({"kind": "exclusive"}, material_plan)["ok"] is True
    tampered = copy.deepcopy(material_plan)
    tampered["affected"] = [o1["id"]]
    tampered["scope"]["resources"] = sorted([material["id"], o1["id"]])
    expect_error("invalid_params", lambda: writesets.validate_write_plan(tampered))


def test_shared_graph_requires_all_users_but_instance_write_only_itself():
    tree = ref("node_tree")
    g1, g2 = ref("object"), ref("object")
    m1, m2 = ref("modifier", 2), ref("modifier", 2)
    graph_plan = make_plan(
        "gn_graph_write",
        reads=sorted([tree["id"], g1["id"], g2["id"], m1["id"], m2["id"]]),
        writes=[tree["id"]],
        consumes=[],
        deletes=[],
        affected=sorted([g1["id"], g2["id"], m1["id"], m2["id"]]),
        scope={"kind": "resources", "resources": sorted([tree["id"], g1["id"], g2["id"], m1["id"], m2["id"]])},
        exclusive_scope=False,
        intent=intents.build_internal_intent("gn_graph_write", [tree], parameters={"affected_ids": sorted([g1["id"], g2["id"], m1["id"], m2["id"]])}),
    )
    partial = coordination.scope_decision(
        {"kind": "resources", "resources": sorted([tree["id"], g1["id"], m1["id"]])}, graph_plan)
    assert partial["ok"] is False
    assert set(partial["missing"]) == {g2["id"], m2["id"]}
    assert coordination.scope_decision({"kind": "exclusive"}, graph_plan)["ok"] is True
    tampered_graph = copy.deepcopy(graph_plan)
    tampered_graph["scope"]["resources"] = sorted([tree["id"], g1["id"], m1["id"]])
    expect_error("invalid_params", lambda: writesets.validate_write_plan(tampered_graph))

    instance_plan = make_plan(
        "gn_instance_write",
        reads=sorted([g1["id"], m1["id"], tree["id"]]),
        writes=[g1["id"], m1["id"]],
        consumes=[],
        deletes=[],
        affected=[g1["id"], m1["id"]],
        scope={"kind": "resources", "resources": sorted([g1["id"], m1["id"]])},
        exclusive_scope=False,
        intent=intents.build_internal_intent("gn_instance_write", [g1, m1]),
    )
    assert coordination.required_ids(instance_plan) == sorted([g1["id"], m1["id"]])
    assert coordination.scope_decision({"kind": "resources", "resources": sorted([g1["id"], m1["id"]])}, instance_plan)["ok"] is True
    assert coordination.scope_decision({"kind": "resources", "resources": [g1["id"]]}, instance_plan)["ok"] is False
    other_instance = make_plan(
        "gn_instance_write",
        reads=sorted([g2["id"], m2["id"], tree["id"]]),
        writes=[g2["id"], m2["id"]],
        consumes=[],
        deletes=[],
        affected=[g2["id"], m2["id"]],
        scope={"kind": "resources", "resources": sorted([g2["id"], m2["id"]])},
        exclusive_scope=False,
        intent=intents.build_internal_intent("gn_instance_write", [g2, m2]),
    )
    assert coordination.plans_conflict(instance_plan, other_instance) is False
    assert coordination.plans_conflict(instance_plan, graph_plan) is True


def test_shared_user_reads_and_target_kinds_are_bound_to_the_intent():
    for verb, kind in (("mesh_data_write", "mesh"), ("material_write", "material"), ("gn_graph_write", "node_tree")):
        target, user = ref(kind), ref()
        plan = make_plan(
            verb, reads=[target["id"], user["id"]], writes=[target["id"]], consumes=[], deletes=[], affected=[user["id"]],
            scope={"kind": "resources", "resources": [target["id"], user["id"]]}, exclusive_scope=False,
            intent=intents.build_internal_intent(verb, [target], parameters={"affected_ids": [user["id"]]}),
        )
        for reads in ([target["id"]], [user["id"]]):
            invalid = {**plan, "reads": reads}
            expect_error("invalid_params", lambda invalid=invalid: writesets.validate_write_plan(invalid))
            assert coordination.scope_decision({"kind": "exclusive"}, invalid)["ok"] is False
        wrong_kind = {**plan["intent"], "targets": [user]}
        expect_error("invalid_params", lambda intent=wrong_kind: writesets.derive_write_plan(intent))
        forged = {**plan["intent"], "unbounded": True}
        expect_error("invalid_params", lambda intent=forged: writesets.derive_write_plan(intent))


def test_boolean_consumption_cannot_be_wrapped_as_target_only():
    target, cutter = ref("object"), ref("object")
    keep = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target, "cutter": cutter, "operation": "difference", "persistence": "keep_live"})
    consume = writesets.derive_write_plan(intents.BOOLEAN_ADD, {
        "target": target, "cutter": cutter, "operation": "difference",
        "persistence": "bake", "consume_cutter": True})
    assert coordination.required_ids(keep) == [target["id"]]
    assert coordination.required_ids(consume) == sorted([target["id"], cutter["id"]])

    wrapped = copy.deepcopy(consume)
    wrapped["writes"] = [target["id"]]
    wrapped["consumes"] = []
    wrapped["deletes"] = []
    wrapped["affected"] = [target["id"]]
    wrapped["scope"] = {"kind": "resources", "resources": [target["id"]]}
    expect_error("invalid_params", lambda: writesets.validate_write_plan(wrapped))

    no_scope_cutter = copy.deepcopy(consume)
    no_scope_cutter["scope"] = {"kind": "resources", "resources": [target["id"]]}
    expect_error("invalid_params", lambda: writesets.validate_write_plan(no_scope_cutter))

    for field, value in (("writes", [target["id"], cutter["id"]]),
                         ("consumes", [cutter["id"]]),
                         ("deletes", [cutter["id"]]),
                         ("affected", [target["id"], cutter["id"]])):
        tampered_keep = copy.deepcopy(keep)
        tampered_keep[field] = value
        expect_error("invalid_params", lambda tampered_keep=tampered_keep: writesets.validate_write_plan(tampered_keep))

    cutter_write = writesets.derive_write_plan(intents.BEVEL_ADD, {
        "target": cutter, "width_mm": 10.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"})
    assert coordination.plans_conflict(keep, cutter_write) is False
    assert coordination.plans_conflict(consume, cutter_write) is True
    for extra in ({"scope": {"kind": "exclusive"}}, {"authorized": True}, {"consume_scope": [cutter["id"]]}):
        expect_error("invalid_params", lambda extra=extra: intents.validate_action_args(
            intents.BOOLEAN_ADD, {"target": target, "cutter": cutter, "operation": "difference",
                                  "persistence": "keep_live", **extra}))


def test_global_state_is_exclusive_and_reads_active_and_selection():
    active = ref("object")
    selected = [ref("object"), ref("object"), active]
    reads = writesets.implicit_global_reads(active["id"], [item["id"] for item in selected] + [None, ""])
    assert reads == sorted({active["id"], selected[0]["id"], selected[1]["id"]})
    assert writesets.implicit_global_reads(None, []) == []

    for effect in intents.GLOBAL_STATE_EFFECTS:
        plan = writesets.derive_write_plan(intents.build_internal_intent("global_state_write", effect=effect))
        assert plan["exclusive_scope"] is True and plan["scope"] == {"kind": "exclusive"}
        assert plan["global_writes"] == [effect]
        assert "scene.active_object" in plan["global_reads"] and "scene.selection" in plan["global_reads"]
        denied = coordination.scope_decision(
            {"kind": "resources", "resources": [active["id"], selected[0]["id"], selected[1]["id"]]}, plan)
        assert denied["ok"] is False and denied["reason"] == "exclusive_required"
        assert coordination.scope_decision({"kind": "exclusive"}, plan)["ok"] is True
        assert coordination.plans_conflict(plan, writesets.derive_write_plan(intents.BEVEL_ADD, {
            "target": active, "width_mm": 10.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"})) is True
        tampered = copy.deepcopy(plan)
        tampered["exclusive_scope"] = False
        tampered["scope"] = {"kind": "resources", "resources": [active["id"]]}
        expect_error("invalid_params", lambda tampered=tampered: writesets.validate_write_plan(tampered))


def test_wrong_or_extra_scope_fields_never_authorize():
    target = ref("object")
    plan = writesets.derive_write_plan(intents.BEVEL_ADD, {
        "target": target, "width_mm": 10.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"})
    wrong_name = coordination.scope_decision(
        {"kind": "resources", "resources": [target["id"]], "names": ["other"], "scope": {"kind": "exclusive"}}, plan)
    assert wrong_name["ok"] is True  # correct id still required; names/extra fields are ignored
    missing = coordination.scope_decision(
        {"kind": "resources", "resources": [], "names": ["target"], "authorized": True}, plan)
    assert missing["ok"] is False and missing["missing"] == [target["id"]]
    for bad_scope in (None, {}, {"kind": "resources"}, {"kind": "exclusive", "resources": "x"},
                      {"kind": "resources", "resources": ["not-a-uuid"]}):
        assert coordination.scope_decision(bad_scope, plan)["ok"] is False
    expect_error("invalid_params", lambda: intents.validate_action_args(intents.BEVEL_ADD, {
        "target": target, "width_mm": 10.0, "segments": 1, "angle_deg": 30.0,
        "persistence": "keep_live", "scope": {"kind": "exclusive"}}))


def test_shared_policy_imports_without_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import coordination, intents, writesets",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "print(json.dumps({'effects': list(intents.GLOBAL_STATE_EFFECTS)}))",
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
    assert payload["effects"] == ["scene.active_object", "scene.selection", "scene.render_settings"]
