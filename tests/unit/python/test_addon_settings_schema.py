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


def test_assets_root_schema_is_declared_and_validated():
    assets = schema.SETTINGS_SCHEMA["properties"].get("assets")
    assert assets == {
        "type": "object",
        "required": ["root"],
        "additionalProperties": False,
        "properties": {"root": {"type": "string", "minLength": 1}},
    }, assets
    payload = _valid()
    payload["assets"] = {"root": "/tmp/dsh-assets"}
    assert schema.validate_payload(payload) is None
    old_payload = _valid()
    assert schema.validate_payload(old_payload) is None
    missing = _valid()
    missing["assets"] = {}
    assert schema.validate_payload(missing) == "settings.assets.root missing field root"
    wrong = _valid()
    wrong["assets"] = {"root": 123}
    assert schema.validate_payload(wrong) == "settings.assets.root must be string"
    empty = _valid()
    empty["assets"] = {"root": ""}
    assert schema.validate_payload(empty) == "settings.assets.root must be at least 1 characters"
    extra = _valid()
    extra["assets"] = {"root": "/tmp/dsh-assets", "extra": 1}
    assert schema.validate_payload(extra) == "settings.assets.extra does not allow field extra"
