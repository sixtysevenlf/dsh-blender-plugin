# -*- coding: utf-8 -*-
"""Pure input validation and action constants for the declared modeling_gn_* actions.

validate_inputs() checks declared fields and kinds without importing bpy or
touching scene state; bad input raises resources.ModelingError. The public
actions.validate/execute_read/apply_write entry points stay defined in
gn/actions.py.
"""

import math

from .. import resources

MODELING_GN_CATALOG = "modeling_gn_catalog"
MODELING_GN_INSPECT = "modeling_gn_inspect"
MODELING_GN_SAMPLE = "modeling_gn_sample"
MODELING_GN_CREATE = "modeling_gn_create"
MODELING_GN_ADD = "modeling_gn_add"
MODELING_GN_PROPERTY = "modeling_gn_property"
MODELING_GN_DEFAULT = "modeling_gn_default"
MODELING_GN_CONNECT = "modeling_gn_connect"
MODELING_GN_EXPOSE = "modeling_gn_expose"
MODELING_GN_ATTACH = "modeling_gn_attach"
MODELING_GN_VALUE = "modeling_gn_value"

READ_ACTIONS = (MODELING_GN_CATALOG, MODELING_GN_INSPECT, MODELING_GN_SAMPLE)
WRITE_ACTIONS = (
    MODELING_GN_CREATE,
    MODELING_GN_ADD,
    MODELING_GN_PROPERTY,
    MODELING_GN_DEFAULT,
    MODELING_GN_CONNECT,
    MODELING_GN_EXPOSE,
    MODELING_GN_ATTACH,
    MODELING_GN_VALUE,
)
ACTION_NAMES = READ_ACTIONS + WRITE_ACTIONS
SHARED_WRITE_ACTIONS = frozenset(
    (MODELING_GN_ADD, MODELING_GN_PROPERTY, MODELING_GN_DEFAULT, MODELING_GN_CONNECT, MODELING_GN_EXPOSE)
)

NODE_STATE = "node_state"
REMOVED = "REMOVED"
DISCONNECTED = "DISCONNECTED"

EXPOSE_SOCKET_TYPES = ("NodeSocketInt", "NodeSocketFloat", "NodeSocketGeometry")
EXPOSE_DIRECTIONS = ("INPUT", "OUTPUT")

CATALOG_LIMIT = 12
CATALOG_DESCRIPTION_CHARS = 240
MAX_PROPERTIES = 8
MAX_PROP_CHOICES = 16
MAX_KEYWORDS = 12
MAX_TEXT = 512
MAX_DETAIL = 300
MAX_NODES = 48
MAX_LINKS = 64
MAX_INTERFACES = 24
MAX_USERS = 12
MAX_SOCKETS = 32
MAX_OBSERVATIONS = 8
MAX_SEEDED = 24
MAX_SOURCES = 8
MAX_CONTROLS = 24


def is_gn_action(op):
    return isinstance(op, str) and op in ACTION_NAMES


def is_read_action(op):
    return isinstance(op, str) and op in READ_ACTIONS


def is_write_action(op):
    return isinstance(op, str) and op in WRITE_ACTIONS


def _check_keys(args, required, optional=()):
    keys = set(args)
    required_set = set(required)
    optional_set = set(optional)
    missing = sorted(required_set - keys)
    extra = sorted(keys - required_set - optional_set)
    if missing or extra:
        raise resources.ModelingError(
            "invalid_params",
            "arguments do not match the declared GN action schema",
            {"missing": missing, "extra": extra},
        )


def _expect_text(value, label):
    if not isinstance(value, str) or not value.strip():
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a non-empty string",
            {"input": label, "expected": "nonempty text"},
        )
    return value


def _expect_bool(value, label):
    if not isinstance(value, bool):
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a boolean",
            {"input": label, "expected": "boolean"},
        )
    return value


def _expect_number(value, label):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a finite number",
            {"input": label, "expected": "finite number"},
        )
    if isinstance(value, float) and not math.isfinite(value):
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a finite number",
            {"input": label, "expected": "finite number"},
        )
    return value if isinstance(value, int) else float(value)


def _expect_ref(value, label, kind):
    try:
        ref = resources.validate_ref(value)
    except resources.ModelingError as error:
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a " + kind + " resource reference: " + error.message,
            {"input": label, "expected": kind},
        ) from None
    if ref["kind"] != kind:
        raise resources.ModelingError(
            "invalid_params",
            label + " must be a " + kind + " resource reference",
            {"input": label, "expected": kind, "kind": ref["kind"]},
        )
    return ref


def _optional_shared(args, params):
    if "shared" in args:
        params["shared"] = _expect_bool(args["shared"], "shared")
    return params


def _validate_catalog(args):
    _check_keys(args, (), ("query",))
    params = {}
    if "query" in args:
        params["query"] = _expect_text(args["query"], "query")
    return params


def _validate_inspect(args):
    _check_keys(args, ("target",), ("node",))
    params = {"target": _expect_ref(args["target"], "target", "node_tree")}
    if "node" in args:
        params["node"] = _expect_text(args["node"], "node")
    return params


def _validate_sample(args):
    _check_keys(args, ("target", "tree"))
    return {
        "target": _expect_ref(args["target"], "target", "object"),
        "tree": _expect_ref(args["tree"], "tree", "node_tree"),
    }


def _validate_create(args):
    _check_keys(args, ("target",), ("name",))
    params = {"target": _expect_ref(args["target"], "target", "object")}
    if "name" in args:
        params["name"] = _expect_text(args["name"], "name")
    return params


def _validate_add(args):
    _check_keys(args, ("target", "node_type"), ("shared",))
    params = {
        "target": _expect_ref(args["target"], "target", "node_tree"),
        "node_type": _expect_text(args["node_type"], "node_type"),
    }
    return _optional_shared(args, params)


def _validate_property(args):
    _check_keys(args, ("target", "node", "property", "choice"), ("shared",))
    params = {
        "target": _expect_ref(args["target"], "target", "node_tree"),
        "node": _expect_text(args["node"], "node"),
        "property": _expect_text(args["property"], "property"),
        "choice": _expect_text(args["choice"], "choice"),
    }
    node, prop, choice = params["node"], params["property"], params["choice"]
    if ":" in node:
        raise resources.ModelingError("invalid_params", "node must be a node handle")
    if prop == NODE_STATE or choice == REMOVED:
        if prop != NODE_STATE or choice != REMOVED:
            raise resources.ModelingError("invalid_params", "node_state accepts only REMOVED")
    elif ":" in prop or choice == DISCONNECTED:
        # Only the complete stable input handle identifies this graph property.
        prefix = node + ":input:"
        if choice != DISCONNECTED or not prop.startswith(prefix) or not prop[len(prefix):].strip():
            raise resources.ModelingError("invalid_params", "DISCONNECTED requires this node's full input handle")
    return _optional_shared(args, params)


def _validate_default(args):
    _check_keys(args, ("target", "node", "socket", "value"), ("shared",))
    params = {
        "target": _expect_ref(args["target"], "target", "node_tree"),
        "node": _expect_text(args["node"], "node"),
        "socket": _expect_text(args["socket"], "socket"),
        "value": _expect_number(args["value"], "value"),
    }
    return _optional_shared(args, params)


def _validate_connect(args):
    _check_keys(args, ("target", "source", "destination"), ("shared",))
    params = {
        "target": _expect_ref(args["target"], "target", "node_tree"),
        "source": _expect_text(args["source"], "source"),
        "destination": _expect_text(args["destination"], "destination"),
    }
    return _optional_shared(args, params)


def _validate_expose(args):
    _check_keys(args, ("target", "name", "socket_type", "direction"), ("default_value", "minimum", "maximum", "shared"))
    params = {
        "target": _expect_ref(args["target"], "target", "node_tree"),
        "name": _expect_text(args["name"], "name"),
    }
    socket_type = args["socket_type"]
    if socket_type not in EXPOSE_SOCKET_TYPES:
        raise resources.ModelingError(
            "invalid_params",
            "socket_type must be one of " + repr(list(EXPOSE_SOCKET_TYPES)),
            {"input": "socket_type", "expected": "declared socket type", "domain": list(EXPOSE_SOCKET_TYPES)},
        )
    direction = args["direction"]
    if direction not in EXPOSE_DIRECTIONS:
        raise resources.ModelingError(
            "invalid_params",
            "direction must be one of " + repr(list(EXPOSE_DIRECTIONS)),
            {"input": "direction", "expected": "declared direction", "domain": list(EXPOSE_DIRECTIONS)},
        )
    params["socket_type"] = socket_type
    params["direction"] = direction
    numeric = {}
    for key in ("default_value", "minimum", "maximum"):
        if key in args:
            numeric[key] = _expect_number(args[key], key)
    if socket_type == "NodeSocketGeometry":
        if direction == "INPUT":
            raise resources.ModelingError(
                "invalid_params",
                "geometry interfaces can only be exposed as OUTPUT",
                {"input": "socket_type", "reason": "unsupported_control_type", "value": socket_type,
                 "domain": list(EXPOSE_SOCKET_TYPES)},
            )
        for key in ("default_value", "minimum", "maximum"):
            if key in numeric:
                raise resources.ModelingError(
                    "invalid_params",
                    "geometry interfaces do not accept " + key,
                    {"input": key, "reason": "unsupported_default"},
                )
    params.update(numeric)
    return _optional_shared(args, params)


def _validate_attach(args):
    _check_keys(args, ("target", "tree"))
    return {
        "target": _expect_ref(args["target"], "target", "object"),
        "tree": _expect_ref(args["tree"], "tree", "node_tree"),
    }


def _validate_value(args):
    _check_keys(args, ("target", "tree", "identifier", "value"))
    return {
        "target": _expect_ref(args["target"], "target", "object"),
        "tree": _expect_ref(args["tree"], "tree", "node_tree"),
        "identifier": _expect_text(args["identifier"], "identifier"),
        "value": _expect_number(args["value"], "value"),
    }


_VALIDATORS = {
    MODELING_GN_CATALOG: _validate_catalog,
    MODELING_GN_INSPECT: _validate_inspect,
    MODELING_GN_SAMPLE: _validate_sample,
    MODELING_GN_CREATE: _validate_create,
    MODELING_GN_ADD: _validate_add,
    MODELING_GN_PROPERTY: _validate_property,
    MODELING_GN_DEFAULT: _validate_default,
    MODELING_GN_CONNECT: _validate_connect,
    MODELING_GN_EXPOSE: _validate_expose,
    MODELING_GN_ATTACH: _validate_attach,
    MODELING_GN_VALUE: _validate_value,
}


def validate_inputs(op, value):
    """Check declared GN fields and kinds; return normalized params or raise ModelingError."""
    if not isinstance(op, str) or op not in _VALIDATORS:
        raise resources.ModelingError(
            "unsupported",
            "unsupported modeling GN action",
            {"input": "op", "op": op[:64] if isinstance(op, str) else type(op).__name__},
        )
    if not isinstance(value, dict):
        raise resources.ModelingError(
            "invalid_params",
            "modeling GN input must be an object",
            {"input": "value", "expected": "object"},
        )
    return _VALIDATORS[op](value)
