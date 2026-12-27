# -*- coding: utf-8 -*-
"""Contract tests for the OpenCV DNN format loader table and named-I/O runner."""
from __future__ import annotations

import sys
import types
from pathlib import Path

import numpy as np
import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import model_manifest  # noqa: E402
from inference.base import ExecutionReceipt, LoadedModel  # noqa: E402
from inference.format_loaders import LOADERS, available_loaders  # noqa: E402
from inference.opencv import OpenCVBackend  # noqa: E402
from protocol import VisionError  # noqa: E402


def contract(name, role, shape, dtype="float32", layout="NC"):
    return model_manifest.TensorContract(
        name=name,
        dtype=dtype,
        layout=layout,
        shape=tuple(model_manifest.ShapeDim(low, high) for low, high in shape),
        role=role,
    )


def descriptor(
    *,
    fmt="onnx",
    inputs=None,
    outputs=None,
    files=None,
) -> model_manifest.ModelDescriptor:
    return model_manifest.ModelDescriptor(
        schema_version=1,
        id="two-input-model",
        version="1.0.0",
        format=fmt,
        task="classification",
        adapter_id="classification.topk",
        adapter_version=1,
        manifest_path=None,
        directory=".",
        files=files or {"model": "model.onnx"},
        assets={},
        inputs=tuple(
            inputs
            or (
                contract("left", "image", ((1, 1), (3, 3))),
                contract("right", "aux", ((1, 1), (5, 8))),
            )
        ),
        outputs=tuple(
            outputs
            or (
                contract("first", "logits", ((1, 1), (2, 2))),
                contract("second", "aux", ((1, 1), (4, 4))),
            )
        ),
        preprocess={},
        params={},
        requires={},
        source="manifest",
    )


class NamedFakeNet:
    def __init__(self, path):
        self.path = path
        self.calls = []
        self.input_names = []
        self.feed = {}
        self.outputs = {
            "first": np.ones((1, 2), dtype=np.float32),
            "second": np.full((1, 4), 2.0, dtype=np.float32),
            "y": np.zeros((1, 2), dtype=np.float32),
        }
        self.raise_shape = None

    def setPreferableBackend(self, value):
        self.calls.append(("backend", value))

    def setPreferableTarget(self, value):
        self.calls.append(("target", value))

    def setInputsNames(self, names):
        self.input_names = list(names)
        self.calls.append(("inputsNames", list(names)))

    def setInput(self, blob, name=None):
        self.feed[name] = blob
        self.calls.append(("input", name, tuple(blob.shape)))

    def getUnconnectedOutLayersNames(self):
        return ["first", "second"]

    def forward(self, names=None):
        self.calls.append(("forward", names))
        if names is None:
            names = list(self.outputs)
        if isinstance(names, str):
            names = [names]
        selected = []
        for name in names:
            tensor = self.outputs[name]
            if self.raise_shape is not None and name == self.raise_shape[0]:
                tensor = tensor.T
            selected.append(tensor)
        return tuple(selected)


class LegacyFakeNet:
    def __init__(self):
        self.calls = []
        self.forward_result = np.zeros((1, 4, 2), dtype=np.float32)

    def setPreferableBackend(self, value):
        self.calls.append(("backend", value))

    def setPreferableTarget(self, value):
        self.calls.append(("target", value))

    def setInput(self, blob):
        self.calls.append(("input", blob.shape))

    def forward(self):
        self.calls.append(("forward", None))
        return self.forward_result


def install_fake_cv2(monkeypatch, *, loaders=("ONNX", "TFLite"), version="5.0.0-fake", net_factory=NamedFakeNet):
    module = types.ModuleType("cv2")
    module.__version__ = version
    created = []
    dnn = types.SimpleNamespace(
        DNN_BACKEND_OPENCV=0,
        DNN_TARGET_CPU=1,
        getAvailableTargets=lambda _backend: [0],
    )
    for suffix in loaders:
        name = "readNetFrom" + suffix
        fn_name = "readNetFromTFLite" if suffix == "TFLite" else name

        def make(_path_or_data, *args, _fn=fn_name, **kwargs):
            net = net_factory(_path_or_data)
            created.append((_fn, _path_or_data, args, kwargs))
            return net

        setattr(dnn, fn_name, make)
    module.dnn = dnn
    monkeypatch.setitem(sys.modules, "cv2", module)
    return module, created


def test_loader_table_and_capability_probe(monkeypatch):
    module, _created = install_fake_cv2(monkeypatch)
    assert {"onnx", "tflite", "tensorflow", "opencv-ir"} <= set(LOADERS)
    assert set(available_loaders(module)) == {"onnx", "tflite"}
    backend = OpenCVBackend("cpu")
    caps = backend.probe()
    assert caps.backend == "opencv"
    assert caps.engine == "opencv.dnn"
    assert caps.package == "opencv-python-headless"
    assert caps.package_version == "5.0.0-fake"
    assert caps.target == "cpu"
    assert caps.formats == ("onnx", "tflite")
    assert caps.providers == ()


def test_named_multi_io_binds_by_name_and_selects_outputs(monkeypatch):
    _module, created = install_fake_cv2(monkeypatch)
    backend = OpenCVBackend("cpu")
    loaded = backend.load(descriptor())
    assert isinstance(loaded, LoadedModel)
    assert [item.name for item in loaded.inputs] == ["left", "right"]
    assert loaded.inputs[0].shape == ((1, 1), (3, 3))
    net = loaded.handle["net"]
    assert net.input_names == ["left", "right"]
    assert created[0][0] == "readNetFromONNX"
    assert created[0][1] == "model.onnx"

    left = np.arange(3, dtype=np.float32).reshape(1, 3)
    right = np.arange(5, dtype=np.float32).reshape(1, 5)
    outputs, receipt = backend.infer(loaded, {"right": right, "left": left}, ["second"])
    assert list(outputs) == ["second"]
    assert outputs["second"].shape == (1, 4)
    assert np.all(outputs["second"] == 2.0)
    assert np.array_equal(net.feed["left"], left)
    assert np.array_equal(net.feed["right"], right)
    assert ("forward", ["second"]) in net.calls
    assert isinstance(receipt, ExecutionReceipt)
    assert receipt.as_dict() == {
        "backend": "opencv",
        "engine": "opencv.dnn",
        "target": "cpu",
        "device": "cpu",
        "provider": None,
        "dtype": "float32",
    }

    all_outputs, _receipt = backend.infer(loaded, {"left": left, "right": right})
    assert list(all_outputs) == ["first", "second"]


def test_missing_loader_is_explicit_unsupported(monkeypatch):
    _module, created = install_fake_cv2(monkeypatch, loaders=("ONNX",))
    backend = OpenCVBackend("cpu")
    with pytest.raises(VisionError) as raised:
        backend.load(descriptor(fmt="tflite", files={"model": "model.tflite"}))
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.stage == "config"
    assert raised.value.details["format"] == "tflite"
    assert raised.value.details["availableFormats"] == ["onnx"]
    assert created == []


def test_non_float32_baseline_is_rejected_before_loading(monkeypatch):
    _module, created = install_fake_cv2(monkeypatch)
    backend = OpenCVBackend("cpu")
    bad_input = descriptor(
        inputs=(contract("left", "image", ((1, 1), (3, 3)), dtype="float16"),)
    )
    with pytest.raises(VisionError) as raised:
        backend.load(bad_input)
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["dtype"] == "float16"
    assert created == []

    bad_output = descriptor(
        outputs=(contract("first", "logits", ((1, 1), (2, 2)), dtype="int32"),)
    )
    with pytest.raises(VisionError) as raised:
        backend.load(bad_output)
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["dtype"] == "int32"
    assert created == []


def test_shape_dtype_and_layout_are_not_guessed(monkeypatch):
    _module, _created = install_fake_cv2(monkeypatch)
    backend = OpenCVBackend("cpu")
    loaded = backend.load(descriptor())
    left = np.zeros((1, 3), dtype=np.float32)
    right = np.zeros((1, 7), dtype=np.float32)
    with pytest.raises(VisionError) as raised:
        backend.infer(loaded, {"left": left, "right": np.zeros((1, 9), dtype=np.float32)})
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["name"] == "right"

    with pytest.raises(VisionError) as raised:
        backend.infer(loaded, {"left": left.astype(np.float64), "right": right})
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["name"] == "left"

    loaded.handle["net"].raise_shape = ("first",)
    with pytest.raises(VisionError) as raised:
        backend.infer(loaded, {"left": left, "right": right}, ["first"])
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["name"] == "first"


def test_legacy_load_and_infer_contract_is_unchanged(monkeypatch):
    _module, created = install_fake_cv2(monkeypatch, net_factory=lambda _path: LegacyFakeNet())
    backend = OpenCVBackend("cpu")
    handle = backend.load("model.onnx", (640, 640))
    assert handle["inputSize"] == (640, 640)
    blob = np.zeros((1, 3, 640, 640), dtype=np.float32)
    outputs = backend.infer(handle, blob)
    assert isinstance(outputs, list)
    assert outputs[0].shape == (1, 4, 2)
    assert ("backend", 0) in handle["net"].calls
    assert ("target", 1) in handle["net"].calls
    assert ("input", (1, 3, 640, 640)) in handle["net"].calls
    assert created[0][0] == "readNetFromONNX"


def _varint(value: int) -> bytes:
    out = b""
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out += bytes([byte | 0x80])
        else:
            return out + bytes([byte])


def _field(number: int, payload: bytes) -> bytes:
    return _varint((number << 3) | 2) + _varint(len(payload)) + payload


def _varint_field(number: int, value: int) -> bytes:
    return _varint((number << 3) | 0) + _varint(value)


def _value_info(name: str, dims: list[int]) -> bytes:
    shape = b"".join(_field(1, _varint_field(1, dim)) for dim in dims)
    tensor = _varint_field(1, 1) + _field(2, shape)
    return _field(1, name.encode()) + _field(2, _field(1, tensor))


def tiny_identity_onnx() -> bytes:
    node = _field(1, b"x") + _field(2, b"y") + _field(4, b"Identity")
    graph = (
        _field(1, node)
        + _field(2, b"g")
        + _field(11, _value_info("x", [1, 2]))
        + _field(12, _value_info("y", [1, 2]))
    )
    opset = _varint_field(2, 13)
    return _varint_field(1, 7) + _field(8, opset) + _field(7, graph)


def test_real_cv2_probe_and_basic_named_forward(tmp_path):
    import cv2  # noqa: PLC0415

    model = tmp_path / "identity.onnx"
    model.write_bytes(tiny_identity_onnx())
    backend = OpenCVBackend("cpu")
    caps = backend.probe()
    assert caps.package_version == cv2.__version__
    assert "onnx" in caps.formats
    loaded = backend.load(
        descriptor(
            inputs=(contract("x", "image", ((1, 1), (2, 2)), layout="NC"),),
            outputs=(contract("y", "logits", ((1, 1), (2, 2)), layout="NC"),),
            files={"model": str(model)},
        )
    )
    data = np.array([[3.0, 4.0]], dtype=np.float32)
    outputs, receipt = backend.infer(loaded, {"x": data}, ["y"])
    assert np.allclose(outputs["y"], data)
    assert receipt.backend == "opencv"
    assert receipt.provider is None
