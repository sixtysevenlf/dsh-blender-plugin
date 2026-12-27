"""Asset save core skeleton (task 2.3 shell)."""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Optional


@dataclass(frozen=True)
class SaveTarget:
    libraryName: str
    libraryRoot: str
    subfolder: str
    libraryDir: str
    source: str


_PROVIDER: Optional[Callable[[], Any]] = None


def register_target_provider(provider: Optional[Callable[[], Any]]):
    raise NotImplementedError("task 2.4")


def get_registered_provider() -> Optional[Callable[[], Any]]:
    raise NotImplementedError("task 2.4")


def save_core(args: Any, target: Any) -> dict[str, Any]:
    raise NotImplementedError("task 2.4")


def save_via_provider(args: Any) -> dict[str, Any]:
    raise NotImplementedError("task 2.4")
