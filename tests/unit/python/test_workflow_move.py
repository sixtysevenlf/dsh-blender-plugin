"""The workflow move keeps every public API table and a bpy-free path intact.

Task 2.3 moves txn/gate/audit/contract/planner/presets/pipeline/evalharness
out of ``core``.  The facade and its ``_impl`` sibling move together, so the
public tables must still match the frozen pre-refactor API surface after mapping the one
renamed module (``plan`` was ``planner``).
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import textwrap
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
FIXTURE = ROOT / "tests" / "fixtures" / "alpha-2d" / "api-surface.json"
TARGETS = {
    "txn": "txn",
    "gate": "gate",
    "audit": "audit",
    "contract": "contract",
    "plan": "planner",
    "presets": "presets",
    "pipeline": "pipeline",
    "evalharness": "evalharness",
}

SWEEP = textwrap.dedent(
    """
    import importlib
    import json
    import sys

    root = sys.argv[1]
    sys.path[:0] = [root + "/blender/python", root + "/tests/helpers"]
    import bpy_stub
    bpy_stub.install()

    targets = json.loads(sys.argv[2])
    modules = {
        target: importlib.import_module("dsh_blender_runtime.workflow." + target)
        for target in targets
    }
    rows = {}
    for target, legacy in targets.items():
        api = modules[target].API
        rows[legacy] = {
            "version": api.get("version"),
            "ops": sorted(key for key in api if key not in ("version", "dispatch")),
            "default_op": getattr(api, "default_op", "help"),
        }

    plan = importlib.import_module("dsh_blender_runtime.workflow.plan")
    help_text = plan.API["help"]()
    print(json.dumps({"rows": rows, "help": help_text}, ensure_ascii=False))
    """
)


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


def test_every_workflow_api_table_matches_the_s0_surface():
    result = _run(["-c", SWEEP, str(ROOT), json.dumps(TARGETS)])
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout.strip().splitlines()[-1])
    expected = {
        row["module"]: row
        for row in json.loads(FIXTURE.read_text(encoding="utf-8"))["modules"]
        if row["module"] in TARGETS.values()
    }
    assert set(expected) == set(TARGETS.values())
    for legacy, row in payload["rows"].items():
        assert row["version"] == expected[legacy]["version"], legacy
        assert row["ops"] == expected[legacy]["ops"], legacy
        assert row["default_op"] == expected[legacy]["default_op"], legacy


def test_a_representative_workflow_op_still_answers():
    result = _run(["-c", SWEEP, str(ROOT), json.dumps(TARGETS)])
    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout.strip().splitlines()[-1])
    help_text = payload["help"]
    assert isinstance(help_text, str)
    assert '"plan"' in help_text or '"version"' in help_text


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
