# -*- coding: utf-8 -*-
"""Resource-level write-plan validation, scope policy and call-boundary coordination.

The kernel derives plans from real intent and committed dependencies; this module
only consumes validated plans for authorization decisions and short single-writer
coordination. It does not replace Gateway identity, lease, pause or grant checks:
authorization is a trusted host callback re-checked before execution. Importing
this module does not import bpy.
"""

import threading
import time

from . import resources, writesets


def validate_plan(plan):
    """Return a validated WritePlan copy; malformed or unvalidated plans are rejected."""
    return writesets.validate_write_plan(plan)


def _is_exclusive(plan):
    if not isinstance(plan, dict):
        return False
    scope = plan.get("scope")
    return plan.get("exclusive_scope") is True or (
        isinstance(scope, dict) and scope.get("kind") == "exclusive"
    )


def required_ids(plan):
    """Resource ids that need write authorization/coordination; None means exclusive."""
    if _is_exclusive(plan):
        return None
    if not isinstance(plan, dict):
        return []
    ids = []
    scope = plan.get("scope")
    if isinstance(scope, dict) and isinstance(scope.get("resources"), list):
        ids.extend(scope["resources"])
    for field in ("writes", "consumes", "deletes", "affected"):
        value = plan.get(field)
        if isinstance(value, list):
            ids.extend(value)
    return sorted({item for item in ids if isinstance(item, str) and item})


def scope_decision(scope, plan):
    """Check a trusted host scope against a plan; returns {ok, code, missing}."""
    try:
        plan = validate_plan(plan)
    except (resources.ModelingError, TypeError, ValueError):
        return {"ok": False, "code": "invalid_params", "missing": []}
    if not isinstance(scope, dict) or scope.get("kind") not in ("exclusive", "resources"):
        return {"ok": False, "code": "scope_forbidden", "missing": []}
    if "resources" in scope and not isinstance(scope["resources"], list):
        return {"ok": False, "code": "scope_forbidden", "missing": []}
    if _is_exclusive(plan):
        if scope["kind"] == "exclusive":
            return {"ok": True, "code": None, "missing": []}
        return {"ok": False, "code": "scope_forbidden", "missing": ["*"], "reason": "exclusive_required"}
    if scope["kind"] == "exclusive":
        return {"ok": True, "code": None, "missing": []}
    granted = scope.get("resources")
    if not isinstance(granted, list) or not all(isinstance(item, str) and item for item in granted):
        return {"ok": False, "code": "scope_forbidden", "missing": []}
    required = required_ids(plan) or []
    missing = [resource_id for resource_id in required if resource_id not in granted]
    if missing:
        return {"ok": False, "code": "scope_forbidden", "missing": missing}
    return {"ok": True, "code": None, "missing": []}


def plans_conflict(left, right):
    """True when two plans require overlapping write/consume/delete/affected resources."""
    if _is_exclusive(left) or _is_exclusive(right):
        return True
    left_ids = set(required_ids(left) or [])
    right_ids = set(required_ids(right) or [])
    return bool(left_ids & right_ids)


def _failure(code, detail="", *, scene_changed=False, recovery="rejected_before_write"):
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "targets": [],
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {"code": code, "scene_changed": scene_changed, "recovery": recovery},
    }
    if detail:
        result["detail"] = detail
    return result


def _valid_actor(actor):
    return (
        isinstance(actor, dict)
        and isinstance(actor.get("id"), str)
        and actor["id"].strip() != ""
        and actor.get("role") in ("main", "sub")
    )


class ResourceCoordinator:
    """Short-lived single-writer claims keyed by validated WritePlan resources."""

    def __init__(self, *, authorize=None, clock=None):
        self._authorize = authorize if callable(authorize) else None
        self._clock = clock if callable(clock) else time.monotonic
        self._condition = threading.Condition()
        self._claims = {}
        self._leases = {}
        self._next_token = 0

    def _conflicts_locked(self, keys):
        if keys is None:
            return bool(self._claims)
        if "*" in self._claims:
            return True
        return any(key in self._claims for key in keys)

    def acquire(self, actor, plan, *, wait_ms=0):
        """Acquire short-lived claims for a validated plan, waiting or rejecting conflicts."""
        if not _valid_actor(actor):
            return _failure("caller_identity_required", "trusted actor identity is required")
        if isinstance(wait_ms, bool) or not isinstance(wait_ms, (int, float)) or wait_ms < 0:
            return _failure("invalid_params", "wait_ms must be a non-negative number")
        try:
            validated = writesets.validate_write_plan(plan)
        except Exception as error:
            return _failure("invalid_params", getattr(error, "message", str(error)))
        keys = None if _is_exclusive(validated) else required_ids(validated)
        deadline = self._clock() + float(wait_ms) / 1000.0
        with self._condition:
            while self._conflicts_locked(keys):
                remaining = deadline - self._clock()
                if remaining <= 0.0:
                    return _failure("scope_conflict", "resource is busy with another write")
                self._condition.wait(timeout=remaining)
            self._next_token += 1
            token = self._next_token
            lease_keys = ["*"] if keys is None else list(keys)
            for key in lease_keys:
                self._claims[key] = token
            self._leases[token] = {"keys": lease_keys, "actor_id": actor["id"]}
            return {"ok": True, "token": token, "keys": list(lease_keys)}

    def release(self, token):
        """Release claims owned by a lease token and wake waiters."""
        with self._condition:
            lease = self._leases.pop(token, None)
            if lease is None:
                return False
            for key in lease["keys"]:
                if self._claims.get(key) == token:
                    self._claims.pop(key, None)
            self._condition.notify_all()
            return True

    def _check_authorize(self, actor, plan):
        if self._authorize is None:
            return {"ok": False, "code": "session_required"}
        try:
            result = self._authorize(actor, plan)
        except Exception:
            return {"ok": False, "code": "scope_forbidden"}
        if result is True:
            return {"ok": True, "code": None}
        if isinstance(result, dict):
            if result.get("ok") is True:
                return {"ok": True, "code": None}
            code = result.get("code")
            return {"ok": False, "code": code if isinstance(code, str) and code.strip() else "scope_forbidden"}
        return {"ok": False, "code": "scope_forbidden"}

    def submit(self, actor, plan, execute, *, wait_ms=0):
        """Authorize, coordinate and run a short execute callback with re-checks at the boundary."""
        if not _valid_actor(actor):
            return _failure("caller_identity_required", "trusted actor identity is required")
        if not callable(execute):
            return _failure("invalid_params", "execute must be callable")
        try:
            validated = writesets.validate_write_plan(plan)
        except Exception as error:
            return _failure("invalid_params", getattr(error, "message", str(error)))
        decision = self._check_authorize(actor, validated)
        if not decision["ok"]:
            return _failure(decision["code"], "authorization denied")
        lease = self.acquire(actor, validated, wait_ms=wait_ms)
        if not lease["ok"]:
            return lease
        try:
            fresh = self._check_authorize(actor, validated)
            if not fresh["ok"]:
                return _failure(fresh["code"], "authorization revoked at call boundary")
            try:
                return execute()
            except Exception as error:
                return _failure(
                    "modeling_recovery_required",
                    str(error),
                    scene_changed="unknown",
                    recovery="needs_recovery",
                )
        finally:
            self.release(lease["token"])
