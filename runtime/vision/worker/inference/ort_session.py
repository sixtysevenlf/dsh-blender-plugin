# -*- coding: utf-8 -*-
"""Independent ONNX Runtime runner with named I/O, strict session checks and
provider options pass-through.

This module never imports onnxruntime at import time: the runtime is injected
or lazily imported only when a runner is constructed for an explicit ORT path.
The default OpenCV path must not import this module's dependency.
"""
from __future__ import annotations

import os
from typing import Any, Mapping, Sequence

import numpy as np

from inference.base import (
    ExecutionReceipt,
    LoadedModel,
    RuntimeCapabilities,
    TensorInfo,
    check_output_budget,
    ensure_loaded_open,
    execution_receipt,
    validate_named_inputs,
    validate_named_outputs,
)
from inference.ort_plugins import (
    OrtPluginProfile,
    load_plugin_session,
    parse_ort_plugin_profile,
    release_plugin_session,
)
from inference.providers import (
    CPU_PROVIDER,
    PROVIDER_DOCS,
    ProviderDiscovery,
    ProviderSelection,
    discover_providers,
    provider_option_keys,
    runtime_package_identity,
    select_builtin_provider,
    validate_provider_options,
)
from protocol import VisionError

BASELINE_DTYPE = "float32"

ORT_DTYPE_MAP = {
    "tensor(float)": "float32",
    "float32": "float32",
    "tensor(float16)": "float16",
    "float16": "float16",
    "tensor(double)": "float64",
    "float64": "float64",
    "tensor(int8)": "int8",
    "int8": "int8",
    "tensor(uint8)": "uint8",
    "uint8": "uint8",
    "tensor(int16)": "int16",
    "int16": "int16",
    "tensor(uint16)": "uint16",
    "uint16": "uint16",
    "tensor(int32)": "int32",
    "int32": "int32",
    "tensor(uint32)": "uint32",
    "uint32": "uint32",
    "tensor(int64)": "int64",
    "int64": "int64",
    "tensor(uint64)": "uint64",
    "uint64": "uint64",
    "tensor(bool)": "bool",
    "bool": "bool",
    "tensor(string)": "string",
    "string": "string",
}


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


def _option_keys(options: Mapping[str, Any] | None) -> list[str]:
    return provider_option_keys(options)


def _validate_options(options: Any) -> dict[str, Any] | None:
    return validate_provider_options(options)


def _normalize_ort_dtype(arg: Any) -> str:
    raw = getattr(arg, "type", None)
    if raw is None:
        raw = getattr(arg, "dtype", None)
    text = str(raw).strip().lower() if raw is not None else ""
    if text in ORT_DTYPE_MAP:
        return ORT_DTYPE_MAP[text]
    return text or "unknown"


def _validate_contract_dtypes(descriptor: Any) -> None:
    for side in ("inputs", "outputs"):
        for index, contract in enumerate(getattr(descriptor, side, ()) or ()):
            if str(contract.dtype) != BASELINE_DTYPE:
                raise VisionError(
                    "vision_model_unsupported",
                    "config",
                    "onnxruntime baseline supports float32 only; "
                    + side
                    + "["
                    + str(index)
                    + "] declares "
                    + str(contract.dtype),
                    fix="Use a float32 manifest/model for the v1 baseline or add verified dtype support.",
                    retryable=False,
                    details={
                        "model": getattr(descriptor, "id", None),
                        "backend": "onnxruntime",
                        "field": "io." + side + "[" + str(index) + "].dtype",
                        "dtype": str(contract.dtype),
                        "expected": BASELINE_DTYPE,
                    },
                )


def _unsupported(message: str, **details: Any) -> VisionError:
    return VisionError(
        "vision_model_unsupported",
        "config",
        message,
        fix="Fix the model manifest or choose a model whose real session I/O matches the manifest.",
        retryable=False,
        details=details,
    )


def _check_contract(
    contract: Any,
    arg: Any,
    *,
    model_id: Any,
    side: str,
) -> TensorInfo:
    name = str(contract.name)
    actual_dtype = _normalize_ort_dtype(arg)
    if actual_dtype != str(contract.dtype):
        raise _unsupported(
            "session "
            + side
            + " "
            + name
            + " dtype mismatch: manifest declares "
            + str(contract.dtype)
            + ", session reports "
            + actual_dtype,
            model=model_id,
            field="io." + side,
            name=name,
            expectedDtype=str(contract.dtype),
            actualDtype=actual_dtype,
        )
    raw_shape = getattr(arg, "shape", None)
    if raw_shape is None:
        raise _unsupported(
            "session " + side + " " + name + " exposes no shape metadata",
            model=model_id,
            field="io." + side,
            name=name,
            reason="shape_unavailable",
        )
    try:
        actual_shape = list(raw_shape)
    except TypeError as exc:
        raise _unsupported(
            "session " + side + " " + name + " exposes invalid shape metadata",
            model=model_id,
            field="io." + side,
            name=name,
            reason="shape_invalid",
        ) from exc
    if len(actual_shape) != len(contract.shape):
        raise _unsupported(
            "session "
            + side
            + " "
            + name
            + " rank mismatch: manifest declares "
            + str(len(contract.shape))
            + ", session reports "
            + str(len(actual_shape)),
            model=model_id,
            field="io." + side,
            name=name,
            expectedRank=len(contract.shape),
            actualShape=actual_shape,
        )
    for index, (dim, bounds) in enumerate(zip(actual_shape, contract.shape)):
        if isinstance(dim, bool) or dim is None or isinstance(dim, str):
            # Dynamic/symbolic dimensions are checked against the manifest range
            # at infer time; they carry no fixed value to compare here.
            continue
        if not isinstance(dim, int):
            raise _unsupported(
                "session " + side + " " + name + " has a non-integer shape dimension",
                model=model_id,
                field="io." + side,
                name=name,
                actualShape=actual_shape,
            )
        low = int(bounds.min)
        high = int(bounds.max)
        if dim < low or dim > high:
            raise _unsupported(
                "session "
                + side
                + " "
                + name
                + " dimension "
                + str(index)
                + " is outside the manifest range "
                + str(low)
                + ".."
                + str(high)
                + ": "
                + str(dim),
                model=model_id,
                field="io." + side,
                name=name,
                dimension=index,
                min=low,
                max=high,
                actual=dim,
                actualShape=actual_shape,
            )
    return TensorInfo(
        name=name,
        dtype=actual_dtype,
        shape=tuple((int(bounds.min), int(bounds.max)) for bounds in contract.shape),
    )


def _check_session_metadata(
    session: Any,
    descriptor: Any,
) -> tuple[tuple[TensorInfo, ...], tuple[TensorInfo, ...]]:
    model_id = getattr(descriptor, "id", None)
    try:
        actual_inputs = list(session.get_inputs())
        actual_outputs = list(session.get_outputs())
    except BaseException as exc:
        raise VisionError(
            "vision_model_unsupported",
            "config",
            "cannot read session input/output metadata: " + str(exc).splitlines()[0][:200],
            retryable=False,
            details={
                "model": model_id,
                "backend": "onnxruntime",
                "exceptionType": exc.__class__.__name__,
            },
        ) from exc
    input_names = [str(getattr(item, "name", "")) for item in actual_inputs]
    by_input = {str(getattr(item, "name", "")): item for item in actual_inputs}
    if len(by_input) != len(input_names) or "" in by_input:
        raise _unsupported(
            "session exposes duplicate or unnamed input metadata",
            model=model_id,
            field="io.inputs",
            actualInputs=input_names,
        )
    manifest_input_names = {str(item.name) for item in descriptor.inputs}
    for name in input_names:
        if name not in manifest_input_names:
            raise _unsupported(
                "session requires an input not declared in the manifest: " + name,
                model=model_id,
                field="io.inputs",
                name=name,
                reason="undeclared_input",
            )
    for name in manifest_input_names:
        if name not in by_input:
            raise _unsupported(
                "session is missing manifest input: " + name,
                model=model_id,
                field="io.inputs",
                name=name,
                reason="missing_input",
            )
    output_names = [str(getattr(item, "name", "")) for item in actual_outputs]
    by_output = {str(getattr(item, "name", "")): item for item in actual_outputs}
    if len(by_output) != len(output_names) or "" in by_output:
        raise _unsupported(
            "session exposes duplicate or unnamed output metadata",
            model=model_id,
            field="io.outputs",
            actualOutputs=output_names,
        )
    for name in [str(item.name) for item in descriptor.outputs]:
        if name not in by_output:
            raise _unsupported(
                "session is missing manifest output: " + name,
                model=model_id,
                field="io.outputs",
                name=name,
                reason="missing_output",
            )
    inputs_info = tuple(
        _check_contract(item, by_input[str(item.name)], model_id=model_id, side="inputs")
        for item in descriptor.inputs
    )
    outputs_info = tuple(
        _check_contract(item, by_output[str(item.name)], model_id=model_id, side="outputs")
        for item in descriptor.outputs
    )
    return inputs_info, outputs_info


class OnnxRuntimeRunner:
    """Named-I/O ORT runner implementing the replaceable-runner contract."""

    name = "onnxruntime"

    def __init__(
        self,
        device: str = "cpu",
        *,
        ort: Any = None,
        provider: str | None = None,
        options: Mapping[str, Any] | None = None,
        discovery: ProviderDiscovery | None = None,
        profile: Any = None,
    ) -> None:
        self.device = str(device or "cpu")
        if self.device not in ("cpu", "auto", "gpu"):
            raise VisionError(
                "dnn_config_invalid",
                "config",
                "unknown vision.dnn.device: " + self.device,
                fix="Use cpu, auto or gpu.",
                retryable=False,
                details={"device": self.device},
            )
        self._plugin_profile: OrtPluginProfile | None = None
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
            else:
                raise VisionError(
                    "dnn_config_invalid",
                    "config",
                    "unsupported executionProfile kind for onnxruntime runner: " + repr(kind),
                    retryable=False,
                    details={"field": "executionProfile.kind", "reason": "kind"},
                )
        self._ort = ort if ort is not None else _require_ort()
        if self._plugin_profile is not None:
            version, package_path = runtime_package_identity(self._ort)
            self.discovery = ProviderDiscovery(
                package_version=version,
                package_path=package_path,
                providers=(),
            )
            self._explicit_provider = None
            self._options = None
        else:
            self._explicit_provider = provider
            self._options = _validate_options(options)
            self.discovery = discovery if discovery is not None else discover_providers(self._ort)
        self._open_models: list[LoadedModel] = []

    @property
    def open_model_count(self) -> int:
        return len(self._open_models)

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

    def _make_session_options(self) -> tuple[Any, list[str]]:
        limitations: list[str] = []
        options_cls = getattr(self._ort, "SessionOptions", None)
        if not callable(options_cls):
            return None, ["disable_fallback"]
        try:
            sess_options = options_cls()
        except BaseException:
            return None, ["disable_fallback"]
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

    def _session_error(
        self,
        exc: BaseException,
        *,
        model_path: str,
        selection: ProviderSelection,
        strict_limitations: list[str],
    ) -> VisionError:
        message = str(exc).splitlines()[0][:300] if str(exc) else exc.__class__.__name__
        details: dict[str, Any] = {
            "backend": "onnxruntime",
            "device": self.device,
            "provider": selection.primary,
            "availableProviders": list(self.discovery.names()),
            "packageVersion": self.discovery.package_version,
            "strictLimitations": list(strict_limitations),
            "message": message,
            "exceptionType": exc.__class__.__name__,
            "docs": PROVIDER_DOCS,
        }
        if self._options is not None:
            details["optionKeys"] = _option_keys(self._options)
        provider_is_gpu = selection.device_used == "gpu" or selection.primary != CPU_PROVIDER
        if provider_is_gpu or self.device == "gpu":
            return VisionError(
                "dnn_device_unavailable",
                "config",
                "onnxruntime InferenceSession failed with provider "
                + selection.primary
                + ": "
                + message,
                fix="Install/register the selected provider or choose an available provider; no CPU fallback is attempted for explicit GPU requests.",
                retryable=False,
                details=details,
            )
        if not model_path or not os.path.isfile(model_path):
            return VisionError(
                "vision_model_missing",
                "config",
                "onnxruntime cannot load the model file: " + model_path,
                fix="Place the manifest-referenced model file in the models directory.",
                retryable=False,
                details={
                    "modelPath": model_path,
                    "provider": selection.primary,
                    "exceptionType": exc.__class__.__name__,
                    "docs": PROVIDER_DOCS,
                },
            )
        return VisionError(
            "vision_model_unsupported",
            "config",
            "onnxruntime cannot load this model: " + message,
            fix="Re-export the ONNX (opset/IR compatible with the selected onnxruntime) or pick another model.",
            retryable=False,
            details={
                **details,
                "modelPath": model_path,
            },
        )

    def _create_session(
        self,
        model_path: str,
        selection: ProviderSelection,
        strict_limitations: list[str],
    ) -> tuple[Any, list[str]]:
        sess_options, limitations = self._make_session_options()
        strict_limitations.extend(limitations)
        kwargs: dict[str, Any] = {"providers": [selection.primary]}
        if self._options is not None:
            kwargs["provider_options"] = [dict(self._options)]
        if sess_options is not None:
            kwargs["sess_options"] = sess_options
        try:
            session = self._ort.InferenceSession(model_path, **kwargs)
        except BaseException as exc:
            raise self._session_error(
                exc,
                model_path=model_path,
                selection=selection,
                strict_limitations=strict_limitations,
            ) from exc
        get_providers = getattr(session, "get_providers", None)
        if callable(get_providers):
            try:
                actual_providers = [str(item) for item in get_providers()]
            except BaseException:
                actual_providers = []
            if not actual_providers or actual_providers[0] != selection.primary:
                close = getattr(session, "close", None)
                if callable(close):
                    try:
                        close()
                    except BaseException:
                        pass
                raise VisionError(
                    "dnn_device_unavailable",
                    "config",
                    "onnxruntime session silently used a different provider than requested",
                    fix="Install/register the selected provider that actually appears first in the session; no fallback is accepted.",
                    retryable=False,
                    details={
                        "backend": "onnxruntime",
                        "device": self.device,
                        "provider": selection.primary,
                        "actualProviders": actual_providers,
                        "availableProviders": list(self.discovery.names()),
                        "strictLimitations": list(strict_limitations),
                        "optionKeys": _option_keys(self._options),
                        "docs": PROVIDER_DOCS,
                    },
                )
        else:
            strict_limitations.append("get_providers")
            actual_providers = [selection.primary]
        return session, actual_providers

    def load(self, descriptor: Any) -> LoadedModel:
        if getattr(descriptor, "format", None) != "onnx":
            raise VisionError(
                "vision_model_unsupported",
                "config",
                "onnxruntime only accepts format=onnx; got " + repr(getattr(descriptor, "format", None)),
                retryable=False,
                details={
                    "model": getattr(descriptor, "id", None),
                    "format": getattr(descriptor, "format", None),
                    "backend": "onnxruntime",
                    "availableFormats": ["onnx"],
                },
            )
        _validate_contract_dtypes(descriptor)
        files = getattr(descriptor, "files", {}) or {}
        model_path = files.get("model") if isinstance(files, Mapping) else None
        if not isinstance(model_path, str) or not model_path:
            raise VisionError(
                "vision_model_unconfigured",
                "config",
                "onnxruntime runner requires the manifest 'model' file role",
                retryable=False,
                details={
                    "model": getattr(descriptor, "id", None),
                    "field": "files.model",
                },
            )
        if self._plugin_profile is not None:
            return self._load_plugin_session_loaded(descriptor, model_path)
        selection = select_builtin_provider(
            self.discovery,
            self.device,
            requested_provider=self._explicit_provider,
        )
        strict_limitations: list[str] = []
        fallback_reason = selection.reason if selection.fallback else None
        try:
            session, actual_providers = self._create_session(
                model_path, selection, strict_limitations
            )
        except VisionError as first_error:
            can_fallback = (
                self.device == "auto"
                and self._explicit_provider is None
                and selection.device_used == "gpu"
            )
            if not can_fallback:
                raise
            fallback_reason = (
                selection.primary
                + " failed under device=auto ("
                + first_error.message
                + "); device=auto fell back to CPU"
            )
            selection = ProviderSelection(
                primary=CPU_PROVIDER,
                providers=(CPU_PROVIDER,),
                device_used="cpu",
                reason=fallback_reason,
                fallback=True,
            )
            session, actual_providers = self._create_session(
                model_path, selection, strict_limitations
            )
        try:
            inputs_info, outputs_info = _check_session_metadata(session, descriptor)
        except VisionError:
            close = getattr(session, "close", None)
            if callable(close):
                try:
                    close()
                except BaseException:
                    pass
            raise
        loaded = LoadedModel(
            handle={
                "session": session,
                "actualProviders": list(actual_providers),
                "descriptor": descriptor,
            },
            inputs=inputs_info,
            outputs=outputs_info,
            metadata={
                "id": getattr(descriptor, "id", None),
                "task": getattr(descriptor, "task", None),
                "format": getattr(descriptor, "format", None),
                "packageVersion": self.discovery.package_version,
                "provider": actual_providers[0],
                "device": selection.device_used,
                "actualProviders": list(actual_providers),
                "strictLimitations": list(strict_limitations),
                "providerOptionsKeys": _option_keys(self._options),
                "fallbackReason": fallback_reason,
            },
        )
        self._open_models.append(loaded)
        return loaded

    def _load_plugin_session_loaded(self, descriptor: Any, model_path: str) -> LoadedModel:
        profile = self._plugin_profile
        assert profile is not None
        info = load_plugin_session(
            self._ort,
            profile,
            model_path,
            device=self.device,
        )
        try:
            inputs_info, outputs_info = _check_session_metadata(info.session, descriptor)
        except VisionError:
            close = getattr(info.session, "close", None)
            if callable(close):
                try:
                    close()
                except BaseException:
                    pass
            try:
                release_plugin_session(self._ort, info)
            except BaseException:
                pass
            raise
        loaded = LoadedModel(
            handle={
                "session": info.session,
                "actualProviders": list(info.actual_providers),
                "descriptor": descriptor,
                "plugin": info,
            },
            inputs=inputs_info,
            outputs=outputs_info,
            metadata={
                "id": getattr(descriptor, "id", None),
                "task": getattr(descriptor, "task", None),
                "format": getattr(descriptor, "format", None),
                "packageVersion": self.discovery.package_version,
                "provider": info.provider,
                "device": info.device.identifier(),
                "actualProviders": list(info.actual_providers),
                "strictLimitations": list(info.strict_limitations),
                "providerOptionsKeys": provider_option_keys(profile.options),
                "fallbackReason": None,
                "pluginRegistrationName": profile.registration_name,
                "pluginEpName": profile.ep_name,
                "pluginEpVendor": info.device.ep_vendor,
                "pluginDeviceType": info.device.device_type,
                "pluginDeviceId": info.device.device_id,
                "pluginRegistrationReleased": False,
            },
        )
        self._open_models.append(loaded)
        return loaded

    def infer(
        self,
        loaded: LoadedModel,
        inputs: Mapping[str, np.ndarray],
        requested_outputs: Sequence[str] | None = None,
    ) -> tuple[dict[str, np.ndarray], ExecutionReceipt]:
        ensure_loaded_open(loaded)
        validate_named_inputs(loaded, inputs, requested_outputs)
        names = (
            [str(name) for name in requested_outputs]
            if requested_outputs is not None
            else [item.name for item in loaded.outputs]
        )
        feed = {
            item.name: np.ascontiguousarray(inputs[item.name], dtype=np.float32)
            for item in loaded.inputs
        }
        session = loaded.handle["session"]
        try:
            raw = session.run(names, feed)
        except BaseException as exc:
            message = str(exc).splitlines()[0][:300] if str(exc) else exc.__class__.__name__
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "ONNX Runtime forward failed: " + message,
                retryable=False,
                details={
                    "model": loaded.metadata.get("id"),
                    "backend": "onnxruntime",
                    "engine": "onnxruntime",
                    "provider": loaded.metadata.get("provider"),
                    "device": loaded.metadata.get("device"),
                    "outputs": names,
                    "message": message,
                    "exceptionType": exc.__class__.__name__,
                },
            ) from exc
        if isinstance(raw, np.ndarray):
            tensors = [raw]
        elif isinstance(raw, (list, tuple)):
            tensors = [np.asarray(item) for item in raw]
        else:
            tensors = [np.asarray(raw)]
        if len(tensors) != len(names):
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "ONNX Runtime returned a different output count than requested",
                retryable=False,
                details={"requested": names, "returned": len(tensors)},
            )
        outputs = {name: tensor for name, tensor in zip(names, tensors)}
        validate_named_outputs(loaded, outputs, names)
        check_output_budget(outputs, task=loaded.metadata.get("task"))
        receipt = execution_receipt(
            backend="onnxruntime",
            engine="onnxruntime",
            target=None,
            device=str(loaded.metadata.get("device") or "cpu"),
            provider=str(loaded.metadata.get("provider") or ""),
            dtype="float32",
        )
        return outputs, receipt

    def close(self, loaded: LoadedModel | None = None) -> None:
        targets = [loaded] if loaded is not None else list(self._open_models)
        for item in targets:
            if item is None or getattr(item, "closed", False):
                continue
            session = item.handle.get("session") if isinstance(item.handle, dict) else None
            close_fn = getattr(session, "close", None)
            if callable(close_fn):
                try:
                    close_fn()
                except BaseException:
                    pass
            plugin_info = item.handle.get("plugin") if isinstance(item.handle, dict) else None
            if plugin_info is not None and not item.metadata.get("pluginRegistrationReleased"):
                try:
                    release_plugin_session(self._ort, plugin_info)
                except BaseException as exc:
                    item.metadata["unregisterError"] = exc.__class__.__name__
                else:
                    item.metadata["pluginRegistrationReleased"] = True
            if isinstance(item.handle, dict):
                item.handle["closed"] = True
            item.closed = True
            if item in self._open_models:
                self._open_models.remove(item)
