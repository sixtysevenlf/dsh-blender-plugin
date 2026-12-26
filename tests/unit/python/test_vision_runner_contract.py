# -*- coding: utf-8 -*-
"""Contract tests for the replaceable inference runner base and value objects."""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import model_manifest  # noqa: E402
from inference.base import (  # noqa: E402
    MAX_OUTPUT_BYTES,
    MAX_OUTPUT_ELEMENTS,
    ExecutionReceipt,
    FakeRunner,
    LoadedModel,
    RuntimeCapabilities,
    TensorInfo,
    check_output_budget,
    execution_receipt,
    validate_named_inputs,
    validate_named_outputs,
)
from protocol import VisionError  # noqa: E402


def descriptor() -> model_manifest.ModelDescriptor:
    dim = model_manifest.ShapeDim
    return model_manifest.ModelDescriptor(
        schema_version=1,
        id="two-input-model",
        version="1.0.0",
        format="onnx",
        task="classification",
        adapter_id="classification.topk",
        adapter_version=1,
        manifest_path=None,
        directory=".",
        files={"model": "two.onnx"},
        assets={},
        inputs=(
            model_manifest.TensorContract(
                name="left",
                dtype="float32",
                layout="NC",
                shape=(dim(1, 1), dim(3, 3)),
                role="image",
            ),
            model_manifest.TensorContract(
                name="right",
                dtype="float32",
                layout="NC",
                shape=(dim(1, 1), dim(5, 8)),
                role="aux",
            ),
        ),
        outputs=(
            model_manifest.TensorContract(
                name="first",
                dtype="float32",
                layout="NC",
                shape=(dim(1, 1), dim(2, 2)),
                role="logits",
            ),
            model_manifest.TensorContract(
                name="second",
                dtype="float32",
                layout="NC",
                shape=(dim(1, 1), dim(4, 4)),
                role="aux",
            ),
        ),
        preprocess={},
        params={},
        requires={},
        source="manifest",
    )


def capabilities() -> RuntimeCapabilities:
    return RuntimeCapabilities(
        backend="opencv",
        engine="opencv.dnn",
        package="opencv-python-headless",
        package_version="5.0.0",
        target="cpu",
        formats=("onnx", "tflite"),
        providers=(),
    )


def fake_runner() -> FakeRunner:
    return FakeRunner(
        capabilities(),
        outputs={
            "first": np.zeros((1, 2), dtype=np.float32),
            "second": np.ones((1, 4), dtype=np.float32),
        },
    )


def test_receipt_has_exact_six_keys_and_engine_rules():
    opencv = execution_receipt(
        backend="opencv",
        engine="opencv.dnn",
        target="cpu",
        device="cpu",
        provider=None,
        dtype="float32",
    )
    assert opencv.as_dict() == {
        "backend": "opencv",
        "engine": "opencv.dnn",
        "target": "cpu",
        "device": "cpu",
        "provider": None,
        "dtype": "float32",
    }
    assert list(opencv.as_dict()) == ["backend", "engine", "target", "device", "provider", "dtype"]

    ort = execution_receipt(
        backend="onnxruntime",
        engine="onnxruntime",
        target=None,
        device="cuda:0",
        provider="CUDAExecutionProvider",
        dtype="float32",
    )
    assert ort.target is None
    assert ort.provider == "CUDAExecutionProvider"

    for parts in [
        dict(backend="opencv", engine="opencv.dnn", target="cpu", device="cpu", provider="CPU", dtype="float32"),
        dict(backend="onnxruntime", engine="onnxruntime", target=None, device="cpu", provider=None, dtype="float32"),
        dict(backend="onnxruntime", engine="onnxruntime", target="cpu", device="cpu", provider="CPU", dtype="float32"),
        dict(backend="opencv", engine="opencv.dnn", target="", device="cpu", provider=None, dtype="float32"),
    ]:
        with pytest.raises(VisionError) as raised:
            execution_receipt(**parts)
        assert raised.value.code == "vision_input_invalid"


def test_fake_runner_probe_load_and_named_io_roundtrip():
    runner = fake_runner()
    assert runner.probe() is runner.capabilities
    assert runner.probe().formats == ("onnx", "tflite")
    loaded = runner.load(descriptor())
    assert isinstance(loaded, LoadedModel)
    assert [item.name for item in loaded.inputs] == ["left", "right"]
    assert loaded.inputs[1].shape == ((1, 1), (5, 8))
    assert [item.name for item in loaded.outputs] == ["first", "second"]

    outputs, receipt = runner.infer(
        loaded,
        {
            "left": np.zeros((1, 3), dtype=np.float32),
            "right": np.zeros((1, 6), dtype=np.float32),
        },
        ["second"],
    )
    assert list(outputs) == ["second"]
    assert outputs["second"].shape == (1, 4)
    assert isinstance(receipt, ExecutionReceipt)
    assert receipt.as_dict()["provider"] is None
    assert receipt.backend == "opencv"
    assert runner.recorded[0]["left"].shape == (1, 3)
    assert runner.recorded[0]["right"].shape == (1, 6)


def test_missing_input_extra_input_and_unknown_output_are_rejected():
    runner = fake_runner()
    loaded = runner.load(descriptor())
    good = {
        "left": np.zeros((1, 3), dtype=np.float32),
        "right": np.zeros((1, 6), dtype=np.float32),
    }
    with pytest.raises(VisionError) as raised:
        validate_named_inputs(loaded, {"left": good["left"]})
    assert raised.value.code == "vision_input_invalid"
    assert raised.value.details["name"] == "right"

    with pytest.raises(VisionError) as raised:
        validate_named_inputs(loaded, {**good, "extra": good["left"]})
    assert raised.value.code == "vision_input_invalid"
    assert raised.value.details["name"] == "extra"

    with pytest.raises(VisionError) as raised:
        runner.infer(loaded, good, ["missing"])
    assert raised.value.code == "vision_input_invalid"
    assert raised.value.details["name"] == "missing"


def test_shape_and_dtype_mismatches_are_model_unsupported():
    loaded = fake_runner().load(descriptor())
    with pytest.raises(VisionError) as raised:
        validate_named_inputs(
            loaded,
            {
                "left": np.zeros((1, 3), dtype=np.float64),
                "right": np.zeros((1, 6), dtype=np.float32),
            },
        )
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["expectedDtype"] == "float32"
    assert raised.value.details["actualDtype"] == "float64"

    with pytest.raises(VisionError) as raised:
        validate_named_inputs(
            loaded,
            {
                "left": np.zeros((1, 3), dtype=np.float32),
                "right": np.zeros((1, 9), dtype=np.float32),
            },
        )
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["name"] == "right"
    assert raised.value.details["max"] == 8


def test_non_finite_values_are_rejected():
    runner = fake_runner()
    loaded = runner.load(descriptor())
    bad_input = {
        "left": np.array([[np.nan, 0.0, 0.0]], dtype=np.float32),
        "right": np.zeros((1, 6), dtype=np.float32),
    }
    with pytest.raises(VisionError) as raised:
        runner.infer(loaded, bad_input)
    assert raised.value.code == "vision_input_invalid"

    runner.outputs["first"] = np.array([[np.inf, 0.0]], dtype=np.float32)
    with pytest.raises(VisionError) as raised:
        runner.infer(
            loaded,
            {
                "left": np.zeros((1, 3), dtype=np.float32),
                "right": np.zeros((1, 6), dtype=np.float32),
            },
            ["first"],
        )
    assert raised.value.code == "vision_worker_failed"

    with pytest.raises(VisionError) as raised:
        validate_named_outputs(
            loaded,
            {"first": np.zeros((1, 2), dtype=np.float32)},
            ["first", "second"],
        )
    assert raised.value.code == "vision_worker_failed"
    assert raised.value.details["name"] == "second"


class SizedTensor:
    def __init__(self, size: int, dtype: str):
        self.size = size
        self.dtype = np.dtype(dtype)


@pytest.mark.parametrize(
    "outputs",
    [
        {"value": SizedTensor(MAX_OUTPUT_ELEMENTS, "float32")},
        {"a": SizedTensor(MAX_OUTPUT_ELEMENTS // 2, "float32"), "b": SizedTensor(MAX_OUTPUT_ELEMENTS // 2, "float32")},
        {"value": SizedTensor(MAX_OUTPUT_ELEMENTS, "uint8")},
    ],
)
def test_output_budget_exact_limits_are_allowed(outputs):
    stats = check_output_budget(outputs, task="embedding")
    assert stats["elements"] == MAX_OUTPUT_ELEMENTS


@pytest.mark.parametrize(
    ("outputs", "reason"),
    [
        ({"value": SizedTensor(MAX_OUTPUT_ELEMENTS + 1, "uint8")}, "elements"),
        ({"value": SizedTensor(MAX_OUTPUT_ELEMENTS + 1, "float32")}, "bytes"),
        ({"value": SizedTensor(MAX_OUTPUT_BYTES // 8 + 1, "int64")}, "bytes"),
        (
            {"a": SizedTensor(MAX_OUTPUT_ELEMENTS // 2 + 1, "uint8"), "b": SizedTensor(MAX_OUTPUT_ELEMENTS // 2, "uint8")},
            "elements",
        ),
    ],
)
def test_output_budget_over_limit_is_explicit(outputs, reason):
    with pytest.raises(VisionError) as raised:
        check_output_budget(outputs, task="embedding")
    error = raised.value
    assert error.code == "vision_output_too_large"
    assert error.stage == "vision"
    assert error.details["task"] == "embedding"
    assert error.details["limit"] == (
        MAX_OUTPUT_ELEMENTS if reason == "elements" else MAX_OUTPUT_BYTES
    )
    assert error.details[reason] > error.details["limit"]


def test_runtime_capabilities_and_loaded_model_shapes_are_plain_data():
    caps = capabilities()
    assert caps.backend == "opencv"
    assert caps.target == "cpu"
    assert caps.formats == ("onnx", "tflite")
    loaded = LoadedModel(
        handle={"opaque": True},
        inputs=(TensorInfo("a", "float32", ((1, 1), (3, 3))),),
        outputs=(TensorInfo("b", "float32", ((1, 1), (2, 2))),),
    )
    assert loaded.handle == {"opaque": True}
    assert loaded.inputs[0].shape == ((1, 1), (3, 3))
