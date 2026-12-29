# -*- coding: utf-8 -*-
"""Guarded orchestration for the trusted formal modeling_join_world_space write.

Validates the closed join schema (ordered distinct targets of at least two,
explicit consume_sources=true, persistence=bake, optional name; no owner),
requires an exclusive trusted scope, derives a real WritePlan, runs under the
shared guarded-write coordinator with a scoped checkpoint, verifies the real
post-write state and real evaluated observation, and compensates or marks
resources as needing recovery when verification or execution fails. Importing
this module does not import bpy.
"""

from .. import observe, recovery, resources
from ..immediate import join as join_kernel
from . import guarded_write

JOIN_WORLD_SPACE = join_kernel.JOIN_WORLD_SPACE
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_SCENE_CHANGED = (True, False, "unknown")


def _detail(value):
    if value is None:
        return None
    text = str(value).strip()
    return text[:300] if text else None


def _rejected(code, detail=None):
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "op": JOIN_WORLD_SPACE,
        "targets": [],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {"code": code, "scene_changed": False, "recovery": "rejected_before_write"},
    }
    text = _detail(detail)
    if text:
        result["detail"] = text
    return result


def _failure_payload(
    payload,
    *,
    fallback_code="modeling_recovery_required",
    fallback_recovery="needs_recovery",
    fallback_scene_changed=True,
    detail=None,
):
    out = dict(payload) if isinstance(payload, dict) else {}
    out["ok"] = False
    out["committed"] = False
    out.setdefault("complete", False)
    out.setdefault("op", JOIN_WORLD_SPACE)
    for key in ("targets", "affected", "observations", "artifacts"):
        if not isinstance(out.get(key), list):
            out[key] = []
    out.setdefault("persistence", None)
    failure = out.get("failure") if isinstance(out.get("failure"), dict) else {}
    code = failure.get("code")
    if not isinstance(code, str) or not code.strip():
        code = fallback_code
    scene_changed = failure.get("scene_changed")
    if scene_changed not in _SCENE_CHANGED:
        scene_changed = fallback_scene_changed
    recovery_state = failure.get("recovery")
    if recovery_state not in _RECOVERY_STATES:
        recovery_state = fallback_recovery
    out["failure"] = {"code": code, "scene_changed": scene_changed, "recovery": recovery_state}
    text = _detail(detail)
    if text and "detail" not in out:
        out["detail"] = text
    return out


def _health_check(refs, scene):
    for ref in refs:
        try:
            recovery.assert_resource_writable(ref, scene=scene)
            resources.resolve(ref, scene=scene, check_revision=True)
        except resources.ModelingError as error:
            return error.code, error.message
        except Exception as error:
            return "unsupported", str(error)
    return None


def _prepare_join(params, scene):
    for ref in params["targets"]:
        recovery.assert_resource_writable(ref, scene=scene)
    resolved = join_kernel.precheck_targets(params, scene)
    mesh_refs = join_kernel.target_mesh_refs(resolved, scene)
    refs = []
    for item, mesh_ref in zip(resolved, mesh_refs):
        refs.append(item.ref)
        refs.append(mesh_ref)
    health_error = _health_check(refs, scene)
    if health_error is not None:
        raise resources.ModelingError(health_error[0], health_error[1])
    merged = join_kernel.merge_geometry(scene, resolved)
    return resolved, refs, merged


def _compensate(tx, *, detail=None, recorded=False):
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
        detail=detail,
    )


def _record_and_verify(tx, outcome, plan, scene):
    try:
        post = tx.record_post_write()
    except Exception as error:
        return _compensate(tx, detail=error, recorded=True)
    entries = post.get("resources") if isinstance(post, dict) else None
    if not isinstance(entries, list) or not entries:
        return _compensate(tx, detail="checkpoint post state is missing", recorded=True)
    base_ref = outcome["base_ref"]
    base_id = base_ref["id"]
    deletes = set(plan.get("deletes") or [])
    expected_digest = None
    for entry in entries:
        ref = entry.get("ref") if isinstance(entry, dict) else None
        if not isinstance(ref, dict) or not isinstance(ref.get("id"), str):
            return _compensate(tx, detail="checkpoint entry is malformed", recorded=True)
        resource_id = ref["id"]
        status = entry.get("post_status", "live")
        if resource_id == base_id:
            if status != "live" or entry.get("post_ref") != base_ref:
                return _compensate(tx, detail="base post ref does not match commit", recorded=True)
            expected_digest = entry.get("post_digest")
        elif resource_id in deletes:
            if status != "missing":
                return _compensate(tx, detail="consumed resource is still live", recorded=True)
        else:
            return _compensate(tx, detail="checkpoint contains an unexpected resource", recorded=True)
    expected = {}
    if isinstance(expected_digest, str) and expected_digest:
        expected[base_id] = expected_digest
    try:
        verified = tx.verify_commit({base_id: base_ref}, expected_digests=expected)
    except Exception as error:
        return _compensate(tx, detail=error, recorded=True)
    if isinstance(verified, dict) and verified.get("ok") is True:
        return None
    return _failure_payload(
        verified,
        fallback_code="modeling_recovery_required",
        fallback_recovery="needs_recovery",
        fallback_scene_changed=True,
    )


def _observe_result(outcome, scene):
    base_ref = outcome["base_ref"]
    raw = observe.observe(base_ref, "evaluated", scene=scene)
    return join_kernel.operator_observation(raw, base_ref)


def _success_receipt(params, plan, outcome, operator_observation):
    base_ref = outcome["base_ref"]
    consumed_refs = [dict(entry["ref"]) for entry in outcome["consumed"]]
    base_ob = outcome["base_ob"]
    owner_tag = base_ob.get("dsh.owner")
    requested = [dict(ref) for ref in params["targets"]]
    return {
        "ok": True,
        "committed": True,
        "complete": True,
        "op": JOIN_WORLD_SPACE,
        "targets": requested,
        "affected": [dict(base_ref)] + consumed_refs,
        "persistence": join_kernel.PERSISTENCE,
        "observations": [operator_observation],
        "artifacts": join_kernel.observation_artifact(operator_observation),
        "failure": None,
        "intent": plan["intent"],
        "plan": plan,
        "joined": {
            "base": dict(base_ref),
            "mesh": dict(outcome["mesh_ref"]),
            "consumed": consumed_refs,
            "consumed_meshes": [
                dict(entry["mesh_ref"]) if entry["mesh_ref"] is not None else None
                for entry in outcome["consumed"]
            ],
            "name": base_ob.name,
            "owner": owner_tag if isinstance(owner_tag, str) and owner_tag else None,
            "materials": list(outcome["material_names"]),
            "world_space": True,
            "sources": [dict(source) for source in outcome["sources"]],
        },
    }


def _run_guarded(op, params, plan, trusted, scene):
    try:
        resolved, refs, merged = _prepare_join(params, scene)
    except resources.ModelingError as error:
        return _rejected(error.code, error.message)
    except Exception as error:
        return _rejected("unsupported", error)
    tx_id = resources.new_resource_id()
    scope = {"actor_id": trusted["caller"]["id"], "task_id": tx_id, "resources": [ref["id"] for ref in refs]}
    try:
        tx = recovery.begin_scoped_transaction(scope, refs, scene=scene, transaction_id=tx_id)
    except resources.ModelingError as error:
        if merged.get("bm") is not None:
            merged["bm"].free()
        return _rejected(error.code, error.message)
    except Exception as error:
        if merged.get("bm") is not None:
            merged["bm"].free()
        return _rejected("unsupported", error)
    state = {"mutated": False}
    try:
        outcome = join_kernel.apply_join(scene, resolved, params, merged, state)
    except Exception as error:
        if merged.get("bm") is not None:
            merged["bm"].free()
            merged["bm"] = None
        if state["mutated"]:
            return _compensate(tx, detail=error)
        try:
            tx.abort_before_write()
        except Exception:
            pass
        code = error.code if isinstance(error, resources.ModelingError) else "unsupported"
        return _rejected(code, _detail(error))
    try:
        operator_observation = _observe_result(outcome, scene)
    except Exception as error:
        return _compensate(tx, detail=error)
    verified_failure = _record_and_verify(tx, outcome, plan, scene)
    if verified_failure is not None:
        return verified_failure
    return _success_receipt(params, plan, outcome, operator_observation)


def execute(op, value, trusted, *, scene=None):
    """Guard one trusted world-space join through coordinator, checkpoint and recovery."""
    if op != JOIN_WORLD_SPACE:
        return _rejected("unsupported", "write plan requires the world-space join action")
    normalized, error = guarded_write.validate_trusted_context(trusted)
    if error is not None:
        return _rejected(error[0], error[1])
    try:
        params = join_kernel.validate_join_args(value)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message)
    try:
        scene_obj = resources._scene(scene)
    except Exception:
        return _rejected("unsupported", "Blender scene is unavailable")
    try:
        for ref in params["targets"]:
            recovery.assert_resource_writable(ref, scene=scene_obj)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message)
    context = {
        "caller": normalized["caller"],
        "session": normalized["session"],
        "scope": normalized["scope"],
    }
    try:
        plan = join_kernel.build_write_plan(value, context, scene=scene_obj)
    except resources.ModelingError as failure:
        return _rejected(failure.code, failure.message)
    except Exception as failure:
        return _rejected("unsupported", failure)
    if (
        not isinstance(plan, dict)
        or plan.get("verb") != op
        or plan.get("validated") is not True
        or plan.get("exclusive_scope") is not True
        or plan.get("scope") != {"kind": "exclusive"}
    ):
        return _rejected("invalid_params", "write plan does not match the world-space join action")
    actor = {"id": normalized["caller"]["id"], "role": normalized["caller"]["role"]}
    try:
        outcome = guarded_write.submit_coordinated(
            actor,
            plan,
            normalized,
            lambda: _run_guarded(op, params, plan, normalized, scene_obj),
        )
    except Exception as error:
        return _failure_payload(None, fallback_scene_changed="unknown", detail=error)
    if isinstance(outcome, dict) and outcome.get("ok") is True:
        return outcome
    if isinstance(outcome, dict) and isinstance(outcome.get("failure"), dict):
        return _failure_payload(
            outcome,
            fallback_code="modeling_recovery_required",
            fallback_recovery="needs_recovery",
            fallback_scene_changed=True,
        )
    return _failure_payload(None, fallback_scene_changed="unknown")
