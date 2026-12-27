"""Legacy selection/collection operator wiring regression (Red/Green)."""

from __future__ import annotations

import importlib
from types import SimpleNamespace

import bpy_stub

bpy = bpy_stub.install()
operators = importlib.import_module("blender.addon.dsh_blender_bridge.ui.operators")
selection = importlib.import_module("blender.addon.dsh_blender_bridge.commands.selection")


class _Self:
    def __init__(self):
        self.reports = []

    def report(self, level, message):
        self.reports.append((set(level), str(message)))


def _context(**attrs):
    base = {
        "selected_objects": [SimpleNamespace(name="Cube")],
        "scene": SimpleNamespace(
            name="Scene",
            dshbb_collection_target=SimpleNamespace(name="SetA"),
        ),
        "area": None,
    }
    base.update(attrs)
    return SimpleNamespace(**base)


def _selection_result(ok=True, seq=11):
    if ok:
        return {
            "ok": True,
            "seq": seq,
            "payload": {"selection": {"kind": "objects", "count": 1}},
        }
    return {
        "ok": False,
        "error": "HTTP 500",
        "payload": {"selection": {"kind": "objects", "count": 1}},
    }


def _collection_result(ok=True, seq=12, collection="SetA"):
    if ok:
        return {
            "ok": True,
            "seq": seq,
            "payload": {
                "selection": {
                    "kind": "collections",
                    "count": 1,
                    "collection": collection,
                }
            },
        }
    return {
        "ok": False,
        "error": "collection_not_found",
        "payload": {
            "selection": {
                "kind": "collections",
                "count": 1,
                "collection": collection,
            }
        },
    }


def test_legacy_selection_operator_execute_passes_context_to_command(monkeypatch):
    calls = []

    def spy_send_selection_to_dsh(ctx, timeout=3.0):
        calls.append({"ctx": ctx, "timeout": timeout})
        return _selection_result(True, 11)

    monkeypatch.setattr(operators, "send_selection_to_dsh", spy_send_selection_to_dsh)
    ctx = _context()
    assert operators.DSHBB_OT_SendSelectionToDSH.poll(ctx) is True
    op = operators.DSHBB_OT_SendSelectionToDSH()
    reports = []
    op.report = lambda level, message: reports.append((set(level), str(message)))
    status = op.execute(ctx)
    assert status == {"FINISHED"}
    assert len(calls) == 1
    assert calls[0]["ctx"] is ctx
    assert reports and "11" in reports[-1][1]


def test_legacy_collection_operator_execute_passes_context_and_collection_name(monkeypatch):
    calls = []

    def spy_send_collection_to_dsh(ctx, collection=None, timeout=3.0):
        calls.append({"ctx": ctx, "collection": collection, "timeout": timeout})
        return _collection_result(True, 12, "SetA")

    monkeypatch.setattr(operators, "send_collection_to_dsh", spy_send_collection_to_dsh)
    ctx = _context()
    assert operators.DSHBB_OT_SendCollectionToDSH.poll(ctx) is True
    op = operators.DSHBB_OT_SendCollectionToDSH()
    reports = []
    op.report = lambda level, message: reports.append((set(level), str(message)))
    status = op.execute(ctx)
    assert status == {"FINISHED"}
    assert len(calls) == 1
    assert calls[0]["ctx"] is ctx
    assert calls[0]["collection"] == "SetA"
    assert reports and "SetA" in reports[-1][1]


def test_legacy_selection_operator_reports_failure_and_keeps_finished(monkeypatch):
    def spy_send_selection_to_dsh(ctx, timeout=3.0):
        return _selection_result(False)

    monkeypatch.setattr(operators, "send_selection_to_dsh", spy_send_selection_to_dsh)
    op = operators.DSHBB_OT_SendSelectionToDSH()
    reports = []
    op.report = lambda level, message: reports.append((set(level), str(message)))
    status = op.execute(_context())
    assert status == {"FINISHED"}
    assert reports and any("WARNING" in level for level, _message in reports)
    assert "HTTP 500" in reports[-1][1]


def test_legacy_collection_operator_reports_failure_and_keeps_finished(monkeypatch):
    def spy_send_collection_to_dsh(ctx, collection=None, timeout=3.0):
        return _collection_result(False, collection="SetA")

    monkeypatch.setattr(operators, "send_collection_to_dsh", spy_send_collection_to_dsh)
    op = operators.DSHBB_OT_SendCollectionToDSH()
    reports = []
    op.report = lambda level, message: reports.append((set(level), str(message)))
    status = op.execute(_context())
    assert status == {"FINISHED"}
    assert reports and any("WARNING" in level for level, _message in reports)
    assert "collection_not_found" in reports[-1][1]


def test_legacy_command_signatures_still_require_real_ctx_and_collection_kw():
    import inspect

    selection_sig = inspect.signature(selection.send_selection_to_dsh)
    collection_sig = inspect.signature(selection.send_collection_to_dsh)
    assert list(selection_sig.parameters) == ["ctx", "timeout"]
    assert list(collection_sig.parameters) == ["ctx", "collection", "timeout"]
    assert selection_sig.parameters["ctx"].default is inspect.Parameter.empty
    assert collection_sig.parameters["ctx"].default is inspect.Parameter.empty
    assert "collection_name" not in collection_sig.parameters
