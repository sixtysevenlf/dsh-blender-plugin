# -*- coding: utf-8 -*-
"""generated/registry.py is the single Python module registry.

Consumed by runtime/paths/manifest.ts (injection), kernel/offline_bootstrap.py
(offline escape hatch), kernel/boot.py and the layout contract tests. No second
hard-coded table may survive; every entry must point at a real file under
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

sys.path.insert(0, PACKAGE_ROOT)
from dsh_blender_runtime.generated import registry  # noqa: E402

MODULES = {entry["module"]: entry["domain"] for entry in registry.MODULES.values()}
PACKAGES = set(registry.PACKAGES)
VERSION_RE = re.compile(r"^__version__\s*=\s*[\"']([^\"'\s]+)[\"']\s*$", re.MULTILINE)


def _entry_digest(path):
    """Mirror scripts/gen-py-versions.mjs: package entries digest every .py file."""
    def digest(data):
        return hashlib.sha256(data.replace(b"\r\n", b"\n").replace(b"\r", b"\n")).hexdigest()

    if os.path.basename(path) != "__init__.py":
        return digest(open(path, "rb").read())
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
        digest.update(open(full, "rb").read().replace(b"\r\n", b"\n").replace(b"\r", b"\n"))
        digest.update(b"\0")
    return digest.hexdigest()


def _entry(name):
    """The generated registry declares package form and the target file."""
    dom = MODULES[name]
    if name in PACKAGES:
        return os.path.join(PY, dom, name, "__init__.py")
    return os.path.join(PY, dom, name + ".py")


def test_schema_and_domains():
    assert registry.DOMAINS == [
        "kernel",
        "workflow",
        "geometry",
        "assembly",
        "render",
        "export",
        "animation",
    ]
    assert len(MODULES) == 44
    for name, dom in MODULES.items():
        assert name.isidentifier(), name
        assert dom in registry.DOMAINS, (name, dom)
    assert registry.PACKAGES == sorted(registry.PACKAGES)
    assert PACKAGES <= set(MODULES)
    assert "generator" in MODULES and "uv_tools" in MODULES
    assert MODULES["generator"] == MODULES["uv_tools"] == "geometry"
    assert MODULES.get("asset") == "workflow"
    assert "asset" in PACKAGES
    with open(os.path.join(ROOT, "contracts", "derived", "addresses.json"), encoding="utf-8") as fh:
        addresses = json.load(fh)
    assert addresses["addresses"].get("workflow.asset") == "asset"
    assert addresses["modules"]["asset"] == {"domain": "workflow", "package": True}


def test_registry_matches_domain_directories():
    for dom in registry.DOMAINS:
        expected = {n for n, d in MODULES.items() if d == dom}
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
    for name in MODULES:
        entry = _entry(name)
        with open(entry, encoding="utf-8") as fh:
            tree = ast.parse(fh.read())
        assigned = set()
        for node in tree.body:
            if isinstance(node, ast.Assign):
                assigned.update(t.id for t in node.targets if isinstance(t, ast.Name))
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                assigned.add(node.target.id)
            elif isinstance(node, ast.ImportFrom):
                # Package form: `from ..<name>_impl.<file> import API` (4.4 facade package).
                assigned.update(a.asname or a.name for a in node.names)
        assert "__version__" in assigned, entry
        if name not in registry.NON_ADDRESSES:
            assert "API" in assigned, entry


def test_every_registered_module_file_exists():
    for name in MODULES:
        p = _entry(name)
        assert os.path.isfile(p), p


def test_paths_ts_has_no_second_table():
    with open(os.path.join(RT, "paths", "manifest.ts"), encoding="utf-8") as fh:
        src = fh.read()
    assert "addresses.generated" in src
    assert "modules.json" not in src
    assert "PY_MODULE_DOMAIN: Record<string, string> = {" not in src
    assert "d === '.'" not in src


def test_offline_bootstrap_uses_generated_registry():
    sys.path.insert(0, PACKAGE_ROOT)
    from dsh_blender_runtime.kernel import offline_bootstrap as ob
    modules = ob._load_manifest(PACKAGE_ROOT)
    assert modules == MODULES
    for name in list(modules)[:8]:
        assert ob._find_module(name, PACKAGE_ROOT) == _entry(name)
    for name in ("generator", "uv_tools"):
        assert ob._find_module(name, PACKAGE_ROOT) == os.path.join(PY, "geometry", name + ".py")
    assert ob._find_module("../evil", PACKAGE_ROOT) is None
    assert ob._find_module("no_such_module_xyz", PACKAGE_ROOT) is None


def test_every_registered_module_declares_a_frozen_version():
    with open(os.path.join(ROOT, "config", "py-versions.json"), encoding="utf-8") as fh:
        frozen = json.load(fh)
    assert frozen["version"] == 1
    assert sorted(frozen["modules"]) == sorted(MODULES)
    for name in MODULES:
        entry = _entry(name)
        assert os.path.isfile(entry), entry
        source = open(entry, encoding="utf-8").read()
        match = VERSION_RE.search(source)
        assert match, "%s has no module-level __version__" % entry
        recorded = frozen["modules"][name]
        assert recorded["version"] == match.group(1), (name, recorded["version"], match.group(1))
        assert recorded["sha256"] == _entry_digest(entry), (
            "%s: bump __version__ and regenerate the freeze" % name
        )

def test_asset_literal_api_declaration_uses_quoted_import_key():
    init_path = os.path.join(PY, "workflow", "asset", "__init__.py")
    with open(init_path, encoding="utf-8") as fh:
        tree = ast.parse(fh.read(), filename=init_path)
    found = None
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == "API" for target in node.targets
        ):
            found = node
            break
    assert found is not None, "missing literal API = api({...}) in %s" % init_path
    value = found.value
    assert isinstance(value, ast.Call), "API must be api({...})"
    assert isinstance(value.func, ast.Name) and value.func.id == "api", "API must call api()"
    assert value.args and isinstance(value.args[0], ast.Dict), "API must be a literal dict"
    keys = {}
    for key_node, value_node in zip(value.args[0].keys, value.args[0].values):
        assert isinstance(key_node, ast.Constant) and isinstance(key_node.value, str)
        if isinstance(value_node, ast.Name):
            keys[key_node.value] = value_node.id
        elif isinstance(value_node, ast.Constant):
            keys[key_node.value] = value_node.value
        else:
            keys[key_node.value] = ast.unparse(value_node)
    assert keys.get("dispatch") == "dispatch", keys
    assert keys.get("save") == "save", keys
    assert keys.get("list") == "list", keys
    assert keys.get("get") == "get", keys
    assert keys.get("selftest") == "selftest", keys
    assert keys.get("import") == "import_asset", keys
    assert "import_asset" not in keys, "literal API must use quoted \"import\": import_asset"
    assert "version" in keys, keys
    assert set(keys) == {"version", "dispatch", "save", "list", "get", "import", "selftest"}
