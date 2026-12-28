# -*- coding: utf-8 -*-
"""Resource-level write-plan validation and scope policy.

The kernel derives plans from real intent and committed dependencies; this module
only consumes validated plans for authorization decisions. It does not replace
Gateway identity, lease, pause or grant checks. Importing this module does not
import bpy.
"""

from . import writesets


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
    if not isinstance(scope, dict) or scope.get("kind") not in ("exclusive", "resources"):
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
