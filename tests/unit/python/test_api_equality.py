"""2.6: every API table equals the frozen pre-refactor api-surface.json.

The fixture is read-only. Its legacy address is mapped through
contracts/source/python.json (target module name -> legacy domain/module); the
target address is derived, never re-recorded.
"""
from __future__ import annotations

import importlib
import json
import sys
from pathlib import Path

import bpy_stub
import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
RUNTIME = PACKAGE_ROOT / "dsh_blender_runtime"
HELPERS = ROOT / "tests" / "helpers"
FIXTURE = ROOT / "tests" / "fixtures" / "alpha-2d" / "api-surface.json"

sys.path.insert(0, str(PACKAGE_ROOT))
sys.path.insert(0, str(HELPERS))
bpy_stub.install()


@pytest.fixture(autouse=True)
def _restore_cold_imports():
    yield
    for name in [m for m in sys.modules if m == "dsh_blender_runtime" or m.startswith("dsh_blender_runtime.")]:
        del sys.modules[name]
    sys.modules.pop("dsh_rt_kernel", None)


def _source() -> dict:
    return json.loads((ROOT / "contracts" / "source" / "python.json").read_text(encoding="utf-8"))


def _fixture() -> dict[str, dict]:
    data = json.loads(FIXTURE.read_text(encoding="utf-8"))
    return {row["legacy_address"]: row for row in data["modules"]}


def test_every_address_matches_the_frozen_surface():
    source = _source()
    rows = _fixture()
    modules = [
        (name, meta)
        for name, meta in sorted(source["modules"].items())
        if name not in source["target"]["nonAddresses"]
    ]
    assert len(modules) == 38
    # Import every address first: contract gains plan_diag when plan is loaded.
    for name, meta in modules:
        importlib.import_module("dsh_blender_runtime.%s.%s" % (meta["targetDomain"], name))
    for name, meta in modules:
        addr = "%s.%s" % (meta["targetDomain"], name)
        legacy = "%s.%s" % (meta["legacyDomain"], meta["legacyModule"])
        module = importlib.import_module("dsh_blender_runtime.%s.%s" % (meta["targetDomain"], name))
        api = module.API
        row = rows[legacy]
        assert api["version"] == row["version"], addr
        assert sorted(key for key in api if key not in ("version", "dispatch")) == sorted(
            row["ops"]
        ), addr
        assert getattr(api, "default_op", "help") == row["default_op"], addr
