# -*- coding: utf-8 -*-
"""Explicit OpenCV execution profile parsing and enum resolution.

Profile names are data mapped by attribute name against the actually imported
cv2.dnn module; numeric enum values are read from that module and never copied
across OpenCV versions. Unknown or unreported names fail explicitly instead of
falling back to the default CPU path.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Mapping

from protocol import VisionError

PROFILE_FIELDS = ("schemaVersion", "kind", "engine", "backend", "target")
MAX_PROFILE_NAME = 128


@dataclass(frozen=True)
class OpenCVProfileNames:
    engine: str
    backend: str
    target: str


@dataclass(frozen=True)
class ResolvedOpenCVProfile:
    engine_name: str
    engine_id: int
    backend_name: str
    backend_id: int
    target_name: str
    target_id: int
    target: str
    package_version: str

    def as_metadata(self) -> dict[str, Any]:
        return {
            "schemaVersion": 1,
            "kind": "opencv",
            "engine": self.engine_name,
            "engineId": self.engine_id,
            "backend": self.backend_name,
            "backendId": self.backend_id,
            "target": self.target_name,
            "targetId": self.target_id,
            "targetCanonical": self.target,
            "packageVersion": self.package_version,
        }


def _config_invalid(message: str, *, field: str, reason: str) -> VisionError:
    return VisionError(
        "dnn_config_invalid",
        "config",
        message,
        fix="Provide a schemaVersion=1 kind=opencv object with engine/backend/target non-empty strings.",
        retryable=False,
        details={"field": field, "reason": reason},
    )


def _valid_name(value: Any) -> bool:
    if not isinstance(value, str) or not value:
        return False
    if len(value) > MAX_PROFILE_NAME:
        return False
    if value != value.strip():
        return False
    return not any(ord(char) < 32 or ord(char) == 127 for char in value)


def parse_opencv_profile(profile: Any) -> OpenCVProfileNames | None:
    if profile is None:
        return None
    if not isinstance(profile, Mapping):
        raise _config_invalid(
            "executionProfile.opencv must be a JSON object",
            field="executionProfile",
            reason="type",
        )
    unknown = sorted(str(key) for key in profile if key not in PROFILE_FIELDS)
    if unknown:
        raise _config_invalid(
            "executionProfile.opencv has unknown field(s): " + ", ".join(unknown),
            field="executionProfile." + unknown[0],
            reason="unknown_field",
        )
    for field in PROFILE_FIELDS:
        if field not in profile:
            raise _config_invalid(
                "executionProfile.opencv is missing required field " + field,
                field="executionProfile." + field,
                reason="missing_field",
            )
    if isinstance(profile["schemaVersion"], bool) or profile["schemaVersion"] != 1:
        raise _config_invalid(
            "executionProfile.opencv.schemaVersion must be the integer 1",
            field="executionProfile.schemaVersion",
            reason="schema_version",
        )
    if profile["kind"] != "opencv":
        raise _config_invalid(
            "executionProfile.kind must be 'opencv'",
            field="executionProfile.kind",
            reason="kind",
        )
    for field in ("engine", "backend", "target"):
        if not _valid_name(profile[field]):
            raise _config_invalid(
                "executionProfile.opencv."
                + field
                + " must be a non-empty string of at most 128 characters without control characters",
                field="executionProfile." + field,
                reason="value",
            )
    return OpenCVProfileNames(
        engine=str(profile["engine"]),
        backend=str(profile["backend"]),
        target=str(profile["target"]),
    )


def _enum_names(dnn: Any, prefix: str) -> list[str]:
    names: list[str] = []
    for attr in dir(dnn):
        if not attr.startswith(prefix):
            continue
        value = getattr(dnn, attr, None)
        if isinstance(value, int) and not isinstance(value, bool):
            names.append(attr)
    return sorted(names)


def _resolve_enum(
    cv2_module: Any,
    *,
    field: str,
    prefix: str,
    value: str,
) -> tuple[str, int]:
    dnn = getattr(cv2_module, "dnn", None)
    if dnn is None:
        raise VisionError(
            "dnn_device_unavailable",
            "config",
            "OpenCV DNN is unavailable while resolving executionProfile." + field,
            retryable=False,
            details={
                "field": "executionProfile." + field,
                "value": value,
                "availableNames": [],
            },
        )
    upper = value.upper().replace("-", "_")
    full = upper if upper.startswith(prefix) else prefix + upper
    raw = getattr(dnn, full, None)
    if isinstance(raw, int) and not isinstance(raw, bool):
        return full, int(raw)
    available = _enum_names(dnn, prefix)
    raise VisionError(
        "dnn_device_unavailable",
        "config",
        "OpenCV build does not report executionProfile."
        + field
        + " name "
        + repr(value),
        fix="Use one of the names actually exposed by this OpenCV build; no fallback target is selected.",
        retryable=False,
        details={
            "field": "executionProfile." + field,
            "value": value,
            "availableNames": available,
        },
    )


def _target_canonical_name(cv2_module: Any, raw_name: str) -> str:
    prefix = "DNN_TARGET_"
    if raw_name.startswith(prefix):
        return raw_name[len(prefix) :].lower()
    return raw_name.lower()


def _target_names_for_ids(cv2_module: Any, ids: tuple[int, ...]) -> list[str]:
    dnn = getattr(cv2_module, "dnn", None)
    constants: list[tuple[str, int]] = []
    if dnn is not None:
        for attr in dir(dnn):
            if not attr.startswith("DNN_TARGET_"):
                continue
            value = getattr(dnn, attr, None)
            if isinstance(value, int) and not isinstance(value, bool):
                constants.append((attr, int(value)))
    names: list[str] = []
    for target_id in ids:
        matches = [attr for attr, value in constants if value == target_id]
        if matches:
            canonical = _target_canonical_name(cv2_module, min(matches, key=len))
        else:
            canonical = str(target_id)
        if canonical not in names:
            names.append(canonical)
    return names


def _build_info_has_openvino(cv2_module: Any) -> bool:
    build_info = getattr(cv2_module, "getBuildInformation", None)
    if not callable(build_info):
        return False
    try:
        text = str(build_info()).lower()
    except Exception:
        return False
    return "openvino" in text or "inference engine" in text


def _available_target_ids(
    cv2_module: Any,
    backend_name: str,
    backend_id: int,
) -> tuple[int, ...] | None:
    if backend_name == "DNN_BACKEND_INFERENCE_ENGINE":
        # getAvailableTargets(IE) crashes CPU-only OpenCV wheels; the build
        # configuration string is the safe capability signal.
        if _build_info_has_openvino(cv2_module):
            return None
        return ()
    dnn = getattr(cv2_module, "dnn", None)
    targets_fn = getattr(dnn, "getAvailableTargets", None)
    if not callable(targets_fn):
        return ()
    try:
        raw = targets_fn(backend_id)
    except Exception:
        return ()
    return tuple(int(item) for item in raw)


def resolve_opencv_profile(cv2_module: Any, profile: Any) -> ResolvedOpenCVProfile | None:
    names = parse_opencv_profile(profile)
    if names is None:
        return None
    engine_name, engine_id = _resolve_enum(
        cv2_module, field="engine", prefix="ENGINE_", value=names.engine
    )
    backend_name, backend_id = _resolve_enum(
        cv2_module, field="backend", prefix="DNN_BACKEND_", value=names.backend
    )
    target_name, target_id = _resolve_enum(
        cv2_module, field="target", prefix="DNN_TARGET_", value=names.target
    )
    available_ids = _available_target_ids(cv2_module, backend_name, backend_id)
    if available_ids is not None and target_id not in available_ids:
        available_names = _target_names_for_ids(cv2_module, available_ids)
        raise VisionError(
            "dnn_device_unavailable",
            "config",
            "OpenCV build does not report target "
            + repr(names.target)
            + " for backend "
            + repr(backend_name),
            fix="Choose a target actually reported by this OpenCV build for the selected backend; no CPU fallback is used.",
            retryable=False,
            details={
                "field": "executionProfile.target",
                "value": names.target,
                "backend": _target_canonical_name(cv2_module, backend_name),
                "availableTargets": available_names,
            },
        )
    version = str(getattr(cv2_module, "__version__", "unknown"))
    return ResolvedOpenCVProfile(
        engine_name=engine_name,
        engine_id=engine_id,
        backend_name=backend_name,
        backend_id=backend_id,
        target_name=target_name,
        target_id=target_id,
        target=_target_canonical_name(cv2_module, target_name),
        package_version=version,
    )


def apply_opencv_profile(net: Any, resolved: ResolvedOpenCVProfile) -> None:
    set_backend = getattr(net, "setPreferableBackend", None)
    set_target = getattr(net, "setPreferableTarget", None)
    if not callable(set_backend) or not callable(set_target):
        raise VisionError(
            "dnn_device_unavailable",
            "config",
            "OpenCV Net does not expose setPreferableBackend/setPreferableTarget",
            fix="Use an OpenCV build exposing the selected backend and target public setters.",
            retryable=False,
            details={
                "backend": "opencv",
                "engine": "opencv.dnn",
                "target": resolved.target,
                "availableNames": ["setPreferableBackend", "setPreferableTarget"],
            },
        )
    try:
        set_backend(resolved.backend_id)
        set_target(resolved.target_id)
    except Exception as exc:
        message = str(exc).splitlines()[0][:300] if str(exc) else exc.__class__.__name__
        raise VisionError(
            "dnn_device_unavailable",
            "config",
            "OpenCV rejected the selected execution backend/target: " + message,
            fix="Use a backend/target pair actually supported by this OpenCV build; no fallback is attempted.",
            retryable=False,
            details={
                "backend": "opencv",
                "engine": "opencv.dnn",
                "target": resolved.target,
                "message": message,
                "exceptionType": exc.__class__.__name__,
            },
        ) from exc
