# -*- coding: utf-8 -*-
"""Contract: every generated-registry address imports and answers help/selftest.

There is no behavior exemption: the expected-fail ledger must stay empty and any
failing help/selftest/__invalid_op__ call fails this test directly.
"""

import importlib
import json
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
RUNTIME = PACKAGE_ROOT / "dsh_blender_runtime"


def _load_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def _assert_empty_ledger():
    fixture = _load_json(ROOT / "tests" / "expected-fail.json")
    assert fixture.get("version") == 1
    assert fixture.get("entries") == [], (
        "tests/expected-fail.json must stay empty; behavior entries cannot skip API failures"
    )


def _call(api, op):
    """Return None when the call satisfies the contract, else a failure string."""
    try:
        result = api(op)
    except Exception as error:  # noqa: BLE001 - the failure text is the assertion detail
        return "%s: %s: %s" % (op, type(error).__name__, error)
    if not isinstance(result, dict):
        return "%s: returned %s, expected a dict" % (op, type(result).__name__)
    if op == "__invalid_op__":
        if result.get("ok") is not False:
            return "%s: failure envelope must contain ok:false" % op
        if not result.get("error"):
            return "%s: failure envelope must contain error" % op
    return None


def test_every_module_address_obeys_the_api_contract(booted_runtime, tmp_path, monkeypatch):
    import sys

    _assert_empty_ledger()

    # Preset and report helpers resolve K.paths.out_dir; keep test writes in tmp_path.
    K = sys.modules["dsh_rt_kernel"]
    K.paths = type("Paths", (), {"out_dir": str(tmp_path)})()
    # generator_selftest uses tempfile.mkdtemp. On hosts where the system temp dir
    # is not writable Python falls back to the current directory (the repo root),
    # so pin tempfile to pytest managed tmp_path instead of leaking directories.
    monkeypatch.setattr(tempfile, "tempdir", str(tmp_path))

    sys.path.insert(0, str(PACKAGE_ROOT))
    registry = importlib.import_module("dsh_blender_runtime.generated.registry")
    non_addresses = set(registry.NON_ADDRESSES)

    unregistered = []
    for address, meta in sorted(registry.MODULES.items()):
        module_name, domain = meta["module"], meta["domain"]
        if module_name in non_addresses:
            continue
        imported = importlib.import_module("dsh_blender_runtime." + address)
        api = getattr(imported, "API", None)
        assert api is not None, "%s must export API" % address

        failures = [
            failure
            for failure in (_call(api, "help"), _call(api, "selftest"), _call(api, "__invalid_op__"))
            if failure
        ]
        if failures:
            unregistered.append("%s (%s)" % (address, "; ".join(failures)))

    assert not unregistered, "Python API failures:\n" + "\n".join(unregistered)

    leaked = sorted(path.name for path in ROOT.glob("dsh_gen_selftest_*"))
    assert not leaked, "generator selftest leaked into the repository root: " + ", ".join(leaked)
