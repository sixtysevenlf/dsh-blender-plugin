"""Reconnect policy and pure shared-registry helpers for the add-on Gateway link.

No ``bpy`` import here: the connection thread and unit tests can use these
helpers without Blender context. Preferences are represented by an immutable
snapshot so the connection thread only ever reads one frozen object.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import time
from dataclasses import dataclass, replace

RETRY_MIN_SECONDS = 1.0
RETRY_MAX_SECONDS = 10.0

REGISTRY_SCHEMA_VERSION = 1
REGISTRY_TTL_MS = 20_000
REGISTRY_MAX_BYTES = 4096
DEFAULT_GATEWAY_PORT = 29877

_REGISTRY_FILE_RE = re.compile(r"^host-[0-9a-f]{16}\.json$")
_HOST_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
_ALLOWED_KEYS = frozenset({
    "schemaVersion", "hostId", "profile", "pid", "port", "address",
    "startedAt", "heartbeatAt", "gatewayId",
})


def next_backoff(current: float) -> float:
    """Return the next exponential backoff, capped at the maximum."""
    return min(float(current) * 2.0, RETRY_MAX_SECONDS)


@dataclass(frozen=True)
class AddonPreferencesSnapshot:
    """Immutable preference snapshot handed to the connection thread."""

    gateway_port: int = 0
    bound_host_id: str = ""
    bound_port: int = 0
    auto_follow: bool = False
    shared_home: str = ""


PreferencesSnapshot = AddonPreferencesSnapshot


@dataclass(frozen=True)
class GatewayEndpoint:
    port: int
    source: str
    locked: bool
    bound_host_id: str = ""


def _is_int(value) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _positive_int(value) -> bool:
    return _is_int(value) and value > 0


def parse_env_gateway_port(env=None):
    """Return a valid DSHBB_GATEWAY_PORT from env, or None."""
    env = os.environ if env is None else env
    raw = (env.get("DSHBB_GATEWAY_PORT") or "").strip()
    if not raw:
        return None
    try:
        port = int(raw)
    except (TypeError, ValueError):
        return None
    if 1 <= port <= 65535:
        return port
    return None


def resolve_shared_home(env=None, homedir=None, preference_shared_home=""):
    """Resolve the user-level shared root: env -> local pref -> DSH_HOME -> ~/.dsh.

    Returns ``(absolute_path, source)``.
    """
    env = os.environ if env is None else env
    explicit = (env.get("DSH_BLENDER_SHARED_HOME") or "").strip()
    if explicit:
        return os.path.abspath(explicit), "env"
    preferred = (preference_shared_home or "").strip() if isinstance(preference_shared_home, str) else ""
    if preferred:
        return os.path.abspath(os.path.expanduser(preferred)), "preference"
    dsh_home = (env.get("DSH_HOME") or "").strip()
    if dsh_home:
        return os.path.join(os.path.abspath(dsh_home), "dsh-blender"), "dsh_home"
    home_dir = homedir if homedir is not None else os.path.expanduser("~")
    return os.path.join(home_dir, ".dsh", "dsh-blender"), "default"


def registry_dir(shared_home: str) -> str:
    return os.path.join(shared_home, "runtime")


def endpoint_file_name(host_id: str) -> str:
    digest = hashlib.sha256(str(host_id).encode("utf-8")).hexdigest()[:16]
    return "host-%s.json" % digest


def validate_registry_record(value, filename: str | None = None):
    """Validate one shared registry record; return a normalized dict or None."""
    if not isinstance(value, dict):
        return None
    if set(value.keys()) - _ALLOWED_KEYS:
        return None
    if value.get("schemaVersion") != REGISTRY_SCHEMA_VERSION:
        return None
    host_id = value.get("hostId")
    if not isinstance(host_id, str) or not _HOST_ID_RE.match(host_id) or ".." in host_id:
        return None
    profile = value.get("profile")
    if not isinstance(profile, dict) or set(profile.keys()) != {"label"}:
        return None
    label = profile.get("label")
    if not isinstance(label, str):
        return None
    label = label.strip()
    if not label or len(label) > 128:
        return None
    pid = value.get("pid")
    if not _positive_int(pid):
        return None
    port = value.get("port")
    if not _positive_int(port) or port > 65535:
        return None
    if value.get("address") != "127.0.0.1":
        return None
    started_at = value.get("startedAt")
    heartbeat_at = value.get("heartbeatAt")
    if not _positive_int(started_at) or not _positive_int(heartbeat_at):
        return None
    record = {
        "schemaVersion": REGISTRY_SCHEMA_VERSION,
        "hostId": host_id,
        "profile": {"label": label},
        "pid": pid,
        "port": port,
        "address": "127.0.0.1",
        "startedAt": started_at,
        "heartbeatAt": heartbeat_at,
    }
    if "gatewayId" in value:
        gateway_id = value.get("gatewayId")
        if not isinstance(gateway_id, str):
            return None
        gateway_id = gateway_id.strip()
        if not gateway_id or len(gateway_id) > 128:
            return None
        record["gatewayId"] = gateway_id
    if filename is not None:
        if not isinstance(filename, str) or not _REGISTRY_FILE_RE.match(filename):
            return None
        if filename != endpoint_file_name(host_id):
            return None
    return record


def _now_ms(now_ms=None) -> int:
    return int(time.time() * 1000) if now_ms is None else int(now_ms)


def read_registry_file(path: str, filename: str, now_ms=None, ttl_ms=REGISTRY_TTL_MS):
    try:
        info = os.lstat(path)
    except OSError:
        return None
    if not stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode):
        return None
    if info.st_size > REGISTRY_MAX_BYTES:
        return None
    try:
        with open(path, "rb") as handle:
            raw = handle.read(REGISTRY_MAX_BYTES + 1)
    except OSError:
        return None
    if len(raw) > REGISTRY_MAX_BYTES:
        return None
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None
    record = validate_registry_record(value, filename=filename)
    if record is None:
        return None
    if _now_ms(now_ms) - record["heartbeatAt"] > int(ttl_ms):
        return None
    return record


def list_registered_hosts(shared_home: str, now_ms=None, ttl_ms=REGISTRY_TTL_MS):
    """Return valid, unexpired shared registry host records, sorted by hostId."""
    directory = registry_dir(shared_home)
    try:
        names = sorted(os.listdir(directory))
    except OSError:
        return []
    records = []
    for name in names:
        if not _REGISTRY_FILE_RE.match(name):
            continue
        record = read_registry_file(
            os.path.join(directory, name), name, now_ms=now_ms, ttl_ms=ttl_ms)
        if record is not None:
            records.append(record)
    records.sort(key=lambda item: item["hostId"])
    return records


discover_hosts = list_registered_hosts


def resolve_gateway_endpoint(
    preferences: AddonPreferencesSnapshot | None = None,
    env=None,
    default_port: int = DEFAULT_GATEWAY_PORT,
) -> GatewayEndpoint:
    """Resolve one Gateway endpoint: env -> manual port -> bound host -> default."""
    snapshot = preferences or AddonPreferencesSnapshot()
    env_port = parse_env_gateway_port(env)
    if env_port is not None:
        return GatewayEndpoint(port=env_port, source="env", locked=True)
    manual = snapshot.gateway_port
    if _is_int(manual) and 1 <= manual <= 65535:
        return GatewayEndpoint(port=manual, source="manual", locked=True)
    bound_id = (snapshot.bound_host_id or "").strip() if isinstance(snapshot.bound_host_id, str) else ""
    bound_port = snapshot.bound_port
    if bound_id and _is_int(bound_port) and 1 <= bound_port <= 65535:
        return GatewayEndpoint(
            port=bound_port, source="bound", locked=False, bound_host_id=bound_id)
    return GatewayEndpoint(port=int(default_port), source="default", locked=False)


def resolve_gateway_port(preferences=None, env=None, default_port: int = DEFAULT_GATEWAY_PORT) -> int:
    return resolve_gateway_endpoint(preferences, env=env, default_port=default_port).port


def plan_select_host(
    preferences: AddonPreferencesSnapshot,
    host,
    default_port: int = DEFAULT_GATEWAY_PORT,
) -> AddonPreferencesSnapshot | None:
    record = validate_registry_record(host) if isinstance(host, dict) else None
    if record is None:
        return None
    return replace(
        preferences,
        gateway_port=0,
        bound_host_id=record["hostId"],
        bound_port=record["port"],
    )


def plan_manual_port(
    preferences: AddonPreferencesSnapshot,
    port,
) -> AddonPreferencesSnapshot | None:
    if not _is_int(port) or port < 0 or port > 65535:
        return None
    if port > 0:
        return replace(
            preferences, gateway_port=port, bound_host_id="", bound_port=0)
    return replace(preferences, gateway_port=0)


def plan_auto_follow(
    preferences: AddonPreferencesSnapshot, enabled
) -> AddonPreferencesSnapshot:
    return replace(preferences, auto_follow=bool(enabled))


def plan_shared_home(
    preferences: AddonPreferencesSnapshot, value
) -> AddonPreferencesSnapshot:
    return replace(preferences, shared_home=(value or "").strip() if isinstance(value, str) else "")


def detect_port_change(
    preferences: AddonPreferencesSnapshot | None,
    hosts,
    env=None,
) -> dict | None:
    """Return a pending bound-host port change, or None.

    Explicit env/manual overrides lock the endpoint. Unbound manual ports never
    trigger follow prompts. The registry is only consulted for a bound host.
    """
    snapshot = preferences or AddonPreferencesSnapshot()
    if parse_env_gateway_port(env) is not None:
        return None
    if _is_int(snapshot.gateway_port) and snapshot.gateway_port > 0:
        return None
    host_id = snapshot.bound_host_id.strip() if isinstance(snapshot.bound_host_id, str) else ""
    old_port = snapshot.bound_port
    if not host_id or not _is_int(old_port) or old_port <= 0:
        return None
    for item in hosts or []:
        if not isinstance(item, dict) or item.get("hostId") != host_id:
            continue
        new_port = item.get("port")
        if not _is_int(new_port) or not (1 <= new_port <= 65535):
            return None
        if new_port == old_port:
            return None
        return {
            "hostId": host_id,
            "oldPort": old_port,
            "newPort": new_port,
            "profileLabel": (item.get("profile") or {}).get("label", ""),
            "autoFollow": bool(snapshot.auto_follow),
        }
    return None


def plan_follow_decision(
    preferences: AddonPreferencesSnapshot,
    host_id: str,
    new_port,
    accept: bool,
) -> tuple[AddonPreferencesSnapshot, dict]:
    valid_port = _is_int(new_port) and 1 <= new_port <= 65535
    bound_id = preferences.bound_host_id.strip() if isinstance(preferences.bound_host_id, str) else ""
    if not accept:
        return preferences, {
            "accepted": False,
            "changed": False,
            "reconnect": False,
            "hostId": host_id,
            "port": preferences.bound_port,
        }
    if not valid_port or bound_id != str(host_id or "").strip():
        return preferences, {
            "accepted": False,
            "changed": False,
            "reconnect": False,
            "hostId": host_id,
            "port": preferences.bound_port,
        }
    if _is_int(preferences.gateway_port) and preferences.gateway_port > 0:
        return preferences, {
            "accepted": False,
            "changed": False,
            "reconnect": False,
            "hostId": host_id,
            "port": preferences.bound_port,
        }
    if preferences.bound_port == new_port:
        return preferences, {
            "accepted": True,
            "changed": False,
            "reconnect": False,
            "hostId": host_id,
            "port": new_port,
        }
    updated = replace(preferences, bound_port=int(new_port))
    return updated, {
        "accepted": True,
        "changed": True,
        "reconnect": True,
        "hostId": host_id,
        "port": int(new_port),
    }
