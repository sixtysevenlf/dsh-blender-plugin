# -*- coding: utf-8 -*-
"""Guarded orchestration for trusted geometry nodes writes.

The guard re-validates the trusted exclusive Gateway context and closed action
arguments, derives the real WritePlan from live resources and committed
dependencies, shares the kernel resource coordinator lock, captures a scoped local
checkpoint and executes the fixed geometry nodes handler once inside that protected
callback. Committed state is verified from real resource identities, revisions and
digests; partial-write exceptions are compensated or flagged as needing recovery.
Importing this module does not import bpy.
"""

from .. import intents, recovery, resources, writesets

GN_WRITE_ACTIONS = intents.GN_WRITE_ACTIONS
GN_GRAPH_ACTIONS = intents.GN_GRAPH_ACTIONS
GN_CREATE = intents.GN_CREATE
GN_ATTACH = intents.GN_ATTACH
GN_VALUE = intents.GN_VALUE
_PLAN_VERBS = {
    **{op: "gn_graph_write" for op in GN_GRAPH_ACTIONS},
    GN_CREATE: "gn_create",
    GN_ATTACH: "gn_attach",
    GN_VALUE: "gn_instance_write",
}
_RECOVERY_STATES = ("rejected_before_write", "compensated", "needs_recovery")
_OWNED_KEYS = frozenset(
    ("ok", "committed", "complete", "targets", "affected", "persistence", "observations", "artifacts", "failure", "detail")
)


def _load_actions():
    from . import actions as gn_actions
    return gn_actions


def _load_guarded_write():
    from ..actions import guarded_write
    return guarded_write


def _detail(value):
    if value is None:
        return None
    text = str(value).strip()
    if not text:
        return None
    return text[:300]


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
    out["failure"] = {"code": code, "scene_changed": scene_changed, "recovery": recovery_state}
    return out


def _safe_code(code):
    if isinstance(code, str) and code.strip():
        return code
    return "modeling_recovery_required"


def _domain_failure(domain):
    code = None
    detail = None
    if isinstance(domain, dict):
        failure = domain.get("failure") if isinstance(domain.get("failure"), dict) else {}
        code = failure.get("code") or domain.get("code")
        detail = domain.get("detail")
    return _safe_code(code), detail if isinstance(detail, str) else None


def _plan_matches(op, params, plan):
    if not isinstance(plan, dict):
        return False
    expected_verb = _PLAN_VERBS.get(op)
    if plan.get("verb") != expected_verb:
        return False
    intent = plan.get("intent")
    if not isinstance(intent, dict) or intent.get("verb") != expected_verb:
        return False
    targets = intent.get("targets") if isinstance(intent.get("targets"), list) else []
    target_ids = [item.get("id") for item in targets if isinstance(item, dict)]
    parameters = intent.get("parameters") if isinstance(intent.get("parameters"), dict) else {}
    if op in GN_GRAPH_ACTIONS:
        return (
            target_ids == [params["target"]["id"]]
            and parameters.get("operation") == op
            and parameters.get("shared") is (params.get("shared") is True)
            and (op != intents.GN_PROPERTY or all(parameters.get(k) == params[k] for k in ("node", "property", "choice")))
        )
    if op == GN_VALUE:
        return (
            len(target_ids) == 2
            and target_ids[0] == params["target"]["id"]
            and parameters.get("identifier") == params["identifier"]
        )
    if op == GN_CREATE:
        return target_ids == [params["target"]["id"]]
    if op == GN_ATTACH:
        return target_ids == [params["target"]["id"], params["tree"]["id"]]
    return False


def _add_ref(bucket, seen, candidate):
    validated = resources.validate_ref(candidate)
    if validated["id"] in seen:
        return
    seen[validated["id"]] = validated
    bucket.append(validated)


def _add_object_owned(object_ref, scene, add):
    resolved = resources.resolve(object_ref, scene=scene, check_revision=True)
    add(resolved.ref)
    for record in resources._read_modifier_map(resolved.block).values():
        try:
            add(resources.validate_ref(record))
        except resources.ModelingError:
            continue


def _graph_write_refs(op, params, plan, scene, add, info):
    tree_resolved = resources.resolve(params["target"], scene=scene, check_revision=True)
    add(tree_resolved.ref)
    from . import graph as gn_graph

    users = gn_graph.users_of_tree(tree_resolved.block, scene)
    if len(users) > 1 and params.get("shared") is not True:
        raise resources.ModelingError(
            "scope_forbidden",
            "shared node tree write requires an explicit shared scope",
            {
                "reason": "shared_scope_required",
                "tree_id": tree_resolved.ref["id"],
                "operation": op,
                "users": [user.get("object_name") for user in users],
            },
        )
    user_ids = set()
    for user in users:
        object_ref = user.get("object_ref")
        if not isinstance(object_ref, dict):
            continue
        _add_object_owned(object_ref, scene, add)
        user_ids.add(object_ref["id"])
        modifier_ref = user.get("modifier_ref")
        if isinstance(modifier_ref, dict):
            add(modifier_ref)
            user_ids.add(modifier_ref["id"])
    if user_ids != set(plan.get("affected") or []):
        raise resources.ModelingError("modeling_revision_conflict", "node tree users changed while planning")
    info["primary"] = [tree_resolved.ref["id"]]
    info["tree_id"] = tree_resolved.ref["id"]


def _value_write_refs(params, plan, scene, add, extra_health, info):
    target_resolved = resources.resolve(params["target"], scene=scene, check_revision=True)
    tree_resolved = resources.resolve(params["tree"], scene=scene, check_revision=True)
    _add_object_owned(target_resolved.ref, scene, add)
    modifier = writesets.gn_instance_modifier(target_resolved.block, tree_resolved.block)
    if modifier is None:
        raise resources.ModelingError(
            "modeling_resource_missing",
            "object has no modifier instance of this graph",
            {"reason": "missing_instance", "object_name": getattr(target_resolved.block, "name", ""), "tree_id": tree_resolved.ref["id"]},
        )
    modifier_ref = resources.current_ref(modifier, "modifier", scene=scene, owner=target_resolved.block)
    add(modifier_ref)
    extra_health.append(tree_resolved.ref)
    expected_ids = {target_resolved.ref["id"], modifier_ref["id"]}
    if not expected_ids.issubset(set(plan.get("writes") or [])):
        raise resources.ModelingError("invalid_params", "instance write plan does not match the live instance")
    info["primary"] = [modifier_ref["id"]]
    info["modifier_id"] = modifier_ref["id"]
    info["object_id"] = target_resolved.ref["id"]
    info["tree_id"] = tree_resolved.ref["id"]


def _create_or_attach_refs(op, params, scene, add, info):
    target_resolved = resources.resolve(params["target"], scene=scene, check_revision=True)
    _add_object_owned(target_resolved.ref, scene, add)
    mapping = resources._read_modifier_map(target_resolved.block)
    info["pre_modifier_ids"] = sorted(
        record["id"] for record in mapping.values() if isinstance(record, dict) and isinstance(record.get("id"), str)
    )
    info["object_id"] = target_resolved.ref["id"]
    info["primary"] = [target_resolved.ref["id"]]
    if op == GN_ATTACH:
        tree_resolved = resources.resolve(params["tree"], scene=scene, check_revision=True)
        add(tree_resolved.ref)
        info["tree_id"] = tree_resolved.ref["id"]


def _require_planned_refs(plan, seen):
    required_ids = (
        set(plan.get("writes") or [])
        | set(plan.get("consumes") or [])
        | set(plan.get("deletes") or [])
        | set(plan.get("affected") or [])
    )
    missing = sorted(required_ids - set(seen))
    if missing:
        raise resources.ModelingError(
            "invalid_params", "write plan resources are missing from the checkpoint set", {"missing": missing}
        )


def _build_refs(op, params, plan, scene):
    checkpoint_refs = []
    seen = {}
    extra_health = []
    info = {"pre_modifier_ids": [], "primary": [], "created_refs": []}

    def add(candidate):
        _add_ref(checkpoint_refs, seen, candidate)

    if op in GN_GRAPH_ACTIONS:
        _graph_write_refs(op, params, plan, scene, add, info)
    elif op == GN_VALUE:
        _value_write_refs(params, plan, scene, add, extra_health, info)
    elif op in (GN_CREATE, GN_ATTACH):
        _create_or_attach_refs(op, params, scene, add, info)
    else:
        raise resources.ModelingError("invalid_params", "unsupported geometry nodes write action", {"op": op})
    _require_planned_refs(plan, seen)
    health_refs = []
    health_seen = {}
    for ref in checkpoint_refs + extra_health:
        _add_ref(health_refs, health_seen, ref)
    return checkpoint_refs, health_refs, info


def _check_health(refs, scene):
    resolved = {}
    for ref in refs:
        try:
            recovery.assert_resource_writable(ref, scene=scene)
            resolved[ref["id"]] = resources.resolve(ref, scene=scene, check_revision=True)
        except resources.ModelingError as error:
            return None, (error.code, error.message)
        except Exception as error:
            return None, ("unsupported", str(error))
    return resolved, None


def _entry_revision_advanced(entry):
    if not isinstance(entry, dict) or entry.get("post_status", "live") != "live":
        return False
    ref = entry.get("ref")
    post_ref = entry.get("post_ref")
    if not isinstance(ref, dict) or not isinstance(post_ref, dict):
        return False
    revision = post_ref.get("revision")
    return (
        isinstance(revision, int)
        and not isinstance(revision, bool)
        and isinstance(ref.get("revision"), int)
        and revision > ref["revision"]
    )


def _post_changed(post):
    entries = post.get("resources") if isinstance(post, dict) else None
    if not isinstance(entries, list) or not entries:
        return True
    for entry in entries:
        if not isinstance(entry, dict):
            return True
        if entry.get("post_status", "live") != "live":
            return True
        if entry.get("post_ref") != entry.get("ref"):
            return True
        if entry.get("post_digest") != entry.get("digest"):
            return True
    return False


def _discover_created(op, params, info, by_id, scene):
    object_id = params["target"]["id"]
    entry = by_id.get(object_id)
    if not isinstance(entry, dict) or entry.get("post_status", "live") != "live":
        return "target object post state is missing"
    try:
        resolved = resources.resolve(entry.get("post_ref"), scene=scene, check_revision=False)
    except resources.ModelingError:
        return "target object cannot be resolved after write"
    mapping = resources._read_modifier_map(resolved.block)
    pre_ids = set(info.get("pre_modifier_ids") or [])
    created_modifiers = []
    created_tree = None
    tree_id = params.get("tree", {}).get("id") if op == GN_ATTACH else None
    for record in mapping.values():
        if not isinstance(record, dict) or record.get("id") in pre_ids:
            continue
        try:
            modifier_ref = resources.validate_ref(record)
            modifier = resources.resolve(modifier_ref, scene=scene, check_revision=False).block
        except resources.ModelingError:
            return "created modifier cannot be resolved"
        if getattr(modifier, "type", None) != "NODES":
            continue
        node_group = getattr(modifier, "node_group", None)
        if node_group is None:
            continue
        try:
            node_tree_ref = resources.current_ref(node_group, "node_tree", scene=scene)
        except resources.ModelingError:
            return "created modifier graph is not managed"
        if op == GN_ATTACH and node_tree_ref["id"] != tree_id:
            continue
        if op == GN_CREATE:
            created_tree = node_tree_ref
        created_modifiers.append(modifier_ref)
    if op == GN_CREATE:
        if not created_modifiers or created_tree is None:
            return "private graph was not created"
        info["created_refs"] = [created_tree] + created_modifiers
    else:
        if not created_modifiers:
            return "graph instance was not attached"
        info["created_refs"] = created_modifiers
    return None


def _progress_problem(op, params, plan, info, post, scene):
    entries = post.get("resources") if isinstance(post, dict) else None
    if not isinstance(entries, list) or not entries:
        return "post state is unavailable"
    by_id = {}
    for entry in entries:
        if isinstance(entry, dict) and isinstance(entry.get("ref"), dict):
            by_id[entry["ref"].get("id")] = entry
    for resource_id in info.get("primary") or []:
        if not _entry_revision_advanced(by_id.get(resource_id)):
            return "primary resource revision did not advance"
    for resource_id in plan.get("writes") or []:
        entry = by_id.get(resource_id)
        if entry is None or entry.get("post_status", "live") != "live":
            return "written resource is missing from post state"
    if op in (GN_CREATE, GN_ATTACH):
        return _discover_created(op, params, info, by_id, scene)
    return None


def _committed_from_entries(entries):
    committed = {}
    expected = {}
    post_refs = {}
    for entry in entries:
        if not isinstance(entry, dict):
            return None, None, None
        ref = entry.get("ref")
        if not isinstance(ref, dict) or not isinstance(ref.get("id"), str):
            return None, None, None
        if entry.get("post_status", "live") == "missing":
            continue
        try:
            post_ref = resources.validate_ref(entry.get("post_ref"))
        except resources.ModelingError:
            return None, None, None
        if post_ref["id"] != ref["id"]:
            return None, None, None
        committed[ref["id"]] = post_ref
        post_refs[ref["id"]] = post_ref
        digest = entry.get("post_digest")
        if isinstance(digest, str) and digest:
            expected[ref["id"]] = digest
    return committed, expected, post_refs


def _target_refs(op, params):
    if op in GN_GRAPH_ACTIONS or op == GN_CREATE:
        return [dict(params["target"])]
    if op in (GN_ATTACH, GN_VALUE):
        return [dict(params["target"]), dict(params["tree"])]
    return []


def _success_result(op, params, plan, post_refs, info, domain):
    targets = _target_refs(op, params)
    affected = []
    seen = set()
    for resource_id in list(plan.get("writes") or []) + list(plan.get("affected") or []):
        ref = post_refs.get(resource_id)
        if ref is not None and resource_id not in seen:
            seen.add(resource_id)
            affected.append(dict(ref))
    for candidate in info.get("created_refs") or []:
        try:
            validated = resources.validate_ref(candidate)
        except resources.ModelingError:
            continue
        if validated["id"] not in seen:
            seen.add(validated["id"])
            affected.append(validated)
    observations = domain.get("observations") if isinstance(domain.get("observations"), list) else []
    artifacts = domain.get("artifacts") if isinstance(domain.get("artifacts"), list) else []
    result = {}
    for key, value in domain.items():
        if key in _OWNED_KEYS:
            continue
        result[key] = value
    result.update(
        {
            "ok": True,
            "committed": True,
            "complete": True,
            "targets": targets,
            "affected": affected,
            "persistence": None,
            "observations": observations,
            "artifacts": artifacts,
            "failure": None,
        }
    )
    return result


def _compensate(tx, detail=None, *, recorded=False):
    if not recorded:
        try:
            tx.record_post_write()
        except Exception:
            pass
    try:
        outcome = tx.compensate(failure_code="modeling_recovery_required")
    except Exception:
        outcome = None
    out = _failure_payload(
        outcome,
        fallback_code="modeling_recovery_required",
        fallback_recovery="needs_recovery",
        fallback_scene_changed=True,
    )
    text = _detail(detail)
    if text and "detail" not in out:
        out["detail"] = text
    return out


def _handle_failure(tx, code, detail, diagnostic=None):
    failure_code = _safe_code(code)
    try:
        post = tx.record_post_write()
    except Exception:
        return _compensate(tx, detail)
    if not _post_changed(post):
        try:
            tx.release()
        except Exception:
            diagnostic = None
        payload = {
            "ok": False,
            "failure": {"code": failure_code, "scene_changed": False, "recovery": "rejected_before_write"},
        }
        text = _detail(detail)
        if text:
            payload["detail"] = text
        if diagnostic is not None:
            try:
                evidence = diagnostic(post)
            except Exception:
                evidence = None
            if evidence:
                payload["gn"] = evidence
        return _failure_payload(
            payload,
            fallback_code=failure_code,
            fallback_recovery="rejected_before_write",
            fallback_scene_changed=False,
        )
    return _compensate(tx, detail, recorded=True)


def _run_guarded(op, value, params, scene, plan, refs, scope, tx_id, info, actions_module):
    try:
        tx = recovery.begin_scoped_transaction(scope, refs, scene=scene, transaction_id=tx_id)
    except resources.ModelingError as error:
        return _rejected(error.code, error.message)
    except Exception as error:
        return _rejected("unsupported", error)
    try:
        domain = actions_module.apply_write(op, value, scene=scene)
    except resources.ModelingError as error:
        return _handle_failure(tx, error.code, error.message)
    except Exception as error:
        return _handle_failure(tx, "modeling_recovery_required", error)
    if not isinstance(domain, dict):
        return _handle_failure(tx, "unsupported", "geometry nodes handler returned an invalid result")
    if domain.get("ok") is False:
        code, detail = _domain_failure(domain)
        if code in ("input_is_linked", "out_of_range") or (op == intents.GN_CONNECT and code == "invalid_params"):
            from .action_results import rejection_evidence

            return _handle_failure(tx, code, detail, lambda post: rejection_evidence(op, params, domain, post, scene))
        return _handle_failure(tx, code, detail)
    try:
        post = tx.record_post_write()
    except Exception:
        return _compensate(tx)
    problem = _progress_problem(op, params, plan, info, post, scene)
    if problem is not None:
        return _compensate(tx, problem, recorded=True)
    entries = post.get("resources") if isinstance(post, dict) else None
    if not isinstance(entries, list) or not entries:
        return _compensate(tx, "post state is unavailable", recorded=True)
    committed, expected, post_refs = _committed_from_entries(entries)
    if committed is None:
        return _compensate(tx, "post state is malformed", recorded=True)
    try:
        verified = tx.verify_commit(committed, expected_digests=expected)
    except Exception:
        verified = None
    if isinstance(verified, dict) and verified.get("ok") is True:
        return _success_result(op, params, plan, post_refs, info, domain)
    if not isinstance(verified, dict):
        verified = {
            "ok": False,
            "failure": {"code": "modeling_recovery_required", "scene_changed": True, "recovery": "needs_recovery"},
        }
    return _failure_payload(
        verified,
        fallback_code="modeling_recovery_required",
        fallback_recovery="needs_recovery",
        fallback_scene_changed=True,
    )


def _load_action_runtime(op, value, trusted):
    if not isinstance(op, str) or op not in GN_WRITE_ACTIONS:
        return None, _rejected("invalid_params", "write plan requires a geometry nodes write action")
    try:
        guarded_write = _load_guarded_write()
    except Exception:
        return None, _rejected("unsupported", "guarded write runtime is unavailable")
    normalized, error = guarded_write.validate_trusted_context(trusted)
    if error is not None:
        return None, _rejected(error[0], error[1])
    if not isinstance(value, dict):
        return None, _rejected("invalid_params", "modeling input must be an object")
    try:
        actions_module = _load_actions()
    except Exception:
        return None, _rejected("unsupported", "geometry nodes actions are unavailable")
    validator = getattr(actions_module, "validate", None)
    applier = getattr(actions_module, "apply_write", None)
    if not callable(validator) or not callable(applier):
        return None, _rejected("unsupported", "geometry nodes actions are unavailable")
    try:
        validator(op, value)
    except resources.ModelingError as failure:
        return None, _rejected(failure.code, failure.message)
    except Exception:
        return None, _rejected("unsupported", "geometry nodes action validation failed")
    try:
        params = intents.validate_gn_action_args(op, value)
    except resources.ModelingError as failure:
        return None, _rejected(failure.code, failure.message)
    return {
        "guarded_write": guarded_write,
        "actions_module": actions_module,
        "normalized": normalized,
        "params": params,
    }, None


def _prepare_write(op, value, runtime, scene):
    try:
        scene_obj = resources._scene(scene)
    except Exception:
        return None, _rejected("unsupported", "Blender scene is unavailable")
    try:
        plan = writesets.derive_write_plan(op, value, scene=scene_obj)
        plan = writesets.validate_write_plan(plan)
    except resources.ModelingError as failure:
        return None, _rejected(failure.code, failure.message)
    except Exception as failure:
        return None, _rejected("unsupported", failure)
    if not _plan_matches(op, runtime["params"], plan):
        return None, _rejected("invalid_params", "write plan does not match the geometry nodes action")
    try:
        checkpoint_refs, health_refs, info = _build_refs(op, runtime["params"], plan, scene_obj)
    except resources.ModelingError as failure:
        return None, _rejected(failure.code, failure.message)
    resolved, health_error = _check_health(health_refs, scene_obj)
    if health_error is not None:
        return None, _rejected(health_error[0], health_error[1])
    if not checkpoint_refs or not isinstance(resolved, dict):
        return None, _rejected("invalid_params", "write plan has no checkpointable resources")
    tx_id = resources.new_resource_id()
    scope = {
        "actor_id": runtime["normalized"]["caller"]["id"],
        "task_id": tx_id,
        "resources": [ref["id"] for ref in checkpoint_refs],
    }
    return {
        "scene": scene_obj,
        "plan": plan,
        "refs": checkpoint_refs,
        "info": info,
        "scope": scope,
        "tx_id": tx_id,
    }, None


def execute_write(op, value, trusted, *, scene=None):
    """Guard one trusted geometry nodes write with plan, coordination, checkpoint and recovery."""
    runtime, failure = _load_action_runtime(op, value, trusted)
    if failure is not None:
        return failure
    prepared, failure = _prepare_write(op, value, runtime, scene)
    if failure is not None:
        return failure
    normalized = runtime["normalized"]
    actor = {"id": normalized["caller"]["id"], "role": normalized["caller"]["role"]}
    try:
        outcome = runtime["guarded_write"].submit_coordinated(
            actor,
            prepared["plan"],
            normalized,
            lambda: _run_guarded(
                op,
                value,
                runtime["params"],
                prepared["scene"],
                prepared["plan"],
                prepared["refs"],
                prepared["scope"],
                prepared["tx_id"],
                prepared["info"],
                runtime["actions_module"],
            ),
        )
    except Exception:
        return _failure_payload(None, fallback_scene_changed="unknown")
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
