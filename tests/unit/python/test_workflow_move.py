"""The workflow move keeps a bpy-free path intact.

The migration-only API surface oracle was retired in 9.3; this permanent test
keeps the workflow pipeline importable without bpy or the kernel.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]


def _run(args: list[str]) -> subprocess.CompletedProcess:
    env = os.environ.copy()
    env.pop("PYTHONPATH", None)
    return subprocess.run(
        [sys.executable, *args],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
    )


def test_pipeline_imports_without_bpy_or_the_kernel():
    code = (
        "import importlib, sys; "
        "sys.path[:0] = [%r, %r]; "
        "importlib.import_module('dsh_blender_runtime.workflow.pipeline'); "
        "assert 'bpy' not in sys.modules; "
        "assert 'dsh_rt_kernel' not in sys.modules"
    ) % (str(ROOT / "blender" / "python"), str(ROOT / "tests" / "helpers"))
    result = _run(["-c", code])
    assert result.returncode == 0, result.stderr
