# -*- coding: utf-8 -*-
"""Task 7.2: Python runtime critical swallowed errors become visible.

Covers:
  * generator sidecar/directory/hash failures (save fails explicitly, list reports
    structured failure or per-generator warnings, helpers no longer swallow);
  * asset_list directory/collection read failures and per-asset warnings;
  * audit purge_orphans collects failed removals into ``failed`` and reports
    partial/ok=false;
  * dsh_loop_sync records progress write failures in ``progressErrors`` /
    ``lastProgressError``, writes to stderr, and keeps the loop running.
"""
from __future__ import annotations

import importlib
import importlib.util
import json
import os
import sys
import types
from pathlib import Path
from types import SimpleNamespace

import pytest

ROOT = Path(__file__).resolve().parents[3]
PACKAGE_ROOT = ROOT / "blender" / "python"
if str(PACKAGE_ROOT) not in sys.path:
    sys.path.insert(0, str(PACKAGE_ROOT))

GENERATOR = PACKAGE_ROOT / "dsh_blender_runtime" / "geometry" / "generator.py"
KIT = PACKAGE_ROOT / "dsh_blender_runtime" / "kernel" / "kit.py"

GENERATOR_CODE = "\n".join(
    [
        "n = int(PARAMS.get('n', 0))",
        "print('DSH_RECEIPT ' + json.dumps({'made': n}))",
    ]
)


@pytest.fixture()
def generator():
    saved = sys.modules.get("dsh_rt_kernel")
    kernel = types.ModuleType("dsh_rt_kernel")
    kernel.dsh_generator = {"runs": [], "log": []}
    sys.modules["dsh_rt_kernel"] = kernel
    with open(KIT, encoding="utf-8") as fh:
        exec(compile(fh.read(), KIT, "exec"), {})
    try:
        spec = importlib.util.spec_from_file_location("dsh_generator_error_visibility", GENERATOR)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        yield module
    finally:
        if saved is None:
            sys.modules.pop("dsh_rt_kernel", None)
        else:
            sys.modules["dsh_rt_kernel"] = saved


def _generator_call(generator, fn, *args, **kwargs):
    return json.loads(fn(*args, **kwargs))


def test_sidecar_helpers_do_not_swallow_errors(generator, tmp_path):
    missing = tmp_path / "missing.json"
    with pytest.raises(Exception):
        generator._load_sidecar(str(missing))

    corrupt = tmp_path / "corrupt.json"
    corrupt.write_text("{not valid json", encoding="utf-8")
    with pytest.raises(Exception):
        generator._load_sidecar(str(corrupt))

    target_is_dir = tmp_path / "directory.json"
    target_is_dir.mkdir()
    with pytest.raises(Exception):
        generator._save_sidecar(str(target_is_dir), {"a": 1})


def test_generator_save_sidecar_failure_returns_structured_failure(generator, tmp_path, monkeypatch):
    def fail_save(side, obj):
        raise OSError("disk full while writing sidecar")

    monkeypatch.setattr(generator, "_save_sidecar", fail_save)
    result = _generator_call(generator, generator.generator_save, "probe", GENERATOR_CODE, dir=str(tmp_path))
    assert result["ok"] is False, result
    assert result.get("error") or result.get("code"), result
    dumped = json.dumps(result, ensure_ascii=False)
    assert "disk full while writing sidecar" in dumped, dumped
    assert result.get("sidecar") or "sidecar" in dumped, dumped


def test_generator_list_unreadable_root_returns_structured_failure(generator, tmp_path, monkeypatch):
    def deny_listdir(path):
        raise PermissionError("directory access denied: %s" % path)

    monkeypatch.setattr(generator.os, "listdir", deny_listdir)
    result = _generator_call(generator, generator.generator_list, dir=str(tmp_path))
    assert result["ok"] is False, result
    assert result.get("error") or result.get("code"), result
    assert result.get("stage") == "list", result
    assert "directory access denied" in json.dumps(result, ensure_ascii=False)


def test_generator_list_reports_sidecar_and_hash_warnings(generator, tmp_path, monkeypatch):
    saved = _generator_call(generator, generator.generator_save, "good", GENERATOR_CODE, dir=str(tmp_path))
    assert saved["ok"] is True, saved

    (tmp_path / "noside.py").write_text(GENERATOR_CODE, encoding="utf-8")
    (tmp_path / "badside.py").write_text(GENERATOR_CODE, encoding="utf-8")
    (tmp_path / "badside.json").write_text("{broken", encoding="utf-8")
    unreadable = tmp_path / "noread.py"
    unreadable.write_text(GENERATOR_CODE, encoding="utf-8")
    (tmp_path / "noread.json").write_text(json.dumps({"note": "ok"}), encoding="utf-8")

    real_open = open

    def guarded_open(path, *args, **kwargs):
        if os.path.abspath(str(path)) == os.path.abspath(str(unreadable)):
            raise PermissionError("source file denied")
        return real_open(path, *args, **kwargs)

    monkeypatch.setattr("builtins.open", guarded_open)
    result = _generator_call(generator, generator.generator_list, dir=str(tmp_path))
    assert result["ok"] is True, result
    warnings = result.get("warnings") or []
    by_name = {entry.get("name"): entry for entry in warnings}
    assert "noside" in by_name, warnings
    assert "badside" in by_name, warnings
    assert "noread" in by_name, warnings
    assert "sidecar" in json.dumps(by_name["noside"], ensure_ascii=False).lower()
    assert "sidecar" in json.dumps(by_name["badside"], ensure_ascii=False).lower()
    noread_text = json.dumps(by_name["noread"], ensure_ascii=False).lower()
    assert "hash" in noread_text or "source file denied" in noread_text, by_name["noread"]
    names = {row["name"] for row in result.get("generators", [])}
    assert {"good", "noside", "badside", "noread"} <= names, result


class _BadCollection:
    def values(self):
        raise RuntimeError("collection values unreadable")

    def __iter__(self):
        raise RuntimeError("collection iteration unreadable")


def test_asset_list_current_file_collection_failure_is_structured(monkeypatch):
    scan = importlib.import_module("dsh_blender_runtime.workflow.asset.scan")
    fake_bpy = SimpleNamespace(
        data=SimpleNamespace(filepath="", objects=_BadCollection()),
        app=SimpleNamespace(version_string="4.2.23 LTS", version=(4, 2, 23)),
    )
    monkeypatch.setitem(sys.modules, "bpy", fake_bpy)
    result = scan.list_assets({"source": "current_file"})
    assert result["ok"] is False, result
    assert result.get("error") or result.get("code"), result
    assert result.get("stage") == "list", result
    assert "collection values unreadable" in json.dumps(result, ensure_ascii=False)


def test_asset_list_directory_read_failure_is_structured(monkeypatch, tmp_path):
    scan = importlib.import_module("dsh_blender_runtime.workflow.asset.scan")
    facts = importlib.import_module("dsh_blender_runtime.kernel.facts")
    root = tmp_path / "assets"
    root.mkdir()
    fake_bpy = SimpleNamespace(
        data=SimpleNamespace(filepath=""),
        app=SimpleNamespace(version_string="4.2.23 LTS", version=(4, 2, 23)),
        context=SimpleNamespace(
            preferences=SimpleNamespace(filepaths=SimpleNamespace(asset_libraries=[]))
        ),
    )
    monkeypatch.setitem(sys.modules, "bpy", fake_bpy)
    monkeypatch.setattr(facts, "current", lambda: SimpleNamespace(assets_root=str(root)))

    def deny_walk(*args, **kwargs):
        raise PermissionError("cannot read asset directory")

    monkeypatch.setattr(scan.os, "walk", deny_walk)
    result = scan.list_assets({"source": "dsh"})
    assert result["ok"] is False, result
    assert result.get("error") or result.get("code"), result
    assert result.get("stage") == "list", result
    assert "cannot read asset directory" in json.dumps(result, ensure_ascii=False)


def test_asset_list_walk_onerror_is_structured(monkeypatch, tmp_path):
    scan = importlib.import_module("dsh_blender_runtime.workflow.asset.scan")
    facts = importlib.import_module("dsh_blender_runtime.kernel.facts")
    root = tmp_path / "assets"
    root.mkdir()
    fake_bpy = SimpleNamespace(
        data=SimpleNamespace(filepath=""),
        app=SimpleNamespace(version_string="4.2.23 LTS", version=(4, 2, 23)),
        context=SimpleNamespace(
            preferences=SimpleNamespace(filepaths=SimpleNamespace(asset_libraries=[]))
        ),
    )
    monkeypatch.setitem(sys.modules, "bpy", fake_bpy)
    monkeypatch.setattr(facts, "current", lambda: SimpleNamespace(assets_root=str(root)))

    def walk_with_error(scan_root, followlinks=False, onerror=None):
        if onerror is not None:
            exc = PermissionError(13, "subdirectory unreadable", str(Path(scan_root) / "private"))
            onerror(exc)
        return iter(())

    monkeypatch.setattr(scan.os, "walk", walk_with_error)
    result = scan.list_assets({"source": "dsh"})
    assert result["ok"] is False, result
    dumped = json.dumps(result, ensure_ascii=False)
    assert "subdirectory unreadable" in dumped, dumped


class _GoodItem:
    name = "Good"
    asset_data = SimpleNamespace(description="good asset", tags=[])
    preview = None


class _DataFrom:
    def __init__(self):
        self.objects = ["Good"]

    def __getattr__(self, name):
        return []


class _DataTo:
    pass


class _LoadContext:
    def __init__(self):
        self.data_from = _DataFrom()
        self.data_to = _DataTo()

    def __enter__(self):
        return self.data_from, self.data_to

    def __exit__(self, exc_type, exc, tb):
        if exc_type is None:
            self.data_to.objects = [_GoodItem()]
        return False


class _Libraries:
    def load(self, path, link=True, assets_only=True):
        return _LoadContext()

    def remove(self, library):
        return None


class _AssetBpy:
    def __init__(self):
        self.data = SimpleNamespace(
            filepath="",
            libraries=_Libraries(),
            batch_remove=lambda items: None,
        )
        self.app = SimpleNamespace(version_string="4.2.23 LTS", version=(4, 2, 23))
        self.context = SimpleNamespace(
            preferences=SimpleNamespace(filepaths=SimpleNamespace(asset_libraries=[]))
        )
        self.utils = SimpleNamespace(system_resource=lambda *a, **k: "")


def test_asset_list_per_asset_bad_data_keeps_readable_rows_with_warnings(monkeypatch, tmp_path):
    scan = importlib.import_module("dsh_blender_runtime.workflow.asset.scan")
    facts = importlib.import_module("dsh_blender_runtime.kernel.facts")
    root = tmp_path / "assets"
    root.mkdir()
    good = root / "good.blend"
    good.write_bytes(b"BLENDER-v402" + b"payload")
    zero = root / "zero.blend"
    zero.write_bytes(b"")
    monkeypatch.setitem(sys.modules, "bpy", _AssetBpy())
    monkeypatch.setattr(facts, "current", lambda: SimpleNamespace(assets_root=str(root)))
    result = scan.list_assets({"source": "dsh"})
    assert result["ok"] is True, result
    readable = [row for row in result["items"] if row.get("readable")]
    assert [row["ref"]["name"] for row in readable] == ["Good"], result["items"]
    unreadable = [row for row in result["items"] if not row.get("readable")]
    assert unreadable and unreadable[0]["path"] == str(zero), result["items"]
    warnings = result.get("warnings") or []
    assert any(entry.get("path") == str(zero) for entry in warnings), warnings
    assert any(entry.get("reason") == "asset_invalid_file" for entry in warnings), warnings


class _OrphanItem:
    def __init__(self, name, users):
        self.name = name
        self.users = users


class _PurgeCollection(list):
    def __init__(self, items, deny_names=()):
        super().__init__(items)
        self.deny_names = set(deny_names)

    def remove(self, db, do_unlink=False):
        if getattr(db, "name", None) in self.deny_names:
            raise RuntimeError("remove failed for %s" % db.name)
        self[:] = [item for item in self if item is not db]


def test_purge_orphans_collects_failed_removals(booted_runtime):
    mesh = importlib.import_module("dsh_blender_runtime.workflow.audit.mesh")
    data = SimpleNamespace(
        lights=_PurgeCollection([_OrphanItem("OrphanLight", 0)]),
        cameras=_PurgeCollection([_OrphanItem("OrphanCamera", 0)]),
        meshes=_PurgeCollection([_OrphanItem("StuckMesh", 0)], deny_names={"StuckMesh"}),
        materials=_PurgeCollection([_OrphanItem("UsedMaterial", 1)]),
        images=_PurgeCollection([]),
        node_groups=_PurgeCollection([]),
        collections=_PurgeCollection([]),
    )
    original_bpy = mesh.bpy
    mesh.bpy = SimpleNamespace(data=data)
    try:
        result = json.loads(mesh.purge_orphans())
    finally:
        mesh.bpy = original_bpy
    assert result["ok"] is False, result
    assert result.get("partial") is True, result
    assert result["removed"] == {"lights": 1, "cameras": 1}, result
    failed = result.get("failed") or []
    assert failed, result
    assert any(
        entry.get("name") == "StuckMesh" and "remove failed for StuckMesh" in str(entry.get("error"))
        for entry in failed
    ), failed
    assert result["total"] == 2, result
    assert result["left"]["meshes"] == 1, result
    assert result["left"]["materials"] == 1, result


def test_dsh_loop_sync_records_progress_write_failures_and_continues(booted_runtime, tmp_path, capsys):
    runner = importlib.import_module("dsh_blender_runtime.kernel.runner")
    state = runner._state()
    state["running"] = False
    bad_progress = tmp_path / "missing-dir" / "progress.json"
    spec = {
        "setup": "pass",
        "step": "pass",
        "measure": "ns['score'] = float(ns['i'])",
        "iterations": 3,
        "budget_ms": 5000,
        "measure_every": 1,
        "interval": 0.0,
    }
    result = json.loads(
        runner.dsh_loop_sync(
            spec=spec,
            progress_path=str(bad_progress),
            heartbeat_ms=0.000001,
            history=2,
        )
    )
    assert result["ok"] is True, result
    assert result.get("stop_reason") == "iterations", result
    assert result.get("i") == 3, result
    assert int(result.get("progressErrors") or 0) >= 1, result
    assert result.get("lastProgressError"), result
    assert not bad_progress.exists()
    err = capsys.readouterr().err
    assert "progress" in err.lower(), err

    status = json.loads(runner.dsh_loop_status())
    assert status.get("progressErrors") == result["progressErrors"], status
    assert status.get("lastProgressError") == result["lastProgressError"], status


def test_dsh_loop_sync_progress_write_success_stays_clean(booted_runtime, tmp_path):
    runner = importlib.import_module("dsh_blender_runtime.kernel.runner")
    state = runner._state()
    state["running"] = False
    progress = tmp_path / "progress.json"
    spec = {
        "setup": "pass",
        "step": "pass",
        "measure": "ns['score'] = float(ns['i'])",
        "iterations": 2,
        "budget_ms": 5000,
        "measure_every": 1,
        "interval": 0.0,
    }
    result = json.loads(
        runner.dsh_loop_sync(
            spec=spec,
            progress_path=str(progress),
            heartbeat_ms=0.000001,
            history=2,
        )
    )
    assert result["ok"] is True, result
    assert result.get("progressErrors") == 0, result
    assert result.get("lastProgressError") is None, result
    assert progress.is_file()
    payload = json.loads(progress.read_text(encoding="utf-8"))
    assert payload.get("i") >= 1, payload
