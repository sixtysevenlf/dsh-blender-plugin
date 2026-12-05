"""The domain moves preserve each API table without a real Blender process.

Task 2.4 moves motion/sweep/perf to their target domains.  The pre-refactor fixture is
keyed by the legacy address, so compare through that stable name while the
import path and K.api address use the target domain.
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
    "animation.motion": "motion",
    "geometry.sweep": "sweep",
    "render.perf": "perf",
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

    rows = {}
    for address, legacy in json.loads(sys.argv[2]).items():
        module = importlib.import_module("dsh_blender_runtime." + address)
        api = module.API
        rows[legacy] = {
            "version": api.get("version"),
            "ops": sorted(key for key in api if key not in ("version", "dispatch")),
            "default_op": getattr(api, "default_op", "help"),
        }
    print(json.dumps(rows, ensure_ascii=False))
    """
)


def _run() -> subprocess.CompletedProcess:
    env = os.environ.copy()
    env.pop("PYTHONPATH", None)
    return subprocess.run(
        [sys.executable, "-c", SWEEP, str(ROOT), json.dumps(TARGETS)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        env=env,
    )


def test_each_moved_address_imports_and_keeps_its_api_table():
    result = _run()
    assert result.returncode == 0, result.stderr
    actual = json.loads(result.stdout.strip().splitlines()[-1])
    expected = {
        row["module"]: row
        for row in json.loads(FIXTURE.read_text(encoding="utf-8"))["modules"]
        if row["module"] in TARGETS.values()
    }
    assert set(expected) == set(TARGETS.values())
    for legacy, row in actual.items():
        assert row["version"] == expected[legacy]["version"], legacy
        assert row["ops"] == expected[legacy]["ops"], legacy
        assert row["default_op"] == expected[legacy]["default_op"], legacy
