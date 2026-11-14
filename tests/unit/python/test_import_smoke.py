# -*- coding: utf-8 -*-
"""Import smoke checks replacing the legacy modules_selftest.py (no Blender).

modules_selftest.py used to run inside Blender and call K.dsh_*_api for nine
modules. That is a Blender-integration concern (the APIs are only assembled by
the kernel inside Blender) and it is now covered by the Blender E2E layer and by
per-module unit tests. What remains valuable on every PR is cheaper and stricter:

  1. every Python file in the repo compiles (syntax gate, no bpy import);
  2. no top-level runtime/*.py module exists: every public name lives in a
      domain package, so a flat file cannot silently grow a second copy;
  3. the modules that only need bpy + the kernel import cleanly against the
     maintained bpy stub, and expose their documented entry points;
  4. modules that genuinely need bmesh / numpy keep failing with that exact
     dependency name -- the boundary is pinned, not papered over with skips.

Real behaviour is exercised by tests/unit/python/test_*.py (logic) and
tests/e2e/blender (inside Blender). This file never claims Blender coverage.
"""
import importlib
import importlib.util
import sys
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "py"
RUNTIME = PACKAGE_ROOT / "dsh_runtime"

IMPORTABLE = {
    "dsh_runtime.core.contract": ["CONTRACT_VERSION", "c_check_interface", "c_evidence", "c_ledger"],
    "dsh_runtime.core.gate": ["GATE_VERSION", "gate_dispatch", "gate_help", "gate_run", "_eval_node"],
    "dsh_runtime.core.txn": ["TXN_VERSION", "t_dispatch", "t_help", "t_ops"],
    "dsh_runtime.render.view": ["VIEW_VERSION", "host_scene_items", "host_capture", "capture"],
    "dsh_runtime.export.deliver": ["DELIVER_VERSION", "d_dispatch", "d_ops", "deliver_export"],
    "dsh_runtime.geometry.generator": ["GENERATOR_VERSION", "generator_dispatch", "generator_help", "generator_run"],
    "dsh_runtime.geometry.uv_tools": ["UV_VERSION", "uv_dispatch", "uv_help", "uv_unwrap"],
    "dsh_runtime.core.runner": ["RUNNER_VERSION", "dsh_loop_start", "dsh_loop_status", "dsh_loop_help"],
    "dsh_runtime.core.planner": ["PLAN_VERSION", "p_dispatch", "p_help", "p_build"],
    "dsh_runtime.core.presets": ["PRESET_VERSION", "p_dispatch", "p_help", "p_apply"],
    "dsh_runtime.core.perf": ["PERF_VERSION", "dsh_perf_analyze", "dsh_perf_apply", "dsh_perf_help"],
    "dsh_runtime.core.offline_bootstrap": ["boot"],
}

BLENDER_ONLY = {
    "dsh_runtime.geometry.geo": "bmesh",
    "dsh_runtime.geometry.mesh_fix": "bmesh",
    "dsh_runtime.render.montage": "numpy",
    "dsh_runtime.render.qc": "numpy",
}


@pytest.fixture(scope="module")
def booted_runtime():
    """Install the bpy stub, a stub kernel and the real kernel kit once."""
    sys.path.insert(0, str(ROOT))
    sys.path.insert(0, str(PACKAGE_ROOT))
    sys.path.insert(0, str(ROOT / "tests" / "helpers"))
    import bpy_stub
    bpy_stub.install()
    kernel = types.ModuleType("dsh_rt_kernel")
    sys.modules.setdefault("dsh_rt_kernel", kernel)
    kit_path = RUNTIME / "core" / "kit.py"
    exec(compile(kit_path.read_text(encoding="utf-8"), str(kit_path), "exec"), {})
    # Keep the bpy stub installed: other add-on test modules import it at module
    # import time and rely on sys.modules["bpy"] staying mapped for the session.
    yield


def python_files():
    for base in (RUNTIME, ROOT / "runtime", ROOT / "extension", ROOT / "tests"):
        for path in sorted(base.rglob("*.py")):
            if "__pycache__" in path.parts:
                continue
            yield path


def test_every_python_file_compiles():
    files = list(python_files())
    assert len(files) > 100, f"only {len(files)} python files found under py/runtime/extension/tests"
    for path in files:
        source = path.read_text(encoding="utf-8")
        compile(source, str(path), "exec")


def test_runtime_has_no_flat_modules():
    flat = sorted(path.name for path in PACKAGE_ROOT.glob("*.py"))
    assert flat == [], f"flat package modules must be gone after the domain split: {flat}"
    assert sorted(p.name for p in PACKAGE_ROOT.iterdir()) == ["dsh_runtime"]


def test_importable_modules_expose_documented_entry_points(booted_runtime):
    for name, expected in IMPORTABLE.items():
        module = importlib.import_module(name)
        missing = [attr for attr in expected if not hasattr(module, attr)]
        assert not missing, f"{name} lost {missing}"


def test_blender_only_dependencies_fail_by_name(booted_runtime, monkeypatch):
    # Honest boundary: these import bmesh/numpy and cannot run outside Blender.
    # The assertion pins the dependency name instead of skipping silently.
    # A developer venv may also carry numpy for type checking; simulate its
    # absence so the boundary is still exercised rather than skipped.
    numpy_installed = importlib.util.find_spec("numpy") is not None
    for name, dependency in BLENDER_ONLY.items():
        if dependency == "numpy" and numpy_installed:
            monkeypatch.setitem(sys.modules, "numpy", None)
        with pytest.raises(ModuleNotFoundError) as excinfo:
            importlib.import_module(name)
        assert excinfo.value.name == dependency, f"{name} failed for {excinfo.value.name!r}, expected {dependency!r}"


def test_domain_module_is_the_only_implementation(booted_runtime):
    gate = importlib.import_module("dsh_runtime.core.gate")
    assert gate.gate_dispatch.__module__.startswith("dsh_runtime.core.gate")
    assert gate.gate_run.__module__.startswith("dsh_runtime.core.gate")
