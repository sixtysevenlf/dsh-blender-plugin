# -*- coding: utf-8 -*-
"""RED tests for unified runtime source resolution and receipt rules (tasks 4.5/4.6)."""
from __future__ import annotations

import json
import sys
import types
from pathlib import Path

import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

from inference.base import execution_receipt  # noqa: E402
from protocol import VisionError  # noqa: E402


def write_managed_state(shared: Path, target: str = "cpu", ready: bool = True) -> Path:
    file = shared / "vision" / "runtime-install-state.json"
    file.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "schemaVersion": 1,
        "targets": {
            target: {
                "ready": (
                    {
                        "installationId": "managed-" + target + "-1",
                        "directory": str(shared / "vision" / "runtimes" / target / "1"),
                        "python": str(shared / "vision" / "runtimes" / target / "1" / "python.exe"),
                        "provider": "CPUExecutionProvider" if target == "cpu" else "CUDAExecutionProvider",
                        "engine": "onnxruntime",
                        "verifiedAt": "2026-01-01T00:00:00Z",
                    }
                    if ready
                    else None
                )
            }
        },
    }
    file.write_text(json.dumps(payload), encoding="utf-8")
    return file


def test_source_priority_custom_default_managed_and_profiles(tmp_path: Path) -> None:
    import runtime_resolution as rr

    shared = tmp_path / "shared"
    lib = tmp_path / "vendor-ep.dll"
    lib.write_bytes(b"fake")

    default = rr.resolve_runtime(
        {"backend": "opencv", "device": "cpu", "venv": "", "runtime": "", "executionProfile": None},
        shared_root=str(shared),
    )
    assert default.source == "default-opencv"
    assert default.backend == "opencv"
    assert default.engine == "opencv.dnn"
    assert default.target == "cpu"
    assert default.provider is None
    assert default.ready is True

    custom_opencv = rr.resolve_runtime(
        {
            "backend": "opencv",
            "device": "cpu",
            "venv": str(tmp_path / "custom-venv"),
            "runtime": "cuda",
            "executionProfile": {
                "schemaVersion": 1,
                "kind": "opencv",
                "engine": "opencv.dnn",
                "backend": "OpenCV",
                "target": "CUDA",
            },
        },
        shared_root=str(shared),
    )
    assert custom_opencv.source == "custom"
    assert custom_opencv.backend == "opencv"
    assert custom_opencv.target == "CUDA"
    assert custom_opencv.provider is None
    assert custom_opencv.managed_target == "cuda"

    with pytest.raises(VisionError) as no_venv_profile:
        rr.resolve_runtime(
            {
                "backend": "opencv",
                "device": "cpu",
                "venv": "",
                "executionProfile": {
                    "schemaVersion": 1,
                    "kind": "opencv",
                    "engine": "opencv.dnn",
                    "backend": "OpenCV",
                    "target": "CUDA",
                },
            },
            shared_root=str(shared),
        )
    assert no_venv_profile.value.code == "dnn_config_invalid"

    # Managed runtime is not ready until the verified state pointer exists.
    with pytest.raises(VisionError) as not_ready:
        rr.resolve_runtime(
            {"backend": "onnxruntime", "device": "cpu", "venv": "", "runtime": "cpu"},
            shared_root=str(shared),
        )
    assert not_ready.value.code == "vision_runtime_not_ready"
    write_managed_state(shared, "cpu", ready=True)
    managed = rr.resolve_runtime(
        {"backend": "onnxruntime", "device": "cpu", "venv": "", "runtime": "cpu"},
        shared_root=str(shared),
    )
    assert managed.source == "managed-runtime"
    assert managed.backend == "onnxruntime"
    assert managed.engine == "onnxruntime"
    assert managed.target is None
    assert managed.provider == "CPUExecutionProvider"
    assert managed.installation_id == "managed-cpu-1"
    assert managed.python.endswith("python.exe")

    with pytest.raises(VisionError) as no_runtime:
        rr.resolve_runtime(
            {"backend": "onnxruntime", "device": "cpu", "venv": "", "runtime": ""},
            shared_root=str(shared),
        )
    assert no_runtime.value.code == "dnn_backend_unavailable"

    # Custom venv wins over managed runtime and preserves unknown/plugin profiles.
    custom_ort = rr.resolve_runtime(
        {
            "backend": "onnxruntime",
            "device": "gpu",
            "venv": str(tmp_path / "custom-venv"),
            "runtime": "cuda",
            "executionProfile": {
                "schemaVersion": 1,
                "kind": "ort-builtin",
                "provider": "UnknownExecutionProvider",
                "options": {"device_id": 0},
            },
        },
        shared_root=str(shared),
    )
    assert custom_ort.source == "custom"
    assert custom_ort.provider == "UnknownExecutionProvider"
    assert custom_ort.managed_target == "cuda"

    plugin = rr.resolve_runtime(
        {
            "backend": "onnxruntime",
            "device": "gpu",
            "venv": str(tmp_path / "custom-venv"),
            "executionProfile": {
                "schemaVersion": 1,
                "kind": "ort-plugin",
                "libraryPath": str(lib),
                "registrationName": "reg",
                "epName": "VendorExecutionProvider",
                "deviceSelector": {"deviceType": "GPU", "ordinal": 0},
            },
        },
        shared_root=str(shared),
    )
    assert plugin.source == "custom"
    assert plugin.provider == "VendorExecutionProvider"
    assert plugin.profile_kind == "ort-plugin"


def test_unknown_provider_is_preserved_and_not_marked_verified(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import runtime_resolution as rr
    from inference.select import InferenceProxy

    fake = types.ModuleType("onnxruntime")
    fake.__version__ = "9.9.9-fake"
    fake.get_available_providers = lambda: ["UnknownExecutionProvider", "CPUExecutionProvider"]
    fake.InferenceSession = lambda *a, **k: None
    monkeypatch.setitem(sys.modules, "onnxruntime", fake)

    config = {
        "backend": "onnxruntime",
        "device": "gpu",
        "venv": str(tmp_path / "custom-venv"),
        "executionProfile": {
            "schemaVersion": 1,
            "kind": "ort-builtin",
            "provider": "UnknownExecutionProvider",
        },
    }
    resolution = rr.resolve_runtime(config)
    assert resolution.provider == "UnknownExecutionProvider"
    described = InferenceProxy(config).describe()
    assert described["provider"] == "UnknownExecutionProvider"
    assert described["availableProviders"] == ["UnknownExecutionProvider", "CPUExecutionProvider"]
    runtime = described["runtime"]
    assert runtime["evidenceStage"] == "advertised"
    assert runtime["verified"] is False
    assert "UnknownExecutionProvider" in runtime["requestedProviders"]


def test_execution_receipt_six_keys_and_provider_rules() -> None:
    opencv = execution_receipt(
        backend="opencv", engine="opencv.dnn", target="cpu", device="cpu", provider=None, dtype="float32"
    ).as_dict()
    assert list(opencv) == ["backend", "engine", "target", "device", "provider", "dtype"]
    assert opencv["provider"] is None

    ort = execution_receipt(
        backend="onnxruntime", engine="onnxruntime", target=None, device="gpu", provider="CUDAExecutionProvider", dtype="float32"
    ).as_dict()
    assert list(ort) == ["backend", "engine", "target", "device", "provider", "dtype"]
    assert ort["provider"] == "CUDAExecutionProvider"

    with pytest.raises(VisionError):
        execution_receipt(
            backend="opencv", engine="opencv.dnn", target="cpu", device="cpu", provider="CPUExecutionProvider", dtype="float32"
        )
    with pytest.raises(VisionError):
        execution_receipt(
            backend="onnxruntime", engine="onnxruntime", target=None, device="cpu", provider="", dtype="float32"
        )
