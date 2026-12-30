# -*- coding: utf-8 -*-
"""1.7 fixed Python modeling action dispatch, bound call context and receipt-safe domains (no bpy)."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.generated import registry  # noqa: E402
from dsh_blender_runtime.modeling import intents, resources  # noqa: E402
from dsh_blender_runtime.modeling.actions import dispatch as kernel_dispatch  # noqa: E402

SESSION_ID = "session-secret-1"
CALLER_ID = "agent-secret-1"
EXCLUSIVE = {"id": SESSION_ID, "kind": "exclusive"}
DIGEST_A = "a" * 64
DIGEST_B = "b" * 64


def ref(kind="object", revision=1, generation=0):
    return resources.make_ref(resources.new_resource_id(), kind, revision, generation)


def context(role="main", caller_id=CALLER_ID, session_fact=None, scope=None):
    session = (
        {"id": SESSION_ID, "active": True, "authorized": True}
        if session_fact is None
        else session_fact
    )
    value = {
        "caller": {"id": caller_id, "role": role},
        "session": dict(session) if isinstance(session, dict) else session,
    }
    if scope is not None:
        value["scope"] = dict(scope) if isinstance(scope, dict) else scope
    return value


def expect_failure(code, result):
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["scene_changed"] is False, result["failure"]
    assert result["failure"]["recovery"] == "rejected_before_write", result["failure"]
    assert result["affected"] == [], result
    json.dumps(result, allow_nan=False)
    return result


def big_observation(target, revision=None, digest=DIGEST_A, coverage=None):
    revision = target["revision"] if revision is None else revision
    return {
        "target": dict(target),
        "view": "evaluated",
        "revisions": {
            target["id"]: {
                "kind": target["kind"],
                "generation": target["generation"],
                "revision": revision,
                "status": "live",
                "name": "Cube",
            },
            "not-a-uuid": {"revision": 2},
        },
        "digest": digest,
        "coverage": coverage
        if coverage is not None
        else {
            "view": "evaluated",
            "evaluated": True,
            "complete": True,
            "modifiers": [],
            "modifiers_applied": True,
            "instances": {"covered": True, "count": 0},
            "unknown": [],
        },
        "data": {
            "space": "world",
            "counts": {
                "vertices": 8,
                "edges": 12,
                "faces": 6,
                "triangles": 12,
                "boundary_edges": 0,
                "loose_edges": 0,
                "objects": 1,
                "instances": 0,
            },
            "bounds": {
                "min": [0.0, 0.0, 0.0],
                "max": [1.0, 1.0, 1.0],
                "size": [1.0, 1.0, 1.0],
            },
            "empty": False,
            "vertices": [[float(i), 0.0, 0.0] for i in range(2000)],
            "edges": [[0, 1]] * 1000,
            "faces": [[0, 1, 2]] * 1000,
            "material_indices": [0] * 1000,
            "normals": {"vertex": [[0.0, 0.0, 1.0]] * 2000, "face": [[0.0, 0.0, 1.0]] * 1000},
        },
    }


def test_declared_scene_actions_match_all_implemented_effects():
    declared = registry.MODELING_ACTIONS
    expected = {
        "modeling_observe": "read",
        "modeling_modifier_list": "read",
        "modeling_bevel_add": "write",
        "modeling_bevel_set": "write",
        "modeling_modifier_move": "write",
        "modeling_modifier_enable": "write",
        "modeling_modifier_remove": "write",
        "modeling_modifier_bake": "write",
        "modeling_boolean_add": "write",
        "modeling_gn_catalog": "read",
        "modeling_gn_inspect": "read",
        "modeling_gn_sample": "read",
        "modeling_gn_create": "write",
        "modeling_gn_add": "write",
        "modeling_gn_property": "write",
        "modeling_gn_default": "write",
        "modeling_gn_connect": "write",
        "modeling_gn_expose": "write",
        "modeling_gn_attach": "write",
        "modeling_gn_value": "write",
        "modeling_evaluate": "read",
        "modeling_box_create": "write",
        "modeling_effect_list": "read",
        "modeling_effect_add": "write",
        "modeling_effect_set": "write",
        "modeling_effect_move": "write",
        "modeling_effect_enable": "write",
        "modeling_effect_remove": "write",
        "modeling_effect_bake": "write",
        "modeling_cylinder_create": "write",
        "modeling_prism_create": "write",
        "modeling_loft_create": "write",
        "modeling_stack_create": "write",
        "modeling_boolean_cut": "write",
        "modeling_hole_cut": "write",
        "modeling_slots_cut": "write",
        "modeling_bevel_bake": "write",
        "modeling_shade_auto": "write",
        "modeling_shade_flat": "write",
        "modeling_normals_recalc": "write",
        "modeling_mirror_create": "write",
        "modeling_array_create": "write",
        "modeling_join_world_space": "write",
        "modeling_mesh_repair": "write",
        "modeling_mesh_decimate": "write",
        "modeling_sculpt_remesh": "write",
        "modeling_sculpt_multires": "write",
        "modeling_sculpt_displace": "write",
    }
    assert sorted(declared) == sorted(expected)
    assert set(kernel_dispatch.IMPLEMENTED_ACTIONS) == set(expected)
    assert tuple(kernel_dispatch.SUPPORTED_ACTIONS) == tuple(kernel_dispatch.IMPLEMENTED_ACTIONS)
    assert sorted(kernel_dispatch.DECLARED_ACTIONS) == sorted(expected)
    for op, effect in expected.items():
        row = declared[op]
        assert row["owner"] == "P" and row["tier"] == "blender-session"
        assert row["effect"] == effect
        assert set(row["roles"]) == {"main", "sub"}
        assert kernel_dispatch.DECLARED_ACTIONS[op]["effect"] == effect


def test_execute_requires_active_bound_call_and_clears_after_exit_and_exception(monkeypatch):
    target = ref("object")
    calls = []

    def fake_modifier(op, args, trusted):
        calls.append((op, args, trusted))
        return {
            "ok": True,
            "complete": True,
            "committed": False,
            "targets": [target],
            "affected": [],
            "persistence": None,
            "observations": [],
            "artifacts": [],
            "failure": None,
            "stack": [],
        }

    monkeypatch.setattr(kernel_dispatch.modifier_stack, "dispatch", fake_modifier)
    args = {"target": target}
    missing = kernel_dispatch.execute(intents.MODIFIER_LIST, args)
    expect_failure("caller_identity_required", missing)
    assert calls == []

    with kernel_dispatch.bound_call(context()):
        bound = kernel_dispatch.execute(intents.MODIFIER_LIST, args)
    assert bound["ok"] is True and calls and calls[0][0] == intents.MODIFIER_LIST
    expired = kernel_dispatch.execute(intents.MODIFIER_LIST, args)
    expect_failure("caller_identity_required", expired)

    try:
        with kernel_dispatch.bound_call(context()):
            raise RuntimeError("boom")
    except RuntimeError:
        pass
    after_exception = kernel_dispatch.execute(intents.MODIFIER_LIST, args)
    expect_failure("caller_identity_required", after_exception)


def test_nested_bound_calls_and_reentry_are_rejected():
    outer = kernel_dispatch.bound_call(context())
    inner = kernel_dispatch.bound_call(context(role="sub"))
    with outer:
        try:
            with inner:
                raise AssertionError("nested bound call must be rejected")
        except resources.ModelingError as error:
            assert error.code == "scope_forbidden"
    try:
        with outer:
            raise AssertionError("expired bound call must not re-enter")
    except resources.ModelingError as error:
        assert error.code == "scope_forbidden"
    assert kernel_dispatch.execute(intents.MODIFIER_LIST, {"target": ref()})["failure"]["code"] == "caller_identity_required"


def test_context_rejects_self_reported_fields_and_invalid_session_facts(monkeypatch):
    target = ref("object")
    calls = []
    monkeypatch.setattr(
        kernel_dispatch.modifier_stack,
        "dispatch",
        lambda *args: calls.append(args)
        or {
            "ok": True,
            "complete": True,
            "committed": False,
            "targets": [target],
            "affected": [],
            "persistence": None,
            "observations": [],
            "artifacts": [],
            "failure": None,
        },
    )
    args = {"target": target}
    bad_contexts = [
        (
            "scope_forbidden",
            {"caller": {"id": CALLER_ID, "role": "main", "authorized": True}, "session": context()["session"]},
        ),
        (
            "scope_forbidden",
            {
                **context(),
                "checkpoint": {"id": "cp-1", "verified": True, "identity": "i", "digest": "d"},
            },
        ),
        ("scope_forbidden", {**context(), "authorization": "granted"}),
        ("caller_identity_required", {"caller": {"id": " ", "role": "main"}, "session": context()["session"]}),
        ("caller_identity_required", {"caller": {"id": CALLER_ID, "role": "admin"}, "session": context()["session"]}),
        ("session_required", {"caller": {"id": CALLER_ID, "role": "main"}, "session": {}}),
        (
            "session_not_ready",
            context(session_fact={"id": SESSION_ID, "active": False, "authorized": True}),
        ),
        (
            "scope_forbidden",
            context(session_fact={"id": SESSION_ID, "active": True, "authorized": False}),
        ),
    ]
    for code, candidate in bad_contexts:
        with kernel_dispatch.bound_call(candidate):
            result = kernel_dispatch.execute(intents.MODIFIER_LIST, args)
        expect_failure(code, result)
    with kernel_dispatch.bound_call(None):
        result = kernel_dispatch.execute(intents.MODIFIER_LIST, args)
    expect_failure("caller_identity_required", result)
    assert calls == []


def test_read_has_no_scope_and_write_requires_exclusive_session_scope(monkeypatch):
    target = ref("object")
    read_args = {"target": target}
    write_args = {
        "target": target,
        "width_mm": 100.0,
        "segments": 2,
        "angle_deg": 30.0,
        "persistence": "keep_live",
    }
    calls = []

    def fake_modifier(op, args, trusted):
        calls.append((op, args, trusted))
        is_read = op == intents.MODIFIER_LIST
        return {
            "ok": True,
            "complete": True,
            "committed": not is_read,
            "targets": [target],
            "affected": [] if is_read else [resources.make_ref(target["id"], "object", 2, 0)],
            "persistence": None if is_read else args.get("persistence"),
            "observations": [],
            "artifacts": [],
            "failure": None,
        }

    def fake_write(op, value, trusted, *, scene=None):
        return fake_modifier(op, value, trusted)

    monkeypatch.setattr(kernel_dispatch.modifier_stack, "dispatch", fake_modifier)
    monkeypatch.setattr(kernel_dispatch.guarded_write, "execute_write", fake_write)
    with kernel_dispatch.bound_call(context(scope=EXCLUSIVE)):
        result = kernel_dispatch.execute(intents.MODIFIER_LIST, read_args)
    expect_failure("scope_forbidden", result)
    with kernel_dispatch.bound_call(context()):
        result = kernel_dispatch.execute(intents.BEVEL_ADD, write_args)
    expect_failure("scope_forbidden", result)
    for bad_scope in (
        {"id": SESSION_ID, "kind": "resources"},
        {"id": "other-scope", "kind": "exclusive"},
        {"id": SESSION_ID, "kind": "exclusive", "resources": []},
        {"id": SESSION_ID},
    ):
        with kernel_dispatch.bound_call(context(scope=bad_scope)):
            result = kernel_dispatch.execute(intents.BEVEL_ADD, write_args)
        expect_failure("scope_forbidden", result)
    assert calls == []

    with kernel_dispatch.bound_call(context(role="sub")):
        read_result = kernel_dispatch.execute(intents.MODIFIER_LIST, read_args)
    assert read_result["ok"] is True and read_result["committed"] is False
    assert calls[0][2]["caller"] == {"id": CALLER_ID, "role": "sub"}
    assert calls[0][2]["session"] == {"id": SESSION_ID, "active": True, "authorized": True}
    assert calls[0][2]["scope"] is None and calls[0][2]["checkpoint"] is None

    mutable = context(role="main", scope=dict(EXCLUSIVE))
    with kernel_dispatch.bound_call(mutable):
        mutable["caller"]["role"] = "sub"
        mutable["session"]["authorized"] = False
        mutable["scope"]["id"] = "mutated-scope"
        write_result = kernel_dispatch.execute(intents.BEVEL_ADD, write_args)
    assert write_result["ok"] is True and write_result["committed"] is True
    assert write_result["complete"] is True and write_result["persistence"] == "keep_live"
    assert calls[1][2]["caller"] == {"id": CALLER_ID, "role": "main"}
    assert calls[1][2]["scope"] == EXCLUSIVE
    assert calls[1][2]["checkpoint"] is None


def test_observe_compacts_geometry_keeps_receipt_fields_and_rejects_bad_inputs(monkeypatch):
    target = ref("object", revision=3)
    calls = []

    def fake_observe(ref_value, view="evaluated", **kwargs):
        calls.append((ref_value, view, kwargs))
        return big_observation(ref_value, revision=3)

    monkeypatch.setattr(kernel_dispatch.observe, "observe", fake_observe)
    with kernel_dispatch.bound_call(context(role="sub")):
        result = kernel_dispatch.execute("modeling_observe", {"targets": [target], "view": "evaluated"})
    assert result["ok"] is True and result["complete"] is True and result["committed"] is False
    assert result["targets"] == [target] and result["affected"] == []
    assert result["persistence"] is None and result["failure"] is None
    observation = result["observations"][0]
    assert set(observation) == {"target", "view", "revisions", "digest", "coverage", "data"}
    assert observation["target"] == target and observation["view"] == "evaluated"
    assert observation["revisions"] == {target["id"]: 3}
    assert observation["digest"] == DIGEST_A and observation["coverage"] == "complete"
    assert observation["data"]["space"] == "world"
    assert observation["data"]["counts"]["vertices"] == 8
    assert observation["data"]["bounds"]["max"] == [1.0, 1.0, 1.0]
    assert observation["data"]["empty"] is False
    for forbidden in ("vertices", "edges", "faces", "material_indices", "normals"):
        assert forbidden not in observation["data"]
    assert result["artifacts"] == [
        {"id": "obs-" + target["id"], "kind": "observation", "reference": DIGEST_A}
    ]
    text = json.dumps(result, allow_nan=False)
    assert len(text) < 4000
    for secret in (CALLER_ID, SESSION_ID):
        assert secret not in text
    assert calls[0][0] == target and calls[0][1] == "evaluated"

    bad_inputs = [
        {},
        {"targets": [], "view": "base"},
        {"targets": [target, target], "view": "base"},
        {"targets": [{"id": "bad"}], "view": "base"},
        {"targets": [target], "view": "render"},
        {"targets": [target], "view": "base", "caller": {"id": "x", "role": "main"}},
        {"targets": "x", "view": "base"},
    ]
    for bad in bad_inputs:
        with kernel_dispatch.bound_call(context()):
            rejected = kernel_dispatch.execute("modeling_observe", bad)
        expect_failure("invalid_params", rejected)

    def partial_observe(ref_value, view="evaluated", **kwargs):
        raw = big_observation(ref_value, revision=3)
        raw["coverage"] = {"complete": False, "unknown": ["instance traversal failed"]}
        return raw

    monkeypatch.setattr(kernel_dispatch.observe, "observe", partial_observe)
    with kernel_dispatch.bound_call(context()):
        partial = kernel_dispatch.execute("modeling_observe", {"targets": [target], "view": "evaluated"})
    expect_failure("modeling_coverage_incomplete", partial)
    assert partial["observations"][0]["coverage"] == "partial"
    assert partial["targets"] == [target]


def test_observe_maps_declared_failures_and_rejects_self_reported_input(monkeypatch):
    target = ref("object", revision=2)

    def coverage_failure(ref_value, view="evaluated", **kwargs):
        raise resources.ModelingError(
            "modeling_coverage_incomplete",
            "object has no observable mesh geometry",
            {
                "coverage": {
                    "view": view,
                    "complete": False,
                    "unknown": ["object data type NoneType is not a mesh"],
                },
                "target": dict(ref_value),
            },
        )

    monkeypatch.setattr(kernel_dispatch.observe, "observe", coverage_failure)
    with kernel_dispatch.bound_call(context()):
        result = kernel_dispatch.execute("modeling_observe", {"targets": [target], "view": "evaluated"})
    expect_failure("modeling_coverage_incomplete", result)
    assert result["targets"] == [target] and result["observations"] == []
    assert result["coverage"] == "partial"

    def missing_failure(ref_value, view="evaluated", **kwargs):
        raise resources.ModelingError("modeling_resource_missing", "resource is missing or deleted")

    monkeypatch.setattr(kernel_dispatch.observe, "observe", missing_failure)
    with kernel_dispatch.bound_call(context()):
        missing = kernel_dispatch.execute("modeling_observe", {"targets": [target], "view": "base"})
    expect_failure("modeling_resource_missing", missing)

    def undeclared_failure(ref_value, view="evaluated", **kwargs):
        raise resources.ModelingError("modeling_invalid_order", "not declared for observe")

    monkeypatch.setattr(kernel_dispatch.observe, "observe", undeclared_failure)
    with kernel_dispatch.bound_call(context()):
        undeclared = kernel_dispatch.execute("modeling_observe", {"targets": [target], "view": "base"})
    expect_failure("unsupported", undeclared)


def test_modifier_dispatch_compacts_observations_and_preserves_receipt_fields(monkeypatch):
    target = ref("object", revision=1)
    new_target = resources.make_ref(target["id"], "object", 2, target["generation"])
    modifier_ref = ref("modifier", revision=1)
    calls = []

    def fake_modifier(op, args, trusted):
        calls.append((op, args, trusted))
        if op == intents.MODIFIER_LIST:
            return {
                "ok": True,
                "complete": True,
                "targets": [args["target"]],
                "affected": [],
                "persistence": None,
                "observations": [],
                "artifacts": [],
                "failure": None,
                "stack": [],
            }
        return {
            "ok": True,
            "committed": True,
            "targets": [args["target"]],
            "affected": [new_target],
            "persistence": args.get("persistence"),
            "observations": [big_observation(new_target, revision=2, digest=DIGEST_B)],
            "artifacts": [
                {"id": "obs-" + new_target["id"], "kind": "observation", "reference": DIGEST_B}
            ],
            "failure": None,
            "modifier": modifier_ref,
            "stack": [],
        }

    def fake_write(op, value, trusted, *, scene=None):
        return fake_modifier(op, value, trusted)

    monkeypatch.setattr(kernel_dispatch.modifier_stack, "dispatch", fake_modifier)
    monkeypatch.setattr(kernel_dispatch.guarded_write, "execute_write", fake_write)
    with kernel_dispatch.bound_call(context()):
        read_result = kernel_dispatch.execute(intents.MODIFIER_LIST, {"target": target})
    assert read_result["ok"] is True and read_result["complete"] is True
    assert read_result["committed"] is False
    assert read_result["targets"] == [target] and read_result["affected"] == []
    assert calls[0][2]["scope"] is None

    write_args = {
        "target": target,
        "width_mm": 100.0,
        "segments": 2,
        "angle_deg": 30.0,
        "persistence": "keep_live",
    }
    with kernel_dispatch.bound_call(context(scope=EXCLUSIVE)):
        write_result = kernel_dispatch.execute(intents.BEVEL_ADD, write_args)
    assert write_result["ok"] is True and write_result["committed"] is True
    assert write_result["complete"] is True and write_result["persistence"] == "keep_live"
    assert write_result["targets"] == [target] and write_result["affected"] == [new_target]
    observation = write_result["observations"][0]
    assert observation["revisions"] == {new_target["id"]: 2}
    assert observation["coverage"] == "complete" and observation["digest"] == DIGEST_B
    assert "vertices" not in observation["data"] and observation["data"]["counts"]["vertices"] == 8
    assert calls[1][2]["scope"] == EXCLUSIVE
    text = json.dumps(write_result, allow_nan=False)
    assert len(text) < 4000


def test_boolean_consumption_never_inferred_and_input_cannot_self_report_trust(monkeypatch):
    target = ref("object")
    cutter = ref("object")
    consume_args = {
        "target": target,
        "cutter": cutter,
        "operation": "difference",
        "persistence": "bake",
        "consume_cutter": True,
    }
    calls = []

    def fake_modifier(op, args, trusted):
        calls.append((op, args, trusted))
        return {
            "ok": True,
            "committed": True,
            "targets": [args["target"]],
            "affected": [resources.make_ref(args["target"]["id"], "object", 2, 0)],
            "persistence": args.get("persistence"),
            "observations": [],
            "artifacts": [],
            "failure": None,
        }

    def fake_write(op, value, trusted, *, scene=None):
        return fake_modifier(op, value, trusted)

    monkeypatch.setattr(kernel_dispatch.guarded_write, "execute_write", fake_write)
    with kernel_dispatch.bound_call(context(scope=EXCLUSIVE)):
        rejected = kernel_dispatch.execute(intents.BOOLEAN_ADD, consume_args)
    expect_failure("unsupported", rejected)
    assert calls == []

    non_consuming = {**consume_args, "consume_cutter": False}
    with kernel_dispatch.bound_call(context(scope=EXCLUSIVE)):
        allowed = kernel_dispatch.execute(intents.BOOLEAN_ADD, non_consuming)
    assert allowed["ok"] is True and len(calls) == 1
    assert calls[0][2]["checkpoint"] is None

    monkeypatch.undo()
    bevel_args = {
        "target": target,
        "width_mm": 100.0,
        "segments": 2,
        "angle_deg": 30.0,
        "persistence": "keep_live",
    }
    with kernel_dispatch.bound_call(context(scope=EXCLUSIVE)):
        for extra in (
            {"caller": {"id": "x", "role": "main"}},
            {"scope": EXCLUSIVE},
            {"checkpoint": {"id": "cp", "verified": True, "identity": "i", "digest": "d"}},
            {"authorized": True},
        ):
            result = kernel_dispatch.execute(intents.BEVEL_ADD, {**bevel_args, **extra})
            expect_failure("invalid_params", result)


def test_graph_actions_cannot_supply_their_own_trusted_context_or_share_write_authority():
    with kernel_dispatch.bound_call(context()):
        expect_failure("scope_forbidden", kernel_dispatch.execute("modeling_gn_create", {"target": ref(), "scope": EXCLUSIVE}))
    with kernel_dispatch.bound_call(context(scope=EXCLUSIVE)):
        expect_failure("scope_forbidden", kernel_dispatch.execute("modeling_gn_catalog", {}))
    with kernel_dispatch.bound_call(context(session_fact={"id": SESSION_ID, "active": False, "authorized": True})):
        expect_failure("session_not_ready", kernel_dispatch.execute("modeling_gn_sample", {}))


def test_evaluation_is_read_only_and_never_trusts_a_supplied_verdict():
    with kernel_dispatch.bound_call(context(scope=EXCLUSIVE)):
        expect_failure("scope_forbidden", kernel_dispatch.execute("modeling_evaluate", {}))
    with kernel_dispatch.bound_call(context()):
        expect_failure("invalid_params", kernel_dispatch.execute("modeling_evaluate", {"verdict": "pass"}))


def test_actions_dispatch_imports_without_bpy_or_gpu_modules():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling.actions import dispatch",
            "for banned in ('bpy', 'bmesh', 'numpy', 'dsh_rt_kernel'):",
            "    if banned in sys.modules:",
            "        raise SystemExit('unexpected import: ' + banned)",
            "print(json.dumps({'actions': list(dispatch.IMPLEMENTED_ACTIONS), 'supported': list(dispatch.SUPPORTED_ACTIONS)}))",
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
    assert payload["actions"] == payload["supported"]
    assert len(payload["actions"]) == 48
    additions = {
        "modeling_array_create",
        "modeling_bevel_bake",
        "modeling_boolean_cut",
        "modeling_cylinder_create",
        "modeling_effect_add",
        "modeling_effect_bake",
        "modeling_effect_enable",
        "modeling_effect_list",
        "modeling_effect_move",
        "modeling_effect_remove",
        "modeling_effect_set",
        "modeling_hole_cut",
        "modeling_join_world_space",
        "modeling_loft_create",
        "modeling_mesh_decimate",
        "modeling_mesh_repair",
        "modeling_mirror_create",
        "modeling_normals_recalc",
        "modeling_prism_create",
        "modeling_sculpt_displace",
        "modeling_sculpt_multires",
        "modeling_sculpt_remesh",
        "modeling_shade_auto",
        "modeling_shade_flat",
        "modeling_slots_cut",
        "modeling_stack_create",
    }
    assert additions.issubset(payload["actions"])
    original = [op for op in payload["actions"] if op not in additions and not op.startswith("modeling_gn_") and op != "modeling_evaluate"]
    assert len(original) == 10
    assert "modeling_box_create" in original
