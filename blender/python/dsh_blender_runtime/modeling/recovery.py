# -*- coding: utf-8 -*-
"""Scoped recovery transactions: post-write recording, blind-overwrite refusal and commit checks.

The kernel executes writes serially below Gateway authorization. This module only
manages the second-layer actor/task resource scope: it captures checkpoints, checks
that a failed resource was not legally advanced by another commit before restoring,
and verifies committed identity/revision/digest/dependency facts after a write.
"""

from . import checkpoint, dependencies, resources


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
    for resource_id in order:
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
        return {"resource_id": resource_id, "reason": "dependency_mismatch", "expected": "vector", "actual": type(vector).__name__}
    root = vector.get(resource_id)
    expected = committed[resource_id]
    if not isinstance(root, dict):
        return {"resource_id": resource_id, "reason": "dependency_mismatch", "expected": expected, "actual": None}
    if (
        root.get("status", "live") != "live"
        or root.get("kind") != expected["kind"]
        or root.get("generation") != expected["generation"]
        or root.get("revision") != expected["revision"]
    ):
        return {"resource_id": resource_id, "reason": "dependency_mismatch", "expected": expected, "actual": root}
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
            return {"resource_id": resource_id, "reason": "dependency_mismatch", "expected": other_ref, "actual": meta}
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
    for resource_id in order:
        conflict = _commit_entry_conflict(
            resource_id, record["entries"][resource_id]["ref"], committed[resource_id],
            expected, observed, deps, committed,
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
        "refs": [committed[resource_id] for resource_id in order],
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
    for resource_id in order:
        ref = refs[resource_id]
        try:
            resolved = resources.resolve(ref, scene=scene, check_revision=True)
        except resources.ModelingError as error:
            reason = "revision_advanced" if error.code == "modeling_revision_conflict" else "resource_missing"
            conflicts.append({"resource_id": resource_id, "reason": reason, "expected": ref, "actual": None})
            continue
        if resolved.ref != ref:
            conflicts.append({"resource_id": resource_id, "reason": "identity_changed", "expected": ref, "actual": resolved.ref})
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


class ScopedTransaction:
    """Small transaction handle around checkpoint/recovery operations for one trusted scope."""

    def __init__(self, checkpoint_id, scope, scene=None):
        self._checkpoint_id = checkpoint_id
        self._scope = checkpoint.normalize_scope(scope)
        self._scene = scene

    @classmethod
    def begin(cls, scope, refs, *, scene=None, transaction_id=None):
        meta = checkpoint.capture_scoped_checkpoint(
            scope, refs, scene=scene, transaction_id=transaction_id
        )
        return cls(meta["checkpoint_id"], scope, scene)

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
        return checkpoint.record_post_write(self._checkpoint_id, self._scope, scene=self._scene)

    def compensate(self, failure_code="modeling_recovery_required", *, details=None):
        return checkpoint.compensate_scoped_checkpoint(
            self._checkpoint_id,
            self._scope,
            failure_code=failure_code,
            scene=self._scene,
            details=details,
        )

    def abort_before_write(self, failure_code="modeling_recovery_required"):
        released = checkpoint.release_scoped_checkpoint(
            self._checkpoint_id, self._scope, scene=self._scene
        )
        result = checkpoint.failure_result(failure_code, "rejected_before_write")
        result["released"] = True
        result["dropped_backups"] = released["dropped_backups"]
        return result

    def verify_commit(self, committed_refs, *, expected_digests=None, dependencies_by_id=None):
        return verify_post_commit(
            self._checkpoint_id,
            self._scope,
            committed_refs,
            expected_digests=expected_digests,
            dependencies_by_id=dependencies_by_id,
            scene=self._scene,
        )

    def release(self):
        return checkpoint.release_scoped_checkpoint(
            self._checkpoint_id, self._scope, scene=self._scene
        )


def begin_scoped_transaction(scope, refs, *, scene=None, transaction_id=None):
    return ScopedTransaction.begin(scope, refs, scene=scene, transaction_id=transaction_id)


def list_scoped_transactions(scope, *, scene=None):
    return checkpoint.list_scoped_checkpoints(scope, scene=scene)


def compensate_scoped_transaction(
    checkpoint_id, scope, *, failure_code="modeling_recovery_required", scene=None, details=None
):
    return checkpoint.compensate_scoped_checkpoint(
        checkpoint_id, scope, failure_code=failure_code, scene=scene, details=details
    )


def release_scoped_transaction(checkpoint_id, scope, *, scene=None):
    return checkpoint.release_scoped_checkpoint(checkpoint_id, scope, scene=scene)


def verify_scoped_commit(
    checkpoint_id,
    scope,
    committed_refs,
    *,
    expected_digests=None,
    dependencies_by_id=None,
    scene=None,
):
    return verify_post_commit(
        checkpoint_id,
        scope,
        committed_refs,
        expected_digests=expected_digests,
        dependencies_by_id=dependencies_by_id,
        scene=scene,
    )
