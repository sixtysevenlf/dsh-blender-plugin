# -*- coding: utf-8 -*-
"""3.1: one Result/Failure envelope with the stable code table."""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "blender" / "python"))

from dsh_blender_runtime.kernel import errors  # noqa: E402
from dsh_blender_runtime.kernel.result import (  # noqa: E402
    Failure,
    failure,
    is_failure,
    success,
    unwrap,
)


def test_success_is_the_payload_with_ok_true():
    assert success(answer=42, items=[1]) == {"answer": 42, "items": [1], "ok": True}
    assert success(ok=False)["ok"] is True


def test_failure_has_the_stable_envelope_and_mapping():
    out = failure("invalid_params", "bad width")
    assert out == {
        "ok": False,
        "code": "invalid_params",
        "stage": "config",
        "fix": errors.spec("invalid_params").fix,
        "retryable": False,
        "root_cause": "bad width",
    }
    assert json.loads(json.dumps(out))["code"] == "invalid_params"


def test_unknown_op_failure_names_the_op_without_a_traceback():
    out = failure("invalid_params", "unknown op 'nope' for render.view")
    assert out["ok"] is False
    assert out["code"] == "invalid_params"
    assert "unknown op 'nope'" in out["root_cause"]
    assert out["fix"]


def test_retryable_comes_from_the_code_table():
    assert errors.retryable("human_paused") is True
    assert errors.retryable("invalid_params") is False
    paused = failure("human_paused", "paused")
    assert paused["retryable"] is True
    assert paused["stage"] == "session"


def test_unknown_code_normalizes_to_internal_error():
    out = failure("not_a_code", "boom")
    assert out["code"] == "internal_error"
    assert out["stage"] == "internal"
    assert "boom" == out["root_cause"]


def test_failure_object_is_frozen_and_serializable():
    item = Failure("internal_error", "boom")
    assert item.ok is False
    assert item.to_dict()["code"] == "internal_error"
    assert is_failure(item) and is_failure(item.to_dict())
    try:
        item.code = "x"  # type: ignore[misc]
    except Exception:
        pass
    else:
        raise AssertionError("Failure must be frozen")
    assert unwrap({"ok": True, "v": 1})["v"] == 1
    try:
        unwrap(item.to_dict())
    except RuntimeError as exc:
        assert "boom" in str(exc)
    else:
        raise AssertionError("unwrap must raise for a failure")


def test_errors_and_result_import_without_bpy_or_kernel():
    script = "\n".join(
        [
            "import sys, pathlib",
            "root = pathlib.Path(sys.argv[1])",
            "sys.path.insert(0, str(root / 'blender' / 'python'))",
            "import dsh_blender_runtime.kernel.errors",
            "import dsh_blender_runtime.kernel.result",
            "assert 'bpy' not in sys.modules",
            "assert 'dsh_rt_kernel' not in sys.modules",
            "print('ok')",
        ]
    )
    result = subprocess.run(
        [sys.executable, "-c", script, str(ROOT)],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip().endswith("ok")
