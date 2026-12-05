# -*- coding: utf-8 -*-
"""Python 层契约（2.1）：kernel → workflow → 五个应用域，应用域互不 import。

旧构型有 8 条 ``forbidden`` 契约（motion 隔离、animation 隔离、export 不得拉 render.qc 等）。
核心间的共享依赖先搬进 ``core``，2.4 再收为 ``workflow``；旧契约换成三条：层方向、exhaustive、
``_paths_live`` 例外。这些测试证明覆盖没有丢：

- 任何应用域（geometry/assembly/render/export/animation）都不得静态 import 另一个应用域
  （旧 8 条的公共不变量）；
- 4.2/4.3 搬进 ``workflow`` 的四条边仍然存在（``assembly_impl/common.py`` → workflow.{audit,contract,gate,txn}、
  ``export/deliver_impl/export.py`` → workflow.gate）；
- ``workflow`` 允许向下被 import，且不再有 ``X.dsh_*_api`` 读写（属性通道已退役）。
"""
import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PY = ROOT / "blender" / "python" / "dsh_blender_runtime"
PYPROJECT = ROOT / "pyproject.toml"
APPS = ("geometry", "assembly", "render", "export", "animation")


def _trees():
    for path in sorted(PY.rglob("*.py")):
        rel = path.relative_to(PY)
        if len(rel.parts) < 2:
            continue
        yield rel.parts[0], path, ast.parse(path.read_text(encoding="utf-8"))


def _absolute_imports(tree):
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                yield alias.name
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            yield node.module


def test_app_domains_never_import_each_other():
    bad = []
    for domain, path, tree in _trees():
        if domain not in APPS:
            continue
        for module in _absolute_imports(tree):
            parts = module.split(".")
            if len(parts) > 1 and parts[0] == "dsh_blender_runtime" and parts[1] in APPS:
                if parts[1] != domain:
                    bad.append((str(path.relative_to(ROOT)), module))
    assert bad == [], "应用域之间不得静态 import：%r" % (bad,)


def test_moved_edges_are_real_imports():
    assembly = (PY / "assembly" / "assembly_impl" / "common.py").read_text(encoding="utf-8")
    for name in ("audit", "contract", "gate", "txn"):
        assert "from dsh_blender_runtime.workflow import %s as _core_%s" % (name, name) in assembly
    deliver = (PY / "export" / "deliver_impl" / "export.py").read_text(encoding="utf-8")
    assert "from dsh_blender_runtime.workflow import gate as _core_gate" in deliver


def test_layers_declare_kernel_and_workflow():
    text = PYPROJECT.read_text(encoding="utf-8")
    assert 'name = "runtime app domains depend on workflow, never on each other"' in text
    assert (
        'layers = ["animation | assembly | export | geometry | render", "workflow", "kernel"]'
        in text
    )
    assert (
        'exhaustive_ignores = ["_paths_live", "_migration", "_kit", "_session"]'
        in text
    )


def test_no_module_still_reads_the_retired_api_attributes():
    bad = []
    for _, path, tree in _trees():
        for node in ast.walk(tree):
            if isinstance(node, ast.Attribute) and node.attr.startswith("dsh_") and (
                node.attr.endswith("_api") or node.attr in ("dsh_kit", "dsh_measure")
            ):
                if isinstance(node.ctx, ast.Load):
                    bad.append((str(path.relative_to(ROOT)), node.attr, node.lineno))
    assert bad == [], "属性通道已退役，改用 K.api(addr)：%r" % (bad,)
