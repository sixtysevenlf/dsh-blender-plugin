"""Bounded command queue for the add-on main thread (no bpy)."""

from __future__ import annotations

import collections
import json
import threading

DEFAULT_CAPACITY = 64


def failure(code: str, message: str, *, stage: str = "queue", fix: str = "",
            retryable: bool = False) -> dict:
    """Build the one add-on Failure envelope (shared with dispatch)."""
    return {
        "status": "error",
        "ok": False,
        "code": code,
        "stage": stage,
        "fix": fix,
        "retryable": bool(retryable),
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
                return failure(
                    "queue_stopped",
                    "the add-on command queue is stopped",
                    stage="queue",
                    fix="restart the Blender add-on before sending another command",
                    retryable=False,
                )
            if len(self._items) >= self.capacity:
                return failure(
                    "busy",
                    "the add-on command queue is full (%d)" % self.capacity,
                    stage="queue",
                    fix="wait for the queued commands to drain and retry",
                    retryable=True,
                )
            self._items.append(item)
            return None

    def get_nowait(self):
        with self._lock:
            return self._items.popleft() if self._items else None

    def stop(self) -> None:
        """Stop the queue and reject every item that will never run."""
        with self._lock:
            if self._stopped:
                return
            self._stopped = True
            pending = list(self._items)
            self._items.clear()
        for item in pending:
            if not isinstance(item, (tuple, list)) or len(item) != 3:
                continue
            _command, send, request_id = item
            response = failure(
                "queue_stopped",
                "the add-on command queue is stopped",
                stage="queue",
                fix="restart the Blender add-on before sending another command",
                retryable=False,
            )
            if request_id is not None:
                response["requestId"] = request_id
            if not callable(send):
                continue
            try:
                send(json.dumps(response, ensure_ascii=False))
            except Exception:
                pass

    def qsize(self) -> int:
        with self._lock:
            return len(self._items)


class SessionDispatcher:
    """Per-server command queue facade; the server owns no queue itself."""

    def __init__(self, capacity=DEFAULT_CAPACITY):
        self.queue = CommandQueue(capacity=capacity)

    def put(self, item):
        return self.queue.put(item)

    def get_nowait(self):
        return self.queue.get_nowait()

    def stop(self):
        return self.queue.stop()

    def qsize(self):
        return self.queue.qsize()
