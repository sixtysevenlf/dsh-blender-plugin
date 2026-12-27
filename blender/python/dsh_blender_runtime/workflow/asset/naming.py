"""Asset filename/version pure helpers (task 2.1 shell)."""
from __future__ import annotations

from typing import Callable, Iterable


class AssetNamingError(ValueError):
    def __init__(self, code: str, message: str):
        self.code = code
        super().__init__(message)


def clean_stem(name: str) -> str:
    raise NotImplementedError("task 2.2")


def asset_filename(name: str) -> str:
    raise NotImplementedError("task 2.2")


def candidate_filenames(name: str, max_attempts: int = 100) -> Iterable[str]:
    raise NotImplementedError("task 2.2")


def choose_filename(
    name: str,
    exists: Callable[[str], bool],
    max_attempts: int = 100,
) -> str:
    raise NotImplementedError("task 2.2")


def parse_blend_header(header: bytes) -> str:
    raise NotImplementedError("task 2.2")


def blend_source_version(path: str) -> str:
    raise NotImplementedError("task 2.2")
