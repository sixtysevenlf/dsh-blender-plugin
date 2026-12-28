# -*- coding: utf-8 -*-
"""workflow.asset public operations (save implemented; other ops follow their tasks)."""
from __future__ import annotations

import importlib
import json
from typing import Any, Dict, Optional

OPS = ("save", "list", "get", "import", "selftest")


def _not_implemented(op: str) -> Dict[str, Any]:
    return {
        "ok": False,
        "error": "not_implemented",
        "op": op,
        "stage": "dispatch",
        "hint": "workflow.asset.%s is not implemented yet" % op,
    }


def _invalid_params(hint: str) -> Dict[str, Any]:
    return {
        "ok": False,
        "error": "invalid_params",
        "stage": "dispatch",
        "hint": hint,
    }


def _parse_args(raw: Any) -> tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]:
    if raw is None:
        return {}, None
    if isinstance(raw, str):
        if not raw.strip():
            return {}, None
        try:
            parsed = json.loads(raw)
        except Exception:
            return None, _invalid_params("workflow.asset args must be a JSON object")
        if not isinstance(parsed, dict):
            return None, _invalid_params("workflow.asset args must be a JSON object")
        return parsed, None
    if isinstance(raw, dict):
        return raw, None
    return None, _invalid_params("workflow.asset args must be an object")


def _asset_save_module():
    return importlib.import_module(__package__ + ".save")


def dispatch(op: Any, args_json: Optional[Any] = None) -> Dict[str, Any]:
    name = str(op or "").strip()
    if name not in OPS:
        return {
            "ok": False,
            "error": "invalid_params",
            "op": name,
            "stage": "dispatch",
            "hint": "unknown asset op %r; accepted: %s" % (name, ", ".join(OPS)),
        }
    data, error = _parse_args(args_json)
    if error is not None:
        return error
    if name == "save":
        return _asset_save_module().save_via_provider(data)
    if name == "list":
        scan_module = importlib.import_module(__package__ + ".scan")
        return scan_module.list_assets(data)
    if name == "get":
        scan_module = importlib.import_module(__package__ + ".scan")
        return scan_module.get_asset(data)
    if name == "import":
        importer_module = importlib.import_module(__package__ + ".importer")
        return importer_module.import_assets(data)
    if name == "selftest":
        selftest_module = importlib.import_module(__package__ + ".selftest")
        return selftest_module.selftest(data)
    return _not_implemented(name)


def save(*_args: Any, **_kwargs: Any) -> Dict[str, Any]:
    if _args and _kwargs:
        return _invalid_params("pass asset_save arguments as one object")
    if _kwargs:
        data: Any = dict(_kwargs)
    elif len(_args) > 1:
        return _invalid_params("pass asset_save arguments as one object")
    elif _args:
        data = _args[0]
    else:
        data = {}
    parsed, error = _parse_args(data)
    if error is not None:
        return error
    return _asset_save_module().save_via_provider(parsed)


def list(*_args: Any, **_kwargs: Any) -> Dict[str, Any]:
    if _args and _kwargs:
        return _invalid_params("pass asset_list arguments as one object")
    if _kwargs:
        data: Any = dict(_kwargs)
    elif len(_args) > 1:
        return _invalid_params("pass asset_list arguments as one object")
    elif _args:
        data = _args[0]
    else:
        data = {}
    parsed, error = _parse_args(data)
    if error is not None:
        return error
    scan_module = importlib.import_module(__package__ + ".scan")
    return scan_module.list_assets(parsed)


def get(*_args: Any, **_kwargs: Any) -> Dict[str, Any]:
    if _args and _kwargs:
        return _invalid_params("pass asset_get arguments as one object")
    if _kwargs:
        data: Any = dict(_kwargs)
    elif len(_args) > 1:
        return _invalid_params("pass asset_get arguments as one object")
    elif _args:
        data = _args[0]
    else:
        data = {}
    parsed, error = _parse_args(data)
    if error is not None:
        return error
    scan_module = importlib.import_module(__package__ + ".scan")
    return scan_module.get_asset(parsed)


def import_asset(*_args: Any, **_kwargs: Any) -> Dict[str, Any]:
    if _args and _kwargs:
        return _invalid_params("pass asset_import arguments as one object")
    if _kwargs:
        data: Any = dict(_kwargs)
    elif len(_args) > 1:
        return _invalid_params("pass asset_import arguments as one object")
    elif _args:
        data = _args[0]
    else:
        data = {}
    parsed, error = _parse_args(data)
    if error is not None:
        return error
    importer_module = importlib.import_module(__package__ + ".importer")
    return importer_module.import_assets(parsed)


def selftest(*_args: Any, **_kwargs: Any) -> Dict[str, Any]:
    if _args and _kwargs:
        return _invalid_params("pass asset_selftest arguments as one object")
    if _kwargs:
        data: Any = dict(_kwargs)
    elif len(_args) > 1:
        return _invalid_params("pass asset_selftest arguments as one object")
    elif _args:
        data = _args[0]
    else:
        data = {}
    parsed, error = _parse_args(data)
    if error is not None:
        return error
    selftest_module = importlib.import_module(__package__ + ".selftest")
    return selftest_module.selftest(parsed)
