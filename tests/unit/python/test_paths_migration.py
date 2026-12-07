# -*- coding: utf-8 -*-
"""4.2: SessionFacts is the only handoff and the old K names are gone.

The add-on writes one handshake settings block; the runtime applies it through
``facts.install``/``facts.apply`` and reads the immutable object.  There is no
``sys.modules`` scan for an add-on settings module, no reverse injection of
``K.win_path``-style attributes and no ``LAST_*`` staging.
"""

from __future__ import annotations

import sys
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "blender" / "python"))

import bpy_stub  # noqa: E402

bpy_stub.install()

from dsh_blender_runtime.kernel import facts, paths  # noqa: E402

ADDON = ROOT / "blender" / "addon" / "dsh_blender_bridge"

OLD_PATH_NAMES = (
    "win_path",
    "wsl_path",
    "blend_path",
    "slashes",
    "run",
    "stage",
    "progress",
    "reload_modules",
    "reload",
    "out_dir",
    "workdir",
)
OLD_FACT_NAMES = (
    "out_dir",
    "runtime_dir",
    "workdir",
    "dsh_env",
    "dsh_distro",
    "env",
    "run_id",
    "session",
    "outdir_env",
)


@pytest.fixture(autouse=True)
def _isolated_session():
    facts.reset()
    yield
    facts.reset()


def _kernel():
    return types.ModuleType("dsh_rt_kernel")


def test_facts_survive_removing_the_addon_settings_module(monkeypatch):
    """A monkeypatched or deleted settings module must not feed the facts."""
    K = _kernel()
    facts.install(K, {"DSH_RUN_ID": "r", "DSH_SESSION": "s", "DSH_ARGS": '["a"]'})
    baseline = facts.current()

    fake = types.ModuleType("dsh_blender_bridge.settings_apply")
    fake.LAST_ENV = {"os": "linux", "distro": "Arch", "home": "/home/fake"}
    fake.LAST_DIAGNOSTICS = {"note": "stale"}
    monkeypatch.setitem(sys.modules, "dsh_blender_bridge.settings_apply", fake)
    assert facts.current() is baseline
    assert facts.current().run_id == "r" and facts.current().session == "s"

    monkeypatch.delitem(sys.modules, "dsh_blender_bridge.settings_apply", raising=False)
    assert facts.current() is baseline
    assert not (ADDON / "settings_apply.py").exists()


def test_old_reverse_injected_names_are_absent_and_args_remain():
    K = _kernel()
    facts.install(K, {"DSH_ARGS": '["a", "b"]'})
    paths.install(K, env={"os": "windows", "distro": "Ubuntu"}, out_dir="/out")

    for name in OLD_PATH_NAMES + OLD_FACT_NAMES:
        assert not hasattr(K, name), name
        with pytest.raises(AttributeError):
            getattr(K, name)
    assert K.args == ["a", "b"]
    assert K.paths.win_path("D:/work/x") == "D:\\work\\x"
    assert K.paths.out_dir == "/out" and K.paths.runtime_dir == ""
    assert K.facts.os == "windows" and K.facts.distro == "Ubuntu"
    assert K.facts.run_id is None


def test_partial_facts_do_not_delete_existing_keys():
    K = _kernel()
    facts.install(K, {"DSH_RUN_ID": "r", "DSH_SESSION": "s", "DSH_ARGS": '["a"]'})
    facts.apply(K, os="linux")
    assert K.facts.os == "linux"
    assert K.facts.run_id == "r" and K.facts.session == "s"
    assert K.args == ["a"]

    facts.apply_session(capture={"shading": "SOLID"})
    facts.apply_session(diagnostics={"note": "kept"})
    current = facts.current()
    assert current.capture == {"shading": "SOLID"}
    assert current.diagnostics == {"note": "kept"}
    assert current.engine == {}


# -- the listed live call sites go through K.paths ---------------------------

import importlib  # noqa: E402
import json  # noqa: E402


@pytest.fixture
def kernel_with_paths(monkeypatch, tmp_path):
    K = types.ModuleType("dsh_rt_kernel")
    paths.install(
        K,
        env={"os": "windows", "distro": "Ubuntu", "home": "C:/Users/test"},
        out_dir=str(tmp_path / "out"),
    )
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", K)
    return K


def test_gate_spec_path_and_out_json_use_k_paths(kernel_with_paths, tmp_path):
    K = kernel_with_paths
    spec_file = tmp_path / "spec.json"
    spec_file.write_text(
        json.dumps({"name": "migrated", "units": "mm", "gates": [{"id": "g", "op": "audit_scene"}]}),
        encoding="utf-8",
    )
    K.paths.win_path = lambda p: str(spec_file) if p == "/mnt/x/spec.json" else p
    plan = importlib.import_module("dsh_blender_runtime.workflow.gate.plan")
    data, source, _md5 = plan._load_spec(spec_path="/mnt/x/spec.json")
    assert data["name"] == "migrated"
    assert source == "file:" + str(spec_file)

    run = importlib.import_module("dsh_blender_runtime.workflow.gate.run")
    out_file = tmp_path / "gate-result.json"
    K.paths.win_path = lambda p: str(out_file)
    payload = run._gate_write_json({"verdict": "pass"}, "/mnt/x/gate-result.json")
    assert payload["out_json"] == str(out_file)
    assert json.loads(out_file.read_text(encoding="utf-8")) == {"verdict": "pass"}


def test_blockout_path_branches_use_k_paths(kernel_with_paths, tmp_path):
    K = kernel_with_paths
    mapped = str(tmp_path / "mapped")
    blockout = importlib.import_module("dsh_blender_runtime.geometry.blockout.common")
    blockout._K = K
    K.paths.win_path = lambda p: mapped if p.startswith("/mnt/") else p
    assert blockout._win("/mnt/d/part.obj") == mapped
    assert blockout._root_outdir(None) == K.paths.out_dir
    assert blockout._root_outdir("/mnt/d/out") == mapped


def test_visualreport_path_branches_use_k_paths(kernel_with_paths, tmp_path):
    K = kernel_with_paths
    mapped = str(tmp_path / "mapped")
    visualreport = importlib.import_module("dsh_blender_runtime.render.visualreport.common")
    visualreport._K = K
    K.paths.win_path = lambda p: mapped if p.startswith("/mnt/") else p
    assert visualreport._win("/mnt/d/ref.png") == mapped
    assert visualreport._root_outdir(None) == K.paths.out_dir
    assert visualreport._root_outdir("/mnt/d/out") == mapped
