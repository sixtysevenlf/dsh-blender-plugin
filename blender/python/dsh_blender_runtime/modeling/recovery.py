# -*- coding: utf-8 -*-
"""Scoped recovery transactions, persistent taint state and evidence invalidation linkage.

The kernel executes writes serially below Gateway authorization. This module owns the
second-layer actor/task resource scope, persists unresolved recovery state in the scene
so save/reopen still blocks failed resources, refuses blind overwrite after legal
advances, and exposes explicit recovery/evidence verification gates.
"""

import json
import uuid

from . import checkpoint, dependencies, resources

RECOVERY_NAMESPACE = "dsh_modeling_recovery"
RECOVERY_VERSION = 1
RESOLUTION_MODES = ("compensated", "rebound", "reevidenced")


def failure_result(code, recovery_state, *, scene_changed=None, details=None, conflicts=None):
    """Expose the frozen failure triple mapping for recovery callers."""
    return checkpoint.failure_result(
        code,
        recovery_state,
        scene_changed=scene_changed,
        details=details,
        conflicts=conflicts,
    )


def evaluate_compensation(record, current_states, *, scope):
    """Pure compensation policy used by unit tests and the real scene path."""
    return checkpoint.evaluate_compensation_policy(record, current_states, scope)


def _normalize_committed_refs(committed_refs, record):
    if isinstance(committed_refs, dict):
        raw = committed_refs
    elif isinstance(committed_refs, (list, tuple)):
        raw = {}
        for item in committed_refs:
            ref = resources.validate_ref(item)
            raw[ref["id"]] = ref
    else:
        raise resources.ModelingError("invalid_params", "committed refs must be a mapping or list")
    normalized = {}
    order = record.get("order") or sorted(record.get("entries", {}))
    entries = record.get("entries") if isinstance(record.get("entries"), dict) else {}
    for resource_id in order:
        entry = entries.get(resource_id) if isinstance(entries, dict) else None
        if isinstance(entry, dict) and entry.get("post_status") == "missing":
            continue
        if resource_id not in raw:
            raise resources.ModelingError(
                "invalid_params", "missing committed ref for checkpoint resource", {"id": resource_id}
            )
        normalized[resource_id] = resources.validate_ref(raw[resource_id])
    return normalized


def _conflict(resource_id, reason, expected, actual):
    return {"resource_id": resource_id, "reason": reason, "expected": expected, "actual": actual}


def _dependency_conflict(vector, committed, resource_id):
    if not isinstance(vector, dict):
        return _conflict(resource_id, "dependency_mismatch", "vector", type(vector).__name__)
    root = vector.get(resource_id)
    expected = committed[resource_id]
    if not isinstance(root, dict):
        return _conflict(resource_id, "dependency_mismatch", expected, None)
    if (
        root.get("status", "live") != "live"
        or root.get("kind") != expected["kind"]
        or root.get("generation") != expected["generation"]
        or root.get("revision") != expected["revision"]
    ):
        return _conflict(resource_id, "dependency_mismatch", expected, root)
    for other_id, meta in vector.items():
        other_ref = committed.get(other_id)
        if other_ref is None:
            continue
        if (
            not isinstance(meta, dict)
            or meta.get("status", "live") != "live"
            or meta.get("kind") != other_ref["kind"]
            or meta.get("generation") != other_ref["generation"]
            or meta.get("revision") != other_ref["revision"]
        ):
            return _conflict(resource_id, "dependency_mismatch", other_ref, meta)
    return None


def _commit_entry_conflict(resource_id, pre_ref, current, expected, observed, deps, committed):
    if (
        current["id"] != pre_ref["id"]
        or current["kind"] != pre_ref["kind"]
        or current["generation"] != pre_ref["generation"]
    ):
        return _conflict(resource_id, "identity_changed", pre_ref, current)
    if current["revision"] < pre_ref["revision"]:
        return _conflict(resource_id, "revision_regressed", pre_ref, current)
    if resource_id in expected:
        actual_digest = observed.get(resource_id)
        if actual_digest is None:
            return _conflict(resource_id, "digest_missing", expected[resource_id], None)
        if actual_digest != expected[resource_id]:
            return _conflict(resource_id, "digest_changed", expected[resource_id], actual_digest)
    if resource_id in deps:
        return _dependency_conflict(deps[resource_id], committed, resource_id)
    return None


def verify_commit_state(
    record,
    committed_refs,
    *,
    scope,
    expected_digests=None,
    observed_digests=None,
    dependencies_by_id=None,
):
    """Pure post-commit verification over identity, revision, digest and dependency facts."""
    normalized_scope = checkpoint.normalize_scope(scope)
    if record.get("actor_id") != normalized_scope.actor_id or record.get("task_id") != normalized_scope.task_id:
        raise resources.ModelingError("scope_forbidden", "checkpoint belongs to another actor or task")
    record_ids = set(record.get("resource_ids") or [])
    if not record_ids.issubset(set(normalized_scope.resource_ids)):
        raise resources.ModelingError("scope_forbidden", "trusted scope does not cover checkpoint resources")
    committed = _normalize_committed_refs(committed_refs, record)
    expected = expected_digests if expected_digests is not None else {}
    observed = observed_digests if observed_digests is not None else {}
    deps = dependencies_by_id if dependencies_by_id is not None else {}
    if not isinstance(expected, dict) or not isinstance(observed, dict) or not isinstance(deps, dict):
        raise resources.ModelingError("invalid_params", "digest and dependency inputs must be mappings")
    conflicts = []
    order = record.get("order") or sorted(record.get("entries", {}))
    entries = record.get("entries") if isinstance(record.get("entries"), dict) else {}
    for resource_id in order:
        entry = entries.get(resource_id) if isinstance(entries, dict) else None
        if isinstance(entry, dict) and entry.get("post_status") == "missing":
            continue
        if resource_id not in committed:
            conflicts.append(_conflict(resource_id, "resource_missing", entry.get("ref") if isinstance(entry, dict) else None, None))
            continue
        conflict = _commit_entry_conflict(
            resource_id,
            record["entries"][resource_id]["ref"],
            committed[resource_id],
            expected,
            observed,
            deps,
            committed,
        )
        if conflict is not None:
            conflicts.append(conflict)
    if conflicts:
        return failure_result(
            "modeling_recovery_required",
            "needs_recovery",
            scene_changed=True,
            conflicts=conflicts,
        )
    return {
        "ok": True,
        "verified": True,
        "committed": True,
        "recovery": None,
        "conflicts": [],
        "refs": [committed[resource_id] for resource_id in order if resource_id in committed],
        "dependencies": deps,
    }


def verify_post_commit(
    checkpoint_id,
    scope,
    committed_refs,
    *,
    expected_digests=None,
    observed_digests=None,
    dependencies_by_id=None,
    scene=None,
):
    """Verify a committed scoped write against real live state and release its checkpoint."""
    normalized_scope, scene, record = checkpoint._visible_record(checkpoint_id, scope, scene)
    refs = _normalize_committed_refs(committed_refs, record)
    observed = dict(observed_digests) if isinstance(observed_digests, dict) else {}
    deps = dict(dependencies_by_id) if isinstance(dependencies_by_id, dict) else {}
    conflicts = []
    order = record.get("order") or sorted(record.get("entries", {}))
    entries = record.get("entries") if isinstance(record.get("entries"), dict) else {}
    for resource_id in order:
        entry = entries.get(resource_id) if isinstance(entries, dict) else None
        if isinstance(entry, dict) and entry.get("post_status") == "missing":
            try:
                resolved_missing = resources.resolve(entry["ref"], scene=scene, check_revision=False)
            except resources.ModelingError as error:
                if error.code == "modeling_resource_missing":
                    continue
                conflicts.append(_conflict(resource_id, "expected_missing", entry["ref"], None))
                continue
            conflicts.append(_conflict(resource_id, "expected_missing", entry["ref"], resolved_missing.ref))
            continue
        ref = refs.get(resource_id)
        if ref is None:
            conflicts.append(_conflict(resource_id, "resource_missing", entry.get("ref") if isinstance(entry, dict) else None, None))
            continue
        try:
            resolved = resources.resolve(ref, scene=scene, check_revision=True)
        except resources.ModelingError as error:
            reason = "revision_advanced" if error.code == "modeling_revision_conflict" else "resource_missing"
            conflicts.append(_conflict(resource_id, reason, ref, None))
            continue
        if resolved.ref != ref:
            conflicts.append(_conflict(resource_id, "identity_changed", ref, resolved.ref))
            continue
        if resource_id not in observed:
            observed[resource_id] = checkpoint.resource_digest(ref, scene=scene)
        if resource_id not in deps:
            deps[resource_id] = dependencies.dependency_vector(ref, scene=scene)
    if conflicts:
        checkpoint.mark_scoped_checkpoint(checkpoint_id, normalized_scope, checkpoint.NEEDS_RECOVERY, scene=scene)
        return failure_result(
            "modeling_recovery_required",
            "needs_recovery",
            scene_changed=True,
            conflicts=conflicts,
        )
    verified = verify_commit_state(
        record,
        refs,
        scope=normalized_scope,
        expected_digests=expected_digests,
        observed_digests=observed,
        dependencies_by_id=deps,
    )
    if not verified["ok"]:
        checkpoint.mark_scoped_checkpoint(checkpoint_id, normalized_scope, checkpoint.NEEDS_RECOVERY, scene=scene)
        return verified
    released = checkpoint.release_scoped_checkpoint(checkpoint_id, normalized_scope, scene=scene)
    verified["released"] = True
    verified["checkpoint_removed"] = True
    verified["dropped_backups"] = released["dropped_backups"]
    return verified


def _empty_state():
    return {"version": RECOVERY_VERSION, "checkpoints": {}, "taints": {}, "history": []}


def _load_state(scene):
    raw = scene.get(RECOVERY_NAMESPACE)
    if raw is None:
        return _empty_state()
    if not isinstance(raw, str) or not raw:
        raise resources.ModelingError("modeling_recovery_required", "persistent recovery state is corrupt")
    try:
        state = json.loads(raw)
    except (TypeError, ValueError) as error:
        raise resources.ModelingError("modeling_recovery_required", "persistent recovery state is corrupt") from error
    if not isinstance(state, dict) or state.get("version") != RECOVERY_VERSION:
        raise resources.ModelingError("modeling_recovery_required", "persistent recovery state has unsupported version")
    if (
        not isinstance(state.get("checkpoints"), dict)
        or not isinstance(state.get("taints"), dict)
        or not isinstance(state.get("history"), list)
    ):
        raise resources.ModelingError("modeling_recovery_required", "persistent recovery state is malformed")
    return state


def _save_state(scene, state):
    scene[RECOVERY_NAMESPACE] = json.dumps(state, sort_keys=True, separators=(",", ":"))


def _json_copy(value):
    return json.loads(json.dumps(value, sort_keys=True))


def _dependents_for_ref(ref, scene):
    found = set()
    try:
        validated = resources.validate_ref(ref)
        for dependent in dependencies.dependents_of(validated, scene=scene, recursive=True):
            found.add(dependent["id"])
    except resources.ModelingError:
        return found
    return found


def _pending(state, resource_id):
    """Keep the v1 resource entry at the top level and older unresolved failures alongside it."""
    if resource_id not in state["taints"]:
        return []
    entry = state["taints"][resource_id]
    if not isinstance(entry, dict):
        raise resources.ModelingError("modeling_recovery_required", "persistent taint is malformed")
    current = dict(entry)
    previous = current.pop("previous_pending", [])
    if not isinstance(previous, list) or not all(isinstance(item, dict) for item in previous):
        raise resources.ModelingError("modeling_recovery_required", "pending recovery records are malformed")
    return [current, *previous]


def _store_pending(state, resource_id, entries):
    if not entries:
        del state["taints"][resource_id]
        return
    current = dict(entries[0])
    if len(entries) > 1:
        current["previous_pending"] = entries[1:]
    state["taints"][resource_id] = current


def _all_pending(state):
    for resource_id in state["taints"]:
        yield from _pending(state, resource_id)


def _state_tainted_ids(state, scene):
    ids = set(state["taints"])
    for entry in _all_pending(state):
        for dependent_id in entry.get("dependents") or []:
            if isinstance(dependent_id, str):
                ids.add(dependent_id)
        ref = entry.get("ref")
        if isinstance(ref, dict):
            ids.update(_dependents_for_ref(ref, scene))
    return sorted(ids)


def _rehydrate_checkpoints(scene):
    state = _load_state(scene)
    pointer = checkpoint._scene_pointer(scene)
    changed = False
    for checkpoint_id, raw_record in list(state["checkpoints"].items()):
        if not isinstance(raw_record, dict):
            raise resources.ModelingError("modeling_recovery_required", "persistent checkpoint record is malformed")
        existing = checkpoint._SCOPED_CHECKPOINTS.get(checkpoint_id)
        record = _json_copy(existing if existing is not None else raw_record)
        record["scene_pointer"] = pointer
        checkpoint._SCOPED_CHECKPOINTS[checkpoint_id] = record
        tx_id = record.get("transaction_id")
        if isinstance(tx_id, str):
            checkpoint._TRANSACTION_INDEX[(pointer, tx_id)] = checkpoint_id
        if raw_record.get("scene_pointer") != pointer or existing is not None:
            state["checkpoints"][checkpoint_id] = _json_copy(record)
            changed = True
    if changed:
        _save_state(scene, state)
    return state


def _persist_record(scene, record):
    state = _load_state(scene)
    state["checkpoints"][record["checkpoint_id"]] = _json_copy(record)
    _save_state(scene, state)


def _remove_record(scene, checkpoint_id):
    state = _load_state(scene)
    if checkpoint_id in state["checkpoints"]:
        state["checkpoints"].pop(checkpoint_id)
        _save_state(scene, state)


def _record_refs(checkpoint_id, scene):
    record = checkpoint._SCOPED_CHECKPOINTS.get(checkpoint_id)
    if record is None:
        return []
    order = record.get("order") or sorted(record.get("entries", {}))
    return [dict(record["entries"][resource_id]["ref"]) for resource_id in order if resource_id in record["entries"]]


def _same_checkpoint(entry, scope, checkpoint_id):
    return (
        entry.get("checkpoint_id") == checkpoint_id
        and entry.get("actor_id") == scope.actor_id
        and entry.get("task_id") == scope.task_id
    )


def _mark_taints(normalized_scope, refs, *, reason, failure_code, checkpoint_id, details, scene):
    state = _load_state(scene)
    if "scene_id" not in state:
        state["scene_id"] = str(uuid.uuid4())
    for ref in refs:
        validated = resources.validate_ref(ref)
        try:
            resolved = resources.resolve(validated, scene=scene, check_revision=False)
            current = dict(resolved.ref)
        except resources.ModelingError:
            current = dict(validated)
        entry = {
            "resource_id": validated["id"],
            "ref": current,
            "kind": current["kind"],
            "actor_id": normalized_scope.actor_id,
            "task_id": normalized_scope.task_id,
            "reason": reason,
            "failure_code": failure_code,
            "checkpoint_id": checkpoint_id,
            "details": _json_copy(details or {}),
            "dependents": sorted(_dependents_for_ref(current, scene)),
            "status": "needs_recovery",
        }
        pending = _pending(state, validated["id"])
        entry["failure_id"] = str(uuid.uuid4())
        if checkpoint_id is not None:
            for item in pending:
                if _same_checkpoint(item, normalized_scope, checkpoint_id):
                    entry["failure_id"] = _failure_id(item)
            pending = [item for item in pending if not _same_checkpoint(item, normalized_scope, checkpoint_id)]
        _store_pending(state, validated["id"], [entry, *pending])
    affected = _state_tainted_ids(state, scene)
    state["history"].append(
        {
            "event": "needs_recovery",
            "sequence": len(state["history"]) + 1,
            "actor_id": normalized_scope.actor_id,
            "task_id": normalized_scope.task_id,
            "reason": reason,
            "failure_code": failure_code,
            "checkpoint_id": checkpoint_id,
            "resources": [ref["id"] for ref in refs],
            "affected": affected,
            "details": _json_copy(details or {}),
        }
    )
    _save_state(scene, state)
    return affected


def _clear_checkpoint_taints(scene, checkpoint_id, scope):
    state = _load_state(scene)
    removed = []
    for resource_id in scope.resource_ids:
        pending = _pending(state, resource_id)
        entry = next((item for item in pending if _same_checkpoint(item, scope, checkpoint_id)), None)
        if entry is not None:
            pending.remove(entry)
            _store_pending(state, resource_id, pending)
            removed.append(resource_id)
            state["history"].append(
                {
                    "event": "resolved",
                    "sequence": len(state["history"]) + 1,
                    "mode": "compensated",
                    "receipt_id": str(uuid.uuid4()),
                    "resource_id": resource_id,
                    "actor_id": entry.get("actor_id"),
                    "task_id": entry.get("task_id"),
                    "reason": "verified compensation",
                    "previous": entry,
                }
            )
    if removed:
        _save_state(scene, state)
    return sorted(removed)


def _persist_checkpoint_failure(scene, checkpoint_id, reason, details, conflicts):
    record = checkpoint._SCOPED_CHECKPOINTS.get(checkpoint_id)
    if record is None:
        raise resources.ModelingError("modeling_resource_missing", "scoped checkpoint is missing", {"checkpoint_id": checkpoint_id})
    record["status"] = checkpoint.NEEDS_RECOVERY
    _persist_record(scene, record)
    refs = _record_refs(checkpoint_id, scene)
    scope = {
        "actor_id": record["actor_id"],
        "task_id": record["task_id"],
        "resources": list(record["resource_ids"]),
    }
    normalized = checkpoint.normalize_scope(scope)
    payload = {"conflicts": conflicts or [], "details": details or {}}
    return _mark_taints(
        normalized,
        refs,
        reason=reason,
        failure_code="modeling_recovery_required",
        checkpoint_id=checkpoint_id,
        details=payload,
        scene=scene,
    )


def tainted_resources(scene=None):
    """Return direct tainted resources plus their dependency-closure dependents."""
    scene = resources._scene(scene)
    return _state_tainted_ids(_load_state(scene), scene)


def is_resource_tainted(resource_id, *, scene=None):
    return isinstance(resource_id, str) and resource_id in set(tainted_resources(scene=scene))


def resource_recovery_state(resource_id, *, scene=None):
    scene = resources._scene(scene)
    state = _load_state(scene)
    affected = _state_tainted_ids(state, scene)
    entry = state["taints"].get(resource_id)
    if isinstance(entry, dict):
        result = _json_copy(entry)
        result["affected"] = affected
        return result
    if resource_id in affected:
        sources = sorted({
            item["resource_id"]
            for item in _all_pending(state)
            if resource_id in (item.get("dependents") or []) or resource_id in _dependents_for_ref(item.get("ref"), scene)
        })
        return {
            "resource_id": resource_id,
            "status": "needs_recovery",
            "affected_by": sources,
            "affected": affected,
        }
    return None


def _failure_id(entry):
    # Legacy v1 taints have no incident UUID. Keep repeated reads stable without mutating the file.
    if entry.get("failure_id"):
        return entry["failure_id"]
    return str(uuid.uuid5(uuid.NAMESPACE_OID, json.dumps(entry, sort_keys=True)))


def evaluation_recovery(ref, *, scene=None, revisions=None):
    """Return only failures affecting this evaluated target, never scene-wide history or diagnostics."""
    scene = resources._scene(scene)
    state = _load_state(scene)
    target = resources.validate_ref(ref)
    pending, resolved = [], []
    snapshot = {"target": target, "pending": pending, "resolved": resolved}
    if "scene_id" in state:
        snapshot["scene_id"] = state["scene_id"]

    def affects(entry):
        return (
            target["id"] == entry["resource_id"]
            or target["id"] in entry.get("dependents", ())
            or (entry["resource_id"] in revisions if revisions is not None
                else target["id"] in _dependents_for_ref(entry["ref"], scene))
        )

    for entry in _all_pending(state):
        if affects(entry):
            pending.append({"failure_id": _failure_id(entry), "source": entry["ref"]})
    if pending or revisions is None:
        return snapshot
    for event in state["history"]:
        if event.get("event") != "resolved" or not event.get("receipt_id"):
            continue
        previous = event["previous"]
        if affects(previous):
            resolved.append({
                "failure_id": _failure_id(previous),
                "source": previous["ref"],
                "receipt_id": event["receipt_id"],
            })
    return snapshot


def list_recovery_states(*, scope=None, scene=None):
    """Read-only persistent recovery view including append-only history."""
    scene = resources._scene(scene)
    if scope is not None:
        checkpoint.normalize_scope(scope)
    _rehydrate_checkpoints(scene)
    state = _load_state(scene)
    affected = _state_tainted_ids(state, scene)
    checkpoints = []
    for checkpoint_id in sorted(state["checkpoints"]):
        record = state["checkpoints"][checkpoint_id]
        checkpoints.append(
            {
                "checkpoint_id": checkpoint_id,
                "transaction_id": record.get("transaction_id"),
                "actor_id": record.get("actor_id"),
                "task_id": record.get("task_id"),
                "resource_ids": list(record.get("resource_ids") or []),
                "status": record.get("status"),
            }
        )
    return {
        "version": state["version"],
        "status": "needs_recovery" if state["taints"] else "clean",
        "tainted": sorted(state["taints"]),
        "affected": affected,
        "resources": [_json_copy(state["taints"][resource_id]) for resource_id in sorted(state["taints"])],
        "checkpoints": checkpoints,
        "history": _json_copy(state["history"]),
    }


def mark_resource_needs_recovery(
    scope,
    refs,
    *,
    reason,
    failure_code="modeling_recovery_required",
    checkpoint_id=None,
    details=None,
    scene=None,
):
    """Persistently mark declared resources as needing recovery without publishing revisions."""
    normalized = checkpoint.normalize_scope(scope)
    ordered = checkpoint._normalize_refs(refs)
    checkpoint.require_scope(normalized, ordered)
    if not isinstance(reason, str) or not reason.strip():
        raise resources.ModelingError("invalid_params", "recovery reason must be non-empty")
    if not isinstance(failure_code, str) or not failure_code.strip():
        raise resources.ModelingError("invalid_params", "failure_code must be non-empty")
    scene = resources._scene(scene)
    if isinstance(checkpoint_id, str):
        # Unregistered labels are local to the reporting actor and task. A real
        # checkpoint can only be cited by its owner for resources it captured.
        if checkpoint_id in _load_state(scene)["checkpoints"]:
            _rehydrate_checkpoints(scene)
        if checkpoint_id in checkpoint._SCOPED_CHECKPOINTS:
            _, _, record = checkpoint._visible_record(checkpoint_id, normalized, scene)
            if any(ref["id"] not in record["entries"] for ref in ordered):
                raise resources.ModelingError("scope_forbidden", "checkpoint did not capture this resource")
    affected = _mark_taints(
        normalized,
        ordered,
        reason=reason,
        failure_code=failure_code,
        checkpoint_id=checkpoint_id,
        details=details,
        scene=scene,
    )
    result = failure_result(failure_code, "needs_recovery", scene_changed=True, details=details)
    result["resources"] = [ref["id"] for ref in ordered]
    result["affected"] = affected
    return result


def assert_resource_observable(ref, *, scene=None):
    """Fail closed when observing a tainted resource or any dependent resource."""
    validated = resources.validate_ref(ref)
    scene = resources._scene(scene)
    affected = tainted_resources(scene=scene)
    if validated["id"] in set(affected):
        raise resources.ModelingError(
            "modeling_recovery_required",
            "resource requires recovery before observation",
            {"id": validated["id"], "affected": affected},
        )


def assert_resource_writable(ref, *, scene=None):
    """Fail closed when committing a tainted resource or one affecting a tainted dependent."""
    validated = resources.validate_ref(ref)
    scene = resources._scene(scene)
    affected = set(tainted_resources(scene=scene))
    if not affected:
        return
    related = {validated["id"]}
    try:
        for dependent in dependencies.dependents_of(validated, scene=scene, recursive=True):
            related.add(dependent["id"])
    except resources.ModelingError:
        pass
    blocked = sorted(related & affected)
    if blocked:
        raise resources.ModelingError(
            "modeling_recovery_required",
            "resource requires recovery before write",
            {"id": validated["id"], "blocked": blocked, "affected": sorted(affected)},
        )


def _validate_taint_resolution(entry, ref, mode, evidence_digests, state, scene):
    old_ref = entry.get("ref") if isinstance(entry.get("ref"), dict) else ref
    checkpoint_id = entry.get("checkpoint_id")
    record = state["checkpoints"].get(checkpoint_id)
    if mode == "rebound":
        index = resources._load_index(scene)
        member = index.entry(old_ref["id"])
        if old_ref["kind"] == "modifier" and member and record:
            # A baked modifier no longer exists. Verify its checkpointed owner instead.
            captured = record["entries"]
            owner = captured.get(member.get("owner_id"))
            if owner and captured.get(old_ref["id"], {}).get("post_status") == "missing":
                old_ref = owner["ref"]
                member = index.entry(old_ref["id"])
        if not member or member["status"] != "live" or member["generation"] <= old_ref["generation"]:
            raise resources.ModelingError("modeling_recovery_required", "resource identity was not rebound", {"id": ref["id"]})
        old_ref = {**old_ref, "generation": member["generation"]}
    try:
        live_ref = resources.resolve(old_ref, scene=scene, check_revision=False).ref
    except resources.ModelingError as error:
        if error.code not in ("modeling_resource_missing", "modeling_revision_conflict"):
            raise
        raise resources.ModelingError("modeling_recovery_required", "recovery identity is unavailable", {"id": ref["id"]}) from error
    if mode == "rebound":
        return
    if ref != live_ref:
        raise resources.ModelingError("modeling_recovery_required", "recovery proof has a stale reference", {"id": ref["id"]})
    if mode == "compensated":
        if not record or record.get("status") != checkpoint.ACTIVE:
            raise resources.ModelingError("modeling_recovery_required", "compensation lacks a verified checkpoint", {"checkpoint_id": checkpoint_id})
        before = record["entries"].get(ref["id"])
        if not before or before["ref"] != live_ref or checkpoint.resource_digest(live_ref, scene=scene) != before["pre_digest"]:
            raise resources.ModelingError("modeling_recovery_required", "compensation does not match checkpoint", {"id": ref["id"]})
        return
    if mode == "reevidenced":
        digest = evidence_digests.get(ref["id"]) if isinstance(evidence_digests, dict) else None
        valid_digest = isinstance(digest, str) and len(digest) == 64 and all(ch in "0123456789abcdef" for ch in digest)
        if not valid_digest:
            raise resources.ModelingError("invalid_params", "evidence digest is required for explicit resolution", {"id": ref["id"]})
        actual = checkpoint.resource_digest(live_ref, scene=scene)
        if digest != actual:
            raise resources.ModelingError("modeling_recovery_required", "evidence digest does not match live resource", {"id": ref["id"], "expected": digest, "actual": actual})
        return
    raise resources.ModelingError("invalid_params", "unknown recovery resolution mode", {"mode": mode})


def resolve_recovery(scope, refs, *, mode, evidence_digests=None, reason="explicit recovery", scene=None):
    """Explicitly clear taint only with trusted scope and verified recovery/identity/evidence."""
    normalized = checkpoint.normalize_scope(scope)
    ordered = checkpoint._normalize_refs(refs)
    checkpoint.require_scope(normalized, ordered)
    if mode not in RESOLUTION_MODES:
        raise resources.ModelingError("invalid_params", "unknown recovery resolution mode", {"mode": mode})
    if not isinstance(reason, str) or not reason.strip():
        raise resources.ModelingError("invalid_params", "recovery resolution reason must be non-empty")
    scene = resources._scene(scene)
    _rehydrate_checkpoints(scene)
    state = _load_state(scene)
    resolved_ids = []
    checkpoint_ids = set()
    for ref in ordered:
        pending = _pending(state, ref["id"])
        if not pending:
            continue
        entry = next((
            item for item in pending
            if item.get("actor_id") in (None, normalized.actor_id) and item.get("task_id") in (None, normalized.task_id)
        ), None)
        if entry is None:
            raise resources.ModelingError("scope_forbidden", "taint belongs to another actor or task", {"id": ref["id"]})
        _validate_taint_resolution(entry, ref, mode, evidence_digests, state, scene)
        pending.remove(entry)
        _store_pending(state, ref["id"], pending)
        if entry.get("checkpoint_id") in state["checkpoints"]:
            checkpoint_ids.add(entry["checkpoint_id"])
        state["history"].append(
            {
                "event": "resolved",
                "sequence": len(state["history"]) + 1,
                "mode": mode,
                "receipt_id": str(uuid.uuid4()),
                "resource_id": ref["id"],
                "actor_id": normalized.actor_id,
                "task_id": normalized.task_id,
                "reason": reason,
                "previous": entry,
            }
        )
        resolved_ids.append(ref["id"])
    # Validate all releases before dropping any backup. A failed release must leave
    # the persisted taints and their history untouched.
    release_ids = sorted(checkpoint_ids - {item.get("checkpoint_id") for item in _all_pending(state)})
    for checkpoint_id in release_ids:
        checkpoint.get_scoped_checkpoint(checkpoint_id, normalized, scene=scene)
    for checkpoint_id in release_ids:
        checkpoint.release_scoped_checkpoint(checkpoint_id, normalized, scene=scene)
        del state["checkpoints"][checkpoint_id]
    _save_state(scene, state)
    return {
        "ok": True,
        "recovery": None,
        "resolved": sorted(resolved_ids),
        "remaining": tainted_resources(scene=scene),
        "history": _json_copy(state["history"]),
    }


class ScopedTransaction:
    """Persistent transaction handle around scoped checkpoints and recovery state."""

    def __init__(self, checkpoint_id, scope, scene=None):
        self._checkpoint_id = checkpoint_id
        self._scope = checkpoint.normalize_scope(scope)
        self._scene = resources._scene(scene)

    @classmethod
    def begin(cls, scope, refs, *, scene=None, transaction_id=None):
        normalized = checkpoint.normalize_scope(scope)
        meta = checkpoint.capture_scoped_checkpoint(
            normalized, refs, scene=scene, transaction_id=transaction_id
        )
        actual_scene = resources._scene(scene)
        record = checkpoint._SCOPED_CHECKPOINTS.get(meta["checkpoint_id"])
        if record is not None:
            _persist_record(actual_scene, record)
        return cls(meta["checkpoint_id"], normalized, actual_scene)

    @classmethod
    def resume(cls, checkpoint_id, scope, *, scene=None):
        normalized = checkpoint.normalize_scope(scope)
        actual_scene = resources._scene(scene)
        _rehydrate_checkpoints(actual_scene)
        checkpoint._visible_record(checkpoint_id, normalized, actual_scene)
        return cls(checkpoint_id, normalized, actual_scene)

    @property
    def checkpoint_id(self):
        return self._checkpoint_id

    @property
    def scope(self):
        return {
            "actor_id": self._scope.actor_id,
            "task_id": self._scope.task_id,
            "resources": list(self._scope.resource_ids),
        }

    def record_post_write(self):
        scene = resources._scene(self._scene)
        _rehydrate_checkpoints(scene)
        result = checkpoint.record_post_write(self._checkpoint_id, self._scope, scene=scene)
        record = checkpoint._SCOPED_CHECKPOINTS.get(self._checkpoint_id)
        if record is not None:
            _persist_record(scene, record)
        return result

    def compensate(self, failure_code="modeling_recovery_required", *, details=None):
        scene = resources._scene(self._scene)
        _rehydrate_checkpoints(scene)
        try:
            result = checkpoint.compensate_scoped_checkpoint(
                self._checkpoint_id, self._scope, failure_code=failure_code, scene=scene, details=details
            )
        except resources.ModelingError as error:
            return self._failure_state(scene, {"cause": error.code, "message": error.message, "restore": dict(error.details)})
        if result.get("recovery") == "compensated":
            _remove_record(scene, self._checkpoint_id)
            _clear_checkpoint_taints(scene, self._checkpoint_id, self._scope)
            return result
        if result.get("recovery") == "needs_recovery":
            payload = {"details": result.get("details"), "conflicts": result.get("conflicts") or []}
            return self._failure_state(scene, payload, result)
        return result

    def _failure_state(self, scene, details, result=None):
        affected = _persist_checkpoint_failure(
            scene,
            self._checkpoint_id,
            "recovery requires explicit action",
            details,
            (result or {}).get("conflicts") or [],
        )
        if result is None:
            result = failure_result(
                "modeling_recovery_required",
                "needs_recovery",
                scene_changed=True,
                details=details,
            )
        output = dict(result)
        output["resources"] = [ref["id"] for ref in _record_refs(self._checkpoint_id, scene)]
        output["affected"] = affected
        return output

    def abort_before_write(self, failure_code="modeling_recovery_required"):
        released = self.release()
        result = checkpoint.failure_result(failure_code, "rejected_before_write")
        result["released"] = True
        result["dropped_backups"] = released["dropped_backups"]
        return result

    def verify_commit(self, committed_refs, *, expected_digests=None, dependencies_by_id=None):
        scene = resources._scene(self._scene)
        _rehydrate_checkpoints(scene)
        try:
            result = verify_post_commit(
                self._checkpoint_id,
                self._scope,
                committed_refs,
                expected_digests=expected_digests,
                dependencies_by_id=dependencies_by_id,
                scene=scene,
            )
        except resources.ModelingError as error:
            return self._failure_state(scene, {"cause": error.code, "message": error.message})
        if result.get("ok"):
            _remove_record(scene, self._checkpoint_id)
            _clear_checkpoint_taints(scene, self._checkpoint_id, self._scope)
            return result
        payload = {"conflicts": result.get("conflicts") or []}
        return self._failure_state(scene, payload, result)

    def release(self):
        scene = resources._scene(self._scene)
        _rehydrate_checkpoints(scene)
        released = checkpoint.release_scoped_checkpoint(self._checkpoint_id, self._scope, scene=scene)
        _remove_record(scene, self._checkpoint_id)
        return released


def begin_scoped_transaction(scope, refs, *, scene=None, transaction_id=None):
    return ScopedTransaction.begin(scope, refs, scene=scene, transaction_id=transaction_id)


def list_scoped_transactions(scope, *, scene=None):
    actual_scene = resources._scene(scene)
    _rehydrate_checkpoints(actual_scene)
    return checkpoint.list_scoped_checkpoints(scope, scene=actual_scene)


def compensate_scoped_transaction(
    checkpoint_id, scope, *, failure_code="modeling_recovery_required", scene=None, details=None
):
    return ScopedTransaction.resume(checkpoint_id, scope, scene=scene).compensate(
        failure_code=failure_code, details=details
    )


def release_scoped_transaction(checkpoint_id, scope, *, scene=None):
    return ScopedTransaction.resume(checkpoint_id, scope, scene=scene).release()


def verify_scoped_commit(
    checkpoint_id,
    scope,
    committed_refs,
    *,
    expected_digests=None,
    dependencies_by_id=None,
    scene=None,
):
    return ScopedTransaction.resume(checkpoint_id, scope, scene=scene).verify_commit(
        committed_refs,
        expected_digests=expected_digests,
        dependencies_by_id=dependencies_by_id,
    )
