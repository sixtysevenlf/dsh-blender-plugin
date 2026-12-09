"""Regression tests for the EEVEE engine identifier across Blender versions.

Blender 4.2-4.9 renamed BLENDER_EEVEE to BLENDER_EEVEE_NEXT; Blender 5.0 changed
it back (release notes 5.0). A wrong name raises TypeError from the enum setter,
and every call site sat inside `try: ... except Exception:` that only recorded a
message — so EEVEE raytracing/samples were silently skipped on the other
segment. Each call site now gates on the version AND falls back to the other
identifier, and the failure names both.
"""

import importlib.util
import json
import pathlib
import sys
import types

import bpy_stub
import pytest

bpy_stub.install()

ROOT = pathlib.Path(__file__).resolve().parents[3]
#: 3.1 起版本门只有一处实现（``core/engine.py``）；调用点只调用它。
CALL_SITES = (
    "blender/python/dsh_blender_runtime/kernel/worker.py",
    "blender/python/dsh_blender_runtime/render/perf.py",
    "blender/python/dsh_blender_runtime/render/qc_render/rig.py",
)
BOUNDED_EXPRESSION = "(4, 2, 0) <= bpy.app.version < (5, 0, 0)"
FALLBACK_BRANCH = "except (TypeError, ValueError)"


def _source(relative):
    return (ROOT / relative).read_text(encoding="utf-8")


@pytest.mark.parametrize("relative", CALL_SITES)
def test_every_call_site_uses_the_shared_order_and_falls_back(relative):
    text = _source(relative)
    assert "_engine.eevee_order(bpy.app.version)" in text, relative
    assert BOUNDED_EXPRESSION not in text, relative
    assert FALLBACK_BRANCH in text, relative


def test_the_version_gate_lives_in_one_place():
    engine = _source("blender/python/dsh_blender_runtime/kernel/engine.py")
    assert "(4, 2, 0) <= v < (5, 0, 0)" in engine
    assert "BLENDER_EEVEE_NEXT" in engine and "BLENDER_EEVEE" in engine


def test_the_standalone_gpu_prelude_agrees_with_the_shared_order():
    """``runtime/paths.ts`` 的 GPU 前奏在包根装上之前运行，保留一份内联规则；
    这段测试执行两边、逐版本对拍，防止两份规则漂移。"""
    prelude = _source("blender/python/dsh_blender_runtime/kernel/boot.py")
    assert BOUNDED_EXPRESSION in prelude
    path = ROOT / "blender" / "python" / "dsh_blender_runtime" / "kernel" / "engine.py"
    spec = importlib.util.spec_from_file_location("dsh_engine_under_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    for version in ((4, 1, 0), (4, 2, 0), (4, 5, 16), (4, 9, 1), (5, 0, 0), (5, 2, 4)):
        inline = (
            ("BLENDER_EEVEE_NEXT", "BLENDER_EEVEE")
            if (4, 2, 0) <= version < (5, 0, 0)
            else ("BLENDER_EEVEE", "BLENDER_EEVEE_NEXT")
        )
        assert module.eevee_order(version) == inline, version


@pytest.mark.parametrize("relative", CALL_SITES)
def test_no_call_site_assigns_one_bare_identifier(relative):
    for line in _source(relative).splitlines():
        if "sc.render.engine" not in line or "BLENDER_EEVEE" not in line:
            continue
        stripped = line.strip().rstrip(",").strip()
        assert stripped not in (
            'sc.render.engine = "BLENDER_EEVEE"',
            'sc.render.engine = "BLENDER_EEVEE_NEXT"',
        ), (relative, line)


def _load_perf():
    kernel = types.ModuleType("dsh_rt_kernel")
    kernel.dsh_kit = types.SimpleNamespace(
        j=lambda value: value if isinstance(value, str) else json.dumps(value),
        Api=lambda spec: spec,
        api=lambda spec: spec,
        register=lambda domain, version, ops, extra=None: ops,
    )
    previous = sys.modules.get("dsh_rt_kernel")
    sys.modules["dsh_rt_kernel"] = kernel
    root = str(ROOT / "blender" / "python")
    if root not in sys.path:
        sys.path.insert(0, root)
    try:
        path = ROOT / "blender" / "python" / "dsh_blender_runtime" / "render" / "perf.py"
        spec = importlib.util.spec_from_file_location("dsh_perf_under_test", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    finally:
        if previous is None:
            sys.modules.pop("dsh_rt_kernel", None)
        else:
            sys.modules["dsh_rt_kernel"] = previous


class _Render:
    """Mimics Blender's enum setter: the wrong era's identifier raises TypeError."""

    def __init__(self, accepted):
        self.accepted = accepted
        self.value = "CYCLES"
        self.written = []

    @property
    def engine(self):
        return self.value

    @engine.setter
    def engine(self, value):
        self.written.append(value)
        if self.accepted is not None and value not in self.accepted:
            raise TypeError('enum "%s" not found in (...)' % value)
        self.value = value


def _scene(accepted):
    render = _Render(accepted)
    eevee = types.SimpleNamespace(
        use_raytracing=False, use_shadows=False, ray_tracing_method="", taa_render_samples=8
    )
    return types.SimpleNamespace(render=render, eevee=eevee)


@pytest.mark.parametrize(
    ("version", "accepted", "expected"),
    [
        ((4, 5, 2), {"BLENDER_EEVEE"}, "BLENDER_EEVEE"),
        ((5, 2, 4), {"BLENDER_EEVEE_NEXT"}, "BLENDER_EEVEE_NEXT"),
        ((4, 2, 0), {"BLENDER_EEVEE_NEXT"}, "BLENDER_EEVEE_NEXT"),
    ],
)
def test_the_rejected_identifier_falls_back_and_reports_the_one_used(
    monkeypatch, version, accepted, expected
):
    module = _load_perf()
    bpy_stub.install()
    scene = _scene(accepted)
    monkeypatch.setattr(module.bpy, "context", types.SimpleNamespace(scene=scene))
    monkeypatch.setattr(module.bpy.app, "version", version)
    out = json.loads(module._dsh_perf_apply_eevee())
    assert out["ok"] is True
    assert out["engine"] == expected
    assert scene.render.value == expected
    # the gate picks the era's name first, then falls back to the other identifier
    preferred = "BLENDER_EEVEE_NEXT" if (4, 2, 0) <= version < (5, 0, 0) else "BLENDER_EEVEE"
    assert out["engine_tried"][0] == preferred
    assert out["engine_tried"][-1] == expected
    assert scene.render.written[-1] == expected


def test_both_identifiers_rejected_names_both(monkeypatch):
    module = _load_perf()
    bpy_stub.install()
    scene = _scene(set())
    monkeypatch.setattr(module.bpy, "context", types.SimpleNamespace(scene=scene))
    monkeypatch.setattr(module.bpy.app, "version", (4, 5, 2))
    out = json.loads(module._dsh_perf_apply_eevee())
    assert out["ok"] is False
    assert "BLENDER_EEVEE_NEXT" in out["error"]
    assert "BLENDER_EEVEE" in out["error"]
    assert out["engine_tried"] == ["BLENDER_EEVEE_NEXT", "BLENDER_EEVEE"]
