# -*- coding: utf-8 -*-
"""4.1: one SessionFacts object and one Paths object."""
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "blender" / "python"))

from dsh_blender_runtime.kernel import facts, paths  # noqa: E402


@pytest.fixture(autouse=True)
def _isolated_session(monkeypatch):
    for name, module in list(sys.modules.items()):
        if name in ("dsh_blender_bridge.settings_apply", "dsh_blender_bridge.session.settings") or name.endswith((".settings_apply", ".session.settings")):
            monkeypatch.delitem(sys.modules, name, raising=False)


def _kernel():
    return types.ModuleType("dsh_rt_kernel")


def test_facts_defaults_are_stable_without_a_session():
    got = facts.from_environment({})
    assert got.dsh_distro == "Ubuntu"
    assert got.run_id is None and got.session is None and got.outdir_env is None
    assert got.env == {}
    assert got.dsh_env == {}
    assert (got.os, got.distro, got.home) == ("windows", "Ubuntu", "")
    assert got.engine == {} and got.capture == {} and got.diagnostics == {}
    assert got.features == frozenset() and got.runtime == {}


def _session_record(monkeypatch, **attrs):
    import types
    module = types.ModuleType("dsh_blender_bridge.settings_apply")
    for key, value in attrs.items():
        setattr(module, "LAST_" + key.upper(), value)
    monkeypatch.setitem(sys.modules, module.__name__, module)
    return module


def test_engine_preference_comes_from_the_session_record(monkeypatch):
    _session_record(monkeypatch, engine={"default": "cycles"})
    assert facts.from_environment({}).engine["default"] == "cycles"


def test_pause_safe_capture_defaults_are_preserved(monkeypatch):
    _session_record(monkeypatch, capture={"shading": "SOLID", "overlays": False})
    got = facts.from_environment({})
    assert got.capture["shading"] == "SOLID"
    assert got.capture["overlays"] is False


def test_headless_defaults_are_stable():
    got = facts.from_environment({"DSH_RUN_ID": "r"})
    assert got.os == "windows" and got.distro == "Ubuntu" and got.home == ""
    assert got.runtime == {} and got.features == frozenset()


def test_apply_partial_facts_deletes_nothing():
    K = _kernel()
    facts.install(K, {"DSH_RUN_ID": "r", "DSH_ARGS": '["a"]'})
    facts.apply(K, os="linux")
    assert K.facts.os == "linux"
    assert K.facts.run_id == "r" and K.args == ["a"]


def test_facts_read_the_environment_and_args():
    K = _kernel()
    facts.install(K, {"DSH_RUN_ID": "r1", "DSH_SESSION": "s1", "DSH_OUTDIR": "/o", "DSH_ARGS": '["a"]'})
    assert K.facts.run_id == "r1" and K.facts.session == "s1"
    assert K.facts.outdir_env == "/o"
    assert K.args == ["a"]


def test_paths_exposes_the_nineteen_attributes():
    p = paths.Paths(env={"os": "windows", "distro": "Ubuntu"}, out_dir="/out", runtime_dir="/rt")
    for name in (
        "win_path",
        "wsl_path",
        "blend_path",
        "slashes",
        "run",
        "stage",
        "progress",
        "reload_modules",
        "reload",
    ):
        assert callable(getattr(p, name)), name
    assert p.out_dir == "/out" and p.runtime_dir == "/rt" and p.workdir == "/out"


def test_path_conversion_windows_and_wsl():
    win = paths.Paths(env={"os": "windows", "distro": "Ubuntu"})
    assert win.win_path("D:/work/x") == "D:\\work\\x"
    assert win.wsl_path("D:\\work\\x") == "/mnt/d/work/x"
    assert win.slashes("a/b") == "a\\b"
    posix = paths.Paths(env={"os": "linux", "distro": "Ubuntu"})
    previous_bpy = sys.modules.get("bpy")
    bpy = types.ModuleType("bpy")
    bpy.data = types.SimpleNamespace(filepath="")
    sys.modules["bpy"] = bpy
    try:
        assert posix.win_path("/tmp/x") == "/tmp/x"
        assert posix.wsl_path("/tmp/x") == "/tmp/x"
    finally:
        if previous_bpy is not None:
            sys.modules["bpy"] = previous_bpy
        else:
            sys.modules.pop("bpy", None)
