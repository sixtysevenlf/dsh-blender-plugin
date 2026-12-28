# -*- coding: utf-8 -*-
"""Closed effect action arguments, trusted context, intents and WritePlan derivation.

Pure module: model arguments never carry identity or authorization, trusted host
facts are validated separately, and plans validate through writesets. No bpy import.
"""

from .. import resources, writesets
from . import spec

ROLES = ("main", "sub")
_SCOPE_KINDS = ("exclusive", "resources")


def _require_dict(value, label="args"):
    if not isinstance(value, dict):
        raise resources.ModelingError("invalid_params", label + " must be an object")
    return value


def _check_keys(args, required, optional=()):
    keys = set(args)
    required_set = set(required)
    optional_set = set(optional)
    missing = sorted(required_set - keys)
    extra = sorted(keys - required_set - optional_set)
    if missing or extra:
        raise resources.ModelingError(
            "invalid_params",
            "arguments do not match the declared action schema",
            {"missing": missing, "extra": extra},
        )


def _validate_bool(value, label):
    if not isinstance(value, bool):
        raise resources.ModelingError("invalid_params", label + " must be a boolean", {label: value})
    return value


def _validate_index(value):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise resources.ModelingError("invalid_params", "index must be an integer >= 0", {"index": value})
    return value


def _validate_persistence(value):
    if value not in spec.PERSISTENCE_VALUES:
        raise resources.ModelingError("invalid_params", "persistence must be keep_live or bake", {"persistence": value})
    return value


def _validate_resource(value, label, expected_kind=None):
    ref = resources.validate_ref(value)
    if expected_kind is not None and ref["kind"] != expected_kind:
        raise resources.ModelingError("invalid_params", label + " kind must be " + expected_kind, {"kind": ref["kind"]})
    return ref


def _validate_add_args(args):
    _check_keys(args, ("target", "effect", "parameters", "persistence"), ("consume_cutter",))
    target = _validate_resource(args["target"], "target", "object")
    effect = args["effect"]
    if not isinstance(effect, str) or effect not in spec.EFFECT_KINDS:
        raise resources.ModelingError("invalid_params", "unsupported modifier effect kind", {"effect": effect})
    parameters = spec.validate_parameters(effect, args["parameters"], mode="add")
    persistence = _validate_persistence(args["persistence"])
    consume_cutter = False
    if "consume_cutter" in args:
        consume_cutter = _validate_bool(args["consume_cutter"], "consume_cutter")
    if consume_cutter and effect != "boolean":
        raise resources.ModelingError("invalid_params", "consume_cutter applies only to boolean effects")
    return {
        "target": target,
        "effect": effect,
        "parameters": parameters,
        "persistence": persistence,
        "consume_cutter": consume_cutter,
    }


def _validate_set_args(args):
    _check_keys(args, ("target", "modifier", "parameters"))
    target = _validate_resource(args["target"], "target", "object")
    modifier = _validate_resource(args["modifier"], "modifier", "modifier")
    normalized, _kinds = spec.resolve_set_parameters(args["parameters"])
    return {"target": target, "modifier": modifier, "parameters": normalized}


def validate_effect_action_args(op, args):
    """Validate model arguments against the closed effect action schema."""
    if op not in spec.ACTION_NAMES:
        raise resources.ModelingError("unsupported", "unsupported modeling effect action", {"op": op})
    args = _require_dict(args)
    if op == spec.EFFECT_LIST:
        _check_keys(args, ("target",))
        return {"target": _validate_resource(args["target"], "target", "object")}
    if op == spec.EFFECT_ADD:
        return _validate_add_args(args)
    if op == spec.EFFECT_SET:
        return _validate_set_args(args)
    if op == spec.EFFECT_MOVE:
        _check_keys(args, ("target", "modifier", "index"))
        return {
            "target": _validate_resource(args["target"], "target", "object"),
            "modifier": _validate_resource(args["modifier"], "modifier", "modifier"),
            "index": _validate_index(args["index"]),
        }
    if op == spec.EFFECT_ENABLE:
        _check_keys(args, ("target", "modifier", "enabled"))
        return {
            "target": _validate_resource(args["target"], "target", "object"),
            "modifier": _validate_resource(args["modifier"], "modifier", "modifier"),
            "enabled": _validate_bool(args["enabled"], "enabled"),
        }
    if op == spec.EFFECT_REMOVE:
        _check_keys(args, ("target", "modifier"))
        return {
            "target": _validate_resource(args["target"], "target", "object"),
            "modifier": _validate_resource(args["modifier"], "modifier", "modifier"),
        }
    if op == spec.EFFECT_BAKE:
        _check_keys(args, ("target", "modifier", "persistence"))
        if args["persistence"] != "bake":
            raise resources.ModelingError("invalid_params", "persistence must be bake", {"persistence": args["persistence"]})
        return {
            "target": _validate_resource(args["target"], "target", "object"),
            "modifier": _validate_resource(args["modifier"], "modifier", "modifier"),
            "persistence": "bake",
        }
    raise resources.ModelingError("unsupported", "unsupported modeling effect action", {"op": op})


def _nonblank(value):
    return isinstance(value, str) and value.strip() != ""


def _valid_checkpoint(value):
    return (
        isinstance(value, dict)
        and value.get("verified") is True
        and _nonblank(value.get("id"))
        and _nonblank(value.get("identity"))
        and _nonblank(value.get("digest"))
    )


def _required_scope_ids(op, params):
    ids = [params["target"]["id"]]
    if params.get("modifier") is not None:
        ids.append(params["modifier"]["id"])
    if op == spec.EFFECT_ADD and params.get("effect") == "boolean" and params.get("consume_cutter") is True:
        cutter = params["parameters"].get("cutter")
        if cutter is not None:
            ids.append(cutter["id"])
    return ids


def validate_effect_trusted_context(op, params, context):
    """Validate trusted caller/session/scope/checkpoint facts separately from model args."""
    if op not in spec.ACTION_NAMES:
        raise resources.ModelingError("unsupported", "unsupported modeling effect action", {"op": op})
    if not isinstance(context, dict):
        raise resources.ModelingError("caller_identity_required", "trusted caller context is required")
    caller = context.get("caller")
    if not isinstance(caller, dict) or not _nonblank(caller.get("id")) or caller.get("role") not in ROLES:
        raise resources.ModelingError("caller_identity_required", "trusted caller identity is required")
    session = context.get("session")
    if not isinstance(session, dict) or not _nonblank(session.get("id")):
        raise resources.ModelingError("session_required", "an active trusted session is required")
    if session.get("active") is not True:
        raise resources.ModelingError("session_not_ready", "session is not active")
    if session.get("authorized") is not True:
        raise resources.ModelingError("scope_forbidden", "session is not authorized")
    normalized = {
        "caller": {"id": caller["id"], "role": caller["role"]},
        "session": {"id": session["id"], "active": True, "authorized": True},
        "scope": None,
        "checkpoint": None,
    }
    if op == spec.EFFECT_LIST:
        return normalized
    consuming = op == spec.EFFECT_ADD and params.get("consume_cutter") is True
    if consuming and params.get("persistence") != "bake":
        raise resources.ModelingError(
            "invalid_params", "consume_cutter requires persistence=bake", {"persistence": params.get("persistence")}
        )
    scope = context.get("scope")
    if not isinstance(scope, dict) or not _nonblank(scope.get("id")) or scope.get("kind") not in _SCOPE_KINDS:
        raise resources.ModelingError("scope_forbidden", "a trusted write scope is required")
    if scope.get("kind") == "exclusive":
        normalized["scope"] = {"id": scope["id"], "kind": "exclusive"}
    else:
        scope_resources = scope.get("resources")
        if not isinstance(scope_resources, list) or not all(_nonblank(item) for item in scope_resources):
            raise resources.ModelingError("scope_forbidden", "resource scope is malformed")
        missing = [resource_id for resource_id in _required_scope_ids(op, params) if resource_id not in scope_resources]
        if missing:
            raise resources.ModelingError("scope_forbidden", "write scope does not cover required resources", {"missing": missing})
        normalized["scope"] = {"id": scope["id"], "kind": "resources", "resources": list(scope_resources)}
    checkpoint = context.get("checkpoint")
    if _valid_checkpoint(checkpoint):
        normalized["checkpoint"] = {
            "id": checkpoint["id"],
            "verified": True,
            "identity": checkpoint["identity"],
            "digest": checkpoint["digest"],
        }
    if consuming and normalized["checkpoint"] is None:
        raise resources.ModelingError("unsupported", "consume_cutter requires a verified checkpoint fact")
    return normalized


def build_effect_intent(op, args):
    """Build a reviewable EditIntent {verb, targets, parameters, effects, persistence}."""
    params = validate_effect_action_args(op, args)
    if op == spec.EFFECT_LIST:
        return {
            "verb": op,
            "targets": [params["target"]],
            "parameters": {},
            "effects": ["read_modifier_stack"],
            "persistence": None,
        }
    if op == spec.EFFECT_ADD:
        effect = params["effect"]
        persistence = params["persistence"]
        consume_cutter = params["consume_cutter"]
        targets = [params["target"]]
        if effect == "boolean":
            targets.append(params["parameters"]["cutter"])
        parameters = {"effect": effect}
        parameters.update(params["parameters"])
        parameters["persistence"] = persistence
        parameters["consume_cutter"] = consume_cutter
        effects = ["create_modifier:" + effect]
        if effect == "boolean":
            effects.append("reference_cutter")
        if persistence == "bake":
            effects.append("bake_modifier")
        if consume_cutter:
            effects.append("consume_cutter")
        return {
            "verb": op,
            "targets": targets,
            "parameters": parameters,
            "effects": effects,
            "persistence": persistence,
        }
    targets = [params["target"], params["modifier"]]
    if op == spec.EFFECT_SET:
        return {
            "verb": op,
            "targets": targets,
            "parameters": dict(params["parameters"]),
            "effects": ["update_modifier_parameters"],
            "persistence": None,
        }
    if op == spec.EFFECT_MOVE:
        return {
            "verb": op,
            "targets": targets,
            "parameters": {"index": params["index"]},
            "effects": ["reorder_modifier_stack"],
            "persistence": None,
        }
    if op == spec.EFFECT_ENABLE:
        return {
            "verb": op,
            "targets": targets,
            "parameters": {"enabled": params["enabled"]},
            "effects": ["toggle_modifier"],
            "persistence": None,
        }
    if op == spec.EFFECT_REMOVE:
        return {
            "verb": op,
            "targets": targets,
            "parameters": {},
            "effects": ["remove_modifier"],
            "persistence": None,
        }
    return {
        "verb": op,
        "targets": targets,
        "parameters": {},
        "effects": ["bake_modifier"],
        "persistence": "bake",
    }


def _unique(items):
    out = []
    for item in items:
        if item not in out:
            out.append(item)
    return out


def _plan_scope(trusted, op, writes):
    scope = trusted["scope"]
    if scope["kind"] == "resources":
        return {"kind": "resources", "resources": list(scope["resources"])}
    if op == spec.EFFECT_SET:
        return {"kind": "exclusive", "resources": list(writes)}
    return {"kind": "exclusive"}


def build_effect_write_plan(op, args, context):
    """Validate args and trusted facts, then produce an effect WritePlan draft."""
    if op not in spec.ACTION_NAMES or op == spec.EFFECT_LIST:
        raise resources.ModelingError("invalid_params", "action has no write plan", {"op": op})
    params = validate_effect_action_args(op, args)
    trusted = validate_effect_trusted_context(op, params, context)
    intent = build_effect_intent(op, args)
    consuming = op == spec.EFFECT_ADD and params.get("consume_cutter") is True
    target_id = params["target"]["id"]
    modifier = params.get("modifier")
    modifier_id = modifier["id"] if modifier is not None else None
    cutter_id = None
    if op == spec.EFFECT_ADD and params.get("effect") == "boolean":
        cutter_id = params["parameters"]["cutter"]["id"]
    elif op == spec.EFFECT_SET and "cutter" in params["parameters"]:
        cutter_id = params["parameters"]["cutter"]["id"]
    reads = [target_id]
    if modifier_id is not None:
        reads.append(modifier_id)
    if cutter_id is not None:
        reads.append(cutter_id)
    writes = [target_id]
    if modifier_id is not None:
        writes.append(modifier_id)
    consumes = [cutter_id] if consuming and cutter_id is not None else []
    deletes = list(consumes)
    if op in (spec.EFFECT_REMOVE, spec.EFFECT_BAKE) and modifier_id is not None:
        deletes.append(modifier_id)
    affected = [target_id]
    if modifier_id is not None:
        affected.append(modifier_id)
    if consuming and cutter_id is not None:
        affected.append(cutter_id)
    return {
        "verb": op,
        "persistence": params.get("persistence"),
        "targets": intent["targets"],
        "parameters": intent["parameters"],
        "effects": intent["effects"],
        "reads": _unique(reads),
        "writes": _unique(writes),
        "consumes": _unique(consumes),
        "deletes": _unique(deletes),
        "affected": _unique(affected),
        "creates_modifier": op == spec.EFFECT_ADD,
        "requires_checkpoint": consuming,
        "consuming": consuming,
        "exclusive_scope": trusted["scope"]["kind"] == "exclusive",
        "scope": _plan_scope(trusted, op, writes),
        "intent": intent,
    }


def derive_effect_write_plan(op, args, context):
    """Build and validate a versioned WritePlan for an effect write action."""
    draft = build_effect_write_plan(op, args, context)
    plan = {
        "version": writesets.PLAN_VERSION,
        "validated": True,
        "verb": op,
        "reads": list(draft["reads"]),
        "writes": list(draft["writes"]),
        "consumes": list(draft["consumes"]),
        "deletes": list(draft["deletes"]),
        "affected": list(draft["affected"]),
        "scope": dict(draft["scope"]),
        "exclusive_scope": draft["exclusive_scope"],
        "global_reads": [],
        "global_writes": [],
        "dependencies": {},
        "reasons": [],
        "unbounded": False,
        "intent": draft["intent"],
    }
    return writesets.validate_write_plan(plan)
