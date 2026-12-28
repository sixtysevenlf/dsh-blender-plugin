# -*- coding: utf-8 -*-
"""Guarded orchestration for trusted formal modeling writes.

The guard derives a WritePlan from the real action arguments, checks resource
health and trusted scope, coordinates a short single-writer claim, captures a
local scoped checkpoint, executes the fixed modifier handler once, verifies the
committed state or compensates a partial write. Read actions never enter here.
Importing this module does not import bpy.
"""

import contextvars

from .. import coordination, intents, modifier_stack, recovery, resources, writesets

_TRUSTED_KEYS = frozenset(("caller", "session", "scope", "checkpoint"))
_CALLER_KEYS = frozenset(("id", "role"))
_SESSION_KEYS = frozenset(("id", "active", "authorized"))
_SCOPE_KEYS = frozenset(("id", "kind"))
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_AUTH = contextvars.ContextVar("dsh_modeling_guarded_write_auth", default=None)


def _rejected(code, detail=None):
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "targets": [],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {"code": code, "scene_changed": False, "recovery": "rejected_before_write"},
    }
    if detail:
        result["detail"] = str(detail)[:300]
    return result


def _failure_payload(
    payload,
    *,
    fallback_code="modeling_recovery_required",
    fallback_recovery="needs_recovery",
    fallback_scene_changed=True,
):
    out = dict(payload) if isinstance(payload, dict) else {}
    out["ok"] = False
    out["committed"] = False
    out.setdefault("complete", False)
    for key in ("targets", "affected", "observations", "artifacts"):
        if not isinstance(out.get(key), list):
            out[key] = []
    out.setdefault("persistence", None)
    failure = out.get("failure") if isinstance(out.get("failure"), dict) else {}
    code = failure.get("code")
    if not isinstance(code, str) or not code.strip():
        code = fallback_code
    scene_changed = failure.get("scene_changed")
    if scene_changed not in (True, False, "unknown"):
        scene_changed = fallback_scene_changed
    recovery_state = failure.get("recovery")
    if recovery_state not in _RECOVERY_STATES:
        recovery_state = fallback_recovery
    out["failure"] = {
        "code": code,
        "scene_changed": scene_changed,
        "recovery": recovery_state,
    }
    return out


def _validate_trusted(trusted):
    if not isinstance(trusted, dict):
        return None, ("caller_identity_required", "trusted modeling call context is required")
    if set(trusted) - _TRUSTED_KEYS:
        return None, ("scope_forbidden", "trusted context contains unexpected fields")
    caller = trusted.get("caller")
    if (
        not isinstance(caller, dict)
        or set(caller) - _CALLER_KEYS
        or not isinstance(caller.get("id"), str)
        or not caller["id"].strip()
        or caller.get("role") not in ("main", "sub")
    ):
        return None, ("caller_identity_required", "trusted caller identity is required")
    session = trusted.get("session")
    if (
        not isinstance(session, dict)
        or set(session) - _SESSION_KEYS
        or not isinstance(session.get("id"), str)
        or not session["id"].strip()
    ):
        return None, ("session_required", "an active trusted session is required")
    if session.get("active") is not True:
        return None, ("session_not_ready", "session is not active")
    if session.get("authorized") is not True:
        return None, ("scope_forbidden", "session is not authorized")
    scope = trusted.get("scope")
    if (
        not isinstance(scope, dict)
        or set(scope) != _SCOPE_KEYS
        or scope.get("kind") != "exclusive"
        or scope.get("id") != session["id"]
    ):
        return None, ("scope_forbidden", "exclusive session write scope is required")
    if trusted.get("checkpoint") is not None:
        return None, ("scope_forbidden", "unexpected checkpoint fact")
    return {
        "caller": {"id": caller["id"], "role": caller["role"]},
        "session": {"id": session["id"], "active": True, "authorized": True},
        "scope": {"id": session["id"], "kind": "exclusive"},
        "checkpoint": None,
    }, None


def _authorize(actor, plan):
    current = _AUTH.get()
    if not isinstance(current, dict) or not isinstance(current.get("trusted"), dict):
        return {"ok": False, "code": "session_required"}
    trusted = current["trusted"]
    caller = trusted.get("caller") or {}
    session = trusted.get("session") or {}
    if (
        not isinstance(actor, dict)
        or actor.get("id") != caller.get("id")
        or actor.get("role") != caller.get("role")
    ):
        return {"ok": False, "code": "caller_identity_required"}
    if not isinstance(session.get("id"), str) or not session["id"].strip():
        return {"ok": False, "code": "session_required"}
    if session.get("active") is not True:
        return {"ok": False, "code": "session_not_ready"}
    if session.get("authorized") is not True:
        return {"ok": False, "code": "scope_forbidden"}
    expected = current.get("plan")
    if expected is not None and plan != expected:
        return {"ok": False, "code": "scope_forbidden"}
    decision = coordination.scope_decision(trusted.get("scope"), plan)
    if not isinstance(decision, dict) or decision.get("ok") is not True:
        code = decision.get("code") if isinstance(decision, dict) else None
        return {
            "ok": False,
            "code": code if isinstance(code, str) and code.strip() else "scope_forbidden",
        }
    return {"ok": True, "code": None}


_COORDINATOR = coordination.ResourceCoordinator(authorize=_authorize)


def _target_refs(plan):
    intent = plan.get("intent") if isinstance(plan, dict) else None
    raw_targets = intent.get("targets") if isinstance(intent, dict) else None
    if not isinstance(raw_targets, list):
        raise resources.ModelingError("invalid_params", "write plan intent targets are missing")
    refs = []
    seen = set()
    for raw in raw_targets:
        ref = resources.validate_ref(raw)
        if ref["id"] in seen:
            continue
        seen.add(ref["id"])
        refs.append(ref)
    return refs


def _check_health(targets, scene):
    resolved = {}
    for ref in targets:
        try:
            recovery.assert_resource_writable(ref, scene=scene)
            resolved[ref["id"]] = resources.resolve(ref, scene=scene, check_revision=True)
        except resources.ModelingError as error:
            return None, (error.code, error.message)
        except Exception as error:
            return None, ("unsupported", str(error))
    return resolved, None


def _build_scope_and_refs(plan, targets, resolved, scene, trusted, tx_id):
    by_id = {ref["id"]: ref for ref in targets}
    refs = []
    seen = set()

    def add(candidate):
        try:
            ref = resources.validate_ref(candidate)
        except resources.ModelingError:
            return
        if ref["id"] in seen:
            return
        seen.add(ref["id"])
        refs.append(ref)

    for field in ("writes", "consumes", "deletes", "affected"):
        for resource_id in plan.get(field) or []:
            if resource_id in by_id:
                add(by_id[resource_id])
    intent = plan.get("intent") if isinstance(plan.get("intent"), dict) else {}
    persistence = intent.get("persistence")
    bake_mesh_id = None
    for ref in list(refs):
        if ref["kind"] != "object":
            continue
        result = resolved.get(ref["id"])
        block = getattr(result, "block", None) if result is not None else None
        if block is None:
            continue
        for record in resources._read_modifier_map(block).values():
            add(record)
        if persistence == "bake":
            data = getattr(block, "data", None)
            if data is None:
                continue
            try:
                mesh_ref = resources.current_ref(data, "mesh", scene=scene)
            except resources.ModelingError:
                mesh_ref = None
            if mesh_ref is not None:
                add(mesh_ref)
                bake_mesh_id = mesh_ref["id"]
    if not refs:
        raise resources.ModelingError("invalid_params", "write plan has no checkpointable resources")
    scope = {
        "actor_id": trusted["caller"]["id"],
        "task_id": tx_id,
        "resources": [ref["id"] for ref in refs],
    }
    return refs, scope, bake_mesh_id


def _progress_conflict(plan, entries, bake_mesh_id, result):
    by_id = {}
    for entry in entries:
        ref = entry.get("ref")
        if isinstance(ref, dict) and isinstance(ref.get("id"), str):
            by_id[ref["id"]] = entry
    deletes = set(plan.get("deletes") or [])
    for resource_id in plan.get("writes") or []:
        entry = by_id.get(resource_id)
        if entry is None:
            return {"reason": "checkpoint_missing", "resource_id": resource_id}
        if entry.get("post_status", "live") == "missing":
            if resource_id not in deletes:
                return {"reason": "resource_missing", "resource_id": resource_id}
            continue
        pre_ref = entry.get("ref") if isinstance(entry.get("ref"), dict) else {}
        post_ref = entry.get("post_ref") if isinstance(entry.get("post_ref"), dict) else {}
        pre_revision = pre_ref.get("revision")
        post_revision = post_ref.get("revision")
        if (
            isinstance(pre_revision, bool)
            or not isinstance(pre_revision, int)
            or isinstance(post_revision, bool)
            or not isinstance(post_revision, int)
            or post_revision <= pre_revision
        ):
            return {"reason": "revision_not_advanced", "resource_id": resource_id}
    for resource_id, entry in by_id.items():
        if entry.get("post_status", "live") != "missing":
            continue
        if resource_id not in deletes and resource_id != bake_mesh_id:
            return {"reason": "resource_missing", "resource_id": resource_id}
    affected_ids = set(plan.get("affected") or [])
    result_affected = result.get("affected")
    if not isinstance(result_affected, list) or not result_affected:
        return {"reason": "affected_missing", "resource_id": None}
    for item in result_affected:
        if not isinstance(item, dict) or item.get("id") not in affected_ids:
            resource_id = item.get("id") if isinstance(item, dict) else None
            return {"reason": "affected_mismatch", "resource_id": resource_id}
    return None


def _compensate(tx, *, recorded=False):
    if not recorded:
        try:
            tx.record_post_write()
        except Exception:
            pass
    try:
        outcome = tx.compensate(failure_code="modeling_recovery_required")
    except Exception:
        outcome = None
    return _failure_payload(
        outcome,
        fallback_code="modeling_recovery_required",
        fallback_recovery="needs_recovery",
        fallback_scene_changed=True,
    )


def _verify_success(tx, plan, result, bake_mesh_id):
    try:
        post = tx.record_post_write()
    except Exception:
        return _compensate(tx, recorded=True)
    entries = post.get("resources") if isinstance(post, dict) else None
    if not isinstance(entries, list) or not entries:
        return _compensate(tx, recorded=True)
    committed = {}
    expected = {}
    deletes = set(plan.get("deletes") or [])
    for entry in entries:
        ref = entry.get("ref") if isinstance(entry, dict) else None
        if not isinstance(ref, dict) or not isinstance(ref.get("id"), str):
            return _compensate(tx, recorded=True)
        resource_id = ref["id"]
        status = entry.get("post_status", "live")
        if status == "live":
            post_ref = entry.get("post_ref")
            if not isinstance(post_ref, dict) or post_ref.get("id") != resource_id:
                return _compensate(tx, recorded=True)
            committed[resource_id] = post_ref
            digest = entry.get("post_digest")
            if isinstance(digest, str):
                expected[resource_id] = digest
        elif status == "missing":
            if resource_id not in deletes and resource_id != bake_mesh_id:
                return _compensate(tx, recorded=True)
        else:
            return _compensate(tx, recorded=True)
    if _progress_conflict(plan, entries, bake_mesh_id, result) is not None:
        return _compensate(tx, recorded=True)
    verified = tx.verify_commit(committed, expected_digests=expected)
    if isinstance(verified, dict) and verified.get("ok") is True:
        return dict(result)
    return _failure_payload(
        verified,
        fallback_code="modeling_recovery_required",
        fallback_recovery="needs_recovery",
        fallback_scene_changed=True,
    )


def _run_guarded(op, value, trusted, scene, plan, refs, scope, tx_id, bake_mesh_id):
    try:
        tx = recovery.begin_scoped_transaction(scope, refs, scene=scene, transaction_id=tx_id)
    except resources.ModelingError as error:
        return _rejected(error.code, error.message)
    except Exception as error:
        return _rejected("unsupported", str(error))
    try:
        result = modifier_stack.dispatch(op, value, trusted, scene=scene)
    except Exception:
        return _compensate(tx)
    if not isinstance(result, dict):
        return _compensate(tx)
    if result.get("ok") is True and result.get("committed") is True:
        return _verify_success(tx, plan, result, bake_mesh_id)
    failure = result.get("failure")
    if (
        isinstance(failure, dict)
        and failure.get("recovery") == "rejected_before_write"
        and failure.get("scene_changed") is False
    ):
        try:
            tx.release()
        except Exception:
            pass
        return _failure_payload(
            result,
            fallback_code="modeling_recovery_required",
            fallback_recovery="rejected_before_write",
            fallback_scene_changed=False,
        )
    return _compensate(tx)


def validate_trusted_context(trusted):
    """Validate trusted caller/session/exclusive-scope facts for a formal write."""
    return _validate_trusted(trusted)


def submit_coordinated(actor, plan, trusted, execute):
    """Run one trusted write callback under the shared resource coordinator lock."""
    token = _AUTH.set({"trusted": trusted, "plan": plan})
    try:
        return _COORDINATOR.submit(actor, plan, execute, wait_ms=0)
    finally:
        _AUTH.reset(token)


def execute_write(op, value, trusted, *, scene=None):
    """Guard one trusted formal modeling write with plan, coordination, checkpoint and recovery."""
    if not isinstance(op, str) or op not in intents.WRITE_ACTIONS:
        return _rejected("invalid_params", "write plan requires a write action")
    normalized, error = _validate_trusted(trusted)
    if error is not None:
        return _rejected(error[0], error[1])
    if not isinstance(value, dict):
        return _rejected("invalid_params", "modeling input must be an object")
    try:
        intents.validate_action_args(op, value)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message)
    try:
        scene_obj = resources._scene(scene)
    except Exception:
        return _rejected("unsupported", "Blender scene is unavailable")
    try:
        plan = writesets.derive_write_plan(op, value, scene=scene_obj)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message)
    except Exception as failure:
        return _rejected("unsupported", str(failure))
    if not isinstance(plan, dict) or plan.get("verb") != op:
        return _rejected("invalid_params", "write plan does not match action")
    if plan.get("consumes"):
        return _rejected("unsupported", "consume_cutter requires verified checkpoint consumption")
    decision = coordination.scope_decision(normalized["scope"], plan)
    if not isinstance(decision, dict) or decision.get("ok") is not True:
        code = decision.get("code") if isinstance(decision, dict) else None
        return _rejected(
            code if isinstance(code, str) and code.strip() else "scope_forbidden",
            "write scope does not cover the derived plan",
        )
    try:
        targets = _target_refs(plan)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message)
    resolved, health_error = _check_health(targets, scene_obj)
    if health_error is not None:
        return _rejected(health_error[0], health_error[1])
    tx_id = resources.new_resource_id()
    try:
        refs, scope, bake_mesh_id = _build_scope_and_refs(
            plan, targets, resolved, scene_obj, normalized, tx_id
        )
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message)
    actor = {"id": normalized["caller"]["id"], "role": normalized["caller"]["role"]}
    token = _AUTH.set({"trusted": normalized, "plan": plan})
    try:
        outcome = _COORDINATOR.submit(
            actor,
            plan,
            lambda: _run_guarded(
                op, value, normalized, scene_obj, plan, refs, scope, tx_id, bake_mesh_id
            ),
            wait_ms=0,
        )
    finally:
        _AUTH.reset(token)
    if isinstance(outcome, dict) and outcome.get("ok") is True:
        return outcome
    if isinstance(outcome, dict) and isinstance(outcome.get("failure"), dict):
        return _failure_payload(
            outcome,
            fallback_code="modeling_recovery_required",
            fallback_recovery="needs_recovery",
            fallback_scene_changed=True,
        )
    return _rejected("modeling_recovery_required", "guarded write returned an invalid result")
