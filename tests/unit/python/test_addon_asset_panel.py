"""D8 Asset Browser panel/operator tests (Red/Green)."""

from __future__ import annotations

import ast
import importlib
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import bpy_stub
import pytest

bpy = bpy_stub.install()
operators = importlib.import_module("blender.addon.dsh_blender_bridge.ui.operators")


class _Layout:
    def __init__(self, fail_label=False):
        self.labels = []
        self.operators = []
        self.enabled = True
        self.fail_label = fail_label

    def label(self, text="", icon="NONE", **_kw):
        if self.fail_label:
            raise RuntimeError("label failed")
        self.labels.append(str(text))

    def operator(self, idname, text="", icon="NONE", **_kw):
        self.operators.append(
            {"idname": str(idname), "text": str(text), "enabled": bool(self.enabled)}
        )
        return self

    def row(self, **_kw):
        return self

    def box(self, **_kw):
        return self

    def column(self, **_kw):
        return self

    def split(self, **_kw):
        return self

    def separator(self, **_kw):
        return self


class _Rep:
    def __init__(
        self,
        name,
        id_type="OBJECT",
        full_path="",
        full_library_path="",
        local_id=None,
        **attrs,
    ):
        self.name = name
        self.id_type = id_type
        self.full_path = full_path
        self.full_library_path = full_library_path
        self.local_id = local_id
        for key, value in attrs.items():
            setattr(self, key, value)


@pytest.fixture
def display_env(monkeypatch, tmp_path):
    assets_root = tmp_path / "assets"
    dsh_dir = assets_root / "dsh"
    dsh_dir.mkdir(parents=True)
    dsh_path = dsh_dir / "Chair.blend"
    dsh_path.write_bytes(b"BLENDER-v402")
    user_dir = tmp_path / "user"
    user_dir.mkdir()
    user_path = user_dir / "Lamp.blend"
    user_path.write_bytes(b"BLENDER-v402")
    essentials_root = tmp_path / "datafiles" / "assets"
    essentials_dir = essentials_root / "geometry_nodes"
    essentials_dir.mkdir(parents=True)
    essentials_path = essentials_dir / "smooth_by_angle.blend"
    essentials_path.write_bytes(b"BLENDER-v402")

    facts_mod = types.ModuleType("dsh_blender_runtime.kernel.facts")
    state = SimpleNamespace(assets_root=str(assets_root))
    facts_mod.current = lambda: state
    kernel_mod = types.ModuleType("dsh_blender_runtime.kernel")
    kernel_mod.__path__ = []
    kernel_mod.facts = facts_mod
    root_mod = types.ModuleType("dsh_blender_runtime")
    root_mod.__path__ = []
    root_mod.kernel = kernel_mod
    for name, module in (
        ("dsh_blender_runtime", root_mod),
        ("dsh_blender_runtime.kernel", kernel_mod),
        ("dsh_blender_runtime.kernel.facts", facts_mod),
    ):
        monkeypatch.setitem(sys.modules, name, module)
    monkeypatch.setattr(
        bpy.utils,
        "system_resource",
        lambda resource, path="": str(essentials_root) if resource == "DATAFILES" and path == "assets" else "",
        raising=False,
    )
    return SimpleNamespace(
        assets_root=assets_root,
        dsh_path=dsh_path,
        user_path=user_path,
        essentials_path=essentials_path,
        facts=state,
    )


def _panel_module():
    return importlib.import_module("blender.addon.dsh_blender_bridge.ui.panels.asset_browser")


def _panel_class():
    module = _panel_module()
    cls = getattr(module, "DSHBB_PT_AssetBrowser", None)
    assert cls is not None, "DSHBB_PT_AssetBrowser is not defined"
    return cls


def _draw(selected, monkeypatch=None, context_overrides=None):
    layout = _Layout()
    panel = _panel_class()()
    panel.layout = layout
    ctx = SimpleNamespace(
        selected_assets=selected,
        scene=SimpleNamespace(name="Scene"),
        area=None,
        region=None,
        preferences=SimpleNamespace(),
    )
    if context_overrides:
        for key, value in context_overrides.items():
            setattr(ctx, key, value)
    monkeypatch_attr = getattr(panel, "draw", None)
    assert callable(monkeypatch_attr)
    panel.draw(ctx)
    return layout


def test_panel_class_is_asset_browser_tool_sidebar(display_env):
    cls = _panel_class()
    assert cls.bl_space_type == "FILE_BROWSER"
    assert cls.bl_region_type == "TOOL_PROPS"
    assert cls.bl_label == "DSH Assets"
    panels_pkg = importlib.import_module("blender.addon.dsh_blender_bridge.ui.panels")
    assert getattr(panels_pkg, "DSHBB_PT_AssetBrowser", None) is cls
    assert "DSHBB_PT_AssetBrowser" in getattr(panels_pkg, "__all__", [])
    assert operators is not None


def test_panel_does_not_import_integrations():
    panel_path = (
        Path(importlib.import_module("blender.addon.dsh_blender_bridge").__file__).resolve().parent
        / "ui"
        / "panels"
    )
    for path in [panel_path / "asset_browser.py", panel_path / "__init__.py"]:
        source = path.read_text(encoding="utf-8")
        tree = ast.parse(source)
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    assert not alias.name.startswith("integrations")
                    assert ".integrations" not in alias.name
            elif isinstance(node, ast.ImportFrom):
                module = node.module or ""
                assert not module.startswith("integrations")
                assert ".integrations" not in module


def test_draw_empty_selection_shows_empty_state_and_disabled_send(display_env):
    layout = _draw([])
    assert layout.labels
    joined = "\n".join(layout.labels)
    assert any(token in joined for token in ("0", "未选", "没有", "空"))
    send_ops = [op for op in layout.operators if op["idname"] == "dshbb.send_asset_to_dsh"]
    assert send_ops
    assert all(op["enabled"] is False for op in send_ops)
    op_cls = getattr(operators, "DSHBB_OT_SendAssetToDSH", None)
    assert op_cls is not None
    assert op_cls.poll(SimpleNamespace(selected_assets=[])) is False


def test_draw_reads_all_selected_assets_and_shows_fields_count_and_sources(display_env):
    current = _Rep("Current_Chair", "OBJECT", local_id=SimpleNamespace(name="Current"))
    reps = [
        _Rep("Chair", "OBJECT", str(display_env.dsh_path), str(display_env.dsh_path)),
        _Rep("UserLamp", "OBJECT", str(display_env.user_path), str(display_env.user_path)),
        _Rep(
            "Smooth by Angle",
            "NODETREE",
            full_path="",
            full_library_path=str(display_env.essentials_path),
        ),
        current,
    ]
    layout = _draw(
        reps,
        context_overrides={
            # Panel must not depend on the single context.asset to find selection.
            "asset": None,
        },
    )
    joined = "\n".join(layout.labels)
    for rep in reps:
        assert rep.name in joined
    assert "OBJECT" in joined and "NODETREE" in joined
    assert str(display_env.dsh_path) in joined
    assert str(display_env.user_path) in joined
    assert str(display_env.essentials_path) in joined or "Essentials" in joined
    assert any(label in joined for label in ("DSH", "托管"))
    assert "用户库" in joined or "user" in joined.lower()
    assert "当前文件" in joined
    assert "4" in joined
    send_ops = [op for op in layout.operators if op["idname"] == "dshbb.send_asset_to_dsh"]
    assert send_ops and all(op["enabled"] is True for op in send_ops)
    assert current in reps


def test_draw_one_and_twenty_enabled_twenty_one_disabled_with_hint(display_env):
    rep_for = lambda i: _Rep(
        "Asset%02d" % i, "OBJECT", str(display_env.dsh_path), str(display_env.dsh_path)
    )
    one = _draw([rep_for(0)])
    assert any(
        op["idname"] == "dshbb.send_asset_to_dsh" and op["enabled"] is True
        for op in one.operators
    )
    twenty = _draw([rep_for(i) for i in range(20)])
    assert any(
        op["idname"] == "dshbb.send_asset_to_dsh" and op["enabled"] is True
        for op in twenty.operators
    )
    twenty_one = _draw([rep_for(i) for i in range(21)])
    joined = "\n".join(twenty_one.labels)
    assert "20" in joined
    assert "21" in joined
    assert any(
        op["idname"] == "dshbb.send_asset_to_dsh" and op["enabled"] is False
        for op in twenty_one.operators
    )
    op_cls = getattr(operators, "DSHBB_OT_SendAssetToDSH", None)
    assert op_cls.poll(SimpleNamespace(selected_assets=[rep_for(0)])) is True
    assert op_cls.poll(SimpleNamespace(selected_assets=[rep_for(i) for i in range(20)])) is True
    assert op_cls.poll(SimpleNamespace(selected_assets=[rep_for(i) for i in range(21)])) is False


def test_draw_is_read_only_and_catches_draw_errors(display_env, monkeypatch):
    class _ReadOnlyRep(_Rep):
        def asset_generate_preview(self):
            raise AssertionError("panel must not generate thumbnails")

        @property
        def metadata(self):
            raise AssertionError("panel must not parse asset metadata/version")

    rep = _ReadOnlyRep(
        "Chair", "OBJECT", str(display_env.dsh_path), str(display_env.dsh_path)
    )
    layout = _draw([rep])
    assert "Chair" in "\n".join(layout.labels)
    # No scene or selection mutation: context scene lacks mutable dshbb_* attributes.
    assert rep.local_id is None

    recorded = []
    monkeypatch.setattr(
        _panel_module(), "log_panel_error", lambda tb: recorded.append(str(tb)), raising=False
    )

    class _BrokenContext:
        @property
        def selected_assets(self):
            raise RuntimeError("boom-selected-assets")

        scene = SimpleNamespace(name="Scene")

    panel = _panel_class()()
    broken_layout = _Layout()
    panel.layout = broken_layout
    panel.draw(_BrokenContext())
    joined = "\n".join(broken_layout.labels)
    assert "boom-selected-assets" in joined
    assert any(token in joined for token in ("异常", "错误", "Error"))
    assert recorded

    class _BrokenLayoutContext:
        selected_assets = [rep]
        scene = SimpleNamespace(name="Scene")

    panel2 = _panel_class()()
    panel2.layout = _Layout(fail_label=True)
    panel2.draw(_BrokenLayoutContext())


def test_operator_poll_and_execute_reports_success_and_failure(display_env, monkeypatch):
    op_cls = getattr(operators, "DSHBB_OT_SendAssetToDSH", None)
    assert op_cls is not None
    assert op_cls.bl_idname == "dshbb.send_asset_to_dsh"
    rep = _Rep("Chair", "OBJECT", str(display_env.dsh_path), str(display_env.dsh_path))
    ctx = SimpleNamespace(
        selected_assets=[rep],
        area=None,
        scene=SimpleNamespace(name="Scene"),
    )
    assert op_cls.poll(ctx) is True
    assert op_cls.poll(SimpleNamespace()) is False
    assert op_cls.poll(SimpleNamespace(selected_assets=[rep] * 21)) is False

    calls = []
    reports = []

    def fake_send(selected, *args, **kwargs):
        calls.append(list(selected))
        return {
            "ok": True,
            "seq": 9,
            "payload": {"selection": {"kind": "asset", "count": len(selected)}},
        }

    monkeypatch.setattr(operators, "send_asset_to_dsh", fake_send, raising=False)
    op = op_cls()
    op.report = lambda level, message: reports.append((set(level), str(message)))
    status = op.execute(ctx)
    assert status == {"FINISHED"}
    assert calls == [[rep]]
    assert reports and "9" in reports[-1][1]

    calls.clear()
    reports.clear()

    def fake_fail(selected, *args, **kwargs):
        calls.append(list(selected))
        return {
            "ok": False,
            "error": "asset_not_local",
            "stage": "selection",
            "hint": "请先下载到本地库",
        }

    monkeypatch.setattr(operators, "send_asset_to_dsh", fake_fail, raising=False)
    op2 = op_cls()
    op2.report = lambda level, message: reports.append((set(level), str(message)))
    status2 = op2.execute(ctx)
    assert status2 == {"FINISHED"}
    assert calls == [[rep]]
    assert reports and "asset_not_local" in reports[-1][1]
    assert any("WARNING" in level for level, _message in reports)
