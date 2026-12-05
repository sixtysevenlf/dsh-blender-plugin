# -*- coding: utf-8 -*-
"""Regression tests for the offline bootstrap (domain-package layout).

Defect 1 was found by the archived E2E suite after the Python runtime split into
domain packages: every module was exec'd into one shared globals dict, so
private helpers collided (assembly _num(v) was replaced by mesh_fix
_num(v, name, ...) and asm_export raised TypeError).

Defect 2 (the flat runtime directory hosting the real uv_tools.py / generator.py
was not on the module search path) was fixed by the manifest and is now
moot: both modules now live in geometry and every flat file is gone, so the
bootstrap resolves modules only through blender/python/dsh_blender_runtime/generated/registry.py.

These tests are static / import-only; the real Blender run is covered by
tests/e2e/blender and the E2E job.
"""
import importlib.util
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
BOOTSTRAP = os.path.join(ROOT, "blender", "python", "dsh_blender_runtime", "kernel", "offline_bootstrap.py")
PY = os.path.join(ROOT, "blender", "python", "dsh_blender_runtime")


def _load_bootstrap():
    spec = importlib.util.spec_from_file_location("offline_bootstrap_under_test", BOOTSTRAP)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_boot_imports_each_module_and_merges_public_names():
    with open(BOOTSTRAP, encoding="utf-8") as handle:
        source = handle.read()
    # 3.1：boot 不再 exec 源码到共享 globals，而是把包根放上 sys.path 后正常 import。
    assert "importlib.import_module(\"dsh_blender_runtime.\" + addr)" in source
    assert "ns.setdefault(key, value)" in source
    assert "sys.path.insert(0, root)" in source
    assert 'if not key.startswith("_")' in source
    # The old bug: modules were exec'd straight into the shared namespace.
    assert "_exec(p, ns, name)" not in source


def test_flat_modules_resolve_through_domain_packages_after_f2_3():
    bootstrap = _load_bootstrap()
    assert bootstrap._find_module("uv_tools", bootstrap.RT) == os.path.join(PY, "geometry", "uv_tools.py")
    assert bootstrap._find_module("generator", bootstrap.RT) == os.path.join(PY, "geometry", "generator.py")


def test_domain_lookup_is_registry_only():
    bootstrap = _load_bootstrap()
    found = bootstrap._find_module("assembly", bootstrap.RT)
    assert found is not None
    assert found.replace(os.sep, "/").endswith("blender/python/dsh_blender_runtime/assembly/assembly/__init__.py")
    # Unknown names and unregistered flat paths are not guessed from directories.
    assert bootstrap._find_module("uv_tools_flat_xyz", bootstrap.RT) is None
    assert bootstrap._find_module("dry_run", bootstrap.RT) is None


def test_generated_registry_is_primary_registry():
    """generated/registry.py（唯一映射源）决定路径；扁平 fallback 已删除。"""
    bootstrap = _load_bootstrap()
    modules = bootstrap._load_manifest(bootstrap.RT)
    assert modules is not None
    assert modules["assembly"] == "assembly"
    assert modules["generator"] == "geometry"
    root = bootstrap._package_root(bootstrap.RT)
    for name, dom in modules.items():
        as_file = os.path.join(root, "dsh_blender_runtime", dom, name + ".py")
        as_pkg = os.path.join(root, "dsh_blender_runtime", dom, name, "__init__.py")
        expected = as_file if os.path.isfile(as_file) else as_pkg
        assert bootstrap._find_module(name, bootstrap.RT) == expected, name
