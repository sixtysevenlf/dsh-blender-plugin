"""The one add-on Failure envelope (shared by session and dispatch).

A pure data builder: the queue, the dispatcher and dispatch all construct the
same shape. Keeping it outside ``session/`` lets dispatch own failures without
importing the queue.
"""

from __future__ import annotations


def failure(code: str, message: str, *, stage: str = "queue", fix: str = "",
            retryable: bool = False, evidence=None) -> dict:
    envelope = {
        "status": "error",
        "ok": False,
        "code": code,
        "stage": stage,
        "fix": fix,
        "retryable": bool(retryable),
        "message": message,
    }
    if evidence is not None:
        envelope["evidence"] = evidence
    return envelope
