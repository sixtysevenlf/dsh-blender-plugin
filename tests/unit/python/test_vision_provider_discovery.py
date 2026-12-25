# -*- coding: utf-8 -*-
"""Shared dynamic ONNX Runtime provider discovery tests (fake ORT module)."""
from __future__ import annotations

import json
import sys
import types
from pathlib import Path

import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import probe as probe_module  # noqa: E402
from inference.onnxruntime import OnnxRuntimeBackend  # noqa: E402
from inference.providers import (  # noqa: E402
    KNOWN_PROVIDER_PROFILES,
    discover_providers,
    select_builtin_provider,
)
from protocol import VisionError  # noqa: E402

ALL_PROVIDERS = [
    "CPUExecutionProvider",
    "UnknownExecutionProvider",
    "CUDAExecutionProvider",
    "TensorrtExecutionProvider",
    "DmlExecutionProvider",
    "ROCMExecutionProvider",
    "MIGraphXExecutionProvider",
    "OpenVINOExecutionProvider",
    "CoreMLExecutionProvider",
    "AzureExecutionProvider",
]
ACCELERATORS = [
    "CUDAExecutionProvider",
    "TensorrtExecutionProvider",
    "DmlExecutionProvider",
    "ROCMExecutionProvider",
    "MIGraphXExecutionProvider",
    "OpenVINOExecutionProvider",
    "CoreMLExecutionProvider",
]


def fake_ort(providers, version="1.24.4-fake", path="C:/fake/onnxruntime/__init__.py"):
    module = types.ModuleType("onnxruntime")
    module.__version__ = version
    module.__file__ = path
    module.get_available_providers = lambda: list(providers)
    return module


def test_known_profiles_cover_standard_builtins_without_hardcoded_verification():
    assert set(ACCELERATORS) <= set(KNOWN_PROVIDER_PROFILES)
    for name in ACCELERATORS:
        profile = KNOWN_PROVIDER_PROFILES[name]
        assert profile.category == "accelerator"
        assert profile.priority is not None
    assert KNOWN_PROVIDER_PROFILES["CPUExecutionProvider"].category == "cpu"
    assert KNOWN_PROVIDER_PROFILES["AzureExecutionProvider"].category != "accelerator"


def test_discovery_preserves_names_version_path_and_unknown_status():
    discovery = discover_providers(fake_ort(ALL_PROVIDERS))
    assert discovery.package_version == "1.24.4-fake"
    assert discovery.package_path.endswith("onnxruntime/__init__.py")
    assert discovery.names() == tuple(ALL_PROVIDERS)
    assert discovery.accelerator_names() == ACCELERATORS
    by_name = {item.name: item for item in discovery.providers}
    for name in ACCELERATORS + ["CPUExecutionProvider"]:
        assert by_name[name].known is True
        assert by_name[name].status == "unverified"
    assert by_name["CPUExecutionProvider"].category == "cpu"
    assert by_name["AzureExecutionProvider"].known is True
    assert by_name["AzureExecutionProvider"].category == "other"
    assert by_name["UnknownExecutionProvider"].known is False
    assert by_name["UnknownExecutionProvider"].category == "unknown"
    assert by_name["UnknownExecutionProvider"].status == "unknown"
    serialized = json.dumps(discovery.as_dict(), sort_keys=True)
    assert '"verified"' not in serialized
    assert "UnknownExecutionProvider" in serialized


def test_selection_cpu_gpu_auto_and_no_silent_gpu_fallback():
    full = discover_providers(fake_ort(ALL_PROVIDERS))
    cpu_selection = select_builtin_provider(full, "cpu")
    assert cpu_selection.primary == "CPUExecutionProvider"
    assert cpu_selection.providers == ("CPUExecutionProvider",)
    assert cpu_selection.device_used == "cpu"
    assert cpu_selection.reason is None
    assert cpu_selection.fallback is False

    gpu_selection = select_builtin_provider(full, "gpu")
    assert gpu_selection.primary == "CUDAExecutionProvider"
    assert gpu_selection.providers == ("CUDAExecutionProvider",)
    assert gpu_selection.device_used == "gpu"
    assert gpu_selection.reason is None

    auto_selection = select_builtin_provider(full, "auto")
    assert auto_selection.primary == "CUDAExecutionProvider"
    assert auto_selection.device_used == "gpu"
    assert auto_selection.reason is None
    assert auto_selection.fallback is False

    cpu_only = discover_providers(fake_ort(["CPUExecutionProvider"]))
    with pytest.raises(VisionError) as raised:
        select_builtin_provider(cpu_only, "gpu")
    assert raised.value.code == "dnn_device_unavailable"
    assert raised.value.details["availableProviders"] == ["CPUExecutionProvider"]
    fallback = select_builtin_provider(cpu_only, "auto")
    assert fallback.primary == "CPUExecutionProvider"
    assert fallback.device_used == "cpu"
    assert fallback.fallback is True
    assert fallback.reason


def test_unknown_provider_is_not_auto_gpu_but_explicit_attempt_keeps_name():
    unknown_only = discover_providers(
        fake_ort(["UnknownExecutionProvider", "AzureExecutionProvider", "CPUExecutionProvider"])
    )
    with pytest.raises(VisionError) as raised:
        select_builtin_provider(unknown_only, "gpu")
    assert raised.value.code == "dnn_device_unavailable"
    auto_selection = select_builtin_provider(unknown_only, "auto")
    assert auto_selection.primary == "CPUExecutionProvider"
    assert auto_selection.device_used == "cpu"
    assert auto_selection.reason
    explicit = select_builtin_provider(
        unknown_only, "gpu", requested_provider="UnknownExecutionProvider"
    )
    assert explicit.primary == "UnknownExecutionProvider"
    assert explicit.providers == ("UnknownExecutionProvider",)
    assert explicit.device_used == "gpu"
    assert explicit.reason is None
    assert explicit.fallback is False

    with pytest.raises(VisionError) as raised:
        select_builtin_provider(unknown_only, "gpu", requested_provider="CPUExecutionProvider")
    assert raised.value.code == "dnn_device_unavailable"


def test_legacy_backend_uses_shared_discovery(monkeypatch):
    import inference.onnxruntime as ort_backend_module  # noqa: PLC0415

    assert not hasattr(ort_backend_module, "GPU_PROVIDERS")
    monkeypatch.setitem(
        sys.modules,
        "onnxruntime",
        fake_ort(["UnknownExecutionProvider", "CPUExecutionProvider"]),
    )
    with pytest.raises(VisionError) as raised:
        OnnxRuntimeBackend("gpu")
    assert raised.value.code == "dnn_device_unavailable"
    assert raised.value.details["availableProviders"] == [
        "UnknownExecutionProvider",
        "CPUExecutionProvider",
    ]
    auto = OnnxRuntimeBackend("auto")
    assert auto.device_used == "cpu"
    assert auto.provider() == "CPUExecutionProvider"
    assert auto.reason
    assert auto.providers() == ["UnknownExecutionProvider", "CPUExecutionProvider"]


def _probe_check(providers, device, tmp_path):
    monkeypatch = pytest.MonkeyPatch()
    try:
        monkeypatch.setitem(sys.modules, "onnxruntime", fake_ort(providers))
        models = tmp_path / "models"
        models.mkdir(exist_ok=True)
        checks, _ = probe_module.probe(
            {
                "features": {"dnn": False},
                "vision": {},
                "dnn": {"backend": "onnxruntime", "device": device},
            },
            str(tmp_path),
            str(models),
            str(WORKER),
        )
        return {item["id"]: item for item in checks}
    finally:
        monkeypatch.undo()


def test_probe_uses_dynamic_discovery_for_gpu_and_auto(tmp_path):
    assert not hasattr(probe_module, "GPU_PROVIDERS")
    gpu_unknown = _probe_check(
        ["UnknownExecutionProvider", "AzureExecutionProvider", "CPUExecutionProvider"],
        "gpu",
        tmp_path,
    )
    assert gpu_unknown["ort_providers"]["status"] == "fail"
    assert "UnknownExecutionProvider" in gpu_unknown["ort_providers"]["detail"]
    auto_unknown = _probe_check(
        ["UnknownExecutionProvider", "CPUExecutionProvider"],
        "auto",
        tmp_path,
    )
    assert auto_unknown["ort_providers"]["status"] == "warn"
    assert "CPU" in auto_unknown["ort_providers"]["detail"]
    cpu_ok = _probe_check(
        ["UnknownExecutionProvider", "CPUExecutionProvider"],
        "cpu",
        tmp_path,
    )
    assert cpu_ok["ort_providers"]["status"] == "pass"
    assert "UnknownExecutionProvider" in cpu_ok["ort_providers"]["detail"]
    gpu_known = _probe_check(
        ["CUDAExecutionProvider", "CPUExecutionProvider"],
        "gpu",
        tmp_path,
    )
    assert gpu_known["ort_providers"]["status"] == "pass"
    assert "CUDAExecutionProvider" in gpu_known["ort_providers"]["detail"]
