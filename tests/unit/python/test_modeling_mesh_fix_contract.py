# -*- coding: utf-8 -*-
"""8.5 mesh fix adapter contract: closed schema, layering and trusted rejections (no bpy)."""

import json
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import resources  # noqa: E402
from dsh_blender_runtime.modeling.adapters import mesh_fix  # noqa: E402

EXPECTED_ERRORS = {
    "invalid_params",
    "caller_identity_required",
    "session_required",
    "session_not_ready",
    "scope_forbidden",
    "modeling_resource_missing",
    "modeling_revision_conflict",
    "scope_conflict",
    "modeling_recovery_required",
    "unsupported",
}


def object_ref(revision=1):
    return resources.make_ref(resources.new_resource_id(), "object", revision, 0)


def trusted(role="main", caller_id="actor-main", session_id="session-1", scope=None, authorized=True, active=True):
    return {
        "caller": {"id": caller_id, "role": role},
        "session": {"id": session_id, "active": active, "authorized": authorized},
        "scope": {"id": session_id, "kind": "exclusive"} if scope is None else scope,
    }


def expect_error(code, call):
    with pytest.raises(resources.ModelingError) as caught:
        call()
    assert caught.value.code == code, (caught.value.code, code, caught.value.details)
    return caught.value


def expect_failure(result, code, op):
    json.dumps(result, allow_nan=False)
    assert result["ok"] is False, result
    assert result["committed"] is False, result
    assert result["complete"] is False, result
    assert result["op"] == op, result
    assert result["persistence"] is None, result
    assert result["affected"] == [] and result["observations"] == [] and result["artifacts"] == [], result
    assert isinstance(result["targets"], list), result
    assert result["failure"]["code"] == code, (code, result["failure"])
    assert result["failure"]["recovery"] == "rejected_before_write", result["failure"]
    assert result["failure"]["scene_changed"] is False, result["failure"]
    return result


def test_legacy_action_vocabulary_is_frozen():
    assert mesh_fix.REPAIR_ACTIONS == (
        "merge_doubles",
        "dissolve_degenerate",
        "delete_loose",
        "recalc_normals",
        "fill_holes",
    )
    assert mesh_fix.DEFAULT_REPAIR_ACTIONS == (
        "merge_doubles",
        "dissolve_degenerate",
        "delete_loose",
        "recalc_normals",
    )
    assert mesh_fix.DECIMATE_MODES == ("COLLAPSE", "UNSUBDIV", "DISSOLVE")
    assert mesh_fix.PERSISTENCE == "bake"
    assert mesh_fix.ACTIONS == ("modeling_mesh_repair", "modeling_mesh_decimate")
    assert EXPECTED_ERRORS <= set(mesh_fix.MESH_FIX_ERRORS)


def test_module_imports_without_bpy_side_effects():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "import dsh_blender_runtime.modeling.adapters.mesh_fix as mesh_fix",
            "for banned in ('bpy', 'bmesh', 'numpy', 'dsh_rt_kernel'):",
            "    if banned in sys.modules:",
            "        raise SystemExit('unexpected import: ' + banned)",
            "print(json.dumps({'actions': list(mesh_fix.ACTIONS), 'persistence': mesh_fix.PERSISTENCE}))",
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
    lines = [line for line in result.stdout.splitlines() if line.strip()]
    assert json.loads(lines[-1]) == {
        "actions": ["modeling_mesh_repair", "modeling_mesh_decimate"],
        "persistence": "bake",
    }


def repair_args(target, **extra):
    args = {"target": target, "persistence": "bake"}
    args.update(extra)
    return args


def test_repair_schema_normalizes_defaults_and_explicit_subset():
    ref = object_ref()
    defaults = mesh_fix.validate_args(mesh_fix.MESH_REPAIR, {"target": ref, "persistence": "bake"})
    assert defaults == {
        "target": ref,
        "persistence": "bake",
        "actions": list(mesh_fix.DEFAULT_REPAIR_ACTIONS),
        "merge_threshold": 1e-4,
        "eps_area": 1e-9,
        "max_hole_edges": 64,
    }
    explicit = mesh_fix.validate_args(
        mesh_fix.MESH_REPAIR,
        {
            "target": ref,
            "persistence": "bake",
            "actions": ["fill_holes", "delete_loose"],
            "merge_threshold": 1e-6,
            "eps_area": 0.0,
            "max_hole_edges": 8,
        },
    )
    assert explicit["persistence"] == "bake"
    assert explicit["actions"] == ["fill_holes", "delete_loose"]
    assert explicit["merge_threshold"] == 1e-6
    assert explicit["eps_area"] == 0.0
    assert explicit["max_hole_edges"] == 8
    assert explicit["target"] == ref


def test_repair_schema_rejects_non_declared_or_unsafe_inputs():
    ref = object_ref()
    mesh_ref = resources.make_ref(resources.new_resource_id(), "mesh", 1, 0)
    cases = [
        {"actions": ["delete_loose"]},
        {"target": ref},
        repair_args(ref, persistence=None),
        repair_args(None),
        repair_args(mesh_ref),
        repair_args({"id": ref["id"]}),
        repair_args(ref, actions=["bogus"]),
        repair_args(ref, actions=[]),
        repair_args(ref, actions=None),
        repair_args(ref, actions="merge_doubles"),
        repair_args(ref, actions=["delete_loose", "delete_loose"]),
        repair_args(ref, actions=[1]),
        repair_args(ref, persistence="keep_live"),
        repair_args(ref, authorized=True),
        repair_args(ref, scope={"kind": "exclusive"}),
        repair_args(ref, merge_threshold=0.0),
        repair_args(ref, merge_threshold=1.5),
        repair_args(ref, merge_threshold=float("nan")),
        repair_args(ref, merge_threshold=True),
        repair_args(ref, merge_threshold="0.1"),
        repair_args(ref, merge_threshold=10**400),
        repair_args(ref, eps_area=10**400),
        {**repair_args(ref), 1: "x", "z": 2},
        repair_args(ref, eps_area=-0.1),
        repair_args(ref, eps_area=1.1),
        repair_args(ref, eps_area=False),
        repair_args(ref, max_hole_edges=2),
        repair_args(ref, max_hole_edges=100001),
        repair_args(ref, max_hole_edges=64.5),
        repair_args(ref, max_hole_edges=True),
        repair_args(ref, max_hole_edges="64"),
    ]
    for args in cases:
        expect_error("invalid_params", lambda args=args: mesh_fix.validate_args(mesh_fix.MESH_REPAIR, args))


def test_decimate_schema_normalizes_ratio_target_and_mode():
    ref = object_ref()
    ratio = mesh_fix.validate_args(
        mesh_fix.MESH_DECIMATE, {"target": ref, "ratio": 0.25, "persistence": "bake"}
    )
    assert ratio == {"target": ref, "persistence": "bake", "mode": "COLLAPSE", "ratio": 0.25}
    edge_low = mesh_fix.validate_args(
        mesh_fix.MESH_DECIMATE, {"target": ref, "ratio": 0.01, "persistence": "bake"}
    )
    assert edge_low["ratio"] == 0.01
    edge_high = mesh_fix.validate_args(
        mesh_fix.MESH_DECIMATE, {"target": ref, "ratio": 1.0, "persistence": "bake"}
    )
    assert edge_high["ratio"] == 1.0
    target = mesh_fix.validate_args(
        mesh_fix.MESH_DECIMATE,
        {"target": ref, "target_tris": 200, "mode": "dissolve", "persistence": "bake"},
    )
    assert target == {"target": ref, "persistence": "bake", "mode": "DISSOLVE", "target_tris": 200.0}
    minimum = mesh_fix.validate_args(
        mesh_fix.MESH_DECIMATE, {"target": ref, "target_tris": 1, "persistence": "bake"}
    )
    assert minimum["target_tris"] == 1.0
    maximum = mesh_fix.validate_args(
        mesh_fix.MESH_DECIMATE, {"target": ref, "target_tris": 1e9, "persistence": "bake"}
    )
    assert maximum["target_tris"] == 1e9


def test_decimate_schema_rejects_ambiguous_or_out_of_range_inputs():
    ref = object_ref()
    mesh_ref = resources.make_ref(resources.new_resource_id(), "mesh", 1, 0)
    cases = [
        {"target": ref},
        {"target": ref, "ratio": 0.5},
        {"target": ref, "ratio": 0.5, "persistence": "keep_live"},
        {"target": ref, "ratio": 0.5, "persistence": None},
        {"target": ref, "ratio": 0.5, "persistence": "bake", "target_tris": 100},
        {"target": ref, "ratio": 0.009, "persistence": "bake"},
        {"target": ref, "ratio": 1.001},
        {"target": ref, "ratio": float("nan")},
        {"target": ref, "ratio": True},
        {"target": ref, "ratio": "0.5"},
        {"target": ref, "ratio": 10**400},
        {"target": ref, "target_tris": 10**400},
        {"target": ref, "ratio": 0.5, 1: "x", "z": 2},
        {"target": ref, "target_tris": 0.5},
        {"target": ref, "target_tris": 1e9 + 1},
        {"target": ref, "target_tris": True},
        {"target": ref, "target_tris": "100"},
        {"target": ref, "ratio": 0.5, "mode": "PLANAR"},
        {"target": ref, "ratio": 0.5, "mode": None},
        {"target": mesh_ref, "ratio": 0.5},
        {"target": ref, "ratio": 0.5, "persistence": "bake", "actions": ["delete_loose"]},
        {"target": ref, "ratio": 0.5, "persistence": "bake", "apply": "not-a-callback"},
    ]
    for args in cases:
        expect_error("invalid_params", lambda args=args: mesh_fix.validate_args(mesh_fix.MESH_DECIMATE, args))
    expect_error("invalid_params", lambda: mesh_fix.validate_args("modeling_unknown", {"target": ref}))


@pytest.mark.parametrize(
    ("code", "recovery", "changed", "after"),
    [("unsupported", "compensated", False, 20), ("modeling_recovery_required", "needs_recovery", True, 24)],
)
def test_decimation_attempt_survives_failure_normalization(code, recovery, changed, after):
    ref = object_ref()
    failure = {"code": code, "recovery": recovery, "scene_changed": changed}
    attempt = {"status": "not_reduced", "before_triangles": 20, "after_triangles": after}
    outcome = {"failure": failure, "decimation": attempt}
    result = mesh_fix._outcome_failure(mesh_fix.MESH_DECIMATE, [ref], outcome)
    assert result["ok"] is False and result["committed"] is False and result["complete"] is False
    assert result["targets"] == [ref] and result["affected"] == []
    assert result["failure"] == failure and result["decimation"] == attempt
    assert "decimation" not in mesh_fix._outcome_failure(mesh_fix.MESH_REPAIR, [ref], outcome)


def test_invalid_or_unattempted_decimation_is_not_reported_as_not_reduced():
    ref = object_ref()
    failure = {"code": "unsupported", "recovery": "compensated", "scene_changed": False}
    attempt = {"status": "not_reduced", "before_triangles": 20, "after_triangles": 20}
    for invalid in (
        None, {}, dict(attempt, status="ok"), dict(attempt, before_triangles=True), dict(attempt, before_triangles=0),
        dict(attempt, after_triangles=19), dict(attempt, after_triangles=20.0), dict(attempt, after_triangles="20"),
    ):
        outcome = {"failure": failure, "decimation": invalid}
        result = mesh_fix._outcome_failure(mesh_fix.MESH_DECIMATE, [ref], outcome)
        assert "decimation" not in result and result["failure"] == failure
    rejected = {"failure": dict(failure, recovery="rejected_before_write"), "decimation": attempt}
    assert "decimation" not in mesh_fix._outcome_failure(mesh_fix.MESH_DECIMATE, [ref], rejected)


def test_edit_intent_is_bake_only_and_declares_topology_effects():
    ref = object_ref()
    repair = mesh_fix.build_edit_intent(
        mesh_fix.MESH_REPAIR, {"target": ref, "persistence": "bake", "actions": ["fill_holes"]}
    )
    assert repair["verb"] == mesh_fix.MESH_REPAIR
    assert repair["targets"] == [ref]
    assert repair["persistence"] == "bake"
    assert "target" not in repair["parameters"]
    assert repair["parameters"]["actions"] == ["fill_holes"]
    assert "modify_topology" in repair["effects"] and "bake_mesh_data" in repair["effects"]
    assert "unbounded" not in repair
    decimate = mesh_fix.build_edit_intent(
        mesh_fix.MESH_DECIMATE, {"target": ref, "target_tris": 50, "persistence": "bake"}
    )
    assert decimate["verb"] == mesh_fix.MESH_DECIMATE
    assert decimate["targets"] == [ref]
    assert decimate["persistence"] == "bake"
    assert decimate["parameters"] == {"mode": "COLLAPSE", "target_tris": 50.0}
    assert "modify_topology" in decimate["effects"] and "bake_mesh_data" in decimate["effects"]
    expect_error("invalid_params", lambda: mesh_fix.build_edit_intent("modeling_unknown", {"target": ref}))


def spy_callback(calls):
    def callback(ob, params):
        calls.append((ob, dict(params)))
        raise AssertionError("algorithm callback must not run for rejected calls")

    return callback


def _isolated_check(name):
    # The session-scoped legacy runtime installs a bpy stub in the pytest process.
    # Exercise the whole rejection path in an interpreter without that runtime.
    result = subprocess.run(
        [sys.executable, "-c", "import runpy, sys; runpy.run_path(sys.argv[1])[sys.argv[2]]()", __file__, name],
        cwd=str(ROOT), capture_output=True, text=True, encoding="utf-8", check=False,
    )
    assert result.returncode == 0, result.stderr


def test_untrusted_or_incomplete_context_rejects_before_callback_or_scene():
    _isolated_check("_check_untrusted_or_incomplete_context_rejects_before_callback_or_scene")


def _check_untrusted_or_incomplete_context_rejects_before_callback_or_scene():
    ref = object_ref()
    calls = []
    spy = spy_callback(calls)
    repair = repair_args(ref, actions=["delete_loose"])
    contexts = [
        (None, "caller_identity_required"),
        ({"session": {"id": "s", "active": True, "authorized": True}, "scope": {"id": "s", "kind": "exclusive"}},
         "caller_identity_required"),
        (trusted(role="guest"), "caller_identity_required"),
        (trusted(caller_id=" "), "caller_identity_required"),
        ({"caller": {"id": "a", "role": "main"}, "scope": {"id": "s", "kind": "exclusive"}}, "session_required"),
        (trusted(session_id=""), "session_required"),
        (trusted(active=False), "session_not_ready"),
        (trusted(authorized=False), "scope_forbidden"),
        (trusted(scope={"id": "session-1", "kind": "resources", "resources": [ref["id"]]}), "scope_forbidden"),
        (trusted(scope={"id": "other", "kind": "exclusive"}), "scope_forbidden"),
        (trusted(scope={"id": "session-1", "kind": "shared"}), "scope_forbidden"),
        ({**trusted(), "authorized": True}, "scope_forbidden"),
    ]
    for context, code in contexts:
        repair_result = mesh_fix.handle_repair(repair, context, apply=spy)
        expect_failure(repair_result, code, mesh_fix.MESH_REPAIR)
        decimate_result = mesh_fix.handle_decimate(
            {"target": ref, "ratio": 0.5, "persistence": "bake"}, context, apply=spy
        )
        expect_failure(decimate_result, code, mesh_fix.MESH_DECIMATE)
    assert calls == []
    assert "bpy" not in sys.modules


def test_invalid_arguments_and_missing_callback_fail_closed_without_bpy():
    _isolated_check("_check_invalid_arguments_and_missing_callback_fail_closed_without_bpy")


def _check_invalid_arguments_and_missing_callback_fail_closed_without_bpy():
    ref = object_ref()
    calls = []
    spy = spy_callback(calls)
    expect_failure(
        mesh_fix.handle_repair(repair_args(ref, actions=["bogus"]), trusted(), apply=spy),
        "invalid_params",
        mesh_fix.MESH_REPAIR,
    )
    expect_failure(
        mesh_fix.handle_repair(repair_args(ref, authorized=True), trusted(), apply=spy),
        "invalid_params",
        mesh_fix.MESH_REPAIR,
    )
    expect_failure(
        mesh_fix.handle_decimate({"target": ref}, trusted(), apply=spy),
        "invalid_params",
        mesh_fix.MESH_DECIMATE,
    )
    expect_failure(
        mesh_fix.handle_decimate(
            {"target": ref, "ratio": 0.5, "persistence": "bake", "apply": spy}, trusted(), apply=spy
        ),
        "invalid_params",
        mesh_fix.MESH_DECIMATE,
    )
    expect_failure(
        mesh_fix.handle_repair(repair_args(ref, merge_threshold=10**400), trusted(), apply=spy),
        "invalid_params",
        mesh_fix.MESH_REPAIR,
    )
    expect_failure(
        mesh_fix.handle_repair({**repair_args(ref), 1: "x", "z": 2}, trusted(), apply=spy),
        "invalid_params",
        mesh_fix.MESH_REPAIR,
    )
    missing_persistence = mesh_fix.handle_decimate({"target": ref, "ratio": 0.5}, trusted(), apply=spy)
    expect_failure(missing_persistence, "invalid_params", mesh_fix.MESH_DECIMATE)
    missing_repair = mesh_fix.handle_repair(repair_args(ref), trusted(), apply=None)
    expect_failure(missing_repair, "unsupported", mesh_fix.MESH_REPAIR)
    assert "callback" in missing_repair["detail"]
    missing_decimate = mesh_fix.dispatch(
        mesh_fix.MESH_DECIMATE, {"target": ref, "ratio": 0.5, "persistence": "bake"}, trusted(), scene=None
    )
    expect_failure(missing_decimate, "unsupported", mesh_fix.MESH_DECIMATE)
    unknown = mesh_fix.dispatch(
        "modeling_mesh_unknown",
        repair_args(ref),
        trusted(),
        apply_repair=spy,
        apply_decimate=spy,
    )
    expect_failure(unknown, "unsupported", "modeling_mesh_unknown")
    assert calls == []
    assert "bpy" not in sys.modules
