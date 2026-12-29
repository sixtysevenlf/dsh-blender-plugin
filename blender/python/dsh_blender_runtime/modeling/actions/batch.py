# -*- coding: utf-8 -*-
"""Controlled headless modeling batch execution on one empty factory scene.

run_batch(plan, *, caller_id, job_id, output_dir, allowed_ops) executes a closed
1..32 step plan of declared modeling actions through the fixed kernel dispatch
under host-derived trusted context, resolves $ref bindings only from earlier
verified step receipts, and writes a new output directory containing model.blend
and raw receipts.json. Importing this module does not import bpy; a real
background factory startup scene is required before any action runs.
"""

import copy
import json
import math
import os
import re

from .. import resources
from . import dispatch

__all__ = ("SUPPORTED_OPS", "run_batch")

MAX_STEPS = 32
STEP_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,31}$")
_FIELD_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]{0,31}$")
_INDEX_RE = re.compile(r"^(?:0|[1-9][0-9]{0,2})$")
_MAX_REF_SEGMENTS = 8
_MAX_REF_LENGTH = 128
_MAX_DEPTH = 12
_MODEL_NAME = "model.blend"
_RECEIPTS_NAME = "receipts.json"
_PARTIAL_MODEL_NAME = "model.partial.blend"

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


class _Reject(Exception):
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


class _ResolveError(Exception):
    pass


def _short(value, limit=64):
    text = str(value)
    return text if len(text) <= limit else text[:limit] + "..."


def _is_ref_token(value):
    return (
        isinstance(value, dict)
        and set(value) == {"$ref"}
        and isinstance(value.get("$ref"), str)
    )


def _validate_inputs(caller_id, job_id, output_dir, allowed_ops):
    if (
        not isinstance(caller_id, str)
        or not caller_id.strip()
        or caller_id != caller_id.strip()
        or len(caller_id) > 256
        or any(ord(ch) < 32 for ch in caller_id)
    ):
        raise _Reject(
            "caller_identity_required",
            "caller_id must be a non-empty host main agent id",
            stage="input",
        )
    if not resources.is_uuid4_lowercase(job_id):
        raise _Reject(
            "invalid_params", "job_id must be a lowercase UUID v4", stage="input"
        )
    if not isinstance(allowed_ops, (list, tuple)) or len(allowed_ops) > 256:
        raise _Reject(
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
            raise _Reject(
                "invalid_params",
                "allowed_ops entries must be non-empty action names",
                stage="input",
            )
        normalized_ops.append(item)
    try:
        raw_path = os.fspath(output_dir)
    except TypeError as error:
        raise _Reject(
            "invalid_params", "output_dir must be an absolute path", stage="input"
        ) from error
    if not isinstance(raw_path, str) or not raw_path or "\x00" in raw_path:
        raise _Reject(
            "invalid_params", "output_dir must be an absolute path", stage="input"
        )
    if not os.path.isabs(raw_path):
        raise _Reject(
            "invalid_params", "output_dir must be an absolute path", stage="input"
        )
    path = os.path.normpath(raw_path)
    parent = os.path.dirname(path)
    if not parent or not os.path.isdir(parent):
        raise _Reject(
            "invalid_params",
            "output_dir parent directory must exist",
            stage="input",
        )
    if os.path.lexists(path):
        raise _Reject(
            "invalid_params", "output_dir must be a new directory", stage="input"
        )
    return caller_id, job_id, path, frozenset(normalized_ops)


def _validate_ref_path(path, step_id, index, op, prior_ops):
    if not isinstance(path, str) or not path or len(path) > _MAX_REF_LENGTH:
        raise _Reject(
            "invalid_params",
            "reference path must be a short string",
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    segments = path.split(".")
    if len(segments) < 2 or len(segments) > _MAX_REF_SEGMENTS:
        raise _Reject(
            "invalid_params",
            "reference path must select a field from a previous step",
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    target_id = segments[0]
    if not STEP_ID_RE.match(target_id):
        raise _Reject(
            "invalid_params",
            "reference path must start with a step id",
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    if target_id not in prior_ops:
        raise _Reject(
            "invalid_params",
            "reference must target an earlier step: " + target_id,
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    target_op = prior_ops[target_id]
    first = segments[1]
    if first.startswith("_") or first.lower() in _PRIVATE_NAMES:
        raise _Reject(
            "scope_forbidden",
            "private fields cannot be referenced",
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    if not _FIELD_RE.match(first) or first not in _OP_PUBLIC_FIELDS[target_op]:
        raise _Reject(
            "invalid_params",
            "reference field is not a public result field: " + _short(first, 40),
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    for segment in segments[2:]:
        if segment.startswith("_") or segment.lower() in _PRIVATE_NAMES:
            raise _Reject(
                "scope_forbidden",
                "private fields cannot be referenced",
                stage="plan",
                step=step_id,
                step_index=index,
                op=op,
            )
        if _FIELD_RE.match(segment) or _INDEX_RE.match(segment):
            continue
        raise _Reject(
            "invalid_params",
            "reference path contains an unsupported segment",
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )


def _scan_static_input(value, step_id, index, op, prior_ops, depth):
    if depth > _MAX_DEPTH:
        raise _Reject(
            "invalid_params",
            "plan input nesting is too deep",
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    if isinstance(value, dict):
        if "$ref" in value:
            if set(value) != {"$ref"} or not isinstance(value.get("$ref"), str):
                raise _Reject(
                    "invalid_params",
                    "$ref must be a single string lookup",
                    stage="plan",
                    step=step_id,
                    step_index=index,
                    op=op,
                )
            _validate_ref_path(value["$ref"], step_id, index, op, prior_ops)
            return
        for key, item in value.items():
            if not isinstance(key, str):
                raise _Reject(
                    "invalid_params",
                    "plan input keys must be strings",
                    stage="plan",
                    step=step_id,
                    step_index=index,
                    op=op,
                )
            if key.startswith("$"):
                raise _Reject(
                    "invalid_params",
                    "only $ref lookups are accepted in plan input",
                    stage="plan",
                    step=step_id,
                    step_index=index,
                    op=op,
                )
            if key.startswith("_"):
                raise _Reject(
                    "scope_forbidden",
                    "private fields cannot be supplied in plan input",
                    stage="plan",
                    step=step_id,
                    step_index=index,
                    op=op,
                )
            lowered = key.lower()
            if lowered in _FORBIDDEN_KEYS:
                raise _Reject(
                    "scope_forbidden",
                    "caller-supplied field is not accepted: " + _short(key, 40),
                    stage="plan",
                    step=step_id,
                    step_index=index,
                    op=op,
                )
            if lowered in _REF_KEY_NAMES:
                raise _Reject(
                    "invalid_params",
                    "literal resource reference is not accepted; use $ref to a previous step",
                    stage="plan",
                    step=step_id,
                    step_index=index,
                    op=op,
                )
            _scan_static_input(item, step_id, index, op, prior_ops, depth + 1)
        return
    if isinstance(value, list):
        for item in value:
            _scan_static_input(item, step_id, index, op, prior_ops, depth + 1)
        return
    if value is None or isinstance(value, (bool, str, int)):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise _Reject(
                "invalid_params",
                "plan input numbers must be finite",
                stage="plan",
                step=step_id,
                step_index=index,
                op=op,
            )
        return
    raise _Reject(
        "invalid_params",
        "plan input must contain JSON data only",
        stage="plan",
        step=step_id,
        step_index=index,
        op=op,
    )


def _validate_step_input(op, raw_input, step_id, index, prior_ops):
    _scan_static_input(raw_input, step_id, index, op, prior_ops, 0)
    required, optional = _OP_ENVELOPE[op]
    keys = set(raw_input)
    missing = sorted(required - keys)
    extra = sorted(_short(key, 40) for key in keys - required - optional)
    if missing or extra:
        raise _Reject(
            "invalid_params",
            "arguments do not match the declared action schema; missing=%s extra=%s"
            % (missing, extra),
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    if op == "modeling_bevel_set" and not any(
        field in raw_input for field in ("width_mm", "segments", "angle_deg")
    ):
        raise _Reject(
            "invalid_params",
            "modeling_bevel_set requires at least one of width_mm, segments or angle_deg",
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    if op in _CREATION_OPS or op == "modeling_modifier_bake":
        persistence = raw_input.get("persistence")
        if not _is_ref_token(persistence) and persistence != "bake":
            raise _Reject(
                "invalid_params",
                "persistence must be bake",
                stage="plan",
                step=step_id,
                step_index=index,
                op=op,
            )
    if op in _TARGET_OPS and not _is_ref_token(raw_input.get("target")):
        raise _Reject(
            "invalid_params",
            "target must reference an earlier step result with $ref",
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
        )
    if op in _MODIFIER_OPS and not _is_ref_token(raw_input.get("modifier")):
        raise _Reject(
            "invalid_params",
            "modifier must reference an earlier step result with $ref",
            stage="plan",
            step=step_id,
            step_index=index,
            op=op,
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
            raise _Reject(
                "invalid_params",
                "observe targets must reference earlier step results with $ref",
                stage="plan",
                step=step_id,
                step_index=index,
                op=op,
            )


def _validate_plan(plan, allowed_ops):
    if not isinstance(plan, dict):
        raise _Reject(
            "invalid_params", "plan must be an object containing steps", stage="plan"
        )
    keys = set(plan)
    if keys != {"steps"}:
        extra = keys - {"steps"}
        labels = sorted(_short(key, 32) for key in extra)
        if any(
            isinstance(key, str) and key.lower() in _FORBIDDEN_KEYS for key in extra
        ):
            raise _Reject(
                "scope_forbidden",
                "caller-supplied plan fields are not accepted: " + ",".join(labels),
                stage="plan",
            )
        missing = [] if "steps" in keys else ["steps"]
        raise _Reject(
            "invalid_params",
            "plan must contain only steps; missing=%s extra=%s" % (missing, labels),
            stage="plan",
        )
    steps = plan["steps"]
    if not isinstance(steps, list):
        raise _Reject("invalid_params", "plan steps must be a list", stage="plan")
    if not 1 <= len(steps) <= MAX_STEPS:
        raise _Reject(
            "invalid_params",
            "plan steps must contain between 1 and %d entries" % MAX_STEPS,
            stage="plan",
        )
    validated = []
    prior_ops = {}
    for index, step in enumerate(steps):
        if not isinstance(step, dict):
            raise _Reject(
                "invalid_params",
                "each step must be an object with id, op and input",
                stage="plan",
                step_index=index,
            )
        step_id = step.get("id")
        op = step.get("op")
        context_step = step_id if isinstance(step_id, str) and STEP_ID_RE.match(step_id) else None
        context_op = op if isinstance(op, str) else None
        if set(step) != {"id", "op", "input"}:
            raise _Reject(
                "invalid_params",
                "each step must contain exactly id, op and input",
                stage="plan",
                step=context_step,
                step_index=index,
                op=context_op,
            )
        if not isinstance(step_id, str) or not STEP_ID_RE.match(step_id):
            raise _Reject(
                "invalid_params",
                "step id must match ^[A-Za-z][A-Za-z0-9_]{0,31}$",
                stage="plan",
                step_index=index,
            )
        if step_id in prior_ops:
            raise _Reject(
                "invalid_params",
                "duplicate step id: " + step_id,
                stage="plan",
                step=step_id,
                step_index=index,
                op=context_op,
            )
        if not isinstance(op, str) or not op:
            raise _Reject(
                "invalid_params",
                "step op must be a non-empty string",
                stage="plan",
                step=step_id,
                step_index=index,
            )
        if op not in SUPPORTED_OPS:
            raise _Reject(
                "unsupported",
                "unsupported batch modeling action: " + _short(op, 80),
                stage="plan",
                step=step_id,
                step_index=index,
                op=_short(op, 80),
            )
        if op not in allowed_ops:
            raise _Reject(
                "scope_forbidden",
                "modeling action is not in host allowed_ops: " + op,
                stage="plan",
                step=step_id,
                step_index=index,
                op=op,
            )
        raw_input = step.get("input")
        if not isinstance(raw_input, dict):
            raise _Reject(
                "invalid_params",
                "step input must be an object",
                stage="plan",
                step=step_id,
                step_index=index,
                op=op,
            )
        _validate_step_input(op, raw_input, step_id, index, prior_ops)
        validated.append({"id": step_id, "op": op, "input": raw_input, "index": index})
        prior_ops[step_id] = op
    return validated


def _environment_problem(app, data, scene):
    if app is None or getattr(app, "background", None) is not True:
        return ("scope_forbidden", "batch requires a background Blender process")
    if getattr(app, "factory_startup", None) is not True:
        return ("scope_forbidden", "batch requires factory startup")
    if data is None or getattr(data, "filepath", None):
        return ("scope_forbidden", "batch must not load or touch an existing project")
    if scene is None:
        return ("unsupported", "Blender scene is unavailable")
    try:
        count = len(scene.objects)
    except Exception:
        return ("unsupported", "Blender scene objects are unavailable")
    if count != 0:
        return ("scope_forbidden", "batch requires an empty factory scene")
    return None


def _environment_error():
    try:
        import bpy
    except Exception:
        return ("unsupported", "Blender Python is unavailable")
    problem = _environment_problem(
        getattr(bpy, "app", None),
        getattr(bpy, "data", None),
        getattr(getattr(bpy, "context", None), "scene", None),
    )
    if problem is None:
        resources.reset_session_cache()
    return problem


def _trusted_context(op, caller_id, job_id):
    declared = dispatch.DECLARED_ACTIONS.get(op)
    if not isinstance(declared, dict):
        raise _Reject("unsupported", "modeling action is not declared", stage="plan", op=op)
    context = {
        "caller": {"id": caller_id, "role": "main"},
        "session": {"id": job_id, "active": True, "authorized": True},
    }
    if declared.get("effect") == "write":
        context["scope"] = {"id": job_id, "kind": "exclusive"}
    return context


def _resolve_ref(path, prior_public):
    segments = path.split(".")
    step_id = segments[0]
    if step_id not in prior_public:
        raise _ResolveError("reference path is not available: " + path)
    current = prior_public[step_id]
    for segment in segments[1:]:
        if isinstance(current, dict):
            if segment not in current:
                raise _ResolveError("reference path is not available: " + path)
            current = current[segment]
        elif isinstance(current, list):
            if not _INDEX_RE.match(segment):
                raise _ResolveError("reference path is not available: " + path)
            position = int(segment)
            if position >= len(current):
                raise _ResolveError("reference path is not available: " + path)
            current = current[position]
        else:
            raise _ResolveError("reference path is not available: " + path)
    return copy.deepcopy(current)


def _resolve_value(value, prior_public, depth=0):
    if depth > _MAX_DEPTH:
        raise _ResolveError("resolved input nesting is too deep")
    if isinstance(value, dict):
        if "$ref" in value:
            return _resolve_ref(value["$ref"], prior_public)
        return {
            key: _resolve_value(item, prior_public, depth + 1)
            for key, item in value.items()
        }
    if isinstance(value, list):
        return [_resolve_value(item, prior_public, depth + 1) for item in value]
    return value


def _scan_resolved(value, step_id, index, op, depth):
    if depth > _MAX_DEPTH:
        raise _Reject(
            "invalid_params",
            "resolved input nesting is too deep",
            stage="resolve",
            step=step_id,
            step_index=index,
            op=op,
        )
    if isinstance(value, dict):
        if "$ref" in value:
            raise _Reject(
                "invalid_params",
                "unresolved $ref lookup in plan input",
                stage="resolve",
                step=step_id,
                step_index=index,
                op=op,
            )
        if set(value) == resources.REF_KEYS:
            try:
                resources.validate_ref(value)
            except resources.ModelingError as error:
                raise _Reject(
                    "invalid_params",
                    "resource reference is invalid: " + error.message,
                    stage="resolve",
                    step=step_id,
                    step_index=index,
                    op=op,
                ) from error
            return
        for key, item in value.items():
            if not isinstance(key, str):
                raise _Reject(
                    "invalid_params",
                    "resolved input keys must be strings",
                    stage="resolve",
                    step=step_id,
                    step_index=index,
                    op=op,
                )
            if key.startswith("_"):
                raise _Reject(
                    "scope_forbidden",
                    "private fields cannot be supplied in plan input",
                    stage="resolve",
                    step=step_id,
                    step_index=index,
                    op=op,
                )
            if key.lower() in _FORBIDDEN_KEYS:
                raise _Reject(
                    "scope_forbidden",
                    "caller-supplied field is not accepted: " + _short(key, 40),
                    stage="resolve",
                    step=step_id,
                    step_index=index,
                    op=op,
                )
            _scan_resolved(item, step_id, index, op, depth + 1)
        return
    if isinstance(value, list):
        for item in value:
            _scan_resolved(item, step_id, index, op, depth + 1)
        return
    if value is None or isinstance(value, (bool, str, int)):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise _Reject(
                "invalid_params",
                "resolved input numbers must be finite",
                stage="resolve",
                step=step_id,
                step_index=index,
                op=op,
            )
        return
    raise _Reject(
        "invalid_params",
        "resolved input must contain JSON data only",
        stage="resolve",
        step=step_id,
        step_index=index,
        op=op,
    )


def _require_ref_kind(value, kind, label, step_id, index, op):
    try:
        ref = resources.validate_ref(value)
    except resources.ModelingError as error:
        raise _Reject(
            "invalid_params",
            label + " must be a valid resource reference: " + error.message,
            stage="resolve",
            step=step_id,
            step_index=index,
            op=op,
        ) from error
    if ref["kind"] != kind:
        raise _Reject(
            "invalid_params",
            label + " must reference a " + kind + " resource",
            stage="resolve",
            step=step_id,
            step_index=index,
            op=op,
        )
    return ref


def _validate_resolved_args(op, args, step_id, index):
    if not isinstance(args, dict):
        raise _Reject(
            "invalid_params",
            "resolved input must be an object",
            stage="resolve",
            step=step_id,
            step_index=index,
            op=op,
        )
    _scan_resolved(args, step_id, index, op, 0)
    if op in _CREATION_OPS or op == "modeling_modifier_bake":
        if args.get("persistence") != "bake":
            raise _Reject(
                "invalid_params",
                "persistence must be bake",
                stage="resolve",
                step=step_id,
                step_index=index,
                op=op,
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
        targets = args.get("targets")
        if not isinstance(targets, list) or not targets:
            raise _Reject(
                "invalid_params",
                "observe targets must be a non-empty list",
                stage="resolve",
                step=step_id,
                step_index=index,
                op=op,
            )
        normalized = []
        seen = set()
        for item in targets:
            ref = _require_ref_kind(item, "object", "targets", step_id, index, op)
            if ref["id"] in seen:
                raise _Reject(
                    "invalid_params",
                    "observe targets must be distinct",
                    stage="resolve",
                    step=step_id,
                    step_index=index,
                    op=op,
                )
            seen.add(ref["id"])
            normalized.append(ref)
        args["targets"] = normalized


def _verify_action_result(op, raw, step_id, index):
    if not isinstance(raw, dict):
        raise _Reject(
            "unsupported",
            "modeling action returned an invalid receipt",
            stage="execute",
            step=step_id,
            step_index=index,
            op=op,
        )
    if raw.get("ok") is not True:
        failure = raw.get("failure") if isinstance(raw.get("failure"), dict) else {}
        code = failure.get("code")
        if not isinstance(code, str) or not code:
            code = "unsupported"
        detail = (
            raw.get("detail")
            if isinstance(raw.get("detail"), str)
            else "modeling action failed"
        )
        extra = {}
        if failure.get("scene_changed") in (True, False, "unknown"):
            extra["scene_changed"] = failure["scene_changed"]
        if failure.get("recovery") in (
            "rejected_before_write",
            "compensated",
            "needs_recovery",
        ):
            extra["recovery"] = failure["recovery"]
        raise _Reject(
            code,
            detail,
            stage="execute",
            step=step_id,
            step_index=index,
            op=op,
            failure_extra=extra,
        )
    declared = dispatch.DECLARED_ACTIONS.get(op) or {}
    effect = declared.get("effect")
    if raw.get("failure") is not None or raw.get("complete") is not True:
        raise _Reject(
            "unsupported",
            "modeling action receipt is incomplete",
            stage="execute",
            step=step_id,
            step_index=index,
            op=op,
        )
    if effect == "write" and raw.get("committed") is not True:
        raise _Reject(
            "unsupported",
            "modeling action receipt is incomplete",
            stage="execute",
            step=step_id,
            step_index=index,
            op=op,
        )
    if effect == "read" and raw.get("committed") is not False:
        raise _Reject(
            "unsupported",
            "modeling action receipt is incomplete",
            stage="execute",
            step=step_id,
            step_index=index,
            op=op,
        )
    try:
        json.dumps(raw, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as error:
        raise _Reject(
            "unsupported",
            "modeling action receipt is not JSON serializable",
            stage="execute",
            step=step_id,
            step_index=index,
            op=op,
        ) from error


def _public_copy(value, depth=0):
    if depth > 16:
        return None
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            if not isinstance(key, str):
                continue
            if key.startswith("_") or key.lower() in _PRIVATE_NAMES:
                continue
            out[key] = _public_copy(item, depth + 1)
        return out
    if isinstance(value, list):
        return [_public_copy(item, depth + 1) for item in value]
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str):
        return value
    return None


def _public_result(op, raw):
    fields = _OP_PUBLIC_FIELDS.get(op, frozenset())
    out = {}
    for field in fields:
        if field in raw:
            out[field] = _public_copy(raw[field])
    return out


def _step_bindings(step_id, op, raw):
    bindings = {}

    def add(key, path, value):
        try:
            resources.validate_ref(value)
        except resources.ModelingError:
            return
        bindings[key] = path

    affected = raw.get("affected") if isinstance(raw.get("affected"), list) else []
    targets = raw.get("targets") if isinstance(raw.get("targets"), list) else []
    if op in _CREATION_OPS:
        created = raw.get("created") if isinstance(raw.get("created"), dict) else {}
        object_ref = created.get("object")
        if isinstance(object_ref, dict) and affected and affected[0] == object_ref:
            add("object", step_id + ".affected.0", object_ref)
        else:
            add("object", step_id + ".created.object", object_ref)
        add("mesh", step_id + ".created.mesh", created.get("mesh"))
        if "object" not in bindings and affected:
            add("object", step_id + ".affected.0", affected[0])
        if "mesh" not in bindings and len(affected) > 1:
            add("mesh", step_id + ".affected.1", affected[1])
    elif op in _MODIFIER_WRITE_OPS:
        if affected:
            add("object", step_id + ".affected.0", affected[0])
        if raw.get("modifier") is not None:
            add("modifier", step_id + ".modifier", raw.get("modifier"))
    elif op == "modeling_modifier_list":
        if targets:
            add("object", step_id + ".targets.0", targets[0])
        stack = raw.get("stack")
        if isinstance(stack, list):
            for position, entry in enumerate(stack):
                if not isinstance(entry, dict) or entry.get("modifier") is None:
                    continue
                try:
                    resources.validate_ref(entry["modifier"])
                except resources.ModelingError:
                    continue
                bindings["modifier"] = (
                    step_id + ".stack." + str(position) + ".modifier"
                )
                break
    elif op == "modeling_observe":
        if targets:
            add("object", step_id + ".targets.0", targets[0])
    return bindings


def _compact_bounds(bounds):
    if not isinstance(bounds, dict):
        return None
    out = {}
    for key in ("min", "max", "size"):
        raw = bounds.get(key)
        if not isinstance(raw, (list, tuple)) or len(raw) != 3:
            return None
        values = []
        for item in raw:
            if isinstance(item, bool) or not isinstance(item, (int, float)):
                return None
            number = float(item)
            if not math.isfinite(number):
                return None
            values.append(number)
        out[key] = values
    return out


def _observation_summary(step_id, observation):
    if not isinstance(observation, dict):
        return None
    try:
        target = resources.validate_ref(observation.get("target"))
    except resources.ModelingError:
        return None
    view = (
        observation.get("view")
        if observation.get("view") in ("base", "evaluated")
        else None
    )
    coverage = (
        observation.get("coverage")
        if observation.get("coverage") in ("complete", "partial", "unavailable")
        else "unavailable"
    )
    digest = observation.get("digest") if isinstance(observation.get("digest"), str) else None
    if digest is not None:
        digest = digest[:128]
    data = observation.get("data") if isinstance(observation.get("data"), dict) else {}
    counts = {}
    raw_counts = data.get("counts") if isinstance(data.get("counts"), dict) else {}
    for key in _COUNT_KEYS:
        value = raw_counts.get(key)
        if isinstance(value, int) and not isinstance(value, bool) and value >= 0:
            counts[key] = value
    space = data.get("space")
    if not isinstance(space, str) or len(space) > 32:
        space = None
    return {
        "step": step_id,
        "target": target,
        "view": view,
        "digest": digest,
        "coverage": coverage,
        "space": space,
        "counts": counts,
        "bounds": _compact_bounds(data.get("bounds")),
        "empty": data.get("empty") is True,
    }


def _last_observation(step_id, raw):
    observations = raw.get("observations")
    if not isinstance(observations, list) or not observations:
        return None
    return _observation_summary(step_id, observations[-1])


def _execute_plan(steps, caller_id, job_id, state):
    receipts = []
    bindings_map = {}
    public_results = {}
    for step in steps:
        step_id = step["id"]
        op = step["op"]
        index = step["index"]
        try:
            args = _resolve_value(step["input"], public_results)
        except _ResolveError as error:
            raise _Reject(
                "invalid_params",
                str(error),
                stage="resolve",
                step=step_id,
                step_index=index,
                op=op,
            ) from error
        _validate_resolved_args(op, args, step_id, index)
        context = _trusted_context(op, caller_id, job_id)
        effect = (dispatch.DECLARED_ACTIONS.get(op) or {}).get("effect")
        try:
            with dispatch.bound_call(context):
                raw = dispatch.execute(op, args)
        except resources.ModelingError as error:
            code = error.code if isinstance(error.code, str) and error.code else "unsupported"
            raise _Reject(
                code,
                error.message or "bound modeling call failed",
                stage="execute",
                step=step_id,
                step_index=index,
                op=op,
            ) from error
        except Exception as error:
            code = "modeling_recovery_required" if effect == "write" else "unsupported"
            raise _Reject(
                code,
                str(error) or "modeling action failed",
                stage="execute",
                step=step_id,
                step_index=index,
                op=op,
            ) from error
        _verify_action_result(op, raw, step_id, index)
        step_bindings = _step_bindings(step_id, op, raw)
        observation = _last_observation(step_id, raw)
        receipts.append(
            {"id": step_id, "op": op, "bindings": step_bindings, "receipt": raw}
        )
        public_results[step_id] = _public_result(op, raw)
        if step_bindings:
            bindings_map[step_id] = step_bindings
        if observation is not None:
            state["last_observation"] = observation
        state["completed"] += 1
    return receipts, bindings_map


def _save_mainfile(path):
    import bpy

    result = bpy.ops.wm.save_as_mainfile(
        filepath=path, check_existing=False, copy=True
    )
    if isinstance(result, (set, frozenset)) and "FINISHED" not in result:
        raise RuntimeError("Blender did not finish saving model.blend")


def _cleanup_outputs(output_dir, paths):
    for path in paths:
        try:
            if os.path.lexists(path):
                os.remove(path)
        except Exception:
            pass
    try:
        os.rmdir(output_dir)
    except Exception:
        pass


def _persist_outputs(output_dir, receipts_payload):
    try:
        os.mkdir(output_dir)
    except FileExistsError:
        return ("invalid_params", "output_dir must be a new directory")
    except OSError as error:
        return ("batch_save_failed", "cannot create output directory: " + str(error))
    model_path = os.path.join(output_dir, _MODEL_NAME)
    partial_path = os.path.join(output_dir, _PARTIAL_MODEL_NAME)
    receipts_path = os.path.join(output_dir, _RECEIPTS_NAME)
    cleanup = (partial_path, model_path, receipts_path)
    try:
        _save_mainfile(partial_path)
        if not os.path.isfile(partial_path) or os.path.getsize(partial_path) <= 0:
            raise RuntimeError("model.blend was not written")
        if os.path.lexists(model_path):
            raise RuntimeError("refusing to overwrite existing model.blend")
        os.replace(partial_path, model_path)
        if not os.path.isfile(model_path) or os.path.getsize(model_path) <= 0:
            raise RuntimeError("model.blend was not written")
        text = json.dumps(
            receipts_payload,
            ensure_ascii=False,
            allow_nan=False,
            separators=(",", ":"),
        )
        with open(receipts_path, "x", encoding="utf-8", newline="\n") as handle:
            handle.write(text)
        if not os.path.isfile(receipts_path) or os.path.getsize(receipts_path) <= 0:
            raise RuntimeError("receipts.json was not written")
    except Exception as error:
        _cleanup_outputs(output_dir, cleanup)
        return ("batch_save_failed", "cannot write batch output: " + str(error))
    return None


def _failure_receipt(
    stage,
    code,
    detail=None,
    *,
    total=0,
    completed=0,
    last_observation=None,
    reject=None,
):
    failure = {"stage": stage, "code": code if isinstance(code, str) and code else "unsupported"}
    if reject is not None:
        if reject.step is not None:
            failure["step"] = reject.step
        if reject.step_index is not None:
            failure["step_index"] = reject.step_index
        if reject.op is not None:
            failure["op"] = reject.op
        scene_changed = reject.failure_extra.get("scene_changed")
        if scene_changed in (True, False, "unknown"):
            failure["scene_changed"] = scene_changed
        recovery = reject.failure_extra.get("recovery")
        if recovery in ("rejected_before_write", "compensated", "needs_recovery"):
            failure["recovery"] = recovery
    text = str(detail).strip() if detail is not None else ""
    if text:
        failure["detail"] = text[:300]
    return {
        "ok": False,
        "steps": total
        if isinstance(total, int) and not isinstance(total, bool) and total >= 0
        else 0,
        "completed": completed
        if isinstance(completed, int)
        and not isinstance(completed, bool)
        and completed >= 0
        else 0,
        "last_observation": last_observation,
        "output": None,
        "failure": failure,
    }


def run_batch(plan, *, caller_id, job_id, output_dir, allowed_ops):
    """Run one controlled batch on a dedicated empty background factory scene."""
    raw_steps = plan.get("steps") if isinstance(plan, dict) else None
    total = len(raw_steps) if isinstance(raw_steps, list) else 0
    state = {"completed": 0, "last_observation": None}
    phase = "input"
    try:
        caller, job, out_dir, allowed = _validate_inputs(
            caller_id, job_id, output_dir, allowed_ops
        )
        phase = "plan"
        steps = _validate_plan(plan, allowed)
        total = len(steps)
        phase = "environment"
        problem = _environment_error()
        if problem is not None:
            return _failure_receipt(
                "environment", problem[0], problem[1], total=total, completed=0
            )
        phase = "execute"
        receipts, bindings = _execute_plan(steps, caller, job, state)
        phase = "save"
        payload = {"version": 1, "steps": receipts}
        save_error = _persist_outputs(out_dir, payload)
        if save_error is not None:
            return _failure_receipt(
                "save",
                save_error[0],
                save_error[1],
                total=total,
                completed=state["completed"],
                last_observation=state["last_observation"],
            )
        receipt = {
            "ok": True,
            "steps": total,
            "completed": state["completed"],
            "last_observation": state["last_observation"],
            "output": _MODEL_NAME,
            "receipts": _RECEIPTS_NAME,
            "bindings": bindings,
            "failure": None,
        }
        try:
            json.dumps(receipt, ensure_ascii=False, allow_nan=False)
        except (TypeError, ValueError) as error:
            return _failure_receipt(
                "save",
                "batch_save_failed",
                "batch receipt is not JSON serializable: " + str(error),
                total=total,
                completed=state["completed"],
                last_observation=state["last_observation"],
            )
        return receipt
    except _Reject as reject:
        return _failure_receipt(
            reject.stage,
            reject.code,
            reject.detail,
            total=total,
            completed=state["completed"],
            last_observation=state["last_observation"],
            reject=reject,
        )
    except Exception as error:
        return _failure_receipt(
            phase,
            "unsupported",
            "batch rejected an unexpected error: " + str(error),
            total=total,
            completed=state["completed"],
            last_observation=state["last_observation"],
        )
