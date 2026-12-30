# -*- coding: utf-8 -*-
"""Protected modeling effect interface: guarded plans, coordination, checkpoints and recovery (no bpy)."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import effects, resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import guarded_write, protected_effects  # noqa: E402

TX_ID = "11111111-2222-4333-8444-555555555555"
DIGEST = "a" * 64


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def read_trusted(role="main", caller_id="actor-main", session_id="session-1"):
    return {
        "caller": {"id": caller_id, "role": role},
        "session": {"id": session_id, "active": True, "authorized": True},
        "scope": None,
        "checkpoint": None,
    }


def write_trusted(
    role="main",
    caller_id="actor-main",
    session_id="session-1",
    scope="exclusive",
    active=True,
    authorized=True,
    checkpoint=None,
):
    if scope == "exclusive":
        scope_value = {"id": session_id, "kind": "exclusive"}
    else:
        scope_value = scope
    return {
        "caller": {"id": caller_id, "role": role},
        "session": {"id": session_id, "active": active, "authorized": authorized},
        "scope": scope_value,
        "checkpoint": checkpoint,
    }


def add_args(effect="subdivision_surface", parameters=None, persistence="keep_live", **extra):
    if parameters is None:
        parameters = {"levels": 1}
    args = {"target": ref("object"), "effect": effect, "parameters": parameters, "persistence": persistence}
    args.update(extra)
    return args


def set_args(target, modifier, parameters=None):
    return {
        "target": target,
        "modifier": modifier,
        "parameters": {"levels": 2} if parameters is None else parameters,
    }


def observation(target_ref, *, coverage="complete", data=None):
    return {
        "target": dict(target_ref),
        "view": "evaluated",
        "revisions": {target_ref["id"]: target_ref["revision"]},
        "digest": DIGEST,
        "coverage": coverage,
        "data": data
        if data is not None
        else {
            "space": "world",
            "counts": {"vertices": 8, "edges": 12, "faces": 6, "triangles": 12, "boundary_edges": 0},
            "bounds": {"min": [0.0, 0.0, 0.0], "max": [1.0, 1.0, 1.0], "size": [1.0, 1.0, 1.0]},
            "empty": False,
            "vertices": [[0.0, 0.0, 0.0]],
            "normals": [[0.0, 0.0, 1.0]],
        },
    }


def success_result(op, target_ref, affected, persistence=None, *, modifier_ref=None, targets=None):
    observation_item = observation(affected[0])
    result = {
        "ok": True,
        "committed": True,
        "complete": True,
        "targets": [dict(item) for item in (targets or [target_ref])],
        "affected": [dict(item) for item in affected],
        "persistence": persistence,
        "observations": [observation_item],
        "artifacts": [{"id": "obs-" + affected[0]["id"], "kind": "observation", "reference": DIGEST}],
        "failure": None,
        "stack": [],
        "effect": "subdivision_surface",
    }
    if modifier_ref is not None:
        result["modifier"] = modifier_ref
    return result


class FakeTransaction:
    def __init__(self, post_resources, *, verify_result=None, compensate_result=None):
        self.post_resources = post_resources
        self.verify_result = verify_result or {
            "ok": True,
            "verified": True,
            "committed": True,
            "recovery": None,
            "conflicts": [],
            "released": True,
            "checkpoint_removed": True,
        }
        self.compensate_result = compensate_result or {
            "ok": False,
            "committed": False,
            "failure": {
                "code": "modeling_recovery_required",
                "scene_changed": False,
                "recovery": "compensated",
            },
            "recovery": "compensated",
            "compensated": True,
        }
        self.calls = []

    def record_post_write(self):
        self.calls.append("record_post_write")
        return {"resources": self.post_resources}

    def verify_commit(self, committed_refs, *, expected_digests=None, dependencies_by_id=None):
        self.calls.append(("verify_commit", committed_refs, expected_digests))
        return self.verify_result

    def compensate(self, failure_code="modeling_recovery_required", *, details=None):
        self.calls.append(("compensate", failure_code))
        return self.compensate_result

    def release(self):
        self.calls.append("release")
        return {"ok": True, "released": True}


class WriteHarness:
    """Isolate protected_effects from bpy while keeping real effect args and guarded coordination."""

    def __init__(self, monkeypatch, *, handler, target_ref, tx=None, bake_mesh_id=None):
        self.scene = object()
        self.target_ref = target_ref
        self.calls = {"scene": [], "health": [], "scope": [], "submit": [], "begin": [], "handler": []}
        self.tx = tx or FakeTransaction(
            [{"ref": target_ref, "post_status": "live", "post_ref": target_ref, "post_digest": DIGEST}]
        )
        self.handler = handler
        self.bake_mesh_id = bake_mesh_id
        monkeypatch.setattr(protected_effects.resources, "_scene", self._scene)
        monkeypatch.setattr(protected_effects.resources, "new_resource_id", lambda: TX_ID)
        monkeypatch.setattr(guarded_write, "_check_health", self._health)
        monkeypatch.setattr(guarded_write, "_build_scope_and_refs", self._scope)
        real_submit = getattr(guarded_write.submit_coordinated, "__wrapped__", guarded_write.submit_coordinated)

        def submit_spy(actor, plan, trusted, execute):
            self.calls["submit"].append((actor, plan, trusted))
            return real_submit(actor, plan, trusted, execute)

        submit_spy.__wrapped__ = real_submit
        monkeypatch.setattr(guarded_write, "submit_coordinated", submit_spy)
        monkeypatch.setattr(protected_effects.recovery, "begin_scoped_transaction", self._begin)
        monkeypatch.setattr(protected_effects.effects, "dispatch", self._handler)

    def _scene(self, value=None):
        self.calls["scene"].append(value)
        return self.scene

    def _health(self, targets, scene):
        self.calls["health"].append((list(targets), scene))
        return {}, None

    def _scope(self, plan, targets, resolved, scene, trusted, tx_id):
        self.calls["scope"].append((plan, list(targets), resolved, scene, dict(trusted), tx_id))
        refs = [dict(item) for item in targets]
        scope = {
            "actor_id": trusted["caller"]["id"],
            "task_id": tx_id,
            "resources": [item["id"] for item in refs],
        }
        return refs, scope, self.bake_mesh_id

    def _begin(self, scope, refs, *, scene=None, transaction_id=None):
        self.calls["begin"].append((scope, refs, scene, transaction_id))
        return self.tx

    def _handler(self, op, value, context=None, *, scene=None):
        self.calls["handler"].append((op, value, context, scene))
        if isinstance(self.handler, Exception):
            raise self.handler
        return self.handler(op, value, context, scene)


def expect_failure(code, result):
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False, result
    assert result["failure"]["code"] == code, (code, result["failure"])
    json.dumps(result, allow_nan=False)
    return result


def test_module_imports_without_bpy_and_keeps_effect_args_contract():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import effects",
            "from dsh_blender_runtime.modeling.actions import protected_effects",
            "for banned in ('bpy', 'bmesh', 'numpy'):",
            "    if banned in sys.modules:",
            "        raise SystemExit('unexpected import: ' + banned)",
            "print(json.dumps({'ops': list(effects.ACTION_NAMES), 'has_execute': callable(protected_effects.execute)}))",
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
    assert result.returncode == 0, result.stdout + result.stderr
    payload = json.loads([line for line in result.stdout.splitlines() if line.strip()][-1])
    assert payload["ops"] == list(effects.ACTION_NAMES)
    assert payload["has_execute"] is True


def test_effect_rejections_are_isolated_from_the_session_stub(booted_runtime):
    installed = sys.modules["bpy"]
    test_unknown_op_and_bad_args_fail_closed_without_scene()
    assert sys.modules["bpy"] is installed


def test_unknown_op_and_bad_args_fail_closed_without_scene():
    # The session fixture intentionally keeps a bpy stub alive for other test modules.
    # Run the complete rejection path with no preloaded application modules.
    check = (
        "import runpy, sys\n"
        "assert __debug__ and 'bpy' not in sys.modules\n"
        "runpy.run_path(sys.argv[1])['_check_effect_rejections']()\n"
        "assert not {'bpy', 'bmesh', 'dsh_rt_kernel'}.intersection(sys.modules)\n"
    )
    result = subprocess.run(
        [sys.executable, "-I", "-B", "-c", check, str(Path(__file__).resolve())],
        cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", timeout=120,
    )
    assert result.returncode == 0, result.stdout + result.stderr


def _check_effect_rejections():
    target = ref("object")
    unknown = protected_effects.execute("modeling_effect_unknown", {}, write_trusted())
    expect_failure("unsupported", unknown)
    assert unknown["failure"]["scene_changed"] is False
    assert unknown["failure"]["recovery"] == "rejected_before_write"
    assert unknown["targets"] == [] and unknown["affected"] == []
    assert unknown["observations"] == [] and unknown["artifacts"] == []
    expect_failure("invalid_params", protected_effects.execute(effects.EFFECT_LIST, {}, read_trusted()))
    bad_add = protected_effects.execute(
        effects.EFFECT_ADD,
        {"target": target, "effect": "array", "parameters": {"count": 2}, "persistence": "live"},
        write_trusted(),
    )
    expect_failure("invalid_params", bad_add)
    assert "bpy" not in sys.modules


def test_read_requires_trusted_caller_and_session_without_scope(monkeypatch):
    target = ref("object")
    calls = []
    scene = object()
    monkeypatch.setattr(protected_effects.resources, "_scene", lambda value=None: scene)

    def fake_dispatch(op, value, context=None, *, scene=None):
        calls.append((op, value, context, scene))
        return {
            "ok": True,
            "committed": False,
            "complete": True,
            "targets": [dict(target)],
            "affected": [],
            "persistence": None,
            "observations": [],
            "artifacts": [],
            "failure": None,
            "stack": [],
            "count": 0,
        }

    monkeypatch.setattr(protected_effects.effects, "dispatch", fake_dispatch)
    trusted = read_trusted(role="sub", caller_id="agent-sub")
    result = protected_effects.execute(effects.EFFECT_LIST, {"target": target}, trusted, scene=scene)
    assert result["ok"] is True and result["committed"] is False and result["complete"] is True
    assert result["targets"] == [target] and result["affected"] == []
    assert result["observations"] == [] and result["artifacts"] == [] and result["failure"] is None
    assert calls == [(effects.EFFECT_LIST, {"target": target}, trusted, scene)]
    expect_failure(
        "caller_identity_required",
        protected_effects.execute(effects.EFFECT_LIST, {"target": target}, dict(trusted, caller=None), scene=scene),
    )
    inactive = {**trusted, "session": {"id": "session-1", "active": False, "authorized": True}}
    expect_failure(
        "session_not_ready",
        protected_effects.execute(effects.EFFECT_LIST, {"target": target}, inactive, scene=scene),
    )
    unauthorized = {**trusted, "session": {"id": "session-1", "active": True, "authorized": False}}
    expect_failure(
        "scope_forbidden",
        protected_effects.execute(effects.EFFECT_LIST, {"target": target}, unauthorized, scene=scene),
    )
    assert len(calls) == 1


def test_write_trusted_scope_rejections_and_consume_cutter_never_write(monkeypatch):
    target = ref("object")
    args = add_args()
    calls = []
    monkeypatch.setattr(guarded_write, "submit_coordinated", lambda *a, **k: calls.append("submit"))
    monkeypatch.setattr(protected_effects.recovery, "begin_scoped_transaction", lambda *a, **k: calls.append("begin"))
    cases = [
        (None, "caller_identity_required"),
        ({**write_trusted(), "caller": None}, "caller_identity_required"),
        ({**write_trusted(), "caller": {"id": " ", "role": "main"}}, "caller_identity_required"),
        ({**write_trusted(), "caller": {"id": "actor-main", "role": "admin"}}, "caller_identity_required"),
        (write_trusted(active=False), "session_not_ready"),
        (write_trusted(authorized=False), "scope_forbidden"),
        (write_trusted(scope=None), "scope_forbidden"),
        (
            write_trusted(scope={"id": "session-1", "kind": "resources", "resources": [target["id"]]}),
            "scope_forbidden",
        ),
        (write_trusted(scope={"id": "other", "kind": "exclusive"}), "scope_forbidden"),
        (
            write_trusted(checkpoint={"id": "cp", "verified": True, "identity": "i", "digest": "d"}),
            "scope_forbidden",
        ),
        ({**write_trusted(), "extra": True}, "scope_forbidden"),
    ]
    for trusted, code in cases:
        expect_failure(code, protected_effects.execute(effects.EFFECT_ADD, args, trusted))
    cutter = ref("object")
    keep_live = add_args("boolean", {"operation": "difference", "cutter": cutter}, "keep_live", consume_cutter=True)
    expect_failure("invalid_params", protected_effects.execute(effects.EFFECT_ADD, keep_live, write_trusted()))
    bake = add_args("boolean", {"operation": "difference", "cutter": cutter}, "bake", consume_cutter=True)
    expect_failure("unsupported", protected_effects.execute(effects.EFFECT_ADD, bake, write_trusted()))
    non_boolean = add_args("array", {"count": 2}, "keep_live", consume_cutter=True)
    expect_failure("invalid_params", protected_effects.execute(effects.EFFECT_ADD, non_boolean, write_trusted()))
    assert calls == []


def test_add_success_derives_real_plan_shares_coordinated_submit_and_verifies(monkeypatch):
    target = ref("object", 1)
    new_target = resources.make_ref(target["id"], "object", 2, target["generation"])
    modifier = ref("modifier", 1)
    args = {"target": target, "effect": "subdivision_surface", "parameters": {"levels": 1}, "persistence": "keep_live"}
    post = [{"ref": target, "post_status": "live", "post_ref": new_target, "post_digest": DIGEST}]
    tx = FakeTransaction(post)
    harness = WriteHarness(
        monkeypatch,
        handler=lambda op, value, context, scene: success_result(
            op, target, [new_target], "keep_live", modifier_ref=modifier
        ),
        target_ref=target,
        tx=tx,
    )
    result = protected_effects.execute(effects.EFFECT_ADD, args, write_trusted(), scene=harness.scene)
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True
    assert result["failure"] is None and result["persistence"] == "keep_live"
    assert result["targets"] == [target] and result["affected"] == [new_target]
    observation_item = result["observations"][0]
    assert observation_item["target"] == new_target and observation_item["view"] == "evaluated"
    assert observation_item["revisions"] == {new_target["id"]: 2}
    assert observation_item["digest"] == DIGEST and observation_item["coverage"] == "complete"
    assert "vertices" not in observation_item["data"] and "normals" not in observation_item["data"]
    assert observation_item["data"]["counts"]["vertices"] == 8
    assert result["artifacts"] == [{"id": "obs-" + new_target["id"], "kind": "observation", "reference": DIGEST}]
    assert result["plan"]["validated"] is True and result["plan"]["verb"] == effects.EFFECT_ADD
    assert result["plan"]["writes"] == [target["id"]] and result["plan"]["affected"] == [target["id"]]
    assert len(harness.calls["submit"]) == 1
    actor, plan, trusted_arg = harness.calls["submit"][0]
    assert actor == {"id": "actor-main", "role": "main"}
    assert plan["verb"] == effects.EFFECT_ADD and plan["validated"] is True
    assert plan["writes"] == [target["id"]] and plan["exclusive_scope"] is True
    assert plan["scope"] == {"kind": "exclusive"}
    normalized_trusted = {
        "caller": {"id": "actor-main", "role": "main"},
        "session": {"id": "session-1", "active": True, "authorized": True},
        "scope": {"id": "session-1", "kind": "exclusive"},
        "checkpoint": None,
    }
    assert trusted_arg == normalized_trusted
    assert harness.calls["health"][0][0] == [target]
    scope, refs, scene, tx_id = harness.calls["begin"][0]
    assert scope == {"actor_id": "actor-main", "task_id": TX_ID, "resources": [target["id"]]}
    assert refs == [target] and scene is harness.scene and tx_id == TX_ID
    assert tx.calls == ["record_post_write", ("verify_commit", {target["id"]: new_target}, {target["id"]: DIGEST})]
    handler_op, handler_value, handler_context, handler_scene = harness.calls["handler"][0]
    assert handler_op == effects.EFFECT_ADD and handler_value == args and handler_scene is harness.scene
    assert handler_context == normalized_trusted


def test_set_and_bake_plans_follow_effect_args_and_verify_deleted_modifier(monkeypatch):
    target = ref("object", 1)
    modifier = ref("modifier", 2)
    new_target = resources.make_ref(target["id"], "object", 2, target["generation"])
    new_modifier = resources.make_ref(modifier["id"], "modifier", 3, modifier["generation"])
    args = set_args(target, modifier, {"levels": 2})
    post = [
        {"ref": target, "post_status": "live", "post_ref": new_target, "post_digest": DIGEST},
        {"ref": modifier, "post_status": "live", "post_ref": new_modifier, "post_digest": "b" * 64},
    ]
    tx = FakeTransaction(post)
    harness = WriteHarness(
        monkeypatch,
        handler=lambda op, value, context, scene: success_result(
            op, target, [new_target, new_modifier], None, modifier_ref=new_modifier, targets=[target, modifier]
        ),
        target_ref=target,
        tx=tx,
    )
    result = protected_effects.execute(effects.EFFECT_SET, args, write_trusted(), scene=harness.scene)
    assert result["ok"] is True and result["committed"] is True and result["complete"] is True
    assert result["targets"] == [target, modifier]
    assert result["affected"] == [new_target, new_modifier]
    assert result["plan"]["verb"] == effects.EFFECT_SET
    assert result["plan"]["writes"] == [target["id"], modifier["id"]]
    assert result["plan"]["deletes"] == []
    assert result["plan"]["scope"] == {"kind": "exclusive", "resources": [target["id"], modifier["id"]]}
    assert tx.calls[1][1] == {target["id"]: new_target, modifier["id"]: new_modifier}

    bake_args = {"target": target, "modifier": modifier, "persistence": "bake"}
    bake_post = [
        {"ref": target, "post_status": "live", "post_ref": new_target, "post_digest": DIGEST},
        {"ref": modifier, "post_status": "missing", "post_ref": None, "post_digest": None},
    ]
    bake_tx = FakeTransaction(bake_post)
    bake_harness = WriteHarness(
        monkeypatch,
        handler=lambda op, value, context, scene: success_result(
            op, target, [new_target, modifier], "bake", targets=[target, modifier]
        ),
        target_ref=target,
        tx=bake_tx,
    )
    baked = protected_effects.execute(effects.EFFECT_BAKE, bake_args, write_trusted(), scene=bake_harness.scene)
    assert baked["ok"] is True and baked["persistence"] == "bake"
    assert baked["plan"]["verb"] == effects.EFFECT_BAKE
    assert baked["plan"]["writes"] == [target["id"], modifier["id"]]
    assert baked["plan"]["deletes"] == [modifier["id"]]
    assert baked["plan"]["affected"] == [target["id"], modifier["id"]]
    assert baked["affected"] == [new_target, modifier]
    assert bake_tx.calls == ["record_post_write", ("verify_commit", {target["id"]: new_target}, {target["id"]: DIGEST})]


def test_handler_rejection_releases_checkpoint_without_compensation(monkeypatch):
    target = ref("object", 1)
    args = {"target": target, "effect": "subdivision_surface", "parameters": {"levels": 1}, "persistence": "keep_live"}
    post = [{"ref": target, "post_status": "live", "post_ref": target, "post_digest": DIGEST}]
    tx = FakeTransaction(post)

    def rejected_handler(op, value, context, scene):
        return {
            "ok": False,
            "committed": False,
            "complete": False,
            "targets": [dict(target)],
            "affected": [],
            "persistence": None,
            "observations": [],
            "artifacts": [],
            "failure": {"code": "invalid_params", "scene_changed": False, "recovery": "rejected_before_write"},
            "detail": "pre-write rejection",
        }

    harness = WriteHarness(monkeypatch, handler=rejected_handler, target_ref=target, tx=tx)
    result = protected_effects.execute(effects.EFFECT_ADD, args, write_trusted(), scene=harness.scene)
    expect_failure("invalid_params", result)
    assert result["failure"]["recovery"] == "rejected_before_write"
    assert result["failure"]["scene_changed"] is False
    assert tx.calls == ["release"]


def test_handler_exception_compensates_and_lost_or_failed_verification_is_conservative(monkeypatch):
    target = ref("object", 1)
    new_target = resources.make_ref(target["id"], "object", 2, target["generation"])
    args = {"target": target, "effect": "subdivision_surface", "parameters": {"levels": 1}, "persistence": "keep_live"}
    post = [{"ref": target, "post_status": "live", "post_ref": new_target, "post_digest": DIGEST}]

    tx = FakeTransaction(post)
    harness = WriteHarness(monkeypatch, handler=RuntimeError("boom"), target_ref=target, tx=tx)
    result = protected_effects.execute(effects.EFFECT_ADD, args, write_trusted(), scene=harness.scene)
    expect_failure("modeling_recovery_required", result)
    assert result["failure"]["recovery"] == "compensated" and result["failure"]["scene_changed"] is False
    assert tx.calls[0] == "record_post_write" and tx.calls[1][0] == "compensate"

    needs = {
        "ok": False,
        "committed": False,
        "failure": {"code": "modeling_recovery_required", "scene_changed": True, "recovery": "needs_recovery"},
        "recovery": "needs_recovery",
    }
    tx2 = FakeTransaction(post, compensate_result=needs)
    harness2 = WriteHarness(monkeypatch, handler=RuntimeError("boom"), target_ref=target, tx=tx2)
    result2 = protected_effects.execute(effects.EFFECT_ADD, args, write_trusted(), scene=harness2.scene)
    expect_failure("modeling_recovery_required", result2)
    assert result2["failure"]["recovery"] == "needs_recovery" and result2["failure"]["scene_changed"] is True

    failed_verify = {
        "ok": False,
        "recovery": "needs_recovery",
        "failure": {"code": "modeling_recovery_required", "scene_changed": True, "recovery": "needs_recovery"},
        "conflicts": [],
    }
    tx3 = FakeTransaction(post, verify_result=failed_verify)
    harness3 = WriteHarness(
        monkeypatch,
        handler=lambda op, value, context, scene: success_result(op, target, [new_target], "keep_live"),
        target_ref=target,
        tx=tx3,
    )
    result3 = protected_effects.execute(effects.EFFECT_ADD, args, write_trusted(), scene=harness3.scene)
    expect_failure("modeling_recovery_required", result3)
    assert result3["failure"]["recovery"] == "needs_recovery" and result3["failure"]["scene_changed"] is True
    assert not any(isinstance(call, tuple) and call[0] == "compensate" for call in tx3.calls)

    tx4 = FakeTransaction(post)
    bad_success = success_result(effects.EFFECT_ADD, target, [new_target], "keep_live")
    bad_success["observations"][0]["digest"] = "not-a-digest"
    harness4 = WriteHarness(
        monkeypatch, handler=lambda op, value, context, scene: bad_success, target_ref=target, tx=tx4
    )
    result4 = protected_effects.execute(effects.EFFECT_ADD, args, write_trusted(), scene=harness4.scene)
    expect_failure("modeling_recovery_required", result4)
    assert result4["failure"]["recovery"] == "compensated"
    assert tx4.calls[0] == "record_post_write" and tx4.calls[1][0] == "compensate"

    tx5 = FakeTransaction(post)
    harness5 = WriteHarness(
        monkeypatch,
        handler=lambda op, value, context, scene: success_result(op, target, [new_target], "keep_live"),
        target_ref=target,
        tx=tx5,
    )
    monkeypatch.setattr(guarded_write, "submit_coordinated", lambda *a, **k: None)
    result5 = protected_effects.execute(effects.EFFECT_ADD, args, write_trusted(), scene=harness5.scene)
    expect_failure("modeling_recovery_required", result5)
    assert result5["failure"]["scene_changed"] == "unknown"
    assert result5["failure"]["recovery"] == "needs_recovery"
    assert tx5.calls == []

    monkeypatch.setattr(guarded_write, "submit_coordinated", lambda *a, **k: {"ok": False})
    result6 = protected_effects.execute(effects.EFFECT_ADD, args, write_trusted(), scene=harness5.scene)
    expect_failure("modeling_recovery_required", result6)
    assert result6["failure"]["scene_changed"] == "unknown"
    assert result6["failure"]["recovery"] == "needs_recovery"

    monkeypatch.setattr(guarded_write, "submit_coordinated", lambda *a, **k: "lost")
    result7 = protected_effects.execute(effects.EFFECT_ADD, args, write_trusted(), scene=harness5.scene)
    expect_failure("modeling_recovery_required", result7)
    assert result7["failure"]["scene_changed"] == "unknown"
    assert result7["failure"]["recovery"] == "needs_recovery"
