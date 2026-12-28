# -*- coding: utf-8 -*-
"""4.1: one SessionFacts object and one Paths object."""
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "blender" / "python"))

from dsh_blender_runtime.kernel import facts, paths  # noqa: E402


@pytest.fixture(autouse=True)
def _isolated_session():
    facts.reset()
    yield
    facts.reset()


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


def test_engine_preference_comes_from_the_session_record():
    facts.apply_session(engine={"default": "cycles"})
    assert facts.from_environment({}).engine["default"] == "cycles"


def test_pause_safe_capture_defaults_are_preserved():
    facts.apply_session(capture={"shading": "SOLID", "overlays": False})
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


def test_assets_root_defaults_empty_and_does_not_derive_from_home_vars():
    got = facts.from_environment({})
    assert got.assets_root == ""
    got2 = facts.from_environment(
        {
            "DSH_BLENDER_HOME": "/blender-home",
            "DSH_BLENDER_PROFILE_HOME": "/profile-home",
            "DSH_BLENDER_SHARED_HOME": "/shared-home",
            "DSH_HOME": "/dsh-home",
        }
    )
    assert got2.assets_root == ""


def test_assets_root_comes_from_asset_env_and_apply_session_hot_update():
    got = facts.from_environment({"DSH_ASSET_ROOT": "/tmp/dsh-assets-a"})
    assert got.assets_root == "/tmp/dsh-assets-a"
    facts.apply_session(assets={"root": "/tmp/dsh-assets-b"})
    assert facts.current().assets_root == "/tmp/dsh-assets-b"
    assert facts.from_environment({}).assets_root == "/tmp/dsh-assets-b"
    facts.apply_session(assets={"root": "/tmp/dsh-assets-c"})
    assert facts.current().assets_root == "/tmp/dsh-assets-c"


def test_install_reads_process_asset_root_when_payload_omits_or_blanks_it(monkeypatch, tmp_path):
    real_root = str(tmp_path / "real-process-assets")
    session_root = str(tmp_path / "session-hot-assets")
    monkeypatch.setenv("DSH_ASSET_ROOT", real_root)
    payloads = (
        {"DSH_RUN_ID": "r1", "DSH_ARGS": '["a"]'},
        {"DSH_RUN_ID": "r2", "DSH_ARG": "ignored", "DSH_ASSET_ROOT": "", "DSH_ARGS": '["b"]'},
    )
    for payload, expected_args in zip(payloads, (["a"], ["b"])):
        K = _kernel()
        got = facts.install(K, payload)
        assert got.assets_root == real_root
        assert K.facts.assets_root == real_root
        assert facts.current().assets_root == real_root
        assert K.args == expected_args
        if "DSH_ARG" in payload:
            assert got.env["DSH_ARG"] == "ignored"

    facts.apply_session(assets={"root": session_root})
    assert facts.current().assets_root == session_root
    assert facts.from_environment({}).assets_root == session_root
    K2 = _kernel()
    hot = facts.install(K2, {"DSH_RUN_ID": "r3"})
    assert hot.assets_root == session_root
    assert K2.facts.assets_root == session_root

    facts.reset()
    monkeypatch.delenv("DSH_ASSET_ROOT", raising=False)
    assert facts.from_environment({}).assets_root == ""
