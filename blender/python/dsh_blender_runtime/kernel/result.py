# -*- coding: utf-8 -*-
"""The single Python success/Failure envelope.

``success()`` returns the ordinary payload dict with ``ok=True``.  ``Failure``
is the stable failure shape: ``ok=False`` plus code/stage/fix/retryable and a
``root_cause``.  The stage/fix/retryable values come from :mod:`kernel.errors`;
unknown codes normalize to ``internal_error`` instead of leaking a bad code.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, ClassVar, Dict, Optional

from . import errors as _errors


@dataclass(frozen=True)
class Failure:
    """A JSON-serializable failure with one stable envelope."""

    code: str
    root_cause: str = ""
    stage: Optional[str] = None
    fix: Optional[str] = None
    retryable: Optional[bool] = None
    http: Optional[int] = None

    ok: ClassVar[bool] = False

    def __post_init__(self) -> None:
        spec = _errors.spec(self.code)
        object.__setattr__(self, "code", spec.code)
        object.__setattr__(self, "root_cause", str(self.root_cause or ""))
        object.__setattr__(self, "stage", self.stage or spec.stage)
        object.__setattr__(self, "fix", self.fix or spec.fix)
        object.__setattr__(self, "retryable", spec.retryable if self.retryable is None else bool(self.retryable))
        object.__setattr__(self, "http", spec.http if self.http is None else int(self.http))

    def to_dict(self) -> Dict[str, Any]:
        return {
            "ok": False,
            "code": self.code,
            "stage": self.stage,
            "fix": self.fix,
            "retryable": self.retryable,
            "root_cause": self.root_cause,
        }

    def __str__(self) -> str:
        return self.root_cause or self.code


def success(**fields: Any) -> Dict[str, Any]:
    """Build a success payload; ``ok`` is always true."""
    out: Dict[str, Any] = dict(fields)
    out["ok"] = True
    return out


def failure(
    code: str,
    root_cause: str = "",
    *,
    stage: Optional[str] = None,
    fix: Optional[str] = None,
    retryable: Optional[bool] = None,
    http: Optional[int] = None,
) -> Dict[str, Any]:
    """Build the canonical failure dict (see :class:`Failure`)."""
    return Failure(
        code=code,
        root_cause=root_cause,
        stage=stage,
        fix=fix,
        retryable=retryable,
        http=http,
    ).to_dict()


def is_failure(value: Any) -> bool:
    if isinstance(value, Failure):
        return True
    return isinstance(value, dict) and value.get("ok") is False


def unwrap(value: Any) -> Any:
    """Return the payload for success, raise the root cause for a failure."""
    if isinstance(value, Failure):
        raise RuntimeError(value.root_cause or value.code)
    if isinstance(value, dict) and value.get("ok") is False:
        raise RuntimeError(str(value.get("root_cause") or value.get("code") or "failure"))
    return value


def legacy_error(message: Any, **fields: Any) -> Dict[str, Any]:
    """Nested error detail for legacy result fields (not a top-level envelope)."""
    out: Dict[str, Any] = {}
    out["error"] = str(message)
    out.update(fields)
    return out


def dumps(value: Any) -> str:
    """Serialize a Result/Failure with the same JSON rules as the rest of the kernel."""
    return json.dumps(value.to_dict() if isinstance(value, Failure) else value, ensure_ascii=False, default=str)
