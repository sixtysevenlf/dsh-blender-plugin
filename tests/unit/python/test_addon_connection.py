"""6.1: the connection layer is importable without bpy and owns one send lock."""

from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
CONNECTION = ROOT / "blender" / "addon" / "dsh_blender_bridge" / "connection" / "__init__.py"


def _load():
    spec = importlib.util.spec_from_file_location("dshbb_connection_under_test", CONNECTION)
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)
    return module


def test_connection_imports_without_bpy():
    original = sys.modules.pop("bpy", None)
    try:
        module = _load()
        assert "bpy" not in sys.modules
        assert module.WebSocketClient is not None
    finally:
        if original is not None:
            sys.modules["bpy"] = original


def test_connection_has_one_send_lock():
    module = _load()
    client = module.WebSocketClient("127.0.0.1", 1)
    assert client._send_lock is not None
    assert sum(1 for name in vars(client) if name == "_send_lock") == 1
