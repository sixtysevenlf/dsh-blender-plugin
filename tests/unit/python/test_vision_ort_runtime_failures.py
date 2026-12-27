# -*- coding: utf-8 -*-
"""Behavioral tests for ORT native library preload, structured GPU errors and
native stdout/stderr protocol isolation (2.9 reopened)."""
from __future__ import annotations

import json
import os
import subprocess
import sys
import types
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
WORKER = ROOT / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import model_manifest  # noqa: E402
from inference import ort_native  # noqa: E402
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


def descriptor(tmp_path, *, model="fake.onnx"):
    model_path = tmp_path / model
    model_path.write_bytes(b"fake-onnx")
    return model_manifest.ModelDescriptor(
        schema_version=1,
        id="ort-native",
        version="1.0.0",
        format="onnx",
        task="classification",
        adapter_id="classification.topk",
        adapter_version=1,
        manifest_path=None,
        directory=str(tmp_path),
        files={"model": str(model_path)},
        assets={},
        inputs=(contract("input", "image", ((1, 1), (1, 3), (4, 4), (4, 4)), layout="NCHW"),),
        outputs=(contract("logits", "logits", ((1, 1), (2, 2))),),
        preprocess={},
        params={},
        requires={},
        source="manifest",
    )


def make_site_layout(site_packages: Path, layout: str) -> list[str]:
    (site_packages / "onnxruntime").mkdir(parents=True, exist_ok=True)
    (site_packages / "onnxruntime" / "__init__.py").write_text("# fake ort\n", encoding="utf-8")
    if layout == "windows":
        files = [
            "nvidia/cu13/bin/x86_64/cublasLt64_13.dll",
            "nvidia/cu13/bin/x86_64/cublas64_13.dll",
            "nvidia/cudnn/bin/cudnn64_9.dll",
        ]
    else:
        files = [
            "nvidia/cu13/lib/libcublasLt.so.13",
            "nvidia/cu13/lib/libcublas.so.13",
            "nvidia/cudnn/lib/libcudnn.so.9",
        ]
    for relative in files:
        target = site_packages / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"fake-lib")
    return files


class FakeRuntime:
    def __init__(
        self,
        site_packages: Path,
        *,
        providers=(CUDA, CPU),
        fail_providers=(),
        fail_message="CUDA provider initialization failed",
        session_output=b"",
        preload_output=b"",
        preload_error=None,
        actual_providers_for=None,
    ):
        self.site_packages = site_packages
        self.providers = list(providers)
        self.fail_providers = set(fail_providers)
        self.fail_message = fail_message
        self.session_output = session_output
        self.preload_output = preload_output
        self.preload_error = preload_error
        self.actual_providers_for = dict(actual_providers_for or {})
        self.events: list[str] = []
        self.preload_calls: list[dict] = []
        self.loaded_libraries: list[str] = []
        self.session_attempts: list[dict] = []
        self.run_calls: list[list[str]] = []
        self.closed = 0

    def module(self):
        runtime = self
        module = types.ModuleType("onnxruntime")
        module.__version__ = "1.30.0-fake"
        module.__file__ = str(self.site_packages / "onnxruntime" / "__init__.py")
        module.get_available_providers = lambda: list(runtime.providers)

        def preload_dlls(cuda=True, cudnn=True, msvc=True, directory=None):
            runtime.preload_calls.append(
                {"cuda": cuda, "cudnn": cudnn, "msvc": msvc, "directory": directory}
            )
            runtime.events.append("preload")
            base = Path(directory).resolve() if directory is not None else Path(module.__file__).resolve().parent.parent
            existing = sorted(
                str(path.relative_to(base)).replace("\\", "/")
                for path in (base / "nvidia").glob("**/*")
                if path.is_file()
            )
            runtime.loaded_libraries.extend(existing)
            if runtime.preload_output:
                os.write(1, runtime.preload_output)
            if runtime.preload_error is not None:
                raise runtime.preload_error

        module.preload_dlls = preload_dlls

        class NodeArg:
            def __init__(self, name, shape, type_name="tensor(float)"):
                self.name = name
                self.shape = list(shape)
                self.type = type_name

        class SessionOptions:
            __slots__ = ("disable_fallback",)

        class Session:
            def __init__(self, path, **kwargs):
                del path
                providers = list(kwargs.get("providers") or [])
                primary = providers[0] if providers else CPU
                runtime.session_attempts.append(
                    {
                        "providers": providers,
                        "provider_options": kwargs.get("provider_options"),
                    }
                )
                runtime.events.append("session:" + primary)
                if runtime.session_output:
                    os.write(1, runtime.session_output)
                if primary in runtime.fail_providers:
                    raise RuntimeError(runtime.fail_message)
                if primary in runtime.actual_providers_for:
                    actual = list(runtime.actual_providers_for[primary])
                elif primary in runtime.providers:
                    actual = [primary] if primary == CPU else [primary, CPU]
                else:
                    actual = [CPU]
                self._providers = actual
                self._closed = False

            def get_inputs(self):
                return [NodeArg("input", [1, 3, 4, 4])]

            def get_outputs(self):
                return [NodeArg("logits", [1, 2])]

            def get_providers(self):
                return list(self._providers)

            def run(self, names, feed):
                runtime.run_calls.append(list(names))
                assert list(feed) == ["input"]
                return [np.asarray([[0.75, 0.25]], dtype=np.float32)]

            def close(self):
                if not self._closed:
                    self._closed = True
                    runtime.closed += 1

        module.SessionOptions = SessionOptions
        module.InferenceSession = Session
        return module


@pytest.mark.parametrize("layout", ["windows", "linux"])
@pytest.mark.parametrize("via_backend", [False, True])
def test_explicit_cuda_preloads_env_libraries_before_first_session(
    tmp_path, monkeypatch, layout, via_backend
):
    site_packages = tmp_path / "site-packages"
    files = make_site_layout(site_packages, layout)
    before_env = dict(os.environ)
    before_files = sorted(str(path.relative_to(site_packages)) for path in site_packages.rglob("*"))
    runtime = FakeRuntime(site_packages)
    module = runtime.module()
    if via_backend:
        monkeypatch.setitem(sys.modules, "onnxruntime", module)
        backend = OnnxRuntimeBackend(
            "gpu",
            profile={"schemaVersion": 1, "kind": "ort-builtin", "provider": CUDA},
        )
        loaded = backend.load(descriptor(tmp_path))
    else:
        runner = OnnxRuntimeRunner("gpu", ort=module, provider=CUDA)
        loaded = runner.load(descriptor(tmp_path))
    assert loaded.metadata["provider"] == CUDA
    assert runtime.preload_calls, "explicit CUDA must call public preload_dlls"
    assert len(runtime.preload_calls) == 1
    call = runtime.preload_calls[0]
    assert call["cuda"] is True
    assert call["cudnn"] is True
    assert call["directory"] is None or Path(call["directory"]).resolve() == site_packages.resolve()
    assert runtime.events[:2] == ["preload", "session:CUDAExecutionProvider"]
    assert len(runtime.loaded_libraries) == len(files)
    assert sorted(runtime.loaded_libraries) == sorted(files)
    assert dict(os.environ) == before_env
    after_files = sorted(str(path.relative_to(site_packages)) for path in site_packages.rglob("*"))
    assert after_files == before_files


def test_explicit_unknown_provider_is_rejected_before_preload_or_session(tmp_path):
    site_packages = tmp_path / "site-packages"
    make_site_layout(site_packages, "windows")
    runtime = FakeRuntime(site_packages)
    runner = OnnxRuntimeRunner("gpu", ort=runtime.module(), provider="UnknownExecutionProvider")
    with pytest.raises(VisionError) as raised:
        runner.load(descriptor(tmp_path))
    error = raised.value
    assert error.code == "dnn_device_unavailable"
    assert error.details["provider"] == "UnknownExecutionProvider"
    assert error.details["availableProviders"] == [CUDA, CPU]
    assert error.details["actualProviders"] == []
    assert "UnknownExecutionProvider" in error.message
    assert runtime.preload_calls == []
    assert runtime.session_attempts == []
    assert runtime.run_calls == []


def test_explicit_cuda_invalid_options_keeps_sanitized_reason_and_no_forward(tmp_path):
    site_packages = tmp_path / "site-packages"
    make_site_layout(site_packages, "windows")
    secret = "TOKEN=supersecret https://user:pass@example.invalid/x"
    native = (
        "EP Error: failed to parse CUDA provider options: Unknown option cudnn_conv_algo_search\n"
        "Falling back to CPU\n" + secret + "\n" + ("noise " * 2000)
    ).encode("utf-8")
    runtime = FakeRuntime(
        site_packages,
        fail_providers={CUDA},
        fail_message="EP Error: CUDA provider option parse failed",
        session_output=native,
    )
    runner = OnnxRuntimeRunner(
        "gpu",
        ort=runtime.module(),
        provider=CUDA,
        options={"cudnn_conv_algo_search": "BAD", "device_id": 0},
    )
    with pytest.raises(VisionError) as raised:
        runner.load(descriptor(tmp_path))
    error = raised.value
    assert error.code == "dnn_device_unavailable"
    assert error.details["provider"] == CUDA
    assert error.details["availableProviders"] == [CUDA, CPU]
    assert error.details["actualProviders"] == []
    assert error.details["optionKeys"] == ["cudnn_conv_algo_search", "device_id"]
    assert isinstance(error.details["strictLimitations"], list)
    reason = error.details.get("rawReason") or ""
    assert "EP Error" in reason or "option parse failed" in reason or "option options" in reason or "provider option" in reason
    assert "Falling back" in reason or "EP Error" in reason
    serialized = json.dumps(error.to_payload(), ensure_ascii=False)
    assert "supersecret" not in serialized
    assert "user:pass" not in serialized
    assert len(reason) <= 2000
    assert len(runtime.preload_calls) == 1
    assert len(runtime.session_attempts) == 1
    assert runtime.run_calls == []


def test_preload_failure_is_structured_without_session_or_forward(tmp_path):
    site_packages = tmp_path / "site-packages"
    make_site_layout(site_packages, "windows")
    runtime = FakeRuntime(
        site_packages,
        preload_error=RuntimeError("Failed to load cublasLt64_13.dll: [WinError 126]"),
        preload_output=b"Failed to load cublasLt64_13.dll: [WinError 126]\nPlease check CUDA install\n",
    )
    runner = OnnxRuntimeRunner("gpu", ort=runtime.module(), provider=CUDA)
    with pytest.raises(VisionError) as raised:
        runner.load(descriptor(tmp_path))
    error = raised.value
    assert error.code == "dnn_device_unavailable"
    assert error.details["provider"] == CUDA
    assert error.details["availableProviders"] == [CUDA, CPU]
    assert error.details["actualProviders"] == []
    assert "strictLimitations" in error.details
    assert "optionKeys" in error.details
    assert "cublasLt64_13.dll" in (error.details.get("rawReason") or "") or "cublasLt64_13.dll" in error.message
    assert len(runtime.preload_calls) == 1
    assert runtime.session_attempts == []
    assert runtime.run_calls == []


def test_silent_cpu_session_fallback_rejected_before_forward(tmp_path):
    site_packages = tmp_path / "site-packages"
    make_site_layout(site_packages, "windows")
    runtime = FakeRuntime(
        site_packages,
        actual_providers_for={CUDA: [CPU]},
        session_output=b"EP Error: CUDA init failed, Falling back to CPU\n",
    )
    runner = OnnxRuntimeRunner("gpu", ort=runtime.module(), provider=CUDA)
    with pytest.raises(VisionError) as raised:
        runner.load(descriptor(tmp_path))
    error = raised.value
    assert error.code == "dnn_device_unavailable"
    assert error.details["provider"] == CUDA
    assert error.details["actualProviders"] == [CPU]
    assert error.details["availableProviders"] == [CUDA, CPU]
    assert "strictLimitations" in error.details
    assert "optionKeys" in error.details
    reason = error.details.get("rawReason") or ""
    assert "Falling back" in reason or "EP Error" in reason or "Falling back" in error.message
    assert len(runtime.preload_calls) == 1
    assert len(runtime.session_attempts) == 1
    assert runtime.run_calls == []
    assert runtime.closed == 1


def test_auto_can_fall_back_to_cpu_with_sanitized_reason(tmp_path):
    site_packages = tmp_path / "site-packages"
    make_site_layout(site_packages, "linux")
    runtime = FakeRuntime(
        site_packages,
        fail_providers={CUDA},
        fail_message="CUDA init failed TOKEN=hideme",
        session_output=b"EP Error: CUDA init failed TOKEN=hideme\n",
    )
    runner = OnnxRuntimeRunner("auto", ort=runtime.module())
    loaded = runner.load(descriptor(tmp_path))
    assert loaded.metadata["provider"] == CPU
    assert loaded.metadata["device"] == "cpu"
    assert loaded.metadata["fallbackReason"]
    assert "CUDA" in loaded.metadata["fallbackReason"]
    assert "hideme" not in loaded.metadata["fallbackReason"]
    assert len(runtime.preload_calls) == 1
    assert [item["providers"] for item in runtime.session_attempts] == [[CUDA], [CPU]]
    outputs, receipt = runner.infer(
        loaded,
        {"input": np.zeros((1, 3, 4, 4), dtype=np.float32)},
        ["logits"],
    )
    assert outputs["logits"].shape == (1, 2)
    assert receipt.provider == CPU
    assert len(runtime.run_calls) == 1


def test_cpu_path_does_not_preload_cuda_libraries(tmp_path):
    site_packages = tmp_path / "site-packages"
    make_site_layout(site_packages, "windows")
    runtime = FakeRuntime(site_packages)
    runner = OnnxRuntimeRunner("cpu", ort=runtime.module())
    loaded = runner.load(descriptor(tmp_path))
    assert loaded.metadata["provider"] == CPU
    assert runtime.preload_calls == []
    assert runtime.events == ["session:CPUExecutionProvider"]


CHILD_WORKER = r'''
import os
import sys
import types
from pathlib import Path

WORKER = Path(os.environ["DVS_WORKER"])
sys.path.insert(0, str(WORKER))
import numpy as np

mode = os.environ["DVS_MODE"]
fake = types.ModuleType("onnxruntime")
fake.__version__ = "1.30.0-fake"
fake.__file__ = str(Path(os.environ["DVS_SITE"]) / "onnxruntime" / "__init__.py")
fake.get_available_providers = lambda: ["CUDAExecutionProvider", "CPUExecutionProvider"]


def preload_dlls(cuda=True, cudnn=True, msvc=True, directory=None):
    os.write(1, b"preload native warning: failed optional cudnn probe\n")


fake.preload_dlls = preload_dlls


class SessionOptions:
    __slots__ = ()


class NodeArg:
    def __init__(self, name, shape, type_name="tensor(float)"):
        self.name = name
        self.shape = list(shape)
        self.type = type_name


class Session:
    def __init__(self, path, **kwargs):
        del path
        os.write(1, b"EP Error: CUDA provider failed Falling back to CPU\n")
        if mode == "utf16":
            wide = (
                "\x1b[0;93m2026-12-25 22:42:48.174482 [W:onnxruntime:Default, provider.cc:855] "
                "No registered plugin EP device found for 'CUDAExecutionProvider'\x1b[0m "
                "TOKEN=widesecret123 Authorization: Bearer widebearer456 "
                "https://wideuser:widepass@example.invalid/x\n"
            )
            os.write(2, wide.encode("utf-16-le"))
        else:
            os.write(2, b"native stderr Authorization: Bearer secret-token TOKEN=supersecret https://user:pass@example.invalid/x\n")
        if mode in ("raise", "utf16"):
            raise RuntimeError("EP Error: CUDA provider option parse failed")
        self.providers = ["CPUExecutionProvider"] if mode == "cpu_fallback" else list(kwargs.get("providers") or [])
        self.closed = False

    def get_inputs(self):
        return [NodeArg("input", [1, 3, 4, 4])]

    def get_outputs(self):
        return [NodeArg("logits", [1, 2])]

    def get_providers(self):
        return list(self.providers)

    def run(self, names, feed):
        del names, feed
        os.write(2, b"FORWARD_RUN\n")
        return [np.asarray([[0.75, 0.25]], dtype=np.float32)]

    def close(self):
        if not self.closed:
            self.closed = True
            os.write(1, b"close native warning\n")


fake.SessionOptions = SessionOptions
fake.InferenceSession = Session
sys.modules["onnxruntime"] = fake

import main as worker_main

raise SystemExit(worker_main.run_worker(sys.stdin.buffer, sys.stdout.buffer))
'''


def _protocol_fixture(tmp_path: Path):
    models = tmp_path / "models"
    model_dir = models / "fake-model"
    model_dir.mkdir(parents=True)
    (model_dir / "fake.onnx").write_bytes(b"fake-onnx")
    (model_dir / "labels.txt").write_text("alpha\nbeta\n", encoding="utf-8")
    manifest = {
        "schemaVersion": 1,
        "id": "fake-model",
        "version": "1.0.0",
        "format": "onnx",
        "files": {"model": "fake.onnx"},
        "task": "classification",
        "adapter": {"id": "classification.topk", "version": 1},
        "io": {
            "inputs": [
                {
                    "name": "input",
                    "dtype": "float32",
                    "layout": "NCHW",
                    "shape": [1, 3, 4, 4],
                    "role": "image",
                }
            ],
            "outputs": [
                {
                    "name": "logits",
                    "dtype": "float32",
                    "layout": "NC",
                    "shape": [1, 2],
                    "role": "logits",
                }
            ],
        },
        "preprocess": {
            "resize": {"width": 4, "height": 4, "mode": "stretch"},
            "color": "rgb",
            "mean": [0.0, 0.0, 0.0],
            "std": [1.0, 1.0, 1.0],
            "layout": "NCHW",
            "dtype": "float32",
        },
        "params": {"topK": 2},
        "assets": {"labels": "labels.txt"},
        "requires": {},
    }
    (model_dir / "model.json").write_text(json.dumps(manifest), encoding="utf-8")
    import cv2

    image = tmp_path / "image.png"
    assert cv2.imwrite(str(image), np.zeros((8, 8, 3), dtype=np.uint8))
    return models, image


@pytest.mark.parametrize("mode", ["cpu_fallback", "raise"])
def test_worker_protocol_stdout_survives_native_ort_diagnostics(tmp_path, mode):
    models, image = _protocol_fixture(tmp_path)
    site = tmp_path / "site-packages"
    make_site_layout(site, "windows")
    script = tmp_path / "child_worker.py"
    script.write_text(CHILD_WORKER, encoding="utf-8")
    env = dict(os.environ)
    env.update(
        {
            "DVS_WORKER": str(WORKER),
            "DVS_MODE": mode,
            "DVS_SITE": str(site),
            "PYTHONIOENCODING": "utf-8",
        }
    )
    hello = {
        "id": "h",
        "op": "hello",
        "args": {
            "protocolVersion": 1,
            "home": str(tmp_path),
            "modelsDir": str(models),
            "config": {
                "revision": 5,
                "model": "fake-model",
                "backend": "onnxruntime",
                "device": "gpu",
                "venv": str(tmp_path / "venv"),
                "executionProfile": {
                    "schemaVersion": 1,
                    "kind": "ort-builtin",
                    "provider": CUDA,
                },
            },
        },
    }
    infer_frame = {
        "id": 2,
        "op": "infer",
        "args": {"model": "fake-model", "path": str(image)},
        "configRevision": 5,
    }
    shutdown = {"id": 3, "op": "shutdown", "args": {}, "configRevision": 5}
    stdin = b"".join(
        json.dumps(frame, separators=(",", ":")).encode("utf-8") + b"\n"
        for frame in (hello, infer_frame, shutdown)
    )
    proc = subprocess.run(
        [sys.executable, str(script)],
        input=stdin,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=60,
        env=env,
    )
    stdout_text = proc.stdout.decode("utf-8", errors="replace")
    stderr_text = proc.stderr.decode("utf-8", errors="replace")
    lines = [line for line in stdout_text.splitlines() if line.strip()]
    assert lines, (proc.returncode, stderr_text)
    for line in lines:
        assert line.lstrip().startswith("{"), "non-protocol stdout: " + line[:160]
    frames = [json.loads(line) for line in lines]
    by_id = {frame.get("id"): frame for frame in frames}
    assert by_id["h"]["ok"] is True
    assert by_id[2]["ok"] is False
    error = by_id[2]["error"]
    assert error["code"] == "dnn_device_unavailable"
    assert error["code"] != "vision_protocol_error"
    details = error.get("details", {})
    assert details.get("provider") == CUDA
    assert details.get("availableProviders") == [CUDA, CPU]
    assert "actualProviders" in details
    assert "strictLimitations" in details
    assert "optionKeys" in details
    assert details.get("rawReason") or details.get("message")
    combined = json.dumps(frames, ensure_ascii=False) + "\n" + stderr_text
    assert "secret-token" not in combined
    assert "supersecret" not in combined
    assert "user:pass" not in combined
    assert "FORWARD_RUN" not in stderr_text
    assert len(details.get("rawReason") or "") <= 2000
    assert by_id[3]["ok"] is True


def test_legacy_backend_explicit_cuda_preloads_and_rejects_cpu_fallback(tmp_path, monkeypatch):
    site_packages = tmp_path / "site-packages"
    make_site_layout(site_packages, "windows")
    model = tmp_path / "legacy.onnx"
    model.write_bytes(b"fake-onnx")
    runtime = FakeRuntime(site_packages)
    monkeypatch.setitem(sys.modules, "onnxruntime", runtime.module())
    backend = OnnxRuntimeBackend("gpu")
    handle = backend.load(str(model))
    assert handle["provider"] == CUDA
    assert handle["actualProviders"][0] == CUDA
    assert runtime.preload_calls, "legacy explicit CUDA path must preload native libraries"
    assert runtime.events[:2] == ["preload", "session:CUDAExecutionProvider"]

    runtime2 = FakeRuntime(
        site_packages,
        actual_providers_for={CUDA: [CPU]},
        session_output=b"EP Error: legacy CUDA init failed, Falling back to CPU\n",
    )
    monkeypatch.setitem(sys.modules, "onnxruntime", runtime2.module())
    backend2 = OnnxRuntimeBackend("gpu")
    with pytest.raises(VisionError) as raised:
        backend2.load(str(model))
    error = raised.value
    assert error.code == "dnn_device_unavailable"
    assert error.details["provider"] == CUDA
    assert error.details["actualProviders"] == [CPU]
    assert error.details["availableProviders"] == [CUDA, CPU]
    assert error.details["rawReason"]
    assert "Falling back" in error.details["rawReason"] or "Falling back" in error.message
    assert runtime2.preload_calls
    assert runtime2.run_calls == []
    assert runtime2.closed == 1


WIDE_WARNING_TEXT = (
    "\x1b[0;93m2026-12-25 22:42:48.174482 [W:onnxruntime:Default, provider.cc:855] "
    "No registered plugin EP device found for 'CUDAExecutionProvider'\x1b[0m "
    "TOKEN=widesecret123 Authorization: Bearer widebearer456 "
    "https://wideuser:widepass@example.invalid/path"
)


def _wide_bytes(text: str, *, bom: bool = False) -> bytes:
    body = text.encode("utf-16-le")
    return (b"\xff\xfe" + body) if bom else body


def _assert_readable_redacted(text: str, *, expect_marker: bool = True) -> None:
    import re

    assert text
    assert "\x00" not in text
    assert "\x1b" not in text
    assert "No registered plugin EP device found for 'CUDAExecutionProvider'" in text
    assert "0 ; 9 3 m" not in text
    assert "T O K E N" not in text
    assert "B e a r e r" not in text
    assert "widesecret123" not in text
    assert "widebearer456" not in text
    assert "wideuser" not in text
    assert "widepass" not in text
    squeezed = re.sub(r"[\s\x00-\x1f\x7f]+", "", text)
    assert "widesecret123" not in squeezed
    assert "widebearer456" not in squeezed
    assert "wideuser:widepass" not in squeezed
    assert "T O K E N" not in squeezed
    if expect_marker:
        assert "[redacted]" in text
    assert len(text) <= 1200


@pytest.mark.parametrize("bom", [False, True])
def test_native_capture_decodes_utf16le_stderr_and_redacts_wide_credentials(bom):
    raw = _wide_bytes(WIDE_WARNING_TEXT + "\nsecond wide line\n", bom=bom)
    with ort_native.isolate_native_output() as native:
        os.write(2, raw)
    assert native.truncated is False
    final = native.sanitized()
    details = native.as_details()
    _assert_readable_redacted(final)
    _assert_readable_redacted(details["stderr"])
    assert "second wide line" in final
    assert "second wide line" in details["stderr"]
    assert len(details["stderr"]) <= 600
    assert len(final) <= 1200


def test_native_capture_keeps_ascii_and_utf8_text_readable():
    with ort_native.isolate_native_output() as native:
        os.write(1, b"EP Error: plain ascii stdout fallback\n")
        os.write(2, "UTF-8 \u4e2d\u6587 warning TOKEN=utf8secret\n".encode("utf-8"))
    final = native.sanitized()
    assert "EP Error: plain ascii stdout fallback" in final
    assert "UTF-8 \u4e2d\u6587 warning" in final
    assert "utf8secret" not in final
    assert "\x00" not in final
    assert "T O K E N" not in final
    assert "[redacted]" in final


def test_native_capture_handles_odd_truncated_utf16le_without_garble():
    raw = _wide_bytes("EP Error: " + ("wide warning " * 100))
    assert len(raw) > 101
    with ort_native.isolate_native_output(limit_bytes=101) as native:
        os.write(2, raw)
    final = native.sanitized()
    assert native.truncated is True
    assert native.bytes == len(raw)
    assert "EP Error:" in final
    assert "\ufffd" not in final
    assert "\x00" not in final
    assert "E P E r r o r" not in final
    assert len(final) <= 1200
    assert len(native.as_details()["stderr"]) <= 600


def test_native_capture_truncates_utf8_multibyte_without_crash():
    raw = ("EP Error: " + ("\u4e2d\u6587" * 100)).encode("utf-8")
    with ort_native.isolate_native_output(limit_bytes=17) as native:
        os.write(2, raw)
    final = native.sanitized()
    assert native.truncated is True
    assert "EP Error:" in final
    assert "\ufffd" not in final
    assert "\x00" not in final
    assert "E P E r r o r" not in final


def test_worker_protocol_survives_utf16le_native_stderr_and_redacts(tmp_path):
    models, image = _protocol_fixture(tmp_path)
    site = tmp_path / "site-packages"
    make_site_layout(site, "windows")
    script = tmp_path / "child_worker.py"
    script.write_text(CHILD_WORKER, encoding="utf-8")
    env = dict(os.environ)
    env.update(
        {
            "DVS_WORKER": str(WORKER),
            "DVS_MODE": "utf16",
            "DVS_SITE": str(site),
            "PYTHONIOENCODING": "utf-8",
        }
    )
    hello = {
        "id": "h",
        "op": "hello",
        "args": {
            "protocolVersion": 1,
            "home": str(tmp_path),
            "modelsDir": str(models),
            "config": {
                "revision": 5,
                "model": "fake-model",
                "backend": "onnxruntime",
                "device": "gpu",
                "venv": str(tmp_path / "venv"),
                "executionProfile": {
                    "schemaVersion": 1,
                    "kind": "ort-builtin",
                    "provider": CUDA,
                },
            },
        },
    }
    infer_frame = {
        "id": 2,
        "op": "infer",
        "args": {"model": "fake-model", "path": str(image)},
        "configRevision": 5,
    }
    shutdown = {"id": 3, "op": "shutdown", "args": {}, "configRevision": 5}
    stdin = b"".join(
        json.dumps(frame, separators=(",", ":")).encode("utf-8") + b"\n"
        for frame in (hello, infer_frame, shutdown)
    )
    proc = subprocess.run(
        [sys.executable, str(script)],
        input=stdin,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=60,
        env=env,
    )
    stdout_text = proc.stdout.decode("utf-8", errors="replace")
    stderr_text = proc.stderr.decode("utf-8", errors="replace")
    lines = [line for line in stdout_text.splitlines() if line.strip()]
    assert lines, (proc.returncode, stderr_text)
    for line in lines:
        assert line.lstrip().startswith("{"), "non-protocol stdout: " + line[:160]
    frames = [json.loads(line) for line in lines]
    by_id = {frame.get("id"): frame for frame in frames}
    assert by_id["h"]["ok"] is True
    assert by_id[2]["ok"] is False
    error = by_id[2]["error"]
    assert error["code"] == "dnn_device_unavailable"
    assert error["code"] != "vision_protocol_error"
    details = error.get("details", {})
    diagnostics = details.get("nativeDiagnostics", {})
    reason = details.get("rawReason") or ""
    _assert_readable_redacted(reason)
    _assert_readable_redacted(diagnostics.get("stderr") or "")
    assert "EP Error: CUDA provider failed Falling back to CPU" in (diagnostics.get("stdout") or "")
    combined = json.dumps(frames, ensure_ascii=False) + "\n" + stderr_text
    assert "widesecret123" not in combined
    assert "widebearer456" not in combined
    assert "wideuser" not in combined
    assert "widepass" not in combined
    assert "\x00" not in stderr_text
    assert "\x1b" not in stderr_text
    assert "T O K E N" not in stderr_text
    assert "0 ; 9 3 m" not in stderr_text
    assert "[vision-worker] ort native" in stderr_text
    assert "No registered plugin EP device found for 'CUDAExecutionProvider'" in stderr_text
    assert "FORWARD_RUN" not in stderr_text
    assert by_id[3]["ok"] is True
