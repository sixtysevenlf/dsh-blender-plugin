"""The add-on half of the settings channel.

The Gateway ships a `settings` block with `handshake_ok`; the add-on applies the
connection-thread keys immediately, defers the main-thread keys (they read
`bpy.context`), and answers `settings_ack` / `settings_update_ack`. All of that
state lives here so `server.py` stays a transport shell.

Two halves, two threads:

* `apply_handshake` runs on a worker thread right after the handshake and never
  touches bpy. It returns True when the ack reached the Gateway.
* `flush_pending` runs on the main thread from the command timer, applies the
  deferred keys and reports them back.

The Gateway ignores a `settings_ack` that arrives after it registered the
instance, so a duplicate ack is harmless.
"""

import json

from . import settings_apply, settings_manifest


class SettingsChannel(object):
    """Session state for the settings channel (one per add-on instance)."""

    def __init__(self, send_provider=None, session=None):
        self._session = session or settings_apply.SettingsSession()
        self._send_provider = send_provider
        self.ack = None
        self.error = ""
        self.pending = {}

    # -- connection thread ---------------------------------------------------
    def apply_handshake(self, payload, send):
        """Apply the connection-thread half and answer `settings_ack`.

        Never raises: a malformed payload is reported to the host so `doctor` can
        show it, instead of failing the read loop with a traceback. Returns True
        when the ack reached the Gateway.
        """
        self.pending = {}
        try:
            ack, pending = self._session.apply_payload(payload)
        except settings_apply.SettingsApplyError as exc:
            self.ack = None
            self.error = str(exc)
            print("DSH Blender Bridge: refusing the handshake settings: %s" % str(exc))
            body = {"type": "settings_ack", "error": str(exc)}
        else:
            self.ack = ack
            self.error = ""
            self.pending = dict(pending)
            runtime = ack.get("runtime") or {}
            print("DSH Blender Bridge: settings applied=%s pending=%s ignored=%s failed=%s"
                  % (ack["applied"], ack["pending"], [item["key"] for item in ack["ignored"]],
                     [item["key"] for item in ack["failed"]]))
            if runtime.get("manifest_mismatch"):
                print("DSH Blender Bridge: manifest mismatch: %s"
                      % ", ".join(runtime["manifest_mismatch"][:5]))
            body = {"type": "settings_ack", "settings": ack}
        try:
            send(json.dumps(body, ensure_ascii=False))
        except Exception as exc:
            print("DSH Blender Bridge: failed to send settings_ack: %s" % str(exc))
            return False
        return True

    # -- main thread ---------------------------------------------------------
    def flush_pending(self, send=None):
        """Apply deferred keys on the main thread and answer `settings_update_ack`."""
        pending, self.pending = self.pending, {}
        if not pending:
            return
        if send is None:
            send = self._send_provider() if self._send_provider else None
            if send is None:
                # Keep the keys for the next tick instead of dropping them: a
                # dropped `engine` would leave doctor guessing at a stale value.
                self.pending.update(pending)
                return
        applied = []
        failed = []
        for key, value in pending.items():
            ok, error = self._session.apply_main(key, value)
            if ok:
                applied.append(key)
            else:
                failed.append({"key": key, "error": error})
        if self.ack is not None:
            for key in applied:
                if key not in self.ack["applied"]:
                    self.ack["applied"].append(key)
            self.ack["pending"] = [key for key in self.ack["pending"] if key not in applied]
            for item in failed:
                if not any(entry["key"] == item["key"] for entry in self.ack["failed"]):
                    self.ack["failed"].append(item)
            self.ack["loaded_versions"] = settings_manifest.loaded_versions()
        body = {"type": "settings_update_ack", "applied": applied, "failed": failed}
        if self.ack is not None:
            body["loaded_versions"] = self.ack.get("loaded_versions") or {}
        try:
            send(json.dumps(body, ensure_ascii=False))
        except Exception as exc:
            print("DSH Blender Bridge: failed to send settings_update_ack: %s" % str(exc))

    # -- main thread consumers (slice 5 wires these) -------------------------
    @property
    def engine(self):
        return self._session.engine

    @property
    def capture(self):
        return self._session.capture

    @property
    def runtime_root(self):
        if self.ack is None:
            return None
        runtime = self.ack.get("runtime") or {}
        return runtime.get("root")
