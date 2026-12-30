# -*- coding: utf-8 -*-
"""1.13 guarded write orchestration around fixed modeling dispatch (no bpy)."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import intents, resources, writesets  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch as kernel_dispatch  # noqa: E402
from dsh_blender_runtime.modeling.actions import guarded_write  # noqa: E402

TX_ID = "11111111-2222-4333-8444-555555555555"
DIGEST = "a" * 64


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def trusted_context(role="main", caller_id="actor-main", session_id="session-1", scope=None, authorized=True):
    return {
        "caller": {"id": caller_id, "role": role},
        "session": {"id": session_id, "active": True, "authorized": authorized},
        "scope": {"id": session_id, "kind": "exclusive"} if scope is None else scope,
    }


def bevel_args(target):
    return {
        "target": target,
        "width_mm": 100.0,
        "segments": 2,
        "angle_deg": 30.0,
        "persistence": "keep_live",
    }


def success_result(target, new_target, persistence="keep_live"):
    return {
        "ok": True,
        "committed": True,
        "targets": [target],
        "affected": [new_target],
        "persistence": persistence,
        "observations": [],
        "artifacts": [],
        "failure": None,
    }


def expect_failure(code, result):
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["failure"]["code"] == code, (code, result["failure"])
    json.dumps(result, allow_nan=False)
    return result


class FakeBlock:
    def __init__(self):
        self.modifiers = []
        self.data = None


class FakeResolved:
    def __init__(self, ref_value):
        self.ref = dict(ref_value)
        self.block = FakeBlock()


class FakeTransaction:
    def __init__(self, *, post_resources, verify_result=None, compensate_result=None):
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
        self.calls.append(
            ("verify_commit", committed_refs, expected_digests, dependencies_by_id)
        )
        return self.verify_result

    def compensate(self, failure_code="modeling_recovery_required", *, details=None):
        self.calls.append(("compensate", failure_code, details))
        return self.compensate_result

    def release(self):
        self.calls.append("release")
        return {"ok": True, "released": True}


class Harness:
    def __init__(self, monkeypatch, plan, *, handler=None, resolved_error=None, post_resources=None, tx=None):
        self.plan = plan
        self.scene = object()
        self.calls = {"derive": [], "resolve": [], "writable": [], "begin": [], "handler": []}
        self.tx = tx or FakeTransaction(
            post_resources=post_resources or [{"ref": ref(), "post_status": "live", "post_ref": ref(), "post_digest": DIGEST}]
        )
        self.handler = handler or (lambda op, args, trusted, scene=None: {
            "ok": True,
            "committed": True,
            "targets": [],
            "affected": [],
            "persistence": None,
            "observations": [],
            "artifacts": [],
            "failure": None,
        })
        self.resolved_error = resolved_error
        monkeypatch.setattr(guarded_write.resources, "new_resource_id", lambda: TX_ID)
        monkeypatch.setattr(guarded_write.resources, "_read_modifier_map", lambda block: {})
        monkeypatch.setattr(guarded_write.writesets, "derive_write_plan", self._derive)
        monkeypatch.setattr(guarded_write.resources, "resolve", self._resolve)
        monkeypatch.setattr(guarded_write.recovery, "assert_resource_writable", self._writable)
        monkeypatch.setattr(guarded_write.recovery, "begin_scoped_transaction", self._begin)
        monkeypatch.setattr(guarded_write.modifier_stack, "dispatch", self._handler)

    def _derive(self, op, args, *, scene=None):
        self.calls["derive"].append((op, args, scene))
        if isinstance(self.plan, Exception):
            raise self.plan
        return self.plan

    def _resolve(self, ref_value, *, scene=None, check_revision=True):
        self.calls["resolve"].append((dict(ref_value), scene, check_revision))
        if isinstance(self.resolved_error, Exception):
            raise self.resolved_error
        return FakeResolved(ref_value)

    def _writable(self, ref_value, *, scene=None):
        self.calls["writable"].append((dict(ref_value), scene))
        if isinstance(self.resolved_error, Exception):
            raise self.resolved_error

    def _begin(self, scope, refs, *, scene=None, transaction_id=None):
        self.calls["begin"].append((scope, refs, scene, transaction_id))
        return self.tx

    def _handler(self, op, args, trusted, *, scene=None):
        self.calls["handler"].append((op, args, trusted, scene))
        if isinstance(self.handler, Exception):
            raise self.handler
        return self.handler(op, args, trusted, scene)


def test_guarded_write_derives_plan_checks_health_coordinates_and_verifies(monkeypatch):
    target = ref("object", 1)
    new_target = resources.make_ref(target["id"], "object", 2, target["generation"])
    args = bevel_args(target)
    plan = writesets.derive_write_plan(intents.BEVEL_ADD, args)
    post = [{"ref": target, "post_status": "live", "post_ref": new_target, "post_digest": DIGEST}]
    tx = FakeTransaction(post_resources=post)
    harness = Harness(
        monkeypatch,
        plan,
        handler=lambda op, args, trusted, scene=None: success_result(target, new_target),
        post_resources=post,
        tx=tx,
    )
    trusted = trusted_context()
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted, scene=harness.scene)
    assert result["ok"] is True and result["committed"] is True
    assert harness.calls["derive"] == [(intents.BEVEL_ADD, args, harness.scene)]
    assert harness.calls["resolve"][0][0] == target
    assert harness.calls["resolve"][0][2] is True
    assert harness.calls["writable"][0][0] == target
    scope, refs, scene, tx_id = harness.calls["begin"][0]
    assert scope == {"actor_id": "actor-main", "task_id": TX_ID, "resources": [target["id"]]}
    assert refs == [target]
    assert scene is harness.scene and tx_id == TX_ID
    assert tx.calls[0] == "record_post_write"
    verify = tx.calls[1]
    assert verify[0] == "verify_commit"
    assert verify[1] == {target["id"]: new_target}
    assert verify[2] == {target["id"]: DIGEST}
    assert harness.calls["handler"][0][0] == intents.BEVEL_ADD
    assert harness.calls["handler"][0][3] is harness.scene


def test_guarded_write_rejects_before_checkpoint_for_invalid_stale_tainted_scope_and_consume(monkeypatch):
    target = ref("object", 1)
    args = bevel_args(target)
    plan = writesets.derive_write_plan(intents.BEVEL_ADD, args)

    invalid = Harness(monkeypatch, resources.ModelingError("invalid_params", "bad args"))
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=invalid.scene)
    expect_failure("invalid_params", result)
    assert invalid.calls["begin"] == []

    stale = Harness(monkeypatch, plan, resolved_error=resources.ModelingError("modeling_revision_conflict", "stale"))
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=stale.scene)
    expect_failure("modeling_revision_conflict", result)
    assert stale.calls["begin"] == []

    missing = Harness(monkeypatch, plan, resolved_error=resources.ModelingError("modeling_resource_missing", "missing"))
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=missing.scene)
    expect_failure("modeling_resource_missing", result)
    assert missing.calls["begin"] == []

    tainted = Harness(monkeypatch, plan, resolved_error=resources.ModelingError("modeling_recovery_required", "tainted"))
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=tainted.scene)
    expect_failure("modeling_recovery_required", result)
    assert tainted.calls["begin"] == []

    scoped = Harness(monkeypatch, plan)
    monkeypatch.setattr(
        guarded_write.coordination,
        "scope_decision",
        lambda scope, current_plan: {"ok": False, "code": "scope_forbidden", "missing": [target["id"]]},
    )
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=scoped.scene)
    expect_failure("scope_forbidden", result)
    assert scoped.calls["begin"] == []
    monkeypatch.undo()

    consume_args = {
        "target": target,
        "cutter": ref("object", 1),
        "operation": "difference",
        "persistence": "bake",
        "consume_cutter": True,
    }
    consume_plan = writesets.derive_write_plan(intents.BOOLEAN_ADD, consume_args)
    consume = Harness(monkeypatch, consume_plan)
    result = guarded_write.execute_write(intents.BOOLEAN_ADD, consume_args, trusted_context(), scene=consume.scene)
    expect_failure("unsupported", result)
    assert consume.calls["begin"] == []
    assert consume.calls["handler"] == []


def test_guarded_write_rejects_coordination_conflict_without_checkpoint(monkeypatch):
    target = ref("object", 1)
    args = bevel_args(target)
    plan = writesets.derive_write_plan(intents.BEVEL_ADD, args)
    harness = Harness(monkeypatch, plan)

    class BusyCoordinator:
        def __init__(self):
            self.calls = []

        def submit(self, actor, current_plan, execute, *, wait_ms=0):
            self.calls.append((actor, current_plan, wait_ms))
            return {
                "ok": False,
                "committed": False,
                "complete": False,
                "targets": [],
                "affected": [],
                "persistence": None,
                "observations": [],
                "artifacts": [],
                "failure": {
                    "code": "scope_conflict",
                    "scene_changed": False,
                    "recovery": "rejected_before_write",
                },
            }

    busy = BusyCoordinator()
    monkeypatch.setattr(guarded_write, "_COORDINATOR", busy)
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=harness.scene)
    expect_failure("scope_conflict", result)
    assert len(busy.calls) == 1
    assert harness.calls["begin"] == []
    assert harness.calls["handler"] == []


def test_guarded_write_compensates_partial_failures_and_releases_prewrite_rejections(monkeypatch):
    target = ref("object", 1)
    new_target = resources.make_ref(target["id"], "object", 2, target["generation"])
    args = bevel_args(target)
    plan = writesets.derive_write_plan(intents.BEVEL_ADD, args)
    post = [{"ref": target, "post_status": "live", "post_ref": new_target, "post_digest": DIGEST}]
    compensated = {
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
    tx = FakeTransaction(post_resources=post, compensate_result=compensated)
    mutated_failure = {
        "ok": False,
        "committed": False,
        "targets": [target],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {
            "code": "modeling_recovery_required",
            "scene_changed": "unknown",
            "recovery": "needs_recovery",
        },
    }
    harness = Harness(
        monkeypatch,
        plan,
        handler=lambda op, args, trusted, scene=None: mutated_failure,
        post_resources=post,
        tx=tx,
    )
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=harness.scene)
    expect_failure("modeling_recovery_required", result)
    assert result["failure"]["recovery"] == "compensated"
    assert result["failure"]["scene_changed"] is False
    assert tx.calls[0] == "record_post_write"
    assert tx.calls[1][0] == "compensate"

    needs = {
        "ok": False,
        "committed": False,
        "failure": {
            "code": "modeling_recovery_required",
            "scene_changed": True,
            "recovery": "needs_recovery",
        },
        "recovery": "needs_recovery",
        "resources": [target["id"]],
        "affected": [target["id"]],
    }
    tx2 = FakeTransaction(post_resources=post, compensate_result=needs)
    harness2 = Harness(
        monkeypatch,
        plan,
        handler=lambda op, args, trusted, scene=None: (_ for _ in ()).throw(RuntimeError("boom")),
        post_resources=post,
        tx=tx2,
    )
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=harness2.scene)
    expect_failure("modeling_recovery_required", result)
    assert result["failure"]["recovery"] == "needs_recovery"
    assert result["failure"]["scene_changed"] is True
    assert tx2.calls[0] == "record_post_write"
    assert tx2.calls[1][0] == "compensate"

    rejected = {
        "ok": False,
        "committed": False,
        "targets": [target],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {
            "code": "invalid_params",
            "scene_changed": False,
            "recovery": "rejected_before_write",
        },
        "detail": "pre-write",
    }
    tx3 = FakeTransaction(post_resources=post)
    harness3 = Harness(
        monkeypatch,
        plan,
        handler=lambda op, args, trusted, scene=None: rejected,
        post_resources=post,
        tx=tx3,
    )
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=harness3.scene)
    expect_failure("invalid_params", result)
    assert tx3.calls == ["release"]


def test_guarded_write_verification_failure_and_no_progress_are_conservative(monkeypatch):
    target = ref("object", 1)
    new_target = resources.make_ref(target["id"], "object", 2, target["generation"])
    args = bevel_args(target)
    plan = writesets.derive_write_plan(intents.BEVEL_ADD, args)
    post = [{"ref": target, "post_status": "live", "post_ref": new_target, "post_digest": DIGEST}]
    failed_verify = {
        "ok": False,
        "recovery": "needs_recovery",
        "failure": {
            "code": "modeling_recovery_required",
            "scene_changed": True,
            "recovery": "needs_recovery",
        },
        "resources": [target["id"]],
        "affected": [target["id"]],
    }
    tx = FakeTransaction(post_resources=post, verify_result=failed_verify)
    harness = Harness(
        monkeypatch,
        plan,
        handler=lambda op, args, trusted, scene=None: success_result(target, new_target),
        post_resources=post,
        tx=tx,
    )
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=harness.scene)
    expect_failure("modeling_recovery_required", result)
    assert result["failure"]["recovery"] == "needs_recovery"
    assert result["failure"]["scene_changed"] is True
    assert not any(call[0] == "compensate" for call in tx.calls if isinstance(call, tuple))

    no_progress_post = [
        {"ref": target, "post_status": "live", "post_ref": target, "post_digest": DIGEST}
    ]
    tx2 = FakeTransaction(post_resources=no_progress_post)
    harness2 = Harness(
        monkeypatch,
        plan,
        handler=lambda op, args, trusted, scene=None: success_result(target, target),
        post_resources=no_progress_post,
        tx=tx2,
    )
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context(), scene=harness2.scene)
    expect_failure("modeling_recovery_required", result)
    assert any(isinstance(call, tuple) and call[0] == "compensate" for call in tx2.calls)


def test_authorization_recheck_rejects_revoked_or_mismatched_callers(monkeypatch):
    target = ref("object", 1)
    plan = writesets.derive_write_plan(intents.BEVEL_ADD, bevel_args(target))
    actor = {"id": "actor-main", "role": "main"}
    token = guarded_write._AUTH.set({"trusted": trusted_context(), "plan": plan})
    try:
        assert guarded_write._authorize(actor, plan)["ok"] is True
        token_denied = guarded_write._AUTH.set(
            {"trusted": trusted_context(authorized=False), "plan": plan}
        )
        try:
            denied = guarded_write._authorize(actor, plan)
            assert denied["ok"] is False and denied["code"] == "scope_forbidden"
        finally:
            guarded_write._AUTH.reset(token_denied)
        token_inactive = guarded_write._AUTH.set(
            {
                "trusted": {
                    **trusted_context(),
                    "session": {"id": "session-1", "active": False, "authorized": True},
                },
                "plan": plan,
            }
        )
        try:
            inactive = guarded_write._authorize(actor, plan)
            assert inactive["ok"] is False and inactive["code"] == "session_not_ready"
        finally:
            guarded_write._AUTH.reset(token_inactive)
        mismatched = guarded_write._authorize({"id": "other", "role": "main"}, plan)
        assert mismatched["ok"] is False and mismatched["code"] == "caller_identity_required"
    finally:
        guarded_write._AUTH.reset(token)


def test_dispatch_routes_writes_through_guarded_write_and_reads_directly(monkeypatch):
    target = ref("object", 1)
    new_target = resources.make_ref(target["id"], "object", 2, target["generation"])
    write_calls = []
    read_calls = []

    def fake_write(op, value, trusted, *, scene=None):
        write_calls.append((op, value, trusted, scene))
        return success_result(target, new_target)

    def fake_read(op, args, trusted, *, scene=None):
        read_calls.append((op, args, trusted))
        return {
            "ok": True,
            "complete": True,
            "targets": [target],
            "affected": [],
            "persistence": None,
            "observations": [],
            "artifacts": [],
            "failure": None,
            "stack": [],
        }

    monkeypatch.setattr(kernel_dispatch.guarded_write, "execute_write", fake_write)
    monkeypatch.setattr(kernel_dispatch.modifier_stack, "dispatch", fake_read)
    args = bevel_args(target)
    with kernel_dispatch.bound_call(trusted_context()):
        result = kernel_dispatch.execute(intents.BEVEL_ADD, args)
    assert result["ok"] is True and result["committed"] is True
    assert len(write_calls) == 1 and read_calls == []

    with kernel_dispatch.bound_call(
        {
            "caller": {"id": "actor-main", "role": "main"},
            "session": {"id": "session-1", "active": True, "authorized": True},
        }
    ):
        read_result = kernel_dispatch.execute(intents.MODIFIER_LIST, {"target": target})
    assert read_result["ok"] is True and len(read_calls) == 1
    assert len(write_calls) == 1


def test_missing_scene_never_falls_back_to_an_unguarded_handler(monkeypatch):
    calls = []
    target = ref()
    args = bevel_args(target)

    def missing_scene(_):
        raise ModuleNotFoundError("unavailable runtime in /private/project")

    def unexpected_handler(*values, **options):
        calls.append((values, options))
        return success_result(target, ref(revision=2))

    monkeypatch.setattr(resources, "_scene", missing_scene)
    monkeypatch.setattr(guarded_write.modifier_stack, "dispatch", unexpected_handler)
    result = guarded_write.execute_write(intents.BEVEL_ADD, args, trusted_context())
    assert calls == []
    assert result["ok"] is False and result["committed"] is False
    assert result["failure"] == {
        "code": "unsupported", "scene_changed": False, "recovery": "rejected_before_write"
    }
    assert "/private/project" not in json.dumps(result)
    forged = guarded_write.execute_write(intents.BEVEL_ADD, {**args, "scope": {}}, trusted_context())
    assert forged["failure"]["code"] == "invalid_params"
    assert calls == []


def test_guarded_dispatch_imports_without_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling.actions import dispatch, guarded_write",
            "for banned in ('bpy', 'bmesh', 'numpy'):",
            "    if banned in sys.modules:",
            "        raise SystemExit('unexpected import: ' + banned)",
            "print(json.dumps({'write_actions': sorted(__import__('dsh_blender_runtime.modeling.intents', fromlist=['WRITE_ACTIONS']).WRITE_ACTIONS), 'has_guard': callable(guarded_write.execute_write)}))",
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
    assert len(payload["write_actions"]) == 7
    assert payload["has_guard"] is True
