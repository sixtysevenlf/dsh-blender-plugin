# -*- coding: utf-8 -*-
"""Strict pure-JSON model.json v1 manifest parser for the vision worker.

The manifest is a self-contained directory declaration: model.json plus the
relative regular files it references. Parsing is pure data validation; it never
imports adapter code, executes manifest strings, reads URLs or touches the
network. Path containment, symlink rejection and the v1 hard limits are enforced
here, because the worker is the semantic authority for model configuration.
"""
from __future__ import annotations

import json
import os
import re
import stat
import ntpath
from dataclasses import dataclass, field
from typing import Any, NamedTuple

from protocol import VisionError

MANIFEST_FILENAME = "model.json"
MAX_MANIFEST_BYTES = 262_144
MAX_REFERENCED_FILES = 32
MAX_REFERENCED_FILE_BYTES = 4_294_967_296
MAX_TOTAL_REFERENCED_BYTES = 8_589_934_592
MAX_MODEL_CANDIDATES = 256

SCHEMA_VERSION = 1
MAX_SHAPE_DIM = 2_147_483_647
MAX_SAFE_INTEGER = 9_007_199_254_740_991
MAX_PARAM_KEYS = 32
MAX_IO_ITEMS = 16
MAX_IO_DIMS = 8
MAX_ASSET_ROLES = 16
MAX_ROLE_LENGTH = 32
MAX_STRING_LENGTH = 256
MAX_PATH_LENGTH = 1024

_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.-]{0,63}$")
_ROLE_RE = re.compile(r"^[a-z][a-z0-9_-]{0,31}$")
_PARAM_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.-]{0,63}$")
_TASK_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
_FORMAT_RE = re.compile(r"^[a-z0-9][a-z0-9_.-]{0,31}$")
_PLATFORM_RE = re.compile(r"^[a-z0-9]+-[a-z0-9]+$")
_URL_RE = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://")

_DTYPES = frozenset({"float32", "float16", "int8", "uint8", "int32", "int64", "bool"})
_LAYOUTS = frozenset(
    {
        "N",
        "NC",
        "NH",
        "HW",
        "CHW",
        "HWC",
        "NCHW",
        "NHWC",
        "1D",
        "2D",
        "3D",
        "4D",
    }
)
_COLORS = frozenset({"rgb", "bgr", "gray", "none"})
_RESIZE_MODES = frozenset({"stretch", "letterbox"})
_RESIZE_KEYS = frozenset({"width", "height", "mode", "padValue", "stride"})
_PREPROCESS_KEYS = frozenset({"resize", "color", "mean", "std", "scale", "layout", "dtype", "input"})
_REQUIRES_KEYS = frozenset(
    {"engine", "backend", "target", "platforms", "dtype", "dtypes", "opencv", "onnxruntime", "loaders"}
)
_REQUIRED_KEYS = frozenset({"schemaVersion", "id", "version", "format", "files", "task", "adapter", "io"})
_TOP_KEYS = _REQUIRED_KEYS | frozenset({"preprocess", "params", "assets", "requires"})
_FORBIDDEN_KEYS = frozenset(
    {"script", "scripts", "module", "modules", "entrypoint", "entrypoints", "code", "python", "command", "commands", "url", "urls"}
)


class ShapeDim(NamedTuple):
    min: int
    max: int


@dataclass(frozen=True)
class TensorContract:
    name: str
    dtype: str
    layout: str
    shape: tuple[ShapeDim, ...]
    role: str

    @property
    def fixed_shape(self) -> tuple[int, ...] | None:
        if all(dim.min == dim.max for dim in self.shape):
            return tuple(dim.min for dim in self.shape)
        return None


@dataclass(frozen=True)
class ModelDescriptor:
    """Normalized executable model description shared by manifests and legacy YAML."""

    schema_version: int
    id: str
    version: str
    format: str
    task: str
    adapter_id: str
    adapter_version: int
    manifest_path: str | None
    directory: str
    files: dict[str, str]
    assets: dict[str, str]
    inputs: tuple[TensorContract, ...]
    outputs: tuple[TensorContract, ...]
    preprocess: dict[str, Any]
    params: dict[str, Any]
    requires: dict[str, Any]
    source: str = "manifest"


@dataclass(frozen=True)
class ManifestIssue:
    key: str
    model_id: str | None
    code: str
    message: str
    fix: str | None
    details: dict[str, Any]


@dataclass
class ManifestCatalog:
    models_dir: str
    candidates: tuple[str, ...] = ()
    manifests: dict[str, ModelDescriptor] = field(default_factory=dict)
    issues: dict[str, ManifestIssue] = field(default_factory=dict)


def _err(
    message: str,
    *,
    manifest: str | None = None,
    model_id: str | None = None,
    field_name: str | None = None,
    fix: str | None = None,
    **extra: Any,
) -> VisionError:
    details: dict[str, Any] = {}
    if manifest is not None:
        details["manifest"] = manifest
    if model_id is not None:
        details["model"] = model_id
    if field_name is not None:
        details["field"] = field_name
    details.update(extra)
    return VisionError(
        "vision_model_unconfigured",
        "config",
        message,
        fix=fix
        if fix is not None
        else "Fix the model.json manifest to match the v1 schema (see docs/vision-models.md).",
        retryable=False,
        details=details,
    )


def _validate_model_id(model_id: object) -> bool:
    return isinstance(model_id, str) and _ID_RE.fullmatch(model_id) is not None


def _validate_labels_asset(path: str, *, manifest: str, model_id: str, field_name: str) -> None:
    try:
        with open(path, "r", encoding="utf-8-sig") as handle:
            text = handle.read()
    except OSError as exc:
        raise _err(
            "labels file cannot be read: " + str(exc),
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
        ) from exc
    if text.endswith("\n"):
        text = text[:-1]
    lines = text.split("\n") if text else []
    for index, line in enumerate(lines, start=1):
        if line.endswith("\r"):
            line = line[:-1]
        if line == "":
            raise _err(
                "labels file has an empty line at line " + str(index),
                manifest=manifest,
                model_id=model_id,
                field_name=field_name,
                line=index,
            )
    if not lines:
        raise _err("labels file is empty", manifest=manifest, model_id=model_id, field_name=field_name)


def _is_symlink(path: str) -> bool:
    """Central seam for symlink checks (also monkeypatched in unit tests)."""
    return os.path.islink(path)


def _regular_file_size(path: str) -> int:
    info = os.lstat(path)
    if not stat.S_ISREG(info.st_mode):
        raise OSError("not a regular file")
    return int(info.st_size)


def _reject_json_constant(value: str) -> Any:
    raise ValueError("non-finite JSON constant " + value)


def _reject_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key " + repr(key))
        result[key] = value
    return result


def _parse_json(text: str, manifest: str) -> Any:
    try:
        return json.loads(
            text,
            parse_constant=_reject_json_constant,
            object_pairs_hook=_reject_duplicate_keys,
        )
    except (ValueError, TypeError) as exc:
        raise _err("manifest is not valid strict JSON: " + str(exc), manifest=manifest, field_name="manifest") from exc


def _scan_forbidden(value: Any, manifest: str, model_id: str, path: str = "") -> None:
    if isinstance(value, dict):
        for key, child in value.items():
            key_text = str(key)
            child_path = (path + "." + key_text).lstrip(".")
            if key_text in _FORBIDDEN_KEYS:
                raise _err(
                    "manifest contains forbidden executable/remote field " + repr(key_text),
                    manifest=manifest,
                    model_id=model_id,
                    field_name=child_path,
                )
            _scan_forbidden(child, manifest, model_id, child_path)
    elif isinstance(value, list):
        for index, child in enumerate(value):
            _scan_forbidden(child, manifest, model_id, path + "[" + str(index) + "]")
    elif isinstance(value, str):
        if _URL_RE.search(value):
            raise _err(
                "manifest strings must not contain URLs",
                manifest=manifest,
                model_id=model_id,
                field_name=path or "manifest",
            )


def _require_mapping(value: Any, *, manifest: str, model_id: str, field_name: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise _err(field_name + " must be an object", manifest=manifest, model_id=model_id, field_name=field_name)
    return value


def _require_exact_keys(
    value: dict[str, Any], allowed: frozenset[str] | set[str], *, manifest: str, model_id: str, field_name: str
) -> None:
    unknown = sorted(set(value) - set(allowed))
    if unknown:
        raise _err(
            field_name + " has unknown field(s): " + ", ".join(unknown),
            manifest=manifest,
            model_id=model_id,
            field_name=field_name + "." + unknown[0],
            unknown=unknown,
        )


def _require_string(
    value: Any, *, manifest: str, model_id: str, field_name: str, max_length: int = MAX_STRING_LENGTH
) -> str:
    if not isinstance(value, str) or not value:
        raise _err(field_name + " must be a non-empty string", manifest=manifest, model_id=model_id, field_name=field_name)
    if len(value) > max_length:
        raise _err(
            field_name + " is too long (limit " + str(max_length) + ")",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            actual=len(value),
            limit=max_length,
        )
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        raise _err(
            field_name + " must not contain control characters",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
        )
    return value


def _require_int(
    value: Any,
    *,
    manifest: str,
    model_id: str,
    field_name: str,
    minimum: int | None = None,
    maximum: int | None = None,
) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        raise _err(field_name + " must be an integer", manifest=manifest, model_id=model_id, field_name=field_name)
    if minimum is not None and value < minimum:
        raise _err(
            field_name + " must be >= " + str(minimum),
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            value=value,
            minimum=minimum,
        )
    if maximum is not None and value > maximum:
        raise _err(
            field_name + " must be <= " + str(maximum),
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            value=value,
            maximum=maximum,
        )
    return value


def _require_number(value: Any, *, manifest: str, model_id: str, field_name: str, positive: bool = False) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise _err(field_name + " must be a finite number", manifest=manifest, model_id=model_id, field_name=field_name)
    number = float(value)
    if number != number or number in (float("inf"), float("-inf")):
        raise _err(field_name + " must be a finite number", manifest=manifest, model_id=model_id, field_name=field_name)
    if abs(number) > MAX_SAFE_INTEGER:
        raise _err(
            field_name + " is outside the safe numeric range",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            actual=number,
            limit=MAX_SAFE_INTEGER,
        )
    if positive and number <= 0:
        raise _err(field_name + " must be > 0", manifest=manifest, model_id=model_id, field_name=field_name)
    return number


def _validate_path_text(raw: Any, *, manifest: str, model_id: str, field_name: str) -> list[str]:
    if not isinstance(raw, str) or not raw:
        raise _err(field_name + " must be a non-empty relative path", manifest=manifest, model_id=model_id, field_name=field_name)
    if len(raw) > MAX_PATH_LENGTH:
        raise _err(
            field_name + " path is too long",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            actual=len(raw),
            limit=MAX_PATH_LENGTH,
        )
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in raw):
        raise _err(field_name + " path contains control characters", manifest=manifest, model_id=model_id, field_name=field_name)
    if _URL_RE.search(raw):
        raise _err(field_name + " must not be a URL", manifest=manifest, model_id=model_id, field_name=field_name)
    if "\\" in raw:
        raise _err(
            field_name + " must use forward-slash relative paths",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            value=raw,
        )
    normalized = raw.replace("\\", "/")
    drive = ntpath.splitdrive(normalized)[0]
    if drive or normalized.startswith("/") or os.path.isabs(raw):
        raise _err(
            field_name + " must be relative to the manifest directory",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            value=raw,
        )
    segments = normalized.split("/")
    if any(segment in ("", ".", "..") for segment in segments):
        raise _err(
            field_name + " must not contain '.', '..' or empty path segments",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            value=raw,
        )
    return segments


def _resolve_contained_file(
    raw: Any,
    *,
    base_dir: str,
    models_root: str,
    manifest: str,
    model_id: str,
    field_name: str,
) -> tuple[str, int]:
    segments = _validate_path_text(raw, manifest=manifest, model_id=model_id, field_name=field_name)
    base_real = os.path.realpath(base_dir)
    root_real = os.path.realpath(models_root)
    if base_real != root_real and not base_real.startswith(root_real + os.sep):
        raise _err(
            "manifest directory escapes the shared models root",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
        )
    full = os.path.join(base_dir, *segments)
    progressive = base_dir
    for segment in segments:
        progressive = os.path.join(progressive, segment)
        if _is_symlink(progressive):
            raise _err(
                field_name + " must not reference a symlink",
                manifest=manifest,
                model_id=model_id,
                field_name=field_name,
                value=raw,
            )
    real = os.path.realpath(full)
    if real != base_real and not real.startswith(base_real + os.sep):
        raise _err(
            field_name + " escapes the manifest directory",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            value=raw,
            resolved=real,
        )
    if not os.path.exists(full):
        raise _err(
            field_name + " referenced file does not exist: " + raw,
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            value=raw,
        )
    try:
        size = _regular_file_size(full)
    except OSError as exc:
        raise _err(
            field_name + " must reference a regular file: " + raw,
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            value=raw,
            reason=str(exc),
        ) from exc
    return os.path.abspath(full), size


def _validate_shape(value: Any, *, manifest: str, model_id: str, field_name: str) -> tuple[ShapeDim, ...]:
    if not isinstance(value, list) or not value or len(value) > MAX_IO_DIMS:
        raise _err(
            field_name + " must be a 1.." + str(MAX_IO_DIMS) + " dimensional shape array",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
        )
    dimensions: list[ShapeDim] = []
    for index, raw in enumerate(value):
        dim_field = field_name + "[" + str(index) + "]"
        if isinstance(raw, dict):
            _require_exact_keys(raw, frozenset({"min", "max"}), manifest=manifest, model_id=model_id, field_name=dim_field)
            if "min" not in raw or "max" not in raw:
                raise _err(dim_field + " dynamic range needs min and max", manifest=manifest, model_id=model_id, field_name=dim_field)
            low = _require_int(raw["min"], manifest=manifest, model_id=model_id, field_name=dim_field + ".min", minimum=1, maximum=MAX_SHAPE_DIM)
            high = _require_int(raw["max"], manifest=manifest, model_id=model_id, field_name=dim_field + ".max", minimum=1, maximum=MAX_SHAPE_DIM)
            if high < low:
                raise _err(
                    dim_field + " dynamic range max must be >= min",
                    manifest=manifest,
                    model_id=model_id,
                    field_name=dim_field,
                    minimum=low,
                    maximum=high,
                )
            dimensions.append(ShapeDim(low, high))
        else:
            fixed = _require_int(raw, manifest=manifest, model_id=model_id, field_name=dim_field, minimum=1, maximum=MAX_SHAPE_DIM)
            dimensions.append(ShapeDim(fixed, fixed))
    return tuple(dimensions)


def _validate_io(
    value: Any, *, manifest: str, model_id: str, field_name: str
) -> tuple[tuple[TensorContract, ...], tuple[TensorContract, ...]]:
    obj = _require_mapping(value, manifest=manifest, model_id=model_id, field_name=field_name)
    _require_exact_keys(obj, frozenset({"inputs", "outputs"}), manifest=manifest, model_id=model_id, field_name=field_name)
    if "inputs" not in obj or "outputs" not in obj:
        raise _err(field_name + " requires both inputs and outputs", manifest=manifest, model_id=model_id, field_name=field_name)
    sides: list[tuple[TensorContract, ...]] = []
    for side in ("inputs", "outputs"):
        items = obj[side]
        side_field = field_name + "." + side
        if not isinstance(items, list) or not items or len(items) > MAX_IO_ITEMS:
            raise _err(
                side_field + " must be a non-empty array of at most " + str(MAX_IO_ITEMS) + " entries",
                manifest=manifest,
                model_id=model_id,
                field_name=side_field,
            )
        seen_names: set[str] = set()
        contracts: list[TensorContract] = []
        for index, item in enumerate(items):
            item_field = side_field + "[" + str(index) + "]"
            entry = _require_mapping(item, manifest=manifest, model_id=model_id, field_name=item_field)
            _require_exact_keys(
                entry,
                frozenset({"name", "dtype", "layout", "shape", "role"}),
                manifest=manifest,
                model_id=model_id,
                field_name=item_field,
            )
            for required in ("name", "dtype", "layout", "shape", "role"):
                if required not in entry:
                    raise _err(
                        item_field + " is missing required field " + required,
                        manifest=manifest,
                        model_id=model_id,
                        field_name=item_field + "." + required,
                    )
            name = _require_string(entry["name"], manifest=manifest, model_id=model_id, field_name=item_field + ".name", max_length=128)
            if not _NAME_RE.fullmatch(name):
                raise _err(
                    item_field + ".name is not a valid tensor name",
                    manifest=manifest,
                    model_id=model_id,
                    field_name=item_field + ".name",
                    value=name,
                )
            if name in seen_names:
                raise _err(
                    item_field + ".name is duplicated: " + name,
                    manifest=manifest,
                    model_id=model_id,
                    field_name=item_field + ".name",
                    value=name,
                )
            seen_names.add(name)
            dtype = _require_string(entry["dtype"], manifest=manifest, model_id=model_id, field_name=item_field + ".dtype", max_length=32)
            if dtype not in _DTYPES:
                raise _err(
                    item_field + ".dtype is not a supported tensor dtype: " + dtype,
                    manifest=manifest,
                    model_id=model_id,
                    field_name=item_field + ".dtype",
                    allowed=sorted(_DTYPES),
                )
            layout = _require_string(entry["layout"], manifest=manifest, model_id=model_id, field_name=item_field + ".layout", max_length=32)
            if layout not in _LAYOUTS:
                raise _err(
                    item_field + ".layout is not a supported layout: " + layout,
                    manifest=manifest,
                    model_id=model_id,
                    field_name=item_field + ".layout",
                    allowed=sorted(_LAYOUTS),
                )
            role = _require_string(entry["role"], manifest=manifest, model_id=model_id, field_name=item_field + ".role", max_length=64)
            if not _ROLE_RE.fullmatch(role):
                raise _err(
                    item_field + ".role is not a valid role name",
                    manifest=manifest,
                    model_id=model_id,
                    field_name=item_field + ".role",
                    value=role,
                )
            shape = _validate_shape(entry["shape"], manifest=manifest, model_id=model_id, field_name=item_field + ".shape")
            contracts.append(TensorContract(name=name, dtype=dtype, layout=layout, shape=shape, role=role))
        sides.append(tuple(contracts))
    return sides[0], sides[1]


def _validate_preprocess(value: Any, *, manifest: str, model_id: str, field_name: str) -> dict[str, Any]:
    obj = _require_mapping(value, manifest=manifest, model_id=model_id, field_name=field_name)
    _require_exact_keys(obj, _PREPROCESS_KEYS, manifest=manifest, model_id=model_id, field_name=field_name)
    result: dict[str, Any] = {}
    if "resize" in obj:
        resize_field = field_name + ".resize"
        resize = _require_mapping(obj["resize"], manifest=manifest, model_id=model_id, field_name=resize_field)
        _require_exact_keys(resize, _RESIZE_KEYS, manifest=manifest, model_id=model_id, field_name=resize_field)
        if "width" not in resize or "height" not in resize:
            raise _err(resize_field + " requires width and height", manifest=manifest, model_id=model_id, field_name=resize_field)
        width = _require_int(resize["width"], manifest=manifest, model_id=model_id, field_name=resize_field + ".width", minimum=1, maximum=8192)
        height = _require_int(resize["height"], manifest=manifest, model_id=model_id, field_name=resize_field + ".height", minimum=1, maximum=8192)
        mode = _require_string(resize.get("mode", "stretch"), manifest=manifest, model_id=model_id, field_name=resize_field + ".mode", max_length=32)
        if mode not in _RESIZE_MODES:
            raise _err(
                resize_field + ".mode must be one of " + ", ".join(sorted(_RESIZE_MODES)),
                manifest=manifest,
                model_id=model_id,
                field_name=resize_field + ".mode",
                value=mode,
            )
        normalized_resize: dict[str, Any] = {"width": width, "height": height, "mode": mode}
        if "padValue" in resize:
            normalized_resize["padValue"] = _require_number(
                resize["padValue"], manifest=manifest, model_id=model_id, field_name=resize_field + ".padValue"
            )
        if "stride" in resize:
            normalized_resize["stride"] = _require_int(
                resize["stride"], manifest=manifest, model_id=model_id, field_name=resize_field + ".stride", minimum=1, maximum=8192
            )
        result["resize"] = normalized_resize
    if "color" in obj:
        color = _require_string(obj["color"], manifest=manifest, model_id=model_id, field_name=field_name + ".color", max_length=16)
        if color not in _COLORS:
            raise _err(
                field_name + ".color must be one of " + ", ".join(sorted(_COLORS)),
                manifest=manifest,
                model_id=model_id,
                field_name=field_name + ".color",
                value=color,
            )
        result["color"] = color
    for name in ("mean", "std"):
        if name in obj:
            field = field_name + "." + name
            raw = obj[name]
            if not isinstance(raw, list) or len(raw) != 3:
                raise _err(field + " must be a 3-element number array", manifest=manifest, model_id=model_id, field_name=field)
            values = [
                _require_number(item, manifest=manifest, model_id=model_id, field_name=field + "[" + str(i) + "]", positive=(name == "std"))
                for i, item in enumerate(raw)
            ]
            result[name] = values
    if "scale" in obj:
        result["scale"] = _require_number(
            obj["scale"], manifest=manifest, model_id=model_id, field_name=field_name + ".scale", positive=True
        )
    if "layout" in obj:
        layout = _require_string(obj["layout"], manifest=manifest, model_id=model_id, field_name=field_name + ".layout", max_length=32)
        if layout not in _LAYOUTS:
            raise _err(
                field_name + ".layout is not a supported layout: " + layout,
                manifest=manifest,
                model_id=model_id,
                field_name=field_name + ".layout",
                allowed=sorted(_LAYOUTS),
            )
        result["layout"] = layout
    if "dtype" in obj:
        dtype = _require_string(obj["dtype"], manifest=manifest, model_id=model_id, field_name=field_name + ".dtype", max_length=32)
        if dtype not in _DTYPES:
            raise _err(
                field_name + ".dtype is not a supported tensor dtype: " + dtype,
                manifest=manifest,
                model_id=model_id,
                field_name=field_name + ".dtype",
                allowed=sorted(_DTYPES),
            )
        result["dtype"] = dtype
    if "input" in obj:
        result["input"] = _require_string(obj["input"], manifest=manifest, model_id=model_id, field_name=field_name + ".input", max_length=128)
    return result


def _validate_params(value: Any, *, manifest: str, model_id: str, field_name: str) -> dict[str, Any]:
    obj = _require_mapping(value, manifest=manifest, model_id=model_id, field_name=field_name)
    if len(obj) > MAX_PARAM_KEYS:
        raise _err(
            field_name + " has too many keys",
            manifest=manifest,
            model_id=model_id,
            field_name=field_name,
            actual=len(obj),
            limit=MAX_PARAM_KEYS,
        )
    result: dict[str, Any] = {}
    for key, raw in obj.items():
        if not isinstance(key, str) or not _PARAM_KEY_RE.fullmatch(key):
            raise _err(
                field_name + " key is not valid: " + repr(key),
                manifest=manifest,
                model_id=model_id,
                field_name=field_name,
            )
        item_field = field_name + "." + key
        if isinstance(raw, bool):
            result[key] = raw
        elif isinstance(raw, int):
            if abs(raw) > MAX_SAFE_INTEGER:
                raise _err(
                    item_field + " is outside the safe integer range",
                    manifest=manifest,
                    model_id=model_id,
                    field_name=item_field,
                    actual=raw,
                    limit=MAX_SAFE_INTEGER,
                )
            result[key] = raw
        elif isinstance(raw, float):
            result[key] = _require_number(raw, manifest=manifest, model_id=model_id, field_name=item_field)
        elif isinstance(raw, str):
            text = _require_string(raw, manifest=manifest, model_id=model_id, field_name=item_field)
            result[key] = text
        else:
            raise _err(
                item_field + " must be a boolean, number or string",
                manifest=manifest,
                model_id=model_id,
                field_name=item_field,
            )
    return result


def _validate_requires(value: Any, *, manifest: str, model_id: str, field_name: str) -> dict[str, Any]:
    obj = _require_mapping(value, manifest=manifest, model_id=model_id, field_name=field_name)
    _require_exact_keys(obj, _REQUIRES_KEYS, manifest=manifest, model_id=model_id, field_name=field_name)
    result: dict[str, Any] = {}
    for key in ("engine", "backend", "target"):
        if key in obj:
            raw = obj[key]
            field = field_name + "." + key
            items = raw if isinstance(raw, list) else [raw]
            if not isinstance(items, list) or not items or len(items) > 16:
                raise _err(field + " must be a string or 1..16 string array", manifest=manifest, model_id=model_id, field_name=field)
            values = [
                _require_string(item, manifest=manifest, model_id=model_id, field_name=field, max_length=128)
                for item in items
            ]
            result[key] = values
    if "platforms" in obj:
        raw = obj["platforms"]
        field = field_name + ".platforms"
        if not isinstance(raw, list) or not raw or len(raw) > 32:
            raise _err(field + " must be a non-empty string array of at most 32 entries", manifest=manifest, model_id=model_id, field_name=field)
        platforms: list[str] = []
        for index, item in enumerate(raw):
            text = _require_string(item, manifest=manifest, model_id=model_id, field_name=field + "[" + str(index) + "]", max_length=64)
            if not _PLATFORM_RE.fullmatch(text):
                raise _err(field + "[" + str(index) + "] is not a valid platform id", manifest=manifest, model_id=model_id, field_name=field)
            platforms.append(text)
        result["platforms"] = platforms
    for key in ("opencv", "onnxruntime"):
        if key in obj:
            result[key] = _require_string(obj[key], manifest=manifest, model_id=model_id, field_name=field_name + "." + key, max_length=64)
    for key in ("dtype", "dtypes"):
        if key in obj:
            raw = obj[key]
            field = field_name + "." + key
            items = raw if isinstance(raw, list) else [raw]
            if not isinstance(items, list) or not items or len(items) > 16:
                raise _err(field + " must be a dtype or 1..16 dtype array", manifest=manifest, model_id=model_id, field_name=field)
            dtypes: list[str] = []
            for item in items:
                text = _require_string(item, manifest=manifest, model_id=model_id, field_name=field, max_length=32)
                if text not in _DTYPES:
                    raise _err(field + " has unsupported dtype " + text, manifest=manifest, model_id=model_id, field_name=field)
                dtypes.append(text)
            result[key] = dtypes if isinstance(raw, list) else dtypes[0]
    if "loaders" in obj:
        raw = obj["loaders"]
        field = field_name + ".loaders"
        if not isinstance(raw, list) or not raw or len(raw) > 16:
            raise _err(field + " must be a non-empty string array of at most 16 entries", manifest=manifest, model_id=model_id, field_name=field)
        loaders: list[str] = []
        for index, item in enumerate(raw):
            text = _require_string(item, manifest=manifest, model_id=model_id, field_name=field + "[" + str(index) + "]", max_length=32)
            if not _FORMAT_RE.fullmatch(text):
                raise _err(field + "[" + str(index) + "] is not a valid loader name", manifest=manifest, model_id=model_id, field_name=field)
            loaders.append(text)
        result["loaders"] = loaders
    return result


def _validate_manifest(
    data: Any,
    *,
    manifest: str,
    directory: str,
    models_root: str,
) -> ModelDescriptor:
    if not isinstance(data, dict):
        raise _err("manifest root must be a JSON object", manifest=manifest, field_name="manifest")
    model_id = data.get("id") if isinstance(data.get("id"), str) else None
    if "schemaVersion" not in data:
        raise _err("manifest is missing schemaVersion", manifest=manifest, model_id=model_id, field_name="schemaVersion")
    schema_version = data["schemaVersion"]
    if isinstance(schema_version, bool) or not isinstance(schema_version, int) or schema_version != SCHEMA_VERSION:
        raise _err(
            "unsupported manifest schemaVersion: " + repr(schema_version),
            manifest=manifest,
            model_id=model_id,
            field_name="schemaVersion",
            actual=schema_version,
            expected=SCHEMA_VERSION,
        )
    if "id" not in data:
        raise _err("manifest is missing id", manifest=manifest, field_name="id")
    raw_id = data["id"]
    if not _validate_model_id(raw_id):
        raise _err(
            "manifest id is not valid: " + repr(raw_id),
            manifest=manifest,
            field_name="id",
            value=raw_id,
        )
    model_id = str(raw_id)
    missing_required = _REQUIRED_KEYS - set(data)
    if missing_required:
        missing = sorted(missing_required)
        raise _err(
            "manifest is missing required field(s): " + ", ".join(missing),
            manifest=manifest,
            model_id=model_id,
            field_name=missing[0],
            missing=missing,
        )
    unknown = sorted(set(data) - _TOP_KEYS)
    if unknown:
        raise _err(
            "manifest has unknown field(s): " + ", ".join(unknown),
            manifest=manifest,
            model_id=model_id,
            field_name=unknown[0],
            unknown=unknown,
        )
    _scan_forbidden(data, manifest, model_id)

    version = _require_string(data["version"], manifest=manifest, model_id=model_id, field_name="version", max_length=128)
    fmt = _require_string(data["format"], manifest=manifest, model_id=model_id, field_name="format", max_length=32)
    if not _FORMAT_RE.fullmatch(fmt):
        raise _err(
            "manifest format is not valid: " + fmt,
            manifest=manifest,
            model_id=model_id,
            field_name="format",
            value=fmt,
        )
    task = _require_string(data["task"], manifest=manifest, model_id=model_id, field_name="task", max_length=64)
    if not _TASK_RE.fullmatch(task):
        raise _err(
            "manifest task is not valid: " + task,
            manifest=manifest,
            model_id=model_id,
            field_name="task",
            value=task,
        )
    adapter = _require_mapping(data["adapter"], manifest=manifest, model_id=model_id, field_name="adapter")
    _require_exact_keys(adapter, frozenset({"id", "version"}), manifest=manifest, model_id=model_id, field_name="adapter")
    if "id" not in adapter or "version" not in adapter:
        raise _err("adapter requires id and version", manifest=manifest, model_id=model_id, field_name="adapter")
    adapter_id = _require_string(adapter["id"], manifest=manifest, model_id=model_id, field_name="adapter.id", max_length=128)
    if not _ID_RE.fullmatch(adapter_id):
        raise _err(
            "adapter id is not valid: " + adapter_id,
            manifest=manifest,
            model_id=model_id,
            field_name="adapter.id",
            value=adapter_id,
        )
    adapter_version = _require_int(
        adapter["version"], manifest=manifest, model_id=model_id, field_name="adapter.version", minimum=1, maximum=1_000_000
    )

    files_obj = _require_mapping(data["files"], manifest=manifest, model_id=model_id, field_name="files")
    if not files_obj:
        raise _err("files must declare at least one referenced file", manifest=manifest, model_id=model_id, field_name="files")
    if "model" not in files_obj:
        raise _err("files must declare the required model role", manifest=manifest, model_id=model_id, field_name="files.model")
    if len(files_obj) > MAX_REFERENCED_FILES:
        raise _err(
            "manifest references too many files",
            manifest=manifest,
            model_id=model_id,
            field_name="files",
            actual=len(files_obj),
            limit=MAX_REFERENCED_FILES,
        )
    files: dict[str, str] = {}
    file_sizes: list[int] = []
    for role, raw_path in files_obj.items():
        if not isinstance(role, str) or not _ROLE_RE.fullmatch(role):
            raise _err(
                "files role is not valid: " + repr(role),
                manifest=manifest,
                model_id=model_id,
                field_name="files",
            )
        field = "files." + role
        if len(role) > MAX_ROLE_LENGTH:
            raise _err("files role is too long", manifest=manifest, model_id=model_id, field_name=field)
        absolute, size = _resolve_contained_file(
            raw_path,
            base_dir=directory,
            models_root=models_root,
            manifest=manifest,
            model_id=model_id,
            field_name=field,
        )
        if size > MAX_REFERENCED_FILE_BYTES:
            raise _err(
                "referenced file exceeds the v1 size limit: " + str(raw_path),
                manifest=manifest,
                model_id=model_id,
                field_name=field,
                actual=size,
                limit=MAX_REFERENCED_FILE_BYTES,
            )
        files[role] = absolute
        file_sizes.append(size)

    assets_obj = data.get("assets", {})
    if assets_obj is None:
        assets_obj = {}
    assets_map = _require_mapping(assets_obj, manifest=manifest, model_id=model_id, field_name="assets")
    if len(assets_map) > MAX_ASSET_ROLES:
        raise _err(
            "assets has too many roles",
            manifest=manifest,
            model_id=model_id,
            field_name="assets",
            actual=len(assets_map),
            limit=MAX_ASSET_ROLES,
        )
    total_roles = len(files) + len(assets_map)
    if total_roles > MAX_REFERENCED_FILES:
        raise _err(
            "manifest references too many files",
            manifest=manifest,
            model_id=model_id,
            field_name="assets",
            actual=total_roles,
            limit=MAX_REFERENCED_FILES,
        )
    assets: dict[str, str] = {}
    for role, raw_path in assets_map.items():
        if not isinstance(role, str) or not _ROLE_RE.fullmatch(role):
            raise _err(
                "assets role is not valid: " + repr(role),
                manifest=manifest,
                model_id=model_id,
                field_name="assets",
            )
        field = "assets." + role
        absolute, size = _resolve_contained_file(
            raw_path,
            base_dir=directory,
            models_root=models_root,
            manifest=manifest,
            model_id=model_id,
            field_name=field,
        )
        if size > MAX_REFERENCED_FILE_BYTES:
            raise _err(
                "referenced asset exceeds the v1 size limit: " + str(raw_path),
                manifest=manifest,
                model_id=model_id,
                field_name=field,
                actual=size,
                limit=MAX_REFERENCED_FILE_BYTES,
            )
        if role == "labels":
            _validate_labels_asset(absolute, manifest=manifest, model_id=model_id, field_name=field)
        assets[role] = absolute
        file_sizes.append(size)
    total_bytes = sum(file_sizes)
    if total_bytes > MAX_TOTAL_REFERENCED_BYTES:
        raise _err(
            "manifest referenced files exceed the v1 total size limit",
            manifest=manifest,
            model_id=model_id,
            field_name="files",
            actual=total_bytes,
            limit=MAX_TOTAL_REFERENCED_BYTES,
        )

    inputs, outputs = _validate_io(data["io"], manifest=manifest, model_id=model_id, field_name="io")
    preprocess = (
        _validate_preprocess(data["preprocess"], manifest=manifest, model_id=model_id, field_name="preprocess")
        if "preprocess" in data
        else {}
    )
    params = _validate_params(data["params"], manifest=manifest, model_id=model_id, field_name="params") if "params" in data else {}
    requires = (
        _validate_requires(data["requires"], manifest=manifest, model_id=model_id, field_name="requires")
        if "requires" in data
        else {}
    )
    return ModelDescriptor(
        schema_version=SCHEMA_VERSION,
        id=model_id,
        version=version,
        format=fmt,
        task=task,
        adapter_id=adapter_id,
        adapter_version=adapter_version,
        manifest_path=os.path.abspath(manifest),
        directory=os.path.abspath(directory),
        files=files,
        assets=assets,
        inputs=inputs,
        outputs=outputs,
        preprocess=preprocess,
        params=params,
        requires=requires,
        source="manifest",
    )


def load_manifest(manifest_path: str, models_root: str) -> ModelDescriptor:
    """Load and strictly validate one model.json manifest.

    Paths resolve relative to the manifest directory and must stay inside the
    shared models root. Any schema, containment, symlink or size violation is a
    vision_model_unconfigured VisionError with actual/limit details where relevant.
    """
    manifest_abs = os.path.abspath(manifest_path)
    directory = os.path.dirname(manifest_abs)
    root_abs = os.path.abspath(models_root)
    if _is_symlink(manifest_abs):
        raise _err("manifest must not be a symlink", manifest=manifest_abs, field_name="manifest")
    base_real = os.path.realpath(directory)
    root_real = os.path.realpath(root_abs)
    if base_real != root_real and not base_real.startswith(root_real + os.sep):
        raise _err("manifest directory escapes the shared models root", manifest=manifest_abs, field_name="manifest")
    try:
        size = _regular_file_size(manifest_abs)
    except OSError as exc:
        raise _err(
            "manifest must be a readable regular file",
            manifest=manifest_abs,
            field_name="manifest",
            reason=str(exc),
        ) from exc
    if size > MAX_MANIFEST_BYTES:
        raise _err(
            "manifest exceeds the v1 size limit",
            manifest=manifest_abs,
            field_name="manifest",
            actual=size,
            limit=MAX_MANIFEST_BYTES,
        )
    try:
        with open(manifest_abs, "rb") as handle:
            raw = handle.read()
    except OSError as exc:
        raise _err(
            "manifest cannot be read: " + str(exc),
            manifest=manifest_abs,
            field_name="manifest",
        ) from exc
    if len(raw) > MAX_MANIFEST_BYTES:
        raise _err(
            "manifest exceeds the v1 size limit",
            manifest=manifest_abs,
            field_name="manifest",
            actual=len(raw),
            limit=MAX_MANIFEST_BYTES,
        )
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise _err("manifest must be UTF-8 JSON", manifest=manifest_abs, field_name="manifest") from exc
    data = _parse_json(text, manifest_abs)
    return _validate_manifest(data, manifest=manifest_abs, directory=directory, models_root=root_abs)


def discover_manifest_candidates(models_root: str) -> tuple[str, ...]:
    root = os.path.abspath(models_root)
    if not os.path.isdir(root):
        return ()
    found: list[str] = []
    for current, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = [
            name
            for name in sorted(dirnames)
            if not _is_symlink(os.path.join(current, name))
        ]
        if MANIFEST_FILENAME in filenames:
            found.append(os.path.abspath(os.path.join(current, MANIFEST_FILENAME)))
    if len(found) > MAX_MODEL_CANDIDATES:
        raise _err(
            "too many model.json candidates under the shared models root",
            field_name="manifestCandidates",
            actual=len(found),
            limit=MAX_MODEL_CANDIDATES,
        )
    return tuple(sorted(found))


def load_catalog_manifests(models_root: str) -> ManifestCatalog:
    """Discover, parse and validate every model.json under models_root."""
    root = os.path.abspath(models_root)
    candidates = discover_manifest_candidates(root)
    catalog = ManifestCatalog(models_dir=root, candidates=candidates)
    by_id: dict[str, list[ModelDescriptor]] = {}
    for manifest_path in candidates:
        try:
            descriptor = load_manifest(manifest_path, root)
        except VisionError as exc:
            model_id = exc.details.get("model") if isinstance(exc.details.get("model"), str) else None
            key = model_id or os.path.relpath(manifest_path, root).replace("\\", "/")
            catalog.issues[key] = ManifestIssue(
                key=key,
                model_id=model_id,
                code=exc.code,
                message=exc.message,
                fix=exc.fix,
                details=dict(exc.details),
            )
            continue
        by_id.setdefault(descriptor.id, []).append(descriptor)
    for model_id, items in by_id.items():
        if len(items) > 1:
            raise _err(
                "duplicate model id across manifests: " + model_id,
                model_id=model_id,
                field_name="id",
                manifests=[item.manifest_path for item in items],
            )
        catalog.manifests[model_id] = items[0]
    return catalog
