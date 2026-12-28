# -*- coding: utf-8 -*-
"""Pure validation rules for Geometry Nodes graphs.

Only the Python standard library is used: no bpy dependency, so these rules can
run in unit tests and in any modeling adapter.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, Mapping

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
        return ValidationError(
            self.code,
            f"{prefix}{self.input}",
            self.message,
            value=self.value,
            expected=self.expected,
            domain=self.domain,
        )

    def to_dict(self) -> dict[str, Any]:
        result: dict[str, Any] = {"code": self.code, "input": self.input, "message": self.message}
        if self.value is not _UNSET:
            result["value"] = self.value
        if self.expected is not None:
            result["expected"] = self.expected
        if self.domain is not None:
            result["domain"] = self.domain
        return result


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
    def float(
        cls,
        *,
        minimum: float | None = None,
        maximum: float | None = None,
        exclusive_minimum: bool = False,
        exclusive_maximum: bool = False,
    ) -> "FieldSpec":
        return cls(
            "float",
            minimum=minimum,
            maximum=maximum,
            exclusive_minimum=exclusive_minimum,
            exclusive_maximum=exclusive_maximum,
        )

    @classmethod
    def integer(
        cls,
        *,
        minimum: int | None = None,
        maximum: int | None = None,
        exclusive_minimum: bool = False,
        exclusive_maximum: bool = False,
    ) -> "FieldSpec":
        return cls(
            "int",
            minimum=minimum,
            maximum=maximum,
            exclusive_minimum=exclusive_minimum,
            exclusive_maximum=exclusive_maximum,
        )

    @classmethod
    def positive_integer(cls, *, minimum: int = 1, maximum: int | None = None) -> "FieldSpec":
        floor = max(1, minimum)
        return cls.integer(minimum=floor, maximum=maximum)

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


def _range_domain(spec: FieldSpec) -> dict[str, Any]:
    return {
        "minimum": spec.minimum,
        "maximum": spec.maximum,
        "exclusive_minimum": spec.exclusive_minimum,
        "exclusive_maximum": spec.exclusive_maximum,
    }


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
    if spec.minimum is not None:
        too_low = value <= spec.minimum if spec.exclusive_minimum else value < spec.minimum
        if too_low:
            raise ValidationError(
                "out_of_range",
                name,
                f"{name}={value!r} is out of range; legal domain: {_describe_range(spec)}",
                value=value,
                expected=_describe_range(spec),
                domain=_range_domain(spec),
            )
    if spec.maximum is not None:
        too_high = value >= spec.maximum if spec.exclusive_maximum else value > spec.maximum
        if too_high:
            raise ValidationError(
                "out_of_range",
                name,
                f"{name}={value!r} is out of range; legal domain: {_describe_range(spec)}",
                value=value,
                expected=_describe_range(spec),
                domain=_range_domain(spec),
            )


def validate_value(name: str, value: Any, spec: FieldSpec) -> Any:
    """Validate one value against a FieldSpec and return its normalized form."""
    if not isinstance(name, str) or not name:
        raise ValidationError(
            "invalid_type", "input", "input name must be a non-empty string", expected="non-empty string"
        )
    kind = spec.kind
    if kind == "float":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValidationError(
                "invalid_type",
                name,
                f"{name} must be a finite number, got {type(value).__name__}",
                value=value,
                expected="finite number",
            )
        number = float(value)
        if not math.isfinite(number):
            raise ValidationError(
                "non_finite",
                name,
                f"{name} must be a finite number, got {value!r}",
                value=value,
                expected="finite number",
                domain={"finite": True},
            )
        _check_range(name, number, spec)
        return number
    if kind == "int":
        if isinstance(value, bool):
            raise ValidationError(
                "invalid_type",
                name,
                f"{name} must be an integer, got bool",
                value=value,
                expected="integer",
            )
        if isinstance(value, float):
            if not math.isfinite(value):
                raise ValidationError(
                    "non_finite",
                    name,
                    f"{name} must be a finite integer, got {value!r}",
                    value=value,
                    expected="finite integer",
                    domain={"finite": True, "integer": True},
                )
            raise ValidationError(
                "invalid_type",
                name,
                f"{name} must be an integer, got float",
                value=value,
                expected="integer",
            )
        if not isinstance(value, int):
            raise ValidationError(
                "invalid_type",
                name,
                f"{name} must be an integer, got {type(value).__name__}",
                value=value,
                expected="integer",
            )
        _check_range(name, value, spec)
        return value
    if kind == "bool":
        if not isinstance(value, bool):
            raise ValidationError(
                "invalid_type",
                name,
                f"{name} must be a boolean, got {type(value).__name__}",
                value=value,
                expected="boolean",
            )
        return value
    if kind == "string":
        if not isinstance(value, str):
            raise ValidationError(
                "invalid_type",
                name,
                f"{name} must be a string, got {type(value).__name__}",
                value=value,
                expected="string",
            )
        if spec.non_empty and not value:
            raise ValidationError(
                "empty_string",
                name,
                f"{name} must be a non-empty string",
                value=value,
                expected="non-empty string",
            )
        if spec.max_length is not None and len(value) > spec.max_length:
            raise ValidationError(
                "out_of_range",
                name,
                f"{name} length {len(value)} exceeds {spec.max_length}",
                value=value,
                expected=f"at most {spec.max_length} characters",
                domain={"max_length": spec.max_length},
            )
        return value
    if kind == "vector":
        length = spec.length if spec.length is not None else 3
        if isinstance(value, (str, bytes)) or not isinstance(value, (list, tuple)):
            raise ValidationError(
                "invalid_type",
                name,
                f"{name} must be a vector of {length} numbers, got {type(value).__name__}",
                value=value,
                expected=f"vector of {length} numbers",
                domain={"length": length},
            )
        if len(value) != length:
            raise ValidationError(
                "invalid_type",
                name,
                f"{name} must have {length} components, got {len(value)}",
                value=value,
                expected=f"vector of {length} numbers",
                domain={"length": length},
            )
        normalized = []
        for index, item in enumerate(value):
            if isinstance(item, bool) or not isinstance(item, (int, float)):
                raise ValidationError(
                    "invalid_type",
                    name,
                    f"{name}[{index}] must be a finite number, got {type(item).__name__}",
                    value=item,
                    expected=f"vector of {length} numbers",
                    domain={"length": length},
                )
            number = float(item)
            if not math.isfinite(number):
                raise ValidationError(
                    "non_finite",
                    name,
                    f"{name}[{index}] must be finite, got {item!r}",
                    value=item,
                    expected=f"vector of {length} finite numbers",
                    domain={"length": length},
                )
            normalized.append(number)
        return tuple(normalized)
    if kind == "enum":
        for choice in spec.choices:
            if type(value) is type(choice) and value == choice:
                return value
        raise ValidationError(
            "invalid_enum",
            name,
            f"{name}={value!r} is not allowed; expected one of {list(spec.choices)!r}",
            value=value,
            expected="one of the allowed values",
            domain=list(spec.choices),
        )
    raise ValueError(f"unknown field spec kind: {kind!r}")


def validate_fields(
    values: Mapping[str, Any],
    specs: Mapping[str, FieldSpec],
    *,
    prefix: str = "",
) -> dict[str, Any]:
    """Validate a full mapping of inputs against named specs; any failure aborts all."""
    if not isinstance(values, Mapping):
        raise ValidationError(
            "invalid_type",
            f"{prefix}fields",
            "expected a mapping of input names to values",
            value=values,
            expected="mapping",
        )
    normalized: dict[str, Any] = {}
    for name, spec in specs.items():
        if name not in values:
            raise ValidationError(
                "missing_field",
                f"{prefix}{name}",
                f"missing required input {name}",
                expected="required input",
                domain=_spec_domain(spec),
            )
        try:
            normalized[name] = validate_value(name, values[name], spec)
        except ValidationError as err:
            raise err.with_prefix(prefix) from None
    for name in values:
        if name not in specs:
            raise ValidationError(
                "unknown_field",
                f"{prefix}{name}",
                f"unknown input {name}",
                value=values[name],
                expected="one of: " + ", ".join(specs),
            )
    return normalized


def validate_float(
    name: str,
    value: Any,
    *,
    minimum: float | None = None,
    maximum: float | None = None,
    exclusive_minimum: bool = False,
    exclusive_maximum: bool = False,
) -> float:
    return validate_value(
        name,
        value,
        FieldSpec.float(
            minimum=minimum,
            maximum=maximum,
            exclusive_minimum=exclusive_minimum,
            exclusive_maximum=exclusive_maximum,
        ),
    )


def validate_int(
    name: str,
    value: Any,
    *,
    minimum: int | None = None,
    maximum: int | None = None,
    exclusive_minimum: bool = False,
    exclusive_maximum: bool = False,
) -> int:
    return validate_value(
        name,
        value,
        FieldSpec.integer(
            minimum=minimum,
            maximum=maximum,
            exclusive_minimum=exclusive_minimum,
            exclusive_maximum=exclusive_maximum,
        ),
    )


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
            raise ValidationError(
                "non_finite",
                name,
                f"{name} must be a finite scalar, got {value!r}",
                value=value,
                expected="finite scalar",
                domain={"finite": True},
            )
        return value
    raise ValidationError(
        "invalid_type",
        name,
        f"{name} must be a finite scalar (bool, int, float, str or null), got {type(value).__name__}",
        value=value,
        expected="finite scalar",
    )


def spec_for_socket_type(
    socket_type: str,
    *,
    minimum: float | int | None = None,
    maximum: float | int | None = None,
) -> FieldSpec | None:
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


def spec_for_interface_type(
    item_type: str,
    *,
    minimum: float | int | None = None,
    maximum: float | int | None = None,
) -> FieldSpec | None:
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
