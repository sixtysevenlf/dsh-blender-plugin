# -*- coding: utf-8 -*-
"""Replaceable runner base protocol, value objects and output-budget helpers.

A runner owns capability probing, model loading, named-input forward and output
selection, and returns raw tensors plus a six-key execution receipt. Task
pre/post-processing stays in adapters; this module never imports OpenCV or ONNX
Runtime and never decodes task semantics.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Mapping, Protocol, Sequence, runtime_checkable

import numpy as np

from protocol import VisionError

MAX_OUTPUT_ELEMENTS = 16_777_216
MAX_OUTPUT_BYTES = 67_108_864
EXECUTION_KEYS = ("backend", "engine", "target", "device", "provider", "dtype")


@dataclass(frozen=True)
class RuntimeCapabilities:
    backend: str
    engine: str
    package: str
    package_version: str
    target: str | None
    formats: tuple[str, ...]
    providers: tuple[str, ...] = ()


@dataclass(frozen=True)
class TensorInfo:
    name: str
    dtype: str
    shape: tuple[tuple[int, int], ...]


@dataclass
class LoadedModel:
    handle: Any
    inputs: tuple[TensorInfo, ...]
    outputs: tuple[TensorInfo, ...]
    metadata: dict[str, Any] = field(default_factory=dict)
    closed: bool = False


@dataclass(frozen=True)
class ExecutionReceipt:
    backend: str
    engine: str
    target: str | None
    device: str
    provider: str | None
    dtype: str

    def as_dict(self) -> dict[str, Any]:
        return {key: getattr(self, key) for key in EXECUTION_KEYS}


def execution_receipt(
    *,
    backend: Any,
    engine: Any,
    target: Any,
    device: Any,
    provider: Any,
    dtype: Any,
) -> ExecutionReceipt:
    for name, value in (
        ("backend", backend),
        ("engine", engine),
        ("device", device),
        ("dtype", dtype),
    ):
        if not isinstance(value, str) or not value.strip():
            raise VisionError(
                "vision_input_invalid",
                "input",
                name + " must be a non-empty string",
                details={"field": name, "value": value},
            )
    for name, value in (("target", target), ("provider", provider)):
        if value is not None and (not isinstance(value, str) or not value.strip()):
            raise VisionError(
                "vision_input_invalid",
                "input",
                name + " must be null or a non-empty string",
                details={"field": name, "value": value},
            )
    if backend == "opencv":
        if provider is not None:
            raise VisionError(
                "vision_input_invalid",
                "input",
                "opencv execution provider must be null",
                details={"field": "provider", "value": provider},
            )
        if not isinstance(target, str) or not target.strip():
            raise VisionError(
                "vision_input_invalid",
                "input",
                "opencv execution target must be a non-empty string",
                details={"field": "target", "value": target},
            )
    elif backend == "onnxruntime":
        if target is not None:
            raise VisionError(
                "vision_input_invalid",
                "input",
                "onnxruntime execution target must be null",
                details={"field": "target", "value": target},
            )
        if not isinstance(provider, str) or not provider.strip():
            raise VisionError(
                "vision_input_invalid",
                "input",
                "onnxruntime execution provider must be a non-empty string",
                details={"field": "provider", "value": provider},
            )
    return ExecutionReceipt(
        backend=backend,
        engine=engine,
        target=target,
        device=device,
        provider=provider,
        dtype=dtype,
    )


@runtime_checkable
class InferenceRunner(Protocol):
    def probe(self) -> RuntimeCapabilities: ...

    def load(self, descriptor: Any) -> LoadedModel: ...

    def infer(
        self,
        loaded: LoadedModel,
        inputs: Mapping[str, np.ndarray],
        requested_outputs: Sequence[str] | None = None,
    ) -> tuple[dict[str, np.ndarray], ExecutionReceipt]: ...

    def close(self, loaded: LoadedModel | None = None) -> None: ...


def _array_dtype(array: Any) -> np.dtype[Any]:
    try:
        return np.dtype(array.dtype)
    except (AttributeError, TypeError) as exc:
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "runner output has no valid dtype",
            details={"exceptionType": exc.__class__.__name__},
        ) from exc


def _check_tensor_shape(
    name: str,
    info: TensorInfo,
    shape: tuple[int, ...],
    *,
    code: str,
) -> None:
    if len(shape) != len(info.shape):
        raise VisionError(
            code,
            "config" if code == "vision_model_unsupported" else "input",
            "tensor " + name + " rank mismatch: expected " + str(len(info.shape)) + ", got " + str(len(shape)),
            details={"name": name, "expectedShape": info.shape, "actualShape": shape},
        )
    for index, (actual, bounds) in enumerate(zip(shape, info.shape)):
        low, high = bounds
        if actual < low or actual > high:
            raise VisionError(
                code,
                "config" if code == "vision_model_unsupported" else "input",
                "tensor "
                + name
                + " dimension "
                + str(index)
                + " is outside the declared range "
                + str(low)
                + ".."
                + str(high)
                + ": "
                + str(actual),
                details={
                    "name": name,
                    "dimension": index,
                    "min": low,
                    "max": high,
                    "actual": actual,
                    "actualShape": shape,
                },
            )


def ensure_loaded_open(loaded: LoadedModel) -> None:
    if getattr(loaded, "closed", False):
        raise VisionError(
            "vision_worker_failed",
            "vision",
            "the loaded model handle has been closed",
            retryable=False,
            details={"reason": "closed"},
        )


def validate_named_inputs(
    loaded: LoadedModel,
    inputs: Mapping[str, Any],
    requested_outputs: Sequence[str] | None = None,
) -> None:
    if not isinstance(inputs, Mapping):
        raise VisionError("vision_input_invalid", "input", "named inputs must be a mapping")
    expected = {item.name: item for item in loaded.inputs}
    for name in sorted(expected):
        if name not in inputs:
            raise VisionError(
                "vision_input_invalid",
                "input",
                "missing required named input: " + name,
                details={"name": name, "field": "input"},
            )
    for name in sorted(inputs):
        if name not in expected:
            raise VisionError(
                "vision_input_invalid",
                "input",
                "unknown named input: " + name,
                details={"name": name, "field": "input"},
            )
    for name, info in expected.items():
        array = inputs[name]
        try:
            dtype = np.dtype(array.dtype)
        except (AttributeError, TypeError) as exc:
            raise VisionError(
                "vision_model_unsupported",
                "config",
                "input " + name + " is not a typed tensor",
                details={"name": name, "expectedDtype": info.dtype, "actualDtype": None},
            ) from exc
        if str(dtype) != info.dtype:
            raise VisionError(
                "vision_model_unsupported",
                "config",
                "input " + name + " dtype mismatch: expected " + info.dtype + ", got " + str(dtype),
                details={
                    "name": name,
                    "expectedDtype": info.dtype,
                    "actualDtype": str(dtype),
                },
            )
        shape = tuple(int(dim) for dim in getattr(array, "shape", ()))
        _check_tensor_shape(name, info, shape, code="vision_model_unsupported")
        if np.issubdtype(dtype, np.floating) and not bool(np.all(np.isfinite(array))):
            raise VisionError(
                "vision_input_invalid",
                "input",
                "input " + name + " contains non-finite values",
                details={"name": name, "reason": "non_finite"},
            )
    if requested_outputs is not None:
        known = {item.name for item in loaded.outputs}
        for name in requested_outputs:
            if name not in known:
                raise VisionError(
                    "vision_input_invalid",
                    "input",
                    "unknown requested output: " + str(name),
                    details={"name": name, "field": "output"},
                )
    return None


def validate_named_outputs(
    loaded: LoadedModel,
    outputs: Mapping[str, Any],
    requested_outputs: Sequence[str] | None = None,
) -> None:
    if not isinstance(outputs, Mapping):
        raise VisionError("vision_worker_failed", "vision", "runner outputs must be a mapping")
    expected = {item.name: item for item in loaded.outputs}
    required = list(requested_outputs) if requested_outputs is not None else list(expected)
    for name in required:
        if name not in outputs:
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "runner did not produce requested output: " + str(name),
                details={"name": name},
            )
    for name in outputs:
        if name not in expected:
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "runner produced an unknown output: " + str(name),
                details={"name": name},
            )
    for name, array in outputs.items():
        info = expected[name]
        dtype = _array_dtype(array)
        if str(dtype) != info.dtype:
            raise VisionError(
                "vision_model_unsupported",
                "config",
                "output " + name + " dtype mismatch: expected " + info.dtype + ", got " + str(dtype),
                details={"name": name, "expectedDtype": info.dtype, "actualDtype": str(dtype)},
            )
        shape = tuple(int(dim) for dim in getattr(array, "shape", ()))
        _check_tensor_shape(name, info, shape, code="vision_model_unsupported")
        if np.issubdtype(dtype, np.floating) and not bool(np.all(np.isfinite(array))):
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "output " + name + " contains non-finite values",
                details={"name": name, "reason": "non_finite"},
            )
    return None


def check_output_budget(
    outputs: Mapping[str, Any],
    *,
    task: str | None = None,
) -> dict[str, Any]:
    total_elements = 0
    total_bytes = 0
    per_output: dict[str, dict[str, int | str]] = {}
    for name, array in outputs.items():
        try:
            size = int(array.size)
            dtype = np.dtype(array.dtype)
        except (AttributeError, TypeError, ValueError) as exc:
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "runner output " + str(name) + " has no valid size/dtype",
                details={"name": str(name), "exceptionType": exc.__class__.__name__},
            ) from exc
        if size < 0:
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "runner output " + str(name) + " has a negative size",
                details={"name": str(name), "size": size},
            )
        bytes_used = size * int(dtype.itemsize)
        total_elements += size
        total_bytes += bytes_used
        per_output[str(name)] = {"dtype": str(dtype), "elements": size, "bytes": bytes_used}
    if total_bytes > MAX_OUTPUT_BYTES:
        raise VisionError(
            "vision_output_too_large",
            "vision",
            "raw runner outputs exceed the v1 byte budget",
            retryable=False,
            details={
                "task": task,
                "elements": total_elements,
                "bytes": total_bytes,
                "maxElements": MAX_OUTPUT_ELEMENTS,
                "maxBytes": MAX_OUTPUT_BYTES,
                "limit": MAX_OUTPUT_BYTES,
                "outputs": per_output,
            },
        )
    if total_elements > MAX_OUTPUT_ELEMENTS:
        raise VisionError(
            "vision_output_too_large",
            "vision",
            "raw runner outputs exceed the v1 element budget",
            retryable=False,
            details={
                "task": task,
                "elements": total_elements,
                "bytes": total_bytes,
                "maxElements": MAX_OUTPUT_ELEMENTS,
                "maxBytes": MAX_OUTPUT_BYTES,
                "limit": MAX_OUTPUT_ELEMENTS,
                "outputs": per_output,
            },
        )
    return {
        "elements": total_elements,
        "bytes": total_bytes,
        "outputs": per_output,
    }


@dataclass
class FakeRunner:
    """Deterministic runner used by contract/pipeline tests (no real engine)."""

    capabilities: RuntimeCapabilities
    outputs: dict[str, np.ndarray] = field(default_factory=dict)
    recorded: list[dict[str, np.ndarray]] = field(default_factory=list)
    closed: int = 0
    device: str = "cpu"

    def probe(self) -> RuntimeCapabilities:
        return self.capabilities

    def load(self, descriptor: Any) -> LoadedModel:
        inputs = tuple(
            TensorInfo(
                name=contract.name,
                dtype=contract.dtype,
                shape=tuple((int(dim.min), int(dim.max)) for dim in contract.shape),
            )
            for contract in descriptor.inputs
        )
        outputs = tuple(
            TensorInfo(
                name=contract.name,
                dtype=contract.dtype,
                shape=tuple((int(dim.min), int(dim.max)) for dim in contract.shape),
            )
            for contract in descriptor.outputs
        )
        return LoadedModel(
            handle={"descriptor": descriptor},
            inputs=inputs,
            outputs=outputs,
            metadata={"format": descriptor.format, "id": descriptor.id},
        )

    def infer(
        self,
        loaded: LoadedModel,
        inputs: Mapping[str, np.ndarray],
        requested_outputs: Sequence[str] | None = None,
    ) -> tuple[dict[str, np.ndarray], ExecutionReceipt]:
        validate_named_inputs(loaded, inputs, requested_outputs)
        names = (
            list(requested_outputs)
            if requested_outputs is not None
            else [item.name for item in loaded.outputs]
        )
        selected: dict[str, np.ndarray] = {}
        for name in names:
            if name not in self.outputs:
                raise VisionError(
                    "vision_worker_failed",
                    "vision",
                    "runner did not produce requested output: " + str(name),
                    details={"name": name},
                )
            selected[name] = self.outputs[name]
        validate_named_outputs(loaded, selected, requested_outputs)
        check_output_budget(selected, task=None)
        self.recorded.append(dict(inputs))
        backend = self.capabilities.backend
        receipt = execution_receipt(
            backend=backend,
            engine=self.capabilities.engine,
            target=self.capabilities.target if backend == "opencv" else None,
            device=self.device,
            provider=None if backend == "opencv" else (self.capabilities.providers[0] if self.capabilities.providers else None),
            dtype="float32",
        )
        return selected, receipt

    def close(self, loaded: LoadedModel | None = None) -> None:
        del loaded
        self.closed += 1
