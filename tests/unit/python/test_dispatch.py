# -*- coding: utf-8 -*-
"""3.2: generated registry + one dispatch entry."""
from __future__ import annotations
import types
from types import SimpleNamespace

import hashlib
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT / "blender" / "python"))
sys.path.insert(0, str(ROOT / "tests" / "helpers"))

import bpy_stub  # noqa: E402

bpy_stub.install()

from dsh_blender_runtime.kernel import kit  # noqa: E402,F401
from dsh_blender_runtime.kernel.dispatch import api_for, dispatch, resolve_address  # noqa: E402

ADDRESSES = json.loads((ROOT / "contracts" / "derived" / "addresses.json").read_text(encoding="utf-8"))[
    "addresses"
]
OPS = json.loads((ROOT / "contracts" / "derived" / "ops.json").read_text(encoding="utf-8"))["ops"]


def test_registry_has_all_39_addresses():
    assert len(ADDRESSES) == 39
    for address in ADDRESSES:
        assert resolve_address(address) == address
        assert "version" in api_for(address)


def test_dispatch_calls_one_representative_op_per_address(tmp_path):
    K = kit._kernel()
    K.paths = types.SimpleNamespace(out_dir=str(tmp_path), workdir=str(tmp_path))
    for address in sorted(ADDRESSES):
        op = "list" if address in ("workflow.presets", "workflow.asset") else "help"
        out = dispatch(address, op)
        assert isinstance(out, dict), address
        assert out.get("ok") is not False or out.get("code") == "human_paused", (address, out)


def test_every_api_op_is_resolvable_through_its_address():
    for row in OPS:
        if row.get("kind") != "api":
            continue
        table = api_for(row["address"])
        assert row["op"] in table, row


def test_every_dispatch_only_op_resolves_through_its_declared_table():
    rows = [row for row in OPS if row.get("kind") == "dispatch"]
    assert len(rows) == 17
    for row in rows:
        assert row.get("target"), row
        assert row.get("signature"), row
        assert row["op"] not in api_for(row["address"]), row
        module = __import__("dsh_blender_runtime." + row["address"], fromlist=["_"])
        assert callable(getattr(module, row["target"], None)), row
        out = dispatch(row["address"], row["op"])
        assert isinstance(out, dict), row
        assert "unknown op" not in str(out.get("root_cause", "")), (row, out)


def test_qc_render_help_is_an_alias_to_the_canonical_render_help_api_row():
    catalog = json.loads(
        (ROOT / "contracts" / "source" / "catalog.json").read_text(encoding="utf-8")
    )
    qcr = next(family for family in catalog["families"] if family["f"] == "qc_render")
    assert qcr["aliases"]["help"] == "render_help"
    assert not [row for row in OPS if row["family"] == "qc_render" and row["op"] == "help"]
    rows = [row for row in OPS if row["family"] == "render" and row["op"] == "help"]
    assert len(rows) == 1, rows
    row = rows[0]
    assert row["kind"] == "api"
    assert row["target"] == "qc_render_help"
    assert "help" not in __import__(
        "dsh_blender_runtime.generated.registry", fromlist=["DISPATCH"]
    ).DISPATCH["render.qc_render"]
    out = dispatch("render.qc_render", "help")
    assert out.get("ok") is not False, out


def test_api_name_wins_over_a_same_named_dispatch_key():
    table = {
        "help": lambda: {"ok": True, "source": "api"},
        "dispatch": lambda key, args: {"ok": True, "source": "dispatch"},
    }
    registry = SimpleNamespace(
        NON_ADDRESSES=(),
        MODULES={"render.qc_render": {}},
        DISPATCH={"render.qc_render": {"help": "help"}},
    )
    import dsh_blender_runtime.kernel.dispatch as dispatch_module

    with patch.object(dispatch_module, "_registry", return_value=registry), patch.object(
        dispatch_module, "api_for", return_value=table
    ):
        out = dispatch("render.qc_render", "help")
    assert out == {"ok": True, "source": "api"}


def test_rejects_unknown_non_address_impl_and_retired_core():
    for value in ("nope.missing", "engine", "geometry.sweep_impl", "core.sweep"):
        try:
            resolve_address(value)
        except AttributeError:
            pass
        else:
            raise AssertionError("resolver accepted %r" % value)
        out = dispatch(value, "help")
        assert out["ok"] is False and out["code"] == "invalid_params"


def test_every_retired_core_address_names_its_replacement():
    from dsh_blender_runtime.generated import registry

    assert len(registry.RETIRED) == 16
    for old, new in sorted(registry.RETIRED.items()):
        assert old.startswith("core."), old
        try:
            resolve_address(old)
        except AttributeError as exc:
            assert new in str(exc), (old, str(exc))
        else:
            raise AssertionError("resolver accepted %r" % old)
        out = dispatch(old, "help")
        assert out["ok"] is False and out["code"] == "invalid_params"
        assert new in out["root_cause"]


def test_generated_retired_table_matches_the_source_compat_map():
    from dsh_blender_runtime.generated import registry

    source = json.loads((ROOT / "contracts" / "source" / "python.json").read_text(encoding="utf-8"))
    expected = {}
    for name, module in source["modules"].items():
        old = source["compat"]["moduleMap"].get(name)
        if old is None:
            continue
        target = module["targetDomain"] + "." + name
        if old != target:
            expected[old] = target
    expected = dict(sorted(expected.items()))
    assert len(expected) == 16
    assert registry.RETIRED == expected

    address_doc = json.loads(
        (ROOT / "contracts" / "derived" / "addresses.json").read_text(encoding="utf-8")
    )
    assert address_doc["retired"] == expected
    assert set(address_doc["retired"]).isdisjoint(address_doc["addresses"])
    assert all(not address.startswith("core.") for address in address_doc["addresses"])


def test_valid_address_import_failure_is_internal_error():
    import dsh_blender_runtime.kernel.dispatch as dispatch_module

    with patch.object(dispatch_module, "api_for", side_effect=ImportError("bpy is missing")):
        out = dispatch("render.qc", "help")
    assert out["ok"] is False and out["code"] == "internal_error"
    assert "render.qc" in out["root_cause"]
    assert "bpy is missing" in out["root_cause"]


def test_valid_address_missing_api_is_internal_error():
    import dsh_blender_runtime.kernel.dispatch as dispatch_module

    with patch.object(
        dispatch_module,
        "api_for",
        side_effect=AttributeError("module dsh_blender_runtime.render.qc does not export API"),
    ):
        out = dispatch("render.qc", "help")
    assert out["ok"] is False and out["code"] == "internal_error"
    assert "does not export API" in out["root_cause"]


def test_valid_address_unexpected_exception_is_internal_error():
    import dsh_blender_runtime.kernel.dispatch as dispatch_module

    with patch.object(dispatch_module, "api_for", side_effect=RuntimeError("boom")):
        out = dispatch("render.qc", "help")
    assert out["ok"] is False and out["code"] == "internal_error"
    assert "render.qc" in out["root_cause"]
    assert "boom" in out["root_cause"]


def test_unknown_op_returns_the_failure_envelope():
    out = dispatch("render.qc", "nope")
    assert out["ok"] is False
    assert out["code"] == "invalid_params"
    assert "unknown op" in out["root_cause"]
    assert "help" in out["root_cause"]


def test_generator_check_runs_without_bpy():
    env = dict(os.environ)
    env.pop("PYTHONPATH", None)
    result = subprocess.run(
        ["node", "scripts/gen/python-registry.mjs", "--check"],
        cwd=str(ROOT),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    assert result.returncode == 0, result.stderr
    assert "fresh" in result.stdout
    assert any(row.get("kind") == "dispatch" for row in OPS)


def test_every_api_catalog_op_enters_dispatch(tmp_path):
    rows = [row for row in OPS if row.get("kind") == "api" and row.get("catalog")]
    assert rows, "the generated ops projection has no API catalog rows"
    K = kit._kernel()
    K.paths = types.SimpleNamespace(out_dir=str(tmp_path), workdir=str(tmp_path))
    previous_temp = tempfile.tempdir
    tempfile.tempdir = str(tmp_path)
    try:
        for row in rows:
            out = dispatch(row["address"], row["op"], {})
            assert isinstance(out, dict), row
            assert "unknown op" not in str(out.get("root_cause", "")), (row, out)
    finally:
        tempfile.tempdir = previous_temp


def test_every_baseline_api_row_is_preserved_and_unique():
    api_rows = [row for row in OPS if row.get("kind") == "api"]
    keys = sorted("%s|%s|%s" % (row["address"], row["op"], row["full_name"]) for row in api_rows)
    digest = hashlib.sha256("\n".join(keys).encode("utf-8")).hexdigest()
    assert len(keys) == 340
    assert digest == "44a60066eeabf0e397f6d129a76a7736600dd149fe73061e4081c201bb428f31"
    assert len([row for row in api_rows if row["catalog"] is False]) == 131
    assert len({(row["address"], row["op"]) for row in api_rows}) == len(api_rows)
    assert len([row for row in api_rows if row["family"] == "render" and row["op"] == "help"]) == 1
    assert not [row for row in OPS if row["family"] == "qc_render" and row["op"] == "help"]
    assert len([row for row in OPS if row["kind"] == "dispatch"]) == 17
    assert len([row for row in OPS if row["kind"] == "alias-target"]) == 1


def test_dispatch_only_catalog_returns_a_real_result():
    out = dispatch("render.qc_render", "catalog")
    assert out.get("ok") is True, out
    assert out.get("groups"), out


def test_catalog_members_are_backed_by_literal_api_or_dispatch():
    catalog = json.loads(
        (ROOT / "contracts" / "source" / "catalog.json").read_text(encoding="utf-8")
    )
    dispatch_rows = {
        (row["address"], row["op"]): row for row in OPS if row.get("kind") == "dispatch"
    }
    checked = 0
    for family in catalog["families"]:
        address = family.get("addr")
        if not address:
            continue
        aliases = set(family.get("aliases") or {})
        hosts = set(family.get("hostOps") or {})
        table = api_for(address)
        for op in family["opOrder"]:
            if op in aliases or op in hosts:
                continue
            checked += 1
            if op in table and callable(table[op]):
                continue
            row = dispatch_rows.get((address, op))
            assert row, (family["f"], op, "no API or dispatch declaration")
            module = __import__("dsh_blender_runtime." + address, fromlist=["_"])
            assert callable(getattr(module, row["target"], None)), (family["f"], op, row)
    # 246 catalog members, minus hostOps and aliases (3 render + qc_render.help).
    assert checked == 224

def test_boot_and_offline_installers_use_the_same_resolver():
    from dsh_blender_runtime.kernel import boot, offline_bootstrap

    K = types.ModuleType("dsh_rt_kernel")
    offline_bootstrap._install_api(K)

    for call in (lambda addr: boot._kernel_api(addr, K), K.api):
        try:
            call("core.motion")
        except AttributeError as exc:
            assert "animation.motion" in str(exc), str(exc)
        else:
            raise AssertionError("boot/offline accepted core.motion")

        try:
            call("workflow.audit_impl")
        except AttributeError as exc:
            assert "workflow.audit" in str(exc), str(exc)
        else:
            raise AssertionError("boot/offline accepted workflow.audit_impl")

    assert boot._kernel_api("workflow.audit", K) is api_for("workflow.audit")
    assert K.api("workflow.audit") is api_for("workflow.audit")


def test_literal_kernel_api_calls_use_valid_addresses():
    """Static address guard: literal ``K.api``/``_KIT.api`` arguments resolve.

    Comments, docstrings and dynamic arguments are not matched; only calls whose
    first argument is a string constant. This catches the bare-name regressions
    (``qc``, ``img``, ``qc_render``, ``clearance``) without a text grep.
    """
    import ast

    runtime = ROOT / "blender" / "python" / "dsh_blender_runtime"
    bad = []
    for path in sorted(runtime.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            func = node.func
            if not isinstance(func, ast.Attribute) or func.attr != "api":
                continue
            if not isinstance(func.value, ast.Name) or func.value.id not in ("K", "_KIT"):
                continue
            if not node.args or not isinstance(node.args[0], ast.Constant):
                continue
            value = node.args[0].value
            if not isinstance(value, str):
                continue
            try:
                resolve_address(value)
            except AttributeError as exc:
                bad.append("%s:%d: %s (%s)" % (path.relative_to(ROOT), node.lineno, value, exc))
    assert bad == [], "literal K.api/_KIT.api arguments must be addresses:\n" + "\n".join(bad)
