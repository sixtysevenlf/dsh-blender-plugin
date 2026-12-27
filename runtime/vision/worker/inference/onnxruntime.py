# -*- coding: utf-8 -*-
"""ONNX Runtime inference backend (user-provided venv only).

The plugin never installs onnxruntime and never imports it on the default
opencv path. Provider discovery is shared with probe.py through
inference.providers; advertised names are recorded as unverified capabilities,
not as proof that a provider can create a session. An explicit gpu request
without a known accelerator fails instead of falling back; auto is the only
mode allowed to fall back (to CPU) and it records the reason for the caller.
"""
from __future__ import annotations

import os
from typing import Any, Mapping

import numpy as np

from inference.base import LoadedModel, RuntimeCapabilities
from inference.ort_native import (
    NativeOutput,
    combine_native_outputs,
    emit_native_log,
    isolate_native_output,
    preload_ort_libraries,
    raw_reason,
    run_native,
    sanitize_native_text,
)
from inference.ort_plugins import OrtPluginProfile, parse_ort_plugin_profile
from inference.providers import (
    CPU_PROVIDER,
    PROVIDER_DOCS,
    ProviderDiscovery,
    discover_providers,
    runtime_package_identity,
    select_builtin_provider,
)
from protocol import VisionError


def _require_ort() -> Any:
    ort = None
    error: BaseException | None = None
    with isolate_native_output() as native:
        try:
            import onnxruntime as ort  # pyright: ignore[reportMissingImports]
        except BaseException as exc:  # noqa: BLE001 - native import can fail in several ways
            error = exc
    if native.has_output():
        emit_native_log(native, context="import")
    if error is not None:
        if isinstance(error, ImportError):
            raise VisionError(
                "dnn_backend_unavailable",
                "config",
                "backend=onnxruntime but the worker interpreter cannot import onnxruntime",
                fix="Point vision.venv at a venv that has onnxruntime installed, or switch back to backend=opencv.",
                retryable=False,
                details={
                    "backend": "onnxruntime",
                    "exceptionType": "ImportError",
                    "rawReason": raw_reason(native, error),
                    "nativeDiagnostics": native.as_details(),
                    "docs": PROVIDER_DOCS,
                },
            ) from error
        raise error
    if ort is None:
        raise VisionError(
            "dnn_backend_unavailable",
            "config",
            "backend=onnxruntime but the worker interpreter cannot import onnxruntime",
            fix="Point vision.venv at a venv that has onnxruntime installed, or switch back to backend=opencv.",
            retryable=False,
            details={"backend": "onnxruntime", "exceptionType": "ImportError", "docs": PROVIDER_DOCS},
        )
    return ort


class OnnxRuntimeBackend:
    name = "onnxruntime"

    def __init__(self, device: str, *, profile: Any = None) -> None:
        self.device = device or "cpu"
        if self.device not in ("cpu", "auto", "gpu"):
            raise VisionError(
                "dnn_config_invalid",
                "config",
                "unknown vision.dnn.device: " + self.device,
                fix="Use cpu, auto or gpu.",
                retryable=False,
                details={"device": self.device},
            )
        self._profile = profile
        self._native_handles: list[Any] = []
        self._plugin_profile: OrtPluginProfile | None = None
        self._builtin_provider: str | None = None
        self._builtin_options: dict[str, Any] | None = None
        if profile is not None:
            if not isinstance(profile, Mapping):
                raise VisionError(
                    "dnn_config_invalid",
                    "config",
                    "executionProfile must be a JSON object",
                    retryable=False,
                    details={"field": "executionProfile", "reason": "type"},
                )
            kind = profile.get("kind")
            if kind == "ort-plugin":
                self._plugin_profile = parse_ort_plugin_profile(profile)
            elif kind == "ort-builtin":
                allowed = {"schemaVersion", "kind", "provider", "options"}
                unknown = sorted(str(key) for key in profile if key not in allowed)
                if unknown:
                    raise VisionError(
                        "dnn_config_invalid",
                        "config",
                        "executionProfile has unknown field: " + unknown[0],
                        retryable=False,
                        details={"field": "executionProfile." + unknown[0], "reason": "unknown_field"},
                    )
                if profile.get("schemaVersion") != 1 or isinstance(profile.get("schemaVersion"), bool):
                    raise VisionError(
                        "dnn_config_invalid",
                        "config",
                        "executionProfile.schemaVersion must be the integer 1",
                        retryable=False,
                        details={"field": "executionProfile.schemaVersion", "reason": "schema_version"},
                    )
                raw_provider = profile.get("provider")
                if not isinstance(raw_provider, str) or not raw_provider.strip() or len(raw_provider) > 128 or raw_provider != raw_provider.strip():
                    raise VisionError(
                        "dnn_config_invalid",
                        "config",
                        "ort-builtin.provider must be a non-empty string <=128",
                        retryable=False,
                        details={"field": "executionProfile.provider", "reason": "value"},
                    )
                from inference.providers import validate_provider_options

                self._builtin_provider = raw_provider
                self._builtin_options = validate_provider_options(profile.get("options"))
            else:
                raise VisionError(
                    "dnn_config_invalid",
                    "config",
                    "unsupported executionProfile kind: " + repr(profile.get("kind")),
                    retryable=False,
                    details={"field": "executionProfile.kind", "reason": "kind"},
                )
        self._ort = _require_ort()
        self._named_runner: Any = None
        if self._plugin_profile is not None:
            version, package_path = runtime_package_identity(self._ort)
            self.discovery = ProviderDiscovery(
                package_version=version,
                package_path=package_path,
                providers=(),
            )
            self.package_version = version
            self.package_path = package_path
            self.provider_capabilities = []
            self.available_providers = ()
            self._primary = None
            self.device_used = "gpu" if self.device == "gpu" else self.device
            self.reason = None
        else:
            self.discovery = discover_providers(self._ort)
            self.package_version = self.discovery.package_version
            self.package_path = self.discovery.package_path
            self.provider_capabilities = [item.as_dict() for item in self.discovery.providers]
            self.available_providers = self.discovery.names()
            selection = select_builtin_provider(
                self.discovery,
                self.device,
                requested_provider=self._builtin_provider,
            )
            self._primary = selection.primary
            self.device_used = selection.device_used
            self.reason = selection.reason

    def available(self) -> bool:
        return self._ort is not None

    def providers(self) -> list[str]:
        return list(self.available_providers)

    def provider(self) -> str | None:
        return self._primary

    def probe(self) -> RuntimeCapabilities:
        return RuntimeCapabilities(
            backend="onnxruntime",
            engine="onnxruntime",
            package="onnxruntime",
            package_version=self.discovery.package_version,
            target=None,
            formats=("onnx",),
            providers=self.discovery.names(),
        )

    def _runner(self) -> Any:
        if self._named_runner is None:
            from inference.ort_session import OnnxRuntimeRunner

            self._named_runner = OnnxRuntimeRunner(
                self.device,
                ort=self._ort,
                provider=self._builtin_provider,
                options=self._builtin_options,
                discovery=self.discovery,
                profile=self._profile if self._plugin_profile is not None else None,
            )
        return self._named_runner

    def load(self, model_or_descriptor: Any, input_size: tuple[int, int] | None = None) -> Any:
        if not isinstance(model_or_descriptor, str):
            return self._runner().load(model_or_descriptor)
        if self._plugin_profile is not None:
            raise VisionError(
                "vision_model_unsupported",
                "config",
                "legacy models.yml entries cannot use an ort-plugin executionProfile; use a model manifest",
                retryable=False,
                details={"backend": "onnxruntime", "field": "executionProfile"},
            )
        model_path = model_or_descriptor
        providers = [self._primary] if self._primary else [CPU_PROVIDER]
        primary = providers[0]
        native_parts: list[NativeOutput] = []
        if primary != CPU_PROVIDER:
            result, preload_error, preload_native = run_native(
                lambda: preload_ort_libraries(self._ort)
            )
            native_parts.append(preload_native)
            if preload_native.has_output():
                emit_native_log(preload_native, context="cuda preload")
            if preload_error is not None:
                raise self._legacy_device_error(
                    "onnxruntime native library preload failed for provider " + primary,
                    provider=primary,
                    actual=[],
                    raw=preload_error,
                    native=combine_native_outputs(*native_parts),
                    fix="Install matching CUDA/cuDNN wheels inside the selected venv, or set vision.dnn.device=cpu.",
                ) from preload_error
            if isinstance(result, list):
                self._native_handles.extend(result)
        session: Any = None
        create_error: BaseException | None = None
        with isolate_native_output() as session_native:
            try:
                session = self._ort.InferenceSession(model_path, providers=providers)
            except BaseException as exc:  # noqa: BLE001 - ORT raises many native error types
                create_error = exc
        native_parts.append(session_native)
        if session_native.has_output():
            emit_native_log(session_native, context="session create")
        combined = combine_native_outputs(*native_parts)
        if create_error is not None:
            raise _session_error(
                create_error,
                model_path,
                providers,
                self.device,
                self.available_providers,
                package_version=self.package_version,
                native=combined,
            ) from create_error
        actual = [primary]
        get_providers = getattr(session, "get_providers", None)
        if callable(get_providers):
            providers_result, providers_error, providers_native = run_native(get_providers)
            native_parts.append(providers_native)
            if providers_native.has_output():
                emit_native_log(providers_native, context="session create")
            combined = combine_native_outputs(*native_parts)
            if providers_error is not None:
                self._close_legacy_session(session)
                raise self._legacy_device_error(
                    "onnxruntime session provider check failed for " + primary,
                    provider=primary,
                    actual=[],
                    raw=providers_error,
                    native=combined,
                ) from providers_error
            provider_names: list[str] = []
            if isinstance(providers_result, (list, tuple)):
                provider_names = [str(item) for item in providers_result]
            actual = provider_names
            if not actual or actual[0] != primary:
                self._close_legacy_session(session)
                raise self._legacy_device_error(
                    "onnxruntime session used provider "
                    + (actual[0] if actual else "none")
                    + " instead of requested "
                    + primary,
                    provider=primary,
                    actual=actual,
                    raw="requestedProvider=" + primary + " actualProviders=" + repr(actual),
                    native=combined,
                )
        inputs = session.get_inputs()
        input_name = inputs[0].name if inputs else None
        return {
            "session": session,
            "inputName": input_name,
            "inputSize": input_size,
            "provider": actual[0] if actual else primary,
            "actualProviders": list(actual),
        }

    def _close_legacy_session(self, session: Any) -> None:
        close_fn = getattr(session, "close", None)
        if callable(close_fn):
            _, _, native = run_native(close_fn)
            if native.has_output():
                emit_native_log(native, context="session close")

    def _legacy_device_error(
        self,
        message: str,
        *,
        provider: str,
        actual: list[str],
        raw: Any,
        native: NativeOutput | None,
        fix: str | None = None,
    ) -> VisionError:
        base = sanitize_native_text(message, 400)
        reason = raw_reason(native, raw)
        full = sanitize_native_text(
            base + (": " + reason if reason and reason not in base else ""), 500
        )
        return VisionError(
            "dnn_device_unavailable",
            "config",
            full,
            fix=fix
            or "Install/register the selected provider or choose an available provider; no CPU fallback is attempted for explicit GPU requests.",
            retryable=False,
            details={
                "backend": "onnxruntime",
                "engine": "onnxruntime",
                "device": self.device,
                "provider": provider,
                "requestedProvider": provider,
                "availableProviders": list(self.available_providers),
                "actualProviders": [str(item) for item in actual],
                "actualProvider": str(actual[0]) if actual else None,
                "packageVersion": self.package_version,
                "strictLimitations": ["disable_fallback"],
                "optionKeys": [],
                "rawReason": reason,
                "message": full,
                "nativeDiagnostics": native.as_details()
                if native is not None and native.has_output()
                else {"stdout": "", "stderr": "", "bytes": 0, "truncated": False},
                "docs": PROVIDER_DOCS,
            },
        )

    def infer(
        self,
        handle: Any,
        blob: Any,
        requested_outputs: list[str] | None = None,
    ) -> Any:
        if isinstance(handle, LoadedModel):
            return self._runner().infer(handle, blob, requested_outputs)
        input_name = handle["inputName"]
        if input_name is None:
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "onnxruntime session exposes no input tensor",
                retryable=False,
            )
        data = np.ascontiguousarray(blob, dtype=np.float32)
        result = None
        run_error: BaseException | None = None
        with isolate_native_output() as forward_native:
            try:
                result = handle["session"].run(None, {input_name: data})
            except BaseException as exc:  # noqa: BLE001 - native forward failures vary
                run_error = exc
        if forward_native.has_output():
            emit_native_log(forward_native, context="forward")
        if run_error is not None:
            provider = str(handle.get("provider") or self._primary or CPU_PROVIDER)
            if provider != CPU_PROVIDER:
                raise self._legacy_device_error(
                    "ONNX Runtime forward failed on provider " + provider,
                    provider=provider,
                    actual=list(handle.get("actualProviders") or [provider]),
                    raw=run_error,
                    native=forward_native,
                    fix="Inspect CUDA/cuDNN and provider options; no CPU forward was attempted for this GPU failure.",
                ) from run_error
            message = sanitize_native_text(
                str(run_error).splitlines()[0] if str(run_error) else run_error.__class__.__name__,
                400,
            )
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "ONNX Runtime forward failed: " + message,
                retryable=False,
                details={
                    "backend": "onnxruntime",
                    "provider": provider,
                    "rawReason": raw_reason(forward_native, run_error),
                    "nativeDiagnostics": forward_native.as_details(),
                    "exceptionType": run_error.__class__.__name__,
                },
            ) from run_error
        if result is None:
            return []
        return list(result)

    def close(self, loaded: LoadedModel | None = None) -> None:
        if self._named_runner is not None:
            self._named_runner.close(loaded)


def _session_error(
    exc: BaseException,
    model_path: str,
    providers: list[str],
    device: str,
    available: tuple[str, ...],
    *,
    package_version: str = "unknown",
    native: NativeOutput | None = None,
) -> VisionError:
    """Attribute an InferenceSession failure to the model file or to the device."""
    message = sanitize_native_text(
        str(exc).splitlines()[0] if str(exc) else exc.__class__.__name__,
        400,
    )
    raw = raw_reason(native, exc)
    combined_message = sanitize_native_text(
        message + (": " + raw if raw and raw not in message else ""), 500
    )
    diagnostics = native.as_details() if native is not None and native.has_output() else {
        "stdout": "",
        "stderr": "",
        "bytes": 0,
        "truncated": False,
    }
    missing = not isinstance(model_path, str) or not model_path or not os.path.isfile(model_path)
    if missing:
        return VisionError(
            "vision_model_missing",
            "config",
            "onnxruntime cannot load the model file: " + str(model_path),
            fix="Check models.yml and place the .onnx under vision/models/.",
            retryable=False,
            details={
                "modelPath": str(model_path),
                "exceptionType": exc.__class__.__name__,
                "rawReason": raw,
                "nativeDiagnostics": diagnostics,
            },
        )
    if device in ("gpu", "auto"):
        requested = providers[0] if providers else None
        return VisionError(
            "dnn_device_unavailable",
            "config",
            "onnxruntime InferenceSession failed with device=" + device + ": " + combined_message,
            fix="Install a matching onnxruntime GPU build/driver, or set vision.dnn.device=cpu.",
            retryable=False,
            details={
                "backend": "onnxruntime",
                "engine": "onnxruntime",
                "device": device,
                "provider": requested,
                "requestedProvider": requested,
                "availableProviders": list(available),
                "actualProviders": [],
                "actualProvider": None,
                "packageVersion": package_version,
                "strictLimitations": ["disable_fallback"],
                "optionKeys": [],
                "rawReason": raw,
                "message": combined_message,
                "nativeDiagnostics": diagnostics,
                "exceptionType": exc.__class__.__name__,
                "docs": PROVIDER_DOCS,
            },
        )
    return VisionError(
        "vision_model_unsupported",
        "config",
        "onnxruntime cannot load this model: " + message,
        fix="Re-export the ONNX (opset/IR compatible with your onnxruntime) or pick another model.",
        retryable=False,
        details={
            "backend": "onnxruntime",
            "device": device,
            "modelPath": model_path,
            "provider": providers[0] if providers else None,
            "availableProviders": list(available),
            "packageVersion": package_version,
            "message": message,
            "rawReason": raw,
            "nativeDiagnostics": diagnostics,
            "exceptionType": exc.__class__.__name__,
            "docs": PROVIDER_DOCS,
        },
    )
