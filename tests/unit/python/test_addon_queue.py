"""6.2: bounded FIFO queue, overflow failure and structured stop (no bpy)."""

from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
QUEUE_PATH = ROOT / "blender" / "addon" / "dsh_blender_bridge" / "session" / "queue.py"


def _load():
    # queue.py imports the shared failure builder; keep the standalone load
    # path working without importing the add-on package (or bpy).
    sys.path.insert(0, str(QUEUE_PATH.parents[1]))
    spec = importlib.util.spec_from_file_location("dshbb_queue_under_test", QUEUE_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_queue_is_fifo_and_bounded():
    module = _load()
    queue = module.CommandQueue(capacity=2)
    assert queue.put(("a", None, None)) is None
    assert queue.put(("b", None, None)) is None
    overflow = queue.put(("c", None, None))
    assert overflow["status"] == "error"
    assert overflow["ok"] is False
    assert overflow["code"] == "busy"
    assert overflow["stage"] == "queue"
    assert overflow["retryable"] is True
    assert overflow["capacity"] == 2
    assert queue.qsize() == 2
    assert queue.get_nowait()[0] == "a"
    assert queue.get_nowait()[0] == "b"
    assert queue.get_nowait() is None


def test_non_empty_stop_sends_one_failure_per_pending_request():
    module = _load()
    queue = module.CommandQueue()
    sent = []
    queue.put(("a", sent.append, "req-a"))
    queue.put(("b", sent.append, "req-b"))
    queue.stop()
    assert queue.qsize() == 0
    assert queue.get_nowait() is None
    assert [json.loads(raw)["requestId"] for raw in sent] == ["req-a", "req-b"]
    for raw in sent:
        failure = json.loads(raw)
        assert failure["status"] == "error"
        assert failure["ok"] is False
        assert failure["code"] == "queue_stopped"
        assert failure["stage"] == "queue"
        assert failure["retryable"] is False
        assert failure["fix"]
    before = len(sent)
    queue.stop()
    assert len(sent) == before


def test_stop_is_idempotent_and_new_puts_stay_rejected():
    module = _load()
    queue = module.CommandQueue()
    queue.put(("a", None, None))
    queue.stop()
    queue.stop()
    failure = queue.put(("b", None, None))
    assert failure["status"] == "error"
    assert failure["ok"] is False
    assert failure["code"] == "queue_stopped"
    assert failure["stage"] == "queue"
    assert failure["retryable"] is False


def test_queue_imports_without_bpy():
    original = sys.modules.pop("bpy", None)
    try:
        _load()
        assert "bpy" not in sys.modules
    finally:
        if original is not None:
            sys.modules["bpy"] = original
