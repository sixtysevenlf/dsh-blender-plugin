# -*- coding: utf-8 -*-
"""Receipt-safe result verification, public projection, bindings and summaries.

Only verified success receipts are projected into the small public per-step
result that later $ref lookups may traverse; private/internal fields are dropped.
The compact batch receipt keeps last-observation summaries and explicit binding
paths (such as a modifier path) while raw action receipts stay in receipts.json.
"""

import json
import math

from .. import resources
from . import dispatch
from .batch_io import MODEL_NAME, RECEIPTS_NAME
from .batch_validation import (
    _CREATION_OPS,
    _MODIFIER_WRITE_OPS,
    _OP_PUBLIC_FIELDS,
    _PRIVATE_NAMES,
    BatchReject,
)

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


def _execute_reject(code, detail, step_id, index, op, failure_extra=None):
    return BatchReject(
        code,
        detail,
        stage="execute",
        step=step_id,
        step_index=index,
        op=op,
        failure_extra=failure_extra,
    )


def verify_action_result(op, raw, step_id, index):
    if not isinstance(raw, dict):
        raise _execute_reject(
            "unsupported",
            "modeling action returned an invalid receipt",
            step_id,
            index,
            op,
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
        raise _execute_reject(code, detail, step_id, index, op, extra)
    declared = dispatch.DECLARED_ACTIONS.get(op) or {}
    effect = declared.get("effect")
    if raw.get("failure") is not None or raw.get("complete") is not True:
        raise _execute_reject(
            "unsupported",
            "modeling action receipt is incomplete",
            step_id,
            index,
            op,
        )
    if effect == "write" and raw.get("committed") is not True:
        raise _execute_reject(
            "unsupported",
            "modeling action receipt is incomplete",
            step_id,
            index,
            op,
        )
    if effect == "read" and raw.get("committed") is not False:
        raise _execute_reject(
            "unsupported",
            "modeling action receipt is incomplete",
            step_id,
            index,
            op,
        )
    try:
        json.dumps(raw, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError) as error:
        raise _execute_reject(
            "unsupported",
            "modeling action receipt is not JSON serializable",
            step_id,
            index,
            op,
        ) from error


def public_copy(value, depth=0):
    if depth > 16:
        return None
    if isinstance(value, dict):
        out = {}
        for key, item in value.items():
            if not isinstance(key, str):
                continue
            if key.startswith("_") or key.lower() in _PRIVATE_NAMES:
                continue
            out[key] = public_copy(item, depth + 1)
        return out
    if isinstance(value, list):
        return [public_copy(item, depth + 1) for item in value]
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, str):
        return value
    return None


def public_result(op, raw):
    fields = _OP_PUBLIC_FIELDS.get(op, frozenset())
    out = {}
    for field in fields:
        if field in raw:
            out[field] = public_copy(raw[field])
    return out


def step_bindings(step_id, op, raw):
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


def compact_bounds(bounds):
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


def observation_summary(step_id, observation):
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
        "bounds": compact_bounds(data.get("bounds")),
        "empty": data.get("empty") is True,
    }


def last_observation(step_id, raw):
    observations = raw.get("observations")
    if not isinstance(observations, list) or not observations:
        return None
    return observation_summary(step_id, observations[-1])


def success_receipt(total, completed, last_observation, bindings):
    receipt = {
        "ok": True,
        "steps": total,
        "completed": completed,
        "last_observation": last_observation,
        "output": MODEL_NAME,
        "receipts": RECEIPTS_NAME,
        "bindings": bindings,
        "failure": None,
    }
    json.dumps(receipt, ensure_ascii=False, allow_nan=False)
    return receipt


def failure_receipt(
    stage,
    code,
    detail=None,
    *,
    total=0,
    completed=0,
    last_observation=None,
    reject=None,
):
    failure = {
        "stage": stage,
        "code": code if isinstance(code, str) and code else "unsupported",
    }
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
