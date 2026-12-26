# -*- coding: utf-8 -*-
"""Single source of dynamic ONNX Runtime provider capability discovery.

Discovery only reads the imported runtime's package metadata and
``get_available_providers()``; it never claims a provider is verified or that a
session can execute on it. Known names carry a suggested category/priority for
auto ordering and UI hints only. Unknown names are preserved verbatim and may
be selected explicitly; they are never silently treated as accelerators.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any, Mapping

from inference.ort_native import (
    emit_native_log,
    isolate_native_output,
    raw_reason,
    sanitize_native_text,
)
from protocol import VisionError

PROVIDER_DOCS = "https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md"
CPU_PROVIDER = "CPUExecutionProvider"
MAX_OPTION_KEYS = 32
OPTION_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_.-]{0,63}$")
MAX_OPTION_STRING = 256
MAX_OPTION_NUMBER = 2**53 - 1


def provider_option_keys(options: Mapping[str, Any] | None) -> list[str]:
    return sorted(str(key) for key in options) if options is not None else []


def validate_provider_options(options: Any) -> dict[str, Any] | None:
    if options is None:
        return None
    if not isinstance(options, Mapping):
        raise VisionError(
            "dnn_config_invalid",
            "config",
            "provider options must be a flat JSON object",
            retryable=False,
            details={"field": "executionProfile.options", "reason": "type"},
        )
    if len(options) > MAX_OPTION_KEYS:
        raise VisionError(
            "dnn_config_invalid",
            "config",
            "provider options exceed 32 keys",
            retryable=False,
            details={
                "field": "executionProfile.options",
                "reason": "too_many_keys",
                "count": len(options),
                "limit": MAX_OPTION_KEYS,
            },
        )
    normalized: dict[str, Any] = {}
    for key, value in options.items():
        if not isinstance(key, str) or not OPTION_KEY_RE.match(key):
            raise VisionError(
                "dnn_config_invalid",
                "config",
                "provider option key is invalid",
                retryable=False,
                details={
                    "field": "executionProfile.options",
                    "reason": "key",
                    "optionKey": str(key)[:80],
                },
            )
        if isinstance(value, bool):
            normalized[key] = value
        elif isinstance(value, (int, float)):
            if not math.isfinite(float(value)) or abs(float(value)) > MAX_OPTION_NUMBER:
                raise VisionError(
                    "dnn_config_invalid",
                    "config",
                    "provider option number is out of range",
                    retryable=False,
                    details={
                        "field": "executionProfile.options",
                        "reason": "number",
                        "optionKey": key,
                    },
                )
            normalized[key] = value
        elif isinstance(value, str):
            if len(value) > MAX_OPTION_STRING or "\x00" in value:
                raise VisionError(
                    "dnn_config_invalid",
                    "config",
                    "provider option string is invalid",
                    retryable=False,
                    details={
                        "field": "executionProfile.options",
                        "reason": "string",
                        "optionKey": key,
                    },
                )
            normalized[key] = value
        else:
            raise VisionError(
                "dnn_config_invalid",
                "config",
                "provider option value type is not allowed",
                retryable=False,
                details={
                    "field": "executionProfile.options",
                    "reason": "value_type",
                    "optionKey": key,
                },
            )
    return normalized


def runtime_package_identity(ort: Any) -> tuple[str, str | None]:
    version = str(getattr(ort, "__version__", "") or "unknown")
    raw_path = getattr(ort, "__file__", None)
    return version, str(raw_path) if raw_path else None


@dataclass(frozen=True)
class ProviderProfile:
    name: str
    category: str
    priority: int | None = None


#: Suggested profiles for known standard built-in providers. Only recommendations.
KNOWN_PROVIDER_PROFILES: dict[str, ProviderProfile] = {
    "CUDAExecutionProvider": ProviderProfile("CUDAExecutionProvider", "accelerator", 10),
    "TensorrtExecutionProvider": ProviderProfile("TensorrtExecutionProvider", "accelerator", 20),
    "DmlExecutionProvider": ProviderProfile("DmlExecutionProvider", "accelerator", 30),
    "ROCMExecutionProvider": ProviderProfile("ROCMExecutionProvider", "accelerator", 40),
    "MIGraphXExecutionProvider": ProviderProfile("MIGraphXExecutionProvider", "accelerator", 50),
    "OpenVINOExecutionProvider": ProviderProfile("OpenVINOExecutionProvider", "accelerator", 60),
    "CoreMLExecutionProvider": ProviderProfile("CoreMLExecutionProvider", "accelerator", 70),
    "CPUExecutionProvider": ProviderProfile("CPUExecutionProvider", "cpu", None),
    "AzureExecutionProvider": ProviderProfile("AzureExecutionProvider", "other", None),
}


@dataclass(frozen=True)
class ProviderCapability:
    name: str
    known: bool
    category: str
    priority: int | None = None
    status: str = "unverified"

    def as_dict(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "known": self.known,
            "category": self.category,
            "priority": self.priority,
            "status": self.status,
        }


@dataclass(frozen=True)
class ProviderDiscovery:
    package_version: str
    package_path: str | None
    providers: tuple[ProviderCapability, ...]

    def names(self) -> tuple[str, ...]:
        return tuple(item.name for item in self.providers)

    def accelerator_names(self) -> list[str]:
        accelerators = [item for item in self.providers if item.category == "accelerator"]
        accelerators.sort(key=lambda item: item.priority if item.priority is not None else 10_000)
        return [item.name for item in accelerators]

    def as_dict(self) -> dict[str, Any]:
        return {
            "packageVersion": self.package_version,
            "packagePath": self.package_path,
            "providers": [item.as_dict() for item in self.providers],
        }


@dataclass(frozen=True)
class ProviderSelection:
    primary: str
    providers: tuple[str, ...]
    device_used: str
    reason: str | None
    fallback: bool


def _capability(name: str) -> ProviderCapability:
    profile = KNOWN_PROVIDER_PROFILES.get(name)
    if profile is None:
        return ProviderCapability(
            name=name,
            known=False,
            category="unknown",
            priority=None,
            status="unknown",
        )
    return ProviderCapability(
        name=name,
        known=True,
        category=profile.category,
        priority=profile.priority,
        status="unverified",
    )


def discover_providers(ort: Any) -> ProviderDiscovery:
    """Read the actually imported ORT runtime's version and provider names."""
    version, package_path = runtime_package_identity(ort)
    raw_names = None
    error: BaseException | None = None
    with isolate_native_output() as native:
        try:
            raw_names = ort.get_available_providers()
        except BaseException as exc:  # noqa: BLE001 - ORT/native can raise many types
            error = exc
    if native.has_output():
        emit_native_log(native, context="provider discovery")
    if error is not None:
        reason = sanitize_native_text(
            str(error).splitlines()[0] if str(error) else error.__class__.__name__,
            300,
        )
        raise VisionError(
            "dnn_backend_unavailable",
            "config",
            "onnxruntime.get_available_providers() failed: " + reason,
            fix="Reinstall a working onnxruntime build in the selected interpreter.",
            retryable=False,
            details={
                "backend": "onnxruntime",
                "packageVersion": version,
                "exceptionType": error.__class__.__name__,
                "rawReason": raw_reason(native, error),
                "nativeDiagnostics": native.as_details(),
                "docs": PROVIDER_DOCS,
            },
        ) from error
    if raw_names is None:
        raw_names = []
    names = [str(item) for item in raw_names]
    capabilities = tuple(_capability(name) for name in names)
    return ProviderDiscovery(
        package_version=version,
        package_path=package_path,
        providers=capabilities,
    )


# Readable alias used by callers.
discover_ort_providers = discover_providers


def _device_error(
    message: str,
    *,
    device: str,
    discovery: ProviderDiscovery,
    requested_provider: str | None = None,
    reason: str | None = None,
) -> VisionError:
    details: dict[str, Any] = {
        "backend": "onnxruntime",
        "device": device,
        "availableProviders": list(discovery.names()),
        "providerCapabilities": [item.as_dict() for item in discovery.providers],
        "packageVersion": discovery.package_version,
        "requestedProvider": requested_provider,
        "actualProviders": [],
        "actualProvider": None,
        "strictLimitations": [],
        "optionKeys": [],
        "rawReason": sanitize_native_text(message, 600),
        "nativeDiagnostics": {
            "stdout": "",
            "stderr": "",
            "bytes": 0,
            "truncated": False,
        },
        "docs": PROVIDER_DOCS,
    }
    if requested_provider is not None:
        details["provider"] = requested_provider
    if reason is not None:
        details["reason"] = reason
    return VisionError(
        "dnn_device_unavailable",
        "config",
        message,
        fix="Install a matching onnxruntime build/provider, explicitly select an available provider, or set vision.dnn.device=cpu.",
        retryable=False,
        details=details,
    )


def select_builtin_provider(
    discovery: ProviderDiscovery,
    device: str,
    requested_provider: str | None = None,
) -> ProviderSelection:
    if device not in ("cpu", "auto", "gpu"):
        raise VisionError(
            "dnn_config_invalid",
            "config",
            "unknown vision.dnn.device: " + str(device),
            fix="Use cpu, auto or gpu.",
            retryable=False,
            details={"device": device},
        )
    requested = requested_provider
    if requested is not None:
        if not isinstance(requested, str) or not requested.strip():
            raise VisionError(
                "dnn_config_invalid",
                "config",
                "explicit onnxruntime provider name must be a non-empty string",
                retryable=False,
                details={"provider": requested},
            )
    if requested is not None:
        if device == "cpu" and requested != CPU_PROVIDER:
            raise _device_error(
                "device=cpu fixes CPUExecutionProvider and cannot use explicit provider "
                + repr(requested),
                device=device,
                discovery=discovery,
                requested_provider=requested,
                reason="cpu_device_requires_cpu_provider",
            )
        if device == "gpu" and requested == CPU_PROVIDER:
            raise _device_error(
                "device=gpu cannot use CPUExecutionProvider",
                device=device,
                discovery=discovery,
                requested_provider=requested,
                reason="gpu_device_requires_accelerator_provider",
            )
        if requested not in discovery.names():
            raise _device_error(
                "requested onnxruntime provider "
                + repr(requested)
                + " is not reported by the runtime; availableProviders="
                + repr(list(discovery.names())),
                device=device,
                discovery=discovery,
                requested_provider=requested,
                reason="requested_provider_unavailable",
            )
        device_used = "cpu" if requested == CPU_PROVIDER else "gpu"
        return ProviderSelection(
            primary=requested,
            providers=(requested,),
            device_used=device_used,
            reason=None,
            fallback=False,
        )

    if device == "cpu":
        return ProviderSelection(
            primary=CPU_PROVIDER,
            providers=(CPU_PROVIDER,),
            device_used="cpu",
            reason=None,
            fallback=False,
        )

    accelerators = discovery.accelerator_names()
    if device == "gpu":
        if not accelerators:
            raise _device_error(
                "device=gpu but onnxruntime exposes no known accelerator provider",
                device=device,
                discovery=discovery,
                reason="no_known_accelerator_provider",
            )
        primary = accelerators[0]
        return ProviderSelection(
            primary=primary,
            providers=(primary,),
            device_used="gpu",
            reason=None,
            fallback=False,
        )

    # auto is the only mode allowed to fall back to CPU, and it records why.
    if accelerators:
        primary = accelerators[0]
        return ProviderSelection(
            primary=primary,
            providers=(primary,),
            device_used="gpu",
            reason=None,
            fallback=False,
        )
    return ProviderSelection(
        primary=CPU_PROVIDER,
        providers=(CPU_PROVIDER,),
        device_used="cpu",
        reason="no known accelerator provider reported by onnxruntime; device=auto fell back to CPU",
        fallback=True,
    )
