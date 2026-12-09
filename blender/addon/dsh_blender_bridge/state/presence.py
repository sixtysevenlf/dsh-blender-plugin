"""Presence rows received from the Gateway; never derived from a screenshot."""

from __future__ import annotations

import threading


class PresenceState:
    def __init__(self):
        self._lock = threading.Lock()
        self._snapshot = None

    def update(self, payload):
        with self._lock:
            self._snapshot = payload if isinstance(payload, dict) else None
        return self._snapshot

    def snapshot(self):
        with self._lock:
            return self._snapshot
