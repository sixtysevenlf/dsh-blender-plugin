"""Bounded command queue for the add-on main thread (no bpy)."""

from __future__ import annotations

import collections
import threading

DEFAULT_CAPACITY = 64


def _failure(code: str, message: str, fix: str, retryable: bool) -> dict:
    return {
        "status": "error",
        "code": code,
        "stage": "queue",
        "fix": fix,
        "retryable": retryable,
        "message": message,
    }


class CommandQueue:
    """FIFO queue with a fixed capacity and a structured stop state.

    The Gateway connection thread calls :meth:`put`; the Blender timer calls
    ``get_nowait``. No bpy import is needed here, so the behaviour is testable
    outside Blender.
    """

    def __init__(self, capacity: int = DEFAULT_CAPACITY):
        if capacity <= 0:
            raise ValueError("capacity must be positive")
        self.capacity = int(capacity)
        self._items = collections.deque()
        self._lock = threading.Lock()
        self._stopped = False

    def put(self, item) -> dict | None:
        """Enqueue one item; return a Failure dict on overflow or stop."""
        with self._lock:
            if self._stopped:
                return _failure(
                    "queue_stopped",
                    "the add-on command queue is stopped",
                    "restart the Blender add-on before sending another command",
                    False,
                )
            if len(self._items) >= self.capacity:
                return _failure(
                    "busy",
                    "the add-on command queue is full (%d)" % self.capacity,
                    "wait for the queued commands to drain and retry",
                    True,
                )
            self._items.append(item)
            return None

    def get_nowait(self):
        with self._lock:
            return self._items.popleft() if self._items else None

    def stop(self) -> None:
        with self._lock:
            self._stopped = True
            self._items.clear()

    def qsize(self) -> int:
        with self._lock:
            return len(self._items)
