# -*- coding: utf-8 -*-
"""Closed plan, reference and resolved-argument validation for headless batches.

Validation is pure (no bpy): it enforces the 1..32 step plan shape, host
allowed_ops, rejection of caller-supplied authority/script fields and literal
references, $ref grammar over earlier verified public results, and resolved
resource-reference kinds before any action is dispatched.
"""

import copy
import math
import os
import re

from .. import resources
from . import dispatch

MAX_STEPS = 32
STEP_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,31}$")
_FIELD_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,31}$")
_INDEX_RE = re.compile(r"^(?:0|[1-9][0-9]{0,2})$")
_MAX_REF_SEGMENTS = 8
_MAX_REF_LENGTH = 128
_MAX_DEPTH = 12

_CANDIDATE_OPS = (
    "modeling_box_create",
    "modeling_cylinder_create",
    "modeling_stack_create",
    "modeling_prism_create",
    "modeling_observe",
    "modeling_bevel_add",
    "modeling_bevel_set",
    "modeling_modifier_list",
    "modeling_modifier_bake",
)
SUPPORTED_OPS = tuple(
    op
    for op in _CANDIDATE_OPS
    if op in dispatch.SUPPORTED_ACTIONS
    and op in dispatch.DECLARED_ACTIONS
    and op in dispatch.EXPECTED_EFFECTS
)

_CREATION_OPS = frozenset(
    (
        "modeling_box_create",
        "modeling_cylinder_create",
        "modeling_stack_create",
        "modeling_prism_create",
    )
)
_TARGET_OPS = frozenset(
    (
        "modeling_bevel_add",
        "modeling_bevel_set",
        "modeling_modifier_list",
        "modeling_modifier_bake",
    )
)
_MODIFIER_OPS = frozenset(("modeling_bevel_set", "modeling_modifier_bake"))
_MODIFIER_WRITE_OPS = frozenset(
    ("modeling_bevel_add", "modeling_bevel_set", "modeling_modifier_bake")
)

_OP_ENVELOPE = {
    "modeling_box_create": (
        frozenset(("length_mm", "width_mm", "height_mm", "persistence")),
        frozenset(("x_mm", "y_mm", "z_mm", "name")),
    ),
    "modeling_cylinder_create": (
        frozenset(("p0_mm", "p1_mm", "radius_mm", "persistence")),
        frozenset(("radius2_mm", "segments", "name")),
    ),
    "modeling_stack_create": (
        frozenset(("sections_mm", "persistence")),
        frozenset(("axis", "cap", "name")),
    ),
    "modeling_prism_create": (
        frozenset(("profile_mm", "axis", "a0_mm", "a1_mm", "persistence")),
        frozenset(("name",)),
    ),
    "modeling_observe": (frozenset(("targets", "view")), frozenset()),
    "modeling_bevel_add": (
        frozenset(("target", "width_mm", "segments", "angle_deg", "persistence")),
        frozenset(),
    ),
    "modeling_bevel_set": (
        frozenset(("target", "modifier")),
        frozenset(("width_mm", "segments", "angle_deg")),
    ),
    "modeling_modifier_list": (frozenset(("target",)), frozenset()),
    "modeling_modifier_bake": (
        frozenset(("target", "modifier", "persistence")),
        frozenset(),
    ),
}

_COMMON_PUBLIC_FIELDS = frozenset(
    (
        "ok",
        "committed",
        "complete",
        "targets",
        "affected",
        "persistence",
        "observations",
        "artifacts",
    )
)
_OP_PUBLIC_FIELDS = {
    "modeling_box_create": _COMMON_PUBLIC_FIELDS | {"created"},
    "modeling_cylinder_create": _COMMON_PUBLIC_FIELDS | {"created"},
    "modeling_stack_create": _COMMON_PUBLIC_FIELDS | {"created"},
    "modeling_prism_create": _COMMON_PUBLIC_FIELDS | {"created"},
    "modeling_observe": _COMMON_PUBLIC_FIELDS,
    "modeling_bevel_add": _COMMON_PUBLIC_FIELDS | {"modifier", "baked_modifier", "stack"},
    "modeling_bevel_set": _COMMON_PUBLIC_FIELDS | {"modifier", "changed", "stack"},
    "modeling_modifier_list": _COMMON_PUBLIC_FIELDS | {"stack", "count"},
    "modeling_modifier_bake": _COMMON_PUBLIC_FIELDS
    | {"modifier", "baked_modifier", "baked_mesh", "stack"},
}

_FORBIDDEN_KEYS = frozenset(
    (
        "actor",
        "caller",
        "caller_id",
        "owner",
        "agent_id",
        "role",
        "session",
        "session_id",
        "authorized",
        "authorization",
        "auth",
        "permission",
        "permissions",
        "credentials",
        "identity",
        "checkpoint",
        "checkpoint_id",
        "scope",
        "write_scope",
        "provider",
        "callback",
        "algorithm",
        "script",
        "scripts",
        "expression",
        "expr",
        "eval",
        "exec",
        "code",
        "apply",
        "user_accepted",
        "payload",
        "decision_grant",
        "public_key",
        "trusted",
        "recovery",
        "recovery_state",
        "restore",
        "resume",
        "state",
        "job_id",
        "allowed_ops",
        "output_dir",
        "steps",
    )
)
_PRIVATE_NAMES = frozenset(
    (
        "plan",
        "intent",
        "failure",
        "detail",
        "owner",
        "context",
        "trusted",
        "checkpoint",
        "scope",
        "session",
        "caller",
        "recovery",
        "internal",
        "private",
    )
)
_REF_KEY_NAMES = frozenset(("id", "kind", "revision", "generation"))


class BatchReject(Exception):
    """Reject one batch request with an explicit stage, code and step context."""

    def __init__(
        self,
        code,
        detail,
        *,
        stage,
        step=None,
        step_index=None,
        op=None,
        failure_extra=None,
    ):
        super().__init__(detail)
        self.code = code if isinstance(code, str) and code else "unsupported"
        self.detail = str(detail) if detail is not None else ""
        self.stage = stage
        self.step = step if isinstance(step, str) else None
        self.step_index = (
            step_index
            if isinstance(step_index, int)
            and not isinstance(step_index, bool)
            and step_index >= 0
            else None
        )
        self.op = op if isinstance(op, str) else None
        self.failure_extra = dict(failure_extra) if isinstance(failure_extra, dict) else {}


class ResolveError(Exception):
    pass


def _short(value, limit=64):
    text = str(value)
    return text if len(text) <= limit else text[:limit] + "..."


def _plan_reject(code, detail, step_id, index, op):
    return BatchReject(
        code, detail, stage="plan", step=step_id, step_index=index, op=op
    )


def _resolve_reject(code, detail, step_id, index, op):
    return BatchReject(
        code, detail, stage="resolve", step=step_id, step_index=index, op=op
    )


def _is_ref_token(value):
    return (
        isinstance(value, dict)
        and set(value) == {"$ref"}
        and isinstance(value.get("$ref"), str)
    )


def validate_inputs(caller_id, job_id, output_dir, allowed_ops):
    if (
        not isinstance(caller_id, str)
        or not caller_id.strip()
        or caller_id != caller_id.strip()
        or len(caller_id) > 256
        or any(ord(ch) < 32 for ch in caller_id)
    ):
        raise BatchReject(
            "caller_identity_required",
            "caller_id must be a non-empty host main agent id",
            stage="input",
        )
    if not resources.is_uuid4_lowercase(job_id):
        raise BatchReject(
            "invalid_params", "job_id must be a lowercase UUID v4", stage="input"
        )
    if not isinstance(allowed_ops, (list, tuple)) or len(allowed_ops) > 256:
        raise BatchReject(
            "invalid_params",
            "allowed_ops must be a list of action names",
            stage="input",
        )
    normalized_ops = []
    for item in allowed_ops:
        if (
            not isinstance(item, str)
            or not item.strip()
            or item != item.strip()
            or len(item) > 128
        ):
            raise BatchReject(
                "invalid_params",
                "allowed_ops entries must be non-empty action names",
                stage="input",
            )
        normalized_ops.append(item)
    try:
        raw_path = os.fspath(output_dir)
    except TypeError as error:
        raise BatchReject(
            "invalid_params", "output_dir must be an absolute path", stage="input"
        ) from error
    if not isinstance(raw_path, str) or not raw_path or "\x00" in raw_path:
        raise BatchReject(
            "invalid_params", "output_dir must be an absolute path", stage="input"
        )
    if not os.path.isabs(raw_path):
        raise BatchReject(
            "invalid_params", "output_dir must be an absolute path", stage="input"
        )
    path = os.path.normpath(raw_path)
    parent = os.path.dirname(path)
    if not parent or not os.path.isdir(parent):
        raise BatchReject(
            "invalid_params",
            "output_dir parent directory must exist",
            stage="input",
        )
    if os.path.lexists(path):
        raise BatchReject(
            "invalid_params", "output_dir must be a new directory", stage="input"
        )
    return caller_id, job_id, path, frozenset(normalized_ops)


def _validate_ref_path(path, step_id, index, op, prior_ops):
    if not isinstance(path, str) or not path or len(path) > _MAX_REF_LENGTH:
        raise _plan_reject(
            "invalid_params", "reference path must be a short string", step_id, index, op
        )
    segments = path.split(".")
    if len(segments) < 2 or len(segments) > _MAX_REF_SEGMENTS:
        raise _plan_reject(
            "invalid_params",
            "reference path must select a field from a previous step",
            step_id,
            index,
            op,
        )
    target_id = segments[0]
    if not STEP_ID_RE.match(target_id):
        raise _plan_reject(
            "invalid_params",
            "reference path must start with a step id",
            step_id,
            index,
            op,
        )
    if target_id not in prior_ops:
        raise _plan_reject(
            "invalid_params",
            "reference must target an earlier step: " + target_id,
            step_id,
            index,
            op,
        )
    target_op = prior_ops[target_id]
    first = segments[1]
    if first.startswith("_") or first.lower() in _PRIVATE_NAMES:
        raise _plan_reject(
            "scope_forbidden",
            "private fields cannot be referenced",
            step_id,
            index,
            op,
        )
    if not _FIELD_RE.match(first) or first not in _OP_PUBLIC_FIELDS[target_op]:
        raise _plan_reject(
            "invalid_params",
            "reference field is not a public result field: " + _short(first, 40),
            step_id,
            index,
            op,
        )
    for segment in segments[2:]:
        if segment.startswith("_") or segment.lower() in _PRIVATE_NAMES:
            raise _plan_reject(
                "scope_forbidden",
                "private fields cannot be referenced",
                step_id,
                index,
                op,
            )
        if _FIELD_RE.match(segment) or _INDEX_RE.match(segment):
            continue
        raise _plan_reject(
            "invalid_params",
            "reference path contains an unsupported segment",
            step_id,
            index,
            op,
        )


def _scan_static_scalar(value, step_id, index, op):
    if value is None or isinstance(value, (bool, str, int)):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise _plan_reject(
                "invalid_params",
                "plan input numbers must be finite",
                step_id,
                index,
                op,
            )
        return
    raise _plan_reject(
        "invalid_params",
        "plan input must contain JSON data only",
        step_id,
        index,
        op,
    )


def _scan_static_dict(value, step_id, index, op, prior_ops, depth):
    if "$ref" in value:
        if set(value) != {"$ref"} or not isinstance(value.get("$ref"), str):
            raise _plan_reject(
                "invalid_params",
                "$ref must be a single string lookup",
                step_id,
                index,
                op,
            )
        _validate_ref_path(value["$ref"], step_id, index, op, prior_ops)
        return
    for key, item in value.items():
        if not isinstance(key, str):
            raise _plan_reject(
                "invalid_params",
                "plan input keys must be strings",
                step_id,
                index,
                op,
            )
        if key.startswith("$"):
            raise _plan_reject(
                "invalid_params",
                "only $ref lookups are accepted in plan input",
                step_id,
                index,
                op,
            )
        if key.startswith("_"):
            raise _plan_reject(
                "scope_forbidden",
                "private fields cannot be supplied in plan input",
                step_id,
                index,
                op,
            )
        lowered = key.lower()
        if lowered in _FORBIDDEN_KEYS:
            raise _plan_reject(
                "scope_forbidden",
                "caller-supplied field is not accepted: " + _short(key, 40),
                step_id,
                index,
                op,
            )
        if lowered in _REF_KEY_NAMES:
            raise _plan_reject(
                "invalid_params",
                "literal resource reference is not accepted; use $ref to a previous step",
                step_id,
                index,
                op,
            )
        _scan_static_input(item, step_id, index, op, prior_ops, depth + 1)


def _scan_static_input(value, step_id, index, op, prior_ops, depth):
    if depth > _MAX_DEPTH:
        raise _plan_reject(
            "invalid_params",
            "plan input nesting is too deep",
            step_id,
            index,
            op,
        )
    if isinstance(value, dict):
        _scan_static_dict(value, step_id, index, op, prior_ops, depth)
        return
    if isinstance(value, list):
        for item in value:
            _scan_static_input(item, step_id, index, op, prior_ops, depth + 1)
        return
    _scan_static_scalar(value, step_id, index, op)


def _validate_step_input(op, raw_input, step_id, index, prior_ops):
    _scan_static_input(raw_input, step_id, index, op, prior_ops, 0)
    required, optional = _OP_ENVELOPE[op]
    keys = set(raw_input)
    missing = sorted(required - keys)
    extra = sorted(_short(key, 40) for key in keys - required - optional)
    if missing or extra:
        raise _plan_reject(
            "invalid_params",
            "arguments do not match the declared action schema; missing=%s extra=%s"
            % (missing, extra),
            step_id,
            index,
            op,
        )
    if op == "modeling_bevel_set" and not any(
        field in raw_input for field in ("width_mm", "segments", "angle_deg")
    ):
        raise _plan_reject(
            "invalid_params",
            "modeling_bevel_set requires at least one of width_mm, segments or angle_deg",
            step_id,
            index,
            op,
        )
    if op in _CREATION_OPS or op == "modeling_modifier_bake":
        persistence = raw_input.get("persistence")
        if not _is_ref_token(persistence) and persistence != "bake":
            raise _plan_reject(
                "invalid_params", "persistence must be bake", step_id, index, op
            )
    if op in _TARGET_OPS and not _is_ref_token(raw_input.get("target")):
        raise _plan_reject(
            "invalid_params",
            "target must reference an earlier step result with $ref",
            step_id,
            index,
            op,
        )
    if op in _MODIFIER_OPS and not _is_ref_token(raw_input.get("modifier")):
        raise _plan_reject(
            "invalid_params",
            "modifier must reference an earlier step result with $ref",
            step_id,
            index,
            op,
        )
    if op == "modeling_observe":
        targets = raw_input.get("targets")
        if not (
            _is_ref_token(targets)
            or (
                isinstance(targets, list)
                and targets
                and all(_is_ref_token(item) for item in targets)
            )
        ):
            raise _plan_reject(
                "invalid_params",
                "observe targets must reference earlier step results with $ref",
                step_id,
                index,
                op,
            )


def _plan_steps(plan):
    if not isinstance(plan, dict):
        raise BatchReject(
            "invalid_params", "plan must be an object containing steps", stage="plan"
        )
    keys = set(plan)
    if keys != {"steps"}:
        extra = keys - {"steps"}
        labels = sorted(_short(key, 32) for key in extra)
        if any(
            isinstance(key, str) and key.lower() in _FORBIDDEN_KEYS for key in extra
        ):
            raise BatchReject(
                "scope_forbidden",
                "caller-supplied plan fields are not accepted: " + ",".join(labels),
                stage="plan",
            )
        missing = [] if "steps" in keys else ["steps"]
        raise BatchReject(
            "invalid_params",
            "plan must contain only steps; missing=%s extra=%s" % (missing, labels),
            stage="plan",
        )
    steps = plan["steps"]
    if not isinstance(steps, list):
        raise BatchReject("invalid_params", "plan steps must be a list", stage="plan")
    if not 1 <= len(steps) <= MAX_STEPS:
        raise BatchReject(
            "invalid_params",
            "plan steps must contain between 1 and %d entries" % MAX_STEPS,
            stage="plan",
        )
    return steps


def _validate_step_entry(step, index, allowed_ops, prior_ops):
    if not isinstance(step, dict):
        raise BatchReject(
            "invalid_params",
            "each step must be an object with id, op and input",
            stage="plan",
            step_index=index,
        )
    step_id = step.get("id")
    op = step.get("op")
    context_step = (
        step_id if isinstance(step_id, str) and STEP_ID_RE.match(step_id) else None
    )
    context_op = op if isinstance(op, str) else None
    if set(step) != {"id", "op", "input"}:
        raise BatchReject(
            "invalid_params",
            "each step must contain exactly id, op and input",
            stage="plan",
            step=context_step,
            step_index=index,
            op=context_op,
        )
    if not isinstance(step_id, str) or not STEP_ID_RE.match(step_id):
        raise BatchReject(
            "invalid_params",
            "step id must match ^[A-Za-z][A-Za-z0-9_]{0,31}$",
            stage="plan",
            step_index=index,
        )
    if step_id in prior_ops:
        raise BatchReject(
            "invalid_params",
            "duplicate step id: " + step_id,
            stage="plan",
            step=step_id,
            step_index=index,
            op=context_op,
        )
    if not isinstance(op, str) or not op:
        raise BatchReject(
            "invalid_params",
            "step op must be a non-empty string",
            stage="plan",
            step=step_id,
            step_index=index,
        )
    if op not in SUPPORTED_OPS:
        raise BatchReject(
            "unsupported",
            "unsupported batch modeling action: " + _short(op, 80),
            stage="plan",
            step=step_id,
            step_index=index,
            op=_short(op, 80),
        )
    if op not in allowed_ops:
        raise BatchReject(
            "scope_forbidden",
            "modeling action is not in host allowed_ops: " + op,
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    raw_input = step.get("input")
    if not isinstance(raw_input, dict):
        raise BatchReject(
            "invalid_params",
            "step input must be an object",
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    _validate_step_input(op, raw_input, step_id, index, prior_ops)
    return {"id": step_id, "op": op, "input": raw_input, "index": index}


def validate_plan(plan, allowed_ops):
    steps = _plan_steps(plan)
    validated = []
    prior_ops = {}
    for index, step in enumerate(steps):
        entry = _validate_step_entry(step, index, allowed_ops, prior_ops)
        validated.append(entry)
        prior_ops[entry["id"]] = entry["op"]
    return validated


def resolve_ref(path, prior_public):
    segments = path.split(".")
    step_id = segments[0]
    if step_id not in prior_public:
        raise ResolveError("reference path is not available: " + path)
    current = prior_public[step_id]
    for segment in segments[1:]:
        if isinstance(current, dict):
            if segment not in current:
                raise ResolveError("reference path is not available: " + path)
            current = current[segment]
        elif isinstance(current, list):
            if not _INDEX_RE.match(segment):
                raise ResolveError("reference path is not available: " + path)
            position = int(segment)
            if position >= len(current):
                raise ResolveError("reference path is not available: " + path)
            current = current[position]
        else:
            raise ResolveError("reference path is not available: " + path)
    return copy.deepcopy(current)


def resolve_value(value, prior_public, depth=0):
    if depth > _MAX_DEPTH:
        raise ResolveError("resolved input nesting is too deep")
    if isinstance(value, dict):
        if "$ref" in value:
            return resolve_ref(value["$ref"], prior_public)
        return {
            key: resolve_value(item, prior_public, depth + 1)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [resolve_value(item, prior_public, depth + 1) for item in value]
    return value


def _scan_resolved_scalar(value, step_id, index, op):
    if value is None or isinstance(value, (bool, str, int)):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise _resolve_reject(
                "invalid_params",
                "resolved input numbers must be finite",
                step_id,
                index,
                op,
            )
        return
    raise _resolve_reject(
        "invalid_params",
        "resolved input must contain JSON data only",
        step_id,
        index,
        op,
    )


def _scan_resolved_dict(value, step_id, index, op, depth):
    if "$ref" in value:
        raise _resolve_reject(
            "invalid_params",
            "unresolved $ref lookup in plan input",
            step_id,
            index,
            op,
        )
    if set(value) == resources.REF_KEYS:
        try:
            resources.validate_ref(value)
        except resources.ModelingError as error:
            raise _resolve_reject(
                "invalid_params",
                "resource reference is invalid: " + error.message,
                step_id,
                index,
                op,
            ) from error
        return
    for key, item in value.items():
        if not isinstance(key, str):
            raise _resolve_reject(
                "invalid_params",
                "resolved input keys must be strings",
                step_id,
                index,
                op,
            )
        if key.startswith("_"):
            raise _resolve_reject(
                "scope_forbidden",
                "private fields cannot be supplied in plan input",
                step_id,
                index,
                op,
            )
        if key.lower() in _FORBIDDEN_KEYS:
            raise _resolve_reject(
                "scope_forbidden",
                "caller-supplied field is not accepted: " + _short(key, 40),
                step_id,
                index,
                op,
            )
        _scan_resolved(item, step_id, index, op, depth + 1)


def _scan_resolved(value, step_id, index, op, depth):
    if depth > _MAX_DEPTH:
        raise _resolve_reject(
            "invalid_params",
            "resolved input nesting is too deep",
            step_id,
            index,
            op,
        )
    if isinstance(value, dict):
        _scan_resolved_dict(value, step_id, index, op, depth)
        return
    if isinstance(value, list):
        for item in value:
            _scan_resolved(item, step_id, index, op, depth + 1)
        return
    _scan_resolved_scalar(value, step_id, index, op)


def _require_ref_kind(value, kind, label, step_id, index, op):
    try:
        ref = resources.validate_ref(value)
    except resources.ModelingError as error:
        raise _resolve_reject(
            "invalid_params",
            label + " must be a valid resource reference: " + error.message,
            step_id,
            index,
            op,
        ) from error
    if ref["kind"] != kind:
        raise _resolve_reject(
            "invalid_params",
            label + " must reference a " + kind + " resource",
            step_id,
            index,
            op,
        )
    return ref


def _validate_observe_targets(args, step_id, index, op):
    targets = args.get("targets")
    if not isinstance(targets, list) or not targets:
        raise _resolve_reject(
            "invalid_params",
            "observe targets must be a non-empty list",
            step_id,
            index,
            op,
        )
    normalized = []
    seen = set()
    for item in targets:
        ref = _require_ref_kind(item, "object", "targets", step_id, index, op)
        if ref["id"] in seen:
            raise _resolve_reject(
                "invalid_params",
                "observe targets must be distinct",
                step_id,
                index,
                op,
            )
        seen.add(ref["id"])
        normalized.append(ref)
    args["targets"] = normalized


def validate_resolved_args(op, args, step_id, index):
    if not isinstance(args, dict):
        raise _resolve_reject(
            "invalid_params",
            "resolved input must be an object",
            step_id,
            index,
            op,
        )
    _scan_resolved(args, step_id, index, op, 0)
    if op in _CREATION_OPS or op == "modeling_modifier_bake":
        if args.get("persistence") != "bake":
            raise _resolve_reject(
                "invalid_params", "persistence must be bake", step_id, index, op
            )
    if op in _TARGET_OPS:
        args["target"] = _require_ref_kind(
            args.get("target"), "object", "target", step_id, index, op
        )
    if op in _MODIFIER_OPS:
        args["modifier"] = _require_ref_kind(
            args.get("modifier"), "modifier", "modifier", step_id, index, op
        )
    if op == "modeling_observe":
        _validate_observe_targets(args, step_id, index, op)
