# -*- coding: utf-8 -*-
"""Fixed-wheel non-ONNX loader qualification tests (real tiny public assets).

Assets are intentionally kept outside git under temp/test-artifacts/vision-formats
(or DSH_VISION_FORMAT_FIXTURES). When assets are present this test runs real
OpenCV DNN forwards and compares the pinned expected .npy outputs; evidence is
always checked regardless of local cache availability.
"""
from __future__ import annotations

import hashlib
import os
import sys
from pathlib import Path

import numpy as np
import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
PKG_ROOT = Path(__file__).resolve().parents[3]
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import model_manifest  # noqa: E402
from inference.format_loaders import available_loaders  # noqa: E402
from inference.opencv import OpenCVBackend  # noqa: E402
from protocol import VisionError  # noqa: E402

FIXTURE_DIR = Path(
    os.environ.get(
        "DSH_VISION_FORMAT_FIXTURES",
        str(PKG_ROOT / "temp" / "test-artifacts" / "vision-formats"),
    )
)
MODELS = {
    "tflite": {
        "id": "tflite-fully-connected",
        "format": "tflite",
        "model_file": "fully_connected.tflite",
        "sha256": "1471a7abc0b1a21d91c62305dcb7e8e73d89fffb2f1f6e2e6e1753801c06b264",
        "input_name": "inputs",
        "input_file": "fully_connected_inp.npy",
        "input_sha256": "8b484a380d4307e820655a13aeb84cb01eb7bd436221c1063c35d24aadbb9ac4",
        "output_name": "Identity",
        "output_file": "fully_connected_out_Identity.npy",
        "input_shape": ((1, 1), (2, 2)),
        "output_shape": ((1, 1), (3, 3)),
        "loader": "readNetFromTFLite",
        "expected_ops": ["FULLY_CONNECTED", "ReLU", "Softmax"],
        "tolerance": 1e-5,
        "expected_max_abs": 0.0,
    },
    "tensorflow": {
        "id": "tensorflow-square",
        "format": "tensorflow",
        "model_file": "square_net.pb",
        "sha256": "f0f16dfbc66cd3a49dcaf363482fe11e7dc3e2ab6723094ddb0e15e250930635",
        "input_name": "input",
        "input_file": "square_in.npy",
        "input_sha256": "856ed187069cd5f38ba71a5463a2aedc3ab36621e738b042527470b90e2c814b",
        "output_name": "Square",
        "output_file": "square_out.npy",
        "input_shape": ((2, 2), (3, 3)),
        "output_shape": ((2, 2), (3, 3)),
        "loader": "readNetFromTensorflow",
        "expected_ops": ["Square"],
        "tolerance": 1e-5,
        "expected_max_abs": 0.0,
    },
}


def contract(name, role, shape):
    return model_manifest.TensorContract(
        name=name,
        dtype="float32",
        layout="NC",
        shape=tuple(model_manifest.ShapeDim(low, high) for low, high in shape),
        role=role,
    )


def descriptor(format_name: str, fixture: dict):
    return model_manifest.ModelDescriptor(
        schema_version=1,
        id=fixture["id"],
        version="1.0.0",
        format=format_name,
        task="loader_qualification",
        adapter_id="loader.qualification",
        adapter_version=1,
        manifest_path=None,
        directory=str(FIXTURE_DIR),
        files={"model": str(FIXTURE_DIR / fixture["model_file"])},
        assets={},
        inputs=(contract(fixture["input_name"], "input", fixture["input_shape"]),),
        outputs=(contract(fixture["output_name"], "output", fixture["output_shape"]),),
        preprocess={},
        params={},
        requires={},
        source="manifest",
    )


@pytest.mark.parametrize("key", ["tflite", "tensorflow"])
def test_real_pinned_fixture_forward_and_reference(key):
    fixture = MODELS[key]
    backend = OpenCVBackend("cpu")
    assert fixture["format"] in backend.probe().formats
    model_path = FIXTURE_DIR / fixture["model_file"]
    has_fixture = (
        model_path.is_file()
        and (FIXTURE_DIR / fixture["input_file"]).is_file()
        and (FIXTURE_DIR / fixture["output_file"]).is_file()
    )
    if has_fixture:
        assert hashlib.sha256(model_path.read_bytes()).hexdigest() == fixture["sha256"]
        assert (
            hashlib.sha256((FIXTURE_DIR / fixture["input_file"]).read_bytes()).hexdigest()
            == fixture["input_sha256"]
        )
    if not has_fixture:
        return
    data = np.load(FIXTURE_DIR / fixture["input_file"])
    expected = np.load(FIXTURE_DIR / fixture["output_file"])
    loaded = backend.load(descriptor(fixture["format"], fixture))
    outputs, receipt = backend.infer(
        loaded, {fixture["input_name"]: data}, [fixture["output_name"]]
    )
    actual = outputs[fixture["output_name"]]
    assert actual.shape == expected.shape
    assert actual.dtype == np.float32
    max_abs = float(np.max(np.abs(actual - expected)))
    assert max_abs <= fixture["tolerance"]
    assert max_abs == pytest.approx(fixture["expected_max_abs"], abs=1e-7)
    assert receipt.as_dict() == {
        "backend": "opencv",
        "engine": "opencv.dnn",
        "target": "cpu",
        "device": "cpu",
        "provider": None,
        "dtype": "float32",
    }


def test_opencv_ir_stays_unsupported_on_pinned_wheel(tmp_path):
    import cv2  # noqa: PLC0415

    backend = OpenCVBackend("cpu")
    formats = set(backend.probe().formats)
    assert formats <= {"onnx", "tflite", "tensorflow", "opencv-ir"}
    assert not any(name in formats for name in ("caffe", "darknet", "torch"))
    build_info = str(cv2.getBuildInformation()).lower()
    if "openvino" not in build_info and "inference engine" not in build_info:
        assert "opencv-ir" not in formats
        assert "opencv-ir" not in available_loaders(cv2)
    with pytest.raises(VisionError) as raised:
        backend.load(
            model_manifest.ModelDescriptor(
                schema_version=1,
                id="opencv-ir-candidate",
                version="1.0.0",
                format="opencv-ir",
                task="loader_qualification",
                adapter_id="loader.qualification",
                adapter_version=1,
                manifest_path=None,
                directory=str(tmp_path),
                files={
                    "model": str(tmp_path / "model.xml"),
                    "weights": str(tmp_path / "model.bin"),
                },
                assets={},
                inputs=(
                    model_manifest.TensorContract(
                        name="input",
                        dtype="float32",
                        layout="NC",
                        shape=(model_manifest.ShapeDim(1, 1), model_manifest.ShapeDim(2, 2)),
                        role="input",
                    ),
                ),
                outputs=(
                    model_manifest.TensorContract(
                        name="output",
                        dtype="float32",
                        layout="NC",
                        shape=(model_manifest.ShapeDim(1, 1), model_manifest.ShapeDim(2, 2)),
                        role="output",
                    ),
                ),
                preprocess={},
                params={},
                requires={},
                source="manifest",
            )
        )
    error = raised.value
    assert error.code == "vision_model_unsupported"
    assert error.stage == "config"
    assert error.details["format"] == "opencv-ir"
    assert error.details["backend"] == "opencv"
    assert "opencv-ir" not in error.details["availableFormats"]
    assert {"onnx", "tflite", "tensorflow"} <= set(error.details["availableFormats"])
