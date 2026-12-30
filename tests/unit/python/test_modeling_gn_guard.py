# -*- coding: utf-8 -*-
"""1.19 guarded geometry nodes writes: closed args, real plans, coordination and recovery (no bpy)."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import intents, resources, writesets  # noqa: E402
from dsh_blender_runtime.modeling.actions import guarded_write  # noqa: E402
from dsh_blender_runtime.modeling.gn import graph as gn_graph  # noqa: E402
from dsh_blender_runtime.modeling.gn import guard  # noqa: E402

TX_ID = "11111111-2222-4333-8444-555555555555"
DIGEST = "a" * 64
DIGEST_B = "b" * 64


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def trusted_context(role="main", caller_id="actor-main", session_id="session-1", scope=None, authorized=True):
    return {
        "caller": {"id": caller_id, "role": role},
        "session": {"id": session_id, "active": True, "authorized": authorized},
        "scope": {"id": session_id, "kind": "exclusive"} if scope is None else scope,
    }


def expect_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError " + code)


def expect_failure(code, result):
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["failure"]["code"] == code, (code, result["failure"])
    json.dumps(result, allow_nan=False)
    return result


def graph_add_args(tree, node_type="GeometryNodeMeshGrid", **extra):
    return {"target": tree, "node_type": node_type, **extra}


def static_graph_plan(tree, operation=intents.GN_ADD, shared=False):
    intent = intents.build_internal_intent(
        "gn_graph_write",
        [tree],
        parameters={"operation": operation, "shared": shared, "affected_ids": []},
    )
    return writesets.derive_write_plan(intent, scene=None)


def post_entry(ref_value, *, post_ref=None, digest=DIGEST, post_digest=DIGEST, post_status="live"):
    return {
        "ref": dict(ref_value),
        "digest": digest,
        "post_status": post_status,
        "post_ref": dict(post_ref) if post_ref is not None else dict(ref_value),
        "post_digest": post_digest,
    }


class FakeBlock:
    def __init__(self, name="Fake"):
        self.name = name
        self.modifiers = []
        self.data = None


class FakeModifier:
    def __init__(self, *, kind="NODES", node_group=None, persistent_uid=7):
        self.type = kind
        self.node_group = node_group
        self.persistent_uid = persistent_uid


class FakeResolved:
    def __init__(self, ref_value, block=None):
        self.ref = dict(ref_value)
        self.block = block if block is not None else FakeBlock()
        self.owner = None


class FakeActions:
    def __init__(self, *, validate_error=None, apply_result=None, apply_error=None, on_apply=None):
        self.validate_error = validate_error
        self.apply_result = apply_result if apply_result is not None else {}
        self.apply_error = apply_error
        self.on_apply = on_apply
        self.calls = []

    def validate(self, op, value):
        self.calls.append(("validate", op, value))
        if self.validate_error is not None:
            raise self.validate_error

    def apply_write(self, op, value, *, scene=None):
        self.calls.append(("apply_write", op, value, scene))
        if self.on_apply is not None:
            self.on_apply(op, value, scene)
        if self.apply_error is not None:
            raise self.apply_error
        return self.apply_result


class FakeTransaction:
    def __init__(self, post_resources, *, verify_result=None, compensate_result=None):
        self.post_resources = post_resources
        self.verify_result = verify_result or {
            "ok": True,
            "verified": True,
            "committed": True,
            "recovery": None,
            "conflicts": [],
            "refs": [],
            "released": True,
            "checkpoint_removed": True,
        }
        self.compensate_result = compensate_result or {
            "ok": False,
            "committed": False,
            "failure": {"code": "modeling_recovery_required", "scene_changed": False, "recovery": "compensated"},
            "recovery": "compensated",
            "compensated": True,
        }
        self.calls = []

    def record_post_write(self):
        self.calls.append("record_post_write")
        return {"resources": [dict(item) for item in (self.post_resources or [])]}

    def verify_commit(self, committed_refs, *, expected_digests=None, dependencies_by_id=None):
        self.calls.append(("verify_commit", committed_refs, expected_digests, dependencies_by_id))
        return self.verify_result

    def compensate(self, failure_code="modeling_recovery_required", *, details=None):
        self.calls.append(("compensate", failure_code, details))
        return self.compensate_result

    def release(self):
        self.calls.append("release")
        return {"ok": True, "released": True}


class Harness:
    def __init__(self, monkeypatch, plan, *, actions=None, tx=None, scene=None, resolved_error=None, plan_error=None, resolve_block=None):
        self.scene = scene or object()
        self.plan = plan
        self.plan_error = plan_error
        self.resolved_error = resolved_error
        self.calls = {"derive": [], "resolve": [], "writable": [], "begin": [], "users": []}
        self.resolve_block = resolve_block
        self.actions = actions or FakeActions(apply_result={"ok": True})
        if tx is None:
            self.tx = FakeTransaction([post_entry(ref("node_tree"))])
        else:
            self.tx = tx
        monkeypatch.setattr(guard.resources, "_scene", lambda value=None: value if value is not None else self.scene)
        monkeypatch.setattr(guard.resources, "new_resource_id", lambda: TX_ID)
        monkeypatch.setattr(guard.resources, "resolve", self._resolve)
        monkeypatch.setattr(guard.resources, "_read_modifier_map", lambda block: {})
        monkeypatch.setattr(guard.writesets, "derive_write_plan", self._derive)
        monkeypatch.setattr(guard.recovery, "assert_resource_writable", self._writable)
        monkeypatch.setattr(guard.recovery, "begin_scoped_transaction", self._begin)
        monkeypatch.setattr(guard, "_load_actions", lambda: self.actions)
        monkeypatch.setattr(gn_graph, "users_of_tree", self._users)

    def _derive(self, op, args, *, scene=None):
        self.calls["derive"].append((op, args, scene))
        if self.plan_error is not None:
            raise self.plan_error
        return self.plan

    def _resolve(self, ref_value, *, scene=None, check_revision=True):
        self.calls["resolve"].append((dict(ref_value), scene, check_revision))
        if self.resolved_error is not None:
            raise self.resolved_error
        block = self.resolve_block(ref_value) if callable(self.resolve_block) else None
        return FakeResolved(ref_value, block)

    def _writable(self, ref_value, *, scene=None):
        self.calls["writable"].append((dict(ref_value), scene))
        if self.resolved_error is not None:
            raise self.resolved_error

    def _begin(self, scope, refs, *, scene=None, transaction_id=None):
        self.calls["begin"].append((scope, refs, scene, transaction_id, list(self.tx.calls)))
        return self.tx

    def _users(self, tree_block, scene=None):
        self.calls["users"].append((tree_block, scene))
        return self.users_value if hasattr(self, "users_value") else []


def test_gn_action_validation_is_closed_and_side_effect_free():
    obj = ref("object")
    tree = ref("node_tree")
    valid = {
        intents.GN_CREATE: {"target": obj, "name": "Graph"},
        intents.GN_ADD: {"target": tree, "node_type": "GeometryNodeMeshGrid", "shared": True},
        intents.GN_PROPERTY: {"target": tree, "node": "n1", "property": "operation", "choice": "ADD"},
        intents.GN_DEFAULT: {"target": tree, "node": "n1", "socket": "Value", "value": -0.5},
        intents.GN_CONNECT: {"target": tree, "source": "n1:output:Mesh", "destination": "n2:input:Geometry"},
        intents.GN_EXPOSE: {
            "target": tree, "name": "Height", "socket_type": "NodeSocketFloat", "direction": "INPUT",
            "default_value": 1.0, "minimum": 0.0, "maximum": 2.0,
        },
        intents.GN_ATTACH: {"target": obj, "tree": tree},
        intents.GN_VALUE: {"target": obj, "tree": tree, "identifier": "c1", "value": -0.25},
    }
    assert set(valid) == set(intents.GN_WRITE_ACTIONS)
    assert len(intents.GN_WRITE_ACTIONS) == 8 and len(intents.GN_READ_ACTIONS) == 3
    for op, args in valid.items():
        params = intents.validate_gn_action_args(op, args)
        for key in ("target", "tree"):
            if key in args:
                assert set(params[key]) == {"id", "kind", "revision", "generation"}
                assert params[key] == args[key]
    assert intents.validate_gn_action_args(intents.GN_ADD, {"target": tree, "node_type": "Grid"})["shared"] is False
    assert intents.validate_gn_action_args(intents.GN_EXPOSE, valid[intents.GN_EXPOSE])["default_value"] == 1.0

    base_add = valid[intents.GN_ADD]
    bad_values = [
        {**base_add, "persistence": "keep_live"},
        {**base_add, "caller": {"id": "x", "role": "main"}},
        {**base_add, "scope": {"kind": "exclusive"}},
        {**base_add, "authorized": True},
        {**base_add, "checkpoint": {"id": "cp", "verified": True}},
        {**base_add, "shared": "true"},
        {**base_add, "node_type": ""},
        {**base_add, "target": obj},
        {**base_add, "target": {k: v for k, v in tree.items() if k != "generation"}},
        {**base_add, "target": {**tree, "revision": 0}},
    ]
    for bad in bad_values:
        expect_error("invalid_params", lambda bad=bad: intents.validate_gn_action_args(intents.GN_ADD, bad))
    expect_error("invalid_params", lambda: intents.validate_gn_action_args(intents.GN_PROPERTY, {**valid[intents.GN_PROPERTY], "choice": 1}))
    for value in (float("nan"), float("inf"), True, "1", None):
        expect_error("invalid_params", lambda value=value: intents.validate_gn_action_args(intents.GN_DEFAULT, {**valid[intents.GN_DEFAULT], "value": value}))
        expect_error("invalid_params", lambda value=value: intents.validate_gn_action_args(intents.GN_VALUE, {**valid[intents.GN_VALUE], "value": value}))
    expect_error("invalid_params", lambda: intents.validate_gn_action_args(intents.GN_EXPOSE, {**valid[intents.GN_EXPOSE], "socket_type": "RNA"}))
    expect_error("invalid_params", lambda: intents.validate_gn_action_args(intents.GN_EXPOSE, {**valid[intents.GN_EXPOSE], "direction": "BOTH"}))
    expect_error("invalid_params", lambda: intents.validate_gn_action_args(intents.GN_EXPOSE, {**valid[intents.GN_EXPOSE], "minimum": "0"}))
    expect_error("invalid_params", lambda: intents.validate_gn_action_args(intents.GN_CREATE, {"target": obj, "persistence": "bake"}))
    expect_error("invalid_params", lambda: intents.validate_gn_action_args(intents.GN_ATTACH, {"target": tree, "tree": tree}))
    expect_error("invalid_params", lambda: intents.validate_gn_action_args(intents.GN_VALUE, {"target": obj, "tree": tree, "identifier": "", "value": 1.0}))
    expect_error("invalid_params", lambda: intents.validate_gn_action_args("modeling_gn_bogus", {}))


def test_gn_plans_cover_real_writes_and_scope():
    obj = ref("object")
    tree = ref("node_tree")
    other = ref("object")
    create = writesets.derive_write_plan(intents.GN_CREATE, {"target": obj, "name": "Private"})
    assert create["verb"] == "gn_create" and create["validated"] is True
    assert create["writes"] == [obj["id"]] and create["affected"] == [obj["id"]] and create["reads"] == [obj["id"]]
    assert create["scope"] == {"kind": "resources", "resources": [obj["id"]]} and create["exclusive_scope"] is False

    attach = writesets.derive_write_plan(intents.GN_ATTACH, {"target": other, "tree": tree})
    assert attach["verb"] == "gn_attach"
    assert attach["writes"] == [other["id"]]
    assert set(attach["affected"]) == {other["id"], tree["id"]}
    assert set(attach["scope"]["resources"]) == {other["id"], tree["id"]}
    assert tree["id"] in attach["reads"] and other["id"] in attach["reads"]

    add = writesets.derive_write_plan(intents.GN_ADD, {"target": tree, "node_type": "GeometryNodeMeshGrid"})
    assert add["verb"] == "gn_graph_write" and add["writes"] == [tree["id"]]
    assert add["affected"] == [] and add["scope"] == {"kind": "resources", "resources": [tree["id"]]}
    assert add["intent"]["parameters"]["operation"] == intents.GN_ADD
    assert add["intent"]["parameters"]["shared"] is False
    assert add["intent"]["persistence"] is None

    tampered = json.loads(json.dumps(create))
    tampered["writes"] = []
    expect_error("invalid_params", lambda: writesets.validate_write_plan(tampered))
    tampered_attach = json.loads(json.dumps(attach))
    tampered_attach["scope"]["resources"] = [other["id"]]
    expect_error("invalid_params", lambda: writesets.validate_write_plan(tampered_attach))
    expect_error("invalid_params", lambda: writesets.derive_write_plan("modeling_gn_bogus", {}))
    expect_error("unsupported", lambda: writesets.derive_write_plan(intents.GN_VALUE, {"target": obj, "tree": tree, "identifier": "c1", "value": 1.0}))


def test_shared_graph_plan_requires_shared_flag_and_covers_all_users(monkeypatch):
    tree = ref("node_tree")
    obj_a, mod_a = ref("object"), ref("modifier", 2)
    obj_b, mod_b = ref("object"), ref("modifier", 2)
    tree_block = FakeBlock("SharedTree")
    monkeypatch.setattr(resources, "resolve", lambda ref_value, *, scene=None, check_revision=True: FakeResolved(ref_value, tree_block))
    monkeypatch.setattr(writesets.dependencies, "dependency_vector", lambda ref_value, *, scene=None: {})
    users = [
        {"object_ref": obj_a, "modifier_ref": mod_a, "object_name": "A"},
        {"object_ref": obj_b, "modifier_ref": mod_b, "object_name": "B"},
    ]
    monkeypatch.setattr(gn_graph, "users_of_tree", lambda tree_value, scene=None: users)
    scene = object()
    denied = expect_error(
        "scope_forbidden",
        lambda: writesets.derive_write_plan(intents.GN_ADD, {"target": tree, "node_type": "GeometryNodeMeshGrid"}, scene=scene),
    )
    assert denied.details["reason"] == "shared_scope_required"
    plan = writesets.derive_write_plan(
        intents.GN_ADD,
        {"target": tree, "node_type": "GeometryNodeMeshGrid", "shared": True},
        scene=scene,
    )
    assert plan["writes"] == [tree["id"]]
    assert plan["affected"] == sorted([obj_a["id"], mod_a["id"], obj_b["id"], mod_b["id"]])
    assert set(plan["scope"]["resources"]) == {tree["id"], obj_a["id"], mod_a["id"], obj_b["id"], mod_b["id"]}
    assert plan["intent"]["parameters"]["shared"] is True

    bevel_plan = writesets.derive_write_plan(
        intents.BEVEL_ADD,
        {"target": obj_a, "width_mm": 10.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"},
    )
    assert guarded_write.coordination.plans_conflict(bevel_plan, plan) is True
    held = guarded_write._COORDINATOR.acquire({"id": "other-actor", "role": "main"}, bevel_plan)
    assert held["ok"] is True
    try:
        conflict = guarded_write._COORDINATOR.acquire({"id": "other-actor", "role": "main"}, plan)
        assert conflict["ok"] is False and conflict["failure"]["code"] == "scope_conflict"
    finally:
        guarded_write._COORDINATOR.release(held["token"])


def test_value_plan_targets_only_this_instance(monkeypatch):
    obj = ref("object")
    tree = ref("node_tree")
    modifier_ref = ref("modifier", 2)
    tree_block = FakeBlock("Tree")
    obj_block = FakeBlock("Object")
    modifier = FakeModifier(node_group=tree_block, persistent_uid=11)
    obj_block.modifiers = [modifier]
    monkeypatch.setattr(
        resources,
        "resolve",
        lambda ref_value, *, scene=None, check_revision=True: FakeResolved(ref_value, obj_block if ref_value["id"] == obj["id"] else tree_block),
    )
    monkeypatch.setattr(writesets.resources, "current_ref", lambda block, kind=None, *, scene=None, owner=None: dict(modifier_ref))
    monkeypatch.setattr(writesets.dependencies, "dependency_vector", lambda ref_value, *, scene=None: {})
    plan = writesets.derive_write_plan(
        intents.GN_VALUE,
        {"target": obj, "tree": tree, "identifier": "c1", "value": 1.0},
        scene=object(),
    )
    assert plan["verb"] == "gn_instance_write"
    assert plan["writes"] == [obj["id"], modifier_ref["id"]]
    assert plan["affected"] == [obj["id"], modifier_ref["id"]]
    assert plan["scope"] == {"kind": "resources", "resources": sorted([obj["id"], modifier_ref["id"]])}
    assert tree["id"] not in plan["scope"]["resources"] and tree["id"] not in plan["writes"] and tree["id"] not in plan["affected"]
    assert plan["intent"]["parameters"]["identifier"] == "c1"


def test_guard_success_derives_plan_checks_health_coordinates_and_verifies(monkeypatch):
    tree = ref("node_tree")
    advanced = resources.make_ref(tree["id"], "node_tree", 2, tree["generation"])
    plan = static_graph_plan(tree)
    post = [post_entry(tree, post_ref=advanced, digest=DIGEST, post_digest=DIGEST_B)]
    actions = FakeActions(
        apply_result={
            "ok": True,
            "tree_ref": advanced,
            "handle": "n1",
            "receipt": {"target": advanced},
            "observations": [{"target": advanced, "view": "evaluated"}],
            "artifacts": [{"id": "obs-" + tree["id"], "kind": "observation", "reference": DIGEST_B}],
            "targets": ["untrusted-self-report"],
            "affected": ["untrusted-self-report"],
        }
    )
    tx = FakeTransaction(post)
    harness = Harness(monkeypatch, plan, actions=actions, tx=tx)
    args = graph_add_args(tree)
    result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness.scene)
    json.dumps(result, allow_nan=False)
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True
    assert result["failure"] is None and result["persistence"] is None
    assert result["targets"] == [tree]
    assert result["affected"] == [advanced]
    assert result["tree_ref"] == advanced and result["handle"] == "n1"
    assert result["observations"] == [{"target": advanced, "view": "evaluated"}]
    assert result["artifacts"] == [{"id": "obs-" + tree["id"], "kind": "observation", "reference": DIGEST_B}]
    assert actions.calls[0] == ("validate", intents.GN_ADD, args)
    assert actions.calls[1] == ("apply_write", intents.GN_ADD, args, harness.scene)
    assert harness.calls["derive"] == [(intents.GN_ADD, args, harness.scene)]
    resolve_ids = [item[0]["id"] for item in harness.calls["resolve"]]
    assert tree["id"] in resolve_ids and all(item[1] is harness.scene and item[2] is True for item in harness.calls["resolve"])
    assert harness.calls["writable"] == [(tree, harness.scene)]
    scope, refs, scene, tx_id, calls_at_begin = harness.calls["begin"][0]
    assert scope == {"actor_id": "actor-main", "task_id": TX_ID, "resources": [tree["id"]]}
    assert refs == [tree] and scene is harness.scene and tx_id == TX_ID
    assert tx.calls[0] == "record_post_write"
    assert tx.calls[1] == ("verify_commit", {tree["id"]: advanced}, {tree["id"]: DIGEST_B}, None)
    assert "release" not in tx.calls and not any(isinstance(call, tuple) and call[0] == "compensate" for call in tx.calls)
    assert guarded_write._AUTH.get() is None


def test_guard_rejects_validation_trusted_scope_args_and_conflicts_before_write(monkeypatch):
    tree = ref("node_tree")
    plan = static_graph_plan(tree)
    args = graph_add_args(tree)

    harness = Harness(monkeypatch, plan)
    for code, trusted in (
        ("caller_identity_required", {"caller": {"id": " ", "role": "main"}, "session": trusted_context()["session"], "scope": trusted_context()["scope"]}),
        ("session_required", {**trusted_context(), "session": {}}),
        ("session_not_ready", {**trusted_context(), "session": {"id": "session-1", "active": False, "authorized": True}}),
        ("scope_forbidden", trusted_context(authorized=False)),
        ("scope_forbidden", {k: v for k, v in trusted_context().items() if k != "scope"}),
        ("scope_forbidden", trusted_context(scope={"id": "session-1", "kind": "resources", "resources": [tree["id"]]})),
        ("scope_forbidden", {**trusted_context(), "checkpoint": {"id": "cp", "verified": True, "identity": "i", "digest": "d"}}),
    ):
        result = guard.execute_write(intents.GN_ADD, args, trusted, scene=harness.scene)
        expect_failure(code, result)
        assert result["failure"]["recovery"] == "rejected_before_write"
    assert harness.calls["derive"] == [] and harness.calls["begin"] == [] and harness.actions.calls == []

    for validate_error in (
        resources.ModelingError("input_is_linked", "linked"),
        resources.ModelingError("out_of_range", "range"),
        resources.ModelingError("invalid_params", "bad"),
    ):
        actions = FakeActions(validate_error=validate_error)
        harness2 = Harness(monkeypatch, plan, actions=actions)
        result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness2.scene)
        expect_failure(validate_error.code, result)
        assert actions.calls == [("validate", intents.GN_ADD, args)]
        assert harness2.calls["derive"] == [] and harness2.calls["begin"] == []

    for bad_value in (
        {**args, "persistence": "keep_live"},
        {**args, "caller": {"id": "x", "role": "main"}},
        {**args, "scope": {"kind": "exclusive"}},
        {**args, "authorized": True},
        {**args, "shared": "yes"},
        {"target": tree},
    ):
        actions = FakeActions()
        harness3 = Harness(monkeypatch, plan, actions=actions)
        result = guard.execute_write(intents.GN_ADD, bad_value, trusted_context(), scene=harness3.scene)
        expect_failure("invalid_params", result)
        assert harness3.calls["derive"] == [] and harness3.calls["begin"] == []
        assert [call[0] for call in actions.calls] == ["validate"]

    unsupported = guard.execute_write("modeling_gn_bogus", args, trusted_context(), scene=harness.scene)
    expect_failure("invalid_params", unsupported)

    plan_error = Harness(monkeypatch, plan, plan_error=resources.ModelingError("scope_forbidden", "shared"))
    result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=plan_error.scene)
    expect_failure("scope_forbidden", result)
    assert plan_error.calls["begin"] == [] and plan_error.actions.calls[-1][0] == "validate"

    for error, code in (
        (resources.ModelingError("modeling_revision_conflict", "stale"), "modeling_revision_conflict"),
        (resources.ModelingError("modeling_resource_missing", "missing"), "modeling_resource_missing"),
        (resources.ModelingError("modeling_recovery_required", "tainted"), "modeling_recovery_required"),
    ):
        unhealthy = Harness(monkeypatch, plan, resolved_error=error)
        result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=unhealthy.scene)
        expect_failure(code, result)
        assert unhealthy.calls["begin"] == [] and [call[0] for call in unhealthy.actions.calls] == ["validate"]

    monkeypatch.setattr(resources, "_scene", lambda value=None: (_ for _ in ()).throw(ModuleNotFoundError("no runtime /private/project")))
    missing_scene = guard.execute_write(intents.GN_ADD, args, trusted_context())
    expect_failure("unsupported", missing_scene)
    assert "/private/project" not in json.dumps(missing_scene)

    monkeypatch.setattr(guard, "_load_actions", lambda: (_ for _ in ()).throw(ModuleNotFoundError("missing actions")))
    monkeypatch.setattr(resources, "_scene", lambda value=None: object())
    missing_actions = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=object())
    expect_failure("unsupported", missing_actions)


def test_guard_reuses_shared_coordinator_lock_with_modifier_plans(monkeypatch):
    tree = ref("node_tree")
    obj = ref("object")
    mod = ref("modifier", 2)
    advanced = resources.make_ref(tree["id"], "node_tree", 2, tree["generation"])
    user = {"object_ref": obj, "modifier_ref": mod, "object_name": "A"}
    plan = writesets.validate_write_plan(
        {
            "version": 1,
            "validated": True,
            "verb": "gn_graph_write",
            "reads": sorted([tree["id"], obj["id"], mod["id"]]),
            "writes": [tree["id"]],
            "consumes": [],
            "deletes": [],
            "affected": sorted([obj["id"], mod["id"]]),
            "scope": {"kind": "resources", "resources": sorted([tree["id"], obj["id"], mod["id"]])},
            "exclusive_scope": False,
            "global_reads": [],
            "global_writes": [],
            "dependencies": {},
            "reasons": [],
            "unbounded": False,
            "intent": intents.build_internal_intent(
                "gn_graph_write",
                [tree],
                parameters={"operation": intents.GN_ADD, "shared": False, "affected_ids": sorted([obj["id"], mod["id"]])},
            ),
        }
    )
    post = [
        post_entry(tree, post_ref=advanced, digest=DIGEST, post_digest=DIGEST_B),
        post_entry(obj),
        post_entry(mod),
    ]
    args = graph_add_args(tree)

    bevel_plan = writesets.derive_write_plan(
        intents.BEVEL_ADD,
        {"target": obj, "width_mm": 10.0, "segments": 1, "angle_deg": 30.0, "persistence": "keep_live"},
    )
    held = guarded_write._COORDINATOR.acquire({"id": "other-actor", "role": "main"}, bevel_plan)
    assert held["ok"] is True
    try:
        tx = FakeTransaction(post)
        actions = FakeActions(apply_result={"tree_ref": advanced, "handle": "n1"})
        harness = Harness(monkeypatch, plan, actions=actions, tx=tx)
        harness.users_value = [user]
        result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness.scene)
        expect_failure("scope_conflict", result)
        assert result["failure"]["recovery"] == "rejected_before_write"
        assert harness.calls["begin"] == [] and [call[0] for call in actions.calls] == ["validate"]
        assert tx.calls == []
    finally:
        guarded_write._COORDINATOR.release(held["token"])

    tx2 = FakeTransaction(post)
    actions2 = FakeActions(apply_result={"tree_ref": advanced, "handle": "n1"})
    harness2 = Harness(monkeypatch, plan, actions=actions2, tx=tx2)
    harness2.users_value = [user]
    result2 = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness2.scene)
    assert result2["ok"] is True and result2["committed"] is True
    assert result2["affected"][0] == advanced
    assert {item["id"] for item in result2["affected"][1:]} == {obj["id"], mod["id"]}
    assert tx2.verify_result["ok"] is True
    assert guarded_write._AUTH.get() is None


def test_guard_compensates_partial_exceptions_and_preserves_prewrite_codes(monkeypatch):
    tree = ref("node_tree")
    advanced = resources.make_ref(tree["id"], "node_tree", 2, tree["generation"])
    plan = static_graph_plan(tree)
    args = graph_add_args(tree)

    def mutate_tx(tx):
        def on_apply(op, value, scene):
            tx.post_resources = [post_entry(tree, post_ref=advanced, digest=DIGEST, post_digest=DIGEST_B)]
        return on_apply

    tx = FakeTransaction([post_entry(tree)])
    actions = FakeActions(apply_error=resources.ModelingError("out_of_range", "partial range"), on_apply=mutate_tx(tx))
    harness = Harness(monkeypatch, plan, actions=actions, tx=tx)
    result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness.scene)
    expect_failure("modeling_recovery_required", result)
    assert result["failure"]["recovery"] == "compensated" and result["failure"]["scene_changed"] is False
    assert tx.calls == ["record_post_write", ("compensate", "modeling_recovery_required", None)]
    assert [call[0] for call in actions.calls] == ["validate", "apply_write"]

    tx2 = FakeTransaction([post_entry(tree)])
    actions2 = FakeActions(apply_error=resources.ModelingError("input_is_linked", "linked"))
    harness2 = Harness(monkeypatch, plan, actions=actions2, tx=tx2)
    result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness2.scene)
    expect_failure("input_is_linked", result)
    assert result["failure"]["recovery"] == "rejected_before_write" and result["failure"]["scene_changed"] is False
    assert tx2.calls == ["record_post_write", "release"]

    tx3 = FakeTransaction([post_entry(tree)])
    actions3 = FakeActions(
        apply_result={"ok": False, "failure": {"code": "out_of_range", "scene_changed": False, "recovery": "rejected_before_write"}}
    )
    harness3 = Harness(monkeypatch, plan, actions=actions3, tx=tx3)
    result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness3.scene)
    expect_failure("out_of_range", result)
    assert result["failure"]["recovery"] == "rejected_before_write"
    assert tx3.calls == ["record_post_write", "release"]

    tx4 = FakeTransaction([post_entry(tree)])
    actions4 = FakeActions(apply_error=RuntimeError("partial crash"), on_apply=mutate_tx(tx4))
    harness4 = Harness(monkeypatch, plan, actions=actions4, tx=tx4)
    result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness4.scene)
    expect_failure("modeling_recovery_required", result)
    assert result["failure"]["recovery"] == "compensated"
    assert tx4.calls[:2] == ["record_post_write", ("compensate", "modeling_recovery_required", None)]

    needs = {
        "ok": False,
        "committed": False,
        "failure": {"code": "modeling_recovery_required", "scene_changed": True, "recovery": "needs_recovery"},
        "recovery": "needs_recovery",
        "resources": [tree["id"]],
        "affected": [tree["id"]],
    }
    tx5 = FakeTransaction([post_entry(tree)], compensate_result=needs)
    actions5 = FakeActions(apply_error=RuntimeError("partial crash"), on_apply=mutate_tx(tx5))
    harness5 = Harness(monkeypatch, plan, actions=actions5, tx=tx5)
    result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness5.scene)
    expect_failure("modeling_recovery_required", result)
    assert result["failure"]["recovery"] == "needs_recovery" and result["failure"]["scene_changed"] is True
    assert result["complete"] is False


def test_guard_verification_failure_and_no_progress_are_conservative(monkeypatch):
    tree = ref("node_tree")
    advanced = resources.make_ref(tree["id"], "node_tree", 2, tree["generation"])
    plan = static_graph_plan(tree)
    args = graph_add_args(tree)
    failed_verify = {
        "ok": False,
        "recovery": "needs_recovery",
        "failure": {"code": "modeling_recovery_required", "scene_changed": True, "recovery": "needs_recovery"},
        "resources": [tree["id"]],
        "affected": [tree["id"]],
    }
    tx = FakeTransaction(
        [post_entry(tree, post_ref=advanced, digest=DIGEST, post_digest=DIGEST_B)],
        verify_result=failed_verify,
    )
    actions = FakeActions(apply_result={"tree_ref": advanced})
    harness = Harness(monkeypatch, plan, actions=actions, tx=tx)
    result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness.scene)
    expect_failure("modeling_recovery_required", result)
    assert result["failure"]["recovery"] == "needs_recovery" and result["failure"]["scene_changed"] is True
    assert not any(isinstance(call, tuple) and call[0] == "compensate" for call in tx.calls)

    tx2 = FakeTransaction([post_entry(tree)])
    actions2 = FakeActions(apply_result={"tree_ref": tree})
    harness2 = Harness(monkeypatch, plan, actions=actions2, tx=tx2)
    result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness2.scene)
    expect_failure("modeling_recovery_required", result)
    assert result["failure"]["recovery"] == "compensated"
    assert any(isinstance(call, tuple) and call[0] == "compensate" for call in tx2.calls)
    assert not any(isinstance(call, tuple) and call[0] == "verify_commit" for call in tx2.calls)

    tx3 = FakeTransaction([post_entry(tree)])
    actions3 = FakeActions(apply_result="not-a-domain")
    harness3 = Harness(monkeypatch, plan, actions=actions3, tx=tx3)
    result = guard.execute_write(intents.GN_ADD, args, trusted_context(), scene=harness3.scene)
    expect_failure("unsupported", result)
    assert result["failure"]["recovery"] == "rejected_before_write"
    assert tx3.calls == ["record_post_write", "release"]


def test_lost_result_after_graph_commit_never_claims_prewrite_rejection(monkeypatch):
    tree = ref("node_tree")
    advanced = resources.make_ref(tree["id"], "node_tree", 2, tree["generation"])
    tx = FakeTransaction([post_entry(tree, post_ref=advanced, digest=DIGEST, post_digest=DIGEST_B)])
    harness = Harness(monkeypatch, static_graph_plan(tree), tx=tx)
    submit = guarded_write.submit_coordinated
    completed = []

    def lose_reply(*args):
        completed.append(submit(*args))
        raise RuntimeError("reply lost")

    monkeypatch.setattr(guarded_write, "submit_coordinated", lose_reply)
    result = guard.execute_write(intents.GN_ADD, graph_add_args(tree), trusted_context(), scene=harness.scene)
    assert completed[0]["committed"] is True
    assert result["ok"] is False
    assert result["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": "unknown",
        "recovery": "needs_recovery",
    }


def test_guard_imports_without_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import intents",
            "from dsh_blender_runtime.modeling.gn import guard",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "print(json.dumps({'write_actions': list(intents.GN_WRITE_ACTIONS), 'callable': callable(guard.execute_write)}))",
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
    assert len(payload["write_actions"]) == 8 and payload["callable"] is True
