# -*- coding: utf-8 -*-
"""Optional-API regression: cross-domain APIs must degrade, not explode.

``kernel.kit.api_optional`` validates the address first, then returns ``None``
only when a valid optional module is unavailable. The visualreport, pipeline and
blockout call sites must use it instead of the strict ``K.api`` getter.
"""

from __future__ import annotations

import importlib
import sys
import types
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "blender" / "python"))
sys.path.insert(0, str(ROOT / "tests" / "helpers"))

import bpy_stub  # noqa: E402

bpy_stub.install()

from dsh_blender_runtime.kernel.dispatch import dispatch  # noqa: E402


def _kit():
    """Resolve the live kit module: earlier unit tests may reload the package."""
    return importlib.import_module("dsh_blender_runtime.kernel.kit")


def _image():
    rgb = np.zeros((16, 16, 3), dtype=np.float32)
    rgb[4:12, 4:12] = 1.0
    alpha = np.ones((16, 16), dtype=np.float32)
    return rgb, alpha


def _write_placeholder(path: Path) -> str:
    path.write_bytes(b"")
    return str(path)


def test_visualreport_degrades_without_qc(monkeypatch, tmp_path):
    vr_api = importlib.import_module("dsh_blender_runtime.render.visualreport.api")
    vr_process = importlib.import_module("dsh_blender_runtime.render.visualreport.process")

    rgb, alpha = _image()
    loader = lambda _path: (rgb, alpha)
    monkeypatch.setattr(vr_api, "_load_rgb_alpha", loader)
    monkeypatch.setattr(vr_process, "_load_rgb_alpha", loader)
    monkeypatch.setattr(
        vr_process,
        "_save_png_rgba",
        lambda _arr, path: {"path": str(path), "bytes": 0, "md5": "test"},
    )
    monkeypatch.setattr(_kit(), "api_optional", lambda _addr: None)

    ref = _write_placeholder(tmp_path / "ref.png")
    render = _write_placeholder(tmp_path / "render.png")
    out = dispatch(
        "render.visualreport",
        "report",
        {"ref": ref, "render": render, "out_dir": str(tmp_path), "save_images": False},
    )

    assert isinstance(out, dict), out
    assert "internal_error" not in str(out), out
    assert out.get("ok") is True, out
    assert out["method"]["qc_available"] is False
    assert out["method"]["metrics"] == "numpy"
    assert out["method"]["imgtools_available"] is False


def test_pipeline_selftest_does_not_error(monkeypatch):
    kernel = types.ModuleType("dsh_rt_kernel")
    kernel.dsh_artifacts = {}
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", kernel)
    monkeypatch.setattr(_kit(), "api_optional", lambda _addr: None)

    out = dispatch("workflow.pipeline", "selftest", {})

    assert isinstance(out, dict), out
    assert "error" not in out, out
    assert str(out["evidence"]["run_chain_ok"]).startswith("skip"), out


def test_pipe_run_maps_bare_names(monkeypatch):
    kernel = types.ModuleType("dsh_rt_kernel")
    kernel.dsh_artifacts = {}
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", kernel)

    seen = []

    def fake_optional(addr):
        seen.append(addr)
        if addr == "assembly.clearance":
            return lambda op, args: {"ok": True, "op": op, "args": args}
        return None

    monkeypatch.setattr(_kit(), "api_optional", fake_optional)

    out = dispatch(
        "workflow.pipeline",
        "run",
        {"steps": [{"api": "clearance", "op": "help"}]},
    )

    assert isinstance(out, dict), out
    assert "internal_error" not in str(out), out
    assert out.get("ok") is True, out
    assert seen == ["assembly.clearance"], seen


def test_pipe_run_reports_unknown_address_structurally(monkeypatch):
    kernel = types.ModuleType("dsh_rt_kernel")
    kernel.dsh_artifacts = {}
    monkeypatch.setitem(sys.modules, "dsh_rt_kernel", kernel)
    monkeypatch.setattr(_kit(), "api_optional", lambda _addr: None)

    out = dispatch(
        "workflow.pipeline",
        "run",
        {"steps": [{"api": "clearance", "op": "help"}]},
    )

    assert isinstance(out, dict), out
    assert "internal_error" not in str(out), out
    assert out.get("ok") is False, out
    assert "模块未注入" in str(out["steps"][0].get("error")), out


def test_blockout_via_auto_falls_back(monkeypatch, tmp_path):
    import bpy

    from dsh_blender_runtime.geometry.blockout import geometry

    monkeypatch.setattr(_kit(), "api_optional", lambda _addr: None)
    monkeypatch.setattr(
        geometry,
        "_render_internal",
        lambda *_args, **_kwargs: [{"name": "front", "path": str(tmp_path / "front.png")}],
    )
    scene = bpy.context.scene
    monkeypatch.setattr(scene, "camera", None, raising=False)
    monkeypatch.setattr(
        scene,
        "render",
        types.SimpleNamespace(
            engine="BLENDER_WORKBENCH",
            camera=None,
            filepath="",
            resolution_x=64,
            resolution_y=64,
            resolution_percentage=100,
            film_transparent=False,
            image_settings=types.SimpleNamespace(file_format="PNG", color_mode="RGBA"),
        ),
        raising=False,
    )
    monkeypatch.setattr(
        scene, "display", types.SimpleNamespace(render_aa=8, shading=types.SimpleNamespace()), raising=False
    )
    monkeypatch.setattr(scene, "objects", [], raising=False)

    out = geometry._render_views(
        [],
        {
            "views": [{"name": "front"}],
            "res": (64, 64),
            "outdir": str(tmp_path),
            "tag": "t",
            "via": "auto",
            "sheet_cols": 0,
            "margin": 1.1,
            "lens": 50.0,
        },
        "t",
    )

    assert out["ok"] is True, out
    assert out["via"] == "internal", out


def test_blockout_via_qc_names_the_missing_address(monkeypatch, tmp_path):
    import bpy

    from dsh_blender_runtime.geometry.blockout import geometry

    monkeypatch.setattr(_kit(), "api_optional", lambda _addr: None)
    scene = bpy.context.scene
    monkeypatch.setattr(scene, "camera", None, raising=False)
    monkeypatch.setattr(
        scene,
        "render",
        types.SimpleNamespace(
            engine="BLENDER_WORKBENCH",
            camera=None,
            filepath="",
            resolution_x=64,
            resolution_y=64,
            resolution_percentage=100,
            film_transparent=False,
            image_settings=types.SimpleNamespace(file_format="PNG", color_mode="RGBA"),
        ),
        raising=False,
    )
    monkeypatch.setattr(
        scene, "display", types.SimpleNamespace(render_aa=8, shading=types.SimpleNamespace()), raising=False
    )
    monkeypatch.setattr(scene, "objects", [], raising=False)

    with pytest.raises(RuntimeError, match="render\\.qc_render"):
        geometry._render_views(
            [],
            {
                "views": [{"name": "front"}],
                "res": (64, 64),
                "outdir": str(tmp_path),
                "tag": "t",
                "via": "qc",
                "sheet_cols": 0,
                "margin": 1.1,
                "lens": 50.0,
            },
            "t",
        )


def test_api_optional_validates_then_allows_absence(monkeypatch):
    kitmod = _kit()
    table = kitmod.api_optional("render.qc")
    assert isinstance(table, dict) and table, table

    for bad in ("qc", "core.motion", "render.qc_impl"):
        with pytest.raises(AttributeError):
            kitmod.api_optional(bad)

    from dsh_blender_runtime.kernel import dispatch as dispatch_module

    def unavailable(_addr):
        raise ImportError("optional module is not installed")

    monkeypatch.setattr(dispatch_module, "api_for", unavailable)
    assert kitmod.api_optional("render.qc") is None
