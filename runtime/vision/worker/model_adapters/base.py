# -*- coding: utf-8 -*-
"""Base types for versioned task adapters and the shared result/error contract.

Adapters are controlled plugin code: manifest JSON only references a registered
id/version, never a module path or executable string. This module owns the pure
data contracts (parameter schema, execution receipt, error constructors) and
never imports OpenCV, ONNX Runtime or concrete task decoders.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Callable

from protocol import VisionError

EXECUTION_KEYS = ("backend", "engine", "target", "device", "provider", "dtype")
ADAPTER_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_.-]{0,63}$")
PARAM_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.-]{0,63}$")
PARAM_KINDS = frozenset({"int", "float", "number", "bool", "str", "enum"})
_MISSING = object()


def unsupported(message: str, details: dict[str, Any] | None = None, fix: str | None = None) -> VisionError:
    return VisionError(
        "vision_model_unsupported",
        "config",
        message,
        fix=fix,
        retryable=False,
        details=details,
    )


def unconfigured(message: str, details: dict[str, Any] | None = None, fix: str | None = None) -> VisionError:
    return VisionError(
        "vision_model_unconfigured",
        "config",
        message,
        fix=fix,
        retryable=False,
        details=details,
    )


def input_invalid(message: str, details: dict[str, Any] | None = None) -> VisionError:
    return VisionError("vision_input_invalid", "input", message, retryable=False, details=details)


def output_too_large(message: str, details: dict[str, Any] | None = None) -> VisionError:
    return VisionError("vision_output_too_large", "vision", message, retryable=False, details=details)


def execution_block(
    *,
    backend: Any,
    engine: Any,
    target: Any,
    device: Any,
    provider: Any,
    dtype: Any,
) -> dict[str, Any]:
    """Build the exact six-key execution receipt shared by all engines."""
    for name, value in (("backend", backend), ("engine", engine), ("device", device), ("dtype", dtype)):
        if not isinstance(value, str) or not value.strip():
            raise input_invalid(name + " must be a non-empty string", {"field": name, "value": value})
    for name, value in (("target", target), ("provider", provider)):
        if value is not None and (not isinstance(value, str) or not value.strip()):
            raise input_invalid(name + " must be null or a non-empty string", {"field": name, "value": value})
    return {
        "backend": backend,
        "engine": engine,
        "target": target,
        "device": device,
        "provider": provider,
        "dtype": dtype,
    }


def _param_error(code: str, message: str, field_name: str, details: dict[str, Any] | None = None) -> VisionError:
    payload = {"field": field_name}
    if details:
        payload.update(details)
    if code == "manifest":
        return unconfigured(message, payload)
    return input_invalid(message, payload)


@dataclass(frozen=True)
class ParamSpec:
    """One bounded scalar parameter declared by an adapter schema."""

    kind: str
    default: Any = None
    minimum: float | int | None = None
    maximum: float | int | None = None
    choices: tuple[str, ...] = ()
    max_length: int | None = None
    required: bool = False

    def __post_init__(self) -> None:
        if self.kind not in PARAM_KINDS:
            raise ValueError("unsupported ParamSpec kind: " + repr(self.kind))
        if self.kind == "enum" and not self.choices:
            raise ValueError("enum ParamSpec requires non-empty choices")
        if self.minimum is not None and self.maximum is not None and self.minimum > self.maximum:
            raise ValueError("ParamSpec minimum cannot exceed maximum")
        if self.default is not None:
            # Validate the adapter's own default at registration time.
            self.validate(self.default, source="manifest", field_name="default")

    def validate(self, value: Any, *, source: str, field_name: str) -> Any:
        if self.kind == "int":
            if isinstance(value, bool) or not isinstance(value, int):
                raise _param_error(source, field_name + " must be an integer", field_name, {"value": value})
            if self.minimum is not None and value < self.minimum:
                raise _param_error(
                    source,
                    field_name + " must be >= " + str(self.minimum),
                    field_name,
                    {"value": value, "minimum": self.minimum},
                )
            if self.maximum is not None and value > self.maximum:
                raise _param_error(
                    source,
                    field_name + " must be <= " + str(self.maximum),
                    field_name,
                    {"value": value, "maximum": self.maximum},
                )
            return value
        if self.kind in ("float", "number"):
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise _param_error(source, field_name + " must be a finite number", field_name, {"value": value})
            number = float(value)
            if not math.isfinite(number):
                raise _param_error(source, field_name + " must be a finite number", field_name, {"value": value})
            if self.minimum is not None and number < self.minimum:
                raise _param_error(
                    source,
                    field_name + " must be >= " + str(self.minimum),
                    field_name,
                    {"value": number, "minimum": self.minimum},
                )
            if self.maximum is not None and number > self.maximum:
                raise _param_error(
                    source,
                    field_name + " must be <= " + str(self.maximum),
                    field_name,
                    {"value": number, "maximum": self.maximum},
                )
            return number
        if self.kind == "bool":
            if not isinstance(value, bool):
                raise _param_error(source, field_name + " must be a boolean", field_name, {"value": value})
            return value
        if self.kind in ("str", "enum"):
            if not isinstance(value, str):
                raise _param_error(source, field_name + " must be a string", field_name, {"value": value})
            limit = self.max_length if self.max_length is not None else 256
            if len(value) > limit:
                raise _param_error(
                    source,
                    field_name + " is too long (limit " + str(limit) + ")",
                    field_name,
                    {"actual": len(value), "limit": limit},
                )
            if self.kind == "enum" and value not in self.choices:
                raise _param_error(
                    source,
                    field_name + " must be one of " + ", ".join(self.choices),
                    field_name,
                    {"value": value, "allowed": list(self.choices)},
                )
            return value
        raise ValueError("unsupported ParamSpec kind: " + repr(self.kind))  # pragma: no cover


def resolve_params(
    schema: dict[str, ParamSpec],
    raw: Any,
    *,
    source: str,
    field_prefix: str,
) -> dict[str, Any]:
    """Validate a manifest params group or request options against an adapter schema."""
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise _param_error(source, field_prefix + " must be an object", field_prefix.rstrip(".") or "params")
    unknown = sorted(key for key in raw if key not in schema)
    if unknown:
        field_name = field_prefix + unknown[0]
        raise _param_error(
            source,
            field_prefix + " has unknown field(s): " + ", ".join(unknown),
            field_name,
            {"unknown": unknown},
        )
    resolved: dict[str, Any] = {}
    for key, spec in schema.items():
        field_name = field_prefix + key
        if key in raw:
            resolved[key] = spec.validate(raw[key], source=source, field_name=field_name)
        elif spec.default is not None:
            resolved[key] = spec.validate(spec.default, source=source, field_name=field_name)
        elif spec.required:
            raise _param_error(source, field_name + " is required", field_name)
    return resolved


@dataclass(frozen=True)
class AdapterSpec:
    """A registered task adapter contract; implementations live in controlled modules."""

    id: str
    version: int
    task: str
    input_roles: tuple[str, ...]
    output_roles: tuple[str, ...]
    manifest_params: dict[str, ParamSpec] = field(default_factory=dict)
    request_options: dict[str, ParamSpec] = field(default_factory=dict)
    preprocess: Callable[..., Any] = lambda _descriptor, _request: ({}, {})
    decode: Callable[..., Any] = lambda _descriptor, _outputs, _context, _options: {}

    def validate_definition(self) -> None:
        if not isinstance(self.id, str) or not ADAPTER_ID_RE.fullmatch(self.id):
            raise ValueError("adapter id is not valid: " + repr(self.id))
        if isinstance(self.version, bool) or not isinstance(self.version, int) or self.version < 1:
            raise ValueError("adapter version must be a positive integer")
        if not isinstance(self.task, str) or not self.task:
            raise ValueError("adapter task must be a non-empty string")
        for label, roles in (("input_roles", self.input_roles), ("output_roles", self.output_roles)):
            if not isinstance(roles, tuple) or not roles or any(not isinstance(role, str) or not role for role in roles):
                raise ValueError(label + " must be a non-empty tuple of role names")
        for label, schema in (("manifest_params", self.manifest_params), ("request_options", self.request_options)):
            if not isinstance(schema, dict):
                raise ValueError(label + " must be a dict")
            for key, spec in schema.items():
                if not isinstance(key, str) or not PARAM_KEY_RE.fullmatch(key):
                    raise ValueError(label + " key is not valid: " + repr(key))
                if not isinstance(spec, ParamSpec):
                    raise ValueError(label + "." + key + " must be a ParamSpec")
        if not callable(self.preprocess) or not callable(self.decode):
            raise ValueError("preprocess and decode must be callable")
