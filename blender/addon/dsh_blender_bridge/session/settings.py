# -*- coding: utf-8 -*-
"""Apply the host's handshake settings on the side that owns the import path.

The add-on is the only side that can install a code root inside Blender, so the
handshake carries the payload in ``handshake_ok`` and the add-on answers with
``settings_ack``. The work is split by what the key touches:

* connection thread (no bpy): ``runtime`` — install the root, import
  ``dsh_blender_runtime``, hash the tree and compare against the host manifest; ``env`` —
  record the path facts ``_paths_live`` reads (``os`` / ``distro`` / ``home``);
  ``diagnostics`` and ``features`` — validated and recorded for the capture
  probe and the degradation paths (both read them through ``_session``).
* main thread (needs ``bpy.context``): ``engine`` and ``capture`` — queued and
  answered by ``settings_update_ack`` on the next timer tick.

A payload that does not match the generated schema is refused wholesale: a
partially applied settings block is worse than a rejected handshake.
"""

from __future__ import annotations

import importlib
import os
import re
import sys
import threading

from .. import settings_manifest
from ..gateway_schema import SETTINGS_SCHEMA

CONNECTION_KEYS = ("runtime", "env", "diagnostics", "features")
MAIN_KEYS = ("engine", "capture")
#: 最近一次应用的值；``blender/python/dsh_blender_runtime/_session.py`` 从这里读（单向，只读）。
LAST_ENV = None
LAST_DIAGNOSTICS = None
LAST_FEATURES = None
LAST_ENGINE = None
LAST_CAPTURE = None
LAST_RUNTIME = None

#: 本构建能提供的能力；``settings.features`` 里不在此集合的名字只降级。
SUPPORTED_FEATURES = (
    "settings.runtime",
    "settings.engine",
    "settings.capture",
    "settings.diagnostics",
    "reload",
)


def _env_facts(value):
    """Only the three facts ``_paths_live`` knows about, as plain strings."""
    return {key: str(value[key]) for key in ("os", "distro", "home") if value.get(key)}


def _diagnostics_facts(value):
    return {
        "readback_probe": "always" if value.get("readback_probe") == "always" else "once",
        "timings": bool(value.get("timings", False)),
    }


def _capture_facts(value):
    shading = value.get("shading")
    return {
        "overlays": value.get("overlays") if isinstance(value.get("overlays"), bool) else None,
        "background": bool(value.get("background", True)),
        "color_management": bool(value.get("color_management", True)),
        "shading": str(shading).upper() if isinstance(shading, str) and shading else None,
    }


def _feature_split(value):
    requested = [str(item) for item in value or [] if str(item)]
    known = [name for name in requested if name in SUPPORTED_FEATURES]
    unknown = [name for name in requested if name not in SUPPORTED_FEATURES]
    return known, unknown


def _norm(path):
    """Normalised comparison key; Windows form ends with ``\\py``, not ``/py``."""
    return os.path.normcase(os.path.normpath(str(path)))


def _type_ok(expected, value):
    if expected == "object":
        return isinstance(value, dict)
    if expected == "array":
        return isinstance(value, list)
    if expected == "string":
        return isinstance(value, str)
    if expected == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if expected == "boolean":
        return isinstance(value, bool)
    return True


def _check_node(schema, value, at):
    """Return an error string for the schema subset used by config/gateway.json."""
    if not isinstance(schema, dict):
        return None
    expected = schema.get("type")
    if isinstance(expected, str) and not _type_ok(expected, value):
        return "%s must be %s" % (at, expected)
    enum = schema.get("enum")
    if isinstance(enum, list) and value not in enum:
        return "%s must be one of %s" % (at, "/".join(str(item) for item in enum))
    if isinstance(value, str):
        minimum = schema.get("minLength")
        if isinstance(minimum, int) and len(value) < minimum:
            return "%s must be at least %d characters" % (at, minimum)
        pattern = schema.get("pattern")
        if isinstance(pattern, str) and re.search(pattern, value) is None:
            return "%s does not match %s" % (at, pattern)
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        minimum = schema.get("minimum")
        if isinstance(minimum, (int, float)) and value < minimum:
            return "%s must be >= %s" % (at, minimum)
        maximum = schema.get("maximum")
        if isinstance(maximum, (int, float)) and value > maximum:
            return "%s must be <= %s" % (at, maximum)
        return None
    if isinstance(value, list):
        min_items = schema.get("minItems")
        if isinstance(min_items, int) and len(value) < min_items:
            return "%s must have at least %d items" % (at, min_items)
        items = schema.get("items")
        if isinstance(items, dict):
            for index, item in enumerate(value):
                error = _check_node(items, item, "%s[%d]" % (at, index))
                if error:
                    return error
        return None
    if isinstance(value, dict):
        for key in schema.get("required") or []:
            if key not in value:
                return "%s.%s missing field %s" % (at, key, key)
        properties = schema.get("properties") or {}
        patterns = schema.get("patternProperties") or {}
        additional = schema.get("additionalProperties")
        for key, item in value.items():
            if key in properties:
                error = _check_node(properties[key], item, at + "." + key)
                if error:
                    return error
                continue
            matching = [node for pattern, node in patterns.items() if re.search(pattern, key)]
            if matching:
                for node in matching:
                    error = _check_node(node, item, at + "." + key)
                    if error:
                        return error
                continue
            if additional is False:
                return "%s.%s does not allow field %s" % (at, key, key)
            if isinstance(additional, dict):
                error = _check_node(additional, item, at + "." + key)
                if error:
                    return error
    return None


def validate_payload(payload):
    """Return an error string, or None when the payload matches the schema."""
    return _check_node(SETTINGS_SCHEMA, payload, "settings")


class SettingsApplyError(RuntimeError):
    pass


class SettingsSession(object):
    """Session state for the settings channel (one per add-on instance)."""

    def __init__(self):
        self.payload = None
        self.env = None
        self.installed_root = None
        self.engine = None
        self.capture = None
        self.last_ack = None
        self.ack = None
        self.error = ""
        self.pending = {}
        self.epoch = 0
        self.revision = 0
        self.applied_values = {}
        self.unchanged = []
        self._lock = threading.RLock()

    def snapshot(self):
        """Return an immutable copy of the settings state for readers."""
        with self._lock:
            return {
                "epoch": self.epoch,
                "revision": self.revision,
                "pending": dict(self.pending),
                "applied_values": dict(self.applied_values),
                "engine": dict(self.engine) if isinstance(self.engine, dict) else self.engine,
                "capture": dict(self.capture) if isinstance(self.capture, dict) else self.capture,
            }

    # -- connection thread -------------------------------------------------
    def apply_payload(self, payload):
        """Apply the connection-thread half.

        Returns ``(ack, pending)`` where *pending* maps main-thread keys to their
        values; raises SettingsApplyError when the payload itself is unusable.
        """
        error = validate_payload(payload)
        if error:
            raise SettingsApplyError(error)
        self.payload = payload
        ack = {
            "applied": [],
            "pending": [],
            "ignored": [],
            "failed": [],
            "blocked": [],
            "runtime": None,
            "loaded_versions": {},
            "stale_tree": [],
        }
        pending = {}
        runtime = payload["runtime"]
        try:
            ack["runtime"] = self._install_runtime(runtime)
            ack["applied"].append("runtime")
            runtime_ok = True
        except (settings_manifest.ManifestError, SettingsApplyError) as exc:
            runtime_ok = False
            ack["failed"].append({"key": "runtime", "error": str(exc)})
        for key in payload:
            if key == "runtime":
                continue
            if not runtime_ok:
                ack["blocked"].append({"key": key, "by": "runtime"})
                continue
            if key == "env":
                self.env = _env_facts(payload[key])
                global LAST_ENV
                LAST_ENV = dict(self.env)
                ack["applied"].append("env")
                continue
            if key == "diagnostics":
                self.diagnostics = _diagnostics_facts(payload[key])
                globals()["LAST_DIAGNOSTICS"] = dict(self.diagnostics)
                ack["applied"].append("diagnostics")
                continue
            if key == "features":
                known, unknown = _feature_split(payload[key])
                self.features = known
                globals()["LAST_FEATURES"] = list(known)
                for name in unknown:
                    ack["ignored"].append(
                        {"key": "features." + name, "reason": "本构建不认识该能力，按降级处理"}
                    )
                if known:
                    ack["applied"].append("features")
                continue
            if key in MAIN_KEYS:
                pending[key] = payload[key]
                ack["pending"].append(key)
                continue
            ack["ignored"].append({"key": key, "reason": "该构建没有 %s 的消费者" % key})
        if "env" not in payload:
            ack["ignored"].append(
                {"key": "env", "reason": "宿主未下发 env：路径辅助回退到启动方默认值"}
            )
        ack["loaded_versions"] = settings_manifest.loaded_versions()
        global LAST_RUNTIME
        LAST_RUNTIME = dict(ack["runtime"] or {})
        self.last_ack = ack
        return ack, pending

    def _install_runtime(self, runtime):
        root = runtime["root"]
        local_manifest, versions, manifest_ms = settings_manifest.build_manifest(root)
        import_ms = self._install_root(root)
        mismatch = settings_manifest.manifest_mismatch(runtime.get("manifest"), local_manifest)
        loaded = settings_manifest.loaded_versions()
        domains = settings_manifest.read_modules(root)
        stale = [
            {"key": "%s/%s" % (domains.get(name, "?"), name), "disk": version, "loaded": loaded[name]}
            for name, version in sorted(versions.items())
            if name in loaded and loaded[name] != version
        ]
        return {
            "root": self.installed_root,
            "form": settings_manifest.form_of(root),
            "manifest_mismatch": mismatch,
            "stale_tree": stale,
            "manifest_ms": manifest_ms,
            "import_ms": import_ms,
        }

    def _install_root(self, root):
        """Drop stale sys.path entries, install *root*, verify where dsh_blender_runtime came from."""
        import time

        started = time.monotonic()
        wanted = _norm(root)
        stale = []
        for entry in list(sys.path):
            if not entry:
                continue
            if self.installed_root and _norm(entry) == _norm(self.installed_root):
                stale.append(entry)
                continue
            if _norm(entry) != wanted and (
                os.path.isdir(os.path.join(entry, "dsh_runtime"))
                or os.path.isdir(os.path.join(entry, settings_manifest.PACKAGE_DIR_NAME))
            ):
                stale.append(entry)
        for entry in stale:
            try:
                sys.path.remove(entry)
            except ValueError:
                pass
        if not any(_norm(entry) == wanted for entry in sys.path if entry):
            sys.path.insert(0, root)
        importlib.invalidate_caches()
        try:
            module = importlib.import_module("dsh_blender_runtime")
        except Exception as exc:
            raise SettingsApplyError(
                "cannot import dsh_blender_runtime from %s: %s（确认根路径可读、盘符映射正确，然后重连）"
                % (root, exc)
            ) from exc
        origin = getattr(module, "__file__", "") or ""
        prefix = wanted + os.sep
        if not _norm(origin).startswith(prefix):
            raise SettingsApplyError(
                "imported dsh_blender_runtime from %s, not from the declared root %s（先在 Blender 里 Reload Scripts "
                "或重启，再重连）" % (origin, root)
            )
        self.installed_root = root
        return int((time.monotonic() - started) * 1000)

    # -- main thread -------------------------------------------------------
    def apply_main(self, key, value):
        """Apply one deferred key on Blender's main thread; returns (ok, error)."""
        if key == "engine":
            if not isinstance(value, dict) or "default" not in value:
                return False, "engine 必须是含 default 的对象"
            self.engine = {"default": str(value.get("default") or "")}
            globals()["LAST_ENGINE"] = dict(self.engine)
            return True, None
        if key == "capture":
            self.capture = _capture_facts(value)
            globals()["LAST_CAPTURE"] = dict(self.capture)
            return True, None
        return False, "no main-thread consumer for %s" % key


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

from .. import settings_manifest


class SettingsChannel(SettingsSession):
    """Session state for the settings channel (one per add-on instance)."""

    def __init__(self, send_provider=None, session=None):
        super().__init__()
        self._send_provider = send_provider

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
            ack, pending = self.apply_payload(payload)
        except SettingsApplyError as exc:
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
            if key not in CONNECTION_KEYS and key not in MAIN_KEYS:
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
            ok, error = self.apply_main(key, value)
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

