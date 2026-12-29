# -*- coding: utf-8 -*-
"""Python 层契约（2.1／4.3）：五个应用域 → modeling → workflow → kernel，应用域互不 import。

旧构型有 8 条 ``forbidden`` 契约（motion 隔离、animation 隔离、export 不得拉 render.qc 等）。
核心间的共享依赖先搬进 ``core``，2.4 再收为 ``workflow``；4.3 在应用域与 workflow 之间加入
唯一内部 ``modeling`` 域，旧契约换成三条：层方向、exhaustive、``_paths_live`` 例外。
这些测试证明覆盖没有丢：

- 任何应用域（geometry/assembly/render/export/animation）都不得静态 import 另一个应用域
  （旧 8 条的公共不变量）；
- 内部 ``modeling`` 域不得直接反向引用任一应用域（绝对与相对导入均检查）；
- 4.2/4.3 搬进 ``workflow`` 的四条边仍然存在（``assembly/assembly/common.py`` → workflow.{audit,contract,gate,txn}、
  ``export/deliver/export.py`` → workflow.gate）；
- ``workflow`` 允许向下被 import，且不再有 ``X.dsh_*_api`` 读写（属性通道已退役）。
"""
import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PY = ROOT / "blender" / "python" / "dsh_blender_runtime"
PYPROJECT = ROOT / "pyproject.toml"
APPS = ("geometry", "assembly", "render", "export", "animation")
MODELING = "modeling"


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


def _runtime_imports(path, tree):
    """Resolve absolute and relative imports to dsh_blender_runtime target tuples."""
    rel = path.relative_to(PY)
    base = list(rel.parts[:-1])
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                parts = alias.name.split(".")
                if len(parts) > 1 and parts[0] == "dsh_blender_runtime":
                    yield tuple(parts[1:])
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                up = node.level - 1
                if up > len(base):
                    continue
                pkg = tuple(base[: len(base) - up]) if up else tuple(base)
                if node.module:
                    yield pkg + tuple(node.module.split("."))
                else:
                    for alias in node.names:
                        yield pkg + tuple(alias.name.split("."))
            elif node.module and node.module.startswith("dsh_blender_runtime."):
                yield tuple(node.module.split(".")[2:])


def test_modeling_never_imports_app_domains():
    probe = ast.parse("from ..geometry import geo\nimport dsh_blender_runtime.render.qc\n")
    targets = set(_runtime_imports(PY / "modeling" / "__init__.py", probe))
    assert ("geometry",) in targets and ("render", "qc") in targets, targets

    bad = []
    for domain, path, tree in _trees():
        if domain != MODELING:
            continue
        for target in _runtime_imports(path, tree):
            if target and target[0] in APPS:
                bad.append((str(path.relative_to(ROOT)), ".".join(target)))
    assert bad == [], "modeling 不得反向静态 import 应用域：%r" % (bad,)


def test_moved_edges_are_real_imports():
    assembly = (PY / "assembly" / "assembly" / "common.py").read_text(encoding="utf-8")
    for name in ("audit", "contract", "gate", "txn"):
        assert "from dsh_blender_runtime.workflow import %s as _core_%s" % (name, name) in assembly
    deliver = (PY / "export" / "deliver" / "export.py").read_text(encoding="utf-8")
    assert "from dsh_blender_runtime.workflow import gate as _core_gate" in deliver


def test_layers_declare_kernel_and_workflow():
    text = PYPROJECT.read_text(encoding="utf-8")
    assert 'name = "runtime app domains depend on workflow, never on each other"' in text
    assert (
        'layers = ["pure_modeling | modeling_providers", "animation | assembly | export | geometry | render", '
        '"modeling", "workflow", "kernel"]'
        in text
    )
    assert (
        'exhaustive_ignores = ["_migration"]'
        in text
    )


def test_private_modeling_init_is_lazy_and_keeps_the_capability_boundary():
    init = PY / "modeling" / "__init__.py"
    assert init.is_file()
    source = init.read_text(encoding="utf-8")
    tree = ast.parse(source)
    for node in tree.body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            raise AssertionError("modeling package must not import at module scope: %s" % ast.unparse(node))
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            continue
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant) and isinstance(node.value.value, str):
            continue
        used = {n.id for n in ast.walk(node) if isinstance(n, ast.Name)}
        assert not (used & {"bpy", "bmesh", "numpy", "np"}), (node.lineno, used)
        for call in (n for n in ast.walk(node) if isinstance(n, ast.Call)):
            assert not isinstance(call.func, ast.Name) or call.func.id not in {"__import__", "import_module"}

    assert source.startswith("# -*- coding: utf-8 -*-")
    assert 'PRIVATE_DOMAIN = "modeling"' in source
    assert "MODELING_ACTIONS" in source
    definitions = {node.name for node in tree.body if isinstance(node, ast.FunctionDef)}
    assert {"declared_capabilities", "declared_capability_names"} <= definitions
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            assert all(name.name.split(".")[0] not in {"bpy", "bmesh", "numpy"} for name in node.names)
        if isinstance(node, ast.ImportFrom) and node.module:
            assert node.module.split(".")[0] not in {"bpy", "bmesh", "numpy"}
    for imported in _absolute_imports(tree):
        if imported.startswith("dsh_blender_runtime."):
            assert imported.split(".")[1] == "generated"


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
