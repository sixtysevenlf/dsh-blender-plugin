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
        # 决策 9 第 5 条：版本号只在连接 epoch 内递增；换 epoch 重新开始
        # restarts the series at 1, so a host restart is never mistaken for a
        # duplicate revision.
        self.epoch = 0
        self.revision = 0
        #: 已生效的键值（握手 + 后续更新），用来把「同值」识别成 no-op。
        self.applied_values = {}
        #: 收到但值未变的键：回执仍报 applied，却不抛给主线程。
        self.unchanged = []

    # -- connection thread ---------------------------------------------------
    def apply_handshake(self, payload, send):
        """Apply the connection-thread half and answer `settings_ack`.

        Never raises: a malformed payload is reported to the host so `doctor` can
        show it, instead of failing the read loop with a traceback. Returns True
        when the ack reached the Gateway.
        """
        self.pending = {}
        self.epoch = 0
        self.revision = 0
        #: 已生效的键值（握手 + 后续更新），用来把「同值」识别成 no-op。
        self.applied_values = {}
        #: 收到但值未变的键：回执仍报 applied，却不抛给主线程。
        self.unchanged = []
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
            self.applied_values = dict(payload)
            self.applied_values.update({k: v for k, v in pending.items()})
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

    def note_update(self, epoch, revision, settings):
        """Queue one `settings_update`; duplicate revisions are ignored.

        Returns ``(accepted, changed_keys)``. An identical value is still
        reported ``applied`` (re-applying is a no-op, not a failure), but it is
        not queued again — the main thread would otherwise flicker the same
        scene state on every diff.
        """
        if not isinstance(settings, dict):
            return False, []
        epoch = int(epoch or 0)
        revision = int(revision or 0)
        if epoch and epoch != self.epoch:
            self.epoch = epoch
            self.revision = 0
        if revision and revision <= self.revision:
            return False, []
        self.revision = max(self.revision, revision)
        changed = []
        unchanged = []
        for key, value in settings.items():
            if key not in settings_apply.CONNECTION_KEYS and key not in settings_apply.MAIN_KEYS:
                continue
            if self.applied_values.get(key) == value:
                unchanged.append(key)
                continue
            self.pending[key] = value
            self.applied_values[key] = value
            changed.append(key)
        self.unchanged.extend(key for key in unchanged if key not in self.unchanged)
        return True, changed

    # -- main thread ---------------------------------------------------------
    def flush_pending(self, send=None):
        """Apply deferred keys on the main thread and answer `settings_update_ack`."""
        pending, self.pending = self.pending, {}
        unchanged, self.unchanged = self.unchanged, []
        if not pending and not unchanged:
            return
        if send is None:
            send = self._send_provider() if self._send_provider else None
            if send is None:
                # Keep the keys for the next tick instead of dropping them: a
                # dropped `engine` would leave doctor guessing at a stale value.
                self.pending.update(pending)
                self.unchanged.extend(key for key in unchanged if key not in self.unchanged)
                return
        applied = list(unchanged)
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
        body = {
            "type": "settings_update_ack",
            "applied": applied,
            "failed": failed,
            "settings_rev": self.revision,
            "epoch": self.epoch,
        }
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
