# -*- coding: utf-8 -*-
"""3.1 迁移错误：旧属性要抛继承 AttributeError 的可执行提示（4.5 验证项）。"""
import sys
import types
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "blender" / "python"))

from dsh_blender_runtime import _migration  # noqa: E402  （包根在 sys.path 上之后才可 import）


def _kernel():
    K = types.ModuleType("dsh_rt_kernel")
    return _migration.install(K)


def test_old_api_attributes_raise_a_migration_error():
    K = _kernel()
    with pytest.raises(_migration.DshMigratedApi) as caught:
        _ = K.dsh_qc_api
    text = str(caught.value)
    assert "K.dsh_qc_api 已在 3.1 移除" in text
    assert 'K.api("<domain>.<module>")' in text
    assert "MIGRATIONS.md" in text


@pytest.mark.parametrize("name", ["dsh_render_guard", "dsh_measure", "dsh_kit", "dsh_view_api"])
def test_every_retired_attribute_is_covered(name):
    K = _kernel()
    with pytest.raises(AttributeError):
        getattr(K, name)


def test_dsh_kit_migration_error_points_at_k_api():
    K = _kernel()
    with pytest.raises(_migration.DshMigratedApi) as caught:
        _ = K.dsh_kit
    text = str(caught.value)
    assert "K.dsh_kit 已在 3.1 移除" in text
    assert 'K.api("<domain>.<module>")' in text


def test_no_per_module_dsh_state_attributes_are_assigned():
    import ast
    root = Path(__file__).resolve().parents[3] / "blender" / "python" / "dsh_blender_runtime"
    bad = []
    for path in root.rglob("*.py"):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Attribute) or not node.attr.startswith("dsh_"):
                continue
            if node.attr == "dsh_artifacts" or not isinstance(node.ctx, ast.Store):
                continue
            bad.append("%s:%s:%s" % (path.relative_to(root), node.lineno, node.attr))
    assert bad == []


def test_package_init_docstrings_do_not_name_retired_impl_dirs():
    root = Path(__file__).resolve().parents[3] / "blender" / "python" / "dsh_blender_runtime"
    stale = []
    for path in root.rglob("__init__.py"):
        if "_impl/" in path.read_text(encoding="utf-8"):
            stale.append(str(path.relative_to(root)))
    assert stale == []


def test_migration_error_keeps_hasattr_and_getattr_defaults_working():
    K = _kernel()
    # 继承 AttributeError 才有这两个语义；抛别的基础异常会让所有兼容读取直接炸。
    assert not hasattr(K, "dsh_qc_api")
    assert getattr(K, "dsh_qc_api", None) is None
    assert K.api if hasattr(K, "api") else True


def test_unknown_attributes_stay_plain():
    K = _kernel()
    with pytest.raises(AttributeError) as caught:
        _ = K.definitely_missing
    assert not isinstance(caught.value, _migration.DshMigratedApi)
    assert str(caught.value) == "definitely_missing"


def test_install_is_idempotent_and_rejects_no_kernel():
    K = _kernel()
    _migration.install(K)
    with pytest.raises(_migration.DshMigratedApi):
        _ = K.dsh_measure
    with pytest.raises(TypeError):
        _migration.install(None)


def test_real_attributes_still_win():
    K = _kernel()
    K.api = lambda addr: {"addr": addr}
    assert K.api("render.qc") == {"addr": "render.qc"}
    # 已赋值的真实属性不会走 __getattr__。
    K.dsh_legacy_but_present = 1
    assert K.dsh_legacy_but_present == 1


def test_dsh_artifacts_still_resolves():
    from dsh_blender_runtime.kernel import kit

    K = _kernel()
    sys.modules["dsh_rt_kernel"] = K
    K.dsh_artifacts = {"probe": {"value": {"nested": [1, 2]}}}
    assert kit.resolve_refs("@probe.nested.1") == 2
