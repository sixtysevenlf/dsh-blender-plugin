"""asset_selftest: isolated save -> list -> get -> import closed loop."""
from __future__ import annotations

import json
import os
import shutil
import tempfile
from typing import Any

from . import importer, save as save_mod, scan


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
        target = save_mod.SaveTarget(
            libraryName="DSH Assets",
            libraryRoot=temp_dir,
            subfolder="",
            libraryDir=temp_dir,
            source="dsh",
        )
        try:
            saved = save_mod.save_core(
                {
                    "object": probe.name,
                    "description": "DSH asset selftest probe",
                    "tags": ["dsh-selftest"],
                },
                target,
            )
        except Exception as exc:
            return _failure(
                "asset_save_failed",
                "asset_selftest save step raised: %s" % exc,
                "save",
            )
        if not isinstance(saved, dict) or saved.get("ok") is not True:
            if isinstance(saved, dict):
                return _failure(
                    saved.get("error") or "asset_save_failed",
                    saved.get("hint") or "asset_selftest save step failed",
                    saved.get("stage") or "save",
                )
            return _failure(
                "asset_save_failed", "asset_selftest save returned an invalid result", "save"
            )
        steps.append(
            {
                "step": "save",
                "ok": True,
                "path": saved.get("path"),
                "ref": saved.get("ref"),
                "thumbnail": saved.get("thumbnail"),
            }
        )
        try:
            listed = scan.list_assets({"source": "dsh", "limit": 200})
        except Exception as exc:
            return _failure(
                "asset_list_failed",
                "asset_selftest list step raised: %s" % exc,
                "list",
            )
        if not isinstance(listed, dict) or listed.get("ok") is not True:
            return _failure(
                (listed or {}).get("error") or "asset_list_failed"
                if isinstance(listed, dict)
                else "asset_list_failed",
                (listed or {}).get("hint") or "asset_selftest list step failed"
                if isinstance(listed, dict)
                else "asset_selftest list step failed",
                (listed or {}).get("stage") or "list"
                if isinstance(listed, dict)
                else "list",
            )
        items = listed.get("items") or []
        row = None
        for item in items:
            row_ref = item.get("ref") if isinstance(item, dict) else None
            if (
                isinstance(row_ref, dict)
                and row_ref.get("source") == "dsh"
                and row_ref.get("id_type") == "OBJECT"
                and row_ref.get("name") == probe.name
            ):
                row = item
                break
        if row is None:
            return _failure(
                "asset_not_found",
                "asset_selftest saved probe was not found in the isolated asset_list result",
                "list",
            )
        steps.append(
            {
                "step": "list",
                "ok": True,
                "found": True,
                "count": listed.get("total", len(items)),
            }
        )
        try:
            got = scan.get_asset({"ref": row["ref"]})
        except Exception as exc:
            return _failure(
                "asset_get_failed",
                "asset_selftest get step raised: %s" % exc,
                "get",
            )
        if not isinstance(got, dict) or got.get("ok") is not True:
            if isinstance(got, dict):
                return _failure(
                    got.get("error") or "asset_get_failed",
                    got.get("hint") or "asset_selftest get step failed",
                    got.get("stage") or "get",
                )
            return _failure(
                "asset_get_failed", "asset_selftest get returned an invalid result", "get"
            )
        images = [p for p in (got.get("images") or []) if isinstance(p, str)]
        steps.append(
            {
                "step": "get",
                "ok": True,
                "ref": got.get("ref"),
                "thumbnail": got.get("thumbnail"),
                "images": len(images),
            }
        )
        try:
            imported = importer.import_assets({"ref": row["ref"]})
        except Exception as exc:
            return _failure(
                "asset_import_failed",
                "asset_selftest import step raised: %s" % exc,
                "import",
            )
        if not isinstance(imported, dict) or imported.get("ok") is not True:
            if isinstance(imported, dict):
                return _failure(
                    imported.get("error") or "asset_import_failed",
                    imported.get("hint") or "asset_selftest import step failed",
                    imported.get("stage") or "import",
                )
            return _failure(
                "asset_import_failed",
                "asset_selftest import returned an invalid result",
                "import",
            )
        steps.append(
            {
                "step": "import",
                "ok": True,
                "imported": imported.get("imported"),
            }
        )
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
