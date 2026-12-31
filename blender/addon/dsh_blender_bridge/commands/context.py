"""Explicit dependencies passed to every add-on command handler.

6.5: a handler is a plain ``handler(ctx, **params)`` function. It never receives
the bridge server, so it cannot reach private attributes or the Gateway
connection; everything it needs is one of the context ports below.
"""

from __future__ import annotations

from ..config import get_credential
from ..integrations.hunyuan_client import get_tencent_cloud_sign_headers


class CommandContext:
    """Ports available to a command handler.

    * ``settings`` - the settings channel, read for the installed runtime root;
    * ``pause`` / ``scene`` / ``presence`` - main-thread snapshots from ``state/``;
    * ``credentials`` - add-on preferences with the DSHBB_*/BLENDERMCP_* env
      fallback (``config.get_credential``); there is no Scene-property mirror.
    """

    def __init__(self, *, settings=None, pause=None, scene=None, presence=None):
        self.settings = settings
        self.pause = pause
        self.scene = scene
        self.presence = presence

    # -- credentials -------------------------------------------------------
    def hyper3d_api_key(self):
        return get_credential("hyper3d_api_key", "DSHBB_HYPER3D_API_KEY")

    def meshy_api_key(self):
        return get_credential("meshy_api_key", "DSHBB_MESHY_API_KEY")

    def sketchfab_api_key(self):
        return get_credential("sketchfab_api_key", "DSHBB_SKETCHFAB_API_KEY")

    def polypizza_api_key(self):
        return get_credential("polypizza_api_key", "DSHBB_POLYPIZZA_API_KEY")

    def hunyuan3d_secret_id(self):
        return get_credential("hunyuan3d_secret_id", "DSHBB_HUNYUAN3D_SECRET_ID")

    def hunyuan3d_secret_key(self):
        return get_credential("hunyuan3d_secret_key", "DSHBB_HUNYUAN3D_SECRET_KEY")

    def hunyuan3d_api_url(self):
        return get_credential("hunyuan3d_api_url", "DSHBB_HUNYUAN3D_API_URL") or "http://localhost:8081"

    def tencent_sign_headers(self, *args, **kwargs):
        return get_tencent_cloud_sign_headers(*args, **kwargs)

    # -- session -----------------------------------------------------------
    def installed_root(self):
        """Runtime package root recorded by the settings handshake, or None."""
        root = getattr(self.settings, "installed_root", None)
        return root if isinstance(root, str) and root.strip() else None

    def _snapshot(self, port):
        return port.snapshot() if port is not None else None

    def pause_snapshot(self):
        return self._snapshot(self.pause)

    def scene_snapshot(self):
        return self._snapshot(self.scene)

    def presence_snapshot(self):
        return self._snapshot(self.presence)

    def settings_snapshot(self):
        if self.settings is None:
            return None
        snapshot = getattr(self.settings, "last_ack", None)
        return snapshot if isinstance(snapshot, dict) else None


__all__ = ["CommandContext"]
