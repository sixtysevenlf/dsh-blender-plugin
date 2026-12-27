# -*- coding: utf-8 -*-
"""Independent ONNX Runtime runner with named I/O, strict session checks and
provider options pass-through.

This module never imports onnxruntime at import time: the runtime is injected
or lazily imported only when a runner is constructed for an explicit ORT path.
The default OpenCV path must not import this module's dependency.
"""
from __future__ import annotations

import gc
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
    PluginSessionInfo,
    load_plugin_session,
    parse_ort_plugin_profile,
    unregister_plugin_library,
)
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


def _option_keys(options: Mapping[str, Any] | None) -> list[str]:
    return provider_option_keys(options)


def _validate_options(options: Any) -> dict[str, Any] | None:
    return validate_provider_options(options)


def _dedupe(items: Sequence[str]) -> list[str]:
    return list(dict.fromkeys(str(item) for item in items))


def _device_error(
    message: str,
    *,
    device: str,
    selection: ProviderSelection,
    discovery: ProviderDiscovery,
    actual_providers: Sequence[str],
    strict_limitations: Sequence[str],
    options: Mapping[str, Any] | None,
    native: NativeOutput | None,
    raw: Any = None,
    option_keys: Sequence[str] | None = None,
    fix: str | None = None,
) -> VisionError:
    base_message = sanitize_native_text(message, 400)
    reason_text = raw_reason(native, raw if raw is not None else message)
    if reason_text and reason_text not in base_message:
        full_message = sanitize_native_text(base_message + ": " + reason_text, 500)
    else:
        full_message = base_message
    actual = [str(item) for item in actual_providers]
    keys = list(option_keys) if option_keys is not None else _option_keys(options)
    details: dict[str, Any] = {
        "backend": "onnxruntime",
        "engine": "onnxruntime",
        "device": device,
        "provider": selection.primary,
        "requestedProvider": selection.primary,
        "availableProviders": list(discovery.names()),
        "actualProviders": actual,
        "actualProvider": actual[0] if actual else None,
        "packageVersion": discovery.package_version,
        "strictLimitations": _dedupe(strict_limitations),
        "optionKeys": keys,
        "rawReason": reason_text,
        "message": full_message,
        "nativeDiagnostics": native.as_details()
        if native is not None and native.has_output()
        else {"stdout": "", "stderr": "", "bytes": 0, "truncated": False},
        "docs": PROVIDER_DOCS,
    }
    return VisionError(
        "dnn_device_unavailable",
        "config",
        full_message,
        fix=fix
        or "Install/register the selected provider or choose an available provider; no CPU fallback is attempted for explicit GPU requests.",
        retryable=False,
        details=details,
    )


def _close_session_quietly(session: Any) -> None:
    close_fn = getattr(session, "close", None)
    if callable(close_fn):
        _, _, native = run_native(close_fn)
        if native.has_output():
            emit_native_log(native, context="session close")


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
        self._plugin_registration_active = False
        self._plugin_pending_release: list[dict[str, Any]] = []
        self._preload_done = False
        self._preload_output: NativeOutput | None = None
        self._preload_handles: list[Any] = []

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

    def _session_options_with_capture(self) -> tuple[Any, list[str], NativeOutput]:
        options = None
        limitations: list[str] = []
        error: BaseException | None = None
        with isolate_native_output() as native:
            try:
                options, limitations = self._make_session_options()
            except BaseException as exc:  # noqa: BLE001 - defensive around native SessionOptions
                error = exc
        if native.has_output():
            emit_native_log(native, context="session options")
        if error is not None:
            return None, ["disable_fallback"], native
        return options, list(limitations), native

    def _prepare_native_libraries(
        self,
        selection: ProviderSelection,
        strict_limitations: list[str],
    ) -> None:
        if self._preload_done:
            return
        if selection.primary == CPU_PROVIDER and selection.device_used == "cpu" and self.device != "gpu":
            return
        result, error, native = run_native(lambda: preload_ort_libraries(self._ort))
        self._preload_output = native
        if native.has_output():
            emit_native_log(native, context="cuda preload")
        if error is not None:
            raise _device_error(
                "onnxruntime native library preload failed for provider " + selection.primary,
                device=self.device,
                selection=selection,
                discovery=self.discovery,
                actual_providers=[],
                strict_limitations=strict_limitations,
                options=self._options,
                native=native,
                raw=error,
                fix="Install matching CUDA/cuDNN wheels inside the selected venv, or set vision.dnn.device=cpu.",
            ) from error
        if isinstance(result, list):
            self._preload_handles.extend(result)
        self._preload_done = True

    def _enrich_selection_error(self, exc: VisionError) -> VisionError:
        if exc.code != "dnn_device_unavailable":
            return exc
        details = dict(exc.details)
        details.setdefault("provider", self._explicit_provider or details.get("provider"))
        details.setdefault("requestedProvider", self._explicit_provider or details.get("provider"))
        details.setdefault("availableProviders", list(self.discovery.names()))
        details.setdefault("actualProviders", [])
        details.setdefault("actualProvider", None)
        details.setdefault("packageVersion", self.discovery.package_version)
        details.setdefault("strictLimitations", [])
        details.setdefault("optionKeys", _option_keys(self._options))
        details.setdefault("rawReason", sanitize_native_text(exc.message, 600))
        if "nativeDiagnostics" not in details:
            details["nativeDiagnostics"] = {
                "stdout": "",
                "stderr": "",
                "bytes": 0,
                "truncated": False,
            }
        details.setdefault("docs", PROVIDER_DOCS)
        return VisionError(
            exc.code,
            exc.stage,
            exc.message,
            fix=exc.fix,
            retryable=exc.retryable,
            details=details,
        )

    def _session_error(
        self,
        exc: BaseException,
        *,
        model_path: str,
        selection: ProviderSelection,
        strict_limitations: list[str],
        native: NativeOutput | None = None,
    ) -> VisionError:
        provider_is_gpu = selection.device_used == "gpu" or selection.primary != CPU_PROVIDER
        if provider_is_gpu or self.device == "gpu":
            return _device_error(
                "onnxruntime InferenceSession failed with provider " + selection.primary,
                device=self.device,
                selection=selection,
                discovery=self.discovery,
                actual_providers=[],
                strict_limitations=strict_limitations,
                options=self._options,
                native=native,
                raw=exc,
            )
        message = sanitize_native_text(
            str(exc).splitlines()[0] if str(exc) else exc.__class__.__name__,
            400,
        )
        combined = combine_native_outputs(native)
        reason = raw_reason(combined, exc)
        base_details: dict[str, Any] = {
            "backend": "onnxruntime",
            "device": self.device,
            "provider": selection.primary,
            "requestedProvider": selection.primary,
            "availableProviders": list(self.discovery.names()),
            "actualProviders": [],
            "actualProvider": None,
            "packageVersion": self.discovery.package_version,
            "strictLimitations": _dedupe(strict_limitations),
            "optionKeys": _option_keys(self._options),
            "rawReason": reason,
            "message": message,
            "nativeDiagnostics": combined.as_details()
            if combined.has_output()
            else {"stdout": "", "stderr": "", "bytes": 0, "truncated": False},
            "exceptionType": exc.__class__.__name__,
            "docs": PROVIDER_DOCS,
        }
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
                    "rawReason": reason,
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
                **base_details,
                "modelPath": model_path,
            },
        )

    def _create_session(
        self,
        model_path: str,
        selection: ProviderSelection,
        strict_limitations: list[str],
        *,
        sess_options: Any = None,
        options_native: NativeOutput | None = None,
    ) -> tuple[Any, list[str], NativeOutput]:
        kwargs: dict[str, Any] = {"providers": [selection.primary]}
        if self._options is not None:
            kwargs["provider_options"] = [dict(self._options)]
        if sess_options is not None:
            kwargs["sess_options"] = sess_options
        session = None
        actual_providers: list[str] | None = None
        create_error: BaseException | None = None
        provider_error: BaseException | None = None
        get_providers = None
        with isolate_native_output() as session_native:
            try:
                session = self._ort.InferenceSession(model_path, **kwargs)
                get_providers = getattr(session, "get_providers", None)
                if callable(get_providers):
                    try:
                        actual_providers = [str(item) for item in get_providers()]
                    except BaseException as exc:  # noqa: BLE001 - native provider query failure
                        provider_error = exc
                else:
                    actual_providers = [selection.primary]
            except BaseException as exc:  # noqa: BLE001 - ORT raises many native error types
                create_error = exc
        if session_native.has_output():
            emit_native_log(session_native, context="session create")
        combined = combine_native_outputs(self._preload_output, options_native, session_native)
        if create_error is not None:
            raise self._session_error(
                create_error,
                model_path=model_path,
                selection=selection,
                strict_limitations=strict_limitations,
                native=combined,
            ) from create_error
        if provider_error is not None:
            _close_session_quietly(session)
            raise _device_error(
                "onnxruntime session provider check failed for " + selection.primary,
                device=self.device,
                selection=selection,
                discovery=self.discovery,
                actual_providers=[],
                strict_limitations=strict_limitations,
                options=self._options,
                native=combined,
                raw=provider_error,
            ) from provider_error
        if not callable(get_providers):
            strict_limitations.append("get_providers")
            actual_providers = [selection.primary]
        if not actual_providers or actual_providers[0] != selection.primary:
            actual_desc = list(actual_providers or [])
            _close_session_quietly(session)
            raise _device_error(
                "onnxruntime session used provider "
                + (actual_desc[0] if actual_desc else "none")
                + " instead of requested "
                + selection.primary,
                device=self.device,
                selection=selection,
                discovery=self.discovery,
                actual_providers=actual_desc,
                strict_limitations=strict_limitations,
                options=self._options,
                native=combined,
                raw="requestedProvider="
                + selection.primary
                + " actualProviders="
                + repr(actual_desc),
            )
        return session, list(actual_providers), combined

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
        try:
            selection = select_builtin_provider(
                self.discovery,
                self.device,
                requested_provider=self._explicit_provider,
            )
        except VisionError as exc:
            raise self._enrich_selection_error(exc) from exc
        strict_limitations: list[str] = []
        sess_options, option_limitations, options_native = self._session_options_with_capture()
        strict_limitations.extend(option_limitations)
        fallback_reason = selection.reason if selection.fallback else None
        try:
            self._prepare_native_libraries(selection, strict_limitations)
            session, actual_providers, _ = self._create_session(
                model_path,
                selection,
                strict_limitations,
                sess_options=sess_options,
                options_native=options_native,
            )
        except VisionError as first_error:
            can_fallback = (
                self.device == "auto"
                and self._explicit_provider is None
                and selection.device_used == "gpu"
            )
            if not can_fallback:
                raise
            fallback_reason = sanitize_native_text(
                selection.primary
                + " failed under device=auto ("
                + first_error.message
                + "); device=auto fell back to CPU",
                600,
            )
            selection = ProviderSelection(
                primary=CPU_PROVIDER,
                providers=(CPU_PROVIDER,),
                device_used="cpu",
                reason=fallback_reason,
                fallback=True,
            )
            session, actual_providers, _ = self._create_session(
                model_path,
                selection,
                strict_limitations,
                sess_options=sess_options,
                options_native=options_native,
            )
        inputs_info = None
        outputs_info = None
        metadata_error: BaseException | None = None
        with isolate_native_output() as metadata_native:
            try:
                inputs_info, outputs_info = _check_session_metadata(session, descriptor)
            except BaseException as exc:  # noqa: BLE001 - metadata getters can raise native errors
                metadata_error = exc
        if metadata_native.has_output():
            emit_native_log(metadata_native, context="session metadata")
        if metadata_error is not None:
            _close_session_quietly(session)
            if isinstance(metadata_error, VisionError):
                raise metadata_error
            raise VisionError(
                "vision_model_unsupported",
                "config",
                "cannot read session input/output metadata: "
                + sanitize_native_text(metadata_error, 300),
                retryable=False,
                details={
                    "model": getattr(descriptor, "id", None),
                    "backend": "onnxruntime",
                    "exceptionType": metadata_error.__class__.__name__,
                    "rawReason": raw_reason(metadata_native, metadata_error),
                    "nativeDiagnostics": metadata_native.as_details(),
                },
            ) from metadata_error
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
                "strictLimitations": _dedupe(strict_limitations),
                "providerOptionsKeys": _option_keys(self._options),
                "fallbackReason": fallback_reason,
            },
        )
        self._open_models.append(loaded)
        return loaded

    def _load_plugin_session_loaded(self, descriptor: Any, model_path: str) -> LoadedModel:
        profile = self._plugin_profile
        assert profile is not None
        # ORT registration is process-global by registration name. Keep one owned
        # registration alive while any cached plugin session is using it, and
        # only call the public register API for the first live session.
        already_registered = self._plugin_registration_active
        info, plugin_error, plugin_native = run_native(
            lambda: load_plugin_session(
                self._ort,
                profile,
                model_path,
                device=self.device,
                register=not already_registered,
            )
        )
        if plugin_native.has_output():
            emit_native_log(plugin_native, context="plugin session")
        if plugin_error is not None:
            raise plugin_error
        if not already_registered:
            self._plugin_registration_active = True
        try:
            inputs_info, outputs_info = _check_session_metadata(info.session, descriptor)
        except VisionError:
            _close_session_quietly(info.session)
            # Python's real ORT session has no close(); releasing the Python
            # references destroys the native session before unregistering the
            # library that owns its EP instances.
            info.session = None
            info = None
            gc.collect()
            if not already_registered:
                _, release_error, release_native = run_native(
                    lambda: unregister_plugin_library(self._ort, profile.registration_name)
                )
                if release_native.has_output():
                    emit_native_log(release_native, context="plugin release")
                if release_error is None:
                    self._plugin_registration_active = False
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
        raw = None
        run_error: BaseException | None = None
        with isolate_native_output() as forward_native:
            try:
                raw = session.run(names, feed)
            except BaseException as exc:  # noqa: BLE001 - native forward failures vary
                run_error = exc
        if forward_native.has_output():
            emit_native_log(forward_native, context="forward")
        if run_error is not None:
            message = sanitize_native_text(
                str(run_error).splitlines()[0] if str(run_error) else run_error.__class__.__name__,
                400,
            )
            provider = str(loaded.metadata.get("provider") or "")
            device = str(loaded.metadata.get("device") or self.device)
            actual = [
                str(item)
                for item in list(
                    loaded.metadata.get("actualProviders")
                    or ([provider] if provider else [])
                )
            ]
            if provider and provider != CPU_PROVIDER:
                raise _device_error(
                    "ONNX Runtime forward failed on provider " + provider,
                    device=device,
                    selection=ProviderSelection(
                        primary=provider,
                        providers=(provider,),
                        device_used=device,
                        reason=None,
                        fallback=False,
                    ),
                    discovery=self.discovery,
                    actual_providers=actual,
                    strict_limitations=list(loaded.metadata.get("strictLimitations") or []),
                    options=None,
                    native=forward_native,
                    raw=run_error,
                    option_keys=list(loaded.metadata.get("providerOptionsKeys") or []),
                    fix="Inspect CUDA/cuDNN and provider options; no CPU forward was attempted for this GPU failure.",
                ) from run_error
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
                    "rawReason": raw_reason(forward_native, run_error),
                    "nativeDiagnostics": forward_native.as_details(),
                    "exceptionType": run_error.__class__.__name__,
                },
            ) from run_error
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
        plugin_info: PluginSessionInfo | None = None
        for item in targets:
            if item is None or getattr(item, "closed", False):
                continue
            handle = item.handle if isinstance(item.handle, dict) else {}
            session = handle.get("session")
            close_fn = getattr(session, "close", None)
            if callable(close_fn):
                _, _, close_native = run_native(close_fn)
                if close_native.has_output():
                    emit_native_log(close_native, context="session close")
            plugin_info = handle.get("plugin")
            if plugin_info is not None:
                # Keep only safe metadata while awaiting unregister; never hold
                # the model or its native session alive past this point.
                self._plugin_pending_release.append(item.metadata)
            if isinstance(item.handle, dict):
                item.handle["session"] = None
                item.handle["plugin"] = None
                item.handle["closed"] = True
            item.closed = True
            if item in self._open_models:
                self._open_models.remove(item)
        session = None
        close_fn = None
        plugin_info = None
        item = None
        if self._plugin_profile is None or not self._plugin_registration_active:
            return
        if any(
            isinstance(open_item.handle, dict) and open_item.handle.get("plugin") is not None
            for open_item in self._open_models
        ):
            return
        # ORT requires all OrtSession instances using the plugin EP to be
        # destroyed before unregister. Real Python sessions expose no close(),
        # so drop Python references (the handles above are cleared) first.
        gc.collect()
        _, release_error, release_native = run_native(
            lambda: unregister_plugin_library(self._ort, self._plugin_profile.registration_name)
        )
        if release_native.has_output():
            emit_native_log(release_native, context="plugin release")
        if release_error is not None:
            for metadata in self._plugin_pending_release:
                metadata["unregisterError"] = release_error.__class__.__name__
            return
        self._plugin_registration_active = False
        for metadata in self._plugin_pending_release:
            metadata["pluginRegistrationReleased"] = True
            metadata.pop("unregisterError", None)
        self._plugin_pending_release.clear()
