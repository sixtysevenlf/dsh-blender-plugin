"""7.2: the generated settings validator covers every key and rejects bad types."""

from __future__ import annotations

import importlib

import bpy_stub

bpy_stub.install()

schema = importlib.import_module("blender.addon.dsh_blender_bridge.generated.settings_schema")


def _valid():
    return {
        "runtime": {
            "root": "/tmp/runtime",
            "form": "posix",
            "manifest": {},
            "versions": {},
            "manifest_ms": 1,
        },
        "env": {"os": "linux", "distro": "ubuntu"},
        "diagnostics": {"readback_probe": "once", "timings": True},
        "features": ["presence_update"],
        "engine": {"default": "cycles"},
        "capture": {"overlays": False, "background": True, "color_management": False, "shading": "SOLID"},
    }


def test_every_declared_key_is_accepted():
    for key in _valid():
        payload = _valid()
        assert schema.validate_payload(payload) is None, key


def test_unknown_top_level_key_is_ignored():
    payload = _valid()
    payload["future"] = {"anything": True}
    assert schema.validate_payload(payload) is None


def test_wrong_type_is_a_stable_error():
    payload = _valid()
    payload["runtime"] = "not-an-object"
    assert schema.validate_payload(payload) == "settings.runtime must be object"


def test_unknown_runtime_field_is_rejected():
    payload = _valid()
    payload["runtime"]["extra"] = 1
    assert schema.validate_payload(payload) == "settings.runtime.extra does not allow field extra"
