# -*- coding: utf-8 -*-
"""workflow.asset public operations (initial declaration skeleton)."""
from __future__ import annotations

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
    return _not_implemented(name)


def save(*_args: Any, **_kwargs: Any) -> Dict[str, Any]:
    return _not_implemented("save")


def list(*_args: Any, **_kwargs: Any) -> Dict[str, Any]:
    return _not_implemented("list")


def get(*_args: Any, **_kwargs: Any) -> Dict[str, Any]:
    return _not_implemented("get")


def import_asset(*_args: Any, **_kwargs: Any) -> Dict[str, Any]:
    return _not_implemented("import")


def selftest(*_args: Any, **_kwargs: Any) -> Dict[str, Any]:
    return _not_implemented("selftest")
