# -*- coding: utf-8 -*-
"""Pure validation rules, snapshot validation and serialization for GN graphs.

Only the Python standard library is used: no bpy dependency and no import of the
model module, so these rules can run in unit tests and in any modeling adapter.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Mapping

SNAPSHOT_VERSION = 1
INPUT = "input"
OUTPUT = "output"
DIRECTIONS = (INPUT, OUTPUT)
IN_OUT_VALUES = ("INPUT", "OUTPUT")

SOCKET_TYPES = (
    "NodeSocketFloat",
    "NodeSocketInt",
    "NodeSocketVector",
    "NodeSocketBool",
    "NodeSocketString",
    "NodeSocketGeometry",
    "NodeSocketObject",
    "NodeSocketCollection",
    "NodeSocketMaterial",
    "NodeSocketImage",
    "NodeSocketTexture",
)

INTERFACE_TYPES = (
    "FLOAT",
    "INT",
    "VECTOR",
    "BOOLEAN",
    "STRING",
    "GEOMETRY",
    "OBJECT",
    "COLLECTION",
    "MATERIAL",
    "IMAGE",
)

NUMERIC_SOCKET_TYPES = frozenset({"NodeSocketFloat", "NodeSocketInt"})

_UNSET = object()


class ValidationError(ValueError):
    """Structured rejection carrying the offending input name and legal domain."""

    def __init__(
        self,
        code: str,
        input: str,
        message: str,
        *,
        value: Any = _UNSET,
        expected: str | None = None,
        domain: Any = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.input = input
        self.message = message
        self.value = value
        self.expected = expected
        self.domain = domain

    def with_prefix(self, prefix: str) -> "ValidationError":
        return ValidationError(self.code, f"{prefix}{self.input}", self.message, value=self.value, expected=self.expected, domain=self.domain)

    def to_dict(self) -> dict[str, Any]:
        result: dict[str, Any] = {"code": self.code, "input": self.input, "message": self.message}
        if self.value is not _UNSET:
            result["value"] = self.value
        if self.expected is not None:
            result["expected"] = self.expected
        if self.domain is not None:
            result["domain"] = self.domain
        return result


def reject(code: str, input: str, message: str, *, value: Any = _UNSET, expected: str | None = None, domain: Any = None) -> ValidationError:
    """Build a structured ValidationError for raising at a call site."""
    return ValidationError(code, input, message, value=value, expected=expected, domain=domain)


def require_text(value: Any, field_name: str, *, allow_empty: bool = False) -> str:
    if not isinstance(value, str):
        raise reject("invalid_type", field_name, f"{field_name} must be a string, got {type(value).__name__}", value=value, expected="string")
    if not allow_empty and not value:
        raise reject("invalid_type", field_name, f"{field_name} must be a non-empty string", value=value, expected="non-empty string")
    return value


@dataclass(frozen=True)
class FieldSpec:
    """Declarative rule for one typed input: type, finite check, range, enum or shape."""

    kind: str
    minimum: float | int | None = None
    maximum: float | int | None = None
    exclusive_minimum: bool = False
    exclusive_maximum: bool = False
    choices: tuple[Any, ...] = ()
    length: int | None = None
    non_empty: bool = False
    max_length: int | None = None

    @classmethod
    def float(cls, *, minimum: float | None = None, maximum: float | None = None, exclusive_minimum: bool = False, exclusive_maximum: bool = False) -> "FieldSpec":
        return cls("float", minimum=minimum, maximum=maximum, exclusive_minimum=exclusive_minimum, exclusive_maximum=exclusive_maximum)

    @classmethod
    def integer(cls, *, minimum: int | None = None, maximum: int | None = None, exclusive_minimum: bool = False, exclusive_maximum: bool = False) -> "FieldSpec":
        return cls("int", minimum=minimum, maximum=maximum, exclusive_minimum=exclusive_minimum, exclusive_maximum=exclusive_maximum)

    @classmethod
    def positive_integer(cls, *, minimum: int = 1, maximum: int | None = None) -> "FieldSpec":
        return cls.integer(minimum=max(1, minimum), maximum=maximum)

    @classmethod
    def boolean(cls) -> "FieldSpec":
        return cls("bool")

    @classmethod
    def string(cls, *, non_empty: bool = False, max_length: int | None = None) -> "FieldSpec":
        return cls("string", non_empty=non_empty, max_length=max_length)

    @classmethod
    def vector(cls, *, length: int = 3) -> "FieldSpec":
        return cls("vector", length=length)

    @classmethod
    def enum(cls, *choices: Any) -> "FieldSpec":
        if not choices:
            raise ValueError("enum FieldSpec requires at least one choice")
        return cls("enum", choices=tuple(choices))


POSITIVE_INT = FieldSpec.positive_integer()
AMPLITUDE_SPEC = FieldSpec.float()

MATH_OPERATIONS = (
    "ADD",
    "SUBTRACT",
    "MULTIPLY",
    "DIVIDE",
    "MULTIPLY_ADD",
    "POWER",
    "LOGARITHM",
    "SQRT",
    "INVERSE_SQRT",
    "ABSOLUTE",
    "EXPONENT",
    "COMPARE",
    "MINIMUM",
    "MAXIMUM",
    "LESS_THAN",
    "GREATER_THAN",
    "SIGN",
    "ROUND",
    "FLOOR",
    "CEIL",
    "TRUNC",
    "FRACT",
    "MODULO",
    "WRAP",
    "SNAP",
    "PINGPONG",
    "SINE",
    "COSINE",
    "TANGENT",
    "ARCSINE",
    "ARCCOSINE",
    "ARCTANGENT",
    "ARCTAN2",
    "SINH",
    "COSH",
    "TANH",
    "RADIANS",
    "DEGREES",
)

_SOCKET_CONSTRAINTS = {
    "GeometryNodeMeshGrid": {
        "Vertices X": POSITIVE_INT,
        "Vertices Y": POSITIVE_INT,
        "Size X": FieldSpec.float(),
        "Size Y": FieldSpec.float(),
    },
    "ShaderNodeMath": {
        "Value": FieldSpec.float(),
        "Value_001": FieldSpec.float(),
        "Value_002": FieldSpec.float(),
    },
}
_PROP_CONSTRAINTS = {
    "ShaderNodeMath": {"operation": FieldSpec.enum(*MATH_OPERATIONS)},
}


def constraint_for_socket(node_type: str, socket_name: str, socket_id: str = "") -> FieldSpec | None:
    """Business precondition for a known node input socket, or None when unconstrained."""
    table = _SOCKET_CONSTRAINTS.get(node_type)
    if not table:
        return None
    if socket_name in table:
        return table[socket_name]
    return table.get(socket_id)


def constraint_for_prop(node_type: str, prop: str) -> FieldSpec | None:
    """Business precondition for a known node property, or None when unconstrained."""
    return _PROP_CONSTRAINTS.get(node_type, {}).get(prop)


def validate_grid_count(name: str, value: Any) -> int:
    """Positive integer rows/columns precondition; zero and negatives are rejected."""
    return validate_value(name, value, POSITIVE_INT)


def validate_amplitude(name: str, value: Any) -> float:
    """Finite amplitude rule that explicitly allows zero."""
    return validate_value(name, value, AMPLITUDE_SPEC)


def validate_math_operation(value: Any) -> str:
    if not isinstance(value, str):
        raise reject(
            "invalid_type",
            "operation",
            f"operation must be a string, got {type(value).__name__}",
            value=value,
            expected="string",
            domain=list(MATH_OPERATIONS),
        )
    return validate_value("operation", value, FieldSpec.enum(*MATH_OPERATIONS))


def validate_constrained(name: str, value: Any, base: FieldSpec, business: FieldSpec | None = None) -> Any:
    """Validate a value under the stricter of a base rule and a business rule."""
    spec = merge_specs(base, business) if business is not None else base
    return validate_value(name, value, spec)


def require_dependency(name: str, present: bool, *, dependency: str, expected: str | None = None) -> bool:
    """Raise a field-structured missing_dependency error when a prerequisite is absent."""
    if not present:
        raise reject(
            "missing_dependency",
            name,
            f"{name} dependency {dependency!r} is missing",
            value=dependency,
            expected=expected,
        )
    return True


def merge_specs(base: FieldSpec, extra: FieldSpec) -> FieldSpec:
    """Tighten two specs of the same kind; the stricter bound wins."""
    minimum, exclusive_minimum = base.minimum, base.exclusive_minimum
    if extra.minimum is not None and (minimum is None or extra.minimum > minimum or (extra.minimum == minimum and extra.exclusive_minimum and not exclusive_minimum)):
        minimum, exclusive_minimum = extra.minimum, extra.exclusive_minimum
    maximum, exclusive_maximum = base.maximum, base.exclusive_maximum
    if extra.maximum is not None and (maximum is None or extra.maximum < maximum or (extra.maximum == maximum and extra.exclusive_maximum and not exclusive_maximum)):
        maximum, exclusive_maximum = extra.maximum, extra.exclusive_maximum
    return FieldSpec(
        base.kind,
        minimum=minimum,
        maximum=maximum,
        exclusive_minimum=exclusive_minimum,
        exclusive_maximum=exclusive_maximum,
        choices=base.choices or extra.choices,
        length=base.length,
        non_empty=base.non_empty or extra.non_empty,
        max_length=base.max_length,
    )


def _range_domain(spec: FieldSpec) -> dict[str, Any]:
    return {"minimum": spec.minimum, "maximum": spec.maximum, "exclusive_minimum": spec.exclusive_minimum, "exclusive_maximum": spec.exclusive_maximum}


def _describe_range(spec: FieldSpec) -> str:
    parts = []
    if spec.minimum is not None:
        parts.append(("> " if spec.exclusive_minimum else ">= ") + f"{spec.minimum}")
    if spec.maximum is not None:
        parts.append(("< " if spec.exclusive_maximum else "<= ") + f"{spec.maximum}")
    return " and ".join(parts) if parts else "any finite value"


def _spec_domain(spec: FieldSpec) -> Any:
    if spec.kind == "enum":
        return list(spec.choices)
    if spec.kind in ("float", "int"):
        return _range_domain(spec)
    if spec.kind == "vector":
        return {"length": spec.length if spec.length is not None else 3}
    return {"kind": spec.kind}


def _check_range(name: str, value: float | int, spec: FieldSpec) -> None:
    too_low = spec.minimum is not None and (value <= spec.minimum if spec.exclusive_minimum else value < spec.minimum)
    too_high = spec.maximum is not None and (value >= spec.maximum if spec.exclusive_maximum else value > spec.maximum)
    if too_low or too_high:
        described = _describe_range(spec)
        raise reject("out_of_range", name, f"{name}={value!r} is out of range; legal domain: {described}", value=value, expected=described, domain=_range_domain(spec))


def validate_value(name: str, value: Any, spec: FieldSpec) -> Any:
    """Validate one value against a FieldSpec and return its normalized form."""
    if not isinstance(name, str) or not name:
        raise reject("invalid_type", "input", "input name must be a non-empty string", expected="non-empty string")
    kind = spec.kind
    if kind == "float":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise reject("invalid_type", name, f"{name} must be a finite number, got {type(value).__name__}", value=value, expected="finite number")
        number = float(value)
        if not math.isfinite(number):
            raise reject("non_finite", name, f"{name} must be a finite number, got {value!r}", value=value, expected="finite number", domain={"finite": True})
        _check_range(name, number, spec)
        return number
    if kind == "int":
        if isinstance(value, bool):
            raise reject("invalid_type", name, f"{name} must be an integer, got bool", value=value, expected="integer")
        if isinstance(value, float):
            if not math.isfinite(value):
                raise reject("non_finite", name, f"{name} must be a finite integer, got {value!r}", value=value, expected="finite integer", domain={"finite": True, "integer": True})
            raise reject("invalid_type", name, f"{name} must be an integer, got float", value=value, expected="integer")
        if not isinstance(value, int):
            raise reject("invalid_type", name, f"{name} must be an integer, got {type(value).__name__}", value=value, expected="integer")
        _check_range(name, value, spec)
        return value
    if kind == "bool":
        if not isinstance(value, bool):
            raise reject("invalid_type", name, f"{name} must be a boolean, got {type(value).__name__}", value=value, expected="boolean")
        return value
    if kind == "string":
        if not isinstance(value, str):
            raise reject("invalid_type", name, f"{name} must be a string, got {type(value).__name__}", value=value, expected="string")
        if spec.non_empty and not value:
            raise reject("empty_string", name, f"{name} must be a non-empty string", value=value, expected="non-empty string")
        if spec.max_length is not None and len(value) > spec.max_length:
            raise reject("out_of_range", name, f"{name} length {len(value)} exceeds {spec.max_length}", value=value, expected=f"at most {spec.max_length} characters", domain={"max_length": spec.max_length})
        return value
    if kind == "vector":
        length = spec.length if spec.length is not None else 3
        if isinstance(value, (str, bytes)) or not isinstance(value, (list, tuple)):
            raise reject("invalid_type", name, f"{name} must be a vector of {length} numbers, got {type(value).__name__}", value=value, expected=f"vector of {length} numbers", domain={"length": length})
        if len(value) != length:
            raise reject("invalid_type", name, f"{name} must have {length} components, got {len(value)}", value=value, expected=f"vector of {length} numbers", domain={"length": length})
        normalized = []
        for index, item in enumerate(value):
            if isinstance(item, bool) or not isinstance(item, (int, float)):
                raise reject("invalid_type", name, f"{name}[{index}] must be a finite number, got {type(item).__name__}", value=item, expected=f"vector of {length} numbers", domain={"length": length})
            number = float(item)
            if not math.isfinite(number):
                raise reject("non_finite", name, f"{name}[{index}] must be finite, got {item!r}", value=item, expected=f"vector of {length} finite numbers", domain={"length": length})
            normalized.append(number)
        return tuple(normalized)
    if kind == "enum":
        for choice in spec.choices:
            if type(value) is type(choice) and value == choice:
                return value
        raise reject("invalid_enum", name, f"{name}={value!r} is not allowed; expected one of {list(spec.choices)!r}", value=value, expected="one of the allowed values", domain=list(spec.choices))
    raise ValueError(f"unknown field spec kind: {kind!r}")


def validate_fields(values: Mapping[str, Any], specs: Mapping[str, FieldSpec], *, prefix: str = "") -> dict[str, Any]:
    """Validate a full mapping of inputs against named specs; any failure aborts all."""
    if not isinstance(values, Mapping):
        raise reject("invalid_type", f"{prefix}fields", "expected a mapping of input names to values", value=values, expected="mapping")
    normalized: dict[str, Any] = {}
    for name, spec in specs.items():
        if name not in values:
            raise reject("missing_field", f"{prefix}{name}", f"missing required input {name}", expected="required input", domain=_spec_domain(spec))
        try:
            normalized[name] = validate_value(name, values[name], spec)
        except ValidationError as err:
            raise err.with_prefix(prefix) from None
    for name in values:
        if name not in specs:
            raise reject("unknown_field", f"{prefix}{name}", f"unknown input {name}", value=values[name], expected="one of: " + ", ".join(specs))
    return normalized


def validate_float(name: str, value: Any, *, minimum: float | None = None, maximum: float | None = None, exclusive_minimum: bool = False, exclusive_maximum: bool = False) -> float:
    return validate_value(name, value, FieldSpec.float(minimum=minimum, maximum=maximum, exclusive_minimum=exclusive_minimum, exclusive_maximum=exclusive_maximum))


def validate_int(name: str, value: Any, *, minimum: int | None = None, maximum: int | None = None, exclusive_minimum: bool = False, exclusive_maximum: bool = False) -> int:
    return validate_value(name, value, FieldSpec.integer(minimum=minimum, maximum=maximum, exclusive_minimum=exclusive_minimum, exclusive_maximum=exclusive_maximum))


def validate_positive_int(name: str, value: Any, *, minimum: int = 1, maximum: int | None = None) -> int:
    return validate_value(name, value, FieldSpec.positive_integer(minimum=minimum, maximum=maximum))


def validate_bool(name: str, value: Any) -> bool:
    return validate_value(name, value, FieldSpec.boolean())


def validate_string(name: str, value: Any, *, non_empty: bool = False, max_length: int | None = None) -> str:
    return validate_value(name, value, FieldSpec.string(non_empty=non_empty, max_length=max_length))


def validate_vector(name: str, value: Any, *, length: int = 3) -> tuple[float, ...]:
    return validate_value(name, value, FieldSpec.vector(length=length))


def validate_enum(name: str, value: Any, choices: Any) -> Any:
    if isinstance(choices, str):
        choices = (choices,)
    return validate_value(name, value, FieldSpec.enum(*tuple(choices)))


def validate_scalar(name: str, value: Any) -> Any:
    """Validate a node built-in property scalar (bool, int, finite float, str or None)."""
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value):
            raise reject("non_finite", name, f"{name} must be a finite scalar, got {value!r}", value=value, expected="finite scalar", domain={"finite": True})
        return value
    raise reject("invalid_type", name, f"{name} must be a finite scalar (bool, int, float, str or null), got {type(value).__name__}", value=value, expected="finite scalar")


def spec_for_socket_type(socket_type: str, *, minimum: float | int | None = None, maximum: float | int | None = None) -> FieldSpec | None:
    """Return the value rule for a socket type, or None when it holds no literal default."""
    if socket_type == "NodeSocketFloat":
        return FieldSpec.float(minimum=minimum, maximum=maximum)
    if socket_type == "NodeSocketInt":
        return FieldSpec.integer(minimum=minimum, maximum=maximum)
    if socket_type == "NodeSocketVector":
        return FieldSpec.vector(length=3)
    if socket_type == "NodeSocketBool":
        return FieldSpec.boolean()
    if socket_type == "NodeSocketString":
        return FieldSpec.string()
    return None


def spec_for_interface_type(item_type: str, *, minimum: float | int | None = None, maximum: float | int | None = None) -> FieldSpec | None:
    """Return the value rule for an interface item type, or None for data-only types."""
    if item_type == "FLOAT":
        return FieldSpec.float(minimum=minimum, maximum=maximum)
    if item_type == "INT":
        return FieldSpec.integer(minimum=minimum, maximum=maximum)
    if item_type == "VECTOR":
        return FieldSpec.vector(length=3)
    if item_type == "BOOLEAN":
        return FieldSpec.boolean()
    if item_type == "STRING":
        return FieldSpec.string()
    return None


def types_compatible(source_type: str, target_type: str) -> bool:
    """Exact socket type match, or an implicit float/int numeric conversion."""
    if source_type == target_type:
        return True
    return source_type in NUMERIC_SOCKET_TYPES and target_type in NUMERIC_SOCKET_TYPES


def validate_interface_range(item_type: str, min_value: Any, max_value: Any) -> tuple[Any, Any]:
    """Validate an interface item's numeric range; data-only types accept no range."""
    if item_type not in ("FLOAT", "INT"):
        if min_value is not None:
            raise reject("invalid_type", "min_value", f"interface item type {item_type} does not accept a numeric range", value=min_value, expected=f"no range for {item_type}")
        if max_value is not None:
            raise reject("invalid_type", "max_value", f"interface item type {item_type} does not accept a numeric range", value=max_value, expected=f"no range for {item_type}")
        return None, None
    spec = FieldSpec.float() if item_type == "FLOAT" else FieldSpec.integer()
    low = None if min_value is None else validate_value("min_value", min_value, spec)
    high = None if max_value is None else validate_value("max_value", max_value, spec)
    if low is not None and high is not None and low > high:
        raise reject("invalid_range", "max_value", f"max_value={high!r} must be >= min_value={low!r}", value=max_value, expected=f">= {low!r}", domain={"minimum": low})
    return low, high


# ── snapshot serialization (duck-typed, no model import) ─────────────────────


def jsonable(value: Any) -> Any:
    if isinstance(value, (tuple, list)):
        return [jsonable(item) for item in value]
    if isinstance(value, Mapping):
        return {key: jsonable(item) for key, item in value.items()}
    return value


def snapshot_socket(sock: Any) -> dict[str, Any]:
    return {
        "id": sock.id,
        "name": sock.name,
        "type": sock.socket_type,
        "index": sock.index,
        "enabled": sock.enabled,
        "multi_input": sock.multi_input,
        "default": jsonable(sock.default_value) if sock.has_default else None,
    }


def snapshot_node(node: Any) -> dict[str, Any]:
    return {
        "handle": node.handle,
        "type": node.type,
        "name": node.name,
        "label": node.label,
        "props": {key: jsonable(value) for key, value in node.props.items()},
        "inputs": [snapshot_socket(sock) for sock in node.inputs],
        "outputs": [snapshot_socket(sock) for sock in node.outputs],
    }


def snapshot_interface(item: Any) -> dict[str, Any]:
    return {
        "identifier": item.identifier,
        "name": item.name,
        "item_type": item.item_type,
        "in_out": item.in_out,
        "default": jsonable(item.default_value) if item.has_default else None,
        "min": item.min_value,
        "max": item.max_value,
        "description": item.description,
    }


# ── snapshot validation ──────────────────────────────────────────────────────


def _corrupt(path: str, message: str, *, value: Any = _UNSET, expected: str | None = None, domain: Any = None) -> ValidationError:
    return ValidationError("corrupted_graph", path, f"{path}: {message}", value=value, expected=expected, domain=domain)


def _wrap_corrupt(path: str, err: ValidationError) -> ValidationError:
    return ValidationError("corrupted_graph", path, f"{path}: {err.message}", value=err.value, expected=err.expected, domain=err.domain)


def _snapshot_sockets(direction: str, records: Any, base_path: str) -> list[dict[str, Any]]:
    if not isinstance(records, list):
        raise _corrupt(base_path, "sockets must be a list", value=records, expected="list of socket records")
    allowed = {"id", "name", "type", "index", "enabled", "multi_input", "default"}
    seen: set[str] = set()
    result: list[dict[str, Any]] = []
    for index, record in enumerate(records):
        path = f"{base_path}[{index}]"
        if not isinstance(record, Mapping):
            raise _corrupt(path, "socket record must be a mapping", value=record, expected="mapping")
        for key in record:
            if key not in allowed:
                raise _corrupt(f"{path}.{key}", f"unknown socket field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed)))
        sock_id = record.get("id")
        if not isinstance(sock_id, str) or not sock_id or ":" in sock_id:
            raise _corrupt(f"{path}.id", "socket id must be a non-empty string without ':'", value=sock_id, expected="non-empty socket id")
        if sock_id in seen:
            raise _corrupt(f"{path}.id", f"duplicate socket id {sock_id!r} in {direction} sockets", value=sock_id, expected="unique socket id per direction")
        seen.add(sock_id)
        sock_name = record.get("name", sock_id)
        if not isinstance(sock_name, str) or not sock_name:
            raise _corrupt(f"{path}.name", "socket name must be a non-empty string", value=sock_name, expected="non-empty string")
        socket_type = record.get("type")
        if not isinstance(socket_type, str) or socket_type not in SOCKET_TYPES:
            raise _corrupt(f"{path}.type", f"socket type {socket_type!r} is not supported", value=socket_type, expected="supported socket type", domain=list(SOCKET_TYPES))
        enabled = record.get("enabled", True)
        if not isinstance(enabled, bool):
            raise _corrupt(f"{path}.enabled", "enabled must be a boolean", value=enabled, expected="boolean")
        multi_input = record.get("multi_input", False)
        if not isinstance(multi_input, bool) or (direction == OUTPUT and multi_input):
            raise _corrupt(f"{path}.multi_input", "multi_input must be boolean and false for outputs", value=multi_input, expected="boolean")
        default = record.get("default")
        has_default = default is not None
        default_value = None
        if has_default:
            spec = spec_for_socket_type(socket_type)
            if spec is None:
                raise _corrupt(f"{path}.default", f"socket type {socket_type} does not accept a default value", value=default, expected=f"no default for {socket_type}")
            try:
                default_value = validate_value("default", default, spec)
            except ValidationError as err:
                raise _wrap_corrupt(f"{path}.default", err) from None
        result.append({"id": sock_id, "name": sock_name, "direction": direction, "socket_type": socket_type, "index": index, "enabled": enabled, "multi_input": multi_input, "default_value": default_value, "has_default": has_default})
    return result


def _snapshot_nodes(nodes_raw: list[Any]) -> dict[str, dict[str, Any]]:
    allowed = {"handle", "type", "name", "label", "props", "inputs", "outputs"}
    nodes: dict[str, dict[str, Any]] = {}
    for index, record in enumerate(nodes_raw):
        path = f"snapshot.nodes[{index}]"
        if not isinstance(record, Mapping):
            raise _corrupt(path, "node record must be a mapping", value=record, expected="mapping")
        for key in record:
            if key not in allowed:
                raise _corrupt(f"{path}.{key}", f"unknown node field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed)))
        handle = record.get("handle")
        if not isinstance(handle, str) or not handle or ":" in handle:
            raise _corrupt(f"{path}.handle", "node handle must be a non-empty string without ':'", value=handle, expected="non-empty node handle")
        if handle in nodes:
            raise _corrupt(f"{path}.handle", f"duplicate node handle {handle!r}", value=handle, expected="unique node handle")
        node_type = record.get("type")
        if not isinstance(node_type, str) or not node_type:
            raise _corrupt(f"{path}.type", "node type must be a non-empty string", value=node_type, expected="non-empty node type string")
        name = record.get("name", node_type)
        if not isinstance(name, str) or not name:
            raise _corrupt(f"{path}.name", "node name must be a non-empty string", value=name, expected="non-empty string")
        label = record.get("label", "")
        if not isinstance(label, str):
            raise _corrupt(f"{path}.label", "node label must be a string", value=label, expected="string")
        props_raw = record.get("props", {})
        if not isinstance(props_raw, Mapping):
            raise _corrupt(f"{path}.props", "props must be a mapping", value=props_raw, expected="mapping of property names to finite scalars")
        props: dict[str, Any] = {}
        for prop, value in props_raw.items():
            if not isinstance(prop, str) or not prop:
                raise _corrupt(f"{path}.props", "property names must be non-empty strings", value=prop, expected="non-empty property name")
            try:
                props[prop] = validate_scalar(prop, value)
            except ValidationError as err:
                raise _wrap_corrupt(f"{path}.props.{prop}", err) from None
        nodes[handle] = {
            "handle": handle,
            "type": node_type,
            "name": name,
            "label": label,
            "props": props,
            "inputs": _snapshot_sockets(INPUT, record.get("inputs", []), f"{path}.inputs"),
            "outputs": _snapshot_sockets(OUTPUT, record.get("outputs", []), f"{path}.outputs"),
        }
    return nodes


def _snapshot_links(links_raw: list[Any], nodes: Mapping[str, dict[str, Any]]) -> list[dict[str, str]]:
    allowed = {"from_node", "from_socket", "to_node", "to_socket"}
    links: dict[str, dict[str, str]] = {}
    occupied: set[tuple[str, str]] = set()
    for index, record in enumerate(links_raw):
        path = f"snapshot.links[{index}]"
        if not isinstance(record, Mapping):
            raise _corrupt(path, "link record must be a mapping", value=record, expected="mapping")
        for key in record:
            if key not in allowed:
                raise _corrupt(f"{path}.{key}", f"unknown link field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed)))
        values: dict[str, str] = {}
        for field_name in ("from_node", "from_socket", "to_node", "to_socket"):
            value = record.get(field_name)
            if not isinstance(value, str) or not value:
                raise _corrupt(f"{path}.{field_name}", f"{field_name} must be a non-empty string", value=value, expected="non-empty string")
            values[field_name] = value
        source_node = nodes.get(values["from_node"])
        if source_node is None:
            raise _corrupt(f"{path}.from_node", f"link references unknown node {values['from_node']!r}", value=values["from_node"], expected="existing node handle", domain=list(nodes))
        target_node = nodes.get(values["to_node"])
        if target_node is None:
            raise _corrupt(f"{path}.to_node", f"link references unknown node {values['to_node']!r}", value=values["to_node"], expected="existing node handle", domain=list(nodes))
        source = next((sock for sock in source_node["outputs"] if sock["id"] == values["from_socket"]), None)
        if source is None:
            raise _corrupt(f"{path}.from_socket", f"link source {values['from_node']}:{values['from_socket']} is not an output socket", value=values["from_socket"], expected="existing output socket id", domain=[sock["id"] for sock in source_node["outputs"]])
        target = next((sock for sock in target_node["inputs"] if sock["id"] == values["to_socket"]), None)
        if target is None:
            raise _corrupt(f"{path}.to_socket", f"link target {values['to_node']}:{values['to_socket']} is not an input socket", value=values["to_socket"], expected="existing input socket id", domain=[sock["id"] for sock in target_node["inputs"]])
        if not types_compatible(source["socket_type"], target["socket_type"]):
            raise _corrupt(f"{path}.to_socket", f"incompatible socket types {source['socket_type']} -> {target['socket_type']}", value=target["socket_type"], expected=source["socket_type"], domain=[source["socket_type"]])
        link = {"from_node": values["from_node"], "from_socket": source["id"], "to_node": values["to_node"], "to_socket": target["id"]}
        link_key = f"{link['from_node']}:{link['from_socket']}->{link['to_node']}:{link['to_socket']}"
        if link_key in links:
            raise _corrupt(path, f"duplicate link {link_key!r}", value=link_key, expected="unique link")
        target_key = (link["to_node"], target["id"])
        if target_key in occupied:
            raise _corrupt(f"{path}.to_socket", f"input socket {link['to_node']}:{target['id']} is already linked", value=target["id"], expected="unlinked input socket")
        links[link_key] = link
        occupied.add(target_key)
    return list(links.values())


def _snapshot_interface(interface_raw: list[Any]) -> dict[str, dict[str, Any]]:
    allowed = {"identifier", "name", "item_type", "in_out", "default", "min", "max", "description"}
    interface: dict[str, dict[str, Any]] = {}
    for index, record in enumerate(interface_raw):
        path = f"snapshot.interface[{index}]"
        if not isinstance(record, Mapping):
            raise _corrupt(path, "interface record must be a mapping", value=record, expected="mapping")
        for key in record:
            if key not in allowed:
                raise _corrupt(f"{path}.{key}", f"unknown interface field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed)))
        identifier = record.get("identifier")
        if not isinstance(identifier, str) or not identifier:
            raise _corrupt(f"{path}.identifier", "interface identifier must be a non-empty string", value=identifier, expected="non-empty interface identifier")
        if identifier in interface:
            raise _corrupt(f"{path}.identifier", f"duplicate interface identifier {identifier!r}", value=identifier, expected="unique interface identifier")
        item_name = record.get("name")
        if not isinstance(item_name, str) or not item_name:
            raise _corrupt(f"{path}.name", "interface name must be a non-empty string", value=item_name, expected="non-empty string")
        item_type = record.get("item_type")
        if not isinstance(item_type, str) or item_type not in INTERFACE_TYPES:
            raise _corrupt(f"{path}.item_type", f"interface item type {item_type!r} is not supported", value=item_type, expected="supported interface item type", domain=list(INTERFACE_TYPES))
        in_out = record.get("in_out", "INPUT")
        if in_out not in IN_OUT_VALUES:
            raise _corrupt(f"{path}.in_out", f"in_out={in_out!r} is not allowed", value=in_out, expected="INPUT or OUTPUT", domain=list(IN_OUT_VALUES))
        description = record.get("description", "")
        if not isinstance(description, str):
            raise _corrupt(f"{path}.description", "description must be a string", value=description, expected="string")
        try:
            low, high = validate_interface_range(item_type, record.get("min"), record.get("max"))
        except ValidationError as err:
            raise _wrap_corrupt(f"{path}.{'min' if err.input == 'min_value' else 'max'}", err) from None
        default_raw = record.get("default")
        has_default = default_raw is not None
        default_value = None
        if has_default:
            spec = spec_for_interface_type(item_type, minimum=low, maximum=high)
            if spec is None:
                raise _corrupt(f"{path}.default", f"interface item type {item_type} does not accept a default value", value=default_raw, expected=f"no default for {item_type}")
            try:
                default_value = validate_value("default", default_raw, spec)
            except ValidationError as err:
                raise _wrap_corrupt(f"{path}.default", err) from None
        interface[identifier] = {
            "identifier": identifier,
            "name": item_name,
            "item_type": item_type,
            "in_out": in_out,
            "default_value": default_value,
            "has_default": has_default,
            "min_value": low,
            "max_value": high,
            "description": description,
        }
    return interface


def _snapshot_controls(controls_raw: Mapping[Any, Any], interface: Mapping[str, dict[str, Any]]) -> dict[str, dict[str, Any]]:
    controls: dict[str, dict[str, Any]] = {}
    for instance_id, values in controls_raw.items():
        if not isinstance(instance_id, str) or not instance_id:
            raise _corrupt("snapshot.controls", "instance ids must be non-empty strings", value=instance_id, expected="non-empty string")
        if not isinstance(values, Mapping):
            raise _corrupt(f"snapshot.controls.{instance_id}", "control values must be a mapping", value=values, expected="mapping of interface identifiers to values")
        for identifier, value in values.items():
            path = f"snapshot.controls.{instance_id}.{identifier}"
            if not isinstance(identifier, str) or identifier not in interface:
                raise _corrupt(path, f"control references unknown interface identifier {identifier!r}", value=identifier, expected="existing interface identifier", domain=list(interface))
            item = interface[identifier]
            spec = spec_for_interface_type(item["item_type"], minimum=item["min_value"], maximum=item["max_value"])
            if spec is None:
                raise _corrupt(path, f"interface item type {item['item_type']} does not accept control values", value=value, expected=f"no control value for {item['item_type']}")
            try:
                normalized = validate_value(identifier, value, spec)
            except ValidationError as err:
                raise _wrap_corrupt(path, err) from None
            controls.setdefault(instance_id, {})[identifier] = normalized
    return controls


def validate_snapshot(snapshot: Any) -> dict[str, Any]:
    """Validate a persisted GN graph snapshot and return its normalized plain form."""
    if not isinstance(snapshot, Mapping):
        raise _corrupt("snapshot", "snapshot must be a mapping", value=snapshot, expected="mapping")
    allowed_top = {"version", "graph_id", "nodes", "links", "interface", "controls"}
    for key in snapshot:
        if key not in allowed_top:
            raise _corrupt(f"snapshot.{key}", f"unknown snapshot field {key!r}", value=key, expected="one of: " + ", ".join(sorted(allowed_top)))
    version = snapshot.get("version")
    if type(version) is not int or version != SNAPSHOT_VERSION:
        raise _corrupt("snapshot.version", f"unsupported snapshot version {version!r}; expected {SNAPSHOT_VERSION}", value=version, expected=str(SNAPSHOT_VERSION))
    graph_id = snapshot.get("graph_id", "graph")
    if not isinstance(graph_id, str) or not graph_id:
        raise _corrupt("snapshot.graph_id", "graph_id must be a non-empty string", value=graph_id, expected="non-empty string")
    nodes_raw = snapshot.get("nodes")
    if not isinstance(nodes_raw, list):
        raise _corrupt("snapshot.nodes", "nodes must be a list", value=nodes_raw, expected="list of node records")
    links_raw = snapshot.get("links")
    if not isinstance(links_raw, list):
        raise _corrupt("snapshot.links", "links must be a list", value=links_raw, expected="list of link records")
    interface_raw = snapshot.get("interface")
    if not isinstance(interface_raw, list):
        raise _corrupt("snapshot.interface", "interface must be a list", value=interface_raw, expected="list of interface records")
    controls_raw = snapshot.get("controls")
    if not isinstance(controls_raw, Mapping):
        raise _corrupt("snapshot.controls", "controls must be a mapping", value=controls_raw, expected="mapping of instance ids to control values")
    nodes = _snapshot_nodes(nodes_raw)
    links = _snapshot_links(links_raw, nodes)
    interface = _snapshot_interface(interface_raw)
    controls = _snapshot_controls(controls_raw, interface)
    return {"graph_id": graph_id, "nodes": list(nodes.values()), "links": links, "interface": list(interface.values()), "controls": controls}
