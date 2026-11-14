# -*- coding: utf-8 -*-
"""Apply the host's handshake settings on the side that owns the import path.

The add-on is the only side that can install a code root inside Blender, so the
handshake carries the payload in ``handshake_ok`` and the add-on answers with
``settings_ack``. The work is split by what the key touches:

* connection thread (no bpy): ``runtime`` — install the root, import
  ``dsh_runtime``, hash the tree and compare against the host manifest; ``env`` —
  record the path facts ``_paths_live`` reads (``os`` / ``distro`` / ``home``).
  ``diagnostics`` and ``features`` land with their consumers (slice 5); until
  then they are reported ``ignored`` with a reason instead of acking a key
  nobody reads.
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

from . import settings_manifest
from .gateway_schema import SETTINGS_SCHEMA

CONNECTION_KEYS = ("runtime", "env", "diagnostics", "features")
MAIN_KEYS = ("engine", "capture")
_UNWIRED = {
    "diagnostics": "diagnostics 消费者在切片 5 才接入",
    "features": "features 消费者在切片 5 才接入",
}

#: 最近一次应用到本进程的 ``settings.env``；``py/dsh_runtime/_paths_live.py`` 读它。
LAST_ENV = None


def _env_facts(value):
    """Only the three facts ``_paths_live`` knows about, as plain strings."""
    return {key: str(value[key]) for key in ("os", "distro", "home") if value.get(key)}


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
        return None
    if isinstance(value, dict):
        for key in schema.get("required") or []:
            if key not in value:
                return "%s missing field %s" % (at, key)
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
                return "%s does not allow field %s" % (at, key)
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
            if key in MAIN_KEYS:
                pending[key] = payload[key]
                ack["pending"].append(key)
                continue
            if key in _UNWIRED:
                ack["ignored"].append({"key": key, "reason": _UNWIRED[key]})
                continue
            ack["ignored"].append({"key": key, "reason": "该构建没有 %s 的消费者" % key})
        if "env" not in payload:
            ack["ignored"].append(
                {"key": "env", "reason": "宿主未下发 env：路径辅助回退到启动方默认值"}
            )
        ack["loaded_versions"] = settings_manifest.loaded_versions()
        self.last_ack = ack
        return ack, pending

    def _install_runtime(self, runtime):
        root = runtime["root"]
        local_manifest, _versions, manifest_ms = settings_manifest.build_manifest(root)
        import_ms = self._install_root(root)
        mismatch = settings_manifest.manifest_mismatch(runtime.get("manifest"), local_manifest)
        return {
            "root": self.installed_root,
            "form": settings_manifest.form_of(root),
            "manifest_mismatch": mismatch,
            "manifest_ms": manifest_ms,
            "import_ms": import_ms,
        }

    def _install_root(self, root):
        """Drop stale sys.path entries, install *root*, verify where dsh_runtime came from."""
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
            if os.path.basename(entry.rstrip("\\/")) == "py" and os.path.isdir(
                os.path.join(entry, settings_manifest.PACKAGE_DIR_NAME)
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
            module = importlib.import_module("dsh_runtime")
        except Exception as exc:
            raise SettingsApplyError(
                "cannot import dsh_runtime from %s: %s（确认根路径可读、盘符映射正确，然后重连）"
                % (root, exc)
            ) from exc
        origin = getattr(module, "__file__", "") or ""
        prefix = wanted + os.sep
        if not _norm(origin).startswith(prefix):
            raise SettingsApplyError(
                "imported dsh_runtime from %s, not from the declared root %s（先在 Blender 里 Reload Scripts "
                "或重启，再重连）" % (origin, root)
            )
        self.installed_root = root
        return int((time.monotonic() - started) * 1000)

    # -- main thread -------------------------------------------------------
    def apply_main(self, key, value):
        """Apply one deferred key on Blender's main thread; returns (ok, error)."""
        if key == "engine":
            self.engine = value
            return True, None
        if key == "capture":
            self.capture = value
            return True, None
        return False, "no main-thread consumer for %s" % key
