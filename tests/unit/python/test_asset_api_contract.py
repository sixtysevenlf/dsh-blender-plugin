# -*- coding: utf-8 -*-
"""Task 1.3 declaration contract for the workflow.asset public module."""
from __future__ import annotations

import ast
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
RUNTIME = PACKAGE_ROOT / "dsh_blender_runtime"
INIT = RUNTIME / "workflow" / "asset" / "__init__.py"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))


def _api_literal(path: Path):
    assert path.is_file(), "missing asset package entry: %s" % path
    tree = ast.parse(path.read_text(encoding="utf-8"))
    found = None
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id == "API" for target in node.targets
        ):
            found = node
            break
    assert found is not None, "missing literal API = api({...}) in %s" % path
    value = found.value
    assert isinstance(value, ast.Call), "API must be api({...})"
    assert isinstance(value.func, ast.Name) and value.func.id == "api", "API must call api()"
    assert value.args and isinstance(value.args[0], ast.Dict), "API must be a literal dict"
    out = {}
    for key_node, value_node in zip(value.args[0].keys, value.args[0].values):
        assert isinstance(key_node, ast.Constant) and isinstance(key_node.value, str), "API keys must be literal strings"
        if isinstance(value_node, ast.Name):
            out[key_node.value] = value_node.id
        elif isinstance(value_node, ast.Constant):
            out[key_node.value] = value_node.value
        else:
            out[key_node.value] = ast.unparse(value_node)
    return out


def test_generated_registry_has_workflow_asset_package():
    from dsh_blender_runtime.generated import registry

    entry = registry.MODULES.get("workflow.asset")
    assert entry == {"module": "asset", "domain": "workflow", "file": "workflow/asset/__init__.py"}, entry
    assert "asset" in registry.PACKAGES
    assert registry.DOMAINS == [
        "kernel",
        "workflow",
        "geometry",
        "assembly",
        "render",
        "export",
        "animation",
    ]
    with open(ROOT / "contracts" / "derived" / "addresses.json", encoding="utf-8") as fh:
        addresses = json.load(fh)
    assert addresses["addresses"].get("workflow.asset") == "asset"
    assert addresses["modules"].get("asset") == {"domain": "workflow", "package": True}


def test_asset_literal_api_keys_and_import_alias():
    keys = _api_literal(INIT)
    assert keys.get("dispatch") == "dispatch", keys
    assert keys.get("save") == "save", keys
    assert keys.get("list") == "list", keys
    assert keys.get("get") == "get", keys
    assert keys.get("selftest") == "selftest", keys
    assert keys.get("import") == "import_asset", keys
    assert "import_asset" not in keys, "literal API must use quoted \"import\": import_asset"
    assert "version" in keys, keys
    assert set(keys) == {"version", "dispatch", "save", "list", "get", "import", "selftest"}


def test_asset_module_exposes_callable_api_and_five_ops():
    import importlib

    module = importlib.import_module("dsh_blender_runtime.workflow.asset")
    table = getattr(module, "API", None)
    assert isinstance(table, dict), table
    for name in ("dispatch", "save", "list", "get", "import", "selftest"):
        assert callable(table.get(name)), "API missing callable %r" % name
    assert table["import"].__name__ == "import_asset"
    assert isinstance(getattr(module, "__version__", None), str) and module.__version__
