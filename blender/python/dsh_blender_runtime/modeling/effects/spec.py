# -*- coding: utf-8 -*-
"""Typed modifier effect registry, strict parameter validation and JSON-safe schema.

Pure contract module: no bpy import and no scene access. Every effect kind declares
its Blender type and closed field set; add mode requires declared fields and fills
defaults, set mode accepts a non-empty subset and never mutates caller input.
"""

import math
from dataclasses import dataclass

from .. import resources

EFFECT_LIST = "modeling_effect_list"
EFFECT_ADD = "modeling_effect_add"
EFFECT_SET = "modeling_effect_set"
EFFECT_MOVE = "modeling_effect_move"
EFFECT_ENABLE = "modeling_effect_enable"
EFFECT_REMOVE = "modeling_effect_remove"
EFFECT_BAKE = "modeling_effect_bake"

EFFECT_KINDS = ("bevel", "boolean", "subdivision_surface", "solidify", "mirror", "array")
ACTION_NAMES = (
    EFFECT_LIST,
    EFFECT_ADD,
    EFFECT_SET,
    EFFECT_MOVE,
    EFFECT_ENABLE,
    EFFECT_REMOVE,
    EFFECT_BAKE,
)
EFFECT_BASE_ERRORS = (
    "invalid_params",
    "caller_identity_required",
    "scope_forbidden",
    "session_required",
    "session_not_ready",
    "unsupported",
    "modeling_resource_missing",
    "modeling_revision_conflict",
)
EFFECT_WRITE_ERRORS = EFFECT_BASE_ERRORS + ("scope_conflict", "modeling_recovery_required")
EFFECT_DECLARED_ERRORS = {
    EFFECT_LIST: set(EFFECT_BASE_ERRORS),
    EFFECT_ADD: set(EFFECT_WRITE_ERRORS) | {"modeling_invalid_order"},
    EFFECT_SET: set(EFFECT_WRITE_ERRORS),
    EFFECT_MOVE: set(EFFECT_WRITE_ERRORS) | {"modeling_invalid_order"},
    EFFECT_ENABLE: set(EFFECT_WRITE_ERRORS),
    EFFECT_REMOVE: set(EFFECT_WRITE_ERRORS),
    EFFECT_BAKE: set(EFFECT_WRITE_ERRORS) | {"modeling_invalid_order"},
}
PERSISTENCE_VALUES = ("keep_live", "bake")
BOOLEAN_OPERATIONS = ("difference", "union", "intersect")
SUBDIVISION_TYPES = ("catmull_clark", "simple")
AXIS_VALUES = ("x", "y", "z")
MIRROR_THRESHOLD_DEFAULT_MM = 1.0
ARRAY_THRESHOLD_DEFAULT_MM = 10.0


@dataclass(frozen=True)
class EffectField:
    key: str
    value_type: str
    required: bool = False
    default: object = None
    choices: tuple = ()
    minimum: object = None
    maximum: object = None

    def schema_row(self):
        row = {"key": self.key, "type": self.value_type, "required": self.required}
        if self.default is not None:
            row["default"] = list(self.default) if isinstance(self.default, tuple) else self.default
        if self.choices:
            row["choices"] = list(self.choices)
        if self.minimum is not None:
            row["minimum"] = self.minimum
        if self.maximum is not None:
            row["maximum"] = self.maximum
        return row


@dataclass(frozen=True)
class EffectSpec:
    kind: str
    blender_type: str
    fields: tuple
    add_required: tuple

    @property
    def field_map(self):
        return {field.key: field for field in self.fields}


def _field(key, value_type, **kwargs):
    return EffectField(key=key, value_type=value_type, **kwargs)


_EFFECT_SPECS = {
    "bevel": EffectSpec(
        "bevel",
        "BEVEL",
        (
            _field("width_mm", "mm_positive", required=True),
            _field("segments", "int", required=True, minimum=1, maximum=64),
            _field("angle_deg", "angle_deg", required=True, minimum=0.0, maximum=180.0),
        ),
        ("width_mm", "segments", "angle_deg"),
    ),
    "boolean": EffectSpec(
        "boolean",
        "BOOLEAN",
        (
            _field("operation", "enum", required=True, choices=BOOLEAN_OPERATIONS),
            _field("cutter", "object_ref", required=True),
        ),
        ("operation", "cutter"),
    ),
    "subdivision_surface": EffectSpec(
        "subdivision_surface",
        "SUBSURF",
        (
            _field("levels", "int", required=True, minimum=0, maximum=6),
            _field("render_levels", "int", minimum=0, maximum=6),
            _field("subdivision_type", "enum", default="catmull_clark", choices=SUBDIVISION_TYPES),
        ),
        ("levels",),
    ),
    "solidify": EffectSpec(
        "solidify",
        "SOLIDIFY",
        (
            _field("thickness_mm", "mm_positive", required=True),
            _field("offset", "float", default=-1.0, minimum=-1.0, maximum=1.0),
            _field("use_even_offset", "bool", default=False),
            _field("use_rim", "bool", default=True),
        ),
        ("thickness_mm",),
    ),
    "mirror": EffectSpec(
        "mirror",
        "MIRROR",
        (
            _field("axes", "axes", required=True),
            _field("use_clip", "bool", default=False),
            _field("use_mirror_merge", "bool", default=True),
            _field("merge_threshold_mm", "mm_positive", default=MIRROR_THRESHOLD_DEFAULT_MM),
        ),
        ("axes",),
    ),
    "array": EffectSpec(
        "array",
        "ARRAY",
        (
            _field("count", "int", required=True, minimum=1, maximum=100),
            _field("use_relative_offset", "bool", default=True),
            _field("relative_offset", "vec3", default=(1.0, 0.0, 0.0)),
            _field("use_constant_offset", "bool", default=False),
            _field("constant_offset_mm", "vec3", default=(0.0, 0.0, 0.0)),
            _field("use_merge_vertices", "bool", default=False),
            _field("merge_threshold_mm", "mm_positive", default=ARRAY_THRESHOLD_DEFAULT_MM),
        ),
        ("count",),
    ),
}
_SPEC_ORDER = tuple(_EFFECT_SPECS[kind] for kind in EFFECT_KINDS)
BLENDER_TYPE_TO_EFFECT = {spec.blender_type: spec.kind for spec in _SPEC_ORDER}


def effect_spec(kind):
    """Return the typed effect spec; unknown kinds fail closed with invalid_params."""
    if not isinstance(kind, str) or kind not in _EFFECT_SPECS:
        raise resources.ModelingError("invalid_params", "unknown modifier effect kind", {"effect": kind})
    return _EFFECT_SPECS[kind]


def _is_finite_number(value):
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(float(value))
    )


def _invalid(field, value, message=None):
    raise resources.ModelingError(
        "invalid_params",
        message or ("invalid value for " + field.key),
        {field.key: value},
    )


def _normalize_field(field, value):
    kind = field.value_type
    if kind == "mm_positive":
        if not _is_finite_number(value) or float(value) <= 0.0:
            _invalid(field, value, field.key + " must be a finite number > 0")
        return float(value)
    if kind == "angle_deg":
        if not _is_finite_number(value) or not (0.0 <= float(value) <= 180.0):
            _invalid(field, value, field.key + " must be a finite number in [0, 180]")
        return float(value)
    if kind == "float":
        if not _is_finite_number(value):
            _invalid(field, value, field.key + " must be a finite number")
        number = float(value)
        if field.minimum is not None and number < float(field.minimum):
            _invalid(field, value, field.key + " is below the declared minimum")
        if field.maximum is not None and number > float(field.maximum):
            _invalid(field, value, field.key + " is above the declared maximum")
        return number
    if kind == "int":
        if isinstance(value, bool) or not isinstance(value, int):
            _invalid(field, value, field.key + " must be an integer")
        if field.minimum is not None and value < field.minimum:
            _invalid(field, value, field.key + " is below the declared minimum")
        if field.maximum is not None and value > field.maximum:
            _invalid(field, value, field.key + " is above the declared maximum")
        return value
    if kind == "bool":
        if not isinstance(value, bool):
            _invalid(field, value, field.key + " must be a boolean")
        return value
    if kind == "enum":
        if not isinstance(value, str) or value not in field.choices:
            _invalid(field, value, field.key + " must be one of " + ", ".join(field.choices))
        return value
    if kind == "object_ref":
        try:
            ref = resources.validate_ref(value)
        except resources.ModelingError as error:
            raise resources.ModelingError(
                "invalid_params", "invalid " + field.key + " reference", {field.key: value}
            ) from error
        if ref["kind"] != "object":
            raise resources.ModelingError(
                "invalid_params", field.key + " must be an object reference", {"kind": ref["kind"]}
            )
        return ref
    if kind == "axes":
        if not isinstance(value, list) or not value:
            _invalid(field, value, "axes must be a non-empty list of x, y or z")
        if any(not isinstance(item, str) or item not in AXIS_VALUES for item in value):
            _invalid(field, value, "axes must contain only x, y or z")
        if len(set(value)) != len(value):
            _invalid(field, value, "axes must not repeat")
        return sorted(value)
    if kind == "vec3":
        if not isinstance(value, list) or len(value) != 3:
            _invalid(field, value, field.key + " must be a list of three finite numbers")
        if any(not _is_finite_number(item) for item in value):
            _invalid(field, value, field.key + " must contain finite numbers")
        return [float(item) for item in value]
    _invalid(field, value, "unsupported field type")


def validate_parameters(kind, params, *, mode="add"):
    """Validate closed effect parameters; add fills defaults, set accepts a non-empty subset."""
    spec = effect_spec(kind)
    if mode not in ("add", "set"):
        raise resources.ModelingError("invalid_params", "mode must be add or set", {"mode": mode})
    if not isinstance(params, dict):
        raise resources.ModelingError("invalid_params", "effect parameters must be an object")
    field_map = spec.field_map
    unknown = sorted(key for key in params if key not in field_map)
    if unknown:
        raise resources.ModelingError("invalid_params", "unknown effect parameters", {"unknown": unknown})
    if mode == "set":
        if not params:
            raise resources.ModelingError("invalid_params", "at least one declared parameter is required")
        return {key: _normalize_field(field_map[key], value) for key, value in params.items()}
    missing = [key for key in spec.add_required if key not in params]
    if missing:
        raise resources.ModelingError("invalid_params", "missing required effect parameters", {"missing": missing})
    normalized = {}
    for field in spec.fields:
        if field.key in params:
            normalized[field.key] = _normalize_field(field, params[field.key])
        elif field.key == "render_levels":
            normalized[field.key] = normalized["levels"]
        elif field.default is not None:
            normalized[field.key] = list(field.default) if isinstance(field.default, tuple) else field.default
    return normalized


def set_parameter_kinds(params):
    """Effect kinds whose declared field set covers every provided parameter key."""
    if not isinstance(params, dict) or not params:
        return ()
    keys = set(params)
    return tuple(spec.kind for spec in _SPEC_ORDER if keys <= set(spec.field_map))


def resolve_set_parameters(params):
    """Normalize set parameters when every candidate effect agrees on the provided fields."""
    if not isinstance(params, dict) or not params:
        raise resources.ModelingError("invalid_params", "at least one declared parameter is required")
    specs = [spec for spec in _SPEC_ORDER if set(params) <= set(spec.field_map)]
    if not specs:
        raise resources.ModelingError("invalid_params", "parameters do not match any declared effect")
    normalized = {}
    for key, value in params.items():
        definitions = [spec.field_map[key] for spec in specs]
        first = definitions[0]
        for other in definitions[1:]:
            if (
                other.value_type != first.value_type
                or other.choices != first.choices
                or other.minimum != first.minimum
                or other.maximum != first.maximum
            ):
                raise resources.ModelingError(
                    "invalid_params", "parameters are ambiguous across effect kinds", {"parameter": key}
                )
        normalized[key] = _normalize_field(first, value)
    return normalized, tuple(spec.kind for spec in specs)


def action_schema():
    """JSON-safe description of effect kinds, declared fields and action error catalogs."""
    effects = {}
    for spec in _SPEC_ORDER:
        effects[spec.kind] = {
            "kind": spec.kind,
            "blender_type": spec.blender_type,
            "fields": [field.schema_row() for field in spec.fields],
            "add_required": list(spec.add_required),
        }
    actions = {}
    for op in ACTION_NAMES:
        actions[op] = {
            "op": op,
            "effect": "read" if op == EFFECT_LIST else "write",
            "errors": sorted(EFFECT_DECLARED_ERRORS[op]),
        }
    return {"effects": effects, "actions": actions}
