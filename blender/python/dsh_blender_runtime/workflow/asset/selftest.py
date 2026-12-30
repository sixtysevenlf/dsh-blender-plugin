"""asset_selftest: isolated save -> list -> get -> import closed loop."""
from __future__ import annotations

import importlib
import json
import os
import shutil
import tempfile
from typing import Any

from . import importer, scan

save_mod = importlib.import_module(__package__ + ".save")


def _failure(error: str, hint: str, stage: str = "selftest") -> dict[str, Any]:
    return {
        "ok": False,
        "error": error,
        "stage": stage,
        "hint": hint,
    }


def _parse_args(args: Any) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    if args is None:
        return {}, None
    if isinstance(args, str):
        if not args.strip():
            return {}, None
        try:
            args = json.loads(args)
        except Exception:
            return None, _failure(
                "invalid_params", "asset_selftest args must be a JSON object", "selftest"
            )
    if not isinstance(args, dict):
        return None, _failure(
            "invalid_params", "asset_selftest args must be an object", "selftest"
        )
    if args:
        unknown = sorted(args)
        return None, _failure(
            "invalid_params",
            "asset_selftest accepts no arguments; unexpected: %s" % ", ".join(unknown),
            "selftest",
        )
    return {}, None


def _result_failure(result: Any, fallback: str, hint_fallback: str, stage_fallback: str) -> dict[str, Any]:
    if isinstance(result, dict):
        return _failure(
            result.get("error") or fallback,
            result.get("hint") or hint_fallback,
            result.get("stage") or stage_fallback,
        )
    return _failure(fallback, hint_fallback, stage_fallback)


def _save_step(probe: Any, temp_dir: str) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    target = save_mod.SaveTarget(
        libraryName="DSH Assets",
        libraryRoot=temp_dir,
        subfolder="",
        libraryDir=temp_dir,
        source="dsh",
    )
    try:
        saved = save_mod.save_core(
            {"object": probe.name, "description": "DSH asset selftest probe", "tags": ["dsh-selftest"]},
            target,
        )
    except Exception as exc:
        return None, _failure("asset_save_failed", "asset_selftest save step raised: %s" % exc, "save")
    if not isinstance(saved, dict) or saved.get("ok") is not True:
        return None, _result_failure(saved, "asset_save_failed", "asset_selftest save step failed", "save")
    return saved, None


def _list_step(probe: Any) -> tuple[dict[str, Any] | None, Any, dict[str, Any] | None]:
    try:
        listed = scan.list_assets({"source": "dsh", "limit": 200})
    except Exception as exc:
        return None, None, _failure("asset_list_failed", "asset_selftest list step raised: %s" % exc, "list")
    if not isinstance(listed, dict) or listed.get("ok") is not True:
        return None, None, _result_failure(listed, "asset_list_failed", "asset_selftest list step failed", "list")
    items = listed.get("items") or []
    for item in items:
        row_ref = item.get("ref") if isinstance(item, dict) else None
        if (
            isinstance(row_ref, dict)
            and row_ref.get("source") == "dsh"
            and row_ref.get("id_type") == "OBJECT"
            and row_ref.get("name") == probe.name
        ):
            return listed, item, None
    return listed, None, _failure(
        "asset_not_found", "asset_selftest saved probe was not found in the isolated asset_list result", "list"
    )


def _get_step(row_ref: dict[str, Any]) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    try:
        got = scan.get_asset({"ref": row_ref})
    except Exception as exc:
        return None, _failure("asset_get_failed", "asset_selftest get step raised: %s" % exc, "get")
    if not isinstance(got, dict) or got.get("ok") is not True:
        return None, _result_failure(got, "asset_get_failed", "asset_selftest get step failed", "get")
    return got, None


def _import_step(row_ref: dict[str, Any]) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
    try:
        imported = importer.import_assets({"ref": row_ref})
    except Exception as exc:
        return None, _failure("asset_import_failed", "asset_selftest import step raised: %s" % exc, "import")
    if not isinstance(imported, dict) or imported.get("ok") is not True:
        return None, _result_failure(
            imported, "asset_import_failed", "asset_selftest import step failed", "import"
        )
    return imported, None


def selftest(args: Any = None) -> dict[str, Any]:
    parsed, error = _parse_args(args)
    if error is not None:
        return error
    assert parsed is not None
    import bpy

    try:
        temp_dir = tempfile.mkdtemp(prefix="dsh-asset-selftest-")
    except Exception as exc:
        return _failure(
            "asset_library_unavailable",
            "asset_selftest could not create an isolated temporary directory: %s" % exc,
            "selftest",
        )
    snapshot = importer._snapshot_data(bpy)
    original_root = scan._dsh_root
    images: list[str] = []
    steps: list[dict[str, Any]] = []
    try:
        scan._dsh_root = lambda: temp_dir
        try:
            mesh = bpy.data.meshes.new("DSH_ASSET_SELFTEST_MESH")
            probe = bpy.data.objects.new("DSH_ASSET_SELFTEST_OBJ", mesh)
        except Exception as exc:
            return _failure(
                "asset_selftest_failed",
                "asset_selftest could not create its isolated probe datablock: %s" % exc,
                "save",
            )
        saved, failed = _save_step(probe, temp_dir)
        if failed is not None:
            return failed
        assert saved is not None
        steps.append(
            {"step": "save", "ok": True, "path": saved.get("path"), "ref": saved.get("ref"), "thumbnail": saved.get("thumbnail")}
        )
        listed, row, failed = _list_step(probe)
        if failed is not None:
            return failed
        assert listed is not None and row is not None
        steps.append({"step": "list", "ok": True, "found": True, "count": listed.get("total", len(listed.get("items") or []))})
        got, failed = _get_step(row["ref"])
        if failed is not None:
            return failed
        assert got is not None
        images = [p for p in (got.get("images") or []) if isinstance(p, str)]
        steps.append(
            {"step": "get", "ok": True, "ref": got.get("ref"), "thumbnail": got.get("thumbnail"), "images": len(images)}
        )
        imported, failed = _import_step(row["ref"])
        if failed is not None:
            return failed
        assert imported is not None
        steps.append({"step": "import", "ok": True, "imported": imported.get("imported")})
        return {"ok": True, "steps": steps}
    finally:
        for image_path in images:
            try:
                os.unlink(image_path)
            except OSError:
                pass
        try:
            importer._rollback(bpy, snapshot)
        except Exception:
            pass
        try:
            shutil.rmtree(temp_dir, ignore_errors=True)
        except Exception:
            pass
        scan._dsh_root = original_root
