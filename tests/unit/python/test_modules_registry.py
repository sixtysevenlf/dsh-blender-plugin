# -*- coding: utf-8 -*-
"""py/dsh_runtime/modules.json is the single Python module registry.

Consumed by runtime/paths.ts (injection), py/dsh_runtime/core/offline_bootstrap.py
(offline escape hatch) and the layout contract tests. No second hard-coded
table may survive; every entry must point at a real file under
py/dsh_runtime/<domain>/. The flat runtime/*.py fallback is gone.
"""
import hashlib
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
RT = os.path.join(ROOT, "runtime")
PACKAGE_ROOT = os.path.join(ROOT, "py")
PY = os.path.join(PACKAGE_ROOT, "dsh_runtime")

with open(os.path.join(PY, "modules.json"), encoding="utf-8") as _fh:
    MANIFEST = json.load(_fh)

VERSION_RE = re.compile(r"^__version__\s*=\s*[\"']([^\"'\s]+)[\"']\s*$", re.MULTILINE)


def _entry(name, dom):
    as_file = os.path.join(PY, dom, name + ".py")
    if os.path.isfile(as_file):
        return as_file
    return os.path.join(PY, dom, name, "__init__.py")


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


def test_every_registered_module_declares_a_frozen_version():
    with open(os.path.join(ROOT, "config", "py-versions.json"), encoding="utf-8") as fh:
        frozen = json.load(fh)
    assert frozen["version"] == 1
    assert sorted(frozen["modules"]) == sorted(MANIFEST["modules"])
    for name, dom in MANIFEST["modules"].items():
        entry = _entry(name, dom)
        assert os.path.isfile(entry), entry
        source = open(entry, encoding="utf-8").read()
        match = VERSION_RE.search(source)
        assert match, "%s has no module-level __version__" % entry
        recorded = frozen["modules"][name]
        assert recorded["version"] == match.group(1), (name, recorded["version"], match.group(1))
        digest = hashlib.sha256(open(entry, "rb").read()).hexdigest()
        assert recorded["sha256"] == digest, "%s: bump __version__ and regenerate the freeze" % name
