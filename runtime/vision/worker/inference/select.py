# -*- coding: utf-8 -*-
"""Select the inference backend for the worker configuration.

The proxy is lazy: creating it never imports onnxruntime on the default opencv
path, and an unavailable backend is reported through describe()/available()
(bounded status data) while load()/infer() raise the structured error.
"""
from __future__ import annotations

from typing import Any, Mapping

from protocol import VisionError
from runtime_resolution import resolve_runtime, runtime_projection

PROVIDER_DOCS = "https://github.com/sixtysevenlf/dsh-blender-plugin/blob/main/docs/vision-custom-backend.md"

OPENCV_BACKEND = "opencv"
ONNXRUNTIME_BACKEND = "onnxruntime"
DEVICES = ("cpu", "auto", "gpu")


class InferenceProxy:
    """Lazy adapter for the configured backend/device."""

    def __init__(self, config: Mapping[str, Any] | None = None) -> None:
        self._config = dict(config or {})
        values = self._config
        self.backend = str(values.get("backend") or OPENCV_BACKEND)
        self.device = str(values.get("device") or "cpu")
        self._impl: Any = None
        self._error: VisionError | None = None
        self._resolved = False
        self._resolution: Any = None

    @property
    def name(self) -> str:
        return self.backend

    def _resolve(self) -> Any:
        if self._resolved:
            if self._error is not None:
                raise self._error
            return self._impl
        self._resolved = True
        try:
            resolution = resolve_runtime(self._config)
            self._resolution = resolution
            profile = (
                resolution.execution_profile
                if resolution.profile_kind in ("opencv", "ort-builtin", "ort-plugin")
                else None
            )
            if self.backend == OPENCV_BACKEND:
                from inference.opencv import OpenCVBackend

                self._impl = OpenCVBackend(
                    self.device,
                    profile=profile if resolution.profile_kind == "opencv" else None,
                )
            elif self.backend == ONNXRUNTIME_BACKEND:
                from inference.onnxruntime import OnnxRuntimeBackend

                self._impl = OnnxRuntimeBackend(
                    self.device,
                    profile=profile if resolution.profile_kind in ("ort-builtin", "ort-plugin") else None,
                )
            else:
                raise VisionError(
                    "dnn_config_invalid",
                    "config",
                    "unknown vision.dnn.backend: " + self.backend,
                    fix="Use opencv or onnxruntime.",
                    retryable=False,
                    details={"backend": self.backend, "docs": PROVIDER_DOCS},
                )
        except VisionError as exc:
            self._error = exc
        if self._impl is None:
            if self._error is not None:
                raise self._error
            raise VisionError(
                "dnn_backend_unavailable",
                "config",
                "inference backend did not initialize",
                retryable=False,
                details={"backend": self.backend},
            )
        return self._impl

    def available(self) -> bool:
        try:
            return self._resolve() is not None
        except VisionError:
            return False

    def ensure(self) -> Any:
        """Resolve the backend or re-raise the stored VisionError.

        available() is a boolean probe that hides *which* config error occurred;
        detect/selftest use ensure() so dnn_device_unavailable and
        dnn_config_invalid do not degrade into a generic input error.
        """
        return self._resolve()

    def providers(self) -> list[str]:
        try:
            impl = self._resolve()
        except VisionError:
            return []
        return list(impl.providers())

    def describe(self) -> dict[str, Any]:
        try:
            impl = self._resolve()
            providers = list(impl.providers())
            resolution = self._resolution
            device_used = (
                getattr(impl, "device_used", None)
                or (resolution.device_used if resolution is not None else None)
                or self.device
            )
            described: dict[str, Any] = {
                "backend": self.backend,
                "device": self.device,
                "deviceUsed": device_used,
                "provider": getattr(impl, "provider", lambda: None)(),
                "providers": providers,
                "availableProviders": providers,
                "available": True,
                "reason": getattr(impl, "reason", None),
                "fix": None,
                "docs": PROVIDER_DOCS,
            }
            if resolution is not None:
                described["runtime"] = runtime_projection(
                    resolution,
                    available_providers=tuple(providers),
                )
                described["runtime"]["device"]["used"] = device_used if resolution.backend == "opencv" else resolution.device_used
            for attribute, key in (
                ("package_version", "packageVersion"),
                ("package_path", "packagePath"),
                ("provider_capabilities", "providerCapabilities"),
            ):
                value = getattr(impl, attribute, None)
                if value is not None:
                    described[key] = value
            return described
        except VisionError as exc:
            payload: dict[str, Any] = {
                "backend": self.backend,
                "device": self.device,
                "deviceUsed": None,
                "provider": None,
                "providers": [],
                "availableProviders": [],
                "available": False,
                "reason": exc.code,
                "fix": exc.fix,
                "docs": PROVIDER_DOCS,
            }
            # Keep the backend-specific details (providers, devices, docs, exception type)
            # instead of discarding them; the boolean fields above stay authoritative.
            for key, value in dict(exc.details or {}).items():
                payload[key] = value
            payload["available"] = False
            payload["reason"] = exc.code
            if exc.fix is not None:
                payload["fix"] = exc.fix
            payload["runtime"] = {
                "source": "custom" if self._config.get("venv") else ("default-opencv" if self.backend == "opencv" else "managed-runtime"),
                "backend": self.backend,
                "engine": "opencv.dnn" if self.backend == "opencv" else "onnxruntime",
                "target": None,
                "device": {"requested": self.device, "used": None},
                "provider": None,
                "requestedProviders": [],
                "availableProviders": list(payload.get("availableProviders") or []),
                "evidenceStage": "configured",
                "verified": False,
                "ready": False,
                "reason": exc.code,
                "managedTarget": self._config.get("runtime") or None,
                "profileKind": (self._config.get("executionProfile") or {}).get("kind") if isinstance(self._config.get("executionProfile"), Mapping) else None,
            }
            return payload

    def load(self, model_path: str, input_size: tuple[int, int] | None = None) -> Any:
        impl = self._resolve()
        return impl.load(model_path, input_size)

    def infer(self, handle: Any, blob: Any) -> list[Any]:
        impl = self._resolve()
        return impl.infer(handle, blob)

    def close(self, handle: Any) -> None:
        impl = self._resolve()
        close = getattr(impl, "close", None)
        if callable(close):
            close(handle)


def build_inference(config: Mapping[str, Any] | None = None) -> InferenceProxy:
    return InferenceProxy(config)
