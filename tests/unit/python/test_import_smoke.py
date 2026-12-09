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
import os
import subprocess
import importlib.util
import sys
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
RUNTIME = PACKAGE_ROOT / "dsh_blender_runtime"

IMPORTABLE = {
    "dsh_blender_runtime.workflow.contract": ["CONTRACT_VERSION", "c_check_interface", "c_evidence", "c_ledger"],
    "dsh_blender_runtime.workflow.gate": ["GATE_VERSION", "gate_dispatch", "gate_help", "gate_run", "_eval_node"],
    "dsh_blender_runtime.workflow.txn": ["TXN_VERSION", "t_dispatch", "t_help", "t_ops"],
    "dsh_blender_runtime.render.view": ["VIEW_VERSION", "host_scene_items", "host_capture", "capture"],
    "dsh_blender_runtime.export.deliver": ["DELIVER_VERSION", "d_dispatch", "d_ops", "deliver_export"],
    "dsh_blender_runtime.geometry.generator": ["GENERATOR_VERSION", "generator_dispatch", "generator_help", "generator_run"],
    "dsh_blender_runtime.geometry.uv_tools": ["UV_VERSION", "uv_dispatch", "uv_help", "uv_unwrap"],
    "dsh_blender_runtime.kernel.runner": ["RUNNER_VERSION", "dsh_loop_start", "dsh_loop_status", "dsh_loop_help"],
    "dsh_blender_runtime.workflow.plan": ["PLAN_VERSION", "p_dispatch", "p_help", "p_build"],
    "dsh_blender_runtime.workflow.presets": ["PRESET_VERSION", "p_dispatch", "p_help", "p_apply"],
    "dsh_blender_runtime.render.perf": ["PERF_VERSION", "dsh_perf_analyze", "dsh_perf_apply", "dsh_perf_help"],
    "dsh_blender_runtime.kernel.offline_bootstrap": ["boot"],
}

BLENDER_ONLY = {
    "dsh_blender_runtime.geometry.geo": "bmesh",
    "dsh_blender_runtime.geometry.mesh_fix": "bmesh",
    "dsh_blender_runtime.render.montage": "numpy",
    "dsh_blender_runtime.render.qc": "numpy",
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
    kit_path = RUNTIME / "kernel" / "kit.py"
    exec(compile(kit_path.read_text(encoding="utf-8"), str(kit_path), "exec"), {})
    # Keep the bpy stub installed: other add-on test modules import it at module
    # import time and rely on sys.modules["bpy"] staying mapped for the session.
    yield


def python_files():
    for base in (RUNTIME, ROOT / "runtime", ROOT / "blender" / "addon", ROOT / "tests"):
        for path in sorted(base.rglob("*.py")):
            if "__pycache__" in path.parts:
                continue
            yield path


def test_every_python_file_compiles():
    files = list(python_files())
    assert len(files) > 100, f"only {len(files)} python files found under blender/python/runtime/blender/addon/tests"
    for path in files:
        source = path.read_text(encoding="utf-8")
        compile(source, str(path), "exec")


def test_runtime_has_no_flat_modules():
    flat = sorted(path.name for path in PACKAGE_ROOT.glob("*.py"))
    assert flat == [], f"flat package modules must be gone after the domain split: {flat}"
    assert sorted(p.name for p in PACKAGE_ROOT.iterdir()) == ["dsh_blender_runtime"]


def test_importable_modules_expose_documented_entry_points(booted_runtime):
    for name, expected in IMPORTABLE.items():
        module = importlib.import_module(name)
        missing = [attr for attr in expected if not hasattr(module, attr)]
        assert not missing, f"{name} lost {missing}"


def test_blender_only_dependencies_fail_by_name():
    # Honest boundary: these modules *import* anywhere since 3.1 (API tables are
    # constants), but their bodies still need bmesh/numpy. A fresh interpreter
    # without the bpy stub pins the missing dependency name instead of skipping.
    for name, dependency in BLENDER_ONLY.items():
        code = chr(10).join(
            [
                "import sys",
                "sys.path[:0] = [%r, %r]" % (str(PACKAGE_ROOT), str(ROOT / "tests" / "helpers")),
                "import bpy_stub",
                "bpy_stub.install()",
                # Strip the Blender-only modules the stub provides: the point is
                # to see the *dependency name* the module body needs.
                "for gone in ('bmesh', 'mathutils.bvhtree'):",
                "    sys.modules.pop(gone, None)",
                "sys.modules['numpy'] = None",
                "import dsh_blender_runtime.%s" % name.split("dsh_blender_runtime.", 1)[1],
            ]
        )
        result = subprocess.run(
            [sys.executable, "-c", code],
            cwd=str(ROOT),
            env={**os.environ, "PYTHONPATH": str(PACKAGE_ROOT), "PYTHONIOENCODING": "utf-8"},
            capture_output=True,
            text=True,
        )
        assert result.returncode != 0, f"{name} imported outside Blender"
        assert "ModuleNotFoundError" in result.stderr and dependency in result.stderr, (
            name,
            result.stderr[-400:],
        )


def test_domain_module_is_the_only_implementation(booted_runtime):
    gate = importlib.import_module("dsh_blender_runtime.workflow.gate")
    assert gate.gate_dispatch.__module__.startswith("dsh_blender_runtime.workflow.gate")
    assert gate.gate_run.__module__.startswith("dsh_blender_runtime.workflow.gate")
