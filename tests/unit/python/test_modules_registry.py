# -*- coding: utf-8 -*-
"""blender/python/dsh_blender_runtime/modules.json is the single Python module registry.

Consumed by runtime/paths.ts (injection), blender/python/dsh_blender_runtime/core/offline_bootstrap.py
(offline escape hatch) and the layout contract tests. No second hard-coded
table may survive; every entry must point at a real file under
blender/python/dsh_blender_runtime/<domain>/. The flat runtime/*.py fallback is gone.
"""
import hashlib
import ast
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
RT = os.path.join(ROOT, "runtime")
PACKAGE_ROOT = os.path.join(ROOT, "blender", "python")
PY = os.path.join(PACKAGE_ROOT, "dsh_blender_runtime")

with open(os.path.join(PY, "modules.json"), encoding="utf-8") as _fh:
    MANIFEST = json.load(_fh)

VERSION_RE = re.compile(r"^__version__\s*=\s*[\"']([^\"'\s]+)[\"']\s*$", re.MULTILINE)


def _entry_digest(path):
    """Mirror scripts/gen-py-versions.mjs: package entries digest every .py file."""
    if os.path.basename(path) != "__init__.py":
        return hashlib.sha256(open(path, "rb").read()).hexdigest()
    base = os.path.dirname(path)
    files = []
    for root, dirs, names in os.walk(base):
        dirs[:] = [d for d in dirs if d != "__pycache__"]
        files.extend(os.path.join(root, n) for n in names if n.endswith(".py"))
    files.sort(key=lambda p: os.path.relpath(p, base).replace(os.sep, "/"))
    digest = hashlib.sha256()
    for full in files:
        rel = os.path.relpath(full, base).replace(os.sep, "/")
        digest.update(rel.encode("utf-8"))
        digest.update(b"\0")
        digest.update(open(full, "rb").read())
        digest.update(b"\0")
    return digest.hexdigest()


def _entry(name, dom):
    """modules.json declares the form: `packages` are `<name>/__init__.py`, the rest are files."""
    if name in MANIFEST.get("packages", []):
        return os.path.join(PY, dom, name, "__init__.py")
    return os.path.join(PY, dom, name + ".py")


def test_schema_and_domains():
    assert MANIFEST["version"] == 1
    assert MANIFEST["domains"] == ["kernel", "workflow", "geometry", "assembly", "render", "export", "animation"]
    modules = MANIFEST["modules"]
    assert isinstance(modules, dict) and len(modules) == 43
    for name, dom in modules.items():
        assert name.isidentifier(), name
        assert dom in MANIFEST["domains"], (name, dom)
    packages = MANIFEST.get("packages", [])
    assert packages == sorted(packages)
    assert set(packages) <= set(modules)
    assert "generator" in modules and "uv_tools" in modules
    assert modules["generator"] == modules["uv_tools"] == "geometry"


def test_registry_matches_domain_directories():
    for dom in MANIFEST["domains"]:
        expected = {n for n, d in MANIFEST["modules"].items() if d == dom}
        present = set()
        for entry in os.listdir(os.path.join(PY, dom)):
            full = os.path.join(PY, dom, entry)
            if entry.endswith(".py") and entry != "__init__.py":
                present.add(entry[:-3])
            elif (
                os.path.isdir(full)
                and not entry.endswith("_impl")
                and os.path.isfile(os.path.join(full, "__init__.py"))
            ):
                present.add(entry)
        if dom == "kernel":
            # boot.py/act.py are the host entry points, not addressable modules.
            present -= {"boot", "act", "dispatch", "errors", "result", "facts", "paths", "session"}
        assert present == expected, dom
    for base in (RT, PACKAGE_ROOT):
        flat = sorted(p for p in os.listdir(base) if p.endswith(".py"))
        assert flat == [], "%s/*.py flat modules must be gone: %r" % (base, flat)


def test_every_module_exports_version_and_api():
    """A module (file or package) owns a `__version__` and a module-level `API`."""
    for name, dom in MANIFEST["modules"].items():
        entry = _entry(name, dom)
        with open(entry, encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
        assigned = set()
        for node in tree.body:
            if isinstance(node, ast.Assign):
                assigned.update(t.id for t in node.targets if isinstance(t, ast.Name))
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                assigned.add(node.target.id)
            elif isinstance(node, ast.ImportFrom):
                # 包形态：`from ..<name>_impl.<file> import API`（4.4 之后 facade 是一层包）。
                assigned.update(a.asname or a.name for a in node.names)
        assert "__version__" in assigned, entry
        if name not in MANIFEST["nonAddresses"]:
            assert "API" in assigned, entry


def test_every_registered_module_file_exists():
    for name, dom in MANIFEST["modules"].items():
        p = _entry(name, dom)
        assert os.path.isfile(p), p


def test_paths_ts_has_no_second_table():
    with open(os.path.join(RT, "app-context.ts"), encoding="utf-8") as fh:
        src = fh.read()
    assert "'dsh_blender_runtime', 'modules.json'" in src
    assert "PY_MODULE_DOMAIN: Record<string, string> = {" not in src
    assert "d === '.'" not in src


def test_offline_bootstrap_prefers_manifest():
    sys.path.insert(0, PACKAGE_ROOT)
    from dsh_blender_runtime.kernel import offline_bootstrap as ob
    modules = ob._load_manifest(PACKAGE_ROOT)
    assert modules == MANIFEST["modules"]
    for name, dom in list(modules.items())[:8]:
        expected = _entry(name, dom)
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
        assert recorded["sha256"] == _entry_digest(entry), (
            "%s: bump __version__ and regenerate the freeze" % name
        )
