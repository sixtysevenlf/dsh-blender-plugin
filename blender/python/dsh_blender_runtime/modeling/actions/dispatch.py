# -*- coding: utf-8 -*-
"""Fixed modeling kernel action dispatch with trusted call binding.

execute(op, input) only supports the generated P blender-session declarations
and requires an active dispatch.bound_call(context). The context is snapshotted
at entry, carries only caller/session/write-scope facts, and never reads trust
fields from model input. Returned domains keep receipt.ts-compatible refs,
revisions, coverage, complete/committed flags and compact observations only.
"""
import contextvars
import math
import re

from .. import intents, modifier_stack, observe, resources
from . import guarded_write

IMPLEMENTED_ACTIONS = (
    "modeling_observe",
    "modeling_modifier_list",
    "modeling_bevel_add",
    "modeling_bevel_set",
    "modeling_modifier_move",
    "modeling_modifier_enable",
    "modeling_modifier_remove",
    "modeling_modifier_bake",
    "modeling_boolean_add",
    "modeling_gn_catalog",
    "modeling_gn_inspect",
    "modeling_gn_sample",
    "modeling_gn_create",
    "modeling_gn_add",
    "modeling_gn_property",
    "modeling_gn_default",
    "modeling_gn_connect",
    "modeling_gn_expose",
    "modeling_gn_attach",
    "modeling_gn_value",
    "modeling_evaluate",
    "modeling_box_create",
    "modeling_effect_list",
    "modeling_effect_add",
    "modeling_effect_set",
    "modeling_effect_move",
    "modeling_effect_enable",
    "modeling_effect_remove",
    "modeling_effect_bake",
    "modeling_cylinder_create",
    "modeling_prism_create",
    "modeling_loft_create",
    "modeling_stack_create",
    "modeling_boolean_cut",
    "modeling_hole_cut",
    "modeling_slots_cut",
    "modeling_bevel_bake",
    "modeling_shade_auto",
    "modeling_shade_flat",
    "modeling_normals_recalc",
    "modeling_mirror_create",
    "modeling_array_create",
    "modeling_join_world_space",
    "modeling_mesh_repair",
    "modeling_mesh_decimate",
    "modeling_sculpt_remesh",
    "modeling_sculpt_multires",
    "modeling_sculpt_displace",
)
EXPECTED_EFFECTS = {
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
_WRITE_ACTIONS = frozenset(op for op, effect in EXPECTED_EFFECTS.items() if effect == "write")
_CONTEXT_KEYS = frozenset(("caller", "session", "scope"))
_CALLER_KEYS = frozenset(("id", "role"))
_SESSION_KEYS = frozenset(("id", "active", "authorized"))
_SCOPE_KEYS = frozenset(("id", "kind"))
_ROLES = frozenset(("main", "sub"))
_COUNT_KEYS = (
    "vertices",
    "edges",
    "faces",
    "triangles",
    "boundary_edges",
    "loose_edges",
    "objects",
    "instances",
)
_UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_CURRENT = contextvars.ContextVar("dsh_modeling_bound_call", default=None)
# Blender serializes modeling calls. Only the immediately following bound read may consume this.
_REPAIR_READBACK = {}


def _load_declared_actions():
    from ...generated import registry

    raw = getattr(registry, "MODELING_ACTIONS", None)
    if not isinstance(raw, dict):
        return {}
    declared = {}
    for op, row in raw.items():
        if not isinstance(op, str) or not isinstance(row, dict):
            continue
        if row.get("op") != op or row.get("owner") != "P" or row.get("tier") != "blender-session":
            continue
        effect = row.get("effect")
        roles = row.get("roles")
        errors = row.get("errors")
        if effect not in ("read", "write"):
            continue
        if not isinstance(roles, list) or not roles or not all(role in _ROLES for role in roles):
            continue
        if not isinstance(errors, list) or not all(isinstance(code, str) and code for code in errors):
            continue
        declared[op] = {"effect": effect, "roles": tuple(roles), "errors": frozenset(errors)}
    return declared


DECLARED_ACTIONS = _load_declared_actions()
SUPPORTED_ACTIONS = tuple(
    op
    for op in IMPLEMENTED_ACTIONS
    if op in DECLARED_ACTIONS and DECLARED_ACTIONS[op]["effect"] == EXPECTED_EFFECTS[op]
)


def _snapshot(value, depth=0):
    if depth > 8:
        return None
    if isinstance(value, dict):
        return {str(key): _snapshot(item, depth + 1) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_snapshot(item, depth + 1) for item in value]
    if value is None or isinstance(value, (str, int, float, bool)):
        return value
    return None


class _BoundCall:
    """One-shot context manager that binds trusted facts for exactly one call."""

    def __init__(self, context, evaluation):
        self._source = context
        self.evaluation = _snapshot(evaluation)
        self._context = None
        self._entered = False
        self._active = False
        self._token = None

    def __enter__(self):
        if self._entered:
            raise resources.ModelingError("scope_forbidden", "bound modeling call cannot be reused")
        if _CURRENT.get() is not None:
            raise resources.ModelingError("scope_forbidden", "nested modeling bound calls are forbidden")
        self._entered = True
        self._active = True
        self._context = _snapshot(self._source)
        self._token = _CURRENT.set(self)
        return self

    def __exit__(self, exc_type, exc, tb):
        self._active = False
        if self._token is not None:
            _CURRENT.reset(self._token)
            self._token = None
        self._context = None
        self.evaluation = None
        return False

    def binding_context(self):
        return self._context if self._active else None


def bound_call(context, *, evaluation=None):
    """The supervised Gateway supplies evaluation separately from caller facts and tool input."""
    return _BoundCall(context, evaluation)


def _json_safe(value, depth=0):
    if depth > 16:
        return None
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str):
        return value if len(value) <= 512 else value[:512]
    if isinstance(value, dict):
        return {str(key): _json_safe(item, depth + 1) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item, depth + 1) for item in value]
    return str(value)[:512]


def _declared_failure_code(op, code):
    declared = DECLARED_ACTIONS.get(op)
    if declared is None:
        return "unsupported"
    return code if isinstance(code, str) and code in declared["errors"] else "unsupported"


def _failure_result(op, code, *, targets=None, detail=None, extra=None):
    result = {
        "ok": False,
        "committed": False,
        "complete": False,
        "targets": list(targets or []),
        "affected": [],
        "persistence": None,
        "observations": [],
        "artifacts": [],
        "failure": {
            "code": _declared_failure_code(op, code),
            "scene_changed": False,
            "recovery": "rejected_before_write",
        },
    }
    if detail:
        result["detail"] = str(detail)[:300]
    if extra:
        result.update(extra)
    return _json_safe(result)


def _finite_number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _compact_bounds(bounds):
    if not isinstance(bounds, dict):
        return None
    out = {}
    for key in ("min", "max", "size"):
        raw = bounds.get(key)
        if not isinstance(raw, (list, tuple)) or len(raw) != 3:
            return None
        numbers = [_finite_number(item) for item in raw]
        if any(item is None for item in numbers):
            return None
        out[key] = numbers
    return out


def _compact_observation_data(data):
    if not isinstance(data, dict):
        return {"space": None, "counts": {}, "bounds": None, "empty": False}
    counts = {}
    raw_counts = data.get("counts")
    if isinstance(raw_counts, dict):
        for key in _COUNT_KEYS:
            value = raw_counts.get(key)
            if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
                counts[key] = value
    space = data.get("space")
    return {
        "space": space if isinstance(space, str) and len(space) <= 32 else None,
        "counts": counts,
        "bounds": _compact_bounds(data.get("bounds")),
        "empty": data.get("empty") is True,
    }


def _coverage_string(coverage):
    if isinstance(coverage, str):
        return coverage if coverage in ("complete", "partial", "unavailable") else "unavailable"
    if isinstance(coverage, dict):
        if coverage.get("complete") is True:
            return "complete"
        if coverage.get("unknown"):
            return "partial"
        return "unavailable"
    return "unavailable"


def _operator_revisions(raw, target_ref):
    revisions = {}
    if isinstance(raw, dict):
        for resource_id, entry in raw.items():
            if not isinstance(resource_id, str) or not _UUID_RE.match(resource_id):
                continue
            if isinstance(entry, dict):
                if entry.get("status", "live") != "live":
                    continue
                revision = entry.get("revision")
            else:
                revision = entry
            if isinstance(revision, int) and not isinstance(revision, bool) and revision >= 1:
                revisions[resource_id] = revision
    revisions[target_ref["id"]] = target_ref["revision"]
    return revisions


def _build_observation(raw):
    if not isinstance(raw, dict):
        raise resources.ModelingError("unsupported", "observation shape is invalid")
    target = resources.validate_ref(raw.get("target"))
    view = raw.get("view")
    if view not in observe.VIEWS:
        raise resources.ModelingError("invalid_params", "observation view is invalid")
    digest = raw.get("digest")
    if not isinstance(digest, str) or not _SHA256_RE.match(digest):
        raise resources.ModelingError("unsupported", "observation digest is invalid")
    return {
        "target": target,
        "view": view,
        "revisions": _operator_revisions(raw.get("revisions"), target),
        "digest": digest,
        "coverage": _coverage_string(raw.get("coverage")),
        "data": _compact_observation_data(raw.get("data")),
    }


def _normalize_operator_observation(value):
    if not isinstance(value, dict):
        return value
    out = dict(value)
    target = out.get("target")
    if isinstance(target, dict):
        try:
            ref = resources.validate_ref(target)
        except resources.ModelingError:
            ref = None
        if ref is not None:
            out["target"] = ref
            out["revisions"] = _operator_revisions(out.get("revisions"), ref)
    out["coverage"] = _coverage_string(out.get("coverage"))
    out["data"] = _compact_observation_data(out.get("data"))
    return out


def _validate_observe_input(value):
    if not isinstance(value, dict) or set(value) != {"targets", "view"}:
        raise resources.ModelingError(
            "invalid_params", "observe input must contain exactly targets and view"
        )
    view = value["view"]
    if view not in observe.VIEWS:
        raise resources.ModelingError("invalid_params", "view must be base or evaluated", {"view": view})
    targets = value["targets"]
    if not isinstance(targets, list) or not targets:
        raise resources.ModelingError("invalid_params", "targets must be a non-empty list")
    validated = []
    seen = set()
    for item in targets:
        ref = resources.validate_ref(item)
        if ref["id"] in seen:
            raise resources.ModelingError("invalid_params", "targets must be distinct", {"id": ref["id"]})
        seen.add(ref["id"])
        validated.append(ref)
    return validated, view


def _validate_context(raw, declared):
    if not isinstance(raw, dict):
        return None, "caller_identity_required", "trusted modeling call context is required"
    if set(raw) - _CONTEXT_KEYS:
        return None, "scope_forbidden", "trusted context contains unexpected fields"
    caller = raw.get("caller")
    if not isinstance(caller, dict):
        return None, "caller_identity_required", "trusted caller identity is required"
    if set(caller) - _CALLER_KEYS:
        return None, "scope_forbidden", "caller contains unexpected fields"
    caller_id = caller.get("id")
    role = caller.get("role")
    if not isinstance(caller_id, str) or not caller_id.strip() or role not in _ROLES:
        return None, "caller_identity_required", "trusted caller identity is required"
    if role not in declared["roles"]:
        return None, "scope_forbidden", "caller role is not allowed for this action"
    session = raw.get("session")
    if not isinstance(session, dict):
        return None, "session_required", "an active trusted session is required"
    if set(session) - _SESSION_KEYS:
        return None, "scope_forbidden", "session contains unexpected fields"
    session_id = session.get("id")
    if not isinstance(session_id, str) or not session_id.strip():
        return None, "session_required", "an active trusted session is required"
    if session.get("active") is not True:
        return None, "session_not_ready", "session is not active"
    if session.get("authorized") is not True:
        return None, "scope_forbidden", "session is not authorized"
    scope = raw.get("scope")
    if declared["effect"] == "read":
        if scope is not None:
            return None, "scope_forbidden", "read actions do not accept a write scope"
        normalized_scope = None
    else:
        if not isinstance(scope, dict) or set(scope) != _SCOPE_KEYS:
            return None, "scope_forbidden", "exclusive session write scope is required"
        if scope.get("kind") != "exclusive" or scope.get("id") != session_id:
            return None, "scope_forbidden", "exclusive session write scope is required"
        normalized_scope = {"id": session_id, "kind": "exclusive"}
    return {
        "caller": {"id": caller_id, "role": role},
        "session": {"id": session_id, "active": True, "authorized": True},
        "scope": normalized_scope,
        "checkpoint": None,
    }, None, None


def _execute_observe(op, value):
    try:
        targets, view = _validate_observe_input(value)
    except resources.ModelingError as error:
        return _failure_result(op, error.code, detail=error.message)
    observations = []
    artifacts = []
    try:
        for target in targets:
            raw = observe.observe(target, view)
            observation = _build_observation(raw)
            if observation["target"] != target:
                raise resources.ModelingError("invalid_params", "observation target does not match request")
            observations.append(observation)
            artifacts.append(
                {
                    "id": "obs-" + target["id"],
                    "kind": "observation",
                    "reference": observation["digest"],
                }
            )
    except resources.ModelingError as error:
        extra = {}
        details = getattr(error, "details", None)
        if isinstance(details, dict) and details.get("coverage") is not None:
            extra["coverage"] = _coverage_string(details.get("coverage"))
        return _failure_result(op, error.code, targets=targets, detail=error.message, extra=extra)
    complete = all(item["coverage"] == "complete" for item in observations)
    if not complete:
        coverage = (
            "partial"
            if any(item["coverage"] == "partial" for item in observations)
            else "unavailable"
        )
        return _failure_result(
            op,
            "modeling_coverage_incomplete",
            targets=targets,
            detail="observation coverage is incomplete",
            extra={"observations": observations, "artifacts": artifacts, "coverage": coverage},
        )
    return {
        "ok": True,
        "committed": False,
        "complete": True,
        "targets": [dict(item) for item in targets],
        "affected": [],
        "persistence": None,
        "observations": observations,
        "artifacts": artifacts,
        "failure": None,
    }


def _execute_modifier(op, value, trusted, declared, effect):
    if effect == "write":
        result = guarded_write.execute_write(op, value, trusted)
    else:
        result = modifier_stack.dispatch(op, value, trusted)
    if not isinstance(result, dict):
        return _failure_result(op, "unsupported", detail="modifier handler returned invalid result")
    out = dict(result)
    observations = out.get("observations")
    out["observations"] = (
        [_normalize_operator_observation(item) for item in observations]
        if isinstance(observations, list)
        else []
    )
    for key in ("targets", "affected", "artifacts"):
        if not isinstance(out.get(key), list):
            out[key] = []
    if out.get("ok") is True:
        if effect == "read":
            out.setdefault("committed", False)
        else:
            out.setdefault("complete", True)
    else:
        out.setdefault("committed", False)
        out.setdefault("complete", False)
        failure = out.get("failure")
        code = failure.get("code") if isinstance(failure, dict) else None
        if not isinstance(failure, dict) or _declared_failure_code(op, code) != code:
            scene = failure.get("scene_changed") if isinstance(failure, dict) else False
            recovery = failure.get("recovery") if isinstance(failure, dict) else None
            out["failure"] = {
                "code": _declared_failure_code(op, code),
                "scene_changed": scene if scene in (True, False, "unknown") else False,
                "recovery": recovery
                if recovery in ("rejected_before_write", "compensated", "needs_recovery")
                else "rejected_before_write",
            }
    return _json_safe(out)


def _execute_graph(op, value, trusted, effect):
    """Route only declared graph actions, keeping unconfirmed writes fail-closed."""
    try:
        from ..gn import actions
        if effect == "write":
            from ..gn import guard
    except ImportError:
        return _failure_result(op, "unsupported", detail="graph implementation unavailable")
    try:
        actions.validate(op, value)
    except resources.ModelingError as exc:
        return _failure_result(op, exc.code)
    except (TypeError, ValueError, KeyError):
        return _failure_result(op, "invalid_params")
    try:
        if effect == "read":
            result = actions.execute_read(op, value)
        else:
            result = guard.execute_write(op, value, trusted)
        if not isinstance(result, dict) or not isinstance(result.get("ok"), bool):
            raise ValueError("missing graph result")
        out = dict(result)
        if not result["ok"]:
            failure = result.get("failure")
            if not isinstance(failure, dict):
                raise ValueError("missing graph failure")
            out["failure"] = dict(failure, code=_declared_failure_code(op, failure.get("code")))
        out["observations"] = [
            _normalize_operator_observation(item) for item in result.get("observations", [])
        ]
        return _json_safe(out)
    except Exception as exc:
        if effect == "read":
            code = exc.code if isinstance(exc, resources.ModelingError) else "unsupported"
            return _failure_result(op, code)
        return _failure_result(op, "modeling_recovery_required", extra={
            "failure": {
                "code": "modeling_recovery_required",
                "scene_changed": "unknown",
                "recovery": "needs_recovery",
            },
        })


def _execute_evaluation(op, value, trusted, evaluation):
    if set(value) != {"target", "task_id", "acceptance_version"}:
        return _failure_result(op, "invalid_params")
    try:
        from ..evaluation import action, decision_context
        bound = None
        if evaluation is not None:
            bound = decision_context.bind_evaluation(evaluation, trusted["caller"]["id"], value)
        result = action.execute_read(value, evaluation_context=bound)
        if not isinstance(result, dict) or not isinstance(result.get("ok"), bool):
            return _failure_result(op, "unsupported")
        from .. import recovery
        state = None
        if result.get("targets") == [value["target"]]:
            revisions = result["observations"][0]["revisions"] if result["ok"] else None
            state = recovery.evaluation_recovery(value["target"], revisions=revisions)
            state["session_id"] = trusted["session"]["id"]
            if state["pending"]:
                failed = _failure_result(op, "modeling_recovery_required", targets=result["targets"])
                failed["failure"]["recovery"] = "needs_recovery"
                failed["recovery_state"] = state
                return failed
        if not result["ok"]:
            failure = result.get("failure")
            return _failure_result(op, failure.get("code") if isinstance(failure, dict) else "unsupported")
        out = dict(result)
        if state and state["resolved"]:
            out["recovery_state"] = state
        out["observations"] = [_normalize_operator_observation(item) for item in result["observations"]]
        # These two signed-by-content payloads must survive transport byte-for-byte.
        # Keep ordinary diagnostic truncation everywhere else.
        safe = _json_safe(out)
        for name in ("geometry", "verdict"):
            payload = out["assessment"][name]["payload_json"]
            if not isinstance(payload, str):
                return _failure_result(op, "modeling_coverage_incomplete")
            safe["assessment"][name]["payload_json"] = payload
        return safe
    except resources.ModelingError as exc:
        return _failure_result(op, exc.code)
    except (TypeError, ValueError, KeyError):
        return _failure_result(op, "invalid_params")
    except Exception:
        return _failure_result(op, "unsupported")


def _execute_primitive(op, value, trusted):
    """Route one declared first-resource creation through its lazy guarded handler."""
    try:
        from . import create_primitive
    except ImportError:
        return _failure_result(op, "unsupported", detail="primitive implementation unavailable")
    try:
        result = create_primitive.execute_write(op, value, trusted)
    except resources.ModelingError as exc:
        return _failure_result(op, exc.code, detail=exc.message)
    except Exception:
        return _failure_result(
            op,
            "modeling_recovery_required",
            extra={
                "failure": {
                    "code": "modeling_recovery_required",
                    "scene_changed": "unknown",
                    "recovery": "needs_recovery",
                }
            },
        )
    if not isinstance(result, dict):
        return _failure_result(op, "unsupported", detail="primitive handler returned invalid result")
    out = dict(result)
    observations = out.get("observations")
    out["observations"] = (
        [_normalize_operator_observation(item) for item in observations]
        if isinstance(observations, list)
        else []
    )
    for key in ("targets", "affected", "artifacts"):
        if not isinstance(out.get(key), list):
            out[key] = []
    if out.get("ok") is True:
        out.setdefault("committed", True)
        out.setdefault("complete", True)
    else:
        out.setdefault("committed", False)
        out.setdefault("complete", False)
        failure = out.get("failure")
        code = failure.get("code") if isinstance(failure, dict) else None
        if not isinstance(failure, dict) or _declared_failure_code(op, code) != code:
            scene = failure.get("scene_changed") if isinstance(failure, dict) else False
            recovery = failure.get("recovery") if isinstance(failure, dict) else None
            out["failure"] = {
                "code": _declared_failure_code(op, code),
                "scene_changed": scene if scene in (True, False, "unknown") else False,
                "recovery": recovery
                if recovery in ("rejected_before_write", "compensated", "needs_recovery")
                else "rejected_before_write",
            }
    return _json_safe(out)


def _execute_migrated(op, value, trusted, effect):
    from . import migration
    try:
        result = migration.execute(op, value, trusted)
        if not isinstance(result, dict) or not isinstance(result.get("ok"), bool):
            raise ValueError("invalid action result")
        out = dict(result)
        if result["ok"] is False:
            failure = result.get("failure")
            if not isinstance(failure, dict) or failure.get("recovery") not in (
                "rejected_before_write", "compensated", "needs_recovery"
            ):
                raise ValueError("invalid recovery result")
            out["failure"] = dict(failure, code=_declared_failure_code(op, failure.get("code")))
        elif result.get("complete") is not True or result.get("committed") is not (effect == "write"):
            raise ValueError("incomplete action")
        out["observations"] = [_normalize_operator_observation(item) for item in result.get("observations", [])]
        return _json_safe(out)
    except migration.RejectedBeforeExecution as error:
        return _failure_result(op, error.code)
    except Exception:
        if effect == "read":
            return _failure_result(op, "unsupported")
        return _failure_result(op, "modeling_recovery_required", extra={
            "failure": {
                "code": "modeling_recovery_required", "scene_changed": "unknown", "recovery": "needs_recovery",
            },
        })


def _execute_repair(op, value, trusted):
    from ..adapters import mesh_fix

    with mesh_fix.capture_repair_checkpoint() as capture:
        result = _execute_migrated(op, value, trusted, "write")
    if capture and result.get("failure") == {"code": "unsupported", "scene_changed": False, "recovery": "compensated"}:
        before = capture["before"]
        result["compensation"] = {
            "checkpoint_id": capture["id"], "identity": before["target"]["id"], "digest": before["digest"],
        }
        _REPAIR_READBACK.update(caller=trusted["caller"], session=trusted["session"], capture=capture)
    return result


def _observe_after_repair(op, value, trusted, pending):
    result = _execute_observe(op, value)
    if pending.get("caller") == trusted["caller"] and pending.get("session") == trusted["session"]:
        from ..adapters import mesh_fix

        try:
            proof = mesh_fix.repair_checkpoint_readback(pending["capture"], result)
        except Exception:
            proof = None
        if proof is not None:
            result["repair_checkpoint"] = proof
    return _json_safe(result)


def execute(op, value):
    """Execute one generated P modeling action under the active bound call."""
    pending = _REPAIR_READBACK.copy()
    _REPAIR_READBACK.clear()
    binding = _CURRENT.get()
    if binding is None or not binding._active:
        return _failure_result(
            op if isinstance(op, str) else "",
            "caller_identity_required",
            detail="trusted modeling call context is required",
        )
    if not isinstance(op, str) or op not in SUPPORTED_ACTIONS:
        return _failure_result(
            op if isinstance(op, str) else "", "unsupported", detail="unsupported modeling action"
        )
    declared = DECLARED_ACTIONS.get(op)
    if declared is None or declared["effect"] != EXPECTED_EFFECTS.get(op):
        return _failure_result(op, "unsupported", detail="generated modeling declaration mismatch")
    if not isinstance(value, dict):
        return _failure_result(op, "invalid_params", detail="modeling input must be an object")
    trusted, error_code, error_detail = _validate_context(binding.binding_context(), declared)
    if error_code is not None:
        return _failure_result(op, error_code, detail=error_detail)
    if binding.evaluation is not None and (op != "modeling_evaluate" or trusted["caller"]["role"] != "main"):
        return _failure_result(op, "scope_forbidden")
    if op == "modeling_observe":
        return _observe_after_repair(op, value, trusted, pending)
    if op == "modeling_mesh_repair":
        return _execute_repair(op, value, trusted)
    if op == "modeling_evaluate":
        return _execute_evaluation(op, value, trusted, binding.evaluation)
    if op.startswith("modeling_gn_"):
        return _execute_graph(op, value, trusted, declared["effect"])
    if op in _WRITE_ACTIONS and op == "modeling_boolean_add" and value.get("consume_cutter") is True:
        try:
            intents.validate_action_args(op, value)
        except resources.ModelingError as error:
            return _failure_result(op, error.code, detail=error.message)
        return _failure_result(
            op, "unsupported", detail="consume_cutter requires a verified checkpoint"
        )
    if op == "modeling_box_create":
        return _execute_primitive(op, value, trusted)
    if op not in modifier_stack.P_ACTION_HANDLERS:
        return _execute_migrated(op, value, trusted, declared["effect"])
    return _execute_modifier(op, value, trusted, declared, declared["effect"])
