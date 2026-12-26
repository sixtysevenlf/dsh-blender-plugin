# -*- coding: utf-8 -*-
"""BYO OpenCV execution profile tests (fake cv2 only; no real GPU claims)."""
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
from inference.opencv import OpenCVBackend  # noqa: E402
from protocol import VisionError  # noqa: E402

OPENCV = 3
CUDA = 5
CPU = 0
TARGET_CUDA = 6
ENGINE_AUTO = 3
ENGINE_CLASSIC = 1
ENGINE_NEW = 2
ENGINE_ORT = 4


def descriptor():
    dim = model_manifest.ShapeDim
    return model_manifest.ModelDescriptor(
        schema_version=1,
        id="identity",
        version="1.0.0",
        format="onnx",
        task="classification",
        adapter_id="classification.topk",
        adapter_version=1,
        manifest_path=None,
        directory=".",
        files={"model": "model.onnx"},
        assets={},
        inputs=(
            model_manifest.TensorContract(
                name="x", dtype="float32", layout="NC", shape=(dim(1, 1), dim(2, 2)), role="image"
            ),
        ),
        outputs=(
            model_manifest.TensorContract(
                name="y", dtype="float32", layout="NC", shape=(dim(1, 1), dim(2, 2)), role="logits"
            ),
        ),
        preprocess={},
        params={},
        requires={},
        source="manifest",
    )


class ProfileFakeNet:
    def __init__(self, path, engine=None):
        self.path = path
        self.engine = engine
        self.calls = []
        self.input_names = []
        self.feed = {}
        self.fail_forward = False

    def setPreferableBackend(self, value):
        self.calls.append(("backend", value))

    def setPreferableTarget(self, value):
        self.calls.append(("target", value))

    def setInputsNames(self, names):
        self.input_names = list(names)

    def setInput(self, blob, name=None):
        self.feed[name] = blob
        self.calls.append(("input", name, tuple(blob.shape)))

    def forward(self, names=None):
        self.calls.append(("forward", names))
        if self.fail_forward:
            raise RuntimeError("CUDA forward kernel failed")
        data = self.feed.get("x")
        if data is None:
            data = np.zeros((1, 2), dtype=np.float32)
        return (np.asarray(data).copy(),)


def install_byo_cv2(monkeypatch, *, version="5.0.0-byo", targets_by_backend=None):
    module = types.ModuleType("cv2")
    module.__version__ = version
    targets_map = (
        {OPENCV: [CPU], CUDA: [TARGET_CUDA]}
        if targets_by_backend is None
        else targets_by_backend
    )
    dnn = types.SimpleNamespace(
        DNN_BACKEND_OPENCV=OPENCV,
        DNN_BACKEND_CUDA=CUDA,
        DNN_TARGET_CPU=CPU,
        DNN_TARGET_CUDA=TARGET_CUDA,
        DNN_TARGET_OPENCL=1,
        ENGINE_AUTO=ENGINE_AUTO,
        ENGINE_CLASSIC=ENGINE_CLASSIC,
        ENGINE_NEW=ENGINE_NEW,
        ENGINE_ORT=ENGINE_ORT,
        getAvailableTargets=lambda backend: targets_map.get(backend, []),
    )
    created = []

    def read_net(path, engine=None):
        net = ProfileFakeNet(path, engine)
        created.append({"path": path, "engine": engine, "net": net})
        return net

    dnn.readNetFromONNX = read_net
    dnn.readNetFromTFLite = lambda path, engine=None: ProfileFakeNet(path, engine)
    module.dnn = dnn
    monkeypatch.setitem(sys.modules, "cv2", module)
    return module, created


def profile(**overrides):
    base = {
        "schemaVersion": 1,
        "kind": "opencv",
        "engine": "ENGINE_NEW",
        "backend": "DNN_BACKEND_CUDA",
        "target": "DNN_TARGET_CUDA",
    }
    base.update(overrides)
    return base


def test_default_wheel_is_cpu_only(monkeypatch):
    _module, created = install_byo_cv2(monkeypatch)
    backend = OpenCVBackend("cpu")
    caps = backend.probe()
    assert caps.target == "cpu"
    assert caps.backend == "opencv"
    assert caps.engine == "opencv.dnn"
    assert caps.package_version == "5.0.0-byo"
    loaded = backend.load(descriptor())
    net = loaded.handle["net"]
    assert ("backend", OPENCV) in net.calls
    assert ("target", CPU) in net.calls
    assert created[0]["engine"] is None
    outputs, receipt = backend.infer(
        loaded, {"x": np.array([[1.0, 2.0]], dtype=np.float32)}, ["y"]
    )
    assert np.allclose(outputs["y"], [[1.0, 2.0]])
    assert receipt.as_dict()["target"] == "cpu"
    assert receipt.as_dict()["device"] == "cpu"
    assert receipt.as_dict()["provider"] is None

    with pytest.raises(VisionError) as raised:
        OpenCVBackend(
            "cpu",
            profile=profile(backend="DNN_BACKEND_OPENCV", target="DNN_TARGET_CUDA"),
        )
    assert raised.value.code == "dnn_device_unavailable"
    assert created and len(created) == 1


def test_byo_profile_maps_explicit_engine_backend_target(monkeypatch):
    _module, created = install_byo_cv2(monkeypatch)
    backend = OpenCVBackend("cpu", profile=profile())
    caps = backend.probe()
    assert caps.backend == "opencv"
    assert caps.engine == "opencv.dnn"
    assert caps.package_version == "5.0.0-byo"
    assert caps.target == "cuda"
    loaded = backend.load(descriptor())
    assert created[0]["engine"] == ENGINE_NEW
    net = loaded.handle["net"]
    assert ("backend", CUDA) in net.calls
    assert ("target", TARGET_CUDA) in net.calls
    assert ("backend", OPENCV) not in net.calls
    assert loaded.metadata["packageVersion"] == "5.0.0-byo"
    assert loaded.metadata["profile"]["engine"] == "ENGINE_NEW"
    assert loaded.metadata["profile"]["backend"] == "DNN_BACKEND_CUDA"
    assert loaded.metadata["profile"]["target"] == "DNN_TARGET_CUDA"

    outputs, receipt = backend.infer(
        loaded, {"x": np.array([[3.0, 4.0]], dtype=np.float32)}, ["y"]
    )
    assert np.allclose(outputs["y"], [[3.0, 4.0]])
    assert receipt.as_dict() == {
        "backend": "opencv",
        "engine": "opencv.dnn",
        "target": "cuda",
        "device": "cuda",
        "provider": None,
        "dtype": "float32",
    }


def test_short_profile_names_map_to_the_same_enums(monkeypatch):
    _module, created = install_byo_cv2(monkeypatch)
    backend = OpenCVBackend(
        "cpu",
        profile=profile(engine="new", backend="cuda", target="cuda"),
    )
    loaded = backend.load(descriptor())
    assert created[0]["engine"] == ENGINE_NEW
    assert ("backend", CUDA) in loaded.handle["net"].calls
    assert ("target", TARGET_CUDA) in loaded.handle["net"].calls
    assert backend.probe().target == "cuda"


def test_unknown_or_unreported_names_fail_without_loading(monkeypatch):
    _module, created = install_byo_cv2(monkeypatch)
    with pytest.raises(VisionError) as raised:
        OpenCVBackend("cpu", profile=profile(backend="DNN_BACKEND_MYSTERY"))
    assert raised.value.code == "dnn_device_unavailable"
    assert raised.value.stage == "config"
    assert raised.value.details["value"] == "DNN_BACKEND_MYSTERY"
    assert created == []

    with pytest.raises(VisionError) as raised:
        OpenCVBackend("cpu", profile=profile(target="DNN_TARGET_OPENCL"))
    assert raised.value.code == "dnn_device_unavailable"
    assert raised.value.stage == "config"
    assert raised.value.details["value"] == "DNN_TARGET_OPENCL"
    assert raised.value.details["availableTargets"] == ["cuda"]
    assert created == []

    with pytest.raises(VisionError) as raised:
        OpenCVBackend("cpu", profile=profile(engine="ENGINE_MYSTERY"))
    assert raised.value.code == "dnn_device_unavailable"
    assert raised.value.details["value"] == "ENGINE_MYSTERY"
    assert created == []


def test_forward_failure_on_explicit_target_does_not_fall_back_to_cpu(monkeypatch):
    _module, created = install_byo_cv2(monkeypatch)
    backend = OpenCVBackend("cpu", profile=profile())
    loaded = backend.load(descriptor())
    net = loaded.handle["net"]
    net.fail_forward = True
    with pytest.raises(VisionError) as raised:
        backend.infer(loaded, {"x": np.zeros((1, 2), dtype=np.float32)}, ["y"])
    error = raised.value
    assert error.code == "vision_model_unsupported"
    assert error.stage == "config"
    assert error.details["target"] == "cuda"
    assert error.details["backend"] == "opencv"
    net_calls = net.calls
    assert ("backend", CUDA) in net_calls
    assert ("target", TARGET_CUDA) in net_calls
    assert ("backend", OPENCV) not in net_calls
    assert ("target", CPU) not in net_calls
    assert len(created) == 1


@pytest.mark.parametrize(
    "bad",
    [
        {"schemaVersion": 2},
        {"kind": "onnxruntime"},
        {"engine": ""},
        {"target": "x" * 129},
        {"extra": True},
        {"target": None},
        {"kind": "opencv", "schemaVersion": 1, "engine": "new", "backend": "cuda"},
    ],
)
def test_malformed_profile_is_dnn_config_invalid(monkeypatch, bad):
    _module, _created = install_byo_cv2(monkeypatch)
    with pytest.raises(VisionError) as raised:
        OpenCVBackend("cpu", profile=bad)
    assert raised.value.code == "dnn_config_invalid"
    assert raised.value.stage == "config"
