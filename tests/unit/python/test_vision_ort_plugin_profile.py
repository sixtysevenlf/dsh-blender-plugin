# -*- coding: utf-8 -*-
"""Fake contraction tests for the controlled ORT plugin EP profile lifecycle."""
from __future__ import annotations

import os
import sys
import types
from pathlib import Path

import numpy as np
import pytest

WORKER = Path(__file__).resolve().parents[3] / "runtime" / "vision" / "worker"
if str(WORKER) not in sys.path:
    sys.path.insert(0, str(WORKER))

import model_manifest  # noqa: E402
from inference.onnxruntime import OnnxRuntimeBackend  # noqa: E402
from inference.ort_session import OnnxRuntimeRunner  # noqa: E402
from protocol import VisionError  # noqa: E402

CPU = "CPUExecutionProvider"
EP = "MyPluginExecutionProvider"


def contract(name, role, shape, dtype="float32", layout="NC"):
    return model_manifest.TensorContract(
        name=name,
        dtype=dtype,
        layout=layout,
        shape=tuple(model_manifest.ShapeDim(low, high) for low, high in shape),
        role=role,
    )


def descriptor(tmp_path):
    model = tmp_path / "model.onnx"
    if not model.exists():
        model.write_bytes(b"fake-onnx")
    return model_manifest.ModelDescriptor(
        schema_version=1,
        id="plugin-model",
        version="1.0.0",
        format="onnx",
        task="classification",
        adapter_id="classification.topk",
        adapter_version=1,
        manifest_path=None,
        directory=str(tmp_path),
        files={"model": str(model)},
        assets={},
        inputs=(contract("x", "image", ((1, 1), (2, 2))),),
        outputs=(contract("y", "logits", ((1, 1), (2, 2))),),
        preprocess={},
        params={},
        requires={},
        source="manifest",
    )


def native_suffix() -> str:
    if sys.platform == "win32":
        return ".dll"
    if sys.platform == "darwin":
        return ".dylib"
    return ".so"


class FakeHardwareDevice:
    def __init__(self, device_type, device_id):
        self._type = device_type
        self._id = device_id

    def device_type(self):
        return self._type

    def device_id(self):
        return self._id


class FakeEpDevice:
    def __init__(self, ep_name, ep_vendor, device_type, device_id):
        self.ep_name = ep_name
        self.ep_vendor = ep_vendor
        self.device = FakeHardwareDevice(device_type, device_id)


class FakePluginSession:
    def __init__(self, path, kwargs, providers, inputs, outputs):
        self.path = path
        self.kwargs = kwargs
        self.providers = list(providers)
        self.inputs = inputs
        self.outputs = outputs
        self.run_calls = []
        self.closed = 0

    def get_inputs(self):
        return [types.SimpleNamespace(name=name, shape=list(shape), type="tensor(float)") for name, shape in self.inputs]

    def get_outputs(self):
        return [types.SimpleNamespace(name=name, shape=list(shape), type="tensor(float)") for name, shape in self.outputs]

    def get_providers(self):
        return list(self.providers)

    def run(self, names, feed):
        self.run_calls.append((list(names), {key: np.array(value, copy=True) for key, value in feed.items()}))
        data = feed.get("x", np.ones((1, 2), dtype=np.float32))
        return [np.asarray(data, dtype=np.float32) for _ in names]

    def close(self):
        self.closed += 1


class PluginOrtHarness:
    def __init__(
        self,
        tmp_path,
        *,
        devices=None,
        fail_register=False,
        fail_get_devices=False,
        fail_add_provider=False,
        fail_session=False,
        actual_providers=None,
        strict_slots=False,
    ):
        self.lib = tmp_path / ("plugin" + native_suffix())
        self.lib.write_bytes(b"native-plugin")
        self.devices = (
            list(devices)
            if devices is not None
            else [
                FakeEpDevice(EP, "VendorX", "NPU", 10),
                FakeEpDevice(EP, "VendorX", "NPU", 2),
                FakeEpDevice("OtherExecutionProvider", "VendorX", "NPU", 1),
            ]
        )
        self.fail_register = fail_register
        self.fail_get_devices = fail_get_devices
        self.fail_add_provider = fail_add_provider
        self.fail_session = fail_session
        self.actual_providers = actual_providers
        self.strict_slots = strict_slots
        self.register_calls = []
        self.unregister_calls = []
        self.get_devices_calls = 0
        self.add_provider_calls = []
        self.session_calls = []
        self.options_instances = []
        self.sessions = []
        self.registered = set()

    def module(self):
        harness = self

        if self.strict_slots:

            class SessionOptions:
                __slots__ = ()

                def add_provider_for_devices(self, devices, options):
                    if harness.fail_add_provider:
                        raise RuntimeError(
                            "add_provider_for_devices failed for option SECRET_OPTION_VALUE"
                        )
                    harness.add_provider_calls.append((list(devices), dict(options)))

        else:

            class SessionOptions:
                def __init__(self):
                    self.disable_fallback = False
                    self.added = []

                def add_provider_for_devices(self, devices, options):
                    if harness.fail_add_provider:
                        raise RuntimeError(
                            "add_provider_for_devices failed for option SECRET_OPTION_VALUE"
                        )
                    self.added.append((list(devices), dict(options)))
                    harness.add_provider_calls.append((list(devices), dict(options)))

        def make_options():
            options = SessionOptions()
            harness.options_instances.append(options)
            return options

        def register(registration_name, library_path):
            harness.register_calls.append((registration_name, library_path))
            if harness.fail_register:
                raise RuntimeError(
                    "cannot load " + str(library_path) + " SECRET_OPTION_VALUE"
                )
            if registration_name in harness.registered:
                raise RuntimeError(
                    "[ONNXRuntimeError] : 1 : FAIL : library is already registered under "
                    + str(registration_name)
                )
            harness.registered.add(registration_name)

        def unregister(registration_name):
            harness.unregister_calls.append(registration_name)
            harness.registered.discard(registration_name)

        def get_ep_devices():
            harness.get_devices_calls += 1
            if harness.fail_get_devices:
                raise RuntimeError("get_ep_devices failed SECRET_OPTION_VALUE")
            return list(harness.devices)

        def make_session(path, **kwargs):
            harness.session_calls.append({"path": path, "kwargs": kwargs})
            if harness.fail_session:
                raise RuntimeError(
                    "session creation failed for "
                    + str(path)
                    + " SECRET_OPTION_VALUE"
                )
            providers = (
                list(harness.actual_providers)
                if harness.actual_providers is not None
                else [EP, CPU]
            )
            session = FakePluginSession(
                path,
                kwargs,
                providers,
                [("x", [1, 2])],
                [("y", [1, 2])],
            )
            harness.sessions.append(session)
            return session

        module = types.ModuleType("onnxruntime")
        module.__version__ = "1.22.0-plugin-fake"
        module.__file__ = "C:/fake/onnxruntime/__init__.py"
        module.get_available_providers = lambda: [CPU]
        module.SessionOptions = make_options
        module.InferenceSession = make_session
        module.register_execution_provider_library = register
        module.unregister_execution_provider_library = unregister
        module.get_ep_devices = get_ep_devices
        return module

    def profile(self, **overrides):
        base = {
            "schemaVersion": 1,
            "kind": "ort-plugin",
            "libraryPath": str(self.lib),
            "registrationName": "my_ep_registration",
            "epName": EP,
            "deviceSelector": {
                "epVendor": "VendorX",
                "deviceType": "NPU",
                "ordinal": 0,
            },
            "options": {"device_id": 7, "mode": "SECRET_OPTION_VALUE"},
        }
        base.update(overrides)
        return base


def test_plugin_profile_validation_rejects_before_ort_calls_and_never_imports(
    tmp_path, monkeypatch
):
    harness = PluginOrtHarness(tmp_path)
    ort = harness.module()
    plugin_python = tmp_path / "pluginpkg.py"
    marker = tmp_path / "imported.marker"
    plugin_python.write_text(
        "from pathlib import Path\nPath(" + repr(str(marker)) + ").write_text('imported')\n",
        encoding="utf-8",
    )
    monkeypatch.syspath_prepend(str(tmp_path))

    bad_profiles = [
        {"libraryPath": ""},
        {"module": "pluginpkg"},
        {"libraryPath": str(tmp_path / ("missing" + native_suffix()))},
        {"libraryPath": "relative" + native_suffix()},
        {"libraryPath": str(plugin_python)},
        {
            "libraryPath": os.path.join(
                str(tmp_path), "sub", "..", "plugin" + native_suffix()
            )
        },
        {"registrationName": ""},
        {"registrationName": "bad\nname"},
        {"registrationName": "x" * 129},
        {"epName": "bad\x00name"},
        {"epName": "x" * 129},
        {"deviceSelector": {"unknown": True}},
        {"deviceSelector": {"ordinal": 256}},
        {"deviceSelector": {"ordinal": -1}},
        {"deviceSelector": {"ordinal": True}},
        {"deviceSelector": {"ordinal": "0"}},
        {"deviceSelector": {"epVendor": ""}},
        {"deviceSelector": {"deviceType": "x" * 65}},
        {"options": {"nested": {"x": 1}}},
        {"options": {"null": None}},
        {"options": {"list": [1]}},
        {"options": {"-bad-key": "x"}},
        {"options": {"x": 2**53}},
        {"options": {"x": "y" * 257}},
        {"options": {f"k{i}": i for i in range(33)}},
        {"schemaVersion": 2},
        {"schemaVersion": True},
        {"kind": "ort-builtin"},
        {"kind": "opencv"},
    ]
    for overrides in bad_profiles:
        with pytest.raises(VisionError) as raised:
            OnnxRuntimeRunner("cpu", ort=ort, profile=harness.profile(**overrides))
        assert raised.value.code == "dnn_config_invalid", overrides
        assert raised.value.stage == "config"
    assert harness.register_calls == []
    assert harness.get_devices_calls == 0
    assert harness.session_calls == []
    assert not marker.exists()
    assert "pluginpkg" not in sys.modules
    assert "module" in repr(bad_profiles[1])

    missing_required = harness.profile()
    del missing_required["libraryPath"]
    with pytest.raises(VisionError) as raised:
        OnnxRuntimeRunner("cpu", ort=ort, profile=missing_required)
    assert raised.value.code == "dnn_config_invalid"
    assert harness.register_calls == []

    with pytest.raises(VisionError) as raised:
        OnnxRuntimeRunner(
            "cpu",
            ort=ort,
            profile=harness.profile(
                libraryPath=str(tmp_path / "pluginpkg.py"), module="pluginpkg"
            ),
        )
    assert raised.value.code == "dnn_config_invalid"
    assert harness.register_calls == []
    assert not marker.exists()


def test_plugin_registration_filters_sorts_selects_options_and_releases(tmp_path):
    devices = [
        FakeEpDevice("OtherExecutionProvider", "VendorX", "NPU", 1),
        FakeEpDevice(EP, "VendorY", "NPU", 5),
        FakeEpDevice(EP, "VendorX", "GPU", 1),
        FakeEpDevice(EP, "VendorX", "NPU", 10),
        FakeEpDevice(EP, "VendorX", "NPU", 2),
        FakeEpDevice(EP, "VendorX", "NPU", 7),
    ]
    harness = PluginOrtHarness(tmp_path, devices=devices)
    ort = harness.module()
    profile = harness.profile(
        deviceSelector={"epVendor": "VendorX", "deviceType": "NPU", "ordinal": 1}
    )
    runner = OnnxRuntimeRunner("gpu", ort=ort, profile=profile)
    caps = runner.probe()
    assert caps.backend == "onnxruntime"
    assert caps.engine == "onnxruntime"
    assert caps.target is None
    assert caps.formats == ("onnx",)
    assert EP not in caps.providers
    assert harness.register_calls == []
    assert harness.get_devices_calls == 0

    loaded = runner.load(descriptor(tmp_path))
    assert harness.register_calls == [
        ("my_ep_registration", str(harness.lib))
    ]
    assert harness.get_devices_calls == 1
    assert len(harness.add_provider_calls) == 1
    selected_devices, passed_options = harness.add_provider_calls[0]
    assert len(selected_devices) == 1
    assert selected_devices[0].device.device_id() == 7
    assert passed_options == {"device_id": 7, "mode": "SECRET_OPTION_VALUE"}
    assert harness.options_instances[0].disable_fallback is True
    assert len(harness.session_calls) == 1
    session_kwargs = harness.session_calls[0]["kwargs"]
    assert session_kwargs.get("sess_options") is harness.options_instances[0]
    assert session_kwargs.get("providers") is None
    assert loaded.metadata["provider"] == EP
    assert loaded.metadata["device"] == "NPU:7"
    assert loaded.metadata["packageVersion"] == "1.22.0-plugin-fake"
    assert loaded.metadata["strictLimitations"] == []
    assert loaded.metadata["providerOptionsKeys"] == ["device_id", "mode"]
    assert "SECRET_OPTION_VALUE" not in repr(loaded.metadata)
    assert loaded.metadata["pluginEpName"] == EP
    assert loaded.metadata["pluginEpVendor"] == "VendorX"
    assert loaded.metadata["pluginDeviceType"] == "NPU"
    assert loaded.metadata["pluginRegistrationReleased"] is False

    outputs, receipt = runner.infer(
        loaded, {"x": np.array([[3.0, 4.0]], dtype=np.float32)}, ["y"]
    )
    assert np.allclose(outputs["y"], [[3.0, 4.0]])
    assert receipt.as_dict() == {
        "backend": "onnxruntime",
        "engine": "onnxruntime",
        "target": None,
        "device": "NPU:7",
        "provider": EP,
        "dtype": "float32",
    }
    assert harness.sessions[0].run_calls[0][0] == ["y"]

    runner.close(loaded)
    assert harness.sessions[0].closed == 1
    assert harness.unregister_calls == ["my_ep_registration"]
    assert loaded.metadata["pluginRegistrationReleased"] is True
    assert runner.open_model_count == 0
    runner.close(loaded)
    assert harness.unregister_calls == ["my_ep_registration"]

    harness_zero = PluginOrtHarness(tmp_path)
    runner_zero = OnnxRuntimeRunner(
        "cpu",
        ort=harness_zero.module(),
        profile=harness_zero.profile(
            deviceSelector={"epVendor": "VendorX", "deviceType": "NPU"}
        ),
    )
    runner_zero.load(descriptor(tmp_path))
    assert harness_zero.add_provider_calls[0][0][0].device.device_id() == 2


@pytest.mark.parametrize(
    ("fault", "expected_stage"),
    [
        ("register", "register_library"),
        ("devices", "get_ep_devices"),
        ("add_provider", "add_provider_for_devices"),
        ("session", "create_session"),
        ("cpu_fallback", "session_provider"),
    ],
)
def test_plugin_failures_are_staged_sanitized_and_unregister(tmp_path, fault, expected_stage):
    kwargs = {}
    actual_providers = None
    if fault == "register":
        kwargs["fail_register"] = True
    elif fault == "devices":
        kwargs["fail_get_devices"] = True
    elif fault == "add_provider":
        kwargs["fail_add_provider"] = True
    elif fault == "session":
        kwargs["fail_session"] = True
    elif fault == "cpu_fallback":
        actual_providers = [CPU]
    harness = PluginOrtHarness(tmp_path, actual_providers=actual_providers, **kwargs)
    runner = OnnxRuntimeRunner("gpu", ort=harness.module(), profile=harness.profile())
    with pytest.raises(VisionError) as raised:
        runner.load(descriptor(tmp_path))
    error = raised.value
    assert error.code == "dnn_device_unavailable"
    assert error.stage == "config"
    assert error.details["registrationStage"] == expected_stage
    rendered = repr(error.details) + " " + str(error)
    assert "SECRET_OPTION_VALUE" not in rendered
    assert str(harness.lib) not in rendered
    if fault in ("register",):
        assert harness.unregister_calls == []
        assert harness.session_calls == []
    elif fault == "add_provider":
        assert harness.unregister_calls == ["my_ep_registration"]
        assert harness.session_calls == []
        assert error.details["optionKeys"] == ["device_id", "mode"]
    else:
        assert harness.unregister_calls == ["my_ep_registration"]
    if fault == "cpu_fallback":
        assert harness.sessions[0].closed == 1
        assert len(harness.session_calls) == 1
    if fault in ("register", "devices"):
        assert len(harness.session_calls) == 0
    assert all(name == "my_ep_registration" for name in harness.unregister_calls)


def test_plugin_device_selection_errors_are_staged_and_unregister(tmp_path):
    harness = PluginOrtHarness(tmp_path)
    runner = OnnxRuntimeRunner(
        "cpu",
        ort=harness.module(),
        profile=harness.profile(
            deviceSelector={"epVendor": "VendorX", "deviceType": "CPU", "ordinal": 0}
        ),
    )
    with pytest.raises(VisionError) as raised:
        runner.load(descriptor(tmp_path))
    error = raised.value
    assert error.code == "dnn_device_unavailable"
    assert error.details["registrationStage"] == "device_selection"
    assert error.details["matchedCount"] == 0
    assert harness.unregister_calls == ["my_ep_registration"]
    assert harness.session_calls == []

    harness_range = PluginOrtHarness(tmp_path)
    runner_range = OnnxRuntimeRunner(
        "cpu",
        ort=harness_range.module(),
        profile=harness_range.profile(
            deviceSelector={"epVendor": "VendorX", "deviceType": "NPU", "ordinal": 5}
        ),
    )
    with pytest.raises(VisionError) as raised:
        runner_range.load(descriptor(tmp_path))
    error = raised.value
    assert error.code == "dnn_device_unavailable"
    assert error.details["registrationStage"] == "device_selection"
    assert error.details["matchedCount"] == 2
    assert error.details["ordinal"] == 5
    assert harness_range.unregister_calls == ["my_ep_registration"]


def test_plugin_missing_public_api_is_explicit_and_does_not_register(tmp_path):
    harness = PluginOrtHarness(tmp_path)
    ort = harness.module()
    del ort.register_execution_provider_library
    runner = OnnxRuntimeRunner("cpu", ort=ort, profile=harness.profile())
    with pytest.raises(VisionError) as raised:
        runner.load(descriptor(tmp_path))
    assert raised.value.code == "dnn_device_unavailable"
    assert raised.value.details["registrationStage"] == "api_unavailable"
    assert harness.register_calls == []
    assert harness.session_calls == []

    harness2 = PluginOrtHarness(tmp_path)
    ort2 = harness2.module()

    class NoAddOptions:
        def __init__(self):
            self.disable_fallback = False

    ort2.SessionOptions = lambda: NoAddOptions()
    runner2 = OnnxRuntimeRunner("cpu", ort=ort2, profile=harness2.profile())
    with pytest.raises(VisionError) as raised:
        runner2.load(descriptor(tmp_path))
    assert raised.value.code == "dnn_device_unavailable"
    assert raised.value.details["registrationStage"] == "api_unavailable"
    assert harness2.unregister_calls == ["my_ep_registration"]


def test_plugin_strict_limitation_recorded_but_session_must_still_prove_provider(tmp_path):
    harness = PluginOrtHarness(tmp_path, strict_slots=True)
    runner = OnnxRuntimeRunner("cpu", ort=harness.module(), profile=harness.profile())
    loaded = runner.load(descriptor(tmp_path))
    assert loaded.metadata["strictLimitations"] == ["disable_fallback"]
    assert loaded.metadata["provider"] == EP
    runner.close(loaded)
    assert harness.unregister_calls == ["my_ep_registration"]


def test_backend_plugin_profile_descriptor_path_and_release(tmp_path, monkeypatch):
    harness = PluginOrtHarness(tmp_path)
    monkeypatch.setitem(sys.modules, "onnxruntime", harness.module())
    backend = OnnxRuntimeBackend("gpu", profile=harness.profile())
    loaded = backend.load(descriptor(tmp_path))
    outputs, receipt = backend.infer(
        loaded, {"x": np.array([[5.0, 6.0]], dtype=np.float32)}, ["y"]
    )
    assert np.allclose(outputs["y"], [[5.0, 6.0]])
    assert receipt.as_dict()["provider"] == EP
    assert receipt.as_dict()["device"] == "NPU:2"
    assert receipt.as_dict()["engine"] == "onnxruntime"
    assert receipt.as_dict()["target"] is None
    backend.close(loaded)
    assert harness.sessions[0].closed == 1
    assert harness.unregister_calls == ["my_ep_registration"]


def test_plugin_sessions_share_one_registration_and_release_only_after_last_close(tmp_path):
    harness = PluginOrtHarness(tmp_path)
    runner = OnnxRuntimeRunner("cpu", ort=harness.module(), profile=harness.profile())
    first = runner.load(descriptor(tmp_path))
    second = runner.load(descriptor(tmp_path))
    assert len(harness.sessions) == 2
    assert harness.register_calls == [("my_ep_registration", str(harness.lib))]
    assert harness.registered == {"my_ep_registration"}
    assert harness.unregister_calls == []
    assert first.metadata["provider"] == EP
    assert second.metadata["provider"] == EP

    runner.close(first)
    assert harness.sessions[0].closed == 1
    assert harness.sessions[1].closed == 0
    assert harness.registered == {"my_ep_registration"}
    assert harness.unregister_calls == []

    runner.close(second)
    assert harness.sessions[1].closed == 1
    assert harness.unregister_calls == ["my_ep_registration"]
    assert harness.registered == set()
    assert first.handle["session"] is None and second.handle["session"] is None
    assert first.handle["plugin"] is None and second.handle["plugin"] is None
    assert first.metadata["pluginRegistrationReleased"] is True
    assert second.metadata["pluginRegistrationReleased"] is True
    runner.close(second)
    assert harness.unregister_calls == ["my_ep_registration"]


def test_plugin_failed_new_session_keeps_existing_registration_and_can_retry(tmp_path):
    harness = PluginOrtHarness(tmp_path)
    runner = OnnxRuntimeRunner("cpu", ort=harness.module(), profile=harness.profile())
    live = runner.load(descriptor(tmp_path))
    harness.fail_session = True
    with pytest.raises(VisionError) as raised:
        runner.load(descriptor(tmp_path))
    assert raised.value.code == "dnn_device_unavailable"
    assert raised.value.details["registrationStage"] == "create_session"
    assert harness.register_calls == [("my_ep_registration", str(harness.lib))]
    assert harness.registered == {"my_ep_registration"}
    assert harness.unregister_calls == []
    assert live.metadata["pluginRegistrationReleased"] is False
    assert runner.open_model_count == 1

    harness.fail_session = False
    recovered = runner.load(descriptor(tmp_path))
    assert harness.register_calls == [("my_ep_registration", str(harness.lib))]
    assert harness.registered == {"my_ep_registration"}
    assert recovered.metadata["provider"] == EP
    runner.close(live)
    assert harness.unregister_calls == []
    runner.close(recovered)
    assert harness.unregister_calls == ["my_ep_registration"]
    assert harness.registered == set()
