# -*- coding: utf-8 -*-
"""Controlled ORT plugin execution-provider profile parsing and lifecycle.

Only the explicit native library path/registration name/EP name from host
profile data are accepted. The worker never imports plugin Python modules,
never scans/installs plugins and never guesses private entry points: it calls
only the public ONNX Runtime plugin API documented for plugin EP libraries:
register_execution_provider_library, get_ep_devices, and
SessionOptions.add_provider_for_devices, then unregisters the library when the
session is released.
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Any, Mapping

from inference.providers import (
    CPU_PROVIDER,
    provider_option_keys,
    validate_provider_options,
)
from protocol import VisionError

TOP_KEYS = {
    "schemaVersion",
    "kind",
    "libraryPath",
    "registrationName",
    "epName",
    "deviceSelector",
    "options",
}
REQUIRED_KEYS = ("schemaVersion", "kind", "libraryPath", "registrationName", "epName")
NATIVE_SUFFIXES = (".dll", ".so", ".dylib")
MAX_LIBRARY_PATH = 1024
MAX_OPTION_STRING = 256


@dataclass(frozen=True)
class DeviceSelector:
    ep_vendor: str | None = None
    device_type: str | None = None
    ordinal: int = 0


@dataclass(frozen=True)
class OrtPluginProfile:
    library_path: str
    registration_name: str
    ep_name: str
    device_selector: DeviceSelector
    options: dict[str, Any] | None


@dataclass(frozen=True)
class PluginDevice:
    raw: Any
    ep_name: str
    ep_vendor: str
    device_type: str
    device_id: Any

    def identifier(self) -> str:
        id_text = "" if self.device_id is None else str(self.device_id)
        device_type = self.device_type or "unknown"
        return device_type + ":" + id_text if id_text else device_type

    def summary(self) -> dict[str, Any]:
        return {
            "epName": self.ep_name,
            "epVendor": self.ep_vendor,
            "deviceType": self.device_type,
            "deviceId": self.device_id,
        }


@dataclass
class PluginSessionInfo:
    session: Any
    profile: OrtPluginProfile
    device: PluginDevice
    provider: str
    actual_providers: list[str]
    strict_limitations: list[str] = field(default_factory=list)


def _config_invalid(message: str, *, field: str, reason: str, **extra: Any) -> VisionError:
    details: dict[str, Any] = {"field": field, "reason": reason}
    details.update(extra)
    return VisionError(
        "dnn_config_invalid",
        "config",
        message,
        fix="Fix vision.dnn.executionProfile before use; no plugin library is loaded for invalid profiles.",
        retryable=False,
        details=details,
    )


def _valid_text(value: Any, max_len: int) -> bool:
    if not isinstance(value, str) or not value:
        return False
    if len(value) > max_len:
        return False
    if value != value.strip():
        return False
    return not any(ord(char) < 32 or ord(char) == 127 for char in value)


def _validate_library_path(value: Any) -> str:
    if not isinstance(value, str) or not value:
        raise _config_invalid(
            "executionProfile.libraryPath is required",
            field="executionProfile.libraryPath",
            reason="missing",
        )
    if len(value) > MAX_LIBRARY_PATH:
        raise _config_invalid(
            "executionProfile.libraryPath is too long",
            field="executionProfile.libraryPath",
            reason="too_long",
            limit=MAX_LIBRARY_PATH,
        )
    if "://" in value:
        raise _config_invalid(
            "executionProfile.libraryPath must be a local path, not a URL",
            field="executionProfile.libraryPath",
            reason="url",
        )
    if any(ord(char) < 32 or ord(char) == 127 for char in value):
        raise _config_invalid(
            "executionProfile.libraryPath contains control characters",
            field="executionProfile.libraryPath",
            reason="control_char",
        )
    if any(part == ".." for part in value.replace("\\", "/").split("/")):
        raise _config_invalid(
            "executionProfile.libraryPath must not contain '..' components",
            field="executionProfile.libraryPath",
            reason="traversal",
        )
    if not os.path.isabs(value):
        raise _config_invalid(
            "executionProfile.libraryPath must be an absolute path",
            field="executionProfile.libraryPath",
            reason="relative",
        )
    base = os.path.basename(value).lower()
    native = base.endswith(NATIVE_SUFFIXES) or ".so." in base
    if not native:
        raise _config_invalid(
            "executionProfile.libraryPath must name a native plugin library (.dll/.so/.dylib)",
            field="executionProfile.libraryPath",
            reason="not_native",
            libraryName=os.path.basename(value)[:128],
        )
    real = os.path.realpath(value)
    if os.path.isdir(real):
        raise _config_invalid(
            "executionProfile.libraryPath points to a directory",
            field="executionProfile.libraryPath",
            reason="not_file",
            libraryName=os.path.basename(value)[:128],
        )
    if not os.path.exists(real) or not os.path.isfile(real):
        raise _config_invalid(
            "executionProfile.libraryPath does not point to an existing regular file",
            field="executionProfile.libraryPath",
            reason="missing",
            libraryName=os.path.basename(value)[:128],
        )
    return value


def _parse_device_selector(raw: Any) -> DeviceSelector:
    if raw is None:
        return DeviceSelector()
    if not isinstance(raw, Mapping):
        raise _config_invalid(
            "executionProfile.deviceSelector must be a JSON object",
            field="executionProfile.deviceSelector",
            reason="type",
        )
    allowed = {"epVendor", "deviceType", "ordinal"}
    unknown = sorted(str(key) for key in raw if key not in allowed)
    if unknown:
        raise _config_invalid(
            "executionProfile.deviceSelector has an unknown field: " + unknown[0],
            field="executionProfile.deviceSelector." + unknown[0],
            reason="unknown_field",
        )
    ep_vendor: str | None = None
    if "epVendor" in raw:
        if not _valid_text(raw["epVendor"], 128):
            raise _config_invalid(
                "executionProfile.deviceSelector.epVendor must be a non-empty string up to 128 characters",
                field="executionProfile.deviceSelector.epVendor",
                reason="value",
            )
        ep_vendor = str(raw["epVendor"])
    device_type: str | None = None
    if "deviceType" in raw:
        if not _valid_text(raw["deviceType"], 64):
            raise _config_invalid(
                "executionProfile.deviceSelector.deviceType must be a non-empty string up to 64 characters",
                field="executionProfile.deviceSelector.deviceType",
                reason="value",
            )
        device_type = str(raw["deviceType"])
    ordinal = 0
    if "ordinal" in raw:
        value = raw["ordinal"]
        if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > 255:
            raise _config_invalid(
                "executionProfile.deviceSelector.ordinal must be an integer 0..255",
                field="executionProfile.deviceSelector.ordinal",
                reason="value",
            )
        ordinal = value
    return DeviceSelector(ep_vendor=ep_vendor, device_type=device_type, ordinal=ordinal)


def parse_ort_plugin_profile(profile: Any) -> OrtPluginProfile:
    if not isinstance(profile, Mapping):
        raise _config_invalid(
            "executionProfile must be a JSON object",
            field="executionProfile",
            reason="type",
        )
    unknown = sorted(str(key) for key in profile if key not in TOP_KEYS)
    if unknown:
        raise _config_invalid(
            "executionProfile has an unknown field: " + unknown[0],
            field="executionProfile." + unknown[0],
            reason="unknown_field",
        )
    for key in REQUIRED_KEYS:
        if key not in profile:
            raise _config_invalid(
                "executionProfile is missing required field " + key,
                field="executionProfile." + key,
                reason="missing_field",
            )
    if isinstance(profile["schemaVersion"], bool) or profile["schemaVersion"] != 1:
        raise _config_invalid(
            "executionProfile.schemaVersion must be the integer 1",
            field="executionProfile.schemaVersion",
            reason="schema_version",
        )
    if profile["kind"] != "ort-plugin":
        raise _config_invalid(
            "executionProfile.kind must be 'ort-plugin'",
            field="executionProfile.kind",
            reason="kind",
        )
    library_path = _validate_library_path(profile["libraryPath"])
    if not _valid_text(profile["registrationName"], 128):
        raise _config_invalid(
            "executionProfile.registrationName must be a non-empty string up to 128 characters",
            field="executionProfile.registrationName",
            reason="value",
        )
    if not _valid_text(profile["epName"], 128):
        raise _config_invalid(
            "executionProfile.epName must be a non-empty string up to 128 characters",
            field="executionProfile.epName",
            reason="value",
        )
    selector = _parse_device_selector(profile.get("deviceSelector"))
    options = validate_provider_options(profile.get("options"))
    return OrtPluginProfile(
        library_path=library_path,
        registration_name=str(profile["registrationName"]),
        ep_name=str(profile["epName"]),
        device_selector=selector,
        options=options,
    )


def _read_value(obj: Any, names: tuple[str, ...]) -> Any:
    for name in names:
        try:
            value = getattr(obj, name)
        except Exception:
            continue
        if callable(value):
            try:
                value = value()
            except TypeError:
                continue
            except Exception:
                continue
        if value is not None:
            return value
    return None


def _device_type_text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    name = getattr(value, "name", None)
    if isinstance(name, str) and name:
        return name
    text = str(value)
    if "." in text:
        return text.rsplit(".", 1)[-1]
    return text


def _plugin_device(raw: Any) -> PluginDevice:
    ep_name = str(_read_value(raw, ("ep_name", "epName")) or "")
    ep_vendor = str(_read_value(raw, ("ep_vendor", "epVendor")) or "")
    hardware = _read_value(raw, ("device", "hardware_device"))
    source = hardware if hardware is not None else raw
    device_type_raw = _read_value(source, ("device_type", "deviceType", "type"))
    if device_type_raw is None and source is not raw:
        device_type_raw = _read_value(raw, ("device_type", "deviceType"))
    device_type = _device_type_text(device_type_raw)
    device_id = _read_value(source, ("device_id", "deviceId", "id"))
    if device_id is None and source is not raw:
        device_id = _read_value(raw, ("device_id", "deviceId"))
    return PluginDevice(
        raw=raw,
        ep_name=ep_name,
        ep_vendor=ep_vendor,
        device_type=device_type,
        device_id=device_id,
    )


def _device_sort_key(info: PluginDevice) -> tuple[Any, ...]:
    value = info.device_id
    if isinstance(value, bool):
        id_key: tuple[Any, ...] = (1, 0.0, str(value))
    elif isinstance(value, int):
        id_key = (0, float(value), "")
    else:
        id_key = (1, 0.0, str(value))
    return (info.device_type.lower(), info.ep_vendor, id_key, info.ep_name)


def _sanitized_message(exc: BaseException, profile: OrtPluginProfile) -> str:
    text = str(exc).splitlines()[0][:300] if str(exc) else exc.__class__.__name__
    secrets: list[str] = [profile.library_path, os.path.realpath(profile.library_path)]
    if profile.options:
        for value in profile.options.values():
            if isinstance(value, str) and len(value) >= 4:
                secrets.append(value)
    for secret in sorted(set(secrets), key=len, reverse=True):
        if secret:
            text = text.replace(secret, "<redacted>")
    return text


def _stage_error(
    stage: str,
    message: str,
    profile: OrtPluginProfile,
    exc: BaseException | None = None,
    **extra: Any,
) -> VisionError:
    details: dict[str, Any] = {
        "backend": "onnxruntime",
        "registrationStage": stage,
        "registrationName": profile.registration_name,
        "epName": profile.ep_name,
        "libraryName": os.path.basename(profile.library_path)[:128],
    }
    details.update(extra)
    if exc is not None:
        details["message"] = _sanitized_message(exc, profile)
        details["exceptionType"] = exc.__class__.__name__
    return VisionError(
        "dnn_device_unavailable",
        "config",
        message,
        fix="Fix the explicit plugin profile/library/device selection; no other plugin or CPU fallback is attempted.",
        retryable=False,
        details=details,
    )


def _identity_fields(profile: OrtPluginProfile) -> dict[str, Any]:
    return {
        "registrationName": profile.registration_name,
        "epName": profile.ep_name,
        "libraryName": os.path.basename(profile.library_path)[:128],
    }


def select_plugin_device(raw_devices: Any, profile: OrtPluginProfile) -> PluginDevice:
    try:
        devices = [_plugin_device(item) for item in list(raw_devices)]
    except BaseException as exc:
        raise _stage_error(
            "device_selection",
            "cannot enumerate plugin EP devices",
            profile,
            exc,
        ) from exc
    selector = profile.device_selector
    matching = [item for item in devices if item.ep_name == profile.ep_name]
    if selector.ep_vendor is not None:
        matching = [item for item in matching if item.ep_vendor == selector.ep_vendor]
    if selector.device_type is not None:
        matching = [item for item in matching if item.device_type == selector.device_type]
    matching.sort(key=_device_sort_key)
    if not matching or selector.ordinal >= len(matching):
        raise VisionError(
            "dnn_device_unavailable",
            "config",
            "no plugin EP device matches the explicit profile/deviceSelector ordinal",
            fix="Check the registered plugin's real devices and deviceSelector; no other plugin or CPU fallback is attempted.",
            retryable=False,
            details={
                "backend": "onnxruntime",
                "registrationStage": "device_selection",
                "registrationName": profile.registration_name,
                "epName": profile.ep_name,
                "epVendor": selector.ep_vendor,
                "deviceType": selector.device_type,
                "ordinal": selector.ordinal,
                "matchedCount": len(matching),
                "availableDevices": [item.summary() for item in devices],
            },
        )
    return matching[selector.ordinal]


def _make_session_options(ort: Any, profile: OrtPluginProfile) -> tuple[Any, list[str]]:
    options_cls = getattr(ort, "SessionOptions", None)
    if not callable(options_cls):
        raise _stage_error(
            "api_unavailable",
            "onnxruntime lacks SessionOptions for plugin EP registration",
            profile,
        )
    try:
        sess_options = options_cls()
    except BaseException as exc:
        raise _stage_error(
            "session_options",
            "onnxruntime failed to create SessionOptions",
            profile,
            exc,
        ) from exc
    limitations: list[str] = []
    try:
        setattr(sess_options, "disable_fallback", True)
    except (AttributeError, TypeError):
        limitations.append("disable_fallback")
    else:
        try:
            applied = getattr(sess_options, "disable_fallback", None)
        except BaseException:
            applied = None
        if applied is not True:
            limitations.append("disable_fallback")
    return sess_options, limitations


def load_plugin_session(
    ort: Any,
    profile: OrtPluginProfile,
    model_path: str,
    *,
    device: str = "cpu",
    register: bool = True,
) -> PluginSessionInfo:
    for attribute in (
        "register_execution_provider_library",
        "unregister_execution_provider_library",
        "get_ep_devices",
        "SessionOptions",
        "InferenceSession",
    ):
        if not callable(getattr(ort, attribute, None)):
            raise VisionError(
                "dnn_device_unavailable",
                "config",
                "onnxruntime build lacks public plugin EP API: " + attribute,
                fix="Use an onnxruntime build exposing the public plugin EP registration API.",
                retryable=False,
                details={
                    "backend": "onnxruntime",
                    "registrationStage": "api_unavailable",
                    "missingApi": attribute,
                    **_identity_fields(profile),
                },
            )
    registered = False
    try:
        if register:
            try:
                ort.register_execution_provider_library(
                    profile.registration_name, profile.library_path
                )
            except BaseException as exc:
                raise _stage_error(
                    "register_library",
                    "failed to register the explicit plugin EP library",
                    profile,
                    exc,
                ) from exc
            registered = True
        try:
            raw_devices = list(ort.get_ep_devices())
        except BaseException as exc:
            raise _stage_error(
                "get_ep_devices",
                "failed to enumerate plugin EP devices after registration",
                profile,
                exc,
            ) from exc
        selected = select_plugin_device(raw_devices, profile)
        if device == "gpu" and selected.device_type.lower() == "cpu":
            raise VisionError(
                "dnn_device_unavailable",
                "config",
                "device=gpu cannot use a CPU plugin EP device",
                fix="Select a non-CPU plugin device for device=gpu; no CPU fallback is attempted.",
                retryable=False,
                details={
                    "backend": "onnxruntime",
                    "registrationStage": "device_selection",
                    "reason": "gpu_device_requires_accelerator",
                    "epName": profile.ep_name,
                    "epVendor": selected.ep_vendor,
                    "deviceType": selected.device_type,
                    "selectedDevice": selected.identifier(),
                },
            )
        sess_options, limitations = _make_session_options(ort, profile)
        add_provider = getattr(sess_options, "add_provider_for_devices", None)
        if not callable(add_provider):
            raise VisionError(
                "dnn_device_unavailable",
                "config",
                "SessionOptions lacks public add_provider_for_devices API",
                fix="Use an onnxruntime build exposing the public plugin EP device API.",
                retryable=False,
                details={
                    "backend": "onnxruntime",
                    "registrationStage": "api_unavailable",
                    "missingApi": "add_provider_for_devices",
                    **_identity_fields(profile),
                },
            )
        plugin_options = dict(profile.options) if profile.options is not None else {}
        try:
            add_provider([selected.raw], plugin_options)
        except BaseException as exc:
            raise _stage_error(
                "add_provider_for_devices",
                "failed to add the selected plugin EP device to the session options",
                profile,
                exc,
                optionKeys=provider_option_keys(profile.options),
                selectedDevice=selected.identifier(),
                epVendor=selected.ep_vendor,
                deviceType=selected.device_type,
            ) from exc
        try:
            session = ort.InferenceSession(model_path, sess_options=sess_options)
        except BaseException as exc:
            raise _stage_error(
                "create_session",
                "failed to create an onnxruntime session with the selected plugin EP device",
                profile,
                exc,
                optionKeys=provider_option_keys(profile.options),
                selectedDevice=selected.identifier(),
                epVendor=selected.ep_vendor,
                deviceType=selected.device_type,
                strictLimitations=list(limitations),
            ) from exc
        get_providers = getattr(session, "get_providers", None)
        actual_providers: list[str] = []
        if callable(get_providers):
            try:
                actual_providers = [str(item) for item in get_providers()]
            except BaseException:
                actual_providers = []
            if (
                not actual_providers
                or actual_providers[0] == CPU_PROVIDER
                or not actual_providers[0].strip()
            ):
                close = getattr(session, "close", None)
                if callable(close):
                    try:
                        close()
                    except BaseException:
                        pass
                raise VisionError(
                    "dnn_device_unavailable",
                    "config",
                    "plugin session did not expose a non-CPU actual provider",
                    fix="Use a plugin/library that actually registers its EP first; no CPU fallback is accepted.",
                    retryable=False,
                    details={
                        "backend": "onnxruntime",
                        "registrationStage": "session_provider",
                        "provider": profile.ep_name,
                        "actualProviders": actual_providers,
                        "selectedDevice": selected.identifier(),
                        "epName": profile.ep_name,
                        "epVendor": selected.ep_vendor,
                        "deviceType": selected.device_type,
                        "optionKeys": provider_option_keys(profile.options),
                        "strictLimitations": list(limitations),
                    },
                )
            provider = actual_providers[0]
        else:
            limitations.append("get_providers")
            provider = profile.ep_name
        return PluginSessionInfo(
            session=session,
            profile=profile,
            device=selected,
            provider=provider,
            actual_providers=actual_providers,
            strict_limitations=limitations,
        )
    except BaseException:
        if registered:
            try:
                ort.unregister_execution_provider_library(profile.registration_name)
            except BaseException:
                pass
        raise


def unregister_plugin_library(ort: Any, registration_name: str) -> None:
    """Release one registration after all sessions using it have been dropped."""
    unregister = getattr(ort, "unregister_execution_provider_library", None)
    if callable(unregister):
        unregister(registration_name)


def release_plugin_session(ort: Any, info: PluginSessionInfo) -> None:
    unregister_plugin_library(ort, info.profile.registration_name)
