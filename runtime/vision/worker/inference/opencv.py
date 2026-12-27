# -*- coding: utf-8 -*-
"""OpenCV DNN inference backend (CPU FP32 baseline).

The default vision path is opencv + cpu: no onnxruntime import, no GPU provider
probing. OpenCV DNN builds shipped on PyPI are CPU-only, so a non-cpu request is
reported as dnn_device_unavailable instead of silently falling back.

The legacy single-blob load(path, input_size)/infer(handle, blob) contract is
kept for vision_detect; the runner contract accepts a ModelDescriptor and binds
named inputs/outputs without guessing layouts or transposes.
"""
from __future__ import annotations

from typing import Any, Mapping, Sequence

import numpy as np

from inference.base import (
    ExecutionReceipt,
    LoadedModel,
    RuntimeCapabilities,
    TensorInfo,
    check_output_budget,
    execution_receipt,
    validate_named_inputs,
    validate_named_outputs,
)
from inference.format_loaders import available_loaders, loader_for
from inference.opencv_profiles import (
    OpenCVProfileNames,
    ResolvedOpenCVProfile,
    apply_opencv_profile,
    parse_opencv_profile,
    resolve_opencv_profile,
)
from protocol import VisionError


def _require_cv2() -> Any:
    try:
        import cv2  # pyright: ignore[reportMissingImports]
    except ImportError as exc:
        raise VisionError(
            "dnn_backend_unavailable",
            "config",
            "OpenCV (cv2) is not installed in the worker interpreter",
            fix="Reinstall the vision environment so opencv-python-headless is available.",
            retryable=False,
            details={"backend": "opencv", "exceptionType": "ImportError"},
        ) from exc
    return cv2


def _contract_tensor_info(contract: Any) -> TensorInfo:
    return TensorInfo(
        name=str(contract.name),
        dtype=str(contract.dtype),
        shape=tuple((int(dim.min), int(dim.max)) for dim in contract.shape),
    )


class OpenCVBackend:
    """cv2.dnn backend; input_size is accepted for legacy parity only."""

    name = "opencv"

    def __init__(self, device: str, *, profile: Any = None) -> None:
        self.device = device or "cpu"
        if profile is None and self.device != "cpu":
            raise VisionError(
                "dnn_device_unavailable",
                "config",
                "the OpenCV DNN backend is CPU-only; device=" + self.device + " is not available",
                fix="Set vision.dnn.device=cpu, or install a custom venv and use vision.dnn.backend=onnxruntime for GPU.",
                retryable=False,
                details={"backend": "opencv", "device": self.device, "availableDevices": ["cpu"]},
            )
        self._profile_names: OpenCVProfileNames | None = parse_opencv_profile(profile)
        self._cv2 = _require_cv2()
        self._resolved_profile: ResolvedOpenCVProfile | None = None
        if self._profile_names is not None:
            self._resolved_profile = resolve_opencv_profile(self._cv2, profile)
            assert self._resolved_profile is not None
            self._target = self._resolved_profile.target
            self._device_label = self._resolved_profile.target
        else:
            self._target = "cpu"
            self._device_label = "cpu"

    def available(self) -> bool:
        return self._cv2 is not None

    def providers(self) -> list[str]:
        return []

    def provider(self) -> str | None:
        return None

    def probe(self) -> RuntimeCapabilities:
        version = str(getattr(self._cv2, "__version__", "unknown"))
        return RuntimeCapabilities(
            backend="opencv",
            engine="opencv.dnn",
            package="opencv-python-headless",
            package_version=version,
            target=self._target,
            formats=available_loaders(self._cv2),
            providers=(),
        )

    def _set_cpu(self, net: Any) -> None:
        dnn = self._cv2.dnn
        net.setPreferableBackend(getattr(dnn, "DNN_BACKEND_OPENCV", 0))
        net.setPreferableTarget(getattr(dnn, "DNN_TARGET_CPU", 1))

    def load(
        self,
        model_or_descriptor: Any,
        input_size: tuple[int, int] | None = None,
    ) -> Any:
        if isinstance(model_or_descriptor, str):
            if self._resolved_profile is not None:
                net = loader_for(self._cv2, "onnx").read_net(
                    self._cv2,
                    type("Legacy", (), {"id": None, "format": "onnx", "files": {"model": model_or_descriptor}})(),
                    engine_id=self._resolved_profile.engine_id,
                )
                apply_opencv_profile(net, self._resolved_profile)
            else:
                net = self._cv2.dnn.readNetFromONNX(model_or_descriptor)
                self._set_cpu(net)
            return {"net": net, "inputSize": input_size}

        descriptor = model_or_descriptor
        loader = loader_for(self._cv2, getattr(descriptor, "format", None), getattr(descriptor, "id", None))
        for side in ("inputs", "outputs"):
            # Baseline compute is FP32; postprocessed detectors may emit integer class-id
            # output tensors (int64) alongside FP32 boxes/scores without changing compute dtype.
            allowed_dtypes = ("float32", "int64") if side == "outputs" else ("float32",)
            for index, contract in enumerate(getattr(descriptor, side, ()) or ()):
                if str(contract.dtype) not in allowed_dtypes:
                    raise VisionError(
                        "vision_model_unsupported",
                        "config",
                        "openvCV baseline supports float32 only; "
                        + side
                        + "["
                        + str(index)
                        + "] declares "
                        + str(contract.dtype),
                        fix="Use a float32 model/manifest for the default OpenCV CPU baseline.",
                        retryable=False,
                        details={
                            "model": getattr(descriptor, "id", None),
                            "field": "io." + side + "[" + str(index) + "].dtype",
                            "dtype": str(contract.dtype),
                            "expected": "float32",
                        },
                    )
        engine_id = self._resolved_profile.engine_id if self._resolved_profile is not None else None
        net = loader.read_net(self._cv2, descriptor, engine_id=engine_id)
        if self._resolved_profile is not None:
            apply_opencv_profile(net, self._resolved_profile)
        else:
            self._set_cpu(net)
        input_names = [str(contract.name) for contract in descriptor.inputs]
        set_names = getattr(net, "setInputsNames", None)
        if callable(set_names):
            try:
                set_names(input_names)
            except BaseException as exc:
                raise VisionError(
                    "vision_model_unsupported",
                    "config",
                    "OpenCV cannot bind named inputs "
                    + repr(input_names)
                    + ": "
                    + str(exc).splitlines()[0][:200],
                    retryable=False,
                    details={
                        "model": getattr(descriptor, "id", None),
                        "format": getattr(descriptor, "format", None),
                        "inputs": input_names,
                        "exceptionType": exc.__class__.__name__,
                    },
                ) from exc
        return LoadedModel(
            handle={"net": net, "descriptor": descriptor, "format": getattr(descriptor, "format", None)},
            inputs=tuple(_contract_tensor_info(item) for item in descriptor.inputs),
            outputs=tuple(_contract_tensor_info(item) for item in descriptor.outputs),
            metadata={
                "id": getattr(descriptor, "id", None),
                "format": getattr(descriptor, "format", None),
                "loader": loader.function_name,
                "packageVersion": str(getattr(self._cv2, "__version__", "unknown")),
                "backend": "opencv",
                "engine": "opencv.dnn",
                "target": self._target,
                "device": self._device_label,
                "profile": (
                    self._resolved_profile.as_metadata()
                    if self._resolved_profile is not None
                    else None
                ),
            },
        )

    def infer(
        self,
        handle: Any,
        blob_or_inputs: Any,
        requested_outputs: Sequence[str] | None = None,
    ) -> Any:
        if isinstance(handle, dict) and "descriptor" not in handle:
            net = handle["net"]
            data = np.ascontiguousarray(blob_or_inputs, dtype=np.float32)
            net.setInput(data)
            return [net.forward()]

        loaded = handle
        if not isinstance(loaded, LoadedModel):
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "OpenCV runner received an unsupported handle",
                retryable=False,
            )
        net = loaded.handle["net"]
        inputs = blob_or_inputs
        if not isinstance(inputs, Mapping):
            raise VisionError(
                "vision_input_invalid",
                "input",
                "OpenCV named inputs must be a mapping",
            )
        validate_named_inputs(loaded, inputs, requested_outputs)
        names = (
            [str(name) for name in requested_outputs]
            if requested_outputs is not None
            else [item.name for item in loaded.outputs]
        )
        for name in [item.name for item in loaded.inputs]:
            data = np.ascontiguousarray(inputs[name], dtype=np.float32)
            net.setInput(data, name)
        try:
            raw_result = net.forward(names)
        except BaseException as exc:
            message = str(exc).splitlines()[0][:300] if str(exc) else exc.__class__.__name__
            raise VisionError(
                "vision_model_unsupported",
                "config",
                "OpenCV DNN forward failed: " + message,
                fix="Use a target/model combination actually supported by this OpenCV build; no fallback execution is attempted.",
                retryable=False,
                details={
                    "model": loaded.metadata.get("id"),
                    "format": loaded.metadata.get("format"),
                    "backend": "opencv",
                    "engine": "opencv.dnn",
                    "target": loaded.metadata.get("target", self._target),
                    "device": loaded.metadata.get("device", self._device_label),
                    "outputs": names,
                    "message": message,
                    "exceptionType": exc.__class__.__name__,
                },
            ) from exc
        if isinstance(raw_result, np.ndarray):
            tensors = [raw_result]
        elif isinstance(raw_result, (list, tuple)):
            tensors = [np.asarray(item) for item in raw_result]
        else:
            tensors = [np.asarray(raw_result)]
        if len(tensors) != len(names):
            raise VisionError(
                "vision_worker_failed",
                "vision",
                "OpenCV DNN returned a different output count than requested",
                retryable=False,
                details={
                    "requested": names,
                    "returned": len(tensors),
                },
            )
        outputs = {name: tensor for name, tensor in zip(names, tensors)}
        validate_named_outputs(loaded, outputs, names)
        check_output_budget(outputs, task=getattr(loaded.handle.get("descriptor"), "task", None))
        receipt: ExecutionReceipt = execution_receipt(
            backend="opencv",
            engine="opencv.dnn",
            target=loaded.metadata.get("target", self._target),
            device=loaded.metadata.get("device", self._device_label),
            provider=None,
            dtype="float32",
        )
        return outputs, receipt

    def close(self, loaded: LoadedModel | None = None) -> None:
        del loaded
        return None
