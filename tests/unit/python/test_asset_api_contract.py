# -*- coding: utf-8 -*-
"""Task 1.3 declaration contract for the workflow.asset public module."""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
RUNTIME = PACKAGE_ROOT / "dsh_blender_runtime"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))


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
    import importlib

    module = importlib.import_module("dsh_blender_runtime.workflow.asset")
    table = getattr(module, "API", None)
    assert isinstance(table, dict), table
    assert set(table) == {"version", "dispatch", "save", "list", "get", "import", "selftest"}
    for name in ("dispatch", "save", "list", "get", "selftest"):
        assert callable(table.get(name)), name
    assert table["import"].__name__ == "import_asset"
    assert "import_asset" not in table
    assert isinstance(table["version"], str) and table["version"]
    assert table["version"] == module.__version__


def test_asset_module_exposes_callable_api_and_five_ops():
    import importlib

    module = importlib.import_module("dsh_blender_runtime.workflow.asset")
    table = getattr(module, "API", None)
    assert isinstance(table, dict), table
    for name in ("dispatch", "save", "list", "get", "import", "selftest"):
        assert callable(table.get(name)), "API missing callable %r" % name
    assert table["import"].__name__ == "import_asset"
    assert isinstance(getattr(module, "__version__", None), str) and module.__version__
