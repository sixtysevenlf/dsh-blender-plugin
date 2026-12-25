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
    try:
        import onnxruntime as ort  # pyright: ignore[reportMissingImports]
    except ImportError as exc:
        raise VisionError(
            "dnn_backend_unavailable",
            "config",
            "backend=onnxruntime but the worker interpreter cannot import onnxruntime",
            fix="Point vision.venv at a venv that has onnxruntime installed, or switch back to backend=opencv.",
            retryable=False,
            details={"backend": "onnxruntime", "exceptionType": "ImportError", "docs": PROVIDER_DOCS},
        ) from exc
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
        try:
            session = self._ort.InferenceSession(model_path, providers=providers)
        except BaseException as exc:  # ORT raises its own exception hierarchy
            raise _session_error(exc, model_path, providers, self.device, self.available_providers) from exc
        inputs = session.get_inputs()
        input_name = inputs[0].name if inputs else None
        return {"session": session, "inputName": input_name, "inputSize": input_size}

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
        return list(handle["session"].run(None, {input_name: data}))

    def close(self, loaded: LoadedModel | None = None) -> None:
        if self._named_runner is not None:
            self._named_runner.close(loaded)


def _session_error(
    exc: BaseException,
    model_path: str,
    providers: list[str],
    device: str,
    available: tuple[str, ...],
) -> VisionError:
    """Attribute an InferenceSession failure to the model file or to the device."""
    message = str(exc).splitlines()[0][:300] if str(exc) else exc.__class__.__name__
    missing = not isinstance(model_path, str) or not model_path or not os.path.isfile(model_path)
    if missing:
        return VisionError(
            "vision_model_missing",
            "config",
            "onnxruntime cannot load the model file: " + str(model_path),
            fix="Check models.yml and place the .onnx under vision/models/.",
            retryable=False,
            details={"modelPath": str(model_path), "exceptionType": exc.__class__.__name__},
        )
    if device in ("gpu", "auto"):
        return VisionError(
            "dnn_device_unavailable",
            "config",
            "onnxruntime InferenceSession failed with device=" + device + ": " + message,
            fix="Install a matching onnxruntime GPU build/driver, or set vision.dnn.device=cpu.",
            retryable=False,
            details={
                "backend": "onnxruntime",
                "device": device,
                "provider": providers[0] if providers else None,
                "availableProviders": list(available),
                "message": message,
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
            "message": message,
            "exceptionType": exc.__class__.__name__,
            "docs": PROVIDER_DOCS,
        },
    )
