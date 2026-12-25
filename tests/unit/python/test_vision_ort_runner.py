# -*- coding: utf-8 -*-
"""ORT runner contract tests using fake sessions (no real GPU/ORT install)."""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import model_manifest  # noqa: E402
from inference.base import LoadedModel  # noqa: E402
from inference.onnxruntime import OnnxRuntimeBackend  # noqa: E402
from inference.ort_session import OnnxRuntimeRunner  # noqa: E402
from protocol import VisionError  # noqa: E402

CPU = "CPUExecutionProvider"
CUDA = "CUDAExecutionProvider"


def contract(name, role, shape, dtype="float32", layout="NC"):
    return model_manifest.TensorContract(
        name=name,
        dtype=dtype,
        layout=layout,
        shape=tuple(model_manifest.ShapeDim(low, high) for low, high in shape),
        role=role,
    )


def descriptor(tmp_path, *, fmt="onnx", inputs=None, outputs=None):
    model = tmp_path / "model.onnx"
    if not model.exists():
        model.write_bytes(b"fake-onnx")
    return model_manifest.ModelDescriptor(
        schema_version=1,
        id="ort-two-io",
        version="1.0.0",
        format=fmt,
        task="classification",
        adapter_id="classification.topk",
        adapter_version=1,
        manifest_path=None,
        directory=str(tmp_path),
        files={"model": str(model)},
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


class NodeArg:
    def __init__(self, name, shape, type_name="tensor(float)"):
        self.name = name
        self.shape = list(shape)
        self.type = type_name


class FakeSession:
    def __init__(
        self,
        path,
        *,
        inputs,
        outputs,
        providers,
        provider_options,
        sess_options,
        actual_providers,
        fail_run=False,
    ):
        self.path = path
        self.inputs = [NodeArg(**item) if isinstance(item, dict) else item for item in inputs]
        self.outputs = [NodeArg(**item) if isinstance(item, dict) else item for item in outputs]
        self.providers = providers
        self.provider_options = provider_options
        self.sess_options = sess_options
        self._actual_providers = actual_providers
        self.fail_run = fail_run
        self.run_calls = []
        self.closed = 0

    def get_inputs(self):
        return list(self.inputs)

    def get_outputs(self):
        return list(self.outputs)

    def get_providers(self):
        return list(self._actual_providers)

    def run(self, names, feed):
        self.run_calls.append((list(names), {key: np.array(value, copy=True) for key, value in feed.items()}))
        if self.fail_run:
            raise RuntimeError("ORT kernel execution failed")
        left = feed.get("left", np.ones((1, 3), dtype=np.float32))
        right = feed.get("right", np.ones((1, 5), dtype=np.float32))
        values = {
            "first": np.asarray(left[:, :2], dtype=np.float32),
            "second": np.asarray(right[:, :4], dtype=np.float32),
        }
        return [values[name] for name in names]

    def close(self):
        self.closed += 1


class FakeOrtFactory:
    def __init__(
        self,
        providers,
        *,
        version="1.30.0-fake",
        inputs=None,
        outputs=None,
        actual_providers_for=None,
        fail_providers=(),
        fail_cpu=False,
        fail_run=False,
        strict_slots=False,
        session_options=None,
    ):
        self.providers = list(providers)
        self.version = version
        self.inputs = inputs or [
            {"name": "left", "shape": [1, 3]},
            {"name": "right", "shape": [1, 6]},
        ]
        self.outputs = outputs or [
            {"name": "first", "shape": [1, 2]},
            {"name": "second", "shape": [1, 4]},
        ]
        self.actual_providers_for = actual_providers_for or {}
        self.fail_providers = set(fail_providers)
        self.fail_cpu = fail_cpu
        self.fail_run = fail_run
        self.strict_slots = strict_slots
        self.session_options = session_options
        self.sessions = []
        self.session_calls = []
        self.options_instances = []

    def module(self):
        import types

        factory = self

        if self.strict_slots:

            class SessionOptions:
                __slots__ = ()

        else:

            class SessionOptions:
                def __init__(self):
                    self.disable_fallback = False

        def make_options():
            options = SessionOptions()
            factory.options_instances.append(options)
            return options

        def make_session(path, **kwargs):
            factory.session_calls.append(
                {
                    "path": path,
                    "providers": kwargs.get("providers"),
                    "provider_options": kwargs.get("provider_options"),
                    "sess_options": kwargs.get("sess_options"),
                    "has_sess_options": "sess_options" in kwargs,
                }
            )
            providers = list(kwargs.get("providers") or [])
            primary = providers[0] if providers else CPU
            if primary in factory.fail_providers or (primary == CPU and factory.fail_cpu):
                raise RuntimeError(primary + " registration failed")
            actual = list(
                factory.actual_providers_for.get(
                    primary,
                    [primary] if primary == CPU else [primary, CPU],
                )
            )
            session = FakeSession(
                path,
                inputs=factory.inputs,
                outputs=factory.outputs,
                providers=kwargs.get("providers"),
                provider_options=kwargs.get("provider_options"),
                sess_options=kwargs.get("sess_options"),
                actual_providers=actual,
                fail_run=factory.fail_run,
            )
            factory.sessions.append(session)
            return session

        module = types.ModuleType("onnxruntime")
        module.__version__ = self.version
        module.__file__ = "C:/fake/onnxruntime/__init__.py"
        module.get_available_providers = lambda: list(self.providers)
        module.SessionOptions = make_options
        module.InferenceSession = make_session
        return module


def test_named_multi_io_and_receipt(tmp_path):
    fake = FakeOrtFactory([CPU])
    runner = OnnxRuntimeRunner("cpu", ort=fake.module())
    loaded = runner.load(descriptor(tmp_path))
    assert isinstance(loaded, LoadedModel)
    assert [item.name for item in loaded.inputs] == ["left", "right"]
    assert loaded.inputs[0].dtype == "float32"
    assert loaded.inputs[0].shape == ((1, 1), (3, 3))
    assert [item.name for item in loaded.outputs] == ["first", "second"]
    assert loaded.metadata["packageVersion"] == "1.30.0-fake"
    assert loaded.metadata["provider"] == CPU
    assert loaded.metadata["strictLimitations"] == []
    assert fake.session_calls[0]["providers"] == [CPU]
    assert fake.session_calls[0]["has_sess_options"] is True
    assert fake.options_instances[0].disable_fallback is True

    left = np.arange(3, dtype=np.float32).reshape(1, 3)
    right = np.arange(5, dtype=np.float32).reshape(1, 5)
    outputs, receipt = runner.infer(loaded, {"right": right, "left": left}, ["second"])
    assert list(outputs) == ["second"]
    assert outputs["second"].shape == (1, 4)
    assert np.array_equal(outputs["second"], right[:, :4])
    session = fake.sessions[0]
    assert session.run_calls[0][0] == ["second"]
    assert np.array_equal(session.run_calls[0][1]["left"], left)
    assert np.array_equal(session.run_calls[0][1]["right"], right)
    assert receipt.as_dict() == {
        "backend": "onnxruntime",
        "engine": "onnxruntime",
        "target": None,
        "device": "cpu",
        "provider": CPU,
        "dtype": "float32",
    }

    all_outputs, _ = runner.infer(loaded, {"left": left, "right": right})
    assert list(all_outputs) == ["first", "second"]


def test_manifest_and_session_dtype_shape_name_mismatch_are_rejected(tmp_path):
    fake = FakeOrtFactory([CPU])
    runner = OnnxRuntimeRunner("cpu", ort=fake.module())
    bad_manifest_dtype = descriptor(
        tmp_path,
        inputs=(contract("left", "image", ((1, 1), (3, 3)), dtype="float16"),),
        outputs=(contract("first", "logits", ((1, 1), (2, 2))),),
    )
    with pytest.raises(VisionError) as raised:
        runner.load(bad_manifest_dtype)
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["dtype"] == "float16"
    assert fake.session_calls == []

    fake_float16 = FakeOrtFactory(
        [CPU],
        inputs=[{"name": "left", "shape": [1, 3], "type_name": "tensor(float16)"}],
        outputs=[{"name": "first", "shape": [1, 2]}],
    )
    runner2 = OnnxRuntimeRunner("cpu", ort=fake_float16.module())
    with pytest.raises(VisionError) as raised:
        runner2.load(
            descriptor(
                tmp_path,
                inputs=(contract("left", "image", ((1, 1), (3, 3))),),
                outputs=(contract("first", "logits", ((1, 1), (2, 2))),),
            )
        )
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["actualDtype"] == "float16"
    assert fake_float16.sessions[0].closed == 1

    fake_missing = FakeOrtFactory(
        [CPU],
        inputs=[{"name": "left", "shape": [1, 3]}],
        outputs=[{"name": "first", "shape": [1, 2]}],
    )
    runner3 = OnnxRuntimeRunner("cpu", ort=fake_missing.module())
    with pytest.raises(VisionError) as raised:
        runner3.load(
            descriptor(
                tmp_path,
                inputs=(
                    contract("left", "image", ((1, 1), (3, 3))),
                    contract("right", "aux", ((1, 1), (5, 8))),
                ),
                outputs=(contract("first", "logits", ((1, 1), (2, 2))),),
            )
        )
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["name"] == "right"

    fake_range = FakeOrtFactory(
        [CPU],
        inputs=[{"name": "left", "shape": [1, 9]}],
        outputs=[{"name": "first", "shape": [1, 2]}],
    )
    runner4 = OnnxRuntimeRunner("cpu", ort=fake_range.module())
    with pytest.raises(VisionError) as raised:
        runner4.load(
            descriptor(
                tmp_path,
                inputs=(contract("left", "image", ((1, 1), (3, 3))),),
                outputs=(contract("first", "logits", ((1, 1), (2, 2))),),
            )
        )
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["name"] == "left"
    assert raised.value.details["actualShape"] == [1, 9]

    with pytest.raises(VisionError) as raised:
        runner.load(
            descriptor(
                tmp_path,
                fmt="tflite",
                inputs=(contract("left", "image", ((1, 1), (3, 3))),),
                outputs=(contract("first", "logits", ((1, 1), (2, 2))),),
            )
        )
    assert raised.value.code == "vision_model_unsupported"
    assert raised.value.details["format"] == "tflite"


def test_options_pass_through_and_strict_flag(tmp_path):
    fake = FakeOrtFactory([CUDA, CPU])
    runner = OnnxRuntimeRunner(
        "gpu",
        ort=fake.module(),
        provider=CUDA,
        options={"device_id": 0, "cudnn_conv_algo_search": "HEURISTIC"},
    )
    loaded = runner.load(descriptor(tmp_path))
    call = fake.session_calls[0]
    assert call["providers"] == [CUDA]
    assert call["provider_options"] == [
        {"device_id": 0, "cudnn_conv_algo_search": "HEURISTIC"}
    ]
    assert fake.options_instances[0].disable_fallback is True
    assert loaded.metadata["provider"] == CUDA
    assert loaded.metadata["providerOptionsKeys"] == ["cudnn_conv_algo_search", "device_id"]
    assert "HEURISTIC" not in repr(loaded.metadata)
    outputs, receipt = runner.infer(
        loaded,
        {
            "left": np.ones((1, 3), dtype=np.float32),
            "right": np.ones((1, 5), dtype=np.float32),
        },
        ["first"],
    )
    assert outputs["first"].shape == (1, 2)
    assert receipt.as_dict() == {
        "backend": "onnxruntime",
        "engine": "onnxruntime",
        "target": None,
        "device": "gpu",
        "provider": CUDA,
        "dtype": "float32",
    }


def test_explicit_gpu_failure_and_silent_provider_fallback_fail_explicitly(tmp_path):
    fake = FakeOrtFactory(
        [CUDA, CPU],
        fail_providers={CUDA},
    )
    runner = OnnxRuntimeRunner("gpu", ort=fake.module())
    with pytest.raises(VisionError) as raised:
        runner.load(descriptor(tmp_path))
    error = raised.value
    assert error.code == "dnn_device_unavailable"
    assert error.stage == "config"
    assert error.details["provider"] == CUDA
    assert len(fake.session_calls) == 1
    assert fake.session_calls[0]["providers"] == [CUDA]

    fake_actual = FakeOrtFactory(
        [CUDA, CPU],
        actual_providers_for={"CustomExecutionProvider": [CPU]},
    )
    runner2 = OnnxRuntimeRunner(
        "gpu",
        ort=fake_actual.module(),
        provider="CustomExecutionProvider",
    )
    with pytest.raises(VisionError) as raised:
        runner2.load(descriptor(tmp_path))
    error = raised.value
    assert error.code == "dnn_device_unavailable"
    assert error.details["provider"] == "CustomExecutionProvider"
    assert error.details["actualProviders"] == [CPU]
    assert len(fake_actual.session_calls) == 1
    assert fake_actual.session_calls[0]["providers"] == ["CustomExecutionProvider"]

    fake_old = FakeOrtFactory([CPU], strict_slots=True)
    runner3 = OnnxRuntimeRunner("cpu", ort=fake_old.module())
    loaded = runner3.load(descriptor(tmp_path))
    assert loaded.metadata["strictLimitations"] == ["disable_fallback"]
    assert loaded.metadata["provider"] == CPU


def test_auto_is_the_only_mode_that_can_fall_back_with_reason(tmp_path):
    fake = FakeOrtFactory([CUDA, CPU], fail_providers={CUDA})
    runner = OnnxRuntimeRunner("auto", ort=fake.module())
    loaded = runner.load(descriptor(tmp_path))
    assert len(fake.session_calls) == 2
    assert fake.session_calls[0]["providers"] == [CUDA]
    assert fake.session_calls[1]["providers"] == [CPU]
    assert loaded.metadata["provider"] == CPU
    assert loaded.metadata["fallbackReason"]
    assert "auto" in loaded.metadata["fallbackReason"]
    outputs, receipt = runner.infer(
        loaded,
        {
            "left": np.ones((1, 3), dtype=np.float32),
            "right": np.ones((1, 5), dtype=np.float32),
        },
        ["first"],
    )
    assert outputs["first"].shape == (1, 2)
    assert receipt.provider == CPU
    assert receipt.target is None
    assert receipt.engine == "onnxruntime"

    explicit_fake = FakeOrtFactory([CUDA, CPU], fail_providers={CUDA})
    explicit_runner = OnnxRuntimeRunner(
        "auto", ort=explicit_fake.module(), provider=CUDA
    )
    with pytest.raises(VisionError) as raised:
        explicit_runner.load(descriptor(tmp_path))
    assert raised.value.code == "dnn_device_unavailable"
    assert len(explicit_fake.session_calls) == 1

    cpu_only = FakeOrtFactory([CPU])
    cpu_runner = OnnxRuntimeRunner("auto", ort=cpu_only.module())
    cpu_loaded = cpu_runner.load(descriptor(tmp_path))
    assert cpu_loaded.metadata["provider"] == CPU
    assert cpu_loaded.metadata["fallbackReason"]


def test_close_releases_session_and_blocks_further_infer(tmp_path):
    fake = FakeOrtFactory([CPU])
    runner = OnnxRuntimeRunner("cpu", ort=fake.module())
    loaded = runner.load(descriptor(tmp_path))
    assert runner.open_model_count == 1
    session = fake.sessions[0]
    runner.close(loaded)
    assert session.closed == 1
    assert loaded.closed is True
    assert runner.open_model_count == 0
    runner.close(loaded)
    assert session.closed == 1
    with pytest.raises(VisionError) as raised:
        runner.infer(
            loaded,
            {
                "left": np.ones((1, 3), dtype=np.float32),
                "right": np.ones((1, 5), dtype=np.float32),
            },
            ["first"],
        )
    assert raised.value.code == "vision_worker_failed"
    second = runner.load(descriptor(tmp_path))
    assert runner.open_model_count == 1
    runner.close()
    assert runner.open_model_count == 0
    assert fake.sessions[1].closed == 1
    assert second.closed is True


def test_ort_run_failure_is_structured(tmp_path):
    fake = FakeOrtFactory([CPU], fail_run=True)
    runner = OnnxRuntimeRunner("cpu", ort=fake.module())
    loaded = runner.load(descriptor(tmp_path))
    with pytest.raises(VisionError) as raised:
        runner.infer(
            loaded,
            {
                "left": np.ones((1, 3), dtype=np.float32),
                "right": np.ones((1, 5), dtype=np.float32),
            },
            ["first"],
        )
    assert raised.value.code == "vision_worker_failed"
    assert raised.value.stage == "vision"
    assert raised.value.details["provider"] == CPU


def test_onnxruntime_backend_descriptor_path_delegates_to_runner(tmp_path, monkeypatch):
    fake = FakeOrtFactory([CPU])
    monkeypatch.setitem(sys.modules, "onnxruntime", fake.module())
    backend = OnnxRuntimeBackend("cpu")
    loaded = backend.load(descriptor(tmp_path))
    assert isinstance(loaded, LoadedModel)
    outputs, receipt = backend.infer(
        loaded,
        {
            "left": np.ones((1, 3), dtype=np.float32),
            "right": np.ones((1, 5), dtype=np.float32),
        },
        ["first"],
    )
    assert outputs["first"].shape == (1, 2)
    assert receipt.engine == "onnxruntime"
    assert receipt.provider == CPU
    assert receipt.target is None
    backend.close(loaded)
    assert loaded.closed is True


def test_default_opencv_path_does_not_import_onnxruntime():
    code = (
        "import sys\n"
        f"sys.path.insert(0, {str(WORKER)!r})\n"
        "from inference.opencv import OpenCVBackend\n"
        "backend = OpenCVBackend('cpu')\n"
        "caps = backend.probe()\n"
        "assert caps.backend == 'opencv'\n"
        "assert 'onnxruntime' not in sys.modules, sorted(k for k in sys.modules if 'onnx' in k.lower())\n"
        "print('OK')\n"
    )
    env = dict(os.environ)
    env.pop("PYTHONPATH", None)
    result = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        timeout=30,
        env=env,
    )
    assert result.returncode == 0, result.stderr
    assert "OK" in result.stdout
