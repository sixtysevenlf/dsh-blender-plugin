"""6.2: bounded FIFO queue, overflow failure and structured stop (no bpy)."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
QUEUE_PATH = ROOT / "blender" / "addon" / "dsh_blender_bridge" / "session" / "queue.py"


def _load():
    spec = importlib.util.spec_from_file_location("dshbb_queue_under_test", QUEUE_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_queue_is_fifo_and_bounded():
    module = _load()
    queue = module.CommandQueue(capacity=2)
    assert queue.put("a") is None
    assert queue.put("b") is None
    overflow = queue.put("c")
    assert overflow["status"] == "error"
    assert overflow["code"] == "busy"
    assert overflow["stage"] == "queue"
    assert overflow["retryable"] is True
    assert queue.qsize() == 2
    assert queue.get_nowait() == "a"
    assert queue.get_nowait() == "b"
    assert queue.get_nowait() is None


def test_stop_rejects_with_a_structured_failure():
    module = _load()
    queue = module.CommandQueue()
    queue.put("a")
    queue.stop()
    assert queue.get_nowait() is None
    failure = queue.put("b")
    assert failure["code"] == "queue_stopped"
    assert failure["retryable"] is False
    assert failure["stage"] == "queue"


def test_queue_imports_without_bpy():
    original = sys.modules.pop("bpy", None)
    try:
        _load()
        assert "bpy" not in sys.modules
    finally:
        if original is not None:
            sys.modules["bpy"] = original
