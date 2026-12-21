"""Scene snapshot owned by state/ and exposed to commands through CommandContext."""

from __future__ import annotations

import threading


class SceneState:
    def __init__(self):
        self._lock = threading.Lock()
        self._snapshot = None

    def update(self, snapshot):
        with self._lock:
            self._snapshot = snapshot if isinstance(snapshot, dict) else None
        return self._snapshot

    def snapshot(self):
        with self._lock:
            return self._snapshot
