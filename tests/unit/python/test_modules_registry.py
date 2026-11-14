# -*- coding: utf-8 -*-
"""py/dsh_runtime/modules.json is the single Python module registry.

Consumed by runtime/paths.ts (injection), py/dsh_runtime/core/offline_bootstrap.py
(offline escape hatch) and the layout contract tests. No second hard-coded
table may survive; every entry must point at a real file under
py/dsh_runtime/<domain>/. The flat runtime/*.py fallback is gone.
"""
import json
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
RT = os.path.join(ROOT, "runtime")
PACKAGE_ROOT = os.path.join(ROOT, "py")
PY = os.path.join(PACKAGE_ROOT, "dsh_runtime")

with open(os.path.join(PY, "modules.json"), encoding="utf-8") as _fh:
    MANIFEST = json.load(_fh)


def test_schema_and_domains():
    assert MANIFEST["version"] == 1
    assert MANIFEST["domains"] == ["core", "geometry", "assembly", "render", "export", "animation"]
    modules = MANIFEST["modules"]
    assert isinstance(modules, dict) and len(modules) == 42
    for name, dom in modules.items():
        assert name.isidentifier(), name
        assert dom in MANIFEST["domains"], (name, dom)
    assert "generator" in modules and "uv_tools" in modules
    assert modules["generator"] == modules["uv_tools"] == "geometry"


def test_registry_matches_domain_directories():
    for dom in MANIFEST["domains"]:
        expected = {n for n, d in MANIFEST["modules"].items() if d == dom}
        present = {f[:-3] for f in os.listdir(os.path.join(PY, dom))
                   if f.endswith(".py") and f != "__init__.py"}
        assert present == expected, dom
    for base in (RT, PACKAGE_ROOT):
        flat = sorted(p for p in os.listdir(base) if p.endswith(".py"))
        assert flat == [], "%s/*.py flat modules must be gone: %r" % (base, flat)


def test_every_registered_module_file_exists():
    for name, dom in MANIFEST["modules"].items():
        p = os.path.join(PY, dom, name + ".py")
        assert os.path.isfile(p), p


def test_paths_ts_has_no_second_table():
    with open(os.path.join(RT, "paths.ts"), encoding="utf-8") as fh:
        src = fh.read()
    assert "'dsh_runtime', 'modules.json'" in src
    assert "PY_MODULE_DOMAIN: Record<string, string> = {" not in src
    assert "d === '.'" not in src


def test_offline_bootstrap_prefers_manifest():
    sys.path.insert(0, PACKAGE_ROOT)
    from dsh_runtime.core import offline_bootstrap as ob
    modules = ob._load_manifest(PACKAGE_ROOT)
    assert modules == MANIFEST["modules"]
    for name, dom in list(modules.items())[:8]:
        expected = os.path.join(PY, dom, name + ".py")
        assert ob._find_module(name, PACKAGE_ROOT) == expected
    for name in ("generator", "uv_tools"):
        assert ob._find_module(name, PACKAGE_ROOT) == os.path.join(PY, "geometry", name + ".py")
    assert ob._find_module("../evil", PACKAGE_ROOT) is None
    assert ob._find_module("no_such_module_xyz", PACKAGE_ROOT) is None
