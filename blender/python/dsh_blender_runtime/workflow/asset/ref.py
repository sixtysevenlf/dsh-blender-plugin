"""AssetRef pure validation and path helpers (task 2.1 shell)."""
from __future__ import annotations

from typing import Any

SOURCES: tuple[str, ...] = ()
ID_TYPE_COLLECTIONS: dict[str, str] = {}


class AssetRefError(ValueError):
    def __init__(self, code: str, message: str):
        self.code = code
        super().__init__(message)


def collection_for(id_type: str) -> str:
    raise NotImplementedError("task 2.2")


def validate_ref(ref: Any) -> dict[str, Any]:
    raise NotImplementedError("task 2.2")


def ref_key(ref: Any) -> tuple[str, str | None, str, str]:
    raise NotImplementedError("task 2.2")


def is_within_root(root: str, target: str) -> bool:
    raise NotImplementedError("task 2.2")


def assert_within_root(root: str, target: str) -> str:
    raise NotImplementedError("task 2.2")
