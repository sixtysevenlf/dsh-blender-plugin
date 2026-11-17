"""Contract: add-on manifest and entry points without reading package source."""

from __future__ import annotations

import importlib
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
ADDON_DIR = ROOT / "blender" / "addon" / "dsh_blender_bridge"


def test_versions_names_and_entry_points_are_frozen(booted_runtime):
    package = importlib.import_module("blender.addon.dsh_blender_bridge")
    registration = importlib.import_module("blender.addon.dsh_blender_bridge.registration")

    assert not hasattr(package, "bl_info"), "the extension manifest replaced bl_info"
    assert package.ADDON_VERSION == (2, 1, 1)
    assert package.ADDON_PROTOCOL_VERSION == 13
    assert callable(package.register)
    assert callable(package.unregister)
    assert package.register is registration.register
    assert package.unregister is registration.unregister


def test_extension_manifest_matches_the_frozen_version():
    manifest = tomllib.loads((ADDON_DIR / "blender_manifest.toml").read_text(encoding="utf-8"))
    assert manifest["schema_version"] == "1.0.0"
    assert manifest["id"] == "dsh_blender_bridge"
    assert manifest["version"] == "2.1.1"
    assert tuple(int(part) for part in manifest["version"].split(".")) == (2, 1, 1)
    assert manifest["type"] == "add-on"
    assert manifest["blender_version_min"] == "4.2.0"
    assert manifest["license"] == ["SPDX:GPL-3.0-or-later"]
    assert manifest["permissions"]["network"]
    assert manifest["permissions"]["files"]
    assert len(manifest["permissions"]["network"]) <= 64
    assert len(manifest["permissions"]["files"]) <= 64
