# -*- coding: utf-8 -*-
"""Pure-logic rules for actor/task scoped checkpoints, compensation policy and identity rebind."""

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

from dsh_blender_runtime.modeling import checkpoint, recovery, resources  # noqa: E402


def _rid(n):
    return "00000000-0000-4000-8000-%012d" % n


def _ref(n=1, kind="mesh", revision=1, generation=0):
    return resources.make_ref(_rid(n), kind, revision, generation)


def _scope(actor="actor-a", task="task-a", ids=None):
    return {
        "actor_id": actor,
        "task_id": task,
        "resources": list(ids if ids is not None else [_rid(1)]),
    }


def _expect_error(code, call):
    try:
        call()
    except resources.ModelingError as error:
        assert error.code == code, (error.code, code, error.details)
        return error
    raise AssertionError("expected ModelingError %s" % code)


def _record(scope, entries, *, post_recorded=True, actor=None, task=None, ids=None):
    return {
        "checkpoint_id": _rid(900),
        "transaction_id": "tx-unit",
        "actor_id": actor if actor is not None else scope["actor_id"],
        "task_id": task if task is not None else scope["task_id"],
        "resource_ids": sorted(ids if ids is not None else scope["resources"]),
        "scene_pointer": None,
        "status": "active",
        "post_recorded": post_recorded,
        "entries": entries,
    }


def _entry(pre_ref, pre_digest, *, post_ref=None, post_digest=None, post_status="live"):
    return {
        "ref": pre_ref,
        "kind": pre_ref["kind"],
        "identity_key": resources.identity_key(pre_ref),
        "pre_digest": pre_digest,
        "post_status": post_status,
        "post_ref": dict(post_ref if post_ref is not None else pre_ref),
        "post_digest": post_digest if post_digest is not None else pre_digest,
    }


def _live(ref, digest):
    return {"status": "live", "ref": dict(ref), "digest": digest}


def test_checkpoint_and_recovery_import_without_bpy():
    code = "\n".join(
        [
            "import json, sys",
            "sys.path.insert(0, %r)" % str(PACKAGE_ROOT),
            "from dsh_blender_runtime.modeling import checkpoint, recovery",
            "assert 'bpy' not in sys.modules, 'bpy imported'",
            "ref = {'id': '00000000-0000-4000-8000-000000000001', 'kind': 'mesh', 'revision': 2, 'generation': 0}",
            "plan = checkpoint.plan_restore_identity(ref, rebind=True)",
            "receipt = recovery.failure_result('modeling_invalid_order', 'compensated')",
            "print(json.dumps({'ref': plan['ref'], 'recovery': receipt['failure']['recovery']}))",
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
    assert payload["ref"] == {
        "id": _rid(1),
        "kind": "mesh",
        "revision": 3,
        "generation": 1,
    }
    assert payload["recovery"] == "compensated"


def test_scope_requires_trusted_actor_task_and_declared_resources():
    valid = checkpoint.normalize_scope(_scope(ids=[_rid(2), _rid(1), _rid(2)]))
    assert valid.actor_id == "actor-a" and valid.task_id == "task-a"
    assert valid.resource_ids == (_rid(1), _rid(2))
    alias = checkpoint.normalize_scope(
        {"actor_id": "actor-b", "task_id": "task-b", "resource_ids": [_rid(3)]}
    )
    assert alias.resource_ids == (_rid(3),)

    invalid_scopes = [
        None,
        {},
        {"actor_id": "", "task_id": "task-a", "resources": [_rid(1)]},
        {"actor_id": "actor-a", "task_id": "   ", "resources": [_rid(1)]},
        {"actor_id": "actor-a", "task_id": "task-a", "resources": []},
        {"actor_id": "actor-a", "task_id": "task-a", "resources": ["not-a-uuid"]},
        {"actor_id": "actor-a", "task_id": "task-a", "resources": "not-a-list"},
        "not-a-scope",
    ]
    for candidate in invalid_scopes:
        _expect_error("scope_forbidden", lambda candidate=candidate: checkpoint.normalize_scope(candidate))

    checkpoint.require_scope(valid, [_ref(1), _ref(2)])
    _expect_error("scope_forbidden", lambda: checkpoint.require_scope(valid, [_ref(3)]))
    _expect_error("invalid_params", lambda: checkpoint.require_scope(valid, ["not-a-ref"]))


def test_identity_rebind_plan_preserves_uuid_and_distinguishes_exact_restore():
    pre_ref = _ref(1, "object", revision=4, generation=2)
    exact = checkpoint.plan_restore_identity(pre_ref)
    assert exact == {
        "ref": pre_ref,
        "old_ref_valid": True,
        "rebound": False,
    }
    rebound = checkpoint.plan_restore_identity(pre_ref, rebind=True)
    assert rebound["ref"] == {
        "id": pre_ref["id"],
        "kind": pre_ref["kind"],
        "revision": 5,
        "generation": 3,
    }
    assert rebound["old_ref_valid"] is False and rebound["rebound"] is True
    _expect_error("invalid_params", lambda: checkpoint.plan_restore_identity(pre_ref, rebind="yes"))
    _expect_error("invalid_params", lambda: checkpoint.plan_restore_identity({"id": "bad"}))


def test_digests_are_canonical_and_geometry_sensitive():
    vertices = [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 1.0, 0.0), (0.0, 1.0, 0.0)]
    edges = [(0, 1), (1, 2), (2, 3), (3, 0)]
    polygons = [[0, 1, 2, 3]]
    base = checkpoint.mesh_digest_from_arrays(vertices, edges, polygons)
    assert len(base) == 64 and base == base.lower()
    assert base == checkpoint.mesh_digest_from_arrays(
        [list(vertex) for vertex in vertices], [list(edge) for edge in edges], polygons
    )
    assert base != checkpoint.mesh_digest_from_arrays(
        [(0.0, 0.0, 0.0), (1.0, 0.0, 0.0), (1.0, 2.0, 0.0), (0.0, 1.0, 0.0)],
        edges,
        polygons,
    )
    assert base != checkpoint.mesh_digest_from_arrays(vertices, edges, [[0, 3, 2, 1]])
    assert base != checkpoint.mesh_digest_from_arrays(vertices, edges, polygons, material_indices=[0])
    assert checkpoint.canonical_digest({"b": [2, 3], "a": 1}) == checkpoint.canonical_digest(
        {"a": 1, "b": [2, 3]}
    )
    for bad in (
        lambda: checkpoint.mesh_digest_from_arrays([(float("nan"), 0, 0)], [], []),
        lambda: checkpoint.mesh_digest_from_arrays([(0, 0)], [], []),
        lambda: checkpoint.mesh_digest_from_arrays([], [(0, 0)], []),
        lambda: checkpoint.mesh_digest_from_arrays([], [], [[0, 1]], material_indices=[True]),
    ):
        _expect_error("invalid_params", bad)


def test_compensation_policy_requires_matching_post_write_state():
    scope = _scope(ids=[_rid(1), _rid(2)])
    mesh_pre = _ref(1, "mesh", revision=1, generation=0)
    obj_pre = _ref(2, "object", revision=2, generation=0)
    entries = {
        mesh_pre["id"]: _entry(mesh_pre, "a" * 64, post_digest="b" * 64),
        obj_pre["id"]: _entry(obj_pre, "c" * 64, post_digest="d" * 64),
    }
    record = _record(scope, entries)
    matching = {
        mesh_pre["id"]: _live(mesh_pre, "b" * 64),
        obj_pre["id"]: _live(obj_pre, "d" * 64),
    }
    allowed = recovery.evaluate_compensation(record, matching, scope=scope)
    assert allowed == {"ok": True, "conflicts": [], "recovery": "compensated"}

    advanced = dict(matching)
    advanced[mesh_pre["id"]] = _live(
        {**mesh_pre, "revision": 2}, "b" * 64
    )
    denied = recovery.evaluate_compensation(record, advanced, scope=scope)
    assert denied["ok"] is False and denied["recovery"] == "needs_recovery"
    assert denied["conflicts"] == [
        {
            "resource_id": mesh_pre["id"],
            "reason": "revision_advanced",
            "expected": mesh_pre,
            "actual": {**mesh_pre, "revision": 2},
        }
    ]

    changed_digest = dict(matching)
    changed_digest[obj_pre["id"]] = _live(obj_pre, "e" * 64)
    digest_denied = recovery.evaluate_compensation(record, changed_digest, scope=scope)
    assert digest_denied["ok"] is False
    assert digest_denied["conflicts"][0]["reason"] == "digest_changed"

    missing = dict(matching)
    missing[mesh_pre["id"]] = {"status": "missing", "ref": None, "digest": None}
    missing_denied = recovery.evaluate_compensation(record, missing, scope=scope)
    assert missing_denied["ok"] is False
    assert missing_denied["conflicts"][0]["reason"] == "resource_missing"

    identity_changed = dict(matching)
    identity_changed[obj_pre["id"]] = _live({**obj_pre, "generation": 1}, "d" * 64)
    identity_denied = recovery.evaluate_compensation(record, identity_changed, scope=scope)
    assert identity_denied["conflicts"][0]["reason"] == "identity_changed"

    recreated_entries = {
        mesh_pre["id"]: _entry(mesh_pre, "a" * 64, post_status="missing"),
    }
    recreated_record = _record(_scope(ids=[_rid(1)]), recreated_entries)
    recreated = recovery.evaluate_compensation(
        recreated_record, {mesh_pre["id"]: _live(mesh_pre, "a" * 64)}, scope=_scope(ids=[_rid(1)])
    )
    assert recreated["ok"] is False
    assert recreated["conflicts"][0]["reason"] == "resource_recreated"

    no_post = _record(scope, entries, post_recorded=False)
    no_post_match = recovery.evaluate_compensation(no_post, matching, scope=scope)
    assert no_post_match["ok"] is True
    no_post_advanced = recovery.evaluate_compensation(no_post, advanced, scope=scope)
    assert no_post_advanced["ok"] is False

    _expect_error(
        "scope_forbidden",
        lambda: recovery.evaluate_compensation(
            record, matching, scope=_scope(actor="actor-b", ids=[_rid(1), _rid(2)])
        ),
    )
    _expect_error(
        "scope_forbidden",
        lambda: recovery.evaluate_compensation(
            record, matching, scope=_scope(ids=[_rid(1)])
        ),
    )


def test_failure_result_maps_interface_freeze_fields_and_recovery_states():
    rejected = recovery.failure_result("modeling_invalid_order", "rejected_before_write")
    assert rejected == {
        "ok": False,
        "committed": False,
        "failure": {
            "code": "modeling_invalid_order",
            "scene_changed": False,
            "recovery": "rejected_before_write",
        },
        "recovery": "rejected_before_write",
    }
    compensated = recovery.failure_result("modeling_invalid_order", "compensated")
    assert compensated["failure"] == {
        "code": "modeling_invalid_order",
        "scene_changed": False,
        "recovery": "compensated",
    }
    needs = recovery.failure_result("modeling_recovery_required", "needs_recovery")
    assert needs["failure"] == {
        "code": "modeling_recovery_required",
        "scene_changed": True,
        "recovery": "needs_recovery",
    }
    _expect_error("invalid_params", lambda: recovery.failure_result("", "compensated"))
    _expect_error("invalid_params", lambda: recovery.failure_result("code", "unknown"))


def test_post_commit_verification_checks_identity_revision_digest_and_dependencies():
    scope = _scope(ids=[_rid(1), _rid(2)])
    mesh_pre = _ref(1, "mesh", revision=1, generation=0)
    obj_pre = _ref(2, "object", revision=2, generation=0)
    record = _record(
        scope,
        {
            mesh_pre["id"]: _entry(mesh_pre, "a" * 64),
            obj_pre["id"]: _entry(obj_pre, "c" * 64),
        },
    )
    mesh_commit = {**mesh_pre, "revision": 2}
    obj_commit = {**obj_pre, "revision": 3}
    committed = {mesh_pre["id"]: mesh_commit, obj_pre["id"]: obj_commit}
    digests = {mesh_pre["id"]: "b" * 64, obj_pre["id"]: "d" * 64}
    deps = {
        mesh_pre["id"]: {
            mesh_pre["id"]: {
                "kind": "mesh",
                "generation": 0,
                "revision": 2,
                "status": "live",
                "name": "M",
            }
        },
        obj_pre["id"]: {
            obj_pre["id"]: {
                "kind": "object",
                "generation": 0,
                "revision": 3,
                "status": "live",
                "name": "O",
            },
            mesh_pre["id"]: {
                "kind": "mesh",
                "generation": 0,
                "revision": 2,
                "status": "live",
                "name": "M",
            },
        },
    }
    verified = recovery.verify_commit_state(
        record,
        committed,
        scope=scope,
        expected_digests=digests,
        observed_digests=digests,
        dependencies_by_id=deps,
    )
    assert verified["ok"] is True and verified["verified"] is True
    assert verified["recovery"] is None and verified["conflicts"] == []

    bad_generation = dict(committed)
    bad_generation[obj_pre["id"]] = {**obj_commit, "generation": 1}
    denied = recovery.verify_commit_state(record, bad_generation, scope=scope)
    assert denied["ok"] is False and denied["recovery"] == "needs_recovery"
    assert denied["failure"]["code"] == "modeling_recovery_required"
    assert denied["conflicts"][0]["reason"] == "identity_changed"

    regressed = dict(committed)
    regressed[obj_pre["id"]] = {**obj_pre, "revision": 1}
    denied_regress = recovery.verify_commit_state(record, regressed, scope=scope)
    assert denied_regress["conflicts"][0]["reason"] == "revision_regressed"

    denied_digest = recovery.verify_commit_state(
        record,
        committed,
        scope=scope,
        expected_digests={**digests, mesh_pre["id"]: "e" * 64},
        observed_digests=digests,
    )
    assert denied_digest["conflicts"][0]["reason"] == "digest_changed"

    bad_deps = dict(deps)
    bad_deps[obj_pre["id"]] = {
        **deps[obj_pre["id"]],
        mesh_pre["id"]: {**deps[obj_pre["id"]][mesh_pre["id"]], "revision": 1},
    }
    denied_deps = recovery.verify_commit_state(
        record, committed, scope=scope, dependencies_by_id=bad_deps
    )
    assert denied_deps["conflicts"][0]["reason"] == "dependency_mismatch"

    _expect_error(
        "invalid_params",
        lambda: recovery.verify_commit_state(record, {mesh_pre["id"]: mesh_commit}, scope=scope),
    )
    _expect_error(
        "scope_forbidden",
        lambda: recovery.verify_commit_state(
            record, committed, scope=_scope(actor="actor-b", ids=[_rid(1), _rid(2)])
        ),
    )
