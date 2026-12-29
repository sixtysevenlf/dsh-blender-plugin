# -*- coding: utf-8 -*-
"""Pure modeling edit intents, parameter validation and write plans for the modifier slice.

This module mirrors the frozen 1.5 action declarations: only declared fields and
types are accepted, model-supplied identity/authorization fields are rejected, and
trusted caller/session/scope/checkpoint facts are validated separately from model
arguments. It imports no bpy and returns JSON-serializable dictionaries.
"""

import math

from . import resources

MODIFIER_LIST = "modeling_modifier_list"
BEVEL_ADD = "modeling_bevel_add"
BEVEL_SET = "modeling_bevel_set"
MODIFIER_MOVE = "modeling_modifier_move"
MODIFIER_ENABLE = "modeling_modifier_enable"
MODIFIER_REMOVE = "modeling_modifier_remove"
MODIFIER_BAKE = "modeling_modifier_bake"
BOOLEAN_ADD = "modeling_boolean_add"
GN_CATALOG = "modeling_gn_catalog"
GN_INSPECT = "modeling_gn_inspect"
GN_SAMPLE = "modeling_gn_sample"
GN_CREATE = "modeling_gn_create"
GN_ADD = "modeling_gn_add"
GN_PROPERTY = "modeling_gn_property"
GN_DEFAULT = "modeling_gn_default"
GN_CONNECT = "modeling_gn_connect"
GN_EXPOSE = "modeling_gn_expose"
GN_ATTACH = "modeling_gn_attach"
GN_VALUE = "modeling_gn_value"

READ_ACTIONS = (MODIFIER_LIST,)
WRITE_ACTIONS = (
    BEVEL_ADD,
    BEVEL_SET,
    MODIFIER_MOVE,
    MODIFIER_ENABLE,
    MODIFIER_REMOVE,
    MODIFIER_BAKE,
    BOOLEAN_ADD,
)
ACTION_NAMES = (MODIFIER_LIST,) + WRITE_ACTIONS
GN_READ_ACTIONS = (GN_CATALOG, GN_INSPECT, GN_SAMPLE)
GN_GRAPH_ACTIONS = (GN_ADD, GN_PROPERTY, GN_DEFAULT, GN_CONNECT, GN_EXPOSE)
GN_WRITE_ACTIONS = (GN_CREATE, GN_ADD, GN_PROPERTY, GN_DEFAULT, GN_CONNECT, GN_EXPOSE, GN_ATTACH, GN_VALUE)
GN_ACTIONS = GN_READ_ACTIONS + GN_WRITE_ACTIONS
GN_SOCKET_TYPES = ("NodeSocketInt", "NodeSocketFloat", "NodeSocketGeometry")
GN_DIRECTIONS = ("INPUT", "OUTPUT")
PERSISTENCE_VALUES = ("keep_live", "bake")
BOOLEAN_OPERATIONS = ("difference", "union", "intersect")
SEGMENTS_MIN = 1
SEGMENTS_MAX = 64
ROLES = ("main", "sub")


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


def _is_finite_number(value):
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(float(value))
    )


def _validate_width_mm(value):
    if not _is_finite_number(value) or float(value) <= 0.0:
        raise resources.ModelingError("invalid_params", "width_mm must be a finite number > 0", {"width_mm": value})
    return float(value)


def _validate_segments(value):
    if isinstance(value, bool) or not isinstance(value, int) or not (SEGMENTS_MIN <= value <= SEGMENTS_MAX):
        raise resources.ModelingError(
            "invalid_params",
            "segments must be an integer in [%d, %d]" % (SEGMENTS_MIN, SEGMENTS_MAX),
            {"segments": value},
        )
    return value


def _validate_angle_deg(value):
    if not _is_finite_number(value) or not (0.0 <= float(value) <= 180.0):
        raise resources.ModelingError("invalid_params", "angle_deg must be a finite number in [0, 180]", {"angle_deg": value})
    return float(value)


def _validate_persistence(value, *, const=None):
    if value not in PERSISTENCE_VALUES:
        raise resources.ModelingError("invalid_params", "persistence must be keep_live or bake", {"persistence": value})
    if const is not None and value != const:
        raise resources.ModelingError("invalid_params", "persistence must be " + const, {"persistence": value})
    return value


def _validate_bool(value, label):
    if not isinstance(value, bool):
        raise resources.ModelingError("invalid_params", label + " must be a boolean", {label: value})
    return value


def _validate_index(value):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise resources.ModelingError("invalid_params", "index must be an integer >= 0", {"index": value})
    return value


def _validate_resource(value, label, expected_kind=None):
    ref = resources.validate_ref(value)
    if expected_kind is not None and ref["kind"] != expected_kind:
        raise resources.ModelingError(
            "invalid_params",
            label + " kind must be " + expected_kind,
            {"kind": ref["kind"]},
        )
    return ref


def _validate_target_modifier(args, op, optional=()):
    return {
        "target": _validate_resource(args["target"], "target", "object"),
        "modifier": _validate_resource(args["modifier"], "modifier", "modifier"),
    }


def _validate_bevel_add_args(args):
    _check_keys(args, ("target", "width_mm", "segments", "angle_deg", "persistence"))
    return {
        "target": _validate_resource(args["target"], "target", "object"),
        "width_mm": _validate_width_mm(args["width_mm"]),
        "segments": _validate_segments(args["segments"]),
        "angle_deg": _validate_angle_deg(args["angle_deg"]),
        "persistence": _validate_persistence(args["persistence"]),
    }


def _validate_bevel_set_args(args):
    _check_keys(args, ("target", "modifier"), ("width_mm", "segments", "angle_deg"))
    params = {
        "target": _validate_resource(args["target"], "target", "object"),
        "modifier": _validate_resource(args["modifier"], "modifier", "modifier"),
    }
    provided = [key for key in ("width_mm", "segments", "angle_deg") if key in args]
    if not provided:
        raise resources.ModelingError(
            "invalid_params",
            "at least one of width_mm, segments, angle_deg is required",
            {"requireOneOf": ["width_mm", "segments", "angle_deg"]},
        )
    if "width_mm" in args:
        params["width_mm"] = _validate_width_mm(args["width_mm"])
    if "segments" in args:
        params["segments"] = _validate_segments(args["segments"])
    if "angle_deg" in args:
        params["angle_deg"] = _validate_angle_deg(args["angle_deg"])
    return params


def _validate_boolean_add_args(args):
    _check_keys(args, ("target", "cutter", "operation", "persistence"), ("consume_cutter",))
    target = _validate_resource(args["target"], "target", "object")
    cutter = _validate_resource(args["cutter"], "cutter", "object")
    if target["id"] == cutter["id"]:
        raise resources.ModelingError("invalid_params", "cutter must differ from target")
    operation = args["operation"]
    if operation not in BOOLEAN_OPERATIONS:
        raise resources.ModelingError(
            "invalid_params",
            "operation must be difference, union or intersect",
            {"operation": operation},
        )
    consume_cutter = (
        _validate_bool(args["consume_cutter"], "consume_cutter")
        if "consume_cutter" in args
        else False
    )
    return {
        "target": target,
        "cutter": cutter,
        "operation": operation,
        "persistence": _validate_persistence(args["persistence"]),
        "consume_cutter": consume_cutter,
    }


def validate_action_args(op, args):
    """Validate model arguments against the frozen declaration; return normalized params."""
    if op not in ACTION_NAMES:
        raise resources.ModelingError("unsupported", "unsupported modeling action", {"op": op})
    args = _require_dict(args)
    if op == MODIFIER_LIST:
        _check_keys(args, ("target",))
        return {"target": _validate_resource(args["target"], "target", "object")}
    if op == BEVEL_ADD:
        return _validate_bevel_add_args(args)
    if op == BEVEL_SET:
        return _validate_bevel_set_args(args)
    if op == MODIFIER_MOVE:
        _check_keys(args, ("target", "modifier", "index"))
        params = _validate_target_modifier(args, op)
        params["index"] = _validate_index(args["index"])
        return params
    if op == MODIFIER_ENABLE:
        _check_keys(args, ("target", "modifier", "enabled"))
        params = _validate_target_modifier(args, op)
        params["enabled"] = _validate_bool(args["enabled"], "enabled")
        return params
    if op == MODIFIER_REMOVE:
        _check_keys(args, ("target", "modifier"))
        return _validate_target_modifier(args, op)
    if op == MODIFIER_BAKE:
        _check_keys(args, ("target", "modifier", "persistence"))
        params = _validate_target_modifier(args, op)
        params["persistence"] = _validate_persistence(args["persistence"], const="bake")
        return params
    if op == BOOLEAN_ADD:
        return _validate_boolean_add_args(args)
    raise resources.ModelingError("unsupported", "unsupported modeling action", {"op": op})


def is_consuming(op, params):
    """True only for an explicit boolean_add intent that declares consume_cutter."""
    return op == BOOLEAN_ADD and params.get("consume_cutter") is True


def required_scope_ids(op, params):
    """Resource ids a trusted write scope must cover for this action intent."""
    ids = [params["target"]["id"]]
    if params.get("modifier") is not None:
        ids.append(params["modifier"]["id"])
    if is_consuming(op, params) and params.get("cutter") is not None:
        ids.append(params["cutter"]["id"])
    return ids


def boolean_consumption_requirements(op, params):
    """Explicit consumption requirements for boolean_add; other actions have none."""
    if op != BOOLEAN_ADD:
        raise resources.ModelingError("invalid_params", "boolean consumption applies only to boolean_add", {"op": op})
    consuming = params.get("consume_cutter") is True
    return {
        "consuming": consuming,
        "persistence_required": "bake" if consuming else None,
        "requires_checkpoint": consuming,
        "required_scope_ids": required_scope_ids(op, params),
        "consumes": [params["cutter"]["id"]] if consuming else [],
    }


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


def validate_trusted_context(op, params, context):
    """Validate trusted host facts separately from model arguments; fail closed."""
    if op not in ACTION_NAMES:
        raise resources.ModelingError("unsupported", "unsupported modeling action", {"op": op})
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
    if op in READ_ACTIONS:
        return normalized
    consuming = is_consuming(op, params)
    if consuming and params.get("persistence") != "bake":
        raise resources.ModelingError(
            "invalid_params",
            "consume_cutter requires persistence=bake",
            {"persistence": params.get("persistence")},
        )
    scope = context.get("scope")
    if not isinstance(scope, dict) or not _nonblank(scope.get("id")) or scope.get("kind") not in ("exclusive", "resources"):
        raise resources.ModelingError("scope_forbidden", "a trusted write scope is required")
    if scope.get("kind") == "exclusive":
        normalized["scope"] = {"id": scope["id"], "kind": "exclusive"}
    else:
        scope_resources = scope.get("resources")
        if not isinstance(scope_resources, list) or not all(_nonblank(item) for item in scope_resources):
            raise resources.ModelingError("scope_forbidden", "resource scope is malformed")
        missing = [resource_id for resource_id in required_scope_ids(op, params) if resource_id not in scope_resources]
        if missing:
            raise resources.ModelingError(
                "scope_forbidden",
                "write scope does not cover required resources",
                {"missing": missing},
            )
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
        raise resources.ModelingError(
            "unsupported",
            "consume_cutter requires a verified checkpoint fact",
        )
    return normalized


def _intent_effects(op, params):
    if op == BEVEL_ADD:
        effects = ["create_modifier:bevel"]
        if params.get("persistence") == "bake":
            effects.append("bake_modifier")
        return effects
    if op == BEVEL_SET:
        return ["update_modifier_parameters"]
    if op == MODIFIER_MOVE:
        return ["reorder_modifier_stack"]
    if op == MODIFIER_ENABLE:
        return ["toggle_modifier"]
    if op == MODIFIER_REMOVE:
        return ["remove_modifier"]
    if op == MODIFIER_BAKE:
        return ["bake_modifier"]
    if op == BOOLEAN_ADD:
        effects = ["create_modifier:boolean", "reference_cutter"]
        if params.get("persistence") == "bake":
            effects.append("bake_modifier")
        if params.get("consume_cutter") is True:
            effects.append("consume_cutter")
        return effects
    return []


def build_edit_intent(op, args):
    """Build a reviewable EditIntent {verb, targets, parameters, effects, persistence}."""
    params = validate_action_args(op, args)
    if op in READ_ACTIONS:
        return {
            "verb": op,
            "targets": [params["target"]],
            "parameters": {},
            "effects": ["read_modifier_stack"],
            "persistence": None,
        }
    targets = [params["target"]]
    if params.get("modifier") is not None:
        targets.append(params["modifier"])
    if params.get("cutter") is not None:
        targets.append(params["cutter"])
    parameters = {
        key: value
        for key, value in params.items()
        if key not in ("target", "modifier", "cutter")
    }
    return {
        "verb": op,
        "targets": targets,
        "parameters": parameters,
        "effects": _intent_effects(op, params),
        "persistence": params.get("persistence"),
    }


def build_write_plan(op, args, context):
    """Validate args and trusted facts, then produce a WritePlan for a write action."""
    if op not in WRITE_ACTIONS:
        raise resources.ModelingError("invalid_params", "action has no write plan", {"op": op})
    params = validate_action_args(op, args)
    trusted = validate_trusted_context(op, params, context)
    intent = build_edit_intent(op, args)
    consuming = is_consuming(op, params)
    modifier_id = params["modifier"]["id"] if params.get("modifier") is not None else None
    cutter_id = params["cutter"]["id"] if params.get("cutter") is not None else None
    reads = [params["target"]["id"]]
    if modifier_id is not None:
        reads.append(modifier_id)
    if cutter_id is not None:
        reads.append(cutter_id)
    writes = [params["target"]["id"]]
    if modifier_id is not None:
        writes.append(modifier_id)
    consumes = [cutter_id] if consuming and cutter_id is not None else []
    deletes = []
    if consuming and cutter_id is not None:
        deletes.append(cutter_id)
    if op in (MODIFIER_REMOVE, MODIFIER_BAKE) and modifier_id is not None:
        deletes.append(modifier_id)
    return {
        "verb": op,
        "persistence": params.get("persistence"),
        "targets": intent["targets"],
        "parameters": intent["parameters"],
        "effects": intent["effects"],
        "reads": reads,
        "writes": writes,
        "consumes": consumes,
        "deletes": deletes,
        "creates_modifier": op in (BEVEL_ADD, BOOLEAN_ADD),
        "requires_checkpoint": consuming,
        "consuming": consuming,
        "exclusive_scope": trusted["scope"]["kind"] == "exclusive",
    }


def _gn_text(value, label):
    if not isinstance(value, str) or value.strip() == "":
        raise resources.ModelingError("invalid_params", label + " must be a non-empty string", {label: value})
    return value


def _gn_number(value, label):
    if not _is_finite_number(value):
        raise resources.ModelingError("invalid_params", label + " must be a finite number", {label: value})
    return value


def _gn_ref(value, label, kind):
    ref = _validate_resource(value, label, kind)
    return ref


def _gn_shared(args):
    if "shared" not in args:
        return False
    value = args["shared"]
    if not isinstance(value, bool):
        raise resources.ModelingError("invalid_params", "shared must be a boolean", {"shared": value})
    return value


def validate_gn_action_args(op, args):
    """Validate closed geometry nodes write arguments without touching the scene."""
    if op not in GN_WRITE_ACTIONS:
        raise resources.ModelingError("invalid_params", "geometry nodes write action is required", {"op": op})
    args = _require_dict(args)
    if op == GN_CREATE:
        _check_keys(args, ("target",), ("name",))
        params = {"target": _gn_ref(args["target"], "target", "object")}
        if "name" in args:
            params["name"] = _gn_text(args["name"], "name")
        return params
    if op == GN_ATTACH:
        _check_keys(args, ("target", "tree"))
        return {
            "target": _gn_ref(args["target"], "target", "object"),
            "tree": _gn_ref(args["tree"], "tree", "node_tree"),
        }
    if op == GN_VALUE:
        _check_keys(args, ("target", "tree", "identifier", "value"))
        return {
            "target": _gn_ref(args["target"], "target", "object"),
            "tree": _gn_ref(args["tree"], "tree", "node_tree"),
            "identifier": _gn_text(args["identifier"], "identifier"),
            "value": _gn_number(args["value"], "value"),
        }
    if op == GN_ADD:
        _check_keys(args, ("target", "node_type"), ("shared",))
        return {
            "target": _gn_ref(args["target"], "target", "node_tree"),
            "node_type": _gn_text(args["node_type"], "node_type"),
            "shared": _gn_shared(args),
        }
    if op == GN_PROPERTY:
        _check_keys(args, ("target", "node", "property", "choice"), ("shared",))
        return {
            "target": _gn_ref(args["target"], "target", "node_tree"),
            "node": _gn_text(args["node"], "node"),
            "property": _gn_text(args["property"], "property"),
            "choice": _gn_text(args["choice"], "choice"),
            "shared": _gn_shared(args),
        }
    if op == GN_DEFAULT:
        _check_keys(args, ("target", "node", "socket", "value"), ("shared",))
        return {
            "target": _gn_ref(args["target"], "target", "node_tree"),
            "node": _gn_text(args["node"], "node"),
            "socket": _gn_text(args["socket"], "socket"),
            "value": _gn_number(args["value"], "value"),
            "shared": _gn_shared(args),
        }
    if op == GN_CONNECT:
        _check_keys(args, ("target", "source", "destination"), ("shared",))
        return {
            "target": _gn_ref(args["target"], "target", "node_tree"),
            "source": _gn_text(args["source"], "source"),
            "destination": _gn_text(args["destination"], "destination"),
            "shared": _gn_shared(args),
        }
    _check_keys(args, ("target", "name", "socket_type", "direction"), ("default_value", "minimum", "maximum", "shared"))
    socket_type = args["socket_type"]
    if socket_type not in GN_SOCKET_TYPES:
        raise resources.ModelingError("invalid_params", "socket_type is not supported", {"socket_type": socket_type})
    direction = args["direction"]
    if direction not in GN_DIRECTIONS:
        raise resources.ModelingError("invalid_params", "direction must be INPUT or OUTPUT", {"direction": direction})
    params = {
        "target": _gn_ref(args["target"], "target", "node_tree"),
        "name": _gn_text(args["name"], "name"),
        "socket_type": socket_type,
        "direction": direction,
        "shared": _gn_shared(args),
    }
    for key in ("default_value", "minimum", "maximum"):
        if key in args:
            params[key] = _gn_number(args[key], key)
    return params


GLOBAL_STATE_EFFECTS = ("scene.active_object", "scene.selection", "scene.render_settings")
INTERNAL_VERBS = (
    "mesh_data_write",
    "material_write",
    "gn_graph_write",
    "gn_instance_write",
    "gn_create",
    "gn_attach",
    "global_state_write",
)


def build_internal_intent(verb, targets=None, *, effect=None, parameters=None, persistence=None):
    """Build a structured internal EditIntent for non-1.5 kernel effects."""
    if verb not in INTERNAL_VERBS:
        raise resources.ModelingError("invalid_params", "unknown internal intent verb", {"verb": verb})
    refs = [resources.validate_ref(ref) for ref in (targets or [])]
    if verb in ("mesh_data_write", "material_write", "gn_graph_write"):
        expected = {"mesh_data_write": "mesh", "material_write": "material", "gn_graph_write": "node_tree"}[verb]
        if len(refs) != 1 or refs[0]["kind"] != expected:
            raise resources.ModelingError("invalid_params", verb + " requires one " + expected + " target")
        return {
            "verb": verb,
            "targets": refs,
            "parameters": dict(parameters or {}),
            "effects": [verb],
            "persistence": persistence,
        }
    if verb == "gn_create":
        if len(refs) != 1 or refs[0]["kind"] != "object":
            raise resources.ModelingError("invalid_params", "gn_create requires one object target")
        return {
            "verb": verb,
            "targets": refs,
            "parameters": dict(parameters or {}),
            "effects": ["gn_create"],
            "persistence": None,
        }
    if verb == "gn_attach":
        if len(refs) != 2 or refs[0]["kind"] != "object" or refs[1]["kind"] != "node_tree":
            raise resources.ModelingError("invalid_params", "gn_attach requires object and node_tree targets")
        return {
            "verb": verb,
            "targets": refs,
            "parameters": dict(parameters or {}),
            "effects": ["gn_attach"],
            "persistence": None,
        }
    if verb == "gn_instance_write":
        if len(refs) != 2 or refs[0]["kind"] != "object" or refs[1]["kind"] != "modifier":
            raise resources.ModelingError("invalid_params", "gn_instance_write requires object and modifier targets")
        return {
            "verb": verb,
            "targets": refs,
            "parameters": dict(parameters or {}),
            "effects": [verb],
            "persistence": persistence,
        }
    if effect not in GLOBAL_STATE_EFFECTS:
        raise resources.ModelingError("invalid_params", "unknown global state effect", {"effect": effect})
    return {
        "verb": verb,
        "targets": [],
        "parameters": {"key": effect},
        "effects": ["global:" + effect],
        "persistence": None,
    }


def build_custom_intent(verb, *, targets=None, parameters=None):
    """Build an unbounded custom intent; planning marks it exclusive."""
    if not isinstance(verb, str) or not verb.strip():
        raise resources.ModelingError("invalid_params", "custom intent verb must be non-empty")
    refs = [resources.validate_ref(ref) for ref in (targets or [])]
    return {
        "verb": verb.strip(),
        "targets": refs,
        "parameters": dict(parameters or {}),
        "effects": ["custom"],
        "persistence": None,
        "unbounded": True,
    }
