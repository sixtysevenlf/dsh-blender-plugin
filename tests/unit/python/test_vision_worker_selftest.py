# -*- coding: utf-8 -*-
"""RED tests for vision_selftest unified catalog/runtime integration (tasks 4.7/4.8)."""
from __future__ import annotations

import json
import sys
import types
from pathlib import Path

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import selftest  # noqa: E402
from inference.select import InferenceProxy  # noqa: E402
from protocol import VisionError  # noqa: E402


def write_manifest_model(root: Path, model_id: str = "m1") -> Path:
    models = root / "models"
    directory = models / model_id
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "model.onnx").write_bytes(b"fake-onnx")
    manifest = {
        "schemaVersion": 1,
        "id": model_id,
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "model.onnx"},
        "task": "classification",
        "adapter": {"id": "classification.topk", "version": 1},
        "io": {
            "inputs": [
                {"name": "input", "dtype": "float32", "layout": "NCHW", "shape": [1, 3, 4, 4], "role": "image"}
            ],
            "outputs": [
                {"name": "logits", "dtype": "float32", "layout": "NC", "shape": [1, 2], "role": "logits"}
            ],
        },
        "preprocess": {
            "resize": {"width": 4, "height": 4, "mode": "stretch"},
            "color": "rgb",
            "mean": [0, 0, 0],
            "std": [1, 1, 1],
            "layout": "NCHW",
            "dtype": "float32",
        },
    }
    (directory / "model.json").write_text(json.dumps(manifest), encoding="utf-8")
    return models


def write_legacy_model(root: Path, model_id: str = "legacy") -> Path:
    models = root / "models"
    models.mkdir(parents=True, exist_ok=True)
    (models / (model_id + ".onnx")).write_bytes(b"fake-legacy")
    (models / "models.yml").write_text(
        "%YAML:1.0\n---\n"
        + model_id
        + ":\n  model: "
        + model_id
        + ".onnx\n  width: 64\n  height: 64\n  postprocessing: yolov5\n",
        encoding="utf-8",
    )
    return models


class OpenCvInference:
    name = "opencv"

    def __init__(self) -> None:
        self.loaded = 0
        self.inferred = 0

    def available(self) -> bool:
        return True

    def ensure(self):
        return self

    def describe(self):
        return {
            "backend": "opencv",
            "device": "cpu",
            "deviceUsed": "cpu",
            "provider": None,
            "providers": [],
            "availableProviders": [],
            "available": True,
            "runtime": {
                "source": "default-opencv",
                "backend": "opencv",
                "engine": "opencv.dnn",
                "target": "cpu",
                "device": {"requested": "cpu", "used": "cpu"},
                "provider": None,
                "requestedProviders": [],
                "availableProviders": [],
                "evidenceStage": "configured",
                "verified": False,
                "ready": True,
            },
        }

    def load(self, *args, **kwargs):
        self.loaded += 1
        raise AssertionError("selftest must not load user models")

    def infer(self, *args, **kwargs):
        self.inferred += 1
        raise AssertionError("selftest must not run model forward")


def test_manifest_and_legacy_models_are_recognized_without_loading(tmp_path: Path) -> None:
    for kind, factory in (("manifest", write_manifest_model), ("legacy", write_legacy_model)):
        root = tmp_path / kind
        models = factory(root)
        inference = OpenCvInference()
        ctx = {
            "home": str(root),
            "models_dir": str(models),
            "config": {"model": "m1" if kind == "manifest" else "legacy", "backend": "opencv", "device": "cpu"},
            "inference": inference,
        }
        out = selftest.run({"dnn": True, "model": ctx["config"]["model"]}, ctx)
        dnn = next(item for item in out["checks"] if item["name"] == "dnn")
        assert dnn["status"] == "pass", (kind, dnn)
        assert dnn["backend"] == "opencv"
        assert dnn["provider"] is None
        assert dnn["target"] == "cpu"
        assert dnn["deviceRequested"] == "cpu"
        assert dnn["deviceUsed"] == "cpu"
        assert dnn["verification"] == {"scope": "selftest"}
        assert out["verification"]["scope"] == "selftest"
        assert inference.loaded == 0 and inference.inferred == 0


def test_disabled_or_empty_models_are_skipped(tmp_path: Path) -> None:
    models = tmp_path / "models"
    models.mkdir()
    off = selftest.run({"dnn": False}, {"models_dir": str(models), "inference": OpenCvInference()})
    dnn = next(item for item in off["checks"] if item["name"] == "dnn")
    assert dnn["status"] == "skipped"
    assert off["ok"] is True

    empty = selftest.run(
        {"dnn": True, "model": "m1"},
        {"models_dir": str(models), "inference": OpenCvInference()},
    )
    dnn = next(item for item in empty["checks"] if item["name"] == "dnn")
    assert dnn["status"] == "skipped"
    assert empty["ok"] is True


def test_ort_provider_must_be_real_and_non_empty_and_unavailable_runtime_fails(tmp_path: Path) -> None:
    models = write_manifest_model(tmp_path)
    fake_ort = types.ModuleType("onnxruntime")
    fake_ort.__version__ = "1.30.0-test"
    fake_ort.get_available_providers = lambda: ["CPUExecutionProvider"]
    called = {"session": 0}

    def no_session(*_args, **_kwargs):
        called["session"] += 1
        raise AssertionError("selftest must not create a session")

    fake_ort.InferenceSession = no_session
    config = {
        "model": "m1",
        "backend": "onnxruntime",
        "device": "cpu",
        "venv": str(tmp_path / "custom-venv"),
        "executionProfile": {
            "schemaVersion": 1,
            "kind": "ort-builtin",
            "provider": "CPUExecutionProvider",
        },
    }
    # Inject the fake onnxruntime module via select's import path by monkeypatching sys.modules.
    assert "onnxruntime" not in sys.modules or True
    sys.modules["onnxruntime"] = fake_ort
    try:
        inference = InferenceProxy(config)
        ctx = {
            "home": str(tmp_path),
            "models_dir": str(models),
            "config": config,
            "inference": inference,
        }
        out = selftest.run({"dnn": True, "model": "m1"}, ctx)
    finally:
        sys.modules.pop("onnxruntime", None)
    dnn = next(item for item in out["checks"] if item["name"] == "dnn")
    assert dnn["status"] == "pass", dnn
    assert dnn["backend"] == "onnxruntime"
    assert isinstance(dnn["provider"], str) and dnn["provider"]
    assert dnn["deviceUsed"] in ("cpu", "gpu")
    assert called["session"] == 0
    assert out["verification"]["scope"] == "selftest"

    class Unavailable:
        name = "onnxruntime"

        def describe(self):
            return {
                "backend": "onnxruntime",
                "device": "gpu",
                "available": False,
                "reason": "vision_runtime_not_ready",
                "fix": "install runtime",
                "runtime": {"ready": False, "reason": "vision_runtime_not_ready"},
            }

        def ensure(self):
            raise VisionError("vision_runtime_not_ready", "config", "managed runtime not ready")

    failed = selftest.run(
        {"dnn": True, "model": "m1"},
        {"home": str(tmp_path), "models_dir": str(models), "config": config, "inference": Unavailable()},
    )
    dnn = next(item for item in failed["checks"] if item["name"] == "dnn")
    assert dnn["status"] == "fail"
    assert dnn["code"] == "vision_runtime_not_ready"
    assert failed["ok"] is False
