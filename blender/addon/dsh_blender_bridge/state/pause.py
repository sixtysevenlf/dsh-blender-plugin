"""Main-thread pause snapshot (owned by state/, consumed through CommandContext)."""

from __future__ import annotations

import threading


class PauseState:
    def __init__(self):
        self._lock = threading.Lock()
        self._snapshot = False

    def update(self, paused):
        with self._lock:
            self._snapshot = bool(paused)
        return self._snapshot

    def snapshot(self):
        with self._lock:
            return self._snapshot
