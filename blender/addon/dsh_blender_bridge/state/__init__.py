"""Add-on-owned main-thread snapshots (scene, pause and presence)."""

from .pause import PauseState
from .presence import PresenceState
from .scene import SceneState

__all__ = ["PauseState", "PresenceState", "SceneState"]
