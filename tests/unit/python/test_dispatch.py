# -*- coding: utf-8 -*-
"""3.2: generated registry + one dispatch entry."""
from __future__ import annotations
import types

import json
import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "blender" / "python"))
sys.path.insert(0, str(ROOT / "tests" / "helpers"))

import bpy_stub  # noqa: E402

bpy_stub.install()

from dsh_blender_runtime.kernel import kit  # noqa: E402,F401
from dsh_blender_runtime.kernel.dispatch import api_for, dispatch, resolve_address  # noqa: E402

ADDRESSES = json.loads((ROOT / "contracts" / "derived" / "addresses.json").read_text(encoding="utf-8"))[
    "addresses"
]
OPS = json.loads((ROOT / "contracts" / "derived" / "ops.json").read_text(encoding="utf-8"))["ops"]


def test_registry_has_all_38_addresses():
    assert len(ADDRESSES) == 38
    for address in ADDRESSES:
        assert resolve_address(address) == address
        assert "version" in api_for(address)


def test_dispatch_calls_one_representative_op_per_address(tmp_path):
    K = sys.modules["dsh_rt_kernel"]
    K.paths = types.SimpleNamespace(out_dir=str(tmp_path), workdir=str(tmp_path))
    for address in sorted(ADDRESSES):
        op = "list" if address == "workflow.presets" else "help"
        out = dispatch(address, op)
        assert isinstance(out, dict), address
        assert out.get("ok") is not False or out.get("code") == "human_paused", (address, out)


def test_every_declared_op_is_resolvable_through_its_address():
    for row in OPS:
        table = api_for(row["address"])
        assert row["op"] in table, row


def test_rejects_unknown_non_address_impl_and_retired_core():
    for value in ("nope.missing", "engine", "geometry.sweep_impl", "core.sweep"):
        try:
            resolve_address(value)
        except AttributeError:
            pass
        else:
            raise AssertionError("resolver accepted %r" % value)
        out = dispatch(value, "help")
        assert out["ok"] is False and out["code"] == "invalid_params"


def test_every_retired_core_address_names_its_replacement():
    replacements = {
        "core.kit": "kernel.kit",
        "core.engine": "kernel.engine",
        "core.runner": "kernel.runner",
        "core.worker": "kernel.worker",
        "core.offline_bootstrap": "kernel.offline_bootstrap",
        "core.txn": "workflow.txn",
        "core.gate": "workflow.gate",
        "core.audit": "workflow.audit",
        "core.contract": "workflow.contract",
        "core.planner": "workflow.plan",
        "core.presets": "workflow.presets",
        "core.pipeline": "workflow.pipeline",
        "core.evalharness": "workflow.evalharness",
        "core.motion": "animation.motion",
        "core.sweep": "geometry.sweep",
        "core.perf": "render.perf",
    }
    for old, new in replacements.items():
        try:
            resolve_address(old)
        except AttributeError as exc:
            assert new in str(exc), (old, str(exc))
        else:
            raise AssertionError("resolver accepted %r" % old)
        out = dispatch(old, "help")
        assert out["ok"] is False and out["code"] == "invalid_params"
        assert new in out["root_cause"]


def test_unknown_op_returns_the_failure_envelope():
    out = dispatch("render.qc", "nope")
    assert out["ok"] is False
    assert out["code"] == "invalid_params"
    assert "unknown op" in out["root_cause"]
    assert "help" in out["root_cause"]


def test_generator_check_runs_without_bpy():
    env = dict(os.environ)
    env.pop("PYTHONPATH", None)
    result = subprocess.run(
        ["node", "scripts/gen/python-registry.mjs", "--check"],
        cwd=str(ROOT),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    assert "fresh" in result.stdout
