# -*- coding: utf-8 -*-
"""公开入口是**包**：`X/__init__.py` 转发实现，`X_impl/` 只留子模块布局（4.4）。

切片 2 之后没有 `_facade.py`，也没有 `X.py` 单文件 facade：每个公开模块是一个包，
`__init__.py` 负责导入 `X_impl` 的子模块、转发公开名、并从定义文件导入 `API`。

静态断言（不需要 bpy）：
- 14 个公开包都是包形态，`X.py` 与 `_facade.py` 都不存在；
- `X/__init__.py` 有 `__version__` 与 `from ..X_impl.<file> import API`；
- `X_impl/__init__.py` 只有 docstring（不拷贝名字、不导出 API）。

运行时断言（用假内核 + 假 bpy 的轻量模块）：
- `K.api("workflow.audit_impl")` / `K.api("render.view_impl")` 被拒绝（地址层）；
- `X_impl.API` 不存在。
"""
import ast
import importlib
import sys
import types
from pathlib import Path

import bpy_stub
import pytest

bpy_stub.install()

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
PY = PACKAGE_ROOT / "dsh_blender_runtime"

#: 公开模块 → 定义 API 的实现文件（与 4.4 的生成表一致）。
PUBLIC = {
    "animation/animation": "animation_impl.api",
    "assembly/assembly": "assembly_impl.dispatch",
    "assembly/vehicle": "vehicle_impl.api",
    "workflow/audit": "audit_impl.api",
    "workflow/contract": "contract_impl.api",
    "workflow/gate": "gate_impl.api",
    "animation/motion": "motion_impl.api",
    "export/deliver": "deliver_impl.api",
    "geometry/blockout": "blockout_impl.api",
    "geometry/surface": "surface_impl.api",
    "render/imgtools": "imgtools_impl.api",
    "render/qc": "qc_impl.api",
    "render/qc_render": "qc_render_impl.dispatch",
    "render/visualreport": "visualreport_impl.api",
}


def test_no_single_file_facades_and_no_shared_helper():
    assert not (PY / "_facade.py").exists()
    for rel in PUBLIC:
        domain, name = rel.split("/")
        assert not (PY / domain / (name + ".py")).exists(), rel
        assert (PY / domain / name / "__init__.py").is_file(), rel


def test_package_init_forwards_names_and_api():
    for rel, api_file in PUBLIC.items():
        domain, name = rel.split("/")
        init = PY / domain / name / "__init__.py"
        tree = ast.parse(init.read_text(encoding="utf-8"))
        assigned = {
            target.id
            for node in tree.body
            if isinstance(node, ast.Assign)
            for target in node.targets
            if isinstance(target, ast.Name)
        }
        assert "__version__" in assigned, init
        imports = [
            node for node in tree.body if isinstance(node, ast.ImportFrom) and node.level == 2
        ]
        targets = [
            "%s.%s" % (node.module, alias.name)
            for node in imports
            for alias in node.names
            if alias.name == "API"
        ]
        assert targets == [api_file + ".API"], (rel, targets)


def test_impl_package_is_inert():
    for rel in PUBLIC:
        domain, name = rel.split("/")
        init = PY / domain / (name + "_impl") / "__init__.py"
        tree = ast.parse(init.read_text(encoding="utf-8"))
        body = [node for node in tree.body if not isinstance(node, ast.Expr)]
        assert body == [], (rel, [type(node).__name__ for node in body])
        source = init.read_text(encoding="utf-8")
        assert "API =" not in source, rel


def _fake_kernel():
    kernel = types.ModuleType("dsh_rt_kernel")
    kernel.runtime_dir = str(PACKAGE_ROOT)

    def _api(addr):
        if addr.endswith("_impl"):
            raise AttributeError("%r 是实现包，不是模块地址" % addr)
        module = importlib.import_module("dsh_blender_runtime." + addr)
        return getattr(module, "API", None)

    kernel.api = _api
    return kernel


def test_api_rejects_impl_addresses():
    sys.path.insert(0, str(PACKAGE_ROOT))
    kernel = _fake_kernel()
    sys.modules["dsh_rt_kernel"] = kernel
    try:
        with pytest.raises(AttributeError, match="实现包"):
            kernel.api("workflow.audit_impl")
        with pytest.raises(AttributeError, match="实现包"):
            kernel.api("render.view_impl")
    finally:
        sys.modules.pop("dsh_rt_kernel", None)


def test_impl_packages_do_not_expose_api():
    sys.path.insert(0, str(PACKAGE_ROOT))
    module = importlib.import_module("dsh_blender_runtime.workflow.contract_impl")
    assert not hasattr(module, "API")


def test_offline_bootstrap_rejects_impl_addresses():
    sys.path.insert(0, str(PACKAGE_ROOT))
    from dsh_blender_runtime.kernel import offline_bootstrap as ob

    assert ob._resolve_address("workflow.audit_impl", PACKAGE_ROOT) is None
    assert ob._resolve_address("render.view_impl", PACKAGE_ROOT) is None
    assert ob._resolve_address("workflow.audit", PACKAGE_ROOT) is not None
